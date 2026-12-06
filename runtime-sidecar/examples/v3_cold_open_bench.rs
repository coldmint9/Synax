























use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use synax_runtime_sidecar::session::history::SessionHistory;
use synax_runtime_sidecar::storage::jsonl::lock::StoreLock;
use synax_runtime_sidecar::storage::v3::{Frame, V3Layout, V3Store, V3StoreApi};


const MIB: u64 = 1024 * 1024;
const HISTORY_WINDOWS: [u64; 4] = [4 * MIB, 8 * MIB, 16 * MIB, 32 * MIB];


const BLOCK_BYTES: usize = 64 * 1024;

const BLOCK_LEVEL: i32 = 3;


const HISTORY_BUDGET: usize = 200_000;

fn main() {
    let mut args = std::env::args().skip(1);
    let Some(root) = args.next() else {
        eprintln!("usage: v3_cold_open_bench <v3-root> [top]");
        std::process::exit(2);
    };
    if root == "--scan" {
        let Some(path) = args.next() else {
            eprintln!("usage: v3_cold_open_bench --scan <v3-root> [--seed]");
            std::process::exit(2);
        };
        let seed = args.any(|arg| arg == "--seed");
        scan(PathBuf::from(path), seed);
        return;
    }
    let top: usize = args.next().and_then(|v| v.parse().ok()).unwrap_or(12);
    
    
    let rounds: usize = args.next().and_then(|v| v.parse().ok()).unwrap_or(1).max(1);
    
    
    
    let budget: usize = args
        .next()
        .and_then(|v| v.parse().ok())
        .unwrap_or(HISTORY_BUDGET);
    let root = PathBuf::from(root);

    let layout = V3Layout::new(root);
    let lock = Arc::new(StoreLock::acquire(&layout.store_root()).expect("store lock"));
    let store = Arc::new(V3Store::new(layout.clone(), lock));

    let mut sessions = discover(&layout);
    sessions.sort_by(|a, b| b.0.cmp(&a.0));
    let scanned = sessions.len();
    sessions.truncate(top);
    println!(
        "root={} sessions={scanned} measuring={}",
        layout.root().display(),
        sessions.len()
    );

    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("tokio runtime");
    let history = SessionHistory::new(Arc::clone(&store));

    println!(
        "{:>8} {:>9} {:>9} {:>9} {:>9} {:>9}  {}",
        "logMB", "covered", "replay", "windows", "writer", "history", "id"
    );
    let mut totals = [Duration::ZERO; 5];
    for (bytes, id) in &sessions {
        let mut best: Option<Pass> = None;
        for _ in 0..rounds {
            let pass = measure(&store, &history, &runtime, id, *bytes, budget);
            best = Some(match best {
                None => pass,
                Some(previous) => previous.min(pass),
            });
        }
        let pass = best.expect("at least one round");

        println!(
            "{:>8.1} {:>9} {:>9} {:>9} {:>9} {:>9}  {}",
            *bytes as f64 / (1024.0 * 1024.0),
            ms(pass.covered),
            ms(pass.replay),
            ms(pass.windows),
            ms(pass.writer),
            ms(pass.history),
            id
        );
        println!(
            "         replay_frames={} stored_frames={} prompt={} tokens={} truncated={} resumed={}",
            pass.replay_frames,
            pass.stored_frames,
            pass.prompt,
            pass.tokens,
            pass.truncated,
            pass.resumed
        );
        println!(
            "         zstd={:.2}x decompress={}ms decompress+parse={}ms plain_parse={}ms",
            pass.zstd_ratio,
            ms(pass.zstd_decompress),
            ms(pass.zstd_replay),
            ms(pass.replay)
        );

        totals[0] += pass.covered;
        totals[1] += pass.replay;
        totals[2] += pass.windows;
        totals[3] += pass.writer;
        totals[4] += pass.history;
    }

    print!("{:>8} ", "total");
    for total in totals {
        print!("{:>9} ", ms(total));
    }
    println!();

    
    
    let decoded: u64 = sessions
        .iter()
        .map(|(bytes, _)| {
            let windows: u64 = HISTORY_WINDOWS.iter().map(|window| window.min(bytes)).sum();
            windows + bytes
        })
        .sum();
    let held: u64 = sessions.iter().map(|(bytes, _)| *bytes).sum();
    println!(
        "amplification={:.2}x decoded={:.1}MB held={:.1}MB",
        decoded as f64 / held.max(1) as f64,
        decoded as f64 / (1024.0 * 1024.0),
        held as f64 / (1024.0 * 1024.0)
    );
}







fn zstd_probe(log: &std::path::Path) -> (Duration, Duration, f64) {
    let bytes = std::fs::read(log).expect("log");
    let mut blocks: Vec<(usize, Vec<u8>)> = Vec::new();
    let mut raw: Vec<u8> = Vec::with_capacity(BLOCK_BYTES * 2);
    for line in bytes.split_inclusive(|byte| *byte == b'\n') {
        raw.extend_from_slice(line);
        if raw.len() >= BLOCK_BYTES {
            let compressed = zstd::bulk::compress(&raw, BLOCK_LEVEL).expect("compress");
            blocks.push((raw.len(), compressed));
            raw.clear();
        }
    }
    if !raw.is_empty() {
        let compressed = zstd::bulk::compress(&raw, BLOCK_LEVEL).expect("compress");
        blocks.push((raw.len(), compressed));
    }
    let compressed_bytes: usize = blocks.iter().map(|(_, block)| block.len()).sum();
    let ratio = if compressed_bytes == 0 {
        0.0
    } else {
        bytes.len() as f64 / compressed_bytes as f64
    };

    let max_raw = blocks
        .iter()
        .map(|(len, _)| *len)
        .max()
        .unwrap_or(BLOCK_BYTES);
    let mut buffer = vec![0u8; max_raw];
    let mut decoder = zstd::bulk::Decompressor::new().expect("decompressor");

    let (decompress, ()) = time(|| {
        for (_, block) in &blocks {
            decoder
                .decompress_to_buffer(block, &mut buffer)
                .expect("decompress");
        }
    });
    let (replay, ()) = time(|| {
        for (_, block) in &blocks {
            let written = decoder
                .decompress_to_buffer(block, &mut buffer)
                .expect("decompress");
            for line in buffer[..written].split(|byte| *byte == b'\n') {
                if line.is_empty() {
                    continue;
                }
                let _: Frame = serde_json::from_slice(line).expect("frame");
            }
        }
    });
    (decompress, replay, ratio)
}


struct Pass {
    covered: Duration,
    replay: Duration,
    replay_frames: usize,
    windows: Duration,
    writer: Duration,
    stored_frames: usize,
    history: Duration,
    prompt: usize,
    tokens: usize,
    truncated: bool,
    resumed: bool,
    zstd_decompress: Duration,
    zstd_replay: Duration,
    zstd_ratio: f64,
}

impl Pass {
    fn min(self, other: Self) -> Self {
        Self {
            covered: self.covered.min(other.covered),
            replay: self.replay.min(other.replay),
            replay_frames: self.replay_frames,
            windows: self.windows.min(other.windows),
            writer: self.writer.min(other.writer),
            stored_frames: self.stored_frames,
            history: self.history.min(other.history),
            prompt: self.prompt,
            tokens: self.tokens,
            truncated: self.truncated,
            resumed: self.resumed,
            zstd_decompress: self.zstd_decompress.min(other.zstd_decompress),
            zstd_replay: self.zstd_replay.min(other.zstd_replay),
            zstd_ratio: self.zstd_ratio,
        }
    }
}

fn measure(
    store: &Arc<V3Store>,
    history: &SessionHistory,
    runtime: &tokio::runtime::Runtime,
    id: &str,
    bytes: u64,
    budget: usize,
) -> Pass {
    let (covered, ()) = time(|| {
        store.log_covered(id).expect("covered");
    });
    let (replay, replay_frames) = time(|| {
        let mut frames = 0usize;
        store
            .for_each_frame_from(id, 0, |_, _| {
                frames += 1;
                Ok(())
            })
            .expect("replay");
        frames
    });
    let (windows, ()) = time(|| {
        for window in HISTORY_WINDOWS {
            let start = bytes.saturating_sub(window);
            if start == 0 {
                continue;
            }
            store
                .for_each_frame_from(id, start, |_, _| Ok(()))
                .expect("window");
        }
    });
    
    let (writer, stored_frames) = time(|| store.stored_frames(id).expect("stored frames").len());
    let (history_elapsed, step) = time(|| {
        runtime.block_on(async {
            history
                .try_load(id, budget, usize::MAX)
                .await
                .expect("history")
        })
    });
    let (zstd_decompress, zstd_replay, zstd_ratio) = zstd_probe(
        &store
            .layout()
            .session_dir(id)
            .expect("session dir")
            .join("log")
            .join("000000"),
    );
    
    
    
    if let Ok(Some(meta)) = store.meta(id) {
        let _ = store.write_meta(&meta);
    }
    Pass {
        covered,
        replay,
        replay_frames,
        windows,
        writer,
        stored_frames,
        history: history_elapsed,
        prompt: step.prompt.len(),
        tokens: step.tokens,
        truncated: step.truncated,
        resumed: step.resumed,
        zstd_decompress,
        zstd_replay,
        zstd_ratio,
    }
}











fn scan(root: PathBuf, seed: bool) {
    let layout = V3Layout::new(root);
    let lock = Arc::new(StoreLock::acquire(&layout.store_root()).expect("store lock"));
    let store = Arc::new(V3Store::new(layout.clone(), lock));
    let sessions = discover(&layout);
    println!(
        "mode={} sessions={}",
        if seed { "seed" } else { "read" },
        sessions.len()
    );

    if seed {
        
        
        println!("seeding {} (this rewrites meta.json)", layout.root().display());
        let mut published = 0usize;
        let mut failed: Vec<(String, String)> = Vec::new();
        let (elapsed, ()) = time(|| {
            for (_, id) in &sessions {
                
                
                match store.stored_frames(id) {
                    Ok(_) => {}
                    Err(error) => {
                        failed.push((id.clone(), error.to_string()));
                        continue;
                    }
                }
                match store.meta(id) {
                    Ok(Some(meta)) => match store.write_meta(&meta) {
                        Ok(()) => published += 1,
                        Err(error) => failed.push((id.clone(), error.to_string())),
                    },
                    Ok(None) => failed.push((id.clone(), "no meta".to_owned())),
                    Err(error) => failed.push((id.clone(), error.to_string())),
                }
            }
        });
        println!(
            "seed published={} failed={} total={:.1}ms per_session={:.3}ms",
            published,
            failed.len(),
            elapsed.as_secs_f64() * 1000.0,
            elapsed.as_secs_f64() * 1000.0 / sessions.len().max(1) as f64
        );
        for (id, why) in failed.iter().take(5) {
            println!("  failed {id}: {why}");
        }
        return;
    }

    
    
    let mut seeded = 0usize;
    let mut unreadable = 0usize;
    let (read, ()) = time(|| {
        for (_, id) in &sessions {
            match store.meta(id) {
                Ok(Some(meta)) => {
                    if meta.covered.is_some()
                        && meta.commits.is_some()
                        && meta.rev_at_covered == Some(u64::from(meta.rev))
                    {
                        seeded += 1;
                    }
                    if store.log_covered_known(id, Some(&meta)).is_err() {
                        unreadable += 1;
                    }
                }
                Ok(None) => unreadable += 1,
                Err(_) => unreadable += 1,
            }
        }
    });
    println!(
        "start read total={:.1}ms per_session={:.3}ms seeded={}/{} unreadable={}",
        read.as_secs_f64() * 1000.0,
        read.as_secs_f64() * 1000.0 / sessions.len().max(1) as f64,
        seeded,
        sessions.len(),
        unreadable
    );

    
    
    let (open, ()) = time(|| {
        for (_, id) in &sessions {
            let _ = store.stored_frames(id);
        }
    });
    println!(
        "start first_touch total={:.1}ms per_session={:.3}ms",
        open.as_secs_f64() * 1000.0,
        open.as_secs_f64() * 1000.0 / sessions.len().max(1) as f64
    );
}

fn discover(layout: &V3Layout) -> Vec<(u64, String)> {
    let mut sessions = Vec::new();
    let Ok(shards) = std::fs::read_dir(layout.sessions()) else {
        return sessions;
    };
    for shard in shards.flatten() {
        if !shard.path().is_dir() {
            continue;
        }
        let Ok(entries) = std::fs::read_dir(shard.path()) else {
            continue;
        };
        for entry in entries.flatten() {
            if !entry.path().is_dir() {
                continue;
            }
            let log = entry.path().join("log").join("000000");
            if let Ok(meta) = std::fs::metadata(&log) {
                sessions.push((meta.len(), entry.file_name().to_string_lossy().to_string()));
            }
        }
    }
    sessions
}

fn time<T>(f: impl FnOnce() -> T) -> (Duration, T) {
    let started = Instant::now();
    let value = f();
    (started.elapsed(), value)
}

fn ms(duration: Duration) -> String {
    format!("{:.1}", duration.as_secs_f64() * 1000.0)
}
