









































use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

use serde_json::Value;

use crate::storage::jsonl::{
    delta,
    error::JsonlError,
    portable_io::sync_directory,
    record::{ListRecord, Record},
    session,
};
use crate::storage::session_store_contract::{
    SessionLog, SessionStore, StoreEngine, StoreError, StoreResult, header_from_row,
};

use super::layout::{self, V3Layout};
use super::line_log::LOG_FILE;
use super::session::V3Store;
use super::{Frame, SessionMeta, V3Error, V3StoreApi};


pub(crate) const RECORD_FRAME_PREFIX: &str = "rec.";





impl From<V3Error> for StoreError {
    fn from(error: V3Error) -> Self {
        match error {
            V3Error::Io(error) => Self::Io(error),
            other => Self::Corrupt(other.to_string()),
        }
    }
}





pub struct V3SessionStore {
    
    
    stand_in: PathBuf,
    layout: V3Layout,
    store: Arc<V3Store>,
}

impl V3SessionStore {
    
    
    
    
    
    pub fn new(store: Arc<V3Store>) -> Self {
        let layout = store.layout().clone();
        let stand_in = layout.stand_in();
        Self {
            store,
            stand_in,
            layout,
        }
    }

    pub fn layout(&self) -> &V3Layout {
        &self.layout
    }

    pub fn store(&self) -> &Arc<V3Store> {
        &self.store
    }

    
    
    pub fn fenced(&self, id: &str) -> bool {
        self.store.fence_path(id).is_ok_and(|path| path.is_file())
    }

    fn log(&self, id: &str) -> V3SessionLog {
        V3SessionLog {
            store: Arc::clone(&self.store),
            id: id.to_owned(),
            observed: Mutex::new(Observed::default()),
        }
    }

    
    
    fn projected_header(&self, id: &str) -> StoreResult<Value> {
        let records = records_of(&record_frames(&self.store, id)?)?;
        let row = session::list_row_from_records(&self.stand_in, id, &records)?;
        Ok(header_from_row(row.h))
    }
}

impl SessionStore for V3SessionStore {
    fn root(&self) -> &Path {
        self.layout.root()
    }

    fn engine(&self) -> StoreEngine {
        StoreEngine::V3
    }

    fn session_ids(&self) -> StoreResult<Vec<String>> {
        Ok(self
            .store
            .session_ids()?
            .into_iter()
            .filter(|id| !self.fenced(id))
            .collect())
    }

    fn rows(&self) -> StoreResult<Vec<ListRecord>> {
        let mut rows = Vec::new();
        for id in self.session_ids()? {
            let records = records_of(&record_frames(&self.store, &id)?)?;
            let row = session::list_row_from_records(&self.stand_in, &id, &records)?;
            
            
            if row.h.is_object() {
                rows.push(row);
            }
        }
        Ok(rows)
    }

    fn update_row(&self, row: ListRecord) -> StoreResult<()> {
        layout::validate_session_id(&row.s)?;
        if row.del {
            
            return self.remove(&row.s);
        }
        if !row.h.is_object() {
            return Err(StoreError::Unsupported(format!(
                "row {} has no object header; the v3 engine derives rows from the \
                 committed session header",
                row.s
            )));
        }
        
        
        let before = self.projected_header(&row.s)?;
        let after = header_from_row(row.h);
        let changes = delta::between(
            &self.stand_in,
            &serde_json::json!({ "projection": { "session": before } }),
            &serde_json::json!({ "projection": { "session": after } }),
        )?;
        if changes.is_empty() {
            return Ok(());
        }
        
        let log = self.open(&row.s)?;
        log.append(&[Record::Delta { c: 0, changes }])?;
        Ok(())
    }

    fn exists(&self, id: &str) -> bool {
        if self.fenced(id) {
            return false;
        }
        
        
        let has_log = self
            .layout
            .log_dir(id)
            .map(|dir| dir.join(LOG_FILE).is_file())
            .unwrap_or(false);
        let has_meta = self
            .layout
            .meta_path(id)
            .map(|path| path.is_file())
            .unwrap_or(false);
        has_log || has_meta
    }

    fn open(&self, id: &str) -> StoreResult<Arc<dyn SessionLog>> {
        if self.fenced(id) {
            return Err(StoreError::Io(io::Error::new(
                io::ErrorKind::NotFound,
                format!("session {id} was deleted and cannot be reopened"),
            )));
        }
        
        
        
        if self.store.meta(id)?.is_none() {
            self.store.write_meta(&SessionMeta::new(id))?;
        }
        let log: Arc<dyn SessionLog> = Arc::new(self.log(id));
        Ok(log)
    }

    fn remove(&self, id: &str) -> StoreResult<()> {
        
        
        
        let fence = self.store.fence_path(id)?;
        if let Some(parent) = fence.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .open(&fence)?;
        if let Some(parent) = fence.parent() {
            sync_directory(parent)?;
        }
        self.store.remove_session(id)?;
        
        
        self.store.note_removed(id);
        Ok(())
    }

    
    
    
    
    
    
    fn flush(&self) -> StoreResult<()> {
        Ok(())
    }
}




pub struct V3SessionLog {
    store: Arc<V3Store>,
    id: String,
    
    
    
    
    
    
    observed: Mutex<Observed>,
}


#[derive(Default)]
struct Observed {
    frames: Vec<Frame>,
    
    commits: u64,
}

impl V3SessionLog {
    fn lock(&self) -> MutexGuard<'_, Observed> {
        self.observed
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn fenced(&self) -> bool {
        self.store.fence_path(&self.id).is_ok_and(|path| path.is_file())
    }

    
    
    fn replay_start(&self) -> StoreResult<(u64, u64, u64)> {
        Ok((0, 0, 0))
    }

    
    
    
    
    fn for_each_record(
        &self,
        offset: u64,
        mut f: impl FnMut(Record),
    ) -> StoreResult<()> {
        let store = Arc::clone(&self.store);
        self.store
            .for_each_frame_from(&self.id, offset, |_, mut frame| {
                if !frame.t.starts_with(RECORD_FRAME_PREFIX) {
                    return Ok(());
                }
                
                
                store.restore_value(&mut frame.value)?;
                let record: Record = serde_json::from_value(frame.value).map_err(|error| {
                    V3Error::Corrupt(format!("frame {} is not a session record: {error}", frame.t))
                })?;
                f(record);
                Ok(())
            })
            .map_err(StoreError::from)?;
        Ok(())
    }
}

impl SessionLog for V3SessionLog {
    fn id(&self) -> &str {
        &self.id
    }

    
    
    
    
    fn revision(&self) -> StoreResult<u64> {
        if self.fenced() {
            return Ok(self.lock().commits);
        }
        let (offset, _, mut commits) = self.replay_start()?;
        self.for_each_record(offset, |record| {
            if matches!(record, Record::Commit { .. }) {
                commits += 1;
            }
        })?;
        Ok(commits)
    }

    fn append(&self, batch: &[Record]) -> StoreResult<u64> {
        if batch.is_empty() {
            return Err(StoreError::InvalidBatch(
                "append needs at least one record".into(),
            ));
        }
        
        
        
        
        let mut observed = self.lock();
        if self.fenced() {
            return Err(StoreError::Io(io::Error::new(
                io::ErrorKind::NotFound,
                format!(
                    "session {} was deleted; the fence rejects the write",
                    self.id
                ),
            )));
        }
        
        
        
        let (offset, mut records, mut commits) = self.replay_start()?;
        self.for_each_record(offset, |record| {
            records += 1;
            if matches!(record, Record::Commit { .. }) {
                commits += 1;
            }
        })?;
        let commit = commits + 1;
        
        
        let frames_after = records
            .checked_add(batch.len() as u64 + 1)
            .ok_or_else(|| StoreError::Corrupt("append batch exceeds a frame counter".into()))?;
        let mut frames = Vec::with_capacity(batch.len() + 1);
        for record in batch {
            match record {
                Record::Commit { .. } => {
                    return Err(StoreError::InvalidBatch(
                        "the commit frame is the store's batch boundary".into(),
                    ));
                }
                
                
                
                Record::Delta { changes, .. } => frames.push(runtime_frame(&Record::Delta {
                    c: commit,
                    changes: changes.clone(),
                })?),
                other => frames.push(runtime_frame(other)?),
            }
        }
        frames.push(runtime_frame(&Record::Commit {
            c: commit,
            n: frames_after,
        })?);
        self.store.append(&self.id, &frames)?;
        observed.frames.extend(frames);
        observed.commits = commit;
        Ok(commit)
    }

    fn replay(&self) -> StoreResult<Vec<Record>> {
        if self.fenced() {
            let observed = self.lock();
            return records_of(&observed.frames);
        }
        let mut records = Vec::new();
        self.for_each_record(0, |record| records.push(record))?;
        Ok(records)
    }

    fn read_from(&self, rev: u64, limit: usize) -> StoreResult<Vec<Record>> {
        
        
        
        let fenced = self.fenced();
        
        
        
        let (offset, start) = if fenced {
            (0, 0)
        } else {
            let (offset, start, _) = self.replay_start()?;
            if rev < start { (0, 0) } else { (offset, start) }
        };
        let mut page = Vec::new();
        let mut index = start;
        let mut take = |record: Record| {
            if page.len() < limit && index >= rev {
                page.push(record);
            }
            index += 1;
        };
        if fenced {
            let observed = self.lock();
            for record in records_of(&observed.frames)? {
                take(record);
            }
            return Ok(page);
        }
        self.for_each_record(offset, &mut take)?;
        Ok(page)
    }

    
    
    fn flush(&self) -> StoreResult<()> {
        Ok(())
    }
}














fn record_frames(store: &V3Store, id: &str) -> StoreResult<Vec<Frame>> {
    let mut frames: Vec<Frame> = store
        .stored_frames(id)?
        .into_iter()
        .filter(|frame| frame.t.starts_with(RECORD_FRAME_PREFIX))
        .collect();
    for frame in &mut frames {
        store.restore_value(&mut frame.value)?;
    }
    Ok(frames)
}


pub(crate) fn records_of(frames: &[Frame]) -> StoreResult<Vec<Record>> {
    frames.iter().map(record_of).collect()
}







pub(crate) fn runtime_frame_from_line(line: &[u8]) -> StoreResult<Frame> {
    let record: Record = serde_json::from_slice(line)
        .map_err(|error| StoreError::Corrupt(format!("not a session record line: {error}")))?;
    runtime_frame(&record)
}












pub(crate) fn runtime_frame(record: &Record) -> StoreResult<Frame> {
    if is_history_record(record) {
        return Err(StoreError::Unsupported(format!(
            "{record:?} is a history record; the history log stores it, not the runtime log"
        )));
    }
    let value = serde_json::to_value(record).map_err(JsonlError::from)?;
    let tag = value
        .get("t")
        .and_then(Value::as_str)
        .ok_or_else(|| {
            StoreError::Corrupt("a session record without its `t` tag has no frame kind".into())
        })?
        .to_owned();
    Ok(Frame::new(&format!("{RECORD_FRAME_PREFIX}{tag}"), value))
}


fn is_history_record(record: &Record) -> bool {
    matches!(
        record,
        Record::HistoryObject(_)
            | Record::HistoryHead(_)
            | Record::HistoryEntities(_)
            | Record::HistoryReceipt(_)
            | Record::HistoryAux(_)
            | Record::HistorySeal { .. }
    )
}

pub(super) fn record_of(frame: &Frame) -> StoreResult<Record> {
    serde_json::from_value(frame.value.clone()).map_err(|error| {
        StoreError::Corrupt(format!(
            "frame {} is not a session record: {error}",
            frame.t
        ))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::jsonl::delta::Change;
    use crate::storage::v3::session::test_support::test_store;
    use serde_json::json;
    use tempfile::TempDir;

    fn store() -> (TempDir, V3SessionStore) {
        let root = TempDir::new().expect("temp root");
        let store = V3SessionStore::new(test_store(&root.path().join("v3")));
        (root, store)
    }

    fn field(name: &str, value: Value) -> Record {
        Record::Delta {
            c: 0,
            changes: vec![Change::Set {
                path: vec!["projection".into(), "session".into(), name.into()],
                value,
            }],
        }
    }

    #[test]
    fn a_session_is_meta_json_plus_a_record_frame_log() {
        let (_root, store) = store();
        let log = store.open("s").expect("open");
        log.append(&[
            field("title", json!("t")),
            field("updatedAt", json!("2026-01-01")),
        ])
        .expect("append");

        
        let meta = store.layout().meta_path("s").expect("meta path");
        assert!(meta.is_file(), "open materialises meta.json");
        let stored = store.store().stored_frames("s").expect("stored frames");
        let kinds: Vec<&str> = stored.iter().map(|frame| frame.t.as_str()).collect();
        assert_eq!(kinds, vec!["rec.delta_v2", "rec.delta_v2", "rec.commit_v2"]);

        
        let replayed = log.replay().expect("replay");
        assert_eq!(replayed.len(), 3);
        assert!(matches!(replayed[0], Record::Delta { c: 1, .. }));
        assert!(matches!(replayed[2], Record::Commit { c: 1, n: 3 }));
        assert_eq!(store.rows().expect("rows")[0].u, "2026-01-01");
    }

    #[test]
    fn the_fence_outlives_the_deleted_session_directory() {
        let (_root, store) = store();
        let log = store.open("s").expect("open");
        log.append(&[field("title", json!("gone"))])
            .expect("append");

        store.remove("s").expect("remove");
        assert!(store.fenced("s"));
        assert!(!store.layout().session_dir("s").expect("dir").exists());
        assert!(store.open("s").is_err());
        
        assert_eq!(log.replay().expect("replay").len(), 2);
        assert!(log.append(&[field("title", json!("zombie"))]).is_err());
        assert_eq!(log.replay().expect("replay").len(), 2);
    }
}
