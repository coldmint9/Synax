


pub mod list_index;
pub(crate) mod list_projection;
mod summary_cache;
mod summary_refresh;
mod summary_replay;
#[cfg(test)]
mod tests;

use crate::storage::session_cache::SessionCache;
use futures_util::{StreamExt, stream};
use std::path::{Path, PathBuf};
use std::sync::{
    Arc,
    atomic::{AtomicU8, Ordering},
};

use arc_swap::ArcSwap;
use parking_lot::{Mutex, RwLock};

use super::error::{JsonlError, JsonlResult};

use super::record::{ListRecord, SnapshotCond};
use super::session::{Lake, SessionActor, SessionHandle, SessionHandleCell, load};
use crate::runtime::input_queue::QueueState;
use crate::runtime::session_types::ControlState;

pub use list_index::{ListIndex, ListKey};





const HOT_SESSION_CAPACITY: usize = 32;


pub struct Root {
    pub path: PathBuf,
    pub lock: Arc<crate::storage::jsonl::lock::StoreLock>,
    pub(crate) sessions: SessionCache<SessionHandle>,
    summary_cache: summary_refresh::Coordinator,
    pub list: RwLock<ListIndex>,
    index_state: AtomicU8,
    index_error: Mutex<Option<String>>,
    
    
    unavailable: RwLock<std::collections::BTreeMap<String, String>>,
}

#[derive(Clone)]
pub struct JsonlStore {
    root: Arc<Root>,
}







pub(crate) fn cached_list_row(root: &Path, id: &str) -> Option<ListRecord> {
    summary_cache::read_any(root, id)
}

impl JsonlStore {
    pub fn open(path: impl AsRef<Path>) -> JsonlResult<Self> {
        let path = path.as_ref().to_path_buf();
        let lock = Arc::new(crate::storage::jsonl::lock::StoreLock::acquire(&path)?);
        let summary_cache = summary_refresh::Coordinator::new(path.clone(), lock.clone())?;
        tracing::info!(event = "storage.opened", "Runtime store opened");
        Ok(Self::with_lock(path, lock, summary_cache))
    }

    
    
    
    
    
    
    
    
    pub fn open_lock_only(path: impl AsRef<Path>) -> JsonlResult<Self> {
        let path = path.as_ref().to_path_buf();
        let lock = Arc::new(crate::storage::jsonl::lock::StoreLock::acquire(&path)?);
        tracing::info!(
            event = "storage.opened",
            mode = "lock_only",
            "Runtime store opened"
        );
        Ok(Self::with_lock(path, lock, summary_refresh::Coordinator::disabled()))
    }

    fn with_lock(
        path: PathBuf,
        lock: Arc<crate::storage::jsonl::lock::StoreLock>,
        summary_cache: summary_refresh::Coordinator,
    ) -> Self {
        Self {
            root: Arc::new(Root {
                path,
                lock,
                sessions: SessionCache::default(),
                summary_cache,
                list: RwLock::new(ListIndex::default()),
                index_state: AtomicU8::new(0),
                index_error: Mutex::new(None),
                unavailable: RwLock::new(std::collections::BTreeMap::new()),
            }),
        }
    }

    pub fn root(&self) -> &Path {
        &self.root.path
    }

    
    
    
    
    
    pub fn lock(&self) -> &Arc<crate::storage::jsonl::lock::StoreLock> {
        &self.root.lock
    }

    pub fn list(&self) -> &RwLock<ListIndex> {
        &self.root.list
    }

    
    
    pub(crate) fn cached_sessions(&self) -> usize {
        self.root.sessions.len()
    }

    
    pub fn session(&self, session_id: &str) -> JsonlResult<SessionHandle> {
        super::layout::validate_session_id(session_id)?;
        super::layout::ensure_not_deleted(self.root(), session_id)?;
        let handle =
            self.root
                .sessions
                .get_or_try_init(session_id, || -> JsonlResult<SessionHandle> {
                    super::layout::ensure_not_deleted(self.root(), session_id)?;
                    let started = std::time::Instant::now();
                    let loaded = load::load(&self.root.path, session_id)?;
                    tracing::debug!(
                        event = "storage.session_loaded",
                        session_id,
                        duration_ms = started.elapsed().as_millis() as u64,
                        replayed_commits = loaded.replayed_commits,
                        checkpoint_commit = loaded.checkpoint_commit,
                        "Session store loaded"
                    );
                    self.root.unavailable.write().remove(session_id);
                    let handle = build_handle(&self.root.path, session_id, loaded);
                    if handle.read().header.is_object() {
                        let actor = handle.actor.lock();
                        self.root
                            .list
                            .write()
                            .upsert(super::session::list_row(&actor));
                    }
                    Ok(handle)
                })?;
        self.evict_idle();
        Ok(handle)
    }

    
    
    pub fn index_ready(&self) -> Result<bool, String> {
        if self
            .root
            .index_state
            .compare_exchange(0, 1, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
        {
            let store = self.clone();
            tokio::spawn(async move {
                let started = std::time::Instant::now();
                let result = store.load_index().await;
                match result {
                    Ok(()) => {
                        store.root.index_state.store(2, Ordering::Release);
                        tracing::info!(
                            event = "storage.index_ready",
                            duration_ms = started.elapsed().as_millis() as u64,
                            "Session index ready"
                        );
                    }
                    Err(error) => {
                        tracing::error!(
                            event = "storage.index_failed",
                            "Session index scan failed"
                        );
                        *store.root.index_error.lock() = Some(error);
                        store.root.index_state.store(3, Ordering::Release);
                    }
                }
            });
        }
        match self.root.index_state.load(Ordering::Acquire) {
            2 => Ok(true),
            3 => Err(self
                .root
                .index_error
                .lock()
                .clone()
                .unwrap_or_else(|| "Session index unavailable".into())),
            _ => Ok(false),
        }
    }

    async fn load_index(&self) -> Result<(), String> {
        let directory = self.root.path.join(super::layout::SESSIONS_DIR);
        let ids = tokio::task::spawn_blocking(move || -> std::io::Result<Vec<String>> {
            let mut ids = Vec::new();
            let shards = match std::fs::read_dir(directory) {
                Ok(shards) => shards,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(ids),
                Err(error) => return Err(error),
            };
            for shard in shards {
                let shard = shard?;
                if !shard.file_type()?.is_dir() {
                    continue;
                }
                for entry in std::fs::read_dir(shard.path())? {
                    let entry = entry?;
                    if entry.file_type()?.is_dir() {
                        ids.push(super::layout::decode_session_component(
                            &entry.file_name().to_string_lossy(),
                        ));
                    }
                }
            }
            Ok(ids)
        })
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
        let mut loads = stream::iter(ids)
            .map(|id| {
                let store = self.clone();
                async move {
                    let probe = id.clone();
                    let readable =
                        tokio::task::spawn_blocking(move || store.load_list_entry(&probe))
                            .await
                            .map_err(|e| e.to_string())
                            .and_then(|result| result.map_err(|e| e.to_string()));
                    (id, readable)
                }
            })
            .buffer_unordered(2);
        
        
        
        
        
        while let Some((id, readable)) = loads.next().await {
            match readable {
                Ok(_) => {
                    self.root.unavailable.write().remove(&id);
                }
                Err(error) => {
                    tracing::warn!(
                        event = "storage.session_unavailable",
                        session_id = %id,
                        error = %error,
                        "Session row cannot be rebuilt; keeping every other row"
                    );
                    self.root.unavailable.write().insert(id, error);
                }
            }
        }
        Ok(())
    }

    
    
    pub fn unavailable_sessions(&self) -> Vec<(String, String)> {
        self.root
            .unavailable
            .read()
            .iter()
            .map(|(id, error)| (id.clone(), error.clone()))
            .collect()
    }

    fn load_list_entry(&self, id: &str) -> JsonlResult<bool> {
        let _lifecycle = self.root.summary_cache.read_lifecycle();
        if super::layout::deletion_marker(self.root(), id).try_exists()? {
            match std::fs::remove_dir_all(super::layout::session_dir(self.root(), id)?) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(error.into()),
            }
            return Ok(false);
        }
        if self.root.sessions.get(id).is_some() {
            return Ok(false);
        }
        if let Some(row) = summary_cache::read_with(&self.root.path, id, |staged| {
            self.root.summary_cache.publish_rebuilt(staged)
        }) {
            let mut list = self.root.list.write();
            if !super::layout::deletion_marker(self.root(), id).try_exists()? {
                list.insert_cached(row);
            }
            return Ok(false);
        }
        let row = summary_cache::rebuild(&self.root.path, id, |staged| {
            self.root.summary_cache.publish_rebuilt(staged)
        })?;
        let mut list = self.root.list.write();
        if !super::layout::deletion_marker(self.root(), id).try_exists()? {
            list.insert_cached(row);
        }
        Ok(true)
    }

    pub fn session_summary(&self, id: &str) -> JsonlResult<Option<serde_json::Value>> {
        super::layout::validate_session_id(id)?;
        super::layout::ensure_not_deleted(self.root(), id)?;
        if let Some(row) = self.root.list.read().get(id) {
            return Ok(Some(row));
        }
        self.load_list_entry(id)?;
        Ok(self.root.list.read().get(id))
    }

    fn mark_summary_dirty(&self, actor: &SessionActor, urgent: bool) {
        if super::layout::ensure_not_deleted(self.root(), &actor.id).is_err() {
            return;
        }
        self.root.summary_cache.mark_dirty(actor, urgent);
    }

    fn checkpoint(&self, handle: &SessionHandle, force: bool) {
        self.checkpoint_after(handle, force, &mut |_| {});
    }

    
    
    #[cfg(test)]
    fn checkpoint_hooked(
        &self,
        handle: &SessionHandle,
        after_publish: &mut dyn FnMut(&SessionHandle),
    ) {
        self.checkpoint_after(handle, true, after_publish);
    }

    
    
    
    
    
    fn checkpoint_after(
        &self,
        handle: &SessionHandle,
        force: bool,
        after_publish: &mut dyn FnMut(&SessionHandle),
    ) {
        let published = match super::session::checkpoint::save_hooked(handle, force, after_publish)
        {
            Ok(published) => published,
            Err(error) => {
                tracing::warn!(event = "storage.checkpoint_failed", session_id = handle.id, error = %error,
                    "Runtime checkpoint will be retried; committed logs remain authoritative");
                return;
            }
        };
        
        
        let Some(published) = published else { return };
        super::session::retention::reclaim_below(handle, published.segment);
    }

    pub async fn wait_for_index_scan(&self) {
        while self.root.index_state.load(Ordering::Acquire) == 1 {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    }

    pub fn session_exists(&self, session_id: &str) -> bool {
        if super::layout::ensure_not_deleted(self.root(), session_id).is_err() {
            return false;
        }
        self.root.sessions.get(session_id).is_some()
            || super::layout::session_dir(&self.root.path, session_id)
                .map(|dir| dir.is_dir())
                .unwrap_or(false)
    }

    
    pub fn flush(&self) -> JsonlResult<()> {
        self.flush_sessions(None)
    }

    pub(crate) fn flush_for_shutdown(&self, stopped_at_ms: u64) -> JsonlResult<()> {
        self.flush_sessions(Some(stopped_at_ms))
    }

    fn flush_sessions(&self, stopped_at_ms: Option<u64>) -> JsonlResult<()> {
        let started = std::time::Instant::now();
        let handles = self.root.sessions.values();
        let mut targets = Vec::with_capacity(handles.len());
        for handle in &handles {
            if let Some(stopped_at_ms) = stopped_at_ms {
                handle.checkpoint_goal_timing(stopped_at_ms)?;
            }
            let mut actor = handle.actor.lock();
            actor.sync()?;
            self.mark_summary_dirty(&actor, true);
            targets.push((
                actor.id.clone(),
                Arc::downgrade(handle.cell()),
                actor.commit,
            ));
            drop(actor);
            self.checkpoint(&handle, true);
        }
        
        
        
        self.root.summary_cache.wait_for(&targets);
        tracing::info!(
            event = "storage.flushed",
            duration_ms = started.elapsed().as_millis() as u64,
            "Runtime store flushed"
        );
        Ok(())
    }

    pub fn flush_session(&self, session_id: &str) -> JsonlResult<()> {
        if let Some(handle) = self.root.sessions.get(session_id) {
            let mut actor = handle.actor.lock();
            actor.sync()?;
            self.mark_summary_dirty(&actor, false);
            drop(actor);
            self.checkpoint(&handle, false);
        }
        Ok(())
    }

    
    
    pub fn flush_session_summary(&self, session_id: &str) {
        let Some(handle) = self.root.sessions.peek(session_id) else {
            return;
        };
        let target = {
            let actor = handle.actor.lock();
            self.mark_summary_dirty(&actor, true);
            (
                actor.id.clone(),
                Arc::downgrade(handle.cell()),
                actor.commit,
            )
        };
        self.root.summary_cache.wait_for(&[target]);
    }

    
    
    pub fn flush_process_leases(&self, session_id: &str) -> JsonlResult<()> {
        if let Some(handle) = self.root.sessions.get(session_id) {
            let mut actor = handle.actor.lock();
            actor.sync()?;
            self.root.summary_cache.wake_synced(&actor);
            drop(actor);
            self.checkpoint(&handle, false);
        }
        Ok(())
    }

    
    
    pub fn evict_idle(&self) -> usize {
        self.evict_with_policy(HOT_SESSION_CAPACITY, std::time::Duration::from_secs(300))
    }

    pub(crate) fn evict_with_policy(&self, capacity: usize, idle: std::time::Duration) -> usize {
        self.root.sessions.evict_prepared(
            capacity,
            idle,
            |handle| {
                
                
                if Arc::strong_count(&handle.actor) != 2 {
                    return false;
                }
                let mut actor = handle.actor.lock();
                actor
                    .subscribers
                    .retain(|subscriber| !subscriber.is_closed());
                if !actor.subscribers.is_empty()
                    || actor.state.active_run_id.is_some()
                    || !actor.active_runs.is_empty()
                    || !actor.activated_runs.is_empty()
                    || actor.control.runtime_control.is_some()
                    || actor
                        .control
                        .execution_lease
                        .as_ref()
                        .is_some_and(|lease| !lease.closed)
                {
                    return false;
                }
                true
            },
            |handle| {
                let mut actor = handle.actor.lock();
                if actor.sync().is_err() {
                    return false;
                }
                self.mark_summary_dirty(&actor, true);
                let target = (
                    actor.id.clone(),
                    Arc::downgrade(handle.cell()),
                    actor.commit,
                );
                drop(actor);
                if !self.root.summary_cache.wait_for(&[target]) {
                    return false;
                }
                self.checkpoint(handle, true);
                true
            },
        )
    }

    pub(crate) fn cached_session_idle(&self, session_id: &str) -> bool {
        let Some(handle) = self.root.sessions.peek(session_id) else {
            return true;
        };
        let Some(actor) = handle.actor.try_lock() else {
            return false;
        };
        actor
            .subscribers
            .iter()
            .all(|subscriber| subscriber.is_closed())
            && actor.state.active_run_id.is_none()
            && actor.active_runs.is_empty()
            && actor.activated_runs.is_empty()
            && actor.control.runtime_control.is_none()
            && actor
                .control
                .execution_lease
                .as_ref()
                .is_none_or(|lease| lease.closed)
    }

    pub fn update_list(&self, mut row: ListRecord) -> JsonlResult<()> {
        let mut list = self.root.list.write();
        if super::layout::deletion_marker(self.root(), &row.s).try_exists()? {
            row.del = true;
        }
        list.upsert(row);
        Ok(())
    }

    pub(crate) fn forget_deleted_session(&self, id: &str) -> JsonlResult<()> {
        self.root.summary_cache.cancel(id);
        self.update_list(ListRecord {
            s: id.into(),
            u: String::new(),
            h: serde_json::Value::Null,
            del: true,
        })?;
        self.root.sessions.remove(id);
        Ok(())
    }

    
    pub(crate) fn summary_lifecycle(&self) -> parking_lot::RwLockWriteGuard<'_, ()> {
        self.root.summary_cache.lifecycle()
    }

    
    pub fn reset_all(&self) -> JsonlResult<()> {
        let _lifecycle = self.summary_lifecycle();
        self.root.summary_cache.reset();
        for handle in self.root.sessions.values() {
            
            
            let mut actor = handle.actor.lock();
            actor.header = super::segment::PValue::Null;
            actor.projection = None;
            handle.publish(&mut actor);
        }
        self.root.sessions.clear();
        let sessions = self.root.path.join(super::layout::SESSIONS_DIR);
        if sessions.exists() {
            std::fs::remove_dir_all(&sessions).map_err(JsonlError::io)?;
        }
        let markers = self.root.path.join("deleted-sessions");
        if markers.exists() {
            std::fs::remove_dir_all(markers)?;
        }
        self.root.list.write().clear();
        self.root.index_state.store(2, Ordering::Release);
        *self.root.index_error.lock() = None;
        Ok(())
    }
}


pub fn build_handle(root: &Path, session_id: &str, loaded: load::Loaded) -> SessionHandle {
    let id = session_id.to_owned();
    let actor = Arc::new(Mutex::new(SessionActor::from_loaded(loaded, 128)));
    let lake = Arc::new(ArcSwap::from_pointee(Lake {
        state: SnapshotCond {
            epoch: 1,
            retained_from: 1,
            ..Default::default()
        },
        header: Arc::new(super::segment::PValue::Null),
        projection: Arc::new(load::empty_projection()),
        projection_ready: false,
        queue: Arc::new(QueueState::default()),
        control: Arc::new(ControlState::default()),
        ui_gen: 0,
        ui_bytes: Arc::new(std::sync::OnceLock::new()),
        events: Arc::new(std::collections::VecDeque::new()),
        first_retained: 1,
    }));
    let cell = Arc::new(SessionHandleCell {
        checkpoint_lock: Mutex::new(()),
        id: id.clone(),
        actor: actor.clone(),
        lake: lake.clone(),
        root: Arc::new(root.to_path_buf()),
    });
    {
        let mut guard = actor.lock();
        guard.id = id.clone();
        guard.cell = Some(Arc::downgrade(&cell));
    }
    let handle = SessionHandle {
        id,
        actor,
        lake,
        root: Arc::new(root.to_path_buf()),
        cell: Some(cell),
    };
    {
        let mut guard = handle.actor.lock();
        handle.publish(&mut guard);
    }
    handle
}
