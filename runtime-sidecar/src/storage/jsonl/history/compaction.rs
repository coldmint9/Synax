





















use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::{Duration, SystemTime};

use crate::storage::jsonl::{layout, seglog};

use super::{ACTIVE_FILE, HISTORY_FILE};












pub const MIN_PENDING_BYTES: u64 = 2 * 1024 * 1024;

pub const MIN_IDLE: Duration = Duration::from_secs(60 * 60);

pub const MAX_FILES_PER_PASS: usize = 16;




pub const FIRST_PASS_DELAY: Duration = Duration::from_secs(2 * 60);

pub const PASS_INTERVAL: Duration = Duration::from_secs(30 * 60);








pub fn enabled_from_env(value: Option<&std::ffi::OsStr>) -> bool {
    match value.and_then(std::ffi::OsStr::to_str) {
        Some(text) => !matches!(
            text.trim().to_ascii_lowercase().as_str(),
            "0" | "false" | "off" | "no"
        ),
        None => true,
    }
}


#[derive(Debug, Clone, Copy)]
pub struct CompactionOptions {
    pub min_pending: u64,
    pub min_idle: Duration,
    pub max_files: usize,
    pub dry_run: bool,
}

impl CompactionOptions {
    
    
    
    pub fn from_env() -> Self {
        let default = Self::default();
        if matches!(
            std::env::var("SYNAX_COMPACT_FORCE").as_deref(),
            Ok("1") | Ok("true") | Ok("yes")
        ) {
            return Self {
                min_pending: 0,
                min_idle: std::time::Duration::ZERO,
                ..default
            };
        }
        let min_pending = std::env::var("SYNAX_COMPACT_MIN_PENDING")
            .ok()
            .and_then(|value| value.parse::<u64>().ok())
            .unwrap_or(default.min_pending);
        let min_idle = std::env::var("SYNAX_COMPACT_MIN_IDLE_SECS")
            .ok()
            .and_then(|value| value.parse::<u64>().ok())
            .map(std::time::Duration::from_secs)
            .unwrap_or(default.min_idle);
        Self {
            min_pending,
            min_idle,
            ..default
        }
    }
}

impl Default for CompactionOptions {
    fn default() -> Self {
        Self {
            min_pending: MIN_PENDING_BYTES,
            min_idle: MIN_IDLE,
            max_files: MAX_FILES_PER_PASS,
            dry_run: false,
        }
    }
}


#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct CompactionReport {
    pub scanned: usize,
    pub folded: usize,
    pub skipped: usize,
    pub failed: usize,
    
    pub folded_bytes: u64,
}

impl CompactionReport {
    pub fn is_empty(&self) -> bool {
        self.folded == 0
    }

    
    pub fn summary(&self) -> String {
        format!(
            "compaction folded={} scanned={} skipped={} failed={} foldedBytes={}",
            self.folded, self.scanned, self.skipped, self.failed, self.folded_bytes
        )
    }
}






fn history_sessions(root: &Path) -> impl Iterator<Item = fs::DirEntry> {
    fs::read_dir(root.join(layout::SESSIONS_DIR))
        .into_iter()
        .flat_map(layout::session_directories)
}

pub fn compact_cold_logs(root: &Path, options: &CompactionOptions) -> CompactionReport {
    let mut report = CompactionReport::default();
    if options.max_files > 0 {
        for session in history_sessions(root) {
            let path = layout::history_dir(&session.path()).join(HISTORY_FILE);
            compact_log(&path, options, &mut report);
            if report.folded >= options.max_files {
                break;
            }
        }
    }
    report
}

fn compact_log(path: &Path, options: &CompactionOptions, report: &mut CompactionReport) {
    let Ok(metadata) = fs::metadata(path) else {
        return;
    };
    report.scanned += 1;
    
    
    
    if path
        .parent()
        .and_then(Path::parent)
        .is_some_and(|session| session.join(ACTIVE_FILE).exists())
    {
        report.skipped += 1;
        return;
    }
    let idle = metadata
        .modified()
        .ok()
        .and_then(|modified| SystemTime::now().duration_since(modified).ok());
    
    if !idle.is_some_and(|idle| idle >= options.min_idle) {
        report.skipped += 1;
        return;
    }
    let Ok(segment) = seglog::Segment::open_readonly(path) else {
        report.failed += 1;
        return;
    };
    let pending = segment.committed().saturating_sub(segment.prefix_covered());
    if pending < options.min_pending {
        report.skipped += 1;
        return;
    }
    if options.dry_run {
        report.folded += 1;
        report.folded_bytes += pending;
        return;
    }
    let committed = segment.committed();
    drop(segment);
    match seglog::seal(path, committed, &seglog::blocklog::HISTORY) {
        Ok(Some(_)) => {
            report.folded += 1;
            report.folded_bytes += pending;
        }
        Ok(None) => report.skipped += 1,
        Err(error) => {
            report.failed += 1;
            tracing::warn!(
                event = "storage.history_compaction_failed",
                path = %path.display(),
                error = %error,
                "Cold history log stays uncompressed"
            );
        }
    }
}







pub const COMPACT_FLAG: &str = "--compact-cold-logs";


pub const UNSEAL_FLAG: &str = "--unseal-history";








pub const SLIM_FLAG: &str = "--slim-history";


#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct SlimReport {
    pub scanned: usize,
    pub slimmed: usize,
    pub skipped: usize,
    pub failed: usize,
    pub bytes_before: u64,
    pub bytes_after: u64,
}

impl SlimReport {
    pub fn summary(&self) -> String {
        let saved = self.bytes_before.saturating_sub(self.bytes_after);
        format!(
            "slim scanned={} slimmed={} skipped={} failed={} before={} after={} saved={}",
            self.scanned,
            self.slimmed,
            self.skipped,
            self.failed,
            self.bytes_before,
            self.bytes_after,
            saved
        )
    }
}






fn visit_idle_histories(root: &Path, mut visit: impl FnMut(&Path)) -> usize {
    let mut active = 0;
    for session in history_sessions(root) {
        let path = session.path();
        if path.join(ACTIVE_FILE).exists() {
            active += 1;
        } else {
            visit(&layout::history_dir(&path).join(HISTORY_FILE));
        }
    }
    active
}

pub fn slim_all(root: &Path) -> SlimReport {
    let mut report = SlimReport::default();
    let active = visit_idle_histories(root, |path| slim_log(path, &mut report));
    report.skipped += active;
    report
}

fn slim_log(path: &Path, report: &mut SlimReport) {
    if !path.exists() {
        return;
    }
    report.scanned += 1;
    let Ok(segment) = seglog::Segment::open_readonly(path) else {
        report.failed += 1;
        return;
    };
    let Ok(frames) = segment.read_all() else {
        report.failed += 1;
        return;
    };
    drop(segment);
    let mut out: Vec<u8> = Vec::new();
    let mut changed = false;
    for (_, payload) in &frames {
        let encoded = match serde_json::from_slice::<serde_json::Value>(payload) {
            Ok(mut value) => {
                if strip_attribution(&mut value) {
                    changed = true;
                }
                serde_json::to_vec(&value).unwrap_or_else(|_| payload.clone())
            }
            
            Err(_) => payload.clone(),
        };
        let length = match u32::try_from(encoded.len()) {
            Ok(length) => length,
            Err(_) => {
                report.failed += 1;
                return;
            }
        };
        out.extend_from_slice(&length.to_le_bytes());
        out.extend_from_slice(&encoded);
    }
    if !changed {
        report.skipped += 1;
        return;
    }
    let before: u64 = frames
        .iter()
        .map(|(_, payload)| payload.len() as u64 + 4)
        .sum();
    if let Err(error) = replace_with_plain(path, &out) {
        report.failed += 1;
        tracing::warn!(
            event = "storage.history_slim_failed",
            path = %path.display(),
            error = %error,
            "History log keeps its attribution ledger"
        );
        return;
    }
    let _ = seglog::drop_blocks(path);
    drop_stale_index(path);
    report.slimmed += 1;
    report.bytes_before += before;
    report.bytes_after += out.len() as u64;
}


fn strip_attribution(value: &mut serde_json::Value) -> bool {
    let Some(raw) = value
        .get_mut("value")
        .and_then(|value| value.get_mut("metadata"))
        .and_then(|metadata| metadata.get_mut("usage"))
        .and_then(|usage| usage.get_mut("raw"))
        .and_then(|raw| raw.as_object_mut())
    else {
        return false;
    };
    raw.remove("attribution").is_some()
}


#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct UnsealReport {
    pub scanned: usize,
    pub unsealed: usize,
    pub skipped: usize,
    pub failed: usize,
    
    pub rewritten_bytes: u64,
}

impl UnsealReport {
    pub fn summary(&self) -> String {
        format!(
            "unseal scanned={} unsealed={} skipped={} failed={} rewrittenBytes={}",
            self.scanned, self.unsealed, self.skipped, self.failed, self.rewritten_bytes
        )
    }
}








pub fn unseal_all(root: &Path) -> UnsealReport {
    let mut report = UnsealReport::default();
    let active = visit_idle_histories(root, |path| unseal_log(path, &mut report));
    report.skipped += active;
    report
}

fn unseal_log(path: &Path, report: &mut UnsealReport) {
    if !path.exists() {
        return;
    }
    report.scanned += 1;
    let Ok(segment) = seglog::Segment::open_readonly(path) else {
        report.failed += 1;
        return;
    };
    let committed = segment.committed();
    if segment.prefix_covered() == 0 || committed == 0 {
        report.skipped += 1;
        return;
    }
    let bytes = match segment.bytes(0, committed) {
        Ok(bytes) => bytes,
        Err(error) => {
            report.failed += 1;
            tracing::warn!(
                event = "storage.history_unseal_failed",
                path = %path.display(),
                error = %error,
                "History log stays compressed"
            );
            return;
        }
    };
    drop(segment);
    if let Err(error) = replace_with_plain(path, &bytes) {
        report.failed += 1;
        tracing::warn!(
            event = "storage.history_unseal_failed",
            path = %path.display(),
            error = %error,
            "History log stays compressed"
        );
        return;
    }
    if let Err(error) = seglog::drop_blocks(path) {
        report.failed += 1;
        tracing::warn!(
            event = "storage.history_unseal_blocks_failed",
            path = %path.display(),
            error = %error,
            "Block files left behind"
        );
        return;
    }
    drop_stale_index(path);
    report.unsealed += 1;
    report.rewritten_bytes += bytes.len() as u64;
}



fn drop_stale_index(path: &Path) {
    if let Some(directory) = path.parent() {
        let _ = fs::remove_file(directory.join(super::checkpoint::FILE));
    }
}



fn replace_with_plain(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let temporary = path.with_extension(format!("plain.{}", uuid::Uuid::new_v4()));
    {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)?;
        std::io::Write::write_all(&mut file, bytes)?;
        file.sync_all()?;
    }
    fs::rename(&temporary, path)?;
    if let Some(parent) = path.parent() {
        if let Ok(directory) = fs::File::open(parent) {
            let _ = directory.sync_all();
        }
    }
    Ok(())
}






pub struct CompactionSupervisor {
    stop: Arc<AtomicBool>,
    wake: mpsc::Sender<()>,
    worker: Option<std::thread::JoinHandle<()>>,
}

impl CompactionSupervisor {
    
    
    
    
    pub fn stop(mut self) {
        self.halt();
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }

    fn halt(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        let _ = self.wake.send(());
    }
}

impl Drop for CompactionSupervisor {
    fn drop(&mut self) {
        self.halt();
    }
}





pub fn supervise(root: PathBuf) -> CompactionSupervisor {
    let stop = Arc::new(AtomicBool::new(false));
    let (wake, signals) = mpsc::channel::<()>();
    let worker_stop = stop.clone();
    let worker = std::thread::Builder::new()
        .name("compaction-supervisor".into())
        .spawn(move || {
            if wait(&signals, &worker_stop, FIRST_PASS_DELAY) {
                return;
            }
            loop {
                if let Err(error) = run_pass_in_child(&root) {
                    tracing::warn!(
                        event = "storage.history_compaction_spawn_failed",
                        error = %error,
                        "Could not start a compaction pass"
                    );
                }
                if wait(&signals, &worker_stop, PASS_INTERVAL) {
                    return;
                }
            }
        })
        .ok();
    CompactionSupervisor { stop, wake, worker }
}


fn run_pass_in_child(root: &Path) -> std::io::Result<()> {
    let executable = std::env::current_exe()?;
    let child = spawn_compactor(&executable, root)?;
    let started = std::time::Instant::now();
    
    
    
    
    let output = child.wait_with_output()?;
    let summary = String::from_utf8_lossy(&output.stdout);
    let summary = summary.trim();
    let duration_ms = started.elapsed().as_millis() as u64;
    if output.status.success() {
        tracing::info!(
            event = "storage.history_compaction_pass",
            duration_ms,
            summary = %summary,
            "Compaction pass finished"
        );
    } else {
        tracing::warn!(
            event = "storage.history_compaction_exit",
            code = output.status.code(),
            duration_ms,
            summary = %summary,
            "Compaction pass did not exit cleanly"
        );
    }
    Ok(())
}

fn spawn_compactor(executable: &Path, root: &Path) -> std::io::Result<std::process::Child> {
    let configure = |command: &mut std::process::Command| {
        command
            .arg(COMPACT_FLAG)
            .env("SYNAX_RUNTIME_STORE_PATH", root)
            .stdin(Stdio::null())
            
            .stdout(Stdio::piped())
            
            
            .stderr(Stdio::inherit());
    };
    #[cfg(unix)]
    {
        
        
        let mut command = std::process::Command::new("nice");
        command.args(["-n", "19"]).arg(executable);
        configure(&mut command);
        match command.spawn() {
            Ok(child) => return Ok(child),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
    }
    let mut command = std::process::Command::new(executable);
    configure(&mut command);
    command.spawn()
}


fn wait(signals: &mpsc::Receiver<()>, stop: &AtomicBool, duration: Duration) -> bool {
    match signals.recv_timeout(duration) {
        
        Ok(()) | Err(RecvTimeoutError::Disconnected) => true,
        Err(RecvTimeoutError::Timeout) => stop.load(Ordering::Relaxed),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::jsonl::file::AppendFile;

    fn temp(tag: &str) -> PathBuf {
        let path =
            std::env::temp_dir().join(format!("synax-compaction-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        path
    }

    fn seed(root: &Path, session: &str, frames: usize, size: usize) -> PathBuf {
        let directory =
            layout::history_dir(&layout::session_dir(root, session).expect("valid session id"));
        fs::create_dir_all(&directory).unwrap();
        let path = directory.join(HISTORY_FILE);
        let mut file = AppendFile::open(&path).unwrap();
        let payload = vec![b'h'; size];
        for _ in 0..frames {
            file.append(&payload).unwrap();
        }
        file.sync().unwrap();
        path
    }

    fn options(min_pending: u64, min_idle: Duration) -> CompactionOptions {
        CompactionOptions {
            min_pending,
            min_idle,
            max_files: 4,
            dry_run: false,
        }
    }

    #[test]
    fn compaction_is_on_unless_the_environment_disables_it() {
        use std::ffi::OsStr;
        assert!(enabled_from_env(None), "unset keeps compaction on");
        assert!(enabled_from_env(Some(OsStr::new("1"))));
        assert!(enabled_from_env(Some(OsStr::new(""))));
        for off in ["0", "false", "FALSE", " off ", "no"] {
            assert!(
                !enabled_from_env(Some(OsStr::new(off))),
                "{off:?} should disable compaction"
            );
        }
    }

    #[test]
    fn the_default_threshold_folds_an_ordinary_session_log() {
        let root = temp("default-threshold");
        
        
        let ordinary = seed(&root, "ordinary", 40, 64 * 1024);
        let tiny = seed(&root, "tiny", 8, 1024);

        let report = compact_cold_logs(&root, &options(MIN_PENDING_BYTES, Duration::ZERO));
        assert_eq!(report.folded, 1, "{report:?}");
        assert!(layout::block_path(&ordinary).exists());
        assert!(!layout::block_path(&tiny).exists());
        assert!(fs::metadata(&tiny).unwrap().len() > 0);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_cold_log_is_folded_once_and_still_replays_identically() {
        let root = temp("fold");
        let path = seed(&root, "s1", 64, 64);
        let before = seglog::read_all(&path).unwrap();

        let report = compact_cold_logs(&root, &options(1024, Duration::ZERO));
        assert_eq!(report.folded, 1, "{report:?}");
        assert_eq!(report.failed, 0, "{report:?}");
        assert_eq!(fs::metadata(&path).unwrap().len(), 0);
        assert!(layout::block_path(&path).exists());
        assert_eq!(seglog::read_all(&path).unwrap(), before);

        
        
        let again = compact_cold_logs(&root, &options(1024, Duration::ZERO));
        assert_eq!(again.folded, 0, "{again:?}");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_recent_or_small_log_is_left_plain_and_cheap_to_open() {
        let root = temp("skip");
        let recent = seed(&root, "recent", 64, 64);
        let small = seed(&root, "small", 1, 8);

        
        let report = compact_cold_logs(&root, &options(1024, Duration::from_secs(3600)));
        assert_eq!(report.folded, 0, "{report:?}");
        assert!(!layout::block_path(&recent).exists());

        
        let report = compact_cold_logs(&root, &options(1024, Duration::ZERO));
        assert_eq!(report.folded, 1, "{report:?}");
        assert!(layout::block_path(&recent).exists());
        assert!(!layout::block_path(&small).exists());
        assert!(fs::metadata(&small).unwrap().len() > 0);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_dry_run_reports_the_candidate_without_touching_it() {
        let root = temp("dry");
        let path = seed(&root, "s1", 64, 64);
        let len = fs::metadata(&path).unwrap().len();
        let dry = CompactionOptions {
            dry_run: true,
            ..options(1024, Duration::ZERO)
        };
        let report = compact_cold_logs(&root, &dry);
        assert_eq!(report.folded, 1, "{report:?}");
        assert_eq!(report.folded_bytes, len);
        assert_eq!(fs::metadata(&path).unwrap().len(), len);
        assert!(!layout::block_path(&path).exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_log_held_open_by_another_process_is_never_folded() {
        let root = temp("active");
        let path = seed(&root, "s1", 64, 64);
        let session = path.parent().and_then(Path::parent).unwrap().to_path_buf();
        let marked = options(1024, Duration::ZERO);

        
        fs::write(session.join(ACTIVE_FILE), "4242").unwrap();
        let report = compact_cold_logs(&root, &marked);
        assert_eq!(report.folded, 0, "{report:?}");
        assert!(fs::metadata(&path).unwrap().len() > 0);
        assert!(!layout::block_path(&path).exists());

        
        fs::remove_file(session.join(ACTIVE_FILE)).unwrap();
        let report = compact_cold_logs(&root, &marked);
        assert_eq!(report.folded, 1, "{report:?}");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn opening_a_session_marks_its_log_and_dropping_it_clears_the_mark() {
        let root = temp("marker");
        let session_directory = layout::session_dir(&root, "s1").unwrap();
        let directory = layout::history_dir(&session_directory);
        fs::create_dir_all(&directory).unwrap();
        {
            let mut file = AppendFile::open(&directory.join(HISTORY_FILE)).unwrap();
            let record = crate::storage::jsonl::record::Record::HistoryAux(
                super::super::AuxRecord::Set("k".into(), Some(serde_json::json!(1))),
            );
            file.append(&record.encode()).unwrap();
            file.sync().unwrap();
        }
        assert!(!session_directory.join(ACTIVE_FILE).exists());
        {
            let opened = super::super::HistorySession::open(&root, "s1").unwrap();
            assert!(session_directory.join(ACTIVE_FILE).exists());
            drop(opened);
        }
        assert!(!session_directory.join(ACTIVE_FILE).exists());
        fs::remove_dir_all(root).unwrap();
    }
}
