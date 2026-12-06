





use std::collections::{HashSet, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::thread;
use std::time::Duration;

use super::V3StoreApi;
use super::line_log::LineLog;
use super::runtime_root::V3RuntimeRoot;
use super::seal::{self, SealConfig, SealCrash, SealOutcome};
use super::session::V3Store;

struct State {
    queue: VecDeque<String>,
    queued: HashSet<String>,
    inflight: Option<String>,
    stop: bool,
}

struct Shared {
    store: Arc<V3Store>,
    config: SealConfig,
    state: Mutex<State>,
    cv: Condvar,
    
    preempt: AtomicBool,
}


static QUEUE: OnceLock<Arc<Shared>> = OnceLock::new();
static ROOT: OnceLock<Arc<V3RuntimeRoot>> = OnceLock::new();


pub fn attach_runtime(root: Arc<V3RuntimeRoot>) {
    let _ = ROOT.set(root);
}


pub fn notify_run_finished(id: &str) {
    let Some(shared) = QUEUE.get() else {
        return;
    };
    if let Err(error) = enqueue_if_needed(shared, id) {
        tracing::warn!(
            event = "storage.v3_seal_enqueue_failed",
            session_id = %id,
            error = %error,
            "could not inspect the session tail after a run"
        );
    }
}


pub fn note_write(id: &str) {
    let Some(shared) = QUEUE.get() else {
        return;
    };
    let inflight = shared
        .state
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .inflight
        .clone();
    if inflight.as_deref() == Some(id) {
        shared.preempt.store(true, Ordering::SeqCst);
    }
}


pub fn supervise(store: Arc<V3Store>, config: SealConfig) -> bool {
    if !config.enabled {
        return false;
    }
    let shared = Arc::new(Shared {
        store,
        config,
        state: Mutex::new(State {
            queue: VecDeque::new(),
            queued: HashSet::new(),
            inflight: None,
            stop: false,
        }),
        cv: Condvar::new(),
        preempt: AtomicBool::new(false),
    });
    if QUEUE.set(Arc::clone(&shared)).is_err() {
        
        return false;
    }
    enqueue_backlog(&shared);
    let worker = Arc::clone(&shared);
    let spawned = thread::Builder::new()
        .name("v3-seal".into())
        .spawn(move || run_worker(&worker));
    if let Err(error) = spawned {
        tracing::warn!(
            event = "storage.v3_seal_worker_failed",
            %error,
            "the sealed-prefix worker did not start; sessions stay plaintext"
        );
        return false;
    }
    true
}

fn enqueue_backlog(shared: &Shared) {
    let Ok(ids) = shared.store.session_ids() else {
        return;
    };
    for id in ids {
        let _ = enqueue_if_needed(shared, &id);
    }
}

fn enqueue_if_needed(shared: &Shared, id: &str) -> super::V3Result<bool> {
    if !shared.config.enabled {
        return Ok(false);
    }
    let dir = shared.store.layout().log_dir(id)?;
    let Some(log) = LineLog::open_existing(&dir)? else {
        return Ok(false);
    };
    if !seal::should_enqueue(&log, &shared.config)? {
        return Ok(false);
    }
    Ok(enqueue(shared, id))
}

fn enqueue(shared: &Shared, id: &str) -> bool {
    let mut state = shared.state.lock().unwrap_or_else(|e| e.into_inner());
    if !state.queued.insert(id.to_owned()) {
        return false;
    }
    state.queue.push_back(id.to_owned());
    shared.cv.notify_one();
    true
}

fn run_worker(shared: &Shared) {
    loop {
        let id = {
            let mut state = shared.state.lock().unwrap_or_else(|e| e.into_inner());
            loop {
                if state.stop {
                    return;
                }
                if let Some(id) = state.queue.pop_front() {
                    state.queued.remove(&id);
                    state.inflight = Some(id.clone());
                    shared.preempt.store(false, Ordering::SeqCst);
                    break id;
                }
                state = shared.cv.wait(state).unwrap_or_else(|e| e.into_inner());
            }
        };
        let outcome = seal_one(shared, &id);
        {
            let mut state = shared.state.lock().unwrap_or_else(|e| e.into_inner());
            state.inflight = None;
        }
        let sealed = match &outcome {
            Ok(SealOutcome::Sealed { .. }) => true,
            Ok(SealOutcome::Partial { sealed_bytes, .. }) => *sealed_bytes > 0,
            _ => false,
        };
        if sealed && let Some(root) = ROOT.get() {
            root.checkpoint_after_run(&id);
        }
        match outcome {
            Ok(SealOutcome::Partial { remaining_tail, .. })
                if remaining_tail >= shared.config.tail_threshold =>
            {
                enqueue(shared, &id);
            }
            Ok(_) => {}
            Err(error) => {
                tracing::warn!(
                    event = "storage.v3_seal_failed",
                    session_id = %id,
                    error = %error,
                    "prefix seal failed; the plaintext tail is unchanged"
                );
            }
        }
    }
}

fn seal_one(shared: &Shared, id: &str) -> super::V3Result<SealOutcome> {
    let dir = shared.store.layout().log_dir(id)?;
    let Some(log) = LineLog::open_existing(&dir)? else {
        return Ok(SealOutcome::Idle);
    };
    seal::seal_prefix(&log, &shared.config, &shared.preempt, SealCrash::default())
}


#[cfg(test)]
pub struct TestQueue {
    shared: Arc<Shared>,
}

#[cfg(test)]
impl TestQueue {
    pub fn new(store: Arc<V3Store>, config: SealConfig) -> Self {
        Self {
            shared: Arc::new(Shared {
                store,
                config,
                state: Mutex::new(State {
                    queue: VecDeque::new(),
                    queued: HashSet::new(),
                    inflight: None,
                    stop: false,
                }),
                cv: Condvar::new(),
                preempt: AtomicBool::new(false),
            }),
        }
    }

    pub fn notify(&self, id: &str) -> bool {
        enqueue_if_needed(&self.shared, id).expect("inspect")
    }

    pub fn queued(&self) -> Vec<String> {
        let state = self.shared.state.lock().unwrap();
        state.queue.iter().cloned().collect()
    }

    pub fn note_write(&self, id: &str) {
        let inflight = self.shared.state.lock().unwrap().inflight.clone();
        if inflight.as_deref() == Some(id) {
            self.shared.preempt.store(true, Ordering::SeqCst);
        }
    }

    pub fn set_inflight(&self, id: &str) {
        self.shared.state.lock().unwrap().inflight = Some(id.to_owned());
        self.shared.preempt.store(false, Ordering::SeqCst);
    }

    pub fn preempted(&self) -> bool {
        self.shared.preempt.load(Ordering::SeqCst)
    }

    
    pub fn drain(&self) -> Vec<(String, SealOutcome)> {
        let mut out = Vec::new();
        loop {
            let id = {
                let mut state = self.shared.state.lock().unwrap();
                let Some(id) = state.queue.pop_front() else {
                    break;
                };
                state.queued.remove(&id);
                state.inflight = Some(id.clone());
                self.shared.preempt.store(false, Ordering::SeqCst);
                id
            };
            let outcome = seal_one(&self.shared, &id).expect("seal");
            self.shared.state.lock().unwrap().inflight = None;
            let requeue = matches!(
                &outcome,
                SealOutcome::Partial { remaining_tail, .. }
                    if *remaining_tail >= self.shared.config.tail_threshold
            );
            out.push((id.clone(), outcome));
            if requeue {
                enqueue(&self.shared, &id);
                
                
                break;
            }
        }
        out
    }

    pub fn wait_empty(&self, timeout: Duration) -> bool {
        let start = std::time::Instant::now();
        while start.elapsed() < timeout {
            let state = self.shared.state.lock().unwrap();
            if state.queue.is_empty() && state.inflight.is_none() {
                return true;
            }
            drop(state);
            thread::sleep(Duration::from_millis(5));
        }
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::v3::Frame;
    use crate::storage::v3::line_log::LineLog;
    use crate::storage::v3::session::V3Store;
    use serde_json::json;

    fn frame(sequence: u64, pad: usize) -> Frame {
        Frame::new(
            "runtime.message",
            json!({ "id": format!("m{sequence}"), "pad": "x".repeat(pad) }),
        )
    }

    fn store_and_log(tag: &str) -> (Arc<V3Store>, String, LineLog, TestQueue, std::path::PathBuf) {
        let root = std::env::temp_dir().join(format!(
            "synax-v3-seal-queue-{tag}-{}",
            uuid::Uuid::new_v4()
        ));
        let store = crate::storage::v3::session::test_support::test_store(&root);
        let id = format!("sess-{tag}");
        let log = LineLog::open(store.layout().log_dir(&id).expect("log dir")).expect("log");
        let queue = TestQueue::new(Arc::clone(&store), SealConfig::test());
        (store, id, log, queue, root)
    }

    #[test]
    fn a_run_end_enqueues_but_an_append_does_not() {
        let (_store, id, log, queue, root) = store_and_log("trigger");
        let frames: Vec<_> = (0..40).map(|n| frame(n, 200)).collect();
        log.append(&frames).expect("append");
        assert!(
            queue.queued().is_empty(),
            "a plain append must not enqueue a seal"
        );
        assert!(queue.notify(&id), "a run end with a long tail enqueues");
        assert_eq!(queue.queued(), vec![id.clone()]);
        assert!(
            !queue.notify(&id),
            "a second run end of the same session is merged"
        );
        assert_eq!(queue.queued(), vec![id]);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn a_short_tail_is_not_enqueued_at_run_end() {
        let (_store, id, log, queue, root) = store_and_log("short");
        log.append(&[frame(1, 8)]).expect("append");
        assert!(!queue.notify(&id));
        assert!(queue.queued().is_empty());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn draining_the_queue_seals_the_merged_tail() {
        let (store, id, log, queue, root) = store_and_log("drain");
        let frames: Vec<_> = (0..40).map(|n| frame(n, 200)).collect();
        log.append(&frames).expect("append");
        assert!(queue.notify(&id));
        
        log.append(&(40..60).map(|n| frame(n, 200)).collect::<Vec<_>>())
            .expect("more");
        let original = log.read_all().expect("original");
        let results = queue.drain();
        assert_eq!(results.len(), 1);
        assert!(matches!(
            results[0].1,
            SealOutcome::Sealed { .. } | SealOutcome::Partial { .. }
        ));
        let again = store
            .layout()
            .log_dir(&id)
            .ok()
            .and_then(|dir| LineLog::open_existing(dir).ok().flatten())
            .expect("log");
        assert_eq!(again.read_all().expect("read"), original);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn a_write_preempts_the_in_flight_session() {
        let (_store, id, _log, queue, root) = store_and_log("preempt");
        queue.set_inflight(&id);
        assert!(!queue.preempted());
        queue.note_write(&id);
        assert!(queue.preempted());
        queue.note_write("other");
        assert!(queue.preempted(), "a write to another session is ignored");
        let _ = std::fs::remove_dir_all(root);
    }
}
