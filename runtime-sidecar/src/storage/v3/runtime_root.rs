






































use std::any::Any;
use std::io;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use futures_util::future::Future;
use serde_json::Value;

use crate::runtime::actor::RuntimeError;
use crate::storage::jsonl::error::{JsonlError, JsonlResult};
use crate::storage::jsonl::record::{Extent, ListRecord, Record};
use crate::storage::jsonl::session::{SessionHandle, SessionSink, list_row_from_records};
use crate::storage::jsonl::store::{build_handle, list_projection};
use crate::storage::runtime_root::RuntimeRoot;
use crate::storage::session_cache::SessionCache;
use crate::storage::session_store_contract::{SessionStore, StoreEngine, StoreError};

use super::V3Error;
use super::V3StoreApi;
use super::derived::{self, Ckpt};
use super::layout;
use super::list_index::V3ListIndex;
use super::runtime_store::V3SessionStore;
use super::sink::V3Sink;



const FENCES_DIR: &str = "deleted";




const V3_SESSION_CAPACITY: usize = 32;
const V3_SESSION_IDLE: Duration = Duration::from_secs(300);




const HANDLE_ESTIMATE_BYTES: u64 = 64 * 1024;


struct Replayed {
    loaded: crate::storage::jsonl::session::load::Loaded,
    
    covered: u64,
    
    frames: u64,
    
    
    
    checkpoint: Option<Extent>,
}


pub struct V3RuntimeRoot {
    store: Arc<V3SessionStore>,
    
    
    index: Arc<V3ListIndex>,
    
    
    sessions: SessionCache<SessionHandle>,
    
    
    
    list_reads: AtomicU64,
    list_replays: AtomicU64,
    
    
    
    rebuild_visits: AtomicU64,
    rebuild_replays: AtomicU64,
    
    stand_in: PathBuf,
    root: PathBuf,
}

impl V3RuntimeRoot {
    
    
    
    
    
    
    
    
    
    
    
    
    pub fn open(store: Arc<super::session::V3Store>) -> Self {
        let layout = store.layout();
        let root = layout.sidecar();
        let stand_in = layout.stand_in();
        let index = Arc::new(V3ListIndex::default());
        let loader = Arc::clone(&index);
        let load_store = Arc::clone(&store);
        let spawned = std::thread::Builder::new()
            .name("v3-list-index".into())
            .spawn(move || loader.load(&load_store));
        if let Err(error) = spawned {
            
            
            tracing::warn!(
                event = "storage.list_index_thread_failed",
                %error,
                "loading the v3 list index on the calling thread"
            );
            index.load(&store);
        }
        Self {
            stand_in,
            root,
            store: Arc::new(V3SessionStore::new(store)),
            index,
            sessions: SessionCache::default(),
            list_reads: AtomicU64::new(0),
            list_replays: AtomicU64::new(0),
            rebuild_visits: AtomicU64::new(0),
            rebuild_replays: AtomicU64::new(0),
        }
    }

    
    pub fn index(&self) -> &Arc<V3ListIndex> {
        &self.index
    }

    
    pub fn store(&self) -> &Arc<V3SessionStore> {
        &self.store
    }

    
    pub fn is_cached(&self, id: &str) -> bool {
        self.sessions.peek(id).is_some()
    }

    
    
    
    
    
    
    
    pub fn release_repaired(&self, id: &str) -> bool {
        self.sessions.remove_if(
            id,
            |handle| self.releasable(handle),
            |handle| self.prepare_release(handle),
        )
    }

    
    fn releasable(&self, handle: &SessionHandle) -> bool {
        if Arc::strong_count(&handle.actor) != 2 {
            return false;
        }
        let mut actor = handle.actor.lock();
        actor
            .subscribers
            .retain(|subscriber| !subscriber.is_closed());
        actor.subscribers.is_empty()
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

    
    fn prepare_release(&self, handle: &SessionHandle) -> bool {
        if handle.actor.lock().sync().is_err() {
            return false;
        }
        
        
        self.save_checkpoint(handle, true);
        
        
        self.store.store().release_writer(&handle.id);
        true
    }

    
    
    
    
    
    
    
    
    pub fn resident_bytes(&self) -> u64 {
        self.sessions
            .values()
            .iter()
            .map(|handle| {
                let actor = handle.actor.lock();
                let events: u64 = actor
                    .events
                    .iter()
                    .map(|event| event.payload.len() as u64)
                    .sum();
                let receipts: u64 = actor
                    .receipts
                    .values()
                    .map(|receipt| receipt.result.len() as u64)
                    .sum();
                HANDLE_ESTIMATE_BYTES
                    .saturating_add(events)
                    .saturating_add(receipts)
            })
            .sum()
    }

    
    
    
    
    
    
    pub fn take_list_replays(&self) -> (u64, u64) {
        (
            self.list_reads.swap(0, Ordering::Relaxed),
            self.list_replays.swap(0, Ordering::Relaxed),
        )
    }

    
    
    
    
    
    
    
    pub fn take_rebuild_replays(&self) -> (u64, u64) {
        (
            self.rebuild_visits.swap(0, Ordering::Relaxed),
            self.rebuild_replays.swap(0, Ordering::Relaxed),
        )
    }

    
    
    
    
    
    
    
    fn unavailable_entries(&self) -> Vec<(String, String)> {
        let mut all: std::collections::BTreeMap<String, String> =
            self.index.unavailable_ids().into_iter().collect();
        for (id, kind) in self.store.store().unavailable() {
            all.insert(id, kind);
        }
        all.into_iter().collect()
    }

    
    
    
    
    
    fn row(&self, id: &str) -> JsonlResult<Option<Value>> {
        
        
        self.check_available(id)?;
        self.list_reads.fetch_add(1, Ordering::Relaxed);
        if let Some(row) = self.index.summary(id) {
            return Ok(Some(row));
        }
        
        
        
        
        let meta = self
            .store
            .store()
            .meta(id)
            .map_err(|error| self.failure_quiet(id, StoreError::from(error)))?;
        if let Some(meta) = &meta {
            if meta.projects_no_row() {
                return Ok(None);
            }
            if meta.rev == 0 && meta.extra.contains_key(super::import::IMPORT_FAILED) {
                return Ok(meta
                    .row
                    .as_deref()
                    .and_then(|raw| serde_json::from_str::<Value>(raw.get()).ok()));
            }
        }
        
        
        
        
        
        
        self.list_replays.fetch_add(1, Ordering::Relaxed);
        
        
        
        let rev = self
            .store
            .store()
            .revision(id)
            .map_err(|error| self.park(id, StoreError::from(error)))?;
        let Some(value) = self.project_row(id)? else {
            return Ok(None);
        };
        
        
        
        let encoded: Arc<[u8]> = serde_json::to_vec(&value)?.into();
        self.index.upsert(id, encoded, rev);
        Ok(Some(value))
    }

    
    
    
    
    
    
    
    fn project_row(&self, id: &str) -> JsonlResult<Option<Value>> {
        self.check_available(id)?;
        if !self.store.exists(id) {
            return Ok(None);
        }
        let log = self.store.open(id).map_err(|error| self.park(id, error))?;
        let records = match log.replay() {
            Ok(records) => records,
            Err(error) => return Err(self.park(id, error)),
        };
        self.store.store().forget_failure(id);
        
        
        let row = list_row_from_records(&self.stand_in, id, &records)?;
        
        
        if !row.h.is_object() {
            return Ok(None);
        }
        Ok(Some(list_projection::summary(&row.h)))
    }

    
    
    
    
    
    
    
    
    
    
    
    
    pub fn rebuild_derived(&self, id: &str) -> JsonlResult<Option<Value>> {
        self.rebuild_visits.fetch_add(1, Ordering::Relaxed);
        
        
        if self.sessions.peek(id).is_none() {
            self.rebuild_replays.fetch_add(1, Ordering::Relaxed);
        }
        let handle = self.session(id)?;
        let (rev, value) = {
            let actor = handle.actor.lock();
            let row = crate::storage::jsonl::session::list_row(&actor);
            let rev = self
                .store
                .store()
                .recovered_revision(id)
                .map_err(|error| self.park(id, StoreError::from(error)))?;
            (rev, row.h.is_object().then(|| list_projection::summary(&row.h)))
        };
        drop(handle);
        match value {
            Some(value) => match self.write_row(id, rev, value.clone()) {
                Ok(()) => Ok(Some(value)),
                Err(error) => {
                    let reported = match &error {
                        V3Error::Io(source) => {
                            JsonlError::Io(io::Error::new(source.kind(), source.to_string()))
                        }
                        other => JsonlError::corrupt(
                            self.store.layout().root().to_path_buf(),
                            0,
                            format!("{id}: {other}"),
                        ),
                    };
                    self.store.store().park_list_row(id, error);
                    Err(reported)
                }
            },
            None => {
                self.record_no_row(id, rev);
                Ok(None)
            }
        }
    }

    
    
    
    
    
    fn record_no_row(&self, id: &str, rev: u32) {
        let Ok(Some(mut meta)) = self.store.store().meta(id) else {
            return;
        };
        if meta.rev != rev || meta.row.is_some() {
            return;
        }
        meta.extra
            .insert(super::import::NO_ROW_REV.to_owned(), Value::from(rev));
        if let Err(error) = self.store.store().write_meta(&meta) {
            tracing::warn!(
                event = "storage.no_row_marker_failed",
                session_id = %id,
                %error,
                "could not record that the session projects no list row"
            );
        }
    }

    
    pub fn projects_no_row(&self, id: &str) -> bool {
        self.store
            .store()
            .meta(id)
            .ok()
            .flatten()
            .is_some_and(|meta| meta.projects_no_row())
    }

    
    
    
    
    
    
    
    
    
    pub fn register_created_meta(&self, id: &str, session: &Value) -> JsonlResult<()> {
        if self.store.fenced(id) {
            return Ok(());
        }
        let meta = self
            .store
            .store()
            .meta(id)
            .map_err(|error| self.failure_quiet(id, StoreError::from(error)))?;
        if meta
            .as_ref()
            .is_some_and(|meta| meta.rev > 0 || meta.row.is_some())
        {
            return Ok(());
        }
        
        
        
        let covered = self
            .store
            .store()
            .log_covered(id)
            .map_err(|error| self.failure_quiet(id, StoreError::from(error)))?;
        if covered > 0 {
            return Ok(());
        }
        
        
        
        let mut row = list_projection::summary(session);
        let Some(fields) = row.as_object_mut() else {
            return Ok(());
        };
        fields.insert("pending".into(), Value::Bool(true));
        let raw = serde_json::value::to_raw_value(&row)?;
        let encoded: Arc<[u8]> = Arc::from(raw.get().as_bytes());
        let now = chrono::Utc::now().timestamp();
        let mut created = super::SessionMeta::new(id);
        created.created_at = Some(now);
        created.updated_at = Some(now);
        created.title = session["title"].as_str().map(str::to_owned);
        created.row = Some(raw);
        created.row_rev = 0;
        self.store
            .store()
            .write_meta(&created)
            .map_err(|error| self.failure_quiet(id, StoreError::from(error)))?;
        self.index.upsert(id, encoded, 0);
        Ok(())
    }

    
    
    
    
    
    
    
    pub fn created_session_row(&self, id: &str) -> JsonlResult<Option<Value>> {
        let meta = self
            .store
            .store()
            .meta(id)
            .map_err(|error| self.failure_quiet(id, StoreError::from(error)))?;
        let Some(meta) = meta else {
            return Ok(None);
        };
        if meta.rev != 0
            || meta.row.is_none()
            || meta.extra.contains_key(super::import::IMPORT_FAILED)
        {
            return Ok(None);
        }
        Ok(meta
            .row
            .as_deref()
            .and_then(|raw| serde_json::from_str::<Value>(raw.get()).ok()))
    }

    
    
    
    
    
    
    pub fn failed_conversion(&self, id: &str) -> Option<JsonlError> {
        let meta = self.store.store().meta(id).ok().flatten()?;
        if meta.rev != 0 {
            return None;
        }
        let failure = meta.extra.get(super::import::IMPORT_FAILED)?;
        let detail = failure
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("the v2 conversion of this session failed")
            .to_owned();
        Some(JsonlError::Runtime(RuntimeError::SessionUnavailable {
            kind: super::import::FAILED_KIND.to_owned(),
            detail,
        }))
    }

    
    pub fn save_checkpoints(&self) {
        for handle in self.sessions.values() {
            self.save_checkpoint(&handle, true);
        }
    }

    
    pub fn checkpoint_after_run(&self, id: &str) {
        if let Some(handle) = self.sessions.peek(id) {
            self.save_checkpoint(&handle, true);
        }
    }

    
    
    
    
    
    
    fn save_checkpoint(&self, handle: &SessionHandle, force: bool) {
        use crate::storage::jsonl::session::SessionSink;
        let (json, extent) = {
            let actor = handle.actor.lock();
            let extent = match &actor.files {
                crate::storage::jsonl::session::SessionSink::V3(sink)
                    if sink.checkpoint_due(force) =>
                {
                    sink.extent()
                }
                _ => return,
            };
            let Some(payload) = derived::RuntimeSnapshot::capture(&actor) else {
                return;
            };
            let checkpoint = derived::Ckpt {
                ver: derived::RUNTIME_CKPT_VERSION,
                covered: extent.offset,
                frames: extent.frames,
                payload,
            };
            let Ok(json) = checkpoint.to_json() else {
                return;
            };
            (json, extent)
        };
        let path = match self.store.store().layout().runtime_ckpt_path(&handle.id) {
            Ok(path) => path,
            Err(_) => return,
        };
        if let Err(error) = derived::publish_checkpoint(&json, &path) {
            tracing::warn!(
                event = "storage.v3_runtime_checkpoint_failed",
                session_id = %handle.id,
                error = %error,
                "the runtime checkpoint was not written; the next open will replay"
            );
            return;
        }
        if let Some(handle) = self.sessions.peek(&handle.id) {
            let mut actor = handle.actor.lock();
            if let SessionSink::V3(ref mut sink) = actor.files {
                sink.mark_checkpoint(Some(extent));
            }
        }
    }

    
    
    
    
    
    
    
    
    pub fn has_active_run(&self) -> bool {
        self.sessions.values().iter().any(|handle| {
            let actor = handle.actor.lock();
            actor.state.active_run_id.is_some()
                || !actor.active_runs.is_empty()
                || !actor.activated_runs.is_empty()
                || actor.control.runtime_control.is_some()
                || actor
                    .control
                    .execution_lease
                    .as_ref()
                    .is_some_and(|lease| !lease.closed)
        })
    }

    
    
    
    
    
    
    
    
    
    
    
    
    fn publish_row(&self, id: &str, value: Value) {
        if let Err(error) = self.publish_row_inner(id, value) {
            self.store.store().park_list_row(id, error);
        }
    }

    fn publish_row_inner(&self, id: &str, value: Value) -> super::V3Result<()> {
        let rev = self.store.store().revision(id)?;
        self.write_row(id, rev, value)
    }

    
    
    
    
    
    fn write_row(&self, id: &str, rev: u32, value: Value) -> super::V3Result<()> {
        let raw = serde_json::value::to_raw_value(&value)?;
        let encoded: Arc<[u8]> = Arc::from(raw.get().as_bytes());
        if self.store.store().publish_list_row(id, rev, raw)? {
            self.index.upsert(id, encoded, rev);
        }
        Ok(())
    }

    
    fn load(&self, id: &str) -> JsonlResult<SessionHandle> {
        self.check_available(id)?;
        
        
        
        if let Some(error) = self.failed_conversion(id) {
            return Err(error);
        }
        
        
        self.store.open(id).map_err(|error| self.park(id, error))?;
        let replayed = match self.replay_loaded(id) {
            Ok(replayed) => replayed,
            Err(error) => return Err(self.park(id, StoreError::Jsonl(error))),
        };
        self.store.store().forget_failure(id);
        let handle = build_handle(&self.stand_in, id, replayed.loaded);
        
        
        
        
        {
            let mut actor = handle.actor.lock();
            let mut sink = V3Sink::open(
                Arc::clone(self.store.store()),
                id,
                Extent {
                    offset: replayed.covered,
                    frames: replayed.frames,
                },
            )?;
            sink.mark_checkpoint(replayed.checkpoint);
            actor.files = SessionSink::V3(sink);
        }
        
        
        
        if let Err(error) = self.publish_replayed_row(&handle) {
            tracing::warn!(
                event = "storage.v3_row_projection_failed",
                session_id = %id,
                error = %error,
                "the session opened but its row cache could not be rebuilt"
            );
        }
        Ok(handle)
    }

    
    fn publish_replayed_row(&self, handle: &SessionHandle) -> super::V3Result<()> {
        let row = {
            let actor = handle.actor.lock();
            crate::storage::jsonl::session::list_row(&actor)
        };
        if !row.h.is_object() {
            return Ok(());
        }
        let rev = self.store.store().recovered_revision(&handle.id)?;
        let value = list_projection::summary(&row.h);
        self.write_row(&handle.id, rev, value)
    }

    
    
    
    
    
    
    fn replay_loaded(&self, id: &str) -> JsonlResult<Replayed> {
        let layout = self.store.store().layout();
        let checkpoint = derived::read_runtime_checkpoint(layout, id).and_then(|checkpoint| {
            let covered = self.store.store().log_covered(id).ok()?;
            (checkpoint.covered <= covered).then_some(checkpoint)
        });
        let had_checkpoint = checkpoint.is_some();
        match self.replay_from(id, checkpoint) {
            Ok(replayed) => Ok(replayed),
            Err(error) if had_checkpoint => {
                tracing::warn!(
                    event = "storage.v3_runtime_checkpoint_discarded",
                    session_id = %id,
                    error = %error,
                    "the runtime checkpoint was unusable; replaying the whole log"
                );
                self.replay_from(id, None)
            }
            Err(error) => Err(error),
        }
    }

    
    
    
    
    
    fn replay_from(
        &self,
        id: &str,
        checkpoint: Option<Ckpt<derived::RuntimeSnapshot>>,
    ) -> JsonlResult<Replayed> {
        let store = self.store.store();
        let mut loaded = crate::storage::jsonl::session::load::empty_loaded_v3(&self.stand_in, id)?;
        let (offset, frames, checkpoint_extent) = match checkpoint {
            Some(checkpoint) => {
                let extent = Extent {
                    offset: checkpoint.covered,
                    frames: checkpoint.frames,
                };
                checkpoint.payload.restore(&mut loaded);
                (extent.offset, extent.frames, Some(extent))
            }
            None => {
                
                
                
                
                
                #[cfg(test)]
                replay_counter::note();
                (0, 0, None)
            }
        };
        let mut replay = crate::storage::jsonl::session::load::Replay::begin(
            &self.stand_in,
            id,
            offset == 0,
            frames,
            loaded,
        )?;
        
        
        let mut replay_error: Option<JsonlError> = None;
        let stepped = store.for_each_frame_from(id, offset, |_, mut frame| {
            if !frame
                .t
                .starts_with(super::runtime_store::RECORD_FRAME_PREFIX)
            {
                return Ok(());
            }
            
            
            store.restore_value(&mut frame.value)?;
            let record: Record = serde_json::from_value(frame.value).map_err(|error| {
                V3Error::Corrupt(format!(
                    "frame {} is not a session record: {error}",
                    frame.t
                ))
            })?;
            match replay.push(record) {
                Ok(()) => Ok(()),
                Err(error) => {
                    replay_error = Some(error);
                    Err(V3Error::Corrupt("session replay stopped".into()))
                }
            }
        });
        if let Some(error) = replay_error {
            return Err(error);
        }
        let replayed_to =
            stepped.map_err(|error| self.failure_quiet(id, StoreError::from(error)))?;
        let frames = replay.records();
        let loaded = if frames == 0 {
            
            
            replay.into_loaded()
        } else {
            replay.finish()?
        };
        Ok(Replayed {
            loaded,
            
            
            
            
            covered: replayed_to,
            frames,
            checkpoint: checkpoint_extent,
        })
    }

    
    fn check_available(&self, id: &str) -> JsonlResult<()> {
        match self.store.store().check_available(id) {
            Ok(()) => Ok(()),
            Err(error) => Err(self.unavailable(id, error)),
        }
    }

    
    
    
    
    
    fn unavailable(&self, id: &str, error: V3Error) -> JsonlError {
        match error {
            V3Error::Unavailable { kind, detail } => {
                JsonlError::Runtime(RuntimeError::SessionUnavailable { kind, detail })
            }
            other => self.failure_quiet(id, StoreError::from(other)),
        }
    }

    
    
    
    
    
    fn park(&self, id: &str, error: StoreError) -> JsonlError {
        let cause = match &error {
            StoreError::Corrupt(reason) => Some(V3Error::from_rendered(reason)),
            StoreError::Jsonl(JsonlError::Corrupt { reason, .. }) => {
                Some(V3Error::from_rendered(reason))
            }
            _ => None,
        };
        let Some(cause) = cause else {
            return self.failure_quiet(id, error);
        };
        self.store.store().park_failure(id, &cause);
        match cause.failure_kind() {
            Some(kind) => {
                
                
                self.index.mark_unavailable(id, kind);
                JsonlError::Runtime(RuntimeError::SessionUnavailable {
                    kind: kind.to_owned(),
                    detail: cause.to_string(),
                })
            }
            None => self.failure_quiet(id, error),
        }
    }

    
    
    
    fn failure(&self, id: &str, error: StoreError) -> JsonlError {
        match error {
            StoreError::Jsonl(error) => error,
            StoreError::Io(error) => JsonlError::Io(error),
            other => JsonlError::corrupt(
                self.store.layout().root().to_path_buf(),
                0,
                format!("{id}: {other}"),
            ),
        }
    }

    
    
    fn failure_quiet(&self, id: &str, error: StoreError) -> JsonlError {
        match error {
            StoreError::Jsonl(error) => error,
            StoreError::Io(error) => JsonlError::Io(error),
            other => JsonlError::Corrupt {
                path: self.store.layout().root().to_path_buf(),
                offset: 0,
                reason: format!("{id}: {other}"),
            },
        }
    }

    
    
    
    
    
    
    fn list_page(&self, after: Option<&str>, badges: bool) -> Vec<u8> {
        let store = self.store.store();
        self.index.page(after, badges, &|id| store.is_removed(id))
    }

    
    
    
    
    
    
    fn with_unavailable(&self, page: Vec<u8>) -> Vec<u8> {
        let unavailable: Vec<serde_json::Value> = self
            .unavailable_entries()
            .into_iter()
            .map(|(id, kind)| serde_json::json!({ "id": id, "kind": kind }))
            .collect();
        let mut bytes = page;
        
        if bytes.last() == Some(&b'}') {
            bytes.pop();
            bytes.extend_from_slice(b",\"unavailable\":");
            serde_json::to_writer(&mut bytes, &unavailable).expect("unavailable list");
            bytes.push(b'}');
        }
        bytes
    }
}

impl RuntimeRoot for V3RuntimeRoot {
    fn engine(&self) -> StoreEngine {
        StoreEngine::V3
    }

    fn root(&self) -> &Path {
        &self.root
    }

    fn session(&self, session_id: &str) -> JsonlResult<SessionHandle> {
        layout::validate_session_id(session_id)
            .map_err(|_| JsonlError::BadId(session_id.into()))?;
        if self.store.fenced(session_id) {
            return Err(JsonlError::Io(io::Error::new(
                io::ErrorKind::NotFound,
                format!("session {session_id} was deleted and cannot be reopened"),
            )));
        }
        let handle = self
            .sessions
            .get_or_try_init(session_id, || self.load(session_id))?;
        
        
        
        self.evict_idle();
        Ok(handle)
    }

    fn session_exists(&self, session_id: &str) -> bool {
        self.store.exists(session_id)
    }

    fn session_summary(&self, session_id: &str) -> JsonlResult<Option<Value>> {
        layout::validate_session_id(session_id)
            .map_err(|_| JsonlError::BadId(session_id.into()))?;
        
        if !self.store.exists(session_id) {
            return Ok(None);
        }
        self.row(session_id)
    }

    fn register_created(&self, session_id: &str, session: &Value) -> JsonlResult<()> {
        layout::validate_session_id(session_id)
            .map_err(|_| JsonlError::BadId(session_id.into()))?;
        self.register_created_meta(session_id, session)
    }

    fn created_session(&self, session_id: &str) -> JsonlResult<Option<Value>> {
        layout::validate_session_id(session_id)
            .map_err(|_| JsonlError::BadId(session_id.into()))?;
        self.created_session_row(session_id)
    }

    fn list_page_json(&self, after: Option<&str>, badges: bool) -> Vec<u8> {
        
        
        
        self.list_reads.fetch_add(1, Ordering::Relaxed);
        let page = self.list_page(after, badges);
        self.with_unavailable(page)
    }

    fn session_activity_json(&self, after: Option<&str>, max_bytes: usize, view: crate::storage::background_activity::SessionActivityView) -> Vec<u8> {
        let store = self.store.store();
        self.index.session_activity_json(after, max_bytes, view, |id| store.is_removed(id))
    }

    fn update_list(&self, row: ListRecord) -> JsonlResult<()> {
        
        
        let id = row.s.clone();
        let removed = row.del;
        
        
        
        let value = (!removed).then(|| list_projection::summary(&row.h));
        
        
        
        
        
        if removed {
            self.store
                .update_row(row)
                .map_err(|error| self.failure("list", error))?;
        }
        match value {
            
            
            
            Some(value) => self.publish_row(&id, value),
            None => self.index.remove(&id),
        }
        
        
        self.store.store().forget_failure(&id);
        
        
        
        if let Some(handle) = self.sessions.peek(&id) {
            self.save_checkpoint(&handle, false);
        }
        Ok(())
    }

    fn set_recovery_required(&self, session_id: &str, required: bool) {
        
        
        
        
        self.index.set_recovery_required(session_id, required);
    }

    fn unavailable_sessions(&self) -> Vec<(String, String)> {
        self.unavailable_entries()
    }

    fn index_ready(&self) -> Result<bool, String> {
        
        
        
        Ok(self.index.is_ready())
    }

    fn wait_for_index_scan(&self) -> Pin<Box<dyn Future<Output = ()> + Send + '_>> {
        
        
        Box::pin(async move {
            while !self.index.is_ready() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
    }

    fn evict_idle(&self) -> usize {
        self.sessions.evict_prepared(
            V3_SESSION_CAPACITY,
            V3_SESSION_IDLE,
            |handle| self.releasable(handle),
            |handle| self.prepare_release(handle),
        )
    }

    fn flush(&self) -> JsonlResult<()> {
        
        
        
        for handle in self.sessions.values() {
            handle.actor.lock().sync()?;
        }
        
        
        self.save_checkpoints();
        
        
        self.store.store().flush_derived_all();
        Ok(())
    }

    fn flush_for_shutdown(&self, stopped_at_ms: u64) -> JsonlResult<()> {
        for handle in self.sessions.values() {
            handle.checkpoint_goal_timing(stopped_at_ms)?;
        }
        self.flush()
    }

    fn flush_session(&self, session_id: &str) -> JsonlResult<()> {
        if let Some(handle) = self.sessions.get(session_id) {
            handle.actor.lock().sync()?;
            
            
            
            
            
            self.save_checkpoint(&handle, false);
        }
        
        self.store.store().flush_derived(session_id);
        Ok(())
    }

    fn flush_process_leases(&self, session_id: &str) -> JsonlResult<()> {
        
        
        self.flush_session(session_id)
    }

    fn reset_all(&self) -> JsonlResult<()> {
        
        
        self.sessions.clear();
        
        
        self.index.clear();
        self.store.store().clear_failures();
        for directory in [
            self.store.layout().sessions(),
            self.store.layout().sidecar().join(FENCES_DIR),
            self.stand_in.clone(),
        ] {
            match std::fs::remove_dir_all(&directory) {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(JsonlError::Io(error)),
            }
        }
        Ok(())
    }

    fn as_any(&self) -> &dyn Any {
        self
    }
}








#[cfg(test)]
mod replay_counter {
    use std::cell::Cell;

    thread_local! {
        static REPLAYS: Cell<usize> = const { Cell::new(0) };
    }

    pub(super) fn note() {
        REPLAYS.with(|count| count.set(count.get() + 1));
    }

    
    pub(super) fn take() -> usize {
        REPLAYS.with(|count| count.replace(0))
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path as FsPath;
    use std::sync::Arc;

    use serde_json::json;
    use tempfile::TempDir;

    use super::layout::V3Layout;
    use super::*;
    use crate::runtime::actor::{Durability, PendingEvent};
    use crate::storage::jsonl::hot::HotOps;
    use crate::storage::jsonl::store::JsonlStore;
    use crate::storage::v3::session::test_support::test_store;

    
    
    
    
    #[test]
    fn a_failed_conversion_is_refused_not_loaded_as_an_empty_session() {
        use crate::storage::v3::{Root, SessionMeta, import};

        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        layout.prepare().expect("prepare");
        let store = test_store(layout.root());
        let id = "ars_import_failed";
        let row = json!({
            "id": id,
            "title": "old",
            "updatedAt": "2026-10-01T00:00:00Z",
            "unavailable": { "kind": import::FAILED_KIND },
        });
        let mut meta = SessionMeta::new(id);
        meta.rev = 0;
        meta.root = Some(Root::V2);
        meta.row = Some(serde_json::value::to_raw_value(&row).expect("row"));
        meta.row_rev = 0;
        meta.extra.insert(
            import::IMPORT_FAILED.to_owned(),
            json!({ "error": "src missing" }),
        );
        store.write_meta(&meta).expect("failed row");

        let root = V3RuntimeRoot::open(Arc::clone(&store));
        match root.session(id) {
            Err(JsonlError::Runtime(RuntimeError::SessionUnavailable { kind, .. })) => {
                assert_eq!(kind, import::FAILED_KIND)
            }
            Err(other) => panic!("a failed conversion must be unavailable, got {other:?}"),
            Ok(_) => panic!("a failed conversion must not load"),
        }
        
        let summary = root.session_summary(id).expect("summary").expect("a row");
        assert_eq!(summary["id"], json!(id));
        assert_eq!(summary["unavailable"]["kind"], json!(import::FAILED_KIND));
    }

    fn seed(id: &str, project: &str) -> Vec<u8> {
        serde_json::to_vec(&json!({
            "id": id,
            "projectId": project,
            "status": "queued",
            "updatedAt": "2026-10-20"
        }))
        .expect("seed json")
    }

    fn run_document(run: &str, session: &str) -> Vec<u8> {
        serde_json::to_vec(&json!({
            "id": run,
            "sessionId": session,
            "status": "queued",
            "startedAt": "2026-10-20"
        }))
        .expect("run json")
    }

    #[test]
    fn goal_timing_skips_waits_and_survives_shutdown_and_recovery() {
        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        let store = test_store(layout.root());
        let ops = HotOps::new(Arc::new(V3RuntimeRoot::open(store.clone())));
        let id = "goal-timing";
        let mut header: Value = serde_json::from_slice(&seed(id, "p")).unwrap();
        header["sessionMetadata"] = json!({
            "mode": "goal", "goal": {"version": 2, "status": "active", "objective": "persist timing"},
        });
        ops.ui_snapshot(id, Some(&serde_json::to_vec(&header).unwrap())).unwrap();
        let document = run_document("r", id);
        let run = ops.admit_run(id, "admit", "body", "r", 1, 0, &[], &document).unwrap();
        let timing = |ops: &HotOps| -> Value {
            let view: Value = serde_json::from_slice(&ops.ui_snapshot(id, None).unwrap()).unwrap();
            view["session"]["sessionMetadata"]["goalTiming"].clone()
        };
        assert!(timing(&ops).is_null(), "queued work must not start a clock");
        ops.activate_run(id, "activate", &document, run.epoch, run.revision).unwrap();
        let started = timing(&ops)["runningSinceMs"].as_u64().unwrap();
        let iso = |at: u64| chrono::DateTime::from_timestamp_millis(at as i64).unwrap().to_rfc3339();
        let append = |ops: &HotOps, sequence, status, at| {
            let event = PendingEvent {
                kind: "session_updated".into(),
                payload: serde_json::to_vec(&json!({
                    "schema": 1,
                    "chunk": {"type": "session_updated", "sessionId": id},
                    "state": {"status": status, "activeRunId": "r", "pendingResumeToken": null,
                        "blockedReason": null, "updatedAt": iso(at)},
                })).unwrap(),
            };
            ops.append_stream(id, "r", "timing-test", sequence, run.epoch, Durability::Sync, vec![event]).unwrap()
        };
        let waiting = append(&ops, 1, "waiting_permission", started + 60_000);
        assert_eq!(timing(&ops), json!({"elapsedMs": 60_000, "runningSinceMs": null, "runId": null}));
        let event = ops.replay(id, waiting.last_sequence - 1, 1, 8192).unwrap().pop().unwrap();
        let payload: Value = serde_json::from_slice(&event.payload).unwrap();
        assert_eq!(payload["chunk"]["goalTiming"], timing(&ops));

        append(&ops, 2, "running", started + 600_000);
        append(&ops, 3, "waiting_input", started + 630_000);
        assert_eq!(timing(&ops)["elapsedMs"], 90_000);
        append(&ops, 4, "running", started + 900_000);
        assert_eq!(timing(&ops)["runningSinceMs"], started + 900_000);
        ops.flush_for_shutdown(started + 945_000).unwrap();
        drop(ops);

        let reopened = HotOps::new(Arc::new(V3RuntimeRoot::open(store)));
        let settled = json!({"elapsedMs": 135_000, "runningSinceMs": null, "runId": null});
        assert_eq!(timing(&reopened), settled);
        let current = reopened.snapshot(id).unwrap();
        let mut terminal: Value = serde_json::from_slice(&document).unwrap();
        terminal["status"] = json!("interrupted");
        terminal["stopReason"] = json!(crate::session::recovery::SESSION_RESTARTED_REASON);
        terminal["completedAt"] = json!(iso(started + 3_600_000));
        reopened.finish_run(id, "recovery", "r", "interrupted", current.epoch, current.revision,
            &serde_json::to_vec(&terminal).unwrap()).unwrap();
        assert_eq!(timing(&reopened), settled, "runtime downtime is not execution time");
    }

    fn step(session: &str, id: &str) -> PendingEvent {
        PendingEvent {
            kind: "step_started".into(),
            payload: serde_json::to_vec(&json!({
                "schema": 1,
                "chunk": {
                    "type": "step_started",
                    "runId": "r",
                    "sessionId": session,
                    "step": {"id": id, "runId": "r", "sessionId": session}
                },
                "state": {
                    "status": "running",
                    "activeRunId": "r",
                    "pendingResumeToken": null,
                    "blockedReason": null,
                    "updatedAt": "2026-10-20"
                }
            }))
            .expect("event json"),
        }
    }

    
    fn write_batches(ops: &HotOps, id: &str, project: &str, steps: usize) {
        ops.ui_snapshot(id, Some(&seed(id, project))).expect("seed");
        ops.admit_run(
            id,
            "admit-1",
            "body",
            "r",
            1,
            0,
            &[],
            &run_document("r", id),
        )
        .expect("admit");
        for batch in 1..=steps {
            ops.append_stream(
                id,
                "r",
                "producer",
                batch as u64,
                1,
                Durability::Sync,
                vec![step(id, &format!("step-{batch}"))],
            )
            .expect("append");
        }
    }

    
    
    fn seed_session(ops: &HotOps, id: &str, project: &str) {
        ops.ui_snapshot(id, Some(&seed(id, project))).expect("seed");
        ops.admit_run(
            id,
            "admit-1",
            "body",
            "r",
            1,
            0,
            &[],
            &run_document("r", id),
        )
        .expect("admit");
    }

    
    
    fn append_streams(ops: &HotOps, id: &str, first: u64, count: u64) {
        for batch in first..first + count {
            let events: Vec<PendingEvent> = (0..3)
                .map(|offset| step(id, &format!("step-{batch}-{offset}")))
                .collect();
            ops.append_stream(id, "r", "producer", batch + 1, 1, Durability::Sync, events)
                .expect("append a stream batch");
        }
    }

    
    
    fn actor_state(handle: &SessionHandle) -> Value {
        let actor = handle.actor.lock();
        
        
        
        
        
        let mut receipts: Vec<_> = actor
            .receipts
            .iter()
            .map(|((scope, id), receipt)| json!([scope, id, crc32fast::hash(&receipt.result)]))
            .collect();
        receipts.sort_by_key(|receipt| receipt.to_string());
        json!({
            "commit": actor.commit,
            "state": serde_json::to_value(&actor.state).expect("state"),
            "projection": actor
                .projection
                .as_ref()
                .expect("a seeded session has a projection")
                .to_json(),
            "control": serde_json::to_value(&actor.control).expect("control"),
            "queue": serde_json::to_value(&actor.queue).expect("queue"),
            "events": actor
                .events
                .iter()
                .map(|event| {
                    json!([
                        event.sequence,
                        event.run_id,
                        event.kind,
                        event.payload.to_vec(),
                    ])
                })
                .collect::<Vec<_>>(),
            "receipts": receipts,
        })
    }

    fn checkpoint_path(layout: &V3Layout, id: &str) -> std::path::PathBuf {
        layout.runtime_ckpt_path(id).expect("checkpoint path")
    }

    
    
    fn record_count(frames: &[crate::storage::v3::Frame]) -> u64 {
        frames
            .iter()
            .filter(|frame| {
                frame
                    .t
                    .starts_with(crate::storage::v3::runtime_store::RECORD_FRAME_PREFIX)
            })
            .count() as u64
    }

    
    
    fn lcg(state: &mut u64) -> u64 {
        *state = state
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        *state >> 33
    }

    
    
    fn has_session_dir(root: &FsPath, id: &str) -> bool {
        let Ok(shards) = std::fs::read_dir(root.join("sessions")) else {
            return false;
        };
        shards.flatten().any(|shard| shard.path().join(id).is_dir())
    }

    
    fn wait_ready(root: &V3RuntimeRoot) -> bool {
        for _ in 0..2000 {
            if root.index.is_ready() {
                return true;
            }
            std::thread::sleep(std::time::Duration::from_millis(2));
        }
        root.index.is_ready()
    }

    #[test]
    fn a_list_row_resolves_a_text_ref_asset_from_the_handle_root() {
        
        
        
        
        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        let store = test_store(layout.root());
        let ops = HotOps::new(Arc::new(V3RuntimeRoot::open(store.clone())));
        let id = "text-ref-row";
        let mut header: serde_json::Value = serde_json::from_slice(&seed(id, "pv3")).expect("seed");
        header["title"] = json!("prompted");
        header["sessionMetadata"] = json!({
            "latestSystemPrompt": "系统提示词".repeat(64),
        });
        ops.ui_snapshot(id, Some(&serde_json::to_vec(&header).expect("header")))
            .expect("seed");

        let reopened = V3RuntimeRoot::open(store.clone());
        let summary = reopened
            .session_summary(id)
            .expect("list row projects")
            .expect("the session is listed");
        assert_eq!(summary["title"], "prompted");
        let page = String::from_utf8(reopened.list_page_json(None, false)).expect("page utf-8");
        assert!(page.contains(id), "the row is in the page: {page}");
    }

    #[test]
    fn a_deleted_session_leaves_the_list_without_a_restart() {
        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        let store = test_store(layout.root());
        let id = "deleted-session";
        {
            let ops = HotOps::new(Arc::new(V3RuntimeRoot::open(store.clone())));
            write_batches(&ops, id, "pv3", 1);
        }

        let root = V3RuntimeRoot::open(store.clone());
        assert!(wait_ready(&root), "the background load finishes");
        let page = String::from_utf8(root.list_page_json(None, false)).expect("page utf-8");
        assert!(page.contains(id), "the row is listed first: {page}");

        
        
        let store_view = crate::storage::v3::runtime_store::V3SessionStore::new(Arc::clone(&store));
        crate::storage::session_store_contract::SessionStore::remove(&store_view, id)
            .expect("delete");

        let page = String::from_utf8(root.list_page_json(None, false)).expect("page utf-8");
        assert!(
            !page.contains(id),
            "a deleted session must leave the list: {page}"
        );
        assert!(
            root.session_summary(id).expect("summary").is_none(),
            "the detail reads agree with the page"
        );
    }

    #[test]
    fn a_v3_session_lands_in_the_frame_root_and_replays_back() {
        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        let store = test_store(layout.root());
        let ops = HotOps::new(Arc::new(V3RuntimeRoot::open(store.clone())));
        let id = "v3only";

        write_batches(&ops, id, "pv3", 2);

        
        let meta = layout.meta_path(id).expect("meta path");
        assert!(
            meta.is_file(),
            "a v3 session is meta.json: {}",
            meta.display()
        );
        
        
        
        let jsonl_sessions = layout.sidecar().join("jsonl").join("sessions");
        assert!(
            !jsonl_sessions.exists(),
            "v3 mode must not create the jsonl session tree"
        );

        
        
        
        let reopened = V3RuntimeRoot::open(store.clone());
        let handle = reopened.session(id).expect("reopen");
        assert_eq!(handle.snapshot().cursor, 2, "both batches are retained");
        assert_eq!(
            handle
                .read()
                .header
                .get("id")
                .and_then(|value| value.as_str()),
            Some(id)
        );

        let records = reopened
            .store()
            .open(id)
            .expect("log")
            .replay()
            .expect("replay");
        let events = records
            .iter()
            .filter(|record| matches!(record, crate::storage::jsonl::record::Record::Event(_)))
            .count();
        assert_eq!(events, 2, "one event frame per appended step");
        assert!(
            records
                .iter()
                .filter(|record| {
                    matches!(record, crate::storage::jsonl::record::Record::Commit { .. })
                })
                .count()
                >= 3,
            "seeding and both batches commit"
        );
    }

    #[test]
    fn a_jsonl_session_lands_in_segments_and_never_touches_the_frame_root() {
        let data = TempDir::new().expect("temp root");
        let store_root = data.path().join("v3").join("runtime-sidecar").join("jsonl");
        let ops = HotOps::new(Arc::new(JsonlStore::open(&store_root).expect("open")));
        let id = "v2only";

        write_batches(&ops, id, "pv2", 2);

        
        assert!(
            has_session_dir(&store_root, id),
            "the segment session directory exists"
        );
        
        let v3_sessions = data
            .path()
            .join("v3")
            .join("runtime-sidecar")
            .join("sessions");
        assert!(
            !v3_sessions.exists(),
            "v2 mode must not create the v3 session tree"
        );
    }

    #[test]
    fn an_id_present_on_both_roots_is_answered_by_the_root_that_was_asked() {
        
        
        
        
        
        
        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        
        
        let store_root = data.path().join("v2").join("jsonl");
        let v3 = HotOps::new(Arc::new(V3RuntimeRoot::open(test_store(layout.root()))));
        let v2 = HotOps::new(Arc::new(JsonlStore::open(&store_root).expect("open")));
        let id = "both";

        write_batches(&v3, id, "pv3", 1);
        write_batches(&v2, id, "pv2", 2);

        let v3_row = v3.store().session_summary(id).expect("v3 summary");
        let v2_row = v2.store().session_summary(id).expect("v2 summary");
        assert_eq!(
            v3_row.as_ref().and_then(|row| row["projectId"].as_str()),
            Some("pv3"),
            "the v3 root answers from its own frames"
        );
        assert_eq!(
            v2_row.as_ref().and_then(|row| row["projectId"].as_str()),
            Some("pv2"),
            "the jsonl root answers from its own segments"
        );
        
        assert_eq!(v3.snapshot(id).expect("v3 snapshot").cursor, 1);
        assert_eq!(v2.snapshot(id).expect("v2 snapshot").cursor, 2);
    }

    
    
    
    
    
    
    
    #[test]
    fn a_list_page_comes_from_the_index_and_follows_a_write() {
        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        let root = Arc::new(V3RuntimeRoot::open(test_store(layout.root())));
        let ops = HotOps::new(root.clone());
        let id = "cached";
        write_batches(&ops, id, "pcache", 1);
        let ready = wait_ready(&root);
        assert!(ready, "the background load finishes");

        crate::storage::v3::session::frame_reads::take();
        let first = root.list_page_json(None, false);
        let second = root.list_page_json(None, false);
        assert_eq!(first, second, "the page is a memory read");
        let badges: Value =
            serde_json::from_slice(&root.list_page_json(None, true)).expect("badge page");
        assert_eq!(badges["items"][0]["status"], json!("running"));
        assert_eq!(
            crate::storage::v3::session::frame_reads::take(),
            0,
            "serving a page never replays a session"
        );

        
        
        root.update_list(crate::storage::jsonl::record::ListRecord {
            s: id.into(),
            u: String::new(),
            h: json!({
                "id": id,
                "projectId": "pcache",
                "status": "completed",
                "title": "renamed",
                "updatedAt": "2026-11-17"
            }),
            del: false,
        })
        .expect("rename");
        
        
        crate::storage::v3::session::frame_reads::take();
        let renamed = String::from_utf8(root.list_page_json(None, false)).expect("utf8");
        assert!(
            renamed.contains("renamed"),
            "the page carries the committed title: {renamed}"
        );
        let badges: Value =
            serde_json::from_slice(&root.list_page_json(None, true)).expect("updated badge page");
        assert_eq!(badges["items"][0]["id"], json!(id));
        assert_eq!(badges["items"][0]["status"], json!("completed"));
        assert_eq!(
            crate::storage::v3::session::frame_reads::take(),
            0,
            "serving a page replays nothing, even after a row write"
        );
    }

    
    
    
    
    
    
    #[test]
    fn the_committed_row_equals_the_replayed_row() {
        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        let store = test_store(layout.root());
        let root = Arc::new(V3RuntimeRoot::open(store.clone()));
        let ops = HotOps::new(root.clone());
        let id = "row-parity";
        write_batches(&ops, id, "pparity", 2);

        let meta = super::super::row_cache::read(&layout, id)
            .expect("meta read")
            .expect("the session has a meta");
        assert!(
            meta.row_is_fresh(),
            "the commit wrote the row for the revision it committed"
        );
        let stored: Value =
            serde_json::from_str(meta.row.as_deref().expect("row").get()).expect("row json");

        let records = root
            .store()
            .open(id)
            .expect("log")
            .replay()
            .expect("replay");
        let replayed = list_row_from_records(&layout.stand_in(), id, &records).expect("row");
        assert_eq!(stored, list_projection::summary(&replayed.h));
        assert_eq!(stored["projectId"], json!("pparity"));
    }

    
    
    #[test]
    fn the_index_reports_not_ready_until_the_load_finishes() {
        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        let store = test_store(layout.root());
        
        
        let held = super::super::list_index::load_gate::hold();
        let root = V3RuntimeRoot::open(store);
        assert_eq!(
            root.index_ready(),
            Ok(false),
            "a page served now is a placeholder list, not a partial one"
        );
        drop(held);
        assert!(wait_ready(&root), "the load completes");
        assert_eq!(root.index_ready(), Ok(true));
    }

    
    
    
    #[test]
    fn a_missing_row_cache_is_rebuilt_from_the_log() {
        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        let store = test_store(layout.root());
        let root = Arc::new(V3RuntimeRoot::open(Arc::clone(&store)));
        let ops = HotOps::new(root.clone());
        let id = "missing-row-cache";
        write_batches(&ops, id, "pmeta", 1);
        assert!(wait_ready(&root), "the background load finishes");
        let meta_path = layout.meta_path(id).expect("meta path");
        assert!(meta_path.is_file(), "the first open wrote the row cache");

        
        
        store.release_writer(id);
        std::fs::remove_file(&meta_path).expect("delete the row cache");

        let reopened = Arc::new(V3RuntimeRoot::open(Arc::clone(&store)));
        assert!(wait_ready(&reopened), "the index load finishes");
        let page = String::from_utf8(reopened.list_page_json(None, false)).expect("page");
        assert!(page.contains(id), "the session is still listed");

        let handle = reopened
            .session(id)
            .expect("the session opens without its row cache");
        drop(handle);
        assert!(
            meta_path.is_file(),
            "opening rebuilt the row cache from the log"
        );
    }

    
    
    
    #[test]
    fn a_failed_row_write_is_stale_and_the_list_change_still_succeeds() {
        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        let store = test_store(layout.root());
        let root = Arc::new(V3RuntimeRoot::open(Arc::clone(&store)));
        let ops = HotOps::new(root.clone());
        let id = "stale-row";
        write_batches(&ops, id, "pstale", 1);
        assert!(wait_ready(&root), "the background load finishes");

        
        crate::storage::v3::session::test_support::fail_next_list_row_write();
        root.update_list(crate::storage::jsonl::record::ListRecord {
            s: id.into(),
            u: String::new(),
            h: json!({
                "id": id,
                "projectId": "pstale",
                "status": "completed",
                "title": "renamed",
                "updatedAt": "2026-11-18"
            }),
            del: false,
        })
        .expect("a failed row write never fails the list change");

        assert_eq!(
            store.take_stale(),
            vec![id.to_owned()],
            "the row write is queued for the rebuild task"
        );
        
        
        
        let meta = super::super::row_cache::read(&layout, id)
            .expect("meta read")
            .expect("the session has a meta");
        assert!(meta.row.is_some(), "the earlier row is still there");
        assert!(
            meta.row_is_fresh(),
            "the previous row still describes the committed rev"
        );
        let page = String::from_utf8(root.list_page_json(None, false)).expect("page utf-8");
        assert!(page.contains(id), "the session stays listed: {page}");
    }

    
    
    
    #[test]
    fn a_created_session_without_frames_survives_a_restart_and_opens() {
        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        let store = test_store(layout.root());
        let id = "ars_created_only";
        let session: Value = serde_json::from_slice(&seed(id, "pcreated")).expect("seed json");
        let root = Arc::new(V3RuntimeRoot::open(Arc::clone(&store)));
        root.register_created_meta(id, &session)
            .expect("persist the created row");

        assert!(wait_ready(&root), "the index loads");
        assert!(
            !root.projects_no_row(id),
            "a created session is not a no-row pseudo-session"
        );
        assert!(
            root.index().pending().is_empty(),
            "nothing is queued for a rebuild that could never project it"
        );
        assert!(root.session_exists(id), "the directory is a session");

        
        drop(root);
        let reopened = Arc::new(V3RuntimeRoot::open(store));
        assert!(wait_ready(&reopened), "the reloaded index lists it");
        let page: Value =
            serde_json::from_slice(&reopened.list_page_json(None, false)).expect("page json");
        let row = page["items"]
            .as_array()
            .expect("items")
            .iter()
            .find(|row| row["id"] == json!(id))
            .expect("the created session is listed");
        assert_eq!(
            row["projectId"],
            json!("pcreated"),
            "the project filter sees it"
        );
        assert_eq!(
            row["pending"],
            json!(true),
            "the row says its frames are not there yet"
        );

        
        
        
        let ops = HotOps::new(reopened.clone());
        let snapshot: Value =
            serde_json::from_slice(&ops.ui_snapshot(id, None).expect("a created session opens"))
                .expect("snapshot json");
        assert_eq!(snapshot["session"]["id"], json!(id));
        assert_eq!(snapshot["session"]["projectId"], json!("pcreated"));
        assert_eq!(snapshot["cursor"], json!(0));
        let created = super::super::row_cache::read(&layout, id)
            .expect("meta read")
            .expect("the session has a meta");
        assert_eq!(created.rev, 0, "opening did not commit a frame");

        
        
        let state: Value = serde_json::from_slice(
            &ops.record_state(id)
                .expect("the created session has a projection after healing"),
        )
        .expect("state json");
        assert_eq!(state["status"], json!("queued"));
        let healed = super::super::row_cache::read(&layout, id)
            .expect("meta read")
            .expect("the session has a meta");
        assert!(healed.rev > 0, "healing committed the seed frame");
        assert!(
            healed.row_is_fresh(),
            "the derived row replaced the pending one"
        );
        let healed_row: Value =
            serde_json::from_str(healed.row.as_deref().expect("row").get()).expect("row json");
        assert!(
            healed_row.get("pending").is_none(),
            "the committed row is current: {}",
            healed_row
        );
        assert!(reopened.index().pending().is_empty());
        assert_eq!(
            reopened.session_summary(id).expect("summary").expect("row")["projectId"],
            json!("pcreated")
        );
    }

    
    
    
    
    #[test]
    fn a_seeded_session_whose_row_lags_control_writes_is_listed_after_restart() {
        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        let store = test_store(layout.root());
        let root = Arc::new(V3RuntimeRoot::open(Arc::clone(&store)));
        let ops = HotOps::new(root.clone());
        let id = "ars_lease_tail";
        write_batches(&ops, id, "please", 1);

        let lease = json!({
            "operation": "lease_open",
            "lease": { "leaseId": "lease-1", "hostId": "host-1" },
        });
        let lease = serde_json::to_vec(&lease).expect("lease json");
        for nth in 0..4 {
            let fence = ops.snapshot(id).expect("fence");
            ops.control(
                id,
                &format!("lease-{nth}"),
                fence.epoch,
                fence.revision,
                "lease_update",
                &lease,
            )
            .expect("lease update");
        }
        let meta = super::super::row_cache::read(&layout, id)
            .expect("meta read")
            .expect("the session has a meta");
        assert!(
            !meta.row_is_fresh(),
            "control-only commits advance the revision past the row"
        );

        drop(ops);
        drop(root);
        let reopened = Arc::new(V3RuntimeRoot::open(store));
        assert!(wait_ready(&reopened), "the reloaded index loads");
        assert_eq!(
            reopened.index().pending(),
            vec![id.to_owned()],
            "the lagging row is queued for the rebuild"
        );
        let page: Value =
            serde_json::from_slice(&reopened.list_page_json(None, false)).expect("page json");
        let row = page["items"]
            .as_array()
            .expect("items")
            .iter()
            .find(|row| row["id"] == json!(id))
            .expect("the session stays listed");
        assert_eq!(
            row["projectId"],
            json!("please"),
            "the placeholder keeps the identity the project filter needs"
        );
        assert_eq!(row["pending"], json!(true));

        
        reopened.rebuild_derived(id).expect("rebuild the row");
        let meta = super::super::row_cache::read(&layout, id)
            .expect("meta read")
            .expect("the session has a meta");
        assert!(meta.row_is_fresh(), "the rebuilt row matches the revision");
        assert!(reopened.index().pending().is_empty());
    }

    
    
    
    fn corrupting_frame() -> crate::storage::v3::Frame {
        crate::storage::v3::Frame {
            v: 999,
            t: "rec.commit_v2".to_owned(),
            id: None,
            refs: Vec::new(),
            value: json!({}),
        }
    }

    
    #[test]
    fn a_corrupt_session_replays_once_until_its_log_moves() {
        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        let store = test_store(layout.root());
        let id = "corrupt-once";
        store
            .append(id, &[corrupting_frame()])
            .expect("append the bad frame");
        let root = V3RuntimeRoot::open(store.clone());
        replay_counter::take();

        for _ in 0..1000 {
            assert!(root.session(id).is_err(), "the session cannot be served");
        }
        assert_eq!(
            replay_counter::take(),
            1,
            "the log is replayed once, not once per read"
        );
        assert_eq!(
            root.unavailable_sessions(),
            vec![(id.to_owned(), "corrupt".to_owned())]
        );
        
        match root.session(id) {
            Err(JsonlError::Runtime(RuntimeError::SessionUnavailable { kind, .. })) => {
                assert_eq!(kind, "corrupt");
            }
            Err(other) => panic!("expected a parked-session error, got {other}"),
            Ok(_) => panic!("expected a parked-session error"),
        }

        
        
        store
            .append(
                id,
                &[crate::storage::v3::Frame::new(
                    crate::storage::v3::KIND_HEAD,
                    json!({ "head": "h" }),
                )],
            )
            .expect("append after the failure");
        assert!(root.session(id).is_err());
        assert_eq!(replay_counter::take(), 1, "the moved log is retried once");
    }

    
    #[test]
    fn the_list_page_reports_parked_sessions_in_an_unavailable_array() {
        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        let store = test_store(layout.root());
        let ops = HotOps::new(Arc::new(V3RuntimeRoot::open(store.clone())));
        write_batches(&ops, "healthy", "plist", 1);
        let bad = "bad-row";
        store
            .append(bad, &[corrupting_frame()])
            .expect("append the bad frame");
        let root = V3RuntimeRoot::open(store.clone());
        assert!(wait_ready(&root), "the background load finishes");

        
        assert!(root.session_summary(bad).is_err());

        let page: serde_json::Value =
            serde_json::from_slice(&root.list_page_json(None, false)).expect("page json");
        assert_eq!(
            page["unavailable"],
            json!([{ "id": bad, "kind": "corrupt" }]),
            "the page names the session and what is broken"
        );
        let items = page["items"].as_array().expect("items array");
        assert!(
            items.iter().all(|row| row.get("unavailable").is_none()),
            "a row never repeats the page-level field"
        );
        assert!(
            items.iter().any(|row| row["id"] == json!("healthy")),
            "a healthy row is still listed: {page}"
        );
    }

    
    
    
    
    
    
    #[test]
    fn a_checkpoint_plus_its_tail_equals_a_full_replay() {
        for case in 0..200u64 {
            let data = TempDir::new().expect("temp root");
            let layout = V3Layout::new(data.path().join("v3"));
            let store = test_store(layout.root());
            let id = format!("random-{case}");
            let mut rng = 0x9E37_79B9_7F4A_7C15 ^ case.wrapping_mul(0xD1B5_4A32_D192_ED03);
            let total = 1 + lcg(&mut rng) % 5;
            
            
            let split = if case % 7 == 0 {
                0
            } else {
                lcg(&mut rng) % (total + 1)
            };
            {
                let root = Arc::new(V3RuntimeRoot::open(Arc::clone(&store)));
                let ops = HotOps::new(root.clone());
                seed_session(&ops, &id, "prandom");
                append_streams(&ops, &id, 0, split);
                root.save_checkpoints();
                append_streams(&ops, &id, split, total - split);
            }
            assert!(
                derived::read_runtime_checkpoint(&layout, &id).is_some(),
                "case {case}: the comparison needs a usable checkpoint"
            );

            
            
            
            
            let pages_of = |root: &V3RuntimeRoot| -> Vec<Value> {
                let log = root.store().open(&id).expect("log");
                [0u64, 3, 7]
                    .into_iter()
                    .map(|rev| {
                        serde_json::to_value(log.read_from(rev, 4).expect("read from"))
                            .expect("records")
                    })
                    .collect()
            };

            let (expected, revision, pages) = {
                let root = Arc::new(V3RuntimeRoot::open(Arc::clone(&store)));
                let handle = root.session(&id).expect("checkpoint load");
                let expected = actor_state(&handle);
                let revision = root
                    .store()
                    .open(&id)
                    .expect("log")
                    .revision()
                    .expect("revision");
                (expected, revision, pages_of(&root))
            };

            std::fs::remove_file(checkpoint_path(&layout, &id)).expect("drop the checkpoint");
            let root = Arc::new(V3RuntimeRoot::open(Arc::clone(&store)));
            let replayed = root.session(&id).expect("full replay");
            assert_eq!(actor_state(&replayed), expected, "case {case}");
            assert_eq!(
                root.store()
                    .open(&id)
                    .expect("log")
                    .revision()
                    .expect("revision"),
                revision,
                "case {case}"
            );
            assert_eq!(pages_of(&root), pages, "case {case}: read_from");
        }
    }

    
    
    #[test]
    fn a_corrupt_checkpoint_falls_back_to_a_full_replay_and_is_rewritten() {
        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        let store = test_store(layout.root());
        let id = "corrupt-checkpoint";
        {
            let root = Arc::new(V3RuntimeRoot::open(Arc::clone(&store)));
            let ops = HotOps::new(root.clone());
            seed_session(&ops, &id, "pcorrupt");
            append_streams(&ops, &id, 0, 4);
            root.save_checkpoints();
        }

        let expected = {
            let root = Arc::new(V3RuntimeRoot::open(Arc::clone(&store)));
            let handle = root.session(&id).expect("checkpoint load");
            let expected = actor_state(&handle);
            let revision = root
                .store()
                .open(&id)
                .expect("log")
                .revision()
                .expect("revision");
            (expected, revision)
        };

        
        
        let path = checkpoint_path(&layout, &id);
        let mut bytes = std::fs::read(&path).expect("checkpoint bytes");
        let last = bytes.len() - 1;
        bytes[last] ^= 0xff;
        std::fs::write(&path, &bytes).expect("corrupt the checkpoint");
        assert!(derived::read_runtime_checkpoint(&layout, &id).is_none());

        
        
        let frames = store.frames(&id).expect("frames");
        let records = record_count(&frames);
        crate::storage::v3::line_log::replay_probe::take();
        let root = Arc::new(V3RuntimeRoot::open(Arc::clone(&store)));
        let replayed = root.session(&id).expect("full replay");
        assert_eq!(actor_state(&replayed), expected.0);
        
        
        assert_eq!(
            crate::storage::v3::line_log::replay_probe::take(),
            frames.len(),
            "a discarded checkpoint means the whole log is replayed"
        );
        assert_eq!(
            root.store()
                .open(&id)
                .expect("log")
                .revision()
                .expect("revision"),
            expected.1
        );

        
        root.save_checkpoints();
        let rewritten = derived::read_runtime_checkpoint(&layout, &id).expect("a fresh checkpoint");
        assert_eq!(rewritten.frames, records);

        
        
        let mut future = rewritten;
        future.ver = derived::RUNTIME_CKPT_VERSION + 1;
        derived::write_runtime_checkpoint(&layout, &id, &future).expect("write a future file");
        assert!(derived::read_runtime_checkpoint(&layout, &id).is_none());
        let root = Arc::new(V3RuntimeRoot::open(Arc::clone(&store)));
        let replayed = root.session(&id).expect("full replay");
        assert_eq!(actor_state(&replayed), expected.0, "version mismatch");
        root.flush().expect("flush");
        let rewritten = derived::read_runtime_checkpoint(&layout, &id)
            .expect("the flush replaces the file it could not read");
        assert_eq!(rewritten.ver, derived::RUNTIME_CKPT_VERSION);
    }

    
    
    
    
    
    #[test]
    fn a_durable_commit_checkpoints_only_at_the_threshold() {
        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        let store = test_store(layout.root());
        let id = "threshold";
        let root = Arc::new(V3RuntimeRoot::open(Arc::clone(&store)));
        let ops = HotOps::new(root.clone());
        seed_session(&ops, &id, "pthreshold");
        
        append_streams(&ops, &id, 0, 30);
        assert!(
            store.frames(&id).expect("frames").len()
                < crate::storage::v3::sink::CKPT_FRAMES as usize,
            "the loop stays below the frame threshold"
        );
        
        for _ in 0..30 {
            root.flush_session(&id).expect("flush the session");
        }
        assert!(
            !checkpoint_path(&layout, &id).exists(),
            "a durable commit below the threshold writes no checkpoint"
        );

        
        
        root.flush().expect("flush on exit");
        assert!(
            checkpoint_path(&layout, &id).exists(),
            "shutdown leaves a checkpoint behind"
        );
    }

    
    
    
    #[test]
    fn a_long_session_replays_only_behind_its_checkpoint() {
        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        let store = test_store(layout.root());
        let id = "long-session";
        {
            let root = Arc::new(V3RuntimeRoot::open(Arc::clone(&store)));
            let ops = HotOps::new(root.clone());
            seed_session(&ops, &id, "plong");
            
            
            
            
            append_streams(&ops, &id, 0, 418);
            root.save_checkpoints();
            append_streams(&ops, &id, 418, 1);
        }
        assert!(
            derived::read_runtime_checkpoint(&layout, &id).is_some(),
            "the session carries a checkpoint"
        );

        crate::storage::v3::line_log::replay_probe::take();
        let root = Arc::new(V3RuntimeRoot::open(Arc::clone(&store)));
        let _handle = root.session(&id).expect("checkpoint load");
        assert_eq!(
            crate::storage::v3::line_log::replay_probe::take(),
            5,
            "only the frames behind the checkpoint's coverage are replayed"
        );

        
        
        let ops = HotOps::new(root.clone());
        append_streams(&ops, &id, 419, 1);
        let frames = store.frames(&id).expect("frames");
        let records = record_count(&frames);
        let commits = frames
            .iter()
            .filter(|frame| frame.t == "rec.commit_v2")
            .count() as u64;
        let closing = frames
            .iter()
            .rev()
            .find(|frame| frame.t == "rec.commit_v2")
            .expect("the last batch closed with a commit frame");
        match serde_json::from_value::<Record>(closing.value.clone()).expect("commit record") {
            Record::Commit { c, n } => {
                assert_eq!(
                    c, commits,
                    "the batch id continues the session, not the tail"
                );
                assert_eq!(n, records, "the frame count continues the checkpoint's");
            }
            other => panic!("expected a commit frame, got {other:?}"),
        }
    }

    
    
    
    
    fn seed_idle(ops: &HotOps, id: &str, project: &str) {
        let mut header: Value = serde_json::from_slice(&seed(id, project)).expect("seed json");
        ops.ui_snapshot(id, Some(&serde_json::to_vec(&header).expect("header")))
            .expect("seed");
        
        
        header["title"] = json!("cached after eviction");
        ops.ui_snapshot(id, Some(&serde_json::to_vec(&header).expect("header")))
            .expect("second commit");
    }

    
    
    #[test]
    fn eviction_trims_the_handle_set_to_the_capacity() {
        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        let store = test_store(layout.root());
        let root = Arc::new(V3RuntimeRoot::open(store.clone()));

        
        
        let mut held = Vec::new();
        for n in 0..40 {
            held.push(root.session(&format!("bulk-{n:02}")).expect("open"));
        }
        assert_eq!(root.sessions.len(), 40, "held handles are not evicted");
        drop(held);

        assert_eq!(root.evict_idle(), 8, "40 handles down to the capacity");
        assert_eq!(root.sessions.len(), 32, "the documented handle ceiling");
    }

    
    
    
    #[test]
    fn a_subscribed_session_survives_eviction() {
        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        let store = test_store(layout.root());
        let root = Arc::new(V3RuntimeRoot::open(store.clone()));
        let ops = HotOps::new(root.clone());
        let id = "pinned";
        seed_idle(&ops, id, "ppin");
        let (_snapshot, _backlog, feed) = ops.subscribe(id, 0, 8).expect("subscribe");

        
        for n in 0..40 {
            root.session(&format!("pin-other-{n:02}")).expect("open");
        }
        assert!(
            root.sessions.peek(id).is_some(),
            "a live subscriber keeps the actor resident"
        );
        assert_eq!(root.sessions.len(), 32, "the sweep still trims the rest");

        
        
        drop(feed);
        root.session("pin-other-40").expect("open");
        assert!(
            root.sessions.peek(id).is_none(),
            "without a subscriber the actor is evicted like any other"
        );
    }

    
    
    #[test]
    fn a_running_session_survives_eviction() {
        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        let store = test_store(layout.root());
        let root = Arc::new(V3RuntimeRoot::open(store.clone()));
        let ops = HotOps::new(root.clone());
        let id = "running";
        
        seed_session(&ops, id, "prun");

        for n in 0..40 {
            root.session(&format!("run-other-{n:02}")).expect("open");
        }
        assert!(
            root.sessions.peek(id).is_some(),
            "an admitted run keeps its actor resident"
        );
    }

    
    
    #[test]
    fn an_evicted_session_reopens_from_its_checkpoint() {
        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        let store = test_store(layout.root());
        let root = Arc::new(V3RuntimeRoot::open(store.clone()));
        let ops = HotOps::new(root.clone());
        let id = "evicted";
        seed_idle(&ops, id, "pevict");
        let expected = actor_state(&root.session(id).expect("open"));

        
        
        for n in 0..32 {
            root.session(&format!("evict-other-{n:02}")).expect("open");
        }
        assert!(
            root.sessions.peek(id).is_none(),
            "the idle handle left the cache"
        );
        assert!(
            derived::read_runtime_checkpoint(&layout, id).is_some(),
            "eviction wrote the checkpoint first"
        );

        
        
        replay_counter::take();
        crate::storage::v3::line_log::replay_probe::take();
        let reopened = root.session(id).expect("reopen from the checkpoint");
        assert_eq!(actor_state(&reopened), expected, "the state is unchanged");
        assert_eq!(
            replay_counter::take(),
            0,
            "a checkpoint open is not a full replay"
        );
        assert_eq!(
            crate::storage::v3::line_log::replay_probe::take(),
            0,
            "the checkpoint covers the whole log"
        );
    }

    
    
    #[test]
    fn a_list_page_never_replays_at_either_index_state() {
        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        let store = test_store(layout.root());
        let id = "paged";
        {
            let ops = HotOps::new(Arc::new(V3RuntimeRoot::open(store.clone())));
            write_batches(&ops, id, "ppage", 1);
        }

        let root = V3RuntimeRoot::open(store.clone());
        root.take_list_replays();
        let cold = root.list_page_json(None, false);
        let (cold_lists, cold_replays) = root.take_list_replays();
        assert_eq!(cold_lists, 1, "one page is one list-path read");
        assert_eq!(cold_replays, 0, "a page is never a replay: {cold:?}");

        assert!(wait_ready(&root), "the background load finishes");
        let hot = root.list_page_json(None, false);
        let (hot_lists, hot_replays) = root.take_list_replays();
        assert_eq!(hot_lists, 1, "the window counts the second page only");
        assert_eq!(hot_replays, 0);
        let page = String::from_utf8(hot).expect("page utf-8");
        assert!(
            page.contains(id),
            "the warm page serves the committed row: {page}"
        );
    }

    
    
    #[test]
    fn resident_bytes_cover_the_handles_and_the_index_rows() {
        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        let store = test_store(layout.root());
        let root = Arc::new(V3RuntimeRoot::open(store.clone()));
        let ops = HotOps::new(root.clone());
        write_batches(&ops, "resident-a", "pres", 1);
        write_batches(&ops, "resident-b", "pres", 1);

        
        let cold = V3RuntimeRoot::open(store.clone());
        assert_eq!(cold.resident_bytes(), 0, "nothing is materialized yet");
        assert!(wait_ready(&cold), "the background load finishes");
        assert!(
            cold.index().resident_bytes() > 0,
            "the encoded rows are the index's bytes"
        );

        
        assert!(
            root.resident_bytes() >= 2 * HANDLE_ESTIMATE_BYTES,
            "every materialized handle is charged its envelope"
        );
    }
}
