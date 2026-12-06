






use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::runtime::actor::{
    PendingEvent, RunAdmission, RuntimeError, SessionSnapshot, StreamAppendReceipt, StreamEvent,
};
use crate::runtime::session_types::{ActivationReceipt, FinishReceipt};
use crate::storage::jsonl::segment::{PValue, Projection};

use super::super::session::{now_ms, state::Tx};
use super::goal_timing;
use crate::runtime::session_types::append_fingerprint;
use crate::storage::jsonl::session::{ReceiptFingerprint, SessionActor, SessionHandle};

const MAX_EVENT_BYTES: usize = 1024 * 1024 - 8192;
const MAX_REQUEST_BYTES: usize = 512 * 1024;



fn settles_the_same_run(fingerprint: &ReceiptFingerprint, run_id: &str) -> bool {
    fingerprint
        .as_known()
        .and_then(|known| serde_json::from_str::<(String, String)>(known).ok())
        .is_some_and(|(saved_run, _status)| saved_run == run_id)
}

pub fn value_to_bytes(value: &Value) -> Result<Vec<u8>, RuntimeError> {
    serde_json::to_vec(value).map_err(|error| RuntimeError::InvalidCommand(error.to_string()))
}

pub fn parse_json(bytes: &[u8]) -> Result<Value, RuntimeError> {
    if bytes.is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_slice(bytes)
        .map_err(|_| RuntimeError::InvalidCommand("invalid JSON body".into()))
}

pub fn snapshot_of(
    state: &crate::storage::jsonl::record::SnapshotCond,
    session_id: &str,
) -> SessionSnapshot {
    SessionSnapshot {
        session_id: session_id.to_owned(),
        epoch: state.epoch,
        revision: state.revision,
        active_run_id: state.active_run_id.clone(),
        cursor: state.cursor,
        retained_from: state.retained_from,
    }
}

pub fn ensure_epoch(
    state: &crate::storage::jsonl::record::SnapshotCond,
    epoch: u64,
) -> Result<(), RuntimeError> {
    if epoch == state.epoch {
        Ok(())
    } else {
        Err(RuntimeError::StaleEpoch {
            expected: state.epoch,
            actual: epoch,
        })
    }
}

pub fn ensure_revision(
    state: &crate::storage::jsonl::record::SnapshotCond,
    revision: u64,
) -> Result<(), RuntimeError> {
    if revision == state.revision {
        Ok(())
    } else {
        Err(RuntimeError::RevisionConflict {
            expected: revision,
            actual: state.revision,
        })
    }
}

pub fn required_string<'a>(value: &'a Value, key: &str) -> Result<&'a str, RuntimeError> {
    value[key]
        .as_str()
        .filter(|item| !item.is_empty())
        .ok_or_else(|| RuntimeError::InvalidCommand(format!("{key} is required")))
}

pub fn set_projection_state(
    projection: &mut Projection,
    status: &str,
    active_run_id: Option<&str>,
    pending_resume_token: Option<&str>,
    blocked_reason: Option<&str>,
    updated_at: &str,
) {
    projection
        .session
        .set("status", PValue::String(status.to_owned()));
    projection.session.set(
        "activeRunId",
        active_run_id.map_or(PValue::Null, |id| PValue::String(id.to_owned())),
    );
    projection.session.set(
        "pendingResumeToken",
        pending_resume_token.map_or(PValue::Null, |token| PValue::String(token.to_owned())),
    );
    projection.session.set(
        "blockedReason",
        blocked_reason.map_or(PValue::Null, |reason| PValue::String(reason.to_owned())),
    );
    projection
        .session
        .set("updatedAt", PValue::String(updated_at.to_owned()));
}

impl SessionHandle {
    
    
    pub fn record_state(&self) -> Result<Vec<u8>, RuntimeError> {
        let lake = self.read();
        if !lake.projection_ready {
            return Err(RuntimeError::ProjectionMissing);
        }
        let mut state = serde_json::Map::with_capacity(5);
        let value_or_null = |key: &str| {
            lake.projection
                .session
                .get(key)
                .map(PValue::to_json)
                .unwrap_or(serde_json::Value::Null)
        };
        for key in [
            "status",
            "activeRunId",
            "pendingResumeToken",
            "blockedReason",
            "updatedAt",
        ] {
            state.insert(key.to_owned(), value_or_null(key));
        }
        serde_json::to_vec(&state)
            .map_err(|error| RuntimeError::StorageUnavailable(error.to_string()))
    }

    
    pub fn ui_snapshot(&self) -> Result<Vec<u8>, RuntimeError> {
        let lake = self.read();
        if !lake.projection_ready {
            return Err(RuntimeError::ProjectionMissing);
        }
        
        
        if let Some(cached) = lake.ui_bytes.get() {
            return Ok(cached.clone());
        }
        let bytes = lake.projection.encode()?;
        let _ = lake.ui_bytes.set(bytes.clone());
        Ok(bytes)
    }

    pub fn exists_projection(&self) -> bool {
        self.read().projection_ready
    }

    
    pub fn seed(&self, session: &[u8]) -> Result<Vec<u8>, RuntimeError> {
        let seed = crate::runtime::projection::UiSnapshot::seed(&self.id, session)?;
        let mut actor = self.actor.lock();
        if actor.state.cursor != 0
            || actor.state.revision != 0
            || actor.state.active_run_id.is_some()
        {
            return Err(RuntimeError::ProjectionMigrationRequired);
        }
        let projection = Projection::from_snapshot(&seed);
        let bytes = projection.encode()?;
        let queue = projection.queue();
        let tx = Tx {
            epoch: actor.state.epoch,
            revision: actor.state.revision,
            cursor: actor.state.cursor,
            header: Some(projection.session.clone()),
            queue: Some(queue),
            projection,
            ..Default::default()
        };
        actor.write(self, tx)?;
        actor.sync()?;
        Ok(bytes)
    }
}

impl SessionActor {
    
    pub fn run_admission(
        &mut self,
        handle: &SessionHandle,
        request_id: &str,
        body_hash: &str,
        run_id: &str,
        epoch: u64,
        expected_revision: u64,
        queue_item: &[u8],
        run_json: &[u8],
    ) -> Result<RunAdmission, RuntimeError> {
        let queue_item = if queue_item.is_empty() {
            None
        } else {
            Some(parse_json(queue_item)?)
        };
        let run_document = if run_json.is_empty() {
            None
        } else {
            let document = parse_json(run_json)?;
            if document["id"].as_str() != Some(run_id)
                || document["sessionId"].as_str() != Some(&self.id)
                || document["status"] != "queued"
                || document["startedAt"].as_str().is_none()
            {
                return Err(RuntimeError::InvalidCommand(
                    "admission requires a queued run document with matching identity".into(),
                ));
            }
            Some(document)
        };
        if let Some(saved) = self.receipt("admit", request_id) {
            if saved.fingerprint != body_hash {
                return Err(RuntimeError::RequestConflict);
            }
            let mut admission: RunAdmission = serde_json::from_slice(&saved.result)
                .map_err(|error| RuntimeError::StorageUnavailable(error.to_string()))?;
            admission.reused = true;
            return Ok(admission);
        }
        ensure_epoch(&self.state, epoch)?;
        ensure_revision(&self.state, expected_revision)?;
        let projection = self
            .projection
            .clone()
            .ok_or(RuntimeError::ProjectionMissing)?;
        
        
        
        
        
        
        let mut settled_control = self.control.clone();
        let mut control_dirty = false;
        if let Some(marker) = settled_control.runtime_control.clone() {
            if !stale_stop_fence(&self.state, &projection, &settled_control, &marker) {
                return Err(RuntimeError::SessionBusy);
            }
            tracing::warn!(
                event = "runtime.stale_stop_fence_reclaimed",
                session_id = %self.id,
                run_id = marker["runId"].as_str().unwrap_or_default(),
                "Retired a stop fence whose run had already settled"
            );
            settled_control.runtime_control = None;
            control_dirty = true;
        }
        if let Some(expected) = run_document
            .as_ref()
            .and_then(|run| run["metadata"]["runtime"]["workspaceBindingRevision"].as_u64())
        {
            let metadata = projection
                .session
                .get("sessionMetadata")
                .map(PValue::to_json)
                .unwrap_or(Value::Null);
            if metadata["backend"]["workspaceBindingRevision"]
                .as_u64()
                .unwrap_or(0)
                != expected
            {
                return Err(RuntimeError::InvalidCommand(
                    "workspace binding changed while preparing the run; retry".into(),
                ));
            }
        }
        
        
        
        
        let mut epoch = self.state.epoch;
        let mut reclaimed = None;
        if self.state.active_run_id.is_some() {
            
            
            if self.control.execution_lease.as_ref().is_some_and(|lease| {
                !lease.closed && self.state.active_run_id.as_deref() == Some(lease.run_id.as_str())
            }) {
                return Err(RuntimeError::SessionBusy);
            }
            let abandoned =
                reclaimable_run(&self.state, &projection).ok_or(RuntimeError::SessionBusy)?;
            epoch = epoch
                .checked_add(1)
                .ok_or_else(|| RuntimeError::InvalidCommand("epoch overflow".into()))?;
            if let Some(lease) = settled_control
                .execution_lease
                .as_mut()
                .filter(|lease| lease.run_id == abandoned)
            {
                lease.closed = true;
            }
            settled_control
                .permissions
                .retain(|item| item["action"] == "ask" && item["resolvedAt"].is_null());
            settled_control.interactions.retain(|item| {
                item["consumedAt"].is_null()
                    && (item["status"] == "pending" || !item["response"].is_null())
            });
            control_dirty = true;
            reclaimed = Some(abandoned);
        } else if self
            .control
            .execution_lease
            .as_ref()
            .is_some_and(|lease| !lease.closed)
        {
            
            
            
            
            settled_control.execution_lease.as_mut().unwrap().closed = true;
            control_dirty = true;
            epoch = epoch
                .checked_add(1)
                .ok_or_else(|| RuntimeError::InvalidCommand("epoch overflow".into()))?;
        }
        if projection.pending_queue_input.is_some() {
            return Err(RuntimeError::InvalidCommand(
                "previous input delivery requires recovery before admission".into(),
            ));
        }
        let mut tx = Tx {
            cursor: self.state.cursor,
            revision: self.state.revision + 1,
            epoch,
            projection,
            control: control_dirty.then_some(settled_control),
            ..Default::default()
        };
        let mut queue_event = None;
        if let Some(item) = queue_item.as_ref() {
            let id = crate::runtime::input_queue::item_id(item)?;
            let mut queue = tx.projection.queue();
            let persisted = queue
                .items
                .iter()
                .find(|entry| entry["id"].as_str() == Some(id))
                .ok_or_else(|| {
                    RuntimeError::InvalidCommand("queued input no longer exists".into())
                })?;
            if persisted != item {
                return Err(RuntimeError::RequestConflict);
            }
            queue.apply("consume", &json!({"id": id, "runId": run_id}))?;
            queue.delivery = None;
            tx.projection.set_queue(&queue);
            tx.queue = Some(queue.clone());
            tx.cursor += 1;
            let payload = json!({"schema":1,
                "chunk":{"type":"input_queue_changed","sessionId":self.id,"queueSize":queue.items.len(),"forceInjectItemId":queue.force_inject_item_id,"queueRevision":queue.revision},
                "state":{"status":tx.projection.session.get("status").map(PValue::to_json),"activeRunId":tx.projection.session.get("activeRunId").map(PValue::to_json),"pendingResumeToken":tx.projection.session.get("pendingResumeToken").map(PValue::to_json),"blockedReason":tx.projection.session.get("blockedReason").map(PValue::to_json),"updatedAt":tx.projection.session.get("updatedAt").map(PValue::to_json)}
            });
            tx.projection.apply(
                tx.cursor,
                run_id,
                &PendingEvent {
                    kind: "input_queue_changed".into(),
                    payload: value_to_bytes(&payload)?,
                },
            )?;
            queue_event = Some(StreamEvent {
                sequence: tx.cursor,
                run_id: run_id.to_owned(),
                kind: "input_queue_changed".into(),
                payload: value_to_bytes(&payload)?,
                ephemeral: false,
            });
        }
        tx.projection.admitted(run_id);
        if let Some(document) = run_document.clone() {
            tx.projection.run = PValue::from_json(&document);
        }
        tx.active_run_id = Some(Some(run_id.to_owned()));
        tx.revision = tx.revision.max(self.state.revision + 1);
        tx.epoch = epoch;
        let admission = RunAdmission {
            session_id: self.id.clone(),
            run_id: run_id.to_owned(),
            epoch,
            revision: tx.revision,
            reused: false,
            queue_event: queue_event.clone(),
        };
        tx.events.extend(queue_event.clone());
        tx.fan_out.extend(queue_event);
        tx.header = Some(tx.projection.session.clone());
        tx.receipt = Some((
            "admit".into(),
            request_id.to_owned(),
            body_hash.to_owned(),
            to_value(&admission)
                .map_err(|error| RuntimeError::InvalidCommand(error.to_string()))?,
        ));
        self.write(handle, tx)?;
        if let Some(abandoned) = reclaimed {
            self.activated_runs.remove(&abandoned);
            self.active_runs.remove(&abandoned);
            self.terminated_runs.insert(abandoned.clone());
            tracing::warn!(
                event = "runtime.stale_run_reclaimed",
                session_id = %self.id,
                run_id = %abandoned,
                "Reclaimed a settled run whose finish batch never committed"
            );
        }
        if let Some(document) = run_document {
            self.active_runs.insert(run_id.to_owned(), document);
        } else {
            self.active_runs.insert(run_id.to_owned(), Value::Null);
        }
        Ok(admission)
    }
}


pub(crate) fn settled_status(status: &str) -> bool {
    matches!(status, "completed" | "failed" | "cancelled")
}





fn reclaimable_run(
    state: &crate::storage::jsonl::record::SnapshotCond,
    projection: &Projection,
) -> Option<String> {
    let run_id = state.active_run_id.as_ref()?;
    let session_status = projection.session.get("status").and_then(PValue::as_str)?;
    if !settled_status(session_status) {
        return None;
    }
    if projection
        .session
        .get("pendingResumeToken")
        .is_some_and(|token| !token.is_null())
    {
        return None;
    }
    if projection.run_id() == Some(run_id.as_str())
        && !projection
            .run
            .get("status")
            .and_then(PValue::as_str)
            .is_some_and(settled_status)
    {
        return None;
    }
    Some(run_id.clone())
}








pub(super) fn stop_targets_live_run(
    state: &crate::storage::jsonl::record::SnapshotCond,
    control: &crate::runtime::session_types::ControlState,
    run_id: &str,
) -> bool {
    if control
        .execution_lease
        .as_ref()
        .is_some_and(|lease| !lease.closed && lease.run_id == run_id)
    {
        return true;
    }
    state.active_run_id.as_deref() == Some(run_id)
}






fn stale_stop_fence(
    state: &crate::storage::jsonl::record::SnapshotCond,
    projection: &Projection,
    control: &crate::runtime::session_types::ControlState,
    marker: &Value,
) -> bool {
    let Some(kind) = marker["state"].as_str() else {
        return false;
    };
    if !matches!(kind, "stopping" | "unconfirmed") {
        return false;
    }
    let run_id = marker["runId"].as_str().unwrap_or_default();
    if run_id.is_empty() {
        
        
        return state.active_run_id.is_none()
            && control
                .execution_lease
                .as_ref()
                .is_none_or(|lease| lease.closed);
    }
    if control
        .execution_lease
        .as_ref()
        .is_some_and(|lease| !lease.closed && lease.run_id == run_id)
    {
        return false;
    }
    if state.active_run_id.as_deref() != Some(run_id) {
        return true;
    }
    
    
    reclaimable_run(state, projection).is_some()
}

impl SessionActor {
    
    pub fn activate(
        &mut self,
        handle: &SessionHandle,
        request_id: &str,
        run_json: &[u8],
        epoch: u64,
        revision: u64,
    ) -> Result<ActivationReceipt, RuntimeError> {
        if request_id.is_empty() || request_id.len() > 256 || run_json.len() > MAX_REQUEST_BYTES {
            return Err(RuntimeError::InvalidCommand(
                "activation request exceeds its bounds".into(),
            ));
        }
        let mut document = parse_json(run_json)?;
        let run_id = document["id"]
            .as_str()
            .filter(|id| !id.is_empty())
            .ok_or_else(|| RuntimeError::InvalidCommand("missing run identity".into()))?
            .to_owned();
        if document["sessionId"].as_str() != Some(&self.id)
            || document["status"] != "queued"
            || document["startedAt"].as_str().is_none()
        {
            return Err(RuntimeError::InvalidCommand(
                "activation requires an admitted queued run document".into(),
            ));
        }
        let identity = hash(&(epoch, revision, &document))?;
        if let Some(saved) = self.receipt("activate", request_id) {
            if saved.fingerprint != identity {
                return Err(RuntimeError::RequestConflict);
            }
            let mut receipt: ActivationReceipt = serde_json::from_slice(&saved.result)
                .map_err(|error| RuntimeError::StorageUnavailable(error.to_string()))?;
            receipt.reused = true;
            return Ok(receipt);
        }
        ensure_epoch(&self.state, epoch)?;
        ensure_revision(&self.state, revision)?;
        if self.state.active_run_id.as_deref() != Some(&run_id) {
            return Err(RuntimeError::InvalidCommand("run is not admitted".into()));
        }
        if self.activated_runs.contains(&run_id) || self.terminated_runs.contains(&run_id) {
            return Err(RuntimeError::InvalidCommand(
                "run was already activated or finalized".into(),
            ));
        }
        if self.control.runtime_control.is_some() {
            return Err(RuntimeError::SessionBusy);
        }
        let mut control = self.control.clone();
        if let Some(identity) = document.pointer("/metadata/executionLease") {
            let lease = crate::runtime::execution::ExecutionLease::decode(&self.id, identity)?;
            if lease.run_id != run_id {
                return Err(lease.superseded("activation run identity mismatch"));
            }
            lease.assert_openable(control.execution_lease.as_ref())?;
            document["metadata"]["executionLease"] = to_value(&lease)?;
            control.execution_lease = Some(lease);
        }
        let mut active = self
            .projection
            .clone()
            .ok_or(RuntimeError::ProjectionMissing)?;
        document["status"] = json!("running");
        document["completedAt"] = Value::Null;
        let previous_session = active.session.clone();
        let mut payload = json!({"schema":1,
            "chunk":{"type":"run_activated", "run":document},
            "state":{"status":"running", "activeRunId":run_id, "pendingResumeToken":null, "blockedReason":null, "updatedAt":document["startedAt"]}
        });
        let mut pending = PendingEvent {
            kind: "run_activated".into(),
            payload: value_to_bytes(&payload)?,
        };
        active.apply(self.state.cursor + 1, &run_id, &pending)?;
        if let Some(timing) = goal_timing::reconcile(&previous_session, &mut active.session, |_| now_ms()) {
            payload["chunk"][goal_timing::KEY] = timing;
            pending.payload = value_to_bytes(&payload)?;
        }
        let mut tx = Tx {
            cursor: self.state.cursor + 1,
            revision: self.state.revision + 1,
            epoch: self.state.epoch,
            projection: active,
            control: Some(control),
            ..Default::default()
        };
        let event = StreamEvent {
            sequence: tx.cursor,
            run_id: run_id.clone(),
            kind: pending.kind,
            payload: pending.payload,
            ephemeral: false,
        };
        let snapshot = snapshot_of(&self.state, &self.id);
        let receipt = ActivationReceipt {
            snapshot: SessionSnapshot {
                cursor: tx.cursor,
                revision: tx.revision,
                ..snapshot
            },
            event: event.clone(),
            reused: false,
        };
        tx.events.push(event.clone());
        tx.fan_out.push(event);
        tx.header = Some(tx.projection.session.clone());
        tx.receipt = Some((
            "activate".into(),
            request_id.to_owned(),
            identity,
            to_value(&receipt)?,
        ));
        self.write(handle, tx)?;
        Ok(receipt)
    }

    
    pub fn finish(
        &mut self,
        handle: &SessionHandle,
        request_id: &str,
        run_id: &str,
        status: &str,
        epoch: u64,
        revision: u64,
        run_json: &[u8],
    ) -> Result<FinishReceipt, RuntimeError> {
        if request_id.is_empty() || request_id.len() > 256 {
            return Err(RuntimeError::InvalidCommand(
                "invalid completion request id".into(),
            ));
        }
        let supplied =
            crate::runtime::completion::decode_run_document(&self.id, run_id, status, run_json)?;
        
        
        
        
        let identity = serde_json::to_string(&(run_id, status))
            .map_err(|error| RuntimeError::InvalidCommand(error.to_string()))?;
        if let Some(saved) = self.receipt("finish", request_id) {
            
            
            
            
            
            
            if saved.fingerprint != identity && !settles_the_same_run(&saved.fingerprint, run_id) {
                return Err(RuntimeError::RequestConflict);
            }
            let mut receipt: FinishReceipt = serde_json::from_slice(&saved.result)
                .map_err(|error| RuntimeError::StorageUnavailable(error.to_string()))?;
            receipt.reused = true;
            return Ok(receipt);
        }
        ensure_epoch(&self.state, epoch)?;
        ensure_revision(&self.state, revision)?;
        if self.state.active_run_id.as_deref() != Some(run_id) {
            return self.finish_settled_run(
                handle,
                request_id,
                run_id,
                identity,
                supplied.as_ref(),
            );
        }
        let mut control = self.control.clone();
        if let Some(lease) = control
            .execution_lease
            .as_mut()
            .filter(|lease| lease.run_id == run_id)
        {
            if let Some(identity) = supplied
                .as_ref()
                .and_then(|run| run.pointer("/metadata/executionLease"))
            {
                let expected =
                    crate::runtime::execution::ExecutionLease::decode(&self.id, identity)?;
                if !lease.same_owner(&expected) {
                    return Err(expected.superseded("owner changed before finish"));
                }
            }
            lease.closed = true;
        }
        let mut projection = self
            .projection
            .clone()
            .ok_or(RuntimeError::ProjectionMissing)?;
        let projected_document = projection
            .run_id()
            .filter(|id| *id == run_id)
            .map(|_| projection.run.to_json());
        let previous_reason = projection
            .session
            .get("blockedReason")
            .map(PValue::to_json)
            .unwrap_or(Value::Null);
        let mut document = supplied.map(|mut final_document| {
            
            
            if let Some(live_metadata) = projected_document.as_ref()
                .and_then(|run| run["metadata"].as_object())
            {
                if final_document["metadata"].is_null() {
                    final_document["metadata"] = json!({});
                }
                if let Some(final_metadata) = final_document["metadata"].as_object_mut() {
                    for (key, value) in live_metadata {
                        if !final_metadata.contains_key(key) {
                            final_metadata.insert(key.clone(), value.clone());
                        }
                    }
                }
            }
            final_document
        }).or(projected_document).or_else(|| {
            self.active_runs
                .get(run_id)
                .and_then(|run| run.get("document").cloned())
                .filter(Value::is_object)
        });
        if let (Some(document), Some(lease)) = (
            document.as_mut(),
            control
                .execution_lease
                .as_ref()
                .filter(|lease| lease.run_id == run_id),
        ) {
            if !document["metadata"].is_object() {
                document["metadata"] = json!({});
            }
            document["metadata"]["executionLease"] = to_value(lease)?;
        }
        let mut completion =
            crate::runtime::completion::complete(run_id, status, document, previous_reason)?;
        if matches!(status, "interrupted" | "cancelled" | "failed")
            && let Some(message) = projection.take_partial_message(run_id, &completion.completed_at)
        {
            let mut payload: Value = parse_json(&completion.event.payload)?;
            payload["chunk"]["message"] = message;
            completion.event.payload = value_to_bytes(&payload)?;
        }
        control
            .permissions
            .retain(|item| item["action"] == "ask" && item["resolvedAt"].is_null());
        control.interactions.retain(|item| {
            item["consumedAt"].is_null()
                && (item["status"] == "pending" || !item["response"].is_null())
        });
        let cursor = self.state.cursor + 1;
        let previous_session = projection.session.clone();
        projection.apply(cursor, run_id, &completion.event)?;
        if let Some(timing) = goal_timing::reconcile(&previous_session, &mut projection.session, |_| {
            if completion.document.as_ref().is_some_and(|run|
                run["stopReason"] == crate::session::recovery::SESSION_RESTARTED_REASON
            ) {
                
                goal_timing::updated_at_ms(&previous_session).unwrap_or(0)
            } else {
                goal_timing::timestamp_ms(&completion.completed_at).unwrap_or_else(now_ms)
            }
        }) {
            let mut payload = parse_json(&completion.event.payload)?;
            payload["chunk"][goal_timing::KEY] = timing;
            completion.event.payload = value_to_bytes(&payload)?;
        }
        projection.session.set(
            "completedAt",
            PValue::String(completion.completed_at.clone()),
        );
        let event = StreamEvent {
            sequence: cursor,
            run_id: run_id.to_owned(),
            kind: completion.event.kind,
            payload: completion.event.payload,
            ephemeral: false,
        };
        let receipt = FinishReceipt {
            snapshot: SessionSnapshot {
                session_id: self.id.clone(),
                epoch: self.state.epoch + 1,
                revision: self.state.revision + 1,
                active_run_id: None,
                cursor,
                retained_from: cursor.saturating_sub(crate::storage::jsonl::session::EVENT_WINDOW)
                    + 1,
            },
            event: Some(event.clone()),
            reused: false,
        };
        let mut tx = Tx {
            cursor,
            revision: self.state.revision + 1,
            epoch: self.state.epoch + 1,
            projection,
            control: Some(control),
            active_run_id: Some(None),
            ..Default::default()
        };
        tx.events.push(event.clone());
        tx.fan_out.push(event);
        tx.producer_sequences = Some(Default::default());
        tx.header = Some(tx.projection.session.clone());
        tx.receipt = Some((
            "finish".into(),
            request_id.to_owned(),
            identity,
            to_value(&receipt)?,
        ));
        self.write(handle, tx)?;
        self.activated_runs.remove(run_id);
        self.terminated_runs.insert(run_id.to_owned());
        self.active_runs.remove(run_id);
        self.state.producer_sequences.clear();
        Ok(receipt)
    }

    
    
    
    
    fn finish_settled_run(
        &mut self,
        handle: &SessionHandle,
        request_id: &str,
        run_id: &str,
        identity: String,
        supplied: Option<&Value>,
    ) -> Result<FinishReceipt, RuntimeError> {
        if self.state.active_run_id.is_some() {
            return Err(RuntimeError::InvalidCommand("run is not active".into()));
        }
        let projection = self
            .projection
            .clone()
            .ok_or(RuntimeError::ProjectionMissing)?;
        
        
        
        if projection.run_id() != Some(run_id) {
            return Err(RuntimeError::InvalidCommand("run is not active".into()));
        }
        if !projection
            .run
            .get("status")
            .and_then(PValue::as_str)
            .is_some_and(|status| {
                matches!(
                    status,
                    "completed" | "failed" | "cancelled" | "interrupted" | "blocked"
                )
            })
        {
            return Err(RuntimeError::InvalidCommand("run has not settled".into()));
        }
        let mut control = self.control.clone();
        if let Some(lease) = control
            .execution_lease
            .as_mut()
            .filter(|lease| lease.run_id == run_id)
        {
            if let Some(identity) = supplied.and_then(|run| run.pointer("/metadata/executionLease"))
            {
                let expected =
                    crate::runtime::execution::ExecutionLease::decode(&self.id, identity)?;
                if !lease.same_owner(&expected) {
                    return Err(expected.superseded("owner changed before finish"));
                }
            }
            lease.closed = true;
        }
        control
            .permissions
            .retain(|item| item["action"] == "ask" && item["resolvedAt"].is_null());
        control.interactions.retain(|item| {
            item["consumedAt"].is_null()
                && (item["status"] == "pending" || !item["response"].is_null())
        });
        let cursor = self.state.cursor;
        let receipt = FinishReceipt {
            snapshot: SessionSnapshot {
                session_id: self.id.clone(),
                epoch: self.state.epoch + 1,
                revision: self.state.revision + 1,
                active_run_id: None,
                cursor,
                retained_from: cursor.saturating_sub(crate::storage::jsonl::session::EVENT_WINDOW)
                    + 1,
            },
            event: None,
            reused: false,
        };
        let mut tx = Tx {
            cursor,
            revision: self.state.revision + 1,
            epoch: self.state.epoch + 1,
            projection,
            control: Some(control),
            producer_sequences: Some(Default::default()),
            ..Default::default()
        };
        tx.header = Some(tx.projection.session.clone());
        tx.receipt = Some((
            "finish".into(),
            request_id.to_owned(),
            identity,
            to_value(&receipt).map_err(|error| RuntimeError::InvalidCommand(error.to_string()))?,
        ));
        self.write(handle, tx)?;
        self.activated_runs.remove(run_id);
        self.active_runs.remove(run_id);
        self.terminated_runs.insert(run_id.to_owned());
        self.state.producer_sequences.clear();
        Ok(receipt)
    }

    
    pub fn append(
        &mut self,
        handle: &SessionHandle,
        run_id: &str,
        producer_id: &str,
        producer_sequence: u64,
        epoch: u64,
        durability: crate::runtime::actor::Durability,
        events: Vec<PendingEvent>,
    ) -> Result<StreamAppendReceipt, RuntimeError> {
        if events.is_empty() {
            return Err(RuntimeError::InvalidCommand(
                "stream batch cannot be empty".to_owned(),
            ));
        }
        if events.len() > 256
            || events.iter().any(|event| {
                event.payload.len() + event.kind.len() + run_id.len() > MAX_EVENT_BYTES
            })
        {
            return Err(RuntimeError::InvalidCommand(
                "stream batch exceeds event or frame budget".into(),
            ));
        }
        if durability == crate::runtime::actor::Durability::Ephemeral {
            return Err(RuntimeError::InvalidCommand(
                "ephemeral events are published live and never persisted".into(),
            ));
        }
        let fingerprint = append_fingerprint(
            &self.id,
            run_id,
            producer_id,
            producer_sequence,
            epoch,
            durability,
            &events,
        );
        let key = append_key(producer_id, producer_sequence);
        if let Some(saved) = self.receipt("stream", &key) {
            if saved.fingerprint != fingerprint {
                return Err(RuntimeError::RequestConflict);
            }
            let mut receipt: StreamAppendReceipt = serde_json::from_slice(&saved.result)
                .map_err(|error| RuntimeError::StorageUnavailable(error.to_string()))?;
            receipt.reused = true;
            return Ok(receipt);
        }
        
        
        let _ = &key;
        ensure_epoch(&self.state, epoch)?;
        if self.state.active_run_id.as_deref() != Some(run_id) {
            return Err(RuntimeError::InvalidCommand("run is not active".into()));
        }
        let expected = self
            .state
            .producer_sequences
            .get(producer_id)
            .copied()
            .unwrap_or(0)
            + 1;
        if producer_sequence < expected {
            return Err(RuntimeError::ProducerSequenceReplay {
                expected,
                actual: producer_sequence,
            });
        }
        if producer_sequence > expected {
            return Err(RuntimeError::ProducerSequenceGap {
                expected,
                actual: producer_sequence,
            });
        }
        let projection = self
            .projection
            .clone()
            .ok_or(RuntimeError::ProjectionMissing)?;
        let first = self.state.cursor + 1;
        let mut tx = Tx {
            cursor: self.state.cursor,
            revision: self.state.revision,
            epoch: self.state.epoch,
            projection,
            ..Default::default()
        };
        let tracks_goal = goal_timing::goal_status(&tx.projection.session).is_some();
        for mut pending in events {
            let previous_session = tracks_goal.then(|| tx.projection.session.clone());
            tx.cursor += 1;
            tx.projection.apply(tx.cursor, run_id, &pending)?;
            if let Some(before) = previous_session
                && let Some(timing) = goal_timing::reconcile(&before, &mut tx.projection.session, |session| {
                    goal_timing::updated_at_ms(session).unwrap_or_else(now_ms)
                })
            {
                let mut payload = parse_json(&pending.payload)?;
                payload["chunk"][goal_timing::KEY] = timing;
                pending.payload = value_to_bytes(&payload)?;
            }
            tx.events.push(StreamEvent {
                sequence: tx.cursor,
                run_id: run_id.to_owned(),
                kind: pending.kind,
                payload: pending.payload,
                ephemeral: false,
            });
        }
        tx.fan_out = tx.events.clone();
        let mut producer_sequences = self.state.producer_sequences.clone();
        producer_sequences.insert(producer_id.to_owned(), producer_sequence);
        tx.header = Some(tx.projection.session.clone());
        let receipt = StreamAppendReceipt {
            reused: false,
            session_id: self.id.clone(),
            run_id: run_id.to_owned(),
            first_sequence: first,
            last_sequence: tx.cursor,
            epoch: self.state.epoch,
        };
        tx.receipt = Some((
            "stream".into(),
            append_key(producer_id, producer_sequence),
            fingerprint,
            to_value(&receipt)?,
        ));
        tx.producer_sequences = Some(producer_sequences);
        self.write(handle, tx)?;
        Ok(receipt)
    }
}

fn append_key(producer_id: &str, producer_sequence: u64) -> String {
    format!("append:{producer_id}:{producer_sequence}")
}

pub fn hash(value: &impl serde::Serialize) -> Result<String, RuntimeError> {
    let bytes = serde_json::to_vec(value)
        .map_err(|error| RuntimeError::InvalidCommand(error.to_string()))?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}

fn to_value(value: &impl serde::Serialize) -> Result<Value, RuntimeError> {
    serde_json::to_value(value).map_err(|error| RuntimeError::InvalidCommand(error.to_string()))
}
