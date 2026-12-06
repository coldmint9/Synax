

use crate::storage::jsonl::{
    JsonlError, JsonlResult,
    delta::{self, Change},
    layout,
    record::{Extent, ListRecord, Record},
    seglog,
    session::load,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::Path;

fn control_fields(value: &Value) -> Value {
    json!({"permissions":value["permissions"], "executionLease":value["executionLease"],
        "runtimeControl":value["runtimeControl"], "processLeases":value["processLeases"]})
}

#[derive(Deserialize)]
struct EventState {
    p: EventPayload,
}
#[derive(Deserialize)]
struct EventPayload {
    state: Value,
}

impl From<crate::storage::jsonl::record::EventRecord> for EventState {
    fn from(record: crate::storage::jsonl::record::EventRecord) -> Self {
        Self {
            p: EventPayload {
                state: record.p["state"].clone(),
            },
        }
    }
}

fn path(change: &Change) -> &[String] {
    match change {
        Change::Set { path, .. }
        | Change::Remove { path }
        | Change::Append { path, .. }
        | Change::Resize { path, .. }
        | Change::TextRef { path, .. } => path,
    }
}

fn apply(
    root: &Path,
    document: &mut Value,
    changes: Vec<Change>,
    segment: &Path,
    offset: u64,
) -> JsonlResult<()> {
    for change in changes {
        let keys = path(&change);
        if keys.starts_with(&[
            "projection".into(),
            "session".into(),
            "sessionMetadata".into(),
        ]) && keys
            .get(3)
            .is_some_and(|key| super::list_projection::detail_metadata(key))
        {
            continue;
        }
        if keys.starts_with(&["projection".into(), "session".into()])
            || keys == ["state", "active_run_id"]
            || (keys.first().is_some_and(|key| key == "control")
                && keys.get(1).is_some_and(|key| {
                    [
                        "permissions",
                        "runtimeControl",
                        "executionLease",
                        "processLeases",
                    ]
                    .contains(&key.as_str())
                }))
        {
            
            
            delta::apply(root, document, &[change]).map_err(|error| match error {
                JsonlError::Corrupt { reason, .. } => JsonlError::corrupt(segment, offset, reason),
                other => other,
            })?;
        } else if let Change::Set { path, value } = change {
            match path
                .iter()
                .map(String::as_str)
                .collect::<Vec<_>>()
                .as_slice()
            {
                [] => {
                    document["projection"]["session"] = value["projection"]["session"].clone();
                    document["control"] = control_fields(&value["control"]);
                    document["state"]["active_run_id"] = value["state"]["active_run_id"].clone();
                }
                ["projection"] => document["projection"]["session"] = value["session"].clone(),
                ["control"] => document["control"] = control_fields(&value),
                ["state"] => document["state"]["active_run_id"] = value["active_run_id"].clone(),
                _ => {}
            }
        }
    }
    Ok(())
}

pub(super) fn read(root: &Path, id: &str) -> JsonlResult<ListRecord> {
    let directory = layout::session_dir(root, id)?;
    
    
    let saved = crate::storage::jsonl::session::checkpoint::read(&directory, id);
    
    
    
    
    let segments = directory.join(layout::EVENTS_DIR);
    let directories = load::segment_directories(&segments)?;
    let mut session = saved
        .as_ref()
        .map_or(Value::Null, |saved| saved.projection.session.clone());
    
    
    if !session.is_object() && !directories.is_empty() {
        session = json!({"id": id});
    }
    let mut document = match &saved {
        Some(saved) => json!({
            "state": {"active_run_id": saved.state.active_run_id},
            "projection": {"session": session},
            "control": {"permissions": [], "runtimeControl": null, "executionLease": null, "processLeases": []},
        }),
        None => {
            json!({"state":{"active_run_id":null},"projection":{"session":session},"control":{"permissions":[],"runtimeControl":null,"executionLease":null,"processLeases":[]}})
        }
    };
    let mut previous_commit = saved.as_ref().map_or(0, |saved| saved.commit);
    for segment in directories {
        if saved.as_ref().is_some_and(|saved| segment < saved.segment) {
            continue;
        }
        
        
        let start = match &saved {
            Some(saved) if segment == saved.segment => saved.extent(),
            _ => Extent::default(),
        };
        let dir = layout::segment_dir(&segments, segment);
        let mut frames = start.frames;
        let mut changes: Vec<Change> = Vec::new();
        let mut batch_commit: Option<u64> = None;
        let mut events: Vec<EventState> = Vec::new();
        seglog::visit_complete_from(&load::log_path(&dir), start.offset, |offset, bytes| {
            frames += 1;
            match serde_json::from_slice::<Record>(bytes)? {
                Record::Delta { c, changes: patch } => {
                    if batch_commit.is_some_and(|known| known != c) {
                        return Err(JsonlError::corrupt(
                            &dir,
                            offset,
                            "summary delta commit mismatch",
                        ));
                    }
                    batch_commit = Some(c);
                    changes.extend(patch);
                }
                Record::Event(event) => events.push(event.into()),
                Record::Commit { c, n } => {
                    if batch_commit.is_some_and(|known| known != c) {
                        return Err(JsonlError::corrupt(
                            &dir,
                            offset,
                            "summary commit id mismatch",
                        ));
                    }
                    batch_commit = None;
                    if n != frames {
                        return Err(JsonlError::corrupt(
                            &dir,
                            offset,
                            "summary commit frame count regressed",
                        ));
                    }
                    if c <= previous_commit {
                        return Err(JsonlError::corrupt(
                            &dir,
                            offset,
                            "summary commit regressed",
                        ));
                    }
                    apply(
                        root,
                        &mut document,
                        std::mem::take(&mut changes),
                        &dir,
                        offset,
                    )?;
                    for event in events.drain(..) {
                        for key in [
                            "status",
                            "activeRunId",
                            "pendingResumeToken",
                            "blockedReason",
                            "updatedAt",
                        ] {
                            document["projection"]["session"][key] = event.p.state[key].clone();
                        }
                    }
                    previous_commit = c;
                }
                _ => {}
            }
            Ok(())
        })?;
    }
    let pending = document["control"]["permissions"]
        .as_array()
        .map_or(0, |items| {
            items
                .iter()
                .filter(|item| item["action"] == "ask" && item["resolvedAt"].is_null())
                .count()
        });
    let mut header = document["projection"]["session"].take();
    if header.is_object() {
        header["pendingPermissionCount"] = json!(pending);
        header["runtimeRecoveryRequired"] = json!(
            header["activeRunId"].is_string()
                || document["state"]["active_run_id"].is_string()
                || matches!(
                    header["status"].as_str(),
                    Some("running" | "stopping" | "queued")
                )
                || !document["control"]["runtimeControl"].is_null()
                || (document["control"]["executionLease"].is_object()
                    && document["control"]["executionLease"]["closed"] != true)
                || document["control"]["processLeases"]
                    .as_array()
                    .is_some_and(|items| !items.is_empty())
        );
        if let Some(metadata) = header["sessionMetadata"].as_object_mut() {
            metadata.remove("latestSystemPrompt");
        }
    }
    Ok(ListRecord {
        s: id.into(),
        u: header["updatedAt"].as_str().unwrap_or_default().into(),
        h: super::list_projection::summary(&header),
        del: false,
    })
}
