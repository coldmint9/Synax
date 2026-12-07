
















use std::collections::{HashMap, HashSet};
use std::fs;
use std::io;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use parking_lot::Mutex;
use serde_json::Value;

use super::blobs::BlobStore;
use super::failures::{self, Failures};
use super::line_log::{FramePos, LineLog};
use super::row_cache::{
    read as read_meta, scan as scan_meta, write_atomic as write_meta_atomic,
    write_cached as write_meta_cached,
};
use super::{
    BLOB_THRESHOLD, BlobId, Frame, KIND_OBJ, KIND_RECEIPT, Root, SessionMeta, V3Error, V3Layout,
    V3Result, V3StoreApi, blob_ref, is_blob_ref,
};
use crate::storage::command::CommandReceipt;
use crate::storage::jsonl::history::HistoryReceipt;
use crate::storage::jsonl::lock::StoreLock;
use crate::storage::jsonl::portable_io::sync_directory;


const COMMIT_FRAME_TAG: &str = "rec.commit_v2";

const DERIVED_PUBLISH_INTERVAL: Duration = Duration::from_millis(250);

pub struct V3Store {
    layout: V3Layout,
    
    
    
    
    
    
    _lock: Arc<StoreLock>,
    
    
    blobs: BlobStore,
    
    
    
    
    writers: Mutex<HashMap<String, Arc<Mutex<WriterState>>>>,
    
    
    removed: Mutex<HashSet<String>>,
    
    
    stale: Mutex<HashSet<String>>,
    
    
    
    
    
    
    failures: Failures,
}

impl std::fmt::Debug for V3Store {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        
        
        f.debug_struct("V3Store")
            .field("layout", &self.layout)
            .finish()
    }
}

impl V3Store {
    
    
    
    
    
    pub fn new(layout: V3Layout, lock: Arc<StoreLock>) -> Self {
        Self {
            blobs: BlobStore::new(&layout),
            layout,
            writers: Mutex::new(HashMap::new()),
            removed: Mutex::new(HashSet::new()),
            stale: Mutex::new(HashSet::new()),
            failures: Failures::default(),
            _lock: lock,
        }
    }

    pub fn layout(&self) -> &V3Layout {
        &self.layout
    }

    
    
    
    
    pub fn lock(&self) -> &Arc<StoreLock> {
        &self._lock
    }

    pub fn blobs(&self) -> &BlobStore {
        &self.blobs
    }

    
    
    
    
    
    
    
    pub fn check_available(&self, id: &str) -> V3Result<()> {
        if !self.failures.knows(id) {
            return Ok(());
        }
        match self.failures.check(id, self.coverage(id), Instant::now()) {
            Some(failure) => Err(V3Error::Unavailable {
                kind: failure.kind,
                detail: failure.detail,
            }),
            None => Ok(()),
        }
    }

    
    
    
    
    
    pub(crate) fn park_failure(&self, id: &str, error: &V3Error) {
        let Some(kind) = error.failure_kind() else {
            return;
        };
        self.failures.park(
            id,
            self.coverage(id),
            kind,
            &error.to_string(),
            Instant::now(),
        );
    }

    
    
    
    
    pub fn unavailable(&self) -> Vec<(String, String)> {
        self.failures.unavailable()
    }

    
    pub(crate) fn forget_failure(&self, id: &str) {
        self.failures.forget(id);
    }

    
    pub(crate) fn clear_failures(&self) {
        self.failures.clear();
    }

    
    
    
    
    
    
    
    fn coverage(&self, id: &str) -> u64 {
        let Ok(dir) = self.layout.log_dir(id) else {
            return failures::UNKNOWN_COVERAGE;
        };
        LineLog::open_existing(dir)
            .and_then(|log| log.map_or(Ok(0), |log| log.covered()))
            .unwrap_or(failures::UNKNOWN_COVERAGE)
    }

    
    
    pub fn seal_payloads(&self) -> V3Result<()> {
        Ok(())
    }

    
    
    
    
    
    
    
    
    pub fn stored_frames(&self, id: &str) -> V3Result<Vec<Frame>> {
        #[cfg(test)]
        frame_reads::note();
        
        if LineLog::open_existing(self.layout.log_dir(id)?)?.is_none() {
            return Ok(Vec::new());
        }
        let writer = self.session_writer(id)?;
        let frames = {
            let mut state = writer.lock();
            state.refresh_if_changed()?;
            state.read_all()?
        };
        #[cfg(test)]
        {
            
            
            if let Some(writer) = self.existing_writer(id) {
                let mut state = writer.lock();
                let _ = state.publish_derived(true);
            }
        }
        Ok(frames)
    }

    
    
    
    
    
    
    
    
    
    
    
    pub fn for_each_frame_from(
        &self,
        id: &str,
        offset: u64,
        f: impl FnMut(FramePos, Frame) -> V3Result<()>,
    ) -> V3Result<u64> {
        #[cfg(test)]
        frame_reads::note();
        let Some(log) = LineLog::open_existing(self.layout.log_dir(id)?)? else {
            return Ok(0);
        };
        log.for_each_from(offset, f)
    }

    
    pub fn log_covered(&self, id: &str) -> V3Result<u64> {
        self.log_covered_known(id, None)
    }

    
    
    
    
    
    
    
    pub fn log_covered_known(&self, id: &str, known: Option<&SessionMeta>) -> V3Result<u64> {
        if let Some(writer) = self.existing_writer(id) {
            return Ok(writer.lock().covered);
        }
        let log_dir = self.layout.log_dir(id)?;
        let published = match known {
            Some(meta) => meta.covered,
            None => read_meta(&self.layout, id)?.and_then(|meta| meta.covered),
        };
        if let Some(covered) = published {
            if let Ok(view) = super::log_prefix::inspect(&log_dir)
                && (view.logical_covered() == covered
                    || view.plain_origin + view.plain_len == covered)
            {
                return Ok(covered);
            }
        }
        let Some(log) = LineLog::open_existing(log_dir)? else {
            return Ok(0);
        };
        log.covered()
    }

    
    pub fn note_removed(&self, id: &str) {
        self.removed.lock().insert(id.to_owned());
    }

    
    pub fn is_removed(&self, id: &str) -> bool {
        self.removed.lock().contains(id)
    }

    
    pub fn fence_path(&self, id: &str) -> V3Result<PathBuf> {
        crate::storage::v3::layout::validate_session_id(id)?;
        Ok(self
            .layout
            .sidecar()
            .join("deleted")
            .join(super::layout::shard(id))
            .join(id))
    }

    
    
    pub fn is_fenced(&self, id: &str) -> bool {
        self.fence_path(id)
            .map(|path| path.exists())
            .unwrap_or(false)
    }

    
    
    
    
    
    pub fn take_stale(&self) -> Vec<String> {
        self.stale.lock().drain().collect()
    }

    
    fn park_stale(&self, id: &str, phase: &'static str, error: V3Error) {
        tracing::warn!(
            event = "storage.v3_post_commit_failed",
            phase,
            session_id = %id,
            error = %error,
            "append committed but a follow-up write failed"
        );
        self.stale.lock().insert(id.to_owned());
    }

    
    
    
    
    
    pub(crate) fn park_list_row(&self, id: &str, error: V3Error) {
        self.park_stale(id, "meta_row", error);
    }

    
    
    
    
    
    
    
    
    
    
    pub(crate) fn publish_list_row(
        &self,
        id: &str,
        rev: u32,
        row: Box<serde_json::value::RawValue>,
    ) -> V3Result<bool> {
        
        
        
        if let Some(writer) = self.existing_writer(id) {
            let mut state = writer.lock();
            if state.meta.rev != rev {
                return Ok(false);
            }
            #[cfg(test)]
            faults::take(faults::LIST_ROW_WRITE)?;
            state.meta.row = Some(row);
            state.meta.row_rev = rev;
            
            
            state.meta.extra.remove(super::import::NO_ROW_REV);
            state.derived_dirty = true;
            #[cfg(test)]
            state.publish_derived(true)?;
            return Ok(true);
        }
        
        
        
        let writer = self.session_writer(id)?;
        let mut state = writer.lock();
        if state.meta.rev != rev {
            return Ok(false);
        }
        state.meta.row = Some(row);
        state.meta.row_rev = rev;
        state.meta.extra.remove(super::import::NO_ROW_REV);
        state.publish_derived(true)?;
        Ok(true)
    }

    
    
    
    
    pub fn last_frame_kind(&self, id: &str) -> V3Result<Option<String>> {
        let Some(log) = LineLog::open_existing(self.layout.log_dir(id)?)? else {
            return Ok(None);
        };
        log.last_frame_kind()
    }

    
    
    
    
    
    
    pub fn restore_value(&self, value: &mut Value) -> V3Result<()> {
        restore(self, value)
    }

    
    
    
    
    
    
    
    
    pub fn restore_frame(&self, frame: &mut Frame) -> V3Result<()> {
        self.restore_value(&mut frame.value)?;
        if frame.t == KIND_OBJ
            && let Value::String(text) = &frame.value
            && let Ok(parsed) = serde_json::from_str::<Value>(text)
        {
            frame.value = parsed;
        }
        Ok(())
    }

    
    
    
    
    
    
    pub fn append_frames(&self, id: &str, frames: &[Frame]) -> V3Result<u64> {
        if frames.is_empty() {
            return self.log_covered(id);
        }
        self.append_locked(id, frames)
    }

    fn append_locked(&self, id: &str, frames: &[Frame]) -> V3Result<u64> {
        self.append_with_progress(id, frames, |_| {})
    }

    pub(super) fn append_with_progress(
        &self,
        id: &str,
        frames: &[Frame],
        encoded: impl FnMut(usize),
    ) -> V3Result<u64> {
        if frames.is_empty() {
            return self.log_covered(id);
        }
        
        
        super::seal_queue::note_write(id);
        
        
        let writer = self.session_writer(id)?;
        let mut state = writer.lock();
        
        
        if self.stale.lock().remove(id) {
            state.reconcile()?;
        }

        
        
        let mut prepared = Vec::with_capacity(frames.len());
        for frame in frames {
            let mut frame = frame.clone();
            externalise(&self.blobs, &mut frame.value)?;
            prepared.push(frame);
        }

        
        
        let covered = state.append(&prepared, encoded)?;
        
        
        #[cfg(test)]
        let published = state.publish_derived(true);
        #[cfg(not(test))]
        let published = state.publish_derived(false);
        if let Err(error) = published {
            self.park_stale(id, "derived_publish", error);
        }
        Ok(covered)
    }

    
    
    
    
    
    
    fn session_writer(&self, id: &str) -> V3Result<Arc<Mutex<WriterState>>> {
        if let Some(writer) = self.writers.lock().get(id) {
            return Ok(Arc::clone(writer));
        }
        let state = WriterState::open(self, id)?;
        let mut writers = self.writers.lock();
        if let Some(writer) = writers.get(id) {
            return Ok(Arc::clone(writer));
        }
        let writer = Arc::new(Mutex::new(state));
        writers.insert(id.to_owned(), Arc::clone(&writer));
        Ok(writer)
    }

    fn existing_writer(&self, id: &str) -> Option<Arc<Mutex<WriterState>>> {
        self.writers.lock().get(id).cloned()
    }

    pub(super) fn recovered_revision(&self, id: &str) -> V3Result<u32> {
        Ok(self.session_writer(id)?.lock().meta.rev)
    }

    
    
    
    
    
    
    pub(crate) fn release_writer(&self, id: &str) {
        let Some(writer) = self.existing_writer(id) else {
            return;
        };
        
        if Arc::strong_count(&writer) != 2 {
            return;
        }
        if let Some(mut state) = writer.try_lock() {
            let _ = state.publish_derived(true);
            drop(state);
            self.writers.lock().remove(id);
        }
    }

    
    pub fn flush_derived_all(&self) {
        let writers: Vec<_> = self.writers.lock().values().cloned().collect();
        for writer in writers {
            let mut state = writer.lock();
            if let Err(error) = state.publish_derived(true) {
                tracing::warn!(
                    event = "storage.derived_publish_failed",
                    session_id = %state.id,
                    error = %error,
                    "derived caches were not published before shutdown; the log remains authoritative"
                );
            }
        }
    }

    
    pub fn flush_derived(&self, id: &str) {
        if let Some(writer) = self.existing_writer(id) {
            let mut state = writer.lock();
            if let Err(error) = state.publish_derived(false) {
                tracing::warn!(
                    event = "storage.derived_publish_failed",
                    session_id = %state.id,
                    error = %error,
                    "derived caches are behind the log; the next open will repair them"
                );
            }
        }
    }
}








struct WriterState {
    id: String,
    layout: V3Layout,
    log: LineLog,
    
    meta: SessionMeta,
    frames: u64,
    commits: u64,
    
    covered: u64,
    last_publish: Instant,
    
    derived_dirty: bool,
}

impl WriterState {
    fn open(store: &V3Store, id: &str) -> V3Result<Self> {
        let layout = store.layout.clone();
        let session_dir = layout.session_dir(id)?;
        let existed = session_dir.is_dir();
        layout.prepare_session(id)?;
        if !existed {
            
            
            
            if let Some(parent) = session_dir.parent() {
                sync_directory(parent)?;
            }
            sync_directory(&layout.log_dir(id)?)?;
        }

        let log = LineLog::open(layout.log_dir(id)?)?;
        
        log.truncate_tail()?;

        let mut meta = read_meta(&layout, id)?.unwrap_or_else(|| SessionMeta::new(id));
        let (frames, commits, covered) = seed_counters(&log, &meta)?;
        meta.rev = u32::try_from(frames).map_err(|_| {
            V3Error::Corrupt("frame count exceeds the revision number space".to_owned())
        })?;
        meta.covered = Some(covered);
        meta.commits = Some(commits);
        
        
        
        meta.rev_at_covered = Some(u64::from(meta.rev));
        meta.root.get_or_insert(Root::V3);

        Ok(Self {
            id: id.to_owned(),
            layout,
            log,
            meta,
            frames,
            commits,
            covered,
            last_publish: Instant::now(),
            
            derived_dirty: true,
        })
    }

    
    
    
    
    
    fn append(&mut self, frames: &[Frame], encoded: impl FnMut(usize)) -> V3Result<u64> {
        self.refresh_if_changed()?;
        let base = self.covered;
        let positions = match self.log.append_with_progress(frames, encoded) {
            Ok(positions) => positions,
            Err(error) => {
                
                
                let _ = self.log.rollback_to(base);
                return Err(error);
            }
        };
        self.frames += positions.len() as u64;
        self.commits += frames
            .iter()
            .filter(|frame| frame.t == COMMIT_FRAME_TAG)
            .count() as u64;
        self.covered = positions.last().map_or(self.covered, |position| {
            position.offset + u64::from(position.len) + 1
        });
        self.meta.rev = u32::try_from(self.frames).map_err(|_| {
            V3Error::Corrupt("frame count exceeds the revision number space".to_owned())
        })?;
        
        
        self.meta.covered = Some(self.covered);
        self.meta.commits = Some(self.commits);
        self.meta.rev_at_covered = Some(u64::from(self.meta.rev));
        let now = now();
        self.meta.updated_at = Some(now);
        self.meta.created_at.get_or_insert(now);
        self.meta.root.get_or_insert(Root::V3);
        
        
        
        
        if self.meta.row.is_none() {
            if frames.iter().any(|frame| {
                frame
                    .t
                    .starts_with(super::runtime_store::RECORD_FRAME_PREFIX)
            }) {
                self.meta.extra.remove(super::import::NO_ROW_REV);
            } else {
                self.meta.extra.insert(
                    super::import::NO_ROW_REV.to_owned(),
                    Value::from(self.meta.rev),
                );
            }
        }
        self.derived_dirty = true;
        Ok(self.covered)
    }

    
    
    
    
    
    fn publish_derived(&mut self, force: bool) -> V3Result<()> {
        if !self.derived_dirty {
            return Ok(());
        }
        if !force && self.last_publish.elapsed() < DERIVED_PUBLISH_INTERVAL {
            return Ok(());
        }
        let published = (|| -> V3Result<()> {
            #[cfg(test)]
            faults::take(faults::META_WRITE)?;
            write_meta_cached(&self.layout, &self.meta)?;
            Ok(())
        })();
        match published {
            Ok(()) => {
                self.derived_dirty = false;
                self.last_publish = Instant::now();
                Ok(())
            }
            Err(error) => Err(error),
        }
    }

    
    
    
    
    
    fn reconcile(&mut self) -> V3Result<()> {
        self.log.truncate_tail()?;
        let (frames, commits, covered) = seed_counters(&self.log, &self.meta)?;
        self.frames = frames;
        self.commits = commits;
        self.covered = covered;
        self.meta.rev = u32::try_from(frames).map_err(|_| {
            V3Error::Corrupt("frame count exceeds the revision number space".to_owned())
        })?;
        self.meta.covered = Some(covered);
        self.meta.commits = Some(commits);
        self.meta.rev_at_covered = Some(u64::from(self.meta.rev));
        self.derived_dirty = true;
        Ok(())
    }

    fn read_all(&self) -> V3Result<Vec<Frame>> {
        self.log.read_all()
    }

    
    
    
    
    
    fn refresh_if_changed(&mut self) -> V3Result<()> {
        let view = super::log_prefix::inspect(self.log.dir())?;
        if view.plain_origin + view.plain_len != self.covered {
            self.reconcile()?;
        }
        Ok(())
    }

    fn meta_snapshot(&self) -> SessionMeta {
        self.meta.clone()
    }
}









fn seed_counters(log: &LineLog, meta: &SessionMeta) -> V3Result<(u64, u64, u64)> {
    
    
    
    let kept_together = meta.rev_at_covered == Some(u64::from(meta.rev));
    if let (Some(base), Some(commits), true) = (meta.covered, meta.commits, kept_together) {
        let covered = log.covered()?;
        if base == covered {
            return Ok((u64::from(meta.rev), commits, covered));
        }
        if base < covered {
            let (frames, more, _) = count_from(log, base)?;
            return Ok((u64::from(meta.rev) + frames, commits + more, covered));
        }
    }
    
    
    count_from(log, 0)
}



fn count_from(log: &LineLog, offset: u64) -> V3Result<(u64, u64, u64)> {
    let mut frames = 0u64;
    let mut commits = 0u64;
    let covered = log.for_each_from(offset, |_, frame| {
        frames += 1;
        if frame.t == COMMIT_FRAME_TAG {
            commits += 1;
        }
        Ok(())
    })?;
    Ok((frames, commits, covered))
}

impl PayloadResolver for V3Store {
    fn resolve(&self, id: &BlobId) -> V3Result<Arc<[u8]>> {
        self.blobs.get(id)
    }
}

impl V3Store {
    
    
    
    
    
    
    pub fn append_command(
        &self,
        id: &str,
        frames: &[Frame],
        receipt: &CommandReceipt,
    ) -> V3Result<()> {
        let mut batch = Vec::with_capacity(frames.len() + 1);
        batch.extend_from_slice(frames);
        batch.push(receipt_frame(receipt)?);
        self.append(id, &batch)
    }

    
    
    
    
    
    
    
    pub fn receipt(&self, id: &str, key: &str) -> V3Result<Option<CommandReceipt>> {
        let index = crate::storage::jsonl::history::v3_index(self, id)?;
        Ok(index.receipts.get(key).map(|receipt| CommandReceipt {
            key: receipt.key.clone(),
            identity: receipt.identity.clone(),
            result: receipt.result.clone(),
        }))
    }
}
impl V3StoreApi for V3Store {
    fn session_ids(&self) -> V3Result<Vec<String>> {
        Ok(scan_meta(&self.layout)?
            .into_iter()
            .map(|row| row.id)
            .collect())
    }

    fn meta(&self, id: &str) -> V3Result<Option<SessionMeta>> {
        if let Some(writer) = self.existing_writer(id) {
            return Ok(Some(writer.lock().meta_snapshot()));
        }
        read_meta(&self.layout, id)
    }

    fn write_meta(&self, meta: &SessionMeta) -> V3Result<()> {
        if let Some(writer) = self.existing_writer(&meta.id) {
            let mut state = writer.lock();
            state.meta = meta.clone();
            state.derived_dirty = true;
            
            
            
            
            return state.publish_derived(true);
        }
        write_meta_atomic(&self.layout, meta)
    }

    fn revision(&self, id: &str) -> V3Result<u32> {
        if let Some(writer) = self.existing_writer(id) {
            return Ok(writer.lock().meta.rev);
        }
        
        
        if let Some(row) = read_meta(&self.layout, id)? {
            return Ok(row.rev);
        }
        let Some(log) = LineLog::open_existing(self.layout.log_dir(id)?)? else {
            return Ok(0);
        };
        Ok(u32::try_from(log.read_all()?.len()).unwrap_or(u32::MAX))
    }

    fn append(&self, id: &str, frames: &[Frame]) -> V3Result<()> {
        if frames.is_empty() {
            return Ok(());
        }
        self.append_frames(id, frames).map(|_| ())
    }

    fn frames(&self, id: &str) -> V3Result<Vec<Frame>> {
        let mut frames = self.stored_frames(id)?;
        for frame in &mut frames {
            self.restore_frame(frame)?;
        }
        Ok(frames)
    }

    fn put_blob(&self, bytes: &[u8]) -> V3Result<BlobId> {
        self.blobs.put(bytes)
    }

    fn blob(&self, id: &BlobId) -> V3Result<Arc<[u8]>> {
        self.blobs.get(id)
    }

    fn remove_session(&self, id: &str) -> V3Result<()> {
        
        
        
        if let Some(writer) = self.existing_writer(id) {
            {
                let _state = writer.lock();
            }
            self.writers.lock().remove(id);
        }
        let directory = self.layout.session_dir(id)?;
        match fs::remove_dir_all(&directory) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
        
        
        self.failures.forget(id);
        
        
        
        
        Ok(())
    }
}


fn receipt_frame(receipt: &CommandReceipt) -> V3Result<Frame> {
    let wire = HistoryReceipt {
        key: receipt.key.clone(),
        identity: receipt.identity.clone(),
        result: receipt.result.clone(),
    };
    Ok(Frame::new(KIND_RECEIPT, serde_json::to_value(&wire)?))
}



pub fn externalise(blobs: &BlobStore, value: &mut Value) -> V3Result<()> {
    let large = match value {
        Value::String(text) if text.len() >= BLOB_THRESHOLD => Some(blobs.put(text.as_bytes())?),
        _ => None,
    };
    if let Some(id) = large {
        *value = blob_ref(&id);
        return Ok(());
    }
    match value {
        Value::Array(items) => {
            for item in items.iter_mut() {
                externalise(blobs, item)?;
            }
        }
        Value::Object(map) => {
            for child in map.values_mut() {
                externalise(blobs, child)?;
            }
        }
        _ => {}
    }
    Ok(())
}







pub trait PayloadResolver {
    fn resolve(&self, id: &BlobId) -> V3Result<Arc<[u8]>>;
}

impl PayloadResolver for BlobStore {
    fn resolve(&self, id: &BlobId) -> V3Result<Arc<[u8]>> {
        self.get(id)
    }
}

pub fn restore(resolver: &dyn PayloadResolver, value: &mut Value) -> V3Result<()> {
    let marker = marker_id(value).map(str::to_owned);
    if let Some(raw) = marker {
        let id = BlobId::parse(&raw)?;
        let bytes = resolver.resolve(&id)?;
        let text = std::str::from_utf8(&bytes)
            .map_err(|error| V3Error::Corrupt(format!("blob {id} is not utf-8: {error}")))?;
        *value = Value::String(text.to_owned());
        return Ok(());
    }
    match value {
        Value::Array(items) => {
            for item in items.iter_mut() {
                restore(resolver, item)?;
            }
        }
        Value::Object(map) => {
            for child in map.values_mut() {
                restore(resolver, child)?;
            }
        }
        _ => {}
    }
    Ok(())
}



fn marker_id(value: &Value) -> Option<&str> {
    if let Some(raw) = is_blob_ref(value) {
        return Some(raw);
    }
    let object = value.as_object()?;
    if object.len() != 2 || !object.contains_key("n") {
        return None;
    }
    object.get("$blob").and_then(Value::as_str)
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs() as i64)
        .unwrap_or_default()
}




#[cfg(test)]
mod faults {
    use std::cell::Cell;

    use super::{V3Error, V3Result};

    
    pub(super) const NONE: u8 = 0;
    
    pub(super) const META_WRITE: u8 = 2;
    
    pub(super) const LIST_ROW_WRITE: u8 = 3;

    thread_local! {
        static PHASE: Cell<u8> = const { Cell::new(NONE) };
    }

    pub(super) fn arm(phase: u8) {
        PHASE.with(|slot| slot.set(phase));
    }

    
    pub(super) fn take(phase: u8) -> V3Result<()> {
        let armed = PHASE.with(|slot| {
            if slot.get() == phase {
                slot.set(NONE);
                true
            } else {
                false
            }
        });
        if armed {
            return Err(V3Error::Io(std::io::Error::other(
                "injected post-commit failure",
            )));
        }
        Ok(())
    }
}






#[cfg(test)]
pub(crate) mod frame_reads {
    use std::cell::Cell;

    thread_local! {
        static READS: Cell<usize> = const { Cell::new(0) };
    }

    pub(crate) fn note() {
        READS.with(|count| count.set(count.get() + 1));
    }

    
    pub(crate) fn take() -> usize {
        READS.with(|count| count.replace(0))
    }
}





#[cfg(test)]
pub(crate) mod test_support {
    use std::path::Path;
    use std::sync::Arc;

    use crate::storage::jsonl::lock::StoreLock;

    use super::{V3Layout, V3Store};

    
    
    
    
    pub(crate) fn test_store(root: &Path) -> Arc<V3Store> {
        let layout = V3Layout::new(root);
        let lock = StoreLock::acquire(&layout.store_root()).expect("store lock");
        Arc::new(V3Store::new(layout, Arc::new(lock)))
    }

    
    
    
    
    
    pub(crate) fn fail_next_list_row_write() {
        super::faults::arm(super::faults::LIST_ROW_WRITE);
    }
}

#[cfg(test)]
mod tests {
    use super::test_support::test_store;
    use super::*;
    use serde_json::json;
    use tempfile::TempDir;

    const LARGE: usize = 3 * 1024;
    const SMALL: usize = 1024;

    fn store() -> (TempDir, Arc<V3Store>) {
        let root = TempDir::new().expect("temp root");
        let store = test_store(&root.path().join("v3"));
        (root, store)
    }

    
    
    fn content_text(sequence: usize) -> String {
        let size = if sequence % 10 == 0 { LARGE } else { SMALL };
        let mut text = format!("{sequence}:");
        text.push_str(&"x".repeat(size - text.len()));
        text
    }

    fn payload(sequence: u32) -> Value {
        json!({
            "role": if sequence % 2 == 0 { "user" } else { "assistant" },
            "sequence": sequence,
            "content": content_text(sequence as usize),
        })
    }

    fn message(sequence: u32) -> Frame {
        Frame::object(
            &format!("digest-{sequence}"),
            Vec::new(),
            json!({ "kind": "runtime.message", "value": payload(sequence) }),
        )
    }

    fn blob_files(store: &V3Store) -> Vec<String> {
        let shards = fs::read_dir(store.layout().blobs()).expect("blobs root");
        let mut names = Vec::new();
        for shard in shards {
            let shard = shard.expect("shard").path();
            if !shard.is_dir() {
                continue;
            }
            for blob in fs::read_dir(&shard).expect("shard") {
                names.push(
                    blob.expect("blob")
                        .file_name()
                        .to_string_lossy()
                        .into_owned(),
                );
            }
        }
        names.sort();
        names
    }

    #[test]
    fn large_payloads_become_blobs_and_small_ones_stay_inline() {
        let (_root, store) = store();
        let id = "ars_v3_payloads";
        let frames: Vec<Frame> = (0..100).map(message).collect();
        store.append(id, &frames).expect("append");

        
        assert_eq!(blob_files(&store).len(), 10);

        let stored = store.stored_frames(id).expect("stored frames");
        assert_eq!(stored.len(), 100);
        for (sequence, frame) in stored.iter().enumerate() {
            let content = &frame.value["value"]["content"];
            if sequence % 10 == 0 {
                let marker = super::marker_id(content).expect("a large payload is a marker");
                assert_eq!(
                    marker,
                    BlobId::of(content_text(sequence).as_bytes()).as_str()
                );
                assert!(store.blobs().contains(&BlobId::parse(marker).expect("id")));
            } else {
                
                
                assert_eq!(content.as_str(), Some(content_text(sequence).as_str()));
            }
        }

        
        let replayed = store.frames(id).expect("replay");
        assert_eq!(replayed.len(), 100);
        for (sequence, frame) in replayed.iter().enumerate() {
            assert_eq!(frame.value, message(sequence as u32).value);
        }
        assert_eq!(store.revision(id).expect("revision"), 100);
    }

    #[test]
    fn replay_reports_a_missing_blob_instead_of_an_empty_payload() {
        let (_root, store) = store();
        let id = "ars_v3_missing_blob";
        store
            .append(id, &[message(0), message(1), message(2)])
            .expect("append");
        let missing = BlobId::of(content_text(0).as_bytes());
        assert!(store.blobs().contains(&missing));
        fs::remove_file(store.layout().blob_path(&missing)).expect("remove blob");
        match store.frames(id) {
            Err(V3Error::BlobMissing(reported)) => assert_eq!(reported, missing),
            other => panic!("expected BlobMissing, got {other:?}"),
        }
        
        assert_eq!(store.stored_frames(id).expect("stored").len(), 3);
    }

    #[test]
    fn blobs_are_shared_across_sessions() {
        let (_root, store) = store();
        store.append("ars_v3_one", &[message(0)]).expect("first");
        store.append("ars_v3_two", &[message(0)]).expect("second");
        assert_eq!(blob_files(&store).len(), 1, "same content, one payload");
        assert_eq!(
            store.frames("ars_v3_one").expect("one"),
            store.frames("ars_v3_two").expect("two")
        );
    }

    #[test]
    fn revisions_accumulate_across_appends() {
        let (_root, store) = store();
        let id = "ars_v3_revisions";
        assert_eq!(store.revision(id).expect("empty revision"), 0);
        store.append(id, &[message(1), message(2)]).expect("first");
        assert_eq!(store.revision(id).expect("after first"), 2);
        store.append(id, &[message(3)]).expect("second");
        assert_eq!(store.revision(id).expect("after second"), 3);
        let stored = store.stored_frames(id).expect("frames");
        assert_eq!(stored.len(), 3);
        assert_eq!(stored[2].value, message(3).value);
    }

    #[test]
    fn session_rows_are_listed_and_metadata_round_trips() {
        let (_root, store) = store();
        for id in ["ars_v3_b", "ars_v3_a"] {
            store.append(id, &[message(1)]).expect("append");
        }
        assert_eq!(
            store.session_ids().expect("ids"),
            vec!["ars_v3_a", "ars_v3_b"]
        );
        let mut row = store.meta("ars_v3_a").expect("meta").expect("row");
        assert_eq!(row.rev, 1);
        assert_eq!(row.root, Some(Root::V3));
        row.title = Some("renamed".to_owned());
        store.write_meta(&row).expect("write meta");
        assert_eq!(
            store
                .meta("ars_v3_a")
                .expect("meta")
                .expect("row")
                .title
                .as_deref(),
            Some("renamed")
        );
        assert_eq!(store.meta("ars_v3_absent").expect("absent"), None);
        assert_eq!(
            store.frames("ars_v3_absent").expect("absent replay"),
            Vec::new()
        );
    }

    #[test]
    fn remove_session_drops_only_its_own_directory() {
        let (_root, store) = store();
        let (kept, removed) = ("ars_v3_kept", "ars_v3_removed");
        store.append(kept, &[message(0)]).expect("kept");
        store.append(removed, &[message(1)]).expect("removed");
        let kept_blobs = blob_files(&store).len();
        store.remove_session(removed).expect("remove");
        assert_eq!(store.session_ids().expect("ids"), vec![kept]);
        assert!(!store.layout().session_dir(removed).expect("dir").exists());
        assert!(store.layout().session_dir(kept).expect("dir").exists());
        
        assert_eq!(blob_files(&store).len(), kept_blobs);
        assert_eq!(store.frames(kept).expect("kept replay").len(), 1);
        
        store.remove_session(removed).expect("remove twice");
        assert!(store.remove_session("../escape").is_err());
    }

    #[test]
    fn a_folded_object_frame_reads_back_as_an_object() {
        let (_root, store) = store();
        let id = "ars_v3_folded";
        let object = json!({
            "kind": "runtime.message",
            "value": { "id": "m1", "content": "z".repeat(LARGE) }
        });
        let bytes = serde_json::to_vec(&object).expect("payload bytes");
        let blob = store.put_blob(&bytes).expect("blob");
        store
            .append(
                id,
                &[Frame::object("sha256:folded", Vec::new(), blob_ref(&blob))],
            )
            .expect("append");
        let frames = store.frames(id).expect("frames");
        assert_eq!(frames[0].value, object);
    }

    #[test]
    fn a_sharded_payload_is_restored_on_replay() {
        let (_root, store) = store();
        let text = "sharded ".repeat(LARGE / 8);
        let id = store.put_blob(text.as_bytes()).expect("payload");
        let frame = Frame::object(
            "obj-1",
            Vec::new(),
            json!({ "content": { "$blob": id.as_str(), "n": text.len() } }),
        );
        store.append("ars_v3_shard", &[frame]).expect("append");
        let frames = store.frames("ars_v3_shard").expect("replay");
        assert_eq!(frames[0].value["content"], Value::String(text));
    }

    #[test]
    fn a_marker_with_a_length_hint_is_restored_too() {
        let (_root, store) = store();
        let text = "y".repeat(LARGE);
        let id = store.put_blob(text.as_bytes()).expect("blob");
        
        store.seal_payloads().expect("publish");
        let mut value = json!({ "$blob": id.as_str(), "n": text.len() });
        restore(&*store, &mut value).expect("restore");
        assert_eq!(value, Value::String(text.clone()));
    }

    #[test]
    fn a_command_commits_its_reply_with_its_frames() {
        let (_root, store) = store();
        let id = "session-command";
        let receipt = CommandReceipt {
            key: crate::storage::command::receipt_key(id, "req-1"),
            identity: "identity-1".to_owned(),
            result: b"{\"revision\":7}".to_vec(),
        };
        let frame = Frame::object(
            "sha256:m1",
            Vec::new(),
            json!({ "kind": "runtime.message", "value": { "id": "m1", "sessionId": id } }),
        );
        store
            .append_command(id, &[frame], &receipt)
            .expect("append command");

        
        assert_eq!(
            store.receipt(id, &receipt.key).expect("receipt"),
            Some(receipt.clone())
        );
        assert!(store.receipt(id, "other\0key").expect("receipt").is_none());

        
        
        let meta = store.meta(id).expect("meta").expect("row");
        let index = crate::storage::v3::project::index(&store.frames(id).expect("frames"), &meta)
            .expect("replay");
        let replayed = index.receipts.get(&receipt.key).expect("replayed receipt");
        assert_eq!(replayed.identity, receipt.identity);
        assert_eq!(replayed.result, receipt.result);
    }

    #[test]
    fn one_store_serializes_concurrent_appends_to_one_session() {
        let (_root, store) = store();
        let session = "shared-writer";
        
        
        
        std::thread::scope(|scope| {
            for base in [0u32, 40] {
                let store = Arc::clone(&store);
                scope.spawn(move || {
                    for sequence in base..base + 40 {
                        store
                            .append(session, &[message(sequence)])
                            .expect("concurrent append");
                    }
                });
            }
        });

        
        let frames = store.frames(session).expect("replay");
        assert_eq!(frames.len(), 80);
        let mut sequences: Vec<u64> = frames
            .iter()
            .map(|frame| frame.value["value"]["sequence"].as_u64().expect("sequence"))
            .collect();
        sequences.sort_unstable();
        assert_eq!(sequences, (0..80).collect::<Vec<u64>>());
        assert_eq!(store.revision(session).expect("revision"), 80);
        assert!(store.take_stale().is_empty());
    }

    #[test]
    fn a_failed_row_write_marks_the_session_stale_and_the_append_still_commits() {
        let (_root, store) = store();
        let id = "ars_v3_stale_row";
        store.append(id, &[message(0)]).expect("first append");

        faults::arm(faults::META_WRITE);
        store
            .append(id, &[message(1)])
            .expect("the frames are committed even when the row is not");
        assert_eq!(store.take_stale(), vec![id.to_owned()]);
        assert_eq!(store.frames(id).expect("replay").len(), 2);
        assert_eq!(store.revision(id).expect("revision"), 2);
    }

    #[test]
    fn a_torn_tail_is_cut_when_the_session_is_opened() {
        let (_root, store) = store();
        let id = "ars_v3_torn";
        store.append(id, &[message(0)]).expect("first append");
        let path = store
            .layout()
            .log_dir(id)
            .expect("log dir")
            .join(super::super::line_log::LOG_FILE);
        let mut file = fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .expect("open log");
        std::io::Write::write_all(&mut file, b"{\"v\":3,\"t\":\"runtime.mes").expect("tear");
        drop(file);

        
        store.append(id, &[message(1)]).expect("append after tear");
        let frames = store.frames(id).expect("replay");
        assert_eq!(frames.len(), 2);
        assert_eq!(frames[1].value, message(1).value);
    }

    
    
    
    
    #[test]
    fn a_history_only_session_keeps_its_no_row_verdict_across_appends() {
        let (_root, store) = store();
        let id = "asset:asset_kept";
        append_aux(&store, id, "asset_1", 1);

        let layout = store.layout();
        let mut meta = read_meta(layout, id).expect("meta read").expect("meta");
        meta.extra.insert(
            crate::storage::v3::import::NO_ROW_REV.to_owned(),
            Value::from(meta.rev),
        );
        write_meta_atomic(layout, &meta).expect("write meta");

        
        append_aux(&store, id, "asset_2", 2);
        let meta = read_meta(layout, id).expect("meta read").expect("meta");
        assert!(
            meta.projects_no_row(),
            "the verdict follows the revision: {meta:?}"
        );

        
        use crate::storage::jsonl::record::Record;
        let frame = crate::storage::v3::runtime_store::runtime_frame(&Record::Delta {
            c: 1,
            changes: Vec::new(),
        })
        .expect("runtime frame");
        store.append(id, &[frame]).expect("runtime append");
        let meta = read_meta(layout, id).expect("meta read").expect("meta");
        assert!(
            !meta
                .extra
                .contains_key(crate::storage::v3::import::NO_ROW_REV),
            "a runtime frame removes the verdict: {meta:?}"
        );
    }

    
    
    
    #[test]
    fn an_explicit_meta_write_reaches_the_file_with_a_warm_writer() {
        let (_root, store) = store();
        let id = "asset:asset_meta_write";
        append_aux(&store, id, "asset_1", 1);
        let layout = store.layout();
        let mut meta = store.meta(id).expect("meta").expect("meta");
        let rev = meta.rev;
        meta.extra.insert(
            crate::storage::v3::import::NO_ROW_REV.to_owned(),
            Value::from(rev),
        );
        store.write_meta(&meta).expect("write meta");
        
        let on_disk = read_meta(layout, id).expect("meta read").expect("meta");
        assert!(
            on_disk.projects_no_row(),
            "the verdict must be on disk: {on_disk:?}"
        );
    }

    
    fn seeded(log: &LineLog, meta: &SessionMeta) -> (u64, u64) {
        let (frames, commits, _) = seed_counters(log, meta).expect("seed");
        (frames, commits)
    }

    
    
    fn published(id: &str, store: &Arc<V3Store>) -> (SessionMeta, LineLog) {
        store
            .write_meta(&store.meta(id).expect("meta").expect("present"))
            .expect("publish");
        let meta = read_meta(store.layout(), id)
            .expect("meta read")
            .expect("meta file");
        let log = LineLog::open_existing(store.layout().log_dir(id).expect("log dir"))
            .expect("open log")
            .expect("log");
        (meta, log)
    }

    #[test]
    fn an_open_counts_only_the_frames_after_the_published_extent() {
        let (_root, store) = store();
        let id = "ars_seeded";
        for sequence in 0..4 {
            store
                .append_frames(id, &[message(sequence)])
                .expect("append");
        }
        let (meta, log) = published(id, &store);
        let covered = meta.covered.expect("published extent");
        assert_eq!(covered, log.covered().expect("covered"));
        assert_eq!((meta.rev, meta.commits), (4, Some(0)));
        
        assert_eq!(meta.rev_at_covered, Some(4));
        
        assert_eq!(seeded(&log, &meta), (4, 0));

        
        for sequence in 4..6 {
            store
                .append_frames(id, &[message(sequence)])
                .expect("append");
        }
        let grown = log.covered().expect("covered");
        assert!(grown > covered, "the log must have grown");
        assert_eq!(seeded(&log, &meta), (6, 0));
    }

    
    
    #[test]
    fn a_caller_holding_the_record_gets_the_same_extent() {
        let (_root, store) = store();
        let id = "ars_known";
        store
            .append_frames(id, &[message(0), message(1)])
            .expect("append");
        let (meta, log) = published(id, &store);
        let covered = log.covered().expect("covered");
        assert_eq!(store.log_covered(id).expect("cold read"), covered);
        assert_eq!(
            store.log_covered_known(id, Some(&meta)).expect("known"),
            covered
        );
        
        let mut legacy = meta.clone();
        legacy.covered = None;
        assert_eq!(
            store.log_covered_known(id, Some(&legacy)).expect("legacy"),
            covered
        );
        
        let mut ahead = meta.clone();
        ahead.covered = Some(covered + 4_096);
        assert_eq!(
            store.log_covered_known(id, Some(&ahead)).expect("ahead"),
            covered
        );
    }

    
    
    
    #[test]
    fn a_cold_open_publishes_the_extent_and_its_canary() {
        let (directory, store) = store();
        let id = "ars_cold_open";
        store
            .append_frames(id, &[message(0), message(1)])
            .expect("append");
        
        drop(store);
        let store = test_store(&directory.path().join("v3"));

        
        let frames = store.stored_frames(id).expect("cold read");
        assert_eq!(frames.len(), 2);
        let meta = store.meta(id).expect("meta").expect("record");
        assert_eq!(
            meta.rev_at_covered,
            Some(u64::from(meta.rev)),
            "the open must stamp the canary on the record it publishes"
        );
        
        store.write_meta(&meta).expect("publish");
        let on_disk = read_meta(store.layout(), id)
            .expect("read")
            .expect("record");
        assert_eq!(on_disk.covered, meta.covered);
        assert_eq!(on_disk.commits, meta.commits);
        assert_eq!(on_disk.rev_at_covered, Some(u64::from(on_disk.rev)));
    }

    #[test]
    fn a_meta_without_an_extent_recounts_the_whole_log() {
        let (_root, store) = store();
        let id = "ars_legacy_meta";
        for sequence in 0..3 {
            store
                .append_frames(id, &[message(sequence)])
                .expect("append");
        }
        let (meta, log) = published(id, &store);
        
        
        let mut legacy = meta.clone();
        legacy.covered = None;
        legacy.commits = None;
        legacy.rev = 0;
        assert_eq!(seeded(&log, &legacy), (3, 0));
    }

    
    
    
    #[test]
    fn a_revision_that_moved_away_from_its_extent_is_recounted() {
        let (_root, store) = store();
        let id = "ars_downgraded";
        for sequence in 0..3 {
            store
                .append_frames(id, &[message(sequence)])
                .expect("append");
        }
        let (meta, log) = published(id, &store);
        let mut downgraded = meta.clone();
        downgraded.rev += 2;
        assert_eq!(seeded(&log, &downgraded), (3, 0));
    }

    #[test]
    fn an_extent_past_the_log_recounts_instead_of_trusting_it() {
        let (_root, store) = store();
        let id = "ars_truncated_behind_meta";
        for sequence in 0..3 {
            store
                .append_frames(id, &[message(sequence)])
                .expect("append");
        }
        let (meta, log) = published(id, &store);
        let covered = log.covered().expect("covered");
        
        
        let mut repaired = meta.clone();
        repaired.covered = Some(covered + 4_096);
        repaired.rev = 99;
        repaired.commits = Some(7);
        assert_eq!(seeded(&log, &repaired), (3, 0));
    }

    #[test]
    fn the_commit_counter_is_published_with_the_extent() {
        let (_root, store) = store();
        let id = "ars_committed";
        store.append_frames(id, &[message(0)]).expect("append");
        store
            .append_frames(id, &[Frame::new(COMMIT_FRAME_TAG, json!({ "c": 1 }))])
            .expect("commit");
        let (meta, log) = published(id, &store);
        assert_eq!(meta.rev, 2);
        assert_eq!(meta.commits, Some(1));
        
        assert_eq!(seeded(&log, &meta), (2, 1));
    }

    fn append_aux(store: &Arc<V3Store>, id: &str, key: &str, value: i64) {
        let mut blobs = Vec::new();
        let frame = crate::storage::v3::compat::aux_frame(
            &crate::storage::jsonl::history::AuxRecord::Set(
                format!("asset\0{key}"),
                Some(json!(value)),
            ),
            &mut blobs,
        )
        .expect("aux frame");
        store.append(id, &[frame]).expect("append aux");
    }
}
