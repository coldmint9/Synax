

use std::sync::Arc;

use serde_json::Value;

use super::HistoryOps;
use super::json::{boolean, number, object, text};
use super::wire::HistoryError;
use crate::storage::jsonl::store::JsonlStore;
use crate::storage::v3::session::test_support::test_store;

fn temp_root(label: &str) -> std::path::PathBuf {
    std::env::temp_dir().join(format!("synax-history-{label}-{}", uuid::Uuid::new_v4()))
}

fn open(root: &std::path::Path) -> (Arc<JsonlStore>, HistoryOps) {
    let store = Arc::new(JsonlStore::open(root).unwrap());
    let ops = HistoryOps::new(store.clone());
    (store, ops)
}

fn temp() -> Value {
    Value::Object(Default::default())
}

#[test]
fn full_fork_needs_no_message_checkpoint_and_purge_cannot_resurrect_source() {
    use crate::storage::jsonl::hot::HotOps;
    let root = temp_root("session-actions");
    let (store, ops) = open(&root);
    let hot = HotOps::new(store.clone());
    hot.ui_snapshot("s", Some(br#"{"id":"s","projectId":"p","status":"completed","updatedAt":"2026-10-25T00:00:00Z"}"#)).unwrap();
    let retained = hot.handle("s").unwrap();
    ok(
        &ops,
        "s",
        "messages",
        "append_entities",
        objects(serde_json::json!([
            message("first", 1, "Original input"),
            message("last", 2, "Complete reply")
        ])),
    );
    let payload =
        serde_json::json!({"sourceSessionId":"s","fullHistory":true,"allowSourceChanges":true});
    let fork = ok(&ops, "copy", "fork", "fork_copy", payload.clone());
    assert_eq!(ok(&ops, "copy", "fork", "fork_copy", payload.clone()), fork);
    let messages = ok(&ops, "copy", "messages", "list_messages", temp());
    assert_eq!(messages["items"].as_array().unwrap().len(), 2);
    assert_eq!(messages["items"][1]["content"], "Complete reply");
    assert_ne!(messages["items"][0]["id"], "first");
    let source_dir = super::layout::session_dir(&root, "s").unwrap();
    assert_eq!(
        ok(&ops, "s", "purge", "session_purge", temp())["deleted"],
        true
    );
    assert!(!source_dir.exists());
    assert!(store.session_summary("s").is_err());
    assert!(store.list().read().get("s").is_none());
    assert!(
        call(
            &ops,
            "s",
            "late",
            "append_entities",
            objects(serde_json::json!([message("late", 3, "Late write")]))
        )
        .is_err()
    );
    assert!(retained.seed(br#"{"id":"s","title":"Resurrect"}"#).is_err());
    drop(retained);
    hot.flush().unwrap();
    assert!(!source_dir.exists());
    assert_eq!(
        ok(&ops, "s", "retry", "session_purge", temp())["deleted"],
        true
    );
    assert_eq!(
        ok(&ops, "copy", "after-delete", "list_messages", temp()),
        messages
    );
    drop(hot);
    drop(ops);
    drop(store);
    let (store, ops) = open(&root);
    assert!(store.session("s").is_err());
    assert_eq!(
        ok(&ops, "copy", "reopened", "list_messages", temp()),
        messages
    );
    assert!(!source_dir.exists());
    drop(ops);
    drop(store);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn full_fork_copies_empty_and_compacted_conversations() {
    let root = temp_root("full-fork-without-pin");
    let (store, ops) = open(&root);
    ok(
        &ops,
        "empty",
        "fork",
        "fork_copy",
        serde_json::json!({"sourceSessionId":"s","fullHistory":true,"allowSourceChanges":true}),
    );
    assert!(
        ok(&ops, "empty", "messages", "list_messages", temp())["items"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    let active = begin_context(&ops);
    let checkpoint = checkpoint_candidate(&active);
    ok(
        &ops,
        "s",
        "commit-context",
        "context_commit",
        serde_json::json!({"checkpoint":checkpoint}),
    );
    ok(
        &ops,
        "compacted",
        "fork",
        "fork_copy",
        serde_json::json!({"sourceSessionId":"s","fullHistory":true,"allowSourceChanges":true}),
    );
    assert_eq!(
        ok(&ops, "compacted", "messages", "list_messages", temp())["items"][0]["content"],
        "Historical evidence"
    );
    assert_eq!(
        ok(&ops, "compacted", "context", "context_current", temp())["checkpoint"]["sessionId"],
        "compacted"
    );
    drop(ops);
    drop(store);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn full_fork_reads_a_source_log_whose_plain_prefix_was_folded() {
    
    
    
    
    let root = temp_root("fork-folded-source");
    let (store, ops) = open(&root);
    ok(
        &ops,
        "s",
        "messages",
        "append_entities",
        objects(serde_json::json!([
            message("first", 1, "Original input"),
            message("last", 2, "Complete reply")
        ])),
    );
    drop(ops);
    drop(store);

    let report = super::compaction::compact_cold_logs(
        &root,
        &super::compaction::CompactionOptions {
            min_pending: 0,
            min_idle: std::time::Duration::ZERO,
            max_files: 4,
            dry_run: false,
        },
    );
    assert_eq!(report.folded, 1, "{}", report.summary());

    let (store, ops) = open(&root);
    ok(
        &ops,
        "copy",
        "fork",
        "fork_copy",
        serde_json::json!({"sourceSessionId":"s","fullHistory":true,"allowSourceChanges":true}),
    );
    let messages = ok(&ops, "copy", "messages", "list_messages", temp());
    assert_eq!(messages["items"].as_array().unwrap().len(), 2);
    assert_eq!(messages["items"][1]["content"], "Complete reply");

    
    
    ok(
        &ops,
        "s",
        "later",
        "append_entities",
        objects(serde_json::json!([message("third", 3, "Later input")])),
    );
    ok(
        &ops,
        "later",
        "fork",
        "fork_copy",
        serde_json::json!({"sourceSessionId":"s","fullHistory":true,"allowSourceChanges":true}),
    );
    let later = ok(&ops, "later", "messages", "list_messages", temp());
    assert_eq!(later["items"].as_array().unwrap().len(), 3);
    assert_eq!(later["items"][2]["content"], "Later input");
    drop(ops);
    drop(store);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn session_purge_retry_after_a_durable_marker_never_recreates_history_on_drop() {
    let root = temp_root("purge-retry");
    let (store, ops) = open(&root);
    ok(
        &ops,
        "s",
        "messages",
        "append_entities",
        objects(serde_json::json!([message("m", 1, "Erase this")])),
    );
    let marker = super::layout::deletion_marker(&root, "s");
    std::fs::create_dir_all(marker.parent().unwrap()).unwrap();
    std::fs::write(marker, b"").unwrap();
    ok(&ops, "s", "resume-purge", "session_purge", temp());
    drop(ops);
    drop(store);
    assert!(!super::layout::session_dir(&root, "s").unwrap().exists());
    std::fs::remove_dir_all(root).unwrap();
}

fn begin_context(ops: &HistoryOps) -> Value {
    let head = ok(
        ops,
        "s",
        "context-seed",
        "append_entities",
        objects(serde_json::json!([
            message("old-message", 1, "Historical evidence"),
            {"kind":"runtime.step","value":{"id":"old-step","sessionId":"s","runId":"old-run",
                "index":1,"status":"completed","startedAt":"2026-10-23T00:00:00Z"}}
        ])),
    );
    ok(
        ops,
        "s",
        "context-begin",
        "context_begin",
        serde_json::json!({
            "runId":"compact-run","stepId":"compact-step","throughStepId":"old-step","expectedRevision":head["revision"]
        }),
    )
}

fn checkpoint_candidate(active: &Value) -> Value {
    serde_json::json!({"version":1,"id":"checkpoint-1","sessionId":"s","compactionRunId":active["runId"],
        "throughRevision":active["throughRevision"],"throughStepId":active["throughStepId"],
        "summary":{"goal":["Investigate"],"constraints":[],"decisions":[],"completedWork":[],
            "evidence":[],"failures":[],"openQuestions":[],"nextActions":["Continue"]},
        "sourceRefs":[],"sourceFingerprint":active["sourceFingerprint"],"createdAt":"2026-10-23T01:00:00Z"})
}

#[test]
fn complete_fork_copies_later_history_and_relationships_once_and_survives_source_deletion() {
    let root = temp_root("complete-fork");
    let (store, ops) = open(&root);
    let head = ok(
        &ops,
        "s",
        "first",
        "append_entities",
        objects(serde_json::json!([
            message("m-first", 1, "original message"),
            {"kind":"runtime.run","value":{"id":"run-1","sessionId":"s","status":"completed"}},
            {"kind":"runtime.work","value":{"id":"work-1","sessionId":"s","objective":"unchanged"}}
        ])),
    );
    ok(
        &ops,
        "s",
        "pin",
        "checkpoint",
        serde_json::json!({"objectId":head["objectId"],"pinId":"selected",
        "metadata":{"kind":"reply","messageId":"m-first"}}),
    );
    let head = ok(
        &ops,
        "s",
        "later",
        "append_entities",
        objects(serde_json::json!([
            message("m-later", 2, "Keep this later history too"),
            {"kind":"runtime.step","value":{"id":"step-1","sessionId":"s","runId":"run-1","status":"completed","index":1}},
            {"kind":"runtime.part","value":{"id":"part-1","sessionId":"s","runId":"run-1","stepId":"step-1","content":"Evidence"}},
            {"kind":"runtime.run","value":{"id":"running","sessionId":"s","status":"running","metadata":{"executionLease":{},"rustLoopId":"live"}}},
            {"kind":"runtime.plan","value":{"id":"plan-1","sessionId":"s","revision":1,"title":"Original plan"}}
        ])),
    );
    let payload = serde_json::json!({"sourceSessionId":"s","checkpointId":"selected","expectedRevision":head["revision"],
        "sessionMetadata":{"activeWorkId":"work-1","planId":"plan-1"}});
    let forked = ok(&ops, "copy", "copy-request", "fork_copy", payload.clone());
    assert_eq!(forked["sourceRevision"], head["revision"]);
    assert_eq!(
        ok(&ops, "copy", "copy-request", "fork_copy", payload.clone()),
        forked
    );
    let messages = ok(&ops, "copy", "messages", "list_messages", temp());
    assert_eq!(messages["items"].as_array().unwrap().len(), 2);
    assert_eq!(
        messages["items"][1]["content"],
        "Keep this later history too"
    );
    assert_eq!(messages["items"][0]["sessionId"], "copy");
    assert_ne!(messages["items"][0]["id"], "m-first");
    let step = ok(&ops, "copy", "steps", "list_steps", temp())["items"][0].clone();
    let part = ok(&ops, "copy", "parts", "list_parts", temp())["items"][0].clone();
    assert_eq!(part["stepId"], step["id"]);
    assert_eq!(part["runId"], step["runId"]);
    let work = ok(&ops, "copy", "work", "list_work", temp())["items"][0].clone();
    assert_eq!(forked["sessionMetadata"]["activeWorkId"], work["id"]);
    let runs = ok(&ops, "copy", "runs", "list_runs", temp());
    assert!(
        runs["items"]
            .as_array()
            .unwrap()
            .iter()
            .all(|run| run["status"] != "running" && run["metadata"]["rustLoopId"].is_null())
    );
    assert_eq!(ok(&ops, "s", "head", "head_read", temp()), head);
    drop(ops);
    drop(store);
    std::fs::remove_dir_all(super::layout::session_dir(&root, "s").unwrap()).unwrap();
    let (store, ops) = open(&root);
    assert_eq!(
        ok(&ops, "copy", "copy-request", "fork_copy", payload),
        forked
    );
    assert_eq!(
        ok(&ops, "copy", "messages", "list_messages", temp()),
        messages
    );
    assert_eq!(ok(&ops, "copy", "verify", "verify", temp())["ok"], true);
    drop(ops);
    drop(store);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn failed_fork_never_publishes_history_and_cold_open_cleans_abandoned_staging() {
    let root = temp_root("fork-failure");
    let (store, ops) = open(&root);
    let head = ok(
        &ops,
        "s",
        "seed",
        "append_entities",
        objects(serde_json::json!([message(
            "message",
            1,
            "Source remains intact"
        )])),
    );
    ok(
        &ops,
        "s",
        "pin",
        "checkpoint",
        serde_json::json!({"objectId":head["objectId"],"pinId":"entry","metadata":{"messageId":"message"}}),
    );
    let payload = serde_json::json!({"sourceSessionId":"s","checkpointId":"entry","allowSourceChanges":true,"testFailBeforePublish":true});
    assert!(
        call(&ops, "copy", "copy", "fork_copy", payload.clone())
            .unwrap_err()
            .to_string()
            .contains("injected publish failure")
    );
    assert_eq!(ok(&ops, "copy", "head", "head_read", temp())["revision"], 0);
    assert!(
        ok(
            &ops,
            "copy",
            "status",
            "fork_status",
            serde_json::json!({"requestId":"copy"})
        )["result"]
            .is_null()
    );
    let directory = super::history_path(&root, "copy").unwrap();
    assert!(std::fs::read_dir(&directory).unwrap().all(|entry| {
        !entry
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with(".fork-")
    }));
    drop(ops);
    drop(store);
    std::fs::create_dir_all(directory.join(".fork-crashed")).unwrap();
    std::fs::write(directory.join(".fork-crashed/partial"), b"not committed").unwrap();
    let (store, ops) = open(&root);
    let mut retry = payload;
    retry["testFailBeforePublish"] = serde_json::json!(false);
    ok(&ops, "copy", "copy", "fork_copy", retry);
    assert!(!directory.join(".fork-crashed").exists());
    assert_eq!(
        ok(&ops, "s", "messages", "list_messages", temp())["items"][0]["content"],
        "Source remains intact"
    );
    assert_eq!(
        ok(&ops, "copy", "messages", "list_messages", temp())["items"][0]["content"],
        "Source remains intact"
    );
    drop(ops);
    drop(store);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn complete_fork_preserves_checkpoint_seals_and_original_source_references() {
    let root = temp_root("fork-checkpoint");
    let (store, ops) = open(&root);
    let active = begin_context(&ops);
    let source = ok(
        &ops,
        "s",
        "read-source",
        "context_read",
        serde_json::json!({"kind":"message","id":"old-message"}),
    );
    let mut checkpoint = checkpoint_candidate(&active);
    checkpoint["sourceRefs"] = serde_json::json!([source["objectId"]]);
    ok(
        &ops,
        "s",
        "commit",
        "context_commit",
        serde_json::json!({"checkpoint":checkpoint}),
    );
    let head = ok(
        &ops,
        "s",
        "new-message",
        "append_entities",
        objects(serde_json::json!([message("new-message", 3, "New input")])),
    );
    ok(
        &ops,
        "s",
        "pin-new",
        "checkpoint",
        serde_json::json!({"objectId":head["objectId"],"pinId":"new-boundary",
        "metadata":{"kind":"reply","messageId":"new-message"}}),
    );
    ok(
        &ops,
        "copy",
        "fork",
        "fork_copy",
        serde_json::json!({"sourceSessionId":"s","checkpointId":"new-boundary","allowSourceChanges":true}),
    );
    let current = ok(&ops, "copy", "current", "context_current", temp());
    assert_eq!(current["checkpoint"]["sessionId"], "copy");
    assert_eq!(
        current["checkpoint"]["throughRevision"],
        checkpoint["throughRevision"]
    );
    assert_ne!(current["checkpoint"]["id"], checkpoint["id"]);
    assert!(
        ok(
            &ops,
            "copy",
            "read-checkpoint",
            "context_read",
            serde_json::json!({"kind":"checkpoint","id":current["checkpoint"]["id"]})
        )["text"]
            .as_str()
            .unwrap()
            .contains("throughRevision")
    );
    let original_ref = ok(
        &ops,
        "copy",
        "read-original-ref",
        "context_read",
        serde_json::json!({"kind":"object","id":source["objectId"]}),
    );
    assert_eq!(original_ref["text"], "Historical evidence");
    let items = ok(&ops, "copy", "messages", "list_messages", temp());
    let mut old = items["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["content"] == "Historical evidence")
        .unwrap()
        .clone();
    old["content"] = serde_json::json!("attempted mutation");
    assert!(matches!(
        call(
            &ops,
            "copy",
            "edit-sealed",
            "append_entities",
            objects(serde_json::json!([{"kind":"runtime.message","value":old}]))
        ),
        Err(HistoryError::ReadOnlyHistory)
    ));
    let pins = ok(&ops, "copy", "pins", "list_checkpoints", temp());
    ok(
        &ops,
        "copy2",
        "fork-again",
        "fork_copy",
        serde_json::json!({"sourceSessionId":"copy","checkpointId":pins["items"][0]["id"],"allowSourceChanges":true}),
    );
    assert_eq!(
        ok(
            &ops,
            "copy2",
            "original-ref",
            "context_read",
            serde_json::json!({"kind":"object","id":source["objectId"]})
        )["text"],
        "Historical evidence"
    );
    drop(ops);
    drop(store);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn archived_step_text_pages_by_identity_without_private_parts_and_survives_reopen() {
    let root = temp_root("step-text");
    let (store, ops) = open(&root);
    ok(
        &ops,
        "s",
        "parts",
        "append_entities",
        objects(serde_json::json!([
            {"kind":"runtime.step","value":{"id":"step","sessionId":"s","status":"completed"}},
            {"kind":"runtime.part","value":{"id":"z","stepId":"step","sessionId":"s","kind":"text","sequence":1,"content":"第一条证据"}},
            {"kind":"runtime.part","value":{"id":"a","stepId":"step","sessionId":"s","kind":"text","sequence":3,"content":"Second evidence"}},
            {"kind":"runtime.part","value":{"id":"private","stepId":"step","sessionId":"s","kind":"thought","sequence":2,"content":"private reasoning"}}
        ])),
    );
    drop(ops);
    drop(store);
    let (store, ops) = open(&root);
    let first = ok(
        &ops,
        "s",
        "one",
        "context_read",
        serde_json::json!({"kind":"step","id":"step","limit":12000}),
    );
    assert_eq!(first["text"], "第一条证据");
    assert_eq!(first["nextPartId"], "a");
    assert_eq!(first["nextOffset"], 0);
    let second = ok(
        &ops,
        "s",
        "two",
        "context_read",
        serde_json::json!({"kind":"step","id":"step","partId":first["nextPartId"],"offset":first["nextOffset"]}),
    );
    assert_eq!(second["text"], "Second evidence");
    assert_eq!(second["hasMore"], false);
    assert!(
        call(
            &ops,
            "s",
            "private",
            "context_read",
            serde_json::json!({"kind":"step","id":"step","partId":"private"})
        )
        .is_err()
    );
    drop(ops);
    drop(store);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn copying_asset_bindings_keeps_target_readable_after_source_unbinds() {
    let root = temp_root("fork-assets");
    let (store, ops) = open(&root);
    ok(
        &ops,
        "assets",
        "put",
        "asset_put",
        serde_json::json!({"asset":{"id":"asset-one","projectId":"p",
        "filename":"image.png","mediaType":"image/png","size":3,"sha256":"a".repeat(64),"createdAt":"now"}}),
    );
    ok(
        &ops,
        "assets",
        "bind",
        "asset_bind",
        serde_json::json!({"sessionId":"s","assetId":"asset-one"}),
    );
    let input = serde_json::json!({"sourceSessionId":"s","targetSessionId":"copy"});
    assert_eq!(
        ok(&ops, "assets", "copy", "asset_copy_bindings", input.clone())["copied"],
        1
    );
    assert_eq!(
        ok(&ops, "assets", "copy", "asset_copy_bindings", input)["copied"],
        1
    );
    ok(
        &ops,
        "assets",
        "unbind",
        "asset_unbind",
        serde_json::json!({"sessionId":"s","assetId":"asset-one"}),
    );
    assert_eq!(
        ok(
            &ops,
            "assets",
            "target",
            "asset_has_binding",
            serde_json::json!({"sessionId":"copy","assetId":"asset-one"})
        )["bound"],
        true
    );
    assert!(
        call(
            &ops,
            "assets",
            "delete",
            "asset_delete",
            serde_json::json!({"assetId":"asset-one"})
        )
        .is_err()
    );
    drop(ops);
    drop(store);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn checkpoint_boundary_excludes_the_next_running_step_and_new_input() {
    let root = temp_root("context-safe-boundary");
    let (store, ops) = open(&root);
    let seed = ok(
        &ops,
        "s",
        "seed",
        "append_entities",
        objects(serde_json::json!([
            message("old", 1, "old evidence"),
            {"kind":"runtime.step","value":{"id":"old-step","sessionId":"s","runId":"run","status":"completed","index":1}}
        ])),
    );
    let mut new_input = message("new-input", 2, "new requirement");
    new_input["value"]["role"] = serde_json::json!("user");
    let mut reminder = message(
        "current-state",
        3,
        "<system-reminder>current goal evidence</system-reminder>",
    );
    reminder["value"]["role"] = serde_json::json!("system");
    reminder["value"]["metadata"] = serde_json::json!({
        "source":"runtime_reminder",
        "rustMessage":{"role":"user","content":[{"type":"text","text":reminder["value"]["content"]}]}
    });
    let mut internal_note = message(
        "internal-note",
        4,
        "Do not send ordinary system notes to the model",
    );
    internal_note["value"]["role"] = serde_json::json!("system");
    let next = ok(
        &ops,
        "s",
        "next",
        "append_entities",
        objects(serde_json::json!([
            new_input,
            {"kind":"runtime.step","value":{"id":"next-step","sessionId":"s","runId":"run","status":"running","index":2}},
            reminder,
            internal_note
        ])),
    );
    let active = ok(
        &ops,
        "s",
        "begin",
        "context_begin",
        serde_json::json!({
        "runId":"compact-run","stepId":"compact-step","throughStepId":"old-step","expectedRevision":next["revision"]}),
    );
    assert_eq!(active["throughRevision"], seed["revision"]);
    ok(
        &ops,
        "s",
        "commit",
        "context_commit",
        serde_json::json!({"checkpoint":checkpoint_candidate(&active)}),
    );
    ok(
        &ops,
        "s",
        "complete-next",
        "append_entities",
        objects(serde_json::json!([
            {"kind":"runtime.step","value":{"id":"next-step","sessionId":"s","runId":"run","status":"completed","index":2}}
        ])),
    );
    let head = ok(&ops, "s", "current", "context_current", temp());
    let tail = ok(
        &ops,
        "s",
        "tail",
        "context_prompt",
        serde_json::json!({"fromRevision":seed["revision"],
        "throughRevision":head["revision"],"generation":head["generation"],"tokenBudget":2000}),
    );
    assert_eq!(tail["items"].as_array().unwrap().len(), 2);
    assert_eq!(tail["items"][0]["id"], "new-input");
    assert_eq!(tail["items"][1]["id"], "current-state");
    assert_eq!(tail["items"][1]["role"], "system");
    assert_eq!(tail["items"][1]["metadata"]["rustMessage"]["role"], "user");
    let overflow = ok(
        &ops,
        "s",
        "tail-budget",
        "context_prompt",
        serde_json::json!({
            "fromRevision":seed["revision"],"throughRevision":head["revision"],
            "generation":head["generation"],"tokenBudget":tail["tokens"].as_u64().unwrap() - 1
        }),
    );
    assert_eq!(overflow["overflow"], true);
    drop(ops);
    drop(store);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn revoking_manual_owner_fences_late_commit_and_recovery_clears_running_state() {
    use crate::storage::jsonl::hot::HotOps;
    let root = temp_root("context-owner");
    let (store, ops) = open(&root);
    let hot = HotOps::new(store.clone());
    hot.ui_snapshot("s", Some(&serde_json::to_vec(&serde_json::json!({"id":"s","projectId":"p","status":"completed","updatedAt":"2026-10-23T00:00:00Z"})).unwrap())).unwrap();
    let head = ok(
        &ops,
        "s",
        "seed",
        "append_entities",
        objects(serde_json::json!([
            {"kind":"runtime.step","value":{"id":"old-step","sessionId":"s","runId":"run","status":"completed","index":1}}
        ])),
    );
    let fence = hot.snapshot("s").unwrap();
    hot.control(
        "s",
        "lock",
        fence.epoch,
        fence.revision,
        "compaction_lock",
        br#"{"ownerId":"owner","hostId":"host"}"#,
    )
    .unwrap();
    let active = ok(
        &ops,
        "s",
        "begin",
        "context_begin",
        serde_json::json!({
        "runId":"compact-run","stepId":"compact-step","throughStepId":"old-step","expectedRevision":head["revision"],"ownerId":"owner"}),
    );
    let fence = hot.snapshot("s").unwrap();
    hot.control(
        "s",
        "permission-change",
        fence.epoch,
        fence.revision,
        "session_patch",
        br#"{"patch":{"permissionRules":[{"gate":"write","action":"deny","pattern":"*"}]}}"#,
    )
    .unwrap();
    assert!(
        call(
            &ops,
            "s",
            "changed-config",
            "context_commit",
            serde_json::json!({"checkpoint":checkpoint_candidate(&active),"ownerId":"owner"})
        )
        .unwrap_err()
        .to_string()
        .contains("COMPACTION_CONFIGURATION_CHANGED")
    );
    let fence = hot.snapshot("s").unwrap();
    hot.control(
        "s",
        "unlock",
        fence.epoch,
        fence.revision,
        "compaction_unlock",
        br#"{"ownerId":"owner"}"#,
    )
    .unwrap();
    assert!(
        call(
            &ops,
            "s",
            "late",
            "context_commit",
            serde_json::json!({"checkpoint":checkpoint_candidate(&active),"ownerId":"owner"})
        )
        .unwrap_err()
        .to_string()
        .contains("COMPACTION_OWNER_SUPERSEDED")
    );
    let recovered = ok(&ops, "s", "recover", "context_recover", temp());
    assert_eq!(recovered["active"]["status"], "failed");
    assert!(recovered["checkpoint"].is_null());
    drop(hot);
    drop(ops);
    drop(store);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn unlocking_a_compaction_is_idempotent_and_clears_its_bar() {
    use crate::storage::jsonl::hot::HotOps;
    let root = temp_root("context-unlock-bar");
    let (store, ops) = open(&root);
    let hot = HotOps::new(store.clone());
    hot.ui_snapshot(
        "s",
        Some(
            &serde_json::to_vec(&serde_json::json!({
                "id":"s","projectId":"p","status":"completed","updatedAt":"2026-10-23T00:00:00Z"
            }))
            .unwrap(),
        ),
    )
    .unwrap();
    let head = ok(
        &ops,
        "s",
        "seed",
        "append_entities",
        objects(serde_json::json!([
            {"kind":"runtime.step","value":{"id":"old-step","sessionId":"s","runId":"run","status":"completed","index":1}}
        ])),
    );
    let fence = hot.snapshot("s").unwrap();
    hot.control(
        "s",
        "lock",
        fence.epoch,
        fence.revision,
        "compaction_lock",
        br#"{"ownerId":"owner","hostId":"host"}"#,
    )
    .unwrap();
    ok(
        &ops,
        "s",
        "begin",
        "context_begin",
        serde_json::json!({
            "runId":"compact-run","stepId":"compact-step","throughStepId":"old-step",
            "expectedRevision":head["revision"],"ownerId":"owner"
        }),
    );
    let bar = |hot: &HotOps| {
        serde_json::from_slice::<Value>(&hot.ui_snapshot("s", None).unwrap()).unwrap()["session"]
            ["sessionMetadata"]["contextCompaction"]
            .clone()
    };
    assert_eq!(bar(&hot)["id"], "owner");
    assert_eq!(bar(&hot)["status"], "running");
    let fence = hot.snapshot("s").unwrap();
    hot.control(
        "s",
        "unlock",
        fence.epoch,
        fence.revision,
        "compaction_unlock",
        br#"{"ownerId":"owner"}"#,
    )
    .unwrap();
    assert!(bar(&hot).is_null());
    
    
    let fence = hot.snapshot("s").unwrap();
    hot.control(
        "s",
        "unlock-again",
        fence.epoch,
        fence.revision,
        "compaction_unlock",
        br#"{"ownerId":"owner"}"#,
    )
    .unwrap();
    assert!(bar(&hot).is_null());
    drop(hot);
    drop(ops);
    drop(store);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn a_repaired_compaction_writes_no_second_terminal_event() {
    use crate::storage::jsonl::hot::HotOps;
    let root = temp_root("context-repair-notice");
    let (store, ops) = open(&root);
    let hot = HotOps::new(store.clone());
    hot.ui_snapshot(
        "s",
        Some(
            &serde_json::to_vec(&serde_json::json!({
                "id":"s","projectId":"p","status":"completed","updatedAt":"2026-10-23T00:00:00Z"
            }))
            .unwrap(),
        ),
    )
    .unwrap();
    let head = ok(
        &ops,
        "s",
        "seed",
        "append_entities",
        objects(serde_json::json!([
            {"kind":"runtime.step","value":{"id":"old-step","sessionId":"s","runId":"run","status":"completed","index":1}}
        ])),
    );
    let fence = hot.snapshot("s").unwrap();
    hot.control(
        "s",
        "lock",
        fence.epoch,
        fence.revision,
        "compaction_lock",
        br#"{"ownerId":"owner","hostId":"host"}"#,
    )
    .unwrap();
    ok(
        &ops,
        "s",
        "begin",
        "context_begin",
        serde_json::json!({
            "runId":"compact-run","stepId":"compact-step","throughStepId":"old-step",
            "expectedRevision":head["revision"],"ownerId":"owner"
        }),
    );
    let fence = hot.snapshot("s").unwrap();
    hot.control(
        "s",
        "unlock",
        fence.epoch,
        fence.revision,
        "compaction_unlock",
        br#"{"ownerId":"owner"}"#,
    )
    .unwrap();
    let recovered = ok(&ops, "s", "recover", "context_recover", temp());
    assert_eq!(recovered["active"]["status"], "failed");
    
    
    let events = ok(&ops, "s", "events", "list_events", temp());
    assert!(
        !events["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|event| matches!(
                event["type"].as_str(),
                Some("context_compacted" | "context_compaction_failed")
            )),
        "repair published a terminal event: {events}"
    );
    
    let messages = ok(&ops, "s", "messages", "list_messages", temp());
    assert!(messages["items"].as_array().unwrap().iter().any(|message| {
        message["id"] == "context:compact-run" && message["content"] == "上下文压缩已中断或失败"
    }));
    drop(hot);
    drop(ops);
    drop(store);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn a_host_settled_compaction_publishes_one_terminal_event() {
    use crate::storage::jsonl::hot::HotOps;
    let root = temp_root("context-terminal-notice");
    let (store, ops) = open(&root);
    let hot = HotOps::new(store.clone());
    hot.ui_snapshot(
        "s",
        Some(
            &serde_json::to_vec(&serde_json::json!({
                "id":"s","projectId":"p","status":"completed","updatedAt":"2026-10-23T00:00:00Z"
            }))
            .unwrap(),
        ),
    )
    .unwrap();
    let head = ok(
        &ops,
        "s",
        "seed",
        "append_entities",
        objects(serde_json::json!([
            {"kind":"runtime.step","value":{"id":"old-step","sessionId":"s","runId":"run","status":"completed","index":1}}
        ])),
    );
    let fence = hot.snapshot("s").unwrap();
    hot.control(
        "s",
        "lock",
        fence.epoch,
        fence.revision,
        "compaction_lock",
        br#"{"ownerId":"owner","hostId":"host"}"#,
    )
    .unwrap();
    ok(
        &ops,
        "s",
        "begin",
        "context_begin",
        serde_json::json!({
            "runId":"compact-run","stepId":"compact-step","throughStepId":"old-step",
            "expectedRevision":head["revision"],"ownerId":"owner"
        }),
    );
    ok(
        &ops,
        "s",
        "fail",
        "context_finish",
        serde_json::json!({"runId":"compact-run","status":"failed","error":"summary failed"}),
    );
    let events = ok(&ops, "s", "events", "list_events", temp());
    let terminal: Vec<_> = events["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|event| event["type"] == "context_compaction_failed")
        .collect();
    assert_eq!(terminal.len(), 1, "expected one terminal event: {events}");
    assert_eq!(terminal[0]["visibility"], "user_visible");
    assert_eq!(terminal[0]["payload"]["error"], "summary failed");
    drop(hot);
    drop(ops);
    drop(store);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn superseded_running_compaction_is_terminalized_before_ui_refresh() {
    let root = temp_root("context-superseded");
    let (store, ops) = open(&root);
    let seed = ok(
        &ops,
        "s",
        "seed",
        "append_entities",
        objects(serde_json::json!([
            {"kind":"runtime.step","value":{"id":"old-step","sessionId":"s","runId":"run","status":"completed","index":1}}
        ])),
    );
    let active = ok(
        &ops,
        "s",
        "begin",
        "context_begin",
        serde_json::json!({
            "runId":"compact-run","stepId":"compact-step","throughStepId":"old-step","expectedRevision":seed["revision"]
        }),
    );
    
    ok(
        &ops,
        "s",
        "advance",
        "append_entities",
        objects(serde_json::json!([
            {"kind":"runtime.step","value":{"id":"new-step","sessionId":"s","runId":"run","status":"completed","index":2}}
        ])),
    );
    let current = ok(&ops, "s", "current", "context_current", temp());
    assert_eq!(current["active"]["runId"], active["runId"]);
    assert_eq!(current["active"]["status"], "failed");
    assert!(
        current["active"]["error"]
            .as_str()
            .unwrap()
            .contains("superseded")
    );
    let recovered = ok(&ops, "s", "recover", "context_recover", temp());
    assert_eq!(recovered["active"]["status"], "failed");
    let runs = ok(&ops, "s", "runs", "list_runs", temp());
    assert_eq!(runs["items"][0]["status"], "interrupted");
    drop(ops);
    drop(store);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn context_commit_rejects_a_boundary_superseded_since_summary_started() {
    let root = temp_root("context-stale-commit");
    let (store, ops) = open(&root);
    let append_step = |id: &str, index: u32| {
        ok(&ops, "s", id, "append_entities", objects(serde_json::json!([
            {"kind":"runtime.step","value":{"id":id,"sessionId":"s","runId":"run","status":"completed","index":index}}
        ])))
    };
    let seed = append_step("old-step", 1);
    let active = ok(&ops, "s", "begin", "context_begin", serde_json::json!({
        "runId":"compact-run","stepId":"compact-step","throughStepId":"old-step","expectedRevision":seed["revision"]
    }));
    append_step("new-step", 2);
    let result = call(&ops, "s", "commit", "context_commit", serde_json::json!({"checkpoint":checkpoint_candidate(&active)}));
    assert!(result.unwrap_err().to_string().contains("COMPACTION_SUPERSEDED"));
    let current = ok(&ops, "s", "current", "context_current", temp());
    assert!(current["checkpoint"].is_null());
    assert_eq!(current["active"]["status"], "failed");
    drop(ops);
    drop(store);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn corrupt_latest_checkpoint_uses_previous_summary_without_lowering_readonly_boundary() {
    let root = temp_root("checkpoint-fallback");
    let (store, ops) = open(&root);
    let first = begin_context(&ops);
    ok(
        &ops,
        "s",
        "commit-one",
        "context_commit",
        serde_json::json!({"checkpoint":checkpoint_candidate(&first)}),
    );
    let head = ok(
        &ops,
        "s",
        "next",
        "append_entities",
        objects(serde_json::json!([
            message("second-msg",2,"Must remain read-only"),
            {"kind":"runtime.step","value":{"id":"second-step","sessionId":"s","runId":"r","status":"completed","index":2}}
        ])),
    );
    let second = ok(
        &ops,
        "s",
        "begin-two",
        "context_begin",
        serde_json::json!({"runId":"compact-two","stepId":"compact-step-two","throughStepId":"second-step","expectedRevision":head["revision"]}),
    );
    let mut candidate = checkpoint_candidate(&second);
    candidate["id"] = serde_json::json!("checkpoint-2");
    ok(
        &ops,
        "s",
        "commit-two",
        "context_commit",
        serde_json::json!({"checkpoint":candidate}),
    );
    let current = ok(&ops, "s", "current", "context_current", temp());
    let corrupt = ok(
        &ops,
        "s",
        "object",
        "get_object",
        serde_json::json!({"objectId":current["checkpointObjectId"]}),
    );
    let mut corrupt: super::HistoryObject = serde_json::from_value(corrupt).unwrap();
    corrupt.value["summary"] = serde_json::json!({"invalid":"corrupt"});
    drop(ops);
    drop(store);
    let directory = super::history_path(&root, "s").unwrap();
    let mut file =
        crate::storage::jsonl::file::AppendFile::open(&directory.join(super::HISTORY_FILE))
            .unwrap();
    file.append(&crate::storage::jsonl::record::Record::HistoryObject(corrupt).encode())
        .unwrap();
    file.append(&crate::storage::jsonl::record::Record::HistorySeal { c: 100 }.encode())
        .unwrap();
    file.sync().unwrap();
    drop(file);
    let (store, ops) = open(&root);
    let recovered = ok(&ops, "s", "current", "context_current", temp());
    assert_eq!(recovered["checkpoint"]["id"], "checkpoint-1");
    assert_eq!(
        recovered["sealedThroughRevision"],
        current["sealedThroughRevision"]
    );
    assert!(matches!(
        call(
            &ops,
            "s",
            "write-old",
            "append_entities",
            objects(serde_json::json!([message("second-msg", 2, "Rewrite")]))
        ),
        Err(HistoryError::ReadOnlyHistory)
    ));
    drop(ops);
    drop(store);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn archived_tool_messages_are_read_by_exact_reference_without_execution() {
    let root = temp_root("context-read-tool");
    let (store, ops) = open(&root);
    let mut tool = message("tool-msg", 1, "原始工具结果 🦀 preserved");
    tool["value"]["role"] = serde_json::json!("tool");
    ok(
        &ops,
        "s",
        "seed",
        "append_entities",
        objects(serde_json::json!([tool])),
    );
    let first = ok(
        &ops,
        "s",
        "read",
        "context_read",
        serde_json::json!({"kind":"message","id":"tool-msg","limit":8}),
    );
    let mut text = first["text"].as_str().unwrap().to_owned();
    let next = ok(
        &ops,
        "s",
        "read",
        "context_read",
        serde_json::json!({"kind":"object","id":first["objectId"],"offset":first["nextOffset"]}),
    );
    text.push_str(next["text"].as_str().unwrap());
    assert_eq!(text, "原始工具结果 🦀 preserved");
    assert_eq!(next["historical"], true);
    assert!(
        call(
            &ops,
            "other-session",
            "read",
            "context_read",
            serde_json::json!({"kind":"object","id":first["objectId"]})
        )
        .is_err()
    );
    drop(ops);
    drop(store);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn summary_source_contains_only_user_and_assistant_text() {
    let root = temp_root("context-media-source");
    let (store, ops) = open(&root);
    let mut user = message("user-msg", 1, "Inspect this diagram");
    user["value"]["role"] = serde_json::json!("user");
    let mut assistant = message("assistant-msg", 2, "I will inspect the diagram.");
    assistant["value"]["role"] = serde_json::json!("assistant");
    let mut legacy_tool = message("legacy-tool", 3, "tool output must stay historical");
    legacy_tool["value"]["role"] = serde_json::json!("user");
    legacy_tool["value"]["metadata"] = serde_json::json!({
        "rustMessage": {"role":"user", "content":[{"type":"tool_result", "tool_use_id":"c", "content":"tool output must stay historical"}]}
    });
    assistant["value"]["metadata"] = serde_json::json!({"rustMessage": {
        "role":"assistant", "content":[
            {"type":"text", "text":"I will inspect the diagram."},
            {"type":"reasoning", "text":"PRIVATE_REASONING"},
            {"type":"tool-call", "toolCallId":"c", "input":{"secret":"TOOL_ARGUMENTS"}}
        ]
    }});
    let output = serde_json::json!({"type":"content","value":[{"type":"text","text":"Inspect evidence in this diagram"},
        {"type":"image","data":"DO_NOT_SUMMARIZE_BASE64"}]});
    let mut record = message("media-tool", 4, &output.to_string());
    record["value"]["role"] = serde_json::json!("tool");
    record["value"]["metadata"] = serde_json::json!({"rustMessage":{"role":"tool","content":[{"type":"tool-result","toolCallId":"c","output":output}]}});
    let mut attachment = message("attachment-only", 5, "");
    attachment["value"]["role"] = serde_json::json!("user");
    attachment["value"]["contentParts"] = serde_json::json!([{"type":"file","assetId":"user-file"}]);
    let head = ok(
        &ops,
        "s",
        "seed",
        "append_entities",
        objects(serde_json::json!([user, assistant, legacy_tool, record, attachment])),
    );
    let state = ok(&ops, "s", "current", "context_current", temp());
    let page = ok(
        &ops,
        "s",
        "page",
        "context_messages",
        serde_json::json!({"fromRevision":0,
        "throughRevision":head["revision"],"generation":state["generation"]}),
    );
    assert_eq!(page["items"].as_array().unwrap().len(), 3);
    assert_eq!(page["items"][0]["role"], "user");
    assert_eq!(page["items"][0]["text"], "Inspect this diagram");
    assert_eq!(page["items"][1]["role"], "assistant");
    assert_eq!(page["items"][1]["text"], "I will inspect the diagram.");
    assert_eq!(page["items"][2]["id"], "attachment-only");
    assert_eq!(page["items"][2]["hasAttachments"], true);
    assert!(!page.to_string().contains("DO_NOT_SUMMARIZE_BASE64"));
    assert!(
        !page
            .to_string()
            .contains("tool output must stay historical")
    );
    assert!(!page.to_string().contains("PRIVATE_REASONING"));
    assert!(!page.to_string().contains("TOOL_ARGUMENTS"));
    let original = ok(
        &ops,
        "s",
        "read-tool",
        "context_read",
        serde_json::json!({"kind":"message","id":"media-tool"}),
    );
    assert!(
        original["text"]
            .as_str()
            .unwrap()
            .contains("DO_NOT_SUMMARIZE_BASE64")
    );
    drop(ops);
    drop(store);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn context_checkpoint_run_and_boundary_commit_once_and_survive_reopen() {
    let root = temp_root("context-commit");
    let (store, ops) = open(&root);
    let active = begin_context(&ops);
    let current = ok(&ops, "s", "read", "context_current", temp());
    assert!(current["checkpoint"].is_null());
    assert_eq!(current["active"]["status"], "running");
    let input = serde_json::json!({"checkpoint":checkpoint_candidate(&active)});
    let done = ok(&ops, "s", "context-commit", "context_commit", input.clone());
    assert_eq!(done["status"], "completed");
    assert_eq!(
        ok(&ops, "s", "context-commit", "context_commit", input),
        done
    );
    let current = ok(&ops, "s", "read", "context_current", temp());
    assert_eq!(
        current["checkpoint"]["throughRevision"],
        active["throughRevision"]
    );
    let runs = ok(&ops, "s", "runs", "list_runs", temp());
    assert_eq!(runs["items"][0]["metadata"]["kind"], "context-compaction");
    assert_eq!(runs["items"][0]["status"], "completed");
    let messages = ok(&ops, "s", "messages", "list_messages", temp());
    assert_eq!(messages["items"].as_array().unwrap().len(), 2);
    assert_eq!(messages["items"][0]["content"], "Historical evidence");
    assert_eq!(messages["items"][1]["content"], "上下文已压缩");
    drop(ops);
    drop(store);
    let (store, ops) = open(&root);
    assert_eq!(ok(&ops, "s", "read", "context_current", temp()), current);
    drop(ops);
    drop(store);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn invalid_context_references_are_dropped_and_checkpoint_publishes() {
    let root = temp_root("context-cancel");
    let (store, ops) = open(&root);
    let active = begin_context(&ops);
    let mut candidate = checkpoint_candidate(&active);
    candidate["sourceRefs"] = serde_json::json!(["sha256:missing"]);
    let before = ok(&ops, "s", "head", "head_read", temp());
    let done = ok(
        &ops,
        "s",
        "bad-commit",
        "context_commit",
        serde_json::json!({"checkpoint":candidate}),
    );
    assert_eq!(done["status"], "completed");
    let current = ok(&ops, "s", "head", "context_current", temp());
    assert!(
        current["checkpoint"]["sourceRefs"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    assert!(current["revision"].as_u64().unwrap() > before["revision"].as_u64().unwrap());
    drop(ops);
    drop(store);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn context_seal_blocks_old_edits_but_allows_new_history_and_idempotent_replay() {
    let root = temp_root("context-readonly");
    let (store, ops) = open(&root);
    let active = begin_context(&ops);
    ok(
        &ops,
        "s",
        "commit",
        "context_commit",
        serde_json::json!({"checkpoint":checkpoint_candidate(&active)}),
    );
    let same = objects(serde_json::json!([message(
        "old-message",
        1,
        "Historical evidence"
    )]));
    ok(&ops, "s", "same", "append_entities", same);
    let changed = objects(serde_json::json!([message("old-message", 1, "Rewritten")]));
    assert!(matches!(
        call(&ops, "s", "write-old", "append_entities", changed),
        Err(HistoryError::ReadOnlyHistory)
    ));
    assert!(matches!(
        call(
            &ops,
            "s",
            "raw-old",
            "put_object",
            message("old-message", 1, "Bypass")
        ),
        Err(HistoryError::ReadOnlyHistory)
    ));
    let mut new_message = message("new-message", 2, "new input");
    new_message["value"]["role"] = serde_json::json!("user");
    let head = ok(
        &ops,
        "s",
        "new",
        "append_entities",
        objects(serde_json::json!([new_message])),
    );
    assert!(matches!(
        call(
            &ops,
            "s",
            "edit-old",
            "truncate_message",
            serde_json::json!({"messageId":"old-message","expectedRevision":head["revision"]})
        ),
        Err(HistoryError::ReadOnlyHistory)
    ));
    
    
    ok(
        &ops,
        "s",
        "edit-new",
        "truncate_message",
        serde_json::json!({"messageId":"new-message","expectedRevision":head["revision"],"metadata":{}}),
    );
    let messages = ok(&ops, "s", "messages", "list_messages", temp());
    assert!(
        messages["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v["id"] == "old-message")
    );
    assert!(
        !messages["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v["id"] == "new-message")
    );
    drop(ops);
    drop(store);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn context_pages_read_only_new_revisions_and_slice_large_utf8_text() {
    let root = temp_root("context-pages");
    let (store, ops) = open(&root);
    let old = ok(
        &ops,
        "s",
        "old",
        "append_entities",
        objects(serde_json::json!(
            (0..128)
                .map(|n| message(&format!("old-{n}"), n, "old"))
                .collect::<Vec<_>>()
        )),
    );
    let text = "证据 🦀 ".repeat(20_000);
    let mut large = message("large", 129, &text);
    large["value"]["role"] = serde_json::json!("assistant");
    large["value"]["metadata"]["rustMessage"] = serde_json::json!({
        "role":"assistant", "content":[{"type":"text","text":"stale replay"}],
        "continuationMessages":[
            {"role":"assistant","content":[{"type":"text","text":text}]},
            {"role":"user","content":[{"type":"text","text":"internal continuation instruction"}]},
            {"role":"assistant","content":"\nFinal conclusion"}
        ]
    });
    let mut last = message("last", 130, "last");
    last["value"]["role"] = serde_json::json!("user");
    let new = ok(
        &ops,
        "s",
        "new",
        "append_entities",
        objects(serde_json::json!([large, last])),
    );
    let current = ok(&ops, "s", "current", "context_current", temp());
    let mut cursor = Value::Null;
    let mut recovered = String::new();
    let mut count = 0;
    loop {
        let page = ok(
            &ops,
            "s",
            "page",
            "context_messages",
            serde_json::json!({
                "fromRevision":old["revision"],"throughRevision":new["revision"],
                "generation":current["generation"],"cursor":cursor
            }),
        );
        assert!(serde_json::to_vec(&page).unwrap().len() < 60 * 1024);
        for item in page["items"].as_array().unwrap() {
            assert!(!item["id"].as_str().unwrap().starts_with("old-"));
            if item["id"] == "large" {
                recovered.push_str(item["text"].as_str().unwrap());
            }
            if item["id"] == "last" {
                count += 1;
            }
        }
        cursor = page["cursor"].clone();
        if cursor.is_null() {
            break;
        }
    }
    assert_eq!(recovered, format!("{text}\nFinal conclusion"));
    assert_eq!(count, 1);
    drop(ops);
    drop(store);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn transaction_snapshot_shares_history_and_keeps_old_readers_immutable() {
    let mut index = super::SessionIndex::empty("s");
    for n in 0..4096 {
        let object = Arc::new(super::HistoryObject {
            object_id: format!("object-{n}"),
            kind: "runtime.message".into(),
            value: message(&format!("m-{n}"), n, "source")["value"].clone(),
            refs: Vec::new(),
        });
        index.object_inserted(object);
    }
    let mut copy = super::SessionIndex::clone_index(&index);
    assert!(copy.order.ptr_eq(&index.order));
    assert!(copy.identity.ptr_eq(&index.identity));
    assert!(copy.objects.ptr_eq(&index.objects));
    assert!(copy.bodies.ptr_eq(&index.bodies));
    assert!(copy.changes.ptr_eq(&index.changes));
    assert!(copy.aux.ptr_eq(&index.aux));
    assert!(copy.blobs.ptr_eq(&index.blobs));
    assert!(copy.receipts.ptr_eq(&index.receipts));
    copy.object_inserted(Arc::new(super::HistoryObject {
        object_id: "new-object".into(),
        kind: "runtime.message".into(),
        value: message("new", 4097, "new content")["value"].clone(),
        refs: Vec::new(),
    }));
    assert_eq!(index.objects.len(), 4096);
    assert_eq!(copy.objects.len(), 4097);
    assert!(Arc::ptr_eq(
        index.objects.get("object-0").unwrap(),
        copy.objects.get("object-0").unwrap()
    ));
}

#[test]
fn list_pages_seek_in_both_directions_without_losing_boundaries() {
    let root = temp_root("seek-pages");
    let (_store, ops) = open(&root);
    ok(
        &ops,
        "s",
        "seed-seek",
        "append_entities",
        objects(serde_json::json!(
            (0..128)
                .map(|n| message(&format!("m-{n}"), n, "data"))
                .collect::<Vec<_>>()
        )),
    );
    for reverse in [false, true] {
        let mut cursor = Value::Null;
        let mut ids = Vec::new();
        loop {
            let page = ok(
                &ops,
                "s",
                "read-page",
                "list_messages",
                serde_json::json!({"limit":7,"reverse":reverse,"cursor":cursor}),
            );
            ids.extend(
                page["items"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|v| v["id"].as_str().unwrap().to_owned()),
            );
            cursor = page["cursor"].clone();
            if cursor.is_null() {
                break;
            }
        }
        let mut expected: Vec<_> = (0..128).map(|n| format!("m-{n}")).collect();
        if reverse {
            expected.reverse();
        }
        assert_eq!(ids, expected);
    }
    drop(ops);
    drop(_store);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn history_index_snapshot_preserves_cursors_and_replays_only_the_committed_tail() {
    let root = temp_root("index-checkpoint");
    let (store, ops) = open(&root);
    ok(
        &ops,
        "s",
        "first",
        "append_entities",
        objects(serde_json::json!([
            message("a", 1, "a"),
            message("b", 2, "b")
        ])),
    );
    let window = ok(
        &ops,
        "s",
        "window",
        "history_sync",
        serde_json::json!({"limit":1}),
    );
    assert_eq!(window["messages"][0]["id"], "b");
    assert_eq!(ops.evict_idle(), 0);
    assert_eq!(ops.evict_with_policy(0, std::time::Duration::ZERO), 1);
    let directory = super::history_path(&root, "s").unwrap();
    let (snapshot, offset) = super::checkpoint::read(&directory, "s").unwrap();
    assert_eq!(snapshot.head.revision, 1);
    ok(
        &ops,
        "s",
        "second",
        "append_entities",
        objects(serde_json::json!([message("c", 3, "c")])),
    );
    
    
    let mut index = snapshot;
    let end = super::replay_into(
        &directory.join(super::HISTORY_FILE),
        &mut index,
        false,
        offset,
    )
    .unwrap();
    assert!(end > offset);
    let delta = super::sync::history_sync(
        &index,
        "s",
        &serde_json::json!({"since":window["historyWindow"]["syncCursor"]}),
    )
    .unwrap();
    assert_eq!(delta["messages"].as_array().unwrap().len(), 1);
    assert_eq!(delta["messages"][0]["id"], "c");
    let older = super::sync::history_sync(
        &index,
        "s",
        &serde_json::json!({"cursor":window["historyWindow"]["olderCursor"]}),
    )
    .unwrap();
    assert_eq!(older["messages"][0]["id"], "a");
    drop(ops);
    drop(store);
    let session = super::HistorySession::open(&root, "s").unwrap();
    assert_eq!(session.lock.lock().checkpoint_offset, end);
    assert_eq!(session.lock.lock().index.head.revision, 2);
    drop(session);
    std::fs::write(directory.join("history-index.bin"), b"corrupt").unwrap();
    let repaired = super::HistorySession::open(&root, "s").unwrap();
    assert_eq!(repaired.lock.lock().checkpoint_offset, 0);
    assert_eq!(repaired.lock.lock().index.head.revision, 2);
    drop(repaired);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn commits_publish_the_new_query_index_to_other_sessions_without_reopening() {
    let root = temp_root("published-index");
    let (store, ops) = open(&root);
    let latest = ok(
        &ops,
        "s",
        "append",
        "append_entities",
        objects(serde_json::json!([message("latest", 1, "new content")])),
    );
    ok(
        &ops,
        "copy",
        "fork",
        "fork",
        serde_json::json!({"sourceSessionId":"s"}),
    );
    let copied = ok(&ops, "copy", "head", "head_read", temp());
    assert_eq!(copied["objectId"], latest["objectId"]);
    drop(ops);
    drop(store);
    std::fs::remove_dir_all(root).unwrap();
}

fn call(
    ops: &HistoryOps,
    session: &str,
    request: &str,
    operation: &str,
    payload: Value,
) -> Result<Value, HistoryError> {
    let bytes = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(ops.command_async(
            session.to_owned(),
            request.to_owned(),
            operation.to_owned(),
            serde_json::to_vec(&payload).unwrap(),
        ));
    bytes.map(|bytes| serde_json::from_slice(&bytes).unwrap())
}

fn ok(ops: &HistoryOps, session: &str, request: &str, operation: &str, payload: Value) -> Value {
    match call(ops, session, request, operation, payload) {
        Ok(value) => value,
        Err(error) => panic!("{operation} failed: {error:?}"),
    }
}

#[test]
fn a_compacted_history_log_replays_identically_and_hides_an_unsealed_tail() {
    use crate::storage::jsonl::layout as seg_layout;
    use crate::storage::jsonl::seglog::blocklog;
    let root = temp_root("compacted-log");
    let (store, ops) = open(&root);
    ok(
        &ops,
        "s",
        "first",
        "append_entities",
        objects(serde_json::json!([
            message("m-one", 1, "First committed message"),
            message("m-two", 2, "Second committed message")
        ])),
    );
    let head = ok(&ops, "s", "head", "head_read", temp());
    let revision = head["revision"].as_u64().unwrap();
    let directory = super::history_path(&root, "s").unwrap();
    drop(ops);
    drop(store);

    
    
    {
        let log = directory.join(super::HISTORY_FILE);
        let mut file = crate::storage::jsonl::file::AppendFile::open(&log).unwrap();
        let record = crate::storage::jsonl::record::Record::HistoryAux(super::AuxRecord::Set(
            "unsealed\0probe".into(),
            Some(serde_json::json!("invisible")),
        ));
        file.append(&record.encode()).unwrap();
        file.sync().unwrap();
    }

    let session = super::HistorySession::open(&root, "s").unwrap();
    assert!(session.read().aux_value("unsealed\0probe").is_none());
    assert_eq!(session.read().head.revision, revision);
    assert!(session.compact_log(&blocklog::HISTORY).unwrap());
    let log = directory.join(super::HISTORY_FILE);
    assert_eq!(std::fs::metadata(&log).unwrap().len(), 0);
    assert!(seg_layout::block_path(&log).exists());
    assert!(seg_layout::block_index_path(&log).exists());
    drop(session);

    
    
    let reopened = super::HistorySession::open(&root, "s").unwrap();
    {
        let state = reopened.lock.lock();
        assert!(state.checkpoint_offset > 0);
        assert_eq!(state.index.head.revision, revision);
        assert!(state.index.aux.get("unsealed\0probe").is_none());
    }
    drop(reopened);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn a_large_cache_uses_the_block_container_and_is_rebuilt_after_tampering() {
    use crate::storage::jsonl::checkpoint;
    use crate::storage::jsonl::seglog::blocklog;
    let directory = temp_root("cache-blocks");
    std::fs::create_dir_all(&directory).unwrap();
    let path = directory.join("history-index.bin");
    
    let payload = serde_json::json!({
        "items": (0..40_000)
            .map(|n| format!("item-{n}-{}", "evidence ".repeat(4)))
            .collect::<Vec<_>>()
    });
    checkpoint::write(&path, &payload).unwrap();
    let bytes = std::fs::read(&path).unwrap();
    assert_eq!(bytes[0], blocklog::cache::VERSION);
    assert!(bytes.len() * 4 < serde_json::to_vec(&payload).unwrap().len());
    assert_eq!(checkpoint::read::<Value>(&path), Some(payload.clone()));

    
    
    for offset in [1usize, 40, bytes.len() / 2, bytes.len() - 1] {
        let mut damaged = bytes.clone();
        damaged[offset] ^= 0x01;
        std::fs::write(&path, &damaged).unwrap();
        assert!(
            checkpoint::read::<Value>(&path).is_none(),
            "byte {offset} must invalidate the cache"
        );
    }
    std::fs::write(&path, b"corrupt").unwrap();
    assert!(checkpoint::read::<Value>(&path).is_none());
    checkpoint::write(&path, &payload).unwrap();
    assert_eq!(checkpoint::read::<Value>(&path), Some(payload));
    std::fs::remove_dir_all(directory).unwrap();
}


fn objects(items: Value) -> Value {
    object(&[("objects", items)])
}

fn with(pairs: &[(&str, Value)]) -> Value {
    object(pairs)
}

fn message(id: &str, sequence: u64, content: &str) -> Value {
    object(&[
        ("kind", text("runtime.message")),
        (
            "value",
            object(&[
                ("id", text(id)),
                ("sessionId", text("s")),
                ("sequence", number(sequence)),
                ("content", text(content)),
            ]),
        ),
    ])
}

fn tombstone(id: &str) -> Value {
    object(&[
        ("kind", text("runtime.tombstone")),
        (
            "value",
            object(&[
                ("id", text(id)),
                ("sessionId", text("s")),
                ("entityKind", text("runtime.message")),
            ]),
        ),
    ])
}

fn head(ops: &HistoryOps) -> Value {
    ok(ops, "s", "head", "head_read", temp())
}

fn list(ops: &HistoryOps, request: &str, payload: Value) -> Value {
    ok(ops, "s", request, "list_messages", payload)
}

fn cleanup(root: std::path::PathBuf) {
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn append_entities_bumps_revision_and_receipts_are_idempotent() {
    let root = temp_root("append");
    let (store, ops) = open(&root);
    let payload = objects(Value::Array(vec![message("m", 1, "hello")]));
    let first = ok(&ops, "s", "append", "append_entities", payload.clone());
    assert_eq!(first["revision"], 1);
    assert_eq!(first["sessionId"], "s");
    
    assert_eq!(
        ok(&ops, "s", "append", "append_entities", payload.clone()),
        first
    );
    assert_eq!(head(&ops), first);
    
    let changed = objects(Value::Array(vec![message("n", 2, "x")]));
    assert!(matches!(
        call(&ops, "s", "append", "append_entities", changed.clone()),
        Err(HistoryError::RequestConflict)
    ));
    
    let stale = with(&[
        ("expectedRevision", number(0)),
        ("objects", Value::Array(vec![message("n", 2, "x")])),
    ]);
    assert!(matches!(
        call(&ops, "s", "stale", "append_entities", stale),
        Err(HistoryError::RevisionConflict {
            expected: 0,
            actual: 1
        })
    ));
    let fenced = with(&[
        ("expectedRevision", number(1)),
        ("objects", Value::Array(vec![message("m", 2, "again")])),
    ]);
    let second = ok(&ops, "s", "append-2", "append_entities", fenced);
    assert_eq!(second["revision"], 2);
    
    let mut foreign = message("foreign", 3, "no");
    foreign["value"]["sessionId"] = text("other");
    let rejected = objects(Value::Array(vec![message("orphan", 3, "no"), foreign]));
    assert!(call(&ops, "s", "bad", "append_entities", rejected).is_err());
    assert_eq!(head(&ops)["revision"], 2);
    
    drop(ops);
    drop(store);
    let (store, reopened) = open(&root);
    assert_eq!(head(&reopened), second);
    
    
    assert_eq!(
        ok(&reopened, "s", "append", "append_entities", payload),
        first
    );
    assert_eq!(
        list(&reopened, "list_messages", temp())["items"][0]["content"],
        "again"
    );
    drop(store);
    cleanup(root);
}

#[test]
fn list_pages_walk_latest_first_with_revision_fencing() {
    let root = temp_root("list");
    let (store, ops) = open(&root);
    let items: Vec<Value> = (1..=5)
        .map(|i| message(&format!("m{i}"), i, &format!("c{i}")))
        .collect();
    ok(
        &ops,
        "s",
        "append",
        "append_entities",
        objects(Value::Array(items)),
    );
    let mut cursor = Value::Null;
    let mut order = Vec::new();
    loop {
        let page = list(
            &ops,
            &format!("p{}", order.len()),
            with(&[
                ("reverse", boolean(true)),
                ("limit", number(2)),
                ("cursor", cursor),
            ]),
        );
        for item in page["items"].as_array().unwrap() {
            order.push(item["id"].as_str().unwrap().to_owned());
        }
        cursor = page["cursor"].clone();
        if cursor.is_null() {
            break;
        }
    }
    assert_eq!(order, ["m5", "m4", "m3", "m2", "m1"]);
    
    let first = list(
        &ops,
        "f1",
        with(&[("reverse", boolean(false)), ("limit", number(3))]),
    );
    assert_eq!(first["items"][0]["sequence"], 1);
    let next_payload = with(&[
        ("reverse", boolean(false)),
        ("cursor", first["cursor"].clone()),
    ]);
    let second_page = list(&ops, "f2", next_payload.clone());
    assert_eq!(second_page["items"][0]["sequence"], 4);
    
    ok(
        &ops,
        "s",
        "more",
        "append_entities",
        objects(Value::Array(vec![message("m6", 6, "c6")])),
    );
    assert!(matches!(
        call(&ops, "s", "f3", "list_messages", next_payload),
        Err(HistoryError::RevisionConflict {
            expected: 1,
            actual: 2
        })
    ));
    
    ok(
        &ops,
        "s",
        "replace",
        "append_entities",
        objects(Value::Array(vec![
            message("m1", 1, &format!("v{}", 1)),
            message("m1", 2, &format!("v{}{}", 2, "st")),
        ])),
    );
    let page = list(&ops, "all", temp());
    assert_eq!(page["items"].as_array().unwrap().len(), 6);
    let newest = page["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == "m1")
        .expect("m1 is visible");
    assert_eq!(newest["content"], format!("v{}{}", 2, "st"));
    ok(
        &ops,
        "s",
        "remove",
        "append_entities",
        objects(Value::Array(vec![tombstone("m2")])),
    );
    let page = list(&ops, "after-remove", temp());
    let items = page["items"].as_array().unwrap();
    assert!(items.iter().all(|item| item["id"] != "m2"));
    assert_eq!(items.len(), 5);
    drop(store);
    cleanup(root);
}

#[test]
fn history_sync_is_incremental_after_the_watermark() {
    let root = temp_root("sync");
    let (store, ops) = open(&root);
    ok(
        &ops,
        "s",
        "append",
        "append_entities",
        objects(Value::Array(vec![
            message("a", 1, "old"),
            message("b", 2, "keep"),
            message("c", 3, "remove"),
        ])),
    );
    let initial = ok(
        &ops,
        "s",
        "initial",
        "history_sync",
        with(&[("limit", number(1))]),
    );
    assert_eq!(initial["messages"][0]["id"], "c");
    let since = initial["historyWindow"]["syncCursor"].clone();
    let older_cursor = initial["historyWindow"]["olderCursor"].clone();
    let unchanged = ok(
        &ops,
        "s",
        "unchanged",
        "history_sync",
        with(&[("since", since.clone())]),
    );
    assert!(unchanged["messages"].as_array().unwrap().is_empty());
    assert_eq!(unchanged["historyWindow"]["hasMoreChanges"], false);

    ok(
        &ops,
        "s",
        "next-turn",
        "append_entities",
        objects(Value::Array(vec![
            message("a", 1, "updated"),
            tombstone("c"),
            message("d", 4, "new reply"),
        ])),
    );
    let first = ok(
        &ops,
        "s",
        "first",
        "history_sync",
        with(&[("limit", number(1)), ("since", since)]),
    );
    assert_eq!(first["messages"][0]["content"], "updated");
    assert_eq!(first["historyWindow"]["hasMoreChanges"], true);
    assert_eq!(
        first["historyWindow"]["generation"],
        initial["historyWindow"]["generation"]
    );

    
    ok(
        &ops,
        "s",
        "while-paging",
        "append_entities",
        objects(Value::Array(vec![message("e", 5, "later reply")])),
    );
    let second = ok(
        &ops,
        "s",
        "second",
        "history_sync",
        with(&[
            ("limit", number(1)),
            ("since", first["historyWindow"]["syncCursor"].clone()),
        ]),
    );
    assert_eq!(second["removed"][0]["id"], "c");
    assert_eq!(second["historyWindow"]["hasMoreChanges"], true);
    let third = ok(
        &ops,
        "s",
        "third",
        "history_sync",
        with(&[
            ("limit", number(1)),
            ("since", second["historyWindow"]["syncCursor"].clone()),
        ]),
    );
    assert_eq!(third["messages"][0]["id"], "d");
    assert_eq!(third["historyWindow"]["hasMoreChanges"], false);
    assert_eq!(
        third["historyWindow"]["revision"],
        first["historyWindow"]["revision"]
    );
    let later = ok(
        &ops,
        "s",
        "later",
        "history_sync",
        with(&[("since", third["historyWindow"]["syncCursor"].clone())]),
    );
    assert_eq!(later["messages"].as_array().unwrap().len(), 1);
    assert_eq!(later["messages"][0]["id"], "e");

    
    let older = ok(
        &ops,
        "s",
        "older",
        "history_sync",
        with(&[("cursor", older_cursor)]),
    );
    assert_eq!(older["messages"][0]["id"], "b");
    let cursor = later["historyWindow"]["syncCursor"].clone();
    drop(ops);
    drop(store);
    let (store, reopened) = open(&root);
    let unchanged = ok(
        &reopened,
        "s",
        "after-restart",
        "history_sync",
        with(&[("since", cursor.clone())]),
    );
    assert!(unchanged["messages"].as_array().unwrap().is_empty());
    ok(
        &reopened,
        "s",
        "after-restart-append",
        "append_entities",
        objects(Value::Array(vec![message("f", 6, "reopened reply")])),
    );
    let next = ok(
        &reopened,
        "s",
        "after-restart-sync",
        "history_sync",
        with(&[("since", cursor)]),
    );
    assert_eq!(next["messages"][0]["id"], "f");
    drop(reopened);
    drop(store);
    cleanup(root);
}

#[test]
fn history_sync_preserves_latest_update_delete_and_recreate_order() {
    let root = temp_root("sync-updates");
    let (store, ops) = open(&root);
    let initial = ok(&ops, "s", "initial", "history_sync", temp());
    ok(
        &ops,
        "s",
        "updates",
        "append_entities",
        objects(Value::Array(vec![
            message("a", 1, "old"),
            message("a", 1, "new"),
            message("b", 2, "removed"),
            tombstone("b"),
            message("c", 3, "old"),
            tombstone("c"),
            message("c", 3, "recreated"),
        ])),
    );
    let page = ok(
        &ops,
        "s",
        "sync",
        "history_sync",
        with(&[("since", initial["historyWindow"]["syncCursor"].clone())]),
    );
    assert_eq!(page["messages"].as_array().unwrap().len(), 2);
    assert_eq!(page["messages"][0]["content"], "new");
    assert_eq!(page["messages"][1]["content"], "recreated");
    assert_eq!(page["removed"].as_array().unwrap().len(), 1);
    assert_eq!(page["removed"][0]["id"], "b");
    drop(ops);
    drop(store);
    cleanup(root);
}

#[test]
fn history_sync_large_records_do_not_hide_other_collections() {
    let root = temp_root("sync-large");
    let (store, ops) = open(&root);
    let large = "上下文🙂".repeat(50_000);
    let initial = ok(&ops, "s", "initial", "history_sync", temp());
    let run = object(&[
        ("kind", text("runtime.run")),
        (
            "value",
            object(&[
                ("id", text("r")),
                ("sessionId", text("s")),
                ("status", text("completed")),
            ]),
        ),
    ]);
    ok(
        &ops,
        "s",
        "append",
        "append_entities",
        objects(Value::Array(vec![
            message("big-1", 1, &large),
            message("big-2", 2, &large),
            run,
        ])),
    );
    for payload in [
        temp(),
        with(&[("since", initial["historyWindow"]["syncCursor"].clone())]),
    ] {
        let page = ok(&ops, "s", "sync", "history_sync", payload);
        assert_eq!(page["messages"].as_array().unwrap().len(), 2);
        assert_eq!(page["runs"][0]["id"], "r");
        assert!(page["messages"][0]["bytes"].as_u64().unwrap() > 512 * 1024);
        assert!(serde_json::to_vec(&page).unwrap().len() < 512 * 1024);
    }
    drop(ops);
    drop(store);
    cleanup(root);
}

#[test]
fn history_sync_byte_budget_preserves_all_collection_cursors() {
    let root = temp_root("sync-budget");
    let (store, ops) = open(&root);
    let mut entities: Vec<Value> = (0..30)
        .map(|n| message(&format!("m{n}"), n, &"x".repeat(30_000)))
        .collect();
    entities.push(object(&[
        ("kind", text("runtime.run")),
        (
            "value",
            object(&[
                ("id", text("run")),
                ("sessionId", text("s")),
                ("status", text("completed")),
            ]),
        ),
    ]));
    ok(
        &ops,
        "s",
        "append",
        "append_entities",
        objects(Value::Array(entities)),
    );
    let mut cursor = Value::Null;
    let mut ids = std::collections::HashSet::new();
    for page_number in 0..30 {
        let page = ok(
            &ops,
            "s",
            "page",
            "history_sync",
            with(&[("cursor", cursor.clone())]),
        );
        assert!(serde_json::to_vec(&page).unwrap().len() <= 512 * 1024);
        if page_number == 0 {
            assert_eq!(page["runs"][0]["id"], "run");
        }
        for item in page["messages"].as_array().unwrap() {
            assert!(ids.insert(item["id"].as_str().unwrap().to_owned()));
        }
        let next = page["historyWindow"]["olderCursor"].clone();
        if next.is_null() {
            break;
        }
        assert_ne!(next, cursor);
        cursor = next;
    }
    assert_eq!(ids.len(), 30);
    drop(ops);
    drop(store);
    cleanup(root);
}

#[test]
fn history_sync_cursors_are_invalidated_after_rollback() {
    let root = temp_root("sync-rollback");
    let (store, ops) = open(&root);
    let first = ok(
        &ops,
        "s",
        "first",
        "append_entities",
        objects(Value::Array(vec![message("a", 1, "keep")])),
    );
    ok(
        &ops,
        "s",
        "second",
        "append_entities",
        objects(Value::Array(vec![message("b", 2, "remove")])),
    );
    let page = ok(
        &ops,
        "s",
        "window",
        "history_sync",
        with(&[("limit", number(1))]),
    );
    ok(
        &ops,
        "s",
        "rollback",
        "head_switch",
        with(&[
            ("objectId", first["objectId"].clone()),
            ("expectedRevision", head(&ops)["revision"].clone()),
        ]),
    );
    for (name, token) in [
        ("since", page["historyWindow"]["syncCursor"].clone()),
        ("cursor", page["historyWindow"]["olderCursor"].clone()),
    ] {
        assert!(matches!(
            call(&ops, "s", "stale", "history_sync", with(&[(name, token)])),
            Err(HistoryError::StaleCursor)
        ));
    }
    let restored = ok(&ops, "s", "restored", "history_sync", temp());
    assert_eq!(restored["messages"].as_array().unwrap().len(), 1);
    assert_eq!(restored["messages"][0]["id"], "a");
    drop(ops);
    drop(store);
    cleanup(root);
}

#[test]
fn checkpoints_survive_head_switch_and_rebuild_the_index() {
    let root = temp_root("checkpoint");
    let (store, ops) = open(&root);
    let first = ok(
        &ops,
        "s",
        "first",
        "append_entities",
        objects(Value::Array(vec![
            message("a", 1, "old"),
            message("b", 2, "last"),
        ])),
    );
    let checkpoint = with(&[
        ("pinId", text("cp")),
        ("objectId", first["objectId"].clone()),
        ("metadata", object(&[("kind", text("input"))])),
    ]);
    let pinned = ok(&ops, "s", "cp", "checkpoint", checkpoint);
    assert_eq!(pinned["pinId"], "cp");
    assert_eq!(pinned["metadata"]["kind"], "input");
    let checkpoints = ok(&ops, "s", "list-cp", "list_checkpoints", temp());
    assert_eq!(checkpoints["items"][0]["id"], "cp");
    let newer = ok(
        &ops,
        "s",
        "newer",
        "append_entities",
        objects(Value::Array(vec![message("c", 3, &format!("v{}", 3))])),
    );
    assert_eq!(newer["revision"], 2);
    ok(
        &ops,
        "s",
        "remove",
        "append_entities",
        objects(Value::Array(vec![tombstone("c")])),
    );
    assert_eq!(
        list(&ops, "before", temp())["items"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    
    let rollback = with(&[
        ("objectId", first["objectId"].clone()),
        ("expectedRevision", number(3)),
    ]);
    let rolled = ok(&ops, "s", "rollback", "head_switch", rollback.clone());
    assert_eq!(rolled["revision"], 4);
    let messages = list(&ops, "after", temp());
    assert_eq!(messages["items"].as_array().unwrap().len(), 2);
    assert_eq!(messages["items"][0]["id"], "a");
    
    assert_eq!(
        ok(&ops, "s", "rollback", "head_switch", rollback.clone()),
        rolled
    );
    assert!(matches!(
        call(&ops, "s", "rollback-2", "head_switch", rollback),
        Err(HistoryError::RevisionConflict {
            expected: 3,
            actual: 4
        })
    ));
    
    drop(ops);
    drop(store);
    let (store, reopened) = open(&root);
    assert_eq!(head(&reopened)["revision"], 4);
    assert_eq!(
        list(&reopened, "after", temp())["items"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    ok(&reopened, "s", "rebuild", "rebuild_index", temp());
    assert_eq!(
        list(&reopened, "after2", temp())["items"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    ok(
        &reopened,
        "s",
        "pin",
        "pin",
        with(&[
            ("pinId", text("p2")),
            ("objectId", first["objectId"].clone()),
        ]),
    );
    assert_eq!(ok(&reopened, "s", "verify", "verify", temp())["ok"], true);
    drop(store);
    cleanup(root);
}

#[test]
fn object_value_chunk_respects_utf8_boundaries() {
    let root = temp_root("chunk");
    let (store, ops) = open(&root);
    let large = "中文🙂".repeat(40_000);
    ok(
        &ops,
        "s",
        "append",
        "append_entities",
        objects(Value::Array(vec![message("big", 1, &large)])),
    );
    let sync = ok(&ops, "s", "sync", "history_sync", temp());
    let object_id = sync["messages"][0]["$historyObject"]
        .as_str()
        .unwrap_or_else(|| panic!("large value was not externalized: {}", sync["messages"][0]))
        .to_owned();
    let expected = serde_json::to_string(&message("big", 1, &large)["value"]).unwrap();
    
    assert_eq!(sync["messages"][0]["bytes"], number(expected.len() as u64));
    let mut text_value = String::new();
    let mut offset = 0u64;
    loop {
        let chunk = ok(
            &ops,
            "s",
            &format!("chunk-{offset}"),
            "object_value_chunk",
            with(&[("objectId", text(&object_id)), ("offset", number(offset))]),
        );
        let part = chunk["text"].as_str().unwrap();
        assert!(!part.is_empty());
        assert!(part.len() <= 64 * 1024);
        text_value.push_str(part);
        match chunk["next"].as_u64() {
            Some(next) => {
                assert_eq!(next as usize, text_value.len());
                offset = next;
            }
            None => break,
        }
    }
    assert_eq!(text_value, expected);
    
    let out_of_bounds = with(&[
        ("objectId", text(&object_id)),
        ("offset", number(expected.len() as u64 + 1)),
    ]);
    assert!(matches!(
        call(&ops, "s", "oob", "object_value_chunk", out_of_bounds),
        Err(HistoryError::InvalidCommand(_))
    ));
    drop(store);
    cleanup(root);
}

#[test]
fn unknown_operations_and_blobs_are_fenced() {
    let root = temp_root("blob");
    let (store, ops) = open(&root);
    assert!(matches!(
        call(&ops, "s", "unknown", "no_such_operation", temp()),
        Err(HistoryError::InvalidCommand(_))
    ));
    assert_eq!(
        ok(&ops, "s", "reconcile", "reconcile_stream", temp())["reconciled"],
        0
    );
    assert_eq!(
        ok(
            &ops,
            "s",
            "ack",
            "ack_history_outbox",
            with(&[("through", number(7))])
        )["ackedThrough"],
        7
    );
    let chunk = |index: u64, bytes: &str| {
        with(&[
            ("blobId", text("b")),
            ("total", number(2)),
            ("index", number(index)),
            ("bytesHex", text(bytes)),
        ])
    };
    ok(&ops, "s", "c0", "put_blob_chunk", chunk(0, "68656c6c6f20"));
    ok(&ops, "s", "c1", "put_blob_chunk", chunk(1, "776f726c64"));
    
    assert!(matches!(
        call(&ops, "s", "c0", "put_blob_chunk", chunk(0, "00")),
        Err(HistoryError::RequestConflict)
    ));
    let manifest = ok(
        &ops,
        "s",
        "m",
        "put_blob_manifest",
        with(&[
            ("blobId", text("b")),
            ("total", number(2)),
            ("size", number(11)),
        ]),
    );
    assert_eq!(
        manifest["sha256"],
        crate::storage::jsonl::layout::sha256_hex(b"hello world")
    );
    let fetched = ok(
        &ops,
        "s",
        "get",
        "get_blob_chunk",
        with(&[("blobId", text("b")), ("index", number(1))]),
    );
    assert_eq!(fetched["bytesHex"], "776f726c64");
    assert_eq!(fetched["total"], 2);
    assert!(matches!(
        call(
            &ops,
            "s",
            "missing",
            "get_blob_manifest",
            with(&[("blobId", text("none"))])
        ),
        Err(HistoryError::ObjectMissing(_))
    ));
    drop(store);
    cleanup(root);
}

#[test]
fn legacy_transcript_is_read_only_and_overlay_keeps_all_entities() {
    let root = temp_root("legacy-overlay");
    let (store, ops) = open(&root);
    ok(
        &ops,
        "s",
        "first",
        "append_entities",
        objects(Value::Array(vec![message("old", 1, "old content")])),
    );
    drop(ops);
    drop(store);
    let dir = crate::storage::jsonl::layout::session_dir(&root, "s")
        .unwrap()
        .join("history");
    let legacy = dir.join("history.000000");
    std::fs::rename(dir.join(super::HISTORY_FILE), &legacy).unwrap();
    let original = std::fs::read(&legacy).unwrap();
    let (store, ops) = open(&root);
    ok(
        &ops,
        "s",
        "second",
        "append_entities",
        objects(Value::Array(vec![message("new", 2, "new content")])),
    );
    assert_eq!(std::fs::read(&legacy).unwrap(), original);
    drop(ops);
    drop(store);
    let (_store, ops) = open(&root);
    let page = list(&ops, "read", temp());
    assert_eq!(page["items"].as_array().unwrap().len(), 2);
    assert_eq!(std::fs::read(&legacy).unwrap(), original);
    cleanup(root);
}

#[test]
fn delayed_observation_cannot_overwrite_a_newer_authoritative_entity() {
    let root = temp_root("observed-entity");
    let (_store, ops) = open(&root);
    ok(
        &ops,
        "s",
        "owner",
        "append_entities",
        objects(Value::Array(vec![message("m", 1, "complete")])),
    );
    let mut observation = objects(Value::Array(vec![
        message("m", 1, "partial"),
        message("missing", 2, "preserved"),
    ]));
    observation["ifAbsent"] = Value::Bool(true);
    ok(&ops, "s", "observer", "append_entities", observation);
    let page = list(&ops, "read", temp());
    let items = page["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    assert!(
        items
            .iter()
            .any(|item| item["id"] == "m" && item["content"] == "complete")
    );
    assert!(
        items
            .iter()
            .any(|item| item["id"] == "missing" && item["content"] == "preserved")
    );
    cleanup(root);
}

#[test]
fn truncate_user_message_without_checkpoints_is_atomic_and_survives_restart() {
    let root = temp_root("edit-message");
    let (store, ops) = open(&root);
    let entity = |kind: &str, id: &str, run: &str, time: &str| {
        serde_json::json!({
            "kind":kind, "value":{"id":id,"sessionId":"s","runId":run,"createdAt":time}
        })
    };
    let mut input = message("u1", 1, "First");
    input["value"]["role"] = text("user");
    input["value"]["runId"] = text("r1");
    input["value"]["createdAt"] = text("2026-01-01T00:00:01Z");
    let mut reply = message("a1", 2, "Reply");
    reply["value"]["role"] = text("assistant");
    reply["value"]["runId"] = text("r1");
    let mut target = message("u2", 3, "Edit me");
    target["value"]["role"] = text("user");
    target["value"]["runId"] = text("r2");
    target["value"]["createdAt"] = text("2026-01-01T00:00:03Z");
    let first = ok(
        &ops,
        "s",
        "append",
        "append_entities",
        objects(serde_json::json!([
            input,
            reply,
            target,
            message("a2", 4, "Remove me"),
            entity("runtime.run", "r1", "r1", "2026-01-01T00:00:01Z"),
            entity("runtime.run", "r2", "r2", "2026-01-01T00:00:02Z"),
            entity("runtime.tool_call", "t1", "r1", "2026-01-01T00:00:01Z"),
            entity("runtime.tool_call", "t2", "r2", "2026-01-01T00:00:04Z"),
            entity("runtime.event", "e2", "r2", "2026-01-01T00:00:04Z"),
            entity("runtime.file_change", "f2", "r2", "2026-01-01T00:00:04Z")
        ])),
    );
    assert!(matches!(
        call(
            &ops,
            "s",
            "stale",
            "truncate_message",
            serde_json::json!({"messageId":"u2","expectedRevision":0})
        ),
        Err(HistoryError::RevisionConflict { .. })
    ));
    assert!(matches!(
        call(
            &ops,
            "s",
            "assistant",
            "truncate_message",
            serde_json::json!({"messageId":"a1","expectedRevision":first["revision"]})
        ),
        Err(HistoryError::InvalidCommand(_))
    ));
    assert!(matches!(
        call(
            &ops,
            "s",
            "missing",
            "truncate_message",
            serde_json::json!({"messageId":"missing","expectedRevision":first["revision"]})
        ),
        Err(HistoryError::ObjectMissing(_))
    ));
    assert_eq!(
        list(&ops, "before", temp())["items"]
            .as_array()
            .unwrap()
            .len(),
        4
    );
    let payload = serde_json::json!({"messageId":"u2","expectedRevision":first["revision"],"metadata":{"historyFields":{"contextSnapshotId":null}}});
    let result = ok(&ops, "s", "edit", "truncate_message", payload.clone());
    assert_eq!(
        ok(&ops, "s", "edit", "truncate_message", payload.clone()),
        result
    );
    let retained = list(&ops, "after", temp());
    assert_eq!(retained["items"].as_array().unwrap().len(), 2);
    assert_eq!(retained["items"][1]["id"], "a1");
    assert_eq!(
        ok(&ops, "s", "runs", "list_runs", temp())["items"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        ok(&ops, "s", "tools", "list_tool_calls", temp())["items"][0]["id"],
        "t1"
    );
    assert_eq!(
        ok(&ops, "s", "events", "list_events", temp())["items"],
        serde_json::json!([])
    );
    assert_eq!(
        ok(&ops, "s", "files", "list_file_changes", temp())["items"][0]["id"],
        "f2"
    );
    assert_eq!(
        ok(&ops, "s", "checkpoints", "list_checkpoints", temp())["items"],
        serde_json::json!([])
    );
    drop(ops);
    drop(store);
    let (store, ops) = open(&root);
    assert_eq!(ok(&ops, "s", "edit", "truncate_message", payload), result);
    assert_eq!(
        list(&ops, "restart", temp())["items"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(
        ok(&ops, "s", "recover", "file_recover", temp())["recovered"],
        true
    );
    ok(
        &ops,
        "s",
        "ack",
        "file_restore_ack",
        serde_json::json!({"requestId":"edit"}),
    );
    let revision = head(&ops)["revision"].clone();
    ok(
        &ops,
        "s",
        "first-edit",
        "truncate_message",
        serde_json::json!({"messageId":"u1","expectedRevision":revision,"metadata":{}}),
    );
    assert_eq!(list(&ops, "empty", temp())["items"], serde_json::json!([]));
    drop(ops);
    drop(store);
    cleanup(root);
}

#[test]
fn truncate_history_retains_target_and_replays_without_an_index_checkpoint() {
    let root = temp_root("truncate-history");
    let (store, ops) = open(&root);
    let mut target = message("target", 2, "Keep selected assistant reply");
    target["value"]["role"] = text("assistant");
    target["value"]["runId"] = text("shared-run");
    target["value"]["stepId"] = text("keep-step");
    ok(
        &ops,
        "s",
        "prefix",
        "append_entities",
        objects(serde_json::json!([
            message("prefix", 1, "Keep prefix"), target,
            {"kind":"runtime.run","value":{"id":"shared-run","sessionId":"s","status":"completed"}},
            {"kind":"runtime.step","value":{"id":"keep-step","sessionId":"s","runId":"shared-run","status":"completed","index":1}}
        ])),
    );
    let mut tail = message("tail", 3, "Never expose tail");
    tail["value"]["runId"] = text("shared-run");
    tail["value"]["stepId"] = text("tail-step");
    let before = ok(
        &ops,
        "s",
        "suffix",
        "append_entities",
        objects(serde_json::json!([
            tail,
            {"kind":"runtime.step","value":{"id":"tail-step","sessionId":"s","runId":"shared-run","status":"completed","index":2}},
            {"kind":"runtime.part","value":{"id":"tail-part","sessionId":"s","stepId":"tail-step","kind":"text","content":"tail"}},
            {"kind":"runtime.event","value":{"id":"tail-event","sessionId":"s","runId":"shared-run"}},
            {"kind":"runtime.file_change","value":{"id":"tail-file","sessionId":"s","sequence":1}}
        ])),
    );
    let window = ok(&ops, "s", "window", "history_sync", temp());
    let payload = serde_json::json!({"messageId":"target","expectedRevision":before["revision"],"metadata":{}});
    let mut stale = payload.clone();
    stale["expectedRevision"] = number(0);
    assert!(matches!(
        call(&ops, "s", "stale", "truncate_history", stale),
        Err(HistoryError::RevisionConflict { .. })
    ));
    let mut latest = payload.clone();
    latest["messageId"] = text("tail");
    assert!(matches!(
        call(&ops, "s", "latest", "truncate_history", latest),
        Err(HistoryError::InvalidCommand(_))
    ));
    let mut missing = payload.clone();
    missing["messageId"] = text("missing");
    assert!(matches!(
        call(&ops, "s", "missing", "truncate_history", missing),
        Err(HistoryError::ObjectMissing(_))
    ));
    assert_eq!(head(&ops), before);
    let result = ok(&ops, "s", "truncate", "truncate_history", payload.clone());
    let after = head(&ops);
    assert_eq!(after["revision"], before["revision"].as_u64().unwrap() + 1);
    assert_eq!(
        ok(&ops, "s", "truncate", "truncate_history", payload.clone()),
        result
    );
    let mut reused = payload.clone();
    reused["messageId"] = text("prefix");
    assert!(matches!(
        call(&ops, "s", "truncate", "truncate_history", reused),
        Err(HistoryError::RequestConflict)
    ));
    assert!(matches!(
        call(
            &ops,
            "s",
            "old-window",
            "history_sync",
            serde_json::json!({"since":window["historyWindow"]["syncCursor"]})
        ),
        Err(HistoryError::StaleCursor)
    ));
    let assert_projection = |ops: &HistoryOps| {
        let messages = list(ops, "messages", temp());
        assert_eq!(messages["items"].as_array().unwrap().len(), 2);
        assert_eq!(messages["items"][1]["id"], "target");
        let steps = ok(ops, "s", "steps", "list_steps", temp());
        assert_eq!(steps["items"].as_array().unwrap().len(), 1);
        assert_eq!(steps["items"][0]["id"], "keep-step");
        for operation in ["list_parts", "list_events", "list_file_changes"] {
            assert_eq!(
                ok(ops, "s", operation, operation, temp())["items"],
                serde_json::json!([])
            );
        }
        let page = ok(
            ops,
            "s",
            "graph",
            "page",
            serde_json::json!({"objectId":after["objectId"],"limit":256}),
        );
        assert!(page["cursor"].is_null());
        assert!(!page.to_string().contains("tail"));
        let current = ok(ops, "s", "current", "context_current", temp());
        let updates = ok(
            ops,
            "s",
            "updates",
            "history_updates",
            serde_json::json!({
                "generation":current["generation"],"afterRevision":0,"throughRevision":after["revision"]
            }),
        );
        assert_eq!(updates["items"], serde_json::json!([]));
    };
    assert_projection(&ops);
    drop(ops);
    drop(store);
    
    let directory = super::history_path(&root, "s").unwrap();
    std::fs::write(directory.join("history-index.bin"), b"invalid checkpoint").unwrap();
    let (store, ops) = open(&root);
    assert_eq!(head(&ops), after);
    assert_eq!(
        ok(&ops, "s", "truncate", "truncate_history", payload),
        result
    );
    assert_projection(&ops);
    assert_eq!(ok(&ops, "s", "verify", "verify", temp())["ok"], true);
    ok(
        &ops,
        "s",
        "pin-target",
        "checkpoint",
        serde_json::json!({
            "objectId":after["objectId"],"pinId":"target-pin","metadata":{"messageId":"target"}
        }),
    );
    ok(
        &ops,
        "copy",
        "copy-truncated",
        "fork_copy",
        serde_json::json!({
            "sourceSessionId":"s","checkpointId":"target-pin","expectedRevision":after["revision"]
        }),
    );
    let copied = ok(&ops, "copy", "messages", "list_messages", temp());
    assert_eq!(copied["items"].as_array().unwrap().len(), 2);
    assert!(!copied.to_string().contains("Never expose tail"));
    ok(
        &ops,
        "s",
        "append-after",
        "append_entities",
        objects(serde_json::json!([message("new", 4, "New branch")])),
    );
    let messages = list(&ops, "after-append", temp());
    assert_eq!(messages["items"].as_array().unwrap().len(), 3);
    assert!(!messages.to_string().contains("Never expose tail"));
    drop(ops);
    drop(store);
    cleanup(root);
}

#[test]
fn truncate_history_preserves_the_compaction_seal_and_rejects_its_prefix() {
    let root = temp_root("truncate-history-seal");
    let (store, ops) = open(&root);
    ok(
        &ops,
        "s",
        "earlier",
        "append_entities",
        objects(serde_json::json!([message(
            "earlier",
            0,
            "Earlier evidence"
        )])),
    );
    let active = begin_context(&ops);
    ok(
        &ops,
        "s",
        "commit",
        "context_commit",
        serde_json::json!({"checkpoint":checkpoint_candidate(&active)}),
    );
    let current = ok(&ops, "s", "current", "context_current", temp());
    let before = ok(
        &ops,
        "s",
        "new",
        "append_entities",
        objects(serde_json::json!([
            message("target", 3, "Keep target"),
            message("tail", 4, "Remove tail")
        ])),
    );
    for id in ["earlier", "old-message"] {
        
        
        assert!(matches!(
            call(
                &ops,
                "s",
                &format!("truncate-{id}"),
                "truncate_history",
                serde_json::json!({"messageId":id,"expectedRevision":before["revision"]})
            ),
            Err(HistoryError::ReadOnlyHistory)
        ));
    }
    ok(
        &ops,
        "s",
        "truncate",
        "truncate_history",
        serde_json::json!({"messageId":"target","expectedRevision":before["revision"]}),
    );
    let after = ok(&ops, "s", "current", "context_current", temp());
    assert_eq!(after["checkpoint"], current["checkpoint"]);
    assert_eq!(
        after["sealedThroughRevision"],
        current["sealedThroughRevision"]
    );
    let messages = list(&ops, "messages", temp());
    for id in ["earlier", "old-message", "target"] {
        assert!(
            messages["items"]
                .as_array()
                .unwrap()
                .iter()
                .any(|item| item["id"] == id)
        );
    }
    assert!(
        !messages["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["id"] == "tail")
    );
    assert!(matches!(
        call(
            &ops,
            "s",
            "rewrite-sealed",
            "append_entities",
            objects(serde_json::json!([message(
                "old-message",
                1,
                "Forbidden rewrite"
            )]))
        ),
        Err(HistoryError::ReadOnlyHistory)
    ));
    drop(ops);
    drop(store);
    cleanup(root);
}

#[test]
fn subagent_summary_is_monotonic_and_keeps_one_message_across_reopen() {
    let root = temp_root("subagent-summary");
    let (store, ops) = open(&root);
    let summary = |seq, content| {
        serde_json::json!({"message":{
            "id":"subagent-summary:child","sessionId":"s","role":"assistant","content":content,
            "createdAt":"2026-10-23","runId":null,"stepId":null,
            "metadata":{"source":"subagent_summary","childSessionId":"child","eventSeq":seq}
        }})
    };
    let first = ok(
        &ops,
        "s",
        "summary-1",
        "subagent_summary",
        summary(1, "first"),
    );
    let next = ok(
        &ops,
        "s",
        "summary-3",
        "subagent_summary",
        summary(3, "newest"),
    );
    assert_eq!(first["sequence"], next["sequence"]);
    drop(ops);
    drop(store);
    let (store, ops) = open(&root);
    let older = ok(
        &ops,
        "s",
        "summary-2",
        "subagent_summary",
        summary(2, "old late reply"),
    );
    assert_eq!(older["content"], "newest");
    let page = ok(&ops, "s", "summary-list", "list_messages", temp());
    assert_eq!(page["items"].as_array().unwrap().len(), 1);
    assert_eq!(page["items"][0]["content"], "newest");
    drop(ops);
    drop(store);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn history_sync_tail_resumes_evicted_rows_without_gaps() {
    let root = temp_root("tail-resume");
    let (store, ops) = open(&root);
    
    
    ok(
        &ops,
        "s",
        "append-tail",
        "append_entities",
        objects(Value::Array(
            (0..240)
                .map(|i| message(&format!("m{i}"), i, &"x".repeat(2000)))
                .collect(),
        )),
    );
    let latest = ok(
        &ops,
        "s",
        "tail",
        "history_sync",
        with(&[("limit", number(100))]),
    );
    assert_eq!(latest["messages"].as_array().unwrap().len(), 100);
    assert_eq!(latest["messages"][0]["id"], "m239");
    assert_eq!(latest["messages"][99]["id"], "m140");
    assert!(serde_json::to_vec(&latest).unwrap().len() < 512 * 1024);
    let boundary = serde_json::json!({
        "generation": latest["historyWindow"]["generation"], "rows": {"messages":"m180"}
    });
    let older = ok(
        &ops,
        "s",
        "resume-tail",
        "history_sync",
        serde_json::json!({
            "limit":100, "cursor":latest["historyWindow"]["olderCursor"], "before":boundary
        }),
    );
    assert_eq!(older["messages"].as_array().unwrap().len(), 100);
    assert_eq!(older["messages"][0]["id"], "m179");
    assert_eq!(older["messages"][99]["id"], "m80");
    let oldest = ok(
        &ops,
        "s",
        "resume-oldest",
        "history_sync",
        serde_json::json!({
            "limit":100, "cursor":older["historyWindow"]["olderCursor"]
        }),
    );
    assert_eq!(oldest["messages"].as_array().unwrap().len(), 80);
    assert_eq!(oldest["messages"][79]["id"], "m0");
    let without_cursor = ok(
        &ops,
        "s",
        "resume-only-boundary",
        "history_sync",
        serde_json::json!({
            "limit":100, "before":boundary
        }),
    );
    assert_eq!(without_cursor["messages"][0]["id"], "m179");
    assert!(matches!(
        call(
            &ops,
            "s",
            "invalid-boundary",
            "history_sync",
            serde_json::json!({
                "before":{"generation":999,"rows":{"messages":"m180"}}
            })
        ),
        Err(HistoryError::StaleCursor)
    ));
    assert!(matches!(
        call(
            &ops,
            "s",
            "missing-boundary",
            "history_sync",
            serde_json::json!({
                "before":{"generation": latest["historyWindow"]["generation"],"rows":{"messages":"gone"}}
            })
        ),
        Err(HistoryError::StaleCursor)
    ));
    drop(store);
    cleanup(root);
}

#[test]
fn history_sync_timeline_projects_labels_without_hydrating_large_bodies() {
    let root = temp_root("timeline-preview");
    let (store, ops) = open(&root);
    let mut answer = message("answer", 2, &"答".repeat(50_000));
    answer["value"]["role"] = text("assistant");
    answer["value"]["metadata"] =
        serde_json::json!({"rustMessage":{"content":"replay"},"source":"subagent_summary"});
    let mut prompt = message("prompt", 1, "完整用户问题");
    prompt["value"]["role"] = text("user");
    ok(
        &ops,
        "s",
        "seed",
        "append_entities",
        objects(serde_json::json!([
            prompt, answer,
            {"kind":"runtime.tool_call","value":{"id":"tool","sessionId":"s","toolId":"shell","inputSummary":"command","outputSummary":"output","outputRef":{"large":"x".repeat(100_000)}}},
            {"kind":"runtime.event","value":{"id":"event","sessionId":"s","summary":"not a rail node"}}
        ])),
    );
    let page = ok(
        &ops,
        "s",
        "index",
        "history_sync",
        serde_json::json!({"limit":100,"transcript":true,"preview":true}),
    );
    assert_eq!(
        page["messages"][0]["content"]
            .as_str()
            .unwrap()
            .chars()
            .count(),
        240
    );
    assert_eq!(
        page["messages"][0]["metadata"]["source"],
        "subagent_summary"
    );
    assert!(page["messages"][0]["metadata"]["rustMessage"].is_null());
    assert!(page["messages"][0]["$historyObject"].is_null());
    assert_eq!(page["messages"][1]["content"], "完整用户问题");
    assert!(page["events"].as_array().unwrap().is_empty());
    assert_eq!(page["toolCalls"][0]["toolId"], "shell");
    assert!(page["toolCalls"][0]["outputRef"].is_null());
    let body = ok(
        &ops,
        "s",
        "body",
        "history_sync",
        serde_json::json!({"limit":100,"transcript":true}),
    );
    assert!(body["messages"][0]["$historyObject"].is_string());
    drop(ops);
    drop(store);
    cleanup(root);
}

#[test]
fn receipts_are_base64_on_disk_and_still_read_the_legacy_array() {
    use super::HistoryReceipt;
    let receipt = HistoryReceipt {
        key: "s\0req".into(),
        identity: "identity".into(),
        result: vec![0, 1, 0xff, b'A'],
    };
    let encoded = serde_json::to_string(&receipt).unwrap();
    assert!(
        encoded.contains("\"result\":\""),
        "a receipt body must be a base64 string, not a number array: {encoded}"
    );
    let back: HistoryReceipt = serde_json::from_str(&encoded).unwrap();
    assert_eq!(back.result, receipt.result);
    
    let legacy = r#"{"key":"s\u0000req","identity":"identity","result":[0,1,255,65]}"#;
    let old: HistoryReceipt = serde_json::from_str(legacy).unwrap();
    assert_eq!(old.result, receipt.result);
}

#[test]
fn a_receipt_body_costs_far_less_than_the_legacy_number_array() {
    use super::HistoryReceipt;
    
    let body: Vec<u8> = (0..36_000u32).map(|index| (index % 256) as u8).collect();
    let receipt = HistoryReceipt {
        key: "s\0req".into(),
        identity: "identity".into(),
        result: body.clone(),
    };
    let encoded = serde_json::to_vec(&receipt).unwrap();
    let legacy = serde_json::to_vec(&serde_json::json!({
        "key": "s\u{0}req",
        "identity": "identity",
        "result": body,
    }))
    .unwrap();
    assert!(
        encoded.len() * 2 < legacy.len(),
        "base64 receipt is {} bytes, the legacy array {} bytes",
        encoded.len(),
        legacy.len()
    );
    let back: HistoryReceipt = serde_json::from_slice(&encoded).unwrap();
    assert_eq!(back.result, receipt.result);
}

#[test]
fn a_legacy_receipt_frame_replays_into_the_index() {
    use super::{AuxRecord, Record, SessionIndex};
    let line = r#"{"t":"history_aux","receipt":{"key":"s\u0000req","identity":"identity","result":[104,105]}}"#;
    let record: Record = serde_json::from_str(line).unwrap();
    assert!(matches!(record, Record::HistoryAux(AuxRecord::Receipt(_))));
    let mut index = SessionIndex::empty("s");
    index.apply(record, &mut |_| None).unwrap();
    let stored = index.receipts.get("s\0req").expect("replayed receipt");
    assert_eq!(stored.result, b"hi");
    let encoded = String::from_utf8(Record::HistoryReceipt(stored.clone()).encode()).unwrap();
    assert!(encoded.contains("\"result\":\"aGk=\""), "{encoded}");
}

#[test]
fn a_committed_receipt_is_stored_with_the_compact_spelling() {
    let root = temp_root("receipt-spelling");
    let (store, ops) = open(&root);
    ok(
        &ops,
        "s",
        "append",
        "append_entities",
        objects(Value::Array(vec![message("m", 1, "hello")])),
    );
    let directory = super::history_path(&root, "s").unwrap();
    drop(ops);
    drop(store);
    let bytes = std::fs::read(directory.join(super::HISTORY_FILE)).unwrap();
    let text = String::from_utf8_lossy(&bytes);
    assert!(
        text.contains("\"result\":\""),
        "a committed receipt must store its reply as base64: {text}"
    );
    assert!(
        !text.contains("\"result\":["),
        "a committed receipt must not fall back to the number array: {text}"
    );
}




fn cold_index(root: &std::path::Path) -> super::SessionIndex {
    let directory = super::history_path(root, "s").unwrap();
    let (index, _) = super::checkpoint::read(&directory, "s").expect("index snapshot");
    index
}


fn replayed_index(root: &std::path::Path) -> super::SessionIndex {
    let directory = super::history_path(root, "s").unwrap();
    let mut index = super::SessionIndex::empty("s");
    super::replay_into(&directory.join(super::HISTORY_FILE), &mut index, false, 0).unwrap();
    index
}


fn seed_superseded_revision(root: &std::path::Path) {
    let (store, ops) = open(root);
    ok(
        &ops,
        "s",
        "pointer-v1",
        "append_entities",
        objects(serde_json::json!([
            message("keep", 1, "first"),
            message("edit", 2, "draft")
        ])),
    );
    ok(
        &ops,
        "s",
        "pointer-v2",
        "append_entities",
        objects(serde_json::json!([message("edit", 2, "final")])),
    );
    drop(ops);
    drop(store);
}


fn write_index(root: &std::path::Path, payload: &Value, version: Option<u8>) {
    use crate::storage::jsonl::seglog::blocklog::{DERIVED, cache};
    let path = super::history_path(root, "s")
        .unwrap()
        .join("history-index.bin");
    let bytes = serde_json::to_vec(payload).unwrap();
    let encoded = match version {
        Some(version) => cache::encode_file_versioned(&bytes, &DERIVED, version),
        None => cache::encode_file(&bytes, &DERIVED),
    };
    std::fs::write(&path, encoded).unwrap();
}



fn inline_snapshot(root: &std::path::Path) -> Value {
    let full = replayed_index(root);
    let directory = super::history_path(root, "s").unwrap();
    let mut payload: Value =
        crate::storage::jsonl::checkpoint::read(&directory.join("history-index.bin"))
            .expect("index payload");
    for (id, slot) in payload["index"]["objects"].as_object_mut().unwrap() {
        let inline = match slot.get("at").and_then(Value::as_str) {
            Some("body") => serde_json::to_value(full.objects.get(id).unwrap().as_ref()).unwrap(),
            _ => slot["body"].take(),
        };
        *slot = inline;
    }
    payload.as_object_mut().unwrap().remove("schema");
    payload
}

#[test]
fn a_cold_index_inlines_the_visible_set_and_reads_a_body_on_demand() {
    let root = temp_root("pointer-bodies");
    seed_superseded_revision(&root);
    let lazy = cold_index(&root);
    let full = replayed_index(&root);

    
    assert_eq!(lazy.order.len(), full.order.len());
    for (key, object) in &lazy.order {
        assert!(lazy.objects.contains_key(&object.object_id));
        assert_eq!(full.order.get(key).unwrap().value, object.value);
    }
    let pointer = lazy
        .bodies
        .keys()
        .find(|id| !lazy.objects.contains_key(*id))
        .cloned()
        .expect("a deferred body");
    assert!(lazy.has(&pointer));
    assert_eq!(lazy.body_reads(), 0, "a cold open reads no log bytes");

    let object = lazy.object(&pointer).expect("pointer body");
    assert_eq!(object.object_id, pointer);
    assert_eq!(lazy.body_reads(), 1);
    
    let inline = full.objects.get(&pointer).expect("replayed object");
    assert_eq!(inline.kind, object.kind);
    assert_eq!(inline.value, object.value);
    assert_eq!(inline.refs, object.refs);
    
    assert!(lazy.object(&pointer).is_some());
    assert_eq!(lazy.body_reads(), 1);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn first_screen_and_appends_do_not_read_deferred_bodies() {
    let root = temp_root("pointer-reads");
    seed_superseded_revision(&root);
    let (store, ops) = open(&root);
    
    ok(&ops, "s", "screen", "head_read", temp());
    let session = ops.session_for_tests("s").expect("open history session");
    assert!(
        !session.read().bodies.is_empty(),
        "cold index defers bodies"
    );
    assert_eq!(session.read().body_reads(), 0, "cold open");
    ok(&ops, "s", "screen-messages", "list_messages", temp());
    assert_eq!(session.read().body_reads(), 0, "list_messages");
    ok(
        &ops,
        "s",
        "pointer-v3",
        "append_entities",
        objects(serde_json::json!([message("late", 3, "third")])),
    );
    assert_eq!(session.read().body_reads(), 0, "append_entities");
    drop(session);
    drop(ops);
    drop(store);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn an_older_v3_index_snapshot_rebuilds_from_the_log() {
    let root = temp_root("pointer-old-snapshot");
    seed_superseded_revision(&root);
    let full = replayed_index(&root);
    let payload = inline_snapshot(&root);
    
    write_index(&root, &payload, None);

    let directory = super::history_path(&root, "s").unwrap();
    assert!(
        super::checkpoint::read(&directory, "s").is_none(),
        "an older snapshot shape must not be read as the current one"
    );

    
    let session = super::HistorySession::open(&root, "s").unwrap();
    {
        let index = session.read();
        assert_eq!(index.objects.len(), full.objects.len());
        for (key, object) in &full.order {
            let reopened = index.order.get(key).expect("rebuilt visible entity");
            assert_eq!(reopened.value, object.value);
        }
    }
    drop(session);
    
    let first = std::fs::read(directory.join("history-index.bin")).unwrap()[0];
    assert!(first == 2 || first == 4, "container version {first}");
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn a_pointer_outside_the_committed_extent_rebuilds_the_index() {
    use crate::storage::jsonl::seglog::blocklog::cache;
    let root = temp_root("pointer-invalid");
    seed_superseded_revision(&root);
    let full = replayed_index(&root);
    let directory = super::history_path(&root, "s").unwrap();
    let (_, covered) = super::checkpoint::read(&directory, "s").unwrap();

    let mut payload: Value =
        crate::storage::jsonl::checkpoint::read(&directory.join("history-index.bin")).unwrap();
    let mut moved = 0;
    for slot in payload["index"]["objects"]
        .as_object_mut()
        .unwrap()
        .values_mut()
    {
        if slot.get("at").and_then(Value::as_str) == Some("body") {
            slot["o"] = serde_json::json!(covered + 16);
            moved += 1;
        }
    }
    assert!(moved > 0, "the fixture must contain pointer bodies");
    write_index(&root, &payload, Some(cache::VERSION_POINTERS));

    
    assert!(super::checkpoint::read(&directory, "s").is_none());
    let session = super::HistorySession::open(&root, "s").unwrap();
    {
        let index = session.read();
        
        for id in full.objects.keys() {
            assert!(index.objects.contains_key(id), "rebuilt object {id}");
        }
        for (key, object) in &full.order {
            assert_eq!(index.order.get(key).unwrap().value, object.value);
        }
    }
    drop(session);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn a_snapshot_whose_head_is_unreachable_rebuilds_the_index() {
    use crate::storage::jsonl::seglog::blocklog::cache;
    let root = temp_root("head-unreachable");
    seed_superseded_revision(&root);
    let directory = super::history_path(&root, "s").unwrap();
    let full = replayed_index(&root);
    let head = full.head.object_id.clone().expect("seeded head");
    let mut payload: Value =
        crate::storage::jsonl::checkpoint::read(&directory.join("history-index.bin")).unwrap();
    
    
    
    assert!(
        !payload["index"]["order"]
            .as_object()
            .unwrap()
            .values()
            .any(|id| id.as_str() == Some(head.as_str())),
        "fixture must not list the head as a visible entity"
    );
    assert!(
        payload["index"]["objects"]
            .as_object_mut()
            .unwrap()
            .remove(&head)
            .is_some(),
        "fixture must hold the head object"
    );
    write_index(&root, &payload, Some(cache::VERSION_POINTERS));

    
    
    assert!(super::checkpoint::read(&directory, "s").is_none());

    let session = super::HistorySession::open(&root, "s").unwrap();
    {
        let index = session.read();
        assert!(index.object(&head).is_some(), "rebuilt head resolves");
        
        for id in full.objects.keys() {
            assert!(index.objects.contains_key(id), "rebuilt object {id}");
        }
    }
    drop(session);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn a_resolvable_head_keeps_the_snapshot_usable() {
    let root = temp_root("head-resolvable");
    seed_superseded_revision(&root);
    let directory = super::history_path(&root, "s").unwrap();
    let (index, _) = super::checkpoint::read(&directory, "s").expect("clean snapshot reads");
    let head = index.head.object_id.clone().expect("seeded head");
    assert!(
        index.object(&head).is_some(),
        "the head rule must not reject a head that resolves"
    );
    drop(index);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn an_unresolvable_head_reads_as_a_stale_view_not_missing_data() {
    let root = temp_root("head-stale");
    seed_superseded_revision(&root);
    let index = replayed_index(&root);
    let head = index.head.object_id.clone().expect("seeded head");
    
    
    assert!(matches!(
        super::ops::missing_object(&index, &head),
        HistoryError::StaleCursor
    ));
    assert!(matches!(
        super::ops::missing_object(&index, "sha256:absent"),
        HistoryError::ObjectMissing(_)
    ));
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn a_pointer_snapshot_is_not_readable_as_inline_objects() {
    let root = temp_root("pointer-shape");
    seed_superseded_revision(&root);
    let directory = super::history_path(&root, "s").unwrap();
    let payload: Value =
        crate::storage::jsonl::checkpoint::read(&directory.join("history-index.bin")).unwrap();
    let mut pointers = 0;
    for slot in payload["index"]["objects"].as_object().unwrap().values() {
        if slot.get("at").and_then(Value::as_str) == Some("body") {
            pointers += 1;
            
            
            assert!(serde_json::from_value::<super::HistoryObject>(slot.clone()).is_err());
        }
    }
    assert!(pointers > 0, "the fixture must contain pointer bodies");
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn work_deltas_fold_onto_the_step_anchor_and_reset_on_a_new_one() {
    let root = temp_root("work-deltas");
    let (_store, ops) = open(&root);
    let anchor = |status: &str, count: u32| {
        objects(serde_json::json!([{
            "kind": "runtime.work",
            "value": { "id": "w1", "sessionId": "s", "status": status, "count": count }
        }]))
    };

    ok(&ops, "s", "a1", "append_entities", anchor("active", 0));
    ok(
        &ops,
        "s",
        "d1",
        "work_delta",
        serde_json::json!({"workId": "w1", "patch": {"count": 1}}),
    );
    ok(
        &ops,
        "s",
        "d2",
        "work_delta",
        serde_json::json!({"workId": "w1", "patch": {"count": 2, "status": "closing"}}),
    );

    
    
    let folded = ok(&ops, "s", "l1", "list_work", temp());
    assert_eq!(folded["items"][0]["count"], 2);
    assert_eq!(folded["items"][0]["status"], "closing");

    
    ok(&ops, "s", "a2", "append_entities", anchor("active", 7));
    let reset = ok(&ops, "s", "l2", "list_work", temp());
    assert_eq!(reset["items"][0]["count"], 7);
    assert_eq!(reset["items"][0]["status"], "active");

    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn work_deltas_stop_at_the_anchor_budget_and_resume_after_a_fresh_anchor() {
    let root = temp_root("work-delta-budget");
    let (_store, ops) = open(&root);
    let anchor = |count: u32| {
        objects(serde_json::json!([{
            "kind": "runtime.work",
            "value": { "id": "w1", "sessionId": "s", "status": "active", "count": count }
        }]))
    };

    ok(&ops, "s", "a1", "append_entities", anchor(0));
    for seq in 1..=super::work_delta::MAX_DELTAS {
        ok(
            &ops,
            "s",
            &format!("d{seq}"),
            "work_delta",
            serde_json::json!({"workId": "w1", "patch": {"count": seq}}),
        );
    }

    
    
    let capped = call(
        &ops,
        "s",
        "overflow",
        "work_delta",
        serde_json::json!({"workId": "w1", "patch": {"count": 999}}),
    );
    assert!(matches!(capped, Err(HistoryError::WorkAnchorRequired)));

    
    ok(&ops, "s", "a2", "append_entities", anchor(100));
    let retried = ok(
        &ops,
        "s",
        "retry",
        "work_delta",
        serde_json::json!({"workId": "w1", "patch": {"count": 101}}),
    );
    assert_eq!(retried["seq"], 1);
    let folded = ok(&ops, "s", "l", "list_work", temp());
    assert_eq!(folded["items"][0]["count"], 101);

    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn context_failed_publication_is_atomic_and_terminal_after_reopen() {
    let root = temp_root("compaction-atomic-failure");
    let (store, ops) = open(&root);
    let active = begin_context(&ops);
    
    let session = ops.session_for_tests("s").unwrap();
    {
        let mut writer = session.lock.lock();
        let mut broken = active.clone();
        broken["sourceRootId"] = text("sha256:missing-source-root");
        writer
            .index
            .aux
            .insert("context\0active".into(), Some(broken));
    }
    let error = call(
        &ops,
        "s",
        "commit",
        "context_commit",
        serde_json::json!({"checkpoint":checkpoint_candidate(&active)}),
    )
    .unwrap_err();
    assert!(matches!(error, HistoryError::ObjectMissing(_)));
    let current = ok(&ops, "s", "current", "context_current", temp());
    assert!(current["checkpoint"].is_null());
    assert_eq!(current["active"]["status"], "failed");
    assert_eq!(
        ok(&ops, "s", "compactions", "list_compactions", temp())["items"],
        serde_json::json!([])
    );
    let runs = ok(&ops, "s", "runs", "list_runs", temp());
    assert_eq!(runs["items"][0]["status"], "failed");
    
    ok(
        &ops,
        "s",
        "update-original",
        "append_entities",
        objects(serde_json::json!([message(
            "old-message",
            1,
            "Still editable"
        )])),
    );
    drop(session);
    drop(ops);
    drop(store);
    let (store, ops) = open(&root);
    let restored = ok(&ops, "s", "current", "context_current", temp());
    assert!(restored["checkpoint"].is_null());
    assert_eq!(restored["active"]["status"], "failed");
    drop(ops);
    drop(store);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn context_terminal_recreates_missing_lifecycle_entities() {
    let root = temp_root("compaction-terminal-repair");
    let (store, ops) = open(&root);
    let active = begin_context(&ops);
    ok(
        &ops,
        "s",
        "remove-lifecycle",
        "append_entities",
        objects(serde_json::json!([
            {"kind":"runtime.tombstone","value":{"id":active["runId"],"sessionId":"s","entityKind":"runtime.run"}},
            {"kind":"runtime.tombstone","value":{"id":active["stepId"],"sessionId":"s","entityKind":"runtime.step"}}
        ])),
    );
    let done = ok(
        &ops,
        "s",
        "finish",
        "context_finish",
        serde_json::json!({
            "runId":active["runId"],"status":"failed","error":"cancelled"
        }),
    );
    assert_eq!(done["status"], "failed");
    drop(ops);
    drop(store);
    let (store, ops) = open(&root);
    assert_eq!(
        ok(&ops, "s", "current", "context_current", temp())["active"]["status"],
        "failed"
    );
    assert_eq!(
        ok(&ops, "s", "runs", "list_runs", temp())["items"][0]["status"],
        "failed"
    );
    drop(ops);
    drop(store);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn context_current_persists_expiry_without_caching_query_responses() {
    let root = temp_root("compaction-deadline");
    let (store, ops) = open(&root);
    let active = begin_context(&ops);
    let session = ops.session_for_tests("s").unwrap();
    {
        let mut writer = session.lock.lock();
        let mut expired = active.clone();
        expired["deadline"] = number(0);
        writer
            .index
            .aux
            .insert("context\0active".into(), Some(expired));
    }
    let first = ok(&ops, "s", "query", "context_current", temp());
    assert_eq!(first["active"]["status"], "failed");
    assert_eq!(ok(&ops, "s", "query", "context_current", temp()), first);
    drop(session);
    drop(ops);
    drop(store);
    let (store, ops) = open(&root);
    assert_eq!(ok(&ops, "s", "query", "context_current", temp()), first);
    
    ok(
        &ops,
        "s",
        "append",
        "append_entities",
        objects(serde_json::json!([message("new", 2, "New input")])),
    );
    assert!(
        ok(&ops, "s", "query", "context_current", temp())["revision"]
            .as_u64()
            .unwrap()
            > first["revision"].as_u64().unwrap()
    );
    drop(ops);
    drop(store);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn context_failed_terminal_write_never_commits_partial_lifecycle() {
    let root = temp_root("compaction-terminal-atomic");
    let (store, ops) = open(&root);
    let active = begin_context(&ops);
    let session = ops.session_for_tests("s").unwrap();
    let (head, before) = {
        let mut writer = session.lock.lock();
        let head = writer.index.head.clone();
        let before = writer.file.position();
        let mut expired = active;
        expired["deadline"] = number(0);
        writer
            .index
            .aux
            .insert("context\0active".into(), Some(expired));
        writer.index.head.object_id = Some("missing-live-root".into());
        writer.index.index_root = Some("missing-live-root".into());
        (head, before)
    };
    assert!(call(&ops, "s", "query", "context_current", temp()).is_err());
    {
        let mut writer = session.lock.lock();
        assert_eq!(writer.file.position(), before);
        assert_eq!(
            writer.index.aux_value("context\0active").unwrap()["status"],
            "running"
        );
        writer.index.index_root = head.object_id.clone();
        writer.index.head = head;
    }
    assert_eq!(
        ok(&ops, "s", "retry", "context_current", temp())["active"]["status"],
        "failed"
    );
    drop(session);
    drop(ops);
    drop(store);
    std::fs::remove_dir_all(root).unwrap();
}




fn kind_frames(root: &std::path::Path, session: &str, kind: &str) -> usize {
    let log = super::layout::session_dir(root, session)
        .unwrap()
        .join("history")
        .join("history-v2.000000");
    let Ok(bytes) = std::fs::read(log) else {
        return 0;
    };
    let marker = format!("\"kind\":\"{kind}\"");
    let marker = marker.as_bytes();
    let mut count = 0usize;
    let mut offset = 0usize;
    while offset + 4 <= bytes.len() {
        let len = u32::from_le_bytes(bytes[offset..offset + 4].try_into().unwrap()) as usize;
        offset += 4;
        if len == 0 || offset + len > bytes.len() {
            break;
        }
        if bytes[offset..offset + len]
            .windows(marker.len())
            .any(|window| window == marker)
        {
            count += 1;
        }
        offset += len;
    }
    count
}

#[test]
fn a_replayed_append_writes_no_second_object_frame() {
    let root = temp_root("append-dedup");
    let (_store, ops) = open(&root);
    let payload = objects(serde_json::json!([message("m1", 1, "hello")]));
    ok(&ops, "s", "a1", "append_entities", payload.clone());
    let after_first = kind_frames(&root, "s", "runtime.message");
    assert_eq!(after_first, 1);
    
    
    ok(&ops, "s", "a2", "append_entities", payload);
    assert_eq!(kind_frames(&root, "s", "runtime.message"), after_first);
    let messages = ok(&ops, "s", "messages", "list_messages", temp());
    assert_eq!(messages["items"].as_array().unwrap().len(), 1);
}


#[test]
fn a_newest_first_prompt_projection_keeps_the_tail_that_fits() {
    let root = temp_root("context-from-end");
    let (store, ops) = open(&root);
    let mut large = message("large", 1, &"x".repeat(40_000));
    large["value"]["role"] = serde_json::json!("user");
    let mut small = message("small", 2, "latest");
    small["value"]["role"] = serde_json::json!("user");
    ok(
        &ops,
        "s",
        "seed",
        "append_entities",
        objects(serde_json::json!([large, small])),
    );
    let head = ok(&ops, "s", "current", "context_current", temp());
    let scope = serde_json::json!({
        "fromRevision": 0, "throughRevision": head["revision"],
        "generation": head["generation"], "tokenBudget": 100
    });
    
    let forward = ok(&ops, "s", "forward", "context_prompt", scope.clone());
    assert_eq!(forward["overflow"], true);
    assert_eq!(forward["items"].as_array().unwrap().len(), 0);
    
    
    let mut tail = scope;
    tail["fromEnd"] = serde_json::json!(true);
    let newest = ok(&ops, "s", "newest", "context_prompt", tail);
    assert_eq!(newest["truncated"], true);
    assert_eq!(newest["items"].as_array().unwrap().len(), 1);
    assert_eq!(newest["items"][0]["id"], "small");
    drop(ops);
    drop(store);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn fork_progress_moves_forward_across_phases_and_disappears_when_done() {
    use super::fork_progress::{Progress, clear_progress, fork_progress};

    let target = "ars_fork_progress_registry";
    clear_progress(target);
    assert!(fork_progress(target).is_none(), "idle before a copy starts");

    let mut progress = Progress::new(target, 1_000);
    let scanning = fork_progress(target).expect("published on start");
    assert_eq!(scanning["stage"], "scan");
    assert_eq!(scanning["percent"], 0);

    progress.phase("copy", 45, 95);
    progress.advance(500, 20);
    let copying = fork_progress(target).expect("published while copying");
    assert_eq!(copying["stage"], "copy");
    assert_eq!(copying["records"], 20);
    let mid = copying["percent"].as_u64().unwrap();
    assert!(
        (45..=95).contains(&mid),
        "copy stays inside its own slice: {mid}"
    );

    progress.advance(1_000, 40);
    let finished = fork_progress(target).unwrap();
    assert_eq!(
        finished["percent"], 95,
        "the byte position never claims 100%"
    );
    assert!(finished["percent"].as_u64().unwrap() >= mid);

    progress.stage("publish", 1_000);
    assert_eq!(fork_progress(target).unwrap()["stage"], "publish");

    clear_progress(target);
    assert!(fork_progress(target).is_none(), "a finished copy cleans up");

    
    
    let command_root = temp_root("fork-progress-command");
    let (store, ops) = open(&command_root);
    assert_eq!(
        ok(&ops, target, "poll", "fork_progress", temp())["stage"],
        "idle"
    );
    drop(ops);
    drop(store);
    std::fs::remove_dir_all(command_root).unwrap();
}

#[test]
fn a_full_fork_streams_folded_history_without_reading_object_bodies() {
    
    
    
    let root = temp_root("fork-streams-log");
    let (store, ops) = open(&root);
    let items: Vec<Value> = (0..240)
        .map(|index| {
            message(
                &format!("m{index}"),
                index,
                &format!("history row {index} with enough text to cross frames"),
            )
        })
        .collect();
    ok(
        &ops,
        "s",
        "messages",
        "append_entities",
        objects(Value::Array(items)),
    );
    drop(ops);
    drop(store);

    let report = super::compaction::compact_cold_logs(
        &root,
        &super::compaction::CompactionOptions {
            min_pending: 0,
            min_idle: std::time::Duration::ZERO,
            max_files: 4,
            dry_run: false,
        },
    );
    
    
    
    assert_eq!(report.failed, 0, "{}", report.summary());
    assert_eq!(report.scanned, 1, "{}", report.summary());
    assert_eq!(report.folded + report.skipped, 1, "{}", report.summary());
    let folded = super::history_path(&root, "s")
        .unwrap()
        .join(super::HISTORY_FILE);
    assert!(
        crate::storage::jsonl::layout::block_path(&folded).exists()
            && crate::storage::jsonl::layout::block_index_path(&folded).exists(),
        "the source log must be folded before the fork"
    );

    let (store, ops) = open(&root);
    let started = std::time::Instant::now();
    ok(
        &ops,
        "copy",
        "fork",
        "fork_copy",
        serde_json::json!({"sourceSessionId":"s","fullHistory":true,"allowSourceChanges":true}),
    );
    let elapsed = started.elapsed();
    let messages = ok(
        &ops,
        "copy",
        "messages",
        "list_messages",
        with(&[("limit", number(256))]),
    );
    assert_eq!(messages["items"].as_array().unwrap().len(), 240);
    assert_eq!(
        messages["items"][239]["content"],
        "history row 239 with enough text to cross frames"
    );

    let session = ops.session_for_tests("s").expect("open the source session");
    assert_eq!(
        session.read().body_reads(),
        0,
        "the copy streams the log instead of materialising object bodies"
    );
    
    assert!(
        elapsed < std::time::Duration::from_secs(5),
        "fork took {elapsed:?} for 240 folded objects"
    );
    drop(session);
    drop(ops);
    drop(store);
    std::fs::remove_dir_all(root).unwrap();
}






#[test]
#[ignore = "manual benchmark, needs FORK_BENCH_ROOT"]
fn bench_full_fork_of_a_real_large_session() {
    let Ok(root) = std::env::var("FORK_BENCH_ROOT") else {
        return;
    };
    let source = std::env::var("FORK_BENCH_SESSION")
        .unwrap_or_else(|_| "ars_443cddc9d111476e952060aef43608b6".into());
    let root = std::path::PathBuf::from(root);
    let (store, ops) = open(&root);
    let started = std::time::Instant::now();
    let result = ok(
        &ops,
        "benchcopy",
        "bench-fork",
        "fork_copy",
        serde_json::json!({
            "sourceSessionId": source,
            "fullHistory": true,
            "allowSourceChanges": true
        }),
    );
    let elapsed = started.elapsed();
    let session = ops.session_for_tests(&source).expect("benchmark source");
    println!(
        "BENCH fork_copy: {:?}, revision {}, objectCount {}, copiedBytes {}, copiedRecords {}, source body reads {}",
        elapsed,
        result["revision"],
        result["objectCount"],
        result["copiedBytes"],
        result["copiedRecords"],
        session.read().body_reads(),
    );
    drop(session);
    drop(ops);
    drop(store);
}



#[test]
fn a_session_on_the_v3_log_serves_the_state_its_records_describe() {
    use crate::storage::jsonl::history::{
        AuxRecord, HistoryHead, HistoryObject, HistorySession, Record, apply_record_at,
    };
    use crate::storage::v3::{V3Layout, V3StoreApi};
    use serde_json::json;

    let root =
        std::env::temp_dir().join(format!("synax-history-v3-engine-{}", uuid::Uuid::new_v4()));
    let layout = V3Layout::new(root.join("v3"));
    let id = "session-v3-engine";
    let object = Record::HistoryObject(HistoryObject {
        object_id: "sha256:m1".to_owned(),
        kind: "runtime.message".to_owned(),
        value: json!({ "id": "m1", "sessionId": id, "sequence": 0, "content": "hello" }),
        refs: Vec::new(),
    });
    let head = Record::HistoryHead(HistoryHead {
        session_id: id.to_owned(),
        object_id: Some("sha256:m1".to_owned()),
        revision: 1,
        updated_at: "2026-11-01T00:00:00Z".to_owned(),
    });
    let pin = Record::HistoryAux(AuxRecord::Set(
        "pin\0p1".to_owned(),
        Some(json!({ "metadata": { "messageId": "m1" } })),
    ));
    let records = [object, head, pin];

    let store = test_store(layout.root());
    let session = HistorySession::open_v3(&store, id).expect("open on v3");
    {
        let mut state = session.lock.lock();
        let frames: Vec<Vec<u8>> = records.iter().map(Record::encode).collect();
        state.file.commit(&frames).expect("commit to the frame log");
        for record in records {
            apply_record_at(&mut state.index, record, None);
        }
        assert!(
            state.file.supports_bodies() == false,
            "v3 addresses payloads itself"
        );
    }
    drop(session);

    
    let reopened = HistorySession::open_v3(&store, id).expect("reopen on v3");
    let index = reopened.read();
    assert_eq!(index.order.len(), 1, "the message is visible");
    assert_eq!(index.head.object_id.as_deref(), Some("sha256:m1"));
    assert!(index.aux.contains_key("pin\0p1"), "the pin survived");
    assert!(
        index.aux.contains_key("pin-query\0m1"),
        "replay derives the query entry from the pin"
    );
    drop(index);

    
    let directory = layout.session_dir(id).expect("session dir");
    assert!(!directory.join("runtime-checkpoint.bin").exists());
    assert!(!directory.join("history-index.bin").exists());
    assert!(!directory.join("history").exists());

    
    assert_eq!(
        store.revision(id).expect("revision"),
        3,
        "one frame per record: object, head, pin"
    );
    drop(reopened);
    std::fs::remove_dir_all(root).unwrap();
}






#[test]
fn deleting_a_v3_session_fences_both_roots_and_cannot_resurrect() {
    use crate::storage::jsonl::history::ops::Engine;
    use crate::storage::v3::{V3Layout, V3Store};

    let data = temp_root("v3-delete");
    std::fs::create_dir_all(&data).unwrap();
    let store_root = data.join("runtime-sidecar").join("jsonl");
    let layout = V3Layout::new(&data);
    let id = "s";

    
    
    
    let store = Arc::new(JsonlStore::open_lock_only(&store_root).unwrap());
    let v3 = Arc::new(V3Store::new(layout.clone(), store.lock().clone()));
    let ops = HistoryOps::with_engine(store, Engine::V3(v3.clone()));
    ok(
        &ops,
        id,
        "messages",
        "append_entities",
        objects(serde_json::json!([message("first", 1, "doomed")])),
    );
    assert!(layout.meta_path(id).unwrap().is_file(), "the v3 row exists");

    let reply = ok(&ops, id, "delete", "session_purge", temp());
    assert_eq!(reply["deleted"], true);

    
    assert!(
        !layout.meta_path(id).unwrap().exists(),
        "the v3 row is gone"
    );
    assert!(
        !layout.session_dir(id).unwrap().exists(),
        "the v3 frames are gone"
    );
    assert!(
        layout
            .sidecar()
            .join("deleted")
            .join(crate::storage::v3::layout::shard(id))
            .join(id)
            .is_file(),
        "the v3 tombstone is written"
    );
    assert!(
        crate::storage::jsonl::layout::deletion_marker(&store_root, id).is_file(),
        "the v2 marker is written"
    );

    
    
    
    match call(&ops, id, "messages", "list_messages", temp()) {
        Err(HistoryError::SessionDeleted) => {}
        other => panic!("a deleted session must stay deleted, got {other:?}"),
    }
    
    
    drop(ops);
    drop(v3);
    let _ = test_store(&data);
    std::fs::remove_dir_all(data).unwrap();
}



#[test]
fn a_new_session_written_on_the_v3_engine_never_touches_the_v2_log() {
    use crate::storage::jsonl::history::ops::Engine;
    use crate::storage::v3::{V3Layout, V3Store, V3StoreApi};

    let data = temp_root("v3-engine");
    std::fs::create_dir_all(&data).unwrap();
    let store_root = data.join("runtime-sidecar").join("jsonl");
    let layout = V3Layout::new(&data);
    let id = "s";

    let lock = Arc::new(JsonlStore::open_lock_only(&store_root).unwrap());
    let v3 = Arc::new(V3Store::new(layout.clone(), lock.lock().clone()));

    {
        let store = Arc::clone(&lock);
        let ops = HistoryOps::with_engine(store, Engine::V3(v3.clone()));
        ok(
            &ops,
            id,
            "messages",
            "append_entities",
            objects(serde_json::json!([
                message("first", 1, "written on v3"),
                message("second", 2, "still on v3")
            ])),
        );
    }

    
    
    
    let store = Arc::clone(&lock);
    let ops = HistoryOps::with_engine(store, Engine::V3(v3.clone()));
    let listed = ok(&ops, id, "messages", "list_messages", temp());
    assert_eq!(listed["items"].as_array().unwrap().len(), 2);
    assert_eq!(listed["items"][1]["content"], "still on v3");

    
    let v2_session = crate::storage::jsonl::layout::session_dir(&store_root, id).unwrap();
    assert!(
        !crate::storage::jsonl::layout::history_dir(&v2_session).is_dir(),
        "the v3 engine must not write a v2 log"
    );
    
    assert!(layout.meta_path(id).unwrap().is_file());
    assert!(v3.revision(id).unwrap() > 0, "frames were appended");
    assert!(
        !layout
            .session_dir(id)
            .unwrap()
            .join("runtime-checkpoint.bin")
            .exists(),
        "v3 sessions carry no v2 checkpoint"
    );
    std::fs::remove_dir_all(data).unwrap();
}





#[test]
fn a_v3_fork_links_the_source_log_instead_of_copying_it() {
    use crate::storage::jsonl::history::ops::Engine;
    use crate::storage::v3::{V3Layout, V3Store, V3StoreApi};

    let data = temp_root("v3-fork-link");
    std::fs::create_dir_all(&data).unwrap();
    let store_root = data.join("runtime-sidecar").join("jsonl");
    let layout = V3Layout::new(&data);
    let lock = Arc::new(JsonlStore::open_lock_only(&store_root).unwrap());
    let v3 = Arc::new(V3Store::new(layout.clone(), lock.lock().clone()));
    let ops = HistoryOps::with_engine(Arc::clone(&lock), Engine::V3(Arc::clone(&v3)));

    ok(
        &ops,
        "s",
        "seed",
        "append_entities",
        objects(serde_json::json!([
            message("first", 1, "Original input"),
            message("second", 2, "Complete reply")
        ])),
    );
    let head = ok(&ops, "s", "head", "head_read", temp());
    let source = ok(&ops, "s", "read", "list_messages", temp());
    let forked = ok(
        &ops,
        "copy",
        "fork",
        "fork_copy",
        serde_json::json!({
            "sourceSessionId": "s",
            "fullHistory": true,
            "expectedRevision": head["revision"].clone(),
            "sessionMetadata": {"workspaceLocation": {"kind": "local"}}
        }),
    );
    assert_eq!(forked["copiedBytes"], serde_json::json!(0));
    assert_eq!(forked["copiedRecords"], serde_json::json!(0));

    let copy = ok(&ops, "copy", "read", "list_messages", temp());
    assert_eq!(copy["items"].as_array().unwrap().len(), 2);
    assert_eq!(copy["items"][1]["content"], "Complete reply");
    assert_ne!(copy["items"][0]["id"], source["items"][0]["id"]);
    assert_eq!(
        copy["items"][0]["id"],
        super::fork_remap::fork_entity_id("copy", "first"),
        "entity ids are renamed deterministically for the new session"
    );

    let target_dir = layout.session_dir("copy").unwrap();
    let base = crate::storage::v3::fork_base::ForkBase::load(&target_dir, "copy")
        .unwrap()
        .expect("fork base");
    assert_eq!(base.bases.len(), 1);
    assert_eq!(base.bases[0].frames, u64::from(v3.revision("s").unwrap()));
    let linked = base.log_path(0).expect("first base");
    assert!(linked.is_file(), "the base is a real file");
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let own = layout
            .log_dir("s")
            .unwrap()
            .join(crate::storage::v3::line_log::LOG_FILE);
        assert_ne!(
            std::fs::metadata(&linked).unwrap().ino(),
            std::fs::metadata(&own).unwrap().ino(),
            "the frozen tail is a private copy so a later seal cannot truncate it"
        );
        assert_eq!(
            std::fs::metadata(&own).unwrap().nlink(),
            1,
            "the source log stays unshared"
        );
        assert_eq!(
            std::fs::read(&linked).unwrap(),
            std::fs::read(&own).unwrap(),
            "the frozen tail matches the source at fork time"
        );
    }
    assert!(
        v3.revision("copy").unwrap() <= 2,
        "the target wrote a receipt, not a transcript: {}",
        v3.revision("copy").unwrap()
    );

    
    ok(&ops, "s", "purge", "session_purge", temp());
    assert!(!layout.session_dir("s").unwrap().exists());
    assert_eq!(
        ok(&ops, "copy", "after-delete", "list_messages", temp()),
        copy
    );

    
    drop(ops);
    drop(v3);
    drop(lock);
    let lock = Arc::new(JsonlStore::open_lock_only(&store_root).unwrap());
    let v3 = Arc::new(V3Store::new(layout.clone(), lock.lock().clone()));
    let ops = HistoryOps::with_engine(lock, Engine::V3(v3));
    assert_eq!(ok(&ops, "copy", "reopened", "list_messages", temp()), copy);
    std::fs::remove_dir_all(data).unwrap();
}



#[test]
fn a_v3_fork_of_a_fork_replays_the_whole_chain() {
    use crate::storage::jsonl::history::ops::Engine;
    use crate::storage::v3::{V3Layout, V3Store};

    let data = temp_root("v3-fork-chain");
    std::fs::create_dir_all(&data).unwrap();
    let store_root = data.join("runtime-sidecar").join("jsonl");
    let layout = V3Layout::new(&data);
    let lock = Arc::new(JsonlStore::open_lock_only(&store_root).unwrap());
    let v3 = Arc::new(V3Store::new(layout.clone(), lock.lock().clone()));
    let ops = HistoryOps::with_engine(Arc::clone(&lock), Engine::V3(Arc::clone(&v3)));

    
    
    let prompt_message = |id: &str, sequence: u64, content: &str| {
        object(&[
            ("kind", text("runtime.message")),
            (
                "value",
                object(&[
                    ("id", text(id)),
                    ("sessionId", text("s")),
                    ("sequence", number(sequence)),
                    ("role", text("user")),
                    ("content", text(content)),
                    (
                        "contentParts",
                        serde_json::json!([{ "type": "text", "text": content }]),
                    ),
                ]),
            ),
        ])
    };
    ok(
        &ops,
        "s",
        "seed",
        "append_entities",
        objects(serde_json::json!([
            prompt_message("first", 1, "Original input"),
            prompt_message("second", 2, "Complete reply")
        ])),
    );
    let head = ok(&ops, "s", "head", "head_read", temp());
    let revision = head["revision"].clone();
    ok(
        &ops, "b", "fork-b", "fork_copy",
        serde_json::json!({"sourceSessionId": "s", "fullHistory": true, "expectedRevision": revision}),
    );
    ok(
        &ops, "c", "fork-c", "fork_copy",
        serde_json::json!({"sourceSessionId": "b", "fullHistory": true, "allowSourceChanges": true}),
    );

    let chained = crate::storage::v3::fork_base::ForkBase::load(
        &layout.session_dir("c").unwrap(),
        "c",
    )
    .unwrap()
    .expect("fork base");
    assert_eq!(chained.bases.len(), 2, "the chain is links, not a copy");
    assert_eq!(chained.bases[0].to, "b");
    assert_eq!(chained.bases[1].to, "c");

    let copy = ok(&ops, "c", "read", "list_messages", temp());
    assert_eq!(copy["items"].as_array().unwrap().len(), 2);
    assert_eq!(copy["items"][1]["content"], "Complete reply");

    
    ok(&ops, "s", "purge-s", "session_purge", temp());
    ok(&ops, "b", "purge-b", "session_purge", temp());
    assert_eq!(ok(&ops, "c", "after-delete", "list_messages", temp()), copy);

    
    
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let step = runtime
        .block_on(crate::session::history::SessionHistory::new(Arc::clone(&v3)).try_load(
            "c",
            100_000,
            usize::MAX,
        ))
        .expect("prompt history");
    let prompt = serde_json::to_string(&step.prompt).unwrap();
    assert!(prompt.contains("Original input"), "{prompt}");
    assert!(prompt.contains("Complete reply"), "{prompt}");

    std::fs::remove_dir_all(data).unwrap();
}






#[test]
#[ignore]
fn bench_v3_fork_request_returns_before_replaying_the_base() {
    use crate::storage::jsonl::history::ops::Engine;
    use crate::storage::v3::{V3Layout, V3Store};

    let data = temp_root("v3-fork-bench");
    std::fs::create_dir_all(&data).unwrap();
    let store_root = data.join("runtime-sidecar").join("jsonl");
    let layout = V3Layout::new(&data);
    let lock = Arc::new(JsonlStore::open_lock_only(&store_root).unwrap());
    let v3 = Arc::new(V3Store::new(layout.clone(), lock.lock().clone()));
    let ops = HistoryOps::with_engine(Arc::clone(&lock), Engine::V3(Arc::clone(&v3)));
    let body = "x".repeat(200);
    for batch in 0..80u64 {
        let items: Vec<_> = (0..256u64)
            .map(|index| message(&format!("m{batch}-{index}"), batch * 256 + index, &body))
            .collect();
        ok(&ops, "s", &format!("seed-{batch}"), "append_entities", objects(Value::Array(items)));
    }
    let head = ok(&ops, "s", "head", "head_read", temp());
    let log = layout.log_dir("s").unwrap().join(crate::storage::v3::line_log::LOG_FILE);
    eprintln!("source log bytes {}", std::fs::metadata(&log).unwrap().len());
    let started = std::time::Instant::now();
    let forked = ok(
        &ops, "copy", "fork", "fork_copy",
        serde_json::json!({"sourceSessionId": "s", "fullHistory": true, "expectedRevision": head["revision"].clone()}),
    );
    eprintln!("fork request {:?} result {forked}", started.elapsed());
    let read = std::time::Instant::now();
    let copy = ok(&ops, "copy", "read", "list_messages", temp());
    eprintln!(
        "first read {:?}, items {}",
        read.elapsed(),
        copy["items"].as_array().unwrap().len()
    );
    std::fs::remove_dir_all(data).unwrap();
}
