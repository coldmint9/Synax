


use std::collections::{HashSet, VecDeque};
use std::sync::Arc;

use serde_json::Value;
use sha2::{Digest, Sha256};
use tokio::sync::Semaphore;

use super::cache::HistoryCache;
use super::files::{self, FileStore};
use super::json::{array, boolean, convert_value, empty, number, object, text};
use super::metadata::MetadataStore;
use super::sync::history_sync;
use super::wire::{self, HistoryError, history_wire_value, list_entity_page, serialized};
use super::{
    AuxRecord, Body, ChangeEntry, HistoryEntities, HistoryHead,
    HistoryObject, HistoryReceipt, HistorySession, MAX_BLOB_CHUNK_BYTES, MAX_BLOB_CHUNKS,
    MAX_COMMAND_BYTES, MAX_OBJECT_BYTES, PAGE_CURSOR_MAX_ITEMS, PAGE_LIMIT, SessionIndex,
    SessionState, change_collection, decode_hex, encode_hex, history_path, indexed_kind, map_end,
    now_iso, readonly_operation, receipt_identity, receipt_key, required_string, required_u64,
    validate_object_id,
};
use crate::storage::jsonl::layout;
use crate::storage::jsonl::record::Record;
use crate::storage::jsonl::store::JsonlStore;
use crate::storage::runtime_root::RuntimeRoot;
use crate::storage::v3::V3Error;
use crate::storage::v3::failures::{self, Failures};

#[path = "context.rs"]
mod context;
pub(crate) use context::published_checkpoint;
#[path = "fork_copy.rs"]
mod fork_copy;
#[path = "purge.rs"]
mod purge;


const OBJECT_DIGEST: &str = "sha256";


const MAX_ASSET_BYTES: u64 = 100 * 1024 * 1024;




const HISTORY_SESSION_CAPACITY: usize = 16;







const HISTORY_SESSION_CEILING: usize = 64;


const HISTORY_SESSION_IDLE: std::time::Duration = std::time::Duration::from_secs(300);








pub const MEASUREMENT_SLOTS_ENV: &str = "SYNAX_CONTEXT_MEASURE_SLOTS";


const MEASUREMENT_SLOTS_FLOOR: usize = 4;



static MEASUREMENT_SLOTS: std::sync::OnceLock<usize> = std::sync::OnceLock::new();



fn resolve_measurement_slots(cpus: usize, raw: Option<&str>) -> usize {
    let default = (cpus / 2).max(MEASUREMENT_SLOTS_FLOOR);
    raw.and_then(|value| value.trim().parse::<usize>().ok())
        .filter(|value| *value >= 1)
        .unwrap_or(default)
}

fn measurement_slots() -> usize {
    *MEASUREMENT_SLOTS.get_or_init(|| {
        let cpus = std::thread::available_parallelism()
            .map(|value| value.get())
            .unwrap_or(MEASUREMENT_SLOTS_FLOOR);
        resolve_measurement_slots(cpus, std::env::var(MEASUREMENT_SLOTS_ENV).ok().as_deref())
    })
}


#[derive(Clone, Debug)]
pub enum Engine {
    
    V2,
    
    
    
    
    V3(Arc<crate::storage::v3::V3Store>),
}

pub struct HistoryOps {
    store: Arc<JsonlStore>,
    runtime_root: Arc<dyn RuntimeRoot>,
    engine: Engine,
    sessions: Arc<HistoryCache>,
    
    
    
    
    
    open_failures: Arc<Failures>,
    slots: Arc<Semaphore>,
    measurement_slots: Arc<Semaphore>,
}

impl HistoryOps {
    pub(crate) fn clear_cache_for_tests(&self) {
        self.sessions.clear();
        self.open_failures.clear();
    }

    
    #[cfg(test)]
    pub(crate) fn session_for_tests(&self, id: &str) -> Option<Arc<HistorySession>> {
        self.sessions.peek(id)
    }
    pub fn evict_idle(&self) -> usize {
        let capacity = crate::storage::session_cache::working_set_capacity(
            self.sessions.conversations_len(),
            HISTORY_SESSION_CAPACITY,
            HISTORY_SESSION_CEILING,
        );
        self.evict_with_policy(capacity, HISTORY_SESSION_IDLE)
    }

    
    
    pub fn over_capacity(&self) -> bool {
        self.sessions.conversations_len() > HISTORY_SESSION_CEILING
    }
    pub(crate) fn evict_with_policy(&self, capacity: usize, idle: std::time::Duration) -> usize {
        let store = self.store.clone();
        self.sessions.evict(capacity, idle, |session| {
            Arc::strong_count(session) == 1 && store.cached_session_idle(&session.session_id)
        })
    }
    pub fn new(store: Arc<JsonlStore>) -> Self {
        Self::with_engine(store, Engine::V2)
    }

    
    
    
    pub fn new_v3(store: Arc<JsonlStore>, v3: Arc<crate::storage::v3::V3Store>) -> Self {
        Self::with_engine(store, Engine::V3(v3))
    }

    pub fn with_engine(store: Arc<JsonlStore>, engine: Engine) -> Self {
        Self {
            runtime_root: Arc::clone(&store) as Arc<dyn RuntimeRoot>,
            store,
            engine,
            sessions: Arc::new(HistoryCache::default()),
            open_failures: Arc::new(Failures::default()),
            slots: Arc::new(Semaphore::new(32)),
            measurement_slots: Arc::new(Semaphore::new(measurement_slots())),
        }
    }

    
    pub fn with_runtime_root(mut self, root: Arc<dyn RuntimeRoot>) -> Self {
        self.runtime_root = root;
        self
    }

    fn task(&self) -> HistoryTask {
        HistoryTask {
            store: self.store.clone(),
            runtime_root: self.runtime_root.clone(),
            engine: self.engine.clone(),
            sessions: self.sessions.clone(),
            open_failures: self.open_failures.clone(),
        }
    }

    pub(crate) fn compacted_index(
        &self,
        session_id: &str,
    ) -> Result<Option<Arc<SessionIndex>>, HistoryError> {
        let Engine::V3(store) = &self.engine else {
            return Ok(None);
        };
        if !store
            .layout()
            .meta_path(session_id)
            .is_ok_and(|path| path.is_file())
        {
            return Ok(None);
        }
        let session = self.task().session(session_id)?;
        let index = session.published.load_full();
        Ok(index.aux_value(context::CURRENT).is_some().then_some(index))
    }

    
    pub async fn command_async(
        &self,
        session_id: String,
        request_id: String,
        operation: String,
        payload: Vec<u8>,
    ) -> Result<Vec<u8>, HistoryError> {
        
        
        let slots = if operation == "context_measure" {
            &self.measurement_slots
        } else {
            &self.slots
        };
        let permit = slots
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| HistoryError::InvalidCommand("history executor closed".into()))?;
        let task = self.task();
        let span = tracing::Span::current();
        tokio::task::spawn_blocking(move || {
            let _entered = span.enter();
            let _permit = permit;
            task.command(&session_id, &request_id, &operation, &payload)
        })
        .await
        .map_err(|error| HistoryError::InvalidCommand(format!("history task failed: {error}")))?
    }
}








pub(super) fn missing_object(index: &SessionIndex, object_id: &str) -> HistoryError {
    if index.head.object_id.as_deref() == Some(object_id) {
        tracing::warn!(
            event = "storage.history_head_unresolvable",
            object_id,
            revision = index.head.revision,
            "history head is not resolvable in the loaded index"
        );
        return HistoryError::StaleCursor;
    }
    HistoryError::ObjectMissing(object_id.to_owned())
}






const V2_COVERAGE: u64 = 0;






fn v3_failure(error: &HistoryError) -> Option<V3Error> {
    let rendered = match error {
        HistoryError::FileIo(message) | HistoryError::InvalidCommand(message) => message,
        _ => return None,
    };
    let cause = V3Error::from_rendered(rendered);
    cause.failure_kind().map(|_| cause)
}


fn unavailable(error: V3Error) -> HistoryError {
    match error {
        V3Error::Unavailable { kind, detail } => HistoryError::SessionUnavailable { kind, detail },
        other => HistoryError::InvalidCommand(other.to_string()),
    }
}

fn object_value_chunk(session: &HistorySession, value: &Value) -> Result<Vec<u8>, HistoryError> {
    let id = required_string(value, "objectId")?;
    validate_object_id(id)?;
    let index = session.read();
    let entity = index.object(id).ok_or_else(|| missing_object(&index, id))?;
    let cached = session
        .encoded_values
        .lock()
        .iter()
        .find(|(key, _)| key == id)
        .map(|(_, text)| text.clone());
    let text_value = match cached {
        Some(text) => text,
        None => {
            let text = Arc::new(wire::encode_object_value(&entity.value)?);
            let mut cache = session.encoded_values.lock();
            cache.retain(|(key, _)| key != id);
            while cache.len() >= 2 {
                cache.pop_front();
            }
            cache.push_back((id.to_owned(), text.clone()));
            text
        }
    };
    wire::object_chunk(&text_value, value)
}

struct HistoryTask {
    store: Arc<JsonlStore>,
    runtime_root: Arc<dyn RuntimeRoot>,
    engine: Engine,
    sessions: Arc<HistoryCache>,
    open_failures: Arc<Failures>,
}



fn binding_key(session_id: &str, asset_id: &str) -> String {
    format!("{session_id}\0{asset_id}")
}

fn blob_key(blob_id: &str) -> String {
    layout::sha256_hex(blob_id.as_bytes())
}

impl HistoryTask {
    fn root(&self) -> &std::path::Path {
        self.store.root()
    }

    fn session(&self, session_id: &str) -> Result<Arc<HistorySession>, HistoryError> {
        layout::ensure_not_deleted(self.root(), session_id).map_err(convert_io)?;
        let session = self
            .sessions
            .get_or_try_init(session_id, || self.open_cold(session_id))?;
        self.sessions.evict(
            HISTORY_SESSION_CAPACITY,
            std::time::Duration::from_secs(300),
            |cached| {
                Arc::strong_count(cached) == 1 && self.store.cached_session_idle(&cached.session_id)
            },
        );
        Ok(session)
    }

    
    
    
    
    
    
    
    fn open_cold(&self, session_id: &str) -> Result<Arc<HistorySession>, HistoryError> {
        let v3_store = match &self.engine {
            Engine::V2 => None,
            Engine::V3(store) => Some(store),
        };
        let Some(store) = v3_store else {
            
            
            if let Some(parked) =
                self.open_failures
                    .check(session_id, V2_COVERAGE, std::time::Instant::now())
            {
                return Err(HistoryError::InvalidCommand(parked.detail));
            }
            return match HistorySession::open(self.root(), session_id).map(Arc::new) {
                Ok(session) => {
                    self.open_failures.forget(session_id);
                    Ok(session)
                }
                
                Err(HistoryError::SessionDeleted) => Err(HistoryError::SessionDeleted),
                Err(error) => {
                    tracing::warn!(
                        event = "history.open_failed",
                        session_id,
                        retry_after_ms = failures::RETRY_AFTER.as_millis() as u64,
                        "History open failed; reusing the error until its files change"
                    );
                    let message = match &error {
                        HistoryError::InvalidCommand(message) => message.clone(),
                        other => other.to_string(),
                    };
                    self.open_failures.park(
                        session_id,
                        V2_COVERAGE,
                        "corrupt",
                        &message,
                        std::time::Instant::now(),
                    );
                    Err(error)
                }
            };
        };
        
        
        
        if let Err(error) = store.check_available(session_id) {
            return Err(unavailable(error));
        }
        match HistorySession::open_v3(store, session_id).map(Arc::new) {
            Ok(session) => {
                store.forget_failure(session_id);
                Ok(session)
            }
            
            Err(HistoryError::SessionDeleted) => Err(HistoryError::SessionDeleted),
            Err(error) => {
                tracing::warn!(
                    event = "history.open_failed",
                    session_id,
                    retry_after_ms = failures::RETRY_AFTER.as_millis() as u64,
                    "History open failed; reusing the error until its files change"
                );
                if let Some(cause) = v3_failure(&error) {
                    store.park_failure(session_id, &cause);
                    return Err(unavailable(cause));
                }
                Err(error)
            }
        }
    }

    #[allow(clippy::too_many_lines)]
    fn command(
        &self,
        session_id: &str,
        request_id: &str,
        operation: &str,
        payload: &[u8],
    ) -> Result<Vec<u8>, HistoryError> {
        if session_id.is_empty()
            || request_id.is_empty()
            || request_id.len() > 256
            || operation.is_empty()
            || operation.len() > 64
            || payload.len() > MAX_COMMAND_BYTES
        {
            return Err(HistoryError::InvalidCommand(
                "history command exceeds bounds".into(),
            ));
        }
        layout::validate_session_id(session_id).map_err(convert_io)?;
        let value: Value = if payload.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(payload)
                .map_err(|error| HistoryError::InvalidCommand(format!("serialization: {error}")))?
        };
        if operation == "session_purge" {
            return self.purge_session(session_id);
        }
        if operation == "fork_copy" {
            return self.fork_copy(session_id, request_id, &value);
        }
        
        
        
        if operation == "fork_progress" {
            let progress = super::fork_progress::fork_progress(session_id)
                .unwrap_or_else(|| serde_json::json!({"stage": "idle", "percent": 0}));
            return serialized(&progress);
        }
        if operation == "context_measure" {
            let request = serde_json::from_value(
                serde_json::json!({"apiFormat":"openai","model":"context-measure",
                "prompt":value["prompt"],"tools":value["tools"]}),
            )
            .map_err(|_| HistoryError::InvalidCommand("invalid context measurement".into()))?;
            let (measured, per_message) = crate::agent::context::composition_detail(&request)
                .map_err(|_| HistoryError::InvalidCommand("context measurement failed".into()))?;
            let mut body = serde_json::to_value(&measured)
                .map_err(|_| HistoryError::InvalidCommand("context measurement failed".into()))?;
            
            
            if value["perMessage"].as_bool().unwrap_or(false) {
                body["perMessage"] = serde_json::json!(per_message);
            }
            return serialized(&body);
        }
        if matches!(operation, "history_sync" | "head_read" | "message_content") {
            let session = self.session(session_id)?;
            let index = session.read();
            return match operation {
                "history_sync" => serialized(&history_sync(&index, session_id, &value)?),
                "message_content" => {
                    super::sync::message_content(&index, session_id, &value)
                }
                _ => serialized(&index.head),
            };
        }
        if operation == "object_value_chunk" {
            let session = self.session(session_id)?;
            return object_value_chunk(&session, &value);
        }
        let readonly = readonly_operation(operation);
        let key = receipt_key(session_id, request_id);
        
        
        
        let authority_session = if matches!(
            operation,
            "context_begin" | "context_commit" | "context_recover"
        ) {
            Some(self.runtime_root.session(session_id).map_err(convert_io)?)
        } else {
            None
        };
        let authority = authority_session
            .as_ref()
            .map(|session| session.actor.lock());
        let configuration = authority
            .as_ref()
            .filter(|actor| actor.projection.is_some())
            .map(|actor| context::configuration_fingerprint(actor))
            .transpose()?;
        let session = self.session(session_id)?;
        let mut guard = session.lock.lock();
        layout::ensure_not_deleted(self.root(), session_id).map_err(convert_io)?;
        if !readonly {
            if let Some(receipt) = guard.index.receipts.get(&key) {
                if receipt.identity != receipt_identity(session_id, operation, &value)? {
                    return Err(HistoryError::RequestConflict);
                }
                return Ok(receipt.result.clone());
            }
        }
        if let Some(actor) = authority
            .as_ref()
            .filter(|actor| actor.projection.is_some() && operation != "context_recover")
        {
            if !value["executionContext"].is_null() {
                let lease = crate::runtime::execution::ExecutionLease::decode(
                    session_id,
                    &value["executionContext"],
                )
                .map_err(|error| HistoryError::InvalidCommand(error.to_string()))?;
                lease
                    .assert_current(
                        actor.state.active_run_id.as_deref(),
                        actor.control.execution_lease.as_ref(),
                    )
                    .map_err(|error| HistoryError::InvalidCommand(error.to_string()))?;
                if actor.control.runtime_control.is_some() {
                    return Err(HistoryError::InvalidCommand(
                        "COMPACTION_OWNER_STOPPING".into(),
                    ));
                }
            } else {
                let owner = value["ownerId"].as_str().filter(|id| !id.is_empty());
                if owner.is_none()
                    || actor.state.active_run_id.is_some()
                    || !actor
                        .control
                        .runtime_control
                        .as_ref()
                        .is_some_and(|marker| {
                            marker["state"] == "compacting" && marker["ownerId"].as_str() == owner
                        })
                {
                    return Err(HistoryError::InvalidCommand(
                        "COMPACTION_OWNER_SUPERSEDED".into(),
                    ));
                }
            }
        }
        let mut ops = SessionOps {
            task: self,
            session_id,
            state: &mut guard,
            staged: Vec::new(),
            index: None,
        };
        let outcome = (|| -> Result<Vec<u8>, HistoryError> {
            Ok(match operation {
                "reconcile_stream" => serialized(&object(&[("reconciled", number(0))]))?,
                "ack_history_outbox" => {
                    let through = required_u64(&value, "through")?;
                    serialized(&object(&[("ackedThrough", number(through))]))?
                }
                "context_current" => ops.context_current()?,
                "history_updates" => ops.history_updates(&value)?,
                "execution_entities" => ops.execution_entities(&value)?,
                "execution_refs" => ops.execution_refs(&value)?,
                "context_read" => ops.context_read(&value)?,
                "context_permissions" => ops.context_permissions(&value)?,
                "context_recover" => ops.context_recover(authority.as_deref())?,
                "context_messages" => ops.context_messages(&value)?,
                "context_prompt" => ops.context_prompt(&value)?,
                "context_begin" => ops.context_begin(&value, configuration.as_deref())?,
                "context_finish" => ops.context_finish(&value)?,
                "context_commit" => ops.context_commit(&value, configuration.as_deref())?,
                "append_entities" => ops.append_entities(&value)?,
                "subagent_summary" => ops.subagent_summary(&value)?,
                "append_entities_blob" => ops.append_entities_blob(&value)?,
                "put_object" => ops.put_object(&value)?,
                "put_blob_chunk" => ops.put_blob_chunk(&value)?,
                "put_blob_manifest" => ops.put_blob_manifest(&value)?,
                "get_blob_chunk" => ops.get_blob_chunk(&value)?,
                "get_blob_manifest" => ops.get_blob_manifest(&value)?,
                "delete_blob" => ops.delete_blob(&value)?,
                "asset_put" => ops.asset_put(&value)?,
                "asset_get" => ops.asset_get(&value)?,
                "asset_page" => ops.asset_page(&value)?,
                "asset_bind" => ops.asset_bind(&value)?,
                "asset_copy_bindings" => ops.asset_copy_bindings(&value)?,
                "asset_release_bindings" => ops.asset_release_bindings(&value)?,
                "asset_purge_session" => ops.asset_purge_session(&value)?,
                "asset_unbind" => ops.asset_unbind(&value)?,
                "asset_has_binding" => ops.asset_has_binding(&value)?,
                "asset_list_bindings" => ops.asset_list_bindings(&value)?,
                "asset_delete" => ops.asset_delete(&value)?,
                "metadata_get" => ops.metadata()?.get(&value)?,
                "metadata_page" => ops.metadata()?.page(&value)?,
                "metadata_commit" => {
                    let (result, scope, revision) = ops.metadata()?.commit(&value)?;
                    if let Some(scope) = scope {
                        let scope_key = format!("metadata\0scope\0{scope}");
                        if ops.index().aux_value(&scope_key).is_none() {
                            ops.set_aux(scope_key, Some(boolean(true)));
                        }
                        ops.work().set_metadata_scope(scope);
                    }
                    if let Some(revision) = revision {
                        ops.set_aux("metadata\0generation".into(), Some(number(revision)));
                        ops.work().set_metadata_generation(revision);
                    }
                    result
                }
                "get_object" => {
                    let object_id = required_string(&value, "objectId")?;
                    serialized(&*ops.read_object(object_id)?)?
                }
                "fork_status" => {
                    if ops.state.failed {
                        return Err(HistoryError::FileIo(
                            "Fork publication durability is not confirmed; retry the copy request."
                                .into(),
                        ));
                    }
                    let request = required_string(&value, "requestId")?;
                    let receipt = ops.index().receipts.get(&receipt_key(session_id, request));
                    let result: Option<Value> = receipt
                        .map(|r| {
                            serde_json::from_slice(&r.result).map_err(|_| {
                                HistoryError::InvalidCommand("invalid fork receipt".into())
                            })
                        })
                        .transpose()?;
                    serialized(&serde_json::json!({"result":result}))?
                }
                "head_switch" | "checkpoint" | "rollback" => ops.head_switch(&value, operation)?,
                "truncate_message" => ops.truncate_message(request_id, &value)?,
                "truncate_history" => ops.truncate_history(request_id, &value)?,
                "list_checkpoints" => ops.list_checkpoints(&value)?,
                "lookup_checkpoints" => ops.lookup_checkpoints(&value)?,
                "fork" => ops.fork(&value)?,
                "pin" => ops.pin(&value)?,
                "unpin" => ops.unpin(&value)?,
                "page" => ops.page(&value)?,
                "list_runs" => ops.list_indexed("run", &value)?,
                "list_messages" => ops.list_indexed("message", &value)?,
                "list_steps" => ops.list_indexed("step", &value)?,
                "list_parts" => ops.list_indexed("part", &value)?,
                "list_tool_calls" => ops.list_indexed("tool", &value)?,
                "list_events" => ops.list_indexed("event", &value)?,
                "list_artifacts" => ops.list_indexed("artifact", &value)?,
                "list_plans" => ops.list_indexed("plan", &value)?,
                "list_work" => ops.list_indexed("work", &value)?,
                "work_delta" => ops.work_delta(&value)?,
                "list_contexts" => ops.list_indexed("context", &value)?,
                "list_aux_usage" => ops.list_indexed("aux", &value)?,
                "list_thinking" => ops.list_indexed("thinking", &value)?,
                "list_compactions" => ops.list_indexed("compaction", &value)?,
                "list_terminals" => ops.list_indexed("terminal", &value)?,
                "list_permissions" => ops.list_indexed("permission", &value)?,
                "list_interactions" => ops.list_indexed("interaction", &value)?,
                "list_file_changes" => ops.list_indexed("file_change", &value)?,
                "file_begin" | "file_finish" | "file_abandon" | "file_import" | "file_cursor"
                | "file_checkpoint" | "file_pending" | "file_preview" | "restore_checkpoint"
                | "file_recover" | "file_restore_ack" => {
                    ops.file_command(request_id, operation, &value)?
                }
                "verify" => ops.verify()?,
                "rebuild_index" => ops.rebuild_index()?,
                "gc" => ops.gc(&value)?,
                _ => {
                    return Err(HistoryError::InvalidCommand(format!(
                        "unknown history operation: {operation}"
                    )));
                }
            })
        })();
        let result = match outcome {
            Ok(result) => result,
            Err(error) => {
                if operation == "context_commit" {
                    
                    
                    ops.staged.clear();
                    ops.index = None;
                    if let Some(run_id) = value["checkpoint"]["compactionRunId"].as_str() {
                        if let Err(finish_error) = ops.fail_compaction(run_id, &error.to_string()) {
                            ops.staged.clear();
                            ops.index = None;
                            tracing::warn!(event = "context.terminal_failed", error = %finish_error);
                        }
                    }
                }
                if matches!(
                    operation,
                    "context_current" | "context_recover" | "context_commit"
                ) && !ops.staged.is_empty()
                {
                    ops.commit()?;
                }
                return Err(error);
            }
        };
        if readonly && ops.staged.is_empty() {
            return Ok(result);
        }
        let receipt = HistoryReceipt {
            key,
            identity: receipt_identity(session_id, operation, &value)?,
            result: result.clone(),
        };
        if !readonly {
            ops.staged.push(Record::HistoryReceipt(receipt));
        }
        if let Err(error) = ops.commit() {
            if operation == "context_commit" {
                ops.staged.clear();
                ops.index = None;
                if let Some(run_id) = value["checkpoint"]["compactionRunId"].as_str() {
                    if let Err(finish_error) = ops
                        .fail_compaction(run_id, &error.to_string())
                        .and_then(|_| ops.commit())
                    {
                        tracing::warn!(event = "context.terminal_failed", error = %finish_error);
                    }
                }
            }
            return Err(error);
        }
        session.published.store(Arc::new(guard.index.clone()));
        drop(guard);
        drop(authority);
        if let Err(error) = super::checkpoint::save_session(&session) {
            tracing::warn!(event = "storage.history_checkpoint_failed", error = %error,
                "History query index remains available; checkpoint will be retried");
        }
        Ok(result)
    }
}

struct SessionOps<'a> {
    task: &'a HistoryTask,
    session_id: &'a str,
    state: &'a mut SessionState,
    
    
    staged: Vec<Record>,
    index: Option<SessionIndex>,
}

impl SessionOps<'_> {
    fn root(&self) -> &std::path::Path {
        self.task.root()
    }

    fn history_dir(&self) -> Result<std::path::PathBuf, HistoryError> {
        history_path(self.root(), self.session_id)
    }

    fn index(&self) -> &SessionIndex {
        self.index.as_ref().unwrap_or(&self.state.index)
    }

    fn work(&mut self) -> &mut SessionIndex {
        if self.index.is_none() {
            self.index = Some(SessionIndex::clone_index(&self.state.index));
        }
        self.index.as_mut().expect("index initialized")
    }

    fn read_object(&self, object_id: &str) -> Result<Arc<HistoryObject>, HistoryError> {
        self.index()
            .object(object_id)
            .ok_or_else(|| missing_object(self.index(), object_id))
    }

    
    fn stage_object(&mut self, object: HistoryObject) -> Arc<HistoryObject> {
        let object = Arc::new(object);
        self.staged.push(Record::HistoryObject((*object).clone()));
        self.work()
            .objects
            .insert(object.object_id.clone(), object.clone());
        object
    }

    
    
    
    
    fn put_object_value(
        &mut self,
        value: &Value,
    ) -> Result<(Arc<HistoryObject>, usize, bool), HistoryError> {
        let kind = required_string(value, "kind")?;
        let object_value = value
            .get("value")
            .cloned()
            .ok_or_else(|| HistoryError::InvalidCommand("object value is required".into()))?;
        self.guard_context_write(kind, &object_value)?;
        let refs = value
            .get("refs")
            .cloned()
            .unwrap_or_else(|| array(Vec::new()));
        let refs: Vec<String> = serde_json::from_value(refs)
            .map_err(|_| HistoryError::InvalidCommand("object refs must be strings".into()))?;
        let identity = serialized(&(kind, &object_value, &refs))?;
        if identity.len() > MAX_OBJECT_BYTES {
            return Err(HistoryError::InvalidCommand(
                "history object exceeds bounds".into(),
            ));
        }
        
        
        for object_id in &refs {
            if !self.index().has(object_id) {
                return Err(HistoryError::ObjectMissing(object_id.clone()));
            }
        }
        let object_id = format!("{OBJECT_DIGEST}:{:x}", Sha256::digest(&identity));
        let object = HistoryObject {
            object_id,
            kind: kind.to_owned(),
            value: object_value,
            refs,
        };
        let bytes = serialized(&object)?.len();
        if self.index().has(&object.object_id)
            || self.work().objects.contains_key(&object.object_id)
        {
            return Ok((Arc::new(object), bytes, true));
        }
        Ok((self.stage_object(object), bytes, false))
    }

    fn put_object(&mut self, value: &Value) -> Result<Vec<u8>, HistoryError> {
        let (entity, bytes, _) = self.put_object_value(value)?;
        serialized(&object(&[
            ("objectId", text(&entity.object_id)),
            ("bytes", number(bytes as u64)),
        ]))
    }

    

    fn blob_path(&self, blob_id: &str) -> Result<std::path::PathBuf, HistoryError> {
        Ok(self.history_dir()?.join("blobs").join(blob_key(blob_id)))
    }

    fn put_blob_chunk(&mut self, value: &Value) -> Result<Vec<u8>, HistoryError> {
        let blob_id = required_string(value, "blobId")?;
        let index = required_u64(value, "index")?;
        let total = required_u64(value, "total")?;
        let bytes_hex = value
            .get("bytesHex")
            .and_then(|item| item.as_str())
            .unwrap_or_default();
        if total == 0 || total > MAX_BLOB_CHUNKS || index >= total {
            return Err(HistoryError::InvalidCommand(
                "invalid blob chunk bounds".into(),
            ));
        }
        let bytes = decode_hex(bytes_hex)?;
        if bytes.len() > MAX_BLOB_CHUNK_BYTES {
            return Err(HistoryError::InvalidCommand(
                "blob chunk exceeds bounds".into(),
            ));
        }
        let path = self.blob_path(blob_id)?.join(format!("{index:08}.chunk"));
        write_once(&path, &bytes)?;
        self.work().blobs.insert(blob_id.to_owned());
        serialized(&object(&[
            ("blobId", text(blob_id)),
            ("index", number(index)),
            ("total", number(total)),
            ("bytes", number(bytes.len() as u64)),
        ]))
    }

    fn blob_chunk(&self, blob_id: &str, index: u64) -> Result<Option<Vec<u8>>, HistoryError> {
        read_optional(&self.blob_path(blob_id)?.join(format!("{index:08}.chunk")))
    }

    fn blob_manifest(&self, blob_id: &str) -> Result<Option<Value>, HistoryError> {
        let path = self.blob_path(blob_id)?.join("manifest.json");
        Ok(read_optional(&path)?.and_then(|bytes| serde_json::from_slice(&bytes).ok()))
    }

    fn put_blob_manifest(&mut self, value: &Value) -> Result<Vec<u8>, HistoryError> {
        let blob_id = required_string(value, "blobId")?;
        let total = required_u64(value, "total")?;
        let size = required_u64(value, "size")?;
        if total == 0 || total > MAX_BLOB_CHUNKS {
            return Err(HistoryError::InvalidCommand(
                "invalid blob manifest bounds".into(),
            ));
        }
        let mut digest = Sha256::new();
        let mut actual_size = 0u64;
        for index in 0..total {
            let bytes = self.blob_chunk(blob_id, index)?.ok_or_else(|| {
                HistoryError::InvalidCommand(format!("missing blob chunk {index}"))
            })?;
            actual_size = actual_size.saturating_add(bytes.len() as u64);
            digest.update(&bytes);
        }
        if actual_size != size {
            return Err(HistoryError::InvalidCommand(
                "blob manifest size does not match chunks".into(),
            ));
        }
        let actual_sha256 = format!("{:x}", digest.finalize());
        if let Some(expected) = value.get("sha256").and_then(|item| item.as_str()) {
            if expected != actual_sha256 {
                return Err(HistoryError::InvalidCommand(
                    "blob manifest digest does not match chunks".into(),
                ));
            }
        }
        let manifest = object(&[
            ("blobId", text(blob_id)),
            ("total", number(total)),
            ("size", number(size)),
            ("sha256", text(&actual_sha256)),
        ]);
        write_replace(
            &self.blob_path(blob_id)?.join("manifest.json"),
            &serialized(&manifest)?,
        )?;
        self.work().blobs.insert(blob_id.to_owned());
        serialized(&manifest)
    }

    fn get_blob_chunk(&mut self, value: &Value) -> Result<Vec<u8>, HistoryError> {
        let blob_id = required_string(value, "blobId")?;
        let index = required_u64(value, "index")?;
        let bytes = self
            .blob_chunk(blob_id, index)?
            .ok_or_else(|| HistoryError::ObjectMissing(format!("blob chunk {blob_id}/{index}")))?;
        let total = self
            .blob_manifest(blob_id)?
            .and_then(|manifest| manifest["total"].as_u64());
        serialized(&object(&[
            ("blobId", text(blob_id)),
            ("index", number(index)),
            ("total", total.map(number).unwrap_or(Value::Null)),
            ("bytesHex", text(&encode_hex(&bytes))),
        ]))
    }

    fn get_blob_manifest(&mut self, value: &Value) -> Result<Vec<u8>, HistoryError> {
        let blob_id = required_string(value, "blobId")?;
        let manifest = self
            .blob_manifest(blob_id)?
            .ok_or_else(|| HistoryError::ObjectMissing(format!("blob manifest {blob_id}")))?;
        serialized(&manifest)
    }

    fn delete_blob(&mut self, value: &Value) -> Result<Vec<u8>, HistoryError> {
        let blob_id = required_string(value, "blobId")?;
        let dir = self.blob_path(blob_id)?;
        let mut deleted = 0u64;
        match std::fs::read_dir(&dir) {
            Ok(entries) => {
                for entry in entries {
                    let entry = entry.map_err(file_io)?;
                    std::fs::remove_file(entry.path()).map_err(file_io)?;
                    deleted += 1;
                }
                std::fs::remove_dir(&dir).map_err(file_io)?;
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(file_io(error)),
        }
        self.work().blobs.remove(blob_id);
        serialized(&object(&[
            ("blobId", text(blob_id)),
            ("deleted", number(deleted)),
        ]))
    }

    

    fn set_aux(&mut self, key: String, value: Option<Value>) {
        self.staged.push(Record::HistoryAux(AuxRecord::Set(
            key.clone(),
            value.clone(),
        )));
        self.work().aux.insert(key, value);
    }

    fn asset_put(&mut self, value: &Value) -> Result<Vec<u8>, HistoryError> {
        let asset = value
            .get("asset")
            .cloned()
            .ok_or_else(|| HistoryError::InvalidCommand("asset is required".into()))?;
        let id = required_string(&asset, "id")?;
        let project_id = required_string(&asset, "projectId")?;
        let filename = required_string(&asset, "filename")?;
        let media_type = required_string(&asset, "mediaType")?;
        let size = asset
            .get("size")
            .and_then(|item| item.as_u64())
            .ok_or_else(|| HistoryError::InvalidCommand("asset size is required".into()))?;
        let sha256 = required_string(&asset, "sha256")?;
        let created_at = required_string(&asset, "createdAt")?.to_owned();
        if id.len() > 128
            || project_id.len() > 256
            || filename.len() > 512
            || media_type.len() > 256
            || sha256.len() != 64
            || size > MAX_ASSET_BYTES
        {
            return Err(HistoryError::InvalidCommand(
                "asset metadata exceeds bounds".into(),
            ));
        }
        let key = format!("asset\0{id}");
        if let Some(previous) = self.index().aux_value(&key) {
            if previous != &asset {
                return Err(HistoryError::RequestConflict);
            }
        } else {
            self.set_aux(key, Some(asset.clone()));
        }
        serialized(&object(&[
            ("asset", asset),
            ("createdAt", text(&created_at)),
        ]))
    }

    fn asset_get(&mut self, value: &Value) -> Result<Vec<u8>, HistoryError> {
        let id = required_string(value, "assetId")?;
        let asset = self
            .index()
            .aux_value(&format!("asset\0{id}"))
            .cloned()
            .ok_or_else(|| HistoryError::ObjectMissing(format!("asset {id}")))?;
        serialized(&asset)
    }

    fn asset_page(&mut self, value: &Value) -> Result<Vec<u8>, HistoryError> {
        let after = value["after"].as_str().unwrap_or("");
        let unbound_before = value["unboundBefore"].as_str();
        let retained: HashSet<&str> = unbound_before.map_or_else(HashSet::new, |_| {
            self.index().aux_entries("binding\0")
                .filter_map(|(key, _)| key.rsplit_once('\0').map(|(_, id)| id))
                .collect()
        });
        let mut items = Vec::new();
        for (key, asset) in self.index().aux_entries("asset\0") {
            let id = key.trim_start_matches("asset\0");
            if id <= after || unbound_before.is_some_and(|cutoff| {
                retained.contains(id) || asset["createdAt"].as_str().is_some_and(|at| at >= cutoff)
            }) {
                continue;
            }
            items.push(asset.clone());
            if items.len() == 64 {
                return serialized(&object(&[("items", array(items)), ("next", text(id))]));
            }
        }
        serialized(&object(&[("items", array(items)), ("next", Value::Null)]))
    }

    fn asset_bind(&mut self, value: &Value) -> Result<Vec<u8>, HistoryError> {
        let asset_id = required_string(value, "assetId")?;
        let session_id = required_string(value, "sessionId")?;
        layout::ensure_not_deleted(self.root(), session_id).map_err(convert_io)?;
        if self
            .index()
            .aux_value(&format!("asset\0{asset_id}"))
            .is_none()
        {
            return Err(HistoryError::ObjectMissing(format!("asset {asset_id}")));
        }
        self.set_aux(
            format!("binding\0{}", binding_key(session_id, asset_id)),
            Some(boolean(true)),
        );
        serialized(&object(&[
            ("assetId", text(asset_id)),
            ("sessionId", text(session_id)),
            ("bound", boolean(true)),
        ]))
    }

    fn asset_unbind(&mut self, value: &Value) -> Result<Vec<u8>, HistoryError> {
        let asset_id = required_string(value, "assetId")?;
        let session_id = required_string(value, "sessionId")?;
        self.set_aux(
            format!("binding\0{}", binding_key(session_id, asset_id)),
            None,
        );
        serialized(&object(&[
            ("assetId", text(asset_id)),
            ("sessionId", text(session_id)),
            ("bound", boolean(false)),
        ]))
    }

    fn asset_copy_bindings(&mut self, value: &Value) -> Result<Vec<u8>, HistoryError> {
        let source = required_string(value, "sourceSessionId")?;
        let target = required_string(value, "targetSessionId")?;
        layout::validate_session_id(source).map_err(convert_io)?;
        layout::validate_session_id(target).map_err(convert_io)?;
        layout::ensure_not_deleted(self.root(), source).map_err(convert_io)?;
        layout::ensure_not_deleted(self.root(), target).map_err(convert_io)?;
        if source == target {
            return Err(HistoryError::InvalidCommand(
                "fork asset owner must differ".into(),
            ));
        }
        let prefix = format!("binding\0{source}\0");
        let snapshot = self.index().aux.clone();
        let mut count = 0;
        for (key, bound) in snapshot.range(prefix.clone()..map_end(&prefix)) {
            if bound.as_ref().is_none_or(|v| v != true) {
                continue;
            }
            let asset = key.trim_start_matches(&prefix);
            self.set_aux(format!("binding\0{target}\0{asset}"), Some(boolean(true)));
            count += 1;
        }
        serialized(&serde_json::json!({"copied":count}))
    }

    fn asset_release_bindings(&mut self, value: &Value) -> Result<Vec<u8>, HistoryError> {
        let session = required_string(value, "sessionId")?;
        layout::validate_session_id(session).map_err(convert_io)?;
        let prefix = format!("binding\0{session}\0");
        let snapshot = self.index().aux.clone();
        let mut count = 0;
        for (key, bound) in snapshot.range(prefix.clone()..map_end(&prefix)) {
            if bound.is_some() {
                self.set_aux(key.clone(), None);
                count += 1;
            }
        }
        serialized(&serde_json::json!({"released":count}))
    }

    fn asset_purge_session(&mut self, value: &Value) -> Result<Vec<u8>, HistoryError> {
        let session = required_string(value, "sessionId")?;
        layout::validate_session_id(session).map_err(convert_io)?;
        if !layout::deletion_marker(self.root(), session).try_exists()? {
            return Err(HistoryError::InvalidCommand(
                "Session must be deleted before its assets".into(),
            ));
        }
        let prefix = format!("binding\0{session}\0");
        let snapshot = self.index().aux.clone();
        let mut deleted = Vec::new();
        for (key, bound) in snapshot.range(prefix.clone()..map_end(&prefix)) {
            if bound.as_ref().is_none_or(|v| v != true) {
                continue;
            }
            let asset = key.trim_start_matches(&prefix);
            let suffix = format!("\0{asset}");
            let shared = self
                .index()
                .aux_entries("binding\0")
                .any(|(other, _)| other != key && other.ends_with(&suffix));
            if !shared {
                
                
                
                self.task.purge_session(&format!("asset:{asset}"))?;
                self.set_aux(format!("asset\0{asset}"), None);
                deleted.push(asset.to_owned());
            }
            self.set_aux(key.clone(), None);
        }
        serialized(&serde_json::json!({"deletedAssetIds":deleted}))
    }

    fn asset_has_binding(&mut self, value: &Value) -> Result<Vec<u8>, HistoryError> {
        let asset_id = required_string(value, "assetId")?;
        let session_id = required_string(value, "sessionId")?;
        let bound = self
            .index()
            .aux_value(&format!("binding\0{}", binding_key(session_id, asset_id)))
            .is_some();
        serialized(&object(&[
            ("assetId", text(asset_id)),
            ("sessionId", text(session_id)),
            ("bound", boolean(bound)),
        ]))
    }

    fn asset_list_bindings(&mut self, value: &Value) -> Result<Vec<u8>, HistoryError> {
        let session_id = required_string(value, "sessionId")?;
        let prefix = format!("binding\0{session_id}\0");
        let mut assets = Vec::new();
        let mut seen = HashSet::new();
        for (key, _) in self.index().aux_entries(&prefix) {
            let asset_id = key.trim_start_matches(&prefix);
            if asset_id.is_empty() || !seen.insert(asset_id.to_owned()) {
                continue;
            }
            if let Some(asset) = self.index().aux_value(&format!("asset\0{asset_id}")) {
                assets.push(asset.clone());
            }
        }
        serialized(&object(&[("items", array(assets))]))
    }

    fn asset_delete(&mut self, value: &Value) -> Result<Vec<u8>, HistoryError> {
        let asset_id = required_string(value, "assetId")?;
        let asset_key = format!("asset\0{asset_id}");
        if self.index().aux_value(&asset_key).is_none() {
            return Err(HistoryError::ObjectMissing(format!("asset {asset_id}")));
        }
        let suffix = format!("\0{asset_id}");
        for (key, _) in self.index().aux_entries("binding\0") {
            if key.ends_with(&suffix) {
                return Err(HistoryError::InvalidCommand(
                    "asset is retained by a session".into(),
                ));
            }
        }
        self.set_aux(asset_key, None);
        serialized(&object(&[
            ("assetId", text(asset_id)),
            ("deleted", boolean(true)),
        ]))
    }

    

    
    
    fn truncate_message(
        &mut self,
        request_id: &str,
        value: &Value,
    ) -> Result<Vec<u8>, HistoryError> {
        self.truncate_at_message(request_id, value, false)
    }

    
    
    fn truncate_history(
        &mut self,
        request_id: &str,
        value: &Value,
    ) -> Result<Vec<u8>, HistoryError> {
        self.truncate_at_message(request_id, value, true)
    }

    fn truncate_at_message(
        &mut self,
        request_id: &str,
        value: &Value,
        inclusive: bool,
    ) -> Result<Vec<u8>, HistoryError> {
        let expected = required_u64(value, "expectedRevision")?;
        let actual = self.index().head.revision;
        if expected != actual {
            return Err(HistoryError::RevisionConflict { expected, actual });
        }
        let message_id = required_string(value, "messageId")?;
        if self.context_sealed("message", message_id) {
            return Err(HistoryError::ReadOnlyHistory);
        }
        let messages: Vec<_> = self
            .index()
            .entity_keys("message")
            .map(|(_, item)| item.clone())
            .collect();
        let selected = messages
            .iter()
            .position(|item| item.value["id"] == message_id)
            .ok_or_else(|| HistoryError::ObjectMissing(format!("message {message_id}")))?;
        if inclusive && selected + 1 == messages.len() {
            return Err(HistoryError::InvalidCommand(
                "cannot truncate at the latest message".into(),
            ));
        }
        let boundary = selected + usize::from(inclusive);
        let target = &messages[boundary].value;
        if !inclusive && target["role"] != "user" {
            return Err(HistoryError::InvalidCommand(
                "only user messages can be edited".into(),
            ));
        }
        let keep_messages: HashSet<_> = messages[..boundary]
            .iter()
            .filter_map(|item| item.value["id"].as_str())
            .collect();
        let keep_runs: HashSet<_> = messages[..boundary]
            .iter()
            .filter_map(|item| item.value["runId"].as_str())
            .collect();
        let keep_steps: HashSet<_> = messages[..boundary]
            .iter()
            .filter_map(|item| item.value["stepId"].as_str())
            .collect();
        let removed_steps: HashSet<_> = messages[boundary..]
            .iter()
            .filter_map(|item| item.value["stepId"].as_str())
            .filter(|id| !keep_steps.contains(id))
            .collect();
        
        
        if inclusive
            && messages[boundary..].iter().any(|item| {
                item.value["id"]
                    .as_str()
                    .is_some_and(|id| self.context_sealed("message", id))
            })
        {
            return Err(HistoryError::ReadOnlyHistory);
        }
        let selected_revision = self
            .index()
            .first_revision
            .get(&super::identity_key("message", self.session_id, message_id))
            .copied()
            .unwrap_or(0);
        let timestamp = |item: &Value| -> String {
            ["createdAt", "startedAt", "timestamp"]
                .iter()
                .find_map(|key| item[*key].as_str())
                .unwrap_or("")
                .to_owned()
        };
        let cutoff = timestamp(target);
        let mut retained = Vec::new();
        for item in self.index().order.values() {
            let Some(kind) = indexed_kind(&item.kind, &item.value) else {
                continue;
            };
            let id = item.value["id"].as_str().unwrap_or("");
            let owner = item.value["sessionId"].as_str().unwrap_or(self.session_id);
            let identity = super::identity_key(kind, owner, id);
            if self
                .index()
                .identity
                .get(&identity)
                .and_then(|key| self.index().order.get(key))
                .is_none_or(|current| current.object_id != item.object_id)
            {
                continue;
            }
            let run = if kind == "run" {
                Some(id)
            } else {
                item.value["runId"]
                    .as_str()
                    .or_else(|| item.value["payload"]["runId"].as_str())
            };
            let keep = if inclusive {
                let step = if kind == "step" {
                    Some(id)
                } else {
                    item.value["stepId"].as_str()
                };
                let message = item.value["messageId"].as_str();
                match kind {
                    "message" => keep_messages.contains(id),
                    _ if self.context_sealed(kind, id) => true,
                    "compaction" => self
                        .index()
                        .aux_value("context\0current")
                        .is_some_and(|current| current["objectId"] == item.object_id),
                    "context" => false,
                    _ if message.is_some_and(|id| !keep_messages.contains(id)) => false,
                    _ if step.is_some_and(|id| removed_steps.contains(id)) => false,
                    _ if run.is_some_and(|id| !keep_runs.contains(id)) => false,
                    "run" => keep_runs.contains(id),
                    _ if self
                        .index()
                        .first_revision
                        .get(&identity)
                        .is_some_and(|revision| *revision > selected_revision) =>
                    {
                        false
                    }
                    _ if message.is_some_and(|id| keep_messages.contains(id)) => true,
                    _ if step.is_some_and(|id| keep_steps.contains(id)) => true,
                    _ => self
                        .index()
                        .first_revision
                        .get(&identity)
                        .is_some_and(|revision| {
                            *revision < selected_revision
                                || (*revision == selected_revision
                                    && !cutoff.is_empty()
                                    && !timestamp(&item.value).is_empty()
                                    && timestamp(&item.value) < cutoff)
                        }),
                }
            } else {
                match kind {
                    "message" => keep_messages.contains(id),
                    
                    "file_change" => true,
                    
                    
                    "compaction" => self
                        .index()
                        .aux_value("context\0current")
                        .is_some_and(|current| current["objectId"] == item.object_id),
                    "context" => false,
                    _ if run.is_some_and(|run| !keep_runs.contains(run)) => false,
                    "run" => true,
                    _ if run.is_some() && run != target["runId"].as_str() => true,
                    _ => {
                        !cutoff.is_empty()
                            && !timestamp(&item.value).is_empty()
                            && timestamp(&item.value) < cutoff
                    }
                }
            };
            if keep {
                retained.push(item.clone());
            }
        }
        let mut refs = Vec::with_capacity(retained.len());
        for item in retained {
            if self
                .index()
                .aux_value("context\0current")
                .is_some_and(|current| current["objectId"] == item.object_id)
            {
                
                
                refs.push(item.object_id.clone());
                continue;
            }
            
            let (saved, _, _) = self.put_object_value(&object(&[
                ("kind", text(&item.kind)),
                ("value", item.value.clone()),
            ]))?;
            refs.push(saved.object_id.clone());
        }
        while refs.len() > PAGE_LIMIT {
            let mut next = Vec::new();
            for chunk in refs.chunks(PAGE_LIMIT) {
                let (root, _, _) = self.put_object_value(&serde_json::json!({
                    "kind":"runtime.session.root", "value":{}, "refs":chunk,
                }))?;
                next.push(root.object_id.clone());
            }
            refs = next;
        }
        let (root, _, _) = self.put_object_value(&serde_json::json!({
            "kind":"runtime.session.root", "value":{"sessionId":self.session_id}, "refs":refs,
        }))?;
        
        
        let removed_pins: Vec<_> = self
            .index()
            .aux_entries("pin\0")
            .filter(|(_, pin)| {
                pin["metadata"]["messageId"]
                    .as_str()
                    .is_some_and(|id| !keep_messages.contains(id))
            })
            .map(|(key, _)| key.clone())
            .collect();
        for key in removed_pins {
            self.set_aux(key, None);
        }
        let result = self.file_command(
            request_id,
            "restore_transcript",
            &serde_json::json!({
                "objectId":root.object_id, "expectedRevision":expected,
                "metadata":value["metadata"],
            }),
        )?;
        if inclusive {
            
            
            
            self.staged.push(Record::HistoryAux(AuxRecord::TruncateHead(
                self.index().head.clone(),
            )));
        }
        Ok(result)
    }

    fn head_switch(&mut self, value: &Value, operation: &str) -> Result<Vec<u8>, HistoryError> {
        let object_id = required_string(value, "objectId")?.to_owned();
        self.read_object(&object_id)?;
        let expected = value.get("expectedRevision").and_then(|item| item.as_u64());
        if operation == "checkpoint" {
            if let Some(expected) = expected {
                let actual = self.index().head.revision;
                if expected != actual {
                    return Err(HistoryError::RevisionConflict { expected, actual });
                }
            }
            let pin_id = value
                .get("pinId")
                .and_then(|item| item.as_str())
                .unwrap_or(&object_id)
                .to_owned();
            let metadata = value.get("metadata").cloned().unwrap_or_else(empty);
            self.set_aux(
                format!("pin\0{pin_id}"),
                Some(object(&[
                    ("objectId", text(&object_id)),
                    ("metadata", metadata.clone()),
                ])),
            );
            self.bump_index_generation();
            return serialized(&object(&[
                ("pinId", text(&pin_id)),
                ("objectId", text(&object_id)),
                ("metadata", metadata),
            ]));
        }
        let head = self.switch_head(&object_id, expected)?;
        serialized(&head)
    }

    
    
    fn switch_head(
        &mut self,
        object_id: &str,
        expected: Option<u64>,
    ) -> Result<HistoryHead, HistoryError> {
        self.guard_context_head(object_id)?;
        self.read_object(object_id)?;
        let mut head = self.index().head.clone();
        if let Some(expected) = expected {
            if expected != head.revision {
                return Err(HistoryError::RevisionConflict {
                    expected,
                    actual: head.revision,
                });
            }
        }
        head.session_id = self.session_id.to_owned();
        head.object_id = Some(object_id.to_owned());
        head.revision = head
            .revision
            .checked_add(1)
            .ok_or_else(|| HistoryError::InvalidCommand("history revision overflow".into()))?;
        head.updated_at = now_iso();
        self.bump_index_generation();
        let objects = self.index().objects_view();
        let mut lookup = |id: &str| objects.get(id);
        self.work().head = head.clone();
        self.work().rebuild(object_id, &mut lookup)?;
        self.staged
            .push(Record::HistoryAux(AuxRecord::Head(head.clone())));
        Ok(head)
    }

    
    
    fn bump_index_generation(&mut self) -> u64 {
        let generation = self.index().index_generation.saturating_add(1);
        self.staged
            .push(Record::HistoryAux(AuxRecord::IndexGeneration(generation)));
        self.work().set_index_generation(generation);
        generation
    }

    fn checkpoint_item(&self, id: &str, pin: &Value) -> Value {
        let sealed = pin["metadata"]["messageId"]
            .as_str()
            .is_some_and(|id| self.context_sealed("message", id));
        wire::checkpoint_item(id, pin, sealed)
    }

    fn list_checkpoints(&self, value: &Value) -> Result<Vec<u8>, HistoryError> {
        wire::checkpoint_page(self.session_id, value, |lower| {
            self.index()
                .aux
                .range(format!("pin\0{lower}")..map_end("pin\0"))
                .filter_map(|(key, saved)| {
                    Some(self.checkpoint_item(key.trim_start_matches("pin\0"), saved.as_ref()?))
                })
        })
    }

    fn lookup_checkpoints(&self, value: &Value) -> Result<Vec<u8>, HistoryError> {
        wire::checkpoint_lookup(value, |id, by_message| {
            let id = if by_message {
                self.index()
                    .aux_value(&format!("pin-query\0{id}"))?
                    .as_str()?
            } else {
                id
            };
            Some(self.checkpoint_item(id, self.index().aux_value(&format!("pin\0{id}"))?))
        })
    }

    fn pin(&mut self, value: &Value) -> Result<Vec<u8>, HistoryError> {
        let pin_id = required_string(value, "pinId")?.to_owned();
        let object_id = required_string(value, "objectId")?.to_owned();
        self.read_object(&object_id)?;
        self.set_aux(
            format!("pin\0{pin_id}"),
            Some(object(&[
                ("objectId", text(&object_id)),
                ("metadata", empty()),
            ])),
        );
        self.bump_index_generation();
        serialized(&object(&[
            ("pinId", text(&pin_id)),
            ("objectId", text(&object_id)),
        ]))
    }

    fn unpin(&mut self, value: &Value) -> Result<Vec<u8>, HistoryError> {
        let pin_id = required_string(value, "pinId")?.to_owned();
        self.set_aux(format!("pin\0{pin_id}"), None);
        self.bump_index_generation();
        serialized(&object(&[
            ("pinId", text(&pin_id)),
            ("removed", boolean(true)),
        ]))
    }

    fn fork(&mut self, value: &Value) -> Result<Vec<u8>, HistoryError> {
        let source_session_id = required_string(value, "sourceSessionId")?.to_owned();
        let source = self.task.session(&source_session_id)?;
        let source_index = source.read();
        let source_head = source_index.head.clone();
        let object_id = source_head
            .object_id
            .clone()
            .ok_or_else(|| HistoryError::InvalidCommand("source history has no head".into()))?;
        let target = self.index().head.clone();
        if target.revision != 0 {
            return Err(HistoryError::RevisionConflict {
                expected: 0,
                actual: target.revision,
            });
        }
        
        
        let mut objects = source_index.objects.clone();
        let mut missing = Vec::new();
        let mut stack = vec![object_id.clone()];
        let mut visited = HashSet::new();
        while let Some(id) = stack.pop() {
            if !visited.insert(id.clone()) {
                continue;
            }
            let object = match objects.get(&id) {
                Some(object) => object.clone(),
                None => {
                    
                    
                    let object = source_index
                        .object(&id)
                        .ok_or_else(|| HistoryError::ObjectMissing(id.clone()))?;
                    objects.insert(id.clone(), object.clone());
                    object
                }
            };
            stack.extend(object.refs.iter().cloned());
            if !self.index().has(&id) {
                missing.push((*object).clone());
            }
        }
        for object in missing {
            self.staged.push(Record::HistoryObject(object));
        }
        let next = HistoryHead {
            session_id: self.session_id.to_owned(),
            object_id: Some(object_id.clone()),
            revision: 1,
            updated_at: now_iso(),
        };
        self.work().objects.extend(objects.clone());
        self.work().head = next.clone();
        self.bump_index_generation();
        let mut lookup = |id: &str| objects.get(id).cloned();
        self.work().rebuild(&object_id, &mut lookup)?;
        self.staged
            .push(Record::HistoryAux(AuxRecord::Head(next.clone())));
        serialized(&object(&[
            ("sourceSessionId", text(&source_session_id)),
            ("head", convert_value(&next)?),
        ]))
    }

    

    #[allow(clippy::too_many_lines)]
    fn page(&mut self, value: &Value) -> Result<Vec<u8>, HistoryError> {
        if value.get("cursor").is_some() && value.get("objectId").is_some() {
            return Err(HistoryError::InvalidCommand(
                "history page cursor cannot be combined with objectId".into(),
            ));
        }
        let limit = match value.get("limit") {
            None => 64,
            Some(item) => item
                .as_u64()
                .filter(|limit| (1..=PAGE_LIMIT as u64).contains(limit))
                .ok_or_else(|| {
                    HistoryError::InvalidCommand(format!(
                        "history page limit must be between 1 and {PAGE_LIMIT}"
                    ))
                })? as usize,
        };
        let (mut queue, mut seen) = if let Some(cursor) = value.get("cursor") {
            if !cursor.is_object() {
                return Err(HistoryError::InvalidCommand(
                    "history page cursor must be an object".into(),
                ));
            }
            if cursor.get("version").and_then(|item| item.as_u64()) != Some(1) {
                return Err(HistoryError::InvalidCommand(
                    "history page cursor version is invalid".into(),
                ));
            }
            let queue = cursor["queue"]
                .as_array()
                .ok_or_else(|| {
                    HistoryError::InvalidCommand("history page cursor queue is required".into())
                })?
                .iter()
                .map(|item| item.as_str().map(str::to_owned))
                .collect::<Option<Vec<_>>>()
                .ok_or_else(|| {
                    HistoryError::InvalidCommand("history page cursor queue is invalid".into())
                })?;
            let seen = cursor["seen"]
                .as_array()
                .ok_or_else(|| {
                    HistoryError::InvalidCommand("history page cursor seen is required".into())
                })?
                .iter()
                .map(|item| item.as_str().map(str::to_owned))
                .collect::<Option<Vec<_>>>()
                .ok_or_else(|| {
                    HistoryError::InvalidCommand("history page cursor seen is invalid".into())
                })?;
            if queue.is_empty()
                || queue.len() > PAGE_CURSOR_MAX_ITEMS
                || seen.len() > PAGE_CURSOR_MAX_ITEMS
                || queue.len().saturating_add(seen.len()) > PAGE_CURSOR_MAX_ITEMS * 2
            {
                return Err(HistoryError::InvalidCommand(
                    "history page cursor exceeds bounds".into(),
                ));
            }
            for object_id in queue.iter().chain(seen.iter()) {
                validate_object_id(object_id)?;
            }
            let mut unique_seen = HashSet::with_capacity(seen.len());
            for object_id in &seen {
                if !unique_seen.insert(object_id) {
                    return Err(HistoryError::InvalidCommand(
                        "history page cursor seen contains duplicates".into(),
                    ));
                }
            }
            (
                VecDeque::from(queue),
                seen.into_iter().collect::<HashSet<_>>(),
            )
        } else {
            if value.get("objectId").is_none() {
                return Err(HistoryError::InvalidCommand(
                    "history page objectId is required without a cursor".into(),
                ));
            }
            let object_id = required_string(value, "objectId")?;
            validate_object_id(object_id)?;
            (VecDeque::from(vec![object_id.to_owned()]), HashSet::new())
        };
        let mut objects = Vec::new();
        while objects.len() < limit {
            let Some(current) = queue.pop_front() else {
                break;
            };
            if !seen.insert(current.clone()) {
                continue;
            }
            let object = self.read_object(&current)?;
            for reference in &object.refs {
                queue.push_back(reference.clone());
            }
            let mut value = object.value.clone();
            if let Some(map) = value.as_object_mut() {
                map.entry("objectId".to_owned())
                    .or_insert_with(|| Value::String(object.object_id.clone()));
            }
            objects.push(value);
        }
        let cursor = if queue.is_empty() {
            Value::Null
        } else {
            object(&[
                ("version", number(1)),
                ("queue", array(queue.iter().map(|id| text(id)).collect())),
                ("seen", array(seen.iter().map(|id| text(id)).collect())),
            ])
        };
        let next = cursor["queue"]
            .as_array()
            .and_then(|items| items.first())
            .cloned()
            .unwrap_or(Value::Null);
        serialized(&object(&[
            ("items", array(objects)),
            ("next", next),
            ("cursor", cursor),
        ]))
    }

    fn list_indexed(&self, kind: &str, value: &Value) -> Result<Vec<u8>, HistoryError> {
        let index = self.index();
        let head = &index.head;
        if head.object_id.is_some() && index.index_root != head.object_id {
            return Err(HistoryError::InvalidCommand(
                "current history index is missing; rebuild_index required".into(),
            ));
        }
        let stats = value["view"].as_str() == Some("stats");
        let chunked = value["chunked"].as_bool() == Some(true);
        list_entity_page(
            self.session_id,
            kind,
            head.revision,
            value,
            |bounds| index.order.range(bounds),
            |entity: &Arc<HistoryObject>, limit| {
                if stats && kind == "message" {
                    let value = &entity.value;
                    object(&[
                        ("stepId", value["stepId"].clone()),
                        ("createdAt", value["createdAt"].clone()),
                        ("role", value["role"].clone()),
                        ("metadata", object(&[("source", value["metadata"]["source"].clone())])),
                    ])
                } else if stats && kind == "tool_call" {
                    let value = &entity.value;
                    object(&[
                        ("stepId", value["stepId"].clone()),
                        ("endedAt", value["endedAt"].clone()),
                        ("startedAt", value["startedAt"].clone()),
                        ("toolId", value["toolId"].clone()),
                    ])
                } else if chunked {
                    history_wire_value(&entity.value, &entity.object_id, limit)
                } else {


                    index.serialized_value(kind, entity)
                }
            },
        )
    }

    fn history_wire_value(&self, entity: &HistoryObject, limit: usize) -> Value {
        history_wire_value(&entity.value, &entity.object_id, limit)
    }

    fn subagent_summary(&mut self, value: &Value) -> Result<Vec<u8>, HistoryError> {
        let mut message = value["message"].clone();
        let id = required_string(&message, "id")?.to_owned();
        if !id.starts_with("subagent-summary:")
            || message["sessionId"] != self.session_id
            || message["role"] != "assistant"
            || message["metadata"]["source"] != "subagent_summary"
            || message["content"]
                .as_str()
                .is_none_or(|text| text.len() > 8192)
        {
            return Err(HistoryError::InvalidCommand(
                "invalid subagent summary".into(),
            ));
        }
        let sequence = required_u64(&message["metadata"], "eventSeq")?;
        let prior = self
            .index()
            .identity
            .get(&super::identity_key("message", self.session_id, &id))
            .and_then(|key| self.index().order.get(key))
            .cloned();
        if let Some(prior) = &prior {
            let previous = prior.value["metadata"]["eventSeq"].as_u64().unwrap_or(0);
            if sequence <= previous {
                return serialized(&prior.value);
            }
            message["sequence"] = prior.value["sequence"].clone();
            message["createdAt"] = prior.value["createdAt"].clone();
        } else {
            let last = self
                .index()
                .entity_keys_rev("message")
                .next()
                .and_then(|(_, item)| item.value["sequence"].as_u64())
                .unwrap_or(0);
            message["sequence"] = number(last.saturating_add(1));
        }
        self.stage_append(
            &serde_json::json!({"objects":[{"kind":"runtime.message","value":message}]}),
            None,
        )?;
        serialized(&message)
    }

    fn append_entities(&mut self, value: &Value) -> Result<Vec<u8>, HistoryError> {
        let expected = value.get("expectedRevision").and_then(|v| v.as_u64());
        if value["ifAbsent"] == true {
            let objects = value["objects"]
                .as_array()
                .ok_or_else(|| HistoryError::InvalidCommand("objects required".into()))?;
            let mut missing = Vec::new();
            for object in objects {
                let kind = required_string(object, "kind")?;
                let collection = indexed_kind(kind, &object["value"])
                    .ok_or_else(|| HistoryError::InvalidCommand("invalid entity kind".into()))?;
                let id = required_string(&object["value"], "id")?;
                if object["value"]["sessionId"] != self.session_id {
                    return Err(HistoryError::InvalidCommand("entity scope mismatch".into()));
                }
                if !self.index().identity.contains_key(&super::identity_key(
                    collection,
                    self.session_id,
                    id,
                )) {
                    missing.push(object.clone());
                }
            }
            if !missing.is_empty() {
                self.stage_append(&serde_json::json!({"objects":missing}), expected)?;
            }
        } else {
            self.stage_append(value, expected)?;
        }
        serialized(&self.index().head)
    }

    fn append_entities_blob(&mut self, value: &Value) -> Result<Vec<u8>, HistoryError> {
        let blob_id = required_string(value, "blobId")?;
        let manifest = self
            .blob_manifest(blob_id)?
            .ok_or_else(|| HistoryError::ObjectMissing(blob_id.into()))?;
        let size = required_u64(&manifest, "size")?;
        let total = required_u64(&manifest, "total")?;
        if size > MAX_COMMAND_BYTES as u64 || total == 0 || total > MAX_BLOB_CHUNKS {
            return Err(HistoryError::InvalidCommand(
                "history upload exceeds bounds".into(),
            ));
        }
        let expected = required_string(value, "sha256")?;
        if manifest["sha256"].as_str() != Some(expected) {
            return Err(HistoryError::InvalidCommand(
                "history upload digest mismatch".into(),
            ));
        }
        let mut bytes = Vec::with_capacity(size as usize);
        for index in 0..total {
            let chunk = self
                .blob_chunk(blob_id, index)?
                .ok_or_else(|| HistoryError::ObjectMissing(blob_id.into()))?;
            if bytes.len() + chunk.len() > MAX_COMMAND_BYTES {
                return Err(HistoryError::InvalidCommand(
                    "history upload exceeds bounds".into(),
                ));
            }
            bytes.extend(chunk);
        }
        if bytes.len() as u64 != size || layout::sha256_hex(&bytes) != expected {
            return Err(HistoryError::InvalidCommand(
                "history upload digest mismatch".into(),
            ));
        }
        let payload: Value = serde_json::from_slice(&bytes)
            .map_err(|_| HistoryError::InvalidCommand("invalid history upload JSON".into()))?;
        self.append_entities(&payload)
    }

    
    
    fn stage_append(
        &mut self,
        value: &Value,
        expected: Option<u64>,
    ) -> Result<Vec<String>, HistoryError> {
        let head = self.index().head.clone();
        if head.object_id.is_some() && self.index().index_root != head.object_id {
            return Err(HistoryError::InvalidCommand(
                "current history index is missing; rebuild_index required".into(),
            ));
        }
        if let Some(expected) = expected {
            if expected != head.revision {
                return Err(HistoryError::RevisionConflict {
                    expected,
                    actual: head.revision,
                });
            }
        }
        let objects = value["objects"]
            .as_array()
            .filter(|objects| !objects.is_empty() && objects.len() <= PAGE_LIMIT)
            .ok_or_else(|| {
                HistoryError::InvalidCommand("append requires 1..=256 entities".into())
            })?;
        let revision = head
            .revision
            .checked_add(1)
            .ok_or_else(|| HistoryError::InvalidCommand("history revision overflow".into()))?;
        let mut refs = Vec::with_capacity(objects.len() + 1);
        let mut staged = Vec::with_capacity(objects.len());
        let mut deduped = 0usize;
        for object in objects.iter() {
            let kind = required_string(object, "kind")?;
            if indexed_kind(kind, &object["value"]).is_none()
                || object["value"]["sessionId"].as_str() != Some(self.session_id)
            {
                return Err(HistoryError::InvalidCommand(
                    "entity kind or session does not match append scope".into(),
                ));
            }
            required_string(&object["value"], "id")?;
            let (object, _bytes, reused) = self.put_object_value(object)?;
            if reused {
                
                
                deduped += 1;
                continue;
            }
            staged.push(object);
        }
        if deduped > 0 {
            tracing::debug!(
                event = "storage.history_append_deduped",
                session_id = %self.session_id,
                deduped,
                "already-stored history objects were not appended again"
            );
        }
        
        
        refs.extend(staged.iter().rev().map(|object| object.object_id.clone()));
        let mut changes = Vec::new();
        for object in &staged {
            if let Some(collection) = change_collection(&object.kind, &object.value)
                .or_else(|| indexed_kind(&object.kind, &object.value))
            {
                changes.push(ChangeEntry {
                    collection: collection.to_owned(),
                    object_id: object.object_id.clone(),
                });
            }
            
            
            if object.kind == "runtime.work" {
                if let Some(id) = object.value.get("id").and_then(Value::as_str) {
                    self.clear_work_deltas(id);
                }
            }
            self.work().object_inserted(object.clone());
        }
        if let Some(previous) = &head.object_id {
            if !self.index().has(previous) {
                return Err(HistoryError::ObjectMissing(previous.clone()));
            }
            refs.push(previous.clone());
        }
        let kind = "runtime.session.root";
        let root_value = object(&[
            ("sessionId", text(self.session_id)),
            ("revision", number(revision)),
        ]);
        let identity = serialized(&(kind, &root_value, &refs))?;
        let root = HistoryObject {
            object_id: format!("{OBJECT_DIGEST}:{:x}", Sha256::digest(&identity)),
            kind: kind.into(),
            value: root_value,
            refs,
        };
        
        
        let generation = self.index().index_generation;
        let next_root = root.object_id.clone();
        self.stage_object(root);
        let updated_at = now_iso();
        let next = HistoryHead {
            session_id: self.session_id.to_owned(),
            object_id: Some(next_root.clone()),
            revision,
            updated_at: updated_at.clone(),
        };
        self.work().set_head(next.clone());
        self.work().set_index_root(Some(next_root.clone()));
        self.work().set_current_head_revision(revision);
        
        
        self.staged.push(Record::HistoryAux(AuxRecord::Head(next)));
        self.staged.push(Record::HistoryEntities(HistoryEntities {
            session_id: self.session_id.to_owned(),
            revision,
            updated_at,
            next_root,
            generation,
            changes,
        }));
        Ok(staged
            .iter()
            .map(|object| object.object_id.clone())
            .collect())
    }

    fn verify(&mut self) -> Result<Vec<u8>, HistoryError> {
        let mut objects = 0u64;
        let mut invalid = Vec::new();
        
        
        
        for object_id in self.state.index.object_ids() {
            let Some(object) = self.state.index.object(object_id) else {
                invalid.push(format!("{object_id}:unreadable-body"));
                continue;
            };
            objects += 1;
            let identity = serialized(&(&object.kind, &object.value, &object.refs))?;
            let digest_id = format!("{OBJECT_DIGEST}:{:x}", Sha256::digest(&identity));
            if &object.object_id != object_id || object.object_id != digest_id {
                invalid.push(format!("{object_id}:content-hash"));
            }
            for reference in &object.refs {
                if !self.state.index.has(reference) {
                    invalid.push(format!("{object_id}:missing-ref:{reference}"));
                }
            }
        }
        for (pin, stored) in &self.state.index.aux {
            let Some(pin) = pin.strip_prefix("pin\0") else {
                continue;
            };
            let Some(stored) = stored.as_ref() else {
                continue;
            };
            let object_id = stored["objectId"].as_str().unwrap_or_default();
            if !self.state.index.has(object_id) {
                invalid.push(format!(
                    "{session}/{pin}:missing-pin:{object_id}",
                    session = self.session_id
                ));
            }
        }
        let ok = invalid.is_empty();
        serialized(&object(&[
            ("objects", number(objects)),
            (
                "invalid",
                array(invalid.into_iter().map(|item| text(&item)).collect()),
            ),
            ("ok", boolean(ok)),
        ]))
    }

    
    fn clear_work_deltas(&mut self, work_id: &str) {
        let head = super::work_delta::head_key(work_id);
        let prefix = format!("{}{}\0", super::work_delta::DELTA_PREFIX, work_id);
        let stale: Vec<String> = self
            .index()
            .aux
            .range(prefix.clone()..)
            .take_while(|(key, _)| key.starts_with(&prefix))
            .map(|(key, _)| key.clone())
            .chain(self.index().aux.contains_key(&head).then_some(head))
            .collect();
        for key in stale {
            self.set_aux(key, None);
        }
    }

    
    
    
    
    
    
    fn work_delta(&mut self, value: &Value) -> Result<Vec<u8>, HistoryError> {
        let work_id = required_string(value, "workId")?.to_owned();
        let patch = value.get("patch").cloned().unwrap_or(Value::Null);
        
        
        let order_key = self
            .index()
            .identity
            .get(&super::identity_key("work", &self.session_id, &work_id))
            .cloned()
            .ok_or_else(|| HistoryError::ObjectMissing(work_id.clone()))?;
        let anchor = self
            .index()
            .order
            .get(&order_key)
            .cloned()
            .ok_or_else(|| HistoryError::ObjectMissing(work_id.clone()))?;
        if anchor.kind != "runtime.work" {
            return Err(HistoryError::InvalidCommand(
                "work_delta target is not a work record".into(),
            ));
        }
        let object_id = anchor.object_id.clone();
        let head_key = super::work_delta::head_key(&work_id);
        let count = match self.index().aux_value(&head_key) {
            Some(head) if head["base"].as_str() == Some(object_id.as_str()) => {
                head["count"].as_u64().unwrap_or(0)
            }
            _ => 0,
        };
        if count >= super::work_delta::MAX_DELTAS {
            
            
            return Err(HistoryError::WorkAnchorRequired);
        }
        let seq = count + 1;
        self.set_aux(super::work_delta::delta_key(&work_id, seq), Some(patch));
        self.set_aux(
            head_key,
            Some(object(&[
                ("base", text(&object_id)),
                ("count", number(seq)),
            ])),
        );
        serialized(&object(&[("seq", number(seq))]))
    }

    fn rebuild_index(&mut self) -> Result<Vec<u8>, HistoryError> {
        let head = self.index().head.clone();
        let mut sessions = 0u64;
        if let Some(root) = head.object_id.clone() {
            let objects = self.index().objects_view();
            let mut lookup = |id: &str| objects.get(id);
            self.work().rebuild(&root, &mut lookup)?;
            self.bump_index_generation();
            sessions = 1;
            self.staged.push(Record::HistoryAux(AuxRecord::Head(head)));
        }
        serialized(&object(&[
            ("sessions", number(sessions)),
            ("rebuilt", boolean(true)),
        ]))
    }

    
    
    fn gc(&mut self, value: &Value) -> Result<Vec<u8>, HistoryError> {
        let batch = match value.get("batchSize").or_else(|| value.get("limit")) {
            None => 128,
            Some(item) => item
                .as_u64()
                .filter(|size| (1..=512).contains(size))
                .ok_or_else(|| {
                    HistoryError::InvalidCommand(
                        "history gc batchSize must be between 1 and 512".into(),
                    )
                })?,
        };
        let mut reachable = HashSet::new();
        let mut queue = self
            .index()
            .head
            .object_id
            .clone()
            .into_iter()
            .collect::<Vec<_>>();
        while let Some(object_id) = queue.pop() {
            if !reachable.insert(object_id.clone()) {
                continue;
            }
            if let Some(saved) = self.index().object(&object_id) {
                queue.extend(saved.refs.iter().cloned());
            }
        }
        
        let known: Vec<String> = self.index().object_ids().cloned().collect();
        let deleted: Vec<String> = known
            .into_iter()
            .filter(|object_id| !reachable.contains(object_id))
            .collect();
        if !deleted.is_empty() {
            self.staged
                .push(Record::HistoryAux(AuxRecord::Gc(deleted.clone())));
            for object_id in &deleted {
                self.work().objects.remove(object_id);
                self.work().bodies.remove(object_id);
            }
        }
        serialized(&object(&[
            ("phase", text("done")),
            ("pending", boolean(false)),
            ("marked", number(0)),
            ("scanned", number(0)),
            ("deleted", number(deleted.len() as u64)),
            ("batchSize", number(batch)),
            ("queueDepth", number(0)),
        ]))
    }

    

    fn scope(&self) -> String {
        self.index()
            .metadata_scope
            .clone()
            .unwrap_or_else(|| self.session_id.to_owned())
    }

    fn metadata(&mut self) -> Result<MetadataStore, HistoryError> {
        let dir = self.history_dir()?.join("metadata");
        let reported = self.index().metadata_generation;
        MetadataStore::open(&dir, &self.scope(), reported)
    }

    

    fn file_command(
        &mut self,
        request_id: &str,
        operation: &str,
        value: &Value,
    ) -> Result<Vec<u8>, HistoryError> {
        if matches!(operation, "restore_checkpoint" | "file_preview") {
            let id = required_string(value, "checkpointId")?;
            if let Some(pin) = self.index().aux_value(&format!("pin\0{id}")) {
                if operation == "restore_checkpoint"
                    && value["includeFiles"] != false
                    && pin["metadata"]["transcriptOnly"] == true
                {
                    return Err(HistoryError::InvalidCommand(
                        "forked history cannot restore source workspace files".into(),
                    ));
                }
                if pin["metadata"]["messageId"]
                    .as_str()
                    .is_some_and(|id| self.context_sealed("message", id))
                {
                    return Err(HistoryError::ReadOnlyHistory);
                }
                if let Some(root) = pin["objectId"].as_str() {
                    self.guard_context_head(root)?;
                }
            }
        } else if operation == "restore_transcript" {
            self.guard_context_head(required_string(value, "objectId")?)?;
        }
        let session_dir = layout::session_dir(self.root(), self.session_id).map_err(convert_io)?;
        let mut files = FileStore::new(history_path(self.root(), self.session_id)?);
        let before = self.index();
        let imported = if operation == "file_import" {
            import_entities(value)
        } else {
            Vec::new()
        };
        let ctx = files::FileContext {
            root: self.root(),
            history_root: self.history_dir()?,
            session_dir: &session_dir,
            session_id: self.session_id,
            request_id,
            index: before,
        };
        let result = match operation {
            "file_checkpoint" => files.checkpoint(&ctx, value)?,
            "file_begin" => Some(files.begin(&ctx, value)?),
            "file_finish" | "file_abandon" => Some(files.finish(&ctx, operation, value)?),
            "file_import" => Some(files.import(&ctx, value)?),
            "file_pending" => Some(files.pending_view(&ctx)?),
            "file_cursor" => Some(files.cursor_view(&ctx)?),
            "file_preview" => Some(files.preview(&ctx, value)?),
            "restore_checkpoint" => Some(files.restore_checkpoint(&ctx, value)?),
            "restore_transcript" => Some(files.restore_transcript(&ctx, value)?),
            "file_recover" => Some(files.recover(&ctx)?),
            "file_restore_ack" => {
                files.restore_ack(&ctx, value)?;
                
                
                Some(empty())
            }
            _ => {
                return Err(HistoryError::InvalidCommand(
                    "unknown file operation".into(),
                ));
            }
        };
        let checkpointed = operation == "file_checkpoint";
        for (key, value) in files.take_staged() {
            self.set_aux(key, value);
        }
        if checkpointed {
            self.bump_index_generation();
        }
        if let Some(target) = files.take_head_switch() {
            let revision = self.index().head.revision;
            self.switch_head(&target, Some(revision))?;
        }
        if let Some(appended) = files.take_appended() {
            self.stage_append(&appended, None)?;
        } else if !imported.is_empty() {
            self.stage_append(&object(&[("objects", array(imported))]), None)?;
        }
        match result {
            Some(result) => serialized(&result),
            None => return Err(HistoryError::ObjectMissing("checkpoint pin".into())),
        }
    }

    
    
    fn commit(&mut self) -> Result<(), HistoryError> {
        if self.staged.is_empty() {
            return Ok(());
        }
        if self.state.failed {
            return Err(HistoryError::InvalidCommand(
                "history writer requires reopen after failed rollback".into(),
            ));
        }
        let records = std::mem::take(&mut self.staged);
        let mut frames: Vec<Vec<u8>> = records.iter().map(Record::encode).collect();
        frames.push(
            Record::HistorySeal {
                c: self.state.index.current_head_revision.saturating_add(1),
            }
            .encode(),
        );
        if frames
            .iter()
            .any(|frame| frame.len() > crate::storage::jsonl::seglog::MAX_FRAME)
        {
            return Err(HistoryError::InvalidCommand(
                "history record exceeds frame budget".into(),
            ));
        }
        let before = self.state.file.position();
        
        
        
        let mut index = self
            .index
            .take()
            .unwrap_or_else(|| SessionIndex::clone_index(&self.state.index));
        let mut offset = before;
        for (record, frame) in records.into_iter().zip(&frames) {
            
            
            
            let body = (self.state.file.supports_bodies()
                && matches!(record, Record::HistoryObject(_)))
            .then_some(Body::own(offset, frame.len() as u32));
            let mut lookup = |_: &str| None;
            index.apply_at(record, &mut lookup, body)?;
            offset += crate::storage::jsonl::seglog::HEADER_BYTES as u64 + frame.len() as u64;
        }
        let written = self.state.file.commit(&frames);
        if let Err(error) = written {
            self.state.failed = true;
            self.state.file.truncate(before).map_err(file_io)?;
            self.state.file.sync().map_err(file_io)?;
            self.state.failed = false;
            return Err(file_io(error));
        }
        
        
        
        
        
        self.state
            .file
            .seal_tail(
                &crate::storage::jsonl::seglog::blocklog::HISTORY,
                crate::storage::jsonl::file::CompressionPolicy::from_env(),
            )
            .map_err(file_io)?;
        self.state
            .published
            .store(Arc::new(SessionIndex::clone_index(&index)));
        self.state.index = index;
        Ok(())
    }
}


fn import_entities(value: &Value) -> Vec<Value> {
    value["records"]
        .as_array()
        .map(|records| {
            records
                .iter()
                .map(|record| {
                    object(&[
                        ("kind", text("runtime.file_change")),
                        ("value", record.clone()),
                    ])
                })
                .collect()
        })
        .unwrap_or_default()
}

fn convert_io(error: crate::storage::jsonl::error::JsonlError) -> HistoryError {
    super::convert_io(error)
}

fn file_io(error: std::io::Error) -> HistoryError {
    HistoryError::FileIo(error.to_string())
}

fn read_optional(path: &std::path::Path) -> Result<Option<Vec<u8>>, HistoryError> {
    match std::fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(file_io(error)),
    }
}



fn write_once(path: &std::path::Path, bytes: &[u8]) -> Result<(), HistoryError> {
    match read_optional(path)? {
        Some(previous) if previous != bytes => Err(HistoryError::RequestConflict),
        Some(_) => Ok(()),
        None => write_replace(path, bytes),
    }
}

fn write_replace(path: &std::path::Path, bytes: &[u8]) -> Result<(), HistoryError> {
    use std::io::Write;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(file_io)?;
    }
    let temp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    let mut file = std::fs::File::create(&temp).map_err(file_io)?;
    file.write_all(bytes).map_err(file_io)?;
    file.sync_data().map_err(file_io)?;
    drop(file);
    std::fs::rename(&temp, path).map_err(file_io)?;
    Ok(())
}

#[cfg(test)]
mod read_isolation_tests {
    use super::*;

    #[test]
    fn invalid_replay_never_writes_a_seal_or_publishes_partial_state() {
        let root =
            std::env::temp_dir().join(format!("synax-atomic-replay-{}", uuid::Uuid::new_v4()));
        let task = HistoryOps::new(Arc::new(JsonlStore::open(&root).unwrap())).task();
        let session = task.session("s").unwrap();
        let mut guard = session.lock.lock();
        let before = guard.file.position();
        let mut ops = SessionOps {
            task: &task,
            session_id: "s",
            state: &mut guard,
            staged: Vec::new(),
            index: None,
        };
        ops.set_aux(
            "context\0active".into(),
            Some(serde_json::json!({"status":"completed"})),
        );
        ops.staged
            .push(Record::HistoryAux(AuxRecord::RebuildHead(HistoryHead {
                session_id: "s".into(),
                object_id: Some("missing-root".into()),
                revision: 1,
                updated_at: now_iso(),
            })));
        assert!(ops.commit().is_err());
        assert_eq!(ops.state.file.position(), before);
        assert!(ops.state.index.aux_value("context\0active").is_none());
        assert!(session.read().aux_value("context\0active").is_none());
        drop(ops);
        drop(guard);
        drop(session);
        drop(task);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn ui_reads_and_token_measurement_do_not_wait_for_history_writer() {
        let root =
            std::env::temp_dir().join(format!("synax-read-isolation-{}", uuid::Uuid::new_v4()));
        let store = Arc::new(JsonlStore::open(&root).unwrap());
        let task = HistoryOps::new(store.clone()).task();
        let payload = serde_json::json!({"objects":[{"kind":"runtime.message","value":{
            "id":"m","sessionId":"s","sequence":1,"role":"assistant","content":"历史🙂".repeat(5000)}}]});
        task.command(
            "s",
            "seed",
            "append_entities",
            &serialized(&payload).unwrap(),
        )
        .unwrap();
        
        
        crate::agent::context::tokens("warm tokenizer");
        let session = task.session("s").unwrap();
        let published = session.read();
        let object_id = published
            .entity_keys("message")
            .next()
            .unwrap()
            .1
            .object_id
            .clone();
        let revision = published.head.revision;
        drop(published);
        let mut writer = session.lock.lock();
        
        writer.index.head.revision += 1;
        let (send, receive) = std::sync::mpsc::channel();
        let read = std::thread::spawn(move || {
            let results = [
                (
                    "context_measure",
                    serde_json::json!({"prompt":[{"role":"user","content":"measure"}],"tools":[]}),
                ),
                ("history_sync", serde_json::json!({})),
                ("head_read", serde_json::json!({})),
                (
                    "object_value_chunk",
                    serde_json::json!({"objectId":object_id,"offset":0}),
                ),
                (
                    "message_content",
                    serde_json::json!({"messageId":"m","offset":0,"revision":revision}),
                ),
            ]
            .map(|(op, value)| task.command("s", "read", op, &serialized(&value).unwrap()));
            send.send(results).unwrap();
        });
        let result = receive.recv_timeout(std::time::Duration::from_secs(3));
        writer.index.head.revision = revision;
        drop(writer);
        read.join().unwrap();
        let results = result.expect("read waited for the history writer");
        for result in &results {
            assert!(result.is_ok(), "{result:?}");
        }
        let head: Value = serde_json::from_slice(results[2].as_ref().unwrap()).unwrap();
        assert_eq!(head["revision"], revision);
        let page: Value = serde_json::from_slice(results[4].as_ref().unwrap()).unwrap();
        assert!(page["text"].as_str().unwrap().len() <= 8192);
        assert!(page["next"].as_u64().unwrap() > 0);
        drop(session);
        drop(store);
        std::fs::remove_dir_all(root).unwrap();
    }
}

#[cfg(test)]
mod measurement_slots_tests {
    use super::resolve_measurement_slots;

    #[test]
    fn default_follows_the_machine_and_keeps_a_floor() {
        assert_eq!(resolve_measurement_slots(10, None), 5);
        assert_eq!(resolve_measurement_slots(24, None), 12);
        
        assert_eq!(resolve_measurement_slots(2, None), 4);
        assert_eq!(resolve_measurement_slots(0, None), 4);
    }

    #[test]
    fn the_environment_may_raise_the_pool_but_never_widen_it_to_zero() {
        assert_eq!(resolve_measurement_slots(10, Some("8")), 8);
        assert_eq!(resolve_measurement_slots(10, Some(" 12 ")), 12);
        
        
        assert_eq!(resolve_measurement_slots(10, Some("0")), 5);
        assert_eq!(resolve_measurement_slots(10, Some("many")), 5);
        assert_eq!(resolve_measurement_slots(10, Some("")), 5);
    }
}
