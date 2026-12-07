

























use super::context;
use super::contracts::{PermissionReply, SessionContext, SessionPolicy, ToolRoute};
use super::engine::ToolPlan;
use super::model_schema::omit_action_title;
use super::permissions::{
    self, AnswerKind, AnswerPayload, PendingAnswers, PendingMeta, PermissionRequest,
};
use super::presentation::PresentationGateway;
use super::recorder::{RunRecord, RunRecorder};
use super::tool_schedule::{CallSharing, MAX_PARALLEL_TOOL_CALLS, ToolCallQueue, call_sharing};
use super::tools::{
    Cancellation, RpcToolEvent, ToolContext, ToolError, ToolHostScope, ToolHostSessions,
    ToolOutput, ToolProgress, ToolRouter,
};
use crate::agent::runner::{AgentLoopManager, ToolProgressRequest, ToolResultRequest};
use crate::runtime::actor::{ControlCommandReceipt, RuntimeError, SessionShardRouter};
use crate::runtime::execution::ExecutionLease;
use crate::storage::history_service::HistoryService;
use futures_util::StreamExt;
use futures_util::stream::FuturesUnordered;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};
use tracing::Instrument;



const ACK_EVENT_LIMIT: usize = 32;

const ACK_BYTE_LIMIT: usize = 64 * 1024;

const MAX_TERMINAL_REASON_CHARS: usize = 512;



const TOOL_CANCEL_GRACE: Duration = Duration::from_secs(3);



const PROGRESS_MIN_INTERVAL: Duration = Duration::from_secs(1);


const PROGRESS_PUBLISH_TIMEOUT: Duration = Duration::from_millis(250);


pub(crate) const START_FAILED_REASON: &str = "START_FAILED";

pub(crate) const DRIVER_PANICKED_REASON: &str = "DRIVER_PANICKED";

pub(crate) const DRIVER_FAILED_REASON: &str = "DRIVER_FAILED";


pub(crate) const RECORD_FAILED_REASON: &str = "RECORD_FAILED";


pub(crate) const CANCELLED_REASON: &str = "Rust loop cancelled.";

pub(crate) const RUN_INTERRUPTED_REASON: &str = "RUN_INTERRUPTED";

pub(crate) const RUN_FAILED_REASON: &str = "RUN_FAILED";

pub(crate) const COMPLETED_REASON: &str = "completed";





const HUMAN_ASK_TOOL: &str = "human.ask";
const HUMAN_ASK_MODEL_TOOL: &str = "human_ask";

pub(crate) const PERMISSION_DENIED_REASON: &str = "Permission denied by the user.";

pub(crate) const INTERACTION_CANCELLED_REASON: &str = "The user cancelled the form.";


pub(crate) const UNACCOUNTABLE_INTERACTION_REASON: &str =
    "No session can present this form, so the call was blocked and recorded.";


pub(crate) const REFUSAL_LOOP_REASON: &str =
    "This tool was refused repeatedly; the run stopped instead of retrying.";







#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum RunOutcome {
    Completed {
        reason: String,
    },
    Blocked {
        reason: String,
    },
    
    
    Cancelled {
        reason: String,
    },
    Interrupted {
        reason: String,
    },
    Failed {
        reason: String,
    },
}

impl RunOutcome {
    pub(crate) fn completed(reason: impl Into<String>) -> Self {
        Self::Completed {
            reason: reason.into(),
        }
    }

    pub(crate) fn blocked(reason: impl Into<String>) -> Self {
        Self::Blocked {
            reason: reason.into(),
        }
    }

    pub(crate) fn cancelled(reason: impl Into<String>) -> Self {
        Self::Cancelled {
            reason: reason.into(),
        }
    }

    pub(crate) fn interrupted(reason: impl Into<String>) -> Self {
        Self::Interrupted {
            reason: reason.into(),
        }
    }

    pub(crate) fn failed(reason: impl Into<String>) -> Self {
        Self::Failed {
            reason: reason.into(),
        }
    }

    
    pub(crate) fn status(&self) -> &'static str {
        match self {
            Self::Completed { .. } => "completed",
            Self::Blocked { .. } => "blocked",
            Self::Cancelled { .. } => "cancelled",
            Self::Interrupted { .. } => "interrupted",
            Self::Failed { .. } => "failed",
        }
    }

    
    
    pub(crate) fn reason(&self) -> &str {
        match self {
            Self::Completed { reason }
            | Self::Blocked { reason }
            | Self::Cancelled { reason }
            | Self::Interrupted { reason }
            | Self::Failed { reason } => reason,
        }
    }

    
    
    
    
    
    
    
    pub(crate) fn settled_normally(&self) -> bool {
        match self {
            Self::Completed { .. } => true,
            Self::Blocked { .. } | Self::Cancelled { .. } | Self::Interrupted { .. } => false,
            Self::Failed { reason } => !matches!(
                reason.as_str(),
                DRIVER_PANICKED_REASON
                    | DRIVER_FAILED_REASON
                    | RECORD_FAILED_REASON
                    | START_FAILED_REASON
            ),
        }
    }
}


pub(crate) struct RunRequest {
    pub loop_id: String,
    pub session_id: String,
    pub run_id: String,
    pub context: SessionContext,
    
    
    
    pub initial_prompt: Vec<Value>,
    
    
    
    
    
    pub policy: SharedPolicy,
    pub plan: ToolPlan,
    
    
    pub lease: Option<ExecutionLease>,
    pub cancel: Cancellation,
    
    pub answers: Arc<PendingAnswers>,
    
    
    
    pub store: Option<Arc<SessionShardRouter>>,
    
    pub history: Option<Arc<dyn HistoryService>>,
}





#[derive(Default)]
struct RunApprovals {
    tools: Mutex<HashSet<String>>,
    
    
    
    refusals: Mutex<HashMap<String, u32>>,
}


const REFUSAL_BLOCK_THRESHOLD: u32 = 3;

impl RunApprovals {
    fn grants(&self, tool_name: &str) -> bool {
        self.tools
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .contains(tool_name)
    }

    fn grant(&self, tool_name: &str) {
        self.tools
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(tool_name.to_owned());
    }

    
    fn note_refusal(&self, tool_name: &str) -> u32 {
        let mut refusals = self
            .refusals
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let count = refusals.entry(tool_name.to_owned()).or_insert(0);
        *count += 1;
        *count
    }

    
    fn note_ran(&self, tool_name: &str) {
        self.refusals
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(tool_name);
    }
}





pub(crate) type SharedPolicy = Arc<RwLock<SessionPolicy>>;


fn policy_snapshot(policy: &SharedPolicy) -> SessionPolicy {
    policy
        .read()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone()
}


struct GateContext<'a> {
    policy: &'a SharedPolicy,
    plan: &'a ToolPlan,
    answers: &'a Arc<PendingAnswers>,
    store: Option<&'a Arc<SessionShardRouter>>,
    history: Option<&'a Arc<dyn HistoryService>>,
    approvals: &'a RunApprovals,
    session_id: &'a str,
    run_id: &'a str,
    loop_id: &'a str,
}


enum PermissionOutcome {
    Allowed,
    Rejected,
    Cancelled,
}






pub(crate) async fn drive(
    loops: AgentLoopManager,
    request: RunRequest,
    router: Arc<ToolRouter>,
    tool_host: Option<Arc<ToolHostSessions>>,
    recorder: Arc<dyn RunRecorder>,
) -> RunOutcome {
    tracing::info!(
        event = "session.drive_started",
        loop_id = %request.loop_id,
        session_id = %request.session_id,
        run_id = %request.run_id,
        "Run driver started"
    );
    let loop_id = request.loop_id.clone();
    
    let _guard = LoopGuard {
        loops: loops.clone(),
        loop_id: loop_id.clone(),
        cancel: request.cancel.clone(),
    };
    let outcome = match run_events(
        &loops,
        &request,
        &router,
        tool_host.as_deref(),
        recorder.as_ref(),
    )
    .await
    {
        Ok(outcome) => outcome,
        Err(error) => {
            if request.cancel.is_cancelled() {
                tracing::info!(
                    event = "session.drive_stopped",
                    loop_id,
                    session_id = %request.session_id,
                    run_id = %request.run_id,
                    error = %error,
                    "Run driver stopped before the loop rejected its last answer"
                );
                RunOutcome::interrupted(CANCELLED_REASON)
            } else {
                if let Err(record_error) = recorder.record(RunRecord::Abandoned { error: &error }) {
                    tracing::error!(
                        event = "session.abandoned_record_refused",
                        loop_id,
                        error = %record_error,
                        "Run recorder refused the abandoned-run report"
                    );
                }
                tracing::error!(
                    event = "session.drive_abandoned",
                    loop_id,
                    session_id = %request.session_id,
                    run_id = %request.run_id,
                    error = %error,
                    "Run driver gave up; cancelling the agent loop"
                );
                RunOutcome::failed(DRIVER_FAILED_REASON)
            }
        }
    };
    tracing::info!(
        event = "session.drive_finished",
        loop_id,
        session_id = %request.session_id,
        run_id = %request.run_id,
        status = outcome.status(),
        "Run driver finished"
    );
    outcome
}








struct LoopGuard {
    loops: AgentLoopManager,
    loop_id: String,
    cancel: Cancellation,
}

impl Drop for LoopGuard {
    fn drop(&mut self) {
        
        self.cancel.cancel();
        let loops = self.loops.clone();
        let loop_id = self.loop_id.clone();
        
        let spawned = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            tokio::spawn(async move {
                if let Err(error) = loops.cancel(&loop_id).await {
                    tracing::warn!(
                        event = "session.loop_cancel_failed",
                        loop_id,
                        error_kind = crate::logging::error_kind(error.as_ref()),
                        "Could not cancel the abandoned agent loop"
                    );
                }
            });
        }));
        if spawned.is_err() {
            tracing::warn!(
                event = "session.loop_cancel_skipped",
                loop_id = %self.loop_id,
                "Runtime is shutting down; the abandoned loop cannot be cancelled"
            );
        }
    }
}

async fn run_events(
    loops: &AgentLoopManager,
    request: &RunRequest,
    router: &ToolRouter,
    tool_host: Option<&ToolHostSessions>,
    recorder: &dyn RunRecorder,
) -> Result<RunOutcome, String> {
    let RunRequest {
        loop_id,
        session_id,
        run_id,
        context,
        initial_prompt,
        policy,
        plan,
        lease,
        cancel,
        answers,
        store,
        history,
    } = request;
    
    
    
    let initial = policy_snapshot(policy);
    let tool_context = ToolContext {
        session_id: session_id.clone(),
        run_id: run_id.clone(),
        read_only: initial.is_read_only(),
        unrestricted: initial.unrestricted,
        workspace_root: initial.workspace_root,
        idle_timeout_ms: None,
        cancel: cancel.clone(),
    };
    let approvals = RunApprovals::default();
    let gate = GateContext {
        policy,
        plan,
        answers,
        store: store.as_ref(),
        history: history.as_ref(),
        approvals: &approvals,
        session_id,
        run_id,
        loop_id,
    };
    let mut subscription = loops
        .subscribe_events(loop_id, 0)
        .await
        .map_err(|error| format!("could not subscribe to the loop: {error}"))?;
    let mut first_context = true;
    let presentation = plan.routes.contains_key("presentation_select")
        .then(PresentationGateway::from_env).flatten();
    let mut presentation_selected = false;
    let mut prepare_presentation = false;
    let mut acknowledged = AckBatch::default();
    let mut stopping = false;
    
    
    
    
    let mut queue = ToolCallQueue::new(MAX_PARALLEL_TOOL_CALLS);
    type ToolCallFuture<'a> = Pin<
        Box<dyn Future<Output = (CallSharing, Value, Result<ToolCallOutcome, String>)> + Send + 'a>,
    >;
    let mut running: FuturesUnordered<ToolCallFuture<'_>> = FuturesUnordered::new();
    
    let gate_ref = &gate;
    macro_rules! start_calls {
        ($started:expr) => {
            for (sharing, call_event) in $started {
                
                
                let base = tool_context.clone();
                running.push(Box::pin(async move {
                    
                    
                    
                    let current = policy_snapshot(policy);
                    let call_context = ToolContext {
                        read_only: current.is_read_only(),
                        unrestricted: current.unrestricted,
                        workspace_root: current.workspace_root,
                        idle_timeout_ms: None,
                        ..base
                    };
                    let outcome = run_tool_call(
                        loops,
                        router,
                        gate_ref,
                        tool_host,
                        &call_context,
                        lease.as_ref(),
                        &call_event,
                        recorder,
                    )
                    .await;
                    (sharing, call_event, outcome)
                }));
            }
        };
    }
    let outcome = loop {
        
        
        
        
        if stopping && running.is_empty() {
            break RunOutcome::interrupted(CANCELLED_REASON);
        }
        
        
        let mut event_result = None;
        let mut call_result = None;
        tokio::select! {
            
            
            
            biased;
            () = cancel.cancelled(), if !stopping => stopping = true,
            Some(done) = running.next(), if !running.is_empty() => call_result = Some(done),
            next = subscription.next(), if !stopping => event_result = Some(next),
        }
        let terminal = if let Some(next) = event_result {
            let bytes = match next {
                Ok(Some(bytes)) => bytes,
                Ok(None) => {
                    
                    tracing::warn!(
                        event = "session.drive_closed",
                        loop_id,
                        "Loop event stream closed without a terminal event"
                    );
                    break RunOutcome::interrupted(RUN_INTERRUPTED_REASON);
                }
                Err(error) => return Err(format!("loop event stream failed: {error}")),
            };
            let event: Value = serde_json::from_slice(&bytes)
                .map_err(|error| format!("loop event was not JSON: {error}"))?;
            let sequence = event["sequence"].as_u64().unwrap_or_default();
            
            if !cancel.is_cancelled() {
                recorder
                    .record(RunRecord::Event { event: &event })
                    .map_err(|error| format!("run recorder refused an event: {error}"))?;
            }
            if let Some(step) = event["step"].as_u64() {
                tracing::Span::current().record("step", step);
            }
            let kind = event["type"].as_str().unwrap_or_default();
            let terminal = match kind {
                "context-request" => {
                    let context_id = event["contextId"].as_str().unwrap_or_default();
                    if first_context
                        && let Some(content) = &context.runtime_reminder
                    {
                        recorder
                            .record(RunRecord::RuntimeReminder { content })
                            .map_err(|error| {
                                format!("run recorder refused the runtime reminder: {error}")
                            })?;
                        recorder.flush().await.map_err(|error| {
                            format!("run recorder could not persist the runtime reminder: {error}")
                        })?;
                    }
                    let prompt = context::step_prompt(first_context, &initial_prompt);
                    let mut step = context::build_step_context(
                        loop_id,
                        context_id,
                        &context.system_prompt,
                        plan.model_tools.clone(),
                        prompt,
                        lease.clone(),
                    );
                    if first_context {
                        step.before_model_tools = context.before_model_tools.clone();
                    }
                    if let Some(gateway) = presentation.as_ref().filter(|_| presentation_selected) {
                        step.completion_check = true;
                        if std::mem::take(&mut prepare_presentation) {
                            let calls = gateway.prepare(session_id, run_id).await?;
                            step.before_model_tools.extend(calls);
                        }
                    }
                    first_context = false;
                    loops
                        .set_context(step)
                        .await
                        .map_err(|error| format!("loop rejected the step context: {error}"))?;
                    None
                }
                "completion-request" => {
                    let context_id = event["contextId"].as_str().unwrap_or_default();
                    let summary = event["summary"].as_str().unwrap_or_default();
                    let mut step = context::build_completion_context(
                        loop_id,
                        context_id,
                        summary,
                        lease.clone(),
                    );
                    if let Some(gateway) = presentation.as_ref().filter(|_| presentation_selected) {
                        let review = gateway.review(session_id, run_id, summary).await?;
                        if let Some(metadata) = review.presentation {
                            let event = json!({"type":"presentation-reviewed","presentation":metadata});
                            recorder.record(RunRecord::Event { event: &event })
                                .map_err(|error| format!("run recorder refused the presentation decision: {error}"))?;
                        }
                        step.completion = Some(review.completion);
                    }
                    loops
                        .set_context(step)
                        .await
                        .map_err(|error| format!("loop rejected the completion review: {error}"))?;
                    None
                }
                "tool-call" => {
                    let name = event["toolName"].as_str().unwrap_or_default();
                    if name == "presentation_select" && presentation.is_some() {
                        presentation_selected = true;
                        prepare_presentation = true;
                    }
                    let sharing = call_sharing(name);
                    start_calls!(queue.push(sharing, event.clone()));
                    None
                }
                other => terminal_event(other, &event),
            };
            acknowledged.add(sequence, bytes.len());
            if acknowledged.ready() {
                acknowledged.flush(loops, loop_id, lease.as_ref()).await?;
            }
            terminal
        } else if let Some((sharing, event, result)) = call_result {
            let tool_call_id = event["toolCallId"].as_str().unwrap_or_default();
            let terminal = match result {
                Err(error) => return Err(error),
                
                Ok(ToolCallOutcome::Refused(reason)) => {
                    tracing::info!(
                        event = "session.tool_refusal_delivered",
                        loop_id,
                        tool_name = event["toolName"].as_str().unwrap_or_default(),
                        tool_call_id,
                        reason,
                        "Tool call refused; returning the refusal as an error result"
                    );
                    deliver_tool_result(
                        loops,
                        loop_id,
                        lease.as_ref(),
                        tool_call_id,
                        ToolOutput::new(json!({"error": reason}), true),
                        recorder,
                    )
                    .await?;
                    None
                }
                Ok(outcome) => {
                    let tool_name = event["toolName"].as_str().unwrap_or_default();
                    match &outcome {
                        ToolCallOutcome::Cancelled => tracing::info!(
                            event = "session.tool_cancelled",
                            loop_id,
                            tool_name,
                            tool_call_id,
                            "Tool call cancelled by session stop"
                        ),
                        ToolCallOutcome::Blocked(reason) => tracing::info!(
                            event = "session.tool_blocked",
                            loop_id,
                            tool_name,
                            tool_call_id,
                            reason,
                            "Tool call blocked by the user"
                        ),
                        ToolCallOutcome::Delivered | ToolCallOutcome::Refused(_) => {}
                    }
                    tool_call_terminal(outcome)
                }
            };
            
            
            
            if terminal.is_none() {
                start_calls!(queue.finished(sharing));
            }
            terminal
        } else if stopping {
            
            
            None
        } else {
            unreachable!("the select returned neither a loop event nor a finished call");
        };
        if let Some(outcome) = terminal {
            break outcome;
        }
    };
    
    if let Err(error) = acknowledged.flush(loops, loop_id, lease.as_ref()).await {
        tracing::warn!(
            event = "session.ack_failed",
            loop_id,
            error = %error,
            "Could not acknowledge the final loop events"
        );
    }
    Ok(outcome)
}







fn tool_call_terminal(outcome: ToolCallOutcome) -> Option<RunOutcome> {
    match outcome {
        ToolCallOutcome::Delivered | ToolCallOutcome::Refused(_) => None,
        
        ToolCallOutcome::Cancelled => Some(RunOutcome::interrupted(CANCELLED_REASON)),
        
        ToolCallOutcome::Blocked(reason) => Some(RunOutcome::blocked(reason)),
    }
}







fn terminal_event(kind: &str, event: &Value) -> Option<RunOutcome> {
    match kind {
        "done" => {
            let disposition = &event["disposition"];
            let reason = disposition["reason"]
                .as_str()
                .filter(|reason| !reason.is_empty());
            let outcome = match disposition["status"].as_str() {
                Some("blocked") => RunOutcome::blocked(reason.unwrap_or("blocked")),
                Some("failed") => RunOutcome::failed(reason.unwrap_or(RUN_FAILED_REASON)),
                Some("interrupted") => {
                    RunOutcome::interrupted(reason.unwrap_or(RUN_INTERRUPTED_REASON))
                }
                Some("cancelled") => RunOutcome::cancelled(reason.unwrap_or(CANCELLED_REASON)),
                _ => RunOutcome::completed(reason.unwrap_or(COMPLETED_REASON)),
            };
            tracing::info!(
                event = "session.loop_terminal",
                outcome = outcome.status(),
                "Loop reached a terminal state"
            );
            Some(outcome)
        }
        "cancelled" => {
            tracing::info!(
                event = "session.loop_terminal",
                outcome = kind,
                "Loop reached a terminal state"
            );
            Some(RunOutcome::interrupted(CANCELLED_REASON))
        }
        "error" => {
            let reason = error_reason(event);
            tracing::warn!(
                event = "session.loop_terminal",
                outcome = kind,
                error = %reason,
                "Loop ended with an error"
            );
            
            if reason.contains(RUN_INTERRUPTED_REASON) {
                Some(RunOutcome::interrupted(reason))
            } else {
                Some(RunOutcome::failed(reason))
            }
        }
        _ => None,
    }
}


fn error_reason(event: &Value) -> String {
    let text = event["error"].as_str().unwrap_or_default().trim();
    if text.is_empty() {
        return RUN_FAILED_REASON.to_owned();
    }
    text.chars().take(MAX_TERMINAL_REASON_CHARS).collect()
}


#[derive(Debug)]
enum ToolCallOutcome {
    
    Delivered,
    
    Cancelled,
    
    
    
    Refused(String),
    
    
    Blocked(String),
}


fn is_human_ask(tool_name: &str) -> bool {
    tool_name == HUMAN_ASK_TOOL || tool_name == HUMAN_ASK_MODEL_TOOL
}


#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum GateDecision {
    
    Run,
    
    Ask,
    
    Refused(&'static str),
    
    Blocked(&'static str),
}








fn gate_decision(
    gate: &GateContext<'_>,
    tool_context: &ToolContext,
    tool_name: &str,
) -> GateDecision {
    
    
    
    let policy = policy_snapshot(gate.policy);
    if tool_context.read_only && !gate.plan.is_read_only_safe(tool_name) {
        return GateDecision::Run;
    }
    
    
    
    
    let mutability = gate
        .plan
        .classes
        .get(tool_name)
        .map(|class| class.mutability.as_str());
    match permissions::approval_decision(&policy, tool_name, mutability) {
        permissions::ApprovalDecision::Run => GateDecision::Run,
        permissions::ApprovalDecision::Ask if gate.approvals.grants(tool_name) => GateDecision::Run,
        permissions::ApprovalDecision::Ask => GateDecision::Ask,
        permissions::ApprovalDecision::Refused(reason) => GateDecision::Refused(reason),
        permissions::ApprovalDecision::Blocked(reason) => GateDecision::Blocked(reason),
    }
}





#[allow(clippy::too_many_arguments)]
async fn run_tool_call(
    loops: &AgentLoopManager,
    router: &ToolRouter,
    gate: &GateContext<'_>,
    tool_host: Option<&ToolHostSessions>,
    tool_context: &ToolContext,
    lease: Option<&ExecutionLease>,
    event: &Value,
    recorder: &dyn RunRecorder,
) -> Result<ToolCallOutcome, String> {
    let tool_call_id = event["toolCallId"].as_str().unwrap_or_default();
    let requested_name = event["toolName"].as_str().unwrap_or_default();
    // Resolve read aliases only when the canonical tool is declared for this run.
    let tool_name = if matches!(requested_name, "read" | "read_file" | "view" | "view_file")
        && !gate.plan.routes.contains_key(requested_name)
        && gate.plan.routes.contains_key("file_read")
    {
        "file_read"
    } else {
        requested_name
    };
    let span = tracing::info_span!(
        "session_tool",
        tool_name = %tool_name,
        tool_call_id = %tool_call_id,
        route = %route_label(gate.plan, tool_name),
    );
    async {
        if tool_call_id.is_empty() || tool_name.is_empty() {
            
            return Err(format!(
                "tool call without an identity (toolCallId={tool_call_id:?}, toolName={tool_name:?})"
            ));
        }
        let cancel = tool_context.cancel.clone();
        if cancel.is_cancelled() {
            return Ok(ToolCallOutcome::Cancelled);
        }
        let decision = gate_decision(gate, tool_context, tool_name);
        
        
        
        
        
        
        let parks = matches!(decision, GateDecision::Ask)
            || (is_human_ask(tool_name)
                && !matches!(
                    decision,
                    GateDecision::Refused(_) | GateDecision::Blocked(_)
                ));
        if parks {
            flush_parked_call(recorder).await?;
        }
        
        if is_human_ask(tool_name) {
            return match decision {
                GateDecision::Refused(reason) => Ok(ToolCallOutcome::Refused(reason.to_owned())),
                GateDecision::Blocked(reason) => {
                    Ok(ToolCallOutcome::Blocked(reason.to_owned()))
                }
                GateDecision::Run | GateDecision::Ask => {
                    request_interaction(loops, gate, tool_context, lease, event, recorder).await
                }
            };
        }
        match decision {
            GateDecision::Run => {}
            GateDecision::Ask => {
                match request_permission(gate, tool_context, event).await? {
                    PermissionOutcome::Allowed => {}
                    PermissionOutcome::Rejected => {
                        return Ok(ToolCallOutcome::Blocked(
                            PERMISSION_DENIED_REASON.to_owned(),
                        ));
                    }
                    PermissionOutcome::Cancelled => return Ok(ToolCallOutcome::Cancelled),
                }
            }
            
            
            
            
            
            GateDecision::Refused(reason) => {
                let refusals = gate.approvals.note_refusal(tool_name);
                tracing::info!(
                    event = "session.tool_refused",
                    loop_id = gate.loop_id,
                    tool_name,
                    tool_call_id,
                    reason,
                    refusals,
                    "Tool call refused before dispatch"
                );
                if refusals >= REFUSAL_BLOCK_THRESHOLD {
                    return block_gated_call(gate, event, REFUSAL_LOOP_REASON).await;
                }
                return Ok(ToolCallOutcome::Refused(reason.to_owned()));
            }
            
            
            GateDecision::Blocked(reason) => {
                return block_gated_call(gate, event, reason).await;
            }
        }
        gate.approvals.note_ran(tool_name);
        let mut progress = ProgressForwarder {
            loops,
            loop_id: gate.loop_id,
            tool_call_id,
            step: event["step"].as_u64(),
            lease,
            cancel: &cancel,
            last_forwarded: None,
        };
        let call = execute_tool(
            router,
            gate.plan,
            tool_host,
            tool_name,
            event["input"].clone(),
            tool_context.clone(),
            &mut progress,
        );
        tokio::pin!(call);
        let outcome = tokio::select! {
            biased;
            () = cancel.cancelled() => {
                
                let _ = tokio::time::timeout(TOOL_CANCEL_GRACE, &mut call).await;
                return Ok(ToolCallOutcome::Cancelled);
            }
            outcome = &mut call => outcome,
        };
        let output = match outcome {
            Ok(output) => output,
            Err(error) => {
                tracing::warn!(
                    event = "session.tool_failed",
                    loop_id = gate.loop_id,
                    tool_name,
                    tool_call_id,
                    code = %error.code,
                    "Tool call failed"
                );
                ToolOutput::new(json!({"error": error.message, "code": error.code}), true)
            }
        };
        
        if tool_context.cancel.is_cancelled() {
            return Ok(ToolCallOutcome::Cancelled);
        }
        deliver_tool_result(
            loops,
            gate.loop_id,
            lease,
            tool_call_id,
            output,
            recorder,
        )
        .await?;
        Ok(ToolCallOutcome::Delivered)
    }
    .instrument(span)
    .await
}









async fn flush_parked_call(recorder: &dyn RunRecorder) -> Result<(), String> {
    recorder
        .flush()
        .await
        .map_err(|error| format!("run recorder could not persist a parked tool call: {error}"))
}





fn permission_entity(gate: &GateContext<'_>, event: &Value, id: &str, now: &str) -> Value {
    let tool_call_id = event["toolCallId"].as_str().unwrap_or_default();
    let tool_name = event["toolName"].as_str().unwrap_or_default();
    let class = gate.plan.classes.get(tool_name);
    let category = class
        .map(|class| class.category.clone())
        .unwrap_or_else(|| "context".to_owned());
    let mutability = class
        .map(|class| class.mutability.clone())
        .unwrap_or_else(|| "write".to_owned());
    permissions::permission_request_entity(
        &PermissionRequest {
            id,
            session_id: gate.session_id,
            run_id: gate.run_id,
            tool_call_id,
            tool_name,
            step: event["step"].as_u64(),
            category: &category,
            mutability: &mutability,
            input: &event["input"],
        },
        now,
    )
}












async fn append_denial_entities(gate: &GateContext<'_>, request_id: String, objects: Vec<Value>) {
    if objects.is_empty() {
        return;
    }
    let Some(history) = gate.history else {
        return;
    };
    let body = match serde_json::to_vec(&json!({"objects": objects})) {
        Ok(body) => body,
        Err(error) => {
            tracing::warn!(
                event = "session.denial_encode_failed",
                session_id = gate.session_id,
                error = %error,
                "Could not encode a blocked call's record"
            );
            return;
        }
    };
    if let Err(error) = history
        .command_async(
            gate.session_id.to_owned(),
            request_id,
            "append_entities".to_owned(),
            body,
        )
        .await
    {
        tracing::warn!(
            event = "session.denial_history_failed",
            session_id = gate.session_id,
            error = %error,
            "Could not publish a blocked call's record"
        );
    }
}


async fn block_gated_call(
    gate: &GateContext<'_>,
    event: &Value,
    reason: &'static str,
) -> Result<ToolCallOutcome, String> {
    let id = format!("pd_{}", uuid::Uuid::new_v4().simple());
    let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let mut entity = permission_entity(gate, event, &id, &now);
    
    
    entity["action"] = json!("deny");
    entity["userReply"] = json!("reject");
    entity["resolvedAt"] = json!(now);
    let reason_text = match entity["reason"].as_str().unwrap_or_default() {
        "" => reason.to_owned(),
        existing => format!("{existing} {reason}"),
    };
    entity["reason"] = json!(reason_text);
    append_denial_entities(
        gate,
        format!("permission-block:{id}"),
        vec![json!({"kind": "runtime.permission", "value": entity})],
    )
    .await;
    tracing::info!(
        event = "session.tool_blocked",
        loop_id = gate.loop_id,
        tool_name = event["toolName"].as_str().unwrap_or_default(),
        tool_call_id = event["toolCallId"].as_str().unwrap_or_default(),
        permission_id = %id,
        reason,
        "Tool call blocked; the denial was recorded as a denied approval"
    );
    Ok(ToolCallOutcome::Blocked(reason.to_owned()))
}







async fn request_permission(
    gate: &GateContext<'_>,
    tool_context: &ToolContext,
    event: &Value,
) -> Result<PermissionOutcome, String> {
    let store = gate
        .store
        .ok_or_else(|| "approval requires the runtime store; this run is transient".to_owned())?;
    let tool_call_id = event["toolCallId"].as_str().unwrap_or_default();
    let tool_name = event["toolName"].as_str().unwrap_or_default();
    let step = event["step"].as_u64();
    let id = format!("pd_{}", uuid::Uuid::new_v4().simple());
    let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let entity = permission_entity(gate, event, &id, &now);
    let meta = PendingMeta {
        answer_id: id.clone(),
        session_id: gate.session_id.to_owned(),
        run_id: gate.run_id.to_owned(),
        loop_id: gate.loop_id.to_owned(),
        step,
        tool_call_id: tool_call_id.to_owned(),
        tool_name: tool_name.to_owned(),
    };
    let (_guard, receiver) = gate.answers.park(AnswerKind::Permission, meta, 0);
    let receipt = persist_gate_control(
        store,
        gate.session_id,
        format!("permission-request:{id}"),
        "permission_request",
        &entity,
    )
    .await?;
    append_gate_history(
        gate.history,
        gate.session_id,
        format!("permission-history:{id}"),
        &receipt,
    )
    .await;
    let answer = tokio::select! {
        biased;
        () = tool_context.cancel.cancelled() => {
            expire_gate_control(
                gate,
                "permission_expire",
                &json!({"id": id}),
                format!("permission-expire:{id}"),
            )
            .await;
            return Ok(PermissionOutcome::Cancelled);
        }
        answer = receiver => match answer {
            Ok(AnswerPayload::Permission(answer)) => answer,
            
            _ => return Ok(PermissionOutcome::Cancelled),
        },
    };
    if answer.reply == PermissionReply::Always {
        gate.approvals.grant(tool_name);
    }
    if let Some(message) = answer
        .message
        .as_deref()
        .filter(|message| !message.is_empty())
    {
        tracing::info!(
            event = "session.permission_answered",
            permission_id = %id,
            reply = answer.reply.as_str(),
            message,
            "User answered a permission request"
        );
    }
    match answer.reply {
        PermissionReply::Reject => Ok(PermissionOutcome::Rejected),
        PermissionReply::Once | PermissionReply::Always => Ok(PermissionOutcome::Allowed),
    }
}








async fn block_gated_interaction(
    gate: &GateContext<'_>,
    event: &Value,
    reason: &'static str,
) -> Result<ToolCallOutcome, String> {
    let tool_call_id = event["toolCallId"].as_str().unwrap_or_default();
    let id = format!("hitl_{}", uuid::Uuid::new_v4().simple());
    let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let request = json!({
        "title": reason,
        "questions": [],
        "blocked": true,
    });
    let mut entity = permissions::interaction_request_entity(
        &id,
        gate.session_id,
        gate.run_id,
        tool_call_id,
        &request,
        1,
        &now,
    );
    entity["status"] = json!("cancelled");
    entity["resolvedAt"] = json!(now);
    entity["consumedAt"] = json!(now);
    append_denial_entities(
        gate,
        format!("interaction-block:{id}"),
        vec![json!({"kind": "runtime.interaction", "value": entity})],
    )
    .await;
    tracing::info!(
        event = "session.form_blocked",
        loop_id = gate.loop_id,
        tool_name = event["toolName"].as_str().unwrap_or_default(),
        tool_call_id,
        interaction_id = %id,
        reason,
        "Form blocked; the question was recorded as a cancelled interaction"
    );
    Ok(ToolCallOutcome::Blocked(reason.to_owned()))
}











async fn request_interaction(
    loops: &AgentLoopManager,
    gate: &GateContext<'_>,
    tool_context: &ToolContext,
    lease: Option<&ExecutionLease>,
    event: &Value,
    recorder: &dyn RunRecorder,
) -> Result<ToolCallOutcome, String> {
    let answerable = gate
        .policy
        .read()
        .map(|policy| policy.answerable)
        .unwrap_or(true);
    if !answerable || gate.store.is_none() {
        return block_gated_interaction(gate, event, UNACCOUNTABLE_INTERACTION_REASON).await;
    }
    let store = gate
        .store
        .ok_or_else(|| "human.ask requires the runtime store; this run is transient".to_owned())?;
    let tool_call_id = event["toolCallId"].as_str().unwrap_or_default();
    let id = format!("hitl_{}", uuid::Uuid::new_v4().simple());
    let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let request = event.get("input").cloned().unwrap_or(Value::Null);
    let entity = permissions::interaction_request_entity(
        &id,
        gate.session_id,
        gate.run_id,
        tool_call_id,
        &request,
        1,
        &now,
    );
    let meta = PendingMeta {
        answer_id: id.clone(),
        session_id: gate.session_id.to_owned(),
        run_id: gate.run_id.to_owned(),
        loop_id: gate.loop_id.to_owned(),
        step: event["step"].as_u64(),
        tool_call_id: tool_call_id.to_owned(),
        tool_name: HUMAN_ASK_TOOL.to_owned(),
    };
    let (_guard, receiver) = gate.answers.park(AnswerKind::Interaction, meta, 1);
    let receipt = persist_gate_control(
        store,
        gate.session_id,
        format!("interaction-request:{id}"),
        "interaction_request",
        &entity,
    )
    .await?;
    append_gate_history(
        gate.history,
        gate.session_id,
        format!("interaction-history:{id}"),
        &receipt,
    )
    .await;
    let reply = tokio::select! {
        biased;
        () = tool_context.cancel.cancelled() => {
            expire_gate_control(
                gate,
                "interaction_cancel",
                &json!({"id": id}),
                format!("interaction-expire:{id}"),
            )
            .await;
            return Ok(ToolCallOutcome::Cancelled);
        }
        answer = receiver => match answer {
            Ok(AnswerPayload::Interaction(reply)) => reply,
            _ => return Ok(ToolCallOutcome::Cancelled),
        },
    };
    if reply["action"].as_str() == Some("cancel") {
        return Ok(ToolCallOutcome::Blocked(
            INTERACTION_CANCELLED_REASON.to_owned(),
        ));
    }
    if tool_context.cancel.is_cancelled() {
        return Ok(ToolCallOutcome::Cancelled);
    }
    deliver_tool_result(
        loops,
        gate.loop_id,
        lease,
        tool_call_id,
        ToolOutput::new(reply, false),
        recorder,
    )
    .await?;
    Ok(ToolCallOutcome::Delivered)
}







async fn deliver_tool_result(
    loops: &AgentLoopManager,
    loop_id: &str,
    lease: Option<&ExecutionLease>,
    tool_call_id: &str,
    output: ToolOutput,
    recorder: &dyn RunRecorder,
) -> Result<(), String> {
    recorder
        .record(RunRecord::ToolResult {
            tool_call_id,
            is_error: output.is_error,
            result: &output.result,
        })
        .map_err(|error| format!("run recorder refused a tool result: {error}"))?;
    recorder
        .flush()
        .await
        .map_err(|error| format!("run recorder could not persist a tool result: {error}"))?;
    let request = ToolResultRequest {
        loop_id: loop_id.to_owned(),
        tool_call_id: tool_call_id.to_owned(),
        result: output.result,
        is_error: output.is_error,
        delivery_effect: output.delivery_effect,
        execution_context: lease.cloned(),
    };
    loops
        .send_tool_result(request)
        .await
        .map_err(|error| format!("loop rejected a tool result: {error}"))
}






async fn persist_gate_control(
    store: &SessionShardRouter,
    session_id: &str,
    request_id: String,
    operation: &str,
    payload: &Value,
) -> Result<ControlCommandReceipt, String> {
    let bytes =
        serde_json::to_vec(payload).map_err(|error| format!("{operation} payload: {error}"))?;
    for _ in 0..3 {
        let snapshot = store
            .snapshot(session_id.to_owned())
            .await
            .map_err(|error| format!("{operation}: {error}"))?;
        match store
            .control_command(
                session_id.to_owned(),
                request_id.clone(),
                snapshot.epoch,
                snapshot.revision,
                operation.to_owned(),
                bytes.clone(),
            )
            .await
        {
            Ok(receipt) => return Ok(receipt),
            Err(RuntimeError::RevisionConflict { .. }) => continue,
            Err(error) => return Err(format!("{operation}: {error}")),
        }
    }
    Err(format!(
        "{operation}: session revision kept moving while the call was parked"
    ))
}


async fn expire_gate_control(
    gate: &GateContext<'_>,
    operation: &str,
    payload: &Value,
    request_id: String,
) {
    let Some(store) = gate.store else {
        return;
    };
    match persist_gate_control(store, gate.session_id, request_id, operation, payload).await {
        Ok(receipt) => {
            append_gate_history(
                gate.history,
                gate.session_id,
                format!("{operation}-history"),
                &receipt,
            )
            .await;
        }
        Err(error) => tracing::warn!(
            event = "session.gate_expire_failed",
            session_id = gate.session_id,
            operation,
            error = %error,
            "Could not retire a parked call"
        ),
    }
}






async fn append_gate_history(
    history: Option<&Arc<dyn HistoryService>>,
    session_id: &str,
    request_id: String,
    receipt: &ControlCommandReceipt,
) {
    let Some(history) = history else {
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
                event = "session.gate_history_encode_failed",
                session_id,
                error = %error,
                "Could not encode a parked call's history entity"
            );
            return;
        }
    };
    if let Err(error) = history
        .command_async(
            session_id.to_owned(),
            request_id,
            "append_entities".to_owned(),
            body,
        )
        .await
    {
        tracing::warn!(
            event = "session.gate_history_failed",
            session_id,
            error = %error,
            "Could not publish a parked call's history entity"
        );
    }
}







struct ProgressForwarder<'a> {
    loops: &'a AgentLoopManager,
    loop_id: &'a str,
    tool_call_id: &'a str,
    step: Option<u64>,
    lease: Option<&'a ExecutionLease>,
    cancel: &'a Cancellation,
    last_forwarded: Option<Instant>,
}

impl ProgressForwarder<'_> {
    async fn forward(&mut self, progress: ToolProgress) {
        if self.cancel.is_cancelled() {
            return;
        }
        let now = Instant::now();
        if let Some(last) = self.last_forwarded
            && now.duration_since(last) < PROGRESS_MIN_INTERVAL
        {
            return;
        }
        self.last_forwarded = Some(now);
        let mut payload = serde_json::Map::new();
        if let Some(message) = progress.message {
            payload.insert("message".into(), Value::String(message));
        }
        if let Some(data) = progress.data {
            payload.insert("data".into(), data);
        }
        let request = ToolProgressRequest {
            loop_id: self.loop_id.to_owned(),
            tool_call_id: self.tool_call_id.to_owned(),
            step: self.step,
            progress: Value::Object(payload),
            execution_context: self.lease.cloned(),
        };
        match tokio::time::timeout(
            PROGRESS_PUBLISH_TIMEOUT,
            self.loops.send_tool_progress(request),
        )
        .await
        {
            Ok(Ok(())) => {}
            Ok(Err(error)) => tracing::debug!(
                event = "session.tool_progress_dropped",
                loop_id = self.loop_id,
                tool_call_id = self.tool_call_id,
                reason = %error,
                "Tool progress could not reach the loop"
            ),
            Err(_) => tracing::debug!(
                event = "session.tool_progress_stalled",
                loop_id = self.loop_id,
                tool_call_id = self.tool_call_id,
                "Tool progress publish timed out"
            ),
        }
    }
}



fn legacy_mcp_tool_declaration() -> bool {
    matches!(
        std::env::var("SYNAX_LEGACY_MCP_TOOL_DECLARATION"),
        Ok(value) if value == "1"
    )
}


fn is_mcp_server_tool_name(name: &str) -> bool {
    match name {
        "mcp.list" | "mcp.inspect" | "mcp.enable" | "mcp.disable" | "mcp.invoke" => {
            return false;
        }
        _ => {}
    }
    name.starts_with("mcp.")
        && name.split('.').filter(|part| !part.is_empty()).count() >= 3
}


fn route_label(plan: &ToolPlan, tool_name: &str) -> &'static str {
    match plan.routes.get(tool_name) {
        Some(ToolRoute::Native) => "native",
        Some(ToolRoute::Rpc) => "rpc",
        None => "denied",
    }
}











async fn execute_tool(
    router: &ToolRouter,
    plan: &ToolPlan,
    tool_host: Option<&ToolHostSessions>,
    tool_name: &str,
    input: Value,
    mut tool_context: ToolContext,
    progress: &mut ProgressForwarder<'_>,
) -> Result<ToolOutput, ToolError> {
    if tool_context.read_only && !plan.is_read_only_safe(tool_name) {
        return Err(ToolError::new(
            "READ_ONLY_SESSION",
            format!("a read-only session cannot run {tool_name}"),
        ));
    }
    
    
    tool_context.idle_timeout_ms = plan.idle_timeout_ms(tool_name);
    
    
    let input = omit_action_title(input);
    match plan.routes.get(tool_name) {
        Some(ToolRoute::Native) => router.execute_native(tool_name, input, tool_context).await,
        Some(ToolRoute::Rpc) => {
            run_rpc_tool(
                router,
                tool_host,
                tool_name,
                plan.rpc_tool_names(),
                input,
                tool_context,
                progress,
            )
            .await
        }
        None => {
            
            
            
            if !legacy_mcp_tool_declaration() && is_mcp_server_tool_name(tool_name) {
                return Err(ToolError::new(
                    "TOOL_NOT_FOUND",
                    format!(
                        "{tool_name} is not a declared tool; call mcp.invoke with this toolId"
                    ),
                ));
            }
            
            
            
            
            
            let Some(host) = tool_host else {
                return Err(ToolError::new(
                    "TOOL_NOT_FOUND",
                    format!("no tool is named {tool_name} in this session"),
                ));
            };
            
            
            host.admit_extra(&tool_context.session_id, tool_name).await;
            match run_rpc_tool(
                router,
                tool_host,
                tool_name,
                plan.rpc_tool_names(),
                input,
                tool_context,
                progress,
            )
            .await
            {
                Ok(output) => Ok(output),
                
                
                
                
                
                Err(error) if error.code == "SESSION_BUSY" && legacy_mcp_tool_declaration() => {
                    Err(ToolError::new(
                        "TOOL_NOT_DISCLOSED",
                        format!(
                            "{tool_name} is not loaded in this run yet; load it with agent.discover and call it on the next turn"
                        ),
                    ))
                }
                Err(error) => Err(error),
            }
        }
    }
}






async fn run_rpc_tool(
    router: &ToolRouter,
    tool_host: Option<&ToolHostSessions>,
    tool_name: &str,
    names: Vec<String>,
    input: Value,
    tool_context: ToolContext,
    progress: &mut ProgressForwarder<'_>,
) -> Result<ToolOutput, ToolError> {
    let scope = if let Some(tool_host) = tool_host {
        let ensured = tool_host
            .ensure(
                &tool_context.session_id,
                &tool_context.workspace_root,
                tool_context.read_only,
                tool_context.unrestricted,
                names,
            )
            .await?;
        if !ensured.exposes(tool_name) {
            return Err(ToolError::new(
                "TOOL_NOT_FOUND",
                format!("no tool is named {tool_name} in this session"),
            ));
        }
        Some((tool_host, ensured.generation()))
    } else {
        None
    };
    let mut events = router.start_rpc(tool_name, input, &tool_context)?;
    let outcome = loop {
        match events.next().await {
            Some(RpcToolEvent::Progress(update)) => progress.forward(update).await,
            Some(RpcToolEvent::Finished(result)) => break result,
            None => {
                break Err(ToolError::new(
                    "TOOL_HOST_FAILED",
                    format!("tool host ended the stream for {tool_name} without a result"),
                ));
            }
        }
    };
    
    if let Err(error) = &outcome
        && let Some((tool_host, generation)) = scope
        && ToolHostScope::error_invalidates_scope(&error.code)
    {
        tool_host
            .invalidate_if_unchanged(&tool_context.session_id, generation)
            .await;
    }
    outcome
}


#[derive(Default)]
struct AckBatch {
    through: u64,
    events: usize,
    bytes: usize,
}

impl AckBatch {
    fn add(&mut self, sequence: u64, bytes: usize) {
        self.through = sequence;
        self.events += 1;
        self.bytes += bytes;
    }

    fn ready(&self) -> bool {
        self.events >= ACK_EVENT_LIMIT || self.bytes >= ACK_BYTE_LIMIT
    }

    async fn flush(
        &mut self,
        loops: &AgentLoopManager,
        loop_id: &str,
        lease: Option<&ExecutionLease>,
    ) -> Result<(), String> {
        if self.events == 0 {
            return Ok(());
        }
        let through = self.through;
        *self = Self::default();
        
        loops
            .acknowledge_events(loop_id, through, lease)
            .await
            .map_err(|error| format!("could not acknowledge loop events: {error}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::contracts::{
        Access, ApprovalAction, ApprovalMode, ApprovalRule, PermissionReply, SessionPolicyUpdate,
        ToolDescriptor,
    };
    use crate::session::permissions::{AnswerResolution, PermissionAnswer, permission_fingerprint};
    use crate::session::recorder::NullRecorder;
    use crate::session::tools::{
        BoxRpcFuture, NativeTool, RpcEnsureOutcome, RpcSessionScope, RpcToolCall, RpcToolClient,
        RpcToolStream, UnavailableRpcToolClient, native,
    };
    use crate::storage::history_service::{HistoryFuture, HistoryService};
    use crate::storage::jsonl::history::HistoryError;
    use crate::storage::jsonl::hot::HotOps;
    use crate::storage::jsonl::store::JsonlStore;
    use std::collections::HashMap;
    use std::sync::Mutex;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    #[test]
    fn mcp_server_tool_names_exclude_control_tools() {
        assert!(is_mcp_server_tool_name("mcp.serena.find_symbol"));
        assert!(is_mcp_server_tool_name("mcp.fixture.grouped.read_1"));
        assert!(!is_mcp_server_tool_name("mcp.invoke"));
        assert!(!is_mcp_server_tool_name("mcp.list"));
        assert!(!is_mcp_server_tool_name("mcp.enable"));
        assert!(!is_mcp_server_tool_name("file.read"));
        assert!(!is_mcp_server_tool_name("mcp.onlytwo"));
    }

    fn policy(read_only: bool) -> SessionPolicy {
        SessionPolicy {
            workspace_root: std::env::temp_dir(),
            access: if read_only {
                Access::ReadOnly
            } else {
                Access::WorkspaceWrite
            },
            approval: ApprovalMode::Never,
            ..SessionPolicy::default()
        }
    }

    fn context() -> ToolContext {
        ToolContext {
            session_id: "s_1".into(),
            run_id: "r_1".into(),
            workspace_root: std::env::temp_dir(),
            read_only: false,
            unrestricted: false,
            idle_timeout_ms: None,
            cancel: Cancellation::new(),
        }
    }

    fn router() -> ToolRouter {
        ToolRouter::with_rpc_names(
            native::tools(),
            Arc::new(UnavailableRpcToolClient),
            Vec::new(),
        )
    }

    
    
    fn progress_forwarder<'a>(
        loops: &'a AgentLoopManager,
        cancel: &'a Cancellation,
    ) -> ProgressForwarder<'a> {
        ProgressForwarder {
            loops,
            loop_id: "aloop_missing",
            tool_call_id: "call_1",
            step: None,
            lease: None,
            cancel,
            last_forwarded: None,
        }
    }

    fn plan(routes: &[(&str, ToolRoute)]) -> ToolPlan {
        ToolPlan {
            model_tools: Vec::new(),
            routes: routes
                .iter()
                .map(|(name, route)| ((*name).to_owned(), *route))
                .collect::<HashMap<_, _>>(),
            classes: HashMap::new(),
            idle_timeouts: HashMap::new(),
        }
    }

    
    fn classified_plan(routes: &[(&str, ToolRoute, &str)]) -> ToolPlan {
        let mut plan = plan(&[]);
        for (name, route, mutability) in routes {
            plan.routes.insert((*name).to_owned(), *route);
            plan.classes.insert(
                (*name).to_owned(),
                crate::session::record::ToolClass {
                    category: "context".into(),
                    mutability: (*mutability).to_owned(),
                },
            );
        }
        plan
    }

    
    
    
    
    
    fn shared(policy: SessionPolicy) -> SharedPolicy {
        Arc::new(RwLock::new(policy))
    }

    struct TestGate {
        policy: SharedPolicy,
        answers: Arc<PendingAnswers>,
        approvals: RunApprovals,
        store: Option<Arc<SessionShardRouter>>,
        history: Option<Arc<dyn HistoryService>>,
    }

    impl TestGate {
        fn new(policy: SessionPolicy) -> Self {
            Self {
                policy: shared(policy),
                answers: Arc::new(PendingAnswers::new()),
                approvals: RunApprovals::default(),
                store: None,
                history: None,
            }
        }

        fn parking(
            policy: SessionPolicy,
            answers: Arc<PendingAnswers>,
            store: Arc<SessionShardRouter>,
            history: Arc<dyn HistoryService>,
        ) -> Self {
            Self {
                policy: shared(policy),
                answers,
                approvals: RunApprovals::default(),
                store: Some(store),
                history: Some(history),
            }
        }

        fn context<'a>(&'a self, plan: &'a ToolPlan) -> GateContext<'a> {
            GateContext {
                policy: &self.policy,
                plan,
                answers: &self.answers,
                store: self.store.as_ref(),
                history: self.history.as_ref(),
                approvals: &self.approvals,
                session_id: "s_1",
                run_id: "r_1",
                loop_id: "aloop_1",
            }
        }
    }

    
    
    fn pending_router(name: &str) -> ToolRouter {
        ToolRouter::new(
            vec![NativeTool::new(
                name,
                "never finishes",
                json!({"type": "object"}),
                Arc::new(|_input: Value, _ctx: ToolContext| {
                    Box::pin(std::future::pending::<Result<ToolOutput, ToolError>>())
                }),
            )],
            Arc::new(UnavailableRpcToolClient),
        )
    }

    #[derive(Default)]
    struct CountingRecorder {
        tool_results: AtomicBool,
    }

    impl RunRecorder for CountingRecorder {
        fn record(
            &self,
            record: RunRecord<'_>,
        ) -> Result<(), crate::session::recorder::RecordError> {
            if matches!(record, RunRecord::ToolResult { .. }) {
                self.tool_results.store(true, Ordering::SeqCst);
            }
            Ok(())
        }

        fn flush(
            &self,
        ) -> futures_util::future::BoxFuture<'_, Result<(), crate::session::recorder::RecordError>>
        {
            Box::pin(async { Ok(()) })
        }

        fn close(
            &self,
        ) -> futures_util::future::BoxFuture<'_, Result<(), crate::session::recorder::RecordError>>
        {
            Box::pin(async { Ok(()) })
        }
    }

    #[test]
    fn ack_batches_bound_each_flush() {
        let mut batch = AckBatch::default();
        for sequence in 1..ACK_EVENT_LIMIT as u64 {
            batch.add(sequence, 1);
            assert!(!batch.ready(), "batch flushed with {sequence} events");
        }
        batch.add(ACK_EVENT_LIMIT as u64, 1);
        assert!(batch.ready());
        assert_eq!(batch.through, ACK_EVENT_LIMIT as u64);
    }

    #[test]
    fn byte_heavy_events_flush_the_batch_early() {
        let mut batch = AckBatch::default();
        batch.add(1, ACK_BYTE_LIMIT);
        assert!(batch.ready());
    }

    #[test]
    fn terminal_events_map_to_store_statuses() {
        assert_eq!(
            terminal_event(
                "done",
                &json!({"disposition": {"status": "completed", "reason": "goal_completed"}})
            ),
            Some(RunOutcome::completed("goal_completed"))
        );
        assert_eq!(
            terminal_event("done", &json!({})),
            Some(RunOutcome::completed(COMPLETED_REASON))
        );
        assert_eq!(
            terminal_event(
                "done",
                &json!({"disposition": {"status": "blocked", "reason": "goal_stopped"}})
            ),
            Some(RunOutcome::blocked("goal_stopped"))
        );
        assert_eq!(
            terminal_event(
                "done",
                &json!({"disposition": {"status": "failed", "reason": "provider error"}})
            ),
            Some(RunOutcome::failed("provider error"))
        );
        assert_eq!(
            terminal_event(
                "done",
                &json!({"disposition": {"status": "interrupted", "reason": "stopped"}})
            ),
            Some(RunOutcome::interrupted("stopped"))
        );
        assert_eq!(
            terminal_event("cancelled", &json!({})),
            Some(RunOutcome::interrupted(CANCELLED_REASON))
        );
        assert_eq!(
            terminal_event("error", &json!({"error": "provider disconnected"})),
            Some(RunOutcome::failed("provider disconnected"))
        );
        assert_eq!(
            terminal_event("error", &json!({"error": "RUN_INTERRUPTED: gone"})),
            Some(RunOutcome::interrupted("RUN_INTERRUPTED: gone"))
        );
        assert_eq!(
            terminal_event("error", &json!({})),
            Some(RunOutcome::failed(RUN_FAILED_REASON))
        );
        assert_eq!(terminal_event("tool-call", &json!({})), None);

        assert_eq!(RunOutcome::completed("done").status(), "completed");
        assert_eq!(RunOutcome::blocked("why").status(), "blocked");
        assert_eq!(RunOutcome::cancelled("x").status(), "cancelled");
        assert_eq!(RunOutcome::interrupted("x").status(), "interrupted");
        assert_eq!(RunOutcome::failed("x").status(), "failed");
        assert_eq!(RunOutcome::completed("done").reason(), "done");
        assert_eq!(RunOutcome::failed("why").reason(), "why");
    }

    #[tokio::test]
    async fn a_driver_error_after_a_stop_is_an_interrupted_run() {
        
        let request_with = |cancel: Cancellation| RunRequest {
            loop_id: "aloop_missing".into(),
            session_id: "s_1".into(),
            run_id: "r_1".into(),
            context: SessionContext::default(),
            initial_prompt: Vec::new(),
            policy: shared(policy(false)),
            plan: plan(&[]),
            lease: None,
            cancel,
            answers: Arc::new(PendingAnswers::new()),
            store: None,
            history: None,
        };
        let router = Arc::new(router());
        let stopped = Cancellation::new();
        stopped.cancel();
        let outcome = drive(
            AgentLoopManager::default(),
            request_with(stopped),
            Arc::clone(&router),
            None,
            Arc::new(NullRecorder),
        )
        .await;
        assert_eq!(outcome, RunOutcome::interrupted(CANCELLED_REASON));

        let outcome = drive(
            AgentLoopManager::default(),
            request_with(Cancellation::new()),
            router,
            None,
            Arc::new(NullRecorder),
        )
        .await;
        assert_eq!(outcome, RunOutcome::failed(DRIVER_FAILED_REASON));
    }

    #[test]
    fn a_loop_error_reason_is_bounded() {
        let long = "x".repeat(10_000);
        let outcome = terminal_event("error", &json!({"error": long})).expect("terminal");
        assert_eq!(outcome.reason().chars().count(), MAX_TERMINAL_REASON_CHARS);
    }

    #[test]
    fn only_a_settled_run_continues_the_queue() {
        assert!(RunOutcome::completed(COMPLETED_REASON).settled_normally());
        assert!(RunOutcome::failed("provider disconnected").settled_normally());
        assert!(!RunOutcome::blocked("goal_stopped").settled_normally());
        assert!(!RunOutcome::cancelled("cancelled").settled_normally());
        assert!(!RunOutcome::interrupted(CANCELLED_REASON).settled_normally());
        assert!(!RunOutcome::failed(DRIVER_FAILED_REASON).settled_normally());
        assert!(!RunOutcome::failed(DRIVER_PANICKED_REASON).settled_normally());
        assert!(!RunOutcome::failed(RECORD_FAILED_REASON).settled_normally());
        assert!(!RunOutcome::failed(START_FAILED_REASON).settled_normally());
        assert!(!RunOutcome::interrupted(RUN_INTERRUPTED_REASON).settled_normally());
    }

    #[tokio::test]
    async fn a_name_the_plan_lacks_and_no_host_serves_is_not_found() {
        let loops = AgentLoopManager::default();
        let ctx = context();
        let cancel = ctx.cancel.clone();
        let mut progress = progress_forwarder(&loops, &cancel);
        let error = execute_tool(
            &router(),
            &plan(&[("file.read", ToolRoute::Native)]),
            None,
            "echo",
            json!({}),
            ctx,
            &mut progress,
        )
        .await
        .expect_err("not found");
        
        
        assert_eq!(error.code, "TOOL_NOT_FOUND");
    }

    #[tokio::test]
    async fn an_allowed_native_tool_runs_through_the_router() {
        let loops = AgentLoopManager::default();
        let ctx = context();
        let cancel = ctx.cancel.clone();
        let mut progress = progress_forwarder(&loops, &cancel);
        let output = execute_tool(
            &router(),
            &plan(&[("echo", ToolRoute::Native)]),
            None,
            "echo",
            json!({"x": 1}),
            ctx,
            &mut progress,
        )
        .await
        .expect("echo");
        assert!(!output.is_error);
        assert_eq!(output.result, json!({"input": {"x": 1}}));
    }

    #[tokio::test]
    async fn a_native_name_declared_for_the_host_never_runs_natively() {
        
        let router = ToolRouter::new(native::tools(), Arc::new(UnavailableRpcToolClient));
        let loops = AgentLoopManager::default();
        let ctx = context();
        let cancel = ctx.cancel.clone();
        let mut progress = progress_forwarder(&loops, &cancel);
        let error = execute_tool(
            &router,
            &plan(&[("echo", ToolRoute::Rpc)]),
            None,
            "echo",
            json!({}),
            ctx,
            &mut progress,
        )
        .await
        .expect_err("routed to the host");
        assert_eq!(error.code, "TOOL_HOST_UNAVAILABLE");
    }

    #[test]
    fn a_read_only_policy_reaches_the_tool_context() {
        assert!(policy(true).is_read_only());
        assert!(!policy(false).is_read_only());
    }

    
    
    
    #[test]
    fn a_mid_run_policy_update_reaches_the_next_call() {
        let plan = classified_plan(&[("bash", ToolRoute::Rpc, "write")]);
        let mut on_risk = policy(false);
        on_risk.approval = ApprovalMode::OnRisk;
        let gate = TestGate::new(on_risk);
        let ctx = context();
        assert_eq!(
            gate_decision(&gate.context(&plan), &ctx, "bash"),
            GateDecision::Ask
        );
        {
            let mut live = gate.policy.write().expect("policy");
            live.apply_update(&SessionPolicyUpdate {
                approval: Some(ApprovalMode::Never),
                rules: Some(Vec::new()),
                ..SessionPolicyUpdate::default()
            });
        }
        assert_eq!(
            gate_decision(&gate.context(&plan), &ctx, "bash"),
            GateDecision::Run
        );
    }

    
    #[test]
    fn a_policy_update_replaces_the_live_policy() {
        let live = shared(policy(false));
        assert!(!policy_snapshot(&live).unrestricted);
        live.write().expect("policy").apply_update(&SessionPolicyUpdate {
            unrestricted: Some(true),
            ..SessionPolicyUpdate::default()
        });
        assert!(policy_snapshot(&live).unrestricted);
    }

    #[test]
    fn the_gate_follows_approval_mode_and_skips_calls_that_cannot_run() {
        assert!(is_human_ask("human.ask"));
        assert!(is_human_ask("human_ask"));
        assert!(!is_human_ask("bash"));
        let plan = classified_plan(&[
            ("bash", ToolRoute::Rpc, "write"),
            ("file.read", ToolRoute::Native, "read"),
        ]);
        let ctx = context();

        let mut on_risk = policy(false);
        on_risk.approval = ApprovalMode::OnRisk;
        let gate = TestGate::new(on_risk);
        assert_eq!(
            gate_decision(&gate.context(&plan), &ctx, "bash"),
            GateDecision::Ask
        );
        assert_eq!(
            gate_decision(&gate.context(&plan), &ctx, "file.read"),
            GateDecision::Run
        );
        
        
        
        assert_eq!(
            gate_decision(&gate.context(&plan), &ctx, "missing"),
            GateDecision::Ask
        );
        let read_only = ToolContext {
            read_only: true,
            ..context()
        };
        assert_eq!(
            gate_decision(&gate.context(&plan), &read_only, "bash"),
            GateDecision::Run
        );
        
        gate.approvals.grant("bash");
        assert_eq!(
            gate_decision(&gate.context(&plan), &ctx, "bash"),
            GateDecision::Run
        );

        let mut always = policy(false);
        always.approval = ApprovalMode::Always;
        let gate = TestGate::new(always);
        assert_eq!(
            gate_decision(&gate.context(&plan), &ctx, "file.read"),
            GateDecision::Ask
        );
        assert_eq!(
            gate_decision(&gate.context(&plan), &ctx, "bash"),
            GateDecision::Ask
        );
    }

    #[test]
    fn a_projected_rule_decides_before_the_approval_mode() {
        use crate::session::contracts::{ApprovalAction, ApprovalRule};
        let plan = classified_plan(&[
            ("bash", ToolRoute::Rpc, "write"),
            ("file.read", ToolRoute::Native, "read"),
        ]);
        let ctx = context();
        let rule = |pattern: &str, action| ApprovalRule {
            pattern: pattern.to_owned(),
            action,
        };

        
        let mut always = policy(false);
        always.approval = ApprovalMode::Always;
        always.rules = vec![rule("bash", ApprovalAction::Allow)];
        let gate = TestGate::new(always);
        assert_eq!(
            gate_decision(&gate.context(&plan), &ctx, "bash"),
            GateDecision::Run
        );
        
        assert_eq!(
            gate_decision(&gate.context(&plan), &ctx, "file.read"),
            GateDecision::Ask
        );

        
        let mut never = policy(false);
        never.rules = vec![rule("bash", ApprovalAction::Deny)];
        let gate = TestGate::new(never);
        assert_eq!(
            gate_decision(&gate.context(&plan), &ctx, "bash"),
            GateDecision::Refused(permissions::RULE_DENIED_REASON)
        );

        
        let mut never = policy(false);
        never.rules = vec![rule("bash", ApprovalAction::Ask)];
        let gate = TestGate::new(never);
        assert_eq!(
            gate_decision(&gate.context(&plan), &ctx, "bash"),
            GateDecision::Ask
        );
        let mut never = policy(false);
        never.rules = vec![rule("ba?h", ApprovalAction::Ask)];
        let gate = TestGate::new(never);
        assert_eq!(
            gate_decision(&gate.context(&plan), &ctx, "bash"),
            GateDecision::Ask
        );

        
        let mut never = policy(false);
        never.rules = vec![
            rule("*", ApprovalAction::Deny),
            rule("bash", ApprovalAction::Allow),
        ];
        let gate = TestGate::new(never);
        assert_eq!(
            gate_decision(&gate.context(&plan), &ctx, "bash"),
            GateDecision::Run
        );
        assert_eq!(
            gate_decision(&gate.context(&plan), &ctx, "file.read"),
            GateDecision::Refused(permissions::RULE_DENIED_REASON)
        );
    }

    #[tokio::test]
    async fn an_unattended_run_parks_the_approval_instead_of_refusing_it() {
        use crate::session::contracts::{ApprovalAction, ApprovalRule};
        let plan = classified_plan(&[
            ("bash", ToolRoute::Rpc, "write"),
            ("file.read", ToolRoute::Native, "read"),
        ]);
        let ctx = context();

        
        let mut on_risk = policy(false);
        on_risk.approval = ApprovalMode::OnRisk;
        on_risk.unattended = true;
        let gate = TestGate::new(on_risk);
        assert_eq!(
            gate_decision(&gate.context(&plan), &ctx, "bash"),
            GateDecision::Ask
        );
        
        assert_eq!(
            gate_decision(&gate.context(&plan), &ctx, "file.read"),
            GateDecision::Run
        );

        
        let mut never = policy(false);
        never.unattended = true;
        never.rules = vec![ApprovalRule {
            pattern: "bash".into(),
            action: ApprovalAction::Ask,
        }];
        let gate = TestGate::new(never);
        assert_eq!(
            gate_decision(&gate.context(&plan), &ctx, "bash"),
            GateDecision::Ask
        );
    }

    #[tokio::test]
    async fn a_run_no_session_can_answer_blocks_the_call_and_stops() {
        let plan = classified_plan(&[("bash", ToolRoute::Rpc, "write")]);
        let ctx = context();
        let mut orphaned = policy(false);
        orphaned.approval = ApprovalMode::OnRisk;
        orphaned.unattended = true;
        orphaned.answerable = false;
        let gate = TestGate::new(orphaned);
        assert_eq!(
            gate_decision(&gate.context(&plan), &ctx, "bash"),
            GateDecision::Blocked(permissions::UNACCOUNTABLE_APPROVAL_REASON)
        );
        let event = json!({
            "type": "tool-call",
            "toolCallId": "call_1",
            "toolName": "bash",
            "input": {},
        });
        let outcome = run_tool_call(
            &AgentLoopManager::default(),
            &router(),
            &gate.context(&plan),
            None,
            &ctx,
            None,
            &event,
            &NullRecorder,
        )
        .await
        .expect("a blocked call is not a driver failure");
        assert!(
            matches!(outcome, ToolCallOutcome::Blocked(ref reason) if reason == permissions::UNACCOUNTABLE_APPROVAL_REASON)
        );
    }

    #[test]
    fn a_rule_never_widens_a_read_only_session() {
        use crate::session::contracts::{ApprovalAction, ApprovalRule};
        let plan = classified_plan(&[
            ("bash", ToolRoute::Rpc, "write"),
            ("file.read", ToolRoute::Native, "read"),
        ]);
        let read_only = ToolContext {
            read_only: true,
            ..context()
        };
        
        let mut never = policy(false);
        never.rules = vec![ApprovalRule {
            pattern: "*".into(),
            action: ApprovalAction::Ask,
        }];
        let gate = TestGate::new(never);
        assert_eq!(
            gate_decision(&gate.context(&plan), &read_only, "bash"),
            GateDecision::Run
        );
        
        let mut never = policy(false);
        never.rules = vec![ApprovalRule {
            pattern: "file.read".into(),
            action: ApprovalAction::Deny,
        }];
        let gate = TestGate::new(never);
        assert_eq!(
            gate_decision(&gate.context(&plan), &read_only, "file.read"),
            GateDecision::Refused(permissions::RULE_DENIED_REASON)
        );
    }

    #[test]
    fn a_name_outside_the_plan_cannot_skip_approval() {
        
        
        let plan = plan(&[]);
        let ctx = context();
        let mut on_risk = policy(false);
        on_risk.approval = ApprovalMode::OnRisk;
        let gate = TestGate::new(on_risk);
        assert_eq!(
            gate_decision(&gate.context(&plan), &ctx, "mcp.demo.run"),
            GateDecision::Ask
        );
    }

    #[test]
    fn an_unclassified_tool_stays_fail_closed() {
        
        let plan = plan(&[("unknown.tool", ToolRoute::Rpc)]);
        let ctx = context();
        let mut on_risk = policy(false);
        on_risk.approval = ApprovalMode::OnRisk;
        let gate = TestGate::new(on_risk);
        assert_eq!(
            gate_decision(&gate.context(&plan), &ctx, "unknown.tool"),
            GateDecision::Ask
        );
    }

    #[tokio::test]
    async fn an_unanswerable_run_blocks_the_form_instead_of_refusing_it() {
        let loops = AgentLoopManager::default();
        
        
        let mut orphaned = policy(false);
        orphaned.unattended = true;
        orphaned.answerable = false;
        let gate = TestGate::new(orphaned);
        let plan = plan(&[]);
        let ctx = context();
        let outcome = request_interaction(
            &loops,
            &gate.context(&plan),
            &ctx,
            None,
            &json!({"type": "tool-call", "toolCallId": "call_1", "toolName": "human.ask"}),
            &NullRecorder,
        )
        .await
        .expect("a blocked form is not a driver failure");
        assert!(
            matches!(outcome, ToolCallOutcome::Blocked(ref reason) if reason == UNACCOUNTABLE_INTERACTION_REASON)
        );
        assert!(
            matches!(tool_call_terminal(outcome), Some(RunOutcome::Blocked { .. })),
            "a blocked form must settle the run, not continue it"
        );
    }

    
    
    const REFUSED_TOOL_SSE: &str = r#"data: {"object":"chat.completion.chunk","id":"chatcmpl-refused","model":"fixture","choices":[{"index":0,"delta":{"role":"assistant","tool_calls":[{"index":0,"id":"call_bash","type":"function","function":{"name":"bash","arguments":"{\"command\":\"clean the build\"}"}}]},"finish_reason":null}]}

data: {"object":"chat.completion.chunk","id":"chatcmpl-refused","model":"fixture","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}

data: [DONE]

"#;
    const TEXT_SSE: &str = r#"data: {"object":"chat.completion.chunk","id":"chatcmpl-text","model":"fixture","choices":[{"index":0,"delta":{"role":"assistant","content":"all done"},"finish_reason":null}]}

data: {"object":"chat.completion.chunk","id":"chatcmpl-text","model":"fixture","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}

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

    
    
    async fn scripted_provider(
        first_sse: &'static str,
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
                tokio::spawn(async move {
                    let Some(body) = read_http_request(&mut socket).await else {
                        return;
                    };
                    if let Ok(value) = serde_json::from_slice::<Value>(&body) {
                        served.lock().expect("provider bodies").push(value);
                    }
                    let index = count.fetch_add(1, Ordering::SeqCst);
                    let sse = if index == 0 { first_sse } else { TEXT_SSE };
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

    fn loop_request(base_url: &str) -> crate::agent::runner::AgentLoopRequest {
        serde_json::from_value(json!({
            "apiFormat": "openai",
            "providerId": "fixture",
            "baseUrl": base_url,
            "apiKey": "test-key",
            "model": "fixture",
            "prompt": [{"role": "user", "content": [{"type": "text", "text": "clean the build"}]}],
        }))
        .expect("provider request")
    }

    
    
    
    
    
    
    async fn drive_refused_tool(policy: SessionPolicy) -> (RunOutcome, Vec<Value>) {
        let loops = AgentLoopManager::default();
        let (base_url, requests, bodies, provider_task) = scripted_provider(REFUSED_TOOL_SSE).await;
        let loop_id = loops
            .start(loop_request(&base_url))
            .await
            .expect("loop accepted");
        let request = RunRequest {
            loop_id,
            session_id: "s_1".into(),
            run_id: "r_1".into(),
            context: SessionContext::default(),
            initial_prompt: Vec::new(),
            policy: shared(policy),
            plan: classified_plan(&[("bash", ToolRoute::Rpc, "write")]),
            lease: None,
            cancel: Cancellation::new(),
            answers: Arc::new(PendingAnswers::new()),
            store: None,
            history: None,
        };
        let outcome = drive(
            loops,
            request,
            Arc::new(router()),
            None,
            Arc::new(NullRecorder),
        )
        .await;
        provider_task.abort();
        assert_eq!(
            requests.load(Ordering::SeqCst),
            2,
            "a refused call must not end the turn: the loop has to ask for the next step"
        );
        let bodies = bodies.lock().expect("provider bodies").clone();
        (outcome, bodies)
    }

    
    const TWO_READS_SSE: &str = r#"data: {"object":"chat.completion.chunk","id":"chatcmpl-two","model":"fixture","choices":[{"index":0,"delta":{"role":"assistant","tool_calls":[{"index":0,"id":"call_read_1","type":"function","function":{"name":"file.read","arguments":"{\"path\":\"a.txt\"}"}}]},"finish_reason":null}]}

data: {"object":"chat.completion.chunk","id":"chatcmpl-two","model":"fixture","choices":[{"index":0,"delta":{"tool_calls":[{"index":1,"id":"call_read_2","type":"function","function":{"name":"file.read","arguments":"{\"path\":\"b.txt\"}"}}]},"finish_reason":null}]}

data: {"object":"chat.completion.chunk","id":"chatcmpl-two","model":"fixture","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}

data: [DONE]

"#;

    
    
    struct OverlapRpc {
        in_flight: Arc<AtomicUsize>,
        max_in_flight: Arc<AtomicUsize>,
        both_arrived: Arc<tokio::sync::Barrier>,
    }

    impl Default for OverlapRpc {
        fn default() -> Self {
            Self {
                in_flight: Arc::new(AtomicUsize::new(0)),
                max_in_flight: Arc::new(AtomicUsize::new(0)),
                both_arrived: Arc::new(tokio::sync::Barrier::new(2)),
            }
        }
    }

    impl RpcToolClient for OverlapRpc {
        fn execute(&self, _call: RpcToolCall, _cancel: Cancellation) -> RpcToolStream {
            let in_flight = Arc::clone(&self.in_flight);
            let max_in_flight = Arc::clone(&self.max_in_flight);
            let both_arrived = Arc::clone(&self.both_arrived);
            let current = in_flight.fetch_add(1, Ordering::SeqCst) + 1;
            max_in_flight.fetch_max(current, Ordering::SeqCst);
            Box::pin(futures_util::stream::once(async move {
                
                let _ = tokio::time::timeout(Duration::from_secs(2), both_arrived.wait()).await;
                in_flight.fetch_sub(1, Ordering::SeqCst);
                RpcToolEvent::Finished(Ok(ToolOutput::new(json!({"ok": true}), false)))
            }))
        }

        fn manifest<'a>(&'a self, _session_id: &'a str) -> BoxRpcFuture<'a, Vec<ToolDescriptor>> {
            Box::pin(async {
                Ok(vec![ToolDescriptor {
                    name: "file.read".into(),
                    description: "read".into(),
                    input_schema: json!({"type": "object"}),
                    model_schema: Value::Null,
                    route: ToolRoute::Rpc,
                    category: None,
                    mutability: Some(crate::session::contracts::ToolMutability::Read),
                    idle_timeout_ms: None,
                }])
            })
        }

        fn ensure<'a>(&'a self, _scope: &'a RpcSessionScope) -> BoxRpcFuture<'a, RpcEnsureOutcome> {
            Box::pin(async { Ok(RpcEnsureOutcome { created: true }) })
        }
    }

    #[tokio::test]
    async fn two_shared_tool_calls_of_one_step_run_at_the_same_time() {
        let fake = Arc::new(OverlapRpc::default());
        let client: Arc<dyn RpcToolClient> = fake.clone();
        let router = ToolRouter::new(native::tools(), Arc::clone(&client));
        let tool_host = ToolHostSessions::new(client);
        let loops = AgentLoopManager::default();
        let (base_url, _requests, _bodies, provider_task) = scripted_provider(TWO_READS_SSE).await;
        let loop_id = loops
            .start(loop_request(&base_url))
            .await
            .expect("loop accepted");
        let request = RunRequest {
            loop_id,
            session_id: "s_1".into(),
            run_id: "r_1".into(),
            context: SessionContext::default(),
            initial_prompt: Vec::new(),
            policy: shared(policy(false)),
            plan: classified_plan(&[("file.read", ToolRoute::Rpc, "read")]),
            lease: None,
            cancel: Cancellation::new(),
            answers: Arc::new(PendingAnswers::new()),
            store: None,
            history: None,
        };
        let outcome = drive(
            loops,
            request,
            Arc::new(router),
            Some(Arc::new(tool_host)),
            Arc::new(NullRecorder),
        )
        .await;
        provider_task.abort();
        assert_eq!(outcome, RunOutcome::completed(COMPLETED_REASON));
        assert_eq!(
            fake.max_in_flight.load(Ordering::SeqCst),
            2,
            "both calls of one step must be in flight together"
        );
    }

    #[tokio::test]
    async fn a_rule_refusal_is_an_error_result_and_the_loop_continues_to_the_next_step() {
        let mut denied = policy(false);
        denied.rules = vec![ApprovalRule {
            pattern: "bash".into(),
            action: ApprovalAction::Deny,
        }];
        let (outcome, bodies) = drive_refused_tool(denied).await;
        
        assert_eq!(outcome, RunOutcome::completed(COMPLETED_REASON));
        
        let second = bodies.get(1).expect("the loop took a second step");
        let message = second.to_string();
        assert!(
            message.contains(permissions::RULE_DENIED_REASON),
            "the next step never saw the refusal: {message}"
        );
        assert!(message.contains("call_bash"), "{message}");
    }

    #[test]
    fn refusals_of_one_tool_accumulate_until_the_threshold() {
        let approvals = RunApprovals::default();
        assert_eq!(approvals.note_refusal("bash"), 1);
        assert_eq!(approvals.note_refusal("bash"), 2);
        assert_eq!(approvals.note_refusal("bash"), REFUSAL_BLOCK_THRESHOLD);
        
        assert_eq!(approvals.note_refusal("file.write"), 1);
        
        approvals.note_ran("bash");
        assert_eq!(approvals.note_refusal("bash"), 1);
    }

    #[test]
    fn only_a_user_decision_still_ends_the_run_after_a_tool_call() {
        assert_eq!(tool_call_terminal(ToolCallOutcome::Delivered), None);
        assert_eq!(
            tool_call_terminal(ToolCallOutcome::Refused("denied".into())),
            None
        );
        assert_eq!(
            tool_call_terminal(ToolCallOutcome::Cancelled),
            Some(RunOutcome::interrupted(CANCELLED_REASON))
        );
        assert_eq!(
            tool_call_terminal(ToolCallOutcome::Blocked(PERMISSION_DENIED_REASON.into())),
            Some(RunOutcome::blocked(PERMISSION_DENIED_REASON))
        );
    }

    
    
    #[derive(Default)]
    struct RecordingHistory {
        ids: Mutex<Vec<String>>,
    }

    impl HistoryService for RecordingHistory {
        fn command_async<'a>(
            &'a self,
            _session_id: String,
            _request_id: String,
            _operation: String,
            payload: Vec<u8>,
        ) -> HistoryFuture<'a, Result<Vec<u8>, HistoryError>> {
            if let Ok(value) = serde_json::from_slice::<Value>(&payload) {
                for object in value["objects"].as_array().into_iter().flatten() {
                    if let Some(id) = object["value"]["id"].as_str() {
                        self.ids.lock().expect("ids").push(id.to_owned());
                    }
                }
            }
            Box::pin(async { Ok(Vec::new()) })
        }

        fn over_capacity(&self) -> bool {
            false
        }

        fn evict_idle(&self) -> usize {
            0
        }

        fn clear_cache_for_tests(&self) {}
    }

    #[tokio::test]
    async fn a_user_rejection_of_a_parked_approval_still_settles_the_run_blocked() {
        let dir = tempfile::tempdir().expect("temp dir");
        let store = Arc::new(HotOps::new(Arc::new(
            JsonlStore::open(dir.path()).expect("open store"),
        )));
        let store_router = Arc::new(SessionShardRouter::with_store(1, 16, store).expect("router"));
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

        let history = Arc::new(RecordingHistory::default());
        let answers = Arc::new(PendingAnswers::new());
        let plan = classified_plan(&[("bash", ToolRoute::Rpc, "write")]);
        let event = json!({
            "type": "tool-call",
            "toolCallId": "call_1",
            "toolName": "bash",
            "input": {"command": "clean the build"},
        });
        let mut on_risk = policy(false);
        on_risk.approval = ApprovalMode::OnRisk;
        let history_for_driver = Arc::clone(&history);
        let answers_for_driver = Arc::clone(&answers);
        let (outcome, ()) = tokio::join!(
            async move {
                let gate = TestGate::parking(
                    on_risk,
                    answers_for_driver,
                    store_router,
                    history_for_driver,
                );
                run_tool_call(
                    &AgentLoopManager::default(),
                    &router(),
                    &gate.context(&plan),
                    None,
                    &context(),
                    None,
                    &event,
                    &NullRecorder,
                )
                .await
            },
            async move {
                let mut id = None;
                for _ in 0..2_000 {
                    if let Some(candidate) = history.ids.lock().expect("ids").first().cloned() {
                        id = Some(candidate);
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(5)).await;
                }
                let id = id.expect("the driver never published a permission request");
                let fingerprint = permission_fingerprint(PermissionReply::Reject);
                match answers.resolve(AnswerKind::Permission, "s_1", &id, None, &fingerprint) {
                    AnswerResolution::Fresh { sender, .. } => {
                        sender
                            .send(AnswerPayload::Permission(PermissionAnswer {
                                reply: PermissionReply::Reject,
                                message: None,
                            }))
                            .expect("send the answer");
                    }
                    _ => panic!("the parked approval was not answerable"),
                }
            },
        );
        let outcome = outcome.expect("a rejection is a settled call, not a driver failure");
        assert!(
            matches!(outcome, ToolCallOutcome::Blocked(ref reason) if reason == PERMISSION_DENIED_REASON)
        );
        assert_eq!(
            tool_call_terminal(outcome),
            Some(RunOutcome::blocked(PERMISSION_DENIED_REASON))
        );
    }

    
    
    #[derive(Default)]
    struct ParkingOrder {
        order: Arc<Mutex<Vec<&'static str>>>,
        ids: Mutex<Vec<String>>,
    }

    impl HistoryService for ParkingOrder {
        fn command_async<'a>(
            &'a self,
            _session_id: String,
            _request_id: String,
            _operation: String,
            payload: Vec<u8>,
        ) -> HistoryFuture<'a, Result<Vec<u8>, HistoryError>> {
            self.order.lock().expect("order").push("publish");
            if let Ok(value) = serde_json::from_slice::<Value>(&payload) {
                for object in value["objects"].as_array().into_iter().flatten() {
                    if let Some(id) = object["value"]["id"].as_str() {
                        self.ids.lock().expect("ids").push(id.to_owned());
                    }
                }
            }
            Box::pin(async { Ok(Vec::new()) })
        }

        fn over_capacity(&self) -> bool {
            false
        }

        fn evict_idle(&self) -> usize {
            0
        }

        fn clear_cache_for_tests(&self) {}
    }

    
    struct ParkingRecorder {
        order: Arc<Mutex<Vec<&'static str>>>,
        fail: bool,
    }

    impl RunRecorder for ParkingRecorder {
        fn record(
            &self,
            _record: RunRecord<'_>,
        ) -> Result<(), crate::session::recorder::RecordError> {
            Ok(())
        }

        fn flush(
            &self,
        ) -> futures_util::future::BoxFuture<'_, Result<(), crate::session::recorder::RecordError>>
        {
            self.order.lock().expect("order").push("flush");
            let failed = self.fail;
            Box::pin(async move {
                if failed {
                    Err(crate::session::recorder::RecordError::Persist(
                        "disk full".into(),
                    ))
                } else {
                    Ok(())
                }
            })
        }

        fn close(
            &self,
        ) -> futures_util::future::BoxFuture<'_, Result<(), crate::session::recorder::RecordError>>
        {
            Box::pin(async { Ok(()) })
        }
    }

    
    
    async fn seeded_store_router() -> (Arc<SessionShardRouter>, tempfile::TempDir) {
        let dir = tempfile::tempdir().expect("temp dir");
        let store = Arc::new(HotOps::new(Arc::new(
            JsonlStore::open(dir.path()).expect("open store"),
        )));
        let router = Arc::new(SessionShardRouter::with_store(1, 16, store).expect("router"));
        let seed = serde_json::to_vec(&json!({
            "id": "s_1",
            "projectId": "p",
            "status": "queued",
            "updatedAt": "2026-11-17",
        }))
        .expect("seed");
        router
            .ui_snapshot("s_1".into(), Some(seed))
            .await
            .expect("seed session");
        (router, dir)
    }

    
    
    
    
    
    #[tokio::test]
    async fn a_parked_call_is_published_only_after_its_tool_call_is_durable() {
        let mut on_risk = policy(false);
        on_risk.approval = ApprovalMode::OnRisk;
        let cases = [
            (
                "human.ask",
                policy(false),
                classified_plan(&[("human.ask", ToolRoute::Rpc, "task")]),
            ),
            (
                "bash",
                on_risk,
                classified_plan(&[("bash", ToolRoute::Rpc, "write")]),
            ),
        ];
        for (tool_name, policy, plan) in cases {
            let history = Arc::new(ParkingOrder::default());
            let recorder = ParkingRecorder {
                order: Arc::clone(&history.order),
                fail: false,
            };
            let (store, _dir) = seeded_store_router().await;
            let gate = TestGate::parking(
                policy,
                Arc::new(PendingAnswers::new()),
                store,
                Arc::clone(&history) as Arc<dyn HistoryService>,
            );
            let tool_context = context();
            let cancel = tool_context.cancel.clone();
            let event = json!({
                "type": "tool-call",
                "toolCallId": "call_1",
                "toolName": tool_name,
                "input": {},
            });
            let (outcome, ()) = tokio::join!(
                async {
                    run_tool_call(
                        &AgentLoopManager::default(),
                        &router(),
                        &gate.context(&plan),
                        None,
                        &tool_context,
                        None,
                        &event,
                        &recorder,
                    )
                    .await
                },
                async {
                    let deadline = Instant::now() + Duration::from_secs(5);
                    while history.ids.lock().expect("ids").is_empty() {
                        assert!(Instant::now() < deadline, "{tool_name} was never published");
                        tokio::time::sleep(Duration::from_millis(5)).await;
                    }
                    assert_eq!(
                        history.order.lock().expect("order").first().copied(),
                        Some("flush"),
                        "{tool_name} was published before its tool call was durable"
                    );
                    cancel.cancel();
                },
            );
            assert!(
                matches!(outcome, Ok(ToolCallOutcome::Cancelled)),
                "{tool_name}: {outcome:?}"
            );
        }
    }

    
    
    #[tokio::test]
    async fn a_parked_call_whose_transcript_cannot_be_persisted_is_not_published() {
        let history = Arc::new(ParkingOrder::default());
        let recorder = ParkingRecorder {
            order: Arc::clone(&history.order),
            fail: true,
        };
        let (store, _dir) = seeded_store_router().await;
        let gate = TestGate::parking(
            policy(false),
            Arc::new(PendingAnswers::new()),
            store,
            Arc::clone(&history) as Arc<dyn HistoryService>,
        );
        let plan = classified_plan(&[("human.ask", ToolRoute::Rpc, "task")]);
        let event = json!({
            "type": "tool-call",
            "toolCallId": "call_1",
            "toolName": "human.ask",
            "input": {},
        });
        let error = tokio::time::timeout(
            Duration::from_secs(5),
            run_tool_call(
                &AgentLoopManager::default(),
                &router(),
                &gate.context(&plan),
                None,
                &context(),
                None,
                &event,
                &recorder,
            ),
        )
        .await
        .expect("a form without a durable tool call must not be parked")
        .expect_err("a form without a durable tool call must not be published");
        assert!(
            error.contains("could not persist a parked tool call"),
            "{error}"
        );
        assert!(history.ids.lock().expect("ids").is_empty());
    }

    #[tokio::test]
    async fn a_read_only_session_is_refused_before_any_rule_can_widen_it() {
        
        let plan = classified_plan(&[("bash", ToolRoute::Rpc, "write")]);
        let read_only = ToolContext {
            read_only: true,
            ..context()
        };
        let mut never = policy(false);
        never.rules = vec![ApprovalRule {
            pattern: "*".into(),
            action: ApprovalAction::Deny,
        }];
        let gate = TestGate::new(never);
        assert_eq!(
            gate_decision(&gate.context(&plan), &read_only, "bash"),
            GateDecision::Run
        );

        let loops = AgentLoopManager::default();
        let cancel = read_only.cancel.clone();
        let mut progress = progress_forwarder(&loops, &cancel);
        let error = execute_tool(
            &router(),
            &plan,
            None,
            "bash",
            json!({}),
            read_only,
            &mut progress,
        )
        .await
        .expect_err("read-only");
        assert_eq!(error.code, "READ_ONLY_SESSION");
    }

    #[tokio::test]
    async fn a_read_only_session_refuses_a_rpc_tool_declared_as_writing() {
        
        let loops = AgentLoopManager::default();
        let read_only = ToolContext {
            read_only: true,
            ..context()
        };
        let cancel = read_only.cancel.clone();
        let mut progress = progress_forwarder(&loops, &cancel);
        let error = execute_tool(
            &router(),
            &classified_plan(&[("bash", ToolRoute::Rpc, "write")]),
            None,
            "bash",
            json!({}),
            read_only,
            &mut progress,
        )
        .await
        .expect_err("read-only");
        assert_eq!(error.code, "READ_ONLY_SESSION");

        let read_only = ToolContext {
            read_only: true,
            ..context()
        };
        let cancel = read_only.cancel.clone();
        let mut progress = progress_forwarder(&loops, &cancel);
        let error = execute_tool(
            &router(),
            &classified_plan(&[("file.read", ToolRoute::Native, "read")]),
            None,
            "file.read",
            json!({"path": "missing.txt"}),
            read_only,
            &mut progress,
        )
        .await
        .expect_err("read-only allows the call through");
        assert_ne!(error.code, "READ_ONLY_SESSION");
    }

    #[tokio::test]
    async fn a_read_only_session_refuses_a_task_tool() {
        
        let loops = AgentLoopManager::default();
        let read_only = ToolContext {
            read_only: true,
            ..context()
        };
        let cancel = read_only.cancel.clone();
        let mut progress = progress_forwarder(&loops, &cancel);
        let error = execute_tool(
            &router(),
            &classified_plan(&[("subagent.delegate", ToolRoute::Rpc, "task")]),
            None,
            "subagent.delegate",
            json!({}),
            read_only,
            &mut progress,
        )
        .await
        .expect_err("read-only");
        assert_eq!(error.code, "READ_ONLY_SESSION");
    }

    #[tokio::test]
    async fn a_cancelled_tool_call_writes_no_tool_result() {
        let recorder = CountingRecorder::default();
        let tool_context = context();
        tool_context.cancel.cancel();
        let event = json!({
            "type": "tool-call",
            "toolCallId": "call_1",
            "toolName": "slow",
            "input": {},
        });
        let plan = plan(&[("slow", ToolRoute::Native)]);
        let gate = TestGate::new(policy(false));
        let outcome = run_tool_call(
            &AgentLoopManager::default(),
            &pending_router("slow"),
            &gate.context(&plan),
            None,
            &tool_context,
            None,
            &event,
            &recorder,
        )
        .await
        .expect("cancelled");
        assert!(matches!(outcome, ToolCallOutcome::Cancelled));
        assert!(
            !recorder.tool_results.load(Ordering::SeqCst),
            "a stopped run must not write a fabricated tool result"
        );
        
        NullRecorder
            .record(RunRecord::Abandoned {
                error: "driver failed",
            })
            .expect("null recorder accepts");
    }

    #[tokio::test]
    async fn a_rule_can_refuse_a_control_tool() {
        use crate::session::contracts::{ApprovalAction, ApprovalRule};
        
        let event = json!({
            "type": "tool-call",
            "toolCallId": "call_1",
            "toolName": "human.ask",
            "input": {"question": "which?"},
        });
        let plan = classified_plan(&[("human.ask", ToolRoute::Rpc, "task")]);
        let mut never = policy(false);
        never.rules = vec![ApprovalRule {
            pattern: "human.ask".into(),
            action: ApprovalAction::Deny,
        }];
        let gate = TestGate::new(never);
        let tool_context = context();
        let outcome = run_tool_call(
            &AgentLoopManager::default(),
            &router(),
            &gate.context(&plan),
            None,
            &tool_context,
            None,
            &event,
            &NullRecorder,
        )
        .await
        .expect("refused");
        assert!(
            matches!(outcome, ToolCallOutcome::Refused(ref reason) if reason == permissions::RULE_DENIED_REASON)
        );
        assert_eq!(tool_call_terminal(outcome), None);
    }

    
    
    struct BarrierRecorder {
        calls: Mutex<Vec<&'static str>>,
        fail_flush: bool,
    }

    impl BarrierRecorder {
        fn new(fail_flush: bool) -> Self {
            Self {
                calls: Mutex::new(Vec::new()),
                fail_flush,
            }
        }

        fn calls(&self) -> Vec<&'static str> {
            self.calls.lock().expect("calls").clone()
        }
    }

    impl RunRecorder for BarrierRecorder {
        fn record(
            &self,
            _record: RunRecord<'_>,
        ) -> Result<(), crate::session::recorder::RecordError> {
            self.calls.lock().expect("calls").push("record");
            Ok(())
        }

        fn flush(
            &self,
        ) -> futures_util::future::BoxFuture<'_, Result<(), crate::session::recorder::RecordError>>
        {
            self.calls.lock().expect("calls").push("flush");
            let failed = self.fail_flush;
            Box::pin(async move {
                if failed {
                    Err(crate::session::recorder::RecordError::Persist(
                        "disk full".into(),
                    ))
                } else {
                    Ok(())
                }
            })
        }

        fn close(
            &self,
        ) -> futures_util::future::BoxFuture<'_, Result<(), crate::session::recorder::RecordError>>
        {
            self.calls.lock().expect("calls").push("close");
            Box::pin(async { Ok(()) })
        }
    }

    #[tokio::test]
    async fn a_tool_result_is_flushed_before_the_loop_is_told_about_it() {
        let recorder = BarrierRecorder::new(false);
        let event = json!({
            "type": "tool-call",
            "toolCallId": "call_1",
            "toolName": "echo",
            "input": {},
        });
        let plan = plan(&[("echo", ToolRoute::Native)]);
        let gate = TestGate::new(policy(false));
        let error = run_tool_call(
            &AgentLoopManager::default(),
            &router(),
            &gate.context(&plan),
            None,
            &context(),
            None,
            &event,
            &recorder,
        )
        .await
        .expect_err("the loop is gone");
        assert!(error.contains("loop rejected a tool result"), "{error}");
        assert_eq!(recorder.calls(), ["record", "flush"]);
    }

    #[tokio::test]
    async fn a_tool_result_that_could_not_be_flushed_never_reaches_the_loop() {
        let recorder = BarrierRecorder::new(true);
        let event = json!({
            "type": "tool-call",
            "toolCallId": "call_1",
            "toolName": "echo",
            "input": {},
        });
        let plan = plan(&[("echo", ToolRoute::Native)]);
        let gate = TestGate::new(policy(false));
        let error = run_tool_call(
            &AgentLoopManager::default(),
            &router(),
            &gate.context(&plan),
            None,
            &context(),
            None,
            &event,
            &recorder,
        )
        .await
        .expect_err("the result is not durable");
        assert!(error.contains("could not persist a tool result"), "{error}");
        assert_eq!(recorder.calls(), ["record", "flush"]);
    }

    #[tokio::test]
    async fn a_tool_call_without_an_identity_is_a_driver_failure() {
        let plan = plan(&[]);
        let gate = TestGate::new(policy(false));
        let error = run_tool_call(
            &AgentLoopManager::default(),
            &router(),
            &gate.context(&plan),
            None,
            &context(),
            None,
            &json!({}),
            &NullRecorder,
        )
        .await
        .expect_err("no identity");
        assert!(error.contains("toolCallId"), "{error}");
    }

    
    
    #[derive(Default)]
    struct ProgressRpc {
        ensured: AtomicBool,
        executed: AtomicBool,
    }

    impl RpcToolClient for ProgressRpc {
        fn execute(&self, _call: RpcToolCall, _cancel: Cancellation) -> RpcToolStream {
            self.executed.store(true, Ordering::SeqCst);
            Box::pin(futures_util::stream::iter(vec![
                RpcToolEvent::Progress(ToolProgress {
                    message: Some("reading".into()),
                    data: Some(json!({"bytes": 5})),
                }),
                RpcToolEvent::Finished(Ok(ToolOutput::new(json!({"content": "hello"}), false))),
            ]))
        }

        fn manifest<'a>(&'a self, _session_id: &'a str) -> BoxRpcFuture<'a, Vec<ToolDescriptor>> {
            Box::pin(async {
                Ok(vec![ToolDescriptor {
                    name: "file.read".into(),
                    description: "read".into(),
                    input_schema: json!({"type": "object"}),
                    model_schema: Value::Null,
                    route: ToolRoute::Rpc,
                    category: None,
                    mutability: Some(crate::session::contracts::ToolMutability::Read),
                    idle_timeout_ms: None,
                }])
            })
        }

        fn ensure<'a>(&'a self, _scope: &'a RpcSessionScope) -> BoxRpcFuture<'a, RpcEnsureOutcome> {
            self.ensured.store(true, Ordering::SeqCst);
            Box::pin(async { Ok(RpcEnsureOutcome { created: true }) })
        }
    }

    #[tokio::test]
    async fn an_rpc_tool_ensures_its_scope_and_keeps_progress_advisory() {
        let fake = Arc::new(ProgressRpc::default());
        let client: Arc<dyn RpcToolClient> = fake.clone();
        let router = ToolRouter::new(native::tools(), Arc::clone(&client));
        let tool_host = ToolHostSessions::new(client);
        let loops = AgentLoopManager::default();
        let ctx = context();
        let cancel = ctx.cancel.clone();
        let mut progress = progress_forwarder(&loops, &cancel);

        let output = execute_tool(
            &router,
            &classified_plan(&[("file.read", ToolRoute::Rpc, "read")]),
            Some(&tool_host),
            "file.read",
            json!({"path": "hello.txt"}),
            ctx,
            &mut progress,
        )
        .await
        .expect("the progress line must not replace the result");
        assert_eq!(output.result, json!({"content": "hello"}));
        assert!(fake.ensured.load(Ordering::SeqCst));
        assert!(fake.executed.load(Ordering::SeqCst));
    }

    #[tokio::test]
    async fn a_tool_the_host_manifest_does_not_expose_is_not_dispatched() {
        struct EmptyManifestRpc;
        impl RpcToolClient for EmptyManifestRpc {
            fn execute(&self, _call: RpcToolCall, _cancel: Cancellation) -> RpcToolStream {
                panic!("a tool outside the manifest must never reach the host");
            }
            fn manifest<'a>(
                &'a self,
                _session_id: &'a str,
            ) -> BoxRpcFuture<'a, Vec<ToolDescriptor>> {
                Box::pin(async { Ok(Vec::new()) })
            }
        }

        let client: Arc<dyn RpcToolClient> = Arc::new(EmptyManifestRpc);
        let router = ToolRouter::new(native::tools(), Arc::clone(&client));
        let tool_host = ToolHostSessions::new(client);
        let loops = AgentLoopManager::default();
        let ctx = context();
        let cancel = ctx.cancel.clone();
        let mut progress = progress_forwarder(&loops, &cancel);
        let error = execute_tool(
            &router,
            &classified_plan(&[("file.read", ToolRoute::Rpc, "read")]),
            Some(&tool_host),
            "file.read",
            json!({}),
            ctx,
            &mut progress,
        )
        .await
        .expect_err("not in the manifest");
        assert_eq!(error.code, "TOOL_NOT_FOUND");
    }

    
    #[derive(Default)]
    struct RestartingRpc {
        ensures: std::sync::atomic::AtomicUsize,
        executes: std::sync::atomic::AtomicUsize,
    }

    impl RpcToolClient for RestartingRpc {
        fn execute(&self, _call: RpcToolCall, _cancel: Cancellation) -> RpcToolStream {
            let attempt = self.executes.fetch_add(1, Ordering::SeqCst);
            let event = if attempt == 0 {
                RpcToolEvent::Finished(Err(ToolError::new(
                    "SESSION_NOT_FOUND",
                    "session is not ensured: s_1",
                )))
            } else {
                RpcToolEvent::Finished(Ok(ToolOutput::new(json!({"content": "recovered"}), false)))
            };
            Box::pin(futures_util::stream::once(async move { event }))
        }

        fn manifest<'a>(&'a self, _session_id: &'a str) -> BoxRpcFuture<'a, Vec<ToolDescriptor>> {
            Box::pin(async {
                Ok(vec![ToolDescriptor {
                    name: "file.read".into(),
                    description: "read".into(),
                    input_schema: json!({"type": "object"}),
                    model_schema: Value::Null,
                    route: ToolRoute::Rpc,
                    category: None,
                    mutability: None,
                    idle_timeout_ms: None,
                }])
            })
        }

        fn ensure<'a>(&'a self, _scope: &'a RpcSessionScope) -> BoxRpcFuture<'a, RpcEnsureOutcome> {
            self.ensures.fetch_add(1, Ordering::SeqCst);
            Box::pin(async { Ok(RpcEnsureOutcome { created: true }) })
        }
    }

    #[tokio::test]
    async fn a_restarted_host_is_re_ensured_by_the_next_rpc_call() {
        let fake = Arc::new(RestartingRpc::default());
        let client: Arc<dyn RpcToolClient> = fake.clone();
        let router = ToolRouter::new(native::tools(), Arc::clone(&client));
        let tool_host = ToolHostSessions::new(client);
        let loops = AgentLoopManager::default();
        let plan = classified_plan(&[("file.read", ToolRoute::Rpc, "read")]);

        let ctx = context();
        let cancel = ctx.cancel.clone();
        let mut progress = progress_forwarder(&loops, &cancel);
        let error = execute_tool(
            &router,
            &plan,
            Some(&tool_host),
            "file.read",
            json!({}),
            ctx,
            &mut progress,
        )
        .await
        .expect_err("the restarted host lost the session");
        assert_eq!(error.code, "SESSION_NOT_FOUND");

        
        let ctx = context();
        let cancel = ctx.cancel.clone();
        let mut progress = progress_forwarder(&loops, &cancel);
        let output = execute_tool(
            &router,
            &plan,
            Some(&tool_host),
            "file.read",
            json!({}),
            ctx,
            &mut progress,
        )
        .await
        .expect("the next call recovers");
        assert_eq!(output.result, json!({"content": "recovered"}));
        assert_eq!(fake.ensures.load(Ordering::SeqCst), 2);
        assert_eq!(fake.executes.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn a_tool_span_names_its_route() {
        let plan = plan(&[("echo", ToolRoute::Native), ("mcp.demo", ToolRoute::Rpc)]);
        assert_eq!(route_label(&plan, "echo"), "native");
        assert_eq!(route_label(&plan, "mcp.demo"), "rpc");
        assert_eq!(route_label(&plan, "missing"), "denied");
    }

    #[test]
    fn a_driver_failure_is_a_failed_outcome_with_a_structured_reason() {
        let outcome = RunOutcome::failed(DRIVER_FAILED_REASON);
        assert_eq!(outcome.status(), "failed");
        assert_eq!(outcome.reason(), DRIVER_FAILED_REASON);
    }
}
