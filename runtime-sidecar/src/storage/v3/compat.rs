

































use std::collections::HashSet;
use std::path::{Path, PathBuf};

use serde_json::{Map, Value};

use super::{BLOB_THRESHOLD, BlobId, Frame, Root, SessionMeta, V2Export, V3Error, V3Result};
use crate::storage::jsonl::checkpoint as v2_checkpoint;
use crate::storage::jsonl::error::JsonlError;
use crate::storage::jsonl::history::{
    AuxRecord, HISTORY_FILE, HistoryHead, HistoryObject, HistoryReceipt, LEGACY_HISTORY_FILE,
    SessionIndex, replay_session,
};
use crate::storage::jsonl::layout;
use crate::storage::jsonl::record::Record;
use crate::storage::jsonl::seglog::{self, Segment};
use crate::storage::jsonl::session::checkpoint::{self as runtime_checkpoint, Snapshot};
use crate::storage::jsonl::session::load as session_load;
use crate::storage::jsonl::store::JsonlStore;
use crate::storage::jsonl::{assets, delta::Change};


const RESERVED_META_KEYS: [&str; 8] = [
    "id",
    "rev",
    "head",
    "root",
    "parent",
    "created_at",
    "updated_at",
    "title",
];









pub struct V2JsonlSource {
    root: PathBuf,
    
    list_rows: Option<JsonlStore>,
}

impl V2JsonlSource {
    
    
    pub fn new(store: JsonlStore) -> Self {
        Self {
            root: store.root().to_path_buf(),
            list_rows: Some(store),
        }
    }

    
    
    
    pub fn from_root(root: impl Into<PathBuf>) -> Self {
        Self {
            root: root.into(),
            list_rows: None,
        }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    
    
    fn list_row(&self, id: &str) -> Option<Value> {
        self.list_rows
            .as_ref()
            .and_then(|store| store.list().read().get(id))
    }

    
    
    
    
    
    
    
    
    
    
    
    pub(crate) fn runtime_export(&self, id: &str) -> V3Result<V2RuntimeExport> {
        self.runtime_export_counted(id, || {})
    }

    fn runtime_export_counted(&self, id: &str, mut visited: impl FnMut()) -> V3Result<V2RuntimeExport> {
        let directory = layout::session_dir(&self.root, id).map_err(|error| match error {
            JsonlError::BadId(_) => V3Error::UnknownSession(id.to_owned()),
            other => V3Error::Corrupt(format!("v2 session {id}: {other}")),
        })?;
        let events = directory.join(layout::EVENTS_DIR);
        let segments = session_load::segment_directories(&events)
            .map_err(|error| V3Error::Corrupt(format!("v2 session {id}: {error}")))?;
        
        
        
        
        let checkpoint = read_checkpoint(&directory, id)?;
        let mut records = Vec::new();
        if let Some(snapshot) = checkpoint.as_ref().filter(|snapshot| snapshot.commit > 0) {
            records.push(Record::Delta {
                c: snapshot.commit,
                changes: vec![Change::Set {
                    path: Vec::new(),
                    value: serde_json::json!({
                        "state": snapshot.state,
                        "projection": snapshot.projection,
                        "control": snapshot.control,
                        "queue": snapshot.queue,
                    }),
                }],
            });
            records.push(Record::Commit {
                c: snapshot.commit,
                n: 0,
            });
        }
        for segment in segments {
            let resume = match checkpoint.as_ref() {
                Some(snapshot) if segment < snapshot.segment => continue,
                Some(snapshot) if segment == snapshot.segment => snapshot.position.offset,
                _ => 0,
            };
            let path = session_load::log_path(&layout::segment_dir(&events, segment));
            let mut failure: Option<V3Error> = None;
            let scanned = seglog::visit_complete_from(&path, resume, |_offset, bytes| {
                visited();
                match serde_json::from_slice::<Record>(bytes) {
                    Ok(record) => records.push(record),
                    Err(error) => {
                        failure = Some(V3Error::Corrupt(format!(
                            "v2 session {id}: {}: {error}",
                            path.display()
                        )))
                    }
                }
                Ok(())
            });
            if let Some(error) = failure {
                return Err(error);
            }
            scanned.map_err(|error| {
                V3Error::Corrupt(format!("v2 session {id}: {}: {error}", path.display()))
            })?;
        }
        
        
        
        if let Some(last) = records
            .iter()
            .rposition(|record| matches!(record, Record::Commit { .. }))
        {
            records.truncate(last + 1);
        } else {
            records.clear();
        }
        
        
        
        
        let mut frames_seen = 0u64;
        for record in &mut records {
            frames_seen += 1;
            if let Record::Commit { n, .. } = record {
                *n = frames_seen;
            }
        }

        let mut frames = Vec::with_capacity(records.len());
        let mut blobs = ExportBlobs::default();
        for record in &records {
            let mut frame = super::runtime_store::runtime_frame(record).map_err(|error| {
                V3Error::Corrupt(format!("v2 session {id}: session record: {error}"))
            })?;
            
            
            
            fold_large_strings(&mut frame.value, &mut blobs);
            frames.push(frame);
        }

        let mut seen_assets = HashSet::new();
        let mut text_refs: Vec<(String, Vec<u8>)> = Vec::new();
        for record in &records {
            let Record::Delta { changes, .. } = record else {
                continue;
            };
            for change in changes {
                let Change::TextRef { path, digest } = change else {
                    continue;
                };
                if !seen_assets.insert(digest.as_str()) {
                    continue;
                }
                let bytes = assets::get(&self.root, digest)
                    .map_err(|error| V3Error::Corrupt(format!("v2 asset {digest}: {error}")))?
                    .ok_or_else(|| {
                        V3Error::Corrupt(format!(
                            "v2 session {id}: delta at {} references missing asset {digest}",
                            path.join(".")
                        ))
                    })?;
                text_refs.push((digest.clone(), bytes));
            }
        }
        Ok(V2RuntimeExport {
            frames,
            blobs: blobs.values,
            assets: text_refs,
        })
    }
}



pub(crate) struct V2RuntimeExport {
    pub frames: Vec<Frame>,
    pub blobs: Vec<(BlobId, Vec<u8>)>,
    pub assets: Vec<(String, Vec<u8>)>,
}














fn read_checkpoint(directory: &Path, id: &str) -> V3Result<Option<Snapshot>> {
    let published = directory.join(runtime_checkpoint::FILE);
    let backup = v2_checkpoint::backup_path(&published);
    for candidate in [&published, &backup] {
        let Some(saved) = v2_checkpoint::read::<Snapshot>(candidate) else {
            continue;
        };
        
        if saved.id != id || saved.projection.session["id"] != id {
            continue;
        }
        let log = layout::segment_dir(&directory.join(layout::EVENTS_DIR), saved.segment)
            .join(layout::LOG_FILE);
        
        
        let Ok(committed) = Segment::open_readonly(&log).map(|segment| segment.logical_len())
        else {
            continue;
        };
        if saved.position.offset > committed {
            return Err(V3Error::Corrupt(format!(
                "v2 session {id}: runtime checkpoint offset {} is past the end of {} ({committed} bytes)",
                saved.position.offset,
                log.display()
            )));
        }
        
        
        if saved.position.valid_log(&log) {
            return Ok(Some(saved));
        }
    }
    Ok(None)
}

impl V2JsonlSource {
    
    
    
    
    
    pub fn has_session(&self, id: &str) -> bool {
        layout::session_dir(&self.root, id).is_ok_and(|directory| directory.is_dir())
    }

    
    pub fn ids(&self) -> V3Result<Vec<String>> {
        let sessions = self.root.join(layout::SESSIONS_DIR);
        let mut ids = Vec::new();
        let shards = match std::fs::read_dir(&sessions) {
            Ok(shards) => shards,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(ids),
            Err(error) => return Err(V3Error::Io(error)),
        };
        for shard in shards {
            let shard = shard?;
            if !shard.file_type()?.is_dir() {
                continue;
            }
            let entries = match std::fs::read_dir(shard.path()) {
                Ok(entries) => entries,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                Err(error) => return Err(V3Error::Io(error)),
            };
            for entry in entries {
                let entry = entry?;
                if !entry.file_type()?.is_dir() {
                    continue;
                }
                let id = layout::decode_session_component(&entry.file_name().to_string_lossy());
                
                
                if layout::deletion_marker(&self.root, &id).exists() {
                    continue;
                }
                ids.push(id);
            }
        }
        ids.sort();
        ids.dedup();
        Ok(ids)
    }

    
    
    pub fn export(&self, id: &str) -> V3Result<V2Export> {
        self.export_with_progress(id, |_| {})
    }

    pub(super) fn export_with_progress(
        &self,
        id: &str,
        mut processed: impl FnMut(usize),
    ) -> V3Result<V2Export> {
        let mut records = 0usize;
        let mut visited = || {
            records += 1;
            if records.is_multiple_of(1024) {
                processed(records);
            }
        };
        let directory = layout::session_dir(&self.root, id).map_err(|error| match error {
            JsonlError::BadId(_) => V3Error::UnknownSession(id.to_owned()),
            other => V3Error::Corrupt(format!("v2 session {id}: {other}")),
        })?;
        if layout::deletion_marker(&self.root, id).exists() || !directory.is_dir() {
            return Err(V3Error::UnknownSession(id.to_owned()));
        }

        let history = layout::history_dir(&directory);
        let mut frames: Vec<Frame> = Vec::new();
        let mut blobs = ExportBlobs::default();
        let mut head: Option<HistoryHead> = None;
        
        
        
        let mut head_from_aux = false;
        
        
        
        
        
        
        
        
        
        
        
        
        let mut aux_writes: std::collections::BTreeMap<String, Option<Value>> =
            std::collections::BTreeMap::new();
        let mut receipts: std::collections::BTreeMap<String, HistoryReceipt> =
            std::collections::BTreeMap::new();
        let mut bytes = 0u64;
        for path in [
            history.join(LEGACY_HISTORY_FILE),
            history.join(HISTORY_FILE),
        ] {
            if !path.is_file() {
                continue;
            }
            let mut failure: Option<V3Error> = None;
            let end = seglog::visit_complete_from(&path, 0, |_offset, payload| {
                visited();
                if failure.is_some() {
                    return Ok(());
                }
                match serde_json::from_slice::<Record>(payload) {
                    Ok(Record::HistoryObject(object)) => {
                        frames.push(fold_object(object, &mut blobs));
                    }
                    Ok(Record::HistoryHead(record)) => {
                        head = Some(record);
                        head_from_aux = false;
                    }
                    
                    
                    
                    
                    
                    Ok(Record::HistoryAux(aux)) => match aux {
                        AuxRecord::Set(key, value) if !aux_is_ordered(&key) => {
                            aux_writes.insert(key, value);
                        }
                        other => {
                            if matches!(
                                other,
                                AuxRecord::Head(_)
                                    | AuxRecord::RebuildHead(_)
                                    | AuxRecord::TruncateHead(_)
                            ) {
                                head_from_aux = true;
                            }
                            
                            
                            
                            
                            match fold_aux(&other, &mut blobs) {
                                Ok(frame) => frames.push(frame),
                                Err(error) => failure = Some(error),
                            }
                        }
                    },
                    
                    
                    Ok(Record::HistoryReceipt(receipt)) => {
                        receipts.insert(receipt.key.clone(), receipt);
                    }
                    
                    
                    
                    
                    
                    Ok(Record::HistoryEntities(entities)) => match index_frame(&entities) {
                        Ok(frame) => frames.push(frame),
                        Err(error) => failure = Some(error),
                    },
                    
                    
                    Ok(
                        Record::HistorySeal { .. }
                        | Record::Delta { .. }
                        | Record::Commit { .. }
                        | Record::CompactReceipt(_)
                        | Record::Event(_),
                    ) => {}
                    Err(error) => {
                        failure = Some(V3Error::Corrupt(format!(
                            "v2 session {id}: {} is not a v2 history record: {error}",
                            path.display()
                        )))
                    }
                }
                Ok(())
            });
            if let Some(error) = failure {
                return Err(error);
            }
            let end = end.map_err(|error| {
                V3Error::Corrupt(format!("v2 session {id}: {}: {error}", path.display()))
            })?;
            
            
            
            let file_len = std::fs::metadata(&path).map(|meta| meta.len()).unwrap_or(0);
            if end == 0 && file_len > 0 {
                return Err(V3Error::Corrupt(format!(
                    "v2 session {id}: {} holds {file_len} bytes but no complete record",
                    path.display()
                )));
            }
            bytes += end;
        }

        for receipt in receipts.into_values() {
            match fold_aux(&AuxRecord::Receipt(receipt), &mut blobs) {
                Ok(frame) => frames.push(frame),
                Err(error) => {
                    return Err(V3Error::Corrupt(format!(
                        "v2 session {id}: aux record: {error}"
                    )));
                }
            }
        }
        for (key, value) in aux_writes {
            let aux = AuxRecord::Set(key, value);
            match fold_aux(&aux, &mut blobs) {
                Ok(frame) => frames.push(frame),
                Err(error) => {
                    return Err(V3Error::Corrupt(format!(
                        "v2 session {id}: aux record: {error}"
                    )));
                }
            }
        }

        
        
        if let Some(head) = head.as_ref().filter(|_| !head_from_aux) {
            frames.push(Frame::new(super::KIND_HEAD, serde_json::to_value(head)?));
        }

        
        
        
        let runtime = self.runtime_export_counted(id, visited)?;
        processed(records);
        frames.extend(runtime.frames);
        for (blob, bytes) in runtime.blobs {
            blobs.collect_blob(blob, bytes);
        }

        let row = self.list_row(id);
        let mut extra = Map::new();
        
        
        extra.insert(super::RUNTIME_MARKER.to_owned(), Value::Bool(true));
        if let Some(revision) = head
            .as_ref()
            .map(|head| head.revision)
            .filter(|revision| *revision > 0)
        {
            extra.insert("v2Revision".to_owned(), Value::from(revision));
        }
        if let Some(Value::Object(fields)) = &row {
            for (key, value) in fields {
                if RESERVED_META_KEYS.contains(&key.as_str()) {
                    continue;
                }
                extra.insert(key.clone(), value.clone());
            }
        }
        let meta = SessionMeta {
            id: id.to_owned(),
            
            rev: frames.len() as u32,
            head: head.as_ref().and_then(|head| head.object_id.clone()),
            root: Some(Root::V2),
            created_at: row_text(&row, "createdAt").as_deref().and_then(iso_millis),
            updated_at: row_text(&row, "updatedAt")
                .as_deref()
                .and_then(iso_millis)
                .or_else(|| head.as_ref().and_then(|head| iso_millis(&head.updated_at))),
            title: row_text(&row, "title"),
            
            
            row: None,
            row_rev: 0,
            
            
            covered: None,
            commits: None,
            rev_at_covered: None,
            extra,
        };

        Ok(V2Export {
            id: id.to_owned(),
            meta,
            frames,
            blobs: blobs.values,
            assets: runtime.assets,
            bytes,
        })
    }
}


fn aux_is_ordered(key: &str) -> bool {
    key.starts_with("pin\0") || key.starts_with("context\0hint\0")
}

impl V2JsonlSource {
    
    
    
    
    
    
    
    
    
    pub fn summary_row(&self, id: &str) -> Option<Value> {
        if let Some(row) = self.list_row(id) {
            return Some(row);
        }
        let row = crate::storage::jsonl::store::cached_list_row(&self.root, id)?;
        row.h.is_object().then_some(row.h)
    }

    
    
    
    
    
    
    pub fn index(&self, id: &str) -> V3Result<SessionIndex> {
        let directory = layout::session_dir(&self.root, id).map_err(|error| match error {
            JsonlError::BadId(_) => V3Error::UnknownSession(id.to_owned()),
            other => V3Error::Corrupt(format!("v2 session {id}: {other}")),
        })?;
        if layout::deletion_marker(&self.root, id).exists() || !directory.is_dir() {
            return Err(V3Error::UnknownSession(id.to_owned()));
        }
        let history = layout::history_dir(&directory);
        replay_session(&history, id)
            .map_err(|error| V3Error::Corrupt(format!("v2 session {id}: {error}")))
    }
}








pub fn object_frame(object: &HistoryObject, blobs: &mut Vec<(BlobId, Vec<u8>)>) -> V3Result<Frame> {
    Ok(fold_object(object.clone(), blobs))
}

fn fold_object(mut object: HistoryObject, blobs: &mut impl BlobCollector) -> Frame {
    fold_large_strings(&mut object.value, blobs);
    let mut value = Map::new();
    value.insert("kind".into(), Value::String(object.kind));
    value.insert("value".into(), object.value);
    Frame {
        id: Some(object.object_id),
        refs: object.refs,
        ..Frame::new(super::KIND_OBJ, Value::Object(value))
    }
}


trait BlobCollector {
    fn collect_blob(&mut self, id: BlobId, bytes: Vec<u8>);
}

impl BlobCollector for Vec<(BlobId, Vec<u8>)> {
    fn collect_blob(&mut self, id: BlobId, bytes: Vec<u8>) {
        if !self.iter().any(|(known, _)| known == &id) {
            self.push((id, bytes));
        }
    }
}

#[derive(Default)]
struct ExportBlobs {
    seen: HashSet<BlobId>,
    values: Vec<(BlobId, Vec<u8>)>,
}

impl BlobCollector for ExportBlobs {
    fn collect_blob(&mut self, id: BlobId, bytes: Vec<u8>) {
        if self.seen.insert(id.clone()) {
            self.values.push((id, bytes));
        }
    }
}









fn fold_large_strings(value: &mut Value, blobs: &mut impl BlobCollector) {
    match value {
        Value::String(text) if text.len() >= BLOB_THRESHOLD => {
            let bytes = std::mem::take(text).into_bytes();
            let id = BlobId::of(&bytes);
            blobs.collect_blob(id.clone(), bytes);
            *value = super::blob_ref(&id);
        }
        Value::Array(items) => {
            for item in items.iter_mut() {
                fold_large_strings(item, blobs);
            }
        }
        Value::Object(map) => {
            for child in map.values_mut() {
                fold_large_strings(child, blobs);
            }
        }
        _ => {}
    }
}





pub fn index_frame(entities: &crate::storage::jsonl::history::HistoryEntities) -> V3Result<Frame> {
    Ok(Frame::new(
        super::KIND_INDEX,
        serde_json::to_value(entities)?,
    ))
}







pub fn record_frame(
    record: &Record,
    blobs: &mut Vec<(BlobId, Vec<u8>)>,
) -> V3Result<Option<Frame>> {
    Ok(match record {
        Record::HistoryObject(object) => Some(object_frame(object, blobs)?),
        Record::HistoryHead(head) => {
            Some(Frame::new(super::KIND_HEAD, serde_json::to_value(head)?))
        }
        Record::HistoryAux(aux) => Some(aux_frame(aux, blobs)?),
        Record::HistoryEntities(entities) => Some(index_frame(entities)?),
        Record::HistoryReceipt(receipt) => Some(receipt_frame(receipt)?),
        Record::HistorySeal { .. }
        | Record::Delta { .. }
        | Record::Commit { .. }
        | Record::CompactReceipt(_)
        | Record::Event(_) => None,
    })
}


pub fn receipt_frame(receipt: &HistoryReceipt) -> V3Result<Frame> {
    Ok(Frame::new(
        super::KIND_RECEIPT,
        serde_json::to_value(receipt)?,
    ))
}




pub fn aux_frame(
    aux: &crate::storage::jsonl::history::AuxRecord,
    blobs: &mut Vec<(BlobId, Vec<u8>)>,
) -> V3Result<Frame> {
    fold_aux(aux, blobs)
}

fn fold_aux(aux: &AuxRecord, blobs: &mut impl BlobCollector) -> V3Result<Frame> {
    let mut value = serde_json::to_value(aux)?;
    fold_large_strings(&mut value, blobs);
    Ok(Frame::new(super::KIND_AUX, value))
}


pub fn object_kind(frame: &Frame) -> Option<&str> {
    frame.value.get("kind").and_then(Value::as_str)
}



pub fn object_value(frame: &Frame) -> Option<&Value> {
    frame.value.get("value")
}







pub fn object_digest(frame: &Frame) -> V3Result<String> {
    let kind = object_kind(frame)
        .ok_or_else(|| V3Error::Corrupt("object frame without a v2 kind".into()))?;
    let value = object_value(frame)
        .ok_or_else(|| V3Error::Corrupt("object frame without a v2 value".into()))?;
    let identity = serde_json::to_vec(&(kind, value, &frame.refs))?;
    Ok(format!("sha256:{}", layout::sha256_hex(&identity)))
}


fn row_text(row: &Option<Value>, key: &str) -> Option<String> {
    row.as_ref()?.get(key)?.as_str().map(str::to_owned)
}



fn iso_millis(raw: &str) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(raw)
        .ok()
        .map(|at| at.timestamp_millis())
}



#[cfg(test)]
pub(crate) mod doubles {
    use std::path::{Path, PathBuf};

    use serde_json::Value;

    use crate::storage::jsonl::history::{HISTORY_FILE, HistoryHead, HistoryObject};
    use crate::storage::jsonl::layout;
    use crate::storage::jsonl::record::Record;
    use crate::storage::jsonl::seglog;

    
    pub fn v2_object_id(kind: &str, value: &Value, refs: &[String]) -> String {
        let identity = serde_json::to_vec(&(kind, value, refs)).expect("object identity");
        format!("sha256:{}", layout::sha256_hex(&identity))
    }

    
    
    
    pub fn seed_v2_session(root: &Path, id: &str, objects: Vec<(String, Value)>) -> PathBuf {
        let directory = layout::session_dir(root, id).expect("valid session id");
        let history = layout::history_dir(&directory);
        std::fs::create_dir_all(&history).expect("history directory");
        let path = history.join(HISTORY_FILE);
        let mut log = seglog::SegLog::open(&path).expect("history log");
        let mut encoded: Vec<Vec<u8>> = Vec::new();
        let mut head = None;
        for (kind, value) in objects {
            let object = HistoryObject {
                object_id: v2_object_id(&kind, &value, &[]),
                kind,
                value,
                refs: Vec::new(),
            };
            head = Some(object.object_id.clone());
            encoded
                .push(serde_json::to_vec(&Record::HistoryObject(object)).expect("object record"));
        }
        encoded.push(
            serde_json::to_vec(&Record::HistoryHead(HistoryHead {
                session_id: id.to_owned(),
                object_id: head,
                revision: encoded.len() as u64,
                updated_at: "2026-11-01T00:00:00Z".to_owned(),
            }))
            .expect("head record"),
        );
        let slices: Vec<&[u8]> = encoded.iter().map(|bytes| bytes.as_slice()).collect();
        log.append(&slices).expect("append history records");
        log.sync().expect("sync history log");
        path
    }

    
    
    pub fn seed_v2_records(root: &Path, id: &str, records: Vec<Record>) -> PathBuf {
        let directory = layout::session_dir(root, id).expect("valid session id");
        let history = layout::history_dir(&directory);
        std::fs::create_dir_all(&history).expect("history directory");
        let path = history.join(HISTORY_FILE);
        let mut log = seglog::SegLog::open(&path).expect("history log");
        let encoded: Vec<Vec<u8>> = records.iter().map(Record::encode).collect();
        let slices: Vec<&[u8]> = encoded.iter().map(Vec::as_slice).collect();
        log.append(&slices).expect("append history records");
        log.sync().expect("sync history log");
        path
    }

    
    pub fn temp_root(tag: &str) -> PathBuf {
        let root =
            std::env::temp_dir().join(format!("synax-v3-compat-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).expect("temp root");
        root
    }
}

#[cfg(test)]
mod tests {
    use super::doubles::{seed_v2_records, seed_v2_session, temp_root};
    use super::*;
    use crate::storage::v3::{FRAME_VERSION, KIND_AUX, KIND_OBJ, is_blob_ref};

    fn payload(id: &str, content: &str) -> Value {
        serde_json::json!({ "id": id, "sessionId": "session-real", "content": content })
    }

    #[test]
    fn export_projects_a_real_v2_log_and_leaves_it_untouched() {
        let root = temp_root("export");
        let id = "session-real";
        let big = "x".repeat(BLOB_THRESHOLD + 16);
        let path = seed_v2_session(
            &root,
            id,
            vec![
                ("runtime.message".to_owned(), payload("m1", "hello")),
                ("runtime.message".to_owned(), payload("m2", &big)),
            ],
        );
        let before = std::fs::read(&path).expect("history bytes");
        let before_modified = std::fs::metadata(&path)
            .expect("history metadata")
            .modified()
            .expect("mtime");

        let source = V2JsonlSource::from_root(&root);
        assert_eq!(source.ids().expect("ids"), vec![id.to_owned()]);

        let export = source.export(id).expect("export");
        assert_eq!(export.id, id);
        assert_eq!(export.meta.id, id);
        assert_eq!(export.meta.root, Some(Root::V2));
        
        
        assert_eq!(export.meta.rev, 3, "rev is the frame count");
        assert_eq!(export.frames.len(), 3);
        assert!(export.bytes > 0, "logical bytes of the source session");
        assert_eq!(
            export.meta.head,
            export.frames[1].id.clone(),
            "head is the last projected object"
        );
        let head_at = chrono::DateTime::parse_from_rfc3339("2026-11-01T00:00:00Z")
            .expect("iso timestamp")
            .timestamp_millis();
        assert_eq!(
            export.meta.updated_at,
            Some(head_at),
            "updated_at falls back to the v2 head timestamp"
        );

        
        assert_eq!(object_kind(&export.frames[0]), Some("runtime.message"));
        assert_eq!(
            object_value(&export.frames[0]),
            Some(&payload("m1", "hello"))
        );
        assert_eq!(
            object_digest(&export.frames[0]).expect("digest"),
            export.frames[0].id.clone().expect("frame id"),
            "the v2 content digest is reproducible from the frame"
        );
        assert_eq!(export.frames[0].v, FRAME_VERSION);
        assert_eq!(export.frames[0].t, KIND_OBJ);

        
        
        assert_eq!(export.blobs.len(), 1);
        let (blob_id, blob_bytes) = &export.blobs[0];
        assert_eq!(blob_bytes.as_slice(), big.as_bytes());
        assert_eq!(BlobId::of(blob_bytes), *blob_id);
        let folded = &object_value(&export.frames[1]).expect("value")["content"];
        assert_eq!(is_blob_ref(folded), Some(blob_id.as_str()));

        
        assert_eq!(std::fs::read(&path).expect("history bytes"), before);
        assert_eq!(
            std::fs::metadata(&path)
                .expect("history metadata")
                .modified()
                .expect("mtime"),
            before_modified
        );
        std::fs::remove_dir_all(&root).expect("cleanup");
    }

    #[test]
    fn aux_map_writes_collapse_to_their_last_value_but_pins_keep_their_order() {
        let root = temp_root("aux-dedup");
        let id = "session-aux";
        let set = |key: &str, value: Option<Value>| {
            Record::HistoryAux(AuxRecord::Set(key.to_owned(), value))
        };
        let pin_to = |message: Option<&str>| {
            message.map(|message| serde_json::json!({ "metadata": { "messageId": message } }))
        };
        seed_v2_records(
            &root,
            id,
            vec![
                Record::HistoryObject(HistoryObject {
                    object_id: "sha256:m1".to_owned(),
                    kind: "runtime.message".to_owned(),
                    value: payload("m1", "hello"),
                    refs: Vec::new(),
                }),
                set("pin\0p1", pin_to(Some("m1"))),
                set("context\0current", Some(serde_json::json!({ "n": 1 }))),
                set("context\0current", Some(serde_json::json!({ "n": 2 }))),
                set("asset\0a1", Some(serde_json::json!({ "path": "x" }))),
                set("asset\0a1", None),
                set("pin\0p1", pin_to(None)),
            ],
        );

        let export = V2JsonlSource::from_root(&root).export(id).expect("export");
        let aux: Vec<AuxRecord> = export
            .frames
            .iter()
            .filter(|frame| frame.t == KIND_AUX)
            .map(|frame| serde_json::from_value(frame.value.clone()).expect("aux frame decodes"))
            .collect();

        
        
        
        assert_eq!(aux.len(), 4, "{aux:?}");
        assert!(
            matches!(&aux[0], AuxRecord::Set(key, Some(_)) if key == "pin\0p1"),
            "{aux:?}"
        );
        assert!(
            matches!(&aux[1], AuxRecord::Set(key, None) if key == "pin\0p1"),
            "the unpin is kept, so `pin-query` is removed on replay: {aux:?}"
        );
        assert!(
            matches!(&aux[2], AuxRecord::Set(key, None) if key == "asset\0a1"),
            "a deleted entry keeps its final `None`: {aux:?}"
        );
        assert!(
            matches!(&aux[3], AuxRecord::Set(key, Some(value)) if key == "context\0current" && value["n"] == 2),
            "the rewritten value is the last one: {aux:?}"
        );
        std::fs::remove_dir_all(&root).expect("cleanup");
    }

    #[test]
    fn ids_skip_deleted_sessions_and_unknown_exports_are_unknown() {
        let root = temp_root("ids");
        seed_v2_session(
            &root,
            "session-live",
            vec![("runtime.message".to_owned(), payload("m1", "a"))],
        );
        seed_v2_session(
            &root,
            "session-gone",
            vec![("runtime.message".to_owned(), payload("m1", "b"))],
        );
        let marker = layout::deletion_marker(&root, "session-gone");
        std::fs::create_dir_all(marker.parent().expect("marker parent")).expect("markers");
        std::fs::write(&marker, b"").expect("deletion marker");

        let source = V2JsonlSource::from_root(&root);
        assert_eq!(source.ids().expect("ids"), vec!["session-live".to_owned()]);
        assert!(matches!(
            source.export("session-gone"),
            Err(V3Error::UnknownSession(_))
        ));
        assert!(matches!(
            source.export("session-never-existed"),
            Err(V3Error::UnknownSession(_))
        ));
        std::fs::remove_dir_all(&root).expect("cleanup");
    }

    #[test]
    fn a_damaged_v2_log_is_reported_as_corrupt() {
        let root = temp_root("damaged");
        let id = "session-damaged";
        let directory = layout::session_dir(&root, id).expect("session dir");
        let history = layout::history_dir(&directory);
        std::fs::create_dir_all(&history).expect("history dir");
        
        let mut bytes = Vec::new();
        let payload = b"{not a record}";
        bytes.extend_from_slice(&(payload.len() as u32).to_le_bytes());
        bytes.extend_from_slice(payload);
        std::fs::write(history.join(HISTORY_FILE), &bytes).expect("damaged log");

        let source = V2JsonlSource::from_root(&root);
        let error = source.export(id).expect_err("damaged log must fail");
        assert!(matches!(error, V3Error::Corrupt(_)), "{error:?}");
        std::fs::remove_dir_all(&root).expect("cleanup");
    }

    #[test]
    fn an_empty_root_lists_nothing() {
        let root = temp_root("empty");
        let source = V2JsonlSource::from_root(&root);
        assert!(source.ids().expect("ids").is_empty());
        std::fs::remove_dir_all(&root).expect("cleanup");
    }

    #[test]
    fn wrapping_the_open_store_reads_its_list_rows() {
        let root = temp_root("store");
        let id = "session-store";
        seed_v2_session(
            &root,
            id,
            vec![("runtime.message".to_owned(), payload("m1", "hello"))],
        );
        let store = JsonlStore::open(&root).expect("v2 store");
        let source = V2JsonlSource::new(store);
        let export = source.export(id).expect("export");
        assert_eq!(export.frames.len(), 2, "one object and the head frame");
        drop(source);
        std::fs::remove_dir_all(&root).expect("cleanup");
    }
}
