

























use super::run::RunOutcome;
use crate::runtime::actor::{RuntimeError, SessionShardRouter};
use crate::runtime::completion::MAX_RUN_DOCUMENT_BYTES;
use crate::storage::history_service::HistoryService;
use crate::storage::jsonl::hot::HotOps;
use crate::storage::session_store_contract::SessionStore;
use crate::storage::v3::V3StoreApi;
use crate::storage::v3::runtime_root::V3RuntimeRoot;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::sync::Arc;
use std::time::Duration;


pub const SESSION_RESTARTED_REASON: &str = "Session runtime restarted before this run finished.";


const ACTIVE_RUN_STATUSES: [&str; 4] = ["queued", "running", "waiting_permission", "waiting_input"];




const WRITE_ATTEMPTS: u8 = 4;
const WRITE_BACKOFF: Duration = Duration::from_millis(20);











pub async fn reconcile_interrupted_runs(
    hot: &Arc<HotOps>,
    router: &Arc<SessionShardRouter>,
    history: Option<&Arc<dyn HistoryService>>,
) -> usize {
    let Some(root) = hot.store().as_any().downcast_ref::<V3RuntimeRoot>() else {
        tracing::info!(
            event = "session.recovery_skipped",
            reason = "not_a_v3_root",
            "No engine runs to settle without the v3 root"
        );
        return 0;
    };
    let ids = match root.store().session_ids() {
        Ok(ids) => ids,
        Err(error) => {
            tracing::warn!(
                event = "session.recovery_scan_failed",
                error = %error,
                "Could not list sessions to settle abandoned engine runs"
            );
            return 0;
        }
    };
    let inspected = ids.len();
    let mut settled = 0usize;
    for id in ids {
        if !needs_inspection(root, &id) {
            
            continue;
        }
        match settle_session(hot, router, history, &id).await {
            Ok(true) => {
                settled += 1;
                settle_derived(root, &id);
            }
            Ok(false) => settle_derived(root, &id),
            Err(error) => tracing::warn!(
                event = "session.recovery_session_failed",
                session_id = %id,
                error = %error,
                "Could not settle an abandoned engine run in this session"
            ),
        }
        
        
        
        root.release_repaired(&id);
    }
    tracing::info!(
        event = "session.recovery_settled",
        sessions = inspected,
        runs = settled,
        "Settled session-engine runs left active by a previous runtime"
    );
    settled
}







fn needs_inspection(root: &V3RuntimeRoot, id: &str) -> bool {
    let store = root.store().store();
    
    
    
    let meta = match store.meta(id) {
        Ok(Some(meta)) => meta,
        
        Ok(None) => return store.log_covered(id).is_ok_and(|covered| covered > 0),
        Err(error) => {
            tracing::warn!(
                event = "session.recovery_meta_failed",
                session_id = %id,
                error = %error,
                "Could not read session metadata during recovery"
            );
            return false;
        }
    };
    
    
    
    if !store
        .log_covered_known(id, Some(&meta))
        .is_ok_and(|covered| covered > 0)
    {
        return false;
    }
    match meta.row.as_deref() {
        Some(row) => {
            
            
            if meta.rev == 0 || !meta.row_is_fresh() {
                return true;
            }
            serde_json::from_str::<Value>(row.get())
                .ok()
                .is_some_and(|row| row["runtimeRecoveryRequired"] == Value::Bool(true))
        }
        None => !meta.projects_no_row(),
    }
}








fn settle_derived(root: &V3RuntimeRoot, session_id: &str) {
    let Ok(Some(meta)) = root.store().store().meta(session_id) else {
        return;
    };
    if meta.row.is_some() || meta.projects_no_row() {
        return;
    }
    if let Err(error) = root.rebuild_derived(session_id) {
        tracing::warn!(
            event = "session.recovery_derived_failed",
            session_id = %session_id,
            error = %error,
            "Could not persist the derived row of an inspected session"
        );
    }
}





async fn settle_session(
    hot: &Arc<HotOps>,
    router: &Arc<SessionShardRouter>,
    history: Option<&Arc<dyn HistoryService>>,
    session_id: &str,
) -> Result<bool, String> {
    let handle = hot
        .handle(session_id)
        .map_err(|error| format!("session could not be opened: {error}"))?;
    let (snapshot, document) = {
        let lake = handle.read();
        if !lake.projection_ready {
            return Ok(false);
        }
        (handle.snapshot_of(&lake), lake.projection.run.to_json())
    };
    let Some(run_id) = snapshot.active_run_id.clone() else {
        return Ok(false);
    };
    if document["id"].as_str() != Some(run_id.as_str()) {
        
        tracing::warn!(
            event = "session.recovery_document_missing",
            session_id = %session_id,
            run_id = %run_id,
            "Active run has no projected document; leaving it to the repair pass"
        );
        return Ok(false);
    }
    if !is_engine_run(&document) {
        return Ok(false);
    }
    let status = document["status"].as_str().unwrap_or_default();
    if !ACTIVE_RUN_STATUSES.contains(&status) {
        return Ok(false);
    }
    let completed_at = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    
    let outcome = RunOutcome::interrupted(SESSION_RESTARTED_REASON);
    let Some(terminal) = terminal_document(&document, &completed_at, &outcome) else {
        tracing::warn!(
            event = "session.recovery_document_rejected",
            session_id = %session_id,
            run_id = %run_id,
            "Terminal document for an abandoned run exceeds the store budget"
        );
        return Ok(false);
    };
    
    if let Some(history) = history
        && let Err(error) = append_terminal_entity(history, session_id, &terminal).await
    {
        tracing::warn!(
            event = "session.recovery_history_failed",
            session_id = %session_id,
            run_id = %run_id,
            error = %error,
            "Abandoned run settled in the store but its history entity was not written"
        );
    }
    if write_terminal(router, session_id, &run_id, &terminal, &outcome).await {
        tracing::info!(
            event = "session.recovery_run_settled",
            session_id = %session_id,
            run_id = %run_id,
            status = status,
            "Settled an engine run the previous runtime left active"
        );
        Ok(true)
    } else {
        Ok(false)
    }
}







fn is_engine_run(document: &Value) -> bool {
    let metadata = &document["metadata"];
    metadata["sessionEngine"] == "rust" || metadata["engineLoopId"].is_string()
}



fn terminal_document(base: &Value, completed_at: &str, outcome: &RunOutcome) -> Option<Value> {
    let mut document = base.clone();
    let object = document.as_object_mut()?;
    object.insert(
        "status".to_owned(),
        Value::String(outcome.status().to_owned()),
    );
    object.insert(
        "stopReason".to_owned(),
        Value::String(outcome.reason().to_owned()),
    );
    object.insert(
        "completedAt".to_owned(),
        Value::String(completed_at.to_owned()),
    );
    let encoded = serde_json::to_vec(&document).ok()?;
    if encoded.len() <= MAX_RUN_DOCUMENT_BYTES {
        return Some(document);
    }
    
    let lease = document.pointer("/metadata/executionLease").cloned();
    let mut slim = serde_json::Map::new();
    for key in ["id", "sessionId", "startedAt"] {
        if let Some(value) = document.get(key) {
            slim.insert(key.to_owned(), value.clone());
        }
    }
    slim.insert("status".to_owned(), json!(outcome.status()));
    slim.insert("stopReason".to_owned(), json!(outcome.reason()));
    slim.insert("completedAt".to_owned(), json!(completed_at));
    if let Some(lease) = lease {
        slim.insert("metadata".to_owned(), json!({"executionLease": lease}));
    }
    let slim = Value::Object(slim);
    let encoded = serde_json::to_vec(&slim).ok()?;
    (encoded.len() <= MAX_RUN_DOCUMENT_BYTES).then_some(slim)
}





async fn append_terminal_entity(
    history: &Arc<dyn HistoryService>,
    session_id: &str,
    document: &Value,
) -> Result<(), String> {
    let payload = serde_json::to_vec(&json!({
        "objects": [{"kind": "runtime.run", "value": document}]
    }))
    .map_err(|error| format!("history entity: {error}"))?;
    let digest = Sha256::digest(&payload);
    let mut request_id = String::from("history-append:");
    for byte in digest.iter() {
        request_id.push_str(&format!("{byte:02x}"));
    }
    history
        .command_async(
            session_id.to_owned(),
            request_id,
            "append_entities".to_owned(),
            payload,
        )
        .await
        .map(|_| ())
        .map_err(|error| format!("history append failed: {error}"))
}






async fn write_terminal(
    router: &Arc<SessionShardRouter>,
    session_id: &str,
    run_id: &str,
    document: &Value,
    outcome: &RunOutcome,
) -> bool {
    let bytes = match serde_json::to_vec(document) {
        Ok(bytes) => bytes,
        Err(error) => {
            tracing::warn!(
                event = "session.recovery_terminal_encode_failed",
                session_id = %session_id,
                run_id = %run_id,
                error = %error,
                "Terminal document could not be encoded"
            );
            return false;
        }
    };
    
    let digest = Sha256::digest(run_id.as_bytes());
    let mut request_id = String::from("engine-recovery:");
    for byte in digest.iter() {
        request_id.push_str(&format!("{byte:02x}"));
    }
    let mut attempt = 0u8;
    loop {
        let (epoch, revision) = match router.snapshot(session_id.to_owned()).await {
            Ok(snapshot) => (snapshot.epoch, snapshot.revision),
            Err(error) => {
                tracing::warn!(
                    event = "session.recovery_snapshot_failed",
                    session_id = %session_id,
                    run_id = %run_id,
                    error = %error,
                    "Could not read the session fence to settle a run"
                );
                return false;
            }
        };
        match router
            .finish_run_with_document(
                session_id.to_owned(),
                request_id.clone(),
                run_id.to_owned(),
                outcome.status(),
                epoch,
                revision,
                bytes.clone(),
            )
            .await
        {
            Ok(_) => return true,
            Err(error)
                if attempt + 1 < WRITE_ATTEMPTS
                    && matches!(
                        error,
                        RuntimeError::RevisionConflict { .. }
                            | RuntimeError::StorageUnavailable(_)
                            | RuntimeError::Backpressure
                    ) =>
            {
                attempt += 1;
                tracing::warn!(
                    event = "session.recovery_terminal_retry",
                    session_id = %session_id,
                    run_id = %run_id,
                    attempt,
                    error_kind = crate::logging::error_kind(&error),
                    "Abandoned run terminal write lost its fence; retrying"
                );
                tokio::time::sleep(WRITE_BACKOFF * u32::from(attempt)).await;
            }
            Err(error) => {
                tracing::error!(
                    event = "session.recovery_terminal_failed",
                    session_id = %session_id,
                    run_id = %run_id,
                    error_kind = crate::logging::error_kind(&error),
                    "Abandoned run could not be settled"
                );
                return false;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::actor::SessionShardRouter;
    use crate::storage::jsonl::history::{Engine, HistoryOps, MinimalHistory};
    use crate::storage::jsonl::store::JsonlStore;
    use crate::storage::v3::{V3Layout, V3Store};
    use serde_json::{Value, json};
    use tempfile::TempDir;

    
    
    struct Fixture {
        hot: Arc<HotOps>,
        router: Arc<SessionShardRouter>,
        history: Arc<dyn HistoryService>,
        _dir: TempDir,
    }

    fn fixture() -> Fixture {
        let dir = tempfile::tempdir().expect("temp root");
        let layout = V3Layout::new(dir.path().join("v3"));
        let store_root = dir.path().join("v3").join("runtime-sidecar").join("jsonl");
        let jsonl = Arc::new(JsonlStore::open(&store_root).expect("history store"));
        let v3 = Arc::new(V3Store::new(layout.clone(), jsonl.lock().clone()));
        let root = Arc::new(V3RuntimeRoot::open(Arc::clone(&v3)));
        let hot = Arc::new(HotOps::new(root));
        let router =
            Arc::new(SessionShardRouter::with_store(1, 16, Arc::clone(&hot)).expect("router"));
        let history: Arc<dyn HistoryService> =
            Arc::new(HistoryOps::with_engine(jsonl, Engine::V3(Arc::clone(&v3))));
        Fixture {
            hot,
            router,
            history,
            _dir: dir,
        }
    }

    
    
    fn minimal_fixture() -> Fixture {
        let dir = tempfile::tempdir().expect("temp root");
        let layout = V3Layout::new(dir.path().join("v3"));
        let store_root = dir.path().join("v3").join("runtime-sidecar").join("jsonl");
        let jsonl = Arc::new(JsonlStore::open(&store_root).expect("history store"));
        let v3 = Arc::new(V3Store::new(layout.clone(), jsonl.lock().clone()));
        let root = Arc::new(V3RuntimeRoot::open(Arc::clone(&v3)));
        let hot = Arc::new(HotOps::new(root));
        let router =
            Arc::new(SessionShardRouter::with_store(1, 16, Arc::clone(&hot)).expect("router"));
        let history: Arc<dyn HistoryService> = Arc::new(
            MinimalHistory::open(dir.path().join("session-log")).expect("minimal history"),
        );
        Fixture {
            hot,
            router,
            history,
            _dir: dir,
        }
    }

    async fn seed(fixture: &Fixture, session_id: &str) {
        let seed = json!({
            "id": session_id,
            "projectId": "p_recovery",
            "status": "queued",
            "updatedAt": "2026-11-17T00:00:00.000Z",
        });
        fixture
            .router
            .ui_snapshot(
                session_id.to_owned(),
                Some(serde_json::to_vec(&seed).expect("seed json")),
            )
            .await
            .expect("seed session");
    }

    
    fn engine_document(session_id: &str, run_id: &str) -> Value {
        json!({
            "id": run_id,
            "sessionId": session_id,
            "status": "queued",
            "startedAt": "2026-11-17T00:00:00.000Z",
            "metadata": {
                "sessionEngine": "rust",
                "executionLease": {
                    "sessionId": session_id,
                    "runId": run_id,
                    "epoch": "1",
                    "hostId": "host:1"
                }
            }
        })
    }

    
    fn fork_document(session_id: &str, run_id: &str) -> Value {
        json!({
            "id": run_id,
            "sessionId": session_id,
            "status": "queued",
            "startedAt": "2026-11-17T00:00:00.000Z",
            "metadata": {
                "executionLease": {
                    "sessionId": session_id,
                    "runId": run_id,
                    "epoch": "1",
                    "hostId": "host:1"
                }
            }
        })
    }

    async fn admit(fixture: &Fixture, session_id: &str, document: &Value, activate: bool) {
        let run_id = document["id"].as_str().expect("run id").to_owned();
        let bytes = serde_json::to_vec(document).expect("run document");
        let snapshot = fixture
            .router
            .snapshot(session_id.to_owned())
            .await
            .expect("snapshot");
        fixture
            .router
            .admit_run_with_document(
                session_id.to_owned(),
                format!("admit:{run_id}"),
                format!("body:{run_id}"),
                run_id.clone(),
                snapshot.epoch,
                snapshot.revision,
                Vec::new(),
                bytes.clone(),
            )
            .await
            .expect("admit");
        if activate {
            let snapshot = fixture
                .router
                .snapshot(session_id.to_owned())
                .await
                .expect("snapshot after admission");
            fixture
                .router
                .activate_run(
                    session_id.to_owned(),
                    format!("activate:{run_id}"),
                    bytes,
                    snapshot.epoch,
                    snapshot.revision,
                )
                .await
                .expect("activate");
        }
    }

    async fn view(fixture: &Fixture, session_id: &str) -> Value {
        serde_json::from_slice(
            &fixture
                .router
                .ui_snapshot(session_id.to_owned(), None)
                .await
                .expect("ui snapshot"),
        )
        .expect("projection json")
    }

    async fn control_state(fixture: &Fixture, session_id: &str) -> Value {
        let snapshot = fixture
            .router
            .snapshot(session_id.to_owned())
            .await
            .expect("snapshot");
        let receipt = fixture
            .router
            .control_command(
                session_id.to_owned(),
                format!("read:{session_id}"),
                snapshot.epoch,
                snapshot.revision,
                "read".to_owned(),
                b"{}".to_vec(),
            )
            .await
            .expect("control state");
        serde_json::from_slice(&receipt.state_json).expect("control state json")
    }

    async fn run_finished_count(fixture: &Fixture, session_id: &str) -> usize {
        fixture
            .router
            .replay(session_id.to_owned(), 0)
            .await
            .expect("replay")
            .iter()
            .filter(|event| event.kind == "run_finished")
            .count()
    }

    async fn history_runs(fixture: &Fixture, session_id: &str) -> Vec<Value> {
        let bytes = fixture
            .history
            .command_async(
                session_id.to_owned(),
                format!("runs:{session_id}"),
                "list_runs".to_owned(),
                b"{}".to_vec(),
            )
            .await
            .expect("list runs");
        let value: Value = serde_json::from_slice(&bytes).expect("runs json");
        value["items"].as_array().cloned().unwrap_or_default()
    }

    async fn reconcile(fixture: &Fixture) -> usize {
        reconcile_interrupted_runs(&fixture.hot, &fixture.router, Some(&fixture.history)).await
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn an_engine_run_left_running_settles_to_interrupted() {
        let fixture = fixture();
        seed(&fixture, "s_run").await;
        admit(&fixture, "s_run", &engine_document("s_run", "r_run"), true).await;
        assert_eq!(
            view(&fixture, "s_run").await["session"]["status"],
            "running"
        );

        assert_eq!(reconcile(&fixture).await, 1);

        let view = view(&fixture, "s_run").await;
        assert_eq!(view["session"]["status"], "interrupted");
        assert!(view["session"]["activeRunId"].is_null());
        assert_eq!(view["run"]["status"], "interrupted");
        assert_eq!(
            view["run"]["stopReason"],
            Value::String(SESSION_RESTARTED_REASON.to_owned())
        );
        let snapshot = fixture
            .router
            .snapshot("s_run".to_owned())
            .await
            .expect("snapshot");
        assert_eq!(snapshot.active_run_id, None);
        assert_eq!(run_finished_count(&fixture, "s_run").await, 1);
        let state = control_state(&fixture, "s_run").await;
        assert_eq!(state["executionLease"]["closed"], true);

        let runs = history_runs(&fixture, "s_run").await;
        let run = runs
            .iter()
            .find(|run| run["id"] == "r_run")
            .expect("the terminal run entity was published");
        assert_eq!(run["status"], "interrupted");
        assert_eq!(run["stopReason"], SESSION_RESTARTED_REASON);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn an_engine_run_left_queued_settles_too() {
        let fixture = fixture();
        seed(&fixture, "s_queued").await;
        admit(
            &fixture,
            "s_queued",
            &engine_document("s_queued", "r_queued"),
            false,
        )
        .await;
        assert_eq!(view(&fixture, "s_queued").await["run"]["status"], "queued");

        assert_eq!(reconcile(&fixture).await, 1);

        let view = view(&fixture, "s_queued").await;
        assert_eq!(view["session"]["status"], "interrupted");
        assert_eq!(view["run"]["status"], "interrupted");
        assert_eq!(view["run"]["stopReason"], SESSION_RESTARTED_REASON);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_parked_waiting_permission_run_settles() {
        let fixture = fixture();
        seed(&fixture, "s_perm").await;
        admit(
            &fixture,
            "s_perm",
            &engine_document("s_perm", "r_perm"),
            true,
        )
        .await;
        
        let snapshot = fixture
            .router
            .snapshot("s_perm".to_owned())
            .await
            .expect("snapshot");
        fixture
            .router
            .control_command(
                "s_perm".to_owned(),
                "permission:1".to_owned(),
                snapshot.epoch,
                snapshot.revision,
                "permission_request".to_owned(),
                serde_json::to_vec(&json!({
                    "id": "perm-1",
                    "runId": "r_perm",
                    "action": "ask",
                    "reason": "Approve the write",
                    "resumeToken": "r_perm:1:call_write"
                }))
                .expect("permission payload"),
            )
            .await
            .expect("park permission");
        let snapshot = fixture
            .router
            .snapshot("s_perm".to_owned())
            .await
            .expect("snapshot");
        fixture
            .router
            .control_command(
                "s_perm".to_owned(),
                "park:1".to_owned(),
                snapshot.epoch,
                snapshot.revision,
                "run_patch".to_owned(),
                serde_json::to_vec(&json!({
                    "runId": "r_perm",
                    "patch": {"status": "waiting_permission"}
                }))
                .expect("park payload"),
            )
            .await
            .expect("park run");
        let parked = view(&fixture, "s_perm").await;
        assert_eq!(parked["session"]["status"], "waiting_permission");
        assert_eq!(parked["run"]["status"], "waiting_permission");

        assert_eq!(reconcile(&fixture).await, 1);

        let view = view(&fixture, "s_perm").await;
        assert_eq!(view["session"]["status"], "interrupted");
        assert_eq!(view["run"]["status"], "interrupted");
        assert_eq!(view["run"]["stopReason"], SESSION_RESTARTED_REASON);
        assert!(view["session"]["activeRunId"].is_null());
        assert_eq!(run_finished_count(&fixture, "s_perm").await, 1);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_fork_run_with_an_execution_lease_is_untouched() {
        let fixture = fixture();
        seed(&fixture, "s_fork").await;
        admit(&fixture, "s_fork", &fork_document("s_fork", "r_fork"), true).await;

        assert_eq!(reconcile(&fixture).await, 0);

        let view = view(&fixture, "s_fork").await;
        assert_eq!(view["session"]["status"], "running");
        assert_eq!(view["session"]["activeRunId"], "r_fork");
        assert_eq!(view["run"]["status"], "running");
        let snapshot = fixture
            .router
            .snapshot("s_fork".to_owned())
            .await
            .expect("snapshot");
        assert_eq!(snapshot.active_run_id.as_deref(), Some("r_fork"));
        assert_eq!(run_finished_count(&fixture, "s_fork").await, 0);
        assert!(history_runs(&fixture, "s_fork").await.is_empty());
    }

    
    
    
    
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_replayed_row_less_session_is_settled_as_projecting_no_row() {
        let fixture = fixture();
        let root = fixture
            .hot
            .store()
            .as_any()
            .downcast_ref::<V3RuntimeRoot>()
            .expect("v3 runtime root");
        let store = Arc::clone(root.store().store());
        let id = "asset:asset_recovery";
        let mut blobs = Vec::new();
        let frame = crate::storage::v3::compat::aux_frame(
            &crate::storage::jsonl::history::AuxRecord::Set(
                "asset\0one".to_owned(),
                Some(json!(1)),
            ),
            &mut blobs,
        )
        .expect("aux frame");
        store.append(id, &[frame]).expect("append");

        let settled =
            reconcile_interrupted_runs(&fixture.hot, &fixture.router, Some(&fixture.history)).await;
        assert_eq!(settled, 0);
        let meta = crate::storage::v3::row_cache::read(store.layout(), id)
            .expect("meta read")
            .expect("meta");
        assert!(
            meta.projects_no_row(),
            "the replay's verdict must be on disk: {meta:?}"
        );
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_second_reconciliation_finds_nothing() {
        let fixture = fixture();
        seed(&fixture, "s_twice").await;
        admit(
            &fixture,
            "s_twice",
            &engine_document("s_twice", "r_twice"),
            true,
        )
        .await;

        assert_eq!(reconcile(&fixture).await, 1);
        assert_eq!(reconcile(&fixture).await, 0);

        assert_eq!(run_finished_count(&fixture, "s_twice").await, 1);
        let view = view(&fixture, "s_twice").await;
        assert_eq!(view["session"]["status"], "interrupted");
        assert_eq!(view["run"]["status"], "interrupted");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_settled_run_is_read_back_by_scanning_the_minimal_log() {
        let fixture = minimal_fixture();
        seed(&fixture, "s_scan").await;
        admit(
            &fixture,
            "s_scan",
            &engine_document("s_scan", "r_scan"),
            true,
        )
        .await;

        assert_eq!(reconcile(&fixture).await, 1);
        assert_eq!(reconcile(&fixture).await, 0);

        let runs = history_runs(&fixture, "s_scan").await;
        let run = runs
            .iter()
            .find(|run| run["id"] == "r_scan")
            .expect("the terminal run entity is in the log");
        assert_eq!(run["status"], "interrupted");
        assert_eq!(run["stopReason"], SESSION_RESTARTED_REASON);
        assert_eq!(run_finished_count(&fixture, "s_scan").await, 1);
    }

    
    
    
    #[test]
    fn a_log_with_a_seed_row_is_inspected() {
        let dir = tempfile::tempdir().expect("temp root");
        let layout = V3Layout::new(dir.path().join("v3"));
        let store_root = dir.path().join("v3").join("runtime-sidecar").join("jsonl");
        let jsonl = Arc::new(JsonlStore::open(&store_root).expect("history store"));
        let store = Arc::new(V3Store::new(layout.clone(), jsonl.lock().clone()));
        let id = "s_seed_row";
        let log =
            crate::storage::v3::line_log::LineLog::open(layout.log_dir(id).expect("log dir"))
                .expect("open log");
        log.append(&[crate::storage::v3::Frame::new(
            "rec.event",
            json!({"t": "event"}),
        )])
        .expect("append frame");

        let row = serde_json::value::to_raw_value(&json!({"id": id, "status": "running"}))
            .expect("row");
        let mut meta = crate::storage::v3::SessionMeta::new(id);
        meta.row = Some(row);
        meta.row_rev = 0;
        crate::storage::v3::row_cache::write_atomic(&layout, &meta).expect("write seed meta");

        let root = V3RuntimeRoot::open(store);
        assert!(
            needs_inspection(&root, id),
            "a log with frames is inspected even when meta.rev is 0"
        );
    }

    
    
    #[test]
    fn an_empty_log_with_a_seed_row_is_not_inspected() {
        let dir = tempfile::tempdir().expect("temp root");
        let layout = V3Layout::new(dir.path().join("v3"));
        let store_root = dir.path().join("v3").join("runtime-sidecar").join("jsonl");
        let jsonl = Arc::new(JsonlStore::open(&store_root).expect("history store"));
        let store = Arc::new(V3Store::new(layout.clone(), jsonl.lock().clone()));
        let id = "s_empty_seed";
        crate::storage::v3::line_log::LineLog::open(layout.log_dir(id).expect("log dir"))
            .expect("open log");

        let row = serde_json::value::to_raw_value(&json!({"id": id, "status": "queued"}))
            .expect("row");
        let mut meta = crate::storage::v3::SessionMeta::new(id);
        meta.row = Some(row);
        meta.row_rev = 0;
        crate::storage::v3::row_cache::write_atomic(&layout, &meta).expect("write seed meta");

        let root = V3RuntimeRoot::open(store);
        assert!(!needs_inspection(&root, id));
    }
}
