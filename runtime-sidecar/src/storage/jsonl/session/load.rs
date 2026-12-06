





use super::{CommittedEvent, EVENT_WINDOW, Publisher, StoredReceipt};
use crate::runtime::{
    actor::{PendingEvent, StreamEvent},
    input_queue::QueueState,
    session_types::ControlState,
};
use crate::storage::jsonl::{
    delta,
    error::{JsonlError, JsonlResult},
    layout,
    record::{Extent, Record, SnapshotCond},
    seglog,
    segment::Projection,
};
use serde_json::Value;
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};

pub struct Loaded {
    pub state: SnapshotCond,
    pub header: Value,
    pub projection: Projection,
    pub control: ControlState,
    pub queue: QueueState,
    pub events: VecDeque<CommittedEvent>,
    pub receipts: HashMap<(String, String), StoredReceipt>,
    
    pub stream_ring: super::receipt_ring::ReceiptRing,
    pub files: Publisher,
    pub commit: u64,
    pub checkpoint_commit: u64,
    pub replayed_commits: usize,
}

pub fn log_path(segment_dir: &Path) -> std::path::PathBuf {
    segment_dir.join(layout::LOG_FILE)
}

pub fn load(root: &Path, session_id: &str) -> JsonlResult<Loaded> {
    let dir = layout::session_dir(root, session_id)?;
    let segments = dir.join(layout::EVENTS_DIR);
    let directories = segment_directories(&segments)?;
    let newest = directories.last().copied().unwrap_or(0);
    let snapshot = super::checkpoint::read(&dir, session_id);
    let resume = snapshot
        .as_ref()
        .map(|saved| (saved.segment, saved.extent()));
    
    
    let newest_start = resume
        .filter(|(segment, _)| *segment == newest)
        .map_or_else(Extent::default, |(_, extent)| extent);
    let extent = committed_extent(&layout::segment_dir(&segments, newest), newest_start)?;
    let (stream_ring, recovered_receipts) = super::receipt_ring::ReceiptRing::open(
        &dir.join(super::receipt_ring::FILE),
        super::stream_receipt_disk_ring(),
    )?;
    let mut loaded = Loaded {
        state: SnapshotCond {
            epoch: 1,
            retained_from: 1,
            ..Default::default()
        },
        header: Value::Null,
        projection: empty_projection(),
        control: ControlState::default(),
        queue: QueueState::default(),
        events: VecDeque::new(),
        receipts: HashMap::new(),
        stream_ring,
        commit: 0,
        checkpoint_commit: 0,
        replayed_commits: 0,
        files: Publisher::open(&dir, newest, extent)?,
    };
    
    
    
    
    let adopt_leading_gap = snapshot.is_none();
    if let Some(saved) = snapshot {
        saved.restore(&mut loaded);
    }
    for segment in directories {
        if resume.is_some_and(|(saved, _)| segment < saved) {
            continue;
        }
        let start = resume
            .filter(|(saved, _)| segment == *saved)
            .map_or_else(Extent::default, |(_, extent)| extent);
        replay_segment(
            root,
            &layout::segment_dir(&segments, segment),
            start,
            session_id,
            adopt_leading_gap,
            &mut loaded,
        )?;
    }
    
    
    recover_stream_receipts(&mut loaded, recovered_receipts)?;
    seal(&mut loaded, session_id);
    Ok(loaded)
}








fn recover_stream_receipts(
    loaded: &mut Loaded,
    recovered: Vec<super::super::record::ReceiptRecord>,
) -> JsonlResult<()> {
    for record in recovered {
        if super::now_ms().saturating_sub(record.at) >= super::RECEIPT_TTL_MS {
            continue;
        }
        loaded.receipts.insert(
            (record.sc, record.id),
            StoredReceipt {
                fingerprint: super::ReceiptFingerprint::known(record.f),
                result: serde_json::to_vec(&record.r)?,
                at: record.at,
            },
        );
    }
    Ok(())
}




pub(crate) fn empty_loaded_v3(root: &Path, id: &str) -> JsonlResult<Loaded> {
    empty_loaded_with(
        root,
        id,
        super::receipt_ring::ReceiptRing::in_memory(super::stream_receipt_disk_ring()),
        Vec::new(),
    )
}

fn empty_loaded_with(
    root: &Path,
    id: &str,
    stream_ring: super::receipt_ring::ReceiptRing,
    recovered_receipts: Vec<crate::storage::jsonl::record::ReceiptRecord>,
) -> JsonlResult<Loaded> {
    let dir = layout::session_dir(root, id)?;
    let mut loaded = Loaded {
        state: SnapshotCond {
            epoch: 1,
            retained_from: 1,
            ..Default::default()
        },
        header: Value::Null,
        projection: empty_projection(),
        control: ControlState::default(),
        queue: QueueState::default(),
        events: VecDeque::new(),
        receipts: HashMap::new(),
        stream_ring,
        commit: 0,
        checkpoint_commit: 0,
        replayed_commits: 0,
        files: Publisher::open(&dir, 0, Extent::default())?,
    };
    
    
    
    recover_stream_receipts(&mut loaded, recovered_receipts)?;
    Ok(loaded)
}














pub(crate) struct Replay {
    root: PathBuf,
    dir: PathBuf,
    id: String,
    adopt_leading_gap: bool,
    batch: Batch,
    loaded: Loaded,
    records: u64,
}

impl Replay {
    pub(crate) fn begin(
        root: &Path,
        id: &str,
        adopt_leading_gap: bool,
        frames: u64,
        loaded: Loaded,
    ) -> JsonlResult<Self> {
        Ok(Self {
            root: root.to_path_buf(),
            dir: layout::session_dir(root, id)?,
            id: id.to_owned(),
            adopt_leading_gap,
            batch: Batch {
                frames,
                ..Batch::default()
            },
            loaded,
            records: frames,
        })
    }

    
    pub(crate) fn push(&mut self, record: Record) -> JsonlResult<()> {
        let at = self.records;
        self.records += 1;
        apply_record(
            &self.root,
            &self.dir,
            at,
            &self.id,
            self.adopt_leading_gap,
            &mut self.batch,
            &mut self.loaded,
            record,
        )
    }

    
    pub(crate) fn records(&self) -> u64 {
        self.records
    }

    
    
    
    pub(crate) fn into_loaded(self) -> Loaded {
        self.loaded
    }

    pub(crate) fn finish(mut self) -> JsonlResult<Loaded> {
        seal(&mut self.loaded, &self.id);
        Ok(self.loaded)
    }
}



fn seal(loaded: &mut Loaded, session_id: &str) {
    loaded.projection.ensure_session_id(session_id);
    loaded.header = loaded.projection.session.to_json();
    while loaded.receipts.len() > super::RECEIPT_RING {
        let Some(oldest) = loaded
            .receipts
            .iter()
            .min_by_key(|(_, value)| value.at)
            .map(|(key, _)| key.clone())
        else {
            break;
        };
        loaded.receipts.remove(&oldest);
    }
    loaded.state.header = None;
    loaded.state.retained_from = loaded
        .events
        .front()
        .map_or(loaded.state.cursor + 1, |event| event.sequence);
}


fn committed_extent(dir: &Path, start: Extent) -> JsonlResult<Extent> {
    let mut frames = start.frames;
    let mut extent = start;
    seglog::visit_complete_from(&log_path(dir), start.offset, |offset, bytes| {
        frames += 1;
        if let Record::Commit { n, .. } = serde_json::from_slice::<Record>(bytes)? {
            if n != frames {
                return Err(JsonlError::corrupt(
                    dir,
                    offset,
                    "commit frame count regressed",
                ));
            }
            extent = Extent {
                offset: offset + bytes.len() as u64 + 4,
                frames,
            };
        }
        Ok(())
    })?;
    Ok(extent)
}






#[derive(Default)]
struct Batch {
    frames: u64,
    commit: Option<u64>,
    changes: Vec<delta::Change>,
    receipts: Vec<super::super::record::ReceiptRecord>,
    events: Vec<StreamEvent>,
}

fn replay_segment(
    root: &Path,
    dir: &Path,
    start: Extent,
    session_id: &str,
    adopt_leading_gap: bool,
    loaded: &mut Loaded,
) -> JsonlResult<()> {
    let mut batch = Batch {
        frames: start.frames,
        ..Default::default()
    };
    seglog::visit_complete_from(&log_path(dir), start.offset, |offset, bytes| {
        apply_record(
            root,
            dir,
            offset,
            session_id,
            adopt_leading_gap,
            &mut batch,
            loaded,
            serde_json::from_slice::<Record>(bytes)?,
        )
    })?;
    Ok(())
}







fn apply_record(
    root: &Path,
    dir: &Path,
    offset: u64,
    session_id: &str,
    adopt_leading_gap: bool,
    batch: &mut Batch,
    loaded: &mut Loaded,
    record: Record,
) -> JsonlResult<()> {
    batch.frames += 1;
    match record {
        Record::Delta { c, changes } => {
            if batch.commit.is_some_and(|known| known != c) {
                return Err(JsonlError::corrupt(
                    dir,
                    offset,
                    "batch delta commit mismatch",
                ));
            }
            batch.commit = Some(c);
            batch.changes.extend(changes);
        }
        Record::CompactReceipt(receipt) => batch.receipts.push(receipt),
        Record::Event(event) => {
            let payload = serde_json::to_vec(&event.p)?;
            batch.events.push(StreamEvent {
                sequence: event.s,
                run_id: event.r,
                kind: event.k,
                payload,
                ephemeral: false,
            });
        }
        Record::Commit { c, n } => {
            if batch.commit.is_some_and(|known| known != c) {
                return Err(JsonlError::corrupt(dir, offset, "batch commit id mismatch"));
            }
            batch.commit = None;
            if n != batch.frames {
                return Err(JsonlError::corrupt(
                    dir,
                    offset,
                    "commit frame count regressed",
                ));
            }
            if c <= loaded.commit {
                return Err(JsonlError::corrupt(
                    dir,
                    offset,
                    "commit sequence regressed",
                ));
            }
            if adopt_leading_gap
                && loaded.events.is_empty()
                && let Some(first) = batch.events.first()
                && first.sequence != loaded.projection.cursor + 1
            {
                
                
                
                
                let cursor = first.sequence.saturating_sub(1);
                loaded.projection.adopt_after_gap(session_id, cursor);
                loaded.state.cursor = cursor;
            }
            for event in &batch.events {
                let pending = PendingEvent {
                    kind: event.kind.clone(),
                    payload: event.payload.clone(),
                };
                loaded
                    .projection
                    .apply(event.sequence, &event.run_id, &pending)?;
            }
            super::replay::apply_changes(root, loaded, &batch.changes)?;
            batch.changes.clear();
            
            
            for event in &mut batch.events {
                let mut payload: Value = serde_json::from_slice(&event.payload)?;
                if payload
                    .as_object_mut()
                    .and_then(|map| map.remove("controlRef"))
                    == Some(Value::Bool(true))
                {
                    payload["chunk"]["control"] = serde_json::to_value(&loaded.control)?;
                    event.payload = serde_json::to_vec(&payload)?;
                }
            }
            for receipt in batch.receipts.drain(..) {
                if super::now_ms().saturating_sub(receipt.at) >= super::RECEIPT_TTL_MS {
                    continue;
                }
                let result = expand_receipt(
                    root,
                    &receipt,
                    &loaded.control,
                    &loaded.queue,
                    &batch.events,
                )?;
                loaded.receipts.insert(
                    (receipt.sc, receipt.id),
                    StoredReceipt {
                        fingerprint: super::ReceiptFingerprint::known(receipt.f),
                        result: serde_json::to_vec(&result)?,
                        at: receipt.at,
                    },
                );
            }
            while loaded.receipts.len() > super::RECEIPT_RING {
                let Some(oldest) = loaded
                    .receipts
                    .iter()
                    .min_by_key(|(_, value)| value.at)
                    .map(|(key, _)| key.clone())
                else {
                    break;
                };
                loaded.receipts.remove(&oldest);
            }
            for event in batch.events.drain(..) {
                loaded.events.push_back(CommittedEvent {
                    sequence: event.sequence,
                    run_id: event.run_id,
                    kind: event.kind,
                    payload: std::sync::Arc::from(event.payload),
                });
                while loaded.events.len() as u64 > EVENT_WINDOW {
                    loaded.events.pop_front();
                }
            }
            loaded.commit = c;
            loaded.replayed_commits += 1;
        }
        _ => {
            return Err(JsonlError::corrupt(
                dir,
                offset,
                "unexpected session record",
            ));
        }
    }
    Ok(())
}

fn expand_receipt(
    root: &Path,
    receipt: &super::super::record::ReceiptRecord,
    control: &ControlState,
    queue: &QueueState,
    events: &[StreamEvent],
) -> JsonlResult<Value> {
    let control = if receipt.r.get("controlChanges").is_some() {
        serde_json::to_value(control)?
    } else {
        Value::Null
    };
    let queue = if receipt.r.get("currentQueue").is_some() {
        serde_json::to_value(queue)?
    } else {
        Value::Null
    };
    delta::expand_receipt(root, receipt.r.clone(), &control, &queue, events)
}

pub fn segment_directories(dir: &Path) -> JsonlResult<Vec<u64>> {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(JsonlError::io(error)),
    };
    let mut dirs: Vec<u64> = entries
        .filter_map(Result::ok)
        .filter(|e| e.path().is_dir())
        .filter_map(|e| e.file_name().to_str().and_then(|n| n.parse().ok()))
        .collect();
    dirs.sort_unstable();
    Ok(dirs)
}

pub fn empty_projection() -> Projection {
    Projection::default()
}
