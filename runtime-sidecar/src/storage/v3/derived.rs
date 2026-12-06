



















use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::io::{self, Read, Write};
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize, de::DeserializeOwned};

use crate::runtime::input_queue::QueueState;
use crate::runtime::projection::UiSnapshot;
use crate::runtime::session_types::ControlState;
use crate::storage::jsonl::portable_io::sync_directory;
use crate::storage::jsonl::record::SnapshotCond;
use crate::storage::jsonl::session::{
    SessionActor, StoredReceipt, checkpoint,
    checkpoint::Event,
    load::Loaded,
};
use crate::storage::jsonl::{JsonlError, JsonlResult};
use crate::storage::runtime_root::RuntimeRoot;

use super::V3Result;
use super::SessionMeta;
use super::layout::V3Layout;
use super::row_cache;
use super::runtime_root::V3RuntimeRoot;



const PER_SESSION: Duration = Duration::from_millis(50);



#[cfg(not(test))]
const IDLE_POLL: Duration = Duration::from_millis(250);

#[cfg(test)]
const IDLE_POLL: Duration = Duration::from_millis(5);






#[cfg(not(test))]
const RESCAN_EVERY: Duration = Duration::from_secs(60);


#[cfg(test)]
const RESCAN_EVERY: Duration = Duration::from_millis(50);



const RETRY_AFTER: Duration = Duration::from_secs(60);









#[cfg(not(test))]
const ACTIVE_RUN_PAUSE: Duration = Duration::from_secs(1);


#[cfg(test)]
const ACTIVE_RUN_PAUSE: Duration = Duration::from_millis(60);


const WAKE_SLICE: Duration = Duration::from_millis(10);







pub const RUNTIME_CKPT_VERSION: u32 = 1;





pub const HISTORY_CKPT_VERSION: u32 = 1;



const MAX_CKPT_PAYLOAD: u64 = 256 * 1024 * 1024;

const CKPT_WINDOW_LOG: u32 = 23;


const CKPT_LEVEL: i32 = 1;








#[derive(Debug, Serialize, Deserialize)]
pub struct Ckpt<P> {
    
    pub ver: u32,
    
    pub covered: u64,
    
    pub frames: u64,
    pub payload: P,
}

impl<P: DeserializeOwned> Ckpt<P> {
    
    
    pub fn read(path: &Path, version: u32) -> Option<Self> {
        let bytes = fs::read(path).ok()?;
        if bytes.len() < 4 {
            return None;
        }
        let (crc, body) = bytes.split_at(4);
        if crc32fast::hash(body) != u32::from_le_bytes(crc.try_into().ok()?) {
            return None;
        }
        let saved: Self = serde_json::from_slice(&decompress(body)?).ok()?;
        (saved.ver == version).then_some(saved)
    }
}

impl<P: Serialize> Ckpt<P> {
    
    
    
    
    
    
    pub fn to_json(&self) -> V3Result<Vec<u8>> {
        Ok(serde_json::to_vec(self)?)
    }

    
    
    pub fn write(&self, path: &Path) -> V3Result<()> {
        publish_checkpoint(&self.to_json()?, path)
    }
}


pub fn publish_checkpoint(json: &[u8], path: &Path) -> V3Result<()> {
    let body = compress(json)?;
    let mut bytes = Vec::with_capacity(4 + body.len());
    bytes.extend_from_slice(&crc32fast::hash(&body).to_le_bytes());
    bytes.extend_from_slice(&body);
    let temporary = path.with_extension(format!("tmp.{}", uuid::Uuid::new_v4()));
    let written = (|| -> io::Result<()> {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
        fs::rename(&temporary, path)?;
        if let Some(parent) = path.parent() {
            sync_directory(parent)?;
        }
        Ok(())
    })();
    if let Err(error) = written {
        let _ = fs::remove_file(&temporary);
        return Err(error.into());
    }
    Ok(())
}








#[derive(Serialize, Deserialize)]
pub struct RuntimeSnapshot {
    
    pub commit: u64,
    pub state: SnapshotCond,
    pub projection: UiSnapshot,
    pub control: ControlState,
    pub queue: QueueState,
    events: Vec<Event>,
    receipts: Vec<((String, String), StoredReceipt)>,
}

impl RuntimeSnapshot {
    
    
    
    
    pub fn capture(actor: &SessionActor) -> Option<Self> {
        let projection = actor.projection.as_ref()?;
        Some(Self {
            commit: actor.commit,
            state: actor.state.clone(),
            projection: serde_json::from_value(projection.to_json()).ok()?,
            control: actor.control.clone(),
            queue: actor.queue.clone(),
            events: actor.events.iter().map(Event::from_committed).collect(),
            
            
            
            
            receipts: actor
                .receipts
                .iter()
                .filter(|((scope, _), _)| scope != "stream")
                .map(|(key, receipt)| (key.clone(), receipt.clone()))
                .collect(),
        })
    }

    
    
    pub fn restore(self, loaded: &mut Loaded) {
        checkpoint::restore(
            loaded,
            self.commit,
            self.state,
            self.projection,
            self.control,
            self.queue,
            self.events,
            self.receipts,
        );
    }
}



pub fn read_runtime_checkpoint(layout: &V3Layout, id: &str) -> Option<Ckpt<RuntimeSnapshot>> {
    let path = layout.runtime_ckpt_path(id).ok()?;
    Ckpt::read(&path, RUNTIME_CKPT_VERSION)
}





pub fn write_runtime_checkpoint(
    layout: &V3Layout,
    id: &str,
    checkpoint: &Ckpt<RuntimeSnapshot>,
) -> V3Result<()> {
    checkpoint.write(&layout.runtime_ckpt_path(id)?)
}

fn compress(json: &[u8]) -> V3Result<Vec<u8>> {
    let mut encoder = zstd::stream::write::Encoder::new(Vec::new(), CKPT_LEVEL)?;
    encoder.window_log(CKPT_WINDOW_LOG)?;
    encoder.set_pledged_src_size(Some(json.len() as u64))?;
    encoder.write_all(json)?;
    Ok(encoder.finish()?)
}

fn decompress(body: &[u8]) -> Option<Vec<u8>> {
    let mut decoder = zstd::stream::read::Decoder::with_buffer(body).ok()?;
    decoder.window_log_max(CKPT_WINDOW_LOG).ok()?;
    let mut json = Vec::new();
    decoder
        .by_ref()
        .take(MAX_CKPT_PAYLOAD)
        .read_to_end(&mut json)
        .ok()?;
    Some(json)
}






pub struct Rebuilder {
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl Rebuilder {
    
    
    
    
    
    
    
    
    
    
    pub fn start(root: Arc<V3RuntimeRoot>) -> Self {
        Self::start_with(root, Vec::new())
    }

    
    
    
    
    
    
    
    pub fn start_with(root: Arc<V3RuntimeRoot>, seed: Vec<String>) -> Self {
        let stop = Arc::new(AtomicBool::new(false));
        let thread = {
            let stop = Arc::clone(&stop);
            thread::Builder::new()
                .name("v3-row-rebuild".into())
                .spawn(move || rebuild_loop(root, stop, seed))
        };
        let thread = match thread {
            Ok(thread) => Some(thread),
            Err(error) => {
                
                
                tracing::warn!(
                    event = "storage.rebuild_thread_failed",
                    %error,
                    "could not start the v3 list row rebuild task"
                );
                None
            }
        };
        Self { stop, thread }
    }

    
    pub fn shutdown(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

impl Drop for Rebuilder {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn rebuild_loop(root: Arc<V3RuntimeRoot>, stop: Arc<AtomicBool>, seed: Vec<String>) {
    
    
    run_rebuild(root, stop, seed, &|root: &V3RuntimeRoot| {
        root.has_active_run()
    });
}







fn beat(run_active: bool) -> Duration {
    if run_active {
        ACTIVE_RUN_PAUSE
    } else {
        PER_SESSION
    }
}






fn run_rebuild(
    root: Arc<V3RuntimeRoot>,
    stop: Arc<AtomicBool>,
    seed: Vec<String>,
    active_run: &dyn Fn(&V3RuntimeRoot) -> bool,
) {
    let mut queue: VecDeque<String> = VecDeque::new();
    let mut queued: HashSet<String> = HashSet::new();
    
    
    let mut retry_at: HashMap<String, Instant> = HashMap::new();
    
    
    
    let mut settled: HashSet<String> = HashSet::new();
    
    
    
    
    let mut checkpoints_pending = false;

    
    
    for id in seed {
        enqueue(&mut queue, &mut queued, &retry_at, id);
    }
    for id in backlog(root.store().layout()) {
        enqueue(&mut queue, &mut queued, &retry_at, id);
    }
    let mut scanned_at = Instant::now();

    loop {
        if stop.load(Ordering::Relaxed) {
            return;
        }
        
        
        
        
        
        
        let run_active = active_run(&root);
        
        
        
        
        root.evict_idle();
        for id in root.store().store().take_stale() {
            enqueue(&mut queue, &mut queued, &retry_at, id);
        }
        if queue.is_empty() {
            
            
            
            
            if checkpoints_pending {
                root.save_checkpoints();
                checkpoints_pending = false;
            }
            
            
            
            
            if scanned_at.elapsed() >= RESCAN_EVERY {
                for id in backlog(root.store().layout()) {
                    enqueue(&mut queue, &mut queued, &retry_at, id);
                }
                scanned_at = Instant::now();
            }
            if queue.is_empty()
                && let Some(id) = next_pending(&root, &queued, &retry_at, &settled)
            {
                enqueue(&mut queue, &mut queued, &retry_at, id);
            }
        }
        requeue_due(&mut queue, &mut queued, &mut retry_at);

        let Some(id) = queue.pop_front() else {
            
            
            
            
            
            if checkpoints_pending {
                root.save_checkpoints();
                checkpoints_pending = false;
            }
            pause(&stop, IDLE_POLL);
            continue;
        };
        queued.remove(&id);
        match rebuild_one(&root, &id) {
            
            
            
            Ok(Rebuilt::Done) => checkpoints_pending = true,
            
            Ok(Rebuilt::Nothing) => {
                settled.insert(id);
                checkpoints_pending = true;
            }
            Err(error) => {
                tracing::warn!(
                    event = "storage.rebuild_failed",
                    session_id = %id,
                    error = %error,
                    "list row rebuild failed; the session stays pending"
                );
                retry_at.insert(id, Instant::now() + RETRY_AFTER);
            }
        }
        pause(&stop, beat(run_active));
    }
}









#[cfg(test)]
const CHECKPOINT_FRAME_TRIGGER: u64 = 2_000;

enum Rebuilt {
    Done,
    Nothing,
}











fn rebuild_one(root: &V3RuntimeRoot, id: &str) -> JsonlResult<Rebuilt> {
    
    
    
    if root.projects_no_row(id)
        || root.failed_conversion(id).is_some()
        || !root.session_exists(id)
    {
        return Ok(Rebuilt::Nothing);
    }
    let cold = !root.is_cached(id);
    let row = root.rebuild_derived(id)?;
    if row.is_some() {
        
        
        
        let written =
            crate::storage::jsonl::history::rebuild_v3_checkpoint(root.store().store(), id)
                .map_err(|error| {
                    JsonlError::corrupt(
                        root.store().layout().root().to_path_buf(),
                        0,
                        format!("{id}: history.ckpt: {error}"),
                    )
                })?;
        if written {
            tracing::debug!(event = "storage.history_checkpoint_rebuilt", session_id = %id);
        }
        if cold {
            root.release_repaired(id);
        }
        Ok(Rebuilt::Done)
    } else {
        if cold {
            root.release_repaired(id);
        }
        Ok(Rebuilt::Nothing)
    }
}













pub fn rebuild_now(root: &V3RuntimeRoot, ids: &[String]) -> usize {
    let workers = std::thread::available_parallelism()
        .map(|parallelism| parallelism.get())
        .unwrap_or(4)
        .clamp(1, 8)
        .min(ids.len().max(1));
    let rebuilt = AtomicUsize::new(0);
    let next = AtomicUsize::new(0);
    std::thread::scope(|scope| {
        for _ in 0..workers {
            scope.spawn(|| loop {
                let index = next.fetch_add(1, Ordering::Relaxed);
                let Some(id) = ids.get(index) else { break };
                match rebuild_one(root, id) {
                    Ok(_) => {
                        rebuilt.fetch_add(1, Ordering::Relaxed);
                    }
                    Err(error) => tracing::warn!(
                        event = "storage.rebuild_failed",
                        session_id = %id,
                        error = %error,
                        "could not build the derived files of a converted session"
                    ),
                }
            });
        }
    });
    
    
    root.save_checkpoints();
    rebuilt.load(Ordering::Relaxed)
}






fn next_pending(
    root: &V3RuntimeRoot,
    queued: &HashSet<String>,
    retry_at: &HashMap<String, Instant>,
    settled: &HashSet<String>,
) -> Option<String> {
    let now = Instant::now();
    root.index().pending().into_iter().find(|id| {
        !queued.contains(id)
            && !settled.contains(id)
            && retry_at.get(id).is_none_or(|at| *at <= now)
    })
}



fn enqueue(
    queue: &mut VecDeque<String>,
    queued: &mut HashSet<String>,
    retry_at: &HashMap<String, Instant>,
    id: String,
) {
    if queued.contains(&id) || retry_at.contains_key(&id) {
        return;
    }
    queued.insert(id.clone());
    queue.push_back(id);
}


fn requeue_due(
    queue: &mut VecDeque<String>,
    queued: &mut HashSet<String>,
    retry_at: &mut HashMap<String, Instant>,
) {
    let now = Instant::now();
    let due: Vec<String> = retry_at
        .iter()
        .filter(|(_, at)| **at <= now)
        .map(|(id, _)| id.clone())
        .collect();
    for id in due {
        retry_at.remove(&id);
        enqueue(queue, queued, retry_at, id);
    }
}









fn backlog(layout: &V3Layout) -> Vec<String> {
    match row_cache::scan(layout) {
        Ok(rows) => rows
            .into_iter()
            .filter(|meta| {
                
                
                
                if meta.projects_no_row() || meta.extra.contains_key(super::import::IMPORT_FAILED) {
                    return false;
                }
                let stale_row = meta.row.is_some() && !meta.row_is_fresh();
                stale_row || needs_checkpoint(layout, meta)
            })
            .map(|meta| meta.id)
            .collect(),
        Err(error) => {
            tracing::warn!(
                event = "storage.rebuild_scan_failed",
                root = %layout.root().display(),
                %error,
                "could not scan v3 sessions for stale derived files"
            );
            Vec::new()
        }
    }
}









fn needs_checkpoint(_layout: &V3Layout, _meta: &SessionMeta) -> bool {
    
    false
}




fn pause(stop: &AtomicBool, duration: Duration) {
    let deadline = Instant::now() + duration;
    loop {
        if stop.load(Ordering::Relaxed) {
            return;
        }
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return;
        }
        thread::sleep(left.min(WAKE_SLICE));
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::time::{Duration, Instant};

    use serde_json::json;
    use tempfile::TempDir;

    use super::*;
    use crate::storage::jsonl::hot::HotOps;
    use crate::storage::v3::layout::V3Layout;
    use crate::storage::v3::session::test_support::test_store;

    fn seed(id: &str, project: &str) -> Vec<u8> {
        serde_json::to_vec(&json!({
            "id": id,
            "projectId": project,
            "status": "queued",
            "updatedAt": "2026-11-17"
        }))
        .expect("seed json")
    }

    
    
    #[derive(Debug, PartialEq, Serialize, Deserialize)]
    struct Payload {
        name: String,
        items: Vec<u32>,
    }

    fn sample() -> Ckpt<Payload> {
        Ckpt {
            ver: RUNTIME_CKPT_VERSION,
            covered: 4096,
            frames: 2_001,
            payload: Payload {
                name: "session".into(),
                items: (0..64).collect(),
            },
        }
    }

    #[test]
    fn a_checkpoint_round_trips_through_its_container() {
        let dir = TempDir::new().expect("temp root");
        let path = dir.path().join("runtime.ckpt");
        let saved = sample();
        saved.write(&path).expect("write");

        let read = Ckpt::<Payload>::read(&path, RUNTIME_CKPT_VERSION).expect("a usable file");
        assert_eq!(read.covered, saved.covered);
        assert_eq!(read.frames, saved.frames);
        assert_eq!(read.payload, saved.payload);
        
        assert_eq!(
            std::fs::read_dir(dir.path()).expect("dir").count(),
            1,
            "the temporary file does not outlive the rename"
        );
    }

    
    
    
    #[test]
    fn a_corrupt_checkpoint_reads_as_no_checkpoint() {
        let dir = TempDir::new().expect("temp root");
        let path = dir.path().join("runtime.ckpt");
        sample().write(&path).expect("write");

        let mut bytes = std::fs::read(&path).expect("bytes");
        let last = bytes.len() - 1;
        bytes[last] ^= 0xff;
        std::fs::write(&path, &bytes).expect("flip a body byte");
        assert!(
            Ckpt::<Payload>::read(&path, RUNTIME_CKPT_VERSION).is_none(),
            "a byte that does not match the checksum is stale"
        );

        
        let body = b"not a zstd frame";
        let mut bytes = crc32fast::hash(body).to_le_bytes().to_vec();
        bytes.extend_from_slice(body);
        std::fs::write(&path, &bytes).expect("write garbage");
        assert!(
            Ckpt::<Payload>::read(&path, RUNTIME_CKPT_VERSION).is_none(),
            "an undecodable body is stale"
        );

        
        std::fs::write(&path, b"").expect("truncate");
        assert!(Ckpt::<Payload>::read(&path, RUNTIME_CKPT_VERSION).is_none());
    }

    #[test]
    fn a_checkpoint_of_another_version_reads_as_no_checkpoint() {
        let dir = TempDir::new().expect("temp root");
        let path = dir.path().join("runtime.ckpt");
        let mut saved = sample();
        saved.ver = RUNTIME_CKPT_VERSION + 1;
        saved.write(&path).expect("write");

        assert!(
            Ckpt::<Payload>::read(&path, RUNTIME_CKPT_VERSION).is_none(),
            "a payload this build does not understand is discarded, not parsed"
        );
        
        
        let read = Ckpt::<Payload>::read(&path, RUNTIME_CKPT_VERSION + 1).expect("its own version");
        assert_eq!(read.payload, sample().payload);
    }

    
    
    fn ready_root(store: &Arc<crate::storage::v3::V3Store>) -> Arc<V3RuntimeRoot> {
        let root = Arc::new(V3RuntimeRoot::open(Arc::clone(store)));
        for _ in 0..2000 {
            if root.index().is_ready() {
                return root;
            }
            std::thread::sleep(Duration::from_millis(2));
        }
        panic!("the v3 list index did not load");
    }

    fn read_meta(layout: &V3Layout, id: &str) -> crate::storage::v3::SessionMeta {
        row_cache::read(layout, id)
            .expect("meta read")
            .unwrap_or_else(|| panic!("{id} has a meta"))
    }

    
    fn wait_rebuilt(layout: &V3Layout, root: &V3RuntimeRoot, ids: &[&str]) -> bool {
        for _ in 0..1000 {
            let fresh = ids
                .iter()
                .all(|id| read_meta(layout, id).row_is_fresh());
            if fresh && root.index().pending().is_empty() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        false
    }

    
    
    
    fn seed_stale(layout: &V3Layout, store: &Arc<crate::storage::v3::V3Store>, id: &str) {
        {
            let ops = HotOps::new(Arc::new(V3RuntimeRoot::open(Arc::clone(store))));
            ops.ui_snapshot(id, Some(&seed(id, "please")))
                .expect("seed");
        }
        let mut row = read_meta(layout, id);
        assert!(row.row.is_some(), "the seed wrote a row");
        row.row_rev = row.rev.saturating_sub(1);
        row_cache::write_atomic(layout, &row).expect("rewrite stale meta");
    }

    
    
    
    
    #[test]
    fn a_persistent_active_run_throttles_the_rebuild_instead_of_stopping_it() {
        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        let store = test_store(layout.root());
        let ids = ["busy-a", "busy-b", "busy-c"];
        for id in ids {
            seed_stale(&layout, &store, id);
        }
        let root = ready_root(&store);
        assert_eq!(root.index().pending().len(), ids.len());

        let stop = Arc::new(AtomicBool::new(false));
        let beats = Arc::new(AtomicUsize::new(0));
        let thread = {
            let root = Arc::clone(&root);
            let stop = Arc::clone(&stop);
            let beats = Arc::clone(&beats);
            std::thread::spawn(move || {
                run_rebuild(root, stop, Vec::new(), &|_| {
                    beats.fetch_add(1, Ordering::Relaxed);
                    true
                })
            })
        };

        let started = Instant::now();
        let rebuilt = wait_rebuilt(&layout, &root, &ids);
        stop.store(true, Ordering::Relaxed);
        thread.join().expect("the rebuild thread leaves its loop");

        assert!(rebuilt, "the queue keeps moving while a run is active");
        assert!(
            beats.load(Ordering::Relaxed) >= ids.len(),
            "one whole session per beat, so every visit was its own iteration"
        );
        assert!(
            started.elapsed() >= ACTIVE_RUN_PAUSE * (ids.len() as u32 - 1),
            "the visits are spaced by the active-run beat, not run back to back"
        );
    }

    
    
    #[test]
    fn without_an_active_run_the_rebuild_keeps_the_normal_pace() {
        assert_eq!(beat(false), PER_SESSION);
        assert_eq!(beat(true), ACTIVE_RUN_PAUSE);
        assert!(
            ACTIVE_RUN_PAUSE > PER_SESSION,
            "the active-run beat has to be the slow one"
        );

        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        let store = test_store(layout.root());
        let ids = ["idle-a", "idle-b", "idle-c"];
        for id in ids {
            seed_stale(&layout, &store, id);
        }
        let root = ready_root(&store);

        let stop = Arc::new(AtomicBool::new(false));
        let thread = {
            let root = Arc::clone(&root);
            let stop = Arc::clone(&stop);
            std::thread::spawn(move || run_rebuild(root, stop, Vec::new(), &|_| false))
        };
        let rebuilt = wait_rebuilt(&layout, &root, &ids);
        stop.store(true, Ordering::Relaxed);
        thread.join().expect("the rebuild thread leaves its loop");

        assert!(rebuilt, "the idle path drains the queue as before");
    }

    
    
    
    #[cfg(unix)]
    #[test]
    fn a_failing_session_is_not_retried_on_every_beat_while_a_run_is_active() {
        use std::os::unix::fs::PermissionsExt;

        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        let store = test_store(layout.root());
        let id = "unwritable-row";
        seed_stale(&layout, &store, id);
        
        
        let directory = layout.session_dir(id).expect("session dir");
        let permissions = std::fs::metadata(&directory)
            .expect("dir metadata")
            .permissions();
        std::fs::set_permissions(&directory, std::fs::Permissions::from_mode(0o555))
            .expect("make the session directory read-only");

        let root = ready_root(&store);

        
        
        const PASSES: usize = 40;
        let stop = Arc::new(AtomicBool::new(false));
        let probe_stop = Arc::clone(&stop);
        let iterations = Arc::new(AtomicUsize::new(0));
        let thread = {
            let root = Arc::clone(&root);
            let iterations = Arc::clone(&iterations);
            std::thread::spawn(move || {
                run_rebuild(root, stop, Vec::new(), &|_| {
                    if iterations.fetch_add(1, Ordering::Relaxed) + 1 >= PASSES {
                        probe_stop.store(true, Ordering::Relaxed);
                    }
                    true
                })
            })
        };
        thread.join().expect("the rebuild thread leaves its loop");

        let (visits, _replays) = root.take_rebuild_replays();
        std::fs::set_permissions(&directory, permissions).expect("restore permissions");
        assert!(
            visits <= 1,
            "one attempt, then the retry cooldown holds it (visits = {visits} over {PASSES} passes)"
        );
    }

    
    
    #[test]
    fn a_missing_row_and_a_stale_row_are_rebuilt() {
        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        let store = test_store(layout.root());
        {
            let ops = HotOps::new(Arc::new(V3RuntimeRoot::open(Arc::clone(&store))));
            for id in ["stale-row", "missing-row"] {
                ops.ui_snapshot(id, Some(&seed(id, "prebuild")))
                    .expect("seed");
            }
        }

        
        let mut stale = read_meta(&layout, "stale-row");
        assert!(stale.row_is_fresh(), "the commit wrote the row");
        stale.row_rev = stale.rev.saturating_sub(1);
        row_cache::write_atomic(&layout, &stale).expect("rewrite stale meta");
        
        
        let mut missing = read_meta(&layout, "missing-row");
        missing.row = None;
        missing.row_rev = 0;
        row_cache::write_atomic(&layout, &missing).expect("rewrite missing meta");

        let root = ready_root(&store);
        assert_eq!(
            root.index().pending(),
            vec!["missing-row".to_owned(), "stale-row".to_owned()],
            "both sessions are listed as placeholders until they are rebuilt"
        );

        let _rebuilder = Rebuilder::start(Arc::clone(&root));
        assert!(
            wait_rebuilt(&layout, &root, &["stale-row", "missing-row"]),
            "the rebuild task publishes both rows"
        );
        for id in ["stale-row", "missing-row"] {
            let meta = read_meta(&layout, id);
            assert!(meta.row.is_some(), "{id} has a stored row");
            assert!(meta.row_is_fresh(), "{id}'s row matches its revision");
        }
        assert!(root.index().pending().is_empty());
        
        assert_eq!(
            root.index().summary("missing-row").expect("row")["projectId"],
            json!("prebuild")
        );
    }

    
    
    
    #[test]
    fn a_lease_update_that_advances_the_revision_without_the_row_is_rebuilt() {
        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        let store = test_store(layout.root());
        let id = "lease-session";
        let ops = HotOps::new(Arc::new(V3RuntimeRoot::open(Arc::clone(&store))));
        ops.ui_snapshot(id, Some(&seed(id, "please")))
            .expect("seed");
        let lease = serde_json::to_vec(&json!({
            "operation": "lease_open",
            "lease": {"leaseId": "process", "hostId": "host", "pid": 123, "state": "active"}
        }))
        .expect("lease payload");
        ops.control(id, "lease-1", 0, 0, "lease_update", &lease)
            .expect("lease update");

        let lagging = read_meta(&layout, id);
        assert!(lagging.row.is_some(), "the seed's row is still there");
        assert!(
            !lagging.row_is_fresh(),
            "the lease commit moved the revision past the row"
        );

        let root = ready_root(&store);
        let _rebuilder = Rebuilder::start(Arc::clone(&root));
        assert!(
            wait_rebuilt(&layout, &root, &[id]),
            "the lagging row is rebuilt"
        );
        let rebuilt = read_meta(&layout, id);
        assert!(rebuilt.row_is_fresh());
        assert_eq!(
            root.index().summary(id).expect("row")["projectId"],
            json!("please")
        );
    }

    
    
    fn append_history(store: &Arc<crate::storage::v3::V3Store>, id: &str) {
        use crate::storage::jsonl::history::HistoryObject;
        use crate::storage::jsonl::record::Record;
        use crate::storage::v3::V3StoreApi;

        let record = Record::HistoryObject(HistoryObject {
            object_id: "m-1".to_owned(),
            kind: "runtime.message".to_owned(),
            value: json!({"id": "m-1", "sessionId": id, "sequence": 1, "content": "hello"}),
            refs: Vec::new(),
        });
        let mut blobs = Vec::new();
        let frame = crate::storage::v3::compat::record_frame(&record, &mut blobs)
            .expect("history frame")
            .expect("a history record is a frame");
        store.append(id, &[frame]).expect("append");
    }

    
    fn wait_derived(layout: &V3Layout, root: &V3RuntimeRoot, id: &str) -> bool {
        for _ in 0..2000 {
            let row = read_meta(layout, id).row_is_fresh();
            let runtime = layout
                .runtime_ckpt_path(id)
                .is_ok_and(|path| path.is_file());
            let history = layout
                .history_ckpt_path(id)
                .is_ok_and(|path| path.is_file());
            if row && runtime && history && root.index().pending().is_empty() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        false
    }

    
    
    #[test]
    #[ignore = "v3 has no checkpoints"]

    fn a_rebuild_pass_writes_the_row_and_both_checkpoints() {
        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        let store = test_store(layout.root());
        let id = "derived-session";
        {
            let ops = HotOps::new(Arc::new(V3RuntimeRoot::open(Arc::clone(&store))));
            ops.ui_snapshot(id, Some(&seed(id, "please")))
                .expect("seed");
            append_history(&store, id);
            
            
            let lease = serde_json::to_vec(&json!({
                "operation": "lease_open",
                "lease": {"leaseId": "process", "hostId": "host", "pid": 123, "state": "active"}
            }))
            .expect("lease payload");
            ops.control(id, "lease-1", 0, 0, "lease_update", &lease)
                .expect("lease update");
        }
        assert!(
            !layout
                .history_ckpt_path(id)
                .expect("ckpt path")
                .exists(),
            "the writes left no history checkpoint behind"
        );

        let root = ready_root(&store);
        let _rebuilder = Rebuilder::start(Arc::clone(&root));
        assert!(
            wait_derived(&layout, &root, id),
            "the pass writes the row, runtime.ckpt and history.ckpt"
        );
        assert!(read_meta(&layout, id).row_is_fresh());
    }

    
    
    
    #[test]
    #[ignore = "v3 has no checkpoints"]

    fn rebuild_now_builds_the_checkpoints_a_conversion_left_out() {
        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        let store = test_store(layout.root());
        let id = "converted-session";
        {
            let ops = HotOps::new(Arc::new(V3RuntimeRoot::open(Arc::clone(&store))));
            ops.ui_snapshot(id, Some(&seed(id, "please")))
                .expect("seed");
            append_history(&store, id);
        }
        assert!(
            !layout.runtime_ckpt_path(id).expect("ckpt path").exists(),
            "the fixture stops where a conversion stops: no checkpoint"
        );

        let root = ready_root(&store);
        assert_eq!(rebuild_now(&root, &[id.to_owned()]), 1);
        assert!(
            layout.runtime_ckpt_path(id).expect("ckpt path").is_file(),
            "runtime.ckpt is written by the conversion's drain"
        );
        assert!(
            layout.history_ckpt_path(id).expect("ckpt path").is_file(),
            "history.ckpt is written by the conversion's drain"
        );
    }

    
    
    
    #[test]
    #[ignore = "v3 has no checkpoints"]

    fn a_long_session_without_checkpoints_is_queued_at_start() {
        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        let store = test_store(layout.root());
        grow_log(&store, "long", CHECKPOINT_FRAME_TRIGGER as usize + 100);
        grow_log(&store, "short", 1);
        let long = row_cache::read(&layout, "long")
            .expect("meta read")
            .expect("the fixture has a meta");
        assert!(
            u64::from(long.rev) >= CHECKPOINT_FRAME_TRIGGER,
            "the fixture has to cross the frame trigger it tests"
        );

        assert_eq!(backlog(&layout), vec!["long".to_owned()]);

        
        
        std::fs::write(layout.history_ckpt_path("long").expect("path"), b"").expect("write");
        std::fs::write(layout.runtime_ckpt_path("long").expect("path"), b"").expect("write");
        assert!(backlog(&layout).is_empty());
    }

    
    
    
    
    #[test]
    #[ignore = "v3 has no checkpoints"]

    fn an_eligible_session_with_a_small_compressed_log_gets_a_checkpoint_on_restart() {
        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        let store = test_store(layout.root());
        let id = "compressible-long";
        seed_runtime_session(&store, id);
        append_runtime_batches(&store, id, 1_100);
        {
            use crate::storage::v3::V3StoreApi;
            store.frames(id).expect("the fixture log replays");
        }

        let meta = read_meta(&layout, id);
        assert!(
            u64::from(meta.rev) >= CHECKPOINT_FRAME_TRIGGER,
            "the fixture has to cross the frame trigger it tests"
        );
        let compressed = std::fs::metadata(layout.log_dir(id).expect("log dir").join("000000"))
            .expect("log file")
            .len();
        assert!(
            compressed < 1024 * 1024,
            "the fixture must stay under a megabyte compressed, got {compressed} bytes"
        );
        assert!(
            !layout.runtime_ckpt_path(id).expect("path").exists(),
            "the fixture starts without a checkpoint"
        );

        
        
        let root = ready_root(&store);
        assert!(
            backlog(&layout).contains(&id.to_owned()),
            "the frame count alone has to queue the session"
        );
        let _rebuilder = Rebuilder::start(Arc::clone(&root));
        assert!(
            wait_runtime_ckpt(&layout, id),
            "runtime.ckpt is written without waiting for another start"
        );
        assert!(
            layout.history_ckpt_path(id).expect("path").is_file(),
            "the same replay writes the history checkpoint"
        );
    }

    
    
    
    #[test]
    #[ignore = "v3 has no checkpoints"]

    fn a_session_that_becomes_eligible_later_is_queued_in_the_same_process() {
        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        let store = test_store(layout.root());
        let id = "grows-later";
        seed_runtime_session(&store, id);
        assert!(backlog(&layout).is_empty(), "under the trigger at startup");

        let root = ready_root(&store);
        let _rebuilder = Rebuilder::start(Arc::clone(&root));
        assert!(
            !layout.runtime_ckpt_path(id).expect("path").exists(),
            "the session starts without a checkpoint"
        );

        append_runtime_batches(&store, id, 1_100);
        assert!(
            wait_runtime_ckpt(&layout, id),
            "the idle rescan queues the session that grew past the trigger"
        );
    }

    
    
    
    
    
    #[test]
    fn a_history_only_session_is_neither_listed_nor_queued_and_history_still_opens_it() {
        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        let store = test_store(layout.root());
        let id = "asset:asset_history_only";
        append_history_sets(&store, id, CHECKPOINT_FRAME_TRIGGER as usize + 100);
        mark_no_row(&layout, id);

        let meta = read_meta(&layout, id);
        assert!(
            u64::from(meta.rev) >= CHECKPOINT_FRAME_TRIGGER,
            "without the no-row verdict the frame trigger would queue it"
        );
        assert!(
            backlog(&layout).is_empty(),
            "a session that projects no list row is not a rebuild target"
        );

        let root = ready_root(&store);
        assert_eq!(root.index().len(), 0, "it is not a list item");
        assert!(
            root.index().pending().is_empty(),
            "it is not a pending placeholder"
        );

        
        
        let session = crate::storage::jsonl::history::HistorySession::open_v3(&store, id)
            .expect("the history path still opens a history-only session");
        drop(session);

        let _rebuilder = Rebuilder::start(Arc::clone(&root));
        std::thread::sleep(Duration::from_millis(400));
        assert_eq!(
            root.take_rebuild_replays(),
            (0, 0),
            "the rebuild task neither visits nor replays it"
        );
        assert!(
            !layout.runtime_ckpt_path(id).expect("path").exists(),
            "no runtime projection means no runtime checkpoint"
        );
    }

    
    fn seed_runtime_session(store: &Arc<crate::storage::v3::V3Store>, id: &str) {
        let ops = HotOps::new(Arc::new(V3RuntimeRoot::open(Arc::clone(store))));
        ops.ui_snapshot(id, Some(&seed(id, "please")))
            .expect("seed");
    }

    
    fn append_runtime_batches(store: &Arc<crate::storage::v3::V3Store>, id: &str, batches: u64) {
        use crate::storage::jsonl::record::Record;
        use crate::storage::v3::V3StoreApi;
        use crate::storage::v3::runtime_store::runtime_frame;

        let mut frames = Vec::with_capacity(batches as usize * 2);
        
        
        let mut n = u64::from(store.revision(id).expect("revision"));
        for step in 0..batches {
            let c = 2 + step;
            n += 2;
            for record in [
                Record::Delta {
                    c,
                    changes: Vec::new(),
                },
                Record::Commit { c, n },
            ] {
                frames.push(runtime_frame(&record).expect("runtime frame"));
            }
        }
        store.append(id, &frames).expect("append");
    }

    
    
    fn append_history_sets(store: &Arc<crate::storage::v3::V3Store>, id: &str, frames: usize) {
        use crate::storage::jsonl::history::AuxRecord;
        use crate::storage::v3::V3StoreApi;
        use crate::storage::v3::compat::aux_frame;

        let batch: Vec<_> = (0..frames)
            .map(|n| {
                let mut blobs = Vec::new();
                aux_frame(
                    &AuxRecord::Set(format!("asset\0asset_{n}"), Some(json!(n))),
                    &mut blobs,
                )
                .expect("aux frame")
            })
            .collect();
        store.append(id, &batch).expect("append");
    }

    
    fn mark_no_row(layout: &V3Layout, id: &str) {
        let mut meta = read_meta(layout, id);
        meta.extra.insert(
            crate::storage::v3::import::NO_ROW_REV.to_owned(),
            json!(meta.rev),
        );
        row_cache::write_atomic(layout, &meta).expect("write meta");
    }

    fn wait_runtime_ckpt(layout: &V3Layout, id: &str) -> bool {
        let path = layout.runtime_ckpt_path(id).expect("path");
        for _ in 0..2000 {
            if path.is_file() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        false
    }

    fn grow_log(store: &Arc<crate::storage::v3::V3Store>, id: &str, frames: usize) {
        use crate::storage::v3::{Frame, V3StoreApi};

        let batch: Vec<Frame> = (0..frames)
            .map(|n| Frame::new("rec.delta", json!({"n": n, "text": noisy(1900, n as u64)})))
            .collect();
        store.append(id, &batch).expect("append");
    }

    
    
    fn noisy(len: usize, seed: u64) -> String {
        let mut state = seed.wrapping_add(1);
        let mut out = String::with_capacity(len);
        for _ in 0..len {
            state = state
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            out.push(char::from_digit(((state >> 33) % 36) as u32, 36).expect("digit"));
        }
        out
    }
}
