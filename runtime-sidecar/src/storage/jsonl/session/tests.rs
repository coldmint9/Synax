


use std::path::PathBuf;
use std::sync::Arc;

use serde_json::json;

use crate::runtime::actor::{Durability, PendingEvent, RuntimeError};
use crate::storage::jsonl::hot::HotOps;
use crate::storage::jsonl::store::JsonlStore;

fn root(tag: &str) -> PathBuf {
    let path = std::env::temp_dir().join(format!("synax-session-{tag}-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&path).unwrap();
    path
}

fn seed(id: &str) -> Vec<u8> {
    serde_json::to_vec(
        &json!({"id": id, "projectId": "p", "status": "queued", "updatedAt": "2026-10-20"}),
    )
    .unwrap()
}

#[test]
fn list_summaries_track_pending_permissions_across_reopen() {
    let (dir, ops) = started("pending-permission-summary");
    
    
    let count = |ops: &HotOps| {
        let store = ops
            .store()
            .as_any()
            .downcast_ref::<JsonlStore>()
            .expect("jsonl engine");
        store.list().read().page(None, 64).0[0]["pendingPermissionCount"].clone()
    };
    assert_eq!(count(&ops), 0);
    let fence = ops.snapshot("s").unwrap();
    let payload = serde_json::to_vec(&json!({"id":"permission", "runId":"r", "action":"ask", "reason":"批准", "createdAt":"2026-01-01"})).unwrap();
    let receipt = ops
        .control(
            "s",
            "ask",
            fence.epoch,
            fence.revision,
            "permission_request",
            &payload,
        )
        .unwrap();
    assert_eq!(count(&ops), 1);
    ops.flush().unwrap();
    drop(ops);
    let ops = HotOps::new(Arc::new(JsonlStore::open(&dir).unwrap()));
    ops.snapshot("s").unwrap();
    assert_eq!(count(&ops), 1);
    let retry = ops
        .control(
            "s",
            "ask",
            fence.epoch,
            fence.revision,
            "permission_request",
            &payload,
        )
        .unwrap();
    assert!(retry.reused);
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&retry.state_json).unwrap(),
        serde_json::from_slice::<serde_json::Value>(&receipt.state_json).unwrap()
    );
    let fence = ops.snapshot("s").unwrap();
    ops.control(
        "s",
        "expire",
        fence.epoch,
        fence.revision,
        "permission_expire",
        br#"{"id":"permission"}"#,
    )
    .unwrap();
    assert_eq!(count(&ops), 0);
    drop(ops);
    std::fs::remove_dir_all(dir).unwrap();
}

fn run_document(id: &str, session: &str) -> Vec<u8> {
    serde_json::to_vec(
        &json!({"id": id, "sessionId": session, "status": "queued", "startedAt": "2026-10-20"}),
    )
    .unwrap()
}

fn delta(step: &str, text: &str) -> PendingEvent {
    PendingEvent {
        kind: "message_delta".into(),
        payload: serde_json::to_vec(&json!({
            "schema": 1,
            "chunk": {"type": "message_delta", "stepId": step, "runId": "r", "sessionId": "s", "delta": text},
            "state": {"status": "running", "activeRunId": "r", "pendingResumeToken": null, "blockedReason": null, "updatedAt": "2026-10-20"}
        }))
        .unwrap(),
    }
}

fn step(id: &str) -> PendingEvent {
    PendingEvent {
        kind: "step_started".into(),
        payload: serde_json::to_vec(&json!({
            "schema": 1,
            "chunk": {"type": "step_started", "runId": "r", "sessionId": "s", "step": {"id": id, "runId": "r", "sessionId": "s"}},
            "state": {"status": "running", "activeRunId": "r", "pendingResumeToken": null, "blockedReason": null, "updatedAt": "2026-10-20"}
        }))
        .unwrap(),
    }
}

fn started(tag: &str) -> (PathBuf, HotOps) {
    let dir = root(tag);
    let ops = HotOps::new(Arc::new(JsonlStore::open(&dir).unwrap()));
    ops.ui_snapshot("s", Some(&seed("s"))).unwrap();
    ops.admit_run(
        "s",
        "admit-1",
        "body",
        "r",
        1,
        0,
        &[],
        &run_document("r", "s"),
    )
    .unwrap();
    ops.activate_run("s", "activate-1", &run_document("r", "s"), 1, 1)
        .unwrap();
    (dir, ops)
}

fn assert_record_state_matches_ui(ops: &HotOps) -> serde_json::Value {
    let snapshot: serde_json::Value =
        serde_json::from_slice(&ops.ui_snapshot("s", None).unwrap()).unwrap();
    let compact: serde_json::Value =
        serde_json::from_slice(&ops.record_state("s").unwrap()).unwrap();
    let expected = json!({
        "status": snapshot["session"]["status"],
        "activeRunId": snapshot["session"]["activeRunId"],
        "pendingResumeToken": snapshot["session"]["pendingResumeToken"],
        "blockedReason": snapshot["session"]["blockedReason"],
        "updatedAt": snapshot["session"]["updatedAt"],
    });
    assert_eq!(compact, expected);
    compact
}

#[test]
fn record_state_matches_published_control_transitions_and_reopen() {
    let (dir, ops) = started("record-state-controls");
    assert_record_state_matches_ui(&ops);
    for (index, status) in [
        "waiting_permission",
        "waiting_input",
        "paused",
        "running",
        "cancelled",
        "interrupted",
        "failed",
        "completed",
    ]
    .iter()
    .enumerate()
    {
        let fence = ops.snapshot("s").unwrap();
        let waiting = status.starts_with("waiting_");
        let active = waiting || *status == "running";
        let patch = json!({
            "status": status,
            "activeRunId": if active { Some("r") } else { None },
            "pendingResumeToken": if waiting { Some("resume") } else { None },
            "blockedReason": if *status == "failed" { Some("failure") } else { None },
            "updatedAt": format!("transition-{index}"),
        });
        ops.control(
            "s",
            &format!("state-{index}"),
            fence.epoch,
            fence.revision,
            "session_patch",
            &serde_json::to_vec(&json!({ "patch": patch })).unwrap(),
        )
        .unwrap();
        assert_eq!(assert_record_state_matches_ui(&ops), patch);
    }
    let before = ops.record_state("s").unwrap();
    ops.flush().unwrap();
    drop(ops);
    let ops = HotOps::new(Arc::new(JsonlStore::open(&dir).unwrap()));
    assert_eq!(ops.record_state("s").unwrap(), before);
    assert_record_state_matches_ui(&ops);
    drop(ops);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn record_state_size_is_independent_of_metadata_and_live_history() {
    let (dir, ops) = started("record-state-size");
    let fence = ops.snapshot("s").unwrap();
    ops.control(
        "s",
        "metadata",
        fence.epoch,
        fence.revision,
        "session_patch",
        &serde_json::to_vec(&json!({
            "patch": { "sessionMetadata": { "mcpToolDefinitions": "m".repeat(180_000) } }
        }))
        .unwrap(),
    )
    .unwrap();
    ops.append_stream(
        "s",
        "r",
        "p",
        1,
        1,
        Durability::GroupCommit,
        vec![step("a"), delta("a", "x")],
    )
    .unwrap();
    let before = ops.record_state("s").unwrap();
    let before_ui = ops.ui_snapshot("s", None).unwrap().len();
    for sequence in 2..34 {
        ops.append_stream(
            "s",
            "r",
            "p",
            sequence,
            1,
            Durability::GroupCommit,
            vec![delta("a", &"x".repeat(1024))],
        )
        .unwrap();
    }
    assert_eq!(ops.record_state("s").unwrap(), before);
    assert!(before.len() < 256);
    assert!(ops.ui_snapshot("s", None).unwrap().len() > before_ui + 32_000);
    assert_record_state_matches_ui(&ops);
    drop(ops);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn record_state_preserves_missing_projection_errors() {
    let dir = root("record-state-missing");
    let ops = HotOps::new(Arc::new(JsonlStore::open(&dir).unwrap()));
    assert!(matches!(
        ops.ui_snapshot("missing", None),
        Err(RuntimeError::ProjectionMissing)
    ));
    assert!(matches!(
        ops.record_state("missing"),
        Err(RuntimeError::ProjectionMissing)
    ));
    assert!(ops.ui_snapshot("../invalid", None).is_err());
    assert!(ops.record_state("../invalid").is_err());
    ops.ui_snapshot("s", Some(&seed("s"))).unwrap();
    assert_eq!(
        assert_record_state_matches_ui(&ops),
        json!({
            "status": "queued", "activeRunId": null, "pendingResumeToken": null,
            "blockedReason": null, "updatedAt": "2026-10-20"
        })
    );
    drop(ops);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn appended_events_survive_reopen_with_identical_projection() {
    let (dir, ops) = started("reopen");
    ops.append_stream(
        "s",
        "r",
        "p",
        1,
        1,
        Durability::GroupCommit,
        vec![step("a")],
    )
    .unwrap();
    for sequence in 2..12u64 {
        ops.append_stream(
            "s",
            "r",
            "p",
            sequence,
            1,
            Durability::GroupCommit,
            vec![delta("a", "token ")],
        )
        .unwrap();
    }
    let before = ops.ui_snapshot("s", None).unwrap();
    let snapshot_before = ops.snapshot("s").unwrap();
    ops.flush().unwrap();
    drop(ops);

    let reopened = HotOps::new(Arc::new(JsonlStore::open(&dir).unwrap()));
    assert_eq!(reopened.snapshot("s").unwrap(), snapshot_before);
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&reopened.ui_snapshot("s", None).unwrap())
            .unwrap(),
        serde_json::from_slice::<serde_json::Value>(&before).unwrap()
    );
    let replayed = reopened.replay("s", 0, 256, 4 * 1024 * 1024).unwrap();
    assert_eq!(replayed.len(), 12);
    assert_eq!(replayed.last().unwrap().sequence, 12);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn reclaimed_event_segments_keep_the_session_loadable() {
    let (dir, ops) = started("reclaim");
    ops.append_stream(
        "s",
        "r",
        "p",
        1,
        1,
        Durability::GroupCommit,
        vec![step("a")],
    )
    .unwrap();
    ops.flush().unwrap();
    let events = crate::storage::jsonl::layout::session_dir(&dir, "s")
        .unwrap()
        .join("events-v2");
    assert!(events.join("000000").is_dir());
    assert!(
        events
            .join("000000")
            .join(crate::storage::jsonl::layout::LOG_FILE)
            .is_file()
    );
    assert!(!events.join("000000").join("evts.000000").exists());
    
    assert!(
        events
            .join("000000")
            .join(super::super::layout::LOG_FILE)
            .is_file()
    );
    assert!(!events.join("000000").join("evts.000000").exists());
    
    {
        let handle = ops.handle("s").unwrap();
        handle.actor.lock().files.jsonl_mut().unwrap().extent.frames =
            super::retention::segment_events();
    }
    ops.append_stream(
        "s",
        "r",
        "p",
        2,
        1,
        Durability::GroupCommit,
        vec![delta("a", "next")],
    )
    .unwrap();
    ops.flush_session("s").unwrap();
    
    assert!(!events.join("000000").is_dir());
    assert!(events.join("000001").is_dir());
    drop(ops);
    let restored = super::load::load(&dir, "s").unwrap();
    assert!(restored.checkpoint_commit >= 2);
    assert_eq!(restored.replayed_commits, 0);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn checkpoint_restores_execution_and_replays_only_later_commits_across_rolls() {
    for roll in [false, true] {
        let (dir, ops) = started("checkpoint-tail");
        ops.append_stream(
            "s",
            "r",
            "p",
            1,
            1,
            Durability::GroupCommit,
            vec![step("a")],
        )
        .unwrap();
        ops.flush().unwrap();
        let checkpoint_commit = ops.handle("s").unwrap().actor.lock().commit;
        if roll {
            ops.handle("s").unwrap().actor.lock().files.jsonl_mut().unwrap().extent.frames =
                super::retention::segment_events();
        }
        let input = vec![delta("a", "after checkpoint")];
        let receipt = ops
            .append_stream("s", "r", "p", 2, 1, Durability::GroupCommit, input.clone())
            .unwrap();
        ops.flush_session("s").unwrap();
        let expected: serde_json::Value =
            serde_json::from_slice(&ops.ui_snapshot("s", None).unwrap()).unwrap();
        drop(ops);
        let restored = super::load::load(&dir, "s").unwrap();
        if roll {
            
            
            assert!(restored.checkpoint_commit >= checkpoint_commit);
            assert_eq!(restored.replayed_commits, 0);
        } else {
            assert_eq!(restored.checkpoint_commit, checkpoint_commit);
            assert_eq!(restored.replayed_commits, 1);
        }
        assert_eq!(restored.projection.to_json(), expected);
        let (restored_commit, restored_replayed) =
            (restored.checkpoint_commit, restored.replayed_commits);
        drop(restored);
        let ops = HotOps::new(Arc::new(JsonlStore::open(&dir).unwrap()));
        let retry = ops
            .append_stream("s", "r", "p", 2, 1, Durability::GroupCommit, input)
            .unwrap();
        assert!(retry.reused);
        assert_eq!(retry.last_sequence, receipt.last_sequence);
        drop(ops);
        std::fs::write(
            crate::storage::jsonl::layout::session_dir(&dir, "s")
                .unwrap()
                .join(super::checkpoint::FILE),
            b"torn",
        )
        .unwrap();
        let rebuilt = super::load::load(&dir, "s").unwrap();
        assert!(rebuilt.checkpoint_commit <= restored_commit);
        if roll {
            
            
            
            
            assert!(rebuilt.replayed_commits > 0);
        } else {
            
            
            
            assert!(rebuilt.replayed_commits >= restored_replayed);
            assert_eq!(rebuilt.projection.to_json(), expected);
        }
        drop(rebuilt);
        std::fs::remove_dir_all(dir).unwrap();
    }
}

#[test]
fn a_replayed_append_returns_the_receipt_and_does_not_apply_twice() {
    let (dir, ops) = started("receipt");
    let first = ops
        .append_stream(
            "s",
            "r",
            "p",
            1,
            1,
            Durability::GroupCommit,
            vec![step("a")],
        )
        .unwrap();
    let again = ops
        .append_stream(
            "s",
            "r",
            "p",
            1,
            1,
            Durability::GroupCommit,
            vec![step("a")],
        )
        .unwrap();
    assert!(!first.reused);
    assert!(again.reused);
    assert_eq!(first.last_sequence, again.last_sequence);
    assert_eq!(first.first_sequence, again.first_sequence);
    assert_eq!(ops.replay("s", 0, 256, 1 << 20).unwrap().len(), 2);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn a_stale_epoch_or_producer_gap_is_rejected_without_writing() {
    let (dir, ops) = started("fence");
    let cursor = ops.snapshot("s").unwrap().cursor;
    assert!(matches!(
        ops.append_stream(
            "s",
            "r",
            "p",
            1,
            99,
            Durability::GroupCommit,
            vec![step("a")]
        ),
        Err(RuntimeError::StaleEpoch { .. })
    ));
    assert!(matches!(
        ops.append_stream(
            "s",
            "r",
            "p",
            5,
            1,
            Durability::GroupCommit,
            vec![step("a")]
        ),
        Err(RuntimeError::ProducerSequenceGap { .. })
    ));
    assert_eq!(ops.snapshot("s").unwrap().cursor, cursor);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn a_projection_that_exceeds_the_budget_rejects_the_batch() {
    let (dir, ops) = started("budget");
    ops.append_stream(
        "s",
        "r",
        "p",
        1,
        1,
        Durability::GroupCommit,
        vec![step("a")],
    )
    .unwrap();
    let cursor = ops.snapshot("s").unwrap().cursor;
    let huge = "x".repeat(900 * 1024);
    let result = ops.append_stream(
        "s",
        "r",
        "p",
        2,
        1,
        Durability::GroupCommit,
        vec![delta("a", &huge)],
    );
    assert!(result.is_err());
    assert_eq!(
        ops.snapshot("s").unwrap().cursor,
        cursor,
        "cursor did not advance"
    );
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn finishing_bumps_the_epoch_and_a_replayed_finish_is_idempotent() {
    let (dir, ops) = started("finish");
    let first = ops
        .finish_run("s", "finish-1", "r", "completed", 1, 2, &[])
        .unwrap();
    let again = ops
        .finish_run("s", "finish-1", "r", "completed", 1, 2, &[])
        .unwrap();
    assert!(again.reused);
    assert_eq!(first.snapshot, again.snapshot);
    assert_eq!(first.snapshot.epoch, 2);
    assert!(first.snapshot.active_run_id.is_none());
    std::fs::remove_dir_all(dir).unwrap();
}



fn settle_without_finish(ops: &HotOps) {
    let fence = ops.snapshot("s").unwrap();
    let run_patch = serde_json::to_vec(&json!({
        "runId": "r",
        "patch": {"status": "completed", "completedAt": "2026-10-20T00:00:01Z"}
    }))
    .unwrap();
    ops.control(
        "s",
        "settle-run",
        fence.epoch,
        fence.revision,
        "run_patch",
        &run_patch,
    )
    .unwrap();
    let fence = ops.snapshot("s").unwrap();
    let session_patch = serde_json::to_vec(&json!({
        "patch": {"status": "completed", "activeRunId": null, "updatedAt": "2026-10-20T00:00:02Z"}
    }))
    .unwrap();
    ops.control(
        "s",
        "settle-session",
        fence.epoch,
        fence.revision,
        "session_patch",
        &session_patch,
    )
    .unwrap();
}




fn leak_run_pointer(ops: &HotOps) {
    let handle = ops.handle("s").unwrap();
    {
        let mut actor = handle.actor.lock();
        actor.state.active_run_id = Some("r".to_owned());
        handle.publish(&mut actor);
    }
    ops.flush().unwrap();
}

#[test]
fn a_settled_session_patch_clears_the_durable_run_pointer() {
    let (dir, ops) = started("settle-clears");
    settle_without_finish(&ops);
    let settled = ops.snapshot("s").unwrap();
    assert!(
        settled.active_run_id.is_none(),
        "the settlement owns the pointer"
    );
    
    let admission = ops
        .admit_run(
            "s",
            "admit-2",
            "body-2",
            "r2",
            settled.epoch,
            settled.revision,
            &[],
            &run_document("r2", "s"),
        )
        .unwrap();
    assert_eq!(admission.epoch, settled.epoch);
    assert_eq!(
        ops.snapshot("s").unwrap().active_run_id.as_deref(),
        Some("r2")
    );
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn a_denied_permission_clears_the_durable_run_pointer() {
    let (dir, ops) = started("denied-pointer");
    let fence = ops.snapshot("s").unwrap();
    let request = serde_json::to_vec(&json!({
        "id": "permission", "runId": "r", "action": "ask", "reason": "批准",
        "createdAt": "2026-10-20T00:00:01Z"
    }))
    .unwrap();
    ops.control(
        "s",
        "ask",
        fence.epoch,
        fence.revision,
        "permission_request",
        &request,
    )
    .unwrap();
    let fence = ops.snapshot("s").unwrap();
    ops.control(
        "s",
        "reject",
        fence.epoch,
        fence.revision,
        "permission_reply",
        &serde_json::to_vec(&json!({"id": "permission", "reply": "reject"})).unwrap(),
    )
    .unwrap();
    let settled = ops.snapshot("s").unwrap();
    assert_eq!(
        settled.active_run_id, None,
        "a denied run cannot stay active"
    );
    let view: serde_json::Value =
        serde_json::from_slice(&ops.ui_snapshot("s", None).unwrap()).unwrap();
    assert_eq!(view["session"]["status"], "completed");
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn delegated_approval_does_not_park_or_complete_the_local_run() {
    let (dir, ops) = started("delegated-permission-local-run");
    let command = |key: &str, operation: &str, payload: serde_json::Value| {
        let fence = ops.snapshot("s").unwrap();
        ops.control(
            "s",
            key,
            fence.epoch,
            fence.revision,
            operation,
            &serde_json::to_vec(&payload).unwrap(),
        )
    };
    let view = || -> serde_json::Value {
        serde_json::from_slice(&ops.ui_snapshot("s", None).unwrap()).unwrap()
    };
    let before = view()["session"]["status"].clone();
    command(
        "ask",
        "permission_request",
        json!({
            "id": "acp",
            "action": "ask",
            "reason": "remote operation",
            "metadata": {
                "approvalSource": "delegated-acp",
                "expiresAt": chrono::Utc::now().timestamp_millis() + 30_000
            }
        }),
    )
    .unwrap();
    assert_eq!(view()["session"]["status"], before);
    assert!(
        command(
            "bad-permanent",
            "permission_reply",
            json!({"id": "acp", "reply": "always"}),
        )
        .is_err()
    );
    command(
        "reject",
        "permission_reply",
        json!({"id": "acp", "reply": "reject"}),
    )
    .unwrap();
    assert_eq!(view()["session"]["status"], before);
    assert_eq!(
        ops.snapshot("s").unwrap().active_run_id.as_deref(),
        Some("r")
    );
    assert!(
        command("late-close", "permission_expire", json!({"id":"acp"})).is_err(),
        "closing the remote request cannot rewrite the user reply"
    );
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn delegated_approval_rejects_an_allow_after_its_remote_deadline() {
    let (dir, ops) = started("delegated-permission-expiry");
    let fence = ops.snapshot("s").unwrap();
    let payload = json!({
        "id": "acp", "action": "ask",
        "metadata": { "approvalSource": "delegated-acp", "expiresAt": 1 }
    });
    ops.control(
        "s",
        "ask",
        fence.epoch,
        fence.revision,
        "permission_request",
        &serde_json::to_vec(&payload).unwrap(),
    )
    .unwrap();
    let fence = ops.snapshot("s").unwrap();
    let result = ops.control(
        "s",
        "late",
        fence.epoch,
        fence.revision,
        "permission_reply",
        &serde_json::to_vec(&json!({"id": "acp", "reply": "once"})).unwrap(),
    );
    assert!(result.is_err());
    assert_eq!(
        ops.snapshot("s").unwrap().active_run_id.as_deref(),
        Some("r")
    );
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn admission_reclaims_a_run_left_by_an_older_build() {
    let (dir, ops) = started("reclaim-settled");
    settle_without_finish(&ops);
    leak_run_pointer(&ops);
    let stale = ops.snapshot("s").unwrap();
    assert_eq!(
        stale.active_run_id.as_deref(),
        Some("r"),
        "the legacy leak survived the settled projection"
    );

    let admission = ops
        .admit_run(
            "s",
            "admit-2",
            "body-2",
            "r2",
            stale.epoch,
            stale.revision,
            &[],
            &run_document("r2", "s"),
        )
        .unwrap();
    assert_eq!(
        admission.epoch,
        stale.epoch + 1,
        "reclaiming fences the stale epoch"
    );
    let healed = ops.snapshot("s").unwrap();
    assert_eq!(healed.active_run_id.as_deref(), Some("r2"));
    assert_eq!(healed.epoch, admission.epoch);
    let view: serde_json::Value =
        serde_json::from_slice(&ops.ui_snapshot("s", None).unwrap()).unwrap();
    assert_eq!(view["session"]["activeRunId"], "r2");
    
    assert!(matches!(
        ops.activate_run(
            "s",
            "activate-r",
            &run_document("r", "s"),
            healed.epoch,
            healed.revision
        ),
        Err(RuntimeError::InvalidCommand(_))
    ));
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn a_reopened_session_reclaims_the_same_settled_run() {
    let (dir, ops) = started("reclaim-reopen");
    settle_without_finish(&ops);
    leak_run_pointer(&ops);
    drop(ops);

    let reopened = HotOps::new(Arc::new(JsonlStore::open(&dir).unwrap()));
    let stale = reopened.snapshot("s").unwrap();
    assert_eq!(
        stale.active_run_id.as_deref(),
        Some("r"),
        "the leak is durable"
    );
    reopened
        .admit_run(
            "s",
            "admit-2",
            "body-2",
            "r2",
            stale.epoch,
            stale.revision,
            &[],
            &run_document("r2", "s"),
        )
        .unwrap();
    assert_eq!(
        reopened.snapshot("s").unwrap().active_run_id.as_deref(),
        Some("r2")
    );
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn admission_closes_an_orphaned_open_lease_after_an_older_build_cleared_pointer() {
    let (dir, ops) = started("orphan-open-lease");
    let fence = ops.snapshot("s").unwrap();
    let lease = json!({
        "sessionId": "s", "runId": "r", "epoch": "old-generation",
        "hostId": "old-host", "closed": false,
    });
    ops.control(
        "s",
        "open-old",
        fence.epoch,
        fence.revision,
        "execution_open",
        &serde_json::to_vec(&lease).unwrap(),
    )
    .unwrap();
    
    
    
    {
        let handle = ops.handle("s").unwrap();
        let mut actor = handle.actor.lock();
        actor.state.active_run_id = None;
        handle.publish(&mut actor);
    }
    ops.flush().unwrap();
    let stale = ops.snapshot("s").unwrap();
    assert!(stale.active_run_id.is_none());
    let admission = ops
        .admit_run(
            "s",
            "admit-new",
            "body-new",
            "r2",
            stale.epoch,
            stale.revision,
            &[],
            &run_document("r2", "s"),
        )
        .unwrap();
    assert_eq!(admission.epoch, stale.epoch + 1);
    let healed_fence = ops.snapshot("s").unwrap();
    let healed = ops
        .control(
            "s",
            "orphan-read",
            healed_fence.epoch,
            healed_fence.revision,
            "read",
            b"null",
        )
        .unwrap();
    let healed: serde_json::Value = serde_json::from_slice(&healed.state_json).unwrap();
    assert_eq!(healed["executionLease"]["closed"], true);
    assert_eq!(
        ops.snapshot("s").unwrap().active_run_id.as_deref(),
        Some("r2")
    );
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn a_failed_launch_settles_an_unowned_running_run_atomically() {
    let (dir, ops) = started("failed-launch");
    let fence = ops.snapshot("s").unwrap();
    let lease = json!({
        "sessionId": "s", "runId": "r", "epoch": "failed-generation",
        "hostId": "failed-host", "closed": false,
    });
    let result = ops
        .control(
            "s",
            "fail-launch",
            fence.epoch,
            fence.revision,
            "execution_fail_start",
            &serde_json::to_vec(&json!({
                "executionLease": lease,
                "reason": "execution_open was rejected before the worker started"
            }))
            .unwrap(),
        )
        .unwrap();
    let snapshot = ops.snapshot("s").unwrap();
    assert!(snapshot.active_run_id.is_none());
    let view: serde_json::Value =
        serde_json::from_slice(&ops.ui_snapshot("s", None).unwrap()).unwrap();
    assert_eq!(view["run"]["status"], "failed");
    assert_eq!(view["session"]["status"], "failed");
    assert_eq!(
        view["run"]["stopReason"],
        "execution_open was rejected before the worker started"
    );
    assert!(result.event.is_some());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn finishing_after_a_settled_patch_is_accepted_once() {
    let (dir, ops) = started("finish-after-settle");
    settle_without_finish(&ops);
    let settled = ops.snapshot("s").unwrap();
    assert!(settled.active_run_id.is_none());
    let receipt = ops
        .finish_run(
            "s",
            "finish-2",
            "r",
            "completed",
            settled.epoch,
            settled.revision,
            &[],
        )
        .unwrap();
    assert_eq!(
        receipt.snapshot.epoch,
        settled.epoch + 1,
        "the late finish still fences"
    );
    assert!(
        receipt.event.is_none(),
        "the completion was already published"
    );
    let mut replay = ops
        .finish_run(
            "s",
            "finish-2",
            "r",
            "completed",
            settled.epoch,
            settled.revision,
            &[],
        )
        .unwrap();
    assert!(replay.reused);
    replay.reused = false;
    assert_eq!(replay.snapshot, receipt.snapshot);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn finishing_another_run_after_a_settled_patch_is_rejected() {
    let (dir, ops) = started("finish-other");
    settle_without_finish(&ops);
    let settled = ops.snapshot("s").unwrap();
    assert!(matches!(
        ops.finish_run(
            "s",
            "finish-9",
            "r9",
            "completed",
            settled.epoch,
            settled.revision,
            &[]
        ),
        Err(RuntimeError::InvalidCommand(_))
    ));
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn resuming_republishes_a_cleared_run_pointer() {
    let (dir, ops) = started("resume-pointer");
    let fence = ops.snapshot("s").unwrap();
    
    
    let paused =
        serde_json::to_vec(&json!({"patch": {"status": "paused", "activeRunId": null}})).unwrap();
    ops.control(
        "s",
        "pause",
        fence.epoch,
        fence.revision,
        "session_patch",
        &paused,
    )
    .unwrap();
    let paused = ops.snapshot("s").unwrap();
    assert!(paused.active_run_id.is_none());
    ops.control(
        "s",
        "resume",
        paused.epoch,
        paused.revision,
        "resume",
        &serde_json::to_vec(&json!({"runId": "r"})).unwrap(),
    )
    .unwrap();
    assert_eq!(
        ops.snapshot("s").unwrap().active_run_id.as_deref(),
        Some("r")
    );
    ops.append_stream(
        "s",
        "r",
        "p",
        1,
        1,
        Durability::GroupCommit,
        vec![step("a")],
    )
    .unwrap();
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn admission_still_rejects_a_live_run() {
    let (dir, ops) = started("reclaim-live");
    let fence = ops.snapshot("s").unwrap();
    assert!(matches!(
        ops.admit_run(
            "s",
            "admit-2",
            "body-2",
            "r2",
            fence.epoch,
            fence.revision,
            &[],
            &run_document("r2", "s")
        ),
        Err(RuntimeError::SessionBusy)
    ));
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn admission_does_not_reclaim_a_parked_run() {
    let (dir, ops) = started("reclaim-parked");
    let fence = ops.snapshot("s").unwrap();
    let stop = serde_json::to_vec(&json!({"runId": "r", "reason": "Stopped"})).unwrap();
    ops.control(
        "s",
        "stop-begin",
        fence.epoch,
        fence.revision,
        "stop_begin",
        &stop,
    )
    .unwrap();
    let fence = ops.snapshot("s").unwrap();
    ops.control(
        "s",
        "stop-ack",
        fence.epoch,
        fence.revision,
        "stop_ack",
        &stop,
    )
    .unwrap();
    let parked = ops.snapshot("s").unwrap();
    assert_eq!(
        parked.active_run_id.as_deref(),
        Some("r"),
        "a stopped run stays resumable"
    );
    assert!(matches!(
        ops.admit_run(
            "s",
            "admit-2",
            "body-2",
            "r2",
            parked.epoch,
            parked.revision,
            &[],
            &run_document("r2", "s")
        ),
        Err(RuntimeError::SessionBusy)
    ));
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn a_late_stop_begin_cannot_rearm_a_cleared_fence() {
    let (dir, ops) = started("stop-late-begin");
    let stop = serde_json::to_vec(&json!({"runId": "r", "reason": "Stopped"})).unwrap();
    let fence = ops.snapshot("s").unwrap();
    let begun = ops
        .control(
            "s",
            "stop-begin-1",
            fence.epoch,
            fence.revision,
            "stop_begin",
            &stop,
        )
        .unwrap();
    let control: serde_json::Value = serde_json::from_slice(&begun.state_json).unwrap();
    assert_eq!(
        control["runtimeControl"]["state"], "stopping",
        "a live run is still fenced"
    );
    let fence = ops.snapshot("s").unwrap();
    ops.control(
        "s",
        "stop-ack-1",
        fence.epoch,
        fence.revision,
        "stop_ack",
        &stop,
    )
    .unwrap();
    
    let fence = ops.snapshot("s").unwrap();
    let paused =
        serde_json::to_vec(&json!({"patch": {"status": "paused", "activeRunId": null}})).unwrap();
    ops.control(
        "s",
        "pause",
        fence.epoch,
        fence.revision,
        "session_patch",
        &paused,
    )
    .unwrap();
    
    let fence = ops.snapshot("s").unwrap();
    let late = ops
        .control(
            "s",
            "stop-begin-late",
            fence.epoch,
            fence.revision,
            "stop_begin",
            &stop,
        )
        .unwrap();
    let control: serde_json::Value = serde_json::from_slice(&late.state_json).unwrap();
    assert_eq!(control["runtimeControl"], serde_json::Value::Null);
    assert_eq!(late.snapshot.active_run_id, None);
    
    let fence = ops.snapshot("s").unwrap();
    let admission = ops
        .admit_run(
            "s",
            "admit-2",
            "body-2",
            "r2",
            fence.epoch,
            fence.revision,
            &[],
            &run_document("r2", "s"),
        )
        .unwrap();
    assert_eq!(admission.run_id, "r2");
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn admission_retires_a_stop_fence_whose_stop_never_acknowledged() {
    let (dir, ops) = started("stop-fence-dead-stop");
    let stop = serde_json::to_vec(&json!({"runId": "r", "reason": "Stopped"})).unwrap();
    let fence = ops.snapshot("s").unwrap();
    ops.control(
        "s",
        "stop-begin-1",
        fence.epoch,
        fence.revision,
        "stop_begin",
        &stop,
    )
    .unwrap();
    
    let fence = ops.snapshot("s").unwrap();
    ops.finish_run(
        "s",
        "finish-1",
        "r",
        "interrupted",
        fence.epoch,
        fence.revision,
        &[],
    )
    .unwrap();
    let fence = ops.snapshot("s").unwrap();
    let paused =
        serde_json::to_vec(&json!({"patch": {"status": "paused", "activeRunId": null}})).unwrap();
    ops.control(
        "s",
        "pause",
        fence.epoch,
        fence.revision,
        "session_patch",
        &paused,
    )
    .unwrap();
    let control: serde_json::Value = serde_json::from_slice(
        &ops.control("s", "read-fence", 0, 0, "read_current", &[])
            .unwrap()
            .state_json,
    )
    .unwrap();
    assert_eq!(control["runtimeControl"]["state"], "stopping");
    
    let fence = ops.snapshot("s").unwrap();
    let admission = ops
        .admit_run(
            "s",
            "admit-2",
            "body-2",
            "r2",
            fence.epoch,
            fence.revision,
            &[],
            &run_document("r2", "s"),
        )
        .unwrap();
    assert_eq!(admission.run_id, "r2");
    let control: serde_json::Value = serde_json::from_slice(
        &ops.control("s", "read-fence-2", 0, 0, "read_current", &[])
            .unwrap()
            .state_json,
    )
    .unwrap();
    assert_eq!(control["runtimeControl"], serde_json::Value::Null);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn compaction_lock_reclaims_a_run_that_never_published_finish() {
    let (dir, ops) = started("compaction-reclaim");
    settle_without_finish(&ops);
    
    
    leak_run_pointer(&ops);
    let fence = ops.snapshot("s").unwrap();
    assert_eq!(fence.active_run_id.as_deref(), Some("r"));
    let lock = serde_json::to_vec(&json!({"ownerId": "compactor", "hostId": "host"})).unwrap();
    let receipt = ops
        .control(
            "s",
            "compaction-lock",
            fence.epoch,
            fence.revision,
            "compaction_lock",
            &lock,
        )
        .unwrap();
    assert_eq!(receipt.snapshot.active_run_id, None);
    assert_eq!(ops.snapshot("s").unwrap().active_run_id, None);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn compaction_lock_still_refuses_a_live_run() {
    let (dir, ops) = started("compaction-live");
    let fence = ops.snapshot("s").unwrap();
    let lock = serde_json::to_vec(&json!({"ownerId": "compactor", "hostId": "host"})).unwrap();
    assert!(matches!(
        ops.control(
            "s",
            "compaction-lock",
            fence.epoch,
            fence.revision,
            "compaction_lock",
            &lock,
        ),
        Err(RuntimeError::SessionBusy)
    ));
    assert_eq!(ops.snapshot("s").unwrap().active_run_id.as_deref(), Some("r"));
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn an_ephemeral_append_has_no_sequence_and_no_durable_event() {
    let (dir, ops) = started("ephemeral");
    let cursor = ops.snapshot("s").unwrap().cursor;
    assert!(matches!(
        ops.append_stream(
            "s",
            "r",
            "p",
            1,
            1,
            Durability::Ephemeral,
            vec![delta("a", "live")]
        ),
        Err(RuntimeError::InvalidCommand(_))
    ));
    assert_eq!(ops.snapshot("s").unwrap().cursor, cursor);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn session_patches_follow_the_new_active_run_identity() {
    let (dir, ops) = {
        let dir = root("session-patch-identity");
        let ops = HotOps::new(Arc::new(JsonlStore::open(&dir).unwrap()));
        ops.ui_snapshot("s", Some(&seed("s"))).unwrap();
        (dir, ops)
    };
    let patch = serde_json::to_vec(&json!({
        "patch": {
            "activeRunId": "r",
            "status": "running",
            "updatedAt": "2026-10-20T00:00:01Z"
        }
    }))
    .unwrap();
    ops.control("s", "session-patch-1", 1, 0, "session_patch", &patch)
        .unwrap();
    let title = serde_json::to_vec(&json!({
        "patch": {
            "title": "Persisted title",
            "updatedAt": "2026-10-20T00:00:02Z"
        }
    }))
    .unwrap();
    ops.control("s", "session-patch-2", 1, 1, "session_patch", &title)
        .unwrap();
    let snapshot: serde_json::Value =
        serde_json::from_slice(&ops.ui_snapshot("s", None).unwrap()).unwrap();
    assert_eq!(snapshot["session"]["activeRunId"], "r");
    assert_eq!(snapshot["session"]["title"], "Persisted title");
    ops.flush().unwrap();
    drop(ops);
    let reopened = HotOps::new(Arc::new(JsonlStore::open(&dir).unwrap()));
    let restored: serde_json::Value =
        serde_json::from_slice(&reopened.ui_snapshot("s", None).unwrap()).unwrap();
    assert_eq!(restored["session"]["title"], "Persisted title");
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn session_patch_records_the_last_user_message_position() {
    let (dir, ops) = {
        let dir = root("session-patch-last-user-message");
        let ops = HotOps::new(Arc::new(JsonlStore::open(&dir).unwrap()));
        ops.ui_snapshot("s", Some(&seed("s"))).unwrap();
        (dir, ops)
    };
    
    
    let patch = serde_json::to_vec(&json!({
        "patch": { "lastUserMessageAt": "2026-10-21T09:00:00Z" }
    }))
    .unwrap();
    ops.control("s", "session-patch-position", 1, 0, "session_patch", &patch)
        .unwrap();
    let snapshot: serde_json::Value =
        serde_json::from_slice(&ops.ui_snapshot("s", None).unwrap()).unwrap();
    assert_eq!(
        snapshot["session"]["lastUserMessageAt"],
        "2026-10-21T09:00:00Z"
    );
    ops.flush().unwrap();
    drop(ops);
    let reopened = HotOps::new(Arc::new(JsonlStore::open(&dir).unwrap()));
    let restored: serde_json::Value =
        serde_json::from_slice(&reopened.ui_snapshot("s", None).unwrap()).unwrap();
    assert_eq!(
        restored["session"]["lastUserMessageAt"],
        "2026-10-21T09:00:00Z"
    );
    std::fs::remove_dir_all(dir).unwrap();
}

fn disk_bytes(dir: &std::path::Path) -> u64 {
    std::fs::read_dir(dir)
        .unwrap()
        .filter_map(Result::ok)
        .map(|entry| {
            if entry.path().is_dir() {
                disk_bytes(&entry.path())
            } else {
                entry.metadata().unwrap().len()
            }
        })
        .sum()
}

#[test]
fn delta_storage_grows_with_output_not_context_and_has_no_snapshots_or_index() {
    let (dir, ops) = started("size");
    let prompt = "fixed system instructions ".repeat(8192);
    let patch =
        serde_json::to_vec(&json!({"patch":{"sessionMetadata":{"latestSystemPrompt":prompt}}}))
            .unwrap();
    ops.control("s", "prompt", 1, 2, "session_patch", &patch)
        .unwrap();
    ops.append_stream("s", "r", "p", 1, 1, Durability::Sync, vec![step("a")])
        .unwrap();
    ops.flush().unwrap();
    let base = disk_bytes(&dir);
    for n in 2..=1001 {
        ops.append_stream(
            "s",
            "r",
            "p",
            n,
            1,
            Durability::Sync,
            vec![delta("a", "answer ")],
        )
        .unwrap();
    }
    ops.flush().unwrap();
    let first = disk_bytes(&dir) - base;
    for n in 1002..=2001 {
        ops.append_stream(
            "s",
            "r",
            "p",
            n,
            1,
            Durability::Sync,
            vec![delta("a", "answer ")],
        )
        .unwrap();
    }
    ops.flush().unwrap();
    let second = disk_bytes(&dir) - base - first;
    assert!(
        second < first * 12 / 10,
        "incremental growth: {first} then {second}"
    );
    assert!(
        (first + second) < prompt.len() as u64 * 2000 / 10,
        "must remove over 90% of repeated context writes"
    );
    assert!(!dir.join("index/list.000000").exists());
    assert!(!dir.join("loops").exists());
    let session = crate::storage::jsonl::layout::session_dir(&dir, "s").unwrap();
    assert!(!session.join("000000").exists());
    let events = session.join("events-v2");
    let mut segments: Vec<_> = std::fs::read_dir(&events)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.is_dir())
        .collect();
    segments.sort();
    assert!(!segments.is_empty(), "at least one retained segment exists");
    let mut framed = 0;
    for segment in segments {
        let path = segment.join("log.000000");
        if !path.exists() {
            continue;
        }
        crate::storage::jsonl::seglog::visit_complete(&path, |_, bytes| {
            framed += 1;
            let value: serde_json::Value = serde_json::from_slice(bytes)?;
            assert!(matches!(
                value["t"].as_str(),
                Some("delta_v2" | "event" | "receipt_v2" | "commit_v2")
            ));
            assert!(!String::from_utf8_lossy(bytes).contains(&prompt));
            Ok(())
        })
        .unwrap();
    }
    assert!(framed > 0, "the segment log must hold committed frames");
    let before = ops.ui_snapshot("s", None).unwrap();
    drop(ops);
    let ops = HotOps::new(Arc::new(JsonlStore::open(&dir).unwrap()));
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&before).unwrap(),
        serde_json::from_slice::<serde_json::Value>(&ops.ui_snapshot("s", None).unwrap()).unwrap()
    );
    assert!(
        ops.store()
            .as_any()
            .downcast_ref::<JsonlStore>()
            .expect("jsonl engine")
            .list()
            .read()
            .len()
            == 1
    );
    println!(
        "v2 storage: first 1000 events {first} bytes, second 1000 {second} bytes; repeated context baseline {} bytes",
        prompt.len() * 2000
    );
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn uncommitted_v2_tail_never_becomes_visible_on_reopen_or_retry() {
    let (dir, ops) = started("uncommitted-v2");
    ops.append_stream("s", "r", "p", 1, 1, Durability::Sync, vec![step("a")])
        .unwrap();
    let before = ops.ui_snapshot("s", None).unwrap();
    drop(ops);
    let path = crate::storage::jsonl::layout::session_dir(&dir, "s")
        .unwrap()
        .join("events-v2/000000/log.000000");
    let original = std::fs::metadata(&path).unwrap().len();
    let mut file = std::fs::OpenOptions::new()
        .append(true)
        .open(&path)
        .unwrap();
    use std::io::Write;
    let bytes = serde_json::to_vec(&json!({"t":"event","s":999,"r":"r","k":"bad","p":{}})).unwrap();
    file.write_all(&(bytes.len() as u32).to_le_bytes()).unwrap();
    file.write_all(&bytes).unwrap();
    file.write_all(&[12, 0]).unwrap();
    drop(file);
    let ops = HotOps::new(Arc::new(JsonlStore::open(&dir).unwrap()));
    
    assert!(std::fs::metadata(&path).unwrap().len() > original);
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&before).unwrap(),
        serde_json::from_slice::<serde_json::Value>(&ops.ui_snapshot("s", None).unwrap()).unwrap()
    );
    assert_eq!(std::fs::metadata(&path).unwrap().len(), original);
    ops.append_stream(
        "s",
        "r",
        "p",
        2,
        1,
        Durability::Sync,
        vec![delta("a", "new")],
    )
    .unwrap();
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn thinking_only_partial_is_preserved_and_finish_receipt_survives_restart() {
    let (dir, ops) = started("thought-partial");
    ops.append_stream("s", "r", "p", 1, 1, Durability::Sync, vec![step("a")])
        .unwrap();
    let mut thought = delta("a", "reasoning text");
    thought.kind = "thought_delta".into();
    let mut value: serde_json::Value = serde_json::from_slice(&thought.payload).unwrap();
    value["chunk"]["type"] = json!("thought_delta");
    thought.payload = serde_json::to_vec(&value).unwrap();
    ops.append_stream("s", "r", "p", 2, 1, Durability::Sync, vec![thought])
        .unwrap();
    drop(ops);
    let ops = HotOps::new(Arc::new(JsonlStore::open(&dir).unwrap()));
    let receipt = ops
        .finish_run("s", "interrupted", "r", "interrupted", 1, 2, &[])
        .unwrap();
    let event: serde_json::Value =
        serde_json::from_slice(&receipt.event.as_ref().unwrap().payload).unwrap();
    assert_eq!(event["chunk"]["message"]["id"], "msg_partial_r_a");
    assert_eq!(
        event["chunk"]["message"]["metadata"]["thought"],
        "reasoning text"
    );
    drop(ops);
    let ops = HotOps::new(Arc::new(JsonlStore::open(&dir).unwrap()));
    let retry = ops
        .finish_run("s", "interrupted", "r", "interrupted", 1, 2, &[])
        .unwrap();
    assert!(retry.reused);
    assert_eq!(
        serde_json::to_value(receipt.event).unwrap(),
        serde_json::to_value(retry.event).unwrap()
    );
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn rolling_segments_replay_changes_and_preserve_producer_receipts() {
    let (dir, ops) = started("roll-v2");
    ops.append_stream("s", "r", "p", 1, 1, Durability::Sync, vec![step("a")])
        .unwrap();
    
    ops.handle("s").unwrap().actor.lock().files.jsonl_mut().unwrap().extent.frames =
        super::retention::segment_events();
    let receipt = ops
        .append_stream(
            "s",
            "r",
            "p",
            2,
            1,
            Durability::Sync,
            vec![delta("a", "after roll")],
        )
        .unwrap();
    ops.flush().unwrap();
    let before = ops.ui_snapshot("s", None).unwrap();
    drop(ops);
    let ops = HotOps::new(Arc::new(JsonlStore::open(&dir).unwrap()));
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&before).unwrap(),
        serde_json::from_slice::<serde_json::Value>(&ops.ui_snapshot("s", None).unwrap()).unwrap()
    );
    assert!(
        ops.append_stream(
            "s",
            "r",
            "p",
            2,
            1,
            Durability::Sync,
            vec![delta("a", "after roll")]
        )
        .unwrap()
        .reused
    );
    assert_eq!(ops.snapshot("s").unwrap().cursor, receipt.last_sequence);
    ops.append_stream(
        "s",
        "r",
        "p",
        3,
        1,
        Durability::Sync,
        vec![delta("a", " again")],
    )
    .unwrap();
    assert!(
        crate::storage::jsonl::layout::session_dir(&dir, "s")
            .unwrap()
            .join("events-v2/000001")
            .exists()
    );
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn loop_start_identity_is_small_and_durable_without_an_execution_snapshot() {
    let dir = root("loop-identity");
    let ops = HotOps::new(Arc::new(JsonlStore::open(&dir).unwrap()));
    assert!(
        ops.claim_agent_loop("aloop_test", "fingerprint", Some("request"), Some("run"))
            .unwrap()
    );
    drop(ops);
    let ops = HotOps::new(Arc::new(JsonlStore::open(&dir).unwrap()));
    assert!(
        !ops.claim_agent_loop("aloop_test", "fingerprint", Some("request"), Some("run"))
            .unwrap()
    );
    assert!(
        ops.claim_agent_loop("aloop_test", "different", Some("request"), Some("run"))
            .is_err()
    );
    assert!(
        std::fs::metadata(dir.join("loop-receipts/aloop_test.json"))
            .unwrap()
            .len()
            < 512
    );
    assert!(!dir.join("loops").exists());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn workspace_binding_is_idle_only_and_fences_prepared_runs() {
    let dir = root("workspace-binding");
    let ops = HotOps::new(Arc::new(JsonlStore::open(&dir).unwrap()));
    ops.ui_snapshot("s", Some(&seed("s"))).unwrap();
    let change = serde_json::to_vec(&json!({
        "expectedBindingRevision": 0,
        "patch": {"sessionMetadata": {"backend": {"workspaceBindingRevision": 1, "workDir": "/worktree"}}}
    })).unwrap();
    ops.control("s", "bind", 1, 0, "workspace_bind", &change)
        .unwrap();
    let fence = ops.snapshot("s").unwrap();
    assert!(matches!(
        ops.control(
            "s",
            "stale-bind",
            fence.epoch,
            fence.revision,
            "workspace_bind",
            &change
        ),
        Err(RuntimeError::InvalidCommand(_))
    ));
    let stale = serde_json::to_vec(&json!({"id":"r", "sessionId":"s", "status":"queued", "startedAt":"2026-10-23", "metadata":{"runtime":{"workspaceBindingRevision":0}}})).unwrap();
    assert!(matches!(
        ops.admit_run(
            "s",
            "stale-run",
            "body",
            "r",
            fence.epoch,
            fence.revision,
            &[],
            &stale
        ),
        Err(RuntimeError::InvalidCommand(_))
    ));
    let current = serde_json::to_vec(&json!({"id":"r", "sessionId":"s", "status":"queued", "startedAt":"2026-10-23", "metadata":{"runtime":{"workspaceBindingRevision":1}}})).unwrap();
    ops.admit_run(
        "s",
        "current-run",
        "body",
        "r",
        fence.epoch,
        fence.revision,
        &[],
        &current,
    )
    .unwrap();
    let fence = ops.snapshot("s").unwrap();
    let second = serde_json::to_vec(&json!({"expectedBindingRevision":1,"patch":{"sessionMetadata":{"backend":{"workspaceBindingRevision":2}}}})).unwrap();
    assert!(matches!(
        ops.control(
            "s",
            "busy-bind",
            fence.epoch,
            fence.revision,
            "workspace_bind",
            &second
        ),
        Err(RuntimeError::SessionBusy)
    ));
    drop(ops);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn metadata_compare_and_set_rejects_a_stale_mailbox_after_reopen() {
    let (dir, ops) = started("metadata-cas");
    let first = json!({"schema":1,"eventSeq":1,"status":"running"});
    let fence = ops.snapshot("s").unwrap();
    ops.control(
        "s",
        "mailbox-first",
        fence.epoch,
        fence.revision,
        "session_patch",
        &serde_json::to_vec(&json!({
            "expectedMetadata":{"key":"subagentControl","value":null},
            "patch":{"sessionMetadata":{"subagentControl":first}}
        }))
        .unwrap(),
    )
    .unwrap();
    ops.flush().unwrap();
    drop(ops);
    let ops = HotOps::new(Arc::new(JsonlStore::open(&dir).unwrap()));
    let fence = ops.snapshot("s").unwrap();
    let stale = ops.control(
        "s",
        "mailbox-stale",
        fence.epoch,
        fence.revision,
        "session_patch",
        &serde_json::to_vec(&json!({
            "expectedMetadata":{"key":"subagentControl","value":null},
            "patch":{"sessionMetadata":{"subagentControl":{"schema":1,"eventSeq":2}}}
        }))
        .unwrap(),
    );
    assert!(
        matches!(stale, Err(RuntimeError::InvalidCommand(message)) if message.contains("METADATA_CONFLICT"))
    );
    let fence = ops.snapshot("s").unwrap();
    ops.control(
        "s",
        "mailbox-next",
        fence.epoch,
        fence.revision,
        "session_patch",
        &serde_json::to_vec(&json!({
            "expectedMetadata":{"key":"subagentControl","value":first},
            "patch":{"sessionMetadata":{"subagentControl":{"schema":1,"eventSeq":2}}}
        }))
        .unwrap(),
    )
    .unwrap();
    drop(ops);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn workspace_binding_accepts_only_the_live_agent_lease() {
    let (dir, ops) = started("agent-workspace-binding");
    let lease = json!({"sessionId":"s", "runId":"r", "epoch":"generation", "hostId":"host"});
    let fence = ops.snapshot("s").unwrap();
    ops.control(
        "s",
        "open",
        fence.epoch,
        fence.revision,
        "execution_open",
        &serde_json::to_vec(&lease).unwrap(),
    )
    .unwrap();
    let change = json!({"execution":lease, "expectedBindingRevision":0,
        "patch":{"sessionMetadata":{"backend":{"workspaceBindingRevision":1,"workDir":"/tree"}}}});
    let fence = ops.snapshot("s").unwrap();
    let mut stale = change.clone();
    stale["execution"]["epoch"] = json!("old-generation");
    assert!(matches!(
        ops.control(
            "s",
            "stale-agent",
            fence.epoch,
            fence.revision,
            "workspace_bind",
            &serde_json::to_vec(&stale).unwrap()
        ),
        Err(RuntimeError::ExecutionSuperseded(_))
    ));
    ops.control(
        "s",
        "agent-bind",
        fence.epoch,
        fence.revision,
        "workspace_bind",
        &serde_json::to_vec(&change).unwrap(),
    )
    .unwrap();
    assert_eq!(
        ops.snapshot("s").unwrap().active_run_id.as_deref(),
        Some("r")
    );
    let fence = ops.snapshot("s").unwrap();
    ops.control(
        "s",
        "close",
        fence.epoch,
        fence.revision,
        "execution_close",
        &serde_json::to_vec(&lease).unwrap(),
    )
    .unwrap();
    let fence = ops.snapshot("s").unwrap();
    let mut closed = change;
    closed["expectedBindingRevision"] = json!(1);
    closed["patch"]["sessionMetadata"]["backend"]["workspaceBindingRevision"] = json!(2);
    assert!(matches!(
        ops.control(
            "s",
            "closed-agent",
            fence.epoch,
            fence.revision,
            "workspace_bind",
            &serde_json::to_vec(&closed).unwrap()
        ),
        Err(RuntimeError::ExecutionSuperseded(_))
    ));
    drop(ops);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn ui_snapshot_encodes_each_published_generation_once() {
    let dir = root("ui-snapshot-encode-cache");
    let ops = HotOps::new(Arc::new(JsonlStore::open(&dir).unwrap()));
    ops.ui_snapshot("s", Some(&seed("s"))).unwrap();
    let handle = ops.handle("s").unwrap();
    assert!(
        handle.read().ui_bytes.get().is_none(),
        "a seed hands back its own bytes"
    );

    let first = ops.ui_snapshot("s", None).unwrap();
    let cached = handle.read().ui_bytes.clone();
    assert_eq!(cached.get().unwrap(), &first);
    assert_eq!(ops.ui_snapshot("s", None).unwrap(), first);
    assert!(
        Arc::ptr_eq(&cached, &handle.read().ui_bytes),
        "the same generation keeps its encoded bytes"
    );

    ops.admit_run(
        "s",
        "admit-1",
        "body",
        "r",
        1,
        0,
        &[],
        &run_document("r", "s"),
    )
    .unwrap();
    assert!(
        handle.read().ui_bytes.get().is_none(),
        "a new generation starts uncached"
    );
    let admitted: serde_json::Value =
        serde_json::from_slice(&ops.ui_snapshot("s", None).unwrap()).unwrap();
    assert_eq!(admitted["session"]["activeRunId"], "r");
    assert_ne!(ops.ui_snapshot("s", None).unwrap(), first);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn control_publish_keeps_the_encoded_projection() {
    let dir = root("ui-snapshot-encode-cache-control");
    let ops = HotOps::new(Arc::new(JsonlStore::open(&dir).unwrap()));
    ops.ui_snapshot("s", Some(&seed("s"))).unwrap();
    let handle = ops.handle("s").unwrap();
    let before = ops.ui_snapshot("s", None).unwrap();
    let generation = handle.read().ui_bytes.clone();
    {
        let actor = handle.actor.lock();
        handle.publish_control(&actor);
    }
    assert!(
        Arc::ptr_eq(&generation, &handle.read().ui_bytes),
        "a control-only publish must not invalidate the encoded projection"
    );
    assert_eq!(ops.ui_snapshot("s", None).unwrap(), before);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn a_reclaimed_session_loads_after_its_checkpoint_is_lost() {
    let (dir, ops) = started("gap-adopt");
    ops.append_stream(
        "s",
        "r",
        "p",
        1,
        1,
        Durability::GroupCommit,
        vec![step("a")],
    )
    .unwrap();
    
    
    {
        let handle = ops.handle("s").unwrap();
        handle.actor.lock().files.jsonl_mut().unwrap().extent.frames =
            super::retention::segment_events();
    }
    ops.append_stream(
        "s",
        "r",
        "p",
        2,
        1,
        Durability::GroupCommit,
        vec![delta("a", "next")],
    )
    .unwrap();
    ops.flush_session("s").unwrap();
    let last = ops.snapshot("s").unwrap().cursor;
    let session_dir = crate::storage::jsonl::layout::session_dir(&dir, "s").unwrap();
    let events = session_dir.join(crate::storage::jsonl::layout::EVENTS_DIR);
    assert!(
        !events.join("000000").is_dir(),
        "the anchored segment should have been reclaimed"
    );
    
    
    let checkpoint = session_dir.join(super::checkpoint::FILE);
    std::fs::remove_file(&checkpoint).unwrap();
    std::fs::remove_file(crate::storage::jsonl::checkpoint::backup_path(&checkpoint)).unwrap();
    drop(ops);
    let restored = super::load::load(&dir, "s").unwrap();
    assert!(restored.replayed_commits >= 1);
    assert_eq!(restored.projection.cursor, last);
    assert_eq!(restored.state.cursor, last);
    assert_eq!(
        restored.projection.session.get("id"),
        Some(&crate::storage::jsonl::segment::PValue::String("s".into()))
    );
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn a_replayed_finish_tolerates_a_rebuilt_run_document() {
    let (dir, ops) = started("finish-document-drift");
    let first = ops
        .finish_run(
            "s",
            "finish-drift",
            "r",
            "completed",
            1,
            2,
            br#"{"id":"r","sessionId":"s","status":"completed","completedAt":"2026-01-01T00:00:00Z"}"#,
        )
        .unwrap();
    
    
    let again = ops
        .finish_run(
            "s",
            "finish-drift",
            "r",
            "completed",
            1,
            2,
            br#"{"id":"r","sessionId":"s","status":"completed","completedAt":"2026-01-01T00:00:09Z"}"#,
        )
        .unwrap();
    assert!(again.reused);
    assert_eq!(first.snapshot, again.snapshot);
    
    
    
    let late = ops
        .finish_run("s", "finish-drift", "r", "failed", 1, 2, &[])
        .unwrap();
    assert!(late.reused);
    assert_eq!(first.snapshot, late.snapshot);
    
    assert!(matches!(
        ops.finish_run("s", "finish-drift", "r2", "failed", 1, 2, &[]),
        Err(RuntimeError::RequestConflict)
    ));
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn a_stale_stop_patch_cannot_end_the_next_run() {
    let (dir, ops) = started("stop-run-identity");
    let fence = ops.snapshot("s").unwrap();
    let error = ops
        .control(
            "s",
            "old-stop",
            fence.epoch,
            fence.revision,
            "session_patch",
            &serde_json::to_vec(&json!({
                "expectedRunId": "old-run",
                "patch": {"status":"interrupted", "activeRunId":null}
            }))
            .unwrap(),
        )
        .expect_err("stale run");
    assert!(error.to_string().contains("RUN_CHANGED:"));
    assert_eq!(
        ops.snapshot("s").unwrap().active_run_id.as_deref(),
        Some("r")
    );
    let view: serde_json::Value =
        serde_json::from_slice(&ops.ui_snapshot("s", None).unwrap()).unwrap();
    assert_eq!(view["session"]["status"], "running");
    drop(ops);
    std::fs::remove_dir_all(dir).unwrap();
}
