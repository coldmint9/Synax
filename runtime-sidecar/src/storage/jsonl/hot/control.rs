







use serde_json::{Value, json};

use crate::runtime::actor::{ControlCommandReceipt, PendingEvent, RuntimeError, StreamEvent};
use crate::runtime::execution::ExecutionLease;
use crate::runtime::input_queue::QueueState;
use crate::runtime::session_types::QueueMutationReceipt;
use crate::storage::jsonl::segment::{PValue, Projection};

use super::super::session::state::Tx;
use super::super::session::{SessionActor, SessionHandle};
use super::goal_timing;
use super::ops::{
    ensure_epoch, ensure_revision, settled_status, snapshot_of, stop_targets_live_run,
};
use super::ops::{hash, parse_json, required_string, set_projection_state, value_to_bytes};


pub const RECEIPT_FREE: [&str; 3] = ["read", "read_current", "execution_check"];

const MAX_REQUEST_BYTES: usize = 512 * 1024;

fn to_value(value: &impl serde::Serialize) -> Result<Value, RuntimeError> {
    serde_json::to_value(value).map_err(|error| RuntimeError::InvalidCommand(error.to_string()))
}

fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339()
}









fn reclaimable_settled_run(
    projection: &Projection,
    control: &crate::runtime::session_types::ControlState,
    active_run_id: Option<&str>,
) -> bool {
    let Some(run_id) = active_run_id else {
        return false;
    };
    if projection.run_id() != Some(run_id) {
        return false;
    }
    if !projection
        .run
        .get("status")
        .and_then(PValue::as_str)
        .is_some_and(settled_status)
    {
        return false;
    }
    if projection
        .session
        .get("activeRunId")
        .is_some_and(|value| !PValue::is_null(value))
    {
        return false;
    }
    control
        .execution_lease
        .as_ref()
        .is_none_or(|lease| lease.closed || lease.run_id != run_id)
}

impl SessionHandle {
    
    pub(crate) fn record_context_usage(
        &self,
        run_id: &str,
        mut usage: Value,
    ) -> Result<Option<Value>, RuntimeError> {
        let mut actor = self.actor.lock();
        if actor.state.active_run_id.as_deref() != Some(run_id) {
            return Ok(None);
        }
        let epoch = actor.state.epoch;
        let revision = actor.state.revision;
        let step_id = required_string(&usage, "stepId")?;
        let request_id = format!("context-usage:{step_id}");
        let mut patch = json!({"sessionMetadata": {}});
        if usage["limit"].is_null() {
            usage["limit"] = actor
                .projection
                .as_ref()
                .and_then(|projection| projection.session.get("sessionMetadata"))
                .and_then(|metadata| metadata.get("contextLimit"))
                .map(PValue::to_json)
                .filter(|limit| limit.as_u64().is_some_and(|limit| limit > 0))
                .unwrap_or(Value::Null);
        } else {
            patch["sessionMetadata"]["contextLimit"] = usage["limit"].clone();
        }
        patch["sessionMetadata"]["contextUsage"] = usage.clone();
        actor.control_write(
            &self.id,
            &request_id,
            epoch,
            revision,
            "session_patch",
            &json!({"patch": patch}),
        )?;
        Ok(Some(usage))
    }

    pub fn control(
        &self,
        request_id: &str,
        epoch: u64,
        revision: u64,
        operation: &str,
        payload: &[u8],
    ) -> Result<ControlCommandReceipt, RuntimeError> {
        if request_id.is_empty()
            || request_id.len() > 256
            || operation.is_empty()
            || operation.len() > 64
            || payload.len() > MAX_REQUEST_BYTES
        {
            return Err(RuntimeError::InvalidCommand(
                "control command exceeds bounds".into(),
            ));
        }
        let value = parse_json(payload)?;
        if RECEIPT_FREE.contains(&operation) {
            
            
            let lake = self.read();
            if operation == "read" {
                ensure_epoch(&lake.state, epoch)?;
                ensure_revision(&lake.state, revision)?;
            }
            let state_json = if operation == "execution_check" {
                let expected = ExecutionLease::decode(&self.id, &value)?;
                expected.assert_current(
                    lake.state.active_run_id.as_deref(),
                    lake.control.execution_lease.as_ref(),
                )?;
                value_to_bytes(&json!({"executionLease":lake.control.execution_lease}))?
            } else {
                serde_json::to_vec(&*lake.control)
                    .map_err(|error| RuntimeError::StorageUnavailable(error.to_string()))?
            };
            return Ok(ControlCommandReceipt {
                state_json,
                snapshot: snapshot_of(&lake.state, &self.id),
                event: None,
                reused: false,
            });
        }
        let mut actor = self.actor.lock();
        if operation == "lease_update" {
            return actor.update_process_lease(&self.id, request_id, &value);
        }
        actor.control_write(&self.id, request_id, epoch, revision, operation, &value)
    }
}

impl SessionActor {
    pub fn control_write(
        &mut self,
        session_id: &str,
        request_id: &str,
        epoch: u64,
        revision: u64,
        operation: &str,
        value: &Value,
    ) -> Result<ControlCommandReceipt, RuntimeError> {
        let identity = hash(&("control.v1", operation, value))?;
        if let Some(saved) = self.receipt("control", request_id) {
            if saved.fingerprint != identity {
                return Err(RuntimeError::RequestConflict);
            }
            let mut result: ControlCommandReceipt = serde_json::from_slice(&saved.result)
                .map_err(|error| RuntimeError::StorageUnavailable(error.to_string()))?;
            result.reused = true;
            return Ok(result);
        }
        ensure_epoch(&self.state, epoch)?;
        ensure_revision(&self.state, revision)?;
        let mut control = self.control.clone();
        let mut projection = self
            .projection
            .clone()
            .ok_or(RuntimeError::ProjectionMissing)?;
        let now = now_iso();
        let mut entity: Option<(&'static str, Value)> = None;
        let mut event_run_id = projection
            .session
            .get("activeRunId")
            .and_then(PValue::as_str)
            .unwrap_or_default()
            .to_owned();
        let mut epoch_next = self.state.epoch;
        let mut history_generation = self.state.history_generation;
        let mut active_run_id = self.state.active_run_id.clone();
        let mut active_run_changed = false;
        let mut clear_queue = false;
        let event_name: &str;

        match operation {
            "execution_reconcile" | "execution_fail_start" => {
                
                
                let expected = ExecutionLease::decode(session_id, &value["executionLease"])?;
                if operation == "execution_reconcile" {
                    if self.state.active_run_id.as_deref() != value["activeRunId"].as_str()
                        || !control
                            .execution_lease
                            .as_ref()
                            .is_some_and(|lease| !lease.closed && lease.same_owner(&expected))
                    {
                        return Err(expected.superseded("recovery observation changed"));
                    }
                    if self.state.active_run_id.as_deref() == Some(expected.run_id.as_str()) {
                        return Err(expected.superseded("current executor must not be recovered"));
                    }
                } else {
                    if self.state.active_run_id.as_deref() != Some(expected.run_id.as_str())
                        || projection.run_id() != Some(expected.run_id.as_str())
                    {
                        return Err(expected.superseded("launch was replaced or finished"));
                    }
                    if control
                        .execution_lease
                        .as_ref()
                        .is_some_and(|lease| !lease.closed && lease.run_id == expected.run_id)
                    {
                        return Err(expected.superseded("an executor owns the run"));
                    }
                }
                if let Some(lease) = control.execution_lease.as_mut() {
                    lease.closed = true;
                }
                let status = projection.run.get("status").and_then(PValue::as_str);
                let unowned_run = operation == "execution_fail_start"
                    && active_run_id.as_deref() == projection.run_id()
                    && active_run_id.is_some()
                    && (status == Some("running") || status == Some("queued"));
                if unowned_run {
                    let run_id = active_run_id.clone().unwrap();
                    let mut document = projection.run.to_json();
                    document["status"] = json!(if operation == "execution_fail_start" {
                        "failed"
                    } else {
                        "interrupted"
                    });
                    document["completedAt"] = json!(now);
                    document["stopReason"] = json!(
                        value["reason"]
                            .as_str()
                            .unwrap_or("Execution ended before acquiring its lease.")
                    );
                    let completion = crate::runtime::completion::complete(
                        &run_id,
                        document["status"].as_str().unwrap(),
                        Some(document.clone()),
                        Value::Null,
                    )?;
                    set_projection_state(
                        &mut projection,
                        document["status"].as_str().unwrap(),
                        None,
                        None,
                        document["stopReason"].as_str(),
                        &completion.completed_at,
                    );
                    projection
                        .session
                        .set("completedAt", PValue::String(completion.completed_at));
                    entity = Some(("run", completion.document.unwrap()));
                    event_run_id = run_id;
                    active_run_id = None;
                    active_run_changed = true;
                    event_name = "run_finished";
                } else {
                    event_name = "execution_reconciled";
                }
                epoch_next = epoch_next
                    .checked_add(1)
                    .ok_or_else(|| RuntimeError::InvalidCommand("epoch overflow".into()))?;
            }
            "execution_open" | "execution_close" => {
                let mut lease = ExecutionLease::decode(session_id, value)?;
                if projection.run_id() != Some(lease.run_id.as_str()) {
                    return Err(lease.superseded("projected run replaced"));
                }
                if operation == "execution_open" {
                    if self.state.active_run_id.as_deref() != Some(lease.run_id.as_str()) {
                        return Err(lease.superseded("run finished or replaced"));
                    }
                    if control.runtime_control.is_some() {
                        return Err(lease.superseded("execution is stopping"));
                    }
                    lease.assert_openable(control.execution_lease.as_ref())?;
                } else if !control
                    .execution_lease
                    .as_ref()
                    .is_some_and(|current| current.same_owner(&lease))
                {
                    return Err(lease.superseded("owner changed before close"));
                } else {
                    lease.closed = true;
                }
                event_run_id = lease.run_id.clone();
                if !projection
                    .run
                    .get("metadata")
                    .is_some_and(PValue::is_object)
                {
                    projection
                        .run
                        .set("metadata", PValue::from_json(&json!({})));
                }
                if let PValue::Object(metadata) = &mut projection.run
                    && let Some(PValue::Object(meta)) = metadata.get_mut("metadata")
                {
                    meta.insert(
                        "executionLease".into(),
                        PValue::from_json(
                            &to_value(&lease)
                                .map_err(|error| RuntimeError::InvalidCommand(error.to_string()))?,
                        ),
                    );
                }
                control.execution_lease = Some(lease);
                event_name = "run_updated";
            }
            "compaction_lock" => {
                if control.runtime_control.is_some() {
                    return Err(RuntimeError::SessionBusy);
                }
                if active_run_id.is_some() {
                    if !reclaimable_settled_run(&projection, &control, active_run_id.as_deref()) {
                        return Err(RuntimeError::SessionBusy);
                    }
                    
                    
                    
                    event_run_id = active_run_id.clone().unwrap_or_default();
                    active_run_id = None;
                    active_run_changed = true;
                }
                let owner = value["ownerId"]
                    .as_str()
                    .filter(|v| !v.is_empty() && v.len() <= 256)
                    .ok_or_else(|| {
                        RuntimeError::InvalidCommand("compaction owner required".into())
                    })?;
                control.runtime_control = Some(
                    json!({"state":"compacting","ownerId":owner,"hostId":value["hostId"],"startedAt":now}),
                );
                set_session_metadata(
                    &mut projection,
                    "runtimeControl",
                    control.runtime_control.clone().unwrap(),
                );
                set_session_metadata(
                    &mut projection,
                    "contextCompaction",
                    json!({"id":owner,"status":"running","startedAt":now,"requestId":null}),
                );
                event_name = "session_updated";
            }
            "compaction_unlock" => {
                let owner = value["ownerId"]
                    .as_str()
                    .filter(|owner| !owner.is_empty() && owner.len() <= 256)
                    .ok_or_else(|| {
                        RuntimeError::InvalidCommand("compaction owner required".into())
                    })?;
                
                
                
                
                let owns_control = control.runtime_control.as_ref().is_some_and(|marker| {
                    marker["state"] == "compacting" && marker["ownerId"].as_str() == Some(owner)
                });
                if owns_control {
                    control.runtime_control = None;
                    set_session_metadata(&mut projection, "runtimeControl", Value::Null);
                    let estimate = &value["estimate"];
                    if estimate["total"].as_u64().is_some_and(|total| total > 0)
                        && estimate["limit"].as_u64().is_some_and(|limit| limit > 0)
                        && estimate["modelRef"].is_string()
                        && estimate["completedAt"].is_string()
                    {
                        set_session_metadata(
                            &mut projection,
                            "contextCompactionEstimate",
                            estimate.clone(),
                        );
                    }
                }
                let owns_bar = projection
                    .session
                    .get("sessionMetadata")
                    .and_then(|metadata| metadata.get("contextCompaction"))
                    .map(PValue::to_json)
                    .is_some_and(|bar| bar["id"].as_str() == Some(owner));
                if owns_bar {
                    set_session_metadata(&mut projection, "contextCompaction", Value::Null);
                }
                event_name = "session_updated";
            }
            "history_begin" => {
                if active_run_id.is_some() || control.runtime_control.is_some() {
                    return Err(RuntimeError::SessionBusy);
                }
                let marker = json!({"state":"stopping","historyRequestId":value["historyRequestId"],"previousStatus":projection.session.get("status").map(PValue::to_json),"reason":"Restoring history"});
                control.runtime_control = Some(marker);
                set_session_metadata(
                    &mut projection,
                    "runtimeControl",
                    control.runtime_control.clone().unwrap_or(Value::Null),
                );
                set_projection_state(
                    &mut projection,
                    "stopping",
                    None,
                    None,
                    Some("Restoring history"),
                    &now,
                );
                event_name = "history_restore_started";
            }
            "history_end" | "history_cancel" => {
                let marker = control.runtime_control.as_ref().ok_or_else(|| {
                    RuntimeError::InvalidCommand("history restore is not active".into())
                })?;
                if marker["historyRequestId"] != value["historyRequestId"] {
                    return Err(RuntimeError::RequestConflict);
                }
                let prior = marker["previousStatus"]
                    .as_str()
                    .unwrap_or("completed")
                    .to_owned();
                if operation == "history_end" {
                    epoch_next = epoch_next
                        .checked_add(1)
                        .ok_or_else(|| RuntimeError::InvalidCommand("epoch overflow".into()))?;
                    history_generation = history_generation.checked_add(1).ok_or_else(|| {
                        RuntimeError::InvalidCommand("history generation overflow".into())
                    })?;
                    active_run_id = None;
                    active_run_changed = true;
                    control.permissions.clear();
                    control.interactions.clear();
                    control.execution_lease = None;
                    projection.run = PValue::Null;
                    projection.live_chunks.clear();
                    projection.completed_step_ids.clear();
                    clear_queue = true;
                    for key in ["prompt", "contextSnapshotId"] {
                        if let Some(field) = value["historyFields"].get(key) {
                            projection.session.set(key, PValue::from_json(field));
                        }
                    }
                    if let Some(fields) = value["historyFields"]["sessionMetadata"].as_object() {
                        for (key, field) in fields {
                            set_session_metadata(&mut projection, key, field.clone());
                        }
                    }
                    projection.session.set("completedAt", PValue::Null);
                    projection.session.set("resultSummary", PValue::Null);
                    set_session_metadata(
                        &mut projection,
                        "lastHistoryRestore",
                        value["historyRequestId"].clone(),
                    );
                }
                control.runtime_control = None;
                set_session_metadata(&mut projection, "runtimeControl", Value::Null);
                set_projection_state(
                    &mut projection,
                    if operation == "history_end" {
                        "completed"
                    } else {
                        &prior
                    },
                    None,
                    None,
                    None,
                    &now,
                );
                event_name = "history_restored";
            }
            "permission_request" => {
                let id = value["id"]
                    .as_str()
                    .filter(|id| !id.is_empty())
                    .ok_or_else(|| {
                        RuntimeError::InvalidCommand("permission id is required".into())
                    })?;
                if control
                    .permissions
                    .iter()
                    .any(|item| item["id"].as_str() == Some(id))
                {
                    return Err(RuntimeError::RequestConflict);
                }
                let mut item = value.clone();
                if item["createdAt"].is_null() {
                    item["createdAt"] = json!(now);
                }
                if item["resolvedAt"].is_null() {
                    item["resolvedAt"] = Value::Null;
                }
                control.permissions.push(item.clone());
                entity = Some(("permission", item.clone()));
                event_run_id = item["runId"].as_str().unwrap_or(&event_run_id).to_owned();
                if item["action"] == "ask"
                    && item["resolvedAt"].is_null()
                    && item["metadata"]["approvalSource"] != "delegated-acp"
                {
                    let reason = item["reason"].as_str().unwrap_or("Permission required");
                    set_projection_state(
                        &mut projection,
                        "waiting_permission",
                        Some(&event_run_id),
                        item["resumeToken"].as_str(),
                        Some(reason),
                        &now,
                    );
                }
                event_name = "permission_requested";
            }
            "permission_expire" => {
                let id = required_string(value, "id")?;
                let item = control
                    .permissions
                    .iter_mut()
                    .find(|item| item["id"].as_str() == Some(id))
                    .ok_or_else(|| {
                        RuntimeError::InvalidCommand("permission was not found".into())
                    })?;
                if item["metadata"]["approvalSource"] == "delegated-acp"
                    && item["resolvedAt"].is_string()
                {
                    return Err(RuntimeError::RequestConflict);
                }
                item["action"] = json!("deny");
                item["resolvedAt"] = json!(now);
                item["resumeToken"] = Value::Null;
                item["reason"] = json!("运行已中断，原权限请求已失效。");
                event_run_id = item["runId"].as_str().unwrap_or(&event_run_id).to_owned();
                entity = Some(("permission", item.clone()));
                event_name = "permission_resolved";
            }
            "permission_reply" => {
                let id = required_string(value, "id")?;
                let reply = required_string(value, "reply")?;
                let item = control
                    .permissions
                    .iter_mut()
                    .find(|item| item["id"].as_str() == Some(id))
                    .ok_or_else(|| {
                        RuntimeError::InvalidCommand("permission was not found".into())
                    })?;
                if item["resolvedAt"].is_string() {
                    if item["userReply"].as_str() == Some(reply) {
                        return Err(RuntimeError::RequestConflict);
                    }
                    return Err(RuntimeError::InvalidCommand(
                        "permission was already resolved".into(),
                    ));
                }
                let delegated = item["metadata"]["approvalSource"] == "delegated-acp";
                if delegated && reply != "reject" {
                    let deadline = item["metadata"]["expiresAt"].as_i64().unwrap_or(0);
                    if reply != "once" || deadline <= chrono::Utc::now().timestamp_millis() {
                        return Err(RuntimeError::InvalidCommand(
                            "delegated approval has expired or requires a one-time answer".into(),
                        ));
                    }
                }
                let action = if reply == "reject" { "deny" } else { "allow" };
                item["userReply"] = json!(reply);
                item["action"] = json!(action);
                item["resolvedAt"] = json!(now);
                if let Some(message) = value["message"].as_str() {
                    item["reason"] = json!(format!(
                        "{} {}",
                        item["reason"].as_str().unwrap_or_default(),
                        message
                    ));
                }
                event_run_id = item["runId"].as_str().unwrap_or(&event_run_id).to_owned();
                if !delegated {
                    let resume = item["resumeToken"].as_str();
                    if action == "allow" && resume.is_some() {
                        set_projection_state(
                            &mut projection,
                            "running",
                            Some(&event_run_id),
                            None,
                            None,
                            &now,
                        );
                        projection.session.set("completedAt", PValue::Null);
                        projection.session.set("resultSummary", PValue::Null);
                    } else {
                        let reason = item["reason"]
                            .as_str()
                            .unwrap_or("Permission denied")
                            .to_owned();
                        set_projection_state(
                            &mut projection,
                            "completed",
                            None,
                            None,
                            Some(&reason),
                            &now,
                        );
                        projection
                            .session
                            .set("completedAt", PValue::String(now.clone()));
                        projection
                            .session
                            .set("resultSummary", PValue::String(reason.clone()));
                        deny_deny(&mut projection, item, &event_run_id, &reason, &now);
                    }
                }
                entity = Some(("permission", item.clone()));
                event_name = "permission_resolved";
            }
            "interaction_request" => {
                let id = required_string(value, "id")?;
                if control
                    .interactions
                    .iter()
                    .any(|item| item["id"].as_str() == Some(id))
                {
                    return Err(RuntimeError::RequestConflict);
                }
                let mut item = value.clone();
                if item["status"].is_null() {
                    item["status"] = json!("pending");
                }
                if item["createdAt"].is_null() {
                    item["createdAt"] = json!(now);
                }
                control.interactions.push(item.clone());
                entity = Some(("interaction", item.clone()));
                event_run_id = item["runId"].as_str().unwrap_or(&event_run_id).to_owned();
                let title = item["request"]["title"]
                    .as_str()
                    .unwrap_or("Input required");
                set_projection_state(
                    &mut projection,
                    "waiting_input",
                    Some(&event_run_id),
                    Some(&format!("interaction:{id}")),
                    Some(title),
                    &now,
                );
                event_name = "interaction_requested";
            }
            "interaction_reply" => {
                let id = required_string(value, "id")?;
                let reply = value.get("reply").cloned().unwrap_or(Value::Null);
                let item = control
                    .interactions
                    .iter_mut()
                    .find(|item| item["id"].as_str() == Some(id))
                    .ok_or_else(|| {
                        RuntimeError::InvalidCommand("interaction was not found".into())
                    })?;
                if item["status"] != "pending" {
                    if item["response"] == reply {
                        return Err(RuntimeError::RequestConflict);
                    }
                    return Err(RuntimeError::InvalidCommand(
                        "interaction was already resolved".into(),
                    ));
                }
                if let Some(expected) = value["revision"].as_u64()
                    && item["revision"].as_u64() != Some(expected)
                {
                    return Err(RuntimeError::RevisionConflict {
                        expected,
                        actual: item["revision"].as_u64().unwrap_or_default(),
                    });
                }
                let status = if reply["action"] == "cancel" {
                    "cancelled"
                } else {
                    "answered"
                };
                item["status"] = json!(status);
                item["response"] = reply;
                item["resolvedAt"] = json!(now);
                event_run_id = item["runId"].as_str().unwrap_or(&event_run_id).to_owned();
                entity = Some(("interaction", item.clone()));
                event_name = "interaction_resolved";
            }
            "interaction_consume" | "interaction_cancel" => {
                let id = required_string(value, "id")?;
                let item = control
                    .interactions
                    .iter_mut()
                    .find(|item| item["id"].as_str() == Some(id))
                    .ok_or_else(|| {
                        RuntimeError::InvalidCommand("interaction was not found".into())
                    })?;
                item["consumedAt"] = json!(now);
                if operation == "interaction_cancel" {
                    item["status"] = json!("cancelled");
                    item["resolvedAt"] = json!(now);
                }
                entity = Some(("interaction", item.clone()));
                event_run_id = item["runId"].as_str().unwrap_or(&event_run_id).to_owned();
                if operation == "interaction_consume" {
                    set_projection_state(
                        &mut projection,
                        "running",
                        Some(&event_run_id),
                        None,
                        None,
                        &now,
                    );
                }
                event_name = if operation == "interaction_consume" {
                    "interaction_consumed"
                } else {
                    "interaction_cancelled"
                };
            }
            "stop_begin" | "stop_unconfirmed" => {
                let run_id = value["runId"].as_str().unwrap_or(&event_run_id).to_owned();
                
                
                
                
                
                
                if !stop_targets_live_run(&self.state, &control, &run_id) {
                    event_name = "session_updated";
                } else {
                    let control_state = if operation == "stop_begin" {
                        "stopping"
                    } else {
                        "unconfirmed"
                    };
                    
                    
                    if control
                        .runtime_control
                        .as_ref()
                        .is_some_and(|marker| marker["state"] == "compacting")
                    {
                        set_session_metadata(&mut projection, "contextCompaction", Value::Null);
                    }
                    control.runtime_control = Some(
                        json!({"state":control_state,"runId":run_id,"reason":value["reason"],"updatedAt":now}),
                    );
                    set_projection_state(
                        &mut projection,
                        "stopping",
                        Some(&run_id),
                        None,
                        value["reason"].as_str(),
                        &now,
                    );
                    event_run_id = run_id;
                    event_name = operation;
                }
            }
            "stop_ack" => {
                control.runtime_control = None;
                event_run_id = value["runId"].as_str().unwrap_or(&event_run_id).to_owned();
                set_projection_state(
                    &mut projection,
                    "interrupted",
                    None,
                    None,
                    value["reason"].as_str(),
                    &now,
                );
                event_name = "stop_acknowledged";
            }
            "resume" => {
                control.runtime_control = None;
                event_run_id = value["runId"].as_str().unwrap_or(&event_run_id).to_owned();
                set_projection_state(
                    &mut projection,
                    "running",
                    Some(&event_run_id),
                    None,
                    None,
                    &now,
                );
                
                
                if active_run_id.is_none() && !event_run_id.is_empty() {
                    active_run_id = Some(event_run_id.clone());
                    active_run_changed = true;
                }
                event_name = "run_resumed";
            }
            "lease_open" | "lease_close" => {
                let lease_id = required_string(value, "leaseId")?;
                control
                    .process_leases
                    .retain(|item| item["leaseId"].as_str() != Some(lease_id));
                if operation == "lease_open" {
                    control.process_leases.push(value.clone());
                }
                event_name = operation;
            }
            "run_patch" => {
                let run_id = required_string(value, "runId")?;
                let patch = value["patch"].as_object().ok_or_else(|| {
                    RuntimeError::InvalidCommand("run patch must be an object".into())
                })?;
                if projection.run_id() != Some(run_id) {
                    return Err(RuntimeError::InvalidCommand(
                        "run patch does not target the projected run".into(),
                    ));
                }
                for key in patch.keys() {
                    if !matches!(
                        key.as_str(),
                        "status"
                            | "currentStep"
                            | "completedAt"
                            | "stopReason"
                            | "triggerMessageId"
                            | "metadata"
                            | "model"
                            | "execution"
                    ) {
                        return Err(RuntimeError::InvalidCommand(format!(
                            "run field cannot be patched: {key}"
                        )));
                    }
                }
                let PValue::Object(target) = &mut projection.run else {
                    return Err(RuntimeError::InvalidCommand(
                        "projected run is not an object".into(),
                    ));
                };
                for (key, patch_value) in patch {
                    if key == "metadata"
                        && target.get(key).is_some_and(PValue::is_object)
                        && patch_value.is_object()
                    {
                        if let (Some(PValue::Object(metadata)), Some(nested)) =
                            (target.get_mut(key), patch_value.as_object())
                        {
                            for (nested_key, nested_value) in nested {
                                metadata
                                    .insert(nested_key.clone(), PValue::from_json(nested_value));
                            }
                        }
                    } else {
                        target.insert(key.clone(), PValue::from_json(patch_value));
                    }
                }
                event_run_id = run_id.to_owned();
                event_name = "run_updated";
            }
            "session_patch" | "workspace_bind" => {
                if operation == "workspace_bind" {
                    if let Some(execution) = value.get("execution") {
                        ExecutionLease::decode(session_id, execution)?.assert_current(
                            self.state.active_run_id.as_deref(),
                            control.execution_lease.as_ref(),
                        )?;
                        if control.runtime_control.is_some() {
                            return Err(RuntimeError::SessionBusy);
                        }
                    } else if self.state.active_run_id.is_some()
                        || control.runtime_control.is_some()
                        || control
                            .execution_lease
                            .as_ref()
                            .is_some_and(|lease| !lease.closed)
                    {
                        return Err(RuntimeError::SessionBusy);
                    }
                    let metadata = projection
                        .session
                        .get("sessionMetadata")
                        .map(PValue::to_json)
                        .unwrap_or(Value::Null);
                    let current = metadata["backend"]["workspaceBindingRevision"]
                        .as_u64()
                        .unwrap_or(0);
                    if value["expectedBindingRevision"].as_u64() != Some(current) {
                        return Err(RuntimeError::InvalidCommand(
                            "workspace binding changed; refresh before switching".into(),
                        ));
                    }
                    if value["patch"]["sessionMetadata"]["backend"]["workspaceBindingRevision"]
                        .as_u64()
                        != Some(current + 1)
                    {
                        return Err(RuntimeError::InvalidCommand(
                            "invalid workspace binding revision".into(),
                        ));
                    }
                }
                if let Some(expected) = value.get("expectedRunId") {
                    if projection.run_id() != expected.as_str() {
                        return Err(RuntimeError::InvalidCommand(
                            "RUN_CHANGED: stopped run has been replaced".into(),
                        ));
                    }
                }
                if let Some(expected) = value.get("expectedMetadata") {
                    let key = expected["key"]
                        .as_str()
                        .filter(|key| !key.is_empty() && key.len() <= 128)
                        .ok_or_else(|| {
                            RuntimeError::InvalidCommand("invalid expected metadata key".into())
                        })?;
                    let actual = projection
                        .session
                        .get("sessionMetadata")
                        .and_then(|metadata| metadata.get(key))
                        .map(PValue::to_json)
                        .unwrap_or(Value::Null);
                    if actual != expected["value"] {
                        return Err(RuntimeError::InvalidCommand(
                            "METADATA_CONFLICT: session metadata changed".into(),
                        ));
                    }
                }
                let patch = value["patch"].as_object().ok_or_else(|| {
                    RuntimeError::InvalidCommand("session patch must be an object".into())
                })?;
                for (key, patch_value) in patch {
                    match key.as_str() {
                        "title" | "prompt" | "contextSnapshotId" | "profileId" | "nodeId"
                        | "reasoningEffort" | "childSessionIds" | "skillIds" | "mcpServerIds"
                        | "permissionRules" | "pinned" | "mode" | "status" | "activeRunId"
                        | "completedAt" | "updatedAt" | "lastUserMessageAt"
                        | "archivedAt" | "archiveBatchId"
                        | "resultSummary" | "blockedReason" | "pendingResumeToken" => {
                            if key == "status"
                                && !patch_value
                                    .as_str()
                                    .is_some_and(crate::runtime::projection::is_valid_status)
                            {
                                return Err(RuntimeError::InvalidCommand(
                                    "invalid session status patch".into(),
                                ));
                            }
                            projection.session.set(key, PValue::from_json(patch_value));
                        }
                        "sessionMetadata" => {
                            let source = patch_value.as_object().ok_or_else(|| {
                                RuntimeError::InvalidCommand(
                                    "sessionMetadata patch must be an object".into(),
                                )
                            })?;
                            for (nested_key, nested_value) in source {
                                if nested_key == goal_timing::KEY {
                                    continue;
                                }
                                set_session_metadata(
                                    &mut projection,
                                    nested_key,
                                    nested_value.clone(),
                                );
                            }
                        }
                        _ => {
                            return Err(RuntimeError::InvalidCommand(format!(
                                "session field cannot be patched: {key}"
                            )));
                        }
                    }
                }
                if let Some(active) = patch.get("activeRunId") {
                    active_run_id = active.as_str().map(str::to_owned);
                    active_run_changed = active_run_id != self.state.active_run_id;
                    
                    
                    
                    
                    
                    event_run_id = active.as_str().unwrap_or_default().to_owned();
                }
                event_name = "session_updated";
            }
            _ => {
                return Err(RuntimeError::InvalidCommand(format!(
                    "unknown control operation: {operation}"
                )));
            }
        }

        let cursor = self.state.cursor + 1;
        control
            .permissions
            .retain(|item| item["action"] == "ask" && item["resolvedAt"].is_null());
        control.interactions.retain(|item| {
            item["consumedAt"].is_null()
                && (item["status"] == "pending" || !item["response"].is_null())
        });
        if clear_queue {
            let queue = QueueState::default();
            projection.set_queue(&queue);
        }
        let mut payload = json!({
            "schema": 1,
            "chunk": {"type": event_name, "sessionId": session_id, "runId": event_run_id, "control": control.clone()},
            "state": {
                "status": projection.session.get("status").map(PValue::to_json),
                "activeRunId": projection.session.get("activeRunId").map(PValue::to_json),
                "pendingResumeToken": projection.session.get("pendingResumeToken").map(PValue::to_json),
                "blockedReason": projection.session.get("blockedReason").map(PValue::to_json),
                "updatedAt": projection.session.get("updatedAt").map(PValue::to_json)
            }
        });
        if let Some(timing) = goal_timing::reconcile(
            &self.projection.as_ref().expect("validated projection").session,
            &mut projection.session,
            |_| goal_timing::timestamp_ms(&now).unwrap_or_else(super::super::session::now_ms),
        ) {
            payload["chunk"][goal_timing::KEY] = timing;
        }
        let mut result_state =
            to_value(&control).map_err(|error| RuntimeError::InvalidCommand(error.to_string()))?;
        if let Some((field, value)) = &entity {
            payload["chunk"][*field] = value.clone();
            result_state["entity"] = value.clone();
            result_state["entityKind"] = Value::String((*field).to_owned());
        }
        let event = StreamEvent {
            sequence: cursor,
            run_id: event_run_id.clone(),
            kind: event_name.to_owned(),
            payload: value_to_bytes(&payload)?,
            ephemeral: false,
        };
        projection.apply(
            cursor,
            &event_run_id,
            &PendingEvent {
                kind: event.kind.clone(),
                payload: event.payload.clone(),
            },
        )?;
        
        
        
        let durable_active_run_id = if active_run_changed {
            Some(active_run_id.clone())
        } else if active_run_id.is_some()
            && projection
                .session
                .get("activeRunId")
                .is_none_or(PValue::is_null)
            && projection
                .session
                .get("status")
                .and_then(PValue::as_str)
                .is_some_and(settled_status)
        {
            
            
            Some(None)
        } else {
            None
        };
        
        
        
        
        let durable_active_run_id = if operation == "session_patch"
            && active_run_changed
            && control.execution_lease.as_ref().is_some_and(|lease| {
                !lease.closed && self.state.active_run_id.as_deref() == Some(lease.run_id.as_str())
            }) {
            if active_run_id.is_some() && active_run_id != self.state.active_run_id {
                return Err(RuntimeError::SessionBusy);
            }
            
            
            None
        } else {
            durable_active_run_id
        };
        let receipt_active_run_id = durable_active_run_id
            .clone()
            .unwrap_or_else(|| self.state.active_run_id.clone());
        let mut tx = Tx {
            cursor,
            revision: self.state.revision + 1,
            epoch: epoch_next,
            projection,
            control: Some(control.clone()),
            active_run_id: durable_active_run_id,
            producer_sequences: (epoch_next != self.state.epoch).then(Default::default),
            ..Default::default()
        };
        let result = ControlCommandReceipt {
            state_json: value_to_bytes(&result_state)?,
            snapshot: crate::runtime::actor::SessionSnapshot {
                session_id: session_id.to_owned(),
                epoch: epoch_next,
                revision: self.state.revision + 1,
                active_run_id: receipt_active_run_id,
                cursor,
                retained_from: cursor.saturating_sub(super::super::session::EVENT_WINDOW) + 1,
            },
            event: Some(event.clone()),
            reused: false,
        };
        tx.events.push(event.clone());
        tx.fan_out.push(event);
        tx.header = Some(tx.projection.session.clone());
        tx.receipt = Some((
            "control".into(),
            request_id.to_owned(),
            identity,
            to_value(&result).map_err(|error| RuntimeError::InvalidCommand(error.to_string()))?,
        ));
        let _ = history_generation;
        if tx.queue.is_none() {
            tx.queue = Some(tx.projection.queue());
        }
        let handle = self.this();
        self.write(&handle, tx)?;
        Ok(result)
    }
}

fn deny_deny(projection: &mut Projection, item: &Value, run_id: &str, reason: &str, now: &str) {
    if projection.run_id() == Some(run_id) {
        projection
            .run
            .set("status", PValue::String("blocked".into()));
        projection
            .run
            .set("completedAt", PValue::String(now.to_owned()));
        projection
            .run
            .set("stopReason", PValue::String(reason.to_owned()));
        if let PValue::Object(run) = &mut projection.run {
            if let Some(PValue::Object(metadata)) = run.get_mut("metadata")
                && let Some(PValue::Object(lease)) = metadata.get_mut("executionLease")
            {
                lease.insert("closed".into(), PValue::Bool(true));
            }
        }
    }
    let tool_call_id = item["toolCallId"].as_str();
    for chunk in projection.live_chunks.iter_mut() {
        let kind = chunk.get("type").and_then(PValue::as_str);
        if matches!(kind, Some("tool_call" | "tool_result"))
            && chunk
                .get("toolCall")
                .and_then(|call| call.get("id"))
                .and_then(PValue::as_str)
                == tool_call_id
            && let Some(PValue::Object(call)) = chunk.get_mut("toolCall")
        {
            call.insert("status".into(), PValue::String("denied".into()));
            call.insert("endedAt".into(), PValue::String(now.to_owned()));
            call.insert("error".into(), PValue::String(reason.to_owned()));
        }
    }
}

fn set_session_metadata(projection: &mut Projection, key: &str, value: Value) {
    if !projection
        .session
        .get("sessionMetadata")
        .is_some_and(PValue::is_object)
    {
        projection
            .session
            .set("sessionMetadata", PValue::from_json(&json!({})));
    }
    if let PValue::Object(session) = &mut projection.session
        && let Some(PValue::Object(metadata)) = session.get_mut("sessionMetadata")
    {
        metadata.insert(key.to_owned(), PValue::from_json(&value));
    }
}

impl SessionActor {
    
    
    
    pub fn queue_mutation(
        &mut self,
        handle: &SessionHandle,
        request_id: &str,
        epoch: u64,
        revision: u64,
        operation: &str,
        payload: &[u8],
    ) -> Result<QueueMutationReceipt, RuntimeError> {
        if request_id.is_empty()
            || request_id.len() > 256
            || operation.len() > 32
            || payload.len() > MAX_REQUEST_BYTES
        {
            return Err(RuntimeError::InvalidCommand(
                "queue command exceeds bounds".into(),
            ));
        }
        let value = parse_json(payload)?;
        let identity = hash(&("queue.v1", operation, &value))?;
        if let Some(saved) = self.receipt("queue", request_id) {
            if saved.fingerprint != identity {
                return Err(RuntimeError::RequestConflict);
            }
            let mut result: QueueMutationReceipt = serde_json::from_slice(&saved.result)
                .map_err(|error| RuntimeError::StorageUnavailable(error.to_string()))?;
            result.reused = true;
            return Ok(result);
        }
        ensure_epoch(&self.state, epoch)?;
        ensure_revision(&self.state, revision)?;
        if operation == "consume" {
            let run = value["runId"].as_str().ok_or_else(|| {
                RuntimeError::InvalidCommand("consumption requires active run".into())
            })?;
            if self.state.active_run_id.as_deref() != Some(run) {
                return Err(RuntimeError::InvalidCommand(
                    "input consumer is not active run".into(),
                ));
            }
        }
        let mut projection = self
            .projection
            .clone()
            .ok_or(RuntimeError::ProjectionMissing)?;
        if operation == "consume"
            && projection.force_inject_item_id.as_deref() != value["id"].as_str()
        {
            return Err(RuntimeError::InvalidCommand(
                "forced input changed before consumption".into(),
            ));
        }
        let mut queue = projection.queue();
        let changed = queue.apply(operation, &value)?;
        projection.set_queue(&queue);
        let mut tx = Tx {
            cursor: self.state.cursor,
            revision: self.state.revision,
            epoch: self.state.epoch,
            projection,
            queue: Some(queue.clone()),
            ..Default::default()
        };
        let mut event = None;
        if changed {
            tx.cursor += 1;
            tx.revision += 1;
            let run_id = tx
                .projection
                .session
                .get("activeRunId")
                .and_then(PValue::as_str)
                .unwrap_or_default()
                .to_owned();
            let body = json!({"schema":1,
                "chunk":{"type":"input_queue_changed","sessionId":self.id,"queueSize":queue.items.len(),"forceInjectItemId":queue.force_inject_item_id,"queueRevision":queue.revision},
                "state":{"status":tx.projection.session.get("status").map(PValue::to_json),"activeRunId":tx.projection.session.get("activeRunId").map(PValue::to_json),"pendingResumeToken":tx.projection.session.get("pendingResumeToken").map(PValue::to_json),"blockedReason":tx.projection.session.get("blockedReason").map(PValue::to_json),"updatedAt":tx.projection.session.get("updatedAt").map(PValue::to_json)}
            });
            let pending = PendingEvent {
                kind: "input_queue_changed".into(),
                payload: value_to_bytes(&body)?,
            };
            tx.projection.apply(tx.cursor, &run_id, &pending)?;
            let record = StreamEvent {
                sequence: tx.cursor,
                run_id,
                kind: pending.kind,
                payload: pending.payload,
                ephemeral: false,
            };
            event = Some(record.clone());
            tx.events.push(record.clone());
            tx.fan_out.push(record);
            tx.header = Some(tx.projection.session.clone());
        }
        let result = QueueMutationReceipt {
            queue,
            snapshot: crate::runtime::actor::SessionSnapshot {
                session_id: self.id.clone(),
                epoch: tx.epoch,
                revision: tx.revision,
                active_run_id: self.state.active_run_id.clone(),
                cursor: tx.cursor,
                retained_from: self.state.retained_from,
            },
            event,
            reused: false,
        };
        tx.receipt = Some((
            "queue".into(),
            request_id.to_owned(),
            identity,
            serde_json::to_value(&result)
                .map_err(|error| RuntimeError::InvalidCommand(error.to_string()))?,
        ));
        self.write(handle, tx)?;
        Ok(result)
    }
}
