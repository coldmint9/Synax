































#![allow(unexpected_cfgs)]

use std::collections::{BTreeMap, HashMap};
use std::fmt::Write as _;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::Engine as _;
use serde_json::{Value, json};
use synax_runtime_sidecar::transport::protocol::{
    WireControlCommand, WireCredit, WireEnvelope, WireEventBatch, WireHello, WireSeedUi,
    WireSnapshot, WireSubscribe, decode_wire, encode_wire, wire_envelope,
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
#[cfg(not(unix))]
use tokio::net::{TcpListener, TcpStream};
#[cfg(unix)]
use tokio::net::{TcpListener, TcpStream, UnixStream};
use tokio::sync::{mpsc, oneshot};



const MAX_WS_MESSAGE: usize = 2 * 1024 * 1024;

const RUN_TIMEOUT: Duration = Duration::from_secs(180);


const TEXT_SSE: &str = "data: {\"object\":\"chat.completion.chunk\",\"id\":\"chatcmpl-bench\",\"model\":\"bench-fixture\",\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\",\"content\":\"bench answer\"},\"finish_reason\":null}]}\n\ndata: {\"object\":\"chat.completion.chunk\",\"id\":\"chatcmpl-bench\",\"model\":\"bench-fixture\",\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n";

#[tokio::main(flavor = "multi_thread", worker_threads = 4)]
async fn main() {
    let options = match Options::parse(std::env::args().skip(1)) {
        Ok(options) => options,
        Err(message) => {
            eprintln!("session_bench: {message}");
            eprintln!(
                "usage: session_bench --concurrency N [--rounds R | --duration-secs S] \
                 [--step-delay-ms MS] [--sidecar-bin PATH] [--store-root DIR] \
                 [--workspace DIR] [--out FILE] [--sampler PATH] [--settle-ms MS] \
                 [--sample-interval-ms MS] [--hash-sidecar] [--require-all-completed] \
                 [--self-check-failure-exit] [--keep]"
            );
            std::process::exit(2);
        }
    };
    if let Err(error) = run(options).await {
        eprintln!("session_bench: {error}");
        std::process::exit(1);
    }
}





#[derive(Clone)]
struct Options {
    concurrency: usize,
    rounds: usize,
    
    
    
    duration: Option<Duration>,
    step_delay: Duration,
    settle: Duration,
    sample_interval: Duration,
    sidecar_bin: PathBuf,
    store_root: Option<PathBuf>,
    workspace: Option<PathBuf>,
    sampler: Option<PathBuf>,
    out: Option<PathBuf>,
    token: String,
    keep: bool,
    hash_sidecar: bool,
    
    
    
    require_all_completed: bool,
    
    
    
    self_check_failure: bool,
}

impl Options {
    fn parse(mut args: impl Iterator<Item = String>) -> Result<Self, String> {
        let mut options = Self {
            concurrency: 1,
            rounds: 3,
            duration: None,
            step_delay: Duration::from_millis(20),
            settle: Duration::from_millis(1500),
            sample_interval: Duration::from_millis(100),
            sidecar_bin: default_sidecar_bin()?,
            store_root: None,
            workspace: None,
            sampler: None,
            out: None,
            token: format!("bench-{}", std::process::id()),
            keep: false,
            hash_sidecar: false,
            require_all_completed: false,
            self_check_failure: false,
        };
        while let Some(argument) = args.next() {
            let mut value = || {
                args.next()
                    .ok_or_else(|| format!("{argument} needs a value"))
            };
            match argument.as_str() {
                "--concurrency" => options.concurrency = parse_usize(&value()?, 1)?,
                "--rounds" => options.rounds = parse_usize(&value()?, 1)?,
                "--duration-secs" => {
                    let seconds = parse_usize(&value()?, 1)?;
                    options.duration = Some(Duration::from_secs(seconds as u64));
                }
                "--step-delay-ms" => {
                    options.step_delay = Duration::from_millis(parse_usize(&value()?, 0)? as u64)
                }
                "--settle-ms" => {
                    options.settle = Duration::from_millis(parse_usize(&value()?, 0)? as u64)
                }
                "--sample-interval-ms" => {
                    options.sample_interval =
                        Duration::from_millis(parse_usize(&value()?, 10)? as u64)
                }
                "--sidecar-bin" => options.sidecar_bin = PathBuf::from(value()?),
                "--store-root" => options.store_root = Some(PathBuf::from(value()?)),
                "--workspace" => options.workspace = Some(PathBuf::from(value()?)),
                "--sampler" => options.sampler = Some(PathBuf::from(value()?)),
                "--out" => options.out = Some(PathBuf::from(value()?)),
                "--token" => options.token = value()?,
                "--hash-sidecar" => options.hash_sidecar = true,
                "--require-all-completed" => options.require_all_completed = true,
                "--self-check-failure-exit" => options.self_check_failure = true,
                "--keep" => options.keep = true,
                other => return Err(format!("unknown argument: {other}")),
            }
        }
        if !options.sidecar_bin.exists() {
            return Err(format!(
                "sidecar binary not found: {} (build it with `cargo build --bin synax-runtime-sidecar`)",
                options.sidecar_bin.display()
            ));
        }
        Ok(options)
    }
}

fn parse_usize(value: &str, minimum: usize) -> Result<usize, String> {
    let parsed: usize = value
        .parse()
        .map_err(|_| format!("expected an integer, got {value}"))?;
    if parsed < minimum {
        return Err(format!("{value} is below the minimum {minimum}"));
    }
    Ok(parsed)
}


fn default_sidecar_bin() -> Result<PathBuf, String> {
    if let Some(path) = std::env::var_os("SYNAX_RUNTIME_SIDECAR_BIN") {
        return Ok(PathBuf::from(path));
    }
    let exe = std::env::current_exe().map_err(|error| error.to_string())?;
    let name = if cfg!(windows) {
        "synax-runtime-sidecar.exe"
    } else {
        "synax-runtime-sidecar"
    };
    
    let profile = exe
        .parent()
        .and_then(Path::parent)
        .ok_or_else(|| "cannot locate the target profile directory".to_owned())?;
    Ok(profile.join(name))
}





async fn run(options: Options) -> Result<(), String> {
    let started_at = Instant::now();
    let scratch = make_scratch(&options)?;
    
    
    
    let store_root = options
        .store_root
        .clone()
        .unwrap_or_else(|| scratch.join("v3").join("runtime-sidecar").join("jsonl"));
    let workspace = options
        .workspace
        .clone()
        .unwrap_or_else(|| scratch.join("workspace"));
    std::fs::create_dir_all(&store_root).map_err(|error| error.to_string())?;
    std::fs::create_dir_all(&workspace).map_err(|error| error.to_string())?;
    
    
    let socket_path = short_socket_path();

    let (provider_addr, provider_requests, provider_task) =
        start_provider(options.step_delay).await?;
    if trace_enabled() {
        eprintln!("session_bench: provider up at {:?}", started_at.elapsed());
    }
    let provider_base = format!("http://{provider_addr}/v1");

    let mut sidecar = Sidecar::spawn(&options, &store_root, &socket_path)?;
    let ready = sidecar.wait_ready(Duration::from_secs(60))?;
    if trace_enabled() {
        eprintln!("session_bench: sidecar ready at {:?}", started_at.elapsed());
    }
    let ready_port = ready["port"]
        .as_u64()
        .ok_or_else(|| "ready line has no port".to_owned())? as u16;
    let ready_pid = ready["pid"]
        .as_u64()
        .ok_or_else(|| "ready line has no pid".to_owned())?;
    if Some(ready_pid as u32) != sidecar.pid() {
        return Err(format!(
            "ready pid {ready_pid} does not match the spawned pid {:?}",
            sidecar.pid()
        ));
    }
    let startup = started_at.elapsed();

    let sampler = RssSampler::start(
        sidecar.pid().expect("sidecar pid"),
        options.sample_interval,
        options.sampler.as_deref(),
    )?;
    if trace_enabled() {
        eprintln!(
            "session_bench: sampler started at {:?}",
            started_at.elapsed()
        );
    }
    let idle_sample = sampler.wait_first_sample(Duration::from_secs(3));
    if trace_enabled() {
        eprintln!(
            "session_bench: idle sample at {:?} ({idle_sample:?})",
            started_at.elapsed()
        );
    }

    let emit = Emitter::new(options.out.as_deref());
    emit.json(json!({
        "type": "bench_env",
        "schema": 1,
        "platform": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "concurrency": options.concurrency,
        "rounds": options.rounds,
        "duration_secs": options.duration.map(|duration| duration.as_secs()),
        "step_delay_ms": options.step_delay.as_millis() as u64,
        "sidecar_binary": options.sidecar_bin.display().to_string(),
        "sidecar_binary_bytes": std::fs::metadata(&options.sidecar_bin).map(|metadata| metadata.len()).ok(),
        "sidecar_binary_mtime_ms": std::fs::metadata(&options.sidecar_bin).ok()
            .and_then(|metadata| metadata.modified().ok())
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|elapsed| elapsed.as_millis() as u64),
        "sidecar_binary_sha256": options
            .hash_sidecar
            .then(|| file_sha256(&options.sidecar_bin).unwrap_or_default()),
        "sidecar_pid": sidecar.pid(),
        "sidecar_startup_ms": round_ms(startup.as_secs_f64() * 1000.0),
        "store_root": store_root.display().to_string(),
        "sampler": options.sampler.as_ref().map(|path| path.display().to_string()),
        "rss_source": if options.sampler.is_some() { "proc_pid_rusage+ps" } else { "ps" },
    }));

    let control = ControlClient::connect(&socket_path, &options.token).await?;
    if trace_enabled() {
        eprintln!(
            "session_bench: control connected at {:?}",
            started_at.elapsed()
        );
    }
    let sessions: Vec<String> = (0..options.concurrency)
        .map(|index| format!("bench-s{index:03}"))
        .collect();
    for session in &sessions {
        control.seed(session, &seed_json(session)?).await?;
    }
    if trace_enabled() {
        eprintln!("session_bench: seeded at {:?}", started_at.elapsed());
    }

    let mut watchers = Vec::with_capacity(sessions.len());
    for session in &sessions {
        watchers.push(Watcher::start(ready_port, &options.token, session).await?);
    }
    for watcher in &mut watchers {
        watcher.wait_ready(Duration::from_secs(10)).await?;
    }
    if trace_enabled() {
        eprintln!(
            "session_bench: watchers ready at {:?}",
            started_at.elapsed()
        );
    }
    let mut sessions: Vec<BenchSession> = sessions
        .into_iter()
        .zip(watchers)
        .map(|(id, watcher)| BenchSession {
            id,
            watcher,
            first_submit: None,
            last_terminal: None,
        })
        .collect();

    let mut latencies: Vec<(usize, f64)> = Vec::new();
    let mut queued_runs = 0usize;
    let mut statuses: BTreeMap<String, usize> = BTreeMap::new();
    let mut errors: Vec<String> = Vec::new();
    let wall_started = Instant::now();
    if trace_enabled() {
        eprintln!("session_bench: setup done at {:?}", started_at.elapsed());
    }
    
    
    
    
    let mut round = 0usize;
    loop {
        if let Some(duration) = options.duration {
            if wall_started.elapsed() >= duration {
                break;
            }
        } else if round >= options.rounds {
            break;
        }
        let results = futures_util::future::join_all(
            sessions
                .iter_mut()
                .map(|session| session.run_round(&control, &provider_base, &workspace, round)),
        )
        .await;
        for (session, result) in sessions.iter().zip(results) {
            match result {
                Ok((latency, status, queued)) => {
                    latencies.push((round, latency.as_secs_f64() * 1000.0));
                    if queued {
                        queued_runs += 1;
                    }
                    *statuses.entry(status.clone()).or_insert(0) += 1;
                    if status != "completed" {
                        errors.push(format!("{} round {round} settled as {status}", session.id));
                    }
                    emit.json(json!({
                        "type": "bench_run",
                        "schema": 1,
                        "concurrency": options.concurrency,
                        "round": round,
                        "session": session.id,
                        "latency_ms": round_ms(latency.as_secs_f64() * 1000.0),
                        "terminal_status": status,
                        "queued": queued,
                    }));
                }
                Err(error) => {
                    errors.push(format!("{} round {round}: {error}", session.id));
                }
            }
        }
        round += 1;
    }
    let wall = wall_started.elapsed();
    if options.self_check_failure {
        errors.push("self-check: injected failure".to_owned());
    }
    if trace_enabled() {
        eprintln!("session_bench: rounds done in {wall:?}");
    }

    tokio::time::sleep(options.settle).await;
    let settled_sample = sampler.snapshot();
    let samples = sampler.stop();
    if trace_enabled() {
        eprintln!(
            "session_bench: settle+sampler done at {:?}",
            started_at.elapsed()
        );
    }
    let sidecar_alive = sidecar.is_alive();
    let children = sidecar.children().unwrap_or_default();
    let process_count = usize::from(sidecar_alive);
    let storage_engine = detect_engine(&store_root);
    if storage_engine != "v3" {
        errors.push(format!(
            "the sidecar ran the {storage_engine} store engine; set the store root under a `v3` data root"
        ));
    }
    let process_check = if process_count == 1 && children == 0 {
        "one sidecar process, no child processes"
    } else {
        "unexpected process layout"
    };
    if process_count != 1 {
        errors.push(format!(
            "expected exactly one sidecar process, observed {process_count}"
        ));
    }

    
    
    
    
    let per_session: Vec<f64> = sessions
        .iter()
        .filter_map(
            |session| match (session.first_submit, session.last_terminal) {
                (Some(first), Some(last)) => Some(last.duration_since(first).as_secs_f64()),
                _ => None,
            },
        )
        .collect();
    let runs_per_session = if sessions.is_empty() {
        0.0
    } else {
        latencies.len() as f64 / sessions.len() as f64
    };
    let per_session_throughput = if per_session.is_empty() || runs_per_session == 0.0 {
        0.0
    } else {
        runs_per_session / (per_session.iter().sum::<f64>() / per_session.len() as f64)
    };

    let mut all_latencies: Vec<f64> = latencies.iter().map(|(_, ms)| *ms).collect();
    let mut warm_latencies: Vec<f64> = latencies
        .iter()
        .filter(|(round, _)| *round > 0)
        .map(|(_, ms)| *ms)
        .collect();
    all_latencies
        .sort_by(|left, right| left.partial_cmp(right).unwrap_or(std::cmp::Ordering::Equal));
    warm_latencies
        .sort_by(|left, right| left.partial_cmp(right).unwrap_or(std::cmp::Ordering::Equal));
    
    
    
    let concurrency = options.concurrency as f64;
    let rss_per_session = idle_sample
        .filter(|_| samples.rss_peak_kib > 0)
        .map(|idle| {
            round2(samples.rss_peak_kib.saturating_sub(idle.rss_kib) as f64 / 1024.0 / concurrency)
        });
    let footprint_per_session = match (
        samples.peak_footprint_bytes,
        idle_sample.and_then(|sample| sample.footprint_bytes),
    ) {
        (Some(peak), Some(idle)) => Some(round2(
            peak.saturating_sub(idle) as f64 / 1048576.0 / concurrency,
        )),
        _ => None,
    };
    let soak_overrun = options
        .duration
        .map(|duration| round_ms(wall.saturating_sub(duration).as_secs_f64() * 1000.0));
    let failure_count = errors.len();
    let summary = json!({
        "type": "bench_summary",
        "schema": 1,
        "concurrency": options.concurrency,
        "rounds": options.rounds,
        "duration_secs": options.duration.map(|duration| duration.as_secs()),
        "rounds_completed": round,
        "soak_elapsed_ms": round_ms(wall.as_secs_f64() * 1000.0),
        "soak_overrun_ms": soak_overrun,
        "total_runs": latencies.len() + errors.len(),
        "completed_runs": latencies.len(),
        "queued_runs": queued_runs,
        "wall_ms": round_ms(wall.as_secs_f64() * 1000.0),
        "startup_ms": round_ms(startup.as_secs_f64() * 1000.0),
        "latency_ms": latency_summary(&all_latencies),
        "latency_warm_ms": latency_summary(&warm_latencies),
        "runs_per_s": if wall.as_secs_f64() > 0.0 { round2(latencies.len() as f64 / wall.as_secs_f64()) } else { 0.0 },
        "per_session_runs_per_s": round2(per_session_throughput),
        "provider_requests": provider_requests.load(Ordering::SeqCst),
        "terminal_statuses": statuses,
        "rss_idle_mib": idle_sample.map(|sample| sample.rss_mib()),
        "rss_peak_mib": round2(samples.rss_peak_kib as f64 / 1024.0),
        "rss_stable_mib": settled_sample.map(|sample| sample.rss_mib()),
        "rss_per_session_mib": rss_per_session,
        "per_session_basis": "(peak - idle) / concurrency; one process serves every task, so the OS cannot attribute memory to one session",
        "rss_samples": samples.rss_samples,
        "rss_source": if samples.sampler_used { "proc_pid_rusage+ps" } else { "ps" },
        "footprint_idle_mib": idle_sample
            .and_then(|sample| sample.footprint_bytes)
            .map(|bytes| round2(bytes as f64 / 1048576.0)),
        "footprint_peak_mib": samples.peak_footprint_bytes.map(|bytes| round2(bytes as f64 / 1048576.0)),
        "footprint_stable_mib": samples.footprint_bytes.map(|bytes| round2(bytes as f64 / 1048576.0)),
        "footprint_per_session_mib": footprint_per_session,
        "threads_peak": samples.threads_peak,
        "proc_sampler": samples.sampler_used,
        "sidecar_processes": process_count,
        "sidecar_children": children,
        "sidecar_alive": sidecar_alive,
        "storage_engine": storage_engine,
        "process_check": process_check,
        "tokio_tasks": Value::Null,
        "tokio_tasks_reason": TOKIO_TASKS_REASON,
        "bench_process_tokio_tasks": bench_process_tasks(),
        "errors": errors,
    });
    emit.json(summary);

    let trace_started = Instant::now();
    let _ = sidecar.stop();
    if trace_enabled() {
        eprintln!(
            "session_bench: sidecar stopped in {:?}",
            trace_started.elapsed()
        );
    }
    provider_task.abort();
    if !options.keep {
        let _ = std::fs::remove_dir_all(&scratch);
    } else {
        eprintln!("session_bench: kept {}", scratch.display());
    }
    if trace_enabled() {
        eprintln!("session_bench: total run {:?}", started_at.elapsed());
    }
    if options.require_all_completed && failure_count > 0 {
        return Err(format!(
            "{failure_count} run(s) or invariant checks failed; see `errors` in the bench_summary line"
        ));
    }
    Ok(())
}

fn trace_enabled() -> bool {
    std::env::var("SYNAX_BENCH_TRACE").as_deref() == Ok("1")
}






fn detect_engine(store_root: &Path) -> &'static str {
    let Some(sidecar_dir) = store_root.parent() else {
        return "unknown";
    };
    let sessions = sidecar_dir.join("sessions");
    let Ok(shards) = std::fs::read_dir(&sessions) else {
        return "v2";
    };
    for shard in shards.flatten() {
        let Ok(entries) = std::fs::read_dir(shard.path()) else {
            continue;
        };
        for entry in entries.flatten() {
            if entry.path().join("meta.json").is_file() {
                return "v3";
            }
        }
    }
    "v2"
}










const TOKIO_TASKS_REASON: &str = "not observable in the spawned production sidecar: tokio RuntimeMetrics::num_alive_tasks requires the tokio_unstable cfg inside that process; no production diagnostics were added in M4";

#[cfg(tokio_unstable)]
#[allow(unexpected_cfgs)]
fn bench_process_tasks() -> Value {
    json!(
        u64::try_from(
            tokio::runtime::Handle::current()
                .metrics()
                .num_alive_tasks()
        )
        .unwrap_or(u64::MAX)
    )
}

#[cfg(not(tokio_unstable))]
#[allow(unexpected_cfgs)]
fn bench_process_tasks() -> Value {
    Value::Null
}

fn make_scratch(options: &Options) -> Result<PathBuf, String> {
    if let Some(root) = &options.store_root {
        if let Some(parent) = root.parent() {
            std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
    }
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|value| value.as_nanos())
        .unwrap_or(0);
    let scratch = std::env::temp_dir().join(format!(
        "synax-session-bench-{}-{nonce}",
        std::process::id()
    ));
    std::fs::create_dir_all(&scratch).map_err(|error| error.to_string())?;
    Ok(scratch)
}

#[cfg(unix)]
fn short_socket_path() -> PathBuf {
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|value| value.as_nanos() as u64)
        .unwrap_or(0);
    
    PathBuf::from(format!(
        "/tmp/synax-bench-{}-{nonce:x}.sock",
        std::process::id()
    ))
}

#[cfg(not(unix))]
fn short_socket_path() -> PathBuf {
    PathBuf::from("session-bench.sock")
}








async fn start_provider(
    delay: Duration,
) -> Result<(SocketAddr, Arc<AtomicU64>, tokio::task::JoinHandle<()>), String> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|error| error.to_string())?;
    let address = listener.local_addr().map_err(|error| error.to_string())?;
    let requests = Arc::new(AtomicU64::new(0));
    let counter = Arc::clone(&requests);
    let task = tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            let counter = Arc::clone(&counter);
            tokio::spawn(async move {
                if read_http_request(&mut socket).await.is_none() {
                    return;
                }
                counter.fetch_add(1, Ordering::SeqCst);
                if !delay.is_zero() {
                    tokio::time::sleep(delay).await;
                }
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    TEXT_SSE.len(),
                    TEXT_SSE
                );
                let _ = socket.write_all(response.as_bytes()).await;
                let _ = socket.flush().await;
                let _ = socket.shutdown().await;
            });
        }
    });
    Ok((address, requests, task))
}



async fn read_http_request(socket: &mut TcpStream) -> Option<Vec<u8>> {
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 4096];
    let body_start = loop {
        let read = socket.read(&mut chunk).await.ok()?;
        if read == 0 {
            return None;
        }
        buffer.extend_from_slice(&chunk[..read]);
        if let Some(index) = buffer.windows(4).position(|window| window == b"\r\n\r\n") {
            break index + 4;
        }
    };
    let headers = String::from_utf8_lossy(&buffer[..body_start]);
    let length = headers
        .lines()
        .find_map(|line| {
            let (name, value) = line.split_once(':')?;
            if !name.eq_ignore_ascii_case("content-length") {
                return None;
            }
            value.trim().parse::<usize>().ok()
        })
        .unwrap_or(0);
    while buffer.len() < body_start + length {
        let read = socket.read(&mut chunk).await.ok()?;
        if read == 0 {
            return None;
        }
        buffer.extend_from_slice(&chunk[..read]);
    }
    Some(buffer[body_start..body_start + length].to_vec())
}





struct Sidecar {
    child: Child,
    stdout_lines: Arc<Mutex<Vec<String>>>,
    ready: Arc<Mutex<Option<Value>>>,
}

impl Sidecar {
    fn spawn(options: &Options, store_root: &Path, socket_path: &Path) -> Result<Self, String> {
        let _ = std::fs::remove_file(socket_path);
        let log_dir = socket_path
            .parent()
            .map(|root| root.join("logs"))
            .unwrap_or_else(|| PathBuf::from("logs"));
        std::fs::create_dir_all(&log_dir).map_err(|error| error.to_string())?;
        let mut command = Command::new(&options.sidecar_bin);
        command
            .env("SYNAX_RUNTIME_SIDECAR_TOKEN", &options.token)
            .env("SYNAX_RUNTIME_SIDECAR_SOCKET", socket_path)
            .env("SYNAX_RUNTIME_SIDECAR_PORT", "0")
            .env("SYNAX_RUNTIME_PROVIDER_PORT", "0")
            .env("SYNAX_RUNTIME_STORE_PATH", store_root)
            .env("SYNAX_RUNTIME_LOG_DIR", &log_dir)
            .env("SYNAX_RUNTIME_TICKET_SECRET", "bench-ticket-secret")
            .env("SYNAX_IMPORT_V2", "0")
            .env("LOG_LEVEL", "warn")
            .env("RUST_LOG", "off,synax_runtime_sidecar=warn")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = command
            .spawn()
            .map_err(|error| format!("cannot start {}: {error}", options.sidecar_bin.display()))?;
        let stdout_lines = Arc::new(Mutex::new(Vec::new()));
        let ready = Arc::new(Mutex::new(None));

        let stdout = child.stdout.take().ok_or("sidecar stdout is not piped")?;
        let lines = Arc::clone(&stdout_lines);
        let ready_slot = Arc::clone(&ready);
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                if let Some(payload) = line.strip_prefix("SYNAX_RUNTIME_READY:") {
                    if let Ok(value) = serde_json::from_str::<Value>(payload) {
                        *ready_slot.lock().expect("ready slot") = Some(value);
                    }
                }
                let mut lines = lines.lock().expect("stdout lines");
                if lines.len() < 200 {
                    lines.push(line);
                }
            }
        });
        let stderr = child.stderr.take().ok_or("sidecar stderr is not piped")?;
        let errors = Arc::clone(&stdout_lines);
        std::thread::spawn(move || {
            for line in BufReader::new(stderr).lines() {
                let Ok(line) = line else { break };
                let mut lines = errors.lock().expect("stderr lines");
                if lines.len() < 200 {
                    lines.push(line);
                }
            }
        });
        Ok(Self {
            child,
            stdout_lines,
            ready,
        })
    }

    fn pid(&self) -> Option<u32> {
        self.child.id().into()
    }

    fn is_alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    fn wait_ready(&mut self, timeout: Duration) -> Result<Value, String> {
        let deadline = Instant::now() + timeout;
        loop {
            if let Some(value) = self.ready.lock().expect("ready slot").clone() {
                return Ok(value);
            }
            if let Ok(Some(status)) = self.child.try_wait() {
                let log = self.stdout_lines.lock().expect("sidecar log").join("\n");
                return Err(format!("sidecar exited before ready ({status}):\n{log}"));
            }
            if Instant::now() >= deadline {
                return Err("sidecar did not report ready within 60s".to_owned());
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    
    
    fn children(&self) -> Result<usize, String> {
        let Some(pid) = self.pid() else {
            return Ok(0);
        };
        let output = Command::new("ps")
            .args(["-axo", "pid=,ppid="])
            .output()
            .map_err(|error| error.to_string())?;
        let text = String::from_utf8_lossy(&output.stdout);
        let table: Vec<(u32, u32)> = text
            .lines()
            .filter_map(|line| {
                let mut parts = line.split_whitespace();
                Some((parts.next()?.parse().ok()?, parts.next()?.parse().ok()?))
            })
            .collect();
        let mut children = 0usize;
        let mut frontier = vec![pid];
        while let Some(parent) = frontier.pop() {
            for (child, ppid) in &table {
                if *ppid == parent {
                    children += 1;
                    frontier.push(*child);
                }
            }
        }
        Ok(children)
    }

    fn stop(&mut self) -> Result<(), String> {
        let Some(pid) = self.pid() else {
            return Ok(());
        };
        
        
        let _ = Command::new("kill")
            .args(["-TERM", &pid.to_string()])
            .status();
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            match self.child.try_wait() {
                Ok(Some(_)) => return Ok(()),
                Ok(None) => std::thread::sleep(Duration::from_millis(20)),
                Err(error) => return Err(error.to_string()),
            }
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
        Ok(())
    }
}

impl Drop for Sidecar {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}





#[derive(Clone, Copy, Debug)]
struct Sample {
    rss_kib: u64,
    footprint_bytes: Option<u64>,
    threads: Option<u32>,
}

impl Sample {
    fn rss_mib(self) -> f64 {
        round2(self.rss_kib as f64 / 1024.0)
    }
}

struct Samples {
    rss_peak_kib: u64,
    rss_samples: u64,
    footprint_bytes: Option<u64>,
    peak_footprint_bytes: Option<u64>,
    threads_peak: Option<u32>,
    sampler_used: bool,
}



struct RssSampler {
    pid: u32,
    stop: Arc<AtomicBool>,
    rss_peak_kib: Arc<AtomicU64>,
    rss_samples: Arc<AtomicU64>,
    last: Arc<Mutex<Option<Sample>>>,
    footprint_last: Arc<AtomicU64>,
    footprint_peak: Arc<AtomicU64>,
    footprint_seen: Arc<AtomicBool>,
    threads_peak: Arc<AtomicU64>,
    sampler_child: Option<Child>,
    monitor: Option<std::thread::JoinHandle<()>>,
    sampler_reader: Option<std::thread::JoinHandle<()>>,
}

impl RssSampler {
    fn start(pid: u32, interval: Duration, sampler: Option<&Path>) -> Result<Self, String> {
        let stop = Arc::new(AtomicBool::new(false));
        let rss_peak_kib = Arc::new(AtomicU64::new(0));
        let rss_samples = Arc::new(AtomicU64::new(0));
        let last = Arc::new(Mutex::new(None));
        let footprint_last = Arc::new(AtomicU64::new(0));
        let footprint_peak = Arc::new(AtomicU64::new(0));
        let footprint_seen = Arc::new(AtomicBool::new(false));
        let threads_peak = Arc::new(AtomicU64::new(0));

        
        
        let monitor = if sampler.is_none() {
            let stop = Arc::clone(&stop);
            let rss_peak_kib = Arc::clone(&rss_peak_kib);
            let rss_samples = Arc::clone(&rss_samples);
            let last = Arc::clone(&last);
            Some(std::thread::spawn(move || {
                while !stop.load(Ordering::Relaxed) {
                    if let Some(sample) = read_rss(pid) {
                        rss_peak_kib.fetch_max(sample.rss_kib, Ordering::Relaxed);
                        rss_samples.fetch_add(1, Ordering::Relaxed);
                        let mut last = last.lock().expect("rss last");
                        let mut merged = last.unwrap_or(sample);
                        merged.rss_kib = sample.rss_kib;
                        *last = Some(merged);
                    }
                    
                    
                    let deadline = Instant::now() + interval;
                    while !stop.load(Ordering::Relaxed) && Instant::now() < deadline {
                        std::thread::sleep(Duration::from_millis(20).min(interval));
                    }
                }
            }))
        } else {
            None
        };

        let mut sampler_child = None;
        let mut sampler_reader = None;
        if let Some(binary) = sampler {
            let mut child = Command::new(binary)
                .arg(pid.to_string())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|error| format!("cannot start sampler {}: {error}", binary.display()))?;
            let stdout = child.stdout.take().ok_or("sampler stdout is not piped")?;
            let footprint_last = Arc::clone(&footprint_last);
            let footprint_peak = Arc::clone(&footprint_peak);
            let footprint_seen = Arc::clone(&footprint_seen);
            let threads_peak = Arc::clone(&threads_peak);
            let rss_peak_kib = Arc::clone(&rss_peak_kib);
            let rss_samples = Arc::clone(&rss_samples);
            let last = Arc::clone(&last);
            sampler_reader = Some(std::thread::spawn(move || {
                for line in BufReader::new(stdout).lines() {
                    let Ok(line) = line else { break };
                    let Ok(value) = serde_json::from_str::<Value>(&line) else {
                        continue;
                    };
                    rss_samples.fetch_add(1, Ordering::Relaxed);
                    if let Some(footprint) = value["footprint"].as_u64() {
                        footprint_last.store(footprint, Ordering::Relaxed);
                        footprint_seen.store(true, Ordering::Relaxed);
                    }
                    if let Some(peak) = value["peakFootprint"].as_u64() {
                        footprint_peak.fetch_max(peak, Ordering::Relaxed);
                    }
                    if let Some(threads) = value["threads"].as_u64() {
                        threads_peak.fetch_max(threads, Ordering::Relaxed);
                    }
                    if let Some(resident) = value["resident"].as_u64() {
                        rss_peak_kib.fetch_max(resident / 1024, Ordering::Relaxed);
                        let mut last = last.lock().expect("rss last");
                        let mut sample = last.unwrap_or(Sample {
                            rss_kib: resident / 1024,
                            footprint_bytes: None,
                            threads: None,
                        });
                        sample.rss_kib = resident / 1024;
                        sample.footprint_bytes = value["footprint"].as_u64();
                        sample.threads = value["threads"].as_u64().map(|value| value as u32);
                        *last = Some(sample);
                    }
                }
            }));
            sampler_child = Some(child);
        }

        Ok(Self {
            pid,
            stop,
            rss_peak_kib,
            rss_samples,
            last,
            footprint_last,
            footprint_peak,
            footprint_seen,
            threads_peak,
            sampler_child,
            monitor,
            sampler_reader,
        })
    }

    fn snapshot(&self) -> Option<Sample> {
        if let Some(sample) = *self.last.lock().expect("rss last") {
            return Some(sample);
        }
        
        read_rss(self.pid)
    }

    
    
    
    
    
    
    fn wait_first_sample(&self, timeout: Duration) -> Option<Sample> {
        let deadline = Instant::now() + timeout;
        loop {
            if let Some(sample) = *self.last.lock().expect("rss last")
                && (sample.footprint_bytes.is_some() || self.sampler_reader.is_none())
            {
                return Some(sample);
            }
            if Instant::now() >= deadline {
                return self.snapshot();
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    fn stop(self) -> Samples {
        let sampler_used = self.sampler_reader.is_some();
        self.stop.store(true, Ordering::Relaxed);
        if let Some(mut child) = self.sampler_child {
            let _ = child.kill();
            let _ = child.wait();
        }
        if let Some(handle) = self.monitor {
            let _ = handle.join();
        }
        if let Some(handle) = self.sampler_reader {
            let _ = handle.join();
        }
        let seen = self.footprint_seen.load(Ordering::Relaxed);
        Samples {
            rss_peak_kib: self.rss_peak_kib.load(Ordering::Relaxed),
            rss_samples: self.rss_samples.load(Ordering::Relaxed),
            footprint_bytes: seen.then(|| self.footprint_last.load(Ordering::Relaxed)),
            peak_footprint_bytes: seen.then(|| self.footprint_peak.load(Ordering::Relaxed)),
            threads_peak: (self.threads_peak.load(Ordering::Relaxed) > 0)
                .then(|| self.threads_peak.load(Ordering::Relaxed) as u32),
            sampler_used,
        }
    }
}

fn read_rss(pid: u32) -> Option<Sample> {
    let output = Command::new("ps")
        .args(["-o", "rss=", "-p", &pid.to_string()])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let rss_kib = String::from_utf8_lossy(&output.stdout)
        .split_whitespace()
        .next()?
        .parse::<u64>()
        .ok()?;
    Some(Sample {
        rss_kib,
        footprint_bytes: None,
        threads: None,
    })
}








#[cfg(unix)]
struct ControlClient {
    writer: tokio::sync::Mutex<tokio::net::unix::OwnedWriteHalf>,
    pending: Arc<Mutex<HashMap<String, oneshot::Sender<WireEnvelope>>>>,
}

#[cfg(unix)]
impl ControlClient {
    async fn connect(path: &Path, token: &str) -> Result<Self, String> {
        let started = Instant::now();
        let mut last_error = String::new();
        let mut stream = None;
        for _ in 0..100 {
            match UnixStream::connect(path).await {
                Ok(value) => {
                    stream = Some(value);
                    break;
                }
                Err(error) => {
                    last_error = error.to_string();
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
            }
        }
        if trace_enabled() {
            eprintln!("session_bench: uds connected in {:?}", started.elapsed());
        }
        let stream =
            stream.ok_or_else(|| format!("cannot connect to {}: {last_error}", path.display()))?;
        let (mut reader, mut writer) = stream.into_split();
        let hello = WireEnvelope {
            request_id: String::new(),
            session_id: String::new(),
            epoch: 0,
            revision: 0,
            body: Some(wire_envelope::Body::Hello(WireHello {
                client_id: "session-bench".to_owned(),
                token: token.to_owned(),
            })),
        };
        write_wire(&mut writer, &hello).await?;
        let hello_written = Instant::now();
        let ready = read_wire(&mut reader).await?;
        if trace_enabled() {
            eprintln!(
                "session_bench: hello answered in {:?}",
                hello_written.elapsed()
            );
        }
        match ready.body {
            Some(wire_envelope::Body::Ready(ready)) => {
                if ready.protocol != "synax.runtime.v2" {
                    return Err(format!("unexpected protocol {}", ready.protocol));
                }
            }
            Some(wire_envelope::Body::Error(error)) => {
                return Err(format!("hello rejected: {} {}", error.code, error.message));
            }
            _ => return Err("control hello did not answer with ready".to_owned()),
        }
        let pending: Arc<Mutex<HashMap<String, oneshot::Sender<WireEnvelope>>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let reader_pending = Arc::clone(&pending);
        tokio::spawn(async move {
            loop {
                match read_wire(&mut reader).await {
                    Ok(envelope) => {
                        let sender = reader_pending
                            .lock()
                            .expect("control pending")
                            .remove(&envelope.request_id);
                        if let Some(sender) = sender {
                            let _ = sender.send(envelope);
                        }
                    }
                    Err(_) => break,
                }
            }
            
            
            reader_pending.lock().expect("control pending").clear();
        });
        Ok(Self {
            writer: tokio::sync::Mutex::new(writer),
            pending,
        })
    }

    async fn request(
        &self,
        session_id: &str,
        request_id: &str,
        body: wire_envelope::Body,
    ) -> Result<WireEnvelope, String> {
        let (sender, receiver) = oneshot::channel();
        self.pending
            .lock()
            .expect("control pending")
            .insert(request_id.to_owned(), sender);
        let envelope = WireEnvelope {
            request_id: request_id.to_owned(),
            session_id: session_id.to_owned(),
            epoch: 0,
            revision: 0,
            body: Some(body),
        };
        if let Err(error) = write_wire(&mut *self.writer.lock().await, &envelope).await {
            self.pending
                .lock()
                .expect("control pending")
                .remove(request_id);
            return Err(error);
        }
        let response = receiver
            .await
            .map_err(|_| format!("control connection closed before {request_id} answered"))?;
        match response.body {
            Some(wire_envelope::Body::Error(error)) => Err(format!(
                "{request_id} failed: {} {}",
                error.code, error.message
            )),
            _ => Ok(response),
        }
    }

    async fn seed(&self, session_id: &str, seed: &[u8]) -> Result<(), String> {
        self.request(
            session_id,
            &format!("seed:{session_id}"),
            wire_envelope::Body::SeedUi(WireSeedUi {
                session_json: seed.to_vec(),
            }),
        )
        .await?;
        Ok(())
    }

    async fn snapshot(&self, session_id: &str) -> Result<(u64, u64), String> {
        let response = self
            .request(
                session_id,
                &format!("snapshot:{session_id}"),
                wire_envelope::Body::Snapshot(WireSnapshot {}),
            )
            .await?;
        match response.body {
            Some(wire_envelope::Body::SnapshotResponse(snapshot)) => {
                Ok((snapshot.epoch, snapshot.revision))
            }
            _ => Err(format!(
                "session {session_id} snapshot has an unexpected body"
            )),
        }
    }

    async fn submit(
        &self,
        session_id: &str,
        request_id: &str,
        payload: &Value,
    ) -> Result<Value, String> {
        let response = self
            .request(
                session_id,
                request_id,
                wire_envelope::Body::ControlCommand(WireControlCommand {
                    operation: "session_submit".to_owned(),
                    payload: serde_json::to_vec(payload).map_err(|error| error.to_string())?,
                }),
            )
            .await?;
        let bytes = match response.body {
            Some(wire_envelope::Body::ControlState(state)) => state.state_json,
            _ => return Err("session_submit returned an unexpected body".to_owned()),
        };
        serde_json::from_slice(&bytes).map_err(|error| format!("submit receipt: {error}"))
    }
}

#[cfg(unix)]
async fn write_wire(
    writer: &mut tokio::net::unix::OwnedWriteHalf,
    envelope: &WireEnvelope,
) -> Result<(), String> {
    let bytes = encode_wire(envelope);
    let length = u32::try_from(bytes.len()).map_err(|_| "frame too large".to_owned())?;
    writer
        .write_u32(length)
        .await
        .map_err(|error| error.to_string())?;
    writer
        .write_all(&bytes)
        .await
        .map_err(|error| error.to_string())?;
    writer.flush().await.map_err(|error| error.to_string())
}

#[cfg(unix)]
async fn read_wire(reader: &mut tokio::net::unix::OwnedReadHalf) -> Result<WireEnvelope, String> {
    let length = reader.read_u32().await.map_err(|error| error.to_string())? as usize;
    let mut bytes = vec![0u8; length];
    reader
        .read_exact(&mut bytes)
        .await
        .map_err(|error| error.to_string())?;
    decode_wire(&bytes).map_err(|error| format!("control frame: {error}"))
}

#[cfg(not(unix))]
struct ControlClient;

#[cfg(not(unix))]
impl ControlClient {
    async fn connect(_path: &Path, _token: &str) -> Result<Self, String> {
        Err("session_bench drives the sidecar over a Unix domain socket; Windows Named Pipes are not implemented in this example".to_owned())
    }

    async fn seed(&self, _session_id: &str, _seed: &[u8]) -> Result<(), String> {
        Err("unsupported platform".to_owned())
    }

    async fn snapshot(&self, _session_id: &str) -> Result<(u64, u64), String> {
        Err("unsupported platform".to_owned())
    }

    async fn submit(
        &self,
        _session_id: &str,
        _request_id: &str,
        _payload: &Value,
    ) -> Result<Value, String> {
        Err("unsupported platform".to_owned())
    }
}





struct FinishedRun {
    run_id: String,
    status: String,
}

struct Watcher {
    finished: mpsc::UnboundedReceiver<FinishedRun>,
    ready: oneshot::Receiver<Result<(), String>>,
    task: tokio::task::JoinHandle<()>,
}

impl Watcher {
    async fn start(port: u16, token: &str, session_id: &str) -> Result<Self, String> {
        let (finished_tx, finished) = mpsc::unbounded_channel();
        let (ready_tx, ready) = oneshot::channel();
        let session = session_id.to_owned();
        let token = token.to_owned();
        let task = tokio::spawn(async move {
            let outcome = watch(port, &token, &session, finished_tx, ready_tx).await;
            if let Err(error) = outcome {
                eprintln!("session_bench: watcher for {session} failed: {error}");
            }
        });
        Ok(Self {
            finished,
            ready,
            task,
        })
    }

    async fn wait_ready(&mut self, timeout: Duration) -> Result<(), String> {
        match tokio::time::timeout(timeout, &mut self.ready).await {
            Ok(Ok(Ok(()))) => Ok(()),
            Ok(Ok(Err(error))) => Err(error),
            Ok(Err(_)) => Err("subscription ended before it was ready".to_owned()),
            Err(_) => Err("subscription did not become ready".to_owned()),
        }
    }

    async fn next_finished(&mut self) -> Option<FinishedRun> {
        self.finished.recv().await
    }
}

impl Drop for Watcher {
    fn drop(&mut self) {
        self.task.abort();
    }
}

async fn watch(
    port: u16,
    token: &str,
    session_id: &str,
    finished: mpsc::UnboundedSender<FinishedRun>,
    ready: oneshot::Sender<Result<(), String>>,
) -> Result<(), String> {
    let mut socket = WsClient::connect(port).await?;
    let hello = WireEnvelope {
        request_id: String::new(),
        session_id: String::new(),
        epoch: 0,
        revision: 0,
        body: Some(wire_envelope::Body::Hello(WireHello {
            client_id: format!("bench-watch-{session_id}"),
            token: token.to_owned(),
        })),
    };
    socket.send_binary(&encode_wire(&hello)).await?;
    let reply = socket
        .next_message()
        .await?
        .ok_or_else(|| "websocket closed during hello".to_owned())?;
    let envelope = decode_wire(&reply).map_err(|error| error.to_string())?;
    if !matches!(envelope.body, Some(wire_envelope::Body::Ready(_))) {
        return Err("websocket hello did not answer with ready".to_owned());
    }
    let request_id = format!("subscribe:{session_id}");
    let subscribe = WireEnvelope {
        request_id: request_id.clone(),
        session_id: session_id.to_owned(),
        epoch: 0,
        revision: 0,
        body: Some(wire_envelope::Body::Subscribe(WireSubscribe { after: 0 })),
    };
    socket.send_binary(&encode_wire(&subscribe)).await?;
    let mut ready = Some(ready);
    loop {
        let Some(bytes) = socket.next_message().await? else {
            return Ok(());
        };
        let envelope = decode_wire(&bytes).map_err(|error| error.to_string())?;
        match envelope.body {
            Some(wire_envelope::Body::SnapshotResponse(_)) => {
                if let Some(sender) = ready.take() {
                    let _ = sender.send(Ok(()));
                }
            }
            Some(wire_envelope::Body::EventBatch(WireEventBatch { events })) => {
                for event in events {
                    if !event.ephemeral {
                        let credit = WireEnvelope {
                            request_id: request_id.clone(),
                            session_id: session_id.to_owned(),
                            epoch: 0,
                            revision: 0,
                            body: Some(wire_envelope::Body::Credit(WireCredit {
                                through_sequence: event.sequence,
                            })),
                        };
                        socket.send_binary(&encode_wire(&credit)).await?;
                    }
                    if event.kind != "run_finished" {
                        continue;
                    }
                    let payload: Value =
                        serde_json::from_slice(&event.payload).unwrap_or(Value::Null);
                    let run_id = payload["chunk"]["runId"]
                        .as_str()
                        .or_else(|| payload["chunk"]["run"]["id"].as_str())
                        .unwrap_or_default();
                    let status = payload["chunk"]["run"]["status"]
                        .as_str()
                        .unwrap_or("unknown")
                        .to_owned();
                    if finished
                        .send(FinishedRun {
                            run_id: run_id.to_owned(),
                            status,
                        })
                        .is_err()
                    {
                        return Ok(());
                    }
                }
            }
            Some(wire_envelope::Body::Error(error)) => {
                if let Some(sender) = ready.take() {
                    let _ = sender.send(Err(format!(
                        "subscription error: {} {}",
                        error.code, error.message
                    )));
                }
                return Err(format!(
                    "subscription error: {} {}",
                    error.code, error.message
                ));
            }
            _ => {}
        }
    }
}









struct WsClient {
    stream: TcpStream,
    fragments: Vec<u8>,
}

impl WsClient {
    async fn connect(port: u16) -> Result<Self, String> {
        let mut stream = TcpStream::connect(("127.0.0.1", port))
            .await
            .map_err(|error| error.to_string())?;
        let key_bytes = uuid::Uuid::new_v4().into_bytes();
        let key = base64::engine::general_purpose::STANDARD.encode(key_bytes);
        let request = format!(
            "GET /runtime HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n"
        );
        stream
            .write_all(request.as_bytes())
            .await
            .map_err(|error| error.to_string())?;
        let mut response = Vec::new();
        let mut byte = [0u8; 1];
        loop {
            stream
                .read_exact(&mut byte)
                .await
                .map_err(|error| error.to_string())?;
            response.push(byte[0]);
            if response.ends_with(b"\r\n\r\n") {
                break;
            }
            if response.len() > 16 * 1024 {
                return Err("websocket upgrade response is too large".to_owned());
            }
        }
        let head = String::from_utf8_lossy(&response);
        if !head.starts_with("HTTP/1.1 101") {
            return Err(format!(
                "websocket upgrade refused: {}",
                head.lines().next().unwrap_or_default()
            ));
        }
        Ok(Self {
            stream,
            fragments: Vec::new(),
        })
    }

    async fn send_binary(&mut self, payload: &[u8]) -> Result<(), String> {
        self.send_frame(0x2, payload).await
    }

    async fn send_frame(&mut self, opcode: u8, payload: &[u8]) -> Result<(), String> {
        let mut frame = Vec::with_capacity(payload.len() + 14);
        frame.push(0x80 | opcode);
        let mask = uuid::Uuid::new_v4().into_bytes();
        let mask = [mask[0], mask[1], mask[2], mask[3]];
        let length = payload.len();
        if length < 126 {
            frame.push(0x80 | length as u8);
        } else if length <= u16::MAX as usize {
            frame.push(0x80 | 126);
            frame.extend_from_slice(&(length as u16).to_be_bytes());
        } else {
            frame.push(0x80 | 127);
            frame.extend_from_slice(&(length as u64).to_be_bytes());
        }
        frame.extend_from_slice(&mask);
        frame.extend(
            payload
                .iter()
                .enumerate()
                .map(|(index, byte)| byte ^ mask[index % 4]),
        );
        self.stream
            .write_all(&frame)
            .await
            .map_err(|error| error.to_string())?;
        self.stream.flush().await.map_err(|error| error.to_string())
    }

    async fn next_message(&mut self) -> Result<Option<Vec<u8>>, String> {
        loop {
            let (fin, opcode, payload) = match self.read_frame().await? {
                Some(frame) => frame,
                None => return Ok(None),
            };
            match opcode {
                0x2 => {
                    self.fragments = payload;
                    if fin {
                        return Ok(Some(std::mem::take(&mut self.fragments)));
                    }
                }
                0x0 => {
                    self.fragments.extend_from_slice(&payload);
                    if self.fragments.len() > MAX_WS_MESSAGE {
                        return Err("websocket message exceeds the local limit".to_owned());
                    }
                    if fin {
                        return Ok(Some(std::mem::take(&mut self.fragments)));
                    }
                }
                0x1 => {
                    
                    
                    if fin {
                        return Ok(Some(payload));
                    }
                }
                0x9 => self.send_frame(0xA, &payload).await?,
                0xA => {}
                0x8 => {
                    let _ = self.stream.shutdown().await;
                    return Ok(None);
                }
                _ => {}
            }
        }
    }

    async fn read_frame(&mut self) -> Result<Option<(bool, u8, Vec<u8>)>, String> {
        let mut header = [0u8; 2];
        if self
            .stream
            .read_exact(&mut header)
            .await
            .map_err(|error| error.to_string())
            .is_err()
        {
            return Ok(None);
        }
        let fin = header[0] & 0x80 != 0;
        let opcode = header[0] & 0x0f;
        let masked = header[1] & 0x80 != 0;
        let mut length = u64::from(header[1] & 0x7f);
        if length == 126 {
            let mut extended = [0u8; 2];
            self.stream
                .read_exact(&mut extended)
                .await
                .map_err(|error| error.to_string())?;
            length = u64::from(u16::from_be_bytes(extended));
        } else if length == 127 {
            let mut extended = [0u8; 8];
            self.stream
                .read_exact(&mut extended)
                .await
                .map_err(|error| error.to_string())?;
            length = u64::from_be_bytes(extended);
        }
        if length > MAX_WS_MESSAGE as u64 {
            return Err("websocket frame exceeds the local limit".to_owned());
        }
        let mut mask = [0u8; 4];
        if masked {
            self.stream
                .read_exact(&mut mask)
                .await
                .map_err(|error| error.to_string())?;
        }
        let mut payload = vec![0u8; length as usize];
        self.stream
            .read_exact(&mut payload)
            .await
            .map_err(|error| error.to_string())?;
        if masked {
            for (index, byte) in payload.iter_mut().enumerate() {
                *byte ^= mask[index % 4];
            }
        }
        Ok(Some((fin, opcode, payload)))
    }
}





struct BenchSession {
    id: String,
    watcher: Watcher,
    first_submit: Option<Instant>,
    last_terminal: Option<Instant>,
}

impl BenchSession {
    async fn run_round(
        &mut self,
        control: &ControlClient,
        provider_base: &str,
        workspace: &Path,
        round: usize,
    ) -> Result<(Duration, String, bool), String> {
        let (epoch, revision) = control.snapshot(&self.id).await?;
        let run_id = format!("r-{}-{}", self.id, round);
        let request_id = format!("bench:{}:{}", self.id, round);
        let payload = submit_payload(
            &self.id,
            &run_id,
            &request_id,
            round,
            epoch,
            revision,
            provider_base,
            workspace,
        )?;
        let started = Instant::now();
        self.first_submit.get_or_insert(started);
        let receipt = control.submit(&self.id, &request_id, &payload).await?;
        if receipt["accepted"].as_bool() != Some(true) {
            return Err(format!("submit was not accepted: {receipt}"));
        }
        
        
        
        
        
        
        let queued = receipt["queued"].as_bool() == Some(true);
        let finished = tokio::time::timeout(RUN_TIMEOUT, async {
            loop {
                match self.watcher.next_finished().await {
                    Some(finished) if finished.run_id == run_id => return Ok(finished),
                    Some(_) => continue,
                    None => {
                        return Err("subscription closed before the run finished".to_owned());
                    }
                }
            }
        })
        .await
        .map_err(|_| {
            format!("run {run_id} did not reach a terminal frame within {RUN_TIMEOUT:?}")
        })??;
        let latency = started.elapsed();
        self.last_terminal = Some(Instant::now());
        Ok((latency, finished.status, queued))
    }
}

fn submit_payload(
    session_id: &str,
    run_id: &str,
    request_id: &str,
    round: usize,
    epoch: u64,
    revision: u64,
    provider_base: &str,
    workspace: &Path,
) -> Result<Value, String> {
    Ok(json!({
        "protocolVersion": 1,
        "sessionId": session_id,
        "runId": run_id,
        "requestId": request_id,
        "mode": "new",
        "input": {"message": format!("benchmark round {round}")},
        "provider": {
            "apiFormat": "openai",
            "providerId": "bench",
            "baseUrl": provider_base,
            "apiKey": "bench-key",
            "model": "bench-fixture",
            "prompt": [],
        },
        "policy": {
            "workspaceRoot": workspace.display().to_string(),
            "access": "workspaceWrite",
            "approval": "never",
        },
        "context": {"systemPrompt": "session benchmark", "prompt": []},
        "tools": [],
        "persist": true,
        "runDocument": {
            "id": run_id,
            "sessionId": session_id,
            "status": "queued",
            "startedAt": chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
            "metadata": {
                "executionLease": {
                    "sessionId": session_id,
                    "runId": run_id,
                    "epoch": "1",
                    "hostId": "bench:host",
                    "closed": false,
                },
            },
        },
        "epoch": epoch,
        "revision": revision,
    }))
}

fn seed_json(session_id: &str) -> Result<Vec<u8>, String> {
    serde_json::to_vec(&json!({
        "id": session_id,
        "projectId": "session-bench",
        "status": "queued",
        "updatedAt": chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
    }))
    .map_err(|error| error.to_string())
}





struct Emitter {
    file: Option<Mutex<std::fs::File>>,
}

impl Emitter {
    fn new(path: Option<&Path>) -> Self {
        let file = path.and_then(|path| {
            std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(path)
                .ok()
                .map(Mutex::new)
        });
        Self { file }
    }

    fn json(&self, value: Value) {
        let line = serde_json::to_string(&value).unwrap_or_else(|_| "{}".to_owned());
        println!("{line}");
        if let Some(file) = &self.file {
            let mut file = file.lock().expect("output file");
            let _ = writeln!(file, "{line}");
            let _ = file.flush();
        }
    }
}

fn latency_summary(sorted: &[f64]) -> Value {
    json!({
        "count": sorted.len(),
        "min": sorted.first().copied().map(round_ms),
        "p50": percentile(sorted, 0.50).map(round_ms),
        "p95": percentile(sorted, 0.95).map(round_ms),
        "p99": percentile(sorted, 0.99).map(round_ms),
        "max": sorted.last().copied().map(round_ms),
        "mean": (!sorted.is_empty()).then(|| round_ms(sorted.iter().sum::<f64>() / sorted.len() as f64)),
    })
}

fn percentile(sorted: &[f64], fraction: f64) -> Option<f64> {
    if sorted.is_empty() {
        return None;
    }
    let index = ((sorted.len() - 1) as f64 * fraction).round() as usize;
    sorted.get(index).copied()
}

fn round_ms(value: f64) -> f64 {
    round2(value)
}

fn round2(value: f64) -> f64 {
    (value * 100.0).round() / 100.0
}

fn file_sha256(path: &Path) -> Result<String, String> {
    let mut file = std::fs::File::open(path).map_err(|error| error.to_string())?;
    let mut hasher = sha2::Sha256::new();
    use sha2::Digest;
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read = file.read(&mut buffer).map_err(|error| error.to_string())?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(64);
    for byte in digest {
        write!(hex, "{byte:02x}").expect("hex write");
    }
    Ok(hex)
}
