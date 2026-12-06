


























use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, Weak};

use serde_json::{Value, json};

use crate::storage::jsonl::{
    delta,
    error::{JsonlError, JsonlResult},
    layout,
    record::{LineWriter, ListRecord, Record},
    seglog,
    session::{self, Publisher, SessionActor, load},
};

pub type StoreResult<T> = Result<T, StoreError>;


#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    
    
    #[error(transparent)]
    Jsonl(#[from] JsonlError),
    
    
    #[error("storage i/o: {0}")]
    Io(#[from] std::io::Error),
    
    #[error("corrupt session log: {0}")]
    Corrupt(String),
    
    #[error("invalid append batch: {0}")]
    InvalidBatch(String),
    
    #[error("unsupported by this store engine: {0}")]
    Unsupported(String),
}


#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum StoreEngine {
    Jsonl,
    V3,
}






pub trait SessionLog: Send + Sync {
    fn id(&self) -> &str;

    
    fn revision(&self) -> StoreResult<u64>;

    
    
    
    
    fn append(&self, batch: &[Record]) -> StoreResult<u64>;

    
    fn replay(&self) -> StoreResult<Vec<Record>>;

    
    
    fn read_from(&self, rev: u64, limit: usize) -> StoreResult<Vec<Record>>;

    
    fn flush(&self) -> StoreResult<()>;

    
    
    fn replay_revision(&self) -> StoreResult<u64> {
        let records = self.replay()?;
        Ok(records
            .iter()
            .filter(|record| matches!(record, Record::Commit { .. }))
            .count() as u64)
    }
}


pub trait SessionStore: Send + Sync {
    fn root(&self) -> &Path;

    fn engine(&self) -> StoreEngine;

    
    fn session_ids(&self) -> StoreResult<Vec<String>>;

    
    fn rows(&self) -> StoreResult<Vec<ListRecord>>;

    
    
    fn update_row(&self, row: ListRecord) -> StoreResult<()>;

    
    fn exists(&self, id: &str) -> bool;

    fn open(&self, id: &str) -> StoreResult<Arc<dyn SessionLog>>;

    
    fn remove(&self, id: &str) -> StoreResult<()>;

    fn flush(&self) -> StoreResult<()>;
}





pub struct JsonlSessionStore {
    root: PathBuf,
    
    
    logs: Mutex<Vec<Weak<JsonlSessionLog>>>,
}


pub struct JsonlSessionLog {
    root: PathBuf,
    id: String,
    dir: PathBuf,
    inner: Mutex<JsonlWriter>,
}

struct JsonlWriter {
    
    
    publisher: Publisher,
    
    commit: u64,
    revision: u64,
}



const DERIVED_ROW_FIELDS: [&str; 2] = ["pendingPermissionCount", "runtimeRecoveryRequired"];

impl JsonlSessionStore {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self {
            root: root.into(),
            logs: Mutex::new(Vec::new()),
        }
    }

    
    fn open_log(&self, id: &str) -> StoreResult<JsonlSessionLog> {
        layout::validate_session_id(id)?;
        
        
        
        layout::ensure_not_deleted(&self.root, id)?;
        let loaded = load::load(&self.root, id)?;
        JsonlSessionLog::from_loaded(&self.root, id, loaded)
    }

    
    fn row(&self, id: &str) -> StoreResult<Option<ListRecord>> {
        let mut actor = SessionActor::from_loaded(load::load(&self.root, id)?, 0);
        actor.id = id.to_owned();
        let row = session::list_row(&actor);
        
        
        Ok(row.h.is_object().then_some(row))
    }

    fn registry(&self) -> MutexGuard<'_, Vec<Weak<JsonlSessionLog>>> {
        self.logs
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

impl JsonlSessionLog {
    fn from_loaded(root: &Path, id: &str, loaded: load::Loaded) -> StoreResult<Self> {
        let dir = layout::session_dir(root, id)?;
        let revision = committed_batches(&dir)?;
        Ok(Self {
            root: root.to_path_buf(),
            id: id.to_owned(),
            dir,
            inner: Mutex::new(JsonlWriter {
                publisher: loaded.files,
                commit: loaded.commit,
                revision,
            }),
        })
    }

    fn writer(&self) -> MutexGuard<'_, JsonlWriter> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

impl SessionLog for JsonlSessionLog {
    fn id(&self) -> &str {
        &self.id
    }

    
    
    
    
    
    
    
    
    
    fn revision(&self) -> StoreResult<u64> {
        Ok(self.writer().revision)
    }

    fn append(&self, batch: &[Record]) -> StoreResult<u64> {
        if batch.is_empty() {
            return Err(StoreError::InvalidBatch(
                "append needs at least one record".into(),
            ));
        }
        layout::ensure_not_deleted(&self.root, &self.id)?;
        let mut writer = self.writer();
        let commit = writer.commit + 1;
        let mut line = LineWriter::new();
        let mut slots: Vec<Vec<u8>> = Vec::with_capacity(batch.len());
        for record in batch {
            let encoded = match record {
                Record::Commit { .. } => {
                    return Err(StoreError::InvalidBatch(
                        "the commit frame is the store's batch boundary".into(),
                    ));
                }
                Record::Delta { changes, .. } => {
                    
                    
                    
                    let stamped = Record::Delta {
                        c: commit,
                        changes: changes.clone(),
                    };
                    line.line(&stamped).to_vec()
                }
                
                Record::CompactReceipt(_) | Record::Event(_) => line.line(record).to_vec(),
                other => {
                    return Err(StoreError::InvalidBatch(format!(
                        "{} is not a session-log record; load::replay_segment rejects it",
                        record_kind(other)
                    )));
                }
            };
            slots.push(encoded);
        }
        let frames = writer.publisher.extent.frames + slots.len() as u64 + 1;
        let close = session::encode_commit(commit, frames, &mut line)?;
        writer.publisher.commit(&slots, &close, frames)?;
        writer.commit = commit;
        writer.revision += 1;
        Ok(writer.revision)
    }

    fn replay(&self) -> StoreResult<Vec<Record>> {
        let frames = committed_frames(&self.dir)?;
        let mut records = Vec::with_capacity(frames.len());
        for (index, bytes) in frames.iter().enumerate() {
            records.push(decode_record(index, bytes)?);
        }
        Ok(records)
    }

    fn read_from(&self, rev: u64, limit: usize) -> StoreResult<Vec<Record>> {
        let records = self.replay()?;
        Ok(records
            .into_iter()
            .skip(usize::try_from(rev).unwrap_or(usize::MAX))
            .take(limit)
            .collect())
    }

    fn flush(&self) -> StoreResult<()> {
        self.writer().publisher.sync()?;
        Ok(())
    }
}

impl SessionStore for JsonlSessionStore {
    fn root(&self) -> &Path {
        &self.root
    }

    fn engine(&self) -> StoreEngine {
        StoreEngine::Jsonl
    }

    fn session_ids(&self) -> StoreResult<Vec<String>> {
        let shards = match std::fs::read_dir(self.root.join(layout::SESSIONS_DIR)) {
            Ok(shards) => shards,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(error.into()),
        };
        let mut ids = Vec::new();
        for shard in shards.filter_map(Result::ok) {
            if !shard.path().is_dir() {
                continue;
            }
            let entries = match std::fs::read_dir(shard.path()) {
                Ok(entries) => entries,
                
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                Err(error) => return Err(error.into()),
            };
            for entry in entries.filter_map(Result::ok) {
                if !entry.path().is_dir() {
                    continue;
                }
                let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
                    continue;
                };
                
                let id = layout::decode_session_component(&name);
                if layout::validate_session_id(&id).is_err() {
                    continue;
                }
                if layout::deletion_marker(&self.root, &id).exists() {
                    continue;
                }
                ids.push(id);
            }
        }
        ids.sort();
        Ok(ids)
    }

    fn rows(&self) -> StoreResult<Vec<ListRecord>> {
        let mut rows = Vec::new();
        for id in self.session_ids()? {
            if let Some(row) = self.row(&id)? {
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
                "row {} has no object header; the jsonl engine derives rows from the \
                 committed session header",
                row.s
            )));
        }
        let loaded = load::load(&self.root, &row.s)?;
        let before = json!({"projection": {"session": loaded.header}});
        let after = json!({"projection": {"session": header_from_row(row.h)}});
        let changes = delta::between(&self.root, &before, &after)?;
        if changes.is_empty() {
            return Ok(());
        }
        let log = JsonlSessionLog::from_loaded(&self.root, &row.s, loaded)?;
        
        log.append(&[Record::Delta { c: 0, changes }])?;
        log.flush()?;
        Ok(())
    }

    fn exists(&self, id: &str) -> bool {
        let Ok(dir) = layout::session_dir(&self.root, id) else {
            return false;
        };
        if layout::deletion_marker(&self.root, id).exists() {
            return false;
        }
        dir.is_dir()
    }

    fn open(&self, id: &str) -> StoreResult<Arc<dyn SessionLog>> {
        let log = Arc::new(self.open_log(id)?);
        let mut registry = self.registry();
        registry.retain(|known| known.strong_count() > 0);
        registry.push(Arc::downgrade(&log));
        drop(registry);
        let log: Arc<dyn SessionLog> = log;
        Ok(log)
    }

    fn remove(&self, id: &str) -> StoreResult<()> {
        layout::validate_session_id(id)?;
        let marker = layout::deletion_marker(&self.root, id);
        if let Some(parent) = marker.parent() {
            std::fs::create_dir_all(parent)?;
        }
        
        
        std::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .open(&marker)?;
        if let Some(parent) = marker.parent() {
            crate::storage::jsonl::portable_io::sync_directory(parent)?;
        }
        Ok(())
    }

    fn flush(&self) -> StoreResult<()> {
        let logs: Vec<Arc<JsonlSessionLog>> = {
            let mut registry = self.registry();
            registry.retain(|known| known.strong_count() > 0);
            registry.iter().filter_map(Weak::upgrade).collect()
        };
        for log in logs {
            log.flush()?;
        }
        Ok(())
    }
}


fn committed_frames(session_dir: &Path) -> JsonlResult<Vec<Vec<u8>>> {
    let events = session_dir.join(layout::EVENTS_DIR);
    let mut frames = Vec::new();
    for segment in load::segment_directories(&events)? {
        let dir = layout::segment_dir(&events, segment);
        for (_, bytes) in seglog::read_all(&load::log_path(&dir))? {
            frames.push(bytes);
        }
    }
    Ok(frames)
}


fn committed_batches(session_dir: &Path) -> StoreResult<u64> {
    let mut batches = 0;
    for (index, bytes) in committed_frames(session_dir)?.iter().enumerate() {
        if matches!(decode_record(index, bytes)?, Record::Commit { .. }) {
            batches += 1;
        }
    }
    Ok(batches)
}

fn decode_record(index: usize, bytes: &[u8]) -> StoreResult<Record> {
    serde_json::from_slice(bytes)
        .map_err(|error| StoreError::Corrupt(format!("committed record {index}: {error}")))
}







pub(crate) fn header_from_row(mut header: Value) -> Value {
    if let Some(fields) = header.as_object_mut() {
        for key in DERIVED_ROW_FIELDS {
            fields.remove(key);
        }
    }
    header
}

fn record_kind(record: &Record) -> &'static str {
    match record {
        Record::Delta { .. } => "delta_v2",
        Record::Commit { .. } => "commit_v2",
        Record::CompactReceipt(_) => "receipt_v2",
        Record::Event(_) => "event",
        Record::HistoryObject(_) => "history_object",
        Record::HistoryHead(_) => "history_head",
        Record::HistoryEntities(_) => "history_entities",
        Record::HistoryReceipt(_) => "history_receipt",
        Record::HistoryAux(_) => "history_aux",
        Record::HistorySeal { .. } => "history_seal",
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::sync::OnceLock;

    use super::*;
    use crate::storage::jsonl::delta::Change;
    use crate::storage::v3::runtime_store::V3SessionStore;
    use crate::storage::v3::session::test_support::test_store;
    use crate::storage::v3::BLOB_THRESHOLD;

    
    type Factory = fn(&Path) -> Box<dyn SessionStore>;

    
    
    
    
    fn v3_store(root: &Path) -> Arc<crate::storage::v3::V3Store> {
        static STORES: OnceLock<Mutex<HashMap<PathBuf, Arc<crate::storage::v3::V3Store>>>> =
            OnceLock::new();
        let mut stores = STORES
            .get_or_init(Default::default)
            .lock()
            .expect("store registry");
        stores
            .entry(root.to_path_buf())
            .or_insert_with(|| test_store(&root.join("v3")))
            .clone()
    }

    
    
    fn factories() -> Vec<(&'static str, Factory)> {
        vec![
            ("jsonl", |root| Box::new(JsonlSessionStore::new(root))),
            
            
            ("v3", |root| Box::new(V3SessionStore::new(v3_store(root)))),
        ]
    }

    fn root(tag: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!(
            "synax-contract-{tag}-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&path).unwrap();
        path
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

    fn changes_of(record: &Record) -> Vec<Change> {
        match record {
            Record::Delta { changes, .. } => changes.clone(),
            other => panic!("not a delta: {}", record_kind(other)),
        }
    }

    fn shape(records: &[Record]) -> Vec<Value> {
        records
            .iter()
            .map(|record| serde_json::to_value(record).unwrap())
            .collect()
    }

    fn slot_shape(records: &[Record]) -> Vec<Value> {
        records
            .iter()
            .filter(|record| !matches!(record, Record::Commit { .. }))
            .map(|record| serde_json::to_value(record).unwrap())
            .collect()
    }

    fn commits(records: &[Record]) -> Vec<(u64, u64)> {
        records
            .iter()
            .filter_map(|record| match record {
                Record::Commit { c, n } => Some((*c, *n)),
                _ => None,
            })
            .collect()
    }

    fn empty_session(factory: Factory) {
        let root = root("empty");
        let store = factory(&root);
        assert!(!store.exists("s"), "a session nobody opened does not exist");

        let log = store.open("s").unwrap();
        assert_eq!(log.id(), "s");
        assert_eq!(log.revision().unwrap(), 0);
        assert!(log.replay().unwrap().is_empty());
        assert!(log.read_from(0, 8).unwrap().is_empty());
        assert_eq!(log.replay_revision().unwrap(), 0);

        
        
        assert!(store.exists("s"));
        assert_eq!(store.session_ids().unwrap(), vec!["s".to_owned()]);
        assert!(store.rows().unwrap().is_empty(), "no committed header yet");
    }

    fn multi_record_append(factory: Factory) {
        let root = root("append");
        let store = factory(&root);
        let log = store.open("s").unwrap();

        let first = vec![
            field("title", json!("first")),
            field("updatedAt", json!("2026-01-01")),
        ];
        assert_eq!(log.append(&first).unwrap(), 1);
        let committed = log.replay().unwrap();
        assert_eq!(committed.len(), 3, "two records and one commit frame");
        assert_eq!(commits(&committed), vec![(1, 3)]);
        let expected: Vec<Value> = first
            .iter()
            .map(|record| {
                let mut value = serde_json::to_value(record).unwrap();
                value["c"] = json!(1);
                value
            })
            .collect();
        assert_eq!(slot_shape(&committed), expected);

        
        match store.engine() {
            StoreEngine::Jsonl => {
                let events = layout::session_dir(&root, "s").unwrap().join(layout::EVENTS_DIR);
                let path = load::log_path(&layout::segment_dir(&events, 0));
                let frames: Vec<Vec<u8>> = seglog::read_all(&path)
                    .unwrap()
                    .into_iter()
                    .map(|(_, bytes)| bytes)
                    .collect();
                let mut line = LineWriter::new();
                let expected_first = line
                    .line(&Record::Delta {
                        c: 1,
                        changes: changes_of(&first[0]),
                    })
                    .to_vec();
                let expected_commit = line.line(&Record::Commit { c: 1, n: 3 }).to_vec();
                assert_eq!(frames, vec![
                    expected_first,
                    line.line(&Record::Delta {
                        c: 1,
                        changes: changes_of(&first[1]),
                    })
                    .to_vec(),
                    expected_commit,
                ]);
            }
            StoreEngine::V3 => {
                
                
                let v3 = V3SessionStore::new(v3_store(&root));
                let stored = v3.store().stored_frames("s").unwrap();
                let kinds: Vec<&str> = stored.iter().map(|frame| frame.t.as_str()).collect();
                assert_eq!(kinds, vec!["rec.delta_v2", "rec.delta_v2", "rec.commit_v2"]);
                let values: Vec<Value> = stored.into_iter().map(|frame| frame.value).collect();
                assert_eq!(values, vec![
                    serde_json::to_value(&Record::Delta {
                        c: 1,
                        changes: changes_of(&first[0]),
                    })
                    .unwrap(),
                    serde_json::to_value(&Record::Delta {
                        c: 1,
                        changes: changes_of(&first[1]),
                    })
                    .unwrap(),
                    serde_json::to_value(&Record::Commit { c: 1, n: 3 }).unwrap(),
                ]);
            }
        }

        let second = vec![field("title", json!("second")), field("notes", json!("n"))];
        assert_eq!(log.append(&second).unwrap(), 2);
        let committed = log.replay().unwrap();
        assert_eq!(committed.len(), 6);
        assert_eq!(log.revision().unwrap(), 2);
        assert_eq!(commits(&committed), vec![(1, 3), (2, 6)]);
        
        assert_eq!(slot_shape(&committed)[..2], expected[..]);
        assert_eq!(
            serde_json::to_value(&committed[3]).unwrap()["changes"][0]["value"],
            json!("second")
        );
    }

    fn read_from_pages(factory: Factory) {
        let root = root("pages");
        let store = factory(&root);
        let log = store.open("s").unwrap();
        let batch: Vec<Record> = (0..5)
            .map(|index| field("notes", json!(format!("n{index}"))))
            .collect();
        log.append(&batch).unwrap();
        let all = log.replay().unwrap();
        assert_eq!(all.len(), 6);

        let mut paged = Vec::new();
        let mut rev = 0u64;
        while rev < all.len() as u64 {
            let page = log.read_from(rev, 2).unwrap();
            assert!(!page.is_empty(), "a page inside the log is never empty");
            rev += page.len() as u64;
            paged.extend(page);
        }
        
        assert_eq!(shape(&paged), shape(&all));
        
        assert_eq!(shape(&log.read_from(1, 2).unwrap()), shape(&all[1..3]));
        assert!(log.read_from(0, 0).unwrap().is_empty());
        assert!(log.read_from(6, 4).unwrap().is_empty());
        assert!(log.read_from(99, 4).unwrap().is_empty());
    }

    fn oversized_payload(factory: Factory) {
        let root = root("oversized");
        let store = factory(&root);
        let log = store.open("s").unwrap();
        let big = "x".repeat(BLOB_THRESHOLD * 2);
        assert!(big.len() >= BLOB_THRESHOLD);
        log.append(&[field("context", json!(big.clone()))]).unwrap();
        log.flush().unwrap();

        let replayed = log.replay().unwrap();
        assert_eq!(replayed.len(), 2);
        assert_eq!(
            serde_json::to_value(&replayed[0]).unwrap()["changes"][0]["value"],
            json!(big)
        );
        
        let reopened = factory(&root).open("s").unwrap();
        assert_eq!(shape(&reopened.replay().unwrap()), shape(&replayed));
    }

    fn rows_round_trip(factory: Factory) {
        let root = root("rows");
        let store = factory(&root);
        let log = store.open("s").unwrap();
        log.append(&[
            field("title", json!("original")),
            field("updatedAt", json!("2026-01-01")),
        ])
        .unwrap();
        log.flush().unwrap();

        let rows = store.rows().unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].s, "s");
        assert_eq!(rows[0].u, "2026-01-01", "u is the header's updatedAt");
        assert_eq!(rows[0].h["title"], json!("original"));
        assert!(!rows[0].del);

        let mut row = rows.into_iter().next().unwrap();
        row.h["title"] = json!("renamed");
        row.h["updatedAt"] = json!("2026-02-02");
        row.u = "2026-02-02".into();
        store.update_row(row.clone()).unwrap();

        let rows = store.rows().unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].h["title"], json!("renamed"));
        assert_eq!(rows[0].u, "2026-02-02");
        
        
        store.update_row(rows[0].clone()).unwrap();
        assert_eq!(store.open("s").unwrap().revision().unwrap(), 2);

        
        let fresh = factory(&root);
        assert_eq!(fresh.rows().unwrap()[0].h["title"], json!("renamed"));
        assert_eq!(fresh.rows().unwrap()[0].u, "2026-02-02");

        
        let unseeded = fresh.update_row(ListRecord {
            s: "unseeded".into(),
            u: String::new(),
            h: Value::Null,
            del: false,
        });
        assert!(matches!(unseeded, Err(StoreError::Unsupported(_))));
    }

    fn remove_is_final(factory: Factory) {
        let root = root("remove");
        let store = factory(&root);
        let log = store.open("s").unwrap();
        log.append(&[field("title", json!("gone"))]).unwrap();
        log.flush().unwrap();
        assert!(store.exists("s"));

        store.remove("s").unwrap();
        assert!(!store.exists("s"));
        assert!(store.session_ids().unwrap().is_empty());
        assert!(store.rows().unwrap().is_empty());
        assert!(store.open("s").is_err(), "a tombstoned session must not reopen");
        assert!(
            log.append(&[field("title", json!("zombie"))]).is_err(),
            "the fence rejects a writer that outlived the removal"
        );
        assert_eq!(log.replay().unwrap().len(), 2, "the refused write left no record");

        
        let fresh = factory(&root);
        assert!(!fresh.exists("s"));
        assert!(fresh.open("s").is_err());
        assert!(fresh.session_ids().unwrap().is_empty());
        
        
        
        match store.engine() {
            StoreEngine::Jsonl => assert!(layout::deletion_marker(&root, "s").exists()),
            StoreEngine::V3 => {
                let v3 = V3SessionStore::new(v3_store(&root));
                assert!(v3.fenced("s"), "the v3 tombstone outlives the deleted log");
                assert!(!v3.layout().meta_path("s").unwrap().exists());
            }
        }
    }

    fn restart_replays(factory: Factory) {
        let root = root("restart");
        let (before, revision) = {
            let store = factory(&root);
            let log = store.open("s").unwrap();
            log.append(&[
                field("title", json!("one")),
                field("updatedAt", json!("2026-03-03")),
            ])
            .unwrap();
            log.append(&[field("notes", json!("two"))]).unwrap();
            log.flush().unwrap();
            let records = log.replay().unwrap();
            let revision = log.revision().unwrap();
            store.flush().unwrap();
            (records, revision)
        };
        assert_eq!(revision, 2);

        let store = factory(&root);
        let log = store.open("s").unwrap();
        assert_eq!(log.revision().unwrap(), revision);
        assert_eq!(shape(&log.replay().unwrap()), shape(&before));
        
        
        assert_eq!(log.append(&[field("notes", json!("three"))]).unwrap(), 3);
        
        
        assert_eq!(commits(&log.replay().unwrap()).last().copied(), Some((3, 7)));
        assert_eq!(store.rows().unwrap()[0].u, "2026-03-03");
    }

    fn run_against<F>(scenario: F)
    where
        F: Fn(Factory),
    {
        for (engine, factory) in factories() {
            println!("engine: {engine}");
            scenario(factory);
        }
    }

    #[test]
    fn contract_empty_session() {
        run_against(empty_session);
    }

    #[test]
    fn contract_multi_record_append() {
        run_against(multi_record_append);
    }

    #[test]
    fn contract_read_from_pages() {
        run_against(read_from_pages);
    }

    #[test]
    fn contract_oversized_payload() {
        run_against(oversized_payload);
    }

    #[test]
    fn contract_rows_round_trip() {
        run_against(rows_round_trip);
    }

    #[test]
    fn contract_remove_is_final() {
        run_against(remove_is_final);
    }

    #[test]
    fn contract_restart_replays() {
        run_against(restart_replays);
    }

    fn batch_boundary(factory: Factory) {
        let root = root("batch-boundary");
        let store = factory(&root);
        let log = store.open("s").unwrap();
        assert!(matches!(log.append(&[]), Err(StoreError::InvalidBatch(_))));
        assert!(matches!(
            log.append(&[Record::Commit { c: 1, n: 1 }]),
            Err(StoreError::InvalidBatch(_))
        ));
        assert_eq!(log.revision().unwrap(), 0);
        assert!(log.replay().unwrap().is_empty());
    }

    #[test]
    fn contract_a_batch_cannot_carry_the_commit_frame() {
        run_against(batch_boundary);
    }
}
