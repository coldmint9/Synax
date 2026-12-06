use super::{CommittedEvent, SessionActor, SessionHandle, StoredReceipt};
use crate::{
    runtime::{input_queue::QueueState, projection::UiSnapshot, session_types::ControlState},
    storage::jsonl::{
        JsonlResult,
        checkpoint::{self, Position},
        layout,
        record::{Extent, SnapshotCond},
        segment::Projection,
    },
};
use serde::{Deserialize, Serialize};
use std::{
    collections::VecDeque,
    path::Path,
    sync::Arc,
};

pub const FILE: &str = "runtime-checkpoint.bin";

#[derive(Serialize, Deserialize)]
pub struct Snapshot<E = Vec<Event>, R = Vec<((String, String), StoredReceipt)>> {
    pub id: String,
    pub segment: u64,
    pub position: Position,
    pub frames: u64,
    pub commit: u64,
    pub state: SnapshotCond,
    pub projection: UiSnapshot,
    pub control: ControlState,
    pub queue: QueueState,
    events: E,
    receipts: R,
}

#[derive(Serialize, Deserialize)]
pub(crate) struct Event {
    pub(crate) sequence: u64,
    pub(crate) run_id: String,
    pub(crate) kind: String,
    #[serde(with = "checkpoint::bytes")]
    pub(crate) payload: Vec<u8>,
}

impl Event {
    
    
    
    
    pub(crate) fn from_committed(event: &CommittedEvent) -> Self {
        Self {
            sequence: event.sequence,
            run_id: event.run_id.clone(),
            kind: event.kind.clone(),
            payload: event.payload.to_vec(),
        }
    }
}



#[derive(Serialize)]
struct EventRef<'a> {
    sequence: u64,
    run_id: &'a str,
    kind: &'a str,
    #[serde(serialize_with = "checkpoint::bytes::serialize")]
    payload: &'a [u8],
}

impl Snapshot {
    pub fn extent(&self) -> Extent {
        Extent {
            offset: self.position.offset,
            frames: self.frames,
        }
    }
    pub fn restore(self, loaded: &mut super::load::Loaded) {
        restore(
            loaded,
            self.commit,
            self.state,
            self.projection,
            self.control,
            self.queue,
            self.events,
            self.receipts,
        );
    }
}







#[allow(clippy::too_many_arguments)]
pub(crate) fn restore(
    loaded: &mut super::load::Loaded,
    commit: u64,
    state: SnapshotCond,
    projection: UiSnapshot,
    control: ControlState,
    queue: QueueState,
    events: Vec<Event>,
    receipts: Vec<((String, String), StoredReceipt)>,
) {
    loaded.commit = commit;
    loaded.checkpoint_commit = commit;
    loaded.state = state;
    loaded.header = projection.session.clone();
    loaded.projection = Projection::from_snapshot(&projection);
    loaded.control = control;
    loaded.queue = queue;
    loaded.events = events
        .into_iter()
        .map(|event| CommittedEvent {
            sequence: event.sequence,
            run_id: event.run_id,
            kind: event.kind,
            payload: Arc::from(event.payload),
        })
        .collect::<VecDeque<_>>();
    
    
    
    loaded.receipts.extend(
        receipts
            .into_iter()
            .filter(|(_, receipt)| {
                super::now_ms().saturating_sub(receipt.at) < super::RECEIPT_TTL_MS
            }),
    );
}



pub fn read(directory: &Path, id: &str) -> Option<Snapshot> {
    let path = directory.join(FILE);
    read_one(&path, directory, id)
        .or_else(|| read_one(&checkpoint::backup_path(&path), directory, id))
}

fn read_one(path: &Path, directory: &Path, id: &str) -> Option<Snapshot> {
    let saved: Snapshot = checkpoint::read(path)?;
    if saved.id != id || saved.projection.session["id"] != id {
        return None;
    }
    let segment = layout::segment_dir(&directory.join(layout::EVENTS_DIR), saved.segment);
    
    
    if !saved.position.valid_log(&segment.join(layout::LOG_FILE)) {
        return None;
    }
    Some(saved)
}




#[derive(Clone, Copy, Debug)]
pub struct Published {
    pub segment: u64,
    pub commit: u64,
}









#[cfg(test)]
pub fn save(handle: &SessionHandle, force: bool) -> JsonlResult<Option<Published>> {
    save_hooked(handle, force, &mut |_| {})
}





pub(crate) fn save_hooked(
    handle: &SessionHandle,
    force: bool,
    after_publish: &mut dyn FnMut(&SessionHandle),
) -> JsonlResult<Option<Published>> {
    save_with(handle, force, checkpoint::Pending::stage, after_publish)
}

fn save_with(
    handle: &SessionHandle,
    force: bool,
    stage: impl FnOnce(checkpoint::Pending) -> JsonlResult<checkpoint::Staged>,
    after_publish: &mut dyn FnMut(&SessionHandle),
) -> JsonlResult<Option<Published>> {
    
    
    let gate = &handle.cell().checkpoint_lock;
    let _gate = if force {
        gate.lock()
    } else {
        let Some(guard) = gate.try_lock() else {
            return Ok(None);
        };
        guard
    };
    let prepared = {
        let mut actor = handle.actor.lock();
        prepare(&handle.root, &mut actor, force)?
    };
    let Some(prepared) = prepared else {
        return Ok(None);
    };
    let published = Published {
        segment: prepared.segment,
        commit: prepared.commit,
    };
    let staged = stage(prepared.pending)?;
    let file = handle.session_dir().join(FILE);
    
    
    
    let _ = checkpoint::link_backup(&file);
    staged.publish()?;
    
    
    let _ = checkpoint::link_first_backup(&file);
    
    
    after_publish(handle);
    let mut actor = handle.actor.lock();
    actor.checkpoint_commit = published.commit;
    actor.checkpoint_at = std::time::Instant::now();
    
    
    
    if actor
        .retain_from_segment
        .is_some_and(|anchor| published.segment >= anchor)
    {
        actor.retain_from_segment = None;
    }
    Ok(Some(published))
}

struct Prepared {
    pending: checkpoint::Pending,
    commit: u64,
    
    
    segment: u64,
}

fn prepare(root: &Path, actor: &mut SessionActor, force: bool) -> JsonlResult<Option<Prepared>> {
    if layout::deletion_marker(root, &actor.id).try_exists()? {
        return Ok(None);
    }
    
    
    let anchored = actor.retain_from_segment.is_some();
    if !actor.header.is_object()
        
        
        || (!anchored && actor.commit == actor.checkpoint_commit)
        || (!force
            && !anchored
            && (actor.commit.saturating_sub(actor.checkpoint_commit) < 128
                || actor.checkpoint_at.elapsed().as_secs() < 30))
    {
        return Ok(None);
    }
    
    
    actor.sync()?;
    
    
    
    let Some(log) = actor.files.jsonl() else {
        return Ok(None);
    };
    let directory = layout::session_dir(root, &actor.id)?;
    let position = Position::capture_log(log.log.path(), actor.files.extent().offset)?;
    let snapshot = Snapshot {
        id: actor.id.clone(),
        segment: actor.files.segment(),
        position,
        frames: actor.files.extent().frames,
        commit: actor.commit,
        state: actor.state.clone(),
        projection: serde_json::from_value(
            actor
                .projection
                .as_ref()
                .expect("seeded projection")
                .to_json(),
        )?,
        control: actor.control.clone(),
        queue: actor.queue.clone(),
        events: actor
            .events
            .iter()
            .map(|event| EventRef {
                sequence: event.sequence,
                run_id: &event.run_id,
                kind: &event.kind,
                payload: &event.payload,
            })
            .collect::<Vec<_>>(),
        receipts: actor.receipts.iter().collect::<Vec<_>>(),
    };
    Ok(Some(Prepared {
        pending: checkpoint::Pending::new(directory.join(FILE), &snapshot)?,
        commit: actor.commit,
        segment: actor.files.segment(),
    }))
}

#[cfg(test)]
mod tests;
