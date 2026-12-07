




















use super::recorder::{RecordError, RunRecord, RunRecorder};
use crate::runtime::actor::SessionShardRouter;
use crate::storage::history_service::HistoryService;
use futures_util::future::BoxFuture;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fmt;
use std::sync::{Arc, Mutex, MutexGuard};
use tokio::sync::mpsc;
use tokio::task::JoinHandle;


const RECORD_BUFFER: usize = 256;

const TOOL_SUMMARY_CHARS: usize = 1_000;

const PERSISTED_TOOL_OUTPUT_CHARS: usize = 32 * 1024;

const PREVIEW_TEXT_CHARS: usize = 8 * 1024;
const PREVIEW_SUMMARY_CHARS: usize = 2 * 1024;

const RESULT_SUMMARY_CHARS: usize = 2 * 1024;

const HISTORY_OBJECT_BUDGET: usize = 1024 * 1024;

const HISTORY_OBJECT_HARD_BUDGET: usize = 3 * 1024 * 1024;

const MAX_HISTORY_EVENTS: usize = 256;
const MAX_HISTORY_BYTES: usize = 768 * 1024;

const LIVE_DELTA_MS: u64 = 50;

const LIVE_THOUGHT_MS: u64 = 500;

const LIVE_TEXT_BYTES: usize = 64 * 1024;

const LIVE_THOUGHT_BYTES: usize = 8 * 1024;

const LIVE_PROGRESS_MS: u64 = 500;


pub(crate) struct RunIdentity {
    pub session_id: String,
    pub run_id: String,
    
    pub document: Value,
    
    pub model: Option<String>,
    
    
    pub opening: Option<RunOpening>,
    
    pub tools: HashMap<String, ToolClass>,
}


#[derive(Debug, Clone)]
pub(crate) struct RunOpening {
    
    
    pub message: Option<Value>,
    
    pub resumed: bool,
}


#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct ToolClass {
    pub category: String,
    pub mutability: String,
}

impl RunIdentity {
    pub(crate) fn new(
        session_id: impl Into<String>,
        run_id: impl Into<String>,
        document: Value,
    ) -> Self {
        Self {
            session_id: session_id.into(),
            run_id: run_id.into(),
            document,
            model: None,
            opening: None,
            tools: HashMap::new(),
        }
    }

    pub(crate) fn with_model(mut self, model: Option<String>) -> Self {
        self.model = model;
        self
    }

    pub(crate) fn with_opening(mut self, opening: Option<RunOpening>) -> Self {
        self.opening = opening;
        self
    }

    pub(crate) fn with_tools(mut self, tools: HashMap<String, ToolClass>) -> Self {
        self.tools = tools;
        self
    }
}


#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum SinkError {
    
    Storage(String),
    
    Rejected(String),
}

impl fmt::Display for SinkError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Storage(message) | Self::Rejected(message) => formatter.write_str(message),
        }
    }
}

impl std::error::Error for SinkError {}


pub(crate) trait EventSink: Send + Sync {
    
    fn append_entities(
        &self,
        session_id: &str,
        objects: Vec<Value>,
    ) -> BoxFuture<'_, Result<(), SinkError>> {
        let _ = (session_id, objects);
        Box::pin(async { Ok(()) })
    }

    fn record_context_usage(
        &self,
        _session_id: &str,
        _run_id: &str,
        _usage: Value,
    ) -> BoxFuture<'_, Result<Option<Value>, SinkError>> {
        Box::pin(async { Ok(None) })
    }

    
    fn publish(&self, session_id: &str, run_id: &str, event: Value) {
        let _ = (session_id, run_id, event);
    }

    
    fn close_live(&self, session_id: &str, run_id: &str) {
        let _ = (session_id, run_id);
    }
}


#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct WriterReport {
    
    pub finished: Option<RunTerminal>,
    
    pub error: Option<SinkError>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RunTerminal {
    pub status: String,
    pub reason: String,
}


#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TerminalWrite {
    
    #[cfg(test)]
    Recorder,
    
    
    Caller,
}


pub(crate) struct V3RunRecorder {
    sender: mpsc::Sender<Command>,
    writer: Mutex<Option<JoinHandle<WriterReport>>>,
    session_id: String,
    run_id: String,
}

impl V3RunRecorder {
    
    #[cfg(test)]
    pub(crate) fn start(identity: RunIdentity, sink: Arc<dyn EventSink>) -> Arc<Self> {
        Self::with_capacity(identity, sink, RECORD_BUFFER, TerminalWrite::Recorder)
    }

    
    pub(crate) fn start_observer(identity: RunIdentity, sink: Arc<dyn EventSink>) -> Arc<Self> {
        Self::with_capacity(identity, sink, RECORD_BUFFER, TerminalWrite::Caller)
    }

    
    fn with_capacity(
        identity: RunIdentity,
        sink: Arc<dyn EventSink>,
        capacity: usize,
        terminal_write: TerminalWrite,
    ) -> Arc<Self> {
        let (sender, receiver) = mpsc::channel(capacity.max(1));
        let session_id = identity.session_id.clone();
        let run_id = identity.run_id.clone();
        
        
        crate::live::LiveBus::shared().open(&session_id, &run_id);
        let writer = Writer::new(identity, sink, terminal_write);
        let handle = tokio::spawn(async move { writer.run(receiver).await });
        Arc::new(Self {
            sender,
            writer: Mutex::new(Some(handle)),
            session_id,
            run_id,
        })
    }

    
    
    pub(crate) async fn close(&self) -> WriterReport {
        self.close_with(None).await
    }

    
    async fn close_with(&self, terminal: Option<Terminal>) -> WriterReport {
        let _ = self.sender.send(Command::Shutdown(terminal)).await;
        let handle = self.writer().take();
        match handle {
            Some(handle) => handle.await.unwrap_or_else(|error| WriterReport {
                finished: None,
                error: Some(SinkError::Storage(format!("recorder task failed: {error}"))),
            }),
            None => WriterReport::default(),
        }
    }

    fn writer(&self) -> MutexGuard<'_, Option<JoinHandle<WriterReport>>> {
        self.writer
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn refuse(&self, error: RecordError) -> RecordError {
        match &error {
            RecordError::Backpressure => tracing::warn!(
                event = "session.record_backpressure",
                session_id = %self.session_id,
                run_id = %self.run_id,
                "Run recorder queue is full; refusing the fact so the driver can fail the run"
            ),
            RecordError::WriterStopped | RecordError::Persist(_) => tracing::warn!(
                event = "session.record_stopped",
                session_id = %self.session_id,
                run_id = %self.run_id,
                error = %error,
                "Run recorder writer stopped; refusing the fact"
            ),
        }
        error
    }
}

impl RunRecorder for V3RunRecorder {
    fn record(&self, record: RunRecord<'_>) -> Result<(), RecordError> {
        let command = Command::Record(OwnedRecord::from(record));
        self.sender.try_send(command).map_err(|error| match error {
            mpsc::error::TrySendError::Full(_) => self.refuse(RecordError::Backpressure),
            mpsc::error::TrySendError::Closed(_) => self.refuse(RecordError::WriterStopped),
        })
    }

    fn flush(&self) -> BoxFuture<'_, Result<(), RecordError>> {
        Box::pin(async move {
            let (reply, flushed) = tokio::sync::oneshot::channel();
            if self.sender.send(Command::Flush(reply)).await.is_err() {
                return Err(RecordError::WriterStopped);
            }
            match flushed.await {
                Ok(Ok(())) => Ok(()),
                Ok(Err(error)) => Err(RecordError::Persist(error.to_string())),
                Err(_) => Err(RecordError::WriterStopped),
            }
        })
    }

    fn close(&self) -> BoxFuture<'_, Result<(), RecordError>> {
        Box::pin(async move {
            match V3RunRecorder::close(self).await.error {
                Some(error) => Err(RecordError::Persist(error.to_string())),
                None => Ok(()),
            }
        })
    }

    fn close_with(&self, status: &str, reason: &str) -> BoxFuture<'_, Result<(), RecordError>> {
        let terminal = Terminal::Disposition(json!({"status": status, "reason": reason}));
        Box::pin(async move {
            match V3RunRecorder::close_with(self, Some(terminal)).await.error {
                Some(error) => Err(RecordError::Persist(error.to_string())),
                None => Ok(()),
            }
        })
    }
}


enum OwnedRecord {
    Event {
        event: Value,
    },
    RuntimeReminder {
        content: String,
    },
    ToolResult {
        tool_call_id: String,
        is_error: bool,
        result: Value,
    },
    Abandoned {
        error: String,
    },
}

impl From<RunRecord<'_>> for OwnedRecord {
    fn from(record: RunRecord<'_>) -> Self {
        match record {
            RunRecord::Event { event } => Self::Event {
                event: event.clone(),
            },
            RunRecord::RuntimeReminder { content } => Self::RuntimeReminder {
                content: content.to_owned(),
            },
            RunRecord::ToolResult {
                tool_call_id,
                is_error,
                result,
            } => Self::ToolResult {
                tool_call_id: tool_call_id.to_owned(),
                is_error,
                result: result.clone(),
            },
            RunRecord::Abandoned { error } => Self::Abandoned {
                error: error.to_owned(),
            },
        }
    }
}

enum Command {
    Record(OwnedRecord),
    
    Flush(tokio::sync::oneshot::Sender<Result<(), SinkError>>),
    
    
    Shutdown(Option<Terminal>),
}

enum Ingest {
    Continue,
    Terminal(Terminal),
}

enum Terminal {
    Disposition(Value),
    Cancelled,
    Failed(String),
    #[cfg(test)]
    Interrupted(String),
}


struct TrackedCall {
    record: Value,
    input_hash: String,
}



struct Writer {
    identity: RunIdentity,
    sink: Arc<dyn EventSink>,
    terminal_write: TerminalWrite,
    run: Value,
    step: Option<Value>,
    step_announced: bool,
    text: String,
    thought: String,
    assistant: Option<Value>,
    tool_calls: HashMap<String, TrackedCall>,
    last_finish: String,
    pending_terminal: Option<Terminal>,
    finished: Option<RunTerminal>,
    failure: Option<SinkError>,
    live_text: String,
    live_tokens: Option<Value>,
    live_text_deadline: Option<tokio::time::Instant>,
    live_thought: String,
    live_thought_tokens: Option<Value>,
    live_thought_deadline: Option<tokio::time::Instant>,
    last_progress: HashMap<String, tokio::time::Instant>,
    
    last_stamp_ms: i64,
    
    started_at_ms: i64,
    
    step_started_ms: i64,
    
    summary: Option<String>,
}

impl Writer {
    fn new(identity: RunIdentity, sink: Arc<dyn EventSink>, terminal_write: TerminalWrite) -> Self {
        let mut run = identity.document.clone();
        if !run.is_object() {
            run = json!({});
        }
        run["id"] = json!(identity.run_id);
        run["sessionId"] = json!(identity.session_id);
        run["status"] = json!("running");
        run["completedAt"] = Value::Null;
        if !run["metadata"].is_object() {
            run["metadata"] = json!({});
        }
        
        let started_at_ms = match run["startedAt"].as_str().and_then(parse_instant_ms) {
            Some(started) => started,
            None => {
                let started = chrono::Utc::now().timestamp_millis();
                run["startedAt"] = json!(instant(started));
                started
            }
        };
        Self {
            identity,
            sink,
            terminal_write,
            run,
            step: None,
            step_announced: false,
            text: String::new(),
            thought: String::new(),
            assistant: None,
            tool_calls: HashMap::new(),
            last_finish: "stop".to_owned(),
            pending_terminal: None,
            finished: None,
            failure: None,
            live_text: String::new(),
            live_tokens: None,
            live_text_deadline: None,
            live_thought: String::new(),
            live_thought_tokens: None,
            live_thought_deadline: None,
            last_progress: HashMap::new(),
            last_stamp_ms: started_at_ms,
            started_at_ms,
            step_started_ms: started_at_ms,
            summary: None,
        }
    }

    
    
    fn stamp(&mut self) -> String {
        let now = chrono::Utc::now().timestamp_millis();
        let ms = now.max(self.last_stamp_ms + 1);
        self.last_stamp_ms = ms;
        instant(ms)
    }

    async fn run(mut self, mut receiver: mpsc::Receiver<Command>) -> WriterReport {
        if let Err(error) = self.announce_opening().await {
            self.fail(error);
            self.sink
                .close_live(&self.identity.session_id, &self.identity.run_id);
            return WriterReport {
                finished: self.finished,
                error: self.failure,
            };
        }
        loop {
            let Some(command) = self.next_command(&mut receiver).await else {
                self.close_out(None).await;
                break;
            };
            match command {
                Command::Shutdown(terminal) => {
                    self.close_out(terminal).await;
                    break;
                }
                Command::Record(record) => match self.ingest(record).await {
                    Ok(Ingest::Continue) => {}
                    Ok(Ingest::Terminal(terminal)) => {
                        if self.observe_terminal(terminal).await {
                            break;
                        }
                    }
                    Err(error) => {
                        self.fail(error);
                        break;
                    }
                },
                Command::Flush(reply) => {
                    let flushed = self.flush().await;
                    if let Err(error) = &flushed {
                        self.fail(error.clone());
                    }
                    let failed = flushed.is_err();
                    let _ = reply.send(flushed);
                    if failed {
                        break;
                    }
                }
            }
            self.flush_live_if_due();
        }
        WriterReport {
            finished: self.finished,
            error: self.failure,
        }
    }

    
    async fn announce_opening(&mut self) -> Result<(), SinkError> {
        let opening = self.identity.opening.clone();
        let resumed = opening.as_ref().is_some_and(|opening| opening.resumed);
        let message = opening.and_then(|opening| opening.message);
        let run = self.run.clone();
        let mut objects = Vec::new();
        if let Some(message) = message {
            self.publish(json!({"type": "message", "message": live_message(&message)}));
            if let Some(entity) = self.entity("runtime.message", message) {
                objects.push(entity);
            }
        }
        if let Some(entity) = self.entity("runtime.run", run.clone()) {
            objects.push(entity);
        }
        self.publish(json!({
            "type": if resumed { "run_resumed" } else { "run_started" },
            "run": live_run(&run),
        }));
        self.append(objects).await
    }

    
    
    
    
    async fn observe_terminal(&mut self, terminal: Terminal) -> bool {
        match self.terminal_write {
            #[cfg(test)]
            TerminalWrite::Recorder => {
                if let Err(error) = self.settle(terminal).await {
                    self.fail(error);
                }
                true
            }
            TerminalWrite::Caller => {
                self.pending_terminal = Some(terminal);
                false
            }
        }
    }

    
    async fn close_out(&mut self, terminal: Option<Terminal>) {
        if self.finished.is_some() {
            return;
        }
        match self.terminal_write {
            #[cfg(test)]
            TerminalWrite::Recorder => {
                let terminal = terminal.unwrap_or_else(|| {
                    Terminal::Interrupted("run ended without a terminal event".into())
                });
                if let Err(error) = self.settle(terminal).await {
                    self.fail(error);
                }
            }
            TerminalWrite::Caller => match terminal.or_else(|| self.pending_terminal.take()) {
                Some(terminal) => {
                    if let Err(error) = self.settle(terminal).await {
                        self.fail(error);
                    }
                }
                None => {
                    self.flush_live();
                    let now = self.stamp();
                    let partial: Option<Value> = self.partial_message(&now);
                    if let Some(message) = partial {
                        self.publish(json!({"type": "message", "message": live_message(&message)}));
                        if let Err(error) = self.append_entity("runtime.message", message).await {
                            self.fail(error);
                        }
                    }
                    self.sink
                        .close_live(&self.identity.session_id, &self.identity.run_id);
                }
            },
        }
    }

    fn fail(&mut self, error: SinkError) {
        tracing::error!(
            event = "session.record_failed",
            session_id = %self.identity.session_id,
            run_id = %self.identity.run_id,
            error = %error,
            "Run recorder stopped persisting this run"
        );
        self.failure = Some(error);
    }

    
    async fn next_command(&mut self, receiver: &mut mpsc::Receiver<Command>) -> Option<Command> {
        let Some(deadline) = self.next_live_deadline() else {
            return receiver.recv().await;
        };
        match tokio::time::timeout_at(deadline, receiver.recv()).await {
            Ok(command) => command,
            Err(_) => {
                self.flush_live();
                receiver.recv().await
            }
        }
    }

    fn next_live_deadline(&self) -> Option<tokio::time::Instant> {
        match (self.live_text_deadline, self.live_thought_deadline) {
            (Some(text), Some(thought)) => Some(text.min(thought)),
            (text, thought) => text.or(thought),
        }
    }

    fn flush_live_if_due(&mut self) {
        let now = tokio::time::Instant::now();
        let due = [self.live_text_deadline, self.live_thought_deadline]
            .into_iter()
            .flatten()
            .any(|deadline| deadline <= now);
        if due {
            self.flush_live();
        }
    }

    

    async fn ingest(&mut self, record: OwnedRecord) -> Result<Ingest, SinkError> {
        match record {
            OwnedRecord::Event { event } => self.ingest_event(event).await,
            OwnedRecord::RuntimeReminder { content } => {
                self.append_runtime_reminder(&content).await?;
                Ok(Ingest::Continue)
            }
            OwnedRecord::ToolResult {
                tool_call_id,
                is_error,
                result,
            } => {
                self.flush_live();
                self.ingest_tool_result(&tool_call_id, is_error, result)
                    .await?;
                Ok(Ingest::Continue)
            }
            OwnedRecord::Abandoned { error } => Ok(Ingest::Terminal(Terminal::Failed(error))),
        }
    }

    async fn ingest_event(&mut self, event: Value) -> Result<Ingest, SinkError> {
        let kind = event["type"].as_str().unwrap_or_default().to_owned();
        
        match kind.as_str() {
            "text-delta" => self.flush_live_thought(),
            "reasoning-delta" => self.flush_live_text(),
            _ => self.flush_live(),
        }
        match kind.as_str() {
            "step-started" => {
                let index = self.event_step(&event);
                self.ensure_step(index);
                self.publish_step_started();
            }
            "context-request" => {
                let index = self.event_step(&event);
                self.ensure_step(index);
            }
            "text-delta" => {
                let index = self.event_step(&event);
                self.ensure_step(index);
                self.push_text_delta(&event);
            }
            "reasoning-delta" => {
                let index = self.event_step(&event);
                self.ensure_step(index);
                self.push_thought_delta(&event);
            }
            "user-guidance" => {
                let message = &event["message"];
                self.append_entity("runtime.message", message.clone()).await?;
                self.publish(json!({"type":"message","message":live_message(message)}));
            }
            "assistant-message" => {
                let index = self.event_step(&event);
                self.ensure_step(index);
                self.push_assistant_message(&event).await?;
            }
            "usage" => {
                if let Some(usage) = event.get("usage").filter(|value| value.is_object()) {
                    self.record_step_usage(usage.clone());
                }
            }
            "execution-status" => self.publish_execution_status(&event),
            "presentation-reviewed" => self.run["metadata"]["presentation"] = event["presentation"].clone(),
            "retry_status" => self.publish_retry_status(&event["retry"]),
            "step-restarted" => {
                let index = self.event_step(&event);
                self.ensure_step(index);
                self.text.clear();
                self.thought.clear();
                self.assistant = None;
                self.live_text.clear();
                self.live_thought.clear();
                self.live_tokens = None;
                self.live_thought_tokens = None;
                self.live_text_deadline = None;
                self.live_thought_deadline = None;
                self.publish_retry_status(&restart_retry(&event));
            }
            "tool-call" => {
                let index = self.event_step(&event);
                self.ensure_step(index);
                self.push_tool_call(&event).await?;
            }
            "tool-progress" => self.publish_tool_progress(&event),
            "finish" => {
                self.last_finish = event["finishReason"].as_str().unwrap_or("stop").to_owned();
            }
            "step-completed" => {
                let now = self.stamp();
                if let Some(step) = self.step.as_mut() {
                    step["status"] = json!("completed");
                    step["completedAt"] = json!(now);
                    step["finishedAt"] = json!(now);
                    step["durationMs"] = elapsed_ms(self.step_started_ms, self.last_stamp_ms);
                    step["finishReason"] = json!(self.last_finish);
                    if !step["metadata"].is_object() {
                        step["metadata"] = json!({});
                    }
                    step["metadata"]["thought"] = json!(self.thought);
                }
                self.push_step().await?;
            }
            "done" => {
                return Ok(Ingest::Terminal(Terminal::Disposition(
                    event["disposition"].clone(),
                )));
            }
            "cancelled" => return Ok(Ingest::Terminal(Terminal::Cancelled)),
            "error" => {
                let error = event["error"]
                    .as_str()
                    .filter(|error| !error.is_empty())
                    .unwrap_or("agent loop failed")
                    .to_owned();
                return Ok(Ingest::Terminal(Terminal::Failed(error)));
            }
            _ => {}
        }
        Ok(Ingest::Continue)
    }

    fn event_step(&self, event: &Value) -> u64 {
        event["step"]
            .as_u64()
            .or_else(|| self.step.as_ref().and_then(|step| step["index"].as_u64()))
            .unwrap_or(1)
    }

    fn ensure_step(&mut self, index: u64) {
        if self.step.as_ref().and_then(|step| step["index"].as_u64()) == Some(index) {
            return;
        }
        self.flush_live();
        let now = self.stamp();
        self.step_started_ms = self.last_stamp_ms;
        self.run["currentStep"] = json!(index);
        let model = self
            .identity
            .model
            .clone()
            .map(Value::String)
            .unwrap_or(Value::Null);
        self.step = Some(json!({
            "id": format!("stp_{}", uuid::Uuid::new_v4().simple()),
            "runId": self.identity.run_id,
            "sessionId": self.identity.session_id,
            "index": index,
            "status": "running",
            "model": model,
            "startedAt": now,
            "finishedAt": Value::Null,
            "durationMs": Value::Null,
            "completedAt": Value::Null,
            "finishReason": Value::Null,
            "metadata": {"engine": "rust"},
        }));
        self.step_announced = false;
        self.text.clear();
        self.thought.clear();
        self.assistant = None;
    }

    
    fn record_step_usage(&mut self, usage: Value) {
        let Some(step) = self.step.as_mut() else {
            return;
        };
        if !step["metadata"].is_object() {
            step["metadata"] = json!({});
        }
        step["metadata"]["usage"] = usage.clone();
        let step_id = step["id"].clone();
        self.publish(json!({
            "type": "usage",
            "runId": self.identity.run_id,
            "stepId": step_id,
            "usage": usage,
        }));
    }

    
    fn publish_execution_status(&mut self, event: &Value) {
        let Some(phase) = event["phase"].as_str().filter(|phase| !phase.is_empty()) else {
            return;
        };
        let mut execution = json!({"phase": phase});
        for field in ["resource", "queuedAt", "startedAt", "deadline"] {
            let value = match event.get(field) {
                Some(Value::String(text)) => Some(json!(text)),
                Some(Value::Number(number)) => number
                    .as_i64()
                    .and_then(chrono::DateTime::from_timestamp_millis)
                    .map(|time| json!(time.to_rfc3339_opts(chrono::SecondsFormat::Millis, true))),
                _ => None,
            };
            if let Some(value) = value {
                execution[field] = value;
            }
        }
        self.run["execution"] = execution.clone();
        self.publish(json!({
            "type": "execution_status",
            "runId": self.identity.run_id,
            "execution": execution,
        }));
    }

    fn publish_retry_status(&mut self, retry: &Value) {
        let Some(step_id) = self.current_step_id() else {
            return;
        };
        self.publish(json!({
            "type": "retry_status",
            "runId": self.identity.run_id,
            "stepId": step_id,
            "retry": retry,
        }));
    }

    fn publish_step_started(&mut self) {
        if self.step_announced {
            return;
        }
        let Some(step) = self.step.clone() else {
            return;
        };
        self.step_announced = true;
        self.publish(json!({"type": "step_started", "step": live_step(&step)}));
    }

    fn current_step_id(&self) -> Option<String> {
        self.step
            .as_ref()
            .and_then(|step| step["id"].as_str())
            .map(str::to_owned)
    }

    fn push_text_delta(&mut self, event: &Value) {
        let delta = event["delta"].as_str().unwrap_or_default();
        self.text.push_str(delta);
        self.live_text.push_str(delta);
        if let Some(tokens) = token_counter(&event["outputTokens"]) {
            self.live_tokens = Some(tokens);
        }
        if self.live_text.len() >= LIVE_TEXT_BYTES {
            self.flush_live_text();
        } else {
            self.live_text_deadline
                .get_or_insert_with(|| tokio::time::Instant::now() + live_delta_window());
        }
    }

    
    
    fn push_thought_delta(&mut self, event: &Value) {
        let delta = event["delta"].as_str().unwrap_or_default();
        self.thought.push_str(delta);
        self.live_thought.push_str(delta);
        if let Some(tokens) = token_counter(&event["thinkingTokens"]) {
            self.live_thought_tokens = Some(tokens);
        }
        while let Some(index) = self.live_thought.find('\n') {
            let line: String = self.live_thought.drain(..=index).collect();
            self.publish_thought(&line);
        }
        if self.live_thought.len() >= LIVE_THOUGHT_BYTES {
            let line = std::mem::take(&mut self.live_thought);
            self.publish_thought(&line);
        } else if !self.live_thought.is_empty() {
            self.live_thought_deadline
                .get_or_insert_with(|| tokio::time::Instant::now() + live_thought_window());
        }
    }

    fn publish_thought(&mut self, delta: &str) {
        let Some(step_id) = self.current_step_id() else {
            return;
        };
        let mut chunk = json!({
            "type": "thought_delta",
            "runId": self.identity.run_id,
            "stepId": step_id,
            "delta": delta,
        });
        if self.live_thought.is_empty()
            && let Some(tokens) = self.live_thought_tokens.take()
        {
            chunk["thinkingTokens"] = tokens;
        }
        self.publish(chunk);
    }

    fn flush_live_text(&mut self) {
        self.live_text_deadline = None;
        if self.live_text.is_empty() {
            return;
        }
        let Some(step_id) = self.current_step_id() else {
            self.live_text.clear();
            return;
        };
        let delta = std::mem::take(&mut self.live_text);
        let tokens = self.live_tokens.take();
        let mut chunk = json!({
            "type": "message_delta",
            "runId": self.identity.run_id,
            "stepId": step_id,
            "delta": delta,
        });
        if let Some(tokens) = tokens {
            chunk["outputTokens"] = tokens;
        }
        self.publish(chunk);
    }

    fn flush_live_thought(&mut self) {
        self.live_thought_deadline = None;
        if !self.live_thought.is_empty() {
            let line = std::mem::take(&mut self.live_thought);
            self.publish_thought(&line);
        }
    }

    fn flush_live(&mut self) {
        self.flush_live_text();
        self.flush_live_thought();
    }

    async fn push_assistant_message(&mut self, event: &Value) -> Result<(), SinkError> {
        let Some(step_id) = self.current_step_id() else {
            return Ok(());
        };
        if self.assistant.is_some() {
            return Ok(());
        }
        let now = self.stamp();
        let message = event.get("message").cloned().unwrap_or(Value::Null);
        let parts = message["content"].as_array().cloned().unwrap_or_default();
        let text: String = parts
            .iter()
            .filter(|part| part["type"] == "text")
            .filter_map(|part| part["text"].as_str())
            .collect();
        self.text.clone_from(&text);
        
        self.summary = result_summary(&text);
        let assistant = json!({
            "id": format!("msg_{}", uuid::Uuid::new_v4().simple()),
            "sessionId": self.identity.session_id,
            "runId": self.identity.run_id,
            "stepId": step_id,
            "role": "assistant",
            "content": text,
            "metadata": {"engine": "rust", "thought": self.thought, "rustMessage": message},
            "createdAt": now,
        });
        self.assistant = Some(assistant.clone());
        let mut objects = Vec::new();
        if let Some(entity) = self.entity("runtime.message", assistant.clone()) {
            objects.push(entity);
        }
        
        for part in &parts {
            let Some((model_id, tool_name, input)) = tool_part(part) else {
                continue;
            };
            let (record, _) = self.track_tool_call(&model_id, &tool_name, input, &now);
            if let Some(entity) = self.entity("runtime.tool_call", record) {
                objects.push(entity);
            }
        }
        self.append(objects).await?;
        self.publish(json!({"type": "message", "message": live_message(&assistant)}));
        Ok(())
    }

    
    
    
    
    
    
    
    
    
    
    fn track_tool_call(
        &mut self,
        model_id: &str,
        tool_name: &str,
        input: Value,
        now: &str,
    ) -> (Value, bool) {
        let step_id = self.current_step_id().unwrap_or_default();
        let class = self.identity.tools.get(tool_name);
        let input_hash = args_hash(&input);
        
        let tracked_id = self
            .tool_calls
            .get(model_id)
            .filter(|call| {
                call.input_hash == input_hash
                    && call.record["stepId"].as_str().unwrap_or_default() == step_id.as_str()
            })
            .and_then(|call| call.record["id"].as_str())
            .map(str::to_owned);
        let changed = tracked_id.is_none();
        let id = tracked_id.unwrap_or_else(|| format!("tc_{}", uuid::Uuid::new_v4().simple()));
        let record = json!({
            "id": id,
            "sessionId": self.identity.session_id,
            "runId": self.identity.run_id,
            "stepId": step_id,
            "modelToolCallId": model_id,
            "toolId": tool_name,
            "category": class.map(|class| class.category.as_str()).unwrap_or("context"),
            "mutability": class.map(|class| class.mutability.as_str()).unwrap_or("read"),
            "argsHash": input_hash,
            "inputSummary": summarize_input(&input),
            "inputRef": input,
            "outputSummary": Value::Null,
            "outputRef": Value::Null,
            "status": "running",
            "permissionDecisionId": Value::Null,
            "startedAt": now,
            "endedAt": Value::Null,
            "error": Value::Null,
        });
        if changed {
            let input_hash = record["argsHash"].as_str().unwrap_or_default().to_owned();
            self.tool_calls.insert(
                model_id.to_owned(),
                TrackedCall {
                    record: slim_tool_record(&record),
                    input_hash,
                },
            );
        }
        (record, changed)
    }

    async fn push_tool_call(&mut self, event: &Value) -> Result<(), SinkError> {
        let model_id = event["toolCallId"].as_str().unwrap_or_default();
        let tool_name = event["toolName"].as_str().unwrap_or_default();
        if model_id.is_empty() || tool_name.is_empty() {
            return Ok(());
        }
        if self.current_step_id().is_none() {
            return Ok(());
        }
        let now = self.stamp();
        let input = event.get("input").cloned().unwrap_or(Value::Null);
        let (record, changed) = self.track_tool_call(model_id, tool_name, input, &now);
        if changed {
            if let Some(entity) = self.entity("runtime.tool_call", record.clone()) {
                self.append(vec![entity]).await?;
            }
        }
        self.publish(json!({
            "type": "tool_call",
            "runId": self.identity.run_id,
            "stepId": record["stepId"],
            "toolCall": slim_tool_record(&record),
        }));
        Ok(())
    }

    async fn ingest_tool_result(
        &mut self,
        tool_call_id: &str,
        is_error: bool,
        result: Value,
    ) -> Result<(), SinkError> {
        if tool_call_id.is_empty() {
            return Ok(());
        }
        let now = self.stamp();
        let mut record = match self.tool_calls.get(tool_call_id) {
            Some(call) => call.record.clone(),
            None => {
                let step_id = self.current_step_id().unwrap_or_default();
                json!({
                    "id": format!("tc_{}", uuid::Uuid::new_v4().simple()),
                    "sessionId": self.identity.session_id,
                    "runId": self.identity.run_id,
                    "stepId": step_id,
                    "modelToolCallId": tool_call_id,
                    "toolId": "",
                    "category": "context",
                    "mutability": "read",
                    "argsHash": args_hash(&Value::Null),
                    "inputSummary": "",
                    "inputRef": Value::Null,
                    "outputSummary": Value::Null,
                    "outputRef": Value::Null,
                    "status": "running",
                    "permissionDecisionId": Value::Null,
                    "startedAt": now,
                    "endedAt": Value::Null,
                    "error": Value::Null,
                })
            }
        };
        let step_id = record["stepId"].as_str().unwrap_or_default().to_owned();
        let status = tool_status(&result, is_error);
        record["status"] = json!(status);
        record["endedAt"] = json!(now);
        record["outputSummary"] = json!(summarize_output(&result));
        record["outputRef"] = result.clone();
        record["error"] = if is_error {
            json!(summarize_output(&result))
        } else {
            Value::Null
        };
        let tool_message = json!({
            "id": format!("msg_tool_{}_{}", self.identity.run_id, tool_call_id),
            "sessionId": self.identity.session_id,
            "runId": self.identity.run_id,
            "stepId": step_id,
            "role": "tool",
            "content": summarize_json(&result),
            "createdAt": now,
            "metadata": {
                "engine": "rust",
                "modelToolCallId": tool_call_id,
                "rustMessage": {
                    "role": "tool",
                    "content": [{
                        "type": "tool-result",
                        "toolCallId": tool_call_id,
                        "output": persisted_tool_output(&result),
                        "isError": is_error,
                    }],
                },
            },
        });
        let mut objects = Vec::new();
        if let Some(entity) = self.entity("runtime.tool_call", record.clone()) {
            objects.push(entity);
        }
        if let Some(entity) = self.entity("runtime.message", tool_message) {
            objects.push(entity);
        }
        self.append(objects).await?;
        self.tool_calls.insert(
            tool_call_id.to_owned(),
            TrackedCall {
                record: slim_tool_record(&record),
                input_hash: record["argsHash"].as_str().unwrap_or_default().to_owned(),
            },
        );
        let live = json!({
            "type": "tool_result",
            "runId": self.identity.run_id,
            "stepId": step_id,
            "toolCall": slim_tool_record(&record),
        });
        self.publish(json!({
            "type": "tool_call",
            "runId": self.identity.run_id,
            "stepId": step_id,
            "toolCall": slim_tool_record(&record),
        }));
        self.publish(live);
        Ok(())
    }

    
    async fn push_step(&mut self) -> Result<(), SinkError> {
        let Some(step) = self.step.clone() else {
            return Ok(());
        };
        if let Some(entity) = self.entity("runtime.step", step.clone()) {
            self.append(vec![entity]).await?;
        }
        let mut event = json!({"type": "step_completed", "step": live_step(&step)});
        if let Some(usage) = self.record_context_usage(&step).await {
            event["contextUsage"] = usage;
        }
        self.publish(event);
        Ok(())
    }

    async fn record_context_usage(&self, step: &Value) -> Option<Value> {
        let usage = &step["metadata"]["usage"];
        
        
        if usage["providerRequestCount"]
            .as_u64()
            .is_some_and(|count| count > 1)
        {
            return None;
        }
        let total = usage["inputTokens"]
            .as_u64()
            .filter(|count| *count > 0 && *count <= 9_007_199_254_740_991)?;
        let measured_at = step["completedAt"].as_str()?;
        let snapshot = json!({
            "version": 1,
            "source": "provider",
            "stepId": step["id"].as_str()?,
            "modelId": step["model"],
            "total": total,
            "limit": self.run["metadata"]["contextLimit"].as_u64().filter(|limit| *limit > 0),
            "measuredAt": measured_at,
            "composition": {
                "version": 2,
                "total": total,
                "messages": total,
                "tools": 0,
                "mcp": 0,
                "skills": 0,
                "system": 0,
                "measuredAt": measured_at,
            },
        });
        match self
            .sink
            .record_context_usage(&self.identity.session_id, &self.identity.run_id, snapshot)
            .await
        {
            Ok(usage) => usage,
            Err(error) => {
                tracing::warn!(
                    event = "session.context_usage_write_failed",
                    session_id = %self.identity.session_id,
                    run_id = %self.identity.run_id,
                    error = %error,
                    "Could not update the session's measured context usage"
                );
                None
            }
        }
    }

    fn publish_tool_progress(&mut self, event: &Value) {
        let tool_call_id = event["toolCallId"].as_str().unwrap_or_default();
        if tool_call_id.is_empty() {
            return;
        }
        let now = tokio::time::Instant::now();
        let window = std::time::Duration::from_millis(LIVE_PROGRESS_MS);
        if self
            .last_progress
            .get(tool_call_id)
            .is_some_and(|last| now.duration_since(*last) < window)
        {
            return;
        }
        self.last_progress.insert(tool_call_id.to_owned(), now);
        self.publish(json!({
            "type": "tool_progress",
            "runId": self.identity.run_id,
            "stepId": self.current_step_id(),
            "toolCallId": tool_call_id,
            "progress": event["progress"].clone(),
        }));
    }

    

    async fn settle(&mut self, terminal: Terminal) -> Result<(), SinkError> {
        let now = self.stamp();
        let finished_at_ms = self.last_stamp_ms;
        let (status, reason, disposition_summary) = outcome(&terminal);
        let thought = self.thought.clone();
        let last_finish = self.last_finish.clone();
        let partial = if status == "completed" {
            None
        } else {
            self.partial_message(&now)
        };
        
        let summary = partial
            .as_ref()
            .and_then(|message| message["content"].as_str())
            .and_then(result_summary)
            .or_else(|| self.summary.clone());
        let mut objects = Vec::new();
        let mut terminal_step = None;
        if let Some(step) = self.step.as_mut() {
            let step_status = match status {
                "failed" | "interrupted" | "cancelled" => status,
                _ => "completed",
            };
            
            let previous_finish = step["finishedAt"]
                .as_str()
                .filter(|finished| !finished.is_empty())
                .map(str::to_owned);
            let step_finished = previous_finish.as_deref().unwrap_or(&now);
            let step_finished_ms = parse_instant_ms(step_finished).unwrap_or(finished_at_ms);
            step["status"] = json!(step_status);
            step["completedAt"] = json!(step_finished);
            step["finishedAt"] = json!(step_finished);
            step["durationMs"] = elapsed_ms(self.step_started_ms, step_finished_ms);
            step["finishReason"] = json!(last_finish);
            if !step["metadata"].is_object() {
                step["metadata"] = json!({});
            }
            step["metadata"]["thought"] = json!(thought);
            let step = step.clone();
            if previous_finish.is_none() {
                terminal_step = Some(step.clone());
            }
            if let Some(entity) = self.entity("runtime.step", step) {
                objects.push(entity);
            }
        }
        if let Some(partial) = partial {
            if let Some(entity) = self.entity("runtime.message", partial) {
                objects.push(entity);
            }
        }
        let mut document = self.run.clone();
        document["status"] = json!(status);
        document["completedAt"] = json!(now);
        document["stopReason"] = json!(reason);
        document["finishedAt"] = json!(now);
        document["durationMs"] = elapsed_ms(self.started_at_ms, finished_at_ms);
        document["resultSummary"] = summary.map(Value::String).unwrap_or(Value::Null);
        if let Some(entity) = self.entity("runtime.run", document.clone()) {
            objects.push(entity);
        }
        self.append(objects).await?;
        self.flush_live();
        let mut chunk = if status == "failed" || status == "blocked" {
            json!({
                "type": "run_failed",
                "run": live_run(&document),
                "error": disposition_summary.unwrap_or_else(|| reason.to_owned()),
            })
        } else {
            let mut chunk = json!({"type": "run_completed", "run": live_run(&document)});
            if let Some(message) = &self.assistant {
                chunk["message"] = live_message(message);
            }
            chunk
        };
        if let Some(step) = terminal_step
            && let Some(usage) = self.record_context_usage(&step).await
        {
            chunk["contextUsage"] = usage;
        }
        self.publish(chunk);
        self.sink
            .close_live(&self.identity.session_id, &self.identity.run_id);
        self.finished = Some(RunTerminal {
            status: status.to_owned(),
            reason: reason.to_owned(),
        });
        Ok(())
    }

    
    fn partial_message(&self, now: &str) -> Option<Value> {
        if self.assistant.is_some() || self.text.is_empty() {
            return None;
        }
        let step_id = self.current_step_id();
        Some(json!({
            "id": format!("msg_partial_{}_{}", self.identity.run_id, step_id.clone().unwrap_or_default()),
            "sessionId": self.identity.session_id,
            "runId": self.identity.run_id,
            "stepId": step_id,
            "role": "assistant",
            "content": self.text,
            "metadata": {"engine": "rust", "thought": self.thought, "partial": true},
            "createdAt": now,
        }))
    }

    

    async fn append_runtime_reminder(&mut self, content: &str) -> Result<(), SinkError> {
        let created_at = self.stamp();
        let message = json!({
            "id": format!("runtime-reminder:{}", self.identity.run_id),
            "sessionId": self.identity.session_id,
            "runId": self.identity.run_id,
            "stepId": self.current_step_id(),
            "role": "system",
            "content": content,
            "metadata": {
                "source": "runtime_reminder",
                "rustMessage": super::context::runtime_reminder_message(content),
            },
            "createdAt": created_at,
        });
        self.append_entity("runtime.message", message).await
    }

    async fn append(&mut self, objects: Vec<Value>) -> Result<(), SinkError> {
        if objects.is_empty() {
            return Ok(());
        }
        for batch in history_batches(objects) {
            self.sink
                .append_entities(&self.identity.session_id, batch)
                .await?;
        }
        Ok(())
    }

    async fn append_entity(&mut self, kind: &str, value: Value) -> Result<(), SinkError> {
        match self.entity(kind, value) {
            Some(entity) => self.append(vec![entity]).await,
            None => Ok(()),
        }
    }

    
    fn entity(&self, kind: &str, value: Value) -> Option<Value> {
        if value["id"].as_str().map_or(true, str::is_empty) {
            return None;
        }
        if value["sessionId"]
            .as_str()
            .is_some_and(|session| session != self.identity.session_id)
        {
            return None;
        }
        Some(json!({"kind": kind, "value": bound_history_value(kind, value)}))
    }

    
    
    async fn flush(&mut self) -> Result<(), SinkError> {
        self.flush_live();
        Ok(())
    }

    fn publish(&self, event: Value) {
        self.sink
            .publish(&self.identity.session_id, &self.identity.run_id, event);
    }
}




fn tool_part(part: &Value) -> Option<(String, String, Value)> {
    let id = part["toolCallId"]
        .as_str()
        .or_else(|| part["tool_use_id"].as_str())
        .or_else(|| part["id"].as_str())?;
    let name = part["toolName"]
        .as_str()
        .or_else(|| part["name"].as_str())?;
    if !matches!(part["type"].as_str(), Some("tool-call" | "tool_use")) {
        return None;
    }
    let input = part
        .get("input")
        .or_else(|| part.get("arguments"))
        .cloned()
        .unwrap_or(Value::Null);
    Some((id.to_owned(), name.to_owned(), input))
}



fn live_message(message: &Value) -> Value {
    let mut message = message.clone();
    let content = message["content"].as_str().unwrap_or_default();
    message["content"] = json!(truncate_chars(content, PREVIEW_TEXT_CHARS));
    if let Some(object) = message.get_mut("metadata").and_then(Value::as_object_mut) {
        object.insert("replayPreview".to_owned(), json!(true));
    }
    message
}

fn live_run(run: &Value) -> Value {
    let mut run = run.clone();
    let metadata = run["metadata"]
        .get("executionLease")
        .map(|lease| json!({"executionLease": lease}))
        .unwrap_or_else(|| json!({}));
    run["metadata"] = metadata;
    run
}

fn live_step(step: &Value) -> Value {
    let mut step = step.clone();
    if let Some(metadata) = step["metadata"].as_object() {
        step["metadata"] = json!({
            "engine": metadata.get("engine").cloned().unwrap_or(Value::Null),
            "thought": metadata
                .get("thought")
                .and_then(Value::as_str)
                .map(|thought| truncate_chars(thought, PREVIEW_SUMMARY_CHARS)),
            "usage": metadata.get("usage").cloned().unwrap_or(Value::Null),
        });
    }
    step
}




fn bound_history_value(kind: &str, value: Value) -> Value {
    let size = serde_json::to_vec(&value)
        .map(|bytes| bytes.len())
        .unwrap_or(0);
    if size <= HISTORY_OBJECT_BUDGET {
        return value;
    }
    let mut value = value;
    match kind {
        "runtime.tool_call" => {
            value["inputRef"] = Value::Null;
            value["outputRef"] = Value::Null;
            value["inputSummary"] = json!(truncate_chars(
                value["inputSummary"].as_str().unwrap_or_default(),
                PREVIEW_SUMMARY_CHARS
            ));
            if let Some(summary) = value["outputSummary"].as_str() {
                value["outputSummary"] = json!(truncate_chars(summary, PREVIEW_SUMMARY_CHARS));
            }
        }
        "runtime.message" => {
            let mut metadata = serde_json::Map::new();
            if let Some(model_id) = value["metadata"]["modelToolCallId"].as_str() {
                
                let part = &value["metadata"]["rustMessage"]["content"][0];
                metadata.insert("modelToolCallId".to_owned(), json!(model_id));
                metadata.insert(
                    "rustMessage".to_owned(),
                    json!({
                        "role": "tool",
                        "content": [{
                            "type": "tool-result",
                            "toolCallId": model_id,
                            "output": {"truncated": true, "preview": summarize_json(&part["output"])},
                            "isError": part["isError"].clone(),
                        }],
                    }),
                );
            } else if let Some(replay) = bounded_assistant_replay(&value) {
                metadata.insert("rustMessage".to_owned(), replay);
            }
            metadata.insert("replayPreview".to_owned(), json!(true));
            value["metadata"] = Value::Object(metadata);
            let content = value["content"].as_str().unwrap_or_default().to_owned();
            value["content"] = json!(truncate_chars(&content, PREVIEW_TEXT_CHARS));
            if let Some(object) = value.as_object_mut() {
                object.remove("contentParts");
            }
        }
        "runtime.run" => {
            let lease = value["metadata"].get("executionLease").cloned();
            value["metadata"] = match lease {
                Some(lease) => json!({"executionLease": lease}),
                None => json!({}),
            };
        }
        "runtime.step" => value["metadata"] = json!({}),
        _ => {}
    }
    let size = serde_json::to_vec(&value)
        .map(|bytes| bytes.len())
        .unwrap_or(0);
    if size <= HISTORY_OBJECT_HARD_BUDGET {
        return value;
    }
    json!({
        "id": value["id"].clone(),
        "sessionId": value["sessionId"].clone(),
        "historyStub": true,
        "originalBytes": size,
    })
}


fn history_batches(objects: Vec<Value>) -> Vec<Vec<Value>> {
    let mut batches = Vec::new();
    let mut batch = Vec::new();
    let mut bytes = 16usize;
    for object in objects {
        let size = serde_json::to_vec(&object)
            .map(|bytes| bytes.len())
            .unwrap_or(0)
            + 1;
        if !batch.is_empty()
            && (batch.len() >= MAX_HISTORY_EVENTS || bytes + size > MAX_HISTORY_BYTES)
        {
            batches.push(std::mem::take(&mut batch));
            bytes = 16;
        }
        batch.push(object);
        bytes += size;
    }
    if !batch.is_empty() {
        batches.push(batch);
    }
    batches
}

fn outcome(terminal: &Terminal) -> (&str, &str, Option<String>) {
    match terminal {
        Terminal::Disposition(disposition) => {
            let status = disposition["status"]
                .as_str()
                .filter(|status| {
                    matches!(
                        *status,
                        "completed" | "failed" | "cancelled" | "interrupted" | "blocked"
                    )
                })
                .unwrap_or("completed");
            let reason = disposition["reason"]
                .as_str()
                .filter(|reason| !reason.is_empty())
                .unwrap_or(if status == "completed" {
                    "completed"
                } else {
                    status
                });
            let summary = disposition["summary"]
                .as_str()
                .filter(|summary| !summary.trim().is_empty())
                .map(str::to_owned);
            (status, reason, summary)
        }
        Terminal::Cancelled => ("interrupted", "Rust loop cancelled.", None),
        Terminal::Failed(reason) => ("failed", reason, Some(reason.clone())),
        #[cfg(test)]
        Terminal::Interrupted(reason) => ("interrupted", reason, None),
    }
}



fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}


fn instant(ms: i64) -> String {
    chrono::DateTime::from_timestamp_millis(ms)
        .map(|time| time.to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
        .unwrap_or_else(now_iso)
}

fn parse_instant_ms(text: &str) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(text)
        .ok()
        .map(|time| time.timestamp_millis())
}


fn elapsed_ms(start_ms: i64, finished_ms: i64) -> Value {
    json!(finished_ms.saturating_sub(start_ms).max(0) as u64)
}


fn result_summary(text: &str) -> Option<String> {
    let text = text.trim();
    (!text.is_empty()).then(|| truncate_chars(text, RESULT_SUMMARY_CHARS))
}

fn live_delta_window() -> std::time::Duration {
    std::time::Duration::from_millis(LIVE_DELTA_MS)
}

fn live_thought_window() -> std::time::Duration {
    std::time::Duration::from_millis(LIVE_THOUGHT_MS)
}



fn token_counter(value: &Value) -> Option<Value> {
    value.as_u64().map(|tokens| json!(tokens))
}


fn summarize_input(value: &Value) -> String {
    let text = match value {
        Value::String(text) => text.clone(),
        Value::Object(arguments) => {
            let mut parts = Vec::with_capacity(arguments.len());
            let mut push = |key: &str, item: &Value| {
                let encoded = serde_json::to_string(item).unwrap_or_else(|_| "null".to_owned());
                parts.push(format!(
                    "{}:{}",
                    serde_json::to_string(key).unwrap_or_else(|_| "\"\"".to_owned()),
                    encoded
                ));
            };
            for key in TARGET_KEYS {
                if let Some(item) = arguments.get(key) {
                    push(key, item);
                }
            }
            for (key, item) in arguments {
                if !TARGET_KEYS.contains(&key.as_str()) {
                    push(key, item);
                }
            }
            format!("{{{}}}", parts.join(","))
        }
        other => serde_json::to_string(other).unwrap_or_else(|_| other.to_string()),
    };
    truncate_chars(&text, TOOL_SUMMARY_CHARS)
}


const SHELL_OUTPUT_SUMMARY_CHARS: usize = 12_000;

fn shell_std_streams(value: &Value) -> Option<String> {
    let stdout = value["stdout"].as_str().unwrap_or("");
    let stderr = value["stderr"].as_str().unwrap_or("");
    let output = value["output"].as_str().unwrap_or("");
    if stdout.is_empty() && stderr.is_empty() && output.is_empty() {
        return None;
    }
    let mut text = String::new();
    if !stdout.is_empty() {
        text.push_str(stdout);
    }
    if !stderr.is_empty() {
        if !text.is_empty() && !text.ends_with('\n') {
            text.push('\n');
        }
        text.push_str(stderr);
    }
    if text.is_empty() {
        text.push_str(output);
    }
    Some(text)
}

fn summarize_output(result: &Value) -> String {
    if let Some(text) = shell_std_streams(result).or_else(|| shell_std_streams(&result["result"])) {
        return truncate_chars(&text, SHELL_OUTPUT_SUMMARY_CHARS);
    }
    match result["displaySummary"].as_str() {
        Some(summary) => truncate_chars(summary, TOOL_SUMMARY_CHARS),
        None => summarize_json(result),
    }
}


const TARGET_KEYS: [&str; 9] = [
    "path",
    "file_path",
    "command",
    "query",
    "pattern",
    "url",
    "name",
    "skillId",
    "subject",
];


fn slim_tool_record(record: &Value) -> Value {
    let mut slim = record.clone();
    slim["inputRef"] = Value::Null;
    slim["outputRef"] = Value::Null;
    slim
}


fn persisted_tool_output(result: &Value) -> Value {
    
    
    
    if result["type"] == "content"
        && let Some(items) = result["value"].as_array()
        && items.iter().any(|part| part["type"] != "text")
    {
        let kept: Vec<Value> = items
            .iter()
            .map(|part| {
                let mut part = part.clone();
                if part["type"] == "text"
                    && let Some(text) = part["text"].as_str()
                {
                    part["text"] = json!(truncate_chars(text, PERSISTED_TOOL_OUTPUT_CHARS));
                }
                part
            })
            .collect();
        return json!({"type": "content", "value": kept});
    }
    let text = match result {
        Value::String(text) => text.clone(),
        other => serde_json::to_string(other).unwrap_or_else(|_| other.to_string()),
    };
    let chars = text.chars().count();
    if chars <= PERSISTED_TOOL_OUTPUT_CHARS {
        return result.clone();
    }
    json!({
        "truncated": true,
        "chars": chars,
        "preview": truncate_chars(&text, PERSISTED_TOOL_OUTPUT_CHARS),
    })
}


fn bounded_assistant_replay(message: &Value) -> Option<Value> {
    let canonical = &message["metadata"]["rustMessage"];
    if canonical["role"].as_str() != Some("assistant") {
        return None;
    }
    let parts = canonical["content"].as_array()?;
    let calls: Vec<Value> = parts
        .iter()
        .filter(|part| matches!(part["type"].as_str(), Some("tool-call" | "tool_use")))
        .map(|part| {
            let mut part = part.clone();
            if let Some(input) = part.get("input")
                && serde_json::to_vec(input)
                    .map(|bytes| bytes.len())
                    .unwrap_or(0)
                    > PREVIEW_SUMMARY_CHARS
            {
                part["input"] = json!({
                    "truncated": true,
                    "preview": summarize_input(input),
                });
            }
            part
        })
        .collect();
    if calls.is_empty() {
        return None;
    }
    Some(json!({"role": "assistant", "content": calls}))
}

fn tool_status(result: &Value, is_error: bool) -> &'static str {
    match result["outcome"].as_str() {
        Some("completed") => return "completed",
        Some("failed") => return "failed",
        Some("denied") => return "denied",
        Some("blocked") => return "blocked",
        Some("compacted") => return "compacted",
        Some("cancelled") => return "cancelled",
        _ => {}
    }
    if !is_error {
        return "completed";
    }
    match result["code"].as_str() {
        Some("TOOL_NOT_ALLOWED" | "READ_ONLY_SESSION" | "PERMISSION_DENIED") => "denied",
        _ => "failed",
    }
}


fn restart_retry(event: &Value) -> Value {
    let reason = match event["reason"].as_str() {
        Some("invalid_tool_arguments" | "upstream") => "upstream",
        Some("rate_limit") => "rate_limit",
        _ => "network",
    };
    json!({
        "reason": reason,
        "phase": "waiting",
        "group": 1,
        "attempt": event["attempt"].as_u64().unwrap_or(1),
        "maxRetries": event["maxRetries"].as_u64().unwrap_or(0),
        "nextRetryAt": Value::Null,
        "error": match event["error"].as_str() {
            Some(error) if !error.is_empty() => json!(error),
            _ => json!("Rust runtime recovered an interrupted model request."),
        },
    })
}

fn summarize_json(value: &Value) -> String {
    let text = match value {
        Value::String(text) => text.clone(),
        other => serde_json::to_string(other).unwrap_or_else(|_| other.to_string()),
    };
    truncate_chars(&text, TOOL_SUMMARY_CHARS)
}


fn args_hash(value: &Value) -> String {
    let bytes = serde_json::to_vec(value).unwrap_or_default();
    let mut digest = Sha256::digest(&bytes);
    let mut hex = String::with_capacity(64);
    for byte in digest.iter_mut() {
        hex.push(char::from_digit((*byte >> 4) as u32, 16).expect("nibble"));
        hex.push(char::from_digit((*byte & 0xf) as u32, 16).expect("nibble"));
    }
    hex
}

fn truncate_chars(text: &str, limit: usize) -> String {
    if text.chars().count() <= limit {
        return text.to_owned();
    }
    text.chars().take(limit).collect()
}








pub(crate) struct HistorySink {
    history: Option<Arc<dyn HistoryService>>,
    router: Option<Arc<SessionShardRouter>>,
}

impl HistorySink {
    pub(crate) fn new(history: Option<Arc<dyn HistoryService>>) -> Self {
        Self { history, router: None }
    }

    pub(crate) fn with_router(mut self, router: Option<Arc<SessionShardRouter>>) -> Self {
        self.router = router;
        self
    }
}

impl EventSink for HistorySink {
    fn append_entities(
        &self,
        session_id: &str,
        objects: Vec<Value>,
    ) -> BoxFuture<'_, Result<(), SinkError>> {
        let history = self.history.clone();
        let session_id = session_id.to_owned();
        Box::pin(async move {
            let Some(history) = history else {
                return Ok(());
            };
            let bytes = serde_json::to_vec(&json!({"objects": objects}))
                .map_err(|error| SinkError::Rejected(format!("history entities: {error}")))?;
            
            let digest = Sha256::digest(&bytes);
            let mut request_id = String::from("history-append:");
            for byte in digest.iter() {
                request_id.push_str(&format!("{byte:02x}"));
            }
            history
                .command_async(session_id, request_id, "append_entities".to_owned(), bytes)
                .await
                .map(|_| ())
                .map_err(|error| SinkError::Storage(format!("history append failed: {error}")))
        })
    }

    fn record_context_usage(
        &self,
        session_id: &str,
        run_id: &str,
        usage: Value,
    ) -> BoxFuture<'_, Result<Option<Value>, SinkError>> {
        let session_id = session_id.to_owned();
        let run_id = run_id.to_owned();
        Box::pin(async move {
            let Some(router) = &self.router else {
                return Ok(None);
            };
            router
                .record_context_usage(session_id, run_id, usage)
                .await
                .map_err(|error| SinkError::Storage(error.to_string()))
        })
    }

    fn publish(&self, session_id: &str, run_id: &str, event: Value) {
        crate::live::LiveBus::shared().publish(session_id, run_id, event);
    }

    fn close_live(&self, session_id: &str, run_id: &str) {
        crate::live::LiveBus::shared().close(session_id, run_id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::jsonl::history::MinimalHistory;
    use serde_json::json;
    use std::sync::Mutex;

    #[test]
    fn summarize_output_prefers_shell_streams_over_display_summary() {
        assert_eq!(
            summarize_output(&json!({
                "stdout": "lint ok\n",
                "stderr": "",
                "exitCode": 0,
                "displaySummary": "bash (exit 0): npm run lint",
            })),
            "lint ok\n",
        );
        assert_eq!(
            summarize_output(&json!({
                "result": { "stdout": "ok", "stderr": "warn\n" },
                "displaySummary": "bash (exit 0): cmd",
            })),
            "ok\nwarn\n",
        );
        assert_eq!(
            summarize_output(&json!({ "displaySummary": "Wrote 3 files" })),
            "Wrote 3 files",
        );
    }
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use tempfile::TempDir;
    use tokio::sync::Semaphore;

    #[derive(Default)]
    struct FakeSink {
        appends: Mutex<Vec<Vec<Value>>>,
        live: Mutex<Vec<Value>>,
        closed: AtomicBool,
    }

    impl EventSink for FakeSink {
        fn append_entities(
            &self,
            _session_id: &str,
            objects: Vec<Value>,
        ) -> BoxFuture<'_, Result<(), SinkError>> {
            self.appends
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .push(objects);
            Box::pin(async { Ok(()) })
        }

        fn publish(&self, _session_id: &str, _run_id: &str, event: Value) {
            self.live
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .push(event);
        }

        fn close_live(&self, _session_id: &str, _run_id: &str) {
            self.closed.store(true, Ordering::SeqCst);
        }
    }

    impl FakeSink {
        fn batches(&self) -> Vec<Vec<Value>> {
            self.appends
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .clone()
        }

        fn entities(&self) -> Vec<Value> {
            self.batches().into_iter().flatten().collect()
        }

        fn live(&self) -> Vec<Value> {
            self.live
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .clone()
        }
    }

    
    #[derive(Default)]
    struct FailpointSink {
        operations: Mutex<Vec<&'static str>>,
        objects: Mutex<Vec<Value>>,
        appends: AtomicUsize,
        fail_at: Option<usize>,
    }

    impl FailpointSink {
        fn operations(&self) -> Vec<&'static str> {
            self.operations
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .clone()
        }

        fn objects(&self) -> Vec<Value> {
            self.objects
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .clone()
        }
    }

    impl EventSink for FailpointSink {
        fn append_entities(
            &self,
            _session_id: &str,
            objects: Vec<Value>,
        ) -> BoxFuture<'_, Result<(), SinkError>> {
            let call = self.appends.fetch_add(1, Ordering::SeqCst) + 1;
            let result = if self.fail_at == Some(call) {
                self.operations
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .push("refused");
                Err(SinkError::Storage("failpoint: append".into()))
            } else {
                self.operations
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .push("append");
                self.objects
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .extend(objects);
                Ok(())
            };
            Box::pin(async move { result })
        }
    }

    
    fn entity<'a>(entities: &'a [Value], kind: &str, id: &str) -> Option<&'a Value> {
        entities
            .iter()
            .rev()
            .find(|object| object["kind"] == kind && object["value"]["id"] == id)
            .map(|object| &object["value"])
    }

    fn entity_count(entities: &[Value], kind: &str) -> usize {
        entities
            .iter()
            .filter(|object| object["kind"] == kind)
            .count()
    }

    fn identity() -> RunIdentity {
        RunIdentity::new(
            "s_1",
            "r_1",
            json!({
                "id": "r_1",
                "sessionId": "s_1",
                "status": "queued",
                "startedAt": "2026-11-17T00:00:00.000Z",
                "completedAt": null,
                "triggerMessageId": "msg_user",
                "currentStep": 0,
                "stopReason": null,
                "model": "gpt-test",
                "metadata": {"engine": "rust", "executionLease": {"epoch": "lease-1"}},
            }),
        )
        .with_model(Some("gpt-test".into()))
    }

    fn opening_identity() -> RunIdentity {
        identity().with_opening(Some(RunOpening {
            message: Some(json!({
                "id": "msg_user",
                "sessionId": "s_1",
                "runId": "r_1",
                "role": "user",
                "content": "hello",
                "metadata": {},
                "createdAt": "2026-11-17T00:00:00.000Z",
            })),
            resumed: false,
        }))
    }

    fn record_event(recorder: &V3RunRecorder, event: Value) {
        recorder
            .record(RunRecord::Event { event: &event })
            .expect("record event");
    }

    fn corpus(recorder: &V3RunRecorder) {
        record_event(
            recorder,
            json!({"type": "step-started", "step": 1, "attempt": 1}),
        );
        record_event(
            recorder,
            json!({"type": "text-delta", "step": 1, "delta": "Hi", "outputTokens": 2}),
        );
        record_event(
            recorder,
            json!({
                "type": "assistant-message",
                "step": 1,
                "message": {"role": "assistant", "content": [
                    {"type": "text", "text": "Hi"},
                    {"type": "tool-call", "toolCallId": "call_1", "toolName": "file.read", "input": {"path": "a.txt"}},
                ]},
            }),
        );
        record_event(
            recorder,
            json!({
                "type": "tool-call",
                "step": 1,
                "toolCallId": "call_1",
                "toolName": "file.read",
                "input": {"path": "a.txt"},
            }),
        );
        let result = json!({"content": "ok"});
        recorder
            .record(RunRecord::ToolResult {
                tool_call_id: "call_1",
                is_error: false,
                result: &result,
            })
            .expect("tool result");
        record_event(
            recorder,
            json!({"type": "usage", "step": 1, "usage": {"inputTokens": 10, "outputTokens": 4}}),
        );
        record_event(recorder, json!({"type": "step-completed", "step": 1}));
        record_event(
            recorder,
            json!({
                "type": "done",
                "steps": 1,
                "disposition": {"status": "completed", "reason": "goal_completed", "summary": "done"},
            }),
        );
    }

    #[tokio::test]
    async fn a_recorded_run_appends_finalized_entities_only() {
        let sink = Arc::new(FakeSink::default());
        let recorder = V3RunRecorder::start(opening_identity(), sink.clone());
        corpus(&recorder);
        let report = recorder.close().await;
        assert_eq!(report.error, None);

        let entities = sink.entities();
        assert_eq!(entity_count(&entities, "runtime.message"), 3);
        assert_eq!(entity_count(&entities, "runtime.tool_call"), 2);
        assert_eq!(entity_count(&entities, "runtime.step"), 2);
        assert_eq!(entity_count(&entities, "runtime.run"), 2);
        assert!(
            entity_count(&entities, "runtime.event") == 0,
            "deltas and scheduling events are never appended: {entities:?}"
        );
        assert!(
            !entities.iter().any(|object| object["kind"]
                .as_str()
                .is_some_and(|kind| kind.contains("delta"))),
            "no delta entity exists: {entities:?}"
        );

        
        let batches = sink.batches();
        let sizes: Vec<usize> = batches.iter().map(Vec::len).collect();
        assert_eq!(sizes, [2, 2, 2, 1, 2], "batches: {sizes:?}");
        let kinds = |batch: &[Value]| -> Vec<String> {
            batch
                .iter()
                .map(|object| object["kind"].as_str().unwrap_or_default().to_owned())
                .collect()
        };
        assert_eq!(
            kinds(&batches[0]),
            ["runtime.message", "runtime.run"],
            "the user turn and the run document open the log"
        );
        assert_eq!(
            kinds(&batches[1]),
            ["runtime.message", "runtime.tool_call"],
            "the assistant message carries its tool calls"
        );
        assert_eq!(
            kinds(&batches[2]),
            ["runtime.tool_call", "runtime.message"],
            "a delivered tool result pairs its call with the tool message"
        );
        assert_eq!(kinds(&batches[3]), ["runtime.step"]);
        assert_eq!(
            kinds(&batches[4]),
            ["runtime.step", "runtime.run"],
            "the terminal closes with the step and the run"
        );

        let run = entity(&entities, "runtime.run", "r_1").expect("run entity");
        assert_eq!(run["status"], "completed");
        assert_eq!(run["stopReason"], "goal_completed");
        let step = &entities
            .iter()
            .rev()
            .find(|object| object["kind"] == "runtime.step")
            .expect("step entity")["value"];
        assert_eq!(step["status"], "completed");
        assert_eq!(step["index"], 1);
        assert_eq!(
            step["metadata"]["usage"],
            json!({"inputTokens": 10, "outputTokens": 4})
        );
        let call = entity(&entities, "runtime.tool_call", "tc_placeholder");
        assert!(call.is_none());
        let completed = entities
            .iter()
            .filter(|object| object["kind"] == "runtime.tool_call")
            .map(|object| &object["value"])
            .find(|call| call["status"] == "completed")
            .expect("completed tool call");
        assert_eq!(completed["toolId"], "file.read");
        assert_eq!(completed["modelToolCallId"], "call_1");
        assert_eq!(completed["outputRef"], json!({"content": "ok"}));
        let tool_message = entity(&entities, "runtime.message", "msg_tool_r_1_call_1")
            .expect("tool message entity");
        assert_eq!(tool_message["role"], "tool");
        assert_eq!(tool_message["metadata"]["modelToolCallId"], "call_1");
        assert_eq!(
            tool_message["metadata"]["rustMessage"]["content"][0]["output"],
            json!({"content": "ok"})
        );
        assert!(entity(&entities, "runtime.message", "msg_user").is_some());
    }

    #[tokio::test]
    async fn the_terminal_run_carries_its_summary_and_timings() {
        let sink = Arc::new(FakeSink::default());
        let recorder = V3RunRecorder::start(opening_identity(), sink.clone());
        corpus(&recorder);
        let report = recorder.close().await;
        assert_eq!(report.error, None);

        let entities = sink.entities();
        let run = entity(&entities, "runtime.run", "r_1").expect("run entity");
        assert_eq!(run["status"], "completed");
        assert_eq!(run["resultSummary"], "Hi");
        assert_eq!(run["startedAt"], "2026-11-17T00:00:00.000Z");
        let finished = run["finishedAt"].as_str().expect("finishedAt");
        let started_ms = parse_instant_ms(run["startedAt"].as_str().expect("startedAt"))
            .expect("startedAt instant");
        let finished_ms = parse_instant_ms(finished).expect("finishedAt instant");
        assert_eq!(run["durationMs"], json!((finished_ms - started_ms) as u64));
    }

    #[tokio::test]
    async fn a_run_without_an_assistant_message_has_a_null_summary() {
        let sink = Arc::new(FakeSink::default());
        let recorder = V3RunRecorder::start(identity(), sink.clone());
        record_event(
            &recorder,
            json!({"type": "step-started", "step": 1, "attempt": 1}),
        );
        record_event(
            &recorder,
            json!({
                "type": "done",
                "steps": 1,
                "disposition": {"status": "completed", "reason": "goal_completed"},
            }),
        );
        let report = recorder.close().await;
        assert_eq!(report.error, None);

        let entities = sink.entities();
        let run = entity(&entities, "runtime.run", "r_1").expect("run entity");
        assert_eq!(run["status"], "completed");
        assert_eq!(run["resultSummary"], Value::Null);
        assert!(run["finishedAt"].is_string(), "run: {run}");
        assert!(run["durationMs"].is_u64(), "run: {run}");
    }

    #[tokio::test]
    async fn a_finalized_step_carries_its_timing() {
        let sink = Arc::new(FakeSink::default());
        let recorder = V3RunRecorder::start(opening_identity(), sink.clone());
        corpus(&recorder);
        let report = recorder.close().await;
        assert_eq!(report.error, None);

        let entities = sink.entities();
        let steps: Vec<&Value> = entities
            .iter()
            .filter(|object| object["kind"] == "runtime.step")
            .map(|object| &object["value"])
            .collect();
        assert!(!steps.is_empty(), "steps: {entities:?}");
        for step in steps {
            let started = step["startedAt"].as_str().expect("step startedAt");
            let finished = step["finishedAt"].as_str().expect("step finishedAt");
            assert_eq!(step["completedAt"], json!(finished));
            let started_ms = parse_instant_ms(started).expect("step start instant");
            let finished_ms = parse_instant_ms(finished).expect("step finish instant");
            assert_eq!(
                step["durationMs"],
                json!((finished_ms - started_ms) as u64),
                "step: {step}"
            );
        }
    }

    #[tokio::test]
    async fn a_run_that_never_reaches_a_terminal_writes_no_terminal_entity() {
        let sink = Arc::new(FakeSink::default());
        let recorder = V3RunRecorder::start_observer(opening_identity(), sink.clone());
        record_event(
            &recorder,
            json!({"type": "step-started", "step": 1, "attempt": 1}),
        );
        record_event(
            &recorder,
            json!({"type": "text-delta", "step": 1, "delta": "unfinished"}),
        );
        let report = recorder.close().await;
        assert_eq!(report.error, None);
        assert_eq!(report.finished, None);

        let entities = sink.entities();
        assert_eq!(
            entity_count(&entities, "runtime.run"),
            1,
            "only the opening run entity exists: {entities:?}"
        );
        let run = entity(&entities, "runtime.run", "r_1").expect("run entity");
        assert_eq!(run["status"], "running");
        assert!(run.get("finishedAt").is_none(), "run: {run}");
        assert!(run.get("durationMs").is_none(), "run: {run}");
    }

    #[tokio::test]
    async fn live_events_cover_the_run_without_being_persisted() {
        let sink = Arc::new(FakeSink::default());
        let recorder = V3RunRecorder::start(opening_identity(), sink.clone());
        corpus(&recorder);
        let report = recorder.close().await;
        assert_eq!(report.error, None);

        let live = sink.live();
        let kinds: Vec<&str> = live
            .iter()
            .map(|event| event["type"].as_str().unwrap_or_default())
            .collect();
        assert_eq!(
            kinds,
            [
                "message",
                "run_started",
                "step_started",
                "message_delta",
                "message",
                "tool_call",
                "tool_call",
                "tool_result",
                "usage",
                "step_completed",
                "run_completed"
            ],
            "live: {kinds:?}"
        );
        assert_eq!(live[3]["delta"], "Hi");
        assert_eq!(live[3]["outputTokens"], 2);
        
        
        
        
        let started = live[5]["toolCall"]["id"].as_str().expect("call id");
        assert_eq!(live[6]["toolCall"]["id"].as_str(), Some(started));
        assert_eq!(live[7]["toolCall"]["id"].as_str(), Some(started));
        assert_eq!(live[5]["toolCall"]["status"], "running");
        assert_eq!(live[6]["toolCall"]["status"], "completed");
        assert_eq!(live[10]["run"]["status"], "completed");
        assert!(sink.closed.load(Ordering::SeqCst), "the live stream ends");
    }

    #[tokio::test(start_paused = true)]
    async fn live_deltas_keep_source_order_across_reasoning_and_text() {
        let sink = Arc::new(FakeSink::default());
        let recorder = V3RunRecorder::start(identity(), sink.clone());
        record_event(&recorder, json!({"type": "step-started", "step": 1}));
        let delta = |kind: &str, text: &str| {
            record_event(&recorder, json!({"type": kind, "step": 1, "delta": text}));
        };
        delta("reasoning-delta", "思考尾部");
        delta("text-delta", "最后");
        tokio::time::sleep(live_delta_window() + std::time::Duration::from_millis(1)).await;
        delta("text-delta", "确认一层");
        delta("reasoning-delta", "下一轮思考\n");
        recorder.flush().await.expect("flush");

        let live = sink.live();
        let deltas: Vec<_> = live
            .iter()
            .filter_map(|event| Some((event["type"].as_str()?, event["delta"].as_str()?)))
            .collect();
        assert_eq!(
            deltas,
            [
                ("thought_delta", "思考尾部"),
                ("message_delta", "最后"),
                ("message_delta", "确认一层"),
                ("thought_delta", "下一轮思考\n"),
            ]
        );
        assert_eq!(recorder.close().await.error, None);
    }

    #[tokio::test]
    async fn thinking_is_pushed_by_line_and_the_residual_after_the_window() {
        let sink = Arc::new(FakeSink::default());
        let recorder = V3RunRecorder::start(identity(), sink.clone());
        record_event(
            &recorder,
            json!({"type": "step-started", "step": 1, "attempt": 1}),
        );
        record_event(
            &recorder,
            json!({"type": "reasoning-delta", "step": 1, "delta": "first line\nsecond"}),
        );
        for _ in 0..100 {
            if sink
                .live()
                .iter()
                .any(|event| event["type"] == "thought_delta")
            {
                break;
            }
            tokio::task::yield_now().await;
        }
        let thoughts: Vec<Value> = sink
            .live()
            .into_iter()
            .filter(|event| event["type"] == "thought_delta")
            .collect();
        assert_eq!(thoughts.len(), 1, "the complete line is pushed at once");
        assert_eq!(thoughts[0]["delta"], "first line\n");

        tokio::time::sleep(live_thought_window() + std::time::Duration::from_millis(10)).await;
        for _ in 0..100 {
            if sink
                .live()
                .iter()
                .filter(|event| event["type"] == "thought_delta")
                .count()
                > 1
            {
                break;
            }
            tokio::task::yield_now().await;
        }
        let thoughts: Vec<Value> = sink
            .live()
            .into_iter()
            .filter(|event| event["type"] == "thought_delta")
            .collect();
        assert_eq!(thoughts[1]["delta"], "second", "the residual follows");
        let entities = sink.entities();
        assert!(
            !entities.iter().any(|object| object["kind"]
                .as_str()
                .is_some_and(|kind| kind.contains("delta"))),
            "thinking never grows the log"
        );
        let report = recorder.close().await;
        assert_eq!(report.error, None);
    }

    #[tokio::test]
    async fn a_stopped_run_is_settled_from_the_engine_outcome() {
        let sink = Arc::new(FakeSink::default());
        let recorder = V3RunRecorder::start_observer(identity(), sink.clone());
        record_event(
            &recorder,
            json!({"type": "step-started", "step": 1, "attempt": 1}),
        );
        record_event(
            &recorder,
            json!({"type": "text-delta", "step": 1, "delta": "half an answer"}),
        );
        let report = recorder
            .close_with(Some(Terminal::Disposition(json!({
                "status": "interrupted",
                "reason": crate::session::run::CANCELLED_REASON,
            }))))
            .await;
        assert_eq!(report.error, None);

        let entities = sink.entities();
        let step = entities
            .iter()
            .rev()
            .find(|object| object["kind"] == "runtime.step")
            .map(|object| &object["value"])
            .expect("step entity");
        assert_eq!(step["status"], "interrupted");
        let partial = entities
            .iter()
            .find(|object| {
                object["kind"] == "runtime.message"
                    && object["value"]["metadata"]["partial"] == true
            })
            .map(|object| &object["value"])
            .expect("the text the user already saw must survive");
        assert_eq!(partial["content"], "half an answer");
        let run = entity(&entities, "runtime.run", "r_1").expect("run entity");
        assert_eq!(run["status"], "interrupted");
        assert_eq!(run["stopReason"], crate::session::run::CANCELLED_REASON);
        let terminal = sink.live().pop().expect("terminal event");
        assert_eq!(terminal["type"], "run_completed");
        assert_eq!(terminal["run"]["status"], "interrupted");
    }

    #[tokio::test]
    async fn the_engine_outcome_wins_over_the_loop_error_mapping() {
        let sink = Arc::new(FakeSink::default());
        let recorder = V3RunRecorder::start_observer(identity(), sink.clone());
        record_event(
            &recorder,
            json!({"type": "step-started", "step": 1, "attempt": 1}),
        );
        record_event(
            &recorder,
            json!({"type": "error", "error": "RUN_INTERRUPTED: execution is no longer available"}),
        );
        let report = recorder
            .close_with(Some(Terminal::Disposition(json!({
                "status": "interrupted",
                "reason": "RUN_INTERRUPTED: execution is no longer available",
            }))))
            .await;
        assert_eq!(report.error, None);
        let entities = sink.entities();
        let run = entity(&entities, "runtime.run", "r_1").expect("run entity");
        assert_eq!(run["status"], "interrupted");
        assert!(
            !entities
                .iter()
                .any(|object| object["kind"] == "runtime.run"
                    && object["value"]["status"] == "failed"),
            "history must not disagree with the store"
        );
    }

    #[tokio::test]
    async fn an_oversized_assistant_message_keeps_its_tool_calls() {
        let sink = Arc::new(FakeSink::default());
        let recorder = V3RunRecorder::start_observer(identity(), sink.clone());
        record_event(
            &recorder,
            json!({"type": "step-started", "step": 1, "attempt": 1}),
        );
        record_event(
            &recorder,
            json!({
                "type": "assistant-message",
                "step": 1,
                "message": {
                    "role": "assistant",
                    "content": [
                        {"type": "text", "text": "writing"},
                        {
                            "type": "tool-call",
                            "toolCallId": "call_big",
                            "toolName": "file.write",
                            "input": {"path": "big.txt", "content": "x".repeat(1_200_000)},
                        },
                    ],
                },
            }),
        );
        record_event(
            &recorder,
            json!({
                "type": "tool-call",
                "step": 1,
                "toolCallId": "call_big",
                "toolName": "file.write",
                "input": {"path": "big.txt"},
            }),
        );
        let result = json!({"written": true});
        recorder
            .record(RunRecord::ToolResult {
                tool_call_id: "call_big",
                is_error: false,
                result: &result,
            })
            .expect("tool result");
        recorder
            .close_with(Some(Terminal::Disposition(json!({
                "status": "completed",
                "reason": "completed",
            }))))
            .await;

        let entities = sink.entities();
        let assistant = entities
            .iter()
            .rev()
            .find(|object| {
                object["kind"] == "runtime.message" && object["value"]["role"] == "assistant"
            })
            .map(|object| &object["value"])
            .expect("assistant entity");
        let replay =
            serde_json::to_string(&assistant["metadata"]["rustMessage"]).expect("replay json");
        assert!(
            replay.contains("call_big"),
            "the tool call identity must survive pruning: {replay}"
        );
        assert!(
            replay.contains("truncated"),
            "the oversized input must be bounded: {replay}"
        );
        let bytes = serde_json::to_vec(assistant).expect("entity json").len();
        assert!(
            bytes <= HISTORY_OBJECT_BUDGET,
            "the bounded assistant entity is still {bytes} bytes"
        );
        let calls: Vec<&Value> = entities
            .iter()
            .filter(|object| object["kind"] == "runtime.tool_call")
            .map(|object| &object["value"])
            .collect();
        assert!(
            calls
                .iter()
                .any(|call| call["modelToolCallId"] == "call_big"),
            "the call entity survives"
        );
    }

    #[tokio::test]
    async fn a_large_tool_result_is_persisted_as_a_bounded_preview() {
        let sink = Arc::new(FakeSink::default());
        let recorder = V3RunRecorder::start_observer(identity(), sink.clone());
        record_event(
            &recorder,
            json!({"type": "step-started", "step": 1, "attempt": 1}),
        );
        record_event(
            &recorder,
            json!({
                "type": "tool-call",
                "step": 1,
                "toolCallId": "call_read",
                "toolName": "file.read",
                "input": {"path": "big.txt"},
            }),
        );
        let result = json!({"content": "y".repeat(500 * 1024)});
        recorder
            .record(RunRecord::ToolResult {
                tool_call_id: "call_read",
                is_error: false,
                result: &result,
            })
            .expect("tool result");
        let report = recorder.close().await;
        assert_eq!(report.error, None);

        let entities = sink.entities();
        let message = entity(&entities, "runtime.message", "msg_tool_r_1_call_read")
            .expect("tool message entity");
        let output = &message["metadata"]["rustMessage"]["content"][0]["output"];
        let expected_chars = serde_json::to_string(&result)
            .expect("result json")
            .chars()
            .count() as u64;
        assert_eq!(output["truncated"], true);
        assert_eq!(output["chars"].as_u64(), Some(expected_chars));
        assert_eq!(
            output["preview"].as_str().map(|text| text.chars().count()),
            Some(PERSISTED_TOOL_OUTPUT_CHARS)
        );
        let bytes = serde_json::to_vec(message).expect("entity json").len();
        assert!(
            bytes < HISTORY_OBJECT_BUDGET,
            "the persisted tool message is still {bytes} bytes"
        );
    }

    #[test]
    fn a_tool_result_with_an_image_keeps_the_image_whole() {
        let data = "A".repeat(100 * 1024);
        let result = json!({"type": "content", "value": [
            {"type": "text", "text": "meta"},
            {"type": "image", "mediaType": "image/png", "data": data.clone()},
        ]});
        let output = persisted_tool_output(&result);
        assert_eq!(output["type"], "content");
        assert!(output.get("truncated").is_none());
        assert_eq!(output["value"][1]["data"].as_str(), Some(data.as_str()));
    }

    #[test]
    fn entity_instants_are_strictly_increasing() {
        let sink = Arc::new(FakeSink::default());
        let mut writer = Writer::new(identity(), sink, TerminalWrite::Caller);
        let first = writer.stamp();
        let second = writer.stamp();
        assert!(
            second > first,
            "a scan must never tie two records: {first:?}"
        );
    }

    #[test]
    fn a_tool_call_does_not_retain_its_full_input_or_output() {
        let sink = Arc::new(FakeSink::default());
        let mut writer = Writer::new(identity(), sink, TerminalWrite::Caller);
        writer.ensure_step(1);
        let now = writer.stamp();
        writer.track_tool_call(
            "call_1",
            "file.read",
            json!({"content": "x".repeat(1_000_000)}),
            &now,
        );
        let pending = writer
            .tool_calls
            .get("call_1")
            .expect("tracked call")
            .record
            .clone();
        assert_eq!(
            pending["inputRef"],
            Value::Null,
            "the full input must not stay in the writer"
        );
        assert!(pending["inputSummary"].as_str().is_some());
    }

    #[tokio::test]
    async fn a_resumed_run_announces_itself_as_resumed() {
        let sink = Arc::new(FakeSink::default());
        let opening = RunOpening {
            message: Some(json!({
                "id": "msg_user",
                "sessionId": "s_1",
                "runId": "r_1",
                "role": "user",
                "content": "hello",
                "metadata": {},
                "createdAt": "2026-11-17T00:00:00.000Z",
            })),
            resumed: true,
        };
        let recorder = V3RunRecorder::start(identity().with_opening(Some(opening)), sink.clone());
        let report = recorder.close().await;
        assert_eq!(report.error, None);
        let kinds: Vec<String> = sink
            .live()
            .into_iter()
            .map(|event| event["type"].as_str().unwrap_or_default().to_owned())
            .collect();
        assert_eq!(kinds, ["message", "run_resumed", "run_completed"]);
        let batches = sink.batches();
        assert_eq!(batches[0].len(), 2, "the user turn accompanies the run");
    }

    #[tokio::test]
    async fn scheduling_and_retry_events_stay_live_only() {
        let sink = Arc::new(FakeSink::default());
        let recorder = V3RunRecorder::start(identity(), sink.clone());
        record_event(
            &recorder,
            json!({"type": "step-started", "step": 1, "attempt": 1}),
        );
        record_event(
            &recorder,
            json!({
                "type": "execution-status",
                "phase": "waiting_model",
                "resource": "provider",
                "queuedAt": 1_763_424_000_000i64,
                "deadline": "2026-11-17T00:00:30.000Z",
            }),
        );
        record_event(
            &recorder,
            json!({"type": "retry_status", "step": 1, "retry": {"reason": "rate_limit", "phase": "waiting", "attempt": 1}}),
        );
        record_event(
            &recorder,
            json!({"type": "text-delta", "step": 1, "delta": "lost attempt"}),
        );
        record_event(
            &recorder,
            json!({"type": "step-restarted", "step": 1, "attempt": 2, "maxRetries": 5, "reason": "rate_limit", "error": "429"}),
        );
        record_event(
            &recorder,
            json!({"type": "text-delta", "step": 1, "delta": "kept attempt"}),
        );
        record_event(
            &recorder,
            json!({"type": "done", "disposition": {"status": "completed", "reason": "completed"}}),
        );
        let report = recorder.close().await;
        assert_eq!(report.error, None);

        let live = sink.live();
        let kinds: Vec<&str> = live
            .iter()
            .map(|event| event["type"].as_str().unwrap_or_default())
            .collect();
        assert_eq!(
            kinds,
            [
                "run_started",
                "step_started",
                "execution_status",
                "retry_status",
                "message_delta",
                "retry_status",
                "message_delta",
                "run_completed"
            ]
        );
        let execution = &live[2]["execution"];
        assert_eq!(execution["phase"], "waiting_model");
        assert_eq!(execution["resource"], "provider");
        assert!(
            execution["queuedAt"]
                .as_str()
                .is_some_and(|time| time.ends_with('Z')),
            "scheduler instants are stored as RFC3339: {}",
            execution["queuedAt"]
        );
        assert_eq!(execution["deadline"], "2026-11-17T00:00:30.000Z");
        assert_eq!(live[5]["retry"]["attempt"], 2);
        assert_eq!(live[5]["retry"]["maxRetries"], 5);
        assert_eq!(live[6]["delta"], "kept attempt");
        assert!(
            entities_are_live_only(&sink),
            "scheduling events never enter the log"
        );
    }

    fn entities_are_live_only(sink: &FakeSink) -> bool {
        !sink
            .entities()
            .iter()
            .any(|object| object["kind"] == "runtime.event")
    }

    #[tokio::test]
    async fn a_failed_run_republishes_its_streamed_text_as_a_partial_message() {
        let sink = Arc::new(FakeSink::default());
        let recorder = V3RunRecorder::start(identity(), sink.clone());
        record_event(
            &recorder,
            json!({"type": "step-started", "step": 1, "attempt": 1}),
        );
        record_event(
            &recorder,
            json!({"type": "text-delta", "step": 1, "delta": "half an answer"}),
        );
        record_event(
            &recorder,
            json!({"type": "error", "error": "provider died"}),
        );
        let report = recorder.close().await;
        assert_eq!(report.error, None);
        let entities = sink.entities();
        let partial = entities
            .iter()
            .find(|object| {
                object["kind"] == "runtime.message"
                    && object["value"]["metadata"]["partial"] == true
            })
            .map(|object| &object["value"])
            .expect("partial message entity");
        assert_eq!(partial["content"], "half an answer");
        let run = entity(&entities, "runtime.run", "r_1").expect("run entity");
        assert_eq!(run["status"], "failed");
        let live = sink.live();
        assert_eq!(
            live.last().and_then(|event| event["type"].as_str()),
            Some("run_failed")
        );
        assert!(
            live.iter()
                .any(|event| event["type"] == "message_delta" && event["delta"] == "half an answer"),
            "the delta stayed live"
        );
    }

    #[test]
    fn an_oversized_tool_message_keeps_its_call_pairing() {
        let big = "y".repeat(2 * 1024 * 1024);
        let message = json!({
            "id": "msg_tool_r_1_call_1",
            "sessionId": "s_1",
            "role": "tool",
            "content": big.clone(),
            "metadata": {
                "modelToolCallId": "call_1",
                "rustMessage": {
                    "role": "tool",
                    "content": [{
                        "type": "tool-result",
                        "toolCallId": "call_1",
                        "output": {"content": big},
                        "isError": false,
                    }],
                },
            },
        });
        let bounded = bound_history_value("runtime.message", message);
        assert_eq!(bounded["metadata"]["modelToolCallId"], "call_1");
        assert_eq!(bounded["metadata"]["replayPreview"], true);
        let part = &bounded["metadata"]["rustMessage"]["content"][0];
        assert_eq!(part["type"], "tool-result");
        assert_eq!(part["toolCallId"], "call_1");
        assert_eq!(part["output"]["truncated"], true);
        assert!(
            serde_json::to_vec(&bounded).expect("json").len() < HISTORY_OBJECT_BUDGET,
            "a tool message that cannot fit becomes a bounded pair, not a stub"
        );
    }

    #[test]
    fn a_tool_summary_names_its_target_before_bulk_arguments() {
        let input = json!({
            "content": "x".repeat(4_000),
            "path": "src/main.rs",
        });
        let summary = summarize_input(&input);
        assert!(
            summary.starts_with("{\"path\":\"src/main.rs\""),
            "the identifying argument comes first: {summary}"
        );
        assert_eq!(summary.chars().count(), TOOL_SUMMARY_CHARS);
    }

    #[test]
    fn a_refused_tool_call_is_denied_not_failed() {
        assert_eq!(
            tool_status(&json!({"code": "TOOL_NOT_ALLOWED"}), true),
            "denied"
        );
        assert_eq!(
            tool_status(&json!({"code": "READ_ONLY_SESSION"}), true),
            "denied"
        );
        assert_eq!(tool_status(&json!({"error": "boom"}), true), "failed");
        assert_eq!(tool_status(&json!({"ok": true}), false), "completed");
        assert_eq!(
            tool_status(&json!({"outcome": "compacted"}), false),
            "compacted"
        );
    }

    #[test]
    fn history_batches_respect_the_command_envelope_and_order() {
        let objects: Vec<Value> = (0..MAX_HISTORY_EVENTS + 44)
            .map(|index| json!({"kind": "runtime.message", "value": {"id": format!("m{index}")}}))
            .collect();
        let batches = history_batches(objects);
        assert!(batches.len() > 1, "the command budget splits the batch");
        assert_eq!(
            batches.iter().map(Vec::len).sum::<usize>(),
            MAX_HISTORY_EVENTS + 44
        );
        for batch in &batches {
            assert!(batch.len() <= MAX_HISTORY_EVENTS);
        }
        assert_eq!(batches[0][0]["value"]["id"], "m0");
        assert_eq!(
            batches.last().expect("last").last().expect("last")["value"]["id"],
            format!("m{}", MAX_HISTORY_EVENTS + 43)
        );
    }

    #[tokio::test(start_paused = true)]
    async fn the_opening_user_turn_commits_without_a_delta_window() {
        let sink = Arc::new(FakeSink::default());
        let recorder = V3RunRecorder::start_observer(opening_identity(), sink.clone());
        let started = tokio::time::Instant::now();
        record_event(
            &recorder,
            json!({"type": "text-delta", "step": 1, "delta": "Hi"}),
        );
        for _ in 0..500 {
            if !sink.entities().is_empty() {
                break;
            }
            tokio::task::yield_now().await;
        }
        let entities = sink.entities();
        assert!(
            entity(&entities, "runtime.message", "msg_user").is_some(),
            "the user turn is appended with the writer's next iteration"
        );
        assert!(
            tokio::time::Instant::now() < started + live_delta_window(),
            "only the delta window made the user turn durable"
        );
        let report = recorder.close().await;
        assert_eq!(report.error, None);
    }

    #[tokio::test(start_paused = true)]
    async fn a_lone_delta_pushes_live_when_its_window_closes() {
        let sink = Arc::new(FakeSink::default());
        let recorder = V3RunRecorder::start(identity(), sink.clone());
        record_event(
            &recorder,
            json!({"type": "step-started", "step": 1, "attempt": 1}),
        );
        record_event(
            &recorder,
            json!({"type": "text-delta", "step": 1, "delta": "slow"}),
        );
        for _ in 0..10 {
            if sink
                .live()
                .iter()
                .any(|event| event["type"] == "message_delta")
            {
                break;
            }
            tokio::task::yield_now().await;
        }
        assert!(
            !sink
                .live()
                .iter()
                .any(|event| event["type"] == "message_delta"),
            "the delta stays staged inside its window"
        );
        tokio::time::sleep(live_delta_window() + std::time::Duration::from_millis(5)).await;
        for _ in 0..100 {
            if sink
                .live()
                .iter()
                .any(|event| event["type"] == "message_delta")
            {
                break;
            }
            tokio::task::yield_now().await;
        }
        let live = sink.live();
        let delta = live
            .iter()
            .find(|event| event["type"] == "message_delta")
            .expect("the window pushed the delta");
        assert_eq!(delta["delta"], "slow");
        assert!(
            !sink.entities().iter().any(|object| object["kind"]
                .as_str()
                .is_some_and(|kind| kind.contains("delta"))),
            "a delta never becomes an entity"
        );
        let report = recorder.close().await;
        assert_eq!(report.error, None);
    }

    #[tokio::test]
    async fn a_consecutive_delta_burst_folds_into_one_live_event() {
        let sink = Arc::new(FakeSink::default());
        let recorder = V3RunRecorder::start(identity(), sink.clone());
        record_event(
            &recorder,
            json!({"type": "step-started", "step": 1, "attempt": 1}),
        );
        for sequence in 3..=5 {
            record_event(
                &recorder,
                json!({
                    "type": "text-delta",
                    "step": 1,
                    "delta": sequence.to_string(),
                    "outputTokens": sequence,
                }),
            );
        }
        record_event(
            &recorder,
            json!({"type": "assistant-message", "step": 1,
                "message": {"role": "assistant", "content": [{"type": "text", "text": "345"}]}}),
        );
        record_event(
            &recorder,
            json!({"type": "done", "disposition": {"status": "completed", "reason": "completed"}}),
        );
        let report = recorder.close().await;
        assert_eq!(report.error, None);
        let live = sink.live();
        let deltas: Vec<&Value> = live
            .iter()
            .filter(|event| event["type"] == "message_delta")
            .collect();
        assert_eq!(deltas.len(), 1, "the burst folds into one push");
        assert_eq!(deltas[0]["delta"], "345");
        assert_eq!(deltas[0]["outputTokens"], 5, "the last delta owns them");
        let done = reporter_finished(&report);
        assert_eq!(done, Some(("completed", "completed")));
    }

    fn reporter_finished(report: &WriterReport) -> Option<(&str, &str)> {
        report
            .finished
            .as_ref()
            .map(|terminal| (terminal.status.as_str(), terminal.reason.as_str()))
    }

    #[tokio::test]
    async fn a_flush_reply_covers_every_entity_accepted_before_it() {
        let sink = Arc::new(FailpointSink::default());
        let recorder = V3RunRecorder::start_observer(opening_identity(), sink.clone());
        record_event(
            &recorder,
            json!({
                "type": "assistant-message",
                "step": 1,
                "message": {"role": "assistant", "content": [{"type": "text", "text": "Hi"}]},
            }),
        );
        recorder.flush().await.expect("flush");

        assert_eq!(sink.operations(), ["append", "append"]);
        let objects = sink.objects();
        assert!(entity(&objects, "runtime.message", "msg_user").is_some());
        assert!(
            objects
                .iter()
                .any(|object| object["kind"] == "runtime.message"
                    && object["value"]["role"] == "assistant"),
            "the assistant message landed before the flush answered"
        );
        let report = recorder.close().await;
        assert_eq!(report.error, None);
    }

    #[tokio::test]
    async fn a_refused_append_stops_the_writer() {
        let sink = Arc::new(FailpointSink {
            fail_at: Some(2),
            ..Default::default()
        });
        let recorder = V3RunRecorder::start_observer(opening_identity(), sink.clone());
        record_event(
            &recorder,
            json!({
                "type": "assistant-message",
                "step": 1,
                "message": {"role": "assistant", "content": [{"type": "text", "text": "Hi"}]},
            }),
        );
        let _ = recorder.flush().await;
        let report = recorder.close().await;
        assert!(
            report.error.is_some(),
            "the writer reports the refused append"
        );
        assert_eq!(sink.operations(), ["append", "refused"]);
        assert!(
            entity(&sink.objects(), "runtime.message", "msg_user").is_some(),
            "the opening batch stays readable"
        );
    }

    #[tokio::test]
    async fn a_full_queue_refuses_the_fact_instead_of_dropping_it() {
        struct StallingSink {
            entered: Semaphore,
            release: Semaphore,
            stalled: AtomicBool,
        }

        impl EventSink for StallingSink {
            fn append_entities(
                &self,
                _session_id: &str,
                _objects: Vec<Value>,
            ) -> BoxFuture<'_, Result<(), SinkError>> {
                if !self.stalled.swap(true, Ordering::SeqCst) {
                    self.entered.add_permits(1);
                    return Box::pin(async move {
                        self.release.acquire().await.expect("release").forget();
                        Ok(())
                    });
                }
                Box::pin(async { Ok(()) })
            }
        }

        let sink = Arc::new(StallingSink {
            entered: Semaphore::new(0),
            release: Semaphore::new(0),
            stalled: AtomicBool::new(false),
        });
        let recorder =
            V3RunRecorder::with_capacity(identity(), sink.clone(), 1, TerminalWrite::Recorder);
        
        sink.entered
            .acquire()
            .await
            .expect("writer reached the sink")
            .forget();
        record_event(
            &recorder,
            json!({"type": "step-started", "step": 1, "attempt": 1}),
        );
        assert_eq!(
            recorder
                .record(RunRecord::Event {
                    event: &json!({"type": "text-delta", "step": 1, "delta": "two"}),
                })
                .expect_err("queue is full"),
            RecordError::Backpressure
        );
        sink.release.add_permits(1);
        let report = recorder.close().await;
        assert_eq!(report.error, None);
        assert!(report.finished.is_some());
    }

    #[tokio::test]
    async fn an_observer_appends_the_terminal_entities_but_never_writes_the_store() {
        let sink = Arc::new(FakeSink::default());
        let recorder = V3RunRecorder::start_observer(identity(), sink.clone());
        corpus(&recorder);
        let report = recorder.close().await;
        assert_eq!(report.error, None);
        assert_eq!(
            reporter_finished(&report),
            Some(("completed", "goal_completed"))
        );
        let entities = sink.entities();
        let run = entity(&entities, "runtime.run", "r_1").expect("run entity");
        assert_eq!(run["status"], "completed");
        assert!(
            sink.live()
                .last()
                .is_some_and(|event| event["type"] == "run_completed"),
            "the engine's RunTerminal owns the store transition, not the recorder"
        );
    }

    #[tokio::test]
    async fn a_recorded_run_lands_in_the_minimal_history_log() {
        let dir = TempDir::new().expect("temp root");
        let history = Arc::new(MinimalHistory::open(dir.path().to_path_buf()).expect("history"));
        let sink: Arc<dyn EventSink> = Arc::new(HistorySink::new(Some(history.clone())));
        let recorder = V3RunRecorder::start_observer(opening_identity(), sink);
        corpus(&recorder);
        let report = recorder.close().await;
        assert_eq!(report.error, None);

        let call = |operation: &str, payload: Value| {
            let bytes = serde_json::to_vec(&payload).expect("payload");
            let reply = history
                .command("s_1", &format!("test:{operation}"), operation, &bytes)
                .expect("history reply");
            serde_json::from_slice::<Value>(&reply).expect("reply json")
        };
        let messages = call("list_messages", json!({}));
        let items = messages["items"].as_array().expect("messages");
        let roles: Vec<&str> = items
            .iter()
            .map(|message| message["role"].as_str().unwrap_or_default())
            .collect();
        assert_eq!(
            roles,
            ["user", "assistant", "tool"],
            "a scan reads the turn in order: {messages}"
        );
        let contents: Vec<&str> = items
            .iter()
            .filter_map(|message| message["content"].as_str())
            .collect();
        assert!(contents.contains(&"hello"), "user turn: {contents:?}");
        assert!(contents.contains(&"Hi"), "assistant turn: {contents:?}");

        let calls = call("list_tool_calls", json!({}));
        let completed = calls["items"]
            .as_array()
            .expect("tool calls")
            .iter()
            .find(|call| call["status"] == "completed")
            .expect("completed call");
        assert_eq!(completed["modelToolCallId"], "call_1");
        assert_eq!(completed["outputRef"], json!({"content": "ok"}));

        let steps = call("list_steps", json!({}));
        let step = &steps["items"].as_array().expect("steps")[0];
        assert_eq!(step["status"], "completed");

        let runs = call("list_runs", json!({}));
        let run = &runs["items"].as_array().expect("runs")[0];
        assert_eq!(run["status"], "completed");
        assert_eq!(run["stopReason"], "goal_completed");

        let files: Vec<String> = std::fs::read_dir(dir.path())
            .expect("files")
            .map(|entry| {
                entry
                    .expect("entry")
                    .file_name()
                    .to_string_lossy()
                    .into_owned()
            })
            .collect();
        assert_eq!(files, ["s_1.jsonl"], "the log is the only store file");
    }
}
