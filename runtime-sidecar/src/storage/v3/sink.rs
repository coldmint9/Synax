
























use std::sync::Arc;

use crate::storage::jsonl::{
    error::{JsonlError, JsonlResult},
    record::Extent,
    seglog,
};
use crate::storage::session_store_contract::StoreError;

use super::layout;
use super::runtime_store;
use super::session::V3Store;
use super::V3Error;


pub const CKPT_FRAMES: u64 = 2_000;

pub const CKPT_BYTES: u64 = 8 * 1024 * 1024;








pub struct V3Sink {
    store: Arc<V3Store>,
    id: String,
    
    
    
    
    
    
    
    extent: Extent,
    
    
    
    
    
    base: Extent,
}

impl V3Sink {
    
    
    
    
    
    
    pub fn open(store: Arc<V3Store>, id: impl Into<String>, extent: Extent) -> JsonlResult<Self> {
        let id = id.into();
        layout::validate_session_id(&id).map_err(|error| jsonl_error(&id, error))?;
        Ok(Self {
            store,
            id,
            extent,
            base: Extent::default(),
        })
    }

    pub fn id(&self) -> &str {
        &self.id
    }

    
    
    
    
    
    
    pub fn commit(&mut self, slots: &[Vec<u8>], commit: &[u8], frames: u64) -> JsonlResult<Extent> {
        if frames != self.extent.frames + slots.len() as u64 + 1 {
            return Err(JsonlError::corrupt(
                self.id.as_str(),
                0,
                "commit frame count does not match the batch",
            ));
        }
        let lines: Vec<&[u8]> = slots
            .iter()
            .map(Vec::as_slice)
            .chain(std::iter::once(commit))
            .collect();
        if lines.iter().any(|line| line.len() > seglog::MAX_FRAME) {
            return Err(JsonlError::corrupt(
                self.id.as_str(),
                0,
                "frame exceeds MAX_FRAME",
            ));
        }
        
        
        let mut batch = Vec::with_capacity(lines.len());
        for line in &lines {
            batch.push(
                runtime_store::runtime_frame_from_line(line)
                    .map_err(|error| store_error(&self.id, error))?,
            );
        }
        let covered = self
            .store
            .append_frames(&self.id, &batch)
            .map_err(|error| jsonl_error(&self.id, error))?;
        
        
        
        self.extent.offset = covered;
        self.extent.frames += slots.len() as u64 + 1;
        Ok(self.extent)
    }

    
    
    
    
    
    
    
    
    pub fn sync(&mut self) -> JsonlResult<()> {
        Ok(())
    }

    
    pub fn extent(&self) -> Extent {
        self.extent
    }

    
    
    
    
    pub fn checkpoint_due(&self, force: bool) -> bool {
        let frames = self.extent.frames.saturating_sub(self.base.frames);
        let bytes = self.extent.offset.saturating_sub(self.base.offset);
        if force {
            frames > 0 || bytes > 0
        } else {
            frames >= CKPT_FRAMES || bytes >= CKPT_BYTES
        }
    }

    
    
    
    
    
    
    
    pub fn mark_checkpoint(&mut self, covered: Option<Extent>) {
        self.base = covered.unwrap_or_default();
    }
}







fn jsonl_error(id: &str, error: V3Error) -> JsonlError {
    match error {
        V3Error::Io(error) => JsonlError::io(error),
        other => JsonlError::corrupt(id, 0, other.to_string()),
    }
}



fn store_error(id: &str, error: StoreError) -> JsonlError {
    match error {
        StoreError::Jsonl(error) => error,
        StoreError::Io(error) => JsonlError::io(error),
        other => JsonlError::corrupt(id, 0, other.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;
    use std::sync::Arc;

    use serde_json::{Value, json};
    use tempfile::TempDir;

    use super::super::runtime_store;
    use super::super::session::V3Store;
    use super::super::session::test_support::test_store;
    use super::super::V3StoreApi;
    use super::V3Sink;
    use crate::storage::jsonl::{
        delta::Change,
        layout,
        record::{EventRecord, Extent, LineWriter, Record},
        seglog,
        segment::PValue,
        session::{self, Publisher, SessionActor, load},
    };

    const ID: &str = "s";
    
    
    const LARGE: usize = 3 * 1024;

    
    
    
    
    
    
    fn batches() -> Vec<(Vec<Vec<u8>>, Vec<u8>, u64)> {
        let seeded = vec![
            Record::Delta {
                c: 1,
                changes: vec![
                    set(json!("s"), "id"),
                    set(json!("queued"), "status"),
                    set(json!("first"), "title"),
                    set(json!("2026-11-17T00:00:00Z"), "updatedAt"),
                ],
            },
            event(1, "run_started", "running", json!("run-1"), "00:01"),
        ];
        let followed = vec![
            Record::Delta {
                c: 2,
                changes: vec![
                    set(json!("second"), "title"),
                    set(json!("x".repeat(LARGE)), "notes"),
                ],
            },
            event(2, "run_finished", "completed", Value::Null, "00:02"),
        ];
        let mut encoded = Vec::new();
        let mut total = 0;
        for (index, records) in [seeded, followed].into_iter().enumerate() {
            let commit = index as u64 + 1;
            total += records.len() as u64 + 1;
            let slots = records
                .iter()
                .map(|record| serde_json::to_vec(record).expect("a record encodes"))
                .collect();
            let boundary =
                session::encode_commit(commit, total, &mut LineWriter::new()).expect("commit");
            encoded.push((slots, boundary, total));
        }
        encoded
    }

    fn set(value: Value, field: &str) -> Change {
        Change::Set {
            path: vec!["projection".into(), "session".into(), field.into()],
            value,
        }
    }

    fn event(sequence: u64, kind: &str, status: &str, run: Value, clock: &str) -> Record {
        Record::Event(EventRecord {
            s: sequence,
            r: "run-1".into(),
            k: kind.into(),
            p: json!({
                "schema": 1,
                "chunk": { "type": kind },
                "state": {
                    "status": status,
                    "activeRunId": run,
                    "pendingResumeToken": Value::Null,
                    "blockedReason": Value::Null,
                    "updatedAt": format!("2026-11-17T{clock}:00Z"),
                },
            }),
        })
    }

    
    fn write_jsonl(root: &Path) -> Extent {
        let dir = layout::session_dir(root, ID).expect("session dir");
        let mut publisher = Publisher::open(&dir, 0, Extent::default()).expect("jsonl publisher");
        let mut extent = Extent::default();
        for (slots, commit, frames) in batches() {
            extent = publisher
                .commit(&slots, &commit, frames)
                .expect("jsonl commit");
        }
        extent
    }

    
    fn write_v3(store: &Arc<V3Store>) -> Extent {
        let mut sink = V3Sink::open(Arc::clone(store), ID, Extent::default()).expect("v3 sink");
        let mut extent = Extent::default();
        for (slots, commit, frames) in batches() {
            extent = sink.commit(&slots, &commit, frames).expect("v3 commit");
        }
        extent
    }

    
    fn jsonl_records(root: &Path) -> Vec<Record> {
        let dir = layout::session_dir(root, ID).expect("session dir");
        let path = load::log_path(&layout::segment_dir(&dir.join(layout::EVENTS_DIR), 0));
        let mut records = Vec::new();
        seglog::visit_complete_from(&path, 0, |_, bytes| {
            records.push(serde_json::from_slice::<Record>(bytes)?);
            Ok(())
        })
        .expect("jsonl log scan");
        records
    }

    
    fn v3_records(store: &V3Store) -> Vec<Record> {
        runtime_store::records_of(&store.frames(ID).expect("v3 frames")).expect("record frames")
    }

    
    
    
    
    
    
    
    
    
    
    fn snapshot(actor: &SessionActor) -> Value {
        json!({
            "state": serde_json::to_value(&actor.state).expect("state"),
            "header": actor.header.to_json(),
            "projection": actor
                .projection
                .as_ref()
                .expect("seeded projection")
                .to_json(),
            "commit": actor.commit,
            "durable_commit": actor.durable_commit,
            "checkpoint_commit": actor.checkpoint_commit,
            "control": serde_json::to_value(&actor.control).expect("control"),
            "queue": serde_json::to_value(&actor.queue).expect("queue"),
            "receipts": actor.receipts.len(),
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
        })
    }

    
    
    
    
    
    
    
    
    
    
    fn replay_through_jsonl(root: &Path, records: &[Record]) -> load::Loaded {
        let dir = layout::session_dir(root, ID).expect("oracle session dir");
        let mut publisher = Publisher::open(&dir, 0, Extent::default()).expect("oracle publisher");
        let mut slots: Vec<Vec<u8>> = Vec::new();
        for record in records {
            match record {
                Record::Commit { n, .. } => {
                    let commit = serde_json::to_vec(record).expect("commit encodes");
                    publisher
                        .commit(&slots, &commit, *n)
                        .expect("oracle commit");
                    slots.clear();
                }
                other => slots.push(serde_json::to_vec(other).expect("record encodes")),
            }
        }
        assert!(
            slots.is_empty(),
            "the sequence has to end at a commit frame"
        );
        load::load(root, ID).expect("oracle load")
    }

    #[test]
    fn both_sinks_store_the_same_records_and_replay_to_the_same_actor() {
        let jsonl_root = TempDir::new().expect("jsonl root");
        let oracle_root = TempDir::new().expect("oracle root");
        let v3_root = TempDir::new().expect("v3 root");
        let store = test_store(&v3_root.path().join("v3"));

        let jsonl_extent = write_jsonl(jsonl_root.path());
        let v3_extent = write_v3(&store);

        let written = jsonl_records(jsonl_root.path());
        let stored = v3_records(&store);

        
        let written: Vec<Value> = written
            .iter()
            .map(|record| serde_json::to_value(record).expect("record"))
            .collect();
        let stored: Vec<Value> = stored
            .iter()
            .map(|record| serde_json::to_value(record).expect("record"))
            .collect();
        assert_eq!(written.len(), stored.len(), "same number of records");
        
        assert_eq!(written.len(), 6, "2 + 1 frames per batch");
        for (index, (left, right)) in written.iter().zip(&stored).enumerate() {
            assert_eq!(left, right, "record {index} differs between the sinks");
        }

        
        
        
        
        assert_eq!(jsonl_extent.frames, v3_extent.frames);
        assert_eq!(jsonl_extent.frames, 6);
        assert_eq!(
            v3_extent.offset,
            store.log_covered(ID).expect("log coverage")
        );

        
        
        let commits = |records: &[Record]| {
            records
                .iter()
                .filter(|record| matches!(record, Record::Commit { .. }))
                .count()
        };
        let loaded = load::load(jsonl_root.path(), ID).expect("jsonl load");
        assert_eq!(commits(&jsonl_records(jsonl_root.path())), 2);
        assert_eq!(commits(&v3_records(&store)), 2);
        assert_eq!(loaded.replayed_commits, 2);

        
        let from_jsonl = SessionActor::from_loaded(loaded, 128);
        let from_v3 = SessionActor::from_loaded(
            replay_through_jsonl(oracle_root.path(), &v3_records(&store)),
            128,
        );
        assert_eq!(snapshot(&from_jsonl), snapshot(&from_v3));

        
        assert_eq!(from_jsonl.commit, 2);
        assert_eq!(from_jsonl.events.len(), 2);
        let projection = from_jsonl.projection.as_ref().expect("projection");
        
        assert_eq!(projection.cursor, 2);
        assert_eq!(
            projection.session.get("title").and_then(PValue::as_str),
            Some("second")
        );
        assert_eq!(
            projection.session.get("notes").and_then(PValue::as_str),
            Some("x".repeat(LARGE).as_str())
        );

        
        
        let row = |records: &[Record]| {
            serde_json::to_value(
                session::list_row_from_records(jsonl_root.path(), ID, records).expect("list row"),
            )
            .expect("row")
        };
        assert_eq!(
            row(&jsonl_records(jsonl_root.path())),
            row(&v3_records(&store))
        );
    }

    #[test]
    fn both_sinks_reject_a_batch_that_disagrees_with_its_frame_count() {
        let jsonl_root = TempDir::new().expect("jsonl root");
        let v3_root = TempDir::new().expect("v3 root");
        let store = test_store(&v3_root.path().join("v3"));
        let dir = layout::session_dir(jsonl_root.path(), ID).expect("session dir");
        let mut publisher = Publisher::open(&dir, 0, Extent::default()).expect("publisher");
        let mut sink = V3Sink::open(Arc::clone(&store), ID, Extent::default()).expect("sink");

        let (slots, commit, frames) = batches().remove(0);
        let error = publisher
            .commit(&slots, &commit, frames + 1)
            .expect_err("the jsonl publisher refuses the batch");
        assert!(error.to_string().contains("does not match the batch"));
        let error = sink
            .commit(&slots, &commit, frames + 1)
            .expect_err("the v3 sink refuses the batch");
        assert!(error.to_string().contains("does not match the batch"));

        
        assert_eq!(publisher.extent, Extent::default());
        assert_eq!(sink.extent(), Extent::default());
        assert!(store.frames(ID).expect("frames").is_empty());
    }

    #[test]
    fn both_sinks_reject_a_frame_above_max_frame() {
        let jsonl_root = TempDir::new().expect("jsonl root");
        let v3_root = TempDir::new().expect("v3 root");
        let store = test_store(&v3_root.path().join("v3"));
        let dir = layout::session_dir(jsonl_root.path(), ID).expect("session dir");
        let mut publisher = Publisher::open(&dir, 0, Extent::default()).expect("publisher");
        let mut sink = V3Sink::open(Arc::clone(&store), ID, Extent::default()).expect("sink");

        let huge = vec![b'x'; seglog::MAX_FRAME + 1];
        let commit = session::encode_commit(1, 2, &mut LineWriter::new()).expect("commit");
        for error in [
            publisher
                .commit(std::slice::from_ref(&huge), &commit, 2)
                .expect_err("jsonl refuses the frame"),
            sink.commit(std::slice::from_ref(&huge), &commit, 2)
                .expect_err("v3 refuses the frame"),
        ] {
            assert!(error.to_string().contains("MAX_FRAME"), "{error}");
        }
        assert_eq!(publisher.extent, Extent::default());
        assert_eq!(sink.extent(), Extent::default());
    }
}
