


use super::event_budget::{self, EventBudget, EventPermit, TERMINAL_RESERVE};
use crate::agent::context::{self as loop_context, Compaction, ContextAction, ContextPolicy};
use crate::agent::acceptance;
use crate::agent::policy::{self as loop_policy, Decision, Disposition, RuntimeBinding};
use crate::llm::continuation::continuing_provider_events;
use crate::llm::errors::InvalidToolArguments;
use crate::llm::{completion::provider_events, contract::ProviderRequest};
use crate::runtime::{actor::SessionShardRouter, execution::ExecutionLease};
use crate::session::tools::DeliveryEffect;
use crate::storage::jsonl::hot::HotOps as HotStore;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::sync::{Mutex, MutexGuard, watch};
use tracing::Instrument;
use uuid::Uuid;

const MAX_PENDING_EVENT_BYTES: usize = 32 * 1024 * 1024;
const TERMINAL_RETENTION_MS: u64 = 15 * 60 * 1000;
const MAX_ACTIVE_LOOPS: usize = 128;
const MAX_TOOL_ARGUMENT_RETRIES: u32 = 2;



const MAX_MODEL_RETRIES: u32 = 3;




const MAX_EMPTY_TURNS: u32 = 3;
const MAX_PENDING_RUN_INPUTS: usize = 20;
const MAX_RUN_INPUT_RECEIPTS: usize = 128;
const MAX_RUN_INPUT_BYTES: usize = 64 * 1024;


#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct RunInput {
    pub run_id: Option<String>,
    pub message: String,
    pub user_input: Option<crate::session::contracts::SessionInput>,
    
    pub replace_key: Option<String>,
    #[serde(default)]
    pub wake_on_finish: bool,
}

struct PendingRunInput {
    parts: Vec<Value>,
    bytes: usize,
    replace_key: Option<String>,
    wake_on_finish: bool,
}

#[derive(Default)]
struct RunInputs {
    pending: Vec<PendingRunInput>,
    receipts: VecDeque<(String, [u8; 32])>,
}

impl RunInputs {
    fn append_to_prompt(&mut self, prompt: &mut Vec<Value>) {
        let parts: Vec<_> = self.pending.drain(..).flat_map(|input| input.parts).collect();
        if !parts.is_empty() {
            prompt.push(json!({"role":"user","content":parts}));
        }
    }
}

type LoopError = Box<dyn std::error::Error + Send + Sync>;
fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub(crate) struct AgentLoopRequest {
    #[serde(flatten)]
    pub provider: ProviderRequest,
    
    #[serde(default, rename = "maxSteps", skip_serializing_if = "Option::is_none")]
    pub legacy_max_steps: Option<u64>,
    #[serde(default, rename = "runtimeBinding")]
    pub runtime_binding: Option<RuntimeBinding>,
    #[serde(default, rename = "requestId")]
    pub request_id: Option<String>,
    #[serde(default, rename = "contextPolicy")]
    pub context_policy: Option<ContextPolicy>,
    #[serde(default, rename = "executionContext")]
    pub execution_context: Option<ExecutionLease>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub(crate) struct ToolResultRequest {
    #[serde(rename = "loopId")]
    pub loop_id: String,
    #[serde(rename = "toolCallId")]
    pub tool_call_id: String,
    pub result: Value,
    #[serde(default, rename = "isError")]
    pub is_error: bool,
    #[serde(default, rename = "deliveryEffect")]
    pub delivery_effect: DeliveryEffect,
    #[serde(default, rename = "executionContext")]
    pub execution_context: Option<ExecutionLease>,
}

impl ToolResultRequest {
    fn fingerprint(&self) -> [u8; 32] {
        let mut value = json!([self.is_error, self.result, self.delivery_effect]);
        value.sort_all_objects();
        Sha256::digest(serde_json::to_vec(&value).expect("tool results serialize")).into()
    }
}







#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ToolProgressRequest {
    pub loop_id: String,
    pub tool_call_id: String,
    
    pub step: Option<u64>,
    
    pub progress: Value,
    pub execution_context: Option<ExecutionLease>,
}

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct ResumeLoopRequest {
    #[serde(rename = "loopId")]
    pub loop_id: String,
    
    
    
    #[serde(default, rename = "providerSwap")]
    pub provider_swap: bool,
    #[serde(flatten)]
    pub request: AgentLoopRequest,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StepContextRequest {
    pub loop_id: String,
    pub context_id: String,
    pub system_prompt: String,
    pub tools: Vec<Value>,
    #[serde(default)]
    pub before_model_tools: Vec<ContextToolCall>,
    #[serde(default)]
    pub completion_check: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub completion: Option<CompletionReview>,
    
    
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt: Option<Vec<Value>>,
    
    #[serde(default)]
    pub compacted: bool,
    #[serde(default)]
    pub execution_context: Option<ExecutionLease>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub(crate) struct ContextToolCall {
    pub id: String,
    pub name: String,
    pub input: Value,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub(crate) struct CompletionReview {
    pub content: String,
    #[serde(default)]
    pub retry: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "stage", rename_all = "snake_case")]
enum Phase {
    Prepare {
        step: u32,
    },
    Context {
        step: u32,
        context_id: String,
    },
    Model {
        step: u32,
        attempt: u32,
    },
    Review {
        step: u32,
        context_id: String,
        disposition: Disposition,
    },
    Compact {
        step: u32,
        plan: Compaction,
    },
    Tools {
        step: u32,
        calls: Vec<String>,
    },
    Finish {
        step: u32,
        #[serde(default)]
        disposition: Option<Disposition>,
    },
}

#[derive(Clone, Serialize, Deserialize)]
struct ToolArgumentRetry {
    attempt: u32,
    error: String,
}

#[derive(Clone, Serialize, Deserialize)]
struct ModelRetry {
    attempt: u32,
    reason: String,
    error: String,
}

#[derive(Clone)]
struct ExecutionState {
    initial_hash: String,
    
    
    
    request: Arc<AgentLoopRequest>,
    phase: Phase,
    pending: HashSet<String>,
    results: HashMap<String, ToolResultRequest>,
    call_tools: HashMap<String, String>,
    acceptance: acceptance::Progress,
    step_context: Option<StepContextRequest>,
    
    compacted_step: Option<u32>,
    context_repair_step: Option<u32>,
    context_correction: Option<String>,
    tool_argument_retry: Option<ToolArgumentRetry>,
    model_retry: Option<ModelRetry>,
    
    empty_turns: u32,
    sequence: u64,
    terminal_at: Option<u64>,
    cancel_requested: bool,
}

struct LoopState {
    version: u64,
    execution: ExecutionState,
    events: VecDeque<LoopEvent>,
    acknowledged: u64,
    pending_bytes: usize,
    terminal_results: HashMap<String, [u8; 32]>,
    running: bool,
    failure: Option<String>,
    run_inputs: RunInputs,
}


#[derive(Clone)]
struct LoopEvent {
    sequence: u64,
    bytes: Arc<[u8]>,
    _budget: Option<Arc<EventPermit>>,
}

impl LoopEvent {
    fn encode(loop_id: &str, sequence: u64, mut value: Value) -> Result<Self, LoopError> {
        Self::encode_in_place(loop_id, sequence, &mut value)
    }

    
    
    
    fn encode_in_place(loop_id: &str, sequence: u64, value: &mut Value) -> Result<Self, LoopError> {
        let object = value.as_object_mut().ok_or("invalid loop event")?;
        object.insert("loopId".into(), json!(loop_id));
        object.insert("sequence".into(), json!(sequence));
        let mut bytes = serde_json::to_vec(value)?;
        bytes.push(b'\n');
        Ok(Self {
            sequence,
            bytes: bytes.into(),
            _budget: None,
        })
    }
}



const TERMINAL_FALLBACK_ERROR_BYTES: usize = 16 * 1024;


const SHUTDOWN_CANCEL_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);




fn compact_terminal(outcome: &Value, commit_error: &str) -> Value {
    fn bounded(text: &str) -> String {
        if text.len() <= TERMINAL_FALLBACK_ERROR_BYTES {
            return text.to_owned();
        }
        let mut end = TERMINAL_FALLBACK_ERROR_BYTES;
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        format!("{}… [truncated]", &text[..end])
    }
    match outcome["type"].as_str() {
        Some("cancelled") => json!({"type":"cancelled"}),
        Some("done") => json!({"type":"done","steps":outcome["steps"].clone(),"disposition":null}),
        Some("error") => json!({
            "type":"error",
            "error": bounded(outcome["error"].as_str().unwrap_or(commit_error)),
        }),
        _ => json!({"type":"error","error": bounded(commit_error)}),
    }
}

impl LoopState {
    fn check_cursor(&self, after: u64) -> Result<(), LoopError> {
        if after < self.acknowledged {
            return Err("event cursor expired: output was already acknowledged by the host".into());
        }
        if after > self.execution.sequence {
            return Err("event cursor is ahead of the loop".into());
        }
        Ok(())
    }

    fn acknowledge(&mut self, through: u64) -> Result<(), LoopError> {
        if through <= self.acknowledged {
            return Ok(());
        }
        self.check_cursor(through)?;
        while self
            .events
            .front()
            .is_some_and(|event| event.sequence <= through)
        {
            self.pending_bytes -= self.events.pop_front().unwrap().bytes.len();
        }
        self.acknowledged = through;
        Ok(())
    }
}

struct LoopHandle {
    budget: Arc<EventBudget>,
    id: String,
    store: Option<Arc<HotStore>>,
    router: Option<Arc<SessionShardRouter>>,
    state: Mutex<LoopState>,
    changed: watch::Sender<u64>,
    cancel: watch::Sender<bool>,
}

impl LoopHandle {
    
    async fn commit<'a>(
        &'a self,
        mut state: MutexGuard<'a, LoopState>,
        next: ExecutionState,
        events: Vec<Value>,
        terminal: bool,
    ) -> Result<MutexGuard<'a, LoopState>, LoopError> {
        let version = state.version;
        let mut local = self.changed.subscribe();
        let mut global = self.budget.changed.subscribe();
        let mut cancel = self.cancel.subscribe();
        
        
        let mut next = Some(next);
        loop {
            if let Some(error) = &state.failure {
                return Err(error.clone().into());
            }
            if !terminal && state.execution.cancel_requested {
                return Ok(state);
            }
            if state.version != version {
                return Err("execution changed while waiting for delivery capacity; refusing a stale state update".into());
            }
            
            
            
            let mut published = Vec::with_capacity(events.len());
            let mut sequence = state.execution.sequence;
            for value in &events {
                sequence += 1;
                published.push(LoopEvent::encode(&self.id, sequence, value.clone())?);
            }
            let bytes = published.iter().map(|e| e.bytes.len()).sum::<usize>();
            let limit = if terminal {
                TERMINAL_RESERVE
            } else {
                MAX_PENDING_EVENT_BYTES - TERMINAL_RESERVE
            };
            if bytes > limit {
                return Err("agent loop event exceeds delivery byte budget".into());
            }
            let room = state.pending_bytes + bytes <= MAX_PENDING_EVENT_BYTES
                && (terminal
                    || state.pending_bytes + bytes <= MAX_PENDING_EVENT_BYTES - TERMINAL_RESERVE);
            if bytes == 0 || room {
                let permit = self.budget.try_reserve(bytes, terminal);
                if bytes == 0 || permit.is_some() {
                    for event in &mut published {
                        event._budget = permit.clone();
                    }
                    let mut next = next.take().expect("commit publishes once");
                    if terminal {
                        next.terminal_at = Some(now_ms());
                    }
                    next.sequence = sequence;
                    state.execution = next;
                    state.version += 1;
                    state.pending_bytes += bytes;
                    state.events.extend(published);
                    self.changed.send_modify(|revision| *revision += 1);
                    return Ok(state);
                }
            }
            drop(state);
            tokio::select! {
                _=local.changed()=>{},
                _=global.changed()=>{},
                _=cancel.changed(),if !terminal=>{},
            }
            state = self.state.lock().await;
        }
    }

    async fn emit(&self, mut event: Value, terminal: bool) -> Result<(), LoopError> {
        let mut local = self.changed.subscribe();
        let mut global = self.budget.changed.subscribe();
        let mut cancel = self.cancel.subscribe();
        
        let mut cached: Option<LoopEvent> = None;
        loop {
            let mut state = self.state.lock().await;
            if state.execution.terminal_at.is_some() {
                return Err("agent loop is already terminal".into());
            }
            if let Some(error) = &state.failure {
                return Err(error.clone().into());
            }
            if !terminal && state.execution.cancel_requested {
                return Ok(());
            }
            let sequence = state.execution.sequence + 1;
            let mut encoded = match cached.take() {
                Some(encoded) if encoded.sequence == sequence => encoded,
                _ => LoopEvent::encode_in_place(&self.id, sequence, &mut event)?,
            };
            let bytes = encoded.bytes.len();
            let limit = if terminal {
                TERMINAL_RESERVE
            } else {
                MAX_PENDING_EVENT_BYTES - TERMINAL_RESERVE
            };
            if bytes > limit {
                return Err("agent loop event exceeds delivery byte budget".into());
            }
            let room = state.pending_bytes + bytes <= MAX_PENDING_EVENT_BYTES
                && (terminal
                    || state.pending_bytes + bytes <= MAX_PENDING_EVENT_BYTES - TERMINAL_RESERVE);
            if room {
                if let Some(permit) = self.budget.try_reserve(bytes, terminal) {
                    encoded._budget = Some(permit);
                    state.execution.sequence = sequence;
                    state.version += 1;
                    state.pending_bytes += bytes;
                    if terminal {
                        state.execution.terminal_at = Some(now_ms());
                        state.run_inputs.pending.clear();
                    }
                    state.events.push_back(encoded);
                    self.changed.send_modify(|revision| *revision += 1);
                    return Ok(());
                }
            }
            cached = Some(encoded);
            drop(state);
            tokio::select! {_=local.changed()=>{},_=global.changed()=>{},_=cancel.changed(),if !terminal=>{}}
        }
    }

    
    
    
    
    
    
    
    
    
    async fn emit_advisory(&self, mut event: Value) -> Result<(), LoopError> {
        let mut state = self.state.lock().await;
        if state.execution.terminal_at.is_some() || state.execution.cancel_requested {
            return Ok(());
        }
        if let Some(error) = &state.failure {
            return Err(error.clone().into());
        }
        let sequence = state.execution.sequence + 1;
        let encoded = match LoopEvent::encode_in_place(&self.id, sequence, &mut event) {
            Ok(encoded) => encoded,
            Err(_) => return Ok(()),
        };
        let bytes = encoded.bytes.len();
        let Some(permit) = self.budget.try_reserve_control(bytes) else {
            return Ok(());
        };
        let mut encoded = encoded;
        encoded._budget = Some(permit);
        state.execution.sequence = sequence;
        state.pending_bytes += bytes;
        state.events.push_back(encoded);
        self.changed.send_modify(|revision| *revision += 1);
        Ok(())
    }
}

impl LoopHandle {
    
    
    
    
    
    
    async fn finish(&self, outcome: Value) {
        let Err(error) = self.emit(outcome.clone(), true).await else {
            return;
        };
        let message = error.to_string();
        tracing::error!(
            event = "agent.terminal_commit_failed",
            error_kind = crate::logging::error_kind(error.as_ref()),
            "Could not persist terminal agent state; retrying a compact terminal event"
        );
        if self.state.lock().await.execution.terminal_at.is_some() {
            return;
        }
        let Err(error) = self.emit(compact_terminal(&outcome, &message), true).await else {
            return;
        };
        tracing::error!(
            event = "agent.terminal_fallback_failed",
            error_kind = crate::logging::error_kind(error.as_ref()),
            "Compact terminal event failed; closing the loop without a terminal frame"
        );
        let mut state = self.state.lock().await;
        if state.execution.terminal_at.is_none() {
            state.execution.terminal_at = Some(now_ms());
            state.version += 1;
            self.changed.send_modify(|revision| *revision += 1);
        }
    }
}

pub(crate) struct LoopSubscription {
    handle: Arc<LoopHandle>,
    changed: watch::Receiver<u64>,
    cursor: u64,
}
impl LoopSubscription {
    pub(crate) async fn next(&mut self) -> Result<Option<Arc<[u8]>>, LoopError> {
        loop {
            {
                let state = self.handle.state.lock().await;
                state.check_cursor(self.cursor)?;
                let offset = (self.cursor - state.acknowledged) as usize;
                if let Some(event) = state.events.get(offset) {
                    self.cursor = event.sequence;
                    return Ok(Some(event.bytes.clone()));
                }
                if let Some(error) = &state.failure {
                    return Err(error.clone().into());
                }
                if state.execution.terminal_at.is_some() {
                    return Ok(None);
                }
            }
            self.changed.changed().await?;
        }
    }
}

#[derive(Clone, Default)]
pub(crate) struct AgentLoopManager {
    loops: Arc<Mutex<HashMap<String, Arc<LoopHandle>>>>,
    store: Option<Arc<HotStore>>,
    router: Option<Arc<SessionShardRouter>>,
}
impl AgentLoopManager {
    pub(crate) async fn check_resource(
        &self,
        context: &ExecutionLease,
    ) -> Result<String, LoopError> {
        let router = self
            .router
            .as_ref()
            .ok_or("execution authority is unavailable")?;
        router
            .control_command(
                context.session_id.clone(),
                Uuid::new_v4().to_string(),
                0,
                0,
                "execution_check".into(),
                serde_json::to_vec(context)?,
            )
            .await?;
        let mut root = context.session_id.clone();
        let mut seen = HashSet::new();
        loop {
            if !seen.insert(root.clone()) || seen.len() > 64 {
                return Err("invalid session ancestry".into());
            }
            let snapshot: Value =
                serde_json::from_slice(&router.ui_snapshot(root.clone(), None).await?)?;
            let Some(parent) = snapshot["session"]["parentSessionId"].as_str() else {
                return Ok(root);
            };
            root = parent.to_owned();
        }
    }
    pub(crate) fn new(store: Option<Arc<HotStore>>) -> Self {
        Self {
            store,
            ..Self::default()
        }
    }
    pub(crate) fn with_router(mut self, router: Arc<SessionShardRouter>) -> Self {
        self.router = Some(router);
        self
    }

    async fn get(&self, id: &str) -> Result<Arc<LoopHandle>, LoopError> {
        self.loops.lock().await.get(id).cloned()
            .ok_or_else(|| "RUN_INTERRUPTED: execution is no longer available; continue the conversation in a new run".into())
    }

    fn launch(handle: Arc<LoopHandle>) {
        let span = tracing::error_span!("agent_loop", loop_id = %handle.id,
            session_id = tracing::field::Empty, run_id = tracing::field::Empty,
            step = tracing::field::Empty, phase = tracing::field::Empty);
        tokio::spawn(
            async move {
                let started = std::time::Instant::now();
                {
                    let state = handle.state.lock().await;
                    if let Some(binding) = &state.execution.request.runtime_binding {
                        tracing::Span::current().record("session_id", &binding.session_id);
                        tracing::Span::current().record("run_id", &binding.run_id);
                    }
                }
                tracing::info!(event = "agent.started", "Agent loop executor started");
                let outcome = match run_loop(&handle).await {
                    Ok(LoopFinish::Done(steps, disposition)) => {
                        tracing::info!(
                            event = "agent.completed",
                            steps,
                            status = disposition.as_ref().map(|d| d.status.as_str()),
                            reason = disposition.as_ref().map(|d| d.reason.as_str()),
                            duration_ms = started.elapsed().as_millis() as u64,
                            "Agent loop completed"
                        );
                        json!({"type":"done","steps":steps,"disposition":disposition})
                    }
                    Ok(LoopFinish::Cancelled) => {
                        tracing::info!(
                            event = "agent.cancelled",
                            duration_ms = started.elapsed().as_millis() as u64,
                            "Agent loop cancelled"
                        );
                        json!({"type":"cancelled"})
                    }
                    Err(error) => {
                        
                        let (model, provider_id, context_limit, input_budget, measured_input) = {
                            let state = handle.state.lock().await;
                            let request = &state.execution.request;
                            (
                                request.provider.model.clone(),
                                request.provider.provider_id.clone(),
                                request
                                    .context_policy
                                    .as_ref()
                                    .map(|policy| policy.context_limit),
                                request
                                    .context_policy
                                    .as_ref()
                                    .map(|policy| policy.input_budget()),
                                loop_context::composition(&request.provider)
                                    .ok()
                                    .map(|composition| composition.total),
                            )
                        };
                        tracing::error!(
                            event = "agent.failed",
                            error_kind = crate::logging::error_kind(error.as_ref()),
                            model = %model,
                            provider_id = provider_id.as_deref().unwrap_or(""),
                            context_limit = ?context_limit,
                            input_budget = ?input_budget,
                            measured_input = ?measured_input,
                            duration_ms = started.elapsed().as_millis() as u64,
                            "Agent loop failed"
                        );
                        json!({"type":"error","error":error.to_string()})
                    }
                };
                handle.finish(outcome).await;
                let mut state = handle.state.lock().await;
                state.running = false;
                
                let provider = &mut Arc::make_mut(&mut state.execution.request).provider;
                provider.prompt.clear();
                provider.tools.clear();
                provider.provider_options = Value::Null;
                provider.response_options = Value::Null;
                provider.cache_policy = Value::Null;
                provider.headers.clear();
                provider.api_key = None;
                state.execution.step_context = None;
                state.execution.pending.clear();
                state.terminal_results = state
                    .execution
                    .results
                    .iter()
                    .map(|(id, result)| (id.clone(), result.fingerprint()))
                    .collect();
                state.execution.results.clear();
                state.execution.call_tools.clear();
                state.execution.tool_argument_retry = None;
                handle.changed.send_modify(|revision| *revision += 1);
            }
            .instrument(span),
        );
    }

    pub(crate) async fn start(&self, request: AgentLoopRequest) -> Result<String, LoopError> {
        if let Some(policy) = &request.context_policy {
            policy.validate()?;
        }
        if request
            .request_id
            .as_ref()
            .is_some_and(|id| id.is_empty() || id.len() > 256)
        {
            return Err("requestId must contain 1 to 256 bytes".into());
        }
        let initial_hash = format!("{:x}", Sha256::digest(serde_json::to_vec(&request)?));
        let id = request
            .request_id
            .as_ref()
            .map(|key| format!("aloop_{:x}", Sha256::digest(key.as_bytes())))
            .unwrap_or_else(|| format!("aloop_{}", Uuid::new_v4().simple()));
        let mut loops = self.loops.lock().await;
        let existing = loops.get(&id).cloned();
        if let Some(handle) = existing {
            let mut state = handle.state.lock().await;
            if state.execution.initial_hash != initial_hash {
                return Err("requestId was already used for different loop input".into());
            }
            let launch = !state.running && state.execution.terminal_at.is_none();
            if launch {
                let provider = &mut Arc::make_mut(&mut state.execution.request).provider;
                provider.api_key = request.provider.api_key;
                provider.headers = request.provider.headers;
                state.running = true;
            }
            drop(state);
            loops.insert(id.clone(), handle.clone());
            if launch {
                Self::launch(handle);
            }
            return Ok(id);
        }
        let mut expired = Vec::new();
        let mut active = 0;
        for (id, handle) in loops.iter() {
            match handle.state.lock().await.execution.terminal_at {
                Some(at) if now_ms().saturating_sub(at) > TERMINAL_RETENTION_MS => {
                    expired.push(id.clone())
                }
                None => active += 1,
                _ => {}
            }
        }
        for id in expired {
            loops.remove(&id);
        }
        if active >= MAX_ACTIVE_LOOPS {
            return Err("agent loop capacity reached".into());
        }
        if let Some(store) = &self.store {
            
            let store = store.clone();
            let claim_id = id.clone();
            let fingerprint = initial_hash.clone();
            let request_id = request.request_id.clone();
            let run_id = request
                .runtime_binding
                .as_ref()
                .map(|binding| binding.run_id.clone());
            let claimed = tokio::task::spawn_blocking(move || {
                store.claim_agent_loop(
                    &claim_id,
                    &fingerprint,
                    request_id.as_deref(),
                    run_id.as_deref(),
                )
            })
            .await??;
            if !claimed {
                return Err(
                    "RUN_INTERRUPTED: this request was already accepted by a previous execution"
                        .into(),
                );
            }
        }
        let (changed, _) = watch::channel(0);
        let (cancel, _) = watch::channel(false);
        let initial_phase = next_phase(&request, 1);
        let handle = Arc::new(LoopHandle {
            budget: event_budget::shared(),
            id: id.clone(),
            store: self.store.clone(),
            router: self.router.clone(),
            changed,
            cancel,
            state: Mutex::new(LoopState {
                version: 0,
                execution: ExecutionState {
                    initial_hash,
                    request: Arc::new(request),
                    phase: initial_phase,
                    pending: HashSet::new(),
                    results: HashMap::new(),
                    call_tools: HashMap::new(),
                    acceptance: acceptance::Progress::default(),
                    step_context: None,
                    compacted_step: None,
                    context_repair_step: None,
                    context_correction: None,
                    tool_argument_retry: None,
                    model_retry: None,
                    empty_turns: 0,
                    sequence: 0,
                    terminal_at: None,
                    cancel_requested: false,
                },
                events: VecDeque::new(),
                acknowledged: 0,
                pending_bytes: 0,
                terminal_results: HashMap::new(),
                running: true,
                failure: None,
                run_inputs: RunInputs::default(),
            }),
        });
        handle.emit(json!({"type":"loop-started"}), false).await?;
        loops.insert(id.clone(), handle.clone());
        Self::launch(handle);
        Ok(id)
    }

    
    
    pub(crate) async fn check(
        &self,
        id: &str,
        context: Option<&ExecutionLease>,
    ) -> Result<(), LoopError> {
        let handle = self.get(id).await?;
        check_execution(&handle, context).await?;
        if handle.state.lock().await.execution.terminal_at.is_some() {
            return Err("RUN_INTERRUPTED: execution has already ended".into());
        }
        Ok(())
    }

    
    
    
    
    pub(crate) async fn resume(&self, input: ResumeLoopRequest) -> Result<(), LoopError> {
        let ResumeLoopRequest {
            loop_id,
            provider_swap,
            request,
        } = input;
        let handle = self.get(&loop_id).await?;
        check_execution(&handle, request.execution_context.as_ref()).await?;
        let mut state = handle.state.lock().await;
        let mismatched =
            provider_identity_diff(&state.execution.request.provider, &request.provider);
        
        if state.execution.request.runtime_binding != request.runtime_binding {
            return Err("resumed runtime binding does not match the loop".into());
        }
        if !mismatched.is_empty() && !provider_swap {
            return Err(format!(
                "resumed provider configuration does not match the loop ({})",
                mismatched.join(", ")
            )
            .into());
        }
        if state.execution.terminal_at.is_some() {
            return Ok(());
        }
        if let Some(error) = &state.failure {
            return Err(error.clone().into());
        }
        if state.running
            && mismatched.is_empty()
            && state.execution.request.execution_context == request.execution_context
            && state.execution.request.provider.api_key == request.provider.api_key
            && state.execution.request.provider.headers == request.provider.headers
        {
            return Ok(());
        }
        let mut next = state.execution.clone();
        Arc::make_mut(&mut next.request).execution_context = request.execution_context;
        let mut events = Vec::new();
        if mismatched.is_empty() {
            Arc::make_mut(&mut next.request).provider.api_key = request.provider.api_key;
            Arc::make_mut(&mut next.request).provider.headers = request.provider.headers;
        } else {
            let previous_model = next.request.provider.model.clone();
            let previous_format = next.request.provider.api_format.clone();
            let mut replacement = request.provider;
            std::mem::swap(
                &mut replacement.prompt,
                &mut Arc::make_mut(&mut next.request).provider.prompt,
            );
            std::mem::swap(
                &mut replacement.tools,
                &mut Arc::make_mut(&mut next.request).provider.tools,
            );
            Arc::make_mut(&mut next.request).provider = replacement;
            
            if let Some(policy) = request.context_policy {
                policy.validate()?;
                Arc::make_mut(&mut next.request).context_policy = Some(policy);
            }
            
            next.model_retry = None;
            next.tool_argument_retry = None;
            next.empty_turns = 0;
            tracing::info!(
                event = "agent.provider_swapped",
                loop_id = %loop_id,
                from = %previous_model,
                to = %next.request.provider.model,
                "Agent loop adopted a replacement provider"
            );
            events.push(json!({
                "type": "provider-changed",
                "model": next.request.provider.model,
                "providerId": next.request.provider.provider_id,
                "apiFormat": next.request.provider.api_format,
                "previousModel": previous_model,
                "previousApiFormat": previous_format,
            }));
        }
        state = handle.commit(state, next, events, false).await?;
        if state.running {
            return Ok(());
        }
        state.running = true;
        drop(state);
        tracing::info!(event = "agent.resumed", loop_id = %loop_id, "Agent loop resumed");
        Self::launch(handle);
        Ok(())
    }

    pub(crate) async fn subscribe_events(
        &self,
        id: &str,
        after: u64,
    ) -> Result<LoopSubscription, LoopError> {
        let handle = self.get(id).await?;
        let changed = handle.changed.subscribe();
        handle.state.lock().await.check_cursor(after)?;
        Ok(LoopSubscription {
            handle,
            changed,
            cursor: after,
        })
    }

    pub(crate) async fn acknowledge_events(
        &self,
        id: &str,
        through: u64,
        context: Option<&ExecutionLease>,
    ) -> Result<(), LoopError> {
        let handle = self.get(id).await?;
        let mut state = handle.state.lock().await;
        
        if let Some(expected) = &state.execution.request.execution_context {
            if context.is_none_or(|context| !expected.same_owner(context)) {
                return Err("event acknowledgement requires the execution owner".into());
            }
        }
        state.acknowledge(through)?;
        handle.changed.send_modify(|revision| *revision += 1);
        Ok(())
    }

    pub(crate) async fn send_tool_result(
        &self,
        request: ToolResultRequest,
    ) -> Result<(), LoopError> {
        let handle = self.get(&request.loop_id).await?;
        check_execution(&handle, request.execution_context.as_ref()).await?;
        let state = handle.state.lock().await;
        if let Some(saved) = state.terminal_results.get(&request.tool_call_id) {
            return if saved == &request.fingerprint() {
                Ok(())
            } else {
                Err("conflicting tool result".into())
            };
        }
        let mut next = state.execution.clone();
        let tool_call_id = request.tool_call_id.clone();
        let is_error = request.is_error;
        if let Some(previous) = next.results.get(&request.tool_call_id) {
            if previous.result != request.result || previous.is_error != request.is_error {
                return Err("conflicting tool result".into());
            }
            return Ok(());
        } else {
            if next.terminal_at.is_some() || next.cancel_requested {
                return Err("agent loop is closed".into());
            }
            if !next.pending.remove(&request.tool_call_id) {
                return Err("unknown or unrequested tool call".into());
            }
            Arc::make_mut(&mut next.request).execution_context = request.execution_context.clone();
            next.results.insert(request.tool_call_id.clone(), request);
        }
        drop(handle.commit(state, next, Vec::new(), false).await?);
        tracing::info!(event = "agent.tool_result", loop_id = %handle.id, tool_call_id,
            is_error, "Tool result committed");
        Ok(())
    }

    
    
    
    
    
    
    
    
    
    pub(crate) async fn send_tool_progress(
        &self,
        request: ToolProgressRequest,
    ) -> Result<(), LoopError> {
        let handle = self.get(&request.loop_id).await?;
        check_execution(&handle, request.execution_context.as_ref()).await?;
        {
            let state = handle.state.lock().await;
            if state.execution.terminal_at.is_some() || state.execution.cancel_requested {
                return Ok(());
            }
        }
        let mut event = json!({
            "type": "tool-progress",
            "toolCallId": request.tool_call_id,
            "progress": request.progress,
        });
        if let Some(step) = request.step {
            event["step"] = json!(step);
        }
        
        if let Err(error) = handle.emit_advisory(event).await {
            tracing::debug!(
                event = "agent.tool_progress_skipped",
                loop_id = %handle.id,
                reason = %error,
                "Tool progress was not published"
            );
        }
        Ok(())
    }

    pub(crate) async fn set_context(&self, input: StepContextRequest) -> Result<(), LoopError> {
        let handle = self.get(&input.loop_id).await?;
        check_execution(&handle, input.execution_context.as_ref()).await?;
        let state = handle.state.lock().await;
        let mut next = state.execution.clone();
        if let Some(previous) = &next.step_context {
            if previous.context_id == input.context_id {
                if previous.system_prompt != input.system_prompt
                    || previous.tools != input.tools
                    || previous.prompt != input.prompt
                    || previous.compacted != input.compacted
                    || previous.before_model_tools != input.before_model_tools
                    || previous.completion_check != input.completion_check
                    || previous.completion != input.completion
                {
                    return Err("conflicting step context".into());
                }
                return Ok(());
            }
        }
        if !matches!(&next.phase, Phase::Context { context_id, .. } | Phase::Review { context_id, .. } if context_id == &input.context_id)
            || next.terminal_at.is_some()
            || next.cancel_requested
        {
            return Err("step context is not pending".into());
        }
        if matches!(&next.phase, Phase::Review { .. }) != input.completion.is_some() {
            return Err("completion response does not match the pending phase".into());
        }
        let mut preparation_ids = HashSet::new();
        if input.before_model_tools.len() > 64
            || input.before_model_tools.iter().any(|call| {
                !matches!(call.name.as_str(), "skill.load" | "skill_load")
                    || call.id.trim().is_empty()
                    || call.input["skillId"]
                        .as_str()
                        .is_none_or(|id| id.trim().is_empty())
                    || !preparation_ids.insert(&call.id)
            })
        {
            return Err("invalid runtime skill preparation".into());
        }
        next.step_context = Some(input);
        handle
            .commit(state, next, Vec::new(), false)
            .await
            .map(drop)
    }

    pub(crate) async fn run_input_media_policy(
        &self,
        loop_id: &str,
    ) -> Result<(usize, Option<crate::llm::contract::ImageInput>), LoopError> {
        let handle = self.get(loop_id).await?;
        let state = handle.state.lock().await;
        let provider = &state.execution.request.provider;
        Ok((
            crate::session::history::media_share(provider.max_request_bytes),
            provider.image_input.clone(),
        ))
    }

    
    
    pub(crate) async fn deliver_run_input(
        &self,
        loop_id: &str,
        session_id: &str,
        request_id: &str,
        input: RunInput,
        mut parts: Vec<Value>,
        record: Option<Value>,
    ) -> Result<bool, LoopError> {
        let handle = self.get(loop_id).await?;
        let mut state = handle.state.lock().await;
        let execution = &state.execution;
        if execution
            .request
            .runtime_binding
            .as_ref()
            .is_none_or(|binding| {
                binding.session_id != session_id
                    || input
                        .run_id
                        .as_ref()
                        .is_some_and(|id| *id != binding.run_id)
            })
        {
            return Ok(false);
        }
        let fingerprint: [u8; 32] = Sha256::digest(serde_json::to_vec(&(
            &input.message,
            &input.user_input,
            &input.replace_key,
            input.wake_on_finish,
        ))?)
        .into();
        if let Some((_, saved)) = state
            .run_inputs
            .receipts
            .iter()
            .find(|(id, _)| id == request_id)
        {
            return if *saved == fingerprint {
                Ok(true)
            } else {
                Err("run input request conflicts with its receipt".into())
            };
        }
        if execution.cancel_requested
            || execution.terminal_at.is_some()
            || matches!(execution.phase, Phase::Finish { .. })
            || state.failure.is_some()
        {
            return Ok(false);
        }
        let inputs = &state.run_inputs;
        let replaced = input.replace_key.as_ref().and_then(|key| {
            inputs
                .pending
                .iter()
                .position(|pending| pending.replace_key.as_ref() == Some(key))
        });
        let bytes = inputs
            .pending
            .iter()
            .enumerate()
            .filter(|(index, _)| Some(*index) != replaced)
            .map(|(_, pending)| pending.bytes)
            .sum::<usize>();
        if !input.message.is_empty() {
            parts.push(json!({"type":"text","text":input.message}));
        }
        let size = if record.is_some() {
            parts
                .iter()
                .map(|part| {
                    part["text"]
                        .as_str()
                        .or_else(|| part["data"].as_str())
                        .or_else(|| part["image"].as_str())
                        .or_else(|| part["source"]["data"].as_str())
                        .map_or(0, str::len)
                })
                .sum()
        } else {
            input.message.len()
        };
        let limit = if record.is_some() {
            MAX_PENDING_EVENT_BYTES
        } else {
            MAX_RUN_INPUT_BYTES
        };
        if (replaced.is_none() && inputs.pending.len() >= MAX_PENDING_RUN_INPUTS)
            || size + bytes > limit
        {
            return Err("run input capacity exceeded".into());
        }
        // Publish the user record and admit the prompt under the same loop lock.
        if let Some(message) = record {
            let seq = state.execution.sequence + 1;
            let mut event = LoopEvent::encode(
                loop_id,
                seq,
                json!({"type":"user-guidance","message":message}),
            )?;
            let bytes = event.bytes.len();
            if state.pending_bytes + bytes > MAX_PENDING_EVENT_BYTES - TERMINAL_RESERVE {
                return Err("run input delivery is full".into());
            }
            event._budget = Some(
                handle
                    .budget
                    .try_reserve(bytes, false)
                    .ok_or("run input delivery is full")?,
            );
            state.pending_bytes += bytes;
            state.execution.sequence = seq;
            state.events.push_back(event);
            handle.changed.send_modify(|revision| *revision += 1);
        }
        let inputs = &mut state.run_inputs;
        let pending = PendingRunInput {
            parts,
            bytes: size,
            replace_key: input.replace_key,
            wake_on_finish: input.wake_on_finish,
        };
        if let Some(index) = replaced {
            inputs.pending[index] = pending;
        } else {
            inputs.pending.push(pending);
        }
        if inputs.receipts.len() == MAX_RUN_INPUT_RECEIPTS {
            inputs.receipts.pop_front();
        }
        inputs
            .receipts
            .push_back((request_id.to_owned(), fingerprint));
        Ok(true)
    }

    pub(crate) async fn cancel(&self, id: &str) -> Result<(), LoopError> {
        tracing::info!(
            event = "agent.cancel_requested",
            loop_id = id,
            "Agent loop cancellation requested"
        );
        let handle = self.get(id).await?;
        let mut changed = handle.changed.subscribe();
        {
            let state = handle.state.lock().await;
            if state.execution.terminal_at.is_some() {
                return Ok(());
            }
            let mut next = state.execution.clone();
            next.cancel_requested = true;
            let running = state.running;
            drop(
                handle
                    .commit(
                        state,
                        next,
                        if running {
                            Vec::new()
                        } else {
                            vec![json!({"type":"cancelled"})]
                        },
                        !running,
                    )
                    .await?,
            );
            handle.cancel.send_replace(true);
        }
        loop {
            {
                let state = handle.state.lock().await;
                if let Some(error) = &state.failure {
                    return Err(error.clone().into());
                }
                if state.execution.terminal_at.is_some() && !state.running {
                    return Ok(());
                }
            }
            changed.changed().await?;
        }
    }

    pub(crate) async fn shutdown(&self) {
        let ids: Vec<_> = self.loops.lock().await.keys().cloned().collect();
        
        let cancels = ids.iter().map(|id| async move {
            if tokio::time::timeout(SHUTDOWN_CANCEL_TIMEOUT, self.cancel(id))
                .await
                .is_err()
            {
                tracing::warn!(
                    event = "agent.shutdown_cancel_timeout",
                    loop_id = %id,
                    "Agent loop did not stop before shutdown"
                );
            }
        });
        futures_util::future::join_all(cancels).await;
    }
}

async fn check_execution(
    handle: &LoopHandle,
    context: Option<&ExecutionLease>,
) -> Result<(), LoopError> {
    let expected = handle
        .state
        .lock()
        .await
        .execution
        .request
        .execution_context
        .clone();
    if expected.is_some() && context.is_none() {
        return Err("execution context is required".into());
    }
    let Some(context) = context else {
        return Ok(());
    };
    let binding = handle
        .state
        .lock()
        .await
        .execution
        .request
        .runtime_binding
        .clone()
        .ok_or("execution context requires a runtime binding")?;
    if binding.session_id != context.session_id || binding.run_id != context.run_id {
        return Err("execution context does not match runtime binding".into());
    }
    let router = handle
        .router
        .as_ref()
        .ok_or("execution authority is unavailable")?;
    router
        .control_command(
            context.session_id.clone(),
            Uuid::new_v4().to_string(),
            0,
            0,
            "execution_check".into(),
            serde_json::to_vec(context)?,
        )
        .await?;
    Ok(())
}




fn provider_identity_diff(
    saved: &ProviderRequest,
    supplied: &ProviderRequest,
) -> Vec<&'static str> {
    let mut diff = Vec::new();
    if saved.api_format != supplied.api_format {
        diff.push("apiFormat");
    }
    if saved.base_url != supplied.base_url {
        diff.push("baseUrl");
    }
    if saved.model != supplied.model {
        diff.push("model");
    }
    diff
}








fn carries_reply(message: &Value) -> bool {
    message["content"].as_array().is_some_and(|parts| {
        parts.iter().any(|part| match part["type"].as_str() {
            Some("text") => part["text"]
                .as_str()
                .is_some_and(|text| !text.trim().is_empty()),
            
            Some("thinking" | "reasoning" | "redacted_thinking" | "opaque_reasoning") => false,
            
            _ => true,
        })
    })
}

fn next_phase(request: &AgentLoopRequest, step: u32) -> Phase {
    if request.runtime_binding.is_some() {
        Phase::Prepare { step }
    } else {
        Phase::Model { step, attempt: 0 }
    }
}

async fn runtime_facts(
    handle: &LoopHandle,
    request: &AgentLoopRequest,
) -> Result<Option<(Value, Value, Value)>, LoopError> {
    let Some(binding) = &request.runtime_binding else {
        return Ok(None);
    };
    let store = handle
        .store
        .as_ref()
        .ok_or("native loop requires durable runtime storage")?;
    let snapshot: Value = serde_json::from_slice(
        &store
            .ui_snapshot(&binding.session_id, None)
            .map_err(|error| error.to_string())?,
    )?;
    let session = snapshot["session"].clone();
    let run = snapshot["run"].clone();
    if run["id"] != binding.run_id || run["sessionId"] != binding.session_id {
        return Err("native loop's run has been replaced".into());
    }
    let mut root = session.clone();
    
    let mut gate = if loop_policy::is_independent_subagent(&session) {
        Some(session.clone())
    } else {
        None
    };
    let mut visited = HashSet::new();
    while let Some(parent) = root["parentSessionId"].as_str().map(str::to_owned) {
        if !visited.insert(parent.clone()) || visited.len() > 64 {
            return Err("invalid runtime parent chain".into());
        }
        let snapshot: Value = serde_json::from_slice(&store.ui_snapshot(&parent, None)?)?;
        root = snapshot["session"].clone();
        if gate.is_none() && loop_policy::is_independent_subagent(&root) {
            gate = Some(root.clone());
        }
    }
    Ok(Some((session, gate.unwrap_or(root), run)))
}

enum LoopFinish {
    Done(u32, Option<Disposition>),
    Cancelled,
}









fn context_overflow_failure(
    message: &str,
    delivered: bool,
    status: Option<u16>,
    measurement: Option<(usize, usize)>,
) -> bool {
    if delivered {
        return false;
    }
    if crate::llm::retry::names_context_overflow(message) {
        return true;
    }
    matches!(status, Some(400 | 413))
        && measurement.is_some_and(|(tokens, budget)| tokens * 4 >= budget * 3)
}







fn context_repair_required(
    error: &(dyn std::error::Error + 'static),
    message: &str,
    delivered: bool,
    status: Option<u16>,
    measurement: Option<(usize, usize)>,
) -> bool {
    if delivered {
        return false;
    }
    context_overflow_failure(message, false, status, measurement)
        || crate::llm::retry::gateway_wrapped_failure(error)
        
        || crate::llm::retry::payload_too_large(error)
}



fn overflow_repair_budget(
    configured: usize,
    estimated: usize,
    counts: Option<(usize, usize)>,
) -> usize {
    let limit = counts.map_or(estimated, |(actual, maximum)| {
        ((estimated as u128 * maximum as u128) / actual as u128) as usize
    });
    (configured.min(limit) * 3 / 4).max(1)
}






fn payload_budget(
    policy: Option<usize>,
    error: &(dyn std::error::Error + 'static),
) -> Option<usize> {
    policy
        .into_iter()
        .chain(crate::llm::retry::payload_limit(error))
        .min()
        .map(|limit| limit * 3 / 4)
}

async fn run_loop(handle: &LoopHandle) -> Result<LoopFinish, LoopError> {
    let mut cancel = handle.cancel.subscribe();
    loop {
        let execution = handle.state.lock().await.execution.clone();
        if execution.cancel_requested {
            return Ok(LoopFinish::Cancelled);
        }
        let (step, phase) = match &execution.phase {
            Phase::Prepare { step } => (*step, "prepare"),
            Phase::Context { step, .. } => (*step, "context"),
            Phase::Model { step, .. } => (*step, "model"),
            Phase::Review { step, .. } => (*step, "review"),
            Phase::Compact { step, .. } => (*step, "compact"),
            Phase::Tools { step, .. } => (*step, "tools"),
            Phase::Finish { step, .. } => (*step, "finish"),
        };
        tracing::Span::current().record("step", step);
        tracing::Span::current().record("phase", phase);
        tracing::info!(event = "agent.phase", step, phase, "Agent phase entered");
        match execution.phase {
            Phase::Prepare { step } => {
                if let Some((session, root, run)) =
                    runtime_facts(handle, &execution.request).await?
                {
                    if let Decision::Finish(disposition) =
                        loop_policy::before_model(&session, &root, &run)
                    {
                        let state = handle.state.lock().await;
                        let mut next = state.execution.clone();
                        next.phase = Phase::Finish {
                            step: step.saturating_sub(1),
                            disposition: Some(disposition),
                        };
                        drop(handle.commit(state, next, Vec::new(), false).await?);
                        continue;
                    }
                }
                let context_id = format!("{}:{step}", handle.id);
                let state = handle.state.lock().await;
                let mut next = state.execution.clone();
                next.phase = Phase::Context {
                    step,
                    context_id: context_id.clone(),
                };
                next.step_context = None;
                drop(handle
                    .commit(
                        state,
                        next,
                        vec![json!({"type":"context-request","contextId":context_id,"step":step,"contextCorrection":execution.context_correction})],
                        false,
                    )
                    .await?);
            }
            Phase::Context { step, context_id } => {
                let mut changed = handle.changed.subscribe();
                let prepared = loop {
                    let state = handle.state.lock().await;
                    if state.execution.cancel_requested {
                        return Ok(LoopFinish::Cancelled);
                    }
                    if let Some(error) = &state.failure {
                        return Err(error.clone().into());
                    }
                    if let Some(context) = &state.execution.step_context {
                        if context.context_id == context_id {
                            break context.clone();
                        }
                    }
                    drop(state);
                    changed.changed().await?;
                };
                let state = handle.state.lock().await;
                let mut next = state.execution.clone();
                if let Some(prompt) = prepared.prompt {
                    Arc::make_mut(&mut next.request).provider.prompt = prompt;
                    
                    next.compacted_step = prepared.compacted.then_some(step);
                }
                Arc::make_mut(&mut next.request)
                    .provider
                    .prompt
                    .retain(|message| message["role"] != "system");
                Arc::make_mut(&mut next.request)
                    .provider
                    .prompt
                    .insert(0, json!({"role":"system","content":prepared.system_prompt}));
                Arc::make_mut(&mut next.request).provider.tools = prepared.tools;
                let mut events = Vec::new();
                if prepared.before_model_tools.is_empty() {
                    next.phase = Phase::Model { step, attempt: 0 };
                } else {
                    let mut ids = Vec::new();
                    let mut parts = Vec::new();
                    for call in prepared.before_model_tools {
                        if next.results.contains_key(&call.id)
                            || !next.pending.insert(call.id.clone())
                        {
                            return Err("runtime reused a skill preparation identity".into());
                        }
                        next.call_tools.insert(call.id.clone(), call.name.clone());
                        ids.push(call.id.clone());
                        parts.push(json!({"type":"tool-call","toolCallId":call.id,"toolName":call.name,"input":call.input}));
                        events.push(json!({"type":"tool-call","step":step,"toolCallId":call.id,"toolName":call.name,"input":call.input}));
                    }
                    let message = json!({"role":"assistant","content":parts});
                    Arc::make_mut(&mut next.request)
                        .provider
                        .prompt
                        .push(message.clone());
                    events.insert(
                        0,
                        json!({"type":"assistant-message","step":step,"message":message}),
                    );
                    events.insert(0, json!({"type":"step-started","step":step,"source":"runtime_skill_preparation"}));
                    next.phase = Phase::Tools { step, calls: ids };
                }
                drop(handle.commit(state, next, events, false).await?);
            }

            Phase::Review {
                step,
                context_id,
                mut disposition,
            } => {
                let mut changed = handle.changed.subscribe();
                let review = loop {
                    let state = handle.state.lock().await;
                    if state.execution.cancel_requested {
                        return Ok(LoopFinish::Cancelled);
                    }
                    if let Some(error) = &state.failure {
                        return Err(error.clone().into());
                    }
                    if let Some(context) = &state.execution.step_context {
                        if context.context_id == context_id {
                            break context
                                .completion
                                .clone()
                                .ok_or("missing completion review")?;
                        }
                    }
                    drop(state);
                    changed.changed().await?;
                };
                let state = handle.state.lock().await;
                let mut next = state.execution.clone();
                let mut events = Vec::new();
                
                if let Some(message) = Arc::make_mut(&mut next.request).provider.prompt.last_mut() {
                    
                    if message["role"] == "assistant" {
                        if let Some(parts) = message["content"].as_array_mut() {
                            parts.retain(|part| part["type"] != "text");
                            if !review.content.is_empty() {
                                parts.push(json!({"type":"text","text":review.content}));
                            }
                        }
                        if let Some(object) = message.as_object_mut() {
                            object.remove("rigMessage");
                            object.remove("continuationMessages");
                        }
                        events.push(json!({"type":"assistant-message","step":step,"message":message}));
                    }
                }
                events.push(json!({"type":"step-completed","step":step}));
                if let Some(reason) = review.retry {
                    next.context_correction = Some(reason.clone());
                    Arc::make_mut(&mut next.request)
                        .provider
                        .prompt
                        .push(json!({"role":"user","content":[{"type":"text","text":reason}]}));
                    events.push(json!({"type":"policy-correction","step":step,"reason":reason}));
                    next.phase = next_phase(&next.request, step + 1);
                } else {
                    disposition.summary = review.content;
                    next.phase = Phase::Finish {
                        step,
                        disposition: Some(disposition),
                    };
                }
                drop(handle.commit(state, next, events, false).await?);
            }

            Phase::Compact { step, mut plan } => {
                let policy = execution
                    .request
                    .context_policy
                    .as_ref()
                    .ok_or("missing compaction policy")?;
                if plan.offset == plan.source.len() {
                    let completion = plan.complete(&execution.request.provider, policy)?;
                    let compacted = completion.compacted;
                    let state = handle.state.lock().await;
                    let mut next = state.execution.clone();
                    Arc::make_mut(&mut next.request).provider.prompt = completion.prompt;
                    next.compacted_step = Some(step);
                    next.phase = Phase::Model { step, attempt: 0 };
                    
                    let event = if compacted {
                        json!({"type":"context-compacted","step":step,
                            "originalTokens":plan.original_tokens,"compressedTokens":completion.composition.total,
                            "messageCount":plan.message_count,"summary":plan.summary,
                            "composition":completion.composition})
                    } else {
                        json!({"type":"context-composition","step":step,
                            "composition":completion.composition})
                    };
                    drop(handle.commit(state, next, vec![event], false).await?);
                    continue;
                }
                plan.attempt += 1;
                let request_id = format!("{}:compact:{step}:{}", handle.id, plan.attempt);
                {
                    let state = handle.state.lock().await;
                    let mut next = state.execution.clone();
                    next.phase = Phase::Compact {
                        step,
                        plan: plan.clone(),
                    };
                    drop(
                        handle
                            .commit(
                                state,
                                next,
                                vec![json!({"type":"compaction-call-started","step":step,
                        "requestId":request_id,"startedAt":chrono::Utc::now().to_rfc3339()})],
                                false,
                            )
                            .await?,
                    );
                }
                let (request, through) = plan.request(&execution.request.provider, policy)?;
                let mut stream = provider_events(request);
                let mut summary = String::new();
                let mut usage = Value::Null;
                let mut finish = None;
                loop {
                    let event = tokio::select! {
                        biased;
                        _ = async { cancel.wait_for(|requested| *requested).await.map(|_| ()) } => return Ok(LoopFinish::Cancelled),
                        event = stream.next() => event,
                    };
                    let Some(event) = event else {
                        break;
                    };
                    let event = event?;
                    match event["type"].as_str() {
                        Some("text-delta") => {
                            summary.push_str(event["delta"].as_str().unwrap_or_default())
                        }
                        Some("usage") => {
                            usage = event["usage"].clone();
                            handle.emit(json!({"type":"compaction-usage","step":step,"chunk":plan.chunk + 1,
                                "requestId":request_id,"usage":usage}), false).await?;
                        }
                        Some("tool-call") => {
                            return Err("compaction unexpectedly requested a tool".into());
                        }
                        Some("finish") => {
                            finish = event["finishReason"].as_str().map(str::to_owned)
                        }
                        _ => {}
                    }
                }
                if summary.trim().is_empty() || finish.as_deref() != Some("stop") {
                    return Err("context compaction did not produce a complete execution".into());
                }
                if loop_context::tokens(&summary) > plan.summary_tokens {
                    return Err("context compaction exceeded its output budget".into());
                }
                plan.summary = summary;
                plan.offset = through;
                plan.chunk += 1;
                let state = handle.state.lock().await;
                let mut next = state.execution.clone();
                let event = json!({"type":"compaction-call-finished","step":step,
                    "chunk":plan.chunk,"requestId":request_id,"usage":usage});
                next.phase = Phase::Compact { step, plan };
                drop(handle.commit(state, next, vec![event], false).await?);
            }
            Phase::Finish { step, disposition } => {
                let state = handle.state.lock().await;
                
                
                if disposition.as_ref().is_some_and(|result| {
                    result.status == "completed" && result.reason == "completed"
                }) && state
                    .run_inputs
                    .pending
                    .iter()
                    .any(|input| input.wake_on_finish)
                {
                    let mut next = state.execution.clone();
                    next.phase = next_phase(&next.request, step + 1);
                    drop(handle.commit(state, next, Vec::new(), false).await?);
                    continue;
                }
                return Ok(LoopFinish::Done(step, disposition));
            }
            Phase::Model { step, attempt } => {
                if attempt == 0 {
                    let mut state = handle.state.lock().await;
                    if !state.run_inputs.pending.is_empty() && !state.execution.cancel_requested {
                        let mut next = state.execution.clone();
                        next.compacted_step = None;
                        state.run_inputs.append_to_prompt(
                            &mut Arc::make_mut(&mut next.request).provider.prompt,
                        );
                        drop(handle.commit(state, next, Vec::new(), false).await?);
                        continue;
                    }
                }
                let mut model_request = execution.request.provider.clone();
                let mut acceptance_enabled = false;
                let mut flow_executor = false;
                let mut command_problem = None;
                if let Some((session, root, run)) =
                    runtime_facts(handle, &execution.request).await?
                {
                    acceptance_enabled = acceptance::enabled(&run);
                    flow_executor = acceptance::is_flow_executor(&session);
                    command_problem = loop_policy::command_completion_problem(&run);
                    model_request.cache_policy["rootSessionId"] = root["id"].clone();
                    if let Decision::Finish(disposition) =
                        loop_policy::before_model(&session, &root, &run)
                    {
                        let state = handle.state.lock().await;
                        let mut next = state.execution.clone();
                        next.phase = Phase::Finish {
                            step: step.saturating_sub(1),
                            disposition: Some(disposition),
                        };
                        drop(handle.commit(state, next, Vec::new(), false).await?);
                        continue;
                    }
                }
                if attempt == 0
                    && let Some(policy) = execution.request.context_policy.as_ref()
                    && policy.max_payload_bytes.is_none()
                    && let Some(limit) = execution.request.provider.max_request_bytes
                    && (64 * 1024..=128 * 1024 * 1024).contains(&limit)
                {
                    
                    
                    
                    
                    let state = handle.state.lock().await;
                    let mut next = state.execution.clone();
                    if let Some(policy) = Arc::make_mut(&mut next.request)
                        .context_policy
                        .as_mut()
                    {
                        policy.max_payload_bytes = Some(limit);
                    }
                    drop(handle.commit(state, next, Vec::new(), false).await?);
                    continue;
                }
                if attempt == 0 {
                    if let Some(policy) = &execution.request.context_policy {
                        let action = if execution.compacted_step == Some(step) {
                            let composition =
                                loop_context::composition(&execution.request.provider)?;
                            let wire = crate::llm::payload::wire_bytes(
                                &execution.request.provider.prompt,
                                &execution.request.provider.tools,
                            );
                            
                            if composition.total > policy.input_budget()
                                || policy.max_payload_bytes.is_some_and(|limit| wire > limit)
                            {
                                return Err(
                                    "context_blocked: compacted request exceeds budget".into()
                                );
                            }
                            ContextAction::Ready(composition)
                        } else {
                            loop_context::plan(&execution.request.provider, policy)?
                        };
                        match action {
                            ContextAction::Ready(composition) => {
                                handle.emit(json!({"type":"context-composition","step":step,"composition":composition}), false).await?;
                            }
                            ContextAction::Compact(plan) => {
                                let event = json!({"type":"context-compaction-started","step":step,"originalTokens":plan.original_tokens,"source":plan.source});
                                let state = handle.state.lock().await;
                                let mut next = state.execution.clone();
                                next.phase = Phase::Compact { step, plan };
                                drop(handle.commit(state, next, vec![event], false).await?);
                                continue;
                            }
                        }
                    } else if execution.compacted_step != Some(step)
                        && let Some(limit) = execution.request.provider.max_request_bytes
                        && let Some((prompt, bytes, repaired)) =
                            loop_context::payload_omission(&execution.request.provider, limit)?
                    {
                        
                        
                        
                        
                        
                        tracing::warn!(
                            event = "agent.payload_omitted",
                            step,
                            payload_bytes = bytes,
                            repaired_bytes = repaired,
                            limit,
                            "Prompt exceeded the endpoint's byte limit; older attachments were reduced to references"
                        );
                        let state = handle.state.lock().await;
                        let mut next = state.execution.clone();
                        Arc::make_mut(&mut next.request).provider.prompt = prompt;
                        next.compacted_step = Some(step);
                        let event = json!({"type":"context-compacted","step":step,
                            "originalBytes":bytes,"payloadBytes":repaired});
                        drop(handle.commit(state, next, vec![event], false).await?);
                        continue;
                    }
                }
                {
                    let state = handle.state.lock().await;
                    let mut next = state.execution.clone();
                    next.phase = Phase::Model {
                        step,
                        attempt: attempt + 1,
                    };
                    let mut event = json!({"type":if attempt == 0 { "step-started" } else { "step-restarted" },"step":step,"attempt":attempt + 1});
                    if let Some(retry) = &next.tool_argument_retry {
                        event["reason"] = json!("invalid_tool_arguments");
                        event["error"] = json!(retry.error);
                        event["attempt"] = json!(retry.attempt);
                        event["maxRetries"] = json!(MAX_TOOL_ARGUMENT_RETRIES);
                    } else if let Some(retry) = &next.model_retry {
                        event["reason"] = json!(retry.reason);
                        event["error"] = json!(retry.error);
                        event["attempt"] = json!(retry.attempt);
                        event["maxRetries"] = json!(MAX_MODEL_RETRIES);
                    }
                    drop(handle.commit(state, next, vec![event], false).await?);
                }
                let mut events = continuing_provider_events(
                    model_request,
                    execution
                        .request
                        .context_policy
                        .as_ref()
                        .map(ContextPolicy::input_budget),
                    |request| Ok(loop_context::composition(request)?.total),
                );
                check_execution(handle, execution.request.execution_context.as_ref()).await?;
                let mut lease_tick = tokio::time::interval(std::time::Duration::from_millis(500));
                let mut calls = Vec::new();
                let mut assistant = None;
                let mut final_events = Vec::new();
                let mut argument_error = None;
                let mut failure = None;
                
                let mut delivered = false;
                loop {
                    let event = tokio::select! {
                        biased;
                        _ = async { cancel.wait_for(|requested| *requested).await.map(|_| ()) } => return Ok(LoopFinish::Cancelled),
                        _ = lease_tick.tick() => {
                            let context = handle.state.lock().await.execution.request.execution_context.clone();
                            check_execution(handle, context.as_ref()).await?;
                            continue;
                        },
                        event = events.next() => event,
                    };
                    let Some(event) = event else {
                        break;
                    };
                    let mut event = match event {
                        Ok(event) => event,
                        Err(error) if error.is::<InvalidToolArguments>() => {
                            argument_error = Some(error);
                            break;
                        }
                        Err(error) => {
                            failure = Some(error);
                            break;
                        }
                    };
                    event["step"] = json!(step);
                    match event["type"].as_str() {
                        Some("assistant-message") => {
                            assistant = event.get("message").cloned();
                            final_events.push(event);
                        }
                        Some("tool-call") => {
                            calls.push(
                                event["toolCallId"]
                                    .as_str()
                                    .ok_or("missing tool call ID")?
                                    .to_owned(),
                            );
                            final_events.push(event);
                        }
                        Some("finish") => final_events.push(event),
                        
                        Some("text-delta" | "reasoning-delta") => {
                            delivered = true;
                            handle.emit(event, false).await?
                        }
                        _ => handle.emit(event, false).await?,
                    }
                }
                if let Some(error) = failure {
                    drop(events);
                    let message = error.to_string();
                    let status = crate::llm::retry::http_status(error.as_ref());
                    
                    let measurement = if !delivered && matches!(status, Some(400 | 413)) {
                        execution
                            .request
                            .context_policy
                            .as_ref()
                            .and_then(|policy| {
                                loop_context::composition(&execution.request.provider)
                                    .ok()
                                    .map(|composition| (composition.total, policy.input_budget()))
                            })
                    } else {
                        None
                    };
                    let context_overflow = context_repair_required(
                        error.as_ref(),
                        &message,
                        delivered,
                        status,
                        measurement,
                    );
                    if context_overflow
                        && execution.context_repair_step != Some(step)
                        && execution.request.provider.max_retries != Some(0)
                        && execution.request.runtime_binding.is_some()
                        && let Some(policy) = execution.request.context_policy.as_ref()
                    {
                        let payload_rejected = crate::llm::retry::payload_too_large(error.as_ref());
                        let named_overflow = crate::llm::retry::names_context_overflow(&message);
                        let budget = if named_overflow {
                            let estimated = loop_context::composition(&execution.request.provider)?.total;
                            overflow_repair_budget(
                                policy.input_budget(),
                                estimated,
                                crate::llm::retry::rejected_prompt_counts(error.as_ref()),
                            )
                        } else {
                            policy.input_budget() * 3 / 4
                        };
                        let payload_budget = if named_overflow && !payload_rejected {
                            policy.max_payload_bytes
                        } else {
                            payload_budget(policy.max_payload_bytes, error.as_ref())
                        };
                        let reason = if payload_rejected {
                            "provider-payload-too-large"
                        } else {
                            "provider-context-overflow"
                        };
                        tracing::warn!(
                            event = "agent.context_repair",
                            step,
                            trigger = if payload_rejected {
                                "payload-too-large"
                            } else if context_overflow_failure(&message, delivered, status, measurement) {
                                "measured-overflow"
                            } else {
                                "gateway-wrapped"
                            },
                            model = %execution.request.provider.model,
                            input_budget = budget,
                            "Repairing the prompt after a provider rejection"
                        );
                        let context_id = format!("{}:{step}:budget-repair", handle.id);
                        let state = handle.state.lock().await;
                        let mut next = state.execution.clone();
                        next.context_repair_step = Some(step);
                        next.compacted_step = None;
                        let policy = Arc::make_mut(&mut next.request)
                            .context_policy
                            .as_mut()
                            .expect("repair requires a context policy");
                        policy.input_limit = Some(budget);
                        policy.max_payload_bytes = payload_budget;
                        next.step_context = None;
                        next.phase = Phase::Context {
                            step,
                            context_id: context_id.clone(),
                        };
                        drop(handle.commit(state, next, vec![json!({"type":"context-request","step":step,
                            "contextId":context_id,"inputBudget":budget,"reason":reason,
                            "maxPayloadBytes":payload_budget,"contextCorrection":execution.context_correction})], false).await?);
                        continue;
                    }
                    let retries = execution
                        .model_retry
                        .as_ref()
                        .map_or(0, |retry| retry.attempt);
                    
                    let retries_disabled = execution.request.provider.max_retries == Some(0);
                    if delivered
                        || retries_disabled
                        || retries >= MAX_MODEL_RETRIES
                        || !crate::llm::retry::retryable_failure(error.as_ref())
                    {
                        return Err(error);
                    }
                    
                    let delay =
                        crate::llm::retry::wait_before_retry(retries as usize, error.as_ref());
                    let reason = crate::llm::retry::failure_reason(error.as_ref());
                    let error_text = error.to_string();
                    tracing::warn!(
                        event = "agent.model_retry_scheduled",
                        step,
                        attempt = retries + 1,
                        max_retries = MAX_MODEL_RETRIES,
                        reason,
                        delay_ms = delay.as_millis() as u64,
                        error_kind = crate::logging::error_kind(error.as_ref()),
                        "Model step failed before delivering content; backing off"
                    );
                    {
                        let state = handle.state.lock().await;
                        let mut next = state.execution.clone();
                        next.model_retry = Some(ModelRetry {
                            attempt: retries + 1,
                            reason: reason.to_owned(),
                            error: error_text.chars().take(1000).collect(),
                        });
                        next.phase = Phase::Model {
                            step,
                            attempt: attempt + 1,
                        };
                        let retry = json!({"reason":reason,"phase":"waiting","group":1,
                            "attempt":retries + 1,"maxRetries":MAX_MODEL_RETRIES,
                            "nextRetryAt":chrono::Utc::now().timestamp_millis() + delay.as_millis() as i64,
                            "error":error_text.chars().take(1000).collect::<String>()});
                        drop(
                            handle
                                .commit(
                                    state,
                                    next,
                                    vec![json!({"type":"retry_status","step":step,"retry":retry})],
                                    false,
                                )
                                .await?,
                        );
                    }
                    tokio::select! {
                        biased;
                        _ = async { cancel.wait_for(|requested| *requested).await.map(|_| ()) } => return Ok(LoopFinish::Cancelled),
                        _ = tokio::time::sleep(delay) => {}
                    }
                    continue;
                }
                if let Some(error) = argument_error {
                    let retries = execution
                        .tool_argument_retry
                        .as_ref()
                        .map_or(0, |retry| retry.attempt);
                    if retries >= MAX_TOOL_ARGUMENT_RETRIES {
                        return Err(error);
                    }
                    let reason = format!(
                        "{error}. No tools from this response were executed. Retry the intended tool calls using a complete JSON object matching each tool's schema, with properly escaped strings and no Markdown fences. If the response was truncated, use smaller calls."
                    );
                    let state = handle.state.lock().await;
                    let mut next = state.execution.clone();
                    next.tool_argument_retry = Some(ToolArgumentRetry {
                        attempt: retries + 1,
                        error: error.to_string(),
                    });
                    
                    Arc::make_mut(&mut next.request)
                        .provider
                        .prompt
                        .push(json!({"role":"user","content":[{"type":"text","text":reason}]}));
                    drop(
                        handle
                            .commit(
                                state,
                                next,
                                vec![
                                    json!({"type":"policy-correction","step":step,"reason":reason}),
                                ],
                                false,
                            )
                            .await?,
                    );
                    continue;
                }
                let assistant =
                    assistant.ok_or("provider response is missing assistant content")?;
                let final_text = assistant["content"]
                    .as_array()
                    .map(|parts| {
                        parts
                            .iter()
                            .filter(|part| part["type"] == "text")
                            .filter_map(|part| part["text"].as_str())
                            .collect::<String>()
                    })
                    .unwrap_or_default();
                let decision = if calls.is_empty() {
                    match runtime_facts(handle, &execution.request).await? {
                        Some((session, root, run)) => {
                            let decision = loop_policy::final_answer(&session, &root, &run, &final_text);
                            if matches!(&decision, Decision::Finish(result) if result.reason == "completed")
                                && let Some(problem) = execution.acceptance.final_problem(&session, &run)
                            {
                                Decision::Correct(problem)
                            } else {
                                decision
                            }
                        }
                        None => Decision::Finish(Disposition {
                            status: "completed".into(),
                            reason: "completed".into(),
                            summary: final_text,
                        }),
                    }
                } else {
                    Decision::Continue
                };
                let invalid_batch = loop_policy::validate_tool_batch(&final_events).or_else(|| {
                    if !acceptance_enabled {
                        return None;
                    }
                    final_events.iter().filter(|event| event["type"] == "tool-call").find_map(|event| {
                        execution.acceptance.tool_problem(
                            event["toolName"].as_str().unwrap_or_default(), &event["input"], flow_executor, command_problem,
                        )
                    })
                });
                let state = handle.state.lock().await;
                let mut next = state.execution.clone();
                next.tool_argument_retry = None;
                next.context_correction = None;
                if let Some(retry) = next.model_retry.take() {
                    final_events.push(json!({"type":"retry_status","step":step,"retry":{
                        "reason":retry.reason,"phase":"recovered","group":1,
                        "attempt":retry.attempt,"maxRetries":MAX_MODEL_RETRIES,
                        "nextRetryAt":Value::Null,"error":""}}));
                }
                
                let empty_turn = calls.is_empty() && !carries_reply(&assistant);
                if empty_turn {
                    next.empty_turns = next.empty_turns.saturating_add(1);
                    if next.empty_turns > MAX_EMPTY_TURNS {
                        return Err(format!(
                            "The provider answered {} turns in a row with no content, so this run stopped instead of repeating an empty answer. Retry, or use another model or connection.",
                            next.empty_turns
                        )
                        .into());
                    }
                } else {
                    next.empty_turns = 0;
                    Arc::make_mut(&mut next.request)
                        .provider
                        .prompt
                        .push(assistant);
                }
                for call in final_events
                    .iter()
                    .filter(|event| event["type"] == "tool-call")
                {
                    let id = call["toolCallId"]
                        .as_str()
                        .ok_or("missing call identity")?
                        .to_owned();
                    if next.results.contains_key(&id) || next.pending.contains(&id) {
                        return Err(format!("provider reused tool call ID '{id}'").into());
                    }
                    next.call_tools.insert(
                        id.clone(),
                        call["toolName"].as_str().unwrap_or_default().into(),
                    );
                    if invalid_batch.is_none() {
                        next.pending.insert(id);
                    }
                }
                if let Some(error) = invalid_batch {
                    final_events.retain(|event| event["type"] != "tool-call");
                    let parts: Vec<_> = calls.iter().map(|id| json!({"type":"tool-result","toolCallId":id,"output":{"error":error},"isError":true})).collect();
                    Arc::make_mut(&mut next.request)
                        .provider
                        .prompt
                        .push(json!({"role":"tool","content":parts}));
                    for id in &calls {
                        final_events.push(json!({"type":"tool-result","step":step,"toolCallId":id,"result":{"error":error},"isError":true}));
                    }
                    final_events
                        .push(json!({"type":"policy-correction","step":step,"reason":error}));
                    final_events.push(json!({"type":"step-completed","step":step}));
                    next.phase = next_phase(&next.request, step + 1);
                } else {
                    next.phase = match decision {
                        Decision::Continue => Phase::Tools { step, calls },
                        Decision::Finish(disposition) => {
                            if disposition.status == "completed"
                                && next
                                    .step_context
                                    .as_ref()
                                    .is_some_and(|context| context.completion_check)
                            {
                                final_events.retain(|event| event["type"] != "assistant-message");
                                let context_id = format!("{}:completion:{step}", handle.id);
                                next.step_context = None;
                                final_events.push(json!({"type":"completion-request","step":step,"contextId":context_id,"summary":disposition.summary}));
                                Phase::Review {
                                    step,
                                    context_id,
                                    disposition,
                                }
                            } else {
                                final_events.push(json!({"type":"step-completed","step":step}));
                                Phase::Finish {
                                    step,
                                    disposition: Some(disposition),
                                }
                            }
                        }
                        Decision::Correct(reason) => {
                            next.context_correction = Some(reason.clone());
                            Arc::make_mut(&mut next.request).provider.prompt.push(
                                json!({"role":"user","content":[{"type":"text","text":reason}]}),
                            );
                            final_events.push(
                                json!({"type":"policy-correction","step":step,"reason":reason}),
                            );
                            final_events.push(json!({"type":"step-completed","step":step}));
                            next_phase(&next.request, step + 1)
                        }
                    };
                }
                drop(handle.commit(state, next, final_events, false).await?);
            }
            Phase::Tools { step, calls } => {
                let waiting = std::time::Instant::now();
                tracing::info!(
                    event = "agent.tools_waiting",
                    step,
                    tool_count = calls.len(),
                    "Waiting for tool results"
                );
                let mut changed = handle.changed.subscribe();
                let results = loop {
                    let ready = {
                        let state = handle.state.lock().await;
                        if let Some(error) = &state.failure {
                            return Err(error.clone().into());
                        }
                        if state.execution.cancel_requested {
                            return Ok(LoopFinish::Cancelled);
                        }
                        calls
                            .iter()
                            .map(|id| state.execution.results.get(id).cloned())
                            .collect::<Option<Vec<_>>>()
                    };
                    if let Some(results) = ready {
                        break results;
                    }
                    changed.changed().await?;
                };
                let mut parts = Vec::new();
                tracing::info!(
                    event = "agent.tools_ready",
                    step,
                    tool_count = results.len(),
                    duration_ms = waiting.elapsed().as_millis() as u64,
                    "Tool results ready"
                );
                let mut events = Vec::new();
                let mut disposition = None;
                let mut acceptance = execution.acceptance.clone();
                let changed = results
                    .iter()
                    .any(|result| result.delivery_effect == DeliveryEffect::Changed);
                for result in results {
                    if let Some(name) = execution.call_tools.get(&result.tool_call_id) {
                        
                        
                        let effect = match result.delivery_effect {
                            DeliveryEffect::CheckPassed if changed => DeliveryEffect::None,
                            effect => effect,
                        };
                        acceptance.tool_result(name, result.is_error, effect);
                        disposition =
                            loop_policy::interaction_result(name, &result.result).or(disposition);
                    }
                    events.push(json!({"type":"tool-result","step":step,"toolCallId":result.tool_call_id,"result":result.result,"isError":result.is_error}));
                    parts.push(json!({"type":"tool-result","toolCallId":result.tool_call_id,"output":result.result,"isError":result.is_error}));
                }
                events.push(json!({"type":"step-completed","step":step}));
                let state = handle.state.lock().await;
                let mut next = state.execution.clone();
                next.acceptance = acceptance;
                Arc::make_mut(&mut next.request)
                    .provider
                    .prompt
                    .push(json!({"role":"tool","content":parts}));
                next.phase = if let Some(disposition) = disposition {
                    Phase::Finish {
                        step,
                        disposition: Some(disposition),
                    }
                } else {
                    next_phase(&next.request, step + 1)
                };
                drop(handle.commit(state, next, events, false).await?);
            }
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    
    
    
    #[test]
    fn an_unnamed_client_error_counts_as_an_overflow_only_near_the_budget() {
        let budget = 868_928;
        
        let unnamed = "ProviderResponseError: {\"type\":\"error\",\"code\":\"http_400\",\"message\":\"上游流式响应异常\",\"sequence_number\":0}";
        assert!(context_overflow_failure(
            unnamed,
            false,
            Some(400),
            Some((budget * 3 / 4, budget)),
        ));
        assert!(!context_overflow_failure(
            unnamed,
            false,
            Some(400),
            Some((budget / 2, budget)),
        ));
        
        assert!(context_overflow_failure(
            "prompt is too long: 1046834 tokens",
            false,
            None,
            None,
        ));
        assert!(context_overflow_failure(
            "ProviderResponseError: context_length_exceeded",
            false,
            Some(400),
            None,
        ));
        
        assert!(!context_overflow_failure(
            unnamed,
            true,
            Some(400),
            Some((budget, budget)),
        ));
        assert!(!context_overflow_failure(
            unnamed,
            false,
            Some(500),
            Some((budget, budget)),
        ));
        assert!(!context_overflow_failure(unnamed, false, Some(400), None));
    }

    
    
    
    #[test]
    fn a_payload_too_large_rejection_repairs_at_any_token_measurement() {
        let budget = 868_928;
        let error: Box<dyn std::error::Error + Send + Sync> =
            rig_core::error::ProviderError::from_http_response(
                http::StatusCode::PAYLOAD_TOO_LARGE,
                json!({"error":{"message":"openai_error","type":"bad_response_status_code",
                    "param":"","code":"bad_response_status_code"}})
                .to_string(),
            )
            .into();
        assert!(crate::llm::retry::payload_too_large(error.as_ref()));
        assert!(context_repair_required(
            error.as_ref(),
            &error.to_string(),
            false,
            Some(413),
            Some((budget / 10, budget)),
        ));
        
        assert!(!context_repair_required(
            error.as_ref(),
            &error.to_string(),
            true,
            Some(413),
            None,
        ));
        let refused: Box<dyn std::error::Error + Send + Sync> =
            rig_core::error::ProviderError::from_http_response(
                http::StatusCode::BAD_REQUEST,
                json!({"error":{"message":"invalid request","code":"invalid_request_error"}})
                    .to_string(),
            )
            .into();
        assert!(!crate::llm::retry::payload_too_large(refused.as_ref()));
    }

    
    
    
    #[test]
    fn a_gateway_wrapped_client_error_repairs_before_it_retries() {
        let budget = 868_928;
        let wrapped = crate::llm::retry::gateway_wrapped_failure;
        let body = |message: &str| -> Box<dyn std::error::Error + Send + Sync> {
            rig_core::error::ProviderError::from_provider_body(
                json!({"type":"error","code":"http_400","message":message,"sequence_number":0})
                    .to_string(),
            )
            .into()
        };

        let relayed = body("上游流式响应异常");
        assert!(context_repair_required(
            relayed.as_ref(),
            &relayed.to_string(),
            false,
            Some(400),
            Some((budget / 10, budget)),
        ));
        
        assert!(!context_overflow_failure(
            &relayed.to_string(),
            false,
            Some(400),
            Some((budget / 10, budget))
        ));
        assert!(wrapped(relayed.as_ref()));

        
        assert!(!context_repair_required(
            relayed.as_ref(),
            &relayed.to_string(),
            true,
            Some(400),
            None,
        ));

        
        let refused = body("invalid api key");
        assert!(!context_repair_required(
            refused.as_ref(),
            &refused.to_string(),
            false,
            Some(401),
            None,
        ));
        assert!(!wrapped(refused.as_ref()));
    }

    #[tokio::test]
    async fn a_checkpoint_rebuilt_prompt_is_part_of_the_step_context_identity() {
        let loops = AgentLoopManager::default();
        let handle = pending_loop("rebuilt-context");
        handle.state.lock().await.execution.phase = Phase::Context {
            step: 1,
            context_id: "context-1".into(),
        };
        loops
            .loops
            .lock()
            .await
            .insert(handle.id.clone(), handle.clone());
        let value = json!({"loopId":handle.id,"contextId":"context-1","systemPrompt":"rules","tools":[],
            "prompt":[{"role":"user","content":"hello"}]});
        let context: StepContextRequest = serde_json::from_value(value).unwrap();
        assert!(!context.compacted, "an older host sends no flag");
        loops.set_context(context.clone()).await.unwrap();
        loops.set_context(context.clone()).await.unwrap();
        let mut rebuilt = context;
        rebuilt.compacted = true;
        assert!(loops.set_context(rebuilt).await.is_err());
    }

    #[tokio::test]
    async fn runtime_skill_context_is_idempotent_and_rejects_duplicate_or_non_skill_calls() {
        let loops = AgentLoopManager::default();
        let handle = pending_loop("skill-context");
        handle.state.lock().await.execution.phase = Phase::Context {
            step: 1,
            context_id: "context-1".into(),
        };
        loops
            .loops
            .lock()
            .await
            .insert(handle.id.clone(), handle.clone());
        let value = json!({"loopId":handle.id,"contextId":"context-1","systemPrompt":"rules","tools":[],
            "beforeModelTools":[{"id":"load-1","name":"skill.load","input":{"skillId":"test/skill"}}]});
        let mut invalid = value.clone();
        invalid["beforeModelTools"][0]["name"] = json!("bash");
        assert!(
            loops
                .set_context(serde_json::from_value(invalid).unwrap())
                .await
                .is_err()
        );
        let mut duplicate = value.clone();
        duplicate["beforeModelTools"]
            .as_array_mut()
            .unwrap()
            .push(value["beforeModelTools"][0].clone());
        assert!(
            loops
                .set_context(serde_json::from_value(duplicate).unwrap())
                .await
                .is_err()
        );
        let context: StepContextRequest = serde_json::from_value(value).unwrap();
        loops.set_context(context.clone()).await.unwrap();
        loops.set_context(context.clone()).await.unwrap();
        let mut changed = context;
        changed.before_model_tools[0].input = json!({"skillId":"different"});
        assert!(loops.set_context(changed).await.is_err());
        assert!(handle.state.lock().await.execution.pending.is_empty());
    }

    #[tokio::test]
    async fn completion_review_replays_and_cancellation_unblocks_the_barrier() {
        let loops = AgentLoopManager::default();
        let handle = pending_loop("completion-review");
        handle.state.lock().await.execution.phase = Phase::Review {
            step: 1,
            context_id: "review-1".into(),
            disposition: Disposition {
                status: "completed".into(),
                reason: "completed".into(),
                summary: "unchecked".into(),
            },
        };
        loops
            .loops
            .lock()
            .await
            .insert(handle.id.clone(), handle.clone());
        let context: StepContextRequest =
            serde_json::from_value(json!({"loopId":handle.id,"contextId":"review-1",
            "systemPrompt":"","tools":[],"completion":{"content":"checked"}}))
            .unwrap();
        let mut missing = context.clone();
        missing.completion = None;
        assert!(loops.set_context(missing).await.is_err());
        loops.set_context(context.clone()).await.unwrap();
        loops.set_context(context.clone()).await.unwrap();
        let mut changed = context;
        changed.completion.as_mut().unwrap().content = "conflicting".into();
        assert!(loops.set_context(changed).await.is_err());
        let outcome = tokio::time::timeout(std::time::Duration::from_secs(1), run_loop(&handle))
            .await
            .unwrap()
            .unwrap();
        let LoopFinish::Done(_, Some(result)) = outcome else {
            panic!("expected reviewed result")
        };
        assert_eq!(result.summary, "checked");

        let waiting = pending_loop("review-cancel");
        waiting.state.lock().await.execution.phase = Phase::Review {
            step: 1,
            context_id: "review-2".into(),
            disposition: Disposition {
                status: "completed".into(),
                reason: "completed".into(),
                summary: "unchecked".into(),
            },
        };
        loops
            .loops
            .lock()
            .await
            .insert(waiting.id.clone(), waiting.clone());
        let task = {
            let waiting = waiting.clone();
            tokio::spawn(async move {
                let outcome = run_loop(&waiting).await;
                
                waiting
                    .emit(json!({"type":"cancelled"}), true)
                    .await
                    .unwrap();
                waiting.state.lock().await.running = false;
                waiting.changed.send_modify(|revision| *revision += 1);
                outcome
            })
        };
        tokio::task::yield_now().await;
        tokio::time::timeout(std::time::Duration::from_secs(1), loops.cancel(&waiting.id))
            .await
            .unwrap()
            .unwrap();
        let outcome = tokio::time::timeout(std::time::Duration::from_secs(1), task)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert!(matches!(outcome, LoopFinish::Cancelled));
    }

    #[test]
    fn resume_wire_contract_carries_explicit_provider_swap() {
        let body = json!({
            "loopId": "loop-1",
            "providerSwap": true,
            "apiFormat": "openai",
            "model": "model-b",
        });
        let parsed: ResumeLoopRequest = serde_json::from_value(body.clone()).unwrap();
        assert!(parsed.provider_swap);
        assert_eq!(parsed.request.provider.model, "model-b");
        let mut older_host = body;
        older_host.as_object_mut().unwrap().remove("providerSwap");
        let parsed: ResumeLoopRequest = serde_json::from_value(older_host).unwrap();
        assert!(!parsed.provider_swap, "an older host never asks for a swap");
    }

    fn loop_request(
        api_format: &str,
        base_url: &str,
        model: &str,
        api_key: &str,
    ) -> AgentLoopRequest {
        serde_json::from_value(json!({
            "apiFormat": api_format,
            "baseUrl": base_url,
            "model": model,
            "apiKey": api_key,
        }))
        .unwrap()
    }

    #[tokio::test]
    async fn resume_adopts_a_replacement_provider_only_with_explicit_consent() {
        let loops = AgentLoopManager::default();
        let handle = pending_loop("provider-swap");
        {
            let mut state = handle.state.lock().await;
            Arc::make_mut(&mut state.execution.request)
                .provider
                .api_format = "anthropic".into();
            Arc::make_mut(&mut state.execution.request)
                .provider
                .base_url = Some("https://a.example/v1".into());
            Arc::make_mut(&mut state.execution.request).provider.model = "model-a".into();
            Arc::make_mut(&mut state.execution.request).provider.prompt = vec![json!({
                "role": "user",
                "content": [{"type": "text", "text": "hello"}]
            })];
            Arc::make_mut(&mut state.execution.request).provider.tools =
                vec![json!({"name": "bash"})];
        }
        loops
            .loops
            .lock()
            .await
            .insert(handle.id.clone(), handle.clone());

        let refused = loops
            .resume(ResumeLoopRequest {
                loop_id: handle.id.clone(),
                provider_swap: false,
                request: loop_request("openai", "https://b.example/v1", "model-b", "key-b"),
            })
            .await;
        assert!(
            refused
                .unwrap_err()
                .to_string()
                .contains("apiFormat, baseUrl, model"),
            "a silent re-resolution must stay a hard error"
        );
        assert_eq!(
            handle.state.lock().await.execution.request.provider.model,
            "model-a"
        );

        loops
            .resume(ResumeLoopRequest {
                loop_id: handle.id.clone(),
                provider_swap: true,
                request: loop_request("openai", "https://b.example/v1", "model-b", "key-b"),
            })
            .await
            .unwrap();

        let state = handle.state.lock().await;
        let provider = &state.execution.request.provider;
        assert_eq!(provider.model, "model-b");
        assert_eq!(provider.api_format, "openai");
        assert_eq!(provider.base_url.as_deref(), Some("https://b.example/v1"));
        assert_eq!(provider.api_key.as_deref(), Some("key-b"));
        
        assert_eq!(provider.prompt.len(), 1);
        assert_eq!(provider.tools, vec![json!({"name": "bash"})]);
        let events: Vec<String> = state
            .events
            .iter()
            .map(|event| String::from_utf8_lossy(event.bytes.as_ref()).into_owned())
            .collect();
        assert!(
            events
                .iter()
                .any(|event| event.contains("\"provider-changed\"")),
            "the host needs the swap on the event stream: {events:?}"
        );
    }

    fn over_budget_prompt() -> Vec<Value> {
        vec![
            json!({"role":"user","content":"required"}),
            json!({"role":"assistant","content":"old ".repeat(20_000)}),
            json!({"role":"user","content":"continue"}),
            json!({"role":"assistant","content":"working"}),
        ]
    }

    fn tight_policy() -> ContextPolicy {
        ContextPolicy {
            context_limit: 2000,
            input_limit: None,
            output_reserve: 100,
            keep_recent_messages: 2,
            max_payload_bytes: None,
        }
    }

    #[tokio::test]
    async fn a_plain_host_prompt_reaches_compaction_at_its_step() {
        let handle = pending_loop("host-prompt-compact");
        let prompt = over_budget_prompt();
        {
            let mut state = handle.state.lock().await;
            let request = Arc::make_mut(&mut state.execution.request);
            request.provider.prompt = prompt.clone();
            request.context_policy = Some(tight_policy());
            state.execution.phase = Phase::Context {
                step: 1,
                context_id: "ctx-1".into(),
            };
            state.execution.step_context = Some(StepContextRequest {
                loop_id: handle.id.clone(),
                context_id: "ctx-1".into(),
                system_prompt: "rules".into(),
                tools: Vec::new(),
                before_model_tools: Vec::new(),
                completion_check: false,
                completion: None,
                prompt: Some(prompt),
                compacted: false,
                execution_context: None,
            });
        }
        let outcome = tokio::time::timeout(std::time::Duration::from_secs(2), run_loop(&handle))
            .await
            .expect("the placeholder provider settles the loop");
        assert!(
            outcome.is_err(),
            "the placeholder provider cannot answer the summary request"
        );
        let state = handle.state.lock().await;
        assert!(
            matches!(state.execution.phase, Phase::Compact { step: 1, .. }),
            "a plain host prompt must reach Phase::Compact instead of context_blocked"
        );
        assert!(state.execution.compacted_step.is_none());
        assert!(state.events.iter().any(|event| {
            String::from_utf8_lossy(&event.bytes).contains("\"context-compaction-started\"")
        }));
    }

    #[tokio::test]
    async fn compaction_never_starts_between_a_tool_call_and_its_result() {
        let handle = pending_loop("tools-no-compact");
        {
            let mut state = handle.state.lock().await;
            let request = Arc::make_mut(&mut state.execution.request);
            request.provider.prompt = over_budget_prompt();
            request.context_policy = Some(tight_policy());
            state.execution.phase = Phase::Tools {
                step: 1,
                calls: vec!["call-1".into()],
            };
            state.execution.pending.insert("call-1".into());
        }
        let task = tokio::spawn({
            let handle = handle.clone();
            async move { run_loop(&handle).await }
        });
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        {
            let state = handle.state.lock().await;
            assert!(
                matches!(state.execution.phase, Phase::Tools { .. }),
                "a pending call keeps the loop at its step boundary"
            );
            assert!(state.execution.compacted_step.is_none());
            assert!(
                state
                    .events
                    .iter()
                    .all(|event| !String::from_utf8_lossy(&event.bytes).contains("compaction"))
            );
        }
        {
            let mut state = handle.state.lock().await;
            state.execution.cancel_requested = true;
        }
        handle.changed.send_modify(|revision| *revision += 1);
        let outcome = tokio::time::timeout(std::time::Duration::from_secs(1), task)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert!(matches!(outcome, LoopFinish::Cancelled));
    }

    fn media_heavy_prompt() -> Vec<Value> {
        let media = json!({"role":"tool","content":[{"type":"tool-result","toolCallId":"a","output":{
            "type":"content","value":[{"type":"text","text":"Screenshot"},
                {"type":"image","mediaType":"image/png","source":{"type":"base64","data":"A".repeat(400_000)}}]}}]});
        vec![
            json!({"role":"system","content":"rules"}),
            json!({"role":"user","content":"requirement"}),
            json!({"role":"assistant","content":[{"type":"tool-call","toolCallId":"a","toolName":"read","input":{}}]}),
            media,
            json!({"role":"user","content":"continue"}),
            json!({"role":"assistant","content":"working"}),
        ]
    }

    fn byte_limited_policy() -> ContextPolicy {
        ContextPolicy {
            context_limit: 1_000_000,
            input_limit: None,
            output_reserve: 1_000,
            keep_recent_messages: 2,
            max_payload_bytes: Some(300_000),
        }
    }

    #[tokio::test]
    async fn a_compacted_request_over_the_byte_budget_is_never_sent() {
        let handle = pending_loop("byte-gate");
        {
            let mut state = handle.state.lock().await;
            let request = Arc::make_mut(&mut state.execution.request);
            request.provider.prompt = media_heavy_prompt();
            request.provider.max_retries = Some(0);
            request.context_policy = Some(byte_limited_policy());
            state.execution.compacted_step = Some(1);
            state.execution.phase = Phase::Model {
                step: 1,
                attempt: 0,
            };
        }
        let outcome = tokio::time::timeout(std::time::Duration::from_secs(2), run_loop(&handle))
            .await
            .expect("the byte gate settles the loop");
        let error = match outcome {
            Ok(_) => panic!("an over-byte compacted prompt must not be sent"),
            Err(error) => error,
        };
        assert!(error.to_string().contains("context_blocked"), "{error}");
    }

    #[tokio::test]
    async fn a_media_heavy_step_omits_media_without_a_summary_call() {
        let handle = pending_loop("media-omission");
        {
            let mut state = handle.state.lock().await;
            let request = Arc::make_mut(&mut state.execution.request);
            request.provider.prompt = media_heavy_prompt();
            request.provider.max_retries = Some(0);
            request.context_policy = Some(byte_limited_policy());
            state.execution.phase = Phase::Model {
                step: 1,
                attempt: 0,
            };
        }
        let task = tokio::spawn({
            let handle = handle.clone();
            async move { run_loop(&handle).await }
        });
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(2);
        loop {
            if handle
                .state
                .lock()
                .await
                .execution
                .request
                .provider
                .prompt
                .iter()
                .any(|message| message.to_string().contains("Attached media omitted"))
            {
                break;
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "the media bytes were not omitted"
            );
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        assert!(handle.state.lock().await.failure.is_none());
        handle.state.lock().await.execution.cancel_requested = true;
        handle.changed.send_modify(|revision| *revision += 1);
        let outcome = tokio::time::timeout(std::time::Duration::from_secs(1), task)
            .await
            .expect("the loop settles after cancellation")
            .expect("the loop did not panic");
        match outcome {
            Ok(LoopFinish::Cancelled) => {}
            Err(error) => assert!(
                !error.to_string().contains("context_blocked")
                    && !error.to_string().contains("compaction"),
                "the media-only compaction must not fail: {error}"
            ),
            Ok(_) => panic!("the loop must not finish while the placeholder provider is pending"),
        }
    }

    
    
    
    
    
    #[tokio::test]
    async fn an_over_payload_prompt_is_repaired_without_a_caller_context_policy() {
        let handle = pending_loop("payload-without-policy");
        let ceiling = 300_000;
        {
            let mut state = handle.state.lock().await;
            let request = Arc::make_mut(&mut state.execution.request);
            request.provider.prompt = media_heavy_prompt();
            request.provider.max_request_bytes = Some(ceiling);
            request.context_policy = None;
            state.execution.phase = Phase::Model {
                step: 1,
                attempt: 0,
            };
        }
        assert_over_payload_repair(handle, ceiling).await;
    }

    
    
    
    #[tokio::test]
    async fn a_policy_without_a_byte_ceiling_inherits_the_endpoint_limit() {
        let handle = pending_loop("payload-policy-learning");
        let ceiling = 300_000;
        {
            let mut state = handle.state.lock().await;
            let request = Arc::make_mut(&mut state.execution.request);
            request.provider.prompt = media_heavy_prompt();
            request.provider.max_request_bytes = Some(ceiling);
            request.context_policy = Some(ContextPolicy {
                context_limit: 1_000_000,
                input_limit: None,
                output_reserve: 1_000,
                keep_recent_messages: 2,
                max_payload_bytes: None,
            });
            state.execution.phase = Phase::Model {
                step: 1,
                attempt: 0,
            };
        }
        assert_over_payload_repair(handle.clone(), ceiling).await;
        let state = handle.state.lock().await;
        assert_eq!(
            state
                .execution
                .request
                .context_policy
                .as_ref()
                .and_then(|policy| policy.max_payload_bytes),
            Some(ceiling),
            "the endpoint's own limit becomes the policy's byte ceiling"
        );
    }

    
    
    
    async fn assert_over_payload_repair(handle: Arc<LoopHandle>, ceiling: usize) {
        let task = tokio::spawn({
            let handle = handle.clone();
            async move { run_loop(&handle).await }
        });
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(2);
        let repaired = loop {
            let state = handle.state.lock().await;
            let events = |needle: &str| {
                state
                    .events
                    .iter()
                    .any(|event| String::from_utf8_lossy(&event.bytes).contains(needle))
            };
            if events("\"context-compacted\"") {
                let request = &state.execution.request;
                let wire = crate::llm::payload::wire_bytes(
                    &request.provider.prompt,
                    &request.provider.tools,
                );
                assert!(
                    wire <= ceiling,
                    "the repaired prompt still exceeds the endpoint: {wire}"
                );
                assert!(
                    !events("above this endpoint's"),
                    "the loop still failed on the payload it could shrink"
                );
                break true;
            }
            drop(state);
            if tokio::time::Instant::now() >= deadline {
                break false;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        };
        if !repaired {
            
            let detail = match task.await {
                Ok(Err(error)) => format!("the loop ended with: {error}"),
                Ok(Ok(_)) => "the loop finished without a repair".to_owned(),
                Err(error) => format!("the loop task failed: {error}"),
            };
            panic!("the loop never reduced a payload over the endpoint's byte limit: {detail}");
        }
        handle.state.lock().await.execution.cancel_requested = true;
        handle.changed.send_modify(|revision| *revision += 1);
        let outcome = tokio::time::timeout(std::time::Duration::from_secs(1), task)
            .await
            .expect("the loop settles after cancellation")
            .expect("the loop did not panic");
        match outcome {
            Ok(LoopFinish::Cancelled) => {}
            Err(error) => assert!(!error.to_string().contains("above this endpoint's"), "{error}"),
            Ok(_) => panic!("the loop must not finish while the placeholder provider is pending"),
        }
    }

    
    
    #[test]
    fn a_payload_repair_budget_is_learned_from_the_rejection() {
        let refused = |limit: usize| -> Box<dyn std::error::Error + Send + Sync> {
            Box::new(crate::llm::errors::RequestTooLarge {
                bytes: 11_741_224,
                limit,
            })
        };
        assert_eq!(
            payload_budget(None, refused(8_388_608).as_ref()),
            Some(6_291_456)
        );
        assert_eq!(
            payload_budget(Some(2_000_000), refused(8_388_608).as_ref()),
            Some(1_500_000),
            "the endpoint's limit wins over a larger caller value"
        );
        let unrelated: Box<dyn std::error::Error + Send + Sync> = "boom".into();
        assert_eq!(payload_budget(None, unrelated.as_ref()), None);
    }

    #[tokio::test]
    async fn resume_never_moves_a_loop_to_another_runtime_binding() {
        let loops = AgentLoopManager::default();
        let handle = pending_loop("binding-guard");
        Arc::make_mut(&mut handle.state.lock().await.execution.request).runtime_binding =
            Some(RuntimeBinding {
                session_id: "session-a".into(),
                run_id: "run-a".into(),
            });
        loops
            .loops
            .lock()
            .await
            .insert(handle.id.clone(), handle.clone());
        let mut request = loop_request("openai", "https://b.example/v1", "model-b", "key-b");
        request.runtime_binding = Some(RuntimeBinding {
            session_id: "session-a".into(),
            run_id: "run-b".into(),
        });
        let error = loops
            .resume(ResumeLoopRequest {
                loop_id: handle.id.clone(),
                provider_swap: true,
                request,
            })
            .await
            .unwrap_err();
        assert!(error.to_string().contains("runtime binding"), "{error}");
    }

    #[test]
    fn an_empty_turn_is_not_replayed_into_the_next_request() {
        
        assert!(!carries_reply(&json!({"role":"assistant","content":[]})));
        assert!(!carries_reply(&json!({"role":"assistant","content":[
            {"type":"text","text":""},
            {"type":"thinking","thinking":"only reasoned, never answered"}
        ]})));
        assert!(carries_reply(&json!({"role":"assistant","content":[
            {"type":"text","text":"here is the answer"}
        ]})));
        assert!(carries_reply(&json!({"role":"assistant","content":[
            {"type":"tool_use","id":"call_1","name":"bash","input":{}}
        ]})));
    }

    fn request() -> AgentLoopRequest {
        serde_json::from_value(json!({"apiFormat":"invalid","model":"test","maxSteps":1})).unwrap()
    }

    fn pending_loop(id: &str) -> Arc<LoopHandle> {
        pending_loop_with_budget(id, event_budget::shared())
    }

    
    
    fn pending_loop_with_budget(id: &str, budget: Arc<EventBudget>) -> Arc<LoopHandle> {
        let (changed, _) = watch::channel(0);
        let (cancel, _) = watch::channel(false);
        Arc::new(LoopHandle {
            budget,
            id: id.into(),
            store: None,
            router: None,
            changed,
            cancel,
            state: Mutex::new(LoopState {
                version: 0,
                execution: ExecutionState {
                    initial_hash: String::new(),
                    request: Arc::new(request()),
                    phase: Phase::Model {
                        step: 1,
                        attempt: 1,
                    },
                    pending: HashSet::new(),
                    results: HashMap::new(),
                    call_tools: HashMap::new(),
                    acceptance: acceptance::Progress::default(),
                    step_context: None,
                    compacted_step: None,
                    context_repair_step: None,
                    context_correction: None,
                    tool_argument_retry: None,
                    model_retry: None,
                    empty_turns: 0,
                    sequence: 0,
                    terminal_at: None,
                    cancel_requested: false,
                },
                events: VecDeque::new(),
                acknowledged: 0,
                pending_bytes: 0,
                terminal_results: HashMap::new(),
                running: true,
                failure: None,
                run_inputs: RunInputs::default(),
            }),
        })
    }

    
    
    
    
    #[tokio::test]
    async fn tool_progress_survives_a_shared_budget_drained_by_other_sessions() {
        let budget = Arc::new(EventBudget::with_control(4, TERMINAL_RESERVE, 8 * 1024));
        let loops = AgentLoopManager::default();
        let handle = pending_loop_with_budget("drained", Arc::clone(&budget));
        loops
            .loops
            .lock()
            .await
            .insert(handle.id.clone(), handle.clone());
        
        let _hog = budget.try_reserve(4, false).expect("normal pool drained");
        let blocked = {
            let handle = handle.clone();
            tokio::spawn(async move {
                handle
                    .emit(json!({"type":"text-delta","delta":"x"}), false)
                    .await
            })
        };
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        assert!(
            !blocked.is_finished(),
            "a run event must still wait for the shared budget"
        );

        loops
            .send_tool_progress(ToolProgressRequest {
                loop_id: handle.id.clone(),
                tool_call_id: "call_1".into(),
                step: None,
                progress: json!({"message": "still working"}),
                execution_context: None,
            })
            .await
            .expect("advisory progress never waits for capacity");

        let state = handle.state.lock().await;
        assert_eq!(state.events.len(), 1);
        assert_eq!(state.execution.sequence, 1);
        assert!(state.pending_bytes > 0);
        drop(state);
        blocked.abort();
    }

    
    
    #[tokio::test]
    async fn advisory_progress_is_dropped_instead_of_waiting_when_its_pool_is_full() {
        let budget = Arc::new(EventBudget::with_control(4, TERMINAL_RESERVE, 8));
        let loops = AgentLoopManager::default();
        let handle = pending_loop_with_budget("control-full", Arc::clone(&budget));
        loops
            .loops
            .lock()
            .await
            .insert(handle.id.clone(), handle.clone());
        let _hog = budget.try_reserve_control(8).expect("control pool drained");

        loops
            .send_tool_progress(ToolProgressRequest {
                loop_id: handle.id.clone(),
                tool_call_id: "call_1".into(),
                step: None,
                progress: json!({"message": "full"}),
                execution_context: None,
            })
            .await
            .expect("a full control pool drops the update");
        assert!(handle.state.lock().await.events.is_empty());
    }

    
    
    
    
    #[tokio::test]
    async fn an_advisory_event_landing_while_a_commit_waits_never_duplicates_a_sequence() {
        let budget = Arc::new(EventBudget::with_control(64 * 1024, TERMINAL_RESERVE, 8 * 1024));
        let handle = pending_loop_with_budget("commit-race", Arc::clone(&budget));
        let normal_hog = budget
            .try_reserve(64 * 1024, false)
            .expect("normal pool held by another session");
        let guard = handle.state.lock().await;
        let next = guard.execution.clone();
        let commit = handle.commit(
            guard,
            next,
            vec![json!({"type":"tool-call","toolCallId":"c"})],
            false,
        );
        let advisory = async {
            
            handle
                .emit_advisory(json!({"type":"tool-progress","toolCallId":"c"}))
                .await
                .expect("advisory published");
            drop(normal_hog);
        };
        let (committed, ()) = tokio::join!(commit, advisory);
        let state = committed.expect("commit resumes once capacity returns");
        let sequences: Vec<u64> = state.events.iter().map(|event| event.sequence).collect();
        
        
        assert_eq!(sequences, vec![1, 2]);
        assert_eq!(state.execution.sequence, 2);
    }

    #[tokio::test]
    async fn tool_progress_is_published_without_settling_the_call() {
        let loops = AgentLoopManager::default();
        let handle = pending_loop("progress");
        loops
            .loops
            .lock()
            .await
            .insert(handle.id.clone(), handle.clone());
        let mut events = loops.subscribe_events(&handle.id, 0).await.unwrap();

        loops
            .send_tool_progress(ToolProgressRequest {
                loop_id: handle.id.clone(),
                tool_call_id: "call_1".into(),
                step: Some(2),
                progress: json!({"message": "half way", "data": {"bytes": 42}}),
                execution_context: None,
            })
            .await
            .expect("progress accepted");

        let event: Value = serde_json::from_slice(&events.next().await.unwrap().unwrap()).unwrap();
        assert_eq!(event["type"], "tool-progress");
        assert_eq!(event["toolCallId"], "call_1");
        assert_eq!(event["step"], 2);
        assert_eq!(event["progress"]["message"], "half way");
        assert_eq!(event["progress"]["data"]["bytes"], 42);

        
        handle
            .state
            .lock()
            .await
            .execution
            .pending
            .insert("call_1".into());
        loops
            .send_tool_result(ToolResultRequest {
                loop_id: handle.id.clone(),
                tool_call_id: "call_1".into(),
                result: json!({"ok": true}),
                is_error: false,
                delivery_effect: DeliveryEffect::None,
                execution_context: None,
            })
            .await
            .expect("progress must not settle the call");
    }

    #[tokio::test]
    async fn tool_progress_after_the_loop_is_terminal_is_ignored() {
        let loops = AgentLoopManager::default();
        let handle = pending_loop("progress-terminal");
        loops
            .loops
            .lock()
            .await
            .insert(handle.id.clone(), handle.clone());
        handle.emit(json!({"type":"done"}), true).await.unwrap();

        loops
            .send_tool_progress(ToolProgressRequest {
                loop_id: handle.id.clone(),
                tool_call_id: "call_1".into(),
                step: None,
                progress: json!({"message": "late"}),
                execution_context: None,
            })
            .await
            .expect("advisory progress must not fail a finished run");
        assert_eq!(handle.state.lock().await.execution.sequence, 1);
    }

    #[tokio::test]
    async fn acknowledgements_free_payloads_without_losing_pending_deliveries() {
        let loops = AgentLoopManager::default();
        let handle = pending_loop("pending");
        loops
            .loops
            .lock()
            .await
            .insert(handle.id.clone(), handle.clone());
        handle
            .emit(json!({"type":"text-delta","delta":"已处理"}), false)
            .await
            .unwrap();
        handle
            .emit(json!({"type":"tool-call","toolCallId":"permission"}), false)
            .await
            .unwrap();
        handle
            .emit(json!({"type":"tool-call","toolCallId":"next-tool"}), false)
            .await
            .unwrap();
        let released = Arc::downgrade(&handle.state.lock().await.events[0].bytes);
        let mut observer = loops.subscribe_events(&handle.id, 0).await.unwrap();
        let first: Value =
            serde_json::from_slice(&observer.next().await.unwrap().unwrap()).unwrap();
        assert_eq!(first["sequence"], 1);
        loops.acknowledge_events(&handle.id, 1, None).await.unwrap();
        loops.acknowledge_events(&handle.id, 1, None).await.unwrap();
        assert!(released.upgrade().is_none());
        assert!(loops.acknowledge_events(&handle.id, 4, None).await.is_err());
        assert!(loops.subscribe_events(&handle.id, 0).await.is_err());
        let boundary: Value =
            serde_json::from_slice(&observer.next().await.unwrap().unwrap()).unwrap();
        assert_eq!(boundary["toolCallId"], "permission");
        drop(observer);
        
        loops.acknowledge_events(&handle.id, 2, None).await.unwrap();
        let mut resumed = loops.subscribe_events(&handle.id, 2).await.unwrap();
        let next: Value = serde_json::from_slice(&resumed.next().await.unwrap().unwrap()).unwrap();
        assert_eq!(next["toolCallId"], "next-tool");
        handle.emit(json!({"type":"done"}), true).await.unwrap();
        let final_event = resumed.next().await.unwrap().unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&final_event).unwrap()["sequence"],
            4
        );
        assert!(resumed.next().await.unwrap().is_none());
        loops.acknowledge_events(&handle.id, 4, None).await.unwrap();
        let state = handle.state.lock().await;
        assert_eq!(state.pending_bytes, 0);
        assert!(state.events.is_empty());
    }

    #[tokio::test]
    async fn five_long_running_streams_retain_only_the_unacknowledged_batch() {
        let loops = AgentLoopManager::default();
        let mut handles = Vec::new();
        for index in 0..5 {
            let handle = pending_loop(&format!("memory-{index}"));
            loops
                .loops
                .lock()
                .await
                .insert(handle.id.clone(), handle.clone());
            handles.push(handle);
        }
        
        let delta = "x".repeat(32 * 1024);
        for sequence in 1..=1040 {
            for handle in &handles {
                handle
                    .emit(json!({"type":"text-delta","delta":delta}), false)
                    .await
                    .unwrap();
                let state = handle.state.lock().await;
                assert!(state.events.len() <= 8);
                assert!(state.pending_bytes < 264 * 1024);
                drop(state);
                if sequence % 8 == 0 {
                    loops
                        .acknowledge_events(&handle.id, sequence, None)
                        .await
                        .unwrap();
                }
            }
        }
        for handle in &handles {
            let state = handle.state.lock().await;
            assert_eq!(state.execution.sequence, 1040);
            assert_eq!(state.pending_bytes, 0);
            assert!(state.events.is_empty());
        }
    }

    #[tokio::test]
    async fn slow_consumer_backpressures_until_ack_without_sequence_gaps() {
        let loops = AgentLoopManager::default();
        let handle = pending_loop("capacity");
        loops
            .loops
            .lock()
            .await
            .insert(handle.id.clone(), handle.clone());
        handle
            .emit(json!({"type":"text-delta","delta":"first"}), false)
            .await
            .unwrap();
        
        handle.state.lock().await.pending_bytes = MAX_PENDING_EVENT_BYTES - TERMINAL_RESERVE;
        let pending = {
            let handle = handle.clone();
            tokio::spawn(async move {
                handle
                    .emit(json!({"type":"text-delta","delta":"next"}), false)
                    .await
            })
        };
        tokio::task::yield_now().await;
        assert!(!pending.is_finished());
        {
            let mut state = handle.state.lock().await;
            state.pending_bytes = state.events.iter().map(|e| e.bytes.len()).sum();
        }
        loops.acknowledge_events(&handle.id, 1, None).await.unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(1), pending)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let state = handle.state.lock().await;
        assert_eq!(state.execution.sequence, 2);
        assert_eq!(state.events.len(), 1);
    }

    #[tokio::test]
    async fn completed_run_ack_still_requires_its_execution_owner() {
        let loops = AgentLoopManager::default();
        let handle = pending_loop("owner");
        let lease = ExecutionLease {
            session_id: "session".into(),
            run_id: "run".into(),
            epoch: "epoch".into(),
            host_id: "host".into(),
            closed: false,
        };
        Arc::make_mut(&mut handle.state.lock().await.execution.request).execution_context =
            Some(lease.clone());
        loops
            .loops
            .lock()
            .await
            .insert(handle.id.clone(), handle.clone());
        handle.emit(json!({"type":"done"}), true).await.unwrap();
        assert!(loops.acknowledge_events(&handle.id, 1, None).await.is_err());
        let other = ExecutionLease {
            epoch: "other".into(),
            ..lease.clone()
        };
        assert!(
            loops
                .acknowledge_events(&handle.id, 1, Some(&other))
                .await
                .is_err()
        );
        loops
            .acknowledge_events(&handle.id, 1, Some(&lease))
            .await
            .unwrap();
        assert_eq!(handle.state.lock().await.pending_bytes, 0);
    }

    #[tokio::test]
    async fn terminal_events_are_replayed_and_stream_closes() {
        let loops = AgentLoopManager::default();
        let id = loops.start(request()).await.unwrap();
        let mut first = loops.subscribe_events(&id, 0).await.unwrap();
        let mut seen = Vec::new();
        while let Some(event) = first.next().await.unwrap() {
            seen.push(serde_json::from_slice::<Value>(&event).unwrap());
        }
        assert_eq!(seen[0]["type"], "loop-started");
        assert_eq!(seen.last().unwrap()["type"], "error");
        assert_eq!(seen.iter().filter(|e| e["type"] == "error").count(), 1);
        assert!(!seen.iter().any(|e| e["type"] == "done"));
        let mut replay = loops.subscribe_events(&id, 1).await.unwrap();
        for event in seen.iter().skip(1) {
            let bytes = replay.next().await.unwrap().unwrap();
            assert_eq!(&serde_json::from_slice::<Value>(&bytes).unwrap(), event);
        }
        assert!(replay.next().await.unwrap().is_none());
        assert!(
            loops
                .subscribe_events(&id, seen.len() as u64 + 1)
                .await
                .is_err()
        );
        loops.cancel(&id).await.unwrap();
    }

    #[test]
    fn execution_serialization_omits_provider_credentials() {
        let request: AgentLoopRequest = serde_json::from_value(json!({
            "apiFormat":"openai", "model":"test", "apiKey":"secret-key",
            "headers":{"authorization":"Bearer private-token", "x-gateway-key":"private-header"}
        }))
        .unwrap();
        let saved = serde_json::to_string(&request).unwrap();
        for secret in ["secret-key", "private-token", "private-header"] {
            assert!(!saved.contains(secret));
        }
        let restored: AgentLoopRequest = serde_json::from_str(&saved).unwrap();
        assert!(restored.provider.api_key.is_none());
        assert!(restored.provider.headers.is_empty());
    }

    #[test]
    fn retains_legacy_step_budget_for_execution_identity_without_a_default() {
        assert_eq!(request().legacy_max_steps, Some(1));
        let request: AgentLoopRequest =
            serde_json::from_value(json!({"apiFormat":"invalid","model":"test"})).unwrap();
        assert_eq!(request.legacy_max_steps, None);
        assert!(
            serde_json::to_value(request)
                .unwrap()
                .get("maxSteps")
                .is_none()
        );
    }

    #[tokio::test]
    async fn accepts_retired_step_budgets_without_admission_limits() {
        let loops = AgentLoopManager::default();
        for value in [0, 1, 257, 10_000] {
            let mut req = request();
            req.legacy_max_steps = Some(value);
            let id = loops.start(req).await.unwrap();
            loops.cancel(&id).await.unwrap();
        }
    }
    #[tokio::test]
    async fn global_pending_budget_wakes_another_loop_after_ack() {
        let budget = Arc::new(EventBudget::new(200, TERMINAL_RESERVE));
        let mut first = pending_loop("one");
        let mut second = pending_loop("two");
        Arc::get_mut(&mut first).unwrap().budget = budget.clone();
        Arc::get_mut(&mut second).unwrap().budget = budget;
        let loops = AgentLoopManager::default();
        loops
            .loops
            .lock()
            .await
            .insert(first.id.clone(), first.clone());
        first
            .emit(json!({"type":"text-delta","delta":"x".repeat(80)}), false)
            .await
            .unwrap();
        let waiting = {
            let second = second.clone();
            tokio::spawn(async move {
                second
                    .emit(json!({"type":"text-delta","delta":"x".repeat(80)}), false)
                    .await
            })
        };
        tokio::task::yield_now().await;
        assert!(!waiting.is_finished());
        loops.acknowledge_events(&first.id, 1, None).await.unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(1), waiting)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert_eq!(second.state.lock().await.execution.sequence, 1);
    }

    #[tokio::test]
    async fn a_blocked_transaction_does_not_hold_the_ack_lock() {
        let loops = AgentLoopManager::default();
        let handle = pending_loop("commit-wait");
        loops
            .loops
            .lock()
            .await
            .insert(handle.id.clone(), handle.clone());
        handle
            .emit(json!({"type":"text-delta","delta":"first"}), false)
            .await
            .unwrap();
        handle.state.lock().await.pending_bytes = MAX_PENDING_EVENT_BYTES - TERMINAL_RESERVE;
        let waiting = {
            let handle = handle.clone();
            tokio::spawn(async move {
                let state = handle.state.lock().await;
                let next = state.execution.clone();
                handle
                    .commit(state, next, vec![json!({"type":"step-completed"})], false)
                    .await
                    .map(drop)
            })
        };
        tokio::task::yield_now().await;
        assert!(!waiting.is_finished());
        {
            let mut state = handle.state.lock().await;
            state.pending_bytes = state.events.iter().map(|event| event.bytes.len()).sum();
        }
        loops.acknowledge_events(&handle.id, 1, None).await.unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(1), waiting)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert_eq!(handle.state.lock().await.execution.sequence, 2);
    }

    #[tokio::test]
    async fn an_oversized_terminal_error_still_ends_the_loop_and_its_streams() {
        let loops = AgentLoopManager::default();
        let handle = pending_loop("terminal-too-large");
        loops
            .loops
            .lock()
            .await
            .insert(handle.id.clone(), handle.clone());
        let mut stream = loops.subscribe_events(&handle.id, 0).await.unwrap();
        let huge = "e".repeat(TERMINAL_RESERVE + 1);
        
        assert!(
            handle
                .emit(json!({"type":"error","error":huge.clone()}), true)
                .await
                .is_err()
        );
        handle.finish(json!({"type":"error","error":huge})).await;
        handle.state.lock().await.running = false;
        let bytes = stream.next().await.unwrap().unwrap();
        let event: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(event["type"], "error");
        assert!(event["error"].as_str().unwrap().len() < TERMINAL_RESERVE);
        assert!(event["error"].as_str().unwrap().ends_with("[truncated]"));
        assert!(stream.next().await.unwrap().is_none());
        tokio::time::timeout(std::time::Duration::from_secs(1), loops.cancel(&handle.id))
            .await
            .unwrap()
            .unwrap();
    }

    #[test]
    fn a_compact_terminal_event_keeps_the_outcome_and_bounds_text() {
        let multibyte = "错".repeat(TERMINAL_FALLBACK_ERROR_BYTES);
        let compact = compact_terminal(&json!({"type":"error","error":multibyte}), "commit");
        assert!(compact["error"].as_str().unwrap().len() <= TERMINAL_FALLBACK_ERROR_BYTES + 32);
        assert_eq!(
            compact_terminal(&json!({"type":"done","steps":3,"disposition":{}}), "x")["steps"],
            3
        );
        assert_eq!(
            compact_terminal(&json!({"type":"cancelled"}), "x")["type"],
            "cancelled"
        );
        assert_eq!(compact_terminal(&json!({}), "commit")["error"], "commit");
    }

    #[tokio::test]
    async fn shutdown_returns_even_when_a_loop_never_acknowledges_cancellation() {
        let loops = AgentLoopManager::default();
        let handle = pending_loop("stuck-shutdown");
        
        loops
            .loops
            .lock()
            .await
            .insert(handle.id.clone(), handle.clone());
        
        tokio::time::pause();
        tokio::time::timeout(SHUTDOWN_CANCEL_TIMEOUT * 2, loops.shutdown())
            .await
            .unwrap();
        assert!(handle.state.lock().await.execution.cancel_requested);
    }

    #[tokio::test]
    async fn a_waiting_writer_publishes_the_event_it_encoded_once() {
        let handle = pending_loop("encode-once");
        handle.state.lock().await.pending_bytes = MAX_PENDING_EVENT_BYTES - TERMINAL_RESERVE;
        let waiting = {
            let handle = handle.clone();
            tokio::spawn(async move {
                handle
                    .emit(json!({"type":"text-delta","delta":"later"}), false)
                    .await
            })
        };
        tokio::task::yield_now().await;
        
        handle.changed.send_modify(|revision| *revision += 1);
        tokio::task::yield_now().await;
        assert!(!waiting.is_finished());
        handle.state.lock().await.pending_bytes = 0;
        handle.changed.send_modify(|revision| *revision += 1);
        tokio::time::timeout(std::time::Duration::from_secs(1), waiting)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let state = handle.state.lock().await;
        let event: Value = serde_json::from_slice(&state.events[0].bytes).unwrap();
        assert_eq!(event["sequence"], 1);
        assert_eq!(event["loopId"], "encode-once");
        assert_eq!(event["delta"], "later");
    }

    #[tokio::test]
    async fn cancellation_unblocks_a_full_delivery_queue_and_keeps_a_terminal_slot() {
        let handle = pending_loop("cancel-full");
        handle.state.lock().await.pending_bytes = MAX_PENDING_EVENT_BYTES - TERMINAL_RESERVE;
        let waiting = {
            let handle = handle.clone();
            tokio::spawn(async move {
                handle
                    .emit(json!({"type":"text-delta","delta":"blocked"}), false)
                    .await
            })
        };
        tokio::task::yield_now().await;
        assert!(!waiting.is_finished());
        handle.state.lock().await.execution.cancel_requested = true;
        handle.cancel.send_replace(true);
        tokio::time::timeout(std::time::Duration::from_secs(1), waiting)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert_eq!(handle.state.lock().await.execution.sequence, 0);
        handle
            .emit(json!({"type":"cancelled"}), true)
            .await
            .unwrap();
        assert_eq!(handle.state.lock().await.execution.sequence, 1);
    }
}
