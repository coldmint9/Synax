

























use std::fmt;
use std::future::Future;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use parking_lot::Mutex;
use serde::Serialize;
use serde_json::Value;
use tokio::time::Instant;

use super::BoxRpcFuture;
use super::RpcToolCall;
use super::RpcToolClient;
use super::RpcToolEvent;
use super::RpcToolStream;
use super::ToolProgress;
use super::config::RpcToolHostConfig;
use super::dedupe::Begin;
use super::dedupe::Dedupe;
use super::dedupe::TerminalOutcome;
use super::http::HttpClient;
use super::http::NdjsonLines;
use super::http::ResponseBody;
use super::http::TransferError;
use super::http::read_all;
use super::scope::RpcEnsureOutcome;
use super::scope::RpcReleaseOutcome;
use super::scope::RpcSessionScope;
use super::wire;
use crate::session::contracts::ToolDescriptor;
use crate::session::tools::Cancellation;
use crate::session::tools::ToolError;
use crate::session::tools::ToolOutput;






#[derive(Clone)]
pub struct UdsRpcToolClient {
    inner: Arc<ClientInner>,
}

struct ClientInner {
    config: RpcToolHostConfig,
    dedupe: Mutex<Dedupe>,
}

impl fmt::Debug for UdsRpcToolClient {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("UdsRpcToolClient")
            .field("config", &self.inner.config)
            .finish_non_exhaustive()
    }
}

impl UdsRpcToolClient {
    
    
    
    
    pub fn new(config: RpcToolHostConfig) -> Result<Self, ToolError> {
        config.validate()?;
        let dedupe = Dedupe::new(config.completed_calls(), config.completed_bytes());
        Ok(Self {
            inner: Arc::new(ClientInner {
                config,
                dedupe: Mutex::new(dedupe),
            }),
        })
    }

    pub fn socket_path(&self) -> &Path {
        self.inner.config.socket_path()
    }

    
    
    
    
    
    pub async fn ensure_session(
        &self,
        scope: &RpcSessionScope,
    ) -> Result<RpcEnsureOutcome, ToolError> {
        if scope.session_id.trim().is_empty() {
            return Err(ToolError::new(
                "INVALID_INPUT",
                "a tool host session needs a non-empty sessionId",
            ));
        }
        let workspace = scope.workspace_root_str()?;
        let body = wire::EnsureBody {
            session_id: &scope.session_id,
            workspace_root: workspace,
            allowed_tools: &scope.allowed_tools,
            read_only: scope.read_only,
            unrestricted: scope.unrestricted,
            limits: scope.limits.as_ref(),
        };
        let value = encode_json(&body)?;
        let response = self
            .inner
            .request_json("POST", "/v1/sessions/ensure", Some(&value))
            .await?;
        let parsed: wire::EnsureResponse = serde_json::from_value(response)
            .map_err(|error| protocol_decode_error("ensure", error))?;
        Ok(RpcEnsureOutcome {
            created: parsed.created,
        })
    }

    
    
    
    pub async fn release_session(&self, session_id: &str) -> Result<RpcReleaseOutcome, ToolError> {
        if session_id.trim().is_empty() {
            return Err(ToolError::new(
                "INVALID_INPUT",
                "a tool host session needs a non-empty sessionId",
            ));
        }
        let body = wire::ReleaseBody { session_id };
        let value = encode_json(&body)?;
        let response = self
            .inner
            .request_json("POST", "/v1/sessions/release", Some(&value))
            .await?;
        let parsed: wire::ReleaseResponse = serde_json::from_value(response)
            .map_err(|error| protocol_decode_error("release", error))?;
        Ok(RpcReleaseOutcome {
            released: parsed.released,
            cancelled: parsed.cancelled,
            errors: parsed.errors,
        })
    }

    
    
    pub async fn cancel_request(&self, request_id: &str) -> Result<bool, ToolError> {
        if request_id.trim().is_empty() {
            return Err(ToolError::new(
                "INVALID_INPUT",
                "a tool host cancel needs a non-empty requestId",
            ));
        }
        let body = wire::CancelBody { request_id };
        let value = encode_json(&body)?;
        let response = self
            .inner
            .request_json("POST", "/v1/cancel", Some(&value))
            .await?;
        let parsed: wire::CancelResponse = serde_json::from_value(response)
            .map_err(|error| protocol_decode_error("cancel", error))?;
        Ok(parsed.cancelled)
    }

    
    
    
    
    pub async fn get_manifest(&self, session_id: &str) -> Result<Vec<ToolDescriptor>, ToolError> {
        if session_id.trim().is_empty() {
            return Err(ToolError::new(
                "INVALID_INPUT",
                "a tool host manifest needs a non-empty sessionId",
            ));
        }
        let target = format!("/v1/manifest?sessionId={}", encode_query(session_id));
        let response = self.inner.request_json("GET", &target, None).await?;
        let parsed: wire::ManifestResponse = serde_json::from_value(response)
            .map_err(|error| protocol_decode_error("manifest", error))?;
        Ok(parsed.tools)
    }
}

impl RpcToolClient for UdsRpcToolClient {
    fn execute(&self, call: RpcToolCall, cancel: Cancellation) -> RpcToolStream {
        if cancel.is_cancelled() {
            return terminal(Err(ToolError::new(
                "REQUEST_ABORTED",
                format!("{} was cancelled before dispatch", call.tool),
            )));
        }
        if let Err(error) = validate_call(&call) {
            return terminal(Err(error));
        }
        let payload = match encode_execute_body(&call) {
            Ok(payload) => payload,
            Err(error) => return terminal(Err(error)),
        };

        let inner = self.inner.clone();
        match inner.dedupe.lock().begin(&call.call_id) {
            Begin::Completed(outcome) => return terminal(outcome.into_result()),
            Begin::InFlight => {
                return terminal(Err(ToolError::new(
                    "REQUEST_IN_PROGRESS",
                    format!("tool call {} is already in flight", call.call_id),
                )));
            }
            Begin::Fresh => {}
        }
        let guard = InFlightGuard {
            inner: inner.clone(),
            call_id: call.call_id.clone(),
        };

        Box::pin(async_stream::stream! {
            let _in_flight = guard;
            
            
            
            let liveness_governed = call.idle_timeout.is_some();
            let wait = call
                .idle_timeout
                .or(call.deadline)
                .unwrap_or_else(|| inner.config.default_deadline());
            let mut deadline = Instant::now() + wait;
            let timeout_error = |window: Duration| {
                if liveness_governed {
                    ToolError::new(
                        "TOOL_OUTCOME_UNKNOWN",
                        format!(
                            "{} made no progress for {window:?}; a side-effecting call may have run",
                            call.tool
                        ),
                    )
                } else {
                    deadline_error(&call, window)
                }
            };

            let body = match guarded(deadline, &cancel, open_call(&inner, &payload)).await {
                Ok(Ok(body)) => body,
                Ok(Err(error)) => {
                    yield RpcToolEvent::Finished(Err(error));
                    return;
                }
                Err(GuardError::Cancelled) => {
                    send_cancel(&inner, &call.request_id).await;
                    yield RpcToolEvent::Finished(Err(ToolError::new(
                        "REQUEST_ABORTED",
                        format!("{} was cancelled", call.tool),
                    )));
                    return;
                }
                Err(GuardError::Deadline) => {
                    send_cancel(&inner, &call.request_id).await;
                    yield RpcToolEvent::Finished(Err(timeout_error(wait)));
                    return;
                }
            };

            let mut lines = NdjsonLines::new(body);
            loop {
                let next = guarded(deadline, &cancel, lines.next_line()).await;
                let line = match next {
                    Ok(Ok(Some(line))) => line,
                    Ok(Ok(None)) => {
                        yield RpcToolEvent::Finished(Err(ToolError::new(
                            "TOOL_OUTCOME_UNKNOWN",
                            format!(
                                "the tool host ended the stream for {} before its result; a side-effecting call may have run",
                                call.tool
                            ),
                        )));
                        return;
                    }
                    Ok(Err(error)) => {
                        let error = execute_read_error(
                            error,
                            inner.config.max_response_bytes(),
                            "while reading the call stream",
                        );
                        yield RpcToolEvent::Finished(Err(error));
                        return;
                    }
                    Err(GuardError::Cancelled) => {
                        drop(lines);
                        send_cancel(&inner, &call.request_id).await;
                        yield RpcToolEvent::Finished(Err(ToolError::new(
                            "REQUEST_ABORTED",
                            format!("{} was cancelled", call.tool),
                        )));
                        return;
                    }
                    Err(GuardError::Deadline) => {
                        drop(lines);
                        send_cancel(&inner, &call.request_id).await;
                        yield RpcToolEvent::Finished(Err(timeout_error(wait)));
                        return;
                    }
                };

                let event = match serde_json::from_str::<wire::ExecuteEvent>(&line) {
                    Ok(event) => event,
                    Err(error) => {
                        yield RpcToolEvent::Finished(Err(ToolError::new(
                            "TOOL_HOST_FAILED",
                            format!("the tool host sent a malformed NDJSON event: {error}"),
                        )));
                        return;
                    }
                };
                if liveness_governed {
                    deadline = Instant::now() + wait;
                }
                if let Some(request_id) = event.request_id() {
                    if request_id != call.request_id {
                        yield RpcToolEvent::Finished(Err(ToolError::new(
                            "TOOL_HOST_FAILED",
                            "the tool host answered a different requestId",
                        )));
                        return;
                    }
                }

                match event {
                    wire::ExecuteEvent::Heartbeat { .. } => {
                        
                        
                    }
                    wire::ExecuteEvent::Progress { progress, .. } => {
                        yield RpcToolEvent::Progress(ToolProgress {
                            message: progress.message,
                            data: progress.data,
                        });
                    }
                    wire::ExecuteEvent::Result {
                        result, is_error, delivery_effect, ..
                    } => {
                        let mut output = ToolOutput::new(result, is_error);
                        output.delivery_effect = delivery_effect;
                        inner.record_completed(
                            &call.call_id,
                            TerminalOutcome::Output(output.clone()),
                        );
                        yield RpcToolEvent::Finished(Ok(output));
                        return;
                    }
                    wire::ExecuteEvent::Error { error, .. } => {
                        let error = ToolError::new(error.code, error.message);
                        
                        if !matches!(
                            error.code.as_str(),
                            "REQUEST_ABORTED" | "SESSION_RELEASED"
                        ) {
                            inner.record_completed(
                                &call.call_id,
                                TerminalOutcome::Error(error.clone()),
                            );
                        }
                        yield RpcToolEvent::Finished(Err(error));
                        return;
                    }
                }
            }
        })
    }

    fn manifest<'a>(&'a self, session_id: &'a str) -> BoxRpcFuture<'a, Vec<ToolDescriptor>> {
        Box::pin(async move { self.get_manifest(session_id).await })
    }

    fn ensure<'a>(&'a self, scope: &'a RpcSessionScope) -> BoxRpcFuture<'a, RpcEnsureOutcome> {
        Box::pin(async move { self.ensure_session(scope).await })
    }

    fn release<'a>(&'a self, session_id: &'a str) -> BoxRpcFuture<'a, RpcReleaseOutcome> {
        Box::pin(async move { self.release_session(session_id).await })
    }
}

impl ClientInner {
    
    async fn request_json(
        &self,
        method: &str,
        target: &str,
        body: Option<&Value>,
    ) -> Result<Value, ToolError> {
        let config = &self.config;
        let payload = match body {
            Some(value) => Some(serde_json::to_vec(value).map_err(|error| {
                ToolError::new(
                    "TOOL_HOST_FAILED",
                    format!("could not encode a tool host request: {error}"),
                )
            })?),
            None => None,
        };
        let exchange = async {
            let mut client = HttpClient::open(config).await?;
            client
                .send(method, target, config.token(), payload.as_deref())
                .await?;
            let head = client
                .read_head(config.max_header_bytes())
                .await
                .map_err(|error| request_read_error(error, target, config.max_response_bytes()))?;
            let mut body = client
                .into_body(&head, config.max_response_bytes())
                .map_err(|error| request_read_error(error, target, config.max_response_bytes()))?;
            let bytes = read_all(&mut body)
                .await
                .map_err(|error| request_read_error(error, target, config.max_response_bytes()))?;
            Ok::<(u16, Vec<u8>), ToolError>((head.status(), bytes))
        };
        let (status, bytes) = tokio::time::timeout(config.request_timeout(), exchange)
            .await
            .map_err(|_| {
                ToolError::new(
                    "TOOL_HOST_FAILED",
                    format!(
                        "tool host did not answer {target} within {:?}",
                        config.request_timeout()
                    ),
                )
            })??;
        parse_json_response(status, &bytes, target)
    }

    fn record_completed(&self, call_id: &str, outcome: TerminalOutcome) {
        self.dedupe.lock().record(call_id, outcome);
    }
}



struct InFlightGuard {
    inner: Arc<ClientInner>,
    call_id: String,
}

impl Drop for InFlightGuard {
    fn drop(&mut self) {
        self.inner.dedupe.lock().finish(&self.call_id);
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum GuardError {
    Cancelled,
    Deadline,
}



async fn guarded<F: Future>(
    deadline: Instant,
    cancel: &Cancellation,
    future: F,
) -> Result<F::Output, GuardError> {
    tokio::select! {
        biased;
        _ = cancel.cancelled() => Err(GuardError::Cancelled),
        result = tokio::time::timeout_at(deadline, future) => {
            result.map_err(|_| GuardError::Deadline)
        }
    }
}



async fn open_call(inner: &ClientInner, payload: &[u8]) -> Result<ResponseBody, ToolError> {
    let config = &inner.config;
    let mut client = HttpClient::open(config).await?;
    client
        .send("POST", "/v1/execute", config.token(), Some(payload))
        .await?;
    let head = client
        .read_head(config.max_header_bytes())
        .await
        .map_err(|error| {
            execute_read_error(
                error,
                config.max_response_bytes(),
                "before the tool host answered",
            )
        })?;
    if !(200..300).contains(&head.status()) {
        
        let mut body = client
            .into_body(&head, config.max_response_bytes())
            .map_err(|error| execute_rejected_error(error))?;
        let bytes = read_all(&mut body).await.map_err(execute_rejected_error)?;
        return Err(rejected_error(head.status(), &bytes));
    }
    client
        .into_body(&head, config.max_response_bytes())
        .map_err(|error| {
            execute_read_error(
                error,
                config.max_response_bytes(),
                "before the call stream started",
            )
        })
}




async fn send_cancel(inner: &ClientInner, request_id: &str) {
    let body = serde_json::json!({ "requestId": request_id });
    let _ = tokio::time::timeout(
        inner.config.cancel_timeout(),
        inner.request_json("POST", "/v1/cancel", Some(&body)),
    )
    .await;
}

fn terminal(result: Result<ToolOutput, ToolError>) -> RpcToolStream {
    Box::pin(futures_util::stream::once(async move {
        RpcToolEvent::Finished(result)
    }))
}

fn validate_call(call: &RpcToolCall) -> Result<(), ToolError> {
    for (field, value) in [
        ("requestId", &call.request_id),
        ("sessionId", &call.session_id),
        ("runId", &call.run_id),
        ("callId", &call.call_id),
        ("tool", &call.tool),
    ] {
        if value.trim().is_empty() {
            return Err(ToolError::new(
                "INVALID_INPUT",
                format!("a tool RPC call needs a non-empty {field}"),
            ));
        }
    }
    Ok(())
}

fn encode_execute_body(call: &RpcToolCall) -> Result<Vec<u8>, ToolError> {
    let workspace = call.workspace_root.to_str().ok_or_else(|| {
        ToolError::new(
            "INVALID_WORKSPACE",
            "the tool call workspace is not valid UTF-8",
        )
    })?;
    let body = wire::ExecuteBody {
        request_id: &call.request_id,
        session_id: &call.session_id,
        run_id: &call.run_id,
        call_id: &call.call_id,
        tool: &call.tool,
        input: &call.input,
        context: wire::ExecuteContext {
            workspace_root: workspace,
            read_only: call.read_only,
        },
        deadline_ms: call.deadline.map(|deadline| {
            u64::try_from(deadline.as_millis())
                .unwrap_or(u64::MAX)
                .max(1)
        }),
        idle_timeout_ms: call.idle_timeout.map(|idle| {
            u64::try_from(idle.as_millis())
                .unwrap_or(u64::MAX)
                .max(1)
        }),
    };
    serde_json::to_vec(&body).map_err(|error| {
        ToolError::new(
            "TOOL_HOST_FAILED",
            format!("could not encode the tool call: {error}"),
        )
    })
}

fn encode_json<T: Serialize>(value: &T) -> Result<Value, ToolError> {
    serde_json::to_value(value).map_err(|error| {
        ToolError::new(
            "TOOL_HOST_FAILED",
            format!("could not encode a tool host request: {error}"),
        )
    })
}

fn protocol_decode_error(operation: &str, error: serde_json::Error) -> ToolError {
    ToolError::new(
        "TOOL_HOST_FAILED",
        format!("tool host returned an invalid {operation} response: {error}"),
    )
}

fn deadline_error(call: &RpcToolCall, wait: Duration) -> ToolError {
    ToolError::new(
        "TOOL_OUTCOME_UNKNOWN",
        format!(
            "{} exceeded its {wait:?} deadline before the tool host answered; a side-effecting call may have run",
            call.tool
        ),
    )
}


fn execute_read_error(error: TransferError, cap: usize, stage: &str) -> ToolError {
    match error {
        TransferError::TooLarge => ToolError::new(
            "TOOL_RESPONSE_TOO_LARGE",
            format!("the tool host response exceeded the {cap} byte cap; the call may have run"),
        ),
        TransferError::Malformed(message) => ToolError::new(
            "TOOL_HOST_FAILED",
            format!("the tool host sent a malformed response: {message}"),
        ),
        TransferError::Io(error) => ToolError::new(
            "TOOL_OUTCOME_UNKNOWN",
            format!("the tool host connection failed {stage}: {error}; the call may have run"),
        ),
        TransferError::UnexpectedEof => ToolError::new(
            "TOOL_OUTCOME_UNKNOWN",
            format!("the tool host closed the connection {stage}; the call may have run"),
        ),
    }
}



fn execute_rejected_error(error: TransferError) -> ToolError {
    match error {
        TransferError::TooLarge => ToolError::new(
            "TOOL_RESPONSE_TOO_LARGE",
            "the tool host rejection exceeded the response byte cap",
        ),
        other => ToolError::new(
            "TOOL_HOST_FAILED",
            format!(
                "the tool host rejected the call but the rejection could not be read: {other:?}"
            ),
        ),
    }
}


fn request_read_error(error: TransferError, target: &str, cap: usize) -> ToolError {
    match error {
        TransferError::TooLarge => ToolError::new(
            "TOOL_RESPONSE_TOO_LARGE",
            format!("the tool host response for {target} exceeded the {cap} byte cap"),
        ),
        TransferError::Malformed(message) => ToolError::new(
            "TOOL_HOST_FAILED",
            format!("the tool host sent a malformed response for {target}: {message}"),
        ),
        TransferError::Io(error) => ToolError::new(
            "TOOL_HOST_FAILED",
            format!("the tool host connection failed for {target}: {error}"),
        ),
        TransferError::UnexpectedEof => ToolError::new(
            "TOOL_HOST_FAILED",
            format!("the tool host closed the connection before answering {target}"),
        ),
    }
}

fn rejected_error(status: u16, bytes: &[u8]) -> ToolError {
    if let Ok(value) = serde_json::from_slice::<Value>(bytes) {
        if let Some(error) = wire_error(&value) {
            return error;
        }
    }
    ToolError::new(
        status_code(status),
        format!("tool host rejected the call with HTTP {status}"),
    )
}

fn parse_json_response(status: u16, bytes: &[u8], target: &str) -> Result<Value, ToolError> {
    let parsed = serde_json::from_slice::<Value>(bytes).ok();
    if !(200..300).contains(&status) {
        if let Some(value) = &parsed {
            if let Some(error) = wire_error(value) {
                return Err(error);
            }
        }
        return Err(ToolError::new(
            status_code(status),
            format!("tool host returned HTTP {status} for {target}"),
        ));
    }
    let value = parsed.ok_or_else(|| {
        ToolError::new(
            "TOOL_HOST_FAILED",
            format!("tool host returned a non-JSON body for {target}"),
        )
    })?;
    if let Some(error) = wire_error(&value) {
        return Err(error);
    }
    Ok(value)
}

fn wire_error(value: &Value) -> Option<ToolError> {
    if value.get("ok").and_then(Value::as_bool) != Some(false) {
        return None;
    }
    let error = value.get("error")?;
    let code = error
        .get("code")
        .and_then(Value::as_str)
        .unwrap_or("TOOL_HOST_FAILED");
    let message = error
        .get("message")
        .and_then(Value::as_str)
        .unwrap_or("tool host rejected the request");
    Some(ToolError::new(code, message))
}


fn status_code(status: u16) -> &'static str {
    match status {
        401 => "UNAUTHORIZED",
        403 => "TOOL_NOT_ALLOWED",
        404 => "NOT_FOUND",
        405 => "METHOD_NOT_ALLOWED",
        413 => "PAYLOAD_TOO_LARGE",
        429 => "SESSION_LIMIT_EXCEEDED",
        503 => "SHUTTING_DOWN",
        _ => "TOOL_HOST_FAILED",
    }
}


fn encode_query(value: &str) -> String {
    use std::fmt::Write as _;
    let mut encoded = String::with_capacity(value.len());
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                encoded.push(byte as char);
            }
            _ => {
                let _ = write!(encoded, "%{byte:02X}");
            }
        }
    }
    encoded
}
