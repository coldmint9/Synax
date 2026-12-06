






pub(crate) mod checkpoint;
pub mod load;
pub mod receipt_ring;
mod replay;
pub mod retention;
pub mod state;
pub use state::Tx;
#[cfg(test)]
mod process_lease_tests;
pub mod sync;
#[cfg(test)]
mod tests;

use std::collections::VecDeque;
use std::sync::{Arc, OnceLock, Weak};

use arc_swap::ArcSwap;
use parking_lot::Mutex;

use super::error::{JsonlError, JsonlResult};
use super::file::AppendFile;
use super::layout;
use super::record::{Extent, IndexRecord, LineWriter, ListRecord, Record, SnapshotCond};
use super::segment::PValue;
use crate::runtime::actor::StreamEvent;
use crate::runtime::session_types::ControlState;


pub const EVENT_WINDOW: u64 = 4096;


pub const RECEIPT_RING: usize = 8192;

pub const RECEIPT_TTL_MS: u64 = 24 * 60 * 60 * 1000;






pub const STREAM_RECEIPT_DISK_RING: usize = 256;

pub const STREAM_RECEIPT_DISK_RING_ENV: &str = "SYNAX_RUNTIME_STREAM_RECEIPT_DISK_RING";

pub fn stream_receipt_disk_ring() -> usize {
    parse_stream_receipt_disk_ring(std::env::var(STREAM_RECEIPT_DISK_RING_ENV).ok().as_deref())
}

fn parse_stream_receipt_disk_ring(raw: Option<&str>) -> usize {
    raw.and_then(|value| value.trim().parse::<usize>().ok())
        .filter(|value| *value > 0)
        .unwrap_or(STREAM_RECEIPT_DISK_RING)
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or_default()
}


#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommittedEvent {
    pub sequence: u64,
    pub run_id: String,
    pub kind: String,
    
    
    pub payload: Arc<[u8]>,
}


pub struct Lake {
    pub state: SnapshotCond,
    pub header: Arc<PValue>,
    pub projection: Arc<super::segment::Projection>,
    pub projection_ready: bool,
    pub queue: Arc<crate::runtime::input_queue::QueueState>,
    pub control: Arc<ControlState>,
    pub ui_gen: u64,
    
    
    
    pub ui_bytes: Arc<OnceLock<Vec<u8>>>,
    
    
    pub events: Arc<VecDeque<CommittedEvent>>,
    pub first_retained: u64,
}

impl Lake {
    pub fn snapshot_events(&self, after: u64) -> Vec<StreamEvent> {
        self.events
            .iter()
            .filter(|event| event.sequence > after)
            .map(|event| StreamEvent {
                sequence: event.sequence,
                run_id: event.run_id.clone(),
                kind: event.kind.clone(),
                payload: event.payload.to_vec(),
                ephemeral: false,
            })
            .collect()
    }
}


pub struct SessionActor {
    pub id: String,
    pub state: SnapshotCond,
    pub header: PValue,
    pub queue: crate::runtime::input_queue::QueueState,
    pub control: ControlState,
    pub projection: Option<super::segment::Projection>,
    pub events: VecDeque<CommittedEvent>,
    pub receipts: std::collections::HashMap<(String, String), StoredReceipt>,
    
    pub stream_ring: receipt_ring::ReceiptRing,
    pub subscribers: Vec<tokio::sync::mpsc::Sender<Arc<StreamEvent>>>,
    pub files: SessionSink,
    pub commit: u64,
    
    pub durable_commit: u64,
    
    pub summary_commit: u64,
    pub checkpoint_commit: u64,
    pub checkpoint_at: std::time::Instant,
    
    
    
    pub retain_from_segment: Option<u64>,
    pub ui_gen: u64,
    pub subscribers_capacity: usize,
    
    pub active_runs: std::collections::HashMap<String, serde_json::Value>,
    pub activated_runs: std::collections::HashSet<String>,
    
    pub cell: Option<Weak<SessionHandleCell>>,
    pub terminated_runs: std::collections::HashSet<String>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct StoredReceipt {
    pub fingerprint: ReceiptFingerprint,
    
    
    #[serde(with = "super::checkpoint::bytes")]
    pub result: Vec<u8>,
    pub at: u64,
}











#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(transparent)]
pub struct ReceiptFingerprint(Option<String>);

impl ReceiptFingerprint {
    pub fn known(value: impl Into<String>) -> Self {
        Self(Some(value.into()))
    }

    pub fn aged() -> Self {
        Self(None)
    }

    pub fn as_known(&self) -> Option<&str> {
        self.0.as_deref()
    }
}

impl PartialEq<String> for ReceiptFingerprint {
    fn eq(&self, other: &String) -> bool {
        self.0.as_ref().is_none_or(|known| known == other)
    }
}

impl PartialEq<&str> for ReceiptFingerprint {
    fn eq(&self, other: &&str) -> bool {
        self.0.as_ref().is_none_or(|known| known == other)
    }
}





pub fn parse_append_key(request_id: &str) -> Option<(&str, u64)> {
    let rest = request_id.strip_prefix("append:")?;
    let (producer_id, sequence) = rest.rsplit_once(':')?;
    if producer_id.is_empty() {
        return None;
    }
    Some((producer_id, sequence.parse().ok()?))
}






pub struct Publisher {
    pub segment: u64,
    pub log: AppendFile,
    pub extent: Extent,
    failed: bool,
}

impl Publisher {
    pub fn open(session_dir: &std::path::Path, segment: u64, extent: Extent) -> JsonlResult<Self> {
        let dir = layout::segment_dir(&session_dir.join(layout::EVENTS_DIR), segment);
        Ok(Self {
            segment,
            log: AppendFile::open_committed(&dir.join(layout::LOG_FILE), extent.offset)?,
            extent,
            failed: false,
        })
    }

    
    pub fn sync(&mut self) -> JsonlResult<()> {
        self.log.sync()
    }

    
    
    
    
    
    pub fn commit(&mut self, slots: &[Vec<u8>], commit: &[u8], frames: u64) -> JsonlResult<Extent> {
        if self.failed {
            return Err(super::error::JsonlError::corrupt(
                self.log.path(),
                0,
                "writer requires reopen after failed rollback",
            ));
        }
        if frames != self.extent.frames + slots.len() as u64 + 1 {
            return Err(super::error::JsonlError::corrupt(
                self.log.path(),
                0,
                "commit frame count does not match the batch",
            ));
        }
        let before = self.extent;
        
        
        for bytes in slots
            .iter()
            .map(Vec::as_slice)
            .chain(std::iter::once(commit))
        {
            if bytes.len() > super::seglog::MAX_FRAME {
                return Err(super::error::JsonlError::corrupt(
                    self.log.path(),
                    0,
                    "frame exceeds MAX_FRAME",
                ));
            }
        }
        let result = (|| {
            for slot in slots {
                self.log.append(slot)?;
                self.extent.frames += 1;
                self.extent.offset += 4 + slot.len() as u64;
            }
            self.log.append(commit)?;
            self.extent.frames += 1;
            self.extent.offset += 4 + commit.len() as u64;
            
            
            
            
            self.log.maybe_seal(
                &super::seglog::blocklog::EVENTS,
                super::file::CompressionPolicy::from_env(),
            )?;
            
            
            Ok(())
        })();
        if let Err(error) = result {
            self.failed = true;
            self.log.truncate(before.offset)?;
            self.extent = before;
            self.failed = false;
            return Err(error);
        }
        Ok(self.extent)
    }
}








pub enum SessionSink {
    Jsonl(Publisher),
    V3(crate::storage::v3::sink::V3Sink),
}

impl SessionSink {
    
    pub fn commit(&mut self, slots: &[Vec<u8>], commit: &[u8], frames: u64) -> JsonlResult<Extent> {
        match self {
            Self::Jsonl(publisher) => publisher.commit(slots, commit, frames),
            Self::V3(sink) => sink.commit(slots, commit, frames),
        }
    }

    
    pub fn sync(&mut self) -> JsonlResult<()> {
        match self {
            Self::Jsonl(publisher) => publisher.sync(),
            Self::V3(sink) => sink.sync(),
        }
    }

    
    pub fn extent(&self) -> Extent {
        match self {
            Self::Jsonl(publisher) => publisher.extent,
            Self::V3(sink) => sink.extent(),
        }
    }

    
    
    
    
    
    pub fn jsonl(&self) -> Option<&Publisher> {
        match self {
            Self::Jsonl(publisher) => Some(publisher),
            Self::V3(_) => None,
        }
    }

    
    pub fn jsonl_mut(&mut self) -> Option<&mut Publisher> {
        match self {
            Self::Jsonl(publisher) => Some(publisher),
            Self::V3(_) => None,
        }
    }

    
    pub fn segment(&self) -> u64 {
        self.jsonl().map_or(0, |publisher| publisher.segment)
    }
}


pub struct SessionHandleCell {
    pub(crate) checkpoint_lock: Mutex<()>,
    pub id: String,
    pub actor: Arc<Mutex<SessionActor>>,
    pub lake: Arc<ArcSwap<Lake>>,
    pub root: Arc<std::path::PathBuf>,
}


#[derive(Clone)]
pub struct SessionHandle {
    pub id: String,
    pub actor: Arc<Mutex<SessionActor>>,
    pub lake: Arc<ArcSwap<Lake>>,
    pub root: Arc<std::path::PathBuf>,
    pub cell: Option<Arc<SessionHandleCell>>,
}

impl SessionHandle {
    pub fn session_dir(&self) -> std::path::PathBuf {
        layout::session_dir(&self.root, &self.id).expect("the id was validated at open")
    }

    pub fn cell(&self) -> &Arc<SessionHandleCell> {
        self.cell.as_ref().expect("a handle is attached at open")
    }

    pub fn read(&self) -> arc_swap::Guard<Arc<Lake>> {
        self.lake.load()
    }

    
    pub fn read_full(&self) -> Arc<Lake> {
        self.lake.load_full()
    }

    pub fn snapshot(&self) -> crate::runtime::actor::SessionSnapshot {
        self.snapshot_of(&self.read())
    }

    pub fn snapshot_of(&self, lake: &Lake) -> crate::runtime::actor::SessionSnapshot {
        crate::runtime::actor::SessionSnapshot {
            session_id: self.id.clone(),
            epoch: lake.state.epoch,
            revision: lake.state.revision,
            active_run_id: lake.state.active_run_id.clone(),
            cursor: lake.state.cursor,
            retained_from: lake.state.retained_from,
        }
    }

    
    
    pub fn publish(&self, actor: &mut SessionActor) {
        actor.ui_gen += 1;
        self.lake.store(Arc::new(Lake {
            state: actor.state.clone(),
            header: Arc::new(actor.header.clone()),
            projection: Arc::new(actor.projection.clone().unwrap_or_default()),
            projection_ready: actor.projection.is_some(),
            queue: Arc::new(actor.queue.clone()),
            control: Arc::new(actor.control.clone()),
            ui_gen: actor.ui_gen,
            ui_bytes: Arc::new(OnceLock::new()),
            events: Arc::new(actor.events.clone()),
            first_retained: actor.state.retained_from,
        }));
    }

    
    
    pub fn publish_control(&self, actor: &SessionActor) {
        let previous = self.read();
        self.lake.store(Arc::new(Lake {
            state: actor.state.clone(),
            header: previous.header.clone(),
            projection: previous.projection.clone(),
            projection_ready: previous.projection_ready,
            queue: previous.queue.clone(),
            control: Arc::new(actor.control.clone()),
            ui_gen: previous.ui_gen,
            
            ui_bytes: previous.ui_bytes.clone(),
            events: previous.events.clone(),
            first_retained: previous.first_retained,
        }));
    }
}


pub fn push_event(actor: &mut SessionActor, event: CommittedEvent) {
    let sequence = event.sequence;
    actor.events.push_back(event);
    let retained = sequence.saturating_sub(EVENT_WINDOW) + 1;
    while actor
        .events
        .front()
        .is_some_and(|first| first.sequence < retained)
    {
        actor.events.pop_front();
    }
    actor.state.retained_from = retained;
}


pub fn fan_out(actor: &mut SessionActor, event: StreamEvent) {
    let shared = Arc::new(event);
    actor
        .subscribers
        .retain(|subscriber| subscriber.try_send(shared.clone()).is_ok());
}


pub fn index_row(actor: &SessionActor) -> IndexRecord {
    IndexRecord {
        s: actor.id.clone(),
        c: actor.commit,
        d: actor.files.segment(),
        so: actor.files.extent().offset,
        sf: actor.files.extent().frames,
        u: updated_at(actor),
        h: actor.header.to_json(),
        m: actor.files.extent().offset,
        state: actor.state.clone(),
        deleted: false,
    }
}

pub fn list_row(actor: &SessionActor) -> ListRecord {
    let mut header = super::store::list_projection::persistent_summary(&actor.header);
    if let Some(header) = header.as_object_mut() {
        let pending = actor
            .control
            .permissions
            .iter()
            .filter(|permission| {
                permission["action"] == "ask" && permission["resolvedAt"].is_null()
            })
            .count();
        header.insert("pendingPermissionCount".into(), serde_json::json!(pending));
        header.insert(
            "runtimeRecoveryRequired".into(),
            serde_json::json!(recovery_required(actor)),
        );
    }
    ListRecord {
        s: actor.id.clone(),
        u: updated_at(actor),
        h: header,
        del: false,
    }
}
















pub fn list_row_from_records(
    root: &std::path::Path,
    id: &str,
    records: &[Record],
) -> JsonlResult<ListRecord> {
    let mut document = super::delta::document(
        &SnapshotCond::default(),
        &load::empty_projection(),
        &ControlState::default(),
        &crate::runtime::input_queue::QueueState::default(),
    );
    let mut changes: Vec<super::delta::Change> = Vec::new();
    let mut events: Vec<serde_json::Value> = Vec::new();
    for record in records {
        match record {
            Record::Delta { changes: patch, .. } => changes.extend(patch.iter().cloned()),
            Record::Event(event) => events.push(event.p["state"].clone()),
            
            
            Record::Commit { .. } => {
                super::delta::apply(root, &mut document, &changes)?;
                changes.clear();
                
                
                for state in events.drain(..) {
                    fold_event_state(&mut document["projection"]["session"], &state);
                }
            }
            _ => {}
        }
    }
    
    
    list_row_from_document(root, id, &document, &[])
}











pub fn list_row_from_document(
    root: &std::path::Path,
    id: &str,
    document: &serde_json::Value,
    events: &[serde_json::Value],
) -> JsonlResult<ListRecord> {
    let Some(projection) = document
        .get("projection")
        .and_then(|value| value.get("session"))
    else {
        return Err(JsonlError::corrupt(
            root,
            0,
            format!("{id}: projection document has no session"),
        ));
    };
    let mut session = projection.clone();
    for state in events {
        fold_event_state(&mut session, state);
    }
    let mut header =
        super::store::list_projection::persistent_summary(&PValue::from_json(&session));
    if let Some(fields) = header.as_object_mut() {
        let pending = document["control"]["permissions"]
            .as_array()
            .map_or(0, |items| {
                items
                    .iter()
                    .filter(|item| item["action"] == "ask" && item["resolvedAt"].is_null())
                    .count()
            });
        fields.insert("pendingPermissionCount".into(), serde_json::json!(pending));
        fields.insert(
            "runtimeRecoveryRequired".into(),
            serde_json::json!(
                session["activeRunId"].is_string()
                    || document["state"]["active_run_id"].is_string()
                    || matches!(
                        session["status"].as_str(),
                        Some("running" | "stopping" | "queued")
                    )
                    || !document["control"]["runtimeControl"].is_null()
                    || (document["control"]["executionLease"].is_object()
                        && document["control"]["executionLease"]["closed"] != true)
                    || document["control"]["processLeases"]
                        .as_array()
                        .is_some_and(|leases| !leases.is_empty())
            ),
        );
    }
    Ok(ListRecord {
        s: id.to_owned(),
        u: session["updatedAt"].as_str().unwrap_or_default().to_owned(),
        h: header,
        del: false,
    })
}


const EVENT_STATE_FIELDS: [&str; 5] = [
    "status",
    "activeRunId",
    "pendingResumeToken",
    "blockedReason",
    "updatedAt",
];

fn fold_event_state(session: &mut serde_json::Value, state: &serde_json::Value) {
    for key in EVENT_STATE_FIELDS {
        session[key] = state[key].clone();
    }
}

pub fn recovery_required(actor: &SessionActor) -> bool {
    actor.state.active_run_id.is_some()
        || actor
            .header
            .get("activeRunId")
            .and_then(PValue::as_str)
            .is_some()
        || matches!(
            actor.header.get("status").and_then(PValue::as_str),
            Some("running" | "stopping" | "queued")
        )
        || actor.control.runtime_control.is_some()
        || !actor.control.process_leases.is_empty()
        || actor
            .control
            .execution_lease
            .as_ref()
            .is_some_and(|lease| !lease.closed)
}

fn updated_at(actor: &SessionActor) -> String {
    actor
        .header
        .get("updatedAt")
        .and_then(PValue::as_str)
        .unwrap_or_default()
        .to_owned()
}


pub fn encode_commit(commit: u64, frames: u64, writer: &mut LineWriter) -> JsonlResult<Vec<u8>> {
    Ok(writer
        .line(&Record::Commit {
            c: commit,
            n: frames,
        })
        .to_vec())
}

impl SessionActor {
    
    pub fn from_loaded(loaded: load::Loaded, subscribers_capacity: usize) -> Self {
        let projection_ready = loaded.header.is_object();
        Self {
            id: String::new(),
            state: loaded.state,
            header: loaded.projection.session.clone(),
            queue: loaded.queue,
            control: loaded.control,
            projection: if projection_ready {
                Some(loaded.projection)
            } else {
                None
            },
            events: loaded.events,
            receipts: loaded.receipts,
            stream_ring: loaded.stream_ring,
            subscribers: Vec::new(),
            files: SessionSink::Jsonl(loaded.files),
            commit: loaded.commit,
            durable_commit: loaded.commit,
            summary_commit: 0,
            checkpoint_commit: loaded.checkpoint_commit,
            checkpoint_at: std::time::Instant::now(),
            retain_from_segment: None,
            ui_gen: 0,
            subscribers_capacity,
            active_runs: std::collections::HashMap::new(),
            activated_runs: std::collections::HashSet::new(),
            cell: None,
            terminated_runs: std::collections::HashSet::new(),
        }
    }
}


pub fn backlog(
    lake: &Lake,
    after: u64,
    limit_bytes: usize,
) -> Result<Vec<StreamEvent>, crate::runtime::actor::RuntimeError> {
    if after > lake.state.cursor {
        return Err(crate::runtime::actor::RuntimeError::InvalidCommand(
            "subscription cursor is ahead of session".into(),
        ));
    }
    if after.saturating_add(1) < lake.state.retained_from {
        return Err(crate::runtime::actor::RuntimeError::CursorExpired {
            after,
            retained_from: lake.state.retained_from,
        });
    }
    let events = lake.snapshot_events(after);
    let last = events.last().map(|event| event.sequence).unwrap_or(after);
    if last < lake.state.cursor
        || events
            .iter()
            .map(|event| event.payload.len())
            .sum::<usize>()
            > limit_bytes
    {
        return Err(crate::runtime::actor::RuntimeError::Backpressure);
    }
    Ok(events)
}

#[cfg(test)]
mod row_document_tests {
    use super::*;

    
    
    
    #[test]
    fn an_unfolded_event_state_becomes_the_rows_session_fields() {
        let mut document = super::super::delta::document(
            &SnapshotCond::default(),
            &load::empty_projection(),
            &ControlState::default(),
            &crate::runtime::input_queue::QueueState::default(),
        );
        document["projection"]["session"] = serde_json::json!({
            "id": "ars_doc",
            "updatedAt": "2026-11-17T00:00:00Z",
            "status": "queued",
        });
        let state = serde_json::json!({
            "status": "running",
            "activeRunId": "run-1",
            "pendingResumeToken": null,
            "blockedReason": null,
            "updatedAt": "2026-11-17T00:00:09Z",
        });
        let root = std::env::temp_dir().join(format!("synax-row-doc-{}", uuid::Uuid::new_v4()));
        let row = list_row_from_document(&root, "ars_doc", &document, &[state]).expect("row");
        assert_eq!(row.s, "ars_doc");
        
        
        assert_eq!(row.u, "2026-11-17T00:00:09Z");
        assert_eq!(row.h["status"], serde_json::json!("running"));
        assert_eq!(row.h["activeRunId"], serde_json::json!("run-1"));
        assert_eq!(
            row.h["updatedAt"],
            serde_json::json!("2026-11-17T00:00:09Z")
        );
        assert_eq!(
            row.h["runtimeRecoveryRequired"],
            serde_json::json!(true),
            "an active run needs recovery"
        );
        assert_eq!(row.h["pendingPermissionCount"], serde_json::json!(0));
    }

    #[test]
    fn a_document_without_a_session_projection_is_refused() {
        let root = std::env::temp_dir().join("synax-row-doc-missing");
        let error = list_row_from_document(&root, "ars_doc", &serde_json::json!({}), &[])
            .expect_err("no projection");
        assert!(
            error
                .to_string()
                .contains("projection document has no session")
        );
    }
}
