

























use super::contracts::{
    PermissionReply, SESSION_PROTOCOL_VERSION, SessionAnswerInteractionRequest,
    SessionAnswerPermissionRequest, SessionAnswerReceipt, SessionContext, SessionError,
    SessionErrorCode, SessionInput, SessionMode, SessionPolicyUpdate, SessionSubmitReceipt,
    SessionSubmitRequest, ToolDescriptor, ToolMutability, ToolRoute,
};
use super::history::SessionHistory;
use super::model_schema::with_action_title;
use super::permissions::{
    self, AnswerKind, AnswerPayload, AnswerResolution, PendingAnswers, PendingMeta,
    PermissionAnswer,
};
use super::record::{EventSink, HistorySink, RunIdentity, RunOpening, ToolClass, V3RunRecorder};
use super::recorder::{NullRecorder, RunRecorder};
use super::run::{
    self, DRIVER_PANICKED_REASON, RECORD_FAILED_REASON, RUN_INTERRUPTED_REASON, RunOutcome,
    RunRequest, START_FAILED_REASON, SharedPolicy,
};
use super::tools::{Cancellation, ToolHostSessions, ToolRouter};
use crate::agent::context::ContextPolicy;
use crate::agent::policy::RuntimeBinding;
use crate::agent::runner::{AgentLoopManager, AgentLoopRequest, RunInput};
use crate::llm::contract::ProviderRequest;
use crate::runtime::actor::{
    ControlCommandReceipt, RunAdmission, RuntimeError, SessionShardRouter, SessionSnapshot,
};
use crate::runtime::completion::MAX_RUN_DOCUMENT_BYTES;
use crate::runtime::execution::ExecutionLease;
use crate::runtime::input_queue::{self, QueueState};
use crate::storage::history_service::HistoryService;
use crate::storage::v3::blobs::BlobStore;
use crate::storage::v3::line_log::LineLog;
use crate::storage::v3::session::{PayloadResolver, restore};
use crate::storage::v3::{BlobId, KIND_OBJ, V3Error, V3Layout, V3Result};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::cell::Cell;
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, RwLock};
use std::time::Duration;
use tokio::sync::watch;
use tracing::Instrument;
use uuid::Uuid;


const MAX_ID_BYTES: usize = 256;

const MAX_MODEL_BYTES: usize = 1024;



const SUBMIT_RETENTION: usize = 4096;



const TAIL_WINDOW_BYTES: u64 = 4 * 1024 * 1024;

const TAIL_RESTORE_BYTES: usize = 4 * 1024 * 1024;

const RUN_ENTITY_KIND: &str = "runtime.run";

const INPUT_QUEUE_POINTER: &str = "/metadata/runtime/inputQueue";


const INPUT_QUEUE_SNAPSHOT_BYTES: usize = 32 * 1024;
/// Background grace period for cancelled providers and tools to exit.
const STOP_DRIVER_TIMEOUT: Duration = Duration::from_secs(10);

const REASONING_EFFORTS: [&str; 6] = ["none", "low", "medium", "high", "xhigh", "max"];



const DEFAULT_HISTORY_TOKEN_BUDGET: usize = 128_000;


#[derive(Clone)]
pub(crate) struct SessionEngine {
    loops: AgentLoopManager,
    tools: Arc<ToolRouter>,
    
    
    
    router: Option<Arc<SessionShardRouter>>,
    
    
    
    history: Option<SessionHistory>,
    
    
    
    history_writer: Option<Arc<dyn HistoryService>>,
    
    
    
    tool_host: Option<Arc<ToolHostSessions>>,
    
    
    #[cfg(test)]
    recorder_override: Option<Arc<dyn RunRecorder>>,
    
    answers: Arc<PendingAnswers>,
    state: Arc<Mutex<EngineState>>,
}



#[derive(Default)]
struct EngineState {
    submits: AcceptedSubmits,
    
    sessions: HashMap<String, SessionOwner>,
    
    queues: HashMap<String, SessionQueue>,
    
    
    released: HashMap<String, u64>,
    
    drivers: HashMap<String, DriverHandle>,
    
    
    driven: DrivenLoops,
    
    opened: OpenedSessions,
}


#[derive(Clone)]
enum SessionOwner {
    
    Starting,
    Running {
        loop_id: String,
    },
}






#[derive(Default)]
struct SessionQueue {
    state: QueueState,
    submits: HashMap<String, QueuedSubmit>,
}


struct QueuedSubmit {
    request: SessionSubmitRequest,
    plan: ToolPlan,
    request_id: Option<String>,
    
    
    run_id: Option<String>,
}


enum PoppedRow {
    
    Submit(QueuedSubmit),
    
    Restored,
}

impl SessionQueue {
    fn enqueue(&mut self, item: Value, submit: QueuedSubmit) -> Result<(), RuntimeError> {
        self.state.apply("enqueue", &item)?;
        
        let id = input_queue::item_id(&item)?.to_owned();
        self.submits.insert(id, submit);
        Ok(())
    }

    
    fn pop_front(&mut self) -> Option<PoppedRow> {
        let id = self.state.items.first()?.get("id")?.as_str()?.to_owned();
        self.state.apply("remove", &json!({"id": id})).ok()?;
        Some(match self.submits.remove(&id) {
            Some(submit) => PoppedRow::Submit(submit),
            None => PoppedRow::Restored,
        })
    }

    fn is_empty(&self) -> bool {
        self.state.items.is_empty()
    }
}


struct StartedRun {
    session_id: String,
    run_id: String,
    loop_id: String,
    request_id: Option<String>,
    receipt: SessionSubmitReceipt,
    cancel: Cancellation,
    run: RunRequest,
    recorder: Arc<dyn RunRecorder>,
    terminal: Arc<RunTerminal>,
    
    done_tx: watch::Sender<bool>,
}


#[derive(Clone)]
struct DriverHandle {
    cancel: Cancellation,
    
    
    done: watch::Receiver<bool>,
    
    
    
    
    
    policy: SharedPolicy,
    termination: Option<Arc<DriverTermination>>,
}

struct DriverTermination {
    session_id: String,
    request_id: Option<String>,
    recorder: Arc<dyn RunRecorder>,
    terminal: Arc<RunTerminal>,
}








#[derive(Default)]
struct AcceptedSubmits {
    by_request: HashMap<String, SubmitRecord>,
    order: VecDeque<String>,
}

enum SubmitRecord {
    
    Starting { payload: String },
    
    Running {
        receipt: SessionSubmitReceipt,
        payload: String,
    },
    
    
    Queued {
        receipt: SessionSubmitReceipt,
        payload: String,
    },
    
    
    Finished,
}

impl SubmitRecord {
    fn payload(&self) -> Option<&str> {
        match self {
            Self::Starting { payload }
            | Self::Running { payload, .. }
            | Self::Queued { payload, .. } => Some(payload),
            Self::Finished => None,
        }
    }
}

impl AcceptedSubmits {
    fn get(&self, request_id: &str) -> Option<&SubmitRecord> {
        self.by_request.get(request_id)
    }

    fn begin(&mut self, request_id: &str, payload: String) {
        self.by_request
            .insert(request_id.to_owned(), SubmitRecord::Starting { payload });
        self.order.push_back(request_id.to_owned());
        while self.order.len() > SUBMIT_RETENTION {
            if let Some(oldest) = self.order.pop_front() {
                self.by_request.remove(&oldest);
            }
        }
    }

    fn accepted(&mut self, request_id: &str, receipt: SessionSubmitReceipt) {
        if let Some(record) = self.by_request.get_mut(request_id)
            && let Some(payload) = record.payload().map(str::to_owned)
        {
            *record = SubmitRecord::Running { receipt, payload };
        }
    }

    fn queued(&mut self, request_id: &str, receipt: SessionSubmitReceipt, payload: String) {
        self.begin(request_id, payload.clone());
        if let Some(record) = self.by_request.get_mut(request_id) {
            *record = SubmitRecord::Queued { receipt, payload };
        }
    }

    fn finished(&mut self, request_id: &str) {
        if let Some(record) = self.by_request.get_mut(request_id) {
            *record = SubmitRecord::Finished;
        }
    }

    fn forget(&mut self, request_id: &str) {
        if self.by_request.remove(request_id).is_some() {
            self.order.retain(|key| key != request_id);
        }
    }
}


#[derive(Debug)]
enum Reservation {
    
    Replay(SessionSubmitReceipt),
    
    
    Queued(SessionSubmitReceipt),
    
    Start,
}


#[derive(Default)]
struct DrivenLoops {
    seen: HashSet<String>,
    order: VecDeque<String>,
}

impl DrivenLoops {
    fn insert(&mut self, loop_id: &str) -> bool {
        if !self.seen.insert(loop_id.to_owned()) {
            return false;
        }
        self.order.push_back(loop_id.to_owned());
        while self.order.len() > SUBMIT_RETENTION {
            if let Some(oldest) = self.order.pop_front() {
                self.seen.remove(&oldest);
            }
        }
        true
    }
}






#[derive(Default)]
struct OpenedSessions {
    seen: HashSet<String>,
    order: VecDeque<String>,
}

impl OpenedSessions {
    
    fn first_open(&mut self, session_id: &str) -> bool {
        if !self.seen.insert(session_id.to_owned()) {
            return false;
        }
        self.order.push_back(session_id.to_owned());
        while self.order.len() > SUBMIT_RETENTION {
            if let Some(oldest) = self.order.pop_front() {
                self.seen.remove(&oldest);
            }
        }
        true
    }
}


#[derive(Debug, Clone, Default)]
pub(crate) struct ToolPlan {
    
    pub model_tools: Vec<Value>,
    
    
    pub routes: HashMap<String, ToolRoute>,
    
    
    pub classes: HashMap<String, ToolClass>,
    
    
    pub idle_timeouts: HashMap<String, u64>,
}

impl ToolPlan {
    
    pub(crate) fn idle_timeout_ms(&self, name: &str) -> Option<u64> {
        self.idle_timeouts.get(name).copied()
    }

    
    
    
    
    
    
    
    
    pub(crate) fn is_read_only_safe(&self, name: &str) -> bool {
        self.classes
            .get(name)
            .is_some_and(|class| class.mutability == "read")
    }

    
    
    pub(crate) fn rpc_tool_names(&self) -> Vec<String> {
        let mut names: Vec<String> = self
            .routes
            .iter()
            .filter(|(_, route)| **route == ToolRoute::Rpc)
            .map(|(name, _)| name.clone())
            .collect();
        names.sort();
        names
    }
}


struct PersistedFields<'a> {
    document: &'a Value,
    request_id: &'a str,
    run_id: &'a str,
    epoch: u64,
    revision: u64,
}






fn persisted_fields<'a>(
    persist: bool,
    request_id: Option<&'a str>,
    run_id: Option<&'a str>,
    run_document: Option<&'a Value>,
    epoch: Option<u64>,
    revision: Option<u64>,
) -> Result<Option<PersistedFields<'a>>, SessionError> {
    if !persist {
        return Ok(None);
    }
    let document = run_document.ok_or_else(|| {
        SessionError::new(
            SessionErrorCode::RunDocumentRequired,
            "a persisted submit must carry the queued run document it admits",
        )
    })?;
    
    if serde_json::to_vec(document)
        .map(|bytes| bytes.len())
        .unwrap_or(usize::MAX)
        > MAX_RUN_DOCUMENT_BYTES
    {
        return Err(SessionError::new(
            SessionErrorCode::InvalidRunDocument,
            format!("run document exceeds the {MAX_RUN_DOCUMENT_BYTES}-byte budget"),
        ));
    }
    let request_id = request_id.ok_or_else(|| {
        SessionError::new(
            SessionErrorCode::InvalidId,
            "a persisted submit requires a request id for idempotent admission",
        )
    })?;
    let run_id = run_id.ok_or_else(|| {
        SessionError::new(
            SessionErrorCode::InvalidId,
            "a persisted run requires a run id",
        )
    })?;
    let (Some(epoch), Some(revision)) = (epoch, revision) else {
        return Err(SessionError::new(
            SessionErrorCode::InvalidCommand,
            "a persisted submit must carry the session epoch and revision it was composed against",
        ));
    };
    Ok(Some(PersistedFields {
        document,
        request_id,
        run_id,
        epoch,
        revision,
    }))
}



struct AdmittedRun {
    lease: Option<ExecutionLease>,
    persisted: Option<PersistedRun>,
}

impl AdmittedRun {
    
    fn transient() -> Self {
        Self {
            lease: None,
            persisted: None,
        }
    }
}



struct RecorderFence {
    document: Value,
}



#[derive(Default)]
struct RecorderShape {
    model: Option<String>,
    opening: Option<RunOpening>,
    tools: HashMap<String, ToolClass>,
}


struct PersistedRun {
    router: Arc<SessionShardRouter>,
    session_id: String,
    request_id: String,
    run_id: String,
    
    
    epoch: u64,
    
    
    revision: u64,
}






const TERMINAL_WRITE_ATTEMPTS: u8 = 4;


const TERMINAL_WRITE_BACKOFF: Duration = Duration::from_millis(20);

const ACTIVATION_WRITE_ATTEMPTS: usize = 3;

async fn activate_admitted_run(
    router: &SessionShardRouter,
    request_id: &str,
    admission: &RunAdmission,
    document: &[u8],
) -> Result<SessionSnapshot, RuntimeError> {
    let mut revision = admission.revision;
    let mut attempts = 0;
    loop {
        attempts += 1;
        match router
            .activate_run(
                admission.session_id.clone(),
                request_id.to_owned(),
                document.to_vec(),
                admission.epoch,
                revision,
            )
            .await
        {
            Err(RuntimeError::RevisionConflict { .. }) if attempts < ACTIVATION_WRITE_ATTEMPTS => {
                
                
                let current = router.snapshot(admission.session_id.clone()).await?;
                if current.epoch != admission.epoch {
                    return Err(RuntimeError::StaleEpoch {
                        expected: current.epoch,
                        actual: admission.epoch,
                    });
                }
                if current.active_run_id.as_deref() != Some(admission.run_id.as_str()) {
                    return Err(RuntimeError::InvalidCommand("run is not admitted".into()));
                }
                revision = current.revision;
            }
            result => return result,
        }
    }
}

impl PersistedRun {
    
    
    
    
    
    
    
    
    
    
    
    
    
    async fn finish(&self, document: Option<&Value>, outcome: &RunOutcome) -> bool {
        let document = match terminal_document(document, outcome) {
            Ok(document) => document,
            Err(error) => {
                
                tracing::error!(
                    event = "session.terminal_document_failed",
                    session_id = %self.session_id,
                    run_id = %self.run_id,
                    status = outcome.status(),
                    error = %error,
                    "Run terminal document could not be encoded"
                );
                Vec::new()
            }
        };
        let mut attempts = 0u8;
        loop {
            
            let (epoch, revision) = match self.router.snapshot(self.session_id.clone()).await {
                Ok(snapshot) if snapshot.epoch == self.epoch => (snapshot.epoch, snapshot.revision),
                _ => (self.epoch, self.revision),
            };
            match self
                .router
                .finish_run_with_document(
                    self.session_id.clone(),
                    self.request_id.clone(),
                    self.run_id.clone(),
                    outcome.status(),
                    epoch,
                    revision,
                    document.clone(),
                )
                .await
            {
                Ok(_) => return true,
                Err(error)
                    if attempts + 1 < TERMINAL_WRITE_ATTEMPTS
                        && matches!(
                            error,
                            RuntimeError::RevisionConflict { .. }
                                | RuntimeError::StorageUnavailable(_)
                                | RuntimeError::Backpressure
                        ) =>
                {
                    attempts += 1;
                    tracing::warn!(
                        event = "session.terminal_write_retry",
                        session_id = %self.session_id,
                        run_id = %self.run_id,
                        status = outcome.status(),
                        attempt = attempts,
                        error_kind = crate::logging::error_kind(&error),
                        "Terminal run write lost its fence; retrying at a fresh one"
                    );
                    tokio::time::sleep(TERMINAL_WRITE_BACKOFF * u32::from(attempts)).await;
                }
                Err(error) => {
                    tracing::error!(
                        event = "session.terminal_write_failed",
                        session_id = %self.session_id,
                        run_id = %self.run_id,
                        status = outcome.status(),
                        error_kind = crate::logging::error_kind(&error),
                        "Run terminal state was not persisted"
                    );
                    return false;
                }
            }
        }
    }
}







struct RunTerminal {
    run: Option<PersistedRun>,
    
    
    document: Option<Value>,
    written: AtomicBool,
    closing: tokio::sync::Mutex<()>,
}

impl RunTerminal {
    fn new(run: Option<PersistedRun>, document: Option<Value>) -> Self {
        Self {
            run,
            document,
            written: AtomicBool::new(false),
            closing: tokio::sync::Mutex::new(()),
        }
    }

    async fn finish_recorded(
        &self,
        recorder: &dyn RunRecorder,
        outcome: RunOutcome,
    ) -> (RunOutcome, bool) {
        let _closing = self.closing.lock().await;
        if self.written.load(Ordering::SeqCst) {
            return (outcome, false);
        }
        let outcome = match recorder
            .close_with(outcome.status(), outcome.reason())
            .await
        {
            Ok(()) => outcome,
            Err(error) => {
                tracing::error!(error = %error, "Run recorder could not close");
                RunOutcome::failed(RECORD_FAILED_REASON)
            }
        };
        let settled = self.finish_once(&outcome).await;
        (outcome, settled)
    }

    
    
    
    
    
    
    
    async fn finish_once(&self, outcome: &RunOutcome) -> bool {
        if self.written.swap(true, Ordering::SeqCst) {
            return false;
        }
        let settled = match &self.run {
            Some(run) => run.finish(self.document.as_ref(), outcome).await,
            None => true,
        };
        if !settled {
            self.written.store(false, Ordering::SeqCst);
        }
        settled
    }
}









fn terminal_document(
    base: Option<&Value>,
    outcome: &RunOutcome,
) -> Result<Vec<u8>, serde_json::Error> {
    let Some(base) = base else {
        return Ok(Vec::new());
    };
    let mut document = base.clone();
    if let Some(object) = document.as_object_mut() {
        object.insert(
            "status".to_owned(),
            Value::String(outcome.status().to_owned()),
        );
        object.remove("completedAt");
        
        object.insert(
            "stopReason".to_owned(),
            Value::String(outcome.reason().to_owned()),
        );
    }
    let encoded = serde_json::to_vec(&document)?;
    if encoded.len() <= MAX_RUN_DOCUMENT_BYTES {
        return Ok(encoded);
    }
    
    let mut metadata = serde_json::Map::new();
    if let Some(lease) = document.pointer("/metadata/executionLease") {
        metadata.insert("executionLease".to_owned(), lease.clone());
    }
    let mut slim = serde_json::Map::new();
    for key in ["id", "sessionId", "startedAt"] {
        if let Some(value) = document.get(key) {
            slim.insert(key.to_owned(), value.clone());
        }
    }
    slim.insert("status".to_owned(), json!(outcome.status()));
    slim.insert("stopReason".to_owned(), json!(outcome.reason()));
    if !metadata.is_empty() {
        slim.insert("metadata".to_owned(), Value::Object(metadata));
    }
    let encoded = serde_json::to_vec(&Value::Object(slim))?;
    if encoded.len() <= MAX_RUN_DOCUMENT_BYTES {
        return Ok(encoded);
    }
    Ok(Vec::new())
}


fn reference_parts(parts: &[Value]) -> Vec<Value> {
    parts.iter().map(reference_part).collect()
}

fn reference_part(part: &Value) -> Value {
    if !matches!(
        part["type"].as_str(),
        Some("image" | "file" | "document" | "audio" | "video")
    ) {
        return part.clone();
    }
    let mut part = part.clone();
    if let Some(object) = part.as_object_mut() {
        object.remove("data");
        object.remove("image");
        let keep_source = object
            .get_mut("source")
            .and_then(Value::as_object_mut)
            .map(|source| {
                source.remove("data");
                source.contains_key("url")
            })
            .unwrap_or(false);
        if !keep_source {
            object.remove("source");
        }
        object.insert("inline".to_owned(), Value::Bool(false));
    }
    part
}


const MAX_STORED_REFERENCES: usize = 20;












fn opening_message(
    session_id: &str,
    run_id: &str,
    document: Option<&Value>,
    input: &SessionInput,
) -> Option<Value> {
    if document
        .and_then(|document| document["triggerMessageId"].as_str())
        .is_some_and(|id| !id.is_empty())
    {
        return None;
    }
    if input.message.trim().is_empty() && input.content_parts.is_empty() {
        return None;
    }
    let mut metadata = json!({"engine": "rust"});
    if let Some(request_id) =
        document.and_then(|run| run["metadata"]["runtime"]["requestId"].as_str())
    {
        metadata["requestId"] = json!(request_id);
    }
    if let Some(source) = &input.message_source {
        metadata["source"] = json!(source);
    }
    if !input.references.is_empty() {
        let kept = input.references.len().min(MAX_STORED_REFERENCES);
        metadata["references"] = json!(&input.references[..kept]);
    }
    Some(json!({
        "id": format!("msg_user_{run_id}"),
        "sessionId": session_id,
        "runId": run_id,
        "stepId": Value::Null,
        "role": "user",
        "content": input.message,
        "contentParts": reference_parts(&input.content_parts),
        "metadata": metadata,
        "createdAt": chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
    }))
}

impl SessionEngine {
    pub(crate) fn new(loops: AgentLoopManager, tools: Arc<ToolRouter>) -> Self {
        Self {
            loops,
            tools,
            router: None,
            history: None,
            history_writer: None,
            tool_host: None,
            #[cfg(test)]
            recorder_override: None,
            answers: Arc::new(PendingAnswers::new()),
            state: Arc::new(Mutex::new(EngineState::default())),
        }
    }

    
    pub(crate) fn with_router(mut self, router: Arc<SessionShardRouter>) -> Self {
        self.router = Some(router);
        self
    }

    
    pub(crate) fn with_history(mut self, history: SessionHistory) -> Self {
        self.history = Some(history);
        self
    }

    
    pub(crate) fn with_history_writer(mut self, history: Option<Arc<dyn HistoryService>>) -> Self {
        self.history_writer = history;
        self
    }

    
    
    
    
    
    pub(crate) fn with_tool_host(mut self, sessions: Arc<ToolHostSessions>) -> Self {
        self.tool_host = Some(sessions);
        self
    }

    
    #[cfg(test)]
    pub(crate) fn with_recorder(mut self, recorder: Arc<dyn RunRecorder>) -> Self {
        self.recorder_override = Some(recorder);
        self
    }

    
    
    fn state(&self) -> MutexGuard<'_, EngineState> {
        lock_state(&self.state)
    }

    pub(crate) async fn submit(
        &self,
        request: SessionSubmitRequest,
    ) -> Result<SessionSubmitReceipt, SessionError> {
        let span = tracing::info_span!(
            "session_submit",
            session_id = %request.session_id,
            request_id = tracing::field::Empty,
            run_id = tracing::field::Empty,
        );
        if let Some(request_id) = &request.request_id {
            span.record("request_id", tracing::field::display(request_id));
        }
        if let Some(run_id) = &request.run_id {
            span.record("run_id", tracing::field::display(run_id));
        }
        self.submit_checked(request).instrument(span).await
    }

    async fn submit_checked(
        &self,
        mut request: SessionSubmitRequest,
    ) -> Result<SessionSubmitReceipt, SessionError> {
        validate_protocol_version(request.protocol_version)?;
        validate_ids(&request)?;
        validate_input(&request.input)?;
        
        request.context_policy =
            resolve_context_policy(request.context_policy.take(), request.max_payload_bytes)?;
        let plan = plan_tools(&request.tools, &self.tools)?;
        if request.context.before_model_tools.iter().any(|call| {
            !matches!(call.name.as_str(), "skill.load" | "skill_load")
                || !plan.routes.contains_key(&call.name)
        }) {
            return Err(SessionError::new(
                SessionErrorCode::InvalidTool,
                "runtime skill preparation requires a declared skill load tool",
            ));
        }
        let request_id = request.request_id.clone();
        let session_id = request.session_id.clone();
        
        self.open_session(&session_id).await;
        
        let requested_run_id = match &request.run_id {
            Some(run_id) => Some(run_id.clone()),
            None if request.persist => Some(derived_run_id(request_id.as_deref())?),
            None => None,
        };
        
        persisted_fields(
            request.persist,
            request_id.as_deref(),
            requested_run_id.as_deref(),
            request.run_document.as_ref(),
            request.epoch,
            request.revision,
        )?;
        
        if let Some(receipt) = self.recovered_replay(&request).await? {
            tracing::info!(
                event = "session.submit_recovered",
                session_id = %session_id,
                run_id = %receipt.run_id,
                loop_id = %receipt.loop_id,
                "Submit replayed the run the log already holds"
            );
            return Ok(receipt);
        }
        match self.reserve(&request, &plan, &requested_run_id)? {
            Reservation::Replay(receipt) => {
                tracing::info!(
                    event = "session.submit_replayed",
                    session_id = %session_id,
                    loop_id = %receipt.loop_id,
                    "Submit replayed an accepted request"
                );
                return Ok(receipt);
            }
            Reservation::Queued(receipt) => {
                tracing::info!(
                    event = "session.submit_queued",
                    session_id = %session_id,
                    run_id = %receipt.run_id,
                    loop_id = %receipt.loop_id,
                    "Submit queued behind the session's active run"
                );
                return Ok(receipt);
            }
            Reservation::Start => {}
        }
        let cancel = Cancellation::new();
        let outcome = self
            .start_submit(request, plan, request_id.clone(), requested_run_id, cancel)
            .await;
        if outcome.is_err() {
            self.rollback(&session_id, request_id.as_deref());
        }
        outcome
    }

    
    
    
    
    
    
    
    
    async fn open_session(&self, session_id: &str) {
        if !self.state().opened.first_open(session_id) {
            return;
        }
        let Some(layout) = self
            .history
            .as_ref()
            .map(|history| history.layout().clone())
        else {
            return;
        };
        let session = session_id.to_owned();
        let snapshot = tokio::task::spawn_blocking(move || persisted_queue(&layout, &session))
            .await
            .ok()
            .flatten();
        let Some(snapshot) = snapshot else {
            return;
        };
        let Some(queue) = restored_queue(&snapshot) else {
            return;
        };
        let mut state = self.state();
        
        if state
            .released
            .get(session_id)
            .is_some_and(|released| queue.revision <= *released)
        {
            return;
        }
        if state.sessions.contains_key(session_id) || state.queues.contains_key(session_id) {
            return;
        }
        tracing::info!(
            event = "session.queue_rebuilt",
            session_id,
            items = queue.items.len(),
            "Rebuilt the session's input queue from the log"
        );
        state.queues.insert(
            session_id.to_owned(),
            SessionQueue {
                state: queue,
                submits: HashMap::new(),
            },
        );
    }

    
    async fn recovered_replay(
        &self,
        request: &SessionSubmitRequest,
    ) -> Result<Option<SessionSubmitReceipt>, SessionError> {
        let Some(request_id) = request.request_id.as_deref() else {
            return Ok(None);
        };
        if !request.persist || self.state().submits.get(request_id).is_some() {
            return Ok(None);
        }
        let Some(layout) = self
            .history
            .as_ref()
            .map(|history| history.layout().clone())
        else {
            return Ok(None);
        };
        let session_id = request.session_id.clone();
        let lookup = request_id.to_owned();
        let found =
            tokio::task::spawn_blocking(move || persisted_run(&layout, &session_id, &lookup))
                .await
                .ok()
                .flatten();
        let Some(found) = found else {
            return Ok(None);
        };
        
        let (Some(stored_hash), Some(incoming_hash)) = (
            document_input_hash(Some(&found)),
            document_input_hash(request.run_document.as_ref()),
        ) else {
            return Err(SessionError::new(
                SessionErrorCode::RequestConflict,
                format!(
                    "request {request_id} has no payload identity to replay against; use a new request id"
                ),
            ));
        };
        if stored_hash != incoming_hash {
            return Err(SessionError::new(
                SessionErrorCode::RequestConflict,
                format!(
                    "request {request_id} was accepted with a different payload; use a new request id"
                ),
            ));
        }
        let Some(run_id) = found["id"].as_str().map(str::to_owned) else {
            return Ok(None);
        };
        Ok(Some(SessionSubmitReceipt {
            session_id: request.session_id.clone(),
            run_id,
            loop_id: derived_loop_id(request_id),
            accepted: true,
            queued: false,
        }))
    }

    
    fn queue_snapshot(&self, session_id: &str) -> Value {
        let state = self.state();
        let queue = state.queues.get(session_id).map(|queue| &queue.state);
        let revision = queue
            .map(|queue| queue.revision)
            .or_else(|| state.released.get(session_id).copied())
            .unwrap_or_default();
        queue_projection(queue, revision)
    }

    
    async fn record_queue_release(&self, session_id: &str, projection: Value) {
        let (Some(history), Some(writer)) = (self.history.as_ref(), self.history_writer.as_ref())
        else {
            return;
        };
        let layout = history.layout().clone();
        let session = session_id.to_owned();
        let document =
            tokio::task::spawn_blocking(move || persisted_queue_document(&layout, &session))
                .await
                .ok()
                .flatten();
        let Some(mut document) = document else {
            return;
        };
        record_queue_state(&mut document, projection);
        let entity = json!({"kind": RUN_ENTITY_KIND, "value": document});
        let sink = HistorySink::new(Some(Arc::clone(writer)));
        if let Err(error) = sink.append_entities(session_id, vec![entity]).await {
            tracing::warn!(
                event = "session.queue_release_failed",
                session_id,
                error = %error,
                "The drained queue was not recorded; a restart may restore those rows"
            );
        }
    }

    
    
    
    
    
    
    fn reserve(
        &self,
        request: &SessionSubmitRequest,
        plan: &ToolPlan,
        requested_run_id: &Option<String>,
    ) -> Result<Reservation, SessionError> {
        let session_id = request.session_id.as_str();
        let request_id = request.request_id.as_deref();
        let payload = submit_payload_hash(request, plan);
        let mut state = self.state();
        if let Some(request_id) = request_id {
            match state.submits.get(request_id) {
                Some(
                    SubmitRecord::Running {
                        receipt,
                        payload: recorded,
                    }
                    | SubmitRecord::Queued {
                        receipt,
                        payload: recorded,
                    },
                ) => {
                    
                    if recorded != &payload {
                        return Err(SessionError::new(
                            SessionErrorCode::RequestConflict,
                            format!(
                                "request {request_id} was accepted with a different payload; use a new request id"
                            ),
                        ));
                    }
                    return Ok(Reservation::Replay(receipt.clone()));
                }
                Some(SubmitRecord::Starting { .. }) => {
                    return Err(SessionError::new(
                        SessionErrorCode::SessionBusy,
                        format!("request {request_id} is still starting"),
                    ));
                }
                Some(SubmitRecord::Finished) => {
                    return Err(SessionError::new(
                        SessionErrorCode::RequestAlreadyCompleted,
                        format!(
                            "request {request_id} already ran to completion; use a new request id"
                        ),
                    ));
                }
                None => {}
            }
        }
        match state.sessions.get(session_id).cloned() {
            Some(SessionOwner::Running { loop_id }) => {
                
                let run_id = match requested_run_id {
                    Some(run_id) => run_id.clone(),
                    None => {
                        let request_id = request_id.ok_or_else(|| {
                            SessionError::new(
                                SessionErrorCode::InvalidId,
                                "a queued submit requires a request id or run id",
                            )
                        })?;
                        derived_run_id(Some(request_id))?
                    }
                };
                let item_id = request_id
                    .map(str::to_owned)
                    .unwrap_or_else(|| format!("inq_{}", Uuid::new_v4().simple()));
                let item = queued_item(&item_id, &request.input);
                let receipt = SessionSubmitReceipt {
                    session_id: session_id.to_owned(),
                    run_id: run_id.clone(),
                    loop_id,
                    accepted: true,
                    queued: true,
                };
                let queued = state
                    .queues
                    .entry(session_id.to_owned())
                    .or_default()
                    .enqueue(
                        item,
                        QueuedSubmit {
                            request: request.clone(),
                            plan: plan.clone(),
                            request_id: request.request_id.clone(),
                            run_id: Some(run_id),
                        },
                    );
                if let Err(error) = queued {
                    drop_empty_queue(&mut state, session_id);
                    return Err(queue_error(error));
                }
                if let Some(request_id) = request_id {
                    state
                        .submits
                        .queued(request_id, receipt.clone(), payload.clone());
                }
                Ok(Reservation::Queued(receipt))
            }
            Some(SessionOwner::Starting) => Err(SessionError::new(
                SessionErrorCode::SessionBusy,
                format!("session {session_id} is still starting a run; retry the submit"),
            )),
            None => {
                if let Some(request_id) = request_id {
                    state.submits.begin(request_id, payload);
                }
                state
                    .sessions
                    .insert(session_id.to_owned(), SessionOwner::Starting);
                Ok(Reservation::Start)
            }
        }
    }

    
    fn rollback(&self, session_id: &str, request_id: Option<&str>) {
        let mut state = self.state();
        if matches!(state.sessions.get(session_id), Some(SessionOwner::Starting)) {
            state.sessions.remove(session_id);
        }
        if let Some(request_id) = request_id {
            state.submits.forget(request_id);
        }
    }

    async fn start_submit(
        &self,
        request: SessionSubmitRequest,
        plan: ToolPlan,
        request_id: Option<String>,
        requested_run_id: Option<String>,
        cancel: Cancellation,
    ) -> Result<SessionSubmitReceipt, SessionError> {
        let started = self
            .begin_run(request, plan, request_id, requested_run_id, cancel)
            .await?;
        let receipt = started.receipt.clone();
        tokio::spawn(self.clone().supervise(started));
        Ok(receipt)
    }

    
    
    
    
    
    async fn begin_run(
        &self,
        request: SessionSubmitRequest,
        plan: ToolPlan,
        request_id: Option<String>,
        requested_run_id: Option<String>,
        cancel: Cancellation,
    ) -> Result<StartedRun, SessionError> {
        let SessionSubmitRequest {
            session_id,
            mode,
            input,
            provider,
            policy,
            context,
            persist,
            run_document,
            epoch,
            revision,
            context_policy,
            max_payload_bytes,
            ..
        } = request;
        
        
        
        let policy: SharedPolicy = Arc::new(RwLock::new(policy));
        let run_document = run_document.map(|mut document| {
            
            
            record_queue_state(&mut document, self.queue_snapshot(&session_id));
            document
        });
        
        let initial_prompt = self
            .resolve_initial_prompt(
                mode,
                &session_id,
                &context,
                &input,
                run_document.as_ref(),
                &provider,
            )
            .await?;
        let AdmittedRun { lease, persisted } = self
            .admit(
                &session_id,
                request_id.as_deref(),
                requested_run_id.as_deref(),
                &input,
                persist,
                run_document.as_ref(),
                epoch,
                revision,
            )
            .await?;
        if persisted.is_some() {
            
            self.state().released.remove(&session_id);
        }
        
        let recorder_fence = persisted.as_ref().map(|_| RecorderFence {
            document: run_document.clone().unwrap_or(Value::Null),
        });
        
        let recorder_shape = RecorderShape {
            model: Some(provider.model.clone()),
            opening: requested_run_id.as_deref().map(|run_id| RunOpening {
                message: opening_message(&session_id, run_id, run_document.as_ref(), &input),
                resumed: mode != SessionMode::New,
            }),
            tools: plan.classes.clone(),
        };
        
        let terminal = Arc::new(RunTerminal::new(persisted, run_document));
        
        let mut recorder_shape = Some(recorder_shape);
        let recorder = requested_run_id.as_deref().map(|run_id| {
            self.run_recorder(
                persist,
                &session_id,
                run_id,
                recorder_fence,
                recorder_shape.take().expect("recorder shape"),
            )
        });
        let loop_request = match build_loop_request(
            provider,
            &input,
            &plan,
            &session_id,
            requested_run_id.as_deref(),
            request_id.as_deref(),
            lease.clone(),
            initial_prompt.clone(),
            context_policy,
            max_payload_bytes,
        ) {
            Ok(loop_request) => loop_request,
            Err(error) => {
                let outcome = RunOutcome::failed(START_FAILED_REASON);
                close_recorder(recorder.as_ref(), &outcome).await;
                terminal.finish_once(&outcome).await;
                return Err(error);
            }
        };
        let loop_id = match self.loops.start(loop_request).await {
            Ok(loop_id) => loop_id,
            Err(error) => {
                
                tracing::error!(
                    event = "session.loop_start_failed",
                    session_id = %session_id,
                    request_id = request_id.as_deref().unwrap_or_default(),
                    run_id = requested_run_id.as_deref().unwrap_or_default(),
                    error_kind = crate::logging::error_kind(error.as_ref()),
                    "Agent loop rejected the submit; failing the admitted run"
                );
                let outcome = RunOutcome::failed(START_FAILED_REASON);
                close_recorder(recorder.as_ref(), &outcome).await;
                terminal.finish_once(&outcome).await;
                return Err(SessionError::new(
                    SessionErrorCode::LoopStartFailed,
                    error.to_string(),
                ));
            }
        };
        let run_id = requested_run_id.unwrap_or_else(|| loop_id.clone());
        tracing::Span::current().record("run_id", tracing::field::display(&run_id));
        let receipt = SessionSubmitReceipt {
            session_id: session_id.clone(),
            run_id: run_id.clone(),
            loop_id: loop_id.clone(),
            accepted: true,
            queued: false,
        };

        let recorder = recorder.unwrap_or_else(|| {
            self.run_recorder(
                persist,
                &session_id,
                &run_id,
                None,
                recorder_shape.take().unwrap_or_default(),
            )
        });
        let (done_tx, done) = watch::channel(false);
        
        let registered = {
            let mut state = self.state();
            if state.driven.insert(&loop_id) {
                state.sessions.insert(
                    session_id.clone(),
                    SessionOwner::Running {
                        loop_id: loop_id.clone(),
                    },
                );
                state.drivers.insert(
                    loop_id.clone(),
                    DriverHandle {
                        cancel: cancel.clone(),
                        done: done.clone(),
                        policy: Arc::clone(&policy),
                        termination: Some(Arc::new(DriverTermination {
                            session_id: session_id.clone(),
                            request_id: request_id.clone(),
                            recorder: Arc::clone(&recorder),
                            terminal: Arc::clone(&terminal),
                        })),
                    },
                );
                if let Some(request_id) = request_id.as_deref() {
                    state.submits.accepted(request_id, receipt.clone());
                }
                true
            } else {
                false
            }
        };
        if !registered {
            if let Err(error) = self.loops.cancel(&loop_id).await {
                tracing::warn!(
                    event = "session.loop_cancel_failed",
                    loop_id = %loop_id,
                    error_kind = crate::logging::error_kind(error.as_ref()),
                    "Could not cancel a loop with no driver"
                );
            }
            let outcome = RunOutcome::failed(START_FAILED_REASON);
            close_recorder(Some(&recorder), &outcome).await;
            terminal.finish_once(&outcome).await;
            return Err(SessionError::new(
                SessionErrorCode::RequestAlreadyCompleted,
                format!("request {loop_id} was already driven by this sidecar"),
            ));
        }
        tracing::info!(
            event = "session.submit_accepted",
            session_id = %session_id,
            run_id = %run_id,
            loop_id = %loop_id,
            "Session run accepted"
        );
        let run = RunRequest {
            loop_id: loop_id.clone(),
            session_id: session_id.clone(),
            run_id: run_id.clone(),
            context,
            initial_prompt,
            policy,
            plan,
            lease,
            cancel: cancel.clone(),
            answers: Arc::clone(&self.answers),
            store: self.router.clone(),
            history: self.history_writer.clone(),
        };
        Ok(StartedRun {
            session_id,
            run_id,
            loop_id,
            request_id,
            receipt,
            cancel,
            run,
            recorder,
            terminal,
            done_tx,
        })
    }

    
    
    
    
    
    
    
    async fn supervise(self, started: StartedRun) {
        let mut current = started;
        loop {
            let Some(next) = self.finish_run(current).await else {
                return;
            };
            let session_id = next.request.session_id.clone();
            let mut queued = next;
            loop {
                let QueuedSubmit {
                    mut request,
                    plan,
                    request_id,
                    run_id,
                } = queued;
                if let Err(error) = self.refence_queued(&mut request).await {
                    tracing::error!(
                        event = "session.queued_run_unfenced",
                        session_id = %session_id,
                        request_id = request_id.as_deref().unwrap_or_default(),
                        code = %error.code,
                        "Queued run could not be fenced at the session's current revision"
                    );
                    self.abandon_queued(
                        &session_id,
                        Some(&request),
                        request_id.as_deref(),
                        START_FAILED_REASON,
                    )
                    .await;
                    match self.claim_next_queued(&session_id).await {
                        Some(next) => queued = next,
                        None => return,
                    }
                    continue;
                }
                let failed_request = request.clone();
                match self
                    .begin_run(
                        request,
                        plan,
                        request_id.clone(),
                        run_id,
                        Cancellation::new(),
                    )
                    .await
                {
                    Ok(started) => {
                        tracing::info!(
                            event = "session.queued_run_started",
                            session_id = %session_id,
                            run_id = %started.run_id,
                            loop_id = %started.loop_id,
                            "Queued input started its run"
                        );
                        current = started;
                        break;
                    }
                    Err(error) => {
                        tracing::error!(
                            event = "session.queued_run_start_failed",
                            session_id = %session_id,
                            request_id = request_id.as_deref().unwrap_or_default(),
                            code = %error.code,
                            "Queued input could not start; trying the next input"
                        );
                        self.abandon_queued(
                            &session_id,
                            Some(&failed_request),
                            request_id.as_deref(),
                            START_FAILED_REASON,
                        )
                        .await;
                        match self.claim_next_queued(&session_id).await {
                            Some(next) => queued = next,
                            None => return,
                        }
                    }
                }
            }
        }
    }

    
    
    
    async fn finish_run(&self, started: StartedRun) -> Option<QueuedSubmit> {
        let StartedRun {
            session_id,
            run_id,
            loop_id,
            request_id,
            receipt: _,
            cancel,
            run,
            recorder,
            terminal,
            done_tx,
        } = started;
        let span = tracing::info_span!(
            "session_run",
            session_id = %session_id,
            run_id = %run_id,
            loop_id = %loop_id,
            step = tracing::field::Empty
        );
        
        let outcome = match tokio::spawn(
            run::drive(
                self.loops.clone(),
                run,
                Arc::clone(&self.tools),
                self.tool_host.clone(),
                Arc::clone(&recorder),
            )
            .instrument(span),
        )
        .await
        {
            Ok(outcome) => outcome,
            Err(error) if error.is_panic() => {
                tracing::error!(
                    event = "session.driver_panicked",
                    session_id = %session_id,
                    run_id = %run_id,
                    loop_id = %loop_id,
                    error_kind = "panic",
                    "Run driver panicked; failing the run"
                );
                RunOutcome::failed(DRIVER_PANICKED_REASON)
            }
            Err(_) => {
                tracing::error!(
                    event = "session.driver_cancelled",
                    session_id = %session_id,
                    run_id = %run_id,
                    loop_id = %loop_id,
                    "Run driver task was cancelled"
                );
                RunOutcome::interrupted(RUN_INTERRUPTED_REASON)
            }
        };
        cancel.cancel();
        let (outcome, settled) = terminal.finish_recorded(recorder.as_ref(), outcome).await;
        
        
        crate::storage::v3::seal_queue::notify_run_finished(&session_id);
        
        let tool_host_generation = match &self.tool_host {
            Some(tool_host) => tool_host.generation(&session_id).await,
            None => None,
        };
        let DrainedQueue { next, projection } = release_run(
            &self.state,
            &session_id,
            &loop_id,
            request_id.as_deref(),
            &outcome,
            settled,
        );
        if let Some(projection) = projection {
            self.record_queue_release(&session_id, projection).await;
        }
        if settled && let Some(generation) = tool_host_generation {
            self.release_tool_host_after_idle(&session_id, generation);
        }
        
        let _ = done_tx.send(true);
        next
    }

    fn release_tool_host_after_idle(&self, session_id: &str, generation: u64) {
        if let Some(tool_host) = &self.tool_host {
            let tool_host = Arc::clone(tool_host);
            let idle = tool_host.idle_release();
            let session_id = session_id.to_owned();
            tokio::spawn(async move {
                tokio::time::sleep(idle).await;
                match tool_host
                    .release_if_unchanged(&session_id, generation)
                    .await
                {
                    Ok(released) => tracing::debug!(
                        event = "session.tool_host_released",
                        session_id = %session_id,
                        released = released.released,
                        cancelled = released.cancelled.len(),
                        "Released the session's idle tool host scope"
                    ),
                    Err(error) => tracing::warn!(
                        event = "session.tool_host_release_failed",
                        session_id = %session_id,
                        code = %error.code,
                        "Could not release the session's tool host scope"
                    ),
                }
            });
        }
    }

    
    fn run_recorder(
        &self,
        persist: bool,
        session_id: &str,
        run_id: &str,
        fence: Option<RecorderFence>,
        shape: RecorderShape,
    ) -> Arc<dyn RunRecorder> {
        #[cfg(test)]
        if let Some(recorder) = &self.recorder_override {
            return Arc::clone(recorder);
        }
        match (persist, fence) {
            (true, Some(fence)) => {
                let identity = RunIdentity::new(session_id, run_id, fence.document)
                    .with_model(shape.model)
                    .with_opening(shape.opening)
                    .with_tools(shape.tools);
                let sink =
                    HistorySink::new(self.history_writer.clone()).with_router(self.router.clone());
                V3RunRecorder::start_observer(identity, Arc::new(sink))
            }
            _ => Arc::new(NullRecorder),
        }
    }

    
    
    
    
    
    async fn resolve_initial_prompt(
        &self,
        mode: SessionMode,
        session_id: &str,
        context: &SessionContext,
        input: &SessionInput,
        document: Option<&Value>,
        provider: &ProviderRequest,
    ) -> Result<Vec<Value>, SessionError> {
        let media_bytes = super::history::media_share(provider.max_request_bytes);
        let loaded = match (mode, &self.history) {
            (SessionMode::New, _) => None,
            (_, Some(history)) => {
                let budget = history_budget(document);
                let compacted = if let Some(writer) = &self.history_writer {
                    history
                        .load_compacted_prompt(
                            writer.clone(),
                            session_id,
                            budget,
                            media_bytes,
                            input.clone(),
                            provider.image_input.clone(),
                        )
                        .await
                        .map_err(|error| {
                            SessionError::new(SessionErrorCode::LoopStartFailed, error.to_string())
                        })?
                } else {
                    None
                };
                let loaded = match compacted {
                    Some(loaded) => loaded,
                    None => {
                        history
                            .load_prompt(
                                session_id,
                                budget,
                                media_bytes,
                                Some(input.clone()),
                                provider.image_input.clone(),
                            )
                            .await
                    }
                };
                if loaded.truncated {
                    tracing::info!(
                        event = "session.history_truncated",
                        session_id,
                        tokens = loaded.tokens,
                        "Stored history did not fit the run budget and was trimmed"
                    );
                }
                Some(loaded)
            }
            (_, None) => {
                tracing::warn!(
                    event = "session.history_unavailable",
                    session_id,
                    mode = ?mode,
                    "A continued run has no v3 history; using the submit snapshot"
                );
                None
            }
        };
        let mut prompt = if let Some(loaded) = loaded.filter(|history| history.resumed) {
            loaded.prompt
        } else {
            let opening = if mode != SessionMode::New && self.history.is_some() {
                super::context::continued_prompt(&[], input)
            } else {
                super::context::initial_prompt(context, input)
            };
            if let Some(history) = &self.history {
                history
                    .prepare_prompt(opening, media_bytes, provider.image_input.clone())
                    .await
                    .map_err(|error| {
                        SessionError::new(SessionErrorCode::LoopStartFailed, error.to_string())
                    })?
            } else {
                super::history::apply_media_budget(
                    None,
                    opening,
                    media_bytes,
                    provider.image_input.as_ref(),
                )
                .0
            }
        };
        if let Some(skills) = &context.retained_skills {
            super::context::retain_skill_history(&mut prompt, skills);
        }
        if let Some(reminder) = &context.runtime_reminder {
            prompt.push(super::context::runtime_reminder_message(reminder));
        }
        
        
        if let Some(snapshot) = context.flow["snapshot"]
            .as_str()
            .filter(|text| !text.is_empty())
        {
            prompt.push(super::context::runtime_reminder_message(snapshot));
        }
        Ok(prompt)
    }

    
    
    
    
    
    #[allow(clippy::too_many_arguments)]
    async fn admit(
        &self,
        session_id: &str,
        request_id: Option<&str>,
        run_id: Option<&str>,
        input: &SessionInput,
        persist: bool,
        run_document: Option<&Value>,
        epoch: Option<u64>,
        revision: Option<u64>,
    ) -> Result<AdmittedRun, SessionError> {
        if !persist {
            return Ok(AdmittedRun::transient());
        }
        let router = self.router.as_ref().ok_or_else(|| {
            SessionError::new(
                SessionErrorCode::AdmissionUnavailable,
                "a persisted submit needs the runtime store to admit its run",
            )
        })?;
        let Some(PersistedFields {
            document,
            request_id,
            run_id,
            epoch,
            revision,
        }) = persisted_fields(persist, request_id, run_id, run_document, epoch, revision)?
        else {
            return Ok(AdmittedRun::transient());
        };
        
        let lease = match document.pointer("/metadata/executionLease") {
            Some(lease) => ExecutionLease::decode(session_id, lease)
                .map(Some)
                .map_err(|error| {
                    SessionError::new(SessionErrorCode::InvalidRunDocument, error.to_string())
                })?,
            None => None,
        };
        let document_bytes = serde_json::to_vec(document).map_err(|error| {
            SessionError::new(
                SessionErrorCode::InvalidRunDocument,
                format!("run document: {error}"),
            )
        })?;
        
        
        let queue_item = match document.pointer("/metadata/runtime/queueItem") {
            Some(item) => serde_json::to_vec(item).map_err(|error| {
                SessionError::new(
                    SessionErrorCode::InvalidRunDocument,
                    format!("queued input: {error}"),
                )
            })?,
            None => Vec::new(),
        };
        let admission = router
            .admit_run_with_document(
                session_id,
                request_id,
                &submit_body_hash(session_id, request_id, run_id, input, document),
                run_id,
                epoch,
                revision,
                queue_item,
                document_bytes.clone(),
            )
            .await
            .map_err(admission_error)?;
        let activation =
            activate_admitted_run(router, request_id, &admission, &document_bytes).await;
        let snapshot = match activation {
            Ok(snapshot) => snapshot,
            Err(error) => {
                
                tracing::error!(
                    event = "session.activate_failed",
                    session_id = %session_id,
                    request_id,
                    run_id,
                    error_kind = crate::logging::error_kind(&error),
                    "Admitted run could not be activated; failing it"
                );
                PersistedRun {
                    router: Arc::clone(router),
                    session_id: session_id.to_owned(),
                    request_id: request_id.to_owned(),
                    run_id: run_id.to_owned(),
                    epoch: admission.epoch,
                    revision: admission.revision,
                }
                .finish(Some(document), &RunOutcome::failed(START_FAILED_REASON))
                .await;
                return Err(admission_error(error));
            }
        };
        Ok(AdmittedRun {
            lease,
            persisted: Some(PersistedRun {
                router: Arc::clone(router),
                session_id: session_id.to_owned(),
                request_id: request_id.to_owned(),
                run_id: run_id.to_owned(),
                epoch: snapshot.epoch,
                revision: snapshot.revision,
            }),
        })
    }

    
    pub(crate) async fn deliver_run_input(
        &self,
        session_id: &str,
        request_id: &str,
        input: RunInput,
    ) -> Result<bool, SessionError> {
        if request_id.is_empty()
            || request_id.len() > MAX_ID_BYTES
            || (input.user_input.is_none()
                && (input.message.trim().is_empty() || input.message.len() > 32 * 1024))
            || input.message.len() > 512 * 1024
            || input
                .run_id
                .as_ref()
                .is_some_and(|id| id.is_empty() || id.len() > MAX_ID_BYTES)
            || input
                .replace_key
                .as_ref()
                .is_some_and(|key| key.is_empty() || key.len() > MAX_ID_BYTES)
        {
            return Err(SessionError::new(
                SessionErrorCode::InvalidInput,
                "invalid run input",
            ));
        }
        let owner = self.state().sessions.get(session_id).cloned();
        let Some(SessionOwner::Running { loop_id }) = owner else {
            return Ok(false);
        };
        let mut parts = Vec::new();
        let mut record = None;
        if let Some(turn) = &input.user_input {
            let run_id = input.run_id.as_deref().ok_or_else(|| {
                SessionError::new(
                    SessionErrorCode::InvalidInput,
                    "user guidance requires a run id",
                )
            })?;
            let mut message = opening_message(session_id, run_id, None, turn).ok_or_else(|| {
                SessionError::new(SessionErrorCode::InvalidInput, "empty user guidance")
            })?;
            message["id"] = json!(format!("msg_steer_{request_id}"));
            message["metadata"]["requestId"] = json!(request_id);
            record = Some(message);
            parts = if turn.content_parts.is_empty() {
                vec![json!({"type":"text","text":turn.message})]
            } else if turn.content_parts.iter().all(|part| part["type"] == "text") {
                turn.content_parts.clone()
            } else {
                let (budget, image) =
                    self.loops
                        .run_input_media_policy(&loop_id)
                        .await
                        .map_err(|e| {
                            SessionError::new(SessionErrorCode::InvalidInput, e.to_string())
                        })?;
                let prompt = vec![json!({"role":"user","content":turn.content_parts})];
                let mut prepared = if let Some(history) = &self.history {
                    history
                        .prepare_prompt(prompt, budget, image)
                        .await
                        .map_err(|e| {
                            SessionError::new(SessionErrorCode::InvalidInput, e.to_string())
                        })?
                } else {
                    super::history::apply_media_budget(None, prompt, budget, image.as_ref()).0
                };
                prepared[0]["content"]
                    .as_array_mut()
                    .map(std::mem::take)
                    .unwrap_or_default()
            };
        }
        self.loops
            .deliver_run_input(&loop_id, session_id, request_id, input, parts, record)
            .await
            .map_err(|error| SessionError::new(SessionErrorCode::InvalidInput, error.to_string()))
    }

    
    
    
    
    
    
    
    
    
    pub(crate) fn update_policy(&self, session_id: &str, update: &SessionPolicyUpdate) -> bool {
        let shared = {
            let state = self.state();
            match state.sessions.get(session_id) {
                Some(SessionOwner::Running { loop_id }) => state
                    .drivers
                    .get(loop_id)
                    .map(|driver| Arc::clone(&driver.policy)),
                _ => None,
            }
        };
        let Some(policy) = shared else {
            return false;
        };
        policy
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .apply_update(update);
        true
    }

    /// End the run before waiting for its cancelled provider and tools to exit.
    pub(crate) async fn stop(&self, loop_id: &str) -> Result<(), SessionError> {
        validate_id("loopId", loop_id)?;
        let driver = self.state().drivers.get(loop_id).cloned();
        let mut persisted = true;
        if let Some(driver) = &driver {
            driver.cancel.cancel();
            if let Some(termination) = &driver.termination {
                let (outcome, settled) = termination
                    .terminal
                    .finish_recorded(
                        termination.recorder.as_ref(),
                        RunOutcome::interrupted(RUN_INTERRUPTED_REASON),
                    )
                    .await;
                if !settled && let Some(run) = &termination.terminal.run {
                    persisted =
                        !run.router
                            .snapshot(run.session_id.clone())
                            .await
                            .is_ok_and(|snapshot| {
                                snapshot.active_run_id.as_deref() == Some(run.run_id.as_str())
                            });
                }
                let scope_generation = self
                    .tool_host
                    .as_ref()
                    .and_then(|host| host.generation_snapshot(&termination.session_id));
                release_run(
                    &self.state,
                    &termination.session_id,
                    loop_id,
                    termination.request_id.as_deref(),
                    &outcome,
                    settled,
                );
                if settled && let Some(generation) = scope_generation {
                    self.release_tool_host_after_idle(&termination.session_id, generation);
                }
            }
        }
        let loops = self.loops.clone();
        let loop_id = loop_id.to_owned();
        tokio::spawn(async move {
            if let Err(error) = loops.cancel(&loop_id).await {
                if !is_loop_gone(error.as_ref()) {
                    tracing::warn!(loop_id, error = %error, "Cancelled loop cleanup failed");
                }
            }
            if let Some(mut driver) = driver {
                if tokio::time::timeout(STOP_DRIVER_TIMEOUT, wait_for_driver(&mut driver.done))
                    .await
                    .is_err()
                {
                    tracing::warn!(loop_id, "Cancelled driver cleanup continues in background");
                }
            }
        });
        if !persisted {
            return Err(SessionError::new(
                SessionErrorCode::LoopStopFailed,
                "The cancelled run could not be persisted as stopped",
            ));
        }
        Ok(())
    }

    
    
    
    
    
    
    pub(crate) async fn answer_permission(
        &self,
        session_id: &str,
        request: SessionAnswerPermissionRequest,
    ) -> Result<SessionAnswerReceipt, SessionError> {
        validate_id("permissionId", &request.permission_id)?;
        let answer = PermissionAnswer {
            reply: request.reply,
            message: request.message,
        };
        let fingerprint = permissions::permission_fingerprint(answer.reply);
        match self.answers.resolve(
            AnswerKind::Permission,
            session_id,
            &request.permission_id,
            None,
            &fingerprint,
        ) {
            AnswerResolution::Fresh { meta, sender } => {
                self.settle_permission(&meta, &answer).await;
                
                let _ = sender.send(AnswerPayload::Permission(answer));
                tracing::info!(
                    event = "session.permission_answered",
                    session_id,
                    permission_id = %meta.answer_id,
                    run_id = %meta.run_id,
                    reply = %fingerprint,
                    "Permission request answered"
                );
                Ok(answer_receipt(session_id, &meta, true, false))
            }
            AnswerResolution::Replayed { meta } => {
                Ok(answer_receipt(session_id, &meta, false, true))
            }
            AnswerResolution::Conflict => Err(SessionError::new(
                SessionErrorCode::RequestConflict,
                format!(
                    "permission {} was already answered with a different reply",
                    request.permission_id
                ),
            )),
            AnswerResolution::RevisionMismatch { .. } => Err(SessionError::new(
                SessionErrorCode::InvalidCommand,
                "a permission answer carries no revision",
            )),
            AnswerResolution::Unknown => Err(SessionError::new(
                SessionErrorCode::PermissionNotPending,
                format!(
                    "permission {} is not waiting for an answer",
                    request.permission_id
                ),
            )),
        }
    }

    
    
    
    
    pub(crate) async fn answer_interaction(
        &self,
        session_id: &str,
        request: SessionAnswerInteractionRequest,
    ) -> Result<SessionAnswerReceipt, SessionError> {
        validate_id("interactionId", &request.interaction_id)?;
        let fingerprint = permissions::interaction_fingerprint(&request.reply);
        match self.answers.resolve(
            AnswerKind::Interaction,
            session_id,
            &request.interaction_id,
            request.revision,
            &fingerprint,
        ) {
            AnswerResolution::Fresh { meta, sender } => {
                self.settle_interaction(&meta, &request.reply).await;
                let _ = sender.send(AnswerPayload::Interaction(request.reply));
                tracing::info!(
                    event = "session.interaction_answered",
                    session_id,
                    interaction_id = %meta.answer_id,
                    run_id = %meta.run_id,
                    "Interaction form answered"
                );
                Ok(answer_receipt(session_id, &meta, true, false))
            }
            AnswerResolution::Replayed { meta } => {
                Ok(answer_receipt(session_id, &meta, false, true))
            }
            AnswerResolution::Conflict => Err(SessionError::new(
                SessionErrorCode::RequestConflict,
                format!(
                    "interaction {} was already answered with a different reply",
                    request.interaction_id
                ),
            )),
            AnswerResolution::RevisionMismatch { expected, actual } => Err(SessionError::new(
                SessionErrorCode::StaleRevision,
                format!(
                    "interaction revision {expected} does not match the parked form's revision {actual}"
                ),
            )),
            AnswerResolution::Unknown => Err(SessionError::new(
                SessionErrorCode::InteractionNotPending,
                format!(
                    "interaction {} is not waiting for an answer",
                    request.interaction_id
                ),
            )),
        }
    }

    
    
    
    
    
    
    async fn settle_permission(&self, meta: &PendingMeta, answer: &PermissionAnswer) {
        let Some(router) = &self.router else {
            return;
        };
        let payload = json!({
            "id": meta.answer_id,
            "reply": answer.reply.as_str(),
            "message": answer.message,
        });
        let receipt = match self
            .control_at_fence(
                router,
                &meta.session_id,
                &format!("permission-reply:{}", meta.answer_id),
                "permission_reply",
                &payload,
            )
            .await
        {
            Ok(receipt) => receipt,
            Err(error) => {
                tracing::warn!(
                    event = "session.permission_answer_unpersisted",
                    session_id = %meta.session_id,
                    permission_id = %meta.answer_id,
                    code = %error.code,
                    error = %error,
                    "Permission answer was not persisted; the run continues"
                );
                return;
            }
        };
        self.append_control_history(
            &meta.session_id,
            &format!("permission-reply-history:{}", meta.answer_id),
            &receipt,
        )
        .await;
        if answer.reply == PermissionReply::Reject {
            self.restore_rejected_run(router, meta).await;
        }
    }

    
    
    
    
    
    
    
    async fn restore_rejected_run(&self, router: &SessionShardRouter, meta: &PendingMeta) {
        let run_patch = json!({
            "runId": meta.run_id,
            "patch": {"status": "running", "completedAt": Value::Null, "stopReason": Value::Null},
        });
        if let Err(error) = self
            .control_at_fence(
                router,
                &meta.session_id,
                &format!("permission-reject-run:{}", meta.answer_id),
                "run_patch",
                &run_patch,
            )
            .await
        {
            tracing::warn!(
                event = "session.permission_reject_run_restore_failed",
                session_id = %meta.session_id,
                permission_id = %meta.answer_id,
                code = %error.code,
                error = %error,
                "Denied run could not be restored for its terminal write"
            );
        }
        let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        let session_patch = json!({
            "patch": {
                "status": "running",
                "activeRunId": meta.run_id,
                "pendingResumeToken": Value::Null,
                "blockedReason": Value::Null,
                "completedAt": Value::Null,
                "resultSummary": Value::Null,
                "updatedAt": now,
            },
        });
        if let Err(error) = self
            .control_at_fence(
                router,
                &meta.session_id,
                &format!("permission-reject-session:{}", meta.answer_id),
                "session_patch",
                &session_patch,
            )
            .await
        {
            tracing::warn!(
                event = "session.permission_reject_session_restore_failed",
                session_id = %meta.session_id,
                permission_id = %meta.answer_id,
                code = %error.code,
                error = %error,
                "Denied run's session could not be restored for its terminal write"
            );
        }
    }

    
    
    async fn settle_interaction(&self, meta: &PendingMeta, reply: &Value) {
        let Some(router) = &self.router else {
            return;
        };
        let revision = reply["revision"].as_u64().unwrap_or(1);
        let payload = json!({
            "id": meta.answer_id,
            "revision": revision,
            "reply": reply,
        });
        let receipt = match self
            .control_at_fence(
                router,
                &meta.session_id,
                &format!("interaction-reply:{}", meta.answer_id),
                "interaction_reply",
                &payload,
            )
            .await
        {
            Ok(receipt) => receipt,
            Err(error) => {
                tracing::warn!(
                    event = "session.interaction_answer_unpersisted",
                    session_id = %meta.session_id,
                    interaction_id = %meta.answer_id,
                    code = %error.code,
                    error = %error,
                    "Interaction answer was not persisted; the run continues"
                );
                return;
            }
        };
        self.append_control_history(
            &meta.session_id,
            &format!("interaction-reply-history:{}", meta.answer_id),
            &receipt,
        )
        .await;
        let cancelled = reply["action"].as_str() == Some("cancel");
        let (operation, request_id) = if cancelled {
            (
                "interaction_cancel",
                format!("interaction-cancel:{}", meta.answer_id),
            )
        } else {
            (
                "interaction_consume",
                format!("interaction-consume:{}", meta.answer_id),
            )
        };
        match self
            .control_at_fence(
                router,
                &meta.session_id,
                &request_id,
                operation,
                &json!({"id": meta.answer_id}),
            )
            .await
        {
            Ok(receipt) => {
                self.append_control_history(
                    &meta.session_id,
                    &format!("{operation}-history:{}", meta.answer_id),
                    &receipt,
                )
                .await;
            }
            Err(error) => tracing::warn!(
                event = "session.interaction_consume_failed",
                session_id = %meta.session_id,
                interaction_id = %meta.answer_id,
                operation,
                code = %error.code,
                error = %error,
                "Interaction answer was stored but not consumed"
            ),
        }
    }

    
    
    
    
    
    async fn control_at_fence(
        &self,
        router: &SessionShardRouter,
        session_id: &str,
        request_id: &str,
        operation: &str,
        payload: &Value,
    ) -> Result<ControlCommandReceipt, SessionError> {
        let bytes = serde_json::to_vec(payload).map_err(|error| {
            SessionError::new(
                SessionErrorCode::InvalidCommand,
                format!("{operation} payload: {error}"),
            )
        })?;
        for _ in 0..3 {
            let snapshot = router
                .snapshot(session_id.to_owned())
                .await
                .map_err(admission_error)?;
            match router
                .control_command(
                    session_id.to_owned(),
                    request_id.to_owned(),
                    snapshot.epoch,
                    snapshot.revision,
                    operation.to_owned(),
                    bytes.clone(),
                )
                .await
            {
                Ok(receipt) => return Ok(receipt),
                Err(RuntimeError::RevisionConflict { .. }) => continue,
                Err(error) => return Err(admission_error(error)),
            }
        }
        Err(SessionError::new(
            SessionErrorCode::AdmissionFailed,
            format!("{operation}: session revision kept moving"),
        ))
    }

    
    
    
    
    async fn append_control_history(
        &self,
        session_id: &str,
        request_id: &str,
        receipt: &ControlCommandReceipt,
    ) {
        let Some(history) = &self.history_writer else {
            return;
        };
        let Some(event) = receipt.event.as_ref() else {
            return;
        };
        let payload: Value = serde_json::from_slice(&event.payload).unwrap_or(Value::Null);
        let objects = permissions::control_event_history_objects(&payload);
        if objects.is_empty() {
            return;
        }
        let body = match serde_json::to_vec(&json!({"objects": objects})) {
            Ok(body) => body,
            Err(error) => {
                tracing::warn!(
                    event = "session.control_history_encode_failed",
                    session_id,
                    error = %error,
                    "Could not encode a control history entity"
                );
                return;
            }
        };
        if let Err(error) = history
            .command_async(
                session_id.to_owned(),
                request_id.to_owned(),
                "append_entities".to_owned(),
                body,
            )
            .await
        {
            tracing::warn!(
                event = "session.control_history_failed",
                session_id,
                error = %error,
                "Could not publish a control history entity"
            );
        }
    }

    
    
    
    
    
    
    
    
    async fn refence_queued(&self, request: &mut SessionSubmitRequest) -> Result<(), SessionError> {
        if !request.persist {
            return Ok(());
        }
        let router = self.router.as_ref().ok_or_else(|| {
            SessionError::new(
                SessionErrorCode::AdmissionUnavailable,
                "a persisted queued submit needs the runtime store to admit its run",
            )
        })?;
        let snapshot = router
            .snapshot(request.session_id.clone())
            .await
            .map_err(admission_error)?;
        request.epoch = Some(snapshot.epoch);
        request.revision = Some(snapshot.revision);
        Ok(())
    }

    
    
    
    
    
    
    
    
    
    
    async fn abandon_queued(
        &self,
        session_id: &str,
        request: Option<&SessionSubmitRequest>,
        request_id: Option<&str>,
        reason: &str,
    ) {
        let settled = match request {
            Some(request) => self.settle_abandoned_run(request, reason).await,
            None => false,
        };
        if settled {
            self.fail_queued(session_id, request_id);
        } else {
            self.forget_queued(session_id, request_id);
        }
    }

    
    
    
    
    
    
    async fn settle_abandoned_run(&self, request: &SessionSubmitRequest, reason: &str) -> bool {
        if !request.persist {
            return true;
        }
        let (Some(router), Some(request_id), Some(run_id), Some(document)) = (
            self.router.as_ref(),
            request.request_id.as_deref(),
            request.run_id.as_deref(),
            request.run_document.as_ref(),
        ) else {
            return false;
        };
        let document_bytes = match serde_json::to_vec(document) {
            Ok(bytes) => bytes,
            Err(error) => {
                tracing::error!(
                    event = "session.queued_run_settle_failed",
                    session_id = %request.session_id,
                    request_id,
                    run_id,
                    error = %error,
                    "Abandoned queued run has no usable document"
                );
                return false;
            }
        };
        let snapshot = match router.snapshot(request.session_id.clone()).await {
            Ok(snapshot) => snapshot,
            Err(error) => {
                tracing::error!(
                    event = "session.queued_run_settle_failed",
                    session_id = %request.session_id,
                    request_id,
                    run_id,
                    error = %error,
                    "Abandoned queued run cannot be settled without a session fence"
                );
                return false;
            }
        };
        let admission = match router
            .admit_run_with_document(
                &request.session_id,
                request_id,
                &submit_body_hash(
                    &request.session_id,
                    request_id,
                    run_id,
                    &request.input,
                    document,
                ),
                run_id,
                snapshot.epoch,
                snapshot.revision,
                Vec::new(),
                document_bytes.clone(),
            )
            .await
        {
            Ok(admission) => admission,
            Err(error) => {
                tracing::error!(
                    event = "session.queued_run_settle_failed",
                    session_id = %request.session_id,
                    request_id,
                    run_id,
                    error_kind = crate::logging::error_kind(&error),
                    "Abandoned queued run could not be admitted for its terminal record"
                );
                return false;
            }
        };
        let (epoch, revision) = match router
            .activate_run(
                request.session_id.clone(),
                request_id.to_owned(),
                document_bytes,
                admission.epoch,
                admission.revision,
            )
            .await
        {
            Ok(snapshot) => (snapshot.epoch, snapshot.revision),
            Err(error) => {
                tracing::warn!(
                    event = "session.queued_run_settle_activation_failed",
                    session_id = %request.session_id,
                    request_id,
                    run_id,
                    error_kind = crate::logging::error_kind(&error),
                    "Abandoned queued run finished at its admission fence"
                );
                (admission.epoch, admission.revision)
            }
        };
        PersistedRun {
            router: Arc::clone(router),
            session_id: request.session_id.clone(),
            request_id: request_id.to_owned(),
            run_id: run_id.to_owned(),
            epoch,
            revision,
        }
        .finish(Some(document), &RunOutcome::failed(reason))
        .await
    }

    
    
    
    
    fn fail_queued(&self, session_id: &str, request_id: Option<&str>) {
        let mut state = self.state();
        if matches!(state.sessions.get(session_id), Some(SessionOwner::Starting)) {
            state.sessions.remove(session_id);
        }
        if let Some(request_id) = request_id {
            state.submits.finished(request_id);
        }
    }

    
    
    
    
    fn forget_queued(&self, session_id: &str, request_id: Option<&str>) {
        let mut state = self.state();
        if matches!(state.sessions.get(session_id), Some(SessionOwner::Starting)) {
            state.sessions.remove(session_id);
        }
        if let Some(request_id) = request_id {
            state.submits.forget(request_id);
        }
    }

    
    async fn claim_next_queued(&self, session_id: &str) -> Option<QueuedSubmit> {
        let DrainedQueue { next, projection } = {
            let mut state = self.state();
            let drained = next_queued(&mut state, session_id);
            if drained.next.is_some() {
                state
                    .sessions
                    .insert(session_id.to_owned(), SessionOwner::Starting);
            }
            drained
        };
        if let Some(projection) = projection {
            self.record_queue_release(session_id, projection).await;
        }
        next
    }
}


#[derive(Default)]
struct DrainedQueue {
    
    next: Option<QueuedSubmit>,
    
    projection: Option<Value>,
}














fn release_run(
    state: &Mutex<EngineState>,
    session_id: &str,
    loop_id: &str,
    request_id: Option<&str>,
    outcome: &RunOutcome,
    settled: bool,
) -> DrainedQueue {
    let mut state = lock_state(state);
    state.drivers.remove(loop_id);
    if let Some(request_id) = request_id {
        if settled {
            state.submits.finished(request_id);
        } else {
            
            state.submits.forget(request_id);
        }
    }
    // A logically stopped driver can finish after another run already owns
    // this session. It must not drain that run's queue or release its slot.
    if !matches!(state.sessions.get(session_id), Some(SessionOwner::Running { loop_id: owner }) if owner == loop_id)
    {
        return DrainedQueue::default();
    }
    if !settled {
        if let Some(SessionOwner::Running { loop_id: owner }) = state.sessions.get(session_id)
            && owner == loop_id
        {
            state.sessions.remove(session_id);
        }
        drop_empty_queue(&mut state, session_id);
        return DrainedQueue::default();
    }
    if outcome.settled_normally() {
        let drained = next_queued(&mut state, session_id);
        if drained.next.is_some() {
            state
                .sessions
                .insert(session_id.to_owned(), SessionOwner::Starting);
            return drained;
        }
        if let Some(SessionOwner::Running { loop_id: owner }) = state.sessions.get(session_id)
            && owner == loop_id
        {
            state.sessions.remove(session_id);
        }
        drop_empty_queue(&mut state, session_id);
        return drained;
    }
    if let Some(SessionOwner::Running { loop_id: owner }) = state.sessions.get(session_id)
        && owner == loop_id
    {
        state.sessions.remove(session_id);
    }
    drop_empty_queue(&mut state, session_id);
    DrainedQueue::default()
}


fn pop_queued(state: &mut EngineState, session_id: &str) -> Option<PoppedRow> {
    let (next, revision) = {
        let queue = state.queues.get_mut(session_id)?;
        let next = queue.pop_front();
        (next, queue.state.revision)
    };
    if next.is_some()
        && state
            .queues
            .get(session_id)
            .is_some_and(SessionQueue::is_empty)
    {
        state.queues.remove(session_id);
        state.released.insert(session_id.to_owned(), revision);
    }
    next
}


fn next_queued(state: &mut EngineState, session_id: &str) -> DrainedQueue {
    let mut popped = false;
    loop {
        match pop_queued(state, session_id) {
            Some(PoppedRow::Submit(submit)) => {
                return DrainedQueue {
                    next: Some(submit),
                    projection: Some(drained_projection(state, session_id)),
                };
            }
            Some(PoppedRow::Restored) => popped = true,
            None => break,
        }
    }
    if !popped {
        return DrainedQueue::default();
    }
    DrainedQueue {
        next: None,
        projection: Some(drained_projection(state, session_id)),
    }
}


fn drained_projection(state: &EngineState, session_id: &str) -> Value {
    let queue = state.queues.get(session_id).map(|queue| &queue.state);
    let revision = queue
        .map(|queue| queue.revision)
        .or_else(|| state.released.get(session_id).copied())
        .unwrap_or_default();
    queue_projection(queue, revision)
}

fn drop_empty_queue(state: &mut EngineState, session_id: &str) {
    if state
        .queues
        .get(session_id)
        .is_some_and(SessionQueue::is_empty)
    {
        state.queues.remove(session_id);
    }
}


fn queued_item(id: &str, input: &SessionInput) -> Value {
    let mut item = json!({
        "id": id,
        "enqueuedAt": chrono::Utc::now().to_rfc3339(),
        "message": input.message,
        "contentParts": reference_parts(&input.content_parts),
    });
    if let Some(model) = &input.model {
        item["model"] = Value::String(model.clone());
    }
    if let Some(effort) = &input.reasoning_effort {
        item["reasoningEffort"] = Value::String(effort.clone());
    }
    item
}





fn queue_error(error: RuntimeError) -> SessionError {
    match error {
        RuntimeError::RequestConflict => SessionError::new(
            SessionErrorCode::RequestConflict,
            "queued input identity is already present",
        ),
        RuntimeError::InvalidCommand(message)
            if message.contains("queue is full") || message.contains("byte budget") =>
        {
            SessionError::new(SessionErrorCode::InputQueueFull, message)
        }
        RuntimeError::InvalidCommand(message) => {
            SessionError::new(SessionErrorCode::InvalidInput, message)
        }
        other => SessionError::new(SessionErrorCode::InvalidInput, other.to_string()),
    }
}



fn derived_loop_id(request_id: &str) -> String {
    format!("aloop_{:x}", Sha256::digest(request_id.as_bytes()))
}









fn tail_entities(layout: &V3Layout, session_id: &str) -> Vec<Value> {
    tail_entities_with(layout, session_id, &BlobStore::new(layout))
}

fn tail_entities_with(
    layout: &V3Layout,
    session_id: &str,
    resolver: &dyn PayloadResolver,
) -> Vec<Value> {
    let Ok(directory) = layout.log_dir(session_id) else {
        return Vec::new();
    };
    let Ok(Some(log)) = LineLog::open_existing(&directory) else {
        return Vec::new();
    };
    let size = log
        .log_path()
        .metadata()
        .map(|meta| meta.len())
        .unwrap_or(0);
    let budget = TailRestore::new(resolver);
    let mut entities = Vec::new();
    if let Err(error) = log.for_each_from(size.saturating_sub(TAIL_WINDOW_BYTES), |_, frame| {
        if let Some(entity) = history_entity(&frame, &budget) {
            entities.push(entity);
        }
        Ok(())
    }) {
        tracing::warn!(
            event = "session.tail_unreadable",
            session_id,
            error = %error,
            "Session log tail could not be read; restart recovery skips it"
        );
    }
    budget.report(session_id);
    entities
}


struct TailRestore<'a> {
    resolver: &'a dyn PayloadResolver,
    remaining: Cell<usize>,
    skipped: Cell<usize>,
}

impl<'a> TailRestore<'a> {
    fn new(resolver: &'a dyn PayloadResolver) -> Self {
        Self {
            resolver,
            remaining: Cell::new(TAIL_RESTORE_BYTES),
            skipped: Cell::new(0),
        }
    }

    
    fn report(&self, session_id: &str) {
        let skipped = self.skipped.get();
        if skipped > 0 {
            tracing::warn!(
                event = "session.tail_restore_budget",
                session_id,
                skipped,
                budget = TAIL_RESTORE_BYTES,
                "Session log tail exceeded its payload budget; the rest of it was skipped"
            );
        }
    }
}

impl PayloadResolver for TailRestore<'_> {
    fn resolve(&self, id: &BlobId) -> V3Result<Arc<[u8]>> {
        let bytes = self.resolver.resolve(id)?;
        let remaining = self.remaining.get();
        if bytes.len() > remaining {
            self.skipped.set(self.skipped.get() + 1);
            return Err(V3Error::Corrupt(format!(
                "tail restore budget of {TAIL_RESTORE_BYTES} bytes reached at blob {id}"
            )));
        }
        self.remaining.set(remaining - bytes.len());
        Ok(bytes)
    }
}


fn history_entity(frame: &crate::storage::v3::Frame, budget: &TailRestore<'_>) -> Option<Value> {
    if frame.t != KIND_OBJ {
        return None;
    }
    
    match frame.value["kind"].as_str() {
        Some(RUN_ENTITY_KIND) => {}
        Some(_) => return None,
        
        None => {}
    }
    let mut value = frame.value.clone();
    restore(budget, &mut value).ok()?;
    let value = match value {
        Value::String(text) => serde_json::from_str(&text).ok()?,
        value => value,
    };
    (value["kind"].as_str() == Some(RUN_ENTITY_KIND)).then_some(value)
}


fn persisted_run(layout: &V3Layout, session_id: &str, request_id: &str) -> Option<Value> {
    tail_entities(layout, session_id)
        .into_iter()
        .rev()
        .find_map(|entity| {
            (entity["kind"] == RUN_ENTITY_KIND
                && entity["value"]["metadata"]["runtime"]["requestId"].as_str() == Some(request_id))
            .then(|| entity["value"].clone())
        })
}


fn document_input_hash(document: Option<&Value>) -> Option<&str> {
    document?.pointer("/metadata/runtime/inputHash")?.as_str()
}


fn persisted_queue(layout: &V3Layout, session_id: &str) -> Option<Value> {
    let pointer = format!("/value{INPUT_QUEUE_POINTER}");
    tail_entities(layout, session_id)
        .into_iter()
        .rev()
        .find_map(|entity| entity.pointer(&pointer).cloned())
}


fn persisted_queue_document(layout: &V3Layout, session_id: &str) -> Option<Value> {
    let pointer = format!("/value{INPUT_QUEUE_POINTER}");
    tail_entities(layout, session_id)
        .into_iter()
        .rev()
        .find_map(|entity| {
            entity
                .pointer(&pointer)
                .is_some()
                .then(|| entity["value"].clone())
        })
}






fn record_queue_state(document: &mut Value, snapshot: Value) {
    let Some(fields) = document.as_object_mut() else {
        return;
    };
    {
        let metadata = fields.entry("metadata").or_insert_with(|| json!({}));
        let Some(metadata) = metadata.as_object_mut() else {
            return;
        };
        let runtime = metadata.entry("runtime").or_insert_with(|| json!({}));
        let Some(runtime) = runtime.as_object_mut() else {
            return;
        };
        runtime.insert("inputQueue".to_owned(), snapshot);
    }
    if serde_json::to_vec(document).is_ok_and(|bytes| bytes.len() > MAX_RUN_DOCUMENT_BYTES)
        && let Some(runtime) = document
            .pointer_mut("/metadata/runtime")
            .and_then(Value::as_object_mut)
    {
        runtime.remove("inputQueue");
    }
}


fn strip_queue_projection(document: &mut Value) {
    let Some(fields) = document.as_object_mut() else {
        return;
    };
    let emptied = {
        let Some(metadata) = fields.get_mut("metadata").and_then(Value::as_object_mut) else {
            return;
        };
        let Some(runtime) = metadata.get_mut("runtime").and_then(Value::as_object_mut) else {
            return;
        };
        runtime.remove("inputQueue");
        if runtime.is_empty() {
            metadata.remove("runtime");
        }
        metadata.is_empty()
    };
    if emptied {
        fields.remove("metadata");
    }
}


fn queue_projection(queue: Option<&QueueState>, revision: u64) -> Value {
    let mut items = Vec::new();
    let mut bytes = 0usize;
    for item in queue
        .map(|queue| queue.items.as_slice())
        .unwrap_or_default()
    {
        let size = serde_json::to_vec(item)
            .map(|bytes| bytes.len())
            .unwrap_or(usize::MAX);
        if bytes + size > INPUT_QUEUE_SNAPSHOT_BYTES {
            break;
        }
        bytes += size;
        items.push(item.clone());
    }
    json!({
        "items": items,
        "forceInjectItemId": queue.and_then(|queue| queue.force_inject_item_id.clone()),
        "revision": revision,
    })
}


fn restored_queue(snapshot: &Value) -> Option<QueueState> {
    let items = snapshot["items"].as_array()?;
    if items.is_empty() {
        return None;
    }
    let revision = snapshot["revision"].as_u64().unwrap_or_default();
    let mut queue = QueueState {
        revision,
        ..QueueState::default()
    };
    for item in items {
        
        if let Err(error) = queue.apply("enqueue", item) {
            tracing::warn!(
                event = "session.queue_row_rejected",
                error = %error,
                "A recorded input-queue row did not validate and was not restored"
            );
        }
    }
    if let Some(force) = snapshot["forceInjectItemId"].as_str()
        && queue.apply("force", &json!({"id": force})).is_err()
    {
        queue.force_inject_item_id = None;
    }
    queue.revision = revision;
    (!queue.items.is_empty()).then_some(queue)
}


fn lock_state(state: &Mutex<EngineState>) -> MutexGuard<'_, EngineState> {
    state
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}






async fn close_recorder(recorder: Option<&Arc<dyn RunRecorder>>, outcome: &RunOutcome) {
    let Some(recorder) = recorder else {
        return;
    };
    if let Err(error) = recorder
        .close_with(outcome.status(), outcome.reason())
        .await
    {
        tracing::error!(
            event = "session.record_close_failed",
            status = outcome.status(),
            error = %error,
            "Run recorder could not append the run's final entities"
        );
    }
}

async fn wait_for_driver(done: &mut watch::Receiver<bool>) {
    loop {
        if *done.borrow_and_update() {
            return;
        }
        if done.changed().await.is_err() {
            
            return;
        }
    }
}


fn is_loop_gone(error: &(dyn std::error::Error + 'static)) -> bool {
    error.to_string().starts_with("RUN_INTERRUPTED")
}


fn answer_receipt(
    session_id: &str,
    meta: &PendingMeta,
    resumed: bool,
    replayed: bool,
) -> SessionAnswerReceipt {
    SessionAnswerReceipt {
        session_id: session_id.to_owned(),
        run_id: meta.run_id.clone(),
        loop_id: meta.loop_id.clone(),
        resumed,
        replayed,
    }
}

fn admission_error(error: RuntimeError) -> SessionError {
    let code = match &error {
        RuntimeError::SessionBusy => SessionErrorCode::SessionBusy,
        RuntimeError::RequestConflict => SessionErrorCode::RequestConflict,
        RuntimeError::StaleEpoch { .. } => SessionErrorCode::StaleEpoch,
        RuntimeError::RevisionConflict { .. } => SessionErrorCode::StaleRevision,
        RuntimeError::ExecutionSuperseded(_) => SessionErrorCode::RunFinished,
        RuntimeError::SessionDeleted => SessionErrorCode::SessionDeleted,
        RuntimeError::ProjectionMissing => SessionErrorCode::SessionNotFound,
        
        RuntimeError::SessionUnavailable { .. } => SessionErrorCode::SessionUnavailable,
        RuntimeError::InvalidCommand(_) => SessionErrorCode::InvalidRunDocument,
        _ => SessionErrorCode::AdmissionFailed,
    };
    SessionError::new(code, error.to_string())
}







fn history_budget(document: Option<&Value>) -> usize {
    let metadata = document.and_then(|document| document.get("metadata"));
    metadata
        .and_then(|metadata| {
            ["inputBudget", "contextLimit"]
                .iter()
                .find_map(|key| metadata[*key].as_u64())
        })
        .filter(|budget| *budget > 0)
        .map(|budget| budget as usize)
        .unwrap_or(DEFAULT_HISTORY_TOKEN_BUDGET)
}



fn derived_run_id(request_id: Option<&str>) -> Result<String, SessionError> {
    let request_id = request_id.ok_or_else(|| {
        SessionError::new(
            SessionErrorCode::InvalidId,
            "a persisted submit requires a request id to derive its run id",
        )
    })?;
    let digest = Sha256::digest(request_id.as_bytes());
    Ok(format!("r_{}", hex_prefix(&digest, 16)))
}







fn submit_payload_hash(request: &SessionSubmitRequest, plan: &ToolPlan) -> String {
    let payload = json!({
        "sessionId": &request.session_id,
        "mode": request.mode,
        "input": &request.input,
        "tools": &request.tools,
        "epoch": request.epoch,
        "declaredTools": &plan.model_tools,
    });
    let digest = Sha256::digest(serde_json::to_vec(&payload).unwrap_or_default());
    hex_prefix(&digest, 32)
}



fn submit_body_hash(
    session_id: &str,
    request_id: &str,
    run_id: &str,
    input: &SessionInput,
    document: &Value,
) -> String {
    let mut document = document.clone();
    strip_queue_projection(&mut document);
    let mut digest = Sha256::new();
    for part in [session_id, request_id, run_id] {
        digest.update(part.as_bytes());
        digest.update([0]);
    }
    digest.update(serde_json::to_vec(input).unwrap_or_default());
    digest.update([0]);
    digest.update(serde_json::to_vec(&document).unwrap_or_default());
    hex_prefix(&digest.finalize(), 32)
}

fn hex_prefix(bytes: &[u8], count: usize) -> String {
    bytes
        .iter()
        .take(count)
        .map(|byte| format!("{byte:02x}"))
        .collect()
}








pub(crate) fn plan_tools(
    declared: &[ToolDescriptor],
    router: &ToolRouter,
) -> Result<ToolPlan, SessionError> {
    let mut routes = HashMap::new();
    let mut model_tools = Vec::new();
    let mut classes = HashMap::new();
    let mut idle_timeouts = HashMap::new();
    let mut seen = HashSet::new();
    for tool in declared {
        if tool.name.trim().is_empty() {
            return Err(SessionError::new(
                SessionErrorCode::InvalidTool,
                "a tool declaration has no name",
            ));
        }
        if !seen.insert(tool.name.clone()) {
            return Err(SessionError::new(
                SessionErrorCode::InvalidTool,
                format!("tool is declared more than once: {}", tool.name),
            ));
        }
        if tool.route == ToolRoute::Native && !router.owns_native(&tool.name) {
            return Err(SessionError::new(
                SessionErrorCode::InvalidToolRoute,
                format!(
                    "tool is declared for the native router but is not implemented here: {}",
                    tool.name
                ),
            ));
        }
        routes.insert(tool.name.clone(), tool.route);
        if let Some(idle) = tool.idle_timeout_ms {
            idle_timeouts.insert(tool.name.clone(), idle);
        }
        let native_access = router.native_access(&tool.name);
        let mutability = tool
            .mutability
            .map(ToolMutability::as_str)
            .map(str::to_owned)
            .or_else(|| native_access.map(|access| access.as_str().to_owned()))
            .unwrap_or_else(|| "write".to_owned());
        classes.insert(
            tool.name.clone(),
            ToolClass {
                category: tool
                    .category
                    .clone()
                    .unwrap_or_else(|| "context".to_owned()),
                mutability,
            },
        );
        let schema = if tool.model_schema.is_null() {
            &tool.input_schema
        } else {
            &tool.model_schema
        };
        model_tools.push(json!({
            "name": tool.name,
            "description": tool.description,
            "inputSchema": with_action_title(schema),
        }));
    }
    Ok(ToolPlan {
        model_tools,
        routes,
        classes,
        idle_timeouts,
    })
}



fn validate_protocol_version(version: u32) -> Result<(), SessionError> {
    if version == SESSION_PROTOCOL_VERSION {
        return Ok(());
    }
    Err(SessionError::new(
        SessionErrorCode::ProtocolVersionMismatch,
        format!(
            "protocolVersion {version} is not supported; this sidecar speaks {SESSION_PROTOCOL_VERSION}"
        ),
    ))
}




fn validate_ids(request: &SessionSubmitRequest) -> Result<(), SessionError> {
    validate_id("sessionId", &request.session_id)?;
    if let Some(run_id) = &request.run_id {
        validate_id("runId", run_id)?;
    }
    if let Some(request_id) = &request.request_id {
        validate_id("requestId", request_id)?;
    }
    Ok(())
}


fn validate_input(input: &SessionInput) -> Result<(), SessionError> {
    if let Some(model) = &input.model
        && (model.trim().is_empty() || model.len() > MAX_MODEL_BYTES)
    {
        return Err(SessionError::new(
            SessionErrorCode::InvalidInput,
            format!("input.model must contain 1 to {MAX_MODEL_BYTES} bytes"),
        ));
    }
    if let Some(effort) = &input.reasoning_effort
        && !REASONING_EFFORTS.contains(&effort.as_str())
    {
        return Err(SessionError::new(
            SessionErrorCode::InvalidInput,
            format!(
                "input.reasoningEffort must be one of {}",
                REASONING_EFFORTS.join(", ")
            ),
        ));
    }
    Ok(())
}

fn validate_id(label: &str, value: &str) -> Result<(), SessionError> {
    if value.is_empty() || value.len() > MAX_ID_BYTES {
        return Err(SessionError::new(
            SessionErrorCode::InvalidId,
            format!("{label} must contain 1 to {MAX_ID_BYTES} bytes"),
        ));
    }
    Ok(())
}


fn resolve_context_policy(
    context_policy: Option<ContextPolicy>,
    max_payload_bytes: Option<usize>,
) -> Result<Option<ContextPolicy>, SessionError> {
    let Some(mut policy) = context_policy else {
        return Ok(None);
    };
    if let Some(limit) = max_payload_bytes {
        policy.max_payload_bytes =
            Some(policy.max_payload_bytes.map_or(limit, |own| own.min(limit)));
    }
    policy.validate().map_err(|error| {
        SessionError::new(
            SessionErrorCode::InvalidInput,
            format!("invalid context policy: {error}"),
        )
    })?;
    Ok(Some(policy))
}


#[allow(clippy::too_many_arguments)]
fn build_loop_request(
    mut provider: ProviderRequest,
    input: &SessionInput,
    plan: &ToolPlan,
    session_id: &str,
    run_id: Option<&str>,
    request_id: Option<&str>,
    lease: Option<ExecutionLease>,
    initial_prompt: Vec<Value>,
    context_policy: Option<ContextPolicy>,
    max_payload_bytes: Option<usize>,
) -> Result<AgentLoopRequest, SessionError> {
    
    if let Some(model) = &input.model {
        provider.model = model.clone();
    }
    if let Some(effort) = &input.reasoning_effort {
        provider.reasoning_effort = Some(effort.clone());
    }
    if provider.prompt.is_empty() {
        provider.prompt = initial_prompt;
    }
    provider.tools = plan.model_tools.clone();
    let context_policy = resolve_context_policy(context_policy, max_payload_bytes)?;
    let runtime_binding = run_id.map(|run_id| RuntimeBinding {
        session_id: session_id.to_owned(),
        run_id: run_id.to_owned(),
    });
    Ok(AgentLoopRequest {
        provider,
        legacy_max_steps: None,
        runtime_binding,
        request_id: request_id.map(str::to_owned),
        context_policy,
        execution_context: lease,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::contracts::{Access, ApprovalMode, PermissionReply, SessionPolicy};
    use crate::session::recorder::{RecordError, RunRecord};
    use crate::session::run::COMPLETED_REASON;
    use crate::session::tools::{UnavailableRpcToolClient, native};
    use crate::storage::jsonl::hot::HotOps;
    use crate::storage::jsonl::store::JsonlStore;
    use crate::storage::v3::{V3Layout, V3StoreApi, runtime_root::V3RuntimeRoot};
    use serde_json::json;
    use std::sync::atomic::{AtomicBool, AtomicUsize};
    use tempfile::TempDir;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    fn router() -> ToolRouter {
        ToolRouter::with_rpc_names(
            native::tools(),
            Arc::new(UnavailableRpcToolClient),
            Vec::new(),
        )
    }

    
    
    
    
    
    fn v3_store(layout: &V3Layout, jsonl: &JsonlStore) -> Arc<crate::storage::v3::V3Store> {
        Arc::new(crate::storage::v3::V3Store::new(
            layout.clone(),
            jsonl.lock().clone(),
        ))
    }

    
    
    fn standalone_v3_store(layout: &V3Layout) -> Arc<crate::storage::v3::V3Store> {
        let lock =
            crate::storage::jsonl::lock::StoreLock::acquire(&layout.sidecar()).expect("store lock");
        Arc::new(crate::storage::v3::V3Store::new(
            layout.clone(),
            Arc::new(lock),
        ))
    }

    fn provider() -> ProviderRequest {
        serde_json::from_value(json!({"apiFormat": "openai", "model": "fixture"}))
            .expect("provider request")
    }

    fn policy() -> SessionPolicy {
        SessionPolicy {
            workspace_root: std::path::PathBuf::from("/workspace"),
            access: Access::WorkspaceWrite,
            approval: ApprovalMode::Never,
            ..SessionPolicy::default()
        }
    }

    fn context() -> SessionContext {
        SessionContext {
            system_prompt: "system".into(),
            prompt: vec![json!({"role": "user", "content": "earlier"})],
            ..SessionContext::default()
        }
    }

    fn input() -> SessionInput {
        SessionInput {
            message: "hello".into(),
            content_parts: Vec::new(),
            message_source: None,
            model: None,
            reasoning_effort: None,
            references: Vec::new(),
        }
    }

    fn input_with(message: &str) -> SessionInput {
        SessionInput {
            message: message.into(),
            ..input()
        }
    }

    fn image_part() -> Value {
        json!({
            "type": "image",
            "assetId": format!("asset_{}", "a".repeat(32)),
            "filename": "home.png",
            "mediaType": "image/png",
            "source": {"type": "base64", "data": "QUJD"},
        })
    }

    fn descriptor(name: &str) -> ToolDescriptor {
        ToolDescriptor {
            name: name.into(),
            description: format!("{name} tool"),
            input_schema: json!({"type": "object"}),
            model_schema: json!({"type": "object", "properties": {"x": {"type": "string"}}}),
            route: ToolRoute::Rpc,
            category: None,
            mutability: None,
            idle_timeout_ms: None,
        }
    }

    fn request(
        tools: &[ToolDescriptor],
        run_id: Option<&str>,
    ) -> Result<AgentLoopRequest, SessionError> {
        let plan = plan_tools(tools, &router())?;
        build_loop_request(
            provider(),
            &input(),
            &plan,
            "s_1",
            run_id,
            Some("submit:1"),
            None,
            crate::session::context::initial_prompt(&context(), &input()),
            None,
            None,
        )
    }

    fn tool_names(request: &AgentLoopRequest) -> Vec<&str> {
        request
            .provider
            .tools
            .iter()
            .filter_map(|tool| tool["name"].as_str())
            .collect()
    }

    #[test]
    fn empty_provider_prompt_is_seeded_with_context_and_input() {
        let built = request(&[], None).expect("loop request");
        assert_eq!(
            built.provider.prompt,
            vec![
                json!({"role": "user", "content": "earlier"}),
                json!({"role": "user", "content": "hello"}),
            ]
        );
        assert_eq!(built.request_id.as_deref(), Some("submit:1"));
        assert!(built.context_policy.is_none());
        assert!(built.runtime_binding.is_none());
    }

    #[test]
    fn a_supplied_provider_prompt_is_kept() {
        let mut supplied = provider();
        supplied.prompt = vec![json!({"role": "user", "content": "prebuilt"})];
        let plan = plan_tools(&[], &router()).expect("plan");
        let built = build_loop_request(
            supplied,
            &input(),
            &plan,
            "s_1",
            None,
            None,
            None,
            crate::session::context::initial_prompt(&context(), &input()),
            None,
            None,
        )
        .expect("loop request");
        assert_eq!(
            built.provider.prompt,
            vec![json!({"role": "user", "content": "prebuilt"})]
        );
    }

    #[test]
    fn an_empty_tool_list_advertises_nothing() {
        let plan = plan_tools(&[], &router()).expect("plan");
        assert!(plan.model_tools.is_empty(), "{:?}", plan.model_tools);
        assert!(plan.routes.is_empty());
    }

    #[test]
    fn a_declared_tool_is_routed_without_another_allowlist() {
        let plan = plan_tools(&[descriptor("mcp.demo")], &router()).expect("plan");
        assert_eq!(plan.routes.get("mcp.demo"), Some(&ToolRoute::Rpc));
    }

    #[test]
    fn native_tools_the_submit_did_not_declare_are_absent() {
        let plan = plan_tools(&[], &router()).expect("plan");
        assert!(plan.routes.is_empty());
        assert!(plan.model_tools.is_empty());
    }

    #[test]
    fn declared_tools_become_model_schemas() {
        let declared = [descriptor("mcp.demo")];
        let built = request(&declared, None).expect("loop request");
        let names = tool_names(&built);
        assert_eq!(names, ["mcp.demo"]);
        assert_eq!(
            built.provider.tools[0]["inputSchema"],
            with_action_title(&json!({"type": "object", "properties": {"x": {"type": "string"}}}))
        );
        assert_eq!(built.provider.tools[0]["description"], "mcp.demo tool");
    }

    #[test]
    fn native_tools_are_not_declared_twice() {
        let declared = [ToolDescriptor {
            route: ToolRoute::Native,
            ..descriptor("echo")
        }];
        let built = request(&declared, None).expect("loop request");
        let echoes = built
            .provider
            .tools
            .iter()
            .filter(|tool| tool["name"] == "echo")
            .count();
        assert_eq!(echoes, 1);
        assert_eq!(built.provider.tools[0]["description"], "echo tool");
    }

    #[test]
    fn only_declared_tools_reach_the_model() {
        let declared = [descriptor("echo")];
        let built = request(&declared, None).expect("loop request");
        assert_eq!(built.provider.tools.len(), 1);
        assert_eq!(built.provider.tools[0]["name"], "echo");
    }

    #[test]
    fn a_duplicate_declaration_is_a_contract_error() {
        let declared = [descriptor("echo"), descriptor("echo")];
        let error = request(&declared, None).expect_err("duplicate");
        assert_eq!(error.code, SessionErrorCode::InvalidTool);
    }

    #[test]
    fn a_native_route_for_an_unowned_name_is_rejected() {
        let declared = [ToolDescriptor {
            route: ToolRoute::Native,
            ..descriptor("mcp.demo")
        }];
        let error = request(&declared, None).expect_err("not native");
        assert_eq!(error.code, SessionErrorCode::InvalidToolRoute);
    }

    #[test]
    fn a_declared_rpc_route_keeps_a_native_name_with_the_host() {
        let declared = [descriptor("echo")];
        let plan = plan_tools(&declared, &router()).expect("plan");
        assert_eq!(plan.routes.get("echo"), Some(&ToolRoute::Rpc));
    }

    #[test]
    fn tool_classifications_come_from_the_declaration_then_the_native_router() {
        let declared = [
            ToolDescriptor {
                name: "bash".into(),
                category: Some("shell".into()),
                mutability: Some(ToolMutability::Write),
                ..descriptor("bash")
            },
            ToolDescriptor {
                route: ToolRoute::Native,
                ..descriptor("file.read")
            },
        ];
        let plan = plan_tools(&declared, &router()).expect("plan");
        let bash = plan.classes.get("bash").expect("declared class");
        assert_eq!(bash.category, "shell");
        assert_eq!(bash.mutability, "write");
        
        let read = plan.classes.get("file.read").expect("native class");
        assert_eq!(read.mutability, "read");
        assert!(!plan.is_read_only_safe("bash"));
        assert!(plan.is_read_only_safe("file.read"));
    }

    #[test]
    fn an_undeclared_rpc_mutability_is_treated_as_writing() {
        
        let plan = plan_tools(&[descriptor("bash")], &router()).expect("plan");
        assert!(!plan.is_read_only_safe("bash"));
        assert_eq!(
            plan.classes
                .get("bash")
                .map(|class| class.mutability.as_str()),
            Some("write")
        );
    }

    #[test]
    fn a_task_tool_keeps_its_registry_class_and_is_not_read_only_safe() {
        
        let declared = [ToolDescriptor {
            mutability: Some(ToolMutability::Task),
            category: Some("task".into()),
            ..descriptor("subagent.delegate")
        }];
        let plan = plan_tools(&declared, &router()).expect("plan");
        assert!(!plan.is_read_only_safe("subagent.delegate"));
        let class = plan.classes.get("subagent.delegate").expect("class");
        assert_eq!(class.mutability, "task");
        assert_eq!(class.category, "task");
    }

    #[test]
    fn persist_binds_the_session_and_run() {
        let built = request(&[], Some("r_1")).expect("loop request");
        let binding = built.runtime_binding.expect("runtime binding");
        assert_eq!(binding.session_id, "s_1");
        assert_eq!(binding.run_id, "r_1");
    }

    #[test]
    fn a_run_without_a_binding_stays_unbound() {
        let built = request(&[], None).expect("loop request");
        assert!(built.runtime_binding.is_none());
    }

    #[test]
    fn a_missing_run_id_is_derived_from_the_request_id() {
        let first = derived_run_id(Some("submit:1")).expect("run id");
        let second = derived_run_id(Some("submit:1")).expect("run id");
        assert_eq!(first, second, "a retry must mint the same run id");
        assert!(first.starts_with("r_"));
        assert_ne!(first, derived_run_id(Some("submit:2")).expect("run id"));
        assert_eq!(
            derived_run_id(None).expect_err("no request id").code,
            "INVALID_ID"
        );
    }

    #[test]
    fn a_per_submit_model_and_effort_override_reach_the_provider() {
        let mut input = input();
        input.model = Some("chosen".into());
        input.reasoning_effort = Some("high".into());
        let plan = plan_tools(&[], &router()).expect("plan");
        let built = build_loop_request(
            provider(),
            &input,
            &plan,
            "s_1",
            None,
            None,
            None,
            crate::session::context::initial_prompt(&context(), &input),
            None,
            None,
        )
        .expect("loop request");
        assert_eq!(built.provider.model, "chosen");
        assert_eq!(built.provider.reasoning_effort.as_deref(), Some("high"));
    }

    fn compaction_policy() -> ContextPolicy {
        ContextPolicy {
            context_limit: 200_000,
            input_limit: None,
            output_reserve: 16_000,
            keep_recent_messages: 6,
            max_payload_bytes: Some(900_000),
        }
    }

    #[test]
    fn a_submit_with_a_context_policy_reaches_the_loop_with_it() {
        let plan = plan_tools(&[], &router()).expect("plan");
        let built = build_loop_request(
            provider(),
            &input(),
            &plan,
            "s_1",
            Some("r_1"),
            Some("submit:1"),
            None,
            crate::session::context::initial_prompt(&context(), &input()),
            Some(compaction_policy()),
            Some(600_000),
        )
        .expect("loop request");

        let policy = built.context_policy.expect("the submit's policy");
        assert_eq!(policy.context_limit, 200_000);
        assert_eq!(policy.output_reserve, 16_000);
        assert_eq!(policy.keep_recent_messages, 6);
        assert_eq!(
            policy.max_payload_bytes,
            Some(600_000),
            "the submit's ceiling is the tighter one"
        );
    }

    #[test]
    fn a_submit_without_a_context_policy_keeps_compaction_off() {
        let built = request(&[], None).expect("loop request");
        assert!(built.context_policy.is_none());

        let plan = plan_tools(&[], &router()).expect("plan");
        let ceiling_only = build_loop_request(
            provider(),
            &input(),
            &plan,
            "s_1",
            None,
            None,
            None,
            Vec::new(),
            None,
            Some(600_000),
        )
        .expect("loop request");
        assert!(
            ceiling_only.context_policy.is_none(),
            "a ceiling without a policy must not enable compaction"
        );
    }

    #[test]
    fn an_invalid_context_policy_is_rejected_before_the_loop_starts() {
        let plan = plan_tools(&[], &router()).expect("plan");
        let invalid = ContextPolicy {
            context_limit: 10,
            ..compaction_policy()
        };
        let error = build_loop_request(
            provider(),
            &input(),
            &plan,
            "s_1",
            None,
            None,
            None,
            Vec::new(),
            Some(invalid),
            None,
        )
        .expect_err("invalid policy");
        assert_eq!(error.code, "INVALID_INPUT");
    }

    #[test]
    fn an_invalid_effort_or_empty_model_is_rejected() {
        let mut bad_effort = input();
        bad_effort.reasoning_effort = Some("maximal".into());
        assert_eq!(
            validate_input(&bad_effort).expect_err("effort").code,
            "INVALID_INPUT"
        );

        let mut bad_model = input();
        bad_model.model = Some("   ".into());
        assert_eq!(
            validate_input(&bad_model).expect_err("model").code,
            "INVALID_INPUT"
        );

        validate_input(&input()).expect("defaults are valid");
    }

    #[test]
    fn empty_and_oversized_identifiers_are_rejected() {
        let mut request = SessionSubmitRequest {
            session_id: String::new(),
            run_id: None,
            request_id: None,
            protocol_version: SESSION_PROTOCOL_VERSION,
            mode: SessionMode::New,
            input: input(),
            provider: provider(),
            policy: policy(),
            context: context(),
            tools: Vec::new(),
            persist: false,
            run_document: None,
            epoch: None,
            revision: None,
            context_policy: None,
            max_payload_bytes: None,
        };
        assert_eq!(
            validate_ids(&request).expect_err("empty").code,
            "INVALID_ID"
        );

        request.session_id = "s_1".into();
        request.run_id = Some(String::new());
        assert_eq!(
            validate_ids(&request).expect_err("empty run").code,
            "INVALID_ID"
        );

        request.run_id = None;
        request.request_id = Some("x".repeat(MAX_ID_BYTES + 1));
        assert_eq!(
            validate_ids(&request).expect_err("oversized request").code,
            "INVALID_ID"
        );

        request.request_id = Some("submit:1".into());
        validate_ids(&request).expect("valid identities");
    }

    #[test]
    fn an_unnamed_tool_declaration_is_rejected() {
        let mut unnamed = descriptor("echo");
        unnamed.name = "  ".into();
        let error = request(&[unnamed], None).expect_err("rejected");
        assert_eq!(error.code, SessionErrorCode::InvalidTool);
    }

    #[test]
    fn the_protocol_version_is_enforced() {
        validate_protocol_version(SESSION_PROTOCOL_VERSION).expect("current version");
        let error =
            validate_protocol_version(SESSION_PROTOCOL_VERSION + 1).expect_err("future version");
        assert_eq!(error.code, SessionErrorCode::ProtocolVersionMismatch);
        assert!(error.message.contains("protocolVersion 2"));
    }

    fn engine() -> SessionEngine {
        SessionEngine::new(AgentLoopManager::default(), Arc::new(router()))
    }

    fn receipt(run_id: &str) -> SessionSubmitReceipt {
        SessionSubmitReceipt {
            session_id: "s_1".into(),
            run_id: run_id.into(),
            loop_id: "aloop_1".into(),
            accepted: true,
            queued: false,
        }
    }

    fn empty_plan() -> ToolPlan {
        plan_tools(&[], &router()).expect("empty plan")
    }

    fn state_request(request_id: &str, run_id: &str, message: &str) -> SessionSubmitRequest {
        SessionSubmitRequest {
            session_id: "s_1".into(),
            run_id: Some(run_id.into()),
            request_id: Some(request_id.into()),
            protocol_version: SESSION_PROTOCOL_VERSION,
            mode: SessionMode::New,
            input: input_with(message),
            provider: provider(),
            policy: policy(),
            context: context(),
            tools: Vec::new(),
            persist: false,
            run_document: None,
            epoch: None,
            revision: None,
            context_policy: None,
            max_payload_bytes: None,
        }
    }

    fn reserve_transient(
        engine: &SessionEngine,
        request: &SessionSubmitRequest,
    ) -> Result<Reservation, SessionError> {
        engine.reserve(request, &empty_plan(), &request.run_id)
    }

    #[test]
    fn a_submit_while_the_first_run_starts_is_refused() {
        let engine = engine();
        let first = state_request("submit:1", "r_1", "first");
        assert!(matches!(
            reserve_transient(&engine, &first),
            Ok(Reservation::Start)
        ));
        let error = reserve_transient(&engine, &state_request("submit:2", "r_2", "second"))
            .expect_err("no loop to queue behind yet");
        assert_eq!(error.code, "SESSION_BUSY");
        assert!(error.message.contains("still starting"));
    }

    #[test]
    fn a_submit_while_the_session_runs_is_queued_once() {
        let engine = engine();
        let first = state_request("submit:1", "r_1", "first");
        assert!(matches!(
            reserve_transient(&engine, &first),
            Ok(Reservation::Start)
        ));
        engine.state().sessions.insert(
            "s_1".into(),
            SessionOwner::Running {
                loop_id: "aloop_1".into(),
            },
        );

        let second = state_request("submit:2", "r_2", "second");
        let receipt = match reserve_transient(&engine, &second).expect("queued") {
            Reservation::Queued(receipt) => receipt,
            _ => panic!("a running session must queue the submit"),
        };
        assert!(receipt.queued);
        assert!(receipt.accepted);
        assert_eq!(receipt.run_id, "r_2");
        assert_eq!(receipt.loop_id, "aloop_1");

        {
            let state = engine.state();
            let queue = state.queues.get("s_1").expect("queue");
            assert_eq!(queue.state.items.len(), 1);
            assert_eq!(queue.state.items[0]["id"], "submit:2");
            assert_eq!(queue.state.items[0]["message"], "second");
        }

        
        let replay = match reserve_transient(&engine, &second).expect("replay") {
            Reservation::Replay(receipt) => receipt,
            _ => panic!("a replayed request must not be queued again"),
        };
        assert_eq!(replay, receipt);
        assert_eq!(
            engine
                .state()
                .queues
                .get("s_1")
                .expect("queue")
                .state
                .items
                .len(),
            1
        );
    }

    #[test]
    fn a_full_queue_has_its_own_code_not_session_busy() {
        let engine = engine();
        engine.state().sessions.insert(
            "s_1".into(),
            SessionOwner::Running {
                loop_id: "aloop_1".into(),
            },
        );
        for index in 0..crate::runtime::input_queue::MAX_QUEUE {
            let request =
                state_request(&format!("submit:{index}"), &format!("r_{index}"), "queued");
            assert!(matches!(
                reserve_transient(&engine, &request),
                Ok(Reservation::Queued(_))
            ));
        }
        let error = reserve_transient(&engine, &state_request("submit:overflow", "r_x", "full"))
            .expect_err("queue is full");
        assert_eq!(error.code, SessionErrorCode::InputQueueFull);
    }

    #[test]
    fn an_empty_queued_input_is_rejected_without_leaving_a_queue() {
        let engine = engine();
        engine.state().sessions.insert(
            "s_1".into(),
            SessionOwner::Running {
                loop_id: "aloop_1".into(),
            },
        );
        let error = reserve_transient(&engine, &state_request("submit:2", "r_2", ""))
            .expect_err("an empty queued input is not a turn");
        assert_eq!(error.code, SessionErrorCode::InvalidInput);
        assert!(engine.state().queues.is_empty());
    }

    #[tokio::test]
    async fn an_inadmissible_persisted_submit_is_not_queued() {
        let engine = engine();
        engine.state().sessions.insert(
            "s_1".into(),
            SessionOwner::Running {
                loop_id: "aloop_1".into(),
            },
        );
        let mut request = state_request("submit:2", "r_2", "second");
        request.persist = true;
        request.epoch = Some(0);
        request.revision = Some(0);

        let error = engine.submit(request).await.expect_err("no run document");
        assert_eq!(error.code, SessionErrorCode::RunDocumentRequired);
        assert!(
            engine.state().queues.is_empty(),
            "an inadmissible submit must not be answered accepted"
        );
    }

    #[test]
    fn a_replayed_request_answers_with_the_first_receipt() {
        let engine = engine();
        let first = state_request("submit:1", "r_1", "first");
        assert!(matches!(
            reserve_transient(&engine, &first),
            Ok(Reservation::Start)
        ));
        {
            let mut state = engine.state();
            state.submits.accepted("submit:1", receipt("r_1"));
            state.sessions.insert(
                "s_1".into(),
                SessionOwner::Running {
                    loop_id: "aloop_1".into(),
                },
            );
        }
        let replay = match reserve_transient(&engine, &first).expect("replay") {
            Reservation::Replay(receipt) => receipt,
            _ => panic!("expected a replay"),
        };
        assert_eq!(replay.run_id, "r_1");
        assert_eq!(replay.loop_id, "aloop_1");
    }

    #[test]
    fn the_same_request_id_with_a_different_payload_is_a_conflict() {
        let engine = engine();
        let first = state_request("submit:1", "r_1", "first");
        assert!(matches!(
            reserve_transient(&engine, &first),
            Ok(Reservation::Start)
        ));
        {
            let mut state = engine.state();
            state.submits.accepted("submit:1", receipt("r_1"));
            state.sessions.insert(
                "s_1".into(),
                SessionOwner::Running {
                    loop_id: "aloop_1".into(),
                },
            );
        }
        
        let mut changed = first.clone();
        changed.input.message = "a different turn".into();
        let error = reserve_transient(&engine, &changed).expect_err("different payload");
        assert_eq!(error.code, SessionErrorCode::RequestConflict);
    }

    #[test]
    fn replaying_a_completed_request_is_a_conflict() {
        let engine = engine();
        let first = state_request("submit:1", "r_1", "first");
        assert!(matches!(
            reserve_transient(&engine, &first),
            Ok(Reservation::Start)
        ));
        engine.state().submits.finished("submit:1");
        let error = reserve_transient(&engine, &first).expect_err("conflict");
        assert_eq!(error.code, "REQUEST_ALREADY_COMPLETED");
    }

    #[test]
    fn a_rolled_back_submit_frees_its_session_and_request() {
        let engine = engine();
        let first = state_request("submit:1", "r_1", "first");
        assert!(matches!(
            reserve_transient(&engine, &first),
            Ok(Reservation::Start)
        ));
        engine.rollback("s_1", Some("submit:1"));
        assert!(matches!(
            reserve_transient(&engine, &first),
            Ok(Reservation::Start)
        ));
    }

    #[test]
    fn a_loop_is_driven_by_at_most_one_driver() {
        let mut driven = DrivenLoops::default();
        assert!(driven.insert("aloop_1"));
        assert!(!driven.insert("aloop_1"));
        assert!(driven.insert("aloop_2"));
    }

    #[test]
    fn the_delivered_loop_never_drives_twice_and_the_table_stays_bounded() {
        let mut submits = AcceptedSubmits::default();
        for index in 0..=SUBMIT_RETENTION {
            submits.begin(&format!("submit:{index}"), "payload".into());
            submits.accepted(&format!("submit:{index}"), receipt("r_1"));
        }
        assert_eq!(submits.by_request.len(), SUBMIT_RETENTION);
        assert!(!submits.by_request.contains_key("submit:0"));
        assert!(
            submits
                .by_request
                .contains_key(&format!("submit:{SUBMIT_RETENTION}"))
        );
    }

    #[tokio::test]
    async fn a_persisted_submit_without_the_runtime_store_fails_before_starting() {
        let engine = engine();
        let error = engine
            .admit(
                "s_1",
                Some("submit:1"),
                Some("r_1"),
                &input(),
                true,
                None,
                Some(0),
                Some(0),
            )
            .await
            .err()
            .expect("no store");
        assert_eq!(error.code, "ADMISSION_UNAVAILABLE");
    }

    #[tokio::test]
    async fn a_persisted_submit_without_a_run_document_is_refused() {
        let store = Arc::new(SessionShardRouter::new(1, 16).expect("router"));
        let engine =
            SessionEngine::new(AgentLoopManager::default(), Arc::new(router())).with_router(store);
        let error = engine
            .admit(
                "s_1",
                Some("submit:1"),
                Some("r_1"),
                &input(),
                true,
                None,
                Some(0),
                Some(0),
            )
            .await
            .err()
            .expect("no document");
        assert_eq!(error.code, "RUN_DOCUMENT_REQUIRED");

        let error = engine
            .admit(
                "s_1",
                Some("submit:1"),
                Some("r_1"),
                &input(),
                true,
                Some(&json!({"id": "r_1"})),
                None,
                None,
            )
            .await
            .err()
            .expect("no fence");
        assert_eq!(error.code, "INVALID_COMMAND");
    }

    #[test]
    fn an_unreadable_session_is_not_an_admission_failure() {
        
        let error = admission_error(RuntimeError::SessionUnavailable {
            kind: "corrupt".into(),
            detail: "torn block".into(),
        });
        assert_eq!(error.code, SessionErrorCode::SessionUnavailable);
        assert_eq!(error.code.as_str(), "session_unavailable");
        assert!(error.message.contains("torn block"), "{}", error.message);
    }

    #[test]
    fn a_stop_that_names_no_local_loop_is_idempotent() {
        let gone: Box<dyn std::error::Error + Send + Sync> =
            "RUN_INTERRUPTED: execution is no longer available".into();
        assert!(is_loop_gone(gone.as_ref()));
        let other: Box<dyn std::error::Error + Send + Sync> = "agent loop capacity reached".into();
        assert!(!is_loop_gone(other.as_ref()));
    }

    #[tokio::test]
    async fn stopping_a_loop_that_is_already_gone_succeeds() {
        let engine = engine();
        engine
            .stop("aloop_missing")
            .await
            .expect("a stop without a loop is already done");
    }

    #[test]
    fn engine_holds_the_router_it_was_given() {
        let tools = Arc::new(router());
        let engine = SessionEngine::new(AgentLoopManager::default(), Arc::clone(&tools))
            .with_recorder(Arc::new(NullRecorder));
        assert!(Arc::ptr_eq(&engine.tools, &tools));
        assert_eq!(engine.tools.names(), tools.names());
    }

    
    struct PersistedRuntime {
        engine: SessionEngine,
        router: Arc<SessionShardRouter>,
        store: Arc<HotOps>,
        _dir: TempDir,
    }

    async fn persisted_runtime_with(recorder: Arc<dyn RunRecorder>) -> PersistedRuntime {
        let dir = tempfile::tempdir().expect("temp dir");
        let store = Arc::new(HotOps::new(Arc::new(
            JsonlStore::open(dir.path()).expect("open store"),
        )));
        let store_router =
            Arc::new(SessionShardRouter::with_store(1, 16, Arc::clone(&store)).expect("router"));
        let loops =
            AgentLoopManager::new(Some(Arc::clone(&store))).with_router(Arc::clone(&store_router));
        let engine = SessionEngine::new(loops, Arc::new(router()))
            .with_router(Arc::clone(&store_router))
            .with_recorder(recorder);
        let seed = serde_json::to_vec(&json!({
            "id": "s_1",
            "projectId": "p",
            "status": "queued",
            "updatedAt": "2026-11-17",
        }))
        .expect("seed");
        store_router
            .ui_snapshot("s_1".into(), Some(seed))
            .await
            .expect("seed session");
        PersistedRuntime {
            engine,
            router: store_router,
            store,
            _dir: dir,
        }
    }

    async fn persisted_runtime() -> PersistedRuntime {
        persisted_runtime_with(Arc::new(NullRecorder)).await
    }

    async fn persisted_request(
        runtime: &PersistedRuntime,
        request_id: &str,
        run_id: &str,
    ) -> SessionSubmitRequest {
        persisted_scoped_request(runtime, None, request_id, run_id, input()).await
    }

    
    
    async fn persisted_scoped_request(
        runtime: &PersistedRuntime,
        base_url: Option<&str>,
        request_id: &str,
        run_id: &str,
        input: SessionInput,
    ) -> SessionSubmitRequest {
        let snapshot = runtime.router.snapshot("s_1").await.expect("snapshot");
        let mut provider = provider();
        if let Some(base_url) = base_url {
            provider.base_url = Some(base_url.to_owned());
        }
        SessionSubmitRequest {
            session_id: "s_1".into(),
            run_id: Some(run_id.into()),
            request_id: Some(request_id.into()),
            protocol_version: SESSION_PROTOCOL_VERSION,
            mode: SessionMode::New,
            input,
            provider,
            policy: policy(),
            context: context(),
            tools: Vec::new(),
            persist: true,
            run_document: Some(json!({
                "id": run_id,
                "sessionId": "s_1",
                "status": "queued",
                "startedAt": "2026-11-17T00:00:00.000Z",
                "metadata": {
                    "executionLease": {
                        "sessionId": "s_1",
                        "runId": run_id,
                        "epoch": "1",
                        "hostId": "host:1"
                    }
                }
            })),
            epoch: Some(snapshot.epoch),
            revision: Some(snapshot.revision),
            context_policy: None,
            max_payload_bytes: None,
        }
    }

    
    const TOOL_CALL_SSE: &str = r#"data: {"object":"chat.completion.chunk","id":"chatcmpl-tool","model":"fixture","choices":[{"index":0,"delta":{"role":"assistant","tool_calls":[{"index":0,"id":"call_echo","type":"function","function":{"name":"echo","arguments":"{\"text\":\"hi\"}"}}]},"finish_reason":null}]}

data: {"object":"chat.completion.chunk","id":"chatcmpl-tool","model":"fixture","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}

data: [DONE]

"#;
    const TEXT_SSE: &str = r#"data: {"object":"chat.completion.chunk","id":"chatcmpl-text","model":"fixture","choices":[{"index":0,"delta":{"role":"assistant","content":"all done"},"finish_reason":null}]}

data: {"object":"chat.completion.chunk","id":"chatcmpl-text","model":"fixture","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}

data: [DONE]

"#;

    
    
    const FILE_READ_SSE: &str = r#"data: {"object":"chat.completion.chunk","id":"chatcmpl-read","model":"fixture","choices":[{"index":0,"delta":{"role":"assistant","tool_calls":[{"index":0,"id":"call_read","type":"function","function":{"name":"file.read","arguments":"{\"path\":\"hello.txt\"}"}}]},"finish_reason":null}]}

data: {"object":"chat.completion.chunk","id":"chatcmpl-read","model":"fixture","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}

data: [DONE]

"#;

    
    async fn read_http_request(socket: &mut tokio::net::TcpStream) -> Option<Vec<u8>> {
        let mut buffer = Vec::new();
        let mut chunk = [0u8; 4096];
        let body_start = loop {
            let read = socket.read(&mut chunk).await.ok()?;
            if read == 0 {
                return None;
            }
            buffer.extend_from_slice(&chunk[..read]);
            if let Some(index) = buffer.windows(4).position(|window| window == b"\r\n\r\n") {
                break index + 4;
            }
        };
        let headers = String::from_utf8_lossy(&buffer[..body_start]);
        let length = headers
            .lines()
            .find_map(|line| {
                let (name, value) = line.split_once(':')?;
                if !name.eq_ignore_ascii_case("content-length") {
                    return None;
                }
                value.trim().parse::<usize>().ok()
            })
            .unwrap_or(0);
        while buffer.len() < body_start + length {
            let read = socket.read(&mut chunk).await.ok()?;
            if read == 0 {
                return None;
            }
            buffer.extend_from_slice(&chunk[..read]);
        }
        Some(buffer[body_start..body_start + length].to_vec())
    }

    
    
    async fn scripted_provider() -> (
        String,
        Arc<AtomicUsize>,
        Arc<Mutex<Vec<Value>>>,
        tokio::task::JoinHandle<()>,
    ) {
        scripted_provider_with(TOOL_CALL_SSE).await
    }

    
    
    async fn scripted_provider_with(
        first_sse: &'static str,
    ) -> (
        String,
        Arc<AtomicUsize>,
        Arc<Mutex<Vec<Value>>>,
        tokio::task::JoinHandle<()>,
    ) {
        gated_scripted_provider(first_sse, TEXT_SSE, None).await
    }

    async fn gated_scripted_provider(
        first_sse: &'static str,
        later_sse: &'static str,
        first_reply: Option<Arc<tokio::sync::Notify>>,
    ) -> (
        String,
        Arc<AtomicUsize>,
        Arc<Mutex<Vec<Value>>>,
        tokio::task::JoinHandle<()>,
    ) {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind provider");
        let address = listener.local_addr().expect("provider address");
        let requests = Arc::new(AtomicUsize::new(0));
        let bodies = Arc::new(Mutex::new(Vec::new()));
        let count = Arc::clone(&requests);
        let served = Arc::clone(&bodies);
        let task = tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let count = Arc::clone(&count);
                let served = Arc::clone(&served);
                let first_reply = first_reply.clone();
                tokio::spawn(async move {
                    let Some(body) = read_http_request(&mut socket).await else {
                        return;
                    };
                    if let Ok(value) = serde_json::from_slice::<Value>(&body) {
                        served.lock().expect("provider bodies").push(value);
                    }
                    let index = count.fetch_add(1, Ordering::SeqCst);
                    if index == 0
                        && let Some(gate) = first_reply
                    {
                        gate.notified().await;
                    }
                    let sse = if index == 0 { first_sse } else { later_sse };
                    let response = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{sse}",
                        sse.len()
                    );
                    let _ = socket.write_all(response.as_bytes()).await;
                    let _ = socket.flush().await;
                    let _ = socket.shutdown().await;
                });
            }
        });
        (format!("http://{address}/v1"), requests, bodies, task)
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_relay_prompt_overflow_compacts_before_the_next_completion() {
        let rejected = r#"event: error
data: {"type":"error","code":"server_error","message":"prompt is too long: 1060729 tokens \u003e 902500 maximum","sequence_number":1}

"#;
        let success = r#"event: response.output_item.added
data: {"type":"response.output_item.added","output_index":0,"item":{"id":"msg1","type":"message","role":"assistant","content":[]}}

event: response.output_text.delta
data: {"type":"response.output_text.delta","output_index":0,"item_id":"msg1","content_index":0,"delta":"Summary received."}

event: response.output_item.done
data: {"type":"response.output_item.done","output_index":0,"item":{"id":"msg1","type":"message","role":"assistant","status":"completed","content":[{"type":"output_text","text":"Summary received.","annotations":[]}]}}

event: response.completed
data: {"type":"response.completed","response":{"usage":{"input_tokens":10,"output_tokens":3}}}

"#;
        let (base_url, _, bodies, task) = gated_scripted_provider(rejected, success, None).await;
        let runtime = persisted_runtime().await;
        let mut request = persisted_scoped_request(&runtime, Some(&base_url), "submit:overflow", "r_1", input()).await;
        request.provider.api_format = "openai-responses".into();
        request.context_policy = Some(compaction_policy());
        request.context.prompt = vec![
            json!({"role":"user","content":"Keep the requirement"}),
            json!({"role":"assistant","content":"Archived tool observations. ".repeat(1600)}),
        ];
        for _ in 0..3 {
            request.context.prompt.push(json!({"role":"user","content":"continue"}));
            request.context.prompt.push(json!({"role":"assistant","content":"recent update"}));
        }
        runtime.engine.submit(request).await.expect("submit");
        wait_for_run_finished(&runtime).await;
        task.abort();
        assert_eq!(session_view(&runtime.router).await["run"]["status"], "completed");
        let sent = bodies.lock().expect("requests");
        assert!(sent.len() >= 3, "expected a rejection, summary and completion; got {}", sent.len());
        assert!(sent[0].to_string().contains("Archived tool observations"));
        for body in &sent[1..sent.len() - 1] {
            assert!(body.to_string().contains("You maintain a conversation checkpoint."));
        }
        let repaired = sent.last().unwrap().to_string();
        assert!(!repaired.contains("Archived tool observations"));
        assert!(repaired.contains("Summary received.") && repaired.contains("Keep the requirement"));
    }

    #[tokio::test]
    async fn live_run_input_batches_in_one_step_without_opening_another_run() {
        for wake_on_finish in [true, false] {
            let gate = Arc::new(tokio::sync::Notify::new());
            let (base_url, requests, bodies, provider_task) =
                gated_scripted_provider(TEXT_SSE, TEXT_SSE, Some(gate.clone())).await;
            let v3 = v3_history_runtime().await;
            let history = v3.engine.history_writer.clone().expect("history writer");
            let runtime = PersistedRuntime {
                engine: v3.engine,
                router: v3.router,
                store: v3.ops,
                _dir: v3._dir,
            };
            let request = persisted_scoped_request(
                &runtime,
                Some(&base_url),
                "submit:notes",
                "r_1",
                input_with("original task"),
            )
            .await;
            runtime
                .engine
                .submit(request)
                .await
                .expect("submit accepted");
            tokio::time::timeout(Duration::from_secs(5), async {
                while requests.load(Ordering::SeqCst) == 0 {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            })
            .await
            .expect("provider is waiting before its first reply");

            let note = |run_id: &str, message: &str| RunInput {
                run_id: Some(run_id.into()),
                message: message.into(),
                user_input: None,
                replace_key: Some("graph-1".into()),
                wake_on_finish,
            };
            assert!(
                !runtime
                    .engine
                    .deliver_run_input("s_1", "foreign", note("other-run", "foreign input"))
                    .await
                    .unwrap()
            );
            assert!(
                runtime
                    .engine
                    .deliver_run_input("s_1", "older", note("r_1", "obsolete note"))
                    .await
                    .unwrap()
            );
            for _ in 0..2 {
                assert!(
                    runtime
                        .engine
                        .deliver_run_input("s_1", "newer", note("r_1", "current note"))
                        .await
                        .unwrap()
                );
            }
            if wake_on_finish {
                for _ in 0..2 {
                    let guidance = RunInput {
                        run_id: Some("r_1".into()),
                        message: String::new(),
                        user_input: Some(input_with("guide this same run")),
                        replace_key: None,
                        wake_on_finish: true,
                    };
                    assert!(
                        runtime
                            .engine
                            .deliver_run_input("s_1", "guide-1", guidance)
                            .await
                            .unwrap()
                    );
                }
            }
            gate.notify_one();
            wait_for_run_finished(&runtime).await;
            provider_task.abort();

            assert!(
                !runtime
                    .engine
                    .deliver_run_input("s_1", "late", note("r_1", "late message"))
                    .await
                    .unwrap()
            );
            let events = runtime.router.replay("s_1", 0).await.unwrap();
            assert_eq!(
                events
                    .iter()
                    .filter(|event| event.kind == "run_finished")
                    .count(),
                1
            );
            let messages = history_items(&history, "s_1", "list_messages").await;
            let guidance: Vec<_> = messages
                .iter()
                .filter(|m| m["metadata"]["requestId"] == "guide-1")
                .collect();
            assert_eq!(guidance.len(), usize::from(wake_on_finish));
            if let Some(message) = guidance.first() {
                assert_eq!(message["content"], "guide this same run");
                assert_eq!(message["role"], "user");
                assert_eq!(message["runId"], "r_1");
            }
            let bodies = bodies.lock().unwrap();
            assert_eq!(bodies.len(), if wake_on_finish { 2 } else { 1 });
            if wake_on_finish {
                let request = bodies[1].to_string();
                assert_eq!(request.matches("guide this same run").count(), 1);
                assert_eq!(request.matches("current note").count(), 1);
                assert!(!request.contains("obsolete note"));
                assert!(!request.contains("foreign input"));
                assert!(request.contains("original task"));
                assert!(request.contains("all done"));
            }
        }
    }

    
    struct RpcRun {
        runtime: PersistedRuntime,
        bodies: Arc<Mutex<Vec<Value>>>,
        provider_task: tokio::task::JoinHandle<()>,
        receipt: SessionSubmitReceipt,
        
        history: Arc<dyn HistoryService>,
    }

    
    
    async fn start_rpc_file_read(
        rpc: Arc<dyn crate::session::tools::RpcToolClient>,
        workspace_root: std::path::PathBuf,
    ) -> RpcRun {
        
        start_rpc_file_read_with_idle(rpc, workspace_root, Duration::from_millis(50)).await
    }

    async fn start_rpc_file_read_with_idle(
        rpc: Arc<dyn crate::session::tools::RpcToolClient>,
        workspace_root: std::path::PathBuf,
        idle_release: Duration,
    ) -> RpcRun {
        let (base_url, _requests, bodies, provider_task) =
            scripted_provider_with(FILE_READ_SSE).await;
        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        let store_root = data.path().join("v3").join("runtime-sidecar").join("jsonl");
        let jsonl = Arc::new(JsonlStore::open(&store_root).expect("history store"));
        let v3 = v3_store(&layout, &jsonl);
        let ops = Arc::new(HotOps::new(Arc::new(V3RuntimeRoot::open(Arc::clone(&v3)))));
        let store_router =
            Arc::new(SessionShardRouter::with_store(1, 16, Arc::clone(&ops)).expect("router"));
        let seed = json!({
            "id": "s_1",
            "projectId": "p_rpc",
            "status": "queued",
            "updatedAt": "2026-11-17T00:00:00.000Z",
        });
        store_router
            .ui_snapshot(
                "s_1".into(),
                Some(serde_json::to_vec(&seed).expect("seed json")),
            )
            .await
            .expect("seed session");
        let loops =
            AgentLoopManager::new(Some(Arc::clone(&ops))).with_router(Arc::clone(&store_router));
        let history = Arc::new(crate::storage::jsonl::history::HistoryOps::with_engine(
            jsonl,
            crate::storage::jsonl::history::Engine::V3(v3),
        ));
        let engine = SessionEngine::new(
            loops,
            Arc::new(ToolRouter::new(native::tools(), Arc::clone(&rpc))),
        )
        .with_router(Arc::clone(&store_router))
        .with_history_writer(Some(Arc::clone(&history) as Arc<dyn HistoryService>))
        .with_tool_host(Arc::new(
            ToolHostSessions::new(rpc).with_idle_release(idle_release),
        ));
        let snapshot = store_router.snapshot("s_1").await.expect("snapshot");
        let request = SessionSubmitRequest {
            session_id: "s_1".into(),
            run_id: Some("r_1".into()),
            request_id: Some("submit:rpc".into()),
            protocol_version: SESSION_PROTOCOL_VERSION,
            mode: SessionMode::New,
            input: SessionInput {
                message: "please read hello.txt".into(),
                content_parts: Vec::new(),
                message_source: None,
                model: None,
                reasoning_effort: None,
                references: Vec::new(),
            },
            provider: serde_json::from_value(json!({
                "apiFormat": "openai",
                "providerId": "fixture",
                "baseUrl": base_url,
                "apiKey": "test-key",
                "model": "fixture",
                "prompt": [],
            }))
            .expect("provider"),
            policy: SessionPolicy {
                workspace_root: workspace_root.clone(),
                access: Access::WorkspaceWrite,
                approval: ApprovalMode::Never,
                ..SessionPolicy::default()
            },
            context: SessionContext {
                system_prompt: "system".into(),
                ..SessionContext::default()
            },
            tools: vec![ToolDescriptor {
                name: "file.read".into(),
                description: "Read a file.".into(),
                input_schema: json!({
                    "type": "object",
                    "properties": {"path": {"type": "string"}},
                    "required": ["path"],
                }),
                model_schema: json!({"type": "object"}),
                route: ToolRoute::Rpc,
                category: Some("read".into()),
                mutability: Some(ToolMutability::Read),
                idle_timeout_ms: None,
            }],
            persist: true,
            run_document: Some(json!({
                "id": "r_1",
                "sessionId": "s_1",
                "status": "queued",
                "startedAt": "2026-11-17T00:00:00.000Z",
                "metadata": {
                    "executionLease": {
                        "sessionId": "s_1",
                        "runId": "r_1",
                        "epoch": "1",
                        "hostId": "host:1"
                    }
                }
            })),
            epoch: Some(snapshot.epoch),
            revision: Some(snapshot.revision),
            context_policy: None,
            max_payload_bytes: None,
        };
        let receipt = engine.submit(request).await.expect("submit accepted");
        RpcRun {
            runtime: PersistedRuntime {
                engine,
                router: store_router,
                store: ops,
                _dir: data,
            },
            bodies,
            provider_task,
            receipt,
            history,
        }
    }

    async fn wait_for_run_finished(runtime: &PersistedRuntime) {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
        loop {
            let events = runtime.router.replay("s_1", 0).await.expect("replay");
            if events.iter().any(|event| event.kind == "run_finished") {
                return;
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "run never finished: {:?}",
                events
                    .iter()
                    .map(|event| event.kind.as_str())
                    .collect::<Vec<_>>()
            );
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    
    #[cfg(unix)]
    async fn file_read_host(
        workspace_root: std::path::PathBuf,
        content: &'static str,
    ) -> crate::session::tools::rpc::uds_tests::host::TestHost {
        use crate::session::tools::rpc::uds_tests::host::{
            TestHost, begin_ndjson, end_chunks, handler, progress_event, respond_json,
            result_event, write_event,
        };
        use serde_json::Value as Json;

        TestHost::start(handler(move |request, mut stream| {
            let workspace_root = workspace_root.clone();
            async move {
                match request.path() {
                    "/v1/sessions/ensure" => {
                        respond_json(
                            &mut stream,
                            200,
                            &serde_json::json!({
                                "ok": true,
                                "created": true,
                                "session": {
                                    "sessionId": "s_1",
                                    "workspaceRoot": workspace_root.display().to_string(),
                                    "allowedTools": ["file.read"],
                                    "limits": {
                                        "maxConcurrentCalls": 4,
                                        "maxInputBytes": 1048576,
                                        "deadlineMs": 60000
                                    }
                                }
                            }),
                        )
                        .await;
                    }
                    "/v1/manifest" => {
                        respond_json(
                            &mut stream,
                            200,
                            &serde_json::json!({
                                "ok": true,
                                "sessionId": "s_1",
                                "tools": [{
                                    "name": "file.read",
                                    "description": "Read a file.",
                                    "inputSchema": {"type": "object"},
                                    "route": "rpc",
                                    "category": "read",
                                    "mutability": "read"
                                }]
                            }),
                        )
                        .await;
                    }
                    "/v1/execute" => {
                        let body: Json = request.json();
                        let request_id = body["requestId"].as_str().unwrap_or_default();
                        begin_ndjson(&mut stream).await;
                        write_event(&mut stream, &progress_event(request_id, "reading")).await;
                        write_event(
                            &mut stream,
                            &result_event(
                                request_id,
                                serde_json::json!({"path": "hello.txt", "content": content}),
                                false,
                            ),
                        )
                        .await;
                        end_chunks(&mut stream).await;
                    }
                    "/v1/sessions/release" => {
                        respond_json(
                            &mut stream,
                            200,
                            &serde_json::json!({
                                "ok": true,
                                "sessionId": "s_1",
                                "released": true,
                                "cancelled": []
                            }),
                        )
                        .await;
                    }
                    other => {
                        respond_json(
                            &mut stream,
                            404,
                            &serde_json::json!({
                                "ok": false,
                                "error": {"code": "NOT_FOUND", "message": other}
                            }),
                        )
                        .await;
                    }
                }
            }
        }))
        .await
    }

    
    #[cfg(unix)]
    async fn stalled_file_read_host(
        workspace_root: std::path::PathBuf,
    ) -> crate::session::tools::rpc::uds_tests::host::TestHost {
        use crate::session::tools::rpc::uds_tests::host::{
            TestHost, begin_ndjson, handler, progress_event, respond_json, write_event,
        };
        use serde_json::Value as Json;

        TestHost::start(handler(move |request, mut stream| {
            let workspace_root = workspace_root.clone();
            async move {
                match request.path() {
                    "/v1/sessions/ensure" => {
                        respond_json(
                            &mut stream,
                            200,
                            &serde_json::json!({
                                "ok": true,
                                "created": true,
                                "session": {
                                    "sessionId": "s_1",
                                    "workspaceRoot": workspace_root.display().to_string(),
                                    "allowedTools": ["file.read"]
                                }
                            }),
                        )
                        .await;
                    }
                    "/v1/manifest" => {
                        respond_json(
                            &mut stream,
                            200,
                            &serde_json::json!({
                                "ok": true,
                                "sessionId": "s_1",
                                "tools": [{
                                    "name": "file.read",
                                    "description": "Read a file.",
                                    "inputSchema": {"type": "object"},
                                    "route": "rpc",
                                    "mutability": "read"
                                }]
                            }),
                        )
                        .await;
                    }
                    "/v1/execute" => {
                        let body: Json = request.json();
                        let request_id = body["requestId"].as_str().unwrap_or_default();
                        begin_ndjson(&mut stream).await;
                        write_event(&mut stream, &progress_event(request_id, "reading")).await;
                        
                        tokio::time::sleep(Duration::from_secs(30)).await;
                    }
                    "/v1/cancel" => {
                        respond_json(
                            &mut stream,
                            200,
                            &serde_json::json!({
                                "ok": true,
                                "requestId": request.json()["requestId"],
                                "cancelled": true
                            }),
                        )
                        .await;
                    }
                    "/v1/sessions/release" => {
                        respond_json(
                            &mut stream,
                            200,
                            &serde_json::json!({
                                "ok": true,
                                "sessionId": "s_1",
                                "released": true,
                                "cancelled": []
                            }),
                        )
                        .await;
                    }
                    other => {
                        respond_json(
                            &mut stream,
                            404,
                            &serde_json::json!({
                                "ok": false,
                                "error": {"code": "NOT_FOUND", "message": other}
                            }),
                        )
                        .await;
                    }
                }
            }
        }))
        .await
    }

    #[cfg(unix)]
    async fn rpc_client(
        socket_path: std::path::PathBuf,
    ) -> Arc<dyn crate::session::tools::RpcToolClient> {
        let config = crate::session::tools::rpc::RpcToolHostConfig::new(socket_path, "test-token")
            .with_connect_timeout(Duration::from_secs(2))
            .with_request_timeout(Duration::from_secs(5))
            .with_cancel_timeout(Duration::from_secs(2))
            .with_default_deadline(Duration::from_secs(5));
        Arc::new(
            crate::session::tools::rpc::UdsRpcToolClient::new(config).expect("valid client config"),
        )
    }

    
    
    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn an_rpc_file_read_ensures_the_host_and_records_its_result() {
        let workspace = TempDir::new().expect("workspace");
        std::fs::write(
            workspace.path().join("hello.txt"),
            "hello from the fake host",
        )
        .expect("write the workspace file");
        let host = file_read_host(workspace.path().to_path_buf(), "hello from the fake host").await;
        let rpc = rpc_client(host.socket_path.clone()).await;

        let run = start_rpc_file_read(rpc, workspace.path().to_path_buf()).await;
        wait_for_run_finished(&run.runtime).await;
        run.provider_task.abort();

        
        let requests = host
            .wait_for_requests(|requests| {
                requests
                    .iter()
                    .any(|request| request.path() == "/v1/sessions/release")
            })
            .await;
        let paths: Vec<&str> = requests.iter().map(|request| request.path()).collect();
        assert_eq!(
            paths,
            [
                "/v1/sessions/ensure",
                "/v1/manifest",
                "/v1/execute",
                "/v1/sessions/release"
            ],
            "manifest and ensure must precede the first RPC call; release follows the terminal"
        );

        let workspace_path = workspace.path().to_str().expect("workspace path");
        let ensure = requests
            .iter()
            .find(|request| request.path() == "/v1/sessions/ensure")
            .expect("ensure request")
            .json();
        assert_eq!(ensure["sessionId"], "s_1");
        assert_eq!(ensure["workspaceRoot"], workspace_path);
        assert_eq!(ensure["allowedTools"], json!(["file.read"]));

        let manifest = requests
            .iter()
            .find(|request| request.path() == "/v1/manifest")
            .expect("manifest request");
        assert_eq!(manifest.method, "GET");
        assert_eq!(manifest.target, "/v1/manifest?sessionId=s_1");

        let execute = requests
            .iter()
            .find(|request| request.path() == "/v1/execute")
            .expect("execute request")
            .json();
        assert_eq!(execute["sessionId"], "s_1");
        assert_eq!(execute["runId"], "r_1");
        assert_eq!(execute["tool"], "file.read");
        assert_eq!(execute["input"]["path"], "hello.txt");
        assert_eq!(execute["context"]["workspaceRoot"], workspace_path);
        assert_eq!(execute["context"]["readOnly"], false);

        
        let bodies = run.bodies.lock().expect("provider bodies").clone();
        assert_eq!(bodies.len(), 2, "one request per model step");
        let second = serde_json::to_string(&bodies[1]).expect("second body");
        assert!(
            second.contains("hello from the fake host"),
            "the tool result must reach the provider: {second}"
        );

        let events = run.runtime.router.replay("s_1", 0).await.expect("replay");
        assert_eq!(
            events.last().map(|event| event.kind.as_str()),
            Some("run_finished")
        );
        let calls = history_items(&run.history, "s_1", "list_tool_calls").await;
        let completed = calls
            .iter()
            .find(|call| call["status"] == "completed")
            .expect("completed tool call entity");
        assert_eq!(
            completed["outputRef"]["content"],
            "hello from the fake host"
        );
        assert_eq!(completed["modelToolCallId"], "call_read");
        let messages = history_items(&run.history, "s_1", "list_messages").await;
        assert!(
            messages.iter().any(|message| message["role"] == "tool"),
            "the tool result is a message history replays"
        );

        let view = session_view(&run.runtime.router).await;
        assert_eq!(view["run"]["status"], "completed");
    }

    
    
    
    
    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_finished_run_keeps_the_tool_host_scope_warm() {
        let workspace = TempDir::new().expect("workspace");
        std::fs::write(workspace.path().join("hello.txt"), "hello").expect("write file");
        let host = file_read_host(workspace.path().to_path_buf(), "hello").await;
        let rpc = rpc_client(host.socket_path.clone()).await;

        let run = start_rpc_file_read_with_idle(
            rpc,
            workspace.path().to_path_buf(),
            Duration::from_secs(60),
        )
        .await;
        wait_for_run_finished(&run.runtime).await;
        run.provider_task.abort();

        
        tokio::time::sleep(Duration::from_millis(300)).await;
        let requests = host.requests();
        assert!(
            !requests
                .iter()
                .any(|request| request.path() == "/v1/sessions/release"),
            "a finished run must leave the session's external resources open"
        );
        assert_eq!(
            requests
                .iter()
                .filter(|request| request.path() == "/v1/sessions/ensure")
                .count(),
            1,
            "the scope is ensured once and reused by later calls"
        );
    }

    
    
    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_stop_cancels_an_in_flight_rpc_tool_without_writing_a_result() {
        let workspace = TempDir::new().expect("workspace");
        std::fs::write(workspace.path().join("hello.txt"), "hello").expect("write file");
        let host = stalled_file_read_host(workspace.path().to_path_buf()).await;
        let rpc = rpc_client(host.socket_path.clone()).await;
        let run = start_rpc_file_read(rpc, workspace.path().to_path_buf()).await;

        let requests = host
            .wait_for_requests(|requests| {
                requests
                    .iter()
                    .any(|request| request.path() == "/v1/execute")
            })
            .await;
        let request_id = requests
            .iter()
            .find(|request| request.path() == "/v1/execute")
            .expect("execute request")
            .json()["requestId"]
            .as_str()
            .expect("execute request id")
            .to_owned();

        tokio::time::timeout(
            Duration::from_secs(10),
            run.runtime.engine.stop(&run.receipt.loop_id),
        )
        .await
        .expect("stop did not return")
        .expect("stop");
        run.provider_task.abort();

        let requests = host
            .wait_for_requests(|requests| {
                requests
                    .iter()
                    .any(|request| request.path() == "/v1/cancel")
                    && requests
                        .iter()
                        .any(|request| request.path() == "/v1/sessions/release")
            })
            .await;
        let cancel = requests
            .iter()
            .find(|request| request.path() == "/v1/cancel")
            .expect("cancel request")
            .json();
        assert_eq!(cancel["requestId"], request_id.as_str());

        let events = run.runtime.router.replay("s_1", 0).await.expect("replay");
        assert!(
            !events.iter().any(|event| event.kind == "tool_result"),
            "a cancelled RPC call must not write a tool result"
        );
        assert_eq!(
            events.last().map(|event| event.kind.as_str()),
            Some("run_finished")
        );
        assert_eq!(run_finished_count(&run.runtime.router).await, 1);
        let view = session_view(&run.runtime.router).await;
        assert_eq!(view["run"]["status"], "interrupted");
    }

    
    
    
    
    
    
    
    
    
    
    
    
    
    
    
    
    
    
    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    #[ignore = "requires a real tool host on SYNAX_TOOL_HOST_SOCKET"]
    async fn real_tool_host_serves_file_read_over_rpc() {
        let socket = std::env::var("SYNAX_TOOL_HOST_SOCKET")
            .expect("SYNAX_TOOL_HOST_SOCKET must name the running tool host");
        let token =
            std::env::var("SYNAX_TOOL_HOST_TOKEN").expect("SYNAX_TOOL_HOST_TOKEN must be set");
        let config = crate::session::tools::rpc::RpcToolHostConfig::new(socket, token)
            .with_connect_timeout(Duration::from_secs(2))
            .with_request_timeout(Duration::from_secs(10))
            .with_default_deadline(Duration::from_secs(30));
        let rpc: Arc<dyn crate::session::tools::RpcToolClient> = Arc::new(
            crate::session::tools::rpc::UdsRpcToolClient::new(config)
                .expect("valid tool host config"),
        );

        let workspace = TempDir::new().expect("workspace");
        std::fs::write(
            workspace.path().join("hello.txt"),
            "hello from the real tool host",
        )
        .expect("write the workspace file");

        let run = start_rpc_file_read(rpc, workspace.path().to_path_buf()).await;
        wait_for_run_finished(&run.runtime).await;
        run.provider_task.abort();

        let bodies = run.bodies.lock().expect("provider bodies").clone();
        assert_eq!(bodies.len(), 2, "one request per model step");
        let second = serde_json::to_string(&bodies[1]).expect("second body");
        assert!(
            second.contains("hello from the real tool host"),
            "the real file.read result must reach the provider: {second}"
        );

        let events = run.runtime.router.replay("s_1", 0).await.expect("replay");
        assert_eq!(
            events.last().map(|event| event.kind.as_str()),
            Some("run_finished")
        );
        let calls = history_items(&run.history, "s_1", "list_tool_calls").await;
        let completed = calls
            .iter()
            .find(|call| call["status"] == "completed")
            .expect("completed tool call entity");
        let serialized = serde_json::to_string(&completed["outputRef"]).expect("tool output");
        assert!(
            serialized.contains("hello from the real tool host"),
            "the tool result must be persisted: {serialized}"
        );

        let view = session_view(&run.runtime.router).await;
        assert_eq!(view["run"]["status"], "completed");
    }

    
    
    
    async fn gated_provider() -> (
        String,
        watch::Receiver<bool>,
        watch::Sender<bool>,
        Arc<Mutex<Vec<Value>>>,
        tokio::task::JoinHandle<()>,
    ) {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind provider");
        let address = listener.local_addr().expect("provider address");
        let requests = Arc::new(AtomicUsize::new(0));
        let bodies = Arc::new(Mutex::new(Vec::new()));
        let (seen_tx, seen_rx) = watch::channel(false);
        let (release_tx, release_rx) = watch::channel(false);
        let count = Arc::clone(&requests);
        let served = Arc::clone(&bodies);
        let task = tokio::spawn(async move {
            let seen_tx = seen_tx;
            let release_rx = release_rx;
            while let Ok((mut socket, _)) = listener.accept().await {
                let seen_tx = seen_tx.clone();
                let mut release_rx = release_rx.clone();
                let served = Arc::clone(&served);
                let count = Arc::clone(&count);
                tokio::spawn(async move {
                    let Some(body) = read_http_request(&mut socket).await else {
                        return;
                    };
                    if let Ok(value) = serde_json::from_slice::<Value>(&body) {
                        served.lock().expect("provider bodies").push(value);
                    }
                    if count.fetch_add(1, Ordering::SeqCst) == 0 {
                        seen_tx.send_replace(true);
                        while !*release_rx.borrow_and_update() {
                            if release_rx.changed().await.is_err() {
                                return;
                            }
                        }
                    }
                    let response = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{TEXT_SSE}",
                        TEXT_SSE.len()
                    );
                    let _ = socket.write_all(response.as_bytes()).await;
                    let _ = socket.flush().await;
                    let _ = socket.shutdown().await;
                });
            }
        });
        (
            format!("http://{address}/v1"),
            seen_rx,
            release_tx,
            bodies,
            task,
        )
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn queued_inputs_start_in_order_and_each_runs_once() {
        let (base_url, mut seen, release, bodies, provider_task) = gated_provider().await;
        let runtime = persisted_runtime().await;
        let engine = &runtime.engine;
        let first = engine
            .submit(
                persisted_scoped_request(
                    &runtime,
                    Some(&base_url),
                    "submit:1",
                    "r_1",
                    input_with("first"),
                )
                .await,
            )
            .await
            .expect("first run accepted");
        assert!(!first.queued);
        tokio::time::timeout(Duration::from_secs(5), seen.changed())
            .await
            .expect("the first run reaches the provider")
            .expect("provider watch");

        let second = engine
            .submit(
                persisted_scoped_request(
                    &runtime,
                    Some(&base_url),
                    "submit:2",
                    "r_2",
                    input_with("second"),
                )
                .await,
            )
            .await
            .expect("queued");
        assert!(second.queued);
        assert_eq!(second.loop_id, first.loop_id);
        assert_eq!(second.run_id, "r_2");

        
        assert_eq!(
            engine
                .submit(
                    persisted_scoped_request(
                        &runtime,
                        Some(&base_url),
                        "submit:2",
                        "r_2",
                        input_with("second"),
                    )
                    .await,
                )
                .await
                .expect("replay"),
            second
        );
        assert_eq!(
            engine
                .state()
                .queues
                .get("s_1")
                .expect("queue")
                .state
                .items
                .len(),
            1
        );

        let third = engine
            .submit(
                persisted_scoped_request(
                    &runtime,
                    Some(&base_url),
                    "submit:3",
                    "r_3",
                    input_with("third"),
                )
                .await,
            )
            .await
            .expect("queued");
        assert!(third.queued);
        assert_eq!(
            engine
                .state()
                .queues
                .get("s_1")
                .expect("queue")
                .state
                .items
                .len(),
            2
        );

        release.send(true).expect("release the first run");

        let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
        loop {
            let finished = {
                let state = engine.state();
                state.sessions.is_empty() && state.queues.is_empty() && state.drivers.is_empty()
            };
            if finished {
                break;
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "queued runs never drained"
            );
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        provider_task.abort();

        let bodies = bodies.lock().expect("provider bodies").clone();
        assert_eq!(bodies.len(), 3, "each queued input starts exactly one run");
        let messages: Vec<String> = bodies
            .iter()
            .map(|body| serde_json::to_string(body).expect("body json"))
            .collect();
        for (index, needle) in ["first", "second", "third"].iter().enumerate() {
            assert!(
                messages[index].contains(needle),
                "provider request {index} should carry {needle}: {}",
                messages[index]
            );
        }
        assert_eq!(
            run_finished_count(&runtime.router).await,
            3,
            "every queued run must write its own terminal state"
        );

        
        let error = engine
            .submit(
                persisted_scoped_request(
                    &runtime,
                    Some(&base_url),
                    "submit:2",
                    "r_2",
                    input_with("second"),
                )
                .await,
            )
            .await
            .expect_err("already ran");
        assert_eq!(error.code, SessionErrorCode::RequestAlreadyCompleted);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_stop_keeps_queued_inputs_and_starts_none_of_them() {
        let (base_url, mut seen, _release, bodies, provider_task) = gated_provider().await;
        let runtime = persisted_runtime().await;
        let engine = &runtime.engine;
        let first = engine
            .submit(
                persisted_scoped_request(
                    &runtime,
                    Some(&base_url),
                    "submit:1",
                    "r_1",
                    input_with("first"),
                )
                .await,
            )
            .await
            .expect("first run accepted");
        tokio::time::timeout(Duration::from_secs(5), seen.changed())
            .await
            .expect("the first run reaches the provider")
            .expect("provider watch");
        let queued = engine
            .submit(
                persisted_scoped_request(
                    &runtime,
                    Some(&base_url),
                    "submit:2",
                    "r_2",
                    input_with("second"),
                )
                .await,
            )
            .await
            .expect("queued");
        assert!(queued.queued);

        engine.stop(&first.loop_id).await.expect("stop");

        {
            let state = engine.state();
            assert!(
                state.sessions.is_empty(),
                "the stopped run releases its session slot"
            );
            assert!(state.drivers.is_empty());
            let queue = state.queues.get("s_1").expect("the queue is kept");
            assert_eq!(queue.state.items.len(), 1);
            assert_eq!(queue.state.items[0]["message"], "second");
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert_eq!(
            bodies.lock().expect("provider bodies").len(),
            1,
            "a stop must not start queued input on the stopped run's behalf"
        );
        provider_task.abort();
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_submit_appends_finalized_entities_and_history_replays_them() {
        const TOOL_USAGE_SSE: &str = r#"data: {"object":"chat.completion.chunk","id":"chatcmpl-tool","model":"fixture","choices":[{"index":0,"delta":{"role":"assistant","tool_calls":[{"index":0,"id":"call_echo","type":"function","function":{"name":"echo","arguments":"{\"text\":\"hi\"}"}}]},"finish_reason":null}]}

data: {"object":"chat.completion.chunk","id":"chatcmpl-tool","model":"fixture","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}

data: {"object":"chat.completion.chunk","id":"chatcmpl-tool","model":"fixture","choices":[],"usage":{"prompt_tokens":31500,"completion_tokens":42,"total_tokens":31542}}

data: [DONE]

"#;
        let (base_url, requests, bodies, provider_task) =
            scripted_provider_with(TOOL_USAGE_SSE).await;
        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        let store_root = data.path().join("v3").join("runtime-sidecar").join("jsonl");
        let jsonl = Arc::new(JsonlStore::open(&store_root).expect("history store"));
        let v3 = v3_store(&layout, &jsonl);
        let ops = Arc::new(HotOps::new(Arc::new(V3RuntimeRoot::open(Arc::clone(&v3)))));
        let store_router = Arc::new(
            SessionShardRouter::with_store(1, 16, Arc::clone(&ops)).expect("router over v3"),
        );
        let seed = json!({
            "id": "s_1",
            "projectId": "p_e2e",
            "status": "queued",
            "updatedAt": "2026-11-17T00:00:00.000Z",
        });
        store_router
            .ui_snapshot(
                "s_1".into(),
                Some(serde_json::to_vec(&seed).expect("seed json")),
            )
            .await
            .expect("seed session");
        let loops =
            AgentLoopManager::new(Some(Arc::clone(&ops))).with_router(Arc::clone(&store_router));
        
        let history: Arc<dyn HistoryService> =
            Arc::new(crate::storage::jsonl::history::HistoryOps::with_engine(
                jsonl,
                crate::storage::jsonl::history::Engine::V3(Arc::clone(&v3)),
            ));
        
        let engine = SessionEngine::new(loops, Arc::new(router()))
            .with_router(Arc::clone(&store_router))
            .with_history_writer(Some(Arc::clone(&history)));
        let snapshot = store_router.snapshot("s_1").await.expect("snapshot");
        let request = SessionSubmitRequest {
            session_id: "s_1".into(),
            run_id: Some("r_1".into()),
            request_id: Some("submit:1".into()),
            protocol_version: SESSION_PROTOCOL_VERSION,
            mode: SessionMode::New,
            input: SessionInput {
                message: "please echo".into(),
                content_parts: Vec::new(),
                message_source: None,
                model: None,
                reasoning_effort: None,
                references: Vec::new(),
            },
            provider: serde_json::from_value(json!({
                "apiFormat": "openai",
                "providerId": "fixture",
                "baseUrl": base_url,
                "apiKey": "test-key",
                "model": "fixture",
                "prompt": [],
            }))
            .expect("provider"),
            policy: policy(),
            context: SessionContext {
                system_prompt: "system".into(),
                ..SessionContext::default()
            },
            tools: vec![ToolDescriptor {
                name: "echo".into(),
                description: "echo the input".into(),
                input_schema: json!({"type": "object"}),
                model_schema: json!({"type": "object", "additionalProperties": true}),
                route: ToolRoute::Native,
                category: None,
                mutability: None,
                idle_timeout_ms: None,
            }],
            persist: true,
            run_document: Some(json!({
                "id": "r_1",
                "sessionId": "s_1",
                "status": "queued",
                "startedAt": "2026-11-17T00:00:00.000Z",
                "metadata": {
                    "contextLimit": 1_000_000,
                    "executionLease": {
                        "sessionId": "s_1",
                        "runId": "r_1",
                        "epoch": "1",
                        "hostId": "host:1"
                    }
                }
            })),
            epoch: Some(snapshot.epoch),
            revision: Some(snapshot.revision),
            context_policy: None,
            max_payload_bytes: None,
        };
        let receipt = engine.submit(request).await.expect("submit accepted");
        assert_eq!(receipt.run_id, "r_1");

        let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
        loop {
            let events = store_router.replay("s_1", 0).await.expect("replay");
            if events.iter().any(|event| event.kind == "run_finished") {
                break;
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "run never finished: {:?}",
                events
                    .iter()
                    .map(|event| event.kind.as_str())
                    .collect::<Vec<_>>()
            );
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        provider_task.abort();

        
        assert_eq!(requests.load(Ordering::SeqCst), 2);
        let bodies = bodies.lock().expect("provider bodies").clone();
        assert_eq!(bodies.len(), 2, "one request per model step");
        let first = serde_json::to_string(&bodies[0]).expect("first request");
        assert!(
            first.contains("please echo") && first.contains("system"),
            "the context answer must reach the provider: {first}"
        );
        assert!(first.contains("\"stream\":true"), "{first}");
        let events = store_router.replay("s_1", 0).await.expect("replay");
        let kinds: Vec<&str> = events.iter().map(|event| event.kind.as_str()).collect();
        assert_eq!(kinds.first(), Some(&"run_activated"));
        assert_eq!(
            kinds.last(),
            Some(&"run_finished"),
            "the run must settle after recording its context usage: {kinds:?}"
        );
        assert!(
            !kinds.contains(&"tool_call") && !kinds.contains(&"tool_result"),
            "the recorder writes no stream frames: {kinds:?}"
        );

        let calls = history_items(&history, "s_1", "list_tool_calls").await;
        let completed = calls
            .iter()
            .find(|call| call["status"] == "completed")
            .expect("completed tool call entity");
        assert_eq!(completed["toolId"], "echo");
        assert_eq!(completed["modelToolCallId"], "call_echo");
        assert_eq!(completed["outputRef"], json!({"input": {"text": "hi"}}));
        let messages = history_items(&history, "s_1", "list_messages").await;
        let contents: Vec<&str> = messages
            .iter()
            .filter_map(|message| message["content"].as_str())
            .collect();
        assert!(contents.contains(&"please echo"), "{contents:?}");
        assert!(contents.contains(&"all done"), "{contents:?}");
        assert!(
            messages.iter().any(|message| message["role"] == "tool"),
            "the tool result is a message entity"
        );
        let steps = history_items(&history, "s_1", "list_steps").await;
        assert_eq!(steps[0]["status"], "completed");
        let measured_step = steps
            .iter()
            .find(|step| step["metadata"]["usage"]["inputTokens"] == 31_500)
            .expect("provider measurement on the first step");
        let view = session_view(&store_router).await;
        let usage = &view["session"]["sessionMetadata"]["contextUsage"];
        assert_eq!(usage["stepId"], measured_step["id"]);
        assert_eq!(usage["source"], "provider");
        assert_eq!(usage["total"], 31_500);
        assert_eq!(usage["modelId"], "fixture");
        assert_eq!(usage["limit"], 1_000_000);
        let runs = history_items(&history, "s_1", "list_runs").await;
        assert_eq!(runs[0]["status"], "completed");
        assert_eq!(runs[0]["stopReason"], "completed");

        
        let history = SessionHistory::new(v3)
            .try_load("s_1", 100_000, usize::MAX)
            .await
            .expect("session history");
        assert!(history.resumed, "the run leaves committed messages");
        let prompt = serde_json::to_string(&history.prompt).expect("prompt json");
        for expected in [
            "please echo",
            "echo",
            "call_echo",
            "tool-result",
            "all done",
        ] {
            assert!(
                prompt.contains(expected),
                "history prompt is missing {expected}: {prompt}"
            );
        }
    }

    
    fn stored_message(
        session_id: &str,
        sequence: u64,
        role: &str,
        content: &str,
    ) -> crate::storage::v3::Frame {
        crate::storage::v3::Frame::object(
            "runtime.message",
            Vec::new(),
            json!({
                "kind": "runtime.message",
                "value": {
                    "id": format!("message-{sequence}"),
                    "sessionId": session_id,
                    "sequence": sequence,
                    "role": role,
                    "content": content,
                    "metadata": {},
                },
            }),
        )
    }

    async fn continued_prompt_for(
        frames: Vec<crate::storage::v3::Frame>,
        mode: SessionMode,
    ) -> Vec<Value> {
        continued_prompt_with(frames, mode, &input(), |_| {}).await
    }

    async fn continued_prompt_with(
        frames: Vec<crate::storage::v3::Frame>,
        mode: SessionMode,
        input: &SessionInput,
        prepare: impl FnOnce(&V3Layout),
    ) -> Vec<Value> {
        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        let store = standalone_v3_store(&layout);
        prepare(&layout);
        store.append("s_1", &frames).expect("append history");
        let engine = SessionEngine::new(AgentLoopManager::default(), Arc::new(router()))
            .with_history(SessionHistory::new(store));
        engine
            .resolve_initial_prompt(mode, "s_1", &context(), input, None, &provider())
            .await
            .expect("initial prompt")
    }

    
    fn stored_parts_message(sequence: u64, parts: Value) -> crate::storage::v3::Frame {
        crate::storage::v3::Frame::object(
            "runtime.message",
            Vec::new(),
            json!({
                "kind": "runtime.message",
                "value": {
                    "id": format!("message-{sequence}"),
                    "sessionId": "s_1",
                    "sequence": sequence,
                    "role": "user",
                    "content": "look",
                    "contentParts": parts,
                    "metadata": {},
                },
            }),
        )
    }

    
    fn write_asset(layout: &V3Layout, asset_id: &str, bytes: &[u8]) {
        let session = crate::storage::jsonl::layout::session_dir(
            &layout.store_root(),
            &format!("asset:{asset_id}"),
        )
        .expect("asset session dir");
        let directory = crate::storage::jsonl::layout::history_dir(&session)
            .join("blobs")
            .join(crate::storage::jsonl::layout::sha256_hex(
                asset_id.as_bytes(),
            ));
        std::fs::create_dir_all(&directory).expect("asset blob dir");
        std::fs::write(directory.join("00000000.chunk"), bytes).expect("asset chunk");
        std::fs::write(
            directory.join("manifest.json"),
            json!({
                "blobId": asset_id,
                "total": 1,
                "size": bytes.len(),
                "sha256": "0".repeat(64),
            })
            .to_string(),
        )
        .expect("asset manifest");
    }

    #[tokio::test]
    async fn a_first_turn_image_renders_as_a_tool_reference() {
        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        let engine = SessionEngine::new(AgentLoopManager::default(), Arc::new(router()))
            .with_history(SessionHistory::new(standalone_v3_store(&layout)));
        let mut input = input();
        input.message = "look".into();
        input.content_parts = vec![json!({"type": "text", "text": "look"}), image_part()];

        let prompt = engine
            .resolve_initial_prompt(
                SessionMode::New,
                "s_1",
                &context(),
                &input,
                None,
                &provider(),
            )
            .await
            .expect("initial prompt");

        let message = prompt.last().expect("input turn");
        let part = &message["content"][1];
        assert_eq!(part["type"], "text");
        assert!(part["text"].as_str().unwrap().contains("media.read"));
        assert!(part.get("source").is_none());
    }

    #[tokio::test]
    async fn a_later_turn_replays_its_stored_image_as_a_tool_reference() {
        let image = image_part();
        let asset_id = image["assetId"].as_str().expect("asset id").to_owned();
        let stored = reference_parts(std::slice::from_ref(&image)).remove(0);
        let prompt = continued_prompt_with(
            vec![stored_parts_message(
                1,
                json!([{"type": "text", "text": "look"}, stored]),
            )],
            SessionMode::Continue,
            &input(),
            |layout| write_asset(layout, &asset_id, b"ABC"),
        )
        .await;

        let part = &prompt[0]["content"][1];
        assert_eq!(part["type"], "text", "{prompt:?}");
        assert_eq!(part["assetId"], asset_id);
        assert!(part["text"].as_str().unwrap().contains("media.read"));
        assert!(part.get("source").is_none());
    }

    #[tokio::test]
    async fn sonnet_receives_opening_and_replayed_image_attachments_on_the_wire() {
        const SONNET_SSE: &str = concat!(
            "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"msg_1\",\"type\":\"message\",\"role\":\"assistant\",\"model\":\"claude-sonnet-5-5-thinking\",\"content\":[],\"stop_reason\":null,\"stop_sequence\":null,\"usage\":{\"input_tokens\":1,\"output_tokens\":0}}}\n\n",
            "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"text\",\"text\":\"ok\"}}\n\n",
            "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":0}\n\n",
            "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\",\"stop_sequence\":null},\"usage\":{\"output_tokens\":1}}\n\n",
            "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n",
        );
        for mode in [SessionMode::New, SessionMode::Continue] {
            let (base_url, _, bodies, provider_task) = scripted_provider_with(SONNET_SSE).await;
            let data = TempDir::new().expect("temp root");
            let layout = V3Layout::new(data.path().join("v3"));
            let store = standalone_v3_store(&layout);
            let mut runtime = persisted_runtime().await;
            let mut request = persisted_scoped_request(
                &runtime,
                Some(&base_url),
                "submit:image",
                "r_image",
                input_with("look"),
            )
            .await;
            request.mode = mode;
            request.policy.workspace_root = data.path().to_path_buf();
            request.provider = serde_json::from_value(json!({
                "apiFormat": "anthropic",
                "model": "claude-sonnet-5-5-thinking",
                "baseUrl": base_url,
                "apiKey": "fixture",
                "maxOutputTokens": 1024,
                "imageInput": {"mediaTypes": ["image/png"], "maxFileBytes": 1024},
            }))
            .expect("image-capable provider");
            let image = reference_parts(&[image_part()]).remove(0);
            write_asset(&layout, image["assetId"].as_str().unwrap(), b"ABC");
            let parts = vec![json!({"type": "text", "text": "look"}), image];
            if mode == SessionMode::Continue {
                
                store.append("s_1", &[stored_parts_message(1, json!(parts))])
                    .expect("append history");
            }
            request.input.content_parts = parts;
            runtime.engine = runtime.engine.with_history(SessionHistory::new(store));
            runtime
                .engine
                .submit(request)
                .await
                .expect("submit image turn");
            wait_for_run_finished(&runtime).await;
            provider_task.abort();
            let body = bodies
                .lock()
                .expect("provider bodies")
                .first()
                .cloned()
                .expect("Sonnet request");
            let images: Vec<_> = body["messages"]
                .as_array()
                .expect("Messages request")
                .iter()
                .filter(|message| message["role"] == "user")
                .flat_map(|message| message["content"].as_array().into_iter().flatten())
                .filter(|part| part["type"] == "image")
                .collect();
            assert_eq!(
                images,
                vec![&json!({
                    "type": "image",
                    "source": {"type": "base64", "media_type": "image/png", "data": "QUJD"},
                })],
                "{mode:?}: {body}",
            );
        }
    }

    #[tokio::test]
    async fn a_continued_run_starts_from_its_stored_history() {
        let prompt = continued_prompt_for(
            vec![
                stored_message("s_1", 1, "user", "earlier question"),
                stored_message("s_1", 2, "assistant", "first answer"),
            ],
            SessionMode::Continue,
        )
        .await;
        assert_eq!(
            prompt,
            vec![
                json!({"role": "user", "content": [{"type": "text", "text": "earlier question"}]}),
                json!({"role": "assistant", "content": [{"type": "text", "text": "first answer"}]}),
                json!({"role": "user", "content": "hello"}),
            ]
        );
    }

    #[tokio::test]
    async fn a_continued_run_does_not_repeat_the_last_stored_user_turn() {
        let prompt = continued_prompt_for(
            vec![
                stored_message("s_1", 1, "user", "earlier question"),
                stored_message("s_1", 2, "assistant", "first answer"),
                stored_message("s_1", 3, "user", "hello"),
            ],
            SessionMode::Resume,
        )
        .await;
        assert_eq!(
            prompt.last(),
            Some(&json!({"role": "user", "content": [{"type": "text", "text": "hello"}]})),
            "the stored copy of this submit is the last turn: {prompt:?}"
        );
        assert_eq!(prompt.len(), 3, "the input must not be appended twice");
    }

    #[tokio::test]
    async fn a_new_run_keeps_the_submit_snapshot_not_the_stored_history() {
        let prompt = continued_prompt_for(
            vec![stored_message("s_1", 1, "user", "stale history")],
            SessionMode::New,
        )
        .await;
        assert_eq!(
            prompt,
            vec![
                json!({"role": "user", "content": "earlier"}),
                json!({"role": "user", "content": "hello"}),
            ]
        );
    }

    async fn run_finished_count(router: &SessionShardRouter) -> usize {
        router
            .replay("s_1", 0)
            .await
            .expect("replay")
            .iter()
            .filter(|event| event.kind == "run_finished")
            .count()
    }

    
    
    async fn history_items(
        history: &Arc<dyn HistoryService>,
        session_id: &str,
        operation: &str,
    ) -> Vec<Value> {
        let reply = history
            .command_async(
                session_id.to_owned(),
                format!("assert:{operation}:{session_id}"),
                operation.to_owned(),
                b"{}".to_vec(),
            )
            .await
            .expect("history list");
        let value: Value = serde_json::from_slice(&reply).expect("history reply json");
        value["items"].as_array().cloned().unwrap_or_default()
    }

    async fn session_view(router: &SessionShardRouter) -> Value {
        serde_json::from_slice(
            &router
                .ui_snapshot("s_1".into(), None)
                .await
                .expect("ui snapshot"),
        )
        .expect("projection json")
    }

    #[tokio::test]
    async fn a_failed_loop_start_fails_the_admitted_run_and_frees_the_session() {
        let runtime = persisted_runtime().await;
        let loop_id = format!("aloop_{:x}", Sha256::digest(b"submit:1"));
        runtime
            .store
            .claim_agent_loop(&loop_id, "another-executor", Some("submit:1"), Some("r_1"))
            .expect("claim");

        let error = runtime
            .engine
            .submit(persisted_request(&runtime, "submit:1", "r_1").await)
            .await
            .expect_err("the loop cannot start");
        assert_eq!(error.code, SessionErrorCode::LoopStartFailed);

        
        assert!(runtime.engine.state().sessions.is_empty());
        let snapshot = runtime.router.snapshot("s_1").await.expect("snapshot");
        assert_eq!(snapshot.active_run_id, None);
        let view = session_view(&runtime.router).await;
        assert_eq!(view["session"]["status"], "failed");
        assert_eq!(view["run"]["status"], "failed");
        assert_eq!(view["run"]["stopReason"], START_FAILED_REASON);
        assert_eq!(run_finished_count(&runtime.router).await, 1);

        let control = runtime
            .router
            .control_command(
                "s_1".into(),
                "read:1".into(),
                snapshot.epoch,
                snapshot.revision,
                "read".into(),
                b"{}".to_vec(),
            )
            .await
            .expect("control state");
        let state: Value = serde_json::from_slice(&control.state_json).expect("state json");
        assert_eq!(state["executionLease"]["closed"], true);
    }

    
    fn queued_input() -> Value {
        json!({
            "id": "inq_1",
            "enqueuedAt": "2026-11-17T00:00:00.000Z",
            "message": "queued hello",
            "messageSource": "user",
            "model": Value::Null,
            "references": [],
        })
    }

    async fn enqueue_queued_input(runtime: &PersistedRuntime, item: &Value) {
        let snapshot = runtime.router.snapshot("s_1").await.expect("snapshot");
        runtime
            .router
            .queue_mutation(
                "s_1".into(),
                "queue:enqueue".into(),
                snapshot.epoch,
                snapshot.revision,
                "enqueue".into(),
                serde_json::to_vec(item).expect("queue item"),
            )
            .await
            .expect("enqueue");
    }

    async fn queued_input_state(runtime: &PersistedRuntime) -> Value {
        serde_json::from_slice(
            &runtime
                .router
                .queue_read("s_1".into())
                .await
                .expect("queue"),
        )
        .expect("queue json")
    }

    
    async fn queued_request(
        runtime: &PersistedRuntime,
        request_id: &str,
        run_id: &str,
        item: &Value,
    ) -> SessionSubmitRequest {
        let mut request = persisted_request(runtime, request_id, run_id).await;
        request.run_document.as_mut().expect("document")["metadata"]["runtime"] =
            json!({ "queueItem": item });
        request
    }

    async fn admit_request(
        runtime: &PersistedRuntime,
        request: &SessionSubmitRequest,
    ) -> Result<AdmittedRun, SessionError> {
        runtime
            .engine
            .admit(
                "s_1",
                request.request_id.as_deref(),
                request.run_id.as_deref(),
                &input(),
                true,
                request.run_document.as_ref(),
                request.epoch,
                request.revision,
            )
            .await
    }

    async fn stage_run_for_activation(
        runtime: &PersistedRuntime,
        request_id: &str,
        run_id: &str,
    ) -> (RunAdmission, Vec<u8>) {
        let request = persisted_request(runtime, request_id, run_id).await;
        let document = request.run_document.as_ref().expect("run document");
        let bytes = serde_json::to_vec(document).expect("run bytes");
        let admission = runtime
            .router
            .admit_run_with_document(
                "s_1",
                request_id,
                submit_body_hash("s_1", request_id, run_id, &request.input, document),
                run_id,
                request.epoch.expect("epoch"),
                request.revision.expect("revision"),
                Vec::new(),
                bytes.clone(),
            )
            .await
            .expect("persisted admission");
        (admission, bytes)
    }

    #[tokio::test]
    async fn activation_retries_a_same_owner_revision_change() {
        let runtime = persisted_runtime().await;
        let (admission, document) = stage_run_for_activation(&runtime, "submit:1", "r_1").await;
        enqueue_queued_input(&runtime, &queued_input()).await;
        let stale = runtime
            .router
            .activate_run(
                "s_1".into(),
                "submit:1".into(),
                document.clone(),
                admission.epoch,
                admission.revision,
            )
            .await
            .expect_err("a real queue write invalidated the admission revision");
        assert!(matches!(stale, RuntimeError::RevisionConflict { .. }));

        let active = activate_admitted_run(&runtime.router, "submit:1", &admission, &document)
            .await
            .expect("same run is activated at the current revision");
        assert_eq!(active.epoch, admission.epoch);
        assert_eq!(active.active_run_id.as_deref(), Some("r_1"));
        assert_eq!(
            session_view(&runtime.router).await["run"]["status"],
            "running"
        );
        runtime
            .router
            .finish_run(
                "s_1",
                "submit:1",
                "r_1",
                "completed",
                active.epoch,
                active.revision,
            )
            .await
            .expect("the activated run can settle");
        let events = runtime.router.replay("s_1", 0).await.expect("events");
        assert_eq!(
            events
                .iter()
                .filter(|event| event.kind == "run_activated" && event.run_id == "r_1")
                .count(),
            1
        );
        assert_eq!(run_finished_count(&runtime.router).await, 1);
    }

    #[tokio::test]
    async fn activation_refuses_a_superseded_admission() {
        let runtime = persisted_runtime().await;
        let (old, old_document) = stage_run_for_activation(&runtime, "submit:1", "r_1").await;
        runtime
            .router
            .finish_run("s_1", "submit:1", "r_1", "failed", old.epoch, old.revision)
            .await
            .expect("retire the original admission");
        let (current, current_document) =
            stage_run_for_activation(&runtime, "submit:2", "r_2").await;

        let error = activate_admitted_run(&runtime.router, "submit:1", &old, &old_document)
            .await
            .expect_err("an old admission cannot activate over a newer run");
        assert_eq!(
            error,
            RuntimeError::StaleEpoch {
                expected: current.epoch,
                actual: old.epoch,
            }
        );
        assert_eq!(
            runtime
                .router
                .snapshot("s_1")
                .await
                .expect("snapshot")
                .active_run_id
                .as_deref(),
            Some("r_2")
        );
        activate_admitted_run(&runtime.router, "submit:2", &current, &current_document)
            .await
            .expect("the newer admission is still usable");
        let events = runtime.router.replay("s_1", 0).await.expect("events");
        let activated: Vec<_> = events
            .iter()
            .filter(|event| event.kind == "run_activated")
            .map(|event| event.run_id.as_str())
            .collect();
        assert_eq!(activated, vec!["r_2"]);
    }

    
    struct LogRuntime {
        engine: SessionEngine,
        router: Arc<SessionShardRouter>,
        store: Arc<crate::storage::v3::V3Store>,
        jsonl: Arc<JsonlStore>,
        root: Arc<dyn crate::storage::runtime_root::RuntimeRoot>,
        _dir: TempDir,
    }

    async fn log_runtime() -> LogRuntime {
        let dir = TempDir::new().expect("temp root");
        let layout = V3Layout::new(dir.path().join("v3"));
        let store_root = dir.path().join("v3").join("runtime-sidecar").join("jsonl");
        let jsonl = Arc::new(JsonlStore::open(&store_root).expect("v3 root"));
        let store = v3_store(&layout, &jsonl);
        let root: Arc<dyn crate::storage::runtime_root::RuntimeRoot> =
            Arc::new(V3RuntimeRoot::open(Arc::clone(&store)));
        let ops = Arc::new(HotOps::new(root.clone()));
        let shards = Arc::new(
            SessionShardRouter::with_store(1, 16, Arc::clone(&ops)).expect("router over v3"),
        );
        let seed = json!({
            "id": "s_1",
            "projectId": "p_log",
            "status": "queued",
            "updatedAt": "2026-11-17T00:00:00.000Z",
        });
        shards
            .ui_snapshot(
                "s_1".into(),
                Some(serde_json::to_vec(&seed).expect("seed json")),
            )
            .await
            .expect("seed session");
        let loops = AgentLoopManager::new(Some(Arc::clone(&ops))).with_router(Arc::clone(&shards));
        let engine = SessionEngine::new(loops, Arc::new(router()))
            .with_router(Arc::clone(&shards))
            .with_history(SessionHistory::new(Arc::clone(&store)));
        LogRuntime {
            engine,
            router: shards,
            store,
            jsonl,
            root,
            _dir: dir,
        }
    }

    
    
    async fn durable_log_runtime() -> LogRuntime {
        let mut runtime = log_runtime().await;
        let history: Arc<dyn HistoryService> = Arc::new(
            crate::storage::jsonl::history::HistoryOps::new_v3(
                runtime.jsonl.clone(),
                runtime.store.clone(),
            )
            .with_runtime_root(runtime.root.clone()),
        );
        runtime.engine = runtime.engine.clone().with_history_writer(Some(history));
        runtime
    }

    #[tokio::test]
    async fn a_continued_run_replaces_sealed_history_even_after_the_index_reopens() {
        let runtime = durable_log_runtime().await;
        let history = runtime.engine.history_writer.as_ref().unwrap();
        let command = async |id: &str, operation: &str, payload: Value| -> Value {
            let reply = history
                .command_async(
                    "s_1".into(),
                    id.into(),
                    operation.into(),
                    serde_json::to_vec(&payload).unwrap(),
                )
                .await
                .unwrap_or_else(|error| panic!("{operation}: {error}"));
            serde_json::from_slice(&reply).unwrap()
        };
        command(
            "source",
            "append_entities",
            json!({"objects":[
                {"kind":"runtime.message","value":{"id":"sealed","sessionId":"s_1",
                    "sequence":1,"role":"user","content":"archived evidence ".repeat(800)}},
                {"kind":"runtime.step","value":{"id":"cut","sessionId":"s_1","runId":"old-run",
                    "index":1,"status":"completed","startedAt":"2026-11-17T00:00:00Z"}}
            ]}),
        )
        .await;
        command(
            "tail",
            "append_entities",
            json!({"objects":[
                {"kind":"runtime.message","value":{"id":"newer","sessionId":"s_1",
                    "sequence":2,"role":"user","content":"unsealed follow-up"}}
            ]}),
        )
        .await;
        let next = input();
        let snapshot = context();
        let gateway = provider();
        let before = runtime
            .engine
            .resolve_initial_prompt(
                SessionMode::Continue,
                "s_1",
                &snapshot,
                &next,
                None,
                &gateway,
            )
            .await
            .unwrap();
        assert!(json!(before).to_string().contains("archived evidence"));

        let head = command("head", "context_current", json!({})).await;
        let fence = runtime.router.snapshot("s_1").await.unwrap();
        runtime
            .router
            .control_command(
                "s_1".into(),
                "lock".into(),
                fence.epoch,
                fence.revision,
                "compaction_lock".into(),
                br#"{"ownerId":"owner","hostId":"host"}"#.to_vec(),
            )
            .await
            .unwrap();
        let active = command(
            "begin",
            "context_begin",
            json!({
                "runId":"summary-run","stepId":"summary-step","throughStepId":head["latestStepId"],
                "expectedRevision":head["revision"],"ownerId":"owner",
            }),
        )
        .await;
        let settled = command("commit", "context_commit", json!({
            "ownerId":"owner","usage":{"originalTokens":1600,"compressedTokens":130,"messageCount":2},
            "checkpoint":{"version":1,"id":"checkpoint","sessionId":"s_1","compactionRunId":"summary-run",
                "throughRevision":active["throughRevision"],"throughStepId":active["throughStepId"],
                "summary":{"goal":["preserved goal"],"constraints":[],"decisions":[],"completedWork":[],
                    "evidence":[],"failures":[],"openQuestions":[],"nextActions":[]},
                "sourceRefs":[],"sourceFingerprint":active["sourceFingerprint"],
                "createdAt":"2026-11-17T00:00:00Z"}
        })).await;
        assert_eq!(settled["compressedTokens"], 130);
        let estimate = json!({"modelRef":"fixture/test","total":settled["compressedTokens"],"limit":200_000,"completedAt":settled["completedAt"]});
        let fence = runtime.router.snapshot("s_1").await.unwrap();
        runtime.router.control_command(
            "s_1".into(), "unlock".into(), fence.epoch, fence.revision,
            "compaction_unlock".into(),
            serde_json::to_vec(&json!({"ownerId":"owner","estimate":estimate})).unwrap(),
        ).await.unwrap();
        history.clear_cache_for_tests();
        let view: Value = serde_json::from_slice(
            &runtime.router.ui_snapshot("s_1".into(), None).await.unwrap(),
        )
        .unwrap();
        assert_eq!(view["session"]["sessionMetadata"]["contextCompactionEstimate"], estimate);

        let after = runtime
            .engine
            .resolve_initial_prompt(
                SessionMode::Continue,
                "s_1",
                &snapshot,
                &next,
                None,
                &gateway,
            )
            .await
            .unwrap();
        let payload = json!(after).to_string();
        assert!(payload.contains("preserved goal"), "{payload}");
        assert!(payload.contains("unsealed follow-up"), "{payload}");
        assert!(!payload.contains("archived evidence"), "{payload}");
        assert_eq!(payload.matches("hello").count(), 1);
        let tokens = |prompt: &[Value]| {
            prompt
                .iter()
                .map(crate::llm::message_text_tokens)
                .sum::<usize>()
        };
        assert!(tokens(&after) < tokens(&before));
        let messages = history_items(history, "s_1", "list_messages").await;
        assert!(messages.iter().any(|message| message["id"] == "sealed"));
        assert!(
            messages
                .iter()
                .any(|message| message["metadata"]["contextCompaction"]["compressedTokens"] == 130)
        );
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn continued_runs_reuse_the_provider_prefix_with_a_changed_runtime_reminder() {
        let (base_url, _, bodies, provider_task) = scripted_provider_with(TEXT_SSE).await;
        let runtime = durable_log_runtime().await;
        let first = "<system-reminder>Git: clean; state: ready; memory: first</system-reminder>";
        let second =
            "<system-reminder>Git: dirty; state: changed; memory: second</system-reminder>";
        let flow = "<flow-context data-only=\"true\">current task board</flow-context>";

        for (index, (input, reminder, flow_snapshot)) in [
            ("first question", first, None),
            ("next question", second, None),
            ("flow question", second, Some(flow)),
            ("after the Flow turn", second, None),
        ]
        .into_iter()
        .enumerate()
        {
            let run_id = format!("r_{}", index + 1);
            let snapshot = runtime.router.snapshot("s_1").await.expect("snapshot");
            let mut request = state_request(&format!("submit:{run_id}"), &run_id, input);
            request.mode = SessionMode::Continue;
            request.context = SessionContext {
                system_prompt: "stable instructions".into(),
                runtime_reminder: Some(reminder.into()),
                flow: flow_snapshot.map_or(Value::Null, |text| json!({"snapshot": text})),
                ..SessionContext::default()
            };
            request.provider.base_url = Some(base_url.clone());
            request.provider.api_key = Some("test-key".into());
            request.provider.cache_policy = json!({
                "adapter": "@ai-sdk/openai", "sessionId": "s_1", "chatBreakpoints": false
            });
            request.persist = true;
            request.run_document = Some(json!({
                "id": run_id,
                "sessionId": "s_1",
                "status": "queued",
                "startedAt": "2026-11-17T00:00:00.000Z",
                "metadata": {"executionLease": {
                    "sessionId": "s_1", "runId": run_id, "epoch": "1", "hostId": "host:1"
                }}
            }));
            request.epoch = Some(snapshot.epoch);
            request.revision = Some(snapshot.revision);
            runtime.engine.submit(request).await.expect("submit");
            tokio::time::timeout(Duration::from_secs(10), async {
                while run_finished_count(&runtime.router).await <= index {
                    tokio::time::sleep(Duration::from_millis(20)).await;
                }
            })
            .await
            .expect("run finished");
        }
        provider_task.abort();

        let bodies = bodies.lock().expect("provider bodies");
        assert_eq!(bodies.len(), 4);
        let opening = bodies[0]["messages"].as_array().expect("first messages");
        let follow_up = bodies[1]["messages"].as_array().expect("second messages");
        assert_eq!(opening.len(), 2);
        assert_eq!(follow_up.len(), 4);
        assert!(follow_up.starts_with(opening));
        assert_eq!(opening[0]["content"], "stable instructions");
        assert_eq!(opening[1]["content"][0]["text"], "first question");
        assert_eq!(opening[1]["content"][1]["text"], first);
        assert_eq!(follow_up[2]["role"], "assistant");
        assert_eq!(follow_up[3]["content"][0]["text"], "next question");
        assert_eq!(follow_up[3]["content"][1]["text"], second);
        let key = &bodies[0]["prompt_cache_key"];
        assert!(key.as_str().is_some());
        assert_eq!(bodies[1]["prompt_cache_key"], *key);
        assert_eq!(bodies[2]["messages"][5]["content"][2]["text"], flow);
        assert!(!bodies[3]["messages"].to_string().contains(flow));
        assert_eq!(
            bodies[3]["messages"][5]["content"][0]["text"],
            "flow question"
        );
    }

    
    fn stored_run(document: Value) -> crate::storage::v3::Frame {
        crate::storage::v3::Frame::object(
            "runtime.run",
            Vec::new(),
            json!({"kind": "runtime.run", "value": document}),
        )
    }

    
    struct CountingResolver {
        blobs: BlobStore,
        reads: AtomicUsize,
    }

    impl CountingResolver {
        fn new(layout: &V3Layout) -> Self {
            Self {
                blobs: BlobStore::new(layout),
                reads: AtomicUsize::new(0),
            }
        }
    }

    impl PayloadResolver for CountingResolver {
        fn resolve(&self, id: &BlobId) -> V3Result<Arc<[u8]>> {
            let bytes = self.blobs.resolve(id)?;
            self.reads.fetch_add(1, Ordering::SeqCst);
            Ok(bytes)
        }
    }

    #[tokio::test]
    async fn a_tail_scan_restores_only_run_payloads() {
        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        let store = standalone_v3_store(&layout);
        let blobs = BlobStore::new(&layout);
        let mut frames = Vec::new();
        
        for index in 0..4 {
            frames.push(crate::storage::v3::Frame::object(
                &format!("message_{index}"),
                Vec::new(),
                json!({
                    "kind": "runtime.message",
                    "value": {
                        "id": format!("message_{index}"),
                        "sessionId": "s_1",
                        "content": "x".repeat(64 * 1024),
                    },
                }),
            ));
        }
        frames.push(stored_run(json!({
            "id": "r_nested",
            "sessionId": "s_1",
            "metadata": {"runtime": {"inputQueue": {"items": [], "revision": 1}}},
            "padding": "y".repeat(64 * 1024),
        })));
        
        let whole = json!({"kind": "runtime.run", "value": {"id": "r_whole", "sessionId": "s_1"}});
        let whole_id = blobs
            .put(serde_json::to_string(&whole).expect("whole run").as_bytes())
            .expect("blob");
        frames.push(crate::storage::v3::Frame::object(
            "run_whole",
            vec![whole_id.as_str().to_owned()],
            crate::storage::v3::blob_ref(&whole_id),
        ));
        store.append("s_1", &frames).expect("append frames");

        let resolver = CountingResolver::new(&layout);
        let entities = tail_entities_with(&layout, "s_1", &resolver);

        assert_eq!(
            resolver.reads.load(Ordering::SeqCst),
            2,
            "only the two run payloads are read"
        );
        assert_eq!(entities.len(), 2);
        assert!(
            entities
                .iter()
                .all(|entity| entity["kind"] == "runtime.run")
        );
        assert!(
            entities
                .iter()
                .any(|entity| entity["value"]["id"] == "r_nested")
        );
        assert!(
            entities
                .iter()
                .any(|entity| entity["value"]["id"] == "r_whole")
        );
    }

    #[tokio::test]
    async fn a_tail_scan_stops_restoring_past_its_payload_budget() {
        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        let store = standalone_v3_store(&layout);
        let blobs = BlobStore::new(&layout);
        let mut frames = Vec::new();
        for index in 0..2 {
            let entity = json!({
                "kind": "runtime.run",
                "value": {
                    "id": format!("r_{index}"),
                    "sessionId": "s_1",
                    "padding": "p".repeat(3 * 1024 * 1024),
                },
            });
            let id = blobs
                .put(serde_json::to_string(&entity).expect("run").as_bytes())
                .expect("blob");
            frames.push(crate::storage::v3::Frame::object(
                &format!("run_{index}"),
                vec![id.as_str().to_owned()],
                crate::storage::v3::blob_ref(&id),
            ));
        }
        store.append("s_1", &frames).expect("append frames");

        let resolver = CountingResolver::new(&layout);
        let entities = tail_entities_with(&layout, "s_1", &resolver);

        assert_eq!(
            entities.len(),
            1,
            "the second record degrades past the restore budget"
        );
    }

    #[tokio::test]
    async fn a_replay_after_restart_returns_the_same_run_without_a_second_admission() {
        let runtime = log_runtime().await;
        
        runtime
            .store
            .append(
                "s_1",
                &[stored_run(json!({
                    "id": "r_1",
                    "sessionId": "s_1",
                    "status": "running",
                    "startedAt": "2026-11-17T00:00:00.000Z",
                    "metadata": {"runtime": {
                        "requestId": "submit:1",
                        "inputHash": "hash:original",
                    }}
                }))],
            )
            .expect("append run");
        
        let snapshot = runtime.router.snapshot("s_1").await.expect("snapshot");
        let request = SessionSubmitRequest {
            session_id: "s_1".into(),
            run_id: Some("r_retry".into()),
            request_id: Some("submit:1".into()),
            protocol_version: SESSION_PROTOCOL_VERSION,
            mode: SessionMode::Continue,
            input: input(),
            provider: provider(),
            policy: policy(),
            context: context(),
            tools: Vec::new(),
            persist: true,
            run_document: Some(json!({
                "id": "r_retry",
                "sessionId": "s_1",
                "status": "queued",
                "startedAt": "2026-11-17T00:00:01.000Z",
                "metadata": {
                    "executionLease": {
                        "sessionId": "s_1", "runId": "r_retry", "epoch": "1", "hostId": "host:1"
                    },
                    "runtime": {"inputHash": "hash:original"},
                }
            })),
            epoch: Some(snapshot.epoch),
            revision: Some(snapshot.revision),
            context_policy: None,
            max_payload_bytes: None,
        };

        let receipt = runtime
            .engine
            .submit(request)
            .await
            .expect("the log answers the retry");

        assert_eq!(receipt.run_id, "r_1", "the retry answers the admitted run");
        assert_eq!(receipt.loop_id, derived_loop_id("submit:1"));
        assert!(receipt.accepted && !receipt.queued);
        let after = runtime.router.snapshot("s_1").await.expect("snapshot");
        assert_eq!(after.active_run_id, None, "nothing was admitted again");
        assert_eq!(after.revision, snapshot.revision);
        assert!(runtime.engine.state().sessions.is_empty());
    }

    #[tokio::test]
    async fn a_reused_request_id_with_another_payload_is_a_conflict_after_restart() {
        let runtime = log_runtime().await;
        runtime
            .store
            .append(
                "s_1",
                &[stored_run(json!({
                    "id": "r_1",
                    "sessionId": "s_1",
                    "status": "running",
                    "startedAt": "2026-11-17T00:00:00.000Z",
                    "metadata": {"runtime": {
                        "requestId": "submit:1",
                        "inputHash": "hash:original",
                    }}
                }))],
            )
            .expect("append run");
        let snapshot = runtime.router.snapshot("s_1").await.expect("snapshot");
        let request = SessionSubmitRequest {
            session_id: "s_1".into(),
            run_id: Some("r_other".into()),
            request_id: Some("submit:1".into()),
            protocol_version: SESSION_PROTOCOL_VERSION,
            mode: SessionMode::New,
            input: input_with("different"),
            provider: provider(),
            policy: policy(),
            context: context(),
            tools: Vec::new(),
            persist: true,
            run_document: Some(json!({
                "id": "r_other",
                "sessionId": "s_1",
                "status": "queued",
                "metadata": {"runtime": {"inputHash": "hash:different"}}
            })),
            epoch: Some(snapshot.epoch),
            revision: Some(snapshot.revision),
            context_policy: None,
            max_payload_bytes: None,
        };

        let error = runtime
            .engine
            .submit(request)
            .await
            .expect_err("a different payload under the same request id");

        assert_eq!(error.code, SessionErrorCode::RequestConflict);
        let after = runtime.router.snapshot("s_1").await.expect("snapshot");
        assert_eq!(after.active_run_id, None, "nothing was admitted again");
        assert_eq!(after.revision, snapshot.revision);
    }

    #[tokio::test]
    async fn a_stored_run_without_the_payload_hash_cannot_replay() {
        let runtime = log_runtime().await;
        
        runtime
            .store
            .append(
                "s_1",
                &[stored_run(json!({
                    "id": "r_1",
                    "sessionId": "s_1",
                    "status": "running",
                    "startedAt": "2026-11-17T00:00:00.000Z",
                    "metadata": {"runtime": {"requestId": "submit:1"}}
                }))],
            )
            .expect("append run");
        let snapshot = runtime.router.snapshot("s_1").await.expect("snapshot");
        let mut request = SessionSubmitRequest {
            session_id: "s_1".into(),
            run_id: Some("r_retry".into()),
            request_id: Some("submit:1".into()),
            protocol_version: SESSION_PROTOCOL_VERSION,
            mode: SessionMode::Continue,
            input: input(),
            provider: provider(),
            policy: policy(),
            context: context(),
            tools: Vec::new(),
            persist: true,
            run_document: Some(json!({
                "id": "r_retry",
                "sessionId": "s_1",
                "status": "queued",
                "startedAt": "2026-11-17T00:00:01.000Z",
            })),
            epoch: Some(snapshot.epoch),
            revision: Some(snapshot.revision),
            context_policy: None,
            max_payload_bytes: None,
        };

        let error = runtime
            .engine
            .submit(request.clone())
            .await
            .expect_err("a stored run without an identity cannot replay");
        assert_eq!(error.code, SessionErrorCode::RequestConflict);

        request.run_document.as_mut().expect("document")["metadata"] =
            json!({"runtime": {"inputHash": "hash:original"}});
        let error = runtime
            .engine
            .submit(request)
            .await
            .expect_err("the stored side is still missing its identity");
        assert_eq!(error.code, SessionErrorCode::RequestConflict);
        let after = runtime.router.snapshot("s_1").await.expect("snapshot");
        assert_eq!(after.active_run_id, None, "nothing was admitted again");
        assert_eq!(after.revision, snapshot.revision);
    }

    #[tokio::test]
    async fn a_submit_without_the_payload_hash_cannot_replay_a_logged_run() {
        let runtime = log_runtime().await;
        runtime
            .store
            .append(
                "s_1",
                &[stored_run(json!({
                    "id": "r_1",
                    "sessionId": "s_1",
                    "status": "running",
                    "startedAt": "2026-11-17T00:00:00.000Z",
                    "metadata": {"runtime": {
                        "requestId": "submit:1",
                        "inputHash": "hash:original",
                    }}
                }))],
            )
            .expect("append run");
        let snapshot = runtime.router.snapshot("s_1").await.expect("snapshot");
        let request = SessionSubmitRequest {
            session_id: "s_1".into(),
            run_id: Some("r_retry".into()),
            request_id: Some("submit:1".into()),
            protocol_version: SESSION_PROTOCOL_VERSION,
            mode: SessionMode::Continue,
            input: input(),
            provider: provider(),
            policy: policy(),
            context: context(),
            tools: Vec::new(),
            persist: true,
            run_document: Some(json!({
                "id": "r_retry",
                "sessionId": "s_1",
                "status": "queued",
                "startedAt": "2026-11-17T00:00:01.000Z",
            })),
            epoch: Some(snapshot.epoch),
            revision: Some(snapshot.revision),
            context_policy: None,
            max_payload_bytes: None,
        };

        let error = runtime
            .engine
            .submit(request)
            .await
            .expect_err("a submit without an identity cannot replay");

        assert_eq!(error.code, SessionErrorCode::RequestConflict);
        let after = runtime.router.snapshot("s_1").await.expect("snapshot");
        assert_eq!(after.active_run_id, None, "nothing was admitted again");
        assert_eq!(after.revision, snapshot.revision);
    }

    #[tokio::test]
    async fn a_queue_restored_from_the_log_drains_every_row_in_order() {
        let runtime = log_runtime().await;
        let first = queued_input();
        let second = json!({
            "id": "inq_2",
            "enqueuedAt": "2026-11-17T00:00:01.000Z",
            "message": "second queued",
            "messageSource": "user",
        });
        
        runtime
            .store
            .append(
                "s_1",
                &[stored_run(json!({
                    "id": "r_1",
                    "sessionId": "s_1",
                    "status": "running",
                    "startedAt": "2026-11-17T00:00:00.000Z",
                    "metadata": {"runtime": {
                        "requestId": "submit:1",
                        "inputQueue": {
                            "items": [first.clone(), second.clone()],
                            "forceInjectItemId": Value::Null,
                            "revision": 2,
                        },
                    }}
                }))],
            )
            .expect("append run");

        runtime.engine.open_session("s_1").await;
        {
            let state = runtime.engine.state();
            let queue = state.queues.get("s_1").expect("the log rebuilt the queue");
            assert_eq!(queue.state.items, vec![first.clone(), second.clone()]);
            assert_eq!(queue.state.revision, 2);
        }

        
        let mut state = runtime.engine.state();
        assert!(matches!(
            pop_queued(&mut state, "s_1"),
            Some(PoppedRow::Restored)
        ));
        assert_eq!(state.queues["s_1"].state.items, vec![second.clone()]);
        assert_eq!(state.queues["s_1"].state.revision, 3);
        assert!(matches!(
            pop_queued(&mut state, "s_1"),
            Some(PoppedRow::Restored)
        ));
        assert!(
            !state.queues.contains_key("s_1"),
            "the drained queue is gone"
        );
        assert_eq!(
            state.released.get("s_1"),
            Some(&4),
            "the drain records the revision it retired"
        );
        assert!(pop_queued(&mut state, "s_1").is_none());
    }

    #[tokio::test]
    async fn a_released_restored_row_stays_released_after_the_opened_marker_evicts_it() {
        let runtime = log_runtime().await;
        let row = queued_input();
        
        runtime
            .store
            .append(
                "s_1",
                &[stored_run(json!({
                    "id": "r_1",
                    "sessionId": "s_1",
                    "status": "running",
                    "startedAt": "2026-11-17T00:00:00.000Z",
                    "metadata": {"runtime": {
                        "requestId": "submit:1",
                        "inputQueue": {
                            "items": [row],
                            "forceInjectItemId": Value::Null,
                            "revision": 1,
                        },
                    }}
                }))],
            )
            .expect("append run");
        runtime.engine.open_session("s_1").await;
        {
            let mut state = runtime.engine.state();
            state.sessions.insert(
                "s_1".into(),
                SessionOwner::Running {
                    loop_id: "aloop_1".into(),
                },
            );
        }

        let drained = release_run(
            &runtime.engine.state,
            "s_1",
            "aloop_1",
            Some("submit:1"),
            &RunOutcome::completed(COMPLETED_REASON),
            true,
        );
        assert!(
            drained.next.is_none(),
            "a restored row has no submit to promote"
        );
        assert!(
            drained
                .projection
                .as_ref()
                .is_some_and(|projection| projection["items"] == json!([])),
            "the drain hands back the emptied projection"
        );
        {
            let state = runtime.engine.state();
            assert!(
                !state.queues.contains_key("s_1"),
                "the drained queue is released"
            );
            assert_eq!(
                state.released.get("s_1"),
                Some(&2),
                "the release retires the restored revision"
            );
        }

        
        {
            let mut state = runtime.engine.state();
            for index in 0..=SUBMIT_RETENTION {
                state.opened.first_open(&format!("churn_{index}"));
            }
            assert!(!state.opened.seen.contains("s_1"), "the marker was evicted");
        }
        runtime.engine.open_session("s_1").await;
        {
            let state = runtime.engine.state();
            assert!(
                state
                    .queues
                    .get("s_1")
                    .is_none_or(|queue| queue.state.items.is_empty()),
                "the released row must not be restored"
            );
        }

        
        let projection = runtime.engine.queue_snapshot("s_1");
        assert_eq!(projection["items"], json!([]));
        let mut document = json!({
            "id": "r_2",
            "sessionId": "s_1",
            "status": "queued",
            "startedAt": "2026-11-17T00:00:02.000Z",
        });
        record_queue_state(&mut document, projection);
        runtime
            .store
            .append("s_1", &[stored_run(document)])
            .expect("append the stamped run");
        let restarted = SessionEngine::new(AgentLoopManager::default(), Arc::new(router()))
            .with_history(SessionHistory::new(Arc::clone(&runtime.store)));
        restarted.open_session("s_1").await;
        assert!(
            restarted
                .state()
                .queues
                .get("s_1")
                .is_none_or(|queue| queue.state.items.is_empty()),
            "a restart reads the shortened projection, not the released row"
        );
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_drained_restored_row_is_durable_before_the_next_admission() {
        let (base_url, _requests, _bodies, provider_task) = scripted_provider_with(TEXT_SSE).await;
        let runtime = durable_log_runtime().await;
        let row = queued_input();
        
        runtime
            .store
            .append(
                "s_1",
                &[stored_run(json!({
                    "id": "r_prev",
                    "sessionId": "s_1",
                    "status": "completed",
                    "startedAt": "2026-11-17T00:00:00.000Z",
                    "metadata": {"runtime": {
                        "requestId": "submit:prev",
                        "inputQueue": {
                            "items": [row.clone()],
                            "forceInjectItemId": Value::Null,
                            "revision": 1,
                        },
                    }},
                }))],
            )
            .expect("append the previous run");
        runtime.engine.open_session("s_1").await;
        assert_eq!(
            runtime.engine.state().queues["s_1"].state.items,
            vec![row],
            "the log rebuilt the queue"
        );

        
        let snapshot = runtime.router.snapshot("s_1").await.expect("snapshot");
        let request = SessionSubmitRequest {
            session_id: "s_1".into(),
            run_id: Some("r_1".into()),
            request_id: Some("submit:1".into()),
            protocol_version: SESSION_PROTOCOL_VERSION,
            mode: SessionMode::New,
            input: input_with("drain the restored row"),
            provider: serde_json::from_value(json!({
                "apiFormat": "openai",
                "providerId": "fixture",
                "baseUrl": base_url,
                "apiKey": "test-key",
                "model": "fixture",
                "prompt": [],
            }))
            .expect("provider"),
            policy: policy(),
            context: SessionContext {
                system_prompt: "system".into(),
                ..SessionContext::default()
            },
            tools: Vec::new(),
            persist: true,
            run_document: Some(json!({
                "id": "r_1",
                "sessionId": "s_1",
                "status": "queued",
                "startedAt": "2026-11-17T00:00:00.000Z",
                "metadata": {
                    "executionLease": {
                        "sessionId": "s_1",
                        "runId": "r_1",
                        "epoch": "1",
                        "hostId": "host:1"
                    },
                    "runtime": {"requestId": "submit:1"},
                }
            })),
            epoch: Some(snapshot.epoch),
            revision: Some(snapshot.revision),
            context_policy: None,
            max_payload_bytes: None,
        };
        runtime.engine.submit(request).await.expect("submit");

        
        let layout = runtime.store.layout().clone();
        let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
        loop {
            let scan = layout.clone();
            let projection = tokio::task::spawn_blocking(move || persisted_queue(&scan, "s_1"))
                .await
                .expect("tail scan");
            if projection
                .as_ref()
                .is_some_and(|queue| queue["items"] == json!([]))
            {
                break;
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "the drain was never recorded: {projection:?}"
            );
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        provider_task.abort();

        
        let restarted = SessionEngine::new(AgentLoopManager::default(), Arc::new(router()))
            .with_history(SessionHistory::new(Arc::clone(&runtime.store)));
        restarted.open_session("s_1").await;
        assert!(
            restarted
                .state()
                .queues
                .get("s_1")
                .is_none_or(|queue| queue.state.items.is_empty()),
            "the drained row must not come back as a ghost"
        );
        
        let run = persisted_run(&layout, "s_1", "submit:1").expect("run entity");
        assert_eq!(run["status"], "completed");
    }

    #[test]
    fn a_settled_run_releases_a_restored_row_and_starts_the_next_submit() {
        let state = Mutex::new(EngineState::default());
        {
            let mut guard = state.lock().expect("state");
            guard.sessions.insert(
                "s_1".into(),
                SessionOwner::Running {
                    loop_id: "aloop_1".into(),
                },
            );
            let mut queue = SessionQueue::default();
            queue
                .state
                .apply("enqueue", &queued_input())
                .expect("restored row");
            queue
                .enqueue(
                    queued_item("submit:2", &input_with("second")),
                    QueuedSubmit {
                        request: state_request("submit:2", "r_2", "second"),
                        plan: empty_plan(),
                        request_id: Some("submit:2".into()),
                        run_id: Some("r_2".into()),
                    },
                )
                .expect("enqueue");
            guard.queues.insert("s_1".into(), queue);
            guard.submits.begin("submit:1", "payload".into());
            guard.submits.accepted("submit:1", receipt("r_1"));
        }

        let next = release_run(
            &state,
            "s_1",
            "aloop_1",
            Some("submit:1"),
            &RunOutcome::completed(COMPLETED_REASON),
            true,
        )
        .next
        .expect("the submit behind the restored row is promoted");

        assert_eq!(next.run_id.as_deref(), Some("r_2"));
        let guard = state.lock().expect("state");
        assert!(
            guard.queues.get("s_1").is_none(),
            "the restored row was released"
        );
        assert!(matches!(
            guard.sessions.get("s_1"),
            Some(SessionOwner::Starting)
        ));
    }

    #[test]
    fn an_admitted_document_records_the_queue_the_run_leaves_behind() {
        let engine = SessionEngine::new(AgentLoopManager::default(), Arc::new(router()));
        let item = queued_input();
        {
            let mut state = engine.state();
            let mut queue = SessionQueue::default();
            queue.state.apply("enqueue", &item).expect("enqueue");
            state.queues.insert("s_1".into(), queue);
        }

        let snapshot = engine.queue_snapshot("s_1");

        assert_eq!(snapshot["items"], json!([item.clone()]));
        assert_eq!(snapshot["revision"], 1);
        let restored = restored_queue(&snapshot).expect("round trip");
        assert_eq!(restored.items, vec![item.clone()]);
        assert_eq!(restored.revision, 1);

        let mut document = json!({"id": "r_1", "sessionId": "s_1", "status": "queued"});
        record_queue_state(&mut document, snapshot);
        assert_eq!(
            document["metadata"]["runtime"]["inputQueue"]["items"],
            json!([item])
        );
    }

    #[test]
    fn a_document_near_the_store_budget_keeps_its_identity_instead_of_a_queue() {
        let mut document = json!({"id": "r_1", "blob": "x".repeat(MAX_RUN_DOCUMENT_BYTES)});
        record_queue_state(
            &mut document,
            json!({"items": [queued_input()], "revision": 1}),
        );

        assert!(document.pointer(INPUT_QUEUE_POINTER).is_none());
        assert_eq!(document["id"], "r_1");
    }

    #[test]
    fn the_body_hash_ignores_the_queue_projection_the_engine_records() {
        let base = json!({"id": "r_1", "sessionId": "s_1", "status": "queued"});
        let mut stamped = base.clone();
        record_queue_state(
            &mut stamped,
            json!({"items": [queued_input()], "revision": 1}),
        );

        let hash = submit_body_hash("s_1", "submit:1", "r_1", &input(), &base);
        assert_eq!(
            hash,
            submit_body_hash("s_1", "submit:1", "r_1", &input(), &stamped),
            "a moved queue must not change the admission identity"
        );
        assert_ne!(
            hash,
            submit_body_hash("s_1", "submit:1", "r_2", &input(), &base)
        );
    }

    #[tokio::test]
    async fn a_submit_releases_the_queued_input_its_document_carries() {
        let runtime = persisted_runtime().await;
        let item = queued_input();
        enqueue_queued_input(&runtime, &item).await;
        let request = queued_request(&runtime, "submit:queued", "r_queued", &item).await;
        let loop_id = format!("aloop_{:x}", Sha256::digest(b"submit:queued"));
        runtime
            .store
            .claim_agent_loop(
                &loop_id,
                "another-executor",
                Some("submit:queued"),
                Some("r_queued"),
            )
            .expect("claim");

        runtime
            .engine
            .submit(request)
            .await
            .expect_err("the loop cannot start");

        let queue = queued_input_state(&runtime).await;
        assert!(queue["items"].as_array().expect("items").is_empty());
        assert_eq!(queue["consumed"], item);
    }

    #[tokio::test]
    async fn admission_releases_the_queued_input_it_carries() {
        let runtime = persisted_runtime().await;
        let item = queued_input();
        enqueue_queued_input(&runtime, &item).await;
        let request = queued_request(&runtime, "submit:queued", "r_queued", &item).await;

        admit_request(&runtime, &request).await.expect("admitted");

        let queue = queued_input_state(&runtime).await;
        assert!(queue["items"].as_array().expect("items").is_empty());
        assert_eq!(
            queue["consumed"], item,
            "the released row is the delivered one"
        );
    }

    #[tokio::test]
    async fn a_replayed_admission_does_not_release_the_input_twice() {
        let runtime = persisted_runtime().await;
        let item = queued_input();
        enqueue_queued_input(&runtime, &item).await;
        let request = queued_request(&runtime, "submit:queued", "r_queued", &item).await;
        admit_request(&runtime, &request).await.expect("admitted");
        let first = queued_input_state(&runtime).await;
        admit_request(&runtime, &request)
            .await
            .expect("a retry replays its admission");

        let replay = queued_input_state(&runtime).await;
        assert!(replay["items"].as_array().expect("items").is_empty());
        assert_eq!(replay["consumed"], item);
        assert_eq!(
            replay["revision"], first["revision"],
            "a replay must not consume the row a second time"
        );
    }

    #[tokio::test]
    async fn an_admission_without_a_queued_input_leaves_the_queue_alone() {
        let runtime = persisted_runtime().await;
        let item = queued_input();
        enqueue_queued_input(&runtime, &item).await;
        let request = persisted_request(&runtime, "submit:plain", "r_plain").await;

        admit_request(&runtime, &request).await.expect("admitted");

        let queue = queued_input_state(&runtime).await;
        assert_eq!(queue["items"], json!([item]));
        assert!(queue["consumed"].is_null());
    }

    #[test]
    fn the_opening_message_is_only_published_when_the_gateway_did_not_store_it() {
        
        let stored = json!({"triggerMessageId": "msg_gateway"});
        assert!(opening_message("s_1", "r_1", Some(&stored), &input()).is_none());
        let fresh = json!({"metadata": {"runtime": {"requestId": "submit:1"}}});
        let message = opening_message("s_1", "r_1", Some(&fresh), &input()).expect("message");
        assert_eq!(message["id"], "msg_user_r_1");
        assert_eq!(message["metadata"]["requestId"], "submit:1");
        assert_eq!(message["content"], "hello");
        let empty = SessionInput {
            message: "   ".into(),
            content_parts: Vec::new(),
            message_source: None,
            model: None,
            reasoning_effort: None,
            references: Vec::new(),
        };
        assert!(
            opening_message("s_1", "r_1", Some(&fresh), &empty).is_none(),
            "a resumed run may carry no new user turn"
        );
    }

    #[test]
    fn the_opening_message_keeps_the_turns_references() {
        let mut input = input();
        input.references = vec![
            json!({"kind": "mcp", "id": "serena", "label": "serena"}),
            json!({"kind": "file", "id": "src/a.ts"}),
        ];

        let message = opening_message("s_1", "r_1", Some(&json!({})), &input).expect("message");

        assert_eq!(
            message["metadata"]["references"],
            json!([
                {"kind": "mcp", "id": "serena", "label": "serena"},
                {"kind": "file", "id": "src/a.ts"},
            ])
        );
    }

    #[test]
    fn an_opening_message_without_references_stores_no_reference_key() {
        let message = opening_message("s_1", "r_1", Some(&json!({})), &input()).expect("message");

        assert!(
            message["metadata"].get("references").is_none(),
            "an unselected turn leaves the key out: {message}"
        );
    }

    #[test]
    fn the_opening_message_keeps_a_media_reference_not_its_bytes() {
        let mut input = input();
        input.message = "look".into();
        input.content_parts = vec![json!({"type": "text", "text": "look"}), image_part()];

        let message = opening_message("s_1", "r_1", Some(&json!({})), &input).expect("message");

        let part = &message["contentParts"][1];
        assert_eq!(part["assetId"], image_part()["assetId"]);
        assert_eq!(part["inline"], json!(false));
        assert!(part.get("source").is_none(), "{message}");
        assert!(!message.to_string().contains("QUJD"));
    }

    #[test]
    fn a_queued_row_keeps_a_media_reference_not_its_bytes() {
        let mut input = input();
        input.message = "look".into();
        input.content_parts = vec![image_part()];

        let item = queued_item("submit:1", &input);

        let part = &item["contentParts"][0];
        assert_eq!(part["assetId"], image_part()["assetId"]);
        assert_eq!(part["inline"], json!(false));
        assert!(part.get("source").is_none(), "{item}");
        assert!(!item.to_string().contains("QUJD"));
    }

    #[tokio::test]
    async fn a_queued_run_the_store_refused_stays_retryable() {
        
        let runtime = persisted_runtime().await;
        let mut request = persisted_request(&runtime, "submit:2", "r_2").await;
        if let Some(document) = request.run_document.as_mut() {
            document["metadata"]["runtime"]["workspaceBindingRevision"] = json!(999);
        }
        runtime.engine.state().submits.queued(
            "submit:2",
            SessionSubmitReceipt {
                session_id: "s_1".into(),
                run_id: "r_2".into(),
                loop_id: "aloop_1".into(),
                accepted: true,
                queued: true,
            },
            "payload".into(),
        );

        runtime
            .engine
            .abandon_queued("s_1", Some(&request), Some("submit:2"), START_FAILED_REASON)
            .await;

        {
            let state = runtime.engine.state();
            assert!(
                state.submits.get("submit:2").is_none(),
                "a request the store never recorded must stay retryable"
            );
            assert!(state.sessions.get("s_1").is_none());
        }
        assert_eq!(
            run_finished_count(&runtime.router).await,
            0,
            "the store never admitted the run, so it has no terminal row"
        );

        let retry = persisted_request(&runtime, "submit:2", "r_2").await;
        assert!(matches!(
            runtime
                .engine
                .reserve(&retry, &empty_plan(), &retry.run_id)
                .expect("retryable"),
            Reservation::Start
        ));
    }

    
    struct V3HistoryRuntime {
        engine: SessionEngine,
        router: Arc<SessionShardRouter>,
        ops: Arc<HotOps>,
        store: Arc<crate::storage::v3::V3Store>,
        _dir: TempDir,
    }

    async fn v3_history_runtime() -> V3HistoryRuntime {
        let data = TempDir::new().expect("temp root");
        let layout = V3Layout::new(data.path().join("v3"));
        let store_root = data.path().join("v3").join("runtime-sidecar").join("jsonl");
        let jsonl = Arc::new(JsonlStore::open(&store_root).expect("history store"));
        let v3 = v3_store(&layout, &jsonl);
        let ops = Arc::new(HotOps::new(Arc::new(V3RuntimeRoot::open(Arc::clone(&v3)))));
        let store_router =
            Arc::new(SessionShardRouter::with_store(1, 16, Arc::clone(&ops)).expect("router"));
        let seed = json!({
            "id": "s_1",
            "projectId": "p_history",
            "status": "queued",
            "updatedAt": "2026-11-17T00:00:00.000Z",
        });
        store_router
            .ui_snapshot("s_1".into(), Some(serde_json::to_vec(&seed).expect("seed")))
            .await
            .expect("seed session");
        let loops =
            AgentLoopManager::new(Some(Arc::clone(&ops))).with_router(Arc::clone(&store_router));
        let history = Arc::new(crate::storage::jsonl::history::HistoryOps::with_engine(
            jsonl,
            crate::storage::jsonl::history::Engine::V3(Arc::clone(&v3)),
        ));
        let engine = SessionEngine::new(loops, Arc::new(router()))
            .with_router(Arc::clone(&store_router))
            .with_history_writer(Some(history));
        V3HistoryRuntime {
            engine,
            router: store_router,
            ops,
            store: v3,
            _dir: data,
        }
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_failed_loop_start_publishes_its_run_and_user_turn_to_history() {
        
        let runtime = v3_history_runtime().await;
        let loop_id = format!("aloop_{:x}", Sha256::digest(b"submit:1"));
        runtime
            .ops
            .claim_agent_loop(&loop_id, "another-executor", Some("submit:1"), Some("r_1"))
            .expect("claim");
        let snapshot = runtime.router.snapshot("s_1").await.expect("snapshot");
        let request = SessionSubmitRequest {
            session_id: "s_1".into(),
            run_id: Some("r_1".into()),
            request_id: Some("submit:1".into()),
            protocol_version: SESSION_PROTOCOL_VERSION,
            mode: SessionMode::New,
            input: input(),
            provider: provider(),
            policy: policy(),
            context: context(),
            tools: Vec::new(),
            persist: true,
            run_document: Some(json!({
                "id": "r_1",
                "sessionId": "s_1",
                "status": "queued",
                "startedAt": "2026-11-17T00:00:00.000Z",
                "metadata": {
                    "executionLease": {
                        "sessionId": "s_1",
                        "runId": "r_1",
                        "epoch": "1",
                        "hostId": "host:1"
                    }
                }
            })),
            epoch: Some(snapshot.epoch),
            revision: Some(snapshot.revision),
            context_policy: None,
            max_payload_bytes: None,
        };
        let error = runtime
            .engine
            .submit(request)
            .await
            .expect_err("the loop cannot start");
        assert_eq!(error.code, SessionErrorCode::LoopStartFailed);

        let history = SessionHistory::new(Arc::clone(&runtime.store))
            .try_load("s_1", 100_000, usize::MAX)
            .await
            .expect("history");
        let prompt = serde_json::to_string(&history.prompt).expect("prompt json");
        assert!(
            prompt.contains("hello"),
            "the user turn must be replayed after reload: {prompt}"
        );

        let meta = runtime
            .store
            .meta("s_1")
            .expect("meta")
            .expect("session meta");
        let frames = runtime.store.frames("s_1").expect("frames");
        let index = crate::storage::v3::project::index(&frames, &meta).expect("index");
        let run = index
            .entity_keys("run")
            .last()
            .map(|(_, entity)| entity.value.clone())
            .expect("run entity");
        assert_eq!(run["status"], "failed");
        assert_eq!(run["stopReason"], START_FAILED_REASON);
    }

    #[tokio::test]
    async fn a_queued_run_that_could_not_start_is_settled_as_failed() {
        
        let runtime = persisted_runtime().await;
        let request = persisted_request(&runtime, "submit:2", "r_2").await;
        
        runtime.engine.state().submits.queued(
            "submit:2",
            SessionSubmitReceipt {
                session_id: "s_1".into(),
                run_id: "r_2".into(),
                loop_id: "aloop_1".into(),
                accepted: true,
                queued: true,
            },
            "payload".into(),
        );
        runtime
            .engine
            .abandon_queued("s_1", Some(&request), Some("submit:2"), START_FAILED_REASON)
            .await;

        let view = session_view(&runtime.router).await;
        assert_eq!(view["run"]["status"], "failed");
        assert_eq!(view["run"]["stopReason"], START_FAILED_REASON);
        assert_eq!(run_finished_count(&runtime.router).await, 1);
        assert!(
            matches!(
                runtime.engine.state().submits.get("submit:2"),
                Some(SubmitRecord::Finished)
            ),
            "the answered request id stays closed"
        );
        let snapshot = runtime.router.snapshot("s_1").await.expect("snapshot");
        assert_eq!(snapshot.active_run_id, None);
        assert!(
            runtime.engine.state().sessions.get("s_1").is_none(),
            "the failed queued submit releases its session slot"
        );
    }

    #[test]
    fn the_terminal_document_carries_status_and_reason() {
        let base = json!({
            "id": "r_1",
            "sessionId": "s_1",
            "status": "queued",
            "completedAt": "stale",
            "stopReason": "old",
            "currentStep": 2
        });
        let encoded = terminal_document(Some(&base), &RunOutcome::completed(COMPLETED_REASON))
            .expect("completed");
        let document: Value = serde_json::from_slice(&encoded).expect("json");
        assert_eq!(document["status"], "completed");
        assert_eq!(document["currentStep"], 2);
        assert!(document.get("completedAt").is_none());
        assert_eq!(document["stopReason"], COMPLETED_REASON);

        let encoded =
            terminal_document(Some(&base), &RunOutcome::blocked("goal_stopped")).expect("blocked");
        let document: Value = serde_json::from_slice(&encoded).expect("json");
        assert_eq!(document["status"], "blocked");
        assert_eq!(document["stopReason"], "goal_stopped");

        let encoded = terminal_document(Some(&base), &RunOutcome::failed(START_FAILED_REASON))
            .expect("failed");
        let document: Value = serde_json::from_slice(&encoded).expect("json");
        assert_eq!(document["status"], "failed");
        assert_eq!(document["stopReason"], START_FAILED_REASON);

        assert!(
            terminal_document(None, &RunOutcome::completed(COMPLETED_REASON))
                .expect("transient")
                .is_empty()
        );
    }

    #[tokio::test]
    async fn an_oversized_run_document_is_refused_before_admission() {
        
        let engine = engine();
        let mut request = state_request("submit:1", "r_1", "hello");
        request.persist = true;
        request.epoch = Some(0);
        request.revision = Some(0);
        request.run_document = Some(json!({
            "id": "r_1",
            "sessionId": "s_1",
            "status": "queued",
            "startedAt": "2026-11-17T00:00:00.000Z",
            "blob": "x".repeat(MAX_RUN_DOCUMENT_BYTES),
        }));

        let error = engine
            .submit(request)
            .await
            .expect_err("oversized document");
        assert_eq!(error.code, SessionErrorCode::InvalidRunDocument);
        let state = engine.state();
        assert!(state.sessions.is_empty(), "nothing may be reserved");
        assert!(state.submits.get("submit:1").is_none());
    }

    #[tokio::test]
    async fn an_invalid_context_policy_is_refused_before_admission() {
        let runtime = persisted_runtime().await;
        let snapshot = runtime.router.snapshot("s_1").await.expect("snapshot");
        let mut request = persisted_request(&runtime, "submit:1", "r_1").await;
        request.context_policy = Some(ContextPolicy {
            context_limit: 10,
            ..compaction_policy()
        });

        let error = runtime
            .engine
            .submit(request)
            .await
            .expect_err("invalid policy");

        assert_eq!(error.code, SessionErrorCode::InvalidInput);
        let after = runtime.router.snapshot("s_1").await.expect("snapshot");
        assert_eq!(after.active_run_id, None, "no run may be activated");
        assert_eq!(after.revision, snapshot.revision);
        let state = runtime.engine.state();
        assert!(state.sessions.is_empty(), "nothing may be reserved");
        assert!(state.submits.get("submit:1").is_none());
    }

    #[tokio::test]
    async fn an_invalid_payload_ceiling_is_refused_before_reservation() {
        let engine = engine();
        let mut request = state_request("submit:1", "r_1", "hello");
        request.context_policy = Some(compaction_policy());
        request.max_payload_bytes = Some(1024);

        let error = engine
            .submit(request)
            .await
            .expect_err("the ceiling is below the policy floor");

        assert_eq!(error.code, SessionErrorCode::InvalidInput);
        let state = engine.state();
        assert!(state.sessions.is_empty(), "nothing may be reserved");
        assert!(state.submits.get("submit:1").is_none());
    }

    #[test]
    fn an_oversized_terminal_document_stays_within_the_store_budget() {
        
        let base = json!({
            "id": "r_1",
            "sessionId": "s_1",
            "status": "queued",
            "startedAt": "2026-11-17T00:00:00.000Z",
            "blob": "x".repeat(MAX_RUN_DOCUMENT_BYTES),
            "metadata": {
                "executionLease": {
                    "sessionId": "s_1",
                    "runId": "r_1",
                    "epoch": "1",
                    "hostId": "host:1"
                }
            }
        });
        let encoded = terminal_document(Some(&base), &RunOutcome::completed(COMPLETED_REASON))
            .expect("bounded terminal document");
        assert!(
            encoded.len() <= MAX_RUN_DOCUMENT_BYTES,
            "terminal document is {} bytes",
            encoded.len()
        );
        let document: Value = serde_json::from_slice(&encoded).expect("terminal json");
        assert_eq!(document["id"], "r_1");
        assert_eq!(document["sessionId"], "s_1");
        assert_eq!(document["status"], "completed");
        assert_eq!(document["stopReason"], COMPLETED_REASON);
        assert!(
            crate::runtime::completion::decode_run_document("s_1", "r_1", "completed", &encoded)
                .is_ok(),
            "the store must accept the bounded terminal document"
        );
    }

    fn queued_state() -> Mutex<EngineState> {
        let state = Mutex::new(EngineState::default());
        {
            let mut guard = state.lock().expect("state");
            guard.sessions.insert(
                "s_1".into(),
                SessionOwner::Running {
                    loop_id: "aloop_1".into(),
                },
            );
            let mut queue = SessionQueue::default();
            queue
                .enqueue(
                    queued_item("submit:2", &input_with("second")),
                    QueuedSubmit {
                        request: state_request("submit:2", "r_2", "second"),
                        plan: empty_plan(),
                        request_id: Some("submit:2".into()),
                        run_id: Some("r_2".into()),
                    },
                )
                .expect("enqueue");
            guard.queues.insert("s_1".into(), queue);
            guard.submits.begin("submit:1", "payload".into());
            guard.submits.accepted("submit:1", receipt("r_1"));
        }
        state
    }

    #[test]
    fn an_unsettled_run_does_not_drain_its_queue() {
        
        let state = queued_state();
        let next = release_run(
            &state,
            "s_1",
            "aloop_1",
            Some("submit:1"),
            &RunOutcome::completed(COMPLETED_REASON),
            false,
        )
        .next;
        assert!(next.is_none());
        let guard = state.lock().expect("state");
        assert_eq!(
            guard.queues["s_1"].state.items.len(),
            1,
            "the queued input must stay queued"
        );
        assert!(
            guard.submits.get("submit:1").is_none(),
            "the unsettled request must stay retryable"
        );
        assert!(guard.sessions.get("s_1").is_none());
    }

    #[test]
    fn a_settled_run_hands_the_queue_to_the_next_input() {
        let state = queued_state();
        let next = release_run(
            &state,
            "s_1",
            "aloop_1",
            Some("submit:1"),
            &RunOutcome::completed(COMPLETED_REASON),
            true,
        )
        .next
        .expect("the queued input is promoted");
        assert_eq!(next.run_id.as_deref(), Some("r_2"));
        let guard = state.lock().expect("state");
        assert!(matches!(
            guard.sessions.get("s_1"),
            Some(SessionOwner::Starting)
        ));
        assert!(matches!(
            guard.submits.get("submit:1"),
            Some(SubmitRecord::Finished)
        ));
    }

    #[tokio::test]
    async fn a_terminal_write_that_cannot_commit_reports_unsettled() {
        let runtime = persisted_runtime().await;
        let snapshot = runtime.router.snapshot("s_1").await.expect("snapshot");
        let terminal = RunTerminal::new(
            Some(PersistedRun {
                router: Arc::clone(&runtime.router),
                session_id: "s_1".into(),
                request_id: "submit:1".into(),
                run_id: "r_1".into(),
                
                epoch: snapshot.epoch.wrapping_add(1),
                revision: snapshot.revision,
            }),
            Some(json!({
                "id": "r_1",
                "sessionId": "s_1",
                "status": "queued",
                "startedAt": "2026-11-17T00:00:00.000Z",
            })),
        );
        assert!(
            !terminal
                .finish_once(&RunOutcome::failed(START_FAILED_REASON))
                .await,
            "a missing terminal transition is not settled"
        );
        assert_eq!(run_finished_count(&runtime.router).await, 0);
        let snapshot = runtime.router.snapshot("s_1").await.expect("snapshot");
        assert_eq!(snapshot.active_run_id, None);
    }

    #[tokio::test]
    async fn a_terminal_write_happens_once() {
        let runtime = persisted_runtime().await;
        let request = persisted_request(&runtime, "submit:1", "r_1").await;
        let admitted = runtime
            .engine
            .admit(
                "s_1",
                Some("submit:1"),
                Some("r_1"),
                &input(),
                true,
                request.run_document.as_ref(),
                request.epoch,
                request.revision,
            )
            .await
            .expect("admitted");
        let terminal = RunTerminal::new(admitted.persisted, request.run_document.clone());
        let outcome = RunOutcome::failed(START_FAILED_REASON);

        assert!(terminal.finish_once(&outcome).await);
        assert!(
            !terminal.finish_once(&outcome).await,
            "a repeated terminal write must be a no-op"
        );
        assert!(
            !terminal
                .finish_once(&RunOutcome::completed(COMPLETED_REASON))
                .await,
            "a different outcome must not overwrite the first terminal state"
        );
        let view = session_view(&runtime.router).await;
        assert_eq!(view["run"]["status"], "failed");
        assert_eq!(view["run"]["stopReason"], START_FAILED_REASON);
        assert_eq!(run_finished_count(&runtime.router).await, 1);
    }

    #[tokio::test]
    async fn a_terminal_write_survives_a_same_session_write_that_moved_the_revision() {
        let runtime = persisted_runtime().await;
        let request = persisted_request(&runtime, "submit:1", "r_1").await;
        let admitted = runtime
            .engine
            .admit(
                "s_1",
                Some("submit:1"),
                Some("r_1"),
                &input(),
                true,
                request.run_document.as_ref(),
                request.epoch,
                request.revision,
            )
            .await
            .expect("admitted");
        let persisted = admitted.persisted.expect("a persisted run");
        
        let snapshot = runtime.router.snapshot("s_1").await.expect("snapshot");
        runtime
            .router
            .queue_mutation(
                "s_1".into(),
                "queue:1".into(),
                snapshot.epoch,
                snapshot.revision,
                "enqueue".into(),
                serde_json::to_vec(&json!({
                    "id": "inq_1",
                    "enqueuedAt": "2026-11-17T00:00:00.000Z",
                    "message": "queued while the run is active",
                }))
                .expect("queue item"),
            )
            .await
            .expect("queue mutation");

        persisted
            .finish(
                request.run_document.as_ref(),
                &RunOutcome::failed(START_FAILED_REASON),
            )
            .await;

        let view = session_view(&runtime.router).await;
        assert_eq!(
            view["run"]["status"], "failed",
            "the terminal write must retry at the moved revision"
        );
        assert_eq!(view["run"]["stopReason"], START_FAILED_REASON);
        assert_eq!(run_finished_count(&runtime.router).await, 1);
        let snapshot = runtime.router.snapshot("s_1").await.expect("settled");
        assert_eq!(snapshot.active_run_id, None);
    }

    struct PanicOnceRecorder {
        panicked: AtomicBool,
        
        
        seen: watch::Sender<bool>,
    }

    impl RunRecorder for PanicOnceRecorder {
        fn record(&self, record: RunRecord<'_>) -> Result<(), RecordError> {
            if matches!(record, RunRecord::Event { .. })
                && !self.panicked.swap(true, Ordering::SeqCst)
            {
                self.seen.send_replace(true);
                panic!("driver recorder exploded");
            }
            Ok(())
        }

        fn flush(&self) -> futures_util::future::BoxFuture<'_, Result<(), RecordError>> {
            Box::pin(async { Ok(()) })
        }

        fn close(&self) -> futures_util::future::BoxFuture<'_, Result<(), RecordError>> {
            Box::pin(async { Ok(()) })
        }
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_panicking_driver_fails_the_run_and_frees_the_session() {
        let (panicked_tx, mut panicked_rx) = watch::channel(false);
        let recorder = Arc::new(PanicOnceRecorder {
            panicked: AtomicBool::new(false),
            seen: panicked_tx,
        });
        let runtime = persisted_runtime_with(Arc::clone(&recorder) as Arc<dyn RunRecorder>).await;
        let receipt = runtime
            .engine
            .submit(persisted_request(&runtime, "submit:1", "r_1").await)
            .await
            .expect("accepted");

        
        tokio::time::timeout(Duration::from_secs(5), panicked_rx.changed())
            .await
            .expect("the driver reaches the recorder")
            .expect("recorder watch");
        let mut done = runtime
            .engine
            .state()
            .drivers
            .get(&receipt.loop_id)
            .map(|driver| driver.done.clone());
        if let Some(done) = done.as_mut() {
            tokio::time::timeout(Duration::from_secs(5), wait_for_driver(done))
                .await
                .expect("panicking driver finishes");
        }

        let snapshot = runtime.router.snapshot("s_1").await.expect("snapshot");
        assert_eq!(snapshot.active_run_id, None);
        let view = session_view(&runtime.router).await;
        assert_eq!(view["run"]["status"], "failed");
        assert_eq!(view["run"]["stopReason"], DRIVER_PANICKED_REASON);
        assert_eq!(run_finished_count(&runtime.router).await, 1);
        assert!(
            runtime.engine.state().sessions.is_empty(),
            "a panicked driver must release its session slot"
        );

        
        let second = runtime
            .engine
            .submit(persisted_request(&runtime, "submit:2", "r_2").await)
            .await
            .expect("the session is reusable after a driver panic");
        let _ = runtime.engine.stop(&second.loop_id).await;
    }

    
    
    #[test]
    fn a_policy_update_reaches_the_driving_loop_only() {
        let engine = engine();
        let live: SharedPolicy = Arc::new(RwLock::new(policy()));
        let (done_tx, done) = watch::channel(false);
        engine.state().sessions.insert(
            "s_live".into(),
            SessionOwner::Running {
                loop_id: "aloop_1".into(),
            },
        );
        engine.state().drivers.insert(
            "aloop_1".into(),
            DriverHandle {
                cancel: Cancellation::new(),
                done,
                policy: Arc::clone(&live),
                termination: None,
            },
        );

        assert!(engine.update_policy(
            "s_live",
            &SessionPolicyUpdate {
                approval: Some(ApprovalMode::OnRisk),
                unrestricted: Some(true),
                rules: Some(Vec::new()),
                ..SessionPolicyUpdate::default()
            }
        ));
        let updated = live.read().expect("policy").clone();
        assert_eq!(updated.approval, ApprovalMode::OnRisk);
        assert!(updated.unrestricted);
        assert!(updated.rules.is_empty());

        
        
        assert!(!engine.update_policy("s_idle", &SessionPolicyUpdate::default()));
        drop(done_tx);
    }

    #[tokio::test]
    async fn stop_releases_admission_before_a_stuck_driver_finishes() {
        let (base_url, _seen, _release, _bodies, provider_task) = gated_provider().await;
        let runtime = persisted_runtime().await;
        let engine = &runtime.engine;
        let request = persisted_request(&runtime, "submit:stuck", "r_stuck").await;
        let admitted = engine
            .admit(
                "s_1",
                Some("submit:stuck"),
                Some("r_stuck"),
                &request.input,
                true,
                request.run_document.as_ref(),
                request.epoch,
                request.revision,
            )
            .await
            .expect("admission");
        let terminal = Arc::new(RunTerminal::new(admitted.persisted, request.run_document));
        let (done_tx, done) = watch::channel(false);
        let cancel = Cancellation::new();
        engine.state().sessions.insert(
            "s_1".into(),
            SessionOwner::Running {
                loop_id: "aloop_stuck".into(),
            },
        );
        engine.state().drivers.insert(
            "aloop_stuck".into(),
            DriverHandle {
                cancel: cancel.clone(),
                done: done.clone(),
                policy: Arc::new(RwLock::new(policy())),
                termination: Some(Arc::new(DriverTermination {
                    session_id: "s_1".into(),
                    request_id: Some("submit:stuck".into()),
                    recorder: Arc::new(NullRecorder),
                    terminal,
                })),
            },
        );
        engine.stop("aloop_stuck").await.expect("logical stop");
        assert!(cancel.is_cancelled());
        assert!(!*done.borrow(), "the old driver has not exited");
        assert!(
            runtime
                .router
                .snapshot("s_1")
                .await
                .expect("snapshot")
                .active_run_id
                .is_none()
        );
        let second = engine
            .submit(
                persisted_scoped_request(
                    &runtime,
                    Some(&base_url),
                    "submit:new",
                    "r_new",
                    input_with("new turn"),
                )
                .await,
            )
            .await
            .expect("new run admitted while the old driver is still alive");
        assert!(!second.queued);
        assert_eq!(
            runtime
                .router
                .snapshot("s_1")
                .await
                .expect("snapshot")
                .active_run_id
                .as_deref(),
            Some("r_new")
        );
        let stale = release_run(
            &engine.state,
            "s_1",
            "aloop_stuck",
            Some("submit:stuck"),
            &RunOutcome::interrupted(RUN_INTERRUPTED_REASON),
            false,
        );
        assert!(stale.next.is_none());
        assert!(
            matches!(engine.state().sessions.get("s_1"), Some(SessionOwner::Running { loop_id }) if loop_id == &second.loop_id)
        );
        drop(done_tx);
        engine.stop(&second.loop_id).await.expect("new run stopped");
        provider_task.abort();
    }

    #[tokio::test]
    async fn stop_cancels_the_tool_token_before_waiting_for_the_driver() {
        let engine = engine();
        let cancel = Cancellation::new();
        let (done_tx, done) = watch::channel(false);
        let observed = cancel.clone();
        let driver = tokio::spawn(async move {
            observed.cancelled().await;
            let _ = done_tx.send(true);
        });
        engine.state().drivers.insert(
            "aloop_1".into(),
            DriverHandle {
                cancel: cancel.clone(),
                done,
                policy: Arc::new(RwLock::new(policy())),
                termination: None,
            },
        );

        engine.stop("aloop_1").await.expect("stop");
        driver.await.expect("driver task");
        assert!(cancel.is_cancelled());
    }

    
    fn gate_tool(
        name: &str,
        route: ToolRoute,
        category: &str,
        mutability: ToolMutability,
    ) -> ToolDescriptor {
        ToolDescriptor {
            name: name.into(),
            description: name.into(),
            input_schema: json!({"type": "object"}),
            model_schema: json!({"type": "object"}),
            route,
            category: Some(category.into()),
            mutability: Some(mutability),
            idle_timeout_ms: None,
        }
    }

    
    async fn wait_for_event(router: &SessionShardRouter, kind: &str) -> Value {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
        loop {
            let events = router.replay("s_1", 0).await.expect("replay");
            if let Some(event) = events.iter().find(|event| event.kind == kind) {
                return serde_json::from_slice(&event.payload).expect("event payload");
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "event {kind} never appeared: {:?}",
                events
                    .iter()
                    .map(|event| event.kind.as_str())
                    .collect::<Vec<_>>()
            );
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    
    
    const HUMAN_ASK_SSE: &str = r#"data: {"object":"chat.completion.chunk","id":"chatcmpl-ask","model":"fixture","choices":[{"index":0,"delta":{"role":"assistant","tool_calls":[{"index":0,"id":"call_ask","type":"function","function":{"name":"human_ask","arguments":"{\"title\":\"Pick one\",\"questions\":[{\"id\":\"q1\",\"label\":\"Which?\"}]}"}}]},"finish_reason":null}]}

data: {"object":"chat.completion.chunk","id":"chatcmpl-ask","model":"fixture","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}

data: [DONE]

"#;

    #[tokio::test]
    async fn a_parked_permission_runs_the_tool_once_after_its_answer() {
        let (base_url, requests, _bodies, provider_task) = scripted_provider().await;
        let runtime = persisted_runtime().await;
        let mut request = persisted_scoped_request(
            &runtime,
            Some(&base_url),
            "submit:permission",
            "r_perm",
            input(),
        )
        .await;
        request.policy.approval = ApprovalMode::OnRisk;
        request.tools = vec![gate_tool(
            "echo",
            ToolRoute::Native,
            "shell",
            ToolMutability::Write,
        )];
        runtime.engine.submit(request).await.expect("submit");

        let requested = wait_for_event(&runtime.router, "permission_requested").await;
        assert_eq!(requested["state"]["status"], "waiting_permission");
        let permission_id = requested["chunk"]["permission"]["id"]
            .as_str()
            .expect("permission id")
            .to_owned();
        assert_eq!(
            requested["chunk"]["permission"]["metadata"]["engine"],
            "rust"
        );
        assert_eq!(
            requested["chunk"]["permission"]["resumeToken"],
            "r_perm:1:call_echo"
        );

        let answered = runtime
            .engine
            .answer_permission(
                "s_1",
                SessionAnswerPermissionRequest {
                    permission_id: permission_id.clone(),
                    reply: PermissionReply::Once,
                    message: None,
                },
            )
            .await
            .expect("answer");
        assert!(answered.resumed);
        assert!(!answered.replayed);
        assert_eq!(answered.run_id, "r_perm");

        let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
        while run_finished_count(&runtime.router).await == 0 {
            assert!(
                tokio::time::Instant::now() < deadline,
                "the run never finished after its permission was answered"
            );
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        
        assert_eq!(requests.load(Ordering::SeqCst), 2);

        let resolved = wait_for_event(&runtime.router, "permission_resolved").await;
        assert_eq!(resolved["chunk"]["permission"]["action"], "allow");
        assert_eq!(resolved["chunk"]["permission"]["userReply"], "once");
        assert_eq!(resolved["state"]["status"], "running");

        
        let replay = runtime
            .engine
            .answer_permission(
                "s_1",
                SessionAnswerPermissionRequest {
                    permission_id: permission_id.clone(),
                    reply: PermissionReply::Once,
                    message: None,
                },
            )
            .await
            .expect("replay");
        assert!(!replay.resumed);
        assert!(replay.replayed);
        assert_eq!(
            requests.load(Ordering::SeqCst),
            2,
            "a replayed answer must not execute the tool again"
        );

        let conflict = runtime
            .engine
            .answer_permission(
                "s_1",
                SessionAnswerPermissionRequest {
                    permission_id: permission_id.clone(),
                    reply: PermissionReply::Reject,
                    message: None,
                },
            )
            .await
            .expect_err("a different decision conflicts");
        assert_eq!(conflict.code, SessionErrorCode::RequestConflict);

        let unknown = runtime
            .engine
            .answer_permission(
                "s_1",
                SessionAnswerPermissionRequest {
                    permission_id: "pd_missing".into(),
                    reply: PermissionReply::Once,
                    message: None,
                },
            )
            .await
            .expect_err("nothing is parked");
        assert_eq!(unknown.code, SessionErrorCode::PermissionNotPending);

        provider_task.abort();
    }

    #[tokio::test]
    async fn a_parked_permission_is_listed_in_the_session_history() {
        let (base_url, _requests, _bodies, provider_task) = scripted_provider().await;
        let runtime = v3_history_runtime().await;
        let snapshot = runtime.router.snapshot("s_1").await.expect("snapshot");
        let mut provider = provider();
        provider.base_url = Some(base_url);
        let mut policy = policy();
        policy.approval = ApprovalMode::OnRisk;
        let request = SessionSubmitRequest {
            session_id: "s_1".into(),
            run_id: Some("r_listed".into()),
            request_id: Some("submit:permission-history".into()),
            protocol_version: SESSION_PROTOCOL_VERSION,
            mode: SessionMode::New,
            input: input(),
            provider,
            policy,
            context: context(),
            tools: vec![gate_tool(
                "echo",
                ToolRoute::Native,
                "shell",
                ToolMutability::Write,
            )],
            persist: true,
            run_document: Some(json!({
                "id": "r_listed",
                "sessionId": "s_1",
                "status": "queued",
                "startedAt": "2026-11-17T00:00:00.000Z",
                "metadata": {
                    "executionLease": {
                        "sessionId": "s_1",
                        "runId": "r_listed",
                        "epoch": "1",
                        "hostId": "host:1"
                    }
                }
            })),
            epoch: Some(snapshot.epoch),
            revision: Some(snapshot.revision),
            context_policy: None,
            max_payload_bytes: None,
        };
        runtime.engine.submit(request).await.expect("submit");

        let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
        let permission_id = loop {
            let events = runtime.router.replay("s_1", 0).await.expect("replay");
            if let Some(event) = events
                .iter()
                .find(|event| event.kind == "permission_requested")
            {
                let payload: Value = serde_json::from_slice(&event.payload).expect("event payload");
                break payload["chunk"]["permission"]["id"]
                    .as_str()
                    .expect("permission id")
                    .to_owned();
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "permission_requested never appeared"
            );
            tokio::time::sleep(Duration::from_millis(20)).await;
        };

        
        let history = runtime
            .engine
            .history_writer
            .as_ref()
            .expect("history writer");
        let listed = loop {
            let bytes = history
                .command_async(
                    "s_1".into(),
                    "list:permissions".into(),
                    "list_permissions".into(),
                    b"{}".to_vec(),
                )
                .await
                .expect("list permissions");
            let value: Value = serde_json::from_slice(&bytes).expect("list json");
            let items = value["items"].as_array().cloned().unwrap_or_default();
            if let Some(item) = items
                .iter()
                .find(|item| item["id"].as_str() == Some(permission_id.as_str()))
            {
                break item.clone();
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "the parked permission never reached history"
            );
            tokio::time::sleep(Duration::from_millis(20)).await;
        };
        assert_eq!(listed["action"], "ask");
        assert_eq!(listed["sessionId"], "s_1");
        assert_eq!(listed["runId"], "r_listed");
        assert_eq!(listed["metadata"]["engine"], "rust");
        assert!(listed["resolvedAt"].is_null());

        provider_task.abort();
    }

    #[tokio::test]
    async fn a_rejected_permission_blocks_the_run_and_starts_no_more_steps() {
        let (base_url, requests, _bodies, provider_task) = scripted_provider().await;
        
        let runtime = v3_history_runtime().await;
        let snapshot = runtime.router.snapshot("s_1").await.expect("snapshot");
        let mut provider = provider();
        provider.base_url = Some(base_url);
        let mut policy = policy();
        policy.approval = ApprovalMode::OnRisk;
        let request = SessionSubmitRequest {
            session_id: "s_1".into(),
            run_id: Some("r_deny".into()),
            request_id: Some("submit:deny".into()),
            protocol_version: SESSION_PROTOCOL_VERSION,
            mode: SessionMode::New,
            input: input(),
            provider,
            policy,
            context: context(),
            tools: vec![gate_tool(
                "echo",
                ToolRoute::Native,
                "write",
                ToolMutability::Write,
            )],
            persist: true,
            run_document: Some(json!({
                "id": "r_deny",
                "sessionId": "s_1",
                "status": "queued",
                "startedAt": "2026-11-17T00:00:00.000Z",
                "metadata": {
                    "executionLease": {
                        "sessionId": "s_1",
                        "runId": "r_deny",
                        "epoch": "1",
                        "hostId": "host:1"
                    }
                }
            })),
            epoch: Some(snapshot.epoch),
            revision: Some(snapshot.revision),
            context_policy: None,
            max_payload_bytes: None,
        };
        runtime.engine.submit(request).await.expect("submit");

        let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
        let permission_id = loop {
            let events = runtime.router.replay("s_1", 0).await.expect("replay");
            if let Some(event) = events
                .iter()
                .find(|event| event.kind == "permission_requested")
            {
                let payload: Value = serde_json::from_slice(&event.payload).expect("event payload");
                break payload["chunk"]["permission"]["id"]
                    .as_str()
                    .expect("permission id")
                    .to_owned();
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "permission_requested never appeared"
            );
            tokio::time::sleep(Duration::from_millis(20)).await;
        };
        let answered = runtime
            .engine
            .answer_permission(
                "s_1",
                SessionAnswerPermissionRequest {
                    permission_id: permission_id.clone(),
                    reply: PermissionReply::Reject,
                    message: Some("not this time".into()),
                },
            )
            .await
            .expect("answer");
        assert!(answered.resumed);

        loop {
            let view = session_view(&runtime.router).await;
            if view["run"]["status"] == "blocked"
                && view["session"]["activeRunId"].is_null()
                && run_finished_count(&runtime.router).await == 1
                && runtime.engine.state().sessions.is_empty()
            {
                break;
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "the run did not settle as blocked: {view}"
            );
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        
        assert_eq!(requests.load(Ordering::SeqCst), 1);
        let resolved = wait_for_event(&runtime.router, "permission_resolved").await;
        assert_eq!(resolved["chunk"]["permission"]["action"], "deny");
        assert_eq!(resolved["chunk"]["permission"]["userReply"], "reject");
        
        let replay = runtime
            .engine
            .answer_permission(
                "s_1",
                SessionAnswerPermissionRequest {
                    permission_id,
                    reply: PermissionReply::Reject,
                    message: Some("not this time".into()),
                },
            )
            .await
            .expect("replay");
        assert!(replay.replayed);
        provider_task.abort();
    }

    #[tokio::test]
    async fn a_parked_form_resumes_with_the_user_reply() {
        let (base_url, requests, bodies, provider_task) =
            scripted_provider_with(HUMAN_ASK_SSE).await;
        let runtime = persisted_runtime().await;
        let mut request =
            persisted_scoped_request(&runtime, Some(&base_url), "submit:form", "r_form", input())
                .await;
        request.tools = vec![gate_tool(
            "human_ask",
            ToolRoute::Rpc,
            "task",
            ToolMutability::Task,
        )];
        runtime.engine.submit(request).await.expect("submit");

        let requested = wait_for_event(&runtime.router, "interaction_requested").await;
        assert_eq!(requested["state"]["status"], "waiting_input");
        let interaction_id = requested["chunk"]["interaction"]["id"]
            .as_str()
            .expect("interaction id")
            .to_owned();
        assert_eq!(requested["chunk"]["interaction"]["engine"], "rust");

        
        let stale = runtime
            .engine
            .answer_interaction(
                "s_1",
                SessionAnswerInteractionRequest {
                    interaction_id: interaction_id.clone(),
                    revision: Some(2),
                    reply: json!({"revision": 2, "action": "submit", "answers": {}}),
                },
            )
            .await
            .expect_err("stale revision");
        assert_eq!(stale.code, SessionErrorCode::StaleRevision);

        let reply = json!({"revision": 1, "action": "submit", "answers": {"q1": "yes"}});
        let answered = runtime
            .engine
            .answer_interaction(
                "s_1",
                SessionAnswerInteractionRequest {
                    interaction_id: interaction_id.clone(),
                    revision: Some(1),
                    reply: reply.clone(),
                },
            )
            .await
            .expect("answer");
        assert!(answered.resumed);

        let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
        while run_finished_count(&runtime.router).await == 0 {
            assert!(
                tokio::time::Instant::now() < deadline,
                "the run never finished after its form was answered"
            );
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert_eq!(requests.load(Ordering::SeqCst), 2);
        
        let bodies = bodies.lock().expect("provider bodies").clone();
        let second = serde_json::to_string(&bodies[1]).expect("second body");
        assert!(second.contains("q1"), "form reply missing: {second}");
        assert!(second.contains("yes"), "form answer missing: {second}");

        let resolved = wait_for_event(&runtime.router, "interaction_resolved").await;
        assert_eq!(resolved["chunk"]["interaction"]["status"], "answered");
        assert_eq!(
            resolved["chunk"]["interaction"]["response"]["answers"]["q1"],
            "yes"
        );
        let consumed = wait_for_event(&runtime.router, "interaction_consumed").await;
        assert_eq!(consumed["state"]["status"], "running");
        assert!(consumed["chunk"]["interaction"]["consumedAt"].is_string());

        let replay = runtime
            .engine
            .answer_interaction(
                "s_1",
                SessionAnswerInteractionRequest {
                    interaction_id: interaction_id.clone(),
                    revision: Some(1),
                    reply: reply.clone(),
                },
            )
            .await
            .expect("replay");
        assert!(replay.replayed);
        let conflict = runtime
            .engine
            .answer_interaction(
                "s_1",
                SessionAnswerInteractionRequest {
                    interaction_id,
                    revision: Some(1),
                    reply: json!({"revision": 1, "action": "submit", "answers": {"q1": "no"}}),
                },
            )
            .await
            .expect_err("a different answer conflicts");
        assert_eq!(conflict.code, SessionErrorCode::RequestConflict);
        provider_task.abort();
    }
}
