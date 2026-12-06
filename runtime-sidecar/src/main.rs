use std::sync::Arc;

use synax_runtime_sidecar::flow::FlowStore;
use synax_runtime_sidecar::runtime::actor::SessionShardRouter;
use synax_runtime_sidecar::storage::jsonl;
use synax_runtime_sidecar::storage::metrics;
use synax_runtime_sidecar::storage::runtime_root::RuntimeRoot;
use synax_runtime_sidecar::storage::v3::compat::V2JsonlSource;
use synax_runtime_sidecar::storage::v3::runtime_root::V3RuntimeRoot;
use synax_runtime_sidecar::storage::v3::{V3Layout, V3Store, import, repair};
use synax_runtime_sidecar::transport::{control, http, protocol, socket as transport, tickets};
use synax_runtime_sidecar::workspace::index as workspace_index;

use synax_runtime_sidecar::logging;
use synax_runtime_sidecar::session::tools::RpcToolClient;
use synax_runtime_sidecar::session::tools::rpc::{RpcToolHostConfig, UdsRpcToolClient};
use tokio::net::TcpListener;
use tokio::sync::watch;
use tracing::Instrument;
use transport::{
    SessionRuntime, TransportContext, cleanup_socket, serve_websocket, socket_path_from_env,
};

#[cfg(unix)]
use tokio::net::UnixListener;

fn main() -> std::process::ExitCode {
    
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    if let Some(index) = arguments
        .iter()
        .position(|argument| argument == MIGRATE_V2_FLAG)
    {
        return migrate_v2_once(&arguments, index);
    }
    if let Some(index) = arguments
        .iter()
        .position(|argument| argument == IMPORT_V2_FLAG)
    {
        return import_v2_once(&arguments, index);
    }
    if let Some(index) = arguments
        .iter()
        .position(|argument| argument == REPAIR_FLAG)
    {
        return repair_once(&arguments, index);
    }
    if std::env::args()
        .skip(1)
        .any(|argument| argument == jsonl::history::compaction::COMPACT_FLAG)
    {
        return compact_cold_logs_once();
    }
    if std::env::args()
        .skip(1)
        .any(|argument| argument == jsonl::history::compaction::UNSEAL_FLAG)
    {
        return unseal_history_once();
    }
    if std::env::args()
        .skip(1)
        .any(|argument| argument == jsonl::history::compaction::SLIM_FLAG)
    {
        return slim_history_once();
    }
    run_runtime()
}


fn compact_cold_logs_once() -> std::process::ExitCode {
    let Some(root) = std::env::var_os("SYNAX_RUNTIME_STORE_PATH").map(std::path::PathBuf::from)
    else {
        eprintln!("SYNAX_RUNTIME_STORE_PATH is required for a compaction pass");
        return std::process::ExitCode::from(2);
    };
    let report = jsonl::history::compaction::compact_cold_logs(
        &root,
        &jsonl::history::compaction::CompactionOptions::default(),
    );
    
    println!("{}", report.summary());
    std::process::ExitCode::SUCCESS
}


fn unseal_history_once() -> std::process::ExitCode {
    let Some(root) = std::env::var_os("SYNAX_RUNTIME_STORE_PATH").map(std::path::PathBuf::from)
    else {
        eprintln!("SYNAX_RUNTIME_STORE_PATH is required for an unseal pass");
        return std::process::ExitCode::from(2);
    };
    let report = jsonl::history::compaction::unseal_all(&root);
    println!("{}", report.summary());
    std::process::ExitCode::SUCCESS
}


fn slim_history_once() -> std::process::ExitCode {
    let Some(root) = std::env::var_os("SYNAX_RUNTIME_STORE_PATH").map(std::path::PathBuf::from)
    else {
        eprintln!("SYNAX_RUNTIME_STORE_PATH is required for a slim pass");
        return std::process::ExitCode::from(2);
    };
    let report = jsonl::history::compaction::slim_all(&root);
    println!("{}", report.summary());
    std::process::ExitCode::SUCCESS
}






const IMPORT_V2_FLAG: &str = "--import-v2";

fn import_v2_once(arguments: &[String], index: usize) -> std::process::ExitCode {
    
    default_import_log_dir(arguments, index);
    let mut logs = match logging::init() {
        Ok(logs) => logs,
        Err(error) => {
            eprintln!("import failed: cannot initialize logging: {error}");
            return std::process::ExitCode::from(1);
        }
    };
    let code = import_v2_pass(arguments, index);
    
    logs.report_dropped();
    drop(logs);
    code
}








fn default_import_log_dir(arguments: &[String], index: usize) {
    const LOG_DIR_ENV: &str = "SYNAX_RUNTIME_LOG_DIR";
    if std::env::var_os(LOG_DIR_ENV).is_some()
        || std::env::var_os("DATA_ROOT").is_some()
        || std::env::var_os("SYNAX_RUNTIME_STORE_PATH").is_some()
    {
        return;
    }
    let Some(v3) = arguments[index + 1..]
        .iter()
        .filter(|argument| !argument.starts_with("--"))
        .nth(1)
        .map(std::path::PathBuf::from)
    else {
        return;
    };
    
    if !v3.is_dir() {
        return;
    }
    
    unsafe {
        std::env::set_var(LOG_DIR_ENV, v3.join("logs"));
    }
}

fn import_v2_pass(arguments: &[String], index: usize) -> std::process::ExitCode {
    let rest = &arguments[index + 1..];
    let dry_run = rest.iter().any(|argument| argument == "--dry-run");
    let positional: Vec<&String> = rest
        .iter()
        .filter(|argument| !argument.starts_with("--"))
        .collect();
    let (Some(v2), Some(v3)) = (positional.first(), positional.get(1)) else {
        eprintln!("usage: {IMPORT_V2_FLAG} <v2 root> <v3 root> [--dry-run]");
        return std::process::ExitCode::from(2);
    };
    match run_conversion(std::path::Path::new(v2), std::path::Path::new(v3), dry_run) {
        Ok(summary) => {
            println!("{summary}");
            std::process::ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("import failed: {error}");
            std::process::ExitCode::from(1)
        }
    }
}





fn run_conversion(
    v2: &std::path::Path,
    v3: &std::path::Path,
    dry_run: bool,
) -> Result<serde_json::Value, String> {
    let layout = V3Layout::open_checked(v3).map_err(|error| error.to_string())?;
    let Some(source_root) = v2_store_root(v2) else {
        return Err(format!(
            "{} holds no runtime-sidecar/jsonl/sessions to convert",
            v2.display()
        ));
    };
    let source = V2JsonlSource::from_root(&source_root);
    let started = std::time::Instant::now();
    if dry_run {
        let (sessions, bytes) =
            import::dry_run(&layout, &source).map_err(|error| error.to_string())?;
        return Ok(serde_json::json!({
            "sessions": sessions,
            "failed": 0,
            "bytes": bytes,
            "ms": started.elapsed().as_millis() as u64,
        }));
    }
    
    let store_root = layout.store_root();
    let jsonl =
        jsonl::store::JsonlStore::open_lock_only(&store_root).map_err(|error| error.to_string())?;
    let store = std::sync::Arc::new(V3Store::new(layout.clone(), jsonl.lock().clone()));
    let progress = import::ImportProgress::default();
    let outcome = import::run(&store, &source, jsonl.lock().clone(), import::default_workers(), &progress)
        .map_err(|error| error.to_string())?;
    {
        
        let root = V3RuntimeRoot::open(std::sync::Arc::clone(&store));
        let rebuilt = synax_runtime_sidecar::storage::v3::derived::rebuild_now(
            &root,
            &outcome.converted,
        );
        tracing::info!(
            event = "storage.import_derived_done",
            sessions = rebuilt,
            "built the checkpoints of the converted sessions"
        );
    }
    let throughput_bytes_per_sec = outcome
        .bytes
        .checked_div(outcome.ms)
        .map(|bytes_per_ms| bytes_per_ms.saturating_mul(1000))
        .unwrap_or_default();
    tracing::info!(
        event = "storage.import_done",
        sessions = outcome.sessions,
        failed = outcome.failed.len(),
        bytes = outcome.bytes,
        ms = outcome.ms,
        throughput_bytes_per_sec,
        "the v2 conversion finished"
    );
    Ok(outcome.json())
}



const MIGRATE_V2_FLAG: &str = "--migrate-v2";

fn migrate_v2_once(arguments: &[String], index: usize) -> std::process::ExitCode {
    default_wizard_log_dir(arguments, index);
    let mut logs = match logging::init() {
        Ok(logs) => logs,
        Err(error) => {
            eprintln!("迁移失败：无法初始化日志：{error}");
            return std::process::ExitCode::from(1);
        }
    };
    let code = migrate_v2_wizard(arguments, index);
    
    logs.report_dropped();
    drop(logs);
    code
}



fn default_wizard_log_dir(arguments: &[String], index: usize) {
    const LOG_DIR_ENV: &str = "SYNAX_RUNTIME_LOG_DIR";
    if std::env::var_os(LOG_DIR_ENV).is_some()
        || std::env::var_os("DATA_ROOT").is_some()
        || std::env::var_os("SYNAX_RUNTIME_STORE_PATH").is_some()
    {
        return;
    }
    let rest = &arguments[index + 1..];
    let Some(v3) = rest
        .iter()
        .position(|argument| argument == "--v3")
        .and_then(|at| rest.get(at + 1))
        .map(std::path::PathBuf::from)
    else {
        return;
    };
    if !v3.is_dir() {
        return;
    }
    
    unsafe {
        std::env::set_var(LOG_DIR_ENV, v3.join("logs"));
    }
}

fn flag_value<'a>(rest: &'a [String], flag: &str) -> Option<&'a String> {
    rest.iter()
        .position(|argument| argument == flag)
        .and_then(|at| rest.get(at + 1))
}


fn default_v2_root(v3: &std::path::Path) -> std::path::PathBuf {
    v3.parent()
        .map(|parent| parent.join("v2"))
        .unwrap_or_else(|| std::path::PathBuf::from("v2"))
}

fn confirm(prompt: &str) -> bool {
    use std::io::Write as _;
    eprint!("{prompt} [y/N] ");
    let _ = std::io::stderr().flush();
    let mut line = String::new();
    if std::io::stdin().read_line(&mut line).is_err() {
        return false;
    }
    matches!(line.trim().to_ascii_lowercase().as_str(), "y" | "yes")
}

fn human_bytes(bytes: u64) -> String {
    const UNITS: [&str; 5] = ["B", "KB", "MB", "GB", "TB"];
    let mut value = bytes as f64;
    let mut unit = 0;
    while value >= 1024.0 && unit + 1 < UNITS.len() {
        value /= 1024.0;
        unit += 1;
    }
    if unit == 0 {
        format!("{bytes} {}", UNITS[unit])
    } else {
        format!("{value:.1} {}", UNITS[unit])
    }
}

fn migrate_v2_wizard(arguments: &[String], index: usize) -> std::process::ExitCode {
    let rest = &arguments[index + 1..];
    let yes = rest.iter().any(|argument| argument == "--yes");
    let dry_run = rest.iter().any(|argument| argument == "--dry-run");
    let force = rest.iter().any(|argument| argument == "--force");
    let explicit_v3 = flag_value(rest, "--v3").map(std::path::PathBuf::from);
    let Some(v3) = explicit_v3
        .or_else(|| std::env::var_os("DATA_ROOT").map(std::path::PathBuf::from))
    else {
        eprintln!(
            "用法：{MIGRATE_V2_FLAG} [--v2 <v2 根>] [--v3 <v3 根>] [--yes] [--dry-run] [--force]"
        );
        eprintln!("未指定 --v3 时需要 DATA_ROOT。");
        return std::process::ExitCode::from(2);
    };
    let v2 = flag_value(rest, "--v2")
        .map(std::path::PathBuf::from)
        .or_else(|| std::env::var_os("SYNAX_V2_ROOT").map(std::path::PathBuf::from))
        .unwrap_or_else(|| default_v2_root(&v3));
    let layout = match V3Layout::open_checked(&v3) {
        Ok(layout) => layout,
        Err(error) => {
            eprintln!("迁移失败：{error}");
            return std::process::ExitCode::from(1);
        }
    };
    if !force {
        if let Some(record) = import::imported(&layout) {
            let source = if record.source.is_empty() {
                "全新安装".to_owned()
            } else {
                record.source.clone()
            };
            println!(
                "该数据根已完成迁移（{} 个会话，来源 {}）。",
                record.sessions, source
            );
            return std::process::ExitCode::SUCCESS;
        }
    }
    let Some(source_root) = v2_store_root(&v2) else {
        eprintln!("没有找到 v2 会话数据：{}", v2.display());
        eprintln!("用 --v2 指定旧的 v2 数据根，或确认这是全新安装。");
        return std::process::ExitCode::from(2);
    };
    let source = V2JsonlSource::from_root(&source_root);
    let (sessions, bytes) = match import::dry_run(&layout, &source) {
        Ok(measured) => measured,
        Err(error) => {
            eprintln!("迁移失败：{error}");
            return std::process::ExitCode::from(1);
        }
    };
    println!("Synax 数据迁移向导（v2 → v3）");
    println!();
    println!("  旧数据（v2）：{}", source_root.display());
    println!("    待迁移会话：{sessions} 个，共 {}", human_bytes(bytes));
    println!("  新数据（v3）：{}", v3.display());
    println!();
    println!("迁移只会写入 v3，v2 原目录不会被修改；重复执行是幂等的。");
    println!("迁移期间请退出正在运行的应用。");
    if dry_run {
        println!();
        println!("（--dry-run）未写入任何数据。");
        return std::process::ExitCode::SUCCESS;
    }
    if !yes && !std::io::IsTerminal::is_terminal(&std::io::stdin()) {
        eprintln!();
        eprintln!("标准输入不是终端；请加 --yes 以确认迁移。");
        return std::process::ExitCode::from(3);
    }
    if !yes && !confirm("\n继续迁移?") {
        println!("已取消，未写入任何数据。");
        return std::process::ExitCode::from(3);
    }
    match run_conversion(&v2, &v3, false) {
        Ok(summary) => {
            println!();
            println!("迁移完成：{summary}");
            println!(
                "旧数据保留在 {}；下次启动应用将直接使用 v3。",
                v2.display()
            );
            std::process::ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!();
            eprintln!("迁移失败：{error}");
            eprintln!("如果应用正在运行，请先退出应用，然后重新运行本向导。");
            std::process::ExitCode::from(1)
        }
    }
}



fn v2_store_root(path: &std::path::Path) -> Option<std::path::PathBuf> {
    let sidecar = path.join("runtime-sidecar").join("jsonl");
    if sidecar.join(jsonl::layout::SESSIONS_DIR).is_dir() {
        return Some(sidecar);
    }
    path.join(jsonl::layout::SESSIONS_DIR)
        .is_dir()
        .then(|| path.to_path_buf())
}






const REPAIR_FLAG: &str = "--repair";

fn repair_once(arguments: &[String], index: usize) -> std::process::ExitCode {
    let (Some(root), Some(id)) = (arguments.get(index + 1), arguments.get(index + 2)) else {
        eprintln!("usage: {REPAIR_FLAG} <v3 data root> <id> [--apply]");
        return std::process::ExitCode::from(2);
    };
    if id.starts_with("--") {
        eprintln!("usage: {REPAIR_FLAG} <v3 data root> <id> [--apply]");
        return std::process::ExitCode::from(2);
    }
    let dry_run = !arguments[index + 3..]
        .iter()
        .any(|argument| argument == "--apply");
    
    let layout = match V3Layout::open_checked(root) {
        Ok(layout) => layout,
        Err(error) => {
            eprintln!("repair failed: {error}");
            return std::process::ExitCode::from(1);
        }
    };
    
    let lock = match jsonl::lock::StoreLock::acquire(&layout.store_root()) {
        Ok(lock) => lock,
        Err(error) => {
            eprintln!("repair failed: {error}");
            return std::process::ExitCode::from(1);
        }
    };
    let store = V3Store::new(layout, Arc::new(lock));
    match repair::repair_session(&store, id, dry_run) {
        Ok(report) => match serde_json::to_string(&report) {
            Ok(line) => {
                println!("{line}");
                std::process::ExitCode::SUCCESS
            }
            Err(error) => {
                eprintln!("repair failed: {error}");
                std::process::ExitCode::from(1)
            }
        },
        Err(error) => {
            eprintln!("repair failed: {error}");
            std::process::ExitCode::from(1)
        }
    }
}

fn run_runtime() -> std::process::ExitCode {
    let mut logs = match logging::init() {
        Ok(logs) => logs,
        Err(_) => {
            eprintln!(
                r#"{{"level":"ERROR","fields":{{"event":"logging.init_failed","message":"Cannot initialize runtime logging"}}}}"#
            );
            return std::process::ExitCode::FAILURE;
        }
    };
    
    let span = tracing::error_span!(
        "runtime",
        pid = std::process::id(),
        version = env!("CARGO_PKG_VERSION"),
        stage = "initializing"
    );
    let result = run_main(&mut logs, span.clone());
    if let Err(error) = &result {
        span.in_scope(|| {
            tracing::error!(
                event = "runtime.failed",
                error_kind = logging::error_kind(error.as_ref()),
                "Runtime failed"
            )
        });
    }
    logs.report_dropped();
    
    drop(logs);
    if result.is_ok() {
        std::process::ExitCode::SUCCESS
    } else {
        std::process::ExitCode::FAILURE
    }
}

fn run_main(
    logs: &mut logging::LoggingGuard,
    span: tracing::Span,
) -> Result<(), Box<dyn std::error::Error>> {
    span.in_scope(|| tracing::info!(event = "runtime.starting", "Runtime starting"));
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?;
    let result = runtime.block_on(run(logs).instrument(span));
    
    runtime.shutdown_timeout(std::time::Duration::from_secs(1));
    result
}

async fn parent_closed() {
    if std::env::var("SYNAX_RUNTIME_PARENT_WATCH") != Ok("1".into()) {
        return std::future::pending().await;
    }
    use tokio::io::AsyncReadExt;
    let mut stdin = tokio::io::stdin();
    let mut byte = [0u8; 1];
    while matches!(stdin.read(&mut byte).await, Ok(1)) {}
}

async fn terminate_signal() -> std::io::Result<()> {
    #[cfg(unix)]
    {
        tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?
            .recv()
            .await;
        Ok(())
    }
    #[cfg(not(unix))]
    {
        std::future::pending().await
    }
}


const TOOL_HOST_SOCKET_ENV: &str = "SYNAX_TOOL_HOST_SOCKET";

const TOOL_HOST_TOKEN_ENV: &str = "SYNAX_TOOL_HOST_TOKEN";








fn tool_host_client_from_env() -> Option<Arc<dyn RpcToolClient>> {
    let read = |name: &str| {
        std::env::var(name)
            .ok()
            .filter(|value| !value.trim().is_empty())
    };
    let socket = read(TOOL_HOST_SOCKET_ENV);
    let token = read(TOOL_HOST_TOKEN_ENV);
    if socket.is_none() || token.is_none() {
        if socket.is_some() || token.is_some() {
            let missing = if socket.is_none() {
                TOOL_HOST_SOCKET_ENV
            } else {
                TOOL_HOST_TOKEN_ENV
            };
            tracing::warn!(
                event = "tool_host.config_incomplete",
                missing,
                "Tool host is only partially configured; RPC tools stay unavailable"
            );
        } else {
            tracing::info!(
                event = "tool_host.disabled",
                "No tool host socket configured; RPC tools report TOOL_HOST_UNAVAILABLE"
            );
        }
        return None;
    }
    let (socket, token) = match (socket, token) {
        (Some(socket), Some(token)) => (socket, token),
        _ => return None,
    };
    match UdsRpcToolClient::new(RpcToolHostConfig::new(socket.clone(), token)) {
        Ok(client) => {
            
            tracing::info!(
                event = "tool_host.configured",
                socket = %client.socket_path().display(),
                "Tool host RPC configured"
            );
            Some(Arc::new(client))
        }
        Err(error) => {
            tracing::error!(
                event = "tool_host.config_invalid",
                socket = %socket,
                code = %error.code,
                message = %error.message,
                "Tool host configuration is unusable; RPC tools stay unavailable"
            );
            None
        }
    }
}


struct UpgradePlan {
    source: std::path::PathBuf,
    progress: Arc<import::ImportProgress>,
}


#[derive(Default)]
struct ServedHandles {
    hot: Option<Arc<jsonl::hot::HotOps>>,
    rebuilder: Option<synax_runtime_sidecar::storage::v3::derived::Rebuilder>,
    compaction: Option<jsonl::history::compaction::CompactionSupervisor>,
    provider: Option<tokio::task::JoinHandle<()>>,
}


struct Startup {
    store: Arc<jsonl::store::JsonlStore>,
    v3_store: Option<Arc<V3Store>>,
    store_root: std::path::PathBuf,
    services: Arc<std::sync::OnceLock<Arc<transport::ServedState>>>,
    handles: Arc<parking_lot::Mutex<ServedHandles>>,
    
    
    
    v3_root: Arc<std::sync::OnceLock<Arc<V3RuntimeRoot>>>,
    upgrade: Option<UpgradePlan>,
    
    
    startup: Arc<transport::StartupState>,
    
    
    
    session_engine: Arc<std::sync::OnceLock<SessionRuntime>>,
    provider_listener: TcpListener,
    provider_token: String,
    shutdown: watch::Receiver<bool>,
}







struct UpgradePhase(Option<Arc<import::ImportProgress>>);

impl Drop for UpgradePhase {
    fn drop(&mut self) {
        if let Some(progress) = self.0.take() {
            progress.finish();
        }
    }
}











struct StartupGuard {
    services: Arc<std::sync::OnceLock<Arc<transport::ServedState>>>,
    state: Arc<transport::StartupState>,
}

impl Drop for StartupGuard {
    fn drop(&mut self) {
        if self.services.get().is_none() {
            self.state.give_up();
        }
    }
}












fn plan_upgrade(
    v3_store: Option<&Arc<V3Store>>,
    import_disabled: bool,
) -> Result<Option<UpgradePlan>, Box<dyn std::error::Error>> {
    let Some(v3) = v3_store else { return Ok(None) };
    let layout = v3.layout();
    if import::imported(layout).is_some() {
        return Ok(None);
    }
    if import_disabled {
        tracing::info!(
            event = "storage.import_disabled",
            source = %import::source_root(layout)
                .map(|path| path.display().to_string())
                .unwrap_or_default(),
            "the v2 conversion is switched off for this launch; the migration wizard owns the copy"
        );
        return Ok(None);
    }
    match import::source_root(layout) {
        Some(source) => Ok(Some(UpgradePlan {
            source,
            progress: Arc::new(import::ImportProgress::importing()),
        })),
        None => {
            
            import::mark_imported(
                layout,
                &import::ImportedRecord {
                    source: String::new(),
                    at: unix_now(),
                    sessions: 0,
                    failed: Vec::new(),
                    copies_kept_until: None,
                },
            )?;
            Ok(None)
        }
    }
}






fn import_disabled(value: Option<&str>) -> bool {
    matches!(value, Some("0") | Some("false") | Some("off"))
}

fn unix_now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|age| age.as_secs() as i64)
        .unwrap_or_default()
}









fn freeze_if_converted(v3_store: Option<&Arc<V3Store>>) {
    let Some(v3) = v3_store else { return };
    let layout = v3.layout();
    if import::imported(layout).is_none() {
        tracing::warn!(
            event = "storage.v2_freeze_skipped",
            root = %layout.root().display(),
            "this root has no completed conversion; the v2 root stays writable"
        );
        return;
    }
    if let Err(error) = import::freeze_v2_root(layout) {
        tracing::warn!(
            event = "storage.v2_freeze_failed",
            error = %error,
            "could not mark the v2 root read-only"
        );
    }
}






async fn serve_when_ready(startup: Startup) {
    let Startup {
        store,
        v3_store,
        store_root,
        services,
        handles,
        v3_root: v3_root_slot,
        upgrade,
        startup: startup_state,
        session_engine: session_engine_slot,
        provider_listener,
        provider_token,
        shutdown,
    } = startup;
    
    let _upgrade_phase = UpgradePhase(upgrade.as_ref().map(|plan| Arc::clone(&plan.progress)));
    let _startup = StartupGuard {
        services: Arc::clone(&services),
        state: startup_state,
    };
    
    let mut converted: Vec<String> = Vec::new();
    if let Some(plan) = upgrade.as_ref() {
        if let Some(v3) = v3_store.clone() {
            let source = V2JsonlSource::from_root(&plan.source);
            let progress = Arc::clone(&plan.progress);
            let lock = store.lock().clone();
            
            let finished = tokio::task::spawn_blocking(move || {
                import::run(&v3, &source, lock, import::default_workers(), &progress)
            })
            .await;
            
            
            
            plan.progress.finish();
            match finished {
                Ok(Ok(outcome)) => {
                    tracing::info!(
                        event = "storage.import_done",
                        sessions = outcome.sessions,
                        failed = outcome.failed.len(),
                        bytes = outcome.bytes,
                        ms = outcome.ms,
                        "v2 sessions are available in this root"
                    );
                    converted = outcome.converted;
                }
                Ok(Err(error)) => {
                    tracing::error!(
                        event = "storage.import_failed",
                        error = %error,
                        "the v2 conversion did not finish; the root stays unserved"
                    );
                    
                    
                    
                    
                    return;
                }
                Err(error) => {
                    tracing::error!(
                        event = "storage.import_failed",
                        panicked = error.is_panic(),
                        "the v2 conversion did not finish; the root stays unserved"
                    );
                    return;
                }
            }
        }
    }
    freeze_if_converted(v3_store.as_ref());
    let v3_root: Option<Arc<V3RuntimeRoot>> = v3_store
        .as_ref()
        .map(|v3| Arc::new(V3RuntimeRoot::open(Arc::clone(v3))));
    if let Some(root) = v3_root.as_ref() {
        let _ = v3_root_slot.set(Arc::clone(root));
    }
    let session_root: Arc<dyn RuntimeRoot> = match &v3_root {
        Some(root) => Arc::clone(root) as Arc<dyn RuntimeRoot>,
        None => Arc::clone(&store) as Arc<dyn RuntimeRoot>,
    };
    
    let mut rebuilder = v3_root.as_ref().map(|root| {
        synax_runtime_sidecar::storage::v3::derived::Rebuilder::start_with(
            Arc::clone(root),
            converted,
        )
    });
    tracing::info!(
        event = "storage.engine",
        engine = ?session_root.engine(),
        root = %session_root.root().display(),
        "Session engine selected"
    );
    let hot = Arc::new(jsonl::hot::HotOps::new(Arc::clone(&session_root)));
    let history: Arc<dyn synax_runtime_sidecar::storage::history_service::HistoryService> =
        Arc::new(
            (match v3_store.clone() {
                Some(v3) => jsonl::history::HistoryOps::with_engine(
                    Arc::clone(&store),
                    jsonl::history::Engine::V3(v3),
                ),
                None => jsonl::history::HistoryOps::new(Arc::clone(&store)),
            })
            .with_runtime_root(session_root),
        );
    if let (Some(v3), Some(root)) = (v3_store.as_ref(), v3_root.as_ref()) {
        use synax_runtime_sidecar::storage::v3::{seal, seal_queue};
        if seal_queue::supervise(Arc::clone(v3), seal::SealConfig::default()) {
            seal_queue::attach_runtime(Arc::clone(root));
        }
    }
    let compaction = if v3_root.is_some() {
        None
    } else {
        jsonl::history::compaction::enabled_from_env(
            std::env::var_os("SYNAX_HISTORY_COMPACTION").as_deref(),
        )
        .then(|| jsonl::history::compaction::supervise(store_root))
    };
    let router = match SessionShardRouter::with_store(16, 1024, Arc::clone(&hot)) {
        Ok(router) => Arc::new(router),
        Err(error) => {
            tracing::error!(
                event = "runtime.task_failed",
                task = "session_router",
                error_kind = logging::error_kind(&error),
                "Could not build the session router"
            );
            return;
        }
    };
    let served = Arc::new(transport::ServedState {
        hot: Arc::clone(&hot),
        router: Arc::clone(&router),
        history: Arc::clone(&history),
    });
    
    let session_runtime = match tool_host_client_from_env() {
        Some(rpc) => SessionRuntime::with_tool_host(
            Some(Arc::clone(&hot)),
            Arc::clone(&router),
            Some(Arc::clone(&history)),
            rpc,
        ),
        None => SessionRuntime::new(
            Some(Arc::clone(&hot)),
            Arc::clone(&router),
            Some(Arc::clone(&history)),
        ),
    };
    synax_runtime_sidecar::session::recovery::reconcile_interrupted_runs(
        &hot,
        &router,
        Some(&history),
    )
    .await;
    
    let _ = session_engine_slot.set(session_runtime.clone());
    
    let _ = services.set(served);
    {
        let mut handles = handles.lock();
        handles.hot = Some(Arc::clone(&hot));
        handles.rebuilder = rebuilder.take();
        handles.compaction = compaction;
    }
    let http = http::serve_http(provider_listener, provider_token, shutdown, session_runtime);
    
    let provider = tokio::spawn(
        async move {
            if let Err(error) = http.await {
                tracing::error!(
                    event = "runtime.service_failed",
                    service = "http",
                    error_kind = logging::error_kind(&error),
                    "Runtime listener failed"
                );
            }
        }
        .in_current_span(),
    );
    handles.lock().provider = Some(provider);
    
    if let Some(v3) = v3_store {
        start_copy_cleanup(v3);
    }
}





fn start_copy_cleanup(v3: Arc<V3Store>) {
    let layout = v3.layout().clone();
    if !layout
        .sidecar()
        .join("jsonl")
        .join(jsonl::layout::SESSIONS_DIR)
        .is_dir()
    {
        return;
    }
    let Some(record) = import::imported(&layout) else {
        return;
    };
    tokio::task::spawn_blocking(move || {
        let report = import::cleanup_copies(&layout, &record, unix_now());
        if report.deleted != 0 {
            tracing::info!(
                event = "storage.import_copies_deleted",
                deleted = report.deleted,
                kept = report.kept,
                "removed converted session copies"
            );
        }
    });
}

async fn run(logs: &mut logging::LoggingGuard) -> Result<(), Box<dyn std::error::Error>> {
    tracing::Span::current().record("stage", "listeners");
    let token = std::env::var("SYNAX_RUNTIME_SIDECAR_TOKEN")
        .unwrap_or_else(|_| uuid::Uuid::new_v4().to_string());
    let port = std::env::var("SYNAX_RUNTIME_SIDECAR_PORT")
        .ok()
        .and_then(|value| value.parse::<u16>().ok())
        .unwrap_or(0);
    let websocket_listener = TcpListener::bind(("127.0.0.1", port)).await?;
    let websocket_port = websocket_listener.local_addr()?.port();
    let provider_port = std::env::var("SYNAX_RUNTIME_PROVIDER_PORT")
        .ok()
        .and_then(|value| value.parse::<u16>().ok())
        .unwrap_or(0);
    let provider_listener = TcpListener::bind(("127.0.0.1", provider_port)).await?;
    let provider_port = provider_listener.local_addr()?.port();
    let (shutdown_tx, shutdown_rx) = watch::channel(false);
    tracing::Span::current().record("stage", "storage");
    let store_root = std::env::var_os("SYNAX_RUNTIME_STORE_PATH")
        .map(std::path::PathBuf::from)
        .ok_or_else(|| {
            tracing::error!(
                event = "runtime.config_invalid",
                variable = "SYNAX_RUNTIME_STORE_PATH",
                "Required runtime configuration is missing"
            );
            "SYNAX_RUNTIME_STORE_PATH is required"
        })?;
    
    let engine_setting = std::env::var("SYNAX_HISTORY_ENGINE")
        .ok()
        .or_else(|| std::env::var("SYNAX_SESSION_ENGINE").ok());
    let v3_layout = if engine_setting.as_deref() == Some("v2") {
        None
    } else {
        V3Layout::from_store_root(&store_root)
    };
    
    let store = Arc::new(match &v3_layout {
        Some(_) => jsonl::store::JsonlStore::open_lock_only(&store_root)?,
        None => jsonl::store::JsonlStore::open(&store_root)?,
    });
    
    let flow = Arc::new(FlowStore::open(store_root.join("flow"))?);
    
    let v3_store: Option<Arc<V3Store>> = v3_layout
        .clone()
        .map(|layout| Arc::new(V3Store::new(layout, store.lock().clone())));
    if let Some(v3) = v3_store.as_ref()
        && let Err(error) = import::recover_interrupted_swaps(v3.layout())
    {
        tracing::warn!(
            event = "storage.recovered_swaps_failed",
            %error,
            "could not check for an interrupted session replacement"
        );
    }
    
    let upgrade = plan_upgrade(
        v3_store.as_ref(),
        import_disabled(std::env::var("SYNAX_IMPORT_V2").ok().as_deref()),
    )?;
    let services = Arc::new(std::sync::OnceLock::new());
    let startup = transport::StartupState::new();
    let session_engine: Arc<std::sync::OnceLock<SessionRuntime>> =
        Arc::new(std::sync::OnceLock::new());
    let handles = Arc::new(parking_lot::Mutex::new(ServedHandles::default()));
    let context = TransportContext {
        workspace_index: workspace_index::WorkspaceIndex::new(),
        flow: Some(flow),
        token: Arc::from(token.clone()),
        control_budget: Arc::new(control::ControlBudget::new()),
        tickets: Arc::new(tickets::TicketStore::new()),
        shutdown: shutdown_tx.clone(),
        services: Arc::clone(&services),
        upgrade: upgrade.as_ref().map(|plan| Arc::clone(&plan.progress)),
        startup: Arc::clone(&startup),
        session_engine: Arc::clone(&session_engine),
        test_reset_gate: (std::env::var("SYNAX_RUNTIME_TEST_MODE").as_deref() == Ok("1"))
            .then(|| Arc::new(tokio::sync::RwLock::new(()))),
        blocking: TransportContext::blocking_slots(),
    };
    
    let metrics_v3: Arc<std::sync::OnceLock<Arc<V3RuntimeRoot>>> =
        Arc::new(std::sync::OnceLock::new());
    if std::env::var("SYNAX_STORAGE_METRICS").as_deref() != Ok("0") {
        let mut metrics_shutdown = shutdown_rx.clone();
        let metrics_store = Arc::clone(&store);
        let metrics_v3 = Arc::clone(&metrics_v3);
        tokio::spawn(async move {
            
            tokio::time::sleep(std::time::Duration::from_secs(30)).await;
            let mut tick = tokio::time::interval(std::time::Duration::from_secs(60));
            tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            loop {
                tokio::select! {
                    _ = metrics_shutdown.changed() => break,
                    _ = tick.tick() => {
                        let store = Arc::clone(&metrics_store);
                        let v3 = metrics_v3.get().cloned();
                        let _ = tokio::task::spawn_blocking(move || {
                            let sample = v3.as_ref().map_or_default(|root| {
                                let (lists, replays) = root.take_list_replays();
                                let (rebuilds, rebuild_replays) = root.take_rebuild_replays();
                                metrics::V3Sample {
                                    handles: root.resident_bytes(),
                                    list: root.index().resident_bytes(),
                                    lists,
                                    replays,
                                    rebuilds,
                                    rebuild_replays,
                                }
                            });
                            metrics::sample_and_emit(&store, sample);
                        }).await;
                    }
                }
            }
        });
    }

    #[cfg(unix)]
    let unix_path = socket_path_from_env();
    #[cfg(unix)]
    let unix_listener = if let Some(path) = &unix_path {
        cleanup_socket(path);
        Some(UnixListener::bind(path)?)
    } else {
        None
    };

    let ready = serde_json::json!({
        "type": "runtime_ready",
        "protocol": protocol::PROTOCOL_VERSION,
        "port": websocket_port,
        "providerPort": provider_port,
        "socket": socket_path_from_env().map(|path| path.display().to_string()),
        "capabilities": transport::HANDSHAKE_CAPABILITIES,
        "pid": std::process::id(),
    });
    tracing::Span::current().record("stage", "running");
    println!("SYNAX_RUNTIME_READY:{ready}");
    tracing::info!(
        event = "runtime.ready",
        websocket_port,
        provider_port,
        protocol = protocol::PROTOCOL_VERSION,
        "Runtime ready"
    );

    let websocket_task = spawn_service(
        "websocket",
        serve_websocket(websocket_listener, context.clone(), shutdown_rx.clone()),
    );
    #[cfg(unix)]
    let unix_task = unix_listener.map(|listener| {
        spawn_service(
            "unix",
            transport::serve_unix(listener, context.clone(), shutdown_rx.clone()),
        )
    });
    #[cfg(windows)]
    let named_pipe_task = socket_path_from_env().map(|path| {
        spawn_service(
            "named_pipe",
            transport::serve_named_pipe(path, context.clone(), shutdown_rx.clone()),
        )
    });
    
    let serving = tokio::spawn(
        serve_when_ready(Startup {
            store: Arc::clone(&store),
            v3_store,
            store_root,
            services,
            handles: Arc::clone(&handles),
            v3_root: Arc::clone(&metrics_v3),
            upgrade,
            startup,
            session_engine,
            provider_listener,
            provider_token: context.token.to_string(),
            shutdown: shutdown_rx.clone(),
        })
        .in_current_span(),
    );

    let mut shutdown_signal = shutdown_rx.clone();
    let mut health_tick = tokio::time::interval(std::time::Duration::from_secs(5));
    
    let mut storage_sweep = tokio::time::interval(std::time::Duration::from_secs(60));
    storage_sweep.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    
    let ctrl_c = tokio::signal::ctrl_c();
    let terminate = terminate_signal();
    let parent = parent_closed();
    tokio::pin!(ctrl_c, terminate, parent);
    let reason = loop {
        tokio::select! {
            result = &mut ctrl_c => { result?; break "sigint"; },
            result = &mut terminate => { result?; break "sigterm"; },
            _ = &mut parent => break "parent_closed",
            result = shutdown_signal.changed() => { result?; break "control"; },
            _ = health_tick.tick() => {
                logs.report_dropped();
                if let Some(served) = context.served()
                    && served.history.over_capacity()
                {
                    let evicted = served.history.evict_idle();
                    if evicted != 0 {
                        tracing::debug!(event = "storage.idle_evicted", history = evicted, "Released idle history caches");
                    }
                }
            }
            _ = storage_sweep.tick() => {
                let (hot_evicted, history_evicted) = match context.served() {
                    Some(served) => (
                        served.hot.store().evict_idle(),
                        served.history.evict_idle(),
                    ),
                    None => (0, 0),
                };
                if hot_evicted != 0 || history_evicted != 0 {
                    tracing::debug!(event = "storage.idle_evicted", hot = hot_evicted, history = history_evicted, "Released idle session caches");
                }
            },
        }
    };
    tracing::Span::current().record("stage", "shutdown");
    tracing::info!(event = "runtime.stopping", reason, "Runtime stopping");
    let stopped_at_ms = jsonl::session::now_ms();
    context.workspace_index.stop();
    if context.upgrade.as_ref().is_some_and(|progress| progress.is_importing()) {
        
        
        
        
        serving.abort();
        let _ = shutdown_tx.send(true);
        return Ok(());
    }
    let _ = serving.await;
    let (rebuilder, compaction, hot, provider) = {
        let mut handles = handles.lock();
        (
            handles.rebuilder.take(),
            handles.compaction.take(),
            handles.hot.take(),
            handles.provider.take(),
        )
    };
    
    if let Some(mut rebuilder) = rebuilder {
        rebuilder.shutdown();
    }
    drop(compaction);
    let _ = shutdown_tx.send(true);
    log_task_result("websocket", websocket_task.await);
    if let Some(provider) = provider {
        let _ = provider.await;
    }
    if let Some(hot) = hot {
        let flush_span = tracing::Span::current();
        log_task_result(
            "storage_flush",
            tokio::task::spawn_blocking(move || {
                flush_span.in_scope(|| hot.flush_for_shutdown(stopped_at_ms))
            })
            .await,
        );
    }
    #[cfg(unix)]
    if let Some(task) = unix_task {
        log_task_result("unix", task.await);
    }
    #[cfg(windows)]
    if let Some(task) = named_pipe_task {
        log_task_result("named_pipe", task.await);
    }
    #[cfg(unix)]
    if let Some(path) = socket_path_from_env() {
        cleanup_socket(&path);
    }
    tracing::info!(event = "runtime.stopped", "Runtime stopped");
    Ok(())
}
fn log_task_result<E: std::error::Error + 'static>(
    task: &str,
    result: Result<Result<(), E>, tokio::task::JoinError>,
) {
    match result {
        Ok(Ok(())) => {}
        Ok(Err(error)) => tracing::error!(
            event = "runtime.task_failed",
            task,
            error_kind = logging::error_kind(&error),
            "Runtime task failed"
        ),
        Err(error) => tracing::error!(
            event = "runtime.task_failed",
            task,
            panicked = error.is_panic(),
            "Runtime task did not complete"
        ),
    }
}

fn spawn_service<E, F>(service: &'static str, future: F) -> tokio::task::JoinHandle<Result<(), E>>
where
    E: std::error::Error + Send + 'static,
    F: std::future::Future<Output = Result<(), E>> + Send + 'static,
{
    tokio::spawn(
        async move {
            let result = future.await;
            if let Err(error) = &result {
                tracing::error!(
                    event = "runtime.service_failed",
                    service,
                    error_kind = logging::error_kind(error),
                    "Runtime listener failed"
                );
            }
            result
        }
        .in_current_span(),
    )
}

#[cfg(test)]
mod upgrade_plan_tests {
    use super::*;
    use synax_runtime_sidecar::storage::jsonl::lock::StoreLock;
    use synax_runtime_sidecar::storage::v3::layout::{READONLY_LOCK_FILE, UPGRADED_MARKER_FILE};

    fn store(layout: &V3Layout) -> Arc<V3Store> {
        layout.prepare().expect("prepare");
        let lock = Arc::new(StoreLock::acquire(&layout.store_root()).expect("lock"));
        Arc::new(V3Store::new(layout.clone(), lock))
    }

    #[test]
    fn a_fresh_root_records_the_empty_conversion_instead_of_upgrading() {
        let temp = tempfile::TempDir::new().expect("temp");
        let layout = V3Layout::new(temp.path().join("v3"));
        let store = store(&layout);
        assert!(plan_upgrade(Some(&store), false).expect("plan").is_none());
        
        let record = import::imported(&layout).expect("imported.json");
        assert_eq!(record.sessions, 0);
        assert!(record.source.is_empty());
    }

    #[test]
    fn a_root_with_a_v2_copy_enters_the_upgrade_phase() {
        let temp = tempfile::TempDir::new().expect("temp");
        let layout = V3Layout::new(temp.path().join("v3"));
        let store = store(&layout);
        std::fs::create_dir_all(
            layout
                .sidecar()
                .join("jsonl")
                .join(jsonl::layout::SESSIONS_DIR),
        )
        .expect("v2 copy");

        let plan = plan_upgrade(Some(&store), false)
            .expect("plan")
            .expect("upgrade");
        assert!(plan.progress.is_importing());
        assert!(plan.source.ends_with("jsonl"));

        
        import::mark_imported(
            &layout,
            &import::ImportedRecord {
                source: plan.source.display().to_string(),
                at: 1,
                sessions: 0,
                failed: Vec::new(),
                copies_kept_until: None,
            },
        )
        .expect("marker");
        assert!(plan_upgrade(Some(&store), false).expect("plan").is_none());
    }

    #[test]
    fn the_v2_engine_never_enters_the_upgrade_phase() {
        assert!(plan_upgrade(None, false).expect("plan").is_none());
    }

    
    
    
    #[test]
    fn a_start_that_gives_up_ends_the_wait_with_a_failure() {
        let progress = Arc::new(import::ImportProgress::importing());
        progress.set_total(4);
        let services: Arc<std::sync::OnceLock<Arc<transport::ServedState>>> =
            Arc::new(std::sync::OnceLock::new());
        let startup = transport::StartupState::new();
        {
            let _phase = UpgradePhase(Some(Arc::clone(&progress)));
            let _start = StartupGuard {
                services: Arc::clone(&services),
                state: Arc::clone(&startup),
            };
            assert!(
                progress.is_importing(),
                "the conversion still owns the phase"
            );
            assert!(!startup.gave_up(), "the start is still running");
        }
        assert!(
            !progress.is_importing(),
            "the phase does not outlive the start"
        );
        assert!(
            startup.gave_up(),
            "no root was published, so the start failed"
        );
        
        drop(UpgradePhase(None));
    }

    
    
    #[test]
    fn a_start_that_published_a_root_is_not_a_failure() {
        let services: Arc<std::sync::OnceLock<Arc<transport::ServedState>>> =
            Arc::new(std::sync::OnceLock::new());
        let startup = transport::StartupState::new();
        let served = {
            let temp = tempfile::TempDir::new().expect("temp");
            let store =
                Arc::new(jsonl::store::JsonlStore::open_lock_only(temp.path()).expect("store"));
            let hot = Arc::new(jsonl::hot::HotOps::new(
                Arc::clone(&store) as Arc<dyn RuntimeRoot>
            ));
            let router = Arc::new(
                SessionShardRouter::with_store(16, 1024, Arc::clone(&hot)).expect("router"),
            );
            let history: Arc<dyn synax_runtime_sidecar::storage::history_service::HistoryService> =
                Arc::new(jsonl::history::HistoryOps::new(store));
            Arc::new(transport::ServedState {
                hot,
                router,
                history,
            })
        };
        assert!(services.set(served).is_ok(), "the root is published once");
        drop(StartupGuard {
            services: Arc::clone(&services),
            state: Arc::clone(&startup),
        });
        assert!(!startup.gave_up());
    }

    
    
    #[test]
    fn the_repair_flag_reports_then_applies() {
        use synax_runtime_sidecar::storage::v3::Frame;
        use synax_runtime_sidecar::storage::v3::line_log::LineLog;

        let temp = tempfile::TempDir::new().expect("temp");
        let root = temp.path().join("v3");
        let layout = V3Layout::new(&root);
        let lock = jsonl::lock::StoreLock::acquire(&layout.store_root()).expect("store lock");
        let store = V3Store::new(layout.clone(), Arc::new(lock));
        let id = "ars_cli_repair";
        let log = LineLog::open(layout.log_dir(id).expect("log dir")).expect("open log");
        log.append(&[
            Frame::new(
                "rec.delta_v2",
                serde_json::json!({ "t": "delta_v2", "c": 1, "changes": [] }),
            ),
            Frame::new(
                "rec.commit_v2",
                serde_json::json!({ "t": "commit_v2", "c": 1, "n": 2 }),
            ),
            Frame::new(
                "rec.commit_v2",
                serde_json::json!({ "t": "commit_v2", "c": 2, "n": 9 }),
            ),
        ])
        .expect("append fixture");
        
        
        {
            use std::io::Write;
            let mut file = std::fs::OpenOptions::new()
                .append(true)
                .open(log.log_path())
                .expect("open log tail");
            file.write_all(br#"{"v":3,"t":"test","value":{"#)
                .expect("write torn tail");
        }
        drop(log);
        
        drop(store);

        let root = root.display().to_string();
        let dry_run = vec![REPAIR_FLAG.to_owned(), root.clone(), id.to_owned()];
        assert_eq!(repair_once(&dry_run, 0), std::process::ExitCode::SUCCESS);
        let apply = vec![
            REPAIR_FLAG.to_owned(),
            root.clone(),
            id.to_owned(),
            "--apply".to_owned(),
        ];
        assert_eq!(repair_once(&apply, 0), std::process::ExitCode::SUCCESS);

        let quarantined = std::fs::read_dir(layout.log_dir(id).expect("log dir"))
            .expect("log dir")
            .flatten()
            .find(|entry| {
                entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with("000000.repair-")
            })
            .expect("one quarantined log copy");
        assert!(quarantined.path().is_file());
    }

    
    
    
    #[test]
    fn the_repair_flag_is_refused_while_the_runtime_holds_the_store_lock() {
        let temp = tempfile::TempDir::new().expect("temp");
        let layout = V3Layout::new(temp.path().join("v3"));
        layout.prepare().expect("prepare");
        
        let runtime =
            jsonl::store::JsonlStore::open_lock_only(&layout.store_root()).expect("runtime lock");

        let args = vec![
            REPAIR_FLAG.to_owned(),
            layout.root().display().to_string(),
            "ars_contended".to_owned(),
        ];
        assert_eq!(
            repair_once(&args, 0),
            std::process::ExitCode::from(1),
            "a held store lock refuses the repair"
        );
        drop(runtime);
    }

    
    
    #[test]
    fn the_repair_flag_refuses_a_root_that_is_not_v3() {
        let temp = tempfile::TempDir::new().expect("temp");
        let v2 = temp.path().join("v2");
        std::fs::create_dir_all(&v2).expect("v2 root");

        let args = vec![
            REPAIR_FLAG.to_owned(),
            v2.display().to_string(),
            "ars_any".to_owned(),
        ];
        assert_eq!(repair_once(&args, 0), std::process::ExitCode::from(1));
        assert!(
            !v2.join("runtime-sidecar").exists(),
            "a refused root gains no runtime-sidecar tree"
        );
    }

    #[test]
    fn the_wizard_switch_reads_the_values_it_sets() {
        assert!(import_disabled(Some("0")));
        assert!(import_disabled(Some("false")));
        assert!(import_disabled(Some("off")));
        assert!(!import_disabled(None));
        assert!(!import_disabled(Some("1")));
        assert!(!import_disabled(Some("")));
    }

    #[test]
    fn a_wizard_owned_migration_neither_converts_nor_marks_the_root() {
        let temp = tempfile::TempDir::new().expect("temp");
        let layout = V3Layout::new(temp.path().join("v3"));
        let store = store(&layout);
        
        std::fs::create_dir_all(
            layout
                .sidecar()
                .join("jsonl")
                .join(jsonl::layout::SESSIONS_DIR),
        )
        .expect("v2 copy");

        assert!(
            plan_upgrade(Some(&store), true).expect("plan").is_none(),
            "a disabled import must not enter the upgrade phase"
        );
        assert!(
            import::imported(&layout).is_none(),
            "the marker has to stay absent so the start after the wizard converts"
        );
    }

    #[test]
    fn an_unfinished_conversion_leaves_the_v2_root_writable() {
        let temp = tempfile::TempDir::new().expect("temp");
        let layout = V3Layout::new(temp.path().join("v3"));
        let store = store(&layout);
        let v2 = temp.path().join("v2");
        std::fs::create_dir_all(&v2).expect("v2 root");

        
        freeze_if_converted(Some(&store));
        assert!(!v2.join(READONLY_LOCK_FILE).exists());
        assert!(!v2.join(UPGRADED_MARKER_FILE).exists());
    }

    #[test]
    fn a_converted_root_freezes_the_v2_copy() {
        let temp = tempfile::TempDir::new().expect("temp");
        let layout = V3Layout::new(temp.path().join("v3"));
        let store = store(&layout);
        let v2 = temp.path().join("v2");
        std::fs::create_dir_all(&v2).expect("v2 root");
        import::mark_imported(
            &layout,
            &import::ImportedRecord {
                source: v2.display().to_string(),
                at: 1,
                sessions: 0,
                failed: Vec::new(),
                copies_kept_until: None,
            },
        )
        .expect("marker");

        freeze_if_converted(Some(&store));
        assert!(v2.join(READONLY_LOCK_FILE).is_file());
        assert!(v2.join(UPGRADED_MARKER_FILE).is_file());
    }

    #[test]
    fn the_wizard_defaults_to_the_sibling_v2_root() {
        assert_eq!(
            super::default_v2_root(std::path::Path::new("/data/v3")),
            std::path::PathBuf::from("/data/v2")
        );
    }

    #[test]
    fn the_wizard_formats_sizes() {
        assert_eq!(super::human_bytes(0), "0 B");
        assert_eq!(super::human_bytes(1024), "1.0 KB");
        assert_eq!(super::human_bytes(1536), "1.5 KB");
    }

    #[test]
    fn the_wizard_converts_a_v2_root_and_writes_the_marker() {
        let temp = tempfile::TempDir::new().expect("temp");
        let v2 = temp.path().join("v2");
        std::fs::create_dir_all(
            v2.join("runtime-sidecar")
                .join("jsonl")
                .join(jsonl::layout::SESSIONS_DIR),
        )
        .expect("v2 root");
        let v3 = temp.path().join("v3");
        let layout = V3Layout::new(v3.clone());
        let arguments: Vec<String> = [
            "--migrate-v2".to_owned(),
            "--v2".to_owned(),
            v2.to_string_lossy().into_owned(),
            "--v3".to_owned(),
            v3.to_string_lossy().into_owned(),
            "--yes".to_owned(),
        ]
        .to_vec();
        let code = super::migrate_v2_wizard(&arguments, 0);
        assert_eq!(format!("{code:?}"), format!("{:?}", std::process::ExitCode::SUCCESS));
        assert!(import::imported(&layout).is_some());
    }
}
