use crate::agent::runner::{AgentLoopManager, RunInput};
use crate::runtime::actor::{
    Durability, PendingEvent, RuntimeError, SessionShardRouter, SessionSnapshot,
};
use crate::session::contracts::{
    SessionAnswerInteractionRequest, SessionAnswerPermissionRequest, SessionError, SessionPolicyUpdate,
    SessionSubmitRequest,
};
use crate::storage::v3::import::ImportProgress;
use crate::transport::flow::CreditWindow;
use crate::transport::protocol::{
    ClientMessage, PROTOCOL_VERSION, ServerMessage, WireAck, WireAdmitRun, WireAppendStream,
    WireControlCommand, WireControlState, WireEnvelope, WireError, WireEventBatch, WireFileEditState,
    WireHealthResponse, WireHistoryState, WirePong, WireQueueState, WireReady,
    WireRecordStateResponse, WireRunAdmission, WireSessionListResponse, WireSessionRepairResponse,
    WireSnapshotResponse, WireStreamEvent, WireTicket, WireUiSnapshotResponse,
    decode_client_message, decode_wire, encode_server_message, encode_wire, wire_envelope,
};
use crate::transport::tickets::{TicketStore, UiScope};
use futures_util::{SinkExt, StreamExt};
use prost::Message as ProstMessage;
use serde_json::Value;
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use thiserror::Error;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{Semaphore, watch};
use tokio::time::timeout;
use tokio_tungstenite::{
    WebSocketStream, accept_hdr_async_with_config,
    tungstenite::{Message, protocol::WebSocketConfig},
};
use tracing::Instrument;

pub(crate) const MAX_FRAME_BYTES: usize = 1024 * 1024;













pub(crate) const BLOCKING_IO_PERMITS: usize = 64;




pub(crate) const FRAME_REST_TIMEOUT: Duration = Duration::from_secs(30);


const JSON_WEBSOCKET_IDLE_TIMEOUT: Duration = Duration::from_secs(300);
pub const HANDSHAKE_CAPABILITIES: &[&str] = &[
    "workspace_index",
    "file_edit",
    "flow",
    "office_extract",
    "health",
    "shutdown",
    "admit_run",
    "finish_run",
    "activate_run",
    "queue_mutation",
    "queue_read",
    "control_command",
    "control_current_v1",
    "control_state",
    "execution_lease",
    "history_command",
    "session_list",
    "session_repair",
    "session_badges_v1",
    "import_projection",
    "append_stream",
    "append_receipts",
    "control_multiplex",
    "critical_control_connection",
    "resource_wait",
    "snapshot",
    "replay",
    "subscribe",
    "ui_ticket",
    "ui_projection",
    "record_state_v1",
    "credit_window",
    "history_outbox_maintenance",
    "provider_bridge",
    "agent_loop",
    
    "session_engine",
];

type WebSocket = WebSocketStream<TcpStream>;

#[derive(Debug, Error)]
pub enum TransportError {
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("websocket error: {0}")]
    WebSocket(#[from] tokio_tungstenite::tungstenite::Error),
    #[error("protocol error: {0}")]
    Protocol(String),
}











#[derive(Clone)]
pub struct SessionRuntime {
    loops: AgentLoopManager,
    engine: Arc<crate::session::SessionEngine>,
}

impl SessionRuntime {
    
    
    
    
    pub fn new(
        hot: Option<Arc<crate::storage::jsonl::hot::HotOps>>,
        router: Arc<SessionShardRouter>,
        history_service: Option<Arc<dyn crate::storage::history_service::HistoryService>>,
    ) -> Self {
        Self::build(hot, router, history_service, None)
    }

    
    
    
    
    
    pub fn with_tool_host(
        hot: Option<Arc<crate::storage::jsonl::hot::HotOps>>,
        router: Arc<SessionShardRouter>,
        history_service: Option<Arc<dyn crate::storage::history_service::HistoryService>>,
        rpc: Arc<dyn crate::session::tools::RpcToolClient>,
    ) -> Self {
        Self::build(hot, router, history_service, Some(rpc))
    }

    fn build(
        hot: Option<Arc<crate::storage::jsonl::hot::HotOps>>,
        router: Arc<SessionShardRouter>,
        history_service: Option<Arc<dyn crate::storage::history_service::HistoryService>>,
        rpc: Option<Arc<dyn crate::session::tools::RpcToolClient>>,
    ) -> Self {
        let loops = AgentLoopManager::new(hot.clone()).with_router(Arc::clone(&router));
        let (tools, tool_host) = match rpc {
            Some(rpc) => (
                Arc::new(crate::session::tools::ToolRouter::new(
                    crate::session::tools::native::tools(),
                    Arc::clone(&rpc),
                )),
                Some(Arc::new(crate::session::tools::ToolHostSessions::new(rpc))),
            ),
            None => (
                Arc::new(crate::session::tools::ToolRouter::new(
                    crate::session::tools::native::tools(),
                    Arc::new(crate::session::tools::UnavailableRpcToolClient),
                )),
                None,
            ),
        };
        
        let history = hot.as_ref().and_then(|hot| {
            hot.store()
                .as_any()
                .downcast_ref::<crate::storage::v3::runtime_root::V3RuntimeRoot>()
                .map(|root| crate::session::SessionHistory::new(Arc::clone(root.store().store())))
        });
        let mut engine =
            crate::session::SessionEngine::new(loops.clone(), tools).with_router(router);
        if let Some(tool_host) = tool_host {
            engine = engine.with_tool_host(tool_host);
        }
        if let Some(history) = history {
            engine = engine.with_history(history);
        }
        
        engine = engine.with_history_writer(history_service);
        Self {
            engine: Arc::new(engine),
            loops,
        }
    }

    pub(crate) fn engine(&self) -> &crate::session::SessionEngine {
        &self.engine
    }

    
    pub(crate) fn loops(&self) -> AgentLoopManager {
        self.loops.clone()
    }
}








pub struct ServedState {
    pub hot: Arc<crate::storage::jsonl::hot::HotOps>,
    pub router: Arc<SessionShardRouter>,
    pub history: Arc<dyn crate::storage::history_service::HistoryService>,
}









#[derive(Debug, Default)]
pub struct StartupState {
    gave_up: AtomicBool,
}

impl StartupState {
    
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    
    pub fn give_up(&self) {
        self.gave_up.store(true, Ordering::Release);
    }

    pub fn gave_up(&self) -> bool {
        self.gave_up.load(Ordering::Acquire)
    }
}

#[derive(Clone)]
pub struct TransportContext {
    pub workspace_index: Arc<crate::workspace::index::WorkspaceIndex>,
    pub token: Arc<str>,
    pub control_budget: Arc<crate::transport::control::ControlBudget>,
    pub tickets: Arc<TicketStore>,
    pub shutdown: watch::Sender<bool>,
    
    
    pub flow: Option<Arc<crate::flow::FlowStore>>,
    
    
    
    
    pub services: Arc<std::sync::OnceLock<Arc<ServedState>>>,
    
    
    
    pub upgrade: Option<Arc<ImportProgress>>,
    
    pub startup: Arc<StartupState>,
    
    
    
    
    
    
    pub session_engine: Arc<std::sync::OnceLock<SessionRuntime>>,
    
    pub test_reset_gate: Option<Arc<tokio::sync::RwLock<()>>>,
    
    pub blocking: Arc<Semaphore>,
}

impl TransportContext {
    
    
    
    
    
    pub fn blocking_slots() -> Arc<Semaphore> {
        crate::runtime::actor::blocking_slots()
    }

    
    pub fn served(&self) -> Option<Arc<ServedState>> {
        self.services.get().cloned()
    }

    
    
    
    
    
    
    
    
    
    pub fn unavailable(&self) -> Option<(&'static str, &'static str)> {
        if self.services.get().is_some() {
            return None;
        }
        if self.startup.gave_up() {
            return Some((
                "STORAGE_UNAVAILABLE",
                "the session store did not become available",
            ));
        }
        match self.upgrade.as_ref() {
            Some(progress) if progress.is_importing() => Some((
                "upgrading",
                "the session store is still being converted from v2",
            )),
            
            _ => Some((
                "upgrading",
                "the runtime is still starting its session store",
            )),
        }
    }

    
    
    
    
    
    
    
    
    
    pub fn upgrade_status(&self) -> Value {
        let mut status = self
            .upgrade
            .as_ref()
            .map(|progress| progress.status())
            .unwrap_or_else(|| serde_json::json!({"done": 0, "total": 0, "failed": 0}));
        let phase = if self.services.get().is_some() {
            "ready"
        } else if self.startup.gave_up() {
            "failed"
        } else if self
            .upgrade
            .as_ref()
            .is_some_and(|progress| progress.is_importing())
        {
            "importing"
        } else {
            "starting"
        };
        status["phase"] = Value::from(phase);
        status
    }

    fn ready(&self, transport: &str) -> ServerMessage {
        ServerMessage::Ready {
            protocol: PROTOCOL_VERSION.to_owned(),
            transport: transport.to_owned(),
            capabilities: HANDSHAKE_CAPABILITIES
                .iter()
                .map(|value| (*value).to_owned())
                .collect(),
        }
    }

    fn wire_ready(&self, transport: &str) -> WireEnvelope {
        WireEnvelope {
            request_id: String::new(),
            session_id: String::new(),
            epoch: 0,
            revision: 0,
            body: Some(wire_envelope::Body::Ready(WireReady {
                protocol: PROTOCOL_VERSION.to_owned(),
                transport: transport.to_owned(),
                capabilities: HANDSHAKE_CAPABILITIES
                    .iter()
                    .map(|value| (*value).to_owned())
                    .collect(),
            })),
        }
    }
}

pub async fn serve_websocket(
    listener: TcpListener,
    context: TransportContext,
    mut shutdown: watch::Receiver<bool>,
) -> Result<(), TransportError> {
    let slots = Arc::new(Semaphore::new(256));
    loop {
        tokio::select! {
            _ = shutdown.changed() => return Ok(()),
            accepted = listener.accept() => {
                let (stream, _) = accepted?;
                let Ok(permit) = slots.clone().try_acquire_owned() else { continue; };
                let child_context = context.clone();
                tokio::spawn(async move {
                    let _permit = permit;
                    if let Err(error) = handle_websocket(stream, child_context).await {
                        tracing::warn!(event = "transport.failed", transport = "websocket",
                            error_kind = crate::logging::error_kind(&error), "WebSocket connection failed");
                    }
                }.instrument(tracing::error_span!("connection", transport = "websocket", connection_id = %uuid::Uuid::new_v4())));
            }
        }
    }
}

async fn handle_websocket(
    stream: TcpStream,
    context: TransportContext,
) -> Result<(), TransportError> {
    let config = WebSocketConfig::default()
        .max_message_size(Some(MAX_FRAME_BYTES))
        .max_frame_size(Some(MAX_FRAME_BYTES));
    let mut socket = timeout(
        Duration::from_secs(5),
        accept_hdr_async_with_config(
            stream,
            |request: &tokio_tungstenite::tungstenite::handshake::server::Request, response| {
                if request.uri().path() != "/runtime" {
                    return Err(tokio_tungstenite::tungstenite::http::Response::builder()
                        .status(404)
                        .body(Some("not found".into()))
                        .unwrap());
                }
                Ok(response)
            },
            Some(config),
        ),
    )
    .await
    .map_err(|_| TransportError::Protocol("websocket upgrade timed out".into()))??;
    let first = match timeout(Duration::from_secs(5), socket.next())
        .await
        .map_err(|_| TransportError::Protocol("hello timed out".into()))?
    {
        Some(Ok(message)) => message,
        Some(Err(error)) => return Err(error.into()),
        None => return Ok(()),
    };

    match first {
        Message::Text(text) => {
            if !authenticate_json(text.as_bytes(), &context)? {
                send_json(
                    &mut socket,
                    &ServerMessage::Error {
                        code: "UNAUTHENTICATED".to_owned(),
                        message: "hello authentication failed".to_owned(),
                    },
                )
                .await?;
                let _ = socket.close(None).await;
                return Ok(());
            }
            send_json(&mut socket, &context.ready("websocket")).await?;
            handle_json_websocket(socket, context).await
        }
        Message::Binary(bytes) => {
            let hello =
                decode_wire(&bytes).map_err(|error| TransportError::Protocol(error.to_string()))?;
            let scope = if authenticate_wire(&hello, &context) {
                None
            } else {
                let ticket = match &hello.body {
                    Some(wire_envelope::Body::Hello(hello)) => {
                        context
                            .tickets
                            .consume(&hello.token, &hello.client_id)
                            .await
                    }
                    _ => None,
                };
                match ticket {
                    Some(scope) => Some(scope),
                    None => {
                        tracing::warn!(
                            event = "transport.auth_rejected",
                            "Runtime authentication rejected"
                        );
                        send_wire(
                            &mut socket,
                            &wire_error_envelope("UNAUTHENTICATED", "hello authentication failed"),
                        )
                        .await?;
                        let _ = socket.close(None).await;
                        return Ok(());
                    }
                }
            };
            let mut ready = context.wire_ready("websocket");
            if scope.is_some() {
                if let Some(wire_envelope::Body::Ready(ref mut body)) = ready.body {
                    body.capabilities = [
                        "health",
                        "snapshot",
                        "replay",
                        "subscribe",
                        "credit_window",
                        "ui_projection",
                        "record_state_v1",
                        "queue_read",
                        "control_state",
                        "history_command",
                        "history_state",
                        "session_list",
                    ]
                    .iter()
                    .map(|value| (*value).into())
                    .collect();
                }
            }
            send_wire(&mut socket, &ready).await?;
            handle_wire_websocket(socket, context, scope).await
        }
        Message::Ping(payload) => {
            let _ = socket.send(Message::Pong(payload)).await?;
            Ok(())
        }
        other => Err(TransportError::Protocol(format!(
            "expected hello frame, got {other:?}"
        ))),
    }
}

async fn handle_json_websocket(
    mut socket: WebSocket,
    context: TransportContext,
) -> Result<(), TransportError> {
    loop {
        let Ok(message) = timeout(JSON_WEBSOCKET_IDLE_TIMEOUT, socket.next()).await else {
            let _ = socket.close(None).await;
            return Err(TransportError::Protocol(
                "websocket idle timeout".to_owned(),
            ));
        };
        let Some(message) = message else {
            return Ok(());
        };
        match message? {
            Message::Text(text) => {
                if handle_json_message(text.as_bytes(), &context, &mut socket).await? {
                    return Ok(());
                }
            }
            Message::Binary(bytes) => {
                if handle_json_message(&bytes, &context, &mut socket).await? {
                    return Ok(());
                }
            }
            Message::Ping(payload) => socket.send(Message::Pong(payload)).await?,
            Message::Close(_) => return Ok(()),
            Message::Pong(_) | Message::Frame(_) => {}
        }
    }
}

async fn handle_wire_websocket(
    mut socket: WebSocket,
    context: TransportContext,
    scope: Option<UiScope>,
) -> Result<(), TransportError> {
    while let Some(message) = socket.next().await {
        match message? {
            Message::Binary(bytes) => {
                let request = decode_wire(&bytes)
                    .map_err(|error| TransportError::Protocol(error.to_string()))?;
                if scope
                    .as_ref()
                    .is_some_and(|scope| !ui_command_allowed(&request, scope))
                {
                    let mut error = wire_error_envelope(
                        "FORBIDDEN",
                        "ticket does not authorize this operation or session",
                    );
                    error.request_id = request.request_id;
                    send_wire(&mut socket, &error).await?;
                    continue;
                }
                if matches!(request.body, Some(wire_envelope::Body::Subscribe(_))) {
                    return handle_wire_subscription(socket, context, request).await;
                }
                let (response, should_shutdown) = execute_wire(request, &context, false).await;
                send_wire(&mut socket, &response).await?;
                if should_shutdown {
                    let _ = context.shutdown.send(true);
                    return Ok(());
                }
            }
            Message::Ping(payload) => socket.send(Message::Pong(payload)).await?,
            Message::Close(_) => return Ok(()),
            Message::Text(_) => {
                send_wire(
                    &mut socket,
                    &wire_error_envelope(
                        "BINARY_REQUIRED",
                        "authenticated binary connection requires protobuf frames",
                    ),
                )
                .await?;
            }
            Message::Pong(_) | Message::Frame(_) => {}
        }
    }
    Ok(())
}

fn ui_command_allowed(request: &WireEnvelope, scope: &UiScope) -> bool {
    match request.body {
        Some(wire_envelope::Body::Health(_)) | Some(wire_envelope::Body::Ping(_)) => true,
        Some(wire_envelope::Body::QueueRead(_))
        | Some(wire_envelope::Body::UiSnapshot(_))
        | Some(wire_envelope::Body::RecordState(_))
        | Some(wire_envelope::Body::Snapshot(_))
        | Some(wire_envelope::Body::Replay(_))
        | Some(wire_envelope::Body::Subscribe(_)) => request.session_id == scope.session_id,
        _ => false,
    }
}

async fn close_websocket(socket: &mut WebSocket, reason: &'static str) {
    use tokio_tungstenite::tungstenite::protocol::{CloseFrame, frame::coding::CloseCode};
    
    let _ = timeout(Duration::from_secs(1), async {
        socket
            .close(Some(CloseFrame {
                code: CloseCode::Policy,
                reason: reason.into(),
            }))
            .await?;
        while let Some(message) = socket.next().await {
            if matches!(message?, Message::Close(_)) {
                break;
            }
        }
        Ok::<(), tokio_tungstenite::tungstenite::Error>(())
    })
    .await;
}

fn snapshot_envelope(
    request_id: String,
    session_id: String,
    snapshot: SessionSnapshot,
) -> WireEnvelope {
    WireEnvelope {
        request_id,
        session_id,
        epoch: snapshot.epoch,
        revision: snapshot.revision,
        body: Some(wire_envelope::Body::SnapshotResponse(WireSnapshotResponse {
            epoch: snapshot.epoch,
            revision: snapshot.revision,
            active_run_id: snapshot.active_run_id,
            cursor: snapshot.cursor,
            retained_from: snapshot.retained_from,
        })),
    }
}

async fn handle_wire_subscription(
    mut socket: WebSocket,
    context: TransportContext,
    request: WireEnvelope,
) -> Result<(), TransportError> {
    let session_id = request.session_id.clone();
    let request_id = request.request_id.clone();
    let after = match request.body {
        Some(wire_envelope::Body::Subscribe(subscribe)) => subscribe.after,
        _ => return Ok(()),
    };
    
    if let Some((code, message)) = context.unavailable() {
        send_wire(
            &mut socket,
            &WireEnvelope {
                request_id,
                session_id,
                epoch: 0,
                revision: 0,
                body: Some(wire_error(code, message)),
            },
        )
        .await?;
        return Ok(());
    }
    let services = context.served().expect("no reason to be unavailable");
    let (snapshot, backlog, mut receiver) =
        match services.router.subscribe(session_id.clone(), after).await {
            Ok(value) => value,
            Err(error) => {
                send_wire(
                    &mut socket,
                    &WireEnvelope {
                        request_id,
                        session_id,
                        epoch: 0,
                        revision: 0,
                        body: Some(error_to_wire(error)),
                    },
                )
                .await?;
                close_websocket(&mut socket, "RESYNC_REQUIRED").await;
                return Ok(());
            }
        };
    let epoch = snapshot.epoch;
    let revision = snapshot.revision;
    send_wire(
        &mut socket,
        &snapshot_envelope(request_id.clone(), session_id.clone(), snapshot),
    )
    .await?;

    let mut backlog: VecDeque<_> = backlog.into_iter().map(Arc::new).collect();
    let mut pending = backlog.pop_front();
    let mut credits = CreditWindow::new(after, 64, 2 * 1024 * 1024);
    let mut shutdown = context.shutdown.subscribe();
    loop {
        if let Some(event) = pending.as_ref() {
            let envelope = WireEnvelope {
                request_id: request_id.clone(),
                session_id: session_id.clone(),
                epoch,
                revision,
                body: Some(wire_envelope::Body::EventBatch(WireEventBatch {
                    events: vec![WireStreamEvent {
                        sequence: event.sequence,
                        run_id: event.run_id.clone(),
                        kind: event.kind.clone(),
                        payload: event.payload.clone(),
                        ephemeral: event.ephemeral,
                    }],
                })),
            };
            let encoded = encode_wire(&envelope);
            if encoded.len() > MAX_FRAME_BYTES {
                send_wire(
                    &mut socket,
                    &wire_error_envelope("RESYNC_REQUIRED", "event exceeds transport limit"),
                )
                .await?;
                close_websocket(&mut socket, "RESYNC_REQUIRED").await;
                return Ok(());
            }
            if credits.available(encoded.len()) {
                if !event.ephemeral {
                    credits
                        .sent(event.sequence, encoded.len())
                        .map_err(|error| TransportError::Protocol(error.into()))?;
                }
                send_binary(&mut socket, encoded).await?;
                pending = backlog.pop_front();
                continue;
            }
            if event.ephemeral {
                
                pending = backlog.pop_front();
                continue;
            }
        }
        tokio::select! {
            _ = shutdown.changed() => return Ok(()),
            message = timeout(Duration::from_secs(45), socket.next()) => {
                match message.map_err(|_| TransportError::Protocol("subscriber heartbeat timed out".into()))? {
                    None | Some(Ok(Message::Close(_))) => return Ok(()),
                    Some(Ok(Message::Ping(payload))) => socket.send(Message::Pong(payload)).await?,
                    Some(Ok(Message::Binary(bytes))) => {
                        let request = decode_wire(&bytes).map_err(|error| TransportError::Protocol(error.to_string()))?;
                        match request.body {
                            Some(wire_envelope::Body::Credit(credit)) if request.session_id == session_id && request.request_id == request_id => {
                                if let Err(error) = credits.ack(credit.through_sequence) {
                                    send_wire(&mut socket, &wire_error_envelope("INVALID_CREDIT", error)).await?;
                                    close_websocket(&mut socket, "INVALID_CREDIT").await;
                                    return Ok(());
                                }
                            }
                            Some(wire_envelope::Body::Ping(_)) => send_wire(&mut socket, &WireEnvelope {
                                request_id: request.request_id, body: Some(wire_envelope::Body::Pong(WirePong {})), ..Default::default()
                            }).await?,
                            _ => send_wire(&mut socket, &wire_error_envelope("SUBSCRIPTION_READ_ONLY", "only credit, ping and close are accepted")).await?,
                        }
                    }
                    Some(Ok(Message::Text(_))) => send_wire(&mut socket, &wire_error_envelope("BINARY_REQUIRED", "protobuf required")).await?,
                    Some(Ok(Message::Pong(_))) | Some(Ok(Message::Frame(_))) => {},
                    Some(Err(error)) => return Err(error.into()),
                }
            }
            event = receiver.recv(), if pending.is_none() => {
                match event {
                    Some(event) => pending = Some(event),
                    None => {
                        send_wire(&mut socket, &wire_error_envelope("RESYNC_REQUIRED", "live mailbox overflowed or actor stopped")).await?;
                        close_websocket(&mut socket, "RESYNC_REQUIRED").await;
                        return Ok(());
                    }
                }
            }
        }
    }
}

async fn handle_json_message(
    bytes: &[u8],
    context: &TransportContext,
    socket: &mut WebSocket,
) -> Result<bool, TransportError> {
    match decode_client_message(bytes) {
        Ok(ClientMessage::Health) => {
            send_json(
                socket,
                &ServerMessage::Health {
                    ok: true,
                    protocol: PROTOCOL_VERSION.to_owned(),
                },
            )
            .await?;
        }
        Ok(ClientMessage::Ping) => send_json(socket, &ServerMessage::Pong).await?,
        Ok(ClientMessage::Shutdown) => {
            let _ = context.shutdown.send(true);
            send_json(
                socket,
                &ServerMessage::Ack {
                    request: "shutdown".to_owned(),
                },
            )
            .await?;
            return Ok(true);
        }
        Ok(ClientMessage::Hello { .. }) => {
            send_json(
                socket,
                &ServerMessage::Error {
                    code: "ALREADY_AUTHENTICATED".to_owned(),
                    message: "hello was already completed".to_owned(),
                },
            )
            .await?;
        }
        Err(error) => {
            send_json(
                socket,
                &ServerMessage::Error {
                    code: "INVALID_MESSAGE".to_owned(),
                    message: error.to_string(),
                },
            )
            .await?;
        }
    }
    Ok(false)
}

async fn execute_wire(
    request: WireEnvelope,
    context: &TransportContext,
    local_control: bool,
) -> (WireEnvelope, bool) {
    let operation = wire_operation(request.body.as_ref());
    let span = tracing::error_span!("runtime_command", request_id = %request.request_id,
        session_id = %request.session_id, operation);
    async {
        let started = std::time::Instant::now();
        let reset = matches!(&request.body, Some(wire_envelope::Body::HistoryCommand(command)) if command.operation == "test_reset_runtime");
        let mut read_guard = None;
        let mut reset_guard = None;
        if let Some(gate) = &context.test_reset_gate {
            if reset { reset_guard = Some(gate.write().await); }
            else { read_guard = Some(gate.read().await); }
        }
        let shutdown = matches!(&request.body, Some(wire_envelope::Body::Shutdown(_)));
        let response = execute_wire_inner(request, context, local_control).await;
        drop(read_guard);
        drop(reset_guard);
        if let Some(wire_envelope::Body::Error(error)) = &response.body {
            if error.code == "REVISION_CONFLICT" {
                tracing::debug!(event = "runtime.revision_conflict", expected = ?error.expected, actual = ?error.actual,
                    duration_ms = started.elapsed().as_millis() as u64, "Control revision advanced");
            } else {
                tracing::warn!(event = "runtime.command_failed", code = %error.code,
                    duration_ms = started.elapsed().as_millis() as u64, "Runtime command failed");
            }
        } else {
            tracing::debug!(event = "runtime.command_completed", duration_ms = started.elapsed().as_millis() as u64,
                "Runtime command completed");
        }
        (response, shutdown)
    }.instrument(span).await
}














async fn run_blocking<T: Send + 'static>(
    slots: &Semaphore,
    operation: impl FnOnce() -> T + Send + 'static,
) -> Result<T, tokio::task::JoinError> {
    
    let _permit = slots.acquire().await.ok();
    tokio::task::spawn_blocking(operation).await
}

fn wire_operation(body: Option<&wire_envelope::Body>) -> &'static str {
    use wire_envelope::Body;
    match body {
        Some(Body::WorkspaceIndexCommand(_)) => "workspace_index",
        Some(Body::FileEditCommand(_)) => "file_edit",
        Some(Body::FlowCommand(_)) => "flow",
        Some(Body::OfficeExtractCommand(_)) => "office_extract",
        Some(Body::QueueRead(_)) => "queue_read",
        Some(Body::QueueMutation(_)) => "queue_mutation",
        Some(Body::ControlCommand(_)) => "control",
        Some(Body::HistoryCommand(_)) => "history",
        Some(Body::SessionList(_)) => "session_list",
        Some(Body::SessionRepair(_)) => "session_repair",
        Some(Body::ImportProjection(_)) => "import_projection",
        Some(Body::ImportStream(_)) => "import_stream",
        Some(Body::ActivateRun(_)) => "activate_run",
        Some(Body::SeedUi(_)) => "seed_ui",
        Some(Body::UiSnapshot(_)) => "ui_snapshot",
        Some(Body::RecordState(_)) => "record_state",
        Some(Body::IssueTicket(_)) => "issue_ticket",
        Some(Body::FinishRun(_)) => "finish_run",
        Some(Body::Health(_)) => "health",
        Some(Body::Shutdown(_)) => "shutdown",
        Some(Body::Ping(_)) => "ping",
        Some(Body::AdmitRun(_)) => "admit_run",
        Some(Body::AppendStream(_)) => "append_stream",
        Some(Body::Snapshot(_)) => "snapshot",
        Some(Body::Replay(_)) => "replay",
        Some(Body::Subscribe(_)) => "subscribe",
        _ => "other",
    }
}


#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionStopRequest {
    loop_id: String,
}





#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionTailRequest {
    
    #[serde(default)]
    session_id: Option<String>,
    run_id: String,
    #[serde(default)]
    after: u64,
    #[serde(default)]
    text_after: u64,
}

fn session_engine(
    context: &TransportContext,
) -> Result<&crate::session::SessionEngine, wire_envelope::Body> {
    context.session_engine.get().map(SessionRuntime::engine).ok_or_else(|| {
        wire_error("STORAGE_UNAVAILABLE", "the session runtime is not available")
    })
}

fn decode_session_control<T: serde::de::DeserializeOwned>(
    command: &WireControlCommand,
) -> Result<T, wire_envelope::Body> {
    serde_json::from_slice(&command.payload).map_err(|error| {
        let message = if command.operation == "session_run_input" {
            error.to_string()
        } else {
            format!("invalid {} payload: {error}", command.operation)
        };
        wire_error("INVALID_COMMAND", &message)
    })
}

fn encode_session_control(
    value: &impl serde::Serialize,
    description: &str,
) -> Result<Vec<u8>, wire_envelope::Body> {
    serde_json::to_vec(value).map_err(|error| {
        wire_error("INVALID_COMMAND", &format!("cannot encode the {description}: {error}"))
    })
}

fn session_error(error: SessionError) -> wire_envelope::Body {
    wire_error(&error.code, &error.message)
}

async fn session_control_reply(
    command: &WireControlCommand,
    context: &TransportContext,
    session_id: &str,
    request_id: &str,
) -> Result<Option<wire_envelope::Body>, wire_envelope::Body> {
    let state_json = match command.operation.as_str() {
        "session_submit" => {
            let submit: SessionSubmitRequest = decode_session_control(command)?;
            let receipt = session_engine(context)?.submit(submit).await.map_err(session_error)?;
            encode_session_control(&receipt, "session submit receipt")?
        }
        "session_run_input" => {
            let input: RunInput = decode_session_control(command)?;
            let accepted = session_engine(context)?
                .deliver_run_input(session_id, request_id, input)
                .await
                .map_err(session_error)?;
            if accepted { br#"{"accepted":true}"#.to_vec() } else { br#"{"accepted":false}"#.to_vec() }
        }
        "session_stop" => {
            let stop: SessionStopRequest = decode_session_control(command)?;
            session_engine(context)?.stop(&stop.loop_id).await.map_err(session_error)?;
            br#"{"ok":true}"#.to_vec()
        }
        "session_policy" => {
            let update: SessionPolicyUpdate = decode_session_control(command)?;
            let applied = session_engine(context)?.update_policy(session_id, &update);
            let state = serde_json::json!({ "applied": applied });
            serde_json::to_vec(&state).unwrap_or_default()
        }
        "session_tail" => {
            let tail: SessionTailRequest = decode_session_control(command)?;
            let snapshot = crate::live::LiveBus::shared().tail(
                tail.session_id.as_deref().unwrap_or(session_id),
                &tail.run_id,
                tail.after,
                tail.text_after,
            );
            encode_session_control(&snapshot, "session tail")?
        }
        "session_answer_permission" => {
            let answer: SessionAnswerPermissionRequest = decode_session_control(command)?;
            let receipt = session_engine(context)?
                .answer_permission(session_id, answer).await.map_err(session_error)?;
            encode_session_control(&receipt, "session answer receipt")?
        }
        "session_answer_interaction" => {
            let answer: SessionAnswerInteractionRequest = decode_session_control(command)?;
            let receipt = session_engine(context)?
                .answer_interaction(session_id, answer).await.map_err(session_error)?;
            encode_session_control(&receipt, "session answer receipt")?
        }
        _ => return Ok(None),
    };
    Ok(Some(wire_envelope::Body::ControlState(WireControlState { state_json })))
}

fn liveness_reply(body: Option<&wire_envelope::Body>) -> Option<wire_envelope::Body> {
    let reply = match body? {
        wire_envelope::Body::Health(_) => wire_envelope::Body::HealthResponse(WireHealthResponse {
            ok: true,
            protocol: PROTOCOL_VERSION.to_owned(),
        }),
        wire_envelope::Body::Ping(_) => wire_envelope::Body::Pong(WirePong {}),
        wire_envelope::Body::Shutdown(_) => wire_envelope::Body::Ack(WireAck {
            request: "shutdown".to_owned(),
        }),
        _ => return None,
    };
    Some(reply)
}

fn is_upgrade_status(body: &Option<wire_envelope::Body>) -> bool {
    match body {
        Some(wire_envelope::Body::HistoryCommand(command)) => {
            command.operation == "storage_upgrade_status"
        }
        _ => false,
    }
}

async fn execute_wire_inner(
    request: WireEnvelope,
    context: &TransportContext,
    local_control: bool,
) -> WireEnvelope {
    let request_id = request.request_id.clone();
    let session_id = request.session_id.clone();
    let envelope = |body| WireEnvelope {
        request_id: request_id.clone(),
        session_id: session_id.clone(),
        epoch: request.epoch,
        revision: request.revision,
        body: Some(body),
    };

    
    if let Some(reply) = liveness_reply(request.body.as_ref()) {
        return envelope(reply);
    }
    
    if is_upgrade_status(&request.body) {
        let status = context.upgrade_status();
        return envelope(wire_envelope::Body::HistoryState(WireHistoryState {
            state_json: serde_json::to_vec(&status).unwrap_or_default(),
        }));
    }
    
    if let Some((code, message)) = context.unavailable() {
        return envelope(wire_error(code, message));
    }
    let services = context.served().expect("no reason to be unavailable");
    let router = &services.router;
    let hot = &services.hot;
    let history = &services.history;

    match request.body {
        Some(wire_envelope::Body::WorkspaceIndexCommand(command)) => {
            if !local_control {
                return envelope(wire_error(
                    "FORBIDDEN",
                    "workspace indexing requires private control transport",
                ));
            }
            match context
                .workspace_index
                .command(command.operation, command.payload)
                .await
            {
                Ok(state_json) => envelope(wire_envelope::Body::WorkspaceIndexState(
                    crate::transport::protocol::WireWorkspaceIndexState { state_json },
                )),
                Err(error) => envelope(wire_error(error.code(), &error.to_string())),
            }
        }
        Some(wire_envelope::Body::WorkspaceIndexState(_)) => envelope(wire_error(
            "INVALID_COMMAND",
            "workspace_index_state is a response-only message",
        )),
        Some(wire_envelope::Body::FileEditCommand(command)) => {
            if !local_control {
                return envelope(wire_error(
                    "FORBIDDEN",
                    "file editing requires private control transport",
                ));
            }
            if command.operation != "apply" && command.operation != "check" {
                return envelope(wire_error(
                    "INVALID_COMMAND",
                    "file_edit operation must be apply or check",
                ));
            }
            match run_blocking(&context.blocking, move || {
                crate::file_edit::apply(&command.payload)
            })
            .await
            {
                Ok(Ok(state_json)) => envelope(wire_envelope::Body::FileEditState(WireFileEditState {
                    state_json,
                })),
                Ok(Err((code, message))) => envelope(wire_error(&code, &message)),
                Err(error) => envelope(wire_error("STORAGE_UNAVAILABLE", &error.to_string())),
            }
        }
        Some(wire_envelope::Body::FileEditState(_)) => envelope(wire_error(
            "INVALID_COMMAND",
            "file_edit_state is a response-only message",
        )),
        Some(wire_envelope::Body::FlowCommand(command)) => {
            
            if !local_control {
                return envelope(wire_error(
                    "FORBIDDEN",
                    "flow ledger requires private control transport",
                ));
            }
            let Some(flow) = context.flow.clone() else {
                return envelope(wire_error(
                    "UNAVAILABLE",
                    "flow ledger is not configured on this runtime",
                ));
            };
            match flow.command(&command.operation, &command.payload).await {
                Ok(state_json) => envelope(wire_envelope::Body::FlowState(
                    crate::transport::protocol::WireFlowState { state_json },
                )),
                Err(error) => envelope(wire_error(error.code(), &error.to_string())),
            }
        }
        Some(wire_envelope::Body::FlowState(_)) => envelope(wire_error(
            "INVALID_COMMAND",
            "flow_state is a response-only message",
        )),
        Some(wire_envelope::Body::OfficeExtractCommand(command)) => {
            
            if let Some(denied) = crate::transport::office::private_transport_error(local_control) {
                return envelope(denied);
            }
            let reply = {
                let _permit = context.blocking.acquire().await.ok();
                crate::transport::office::execute_blocking(command).await
            };
            envelope(reply)
        }
        Some(wire_envelope::Body::OfficeExtractState(_)) => envelope(wire_error(
            "INVALID_COMMAND",
            "office_extract_state is a response-only message",
        )),
        Some(wire_envelope::Body::SeedUi(seed)) => {
            if !local_control {
                return envelope(wire_error(
                    "FORBIDDEN",
                    "UI initialization requires private control transport",
                ));
            }
            match router
                .ui_snapshot(session_id.clone(), Some(seed.session_json))
                .await
            {
                Ok(snapshot_json) => envelope(wire_envelope::Body::UiSnapshotResponse(
                    WireUiSnapshotResponse { snapshot_json },
                )),
                Err(error) => envelope(error_to_wire(error)),
            }
        }
        Some(wire_envelope::Body::UiSnapshot(_)) => {
            let store = hot.store().clone();
            let id = session_id.clone();
            match run_blocking(&context.blocking, move || store.session_exists(&id)).await {
                Ok(false) => return envelope(wire_error("NOT_FOUND", "session was not found")),
                Ok(true) => {}
                Err(error) => return envelope(wire_error("STORAGE_UNAVAILABLE", &error.to_string())),
            }
            match router.ui_snapshot(session_id.clone(), None).await {
                Ok(snapshot_json) => envelope(wire_envelope::Body::UiSnapshotResponse(
                    WireUiSnapshotResponse { snapshot_json },
                )),
                Err(error) => envelope(error_to_wire(error)),
            }
        }
        Some(wire_envelope::Body::RecordState(_)) => {
            match router.record_state(session_id.clone()).await {
                Ok(state_json) => envelope(wire_envelope::Body::RecordStateResponse(
                    WireRecordStateResponse { state_json },
                )),
                Err(error) => envelope(error_to_wire(error)),
            }
        }
        Some(wire_envelope::Body::IssueTicket(issue)) => {
            if !local_control {
                return envelope(wire_error(
                    "FORBIDDEN",
                    "tickets are issued only over the private control socket",
                ));
            }
            match context
                .tickets
                .issue(UiScope {
                    session_id: session_id.clone(),
                    client_id: issue.client_id,
                })
                .await
            {
                Ok((token, expires_at_ms)) => envelope(wire_envelope::Body::Ticket(WireTicket {
                    token,
                    expires_at_ms,
                })),
                Err(message) => envelope(wire_error("TICKET_UNAVAILABLE", message)),
            }
        }
        Some(
            wire_envelope::Body::Health(_)
            | wire_envelope::Body::Ping(_)
            | wire_envelope::Body::Shutdown(_),
        ) => unreachable!("liveness commands returned a response earlier"),
        Some(wire_envelope::Body::AdmitRun(WireAdmitRun {
            body_hash,
            run_id,
            queue_item_json,
            run_json,
        })) => match router
            .admit_run_with_document(
                session_id.clone(),
                request_id.clone(),
                body_hash,
                run_id,
                request.epoch,
                request.revision,
                queue_item_json,
                run_json,
            )
            .await
        {
            Ok(admission) => WireEnvelope {
                request_id,
                session_id,
                epoch: admission.epoch,
                revision: admission.revision,
                body: Some(wire_envelope::Body::RunAdmission(WireRunAdmission {
                    run_id: admission.run_id,
                    epoch: admission.epoch,
                    revision: admission.revision,
                    reused: admission.reused,
                })),
            },
            Err(error) => envelope(error_to_wire(error)),
        },
        Some(wire_envelope::Body::ActivateRun(activate)) => {
            if !local_control {
                return envelope(wire_error(
                    "FORBIDDEN",
                    "activation requires private control transport",
                ));
            }
            match router
                .activate_run(
                    session_id.clone(),
                    request_id.clone(),
                    activate.run_json,
                    request.epoch,
                    request.revision,
                )
                .await
            {
                Ok(snapshot) => snapshot_envelope(request_id, session_id, snapshot),
                Err(error) => envelope(error_to_wire(error)),
            }
        }
        Some(wire_envelope::Body::QueueRead(_)) => {
            match router.queue_read(session_id.clone()).await {
                Ok(queue_json) => envelope(wire_envelope::Body::QueueState(WireQueueState {
                    queue_json,
                })),
                Err(error) => envelope(error_to_wire(error)),
            }
        }
        Some(wire_envelope::Body::QueueMutation(queue)) => {
            if !local_control {
                return envelope(wire_error(
                    "FORBIDDEN",
                    "queue mutations require private control transport",
                ));
            }
            match router
                .queue_mutation(
                    session_id.clone(),
                    request_id.clone(),
                    request.epoch,
                    request.revision,
                    queue.operation,
                    queue.payload,
                )
                .await
            {
                Ok(queue_json) => envelope(wire_envelope::Body::QueueState(WireQueueState {
                    queue_json,
                })),
                Err(error) => envelope(error_to_wire(error)),
            }
        }
        Some(wire_envelope::Body::ControlCommand(command)) => {
            if !local_control {
                return envelope(wire_error(
                    "FORBIDDEN",
                    "runtime control commands require private control transport",
                ));
            }
            match session_control_reply(&command, context, &session_id, &request_id).await {
                Ok(None) => {}
                Ok(Some(reply)) | Err(reply) => return envelope(reply),
            }
            match router
                .control_command(
                    session_id.clone(),
                    request_id.clone(),
                    request.epoch,
                    request.revision,
                    command.operation,
                    command.payload,
                )
                .await
            {
                Ok(receipt) => {
                    if let Some(event) = receipt.event.as_ref() {
                        if let Ok(payload) =
                            serde_json::from_slice::<serde_json::Value>(&event.payload)
                        {
                            let mut objects = Vec::new();
                            for (field, kind) in [
                                ("permission", "runtime.permission"),
                                ("interaction", "runtime.interaction"),
                            ] {
                                if let Some(value) = payload["chunk"][field].as_object() {
                                    if value
                                        .get("id")
                                        .and_then(serde_json::Value::as_str)
                                        .is_some()
                                    {
                                        objects.push(
                                            serde_json::json!({"kind": kind, "value": value}),
                                        );
                                    }
                                }
                            }
                            if !objects.is_empty() {
                                let body =
                                    serde_json::to_vec(&serde_json::json!({"objects": objects}))
                                        .unwrap_or_default();
                                if let Err(error) = history
                                    .command_async(
                                        session_id.clone(),
                                        format!("control-history:{request_id}"),
                                        "append_entities".to_owned(),
                                        body,
                                    )
                                    .await
                                {
                                    return envelope(history_error_to_wire(error));
                                }
                            }
                        }
                    }
                    WireEnvelope {
                        request_id,
                        session_id,
                        epoch: receipt.snapshot.epoch,
                        revision: receipt.snapshot.revision,
                        body: Some(wire_envelope::Body::ControlState(WireControlState {
                            state_json: receipt.state_json,
                        })),
                    }
                }
                Err(error) => envelope(error_to_wire(error)),
            }
        }
        Some(wire_envelope::Body::HistoryCommand(command)) => {
            if !local_control {
                return envelope(wire_error(
                    "FORBIDDEN",
                    "history commands require private control transport",
                ));
            }
            if command.operation == "reconcile_stream" {
                {
                    let mut latest = std::collections::BTreeMap::new();
                    let through = match router.snapshot(session_id.clone()).await {
                        Ok(state) => state.cursor,
                        Err(error) => return envelope(error_to_wire(error)),
                    };
                    let mut after = 0;
                    while after < through {
                        let events = match router.replay(session_id.clone(), after).await {
                            Ok(events) => events,
                            Err(error) => return envelope(error_to_wire(error)),
                        };
                        if events.is_empty() {
                            break;
                        }
                        for event in events
                            .into_iter()
                            .take_while(|event| event.sequence <= through)
                        {
                            after = event.sequence;
                            let Ok(payload) = serde_json::from_slice::<Value>(&event.payload)
                            else {
                                continue;
                            };
                            let chunk = &payload["chunk"];
                            if matches!(
                                chunk["type"].as_str(),
                                Some("history_restore_started" | "history_restored")
                            ) {
                                
                                latest.clear();
                                continue;
                            }
                            for (field, kind) in [
                                ("run", "runtime.run"),
                                ("step", "runtime.step"),
                                ("message", "runtime.message"),
                                ("toolCall", "runtime.tool_call"),
                                ("event", "runtime.event"),
                            ] {
                                if let Some(value) = chunk[field].as_object() {
                                    if let Some(id) = value.get("id").and_then(Value::as_str) {
                                        latest.insert(
                                            (kind, id.to_owned()),
                                            serde_json::json!({"kind":kind,"value":value}),
                                        );
                                    }
                                }
                            }
                        }
                    }
                    let mut batches = Vec::new();
                    let mut batch = Vec::new();
                    let mut bytes = 32;
                    for object in latest.into_values() {
                        let size = serde_json::to_vec(&object).unwrap().len() + 1;
                        if !batch.is_empty() && (batch.len() == 256 || bytes + size > 768 * 1024) {
                            batches.push(std::mem::take(&mut batch));
                            bytes = 32;
                        }
                        bytes += size;
                        batch.push(object);
                    }
                    if !batch.is_empty() {
                        batches.push(batch);
                    }
                    for (index, objects) in batches.into_iter().enumerate() {
                        let body = serde_json::to_vec(
                            &serde_json::json!({"objects":objects,"ifAbsent":true}),
                        )
                        .unwrap();
                        if let Err(error) = history
                            .command_async(
                                session_id.clone(),
                                format!("reconcile-append:{request_id}:{index}"),
                                "append_entities".to_owned(),
                                body,
                            )
                            .await
                        {
                            return envelope(history_error_to_wire(error));
                        }
                    }
                }
                let state = serde_json::json!({"reconciled": 0});
                return WireEnvelope {
                    request_id,
                    session_id,
                    epoch: request.epoch,
                    revision: request.revision,
                    body: Some(wire_envelope::Body::HistoryState(WireHistoryState {
                        state_json: serde_json::to_vec(&state).unwrap_or_default(),
                    })),
                };
            }
            if matches!(
                command.operation.as_str(),
                "history_outbox_status" | "maintain_history_outbox" | "ack_history_outbox"
            ) {
                let through = serde_json::from_slice::<Value>(&command.payload)
                    .ok()
                    .and_then(|value| value.get("through").and_then(Value::as_u64));
                let state = match command.operation.as_str() {
                    "history_outbox_status" => serde_json::json!({"pending": 0}),
                    "maintain_history_outbox" => {
                        serde_json::json!({"ackedThrough": Value::Null, "removed": 0, "hasMoreAcked": false})
                    }
                    "ack_history_outbox" => serde_json::json!({"ackedThrough": through}),
                    _ => serde_json::json!({"reconciled": 0}),
                };
                return WireEnvelope {
                    request_id,
                    session_id,
                    epoch: request.epoch,
                    revision: request.revision,
                    body: Some(wire_envelope::Body::HistoryState(WireHistoryState {
                        state_json: serde_json::to_vec(&state).unwrap_or_default(),
                    })),
                };
            }
            if command.operation == "test_reset_runtime" {
                if std::env::var("SYNAX_RUNTIME_TEST_MODE") != Ok("1".to_owned()) {
                    return envelope(wire_error(
                        "FORBIDDEN",
                        "test reset is only available in test mode",
                    ));
                }
                let hot = Arc::clone(hot);
                hot.store().wait_for_index_scan().await;
                history.clear_cache_for_tests();
                return match run_blocking(&context.blocking, move || hot.reset_for_tests()).await {
                    Ok(Ok(())) => envelope(wire_envelope::Body::HistoryState(WireHistoryState {
                        state_json: serde_json::to_vec(&serde_json::json!({"ok": true}))
                            .unwrap_or_default(),
                    })),
                    Ok(Err(error)) => envelope(storage_error_to_wire(error)),
                    Err(error) => envelope(wire_error("STORAGE_UNAVAILABLE", &error.to_string())),
                };
            }
            let history = Arc::clone(history);
            let reply = history
                .command_async(
                    session_id.clone(),
                    request_id.clone(),
                    command.operation,
                    command.payload,
                )
                .await;
            return match reply {
                Ok(state_json) => WireEnvelope {
                    request_id,
                    session_id,
                    epoch: request.epoch,
                    revision: request.revision,
                    body: Some(wire_envelope::Body::HistoryState(WireHistoryState {
                        state_json,
                    })),
                },
                Err(error) => envelope(history_error_to_wire(error)),
            };
        }
        Some(wire_envelope::Body::SessionList(request)) => {
            if !local_control {
                return envelope(wire_error(
                    "FORBIDDEN",
                    "session listing requires private control transport",
                ));
            }
            let store = hot;
            if request.view == "background_activity" && !request.id.is_empty() {
                return envelope(wire_error("INVALID_COMMAND", "Background activity does not take a session ID"));
            }
            if !request.id.is_empty() {
                
                let store = store.store().clone();
                let id = request.id.clone();
                return match run_blocking(&context.blocking, move || {
                    let row = store.session_summary(&id)?;
                    let exists = row.is_some() || store.session_exists(&id);
                    Ok::<_, crate::storage::jsonl::JsonlError>((row, exists))
                })
                    .await
                {
                    Ok(Ok((row, exists))) => {
                        let sessions_json = serde_json::to_vec(&serde_json::json!({
                            "items": row.into_iter().collect::<Vec<_>>(), "single": true, "loading": false, "exists": exists,
                        })).unwrap_or_default();
                        WireEnvelope {
                            request_id,
                            session_id,
                            epoch: 0,
                            revision: 0,
                            body: Some(wire_envelope::Body::SessionListResponse(
                                WireSessionListResponse { sessions_json },
                            )),
                        }
                    }
                    Ok(Err(error)) => envelope(storage_error_to_wire(error)),
                    Err(error) => envelope(wire_error("STORAGE_UNAVAILABLE", &error.to_string())),
                };
            }
            
            let ready = match store.store().index_ready() {
                Ok(ready) => ready,
                Err(error) => return envelope(wire_error("STORAGE_UNAVAILABLE", &error)),
            };
            let after = (!request.after.is_empty()).then(|| request.after.as_str());
            
            if !matches!(request.view.as_str(), "" | "badges" | "background_activity" | "maintenance") {
                return envelope(wire_error("INVALID_COMMAND", "Unknown session list view"));
            }
            use crate::storage::background_activity::SessionActivityView;
            let sessions_json = if matches!(request.view.as_str(), "background_activity" | "maintenance") {
                if !ready {
                    return envelope(wire_error("STORAGE_UNAVAILABLE", "Session index is loading"));
                }
                let view = if request.view == "maintenance" {
                    SessionActivityView::Maintenance
                } else {
                    SessionActivityView::Sidebar
                };
                store.store().session_activity_json(after, MAX_FRAME_BYTES.saturating_sub(request_id.len() + session_id.len() + 128), view)
            } else if ready {
                store
                    .store()
                    .list_page_json(after, request.view == "badges")
            } else {
                b"{\"items\":[],\"next\":null,\"loading\":true}".to_vec()
            };
            WireEnvelope {
                request_id,
                session_id,
                epoch: 0,
                revision: 0,
                body: Some(wire_envelope::Body::SessionListResponse(
                    WireSessionListResponse { sessions_json },
                )),
            }
        }
        
        Some(wire_envelope::Body::SessionRepair(request)) => {
            if !local_control {
                return envelope(wire_error(
                    "FORBIDDEN",
                    "session repair requires private control transport",
                ));
            }
            let Some(root) = hot
                .store()
                .as_any()
                .downcast_ref::<crate::storage::v3::runtime_root::V3RuntimeRoot>()
            else {
                return envelope(wire_error(
                    "STORAGE_UNAVAILABLE",
                    "session repair requires the v3 storage engine",
                ));
            };
            let id = session_id.clone();
            if id.is_empty() {
                return envelope(wire_error(
                    "INVALID_COMMAND",
                    "session_repair needs a session id",
                ));
            }
            if let Err(error) = crate::storage::v3::layout::validate_session_id(&id) {
                return envelope(wire_error("INVALID_COMMAND", &error.to_string()));
            }
            if root.has_active_run() {
                return envelope(wire_error(
                    "REPAIR_BUSY",
                    "a run is active; repair an idle session",
                ));
            }
            let dry_run = request.dry_run.unwrap_or(true);
            let store = Arc::clone(root.store().store());
            let repair_id = id.clone();
            let result = run_blocking(&context.blocking, move || {
                crate::storage::v3::repair::repair_session(&store, &repair_id, dry_run)
            })
            .await;
            match result {
                Ok(Ok(report)) => {
                    
                    if !dry_run
                        && (report.quarantine.is_some()
                            || report.mode == crate::storage::v3::repair::MODE_CONVERT)
                    {
                        
                        match crate::storage::v3::row_cache::read(root.store().layout(), &id) {
                            Ok(Some(meta)) => root.index().reset_from_meta(&meta),
                            Ok(None) => {}
                            Err(error) => tracing::warn!(
                                event = "storage.repair_index_reset_failed",
                                session_id = %id,
                                %error,
                                "repaired a session whose meta could not be re-read"
                            ),
                        }
                    }
                    let report_json = serde_json::to_vec(&report).unwrap_or_default();
                    WireEnvelope {
                        request_id,
                        session_id,
                        epoch: 0,
                        revision: 0,
                        body: Some(wire_envelope::Body::SessionRepairResponse(
                            WireSessionRepairResponse {
                                result_json: report_json,
                            },
                        )),
                    }
                }
                Ok(Err(error)) => {
                    let code = match &error {
                        crate::storage::v3::V3Error::UnknownSession(_) => "NOT_FOUND",
                        _ => "STORAGE_UNAVAILABLE",
                    };
                    envelope(wire_error(code, &error.to_string()))
                }
                Err(error) => envelope(wire_error("STORAGE_UNAVAILABLE", &error.to_string())),
            }
        }
        Some(wire_envelope::Body::SessionRepairResponse(_)) => envelope(wire_error(
            "INVALID_COMMAND",
            "session_repair_response is a response-only message",
        )),
        
        Some(wire_envelope::Body::ImportProjection(_))
        | Some(wire_envelope::Body::ImportStream(_)) => envelope(wire_error(
            "INVALID_COMMAND",
            "projection import is not supported; sessions seed through seed_ui",
        )),
        Some(wire_envelope::Body::FinishRun(finish)) => {
            match router
                .finish_run_with_document(
                    session_id.clone(),
                    request_id.clone(),
                    finish.run_id,
                    finish.status,
                    request.epoch,
                    request.revision,
                    finish.run_json,
                )
                .await
            {
                Ok(snapshot) => snapshot_envelope(request_id, session_id, snapshot),
                Err(error) => envelope(error_to_wire(error)),
            }
        }
        Some(wire_envelope::Body::AppendStream(WireAppendStream {
            run_id,
            producer_id,
            producer_sequence,
            events,
            durability,
        })) => {
            match router
                .append_stream_with_durability(
                    session_id.clone(),
                    run_id,
                    producer_id,
                    producer_sequence,
                    request.epoch,
                    decode_durability(durability),
                    events
                        .into_iter()
                        .map(|event| PendingEvent {
                            kind: event.kind,
                            payload: event.payload,
                        })
                        .collect(),
                )
                .await
            {
                Ok(receipt) => WireEnvelope {
                    request_id,
                    session_id,
                    epoch: receipt.epoch,
                    revision: request.revision,
                    body: Some(wire_envelope::Body::Ack(WireAck {
                        request: format!(
                            "stream:{}-{}",
                            receipt.first_sequence, receipt.last_sequence
                        ),
                    })),
                },
                Err(error) => envelope(error_to_wire(error)),
            }
        }
        Some(wire_envelope::Body::Snapshot(_)) => match router.snapshot(session_id.clone()).await {
            Ok(snapshot) => snapshot_envelope(request_id, session_id, snapshot),
            Err(error) => envelope(error_to_wire(error)),
        },
        Some(wire_envelope::Body::Replay(replay)) => {
            match router.replay(session_id.clone(), replay.after).await {
                Ok(events) => {
                    
                    let mut page = Vec::new();
                    let empty = envelope(wire_envelope::Body::EventBatch(WireEventBatch {
                        events: vec![],
                    }));
                    let mut remaining = MAX_FRAME_BYTES.saturating_sub(empty.encoded_len() + 16);
                    for event in events.into_iter().take(256) {
                        let wire = WireStreamEvent {
                            sequence: event.sequence,
                            run_id: event.run_id,
                            kind: event.kind,
                            payload: event.payload,
                            ephemeral: event.ephemeral,
                        };
                        let cost = wire.encoded_len() + 11;
                        if cost > remaining {
                            if page.is_empty() {
                                return envelope(wire_error(
                                    "EVENT_TOO_LARGE",
                                    "event exceeds replay frame budget",
                                ));
                            }
                            break;
                        }
                        remaining -= cost;
                        page.push(wire);
                    }
                    envelope(wire_envelope::Body::EventBatch(WireEventBatch {
                        events: page,
                    }))
                }
                Err(error) => envelope(error_to_wire(error)),
            }
        }
        Some(wire_envelope::Body::Subscribe(_)) => envelope(wire_error(
            "SUBSCRIBE_REQUIRES_LIVE_PUMP",
            "subscribe is available in the actor API; transport live pump is the next step",
        )),
        Some(wire_envelope::Body::Hello(_))
        | Some(wire_envelope::Body::Ready(_))
        | Some(wire_envelope::Body::HealthResponse(_))
        | Some(wire_envelope::Body::Pong(_))
        | Some(wire_envelope::Body::Ack(_))
        | Some(wire_envelope::Body::Error(_))
        | Some(wire_envelope::Body::RunAdmission(_))
        | Some(wire_envelope::Body::SnapshotResponse(_))
        | Some(wire_envelope::Body::EventBatch(_))
        | Some(wire_envelope::Body::QueueState(_))
        | Some(wire_envelope::Body::ControlState(_))
        | Some(wire_envelope::Body::HistoryState(_))
        | Some(wire_envelope::Body::SessionListResponse(_))
        | Some(wire_envelope::Body::ImportProjectionResponse(_))
        | Some(wire_envelope::Body::ImportStreamResponse(_))
        | Some(wire_envelope::Body::UiSnapshotResponse(_))
        | Some(wire_envelope::Body::RecordStateResponse(_))
        | Some(wire_envelope::Body::Ticket(_))
        | Some(wire_envelope::Body::Credit(_))
        | None => envelope(wire_error(
            "INVALID_COMMAND",
            "message body is not a client command",
        )),
    }
}

fn decode_durability(value: u32) -> Durability {
    match value {
        1 => Durability::GroupCommit,
        2 => Durability::Ephemeral,
        _ => Durability::Sync,
    }
}

fn history_error_to_wire(
    error: crate::storage::jsonl::history::HistoryError,
) -> wire_envelope::Body {
    use crate::storage::jsonl::history::HistoryError;
    match error {
        HistoryError::SessionDeleted => error_to_wire(RuntimeError::SessionDeleted),
        HistoryError::ReadOnlyHistory => wire_error("READ_ONLY_HISTORY", &error.to_string()),
        HistoryError::StaleCursor => {
            wire_error("HISTORY_STALE", "Conversation changed. Refresh history.")
        }
        HistoryError::RevisionConflict { expected, actual } => {
            error_to_wire(RuntimeError::RevisionConflict { expected, actual })
        }
        HistoryError::RequestConflict => error_to_wire(RuntimeError::RequestConflict),
        HistoryError::FileBusy(message) => wire_error("FILE_WRITE_BUSY", &message),
        HistoryError::FileIo(error) => wire_error("FILE_IO_ERROR", &error.to_string()),
        HistoryError::InvalidCommand(message) => wire_error("INVALID_COMMAND", &message),
        HistoryError::WorkAnchorRequired => wire_error(
            "WORK_ANCHOR_REQUIRED",
            "work_delta requires a fresh work anchor",
        ),
        HistoryError::ObjectMissing(message) => wire_error("HISTORY_NOT_FOUND", &message),
        HistoryError::SessionUnavailable { kind, detail } => {
            error_to_wire(RuntimeError::SessionUnavailable { kind, detail })
        }
    }
}

fn storage_error_to_wire(error: crate::storage::jsonl::hot::StorageError) -> wire_envelope::Body {
    match error {
        crate::storage::jsonl::hot::StorageError::Runtime(error) => error_to_wire(error),
        crate::storage::jsonl::hot::StorageError::DiskFull => {
            wire_error("DISK_FULL", "storage disk full")
        }
        other => wire_error("STORAGE_UNAVAILABLE", &other.to_string()),
    }
}

fn error_to_wire(error: RuntimeError) -> wire_envelope::Body {
    
    if let RuntimeError::SessionUnavailable { kind, detail } = &error {
        return wire_error_kind(
            "session_unavailable",
            &format!("session unavailable ({kind}): {detail}"),
            Some(kind),
        );
    }
    let (code, message, expected, actual) = match error {
        RuntimeError::SessionDeleted => (
            "NOT_FOUND",
            "session has been permanently deleted".into(),
            None,
            None,
        ),
        RuntimeError::ProjectionMissing => (
            "PROJECTION_MISSING",
            "session UI projection requires initialization".into(),
            None,
            None,
        ),
        RuntimeError::ProjectionTooLarge => (
            "PROJECTION_TOO_LARGE",
            "session UI projection requires content externalization".into(),
            None,
            None,
        ),
        RuntimeError::ProjectionMigrationRequired => (
            "PROJECTION_MIGRATION_REQUIRED",
            "existing run or stream requires offline projection migration".into(),
            None,
            None,
        ),
        
        RuntimeError::ProjectionCursorGap { cursor, sequence } => (
            "PROJECTION_CURSOR_GAP",
            format!("projection cursor gap: sequence {sequence} arrived after cursor {cursor}"),
            Some(cursor + 1),
            Some(sequence),
        ),
        RuntimeError::DiskFull => ("DISK_FULL", "storage disk full".into(), None, None),
        RuntimeError::DurabilityUnknown(message) => ("DURABILITY_UNKNOWN", message, None, None),
        RuntimeError::StorageUnavailable(message) => ("STORAGE_UNAVAILABLE", message, None, None),
        RuntimeError::Backpressure => (
            "BACKPRESSURE",
            "actor mailbox or subscriber is full".to_owned(),
            None,
            None,
        ),
        RuntimeError::SessionClosed => (
            "SESSION_CLOSED",
            "session actor is unavailable".to_owned(),
            None,
            None,
        ),
        
        RuntimeError::SessionUnavailable { kind, detail } => (
            "session_unavailable",
            format!("session unavailable ({kind}): {detail}"),
            None,
            None,
        ),
        RuntimeError::RequestConflict => (
            "REQUEST_CONFLICT",
            "request id was reused with different input".to_owned(),
            None,
            None,
        ),
        RuntimeError::StaleEpoch { expected, actual } => (
            "STALE_EPOCH",
            "session epoch is stale".to_owned(),
            Some(expected),
            Some(actual),
        ),
        RuntimeError::RevisionConflict { expected, actual } => (
            "REVISION_CONFLICT",
            "session revision is stale".to_owned(),
            Some(expected),
            Some(actual),
        ),
        RuntimeError::SessionBusy => (
            "SESSION_BUSY",
            "session already has an active run".to_owned(),
            None,
            None,
        ),
        RuntimeError::ExecutionSuperseded(message) => ("EXECUTION_SUPERSEDED", message, None, None),
        RuntimeError::ProducerSequenceReplay { expected, actual } => (
            "PRODUCER_SEQUENCE_REPLAY",
            "producer sequence was already seen".to_owned(),
            Some(expected),
            Some(actual),
        ),
        RuntimeError::ProducerSequenceGap { expected, actual } => (
            "PRODUCER_SEQUENCE_GAP",
            "producer sequence has a gap".to_owned(),
            Some(expected),
            Some(actual),
        ),
        RuntimeError::CursorExpired {
            after,
            retained_from,
        } => (
            "CURSOR_EXPIRED",
            "replay cursor is older than retained events".to_owned(),
            Some(retained_from),
            Some(after),
        ),
        RuntimeError::InvalidCommand(message) => ("INVALID_COMMAND", message, None, None),
    };
    wire_envelope::Body::Error(WireError {
        code: code.to_owned(),
        message,
        expected,
        actual,
        kind: None,
    })
}

fn wire_error(code: &str, message: &str) -> wire_envelope::Body {
    wire_error_kind(code, message, None)
}

fn wire_error_kind(code: &str, message: &str, kind: Option<&str>) -> wire_envelope::Body {
    wire_envelope::Body::Error(WireError {
        code: code.to_owned(),
        message: message.to_owned(),
        expected: None,
        actual: None,
        kind: kind.map(str::to_owned),
    })
}

fn wire_error_envelope(code: &str, message: &str) -> WireEnvelope {
    WireEnvelope {
        request_id: String::new(),
        session_id: String::new(),
        epoch: 0,
        revision: 0,
        body: Some(wire_error(code, message)),
    }
}

async fn send_binary(socket: &mut WebSocket, bytes: Vec<u8>) -> Result<(), TransportError> {
    if bytes.len() > MAX_FRAME_BYTES {
        return Err(TransportError::Protocol(
            "response exceeds frame limit".into(),
        ));
    }
    timeout(
        Duration::from_secs(5),
        socket.send(Message::Binary(bytes.into())),
    )
    .await
    .map_err(|_| TransportError::Protocol("websocket write timed out".into()))??;
    Ok(())
}
async fn send_json(socket: &mut WebSocket, message: &ServerMessage) -> Result<(), TransportError> {
    let bytes = encode_server_message(message)
        .map_err(|error| TransportError::Protocol(error.to_string()))?;
    send_binary(socket, bytes).await
}
async fn send_wire(socket: &mut WebSocket, envelope: &WireEnvelope) -> Result<(), TransportError> {
    send_binary(socket, encode_wire(envelope)).await
}

fn authenticate_json(bytes: &[u8], context: &TransportContext) -> Result<bool, TransportError> {
    let message = decode_client_message(bytes)
        .map_err(|error| TransportError::Protocol(error.to_string()))?;
    let authenticated =
        matches!(message, ClientMessage::Hello { token } if token == context.token.as_ref());
    if !authenticated {
        tracing::warn!(
            event = "transport.auth_rejected",
            "Runtime authentication rejected"
        );
    }
    Ok(authenticated)
}

fn authenticate_wire(envelope: &WireEnvelope, context: &TransportContext) -> bool {
    
    
    
    
    matches!(
        &envelope.body,
        Some(wire_envelope::Body::Hello(hello)) if hello.token == context.token.as_ref()
    )
}

#[cfg(unix)]
pub async fn serve_unix(
    listener: tokio::net::UnixListener,
    context: TransportContext,
    mut shutdown: watch::Receiver<bool>,
) -> Result<(), TransportError> {
    let slots = Arc::new(Semaphore::new(64));
    let mut connections = tokio::task::JoinSet::new();
    loop {
        tokio::select! {
            _ = shutdown.changed() => break,
            _ = connections.join_next(), if !connections.is_empty() => {},
            accepted = listener.accept() => {
                let (stream, _) = accepted?;
                let Ok(permit) = slots.clone().try_acquire_owned() else { continue; };
                let child_context = context.clone();
                connections.spawn(async move {
                    let _permit = permit;
                    if let Err(error) = handle_unix(stream, child_context).await {
                        tracing::warn!(event = "transport.failed", transport = "unix",
                            error_kind = crate::logging::error_kind(&error), "Local socket connection failed");
                    }
                }.instrument(tracing::error_span!("connection", transport = "unix", connection_id = %uuid::Uuid::new_v4())));
            }
        }
    }
    if timeout(Duration::from_secs(3), async {
        while connections.join_next().await.is_some() {}
    })
    .await
    .is_err()
    {
        connections.abort_all();
    }
    Ok(())
}

#[cfg(unix)]
async fn handle_unix(
    stream: tokio::net::UnixStream,
    context: TransportContext,
) -> Result<(), TransportError> {
    handle_control_stream(stream, context).await
}

async fn handle_control_stream<S>(
    mut stream: S,
    context: TransportContext,
) -> Result<(), TransportError>
where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let request = timeout(Duration::from_secs(5), read_frame(&mut stream))
        .await
        .map_err(|_| TransportError::Protocol("control hello timed out".into()))??;
    if let Ok(envelope) = decode_wire(&request) {
        if !authenticate_wire(&envelope, &context) {
            
            
            
            tracing::warn!(
                event = "transport.auth_rejected",
                transport = "unix",
                "Runtime authentication rejected"
            );
            write_frame(
                &mut stream,
                &encode_wire(&WireEnvelope {
                    request_id: envelope.request_id,
                    session_id: envelope.session_id,
                    epoch: 0,
                    revision: 0,
                    body: Some(wire_error("UNAUTHENTICATED", "hello authentication failed")),
                }),
            )
            .await?;
            return Ok(());
        }
        write_frame(&mut stream, &encode_wire(&context.wire_ready("unix"))).await?;
        let shutdown = context.shutdown.clone();
        let budget = context.control_budget.clone();
        return crate::transport::control::run(stream, shutdown, budget, move |envelope| {
            let context = context.clone();
            async move { execute_wire(envelope, &context, true).await }
        })
        .await;
    }

    if !authenticate_json(&request, &context)? {
        write_frame(
            &mut stream,
            &encode_server_message(&ServerMessage::Error {
                code: "UNAUTHENTICATED".to_owned(),
                message: "hello authentication failed".to_owned(),
            })
            .map_err(|error| TransportError::Protocol(error.to_string()))?,
        )
        .await?;
        return Ok(());
    }
    write_frame(
        &mut stream,
        &encode_server_message(&context.ready("unix"))
            .map_err(|error| TransportError::Protocol(error.to_string()))?,
    )
    .await?;
    loop {
        let request = match read_frame(&mut stream).await {
            Ok(request) => request,
            Err(TransportError::Io(error)) if error.kind() == std::io::ErrorKind::UnexpectedEof => {
                return Ok(());
            }
            Err(error) => return Err(error),
        };
        let message = decode_client_message(&request)
            .map_err(|error| TransportError::Protocol(error.to_string()))?;
        let response = match message {
            ClientMessage::Health => ServerMessage::Health {
                ok: true,
                protocol: PROTOCOL_VERSION.to_owned(),
            },
            ClientMessage::Ping => ServerMessage::Pong,
            ClientMessage::Shutdown => {
                let _ = context.shutdown.send(true);
                ServerMessage::Ack {
                    request: "shutdown".to_owned(),
                }
            }
            ClientMessage::Hello { .. } => ServerMessage::Error {
                code: "ALREADY_AUTHENTICATED".to_owned(),
                message: "hello was already completed".to_owned(),
            },
        };
        let shutdown = matches!(response, ServerMessage::Ack { .. });
        write_frame(
            &mut stream,
            &encode_server_message(&response)
                .map_err(|error| TransportError::Protocol(error.to_string()))?,
        )
        .await?;
        if shutdown {
            return Ok(());
        }
    }
}

#[cfg(windows)]
pub async fn serve_named_pipe(
    path: PathBuf,
    context: TransportContext,
    mut shutdown: watch::Receiver<bool>,
) -> Result<(), TransportError> {
    use tokio::net::windows::named_pipe::ServerOptions;
    let slots = Arc::new(Semaphore::new(64));
    let mut connections = tokio::task::JoinSet::new();
    loop {
        let server = ServerOptions::new().create(&path)?;
        tokio::select! {
            _ = shutdown.changed() => break,
            _ = connections.join_next(), if !connections.is_empty() => {},
            connected = server.connect() => {
                connected?;
                let Ok(permit) = slots.clone().try_acquire_owned() else { continue; };
                let child_context = context.clone();
                connections.spawn(async move {
                    let _permit = permit;
                    if let Err(error) = handle_control_stream(server, child_context).await {
                        tracing::warn!(event = "transport.failed", transport = "named_pipe",
                            error_kind = crate::logging::error_kind(&error), "Named pipe connection failed");
                    }
                }.instrument(tracing::error_span!("connection", transport = "named_pipe", connection_id = %uuid::Uuid::new_v4())));
            }
        }
    }
    if timeout(Duration::from_secs(3), async {
        while connections.join_next().await.is_some() {}
    })
    .await
    .is_err()
    {
        connections.abort_all();
    }
    Ok(())
}

pub(crate) async fn read_frame<R: AsyncRead + Unpin>(
    stream: &mut R,
) -> Result<Vec<u8>, TransportError> {
    
    let first = stream.read_u8().await?;
    timeout(FRAME_REST_TIMEOUT, async {
        let mut rest = [0u8; 3];
        stream.read_exact(&mut rest).await?;
        let size = u32::from_be_bytes([first, rest[0], rest[1], rest[2]]) as usize;
        if size == 0 || size > MAX_FRAME_BYTES {
            return Err(TransportError::Protocol("invalid frame size".to_owned()));
        }
        let mut bytes = vec![0; size];
        stream.read_exact(&mut bytes).await?;
        Ok(bytes)
    })
    .await
    .map_err(|_| TransportError::Protocol("partial frame timed out".to_owned()))?
}

pub(crate) async fn write_frame<W: AsyncWrite + Unpin>(
    stream: &mut W,
    bytes: &[u8],
) -> Result<(), TransportError> {
    if bytes.is_empty() || bytes.len() > MAX_FRAME_BYTES {
        return Err(TransportError::Protocol("invalid frame size".to_owned()));
    }
    stream.write_u32(bytes.len() as u32).await?;
    stream.write_all(bytes).await?;
    stream.flush().await?;
    Ok(())
}

#[cfg(unix)]
pub fn cleanup_socket(path: &Path) {
    let _ = std::fs::remove_file(path);
}

#[cfg(not(unix))]
pub fn cleanup_socket(_path: &Path) {}

pub fn socket_path_from_env() -> Option<PathBuf> {
    std::env::var_os("SYNAX_RUNTIME_SIDECAR_SOCKET").map(PathBuf::from)
}

#[cfg(test)]
mod blocking_tests {
    use std::sync::Arc;
    use std::sync::mpsc;
    use std::time::Duration;

    use tokio::sync::Semaphore;

    use super::run_blocking;

    
    async fn wait_for(entered: &mpsc::Receiver<()>) {
        let waited = tokio::time::timeout(Duration::from_secs(2), async {
            while entered.try_recv().is_err() {
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
        })
        .await;
        assert!(waited.is_ok(), "the blocking command never started");
    }

    
    
    
    #[tokio::test(flavor = "current_thread")]
    async fn a_blocking_command_leaves_the_event_loop_free() {
        let slots = Arc::new(Semaphore::new(1));
        let (entered_tx, entered_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();
        let command = tokio::spawn({
            let slots = Arc::clone(&slots);
            async move {
                run_blocking(&slots, move || {
                    entered_tx.send(()).expect("entered");
                    release_rx.recv().expect("released");
                })
                .await
            }
        });
        wait_for(&entered_rx).await;

        let timer = tokio::time::timeout(
            Duration::from_millis(50),
            tokio::time::sleep(Duration::from_millis(5)),
        )
        .await;
        assert!(
            timer.is_ok(),
            "the event loop waited for the blocking command"
        );

        release_tx.send(()).expect("release");
        command
            .await
            .expect("the blocking command finishes")
            .expect("it ran");
    }

    
    
    #[tokio::test(flavor = "current_thread")]
    async fn the_permits_bound_concurrent_blocking_commands() {
        let slots = Arc::new(Semaphore::new(1));
        let (first_tx, first_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();
        let first = tokio::spawn({
            let slots = Arc::clone(&slots);
            async move {
                run_blocking(&slots, move || {
                    first_tx.send(()).expect("first entered");
                    release_rx.recv().expect("released");
                })
                .await
            }
        });
        wait_for(&first_rx).await;

        let (second_tx, second_rx) = mpsc::channel();
        let second = tokio::spawn({
            let slots = Arc::clone(&slots);
            async move {
                run_blocking(&slots, move || {
                    let _ = second_tx.send(());
                })
                .await
            }
        });
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert!(
            second_rx.try_recv().is_err(),
            "the second command must wait for a permit while the first holds it"
        );

        release_tx.send(()).expect("release");
        first.await.expect("first joins").expect("first ran");
        second.await.expect("second joins").expect("second ran");
        assert!(
            second_rx.try_recv().is_ok(),
            "the second command runs once the permit is free"
        );
    }
}

#[cfg(test)]
mod error_mapping_tests {
    use super::*;
    use crate::runtime::actor::RuntimeError;
    use crate::storage::jsonl::history::HistoryError;

    fn error_body(body: wire_envelope::Body) -> WireError {
        match body {
            wire_envelope::Body::Error(error) => error,
            _ => panic!("expected an error body"),
        }
    }

    
    
    #[test]
    fn an_unavailable_session_maps_to_the_exact_client_code_with_its_kind() {
        let error = error_body(error_to_wire(RuntimeError::SessionUnavailable {
            kind: "corrupt".into(),
            detail: "torn block".into(),
        }));
        assert_eq!(error.code, "session_unavailable");
        assert_eq!(error.kind.as_deref(), Some("corrupt"));
        assert!(error.message.contains("torn block"), "{}", error.message);

        let error = error_body(history_error_to_wire(HistoryError::SessionUnavailable {
            kind: "blob_missing".into(),
            detail: "blob missing: ab".into(),
        }));
        assert_eq!(error.code, "session_unavailable");
        assert_eq!(error.kind.as_deref(), Some("blob_missing"));
    }

    #[test]
    fn other_errors_keep_their_code_and_carry_no_kind() {
        let error = error_body(wire_error("STORAGE_UNAVAILABLE", "disk"));
        assert_eq!(error.code, "STORAGE_UNAVAILABLE");
        assert_eq!(error.kind, None);
    }
}

#[cfg(test)]
mod upgrade_gate_tests {
    use super::*;
    use crate::transport::protocol::{WireHealth, WireHistoryCommand, WireSnapshot};

    
    
    struct Fixture {
        context: TransportContext,
        startup: Arc<StartupState>,
    }

    fn context(progress: Option<Arc<ImportProgress>>) -> Fixture {
        let startup = StartupState::new();
        let context = TransportContext {
            workspace_index: crate::workspace::index::WorkspaceIndex::new(),
            token: Arc::from("test-token"),
            control_budget: Arc::new(crate::transport::control::ControlBudget::new()),
            tickets: Arc::new(TicketStore::new()),
            shutdown: watch::channel(false).0,
            flow: None,
            services: Arc::new(std::sync::OnceLock::new()),
            upgrade: progress,
            startup: Arc::clone(&startup),
            session_engine: Arc::new(std::sync::OnceLock::new()),
            test_reset_gate: None,
            blocking: TransportContext::blocking_slots(),
        };
        Fixture { context, startup }
    }

    
    
    
    fn publish(context: &TransportContext) -> tempfile::TempDir {
        let temp = tempfile::tempdir().expect("tempdir");
        let store = Arc::new(
            crate::storage::jsonl::store::JsonlStore::open_lock_only(temp.path()).expect("store"),
        );
        let hot = Arc::new(crate::storage::jsonl::hot::HotOps::new(
            Arc::clone(&store) as Arc<dyn crate::storage::runtime_root::RuntimeRoot>
        ));
        let router =
            Arc::new(SessionShardRouter::with_store(16, 1024, Arc::clone(&hot)).expect("router"));
        let history: Arc<dyn crate::storage::history_service::HistoryService> =
            Arc::new(crate::storage::jsonl::history::HistoryOps::new(store));
        let served = Arc::new(ServedState {
            hot,
            router,
            history,
        });
        assert!(
            context.services.set(served).is_ok(),
            "the root is published once"
        );
        temp
    }

    fn request(body: wire_envelope::Body) -> WireEnvelope {
        WireEnvelope {
            request_id: "req-1".to_owned(),
            session_id: "ars_upgrade".to_owned(),
            epoch: 0,
            revision: 0,
            body: Some(body),
        }
    }

    fn history(operation: &str) -> WireEnvelope {
        request(wire_envelope::Body::HistoryCommand(WireHistoryCommand {
            operation: operation.to_owned(),
            payload: Vec::new(),
        }))
    }

    fn code(response: &WireEnvelope) -> String {
        match response.body.as_ref() {
            Some(wire_envelope::Body::Error(error)) => error.code.clone(),
            other => panic!("expected an error body, got {other:?}"),
        }
    }

    fn status(response: &WireEnvelope) -> serde_json::Value {
        match response.body.as_ref() {
            Some(wire_envelope::Body::HistoryState(state)) => {
                serde_json::from_slice(&state.state_json).expect("status json")
            }
            other => panic!("expected a history state, got {other:?}"),
        }
    }

    
    
    #[tokio::test(flavor = "current_thread")]
    async fn the_upgrade_phase_answers_only_its_status() {
        let progress = Arc::new(ImportProgress::importing());
        progress.set_total(7);
        progress.note_converted();
        progress.note_failed();
        let fixture = context(Some(Arc::clone(&progress)));

        let (state, _) =
            execute_wire(history("storage_upgrade_status"), &fixture.context, false).await;
        let state = status(&state);
        assert_eq!(state["phase"], "importing");
        assert_eq!(state["total"], 7);
        assert_eq!(state["done"], 2);
        assert_eq!(state["failed"], 1);

        
        let (blocked, _) = execute_wire(history("append_entities"), &fixture.context, false).await;
        assert_eq!(code(&blocked), "upgrading");
        let (blocked, _) = execute_wire(
            request(wire_envelope::Body::Snapshot(WireSnapshot {})),
            &fixture.context,
            false,
        )
        .await;
        assert_eq!(code(&blocked), "upgrading");

        
        let (health, _) = execute_wire(
            request(wire_envelope::Body::Health(WireHealth {})),
            &fixture.context,
            false,
        )
        .await;
        assert!(matches!(
            health.body,
            Some(wire_envelope::Body::HealthResponse(_))
        ));
    }

    
    
    
    
    #[tokio::test(flavor = "current_thread")]
    async fn a_root_that_is_still_being_built_is_not_ready() {
        let fixture = context(None);

        let (state, _) =
            execute_wire(history("storage_upgrade_status"), &fixture.context, false).await;
        let state = status(&state);
        assert_eq!(state["phase"], "starting");
        assert_eq!(state["total"], 0);

        
        let (blocked, _) = execute_wire(
            request(wire_envelope::Body::Snapshot(WireSnapshot {})),
            &fixture.context,
            false,
        )
        .await;
        assert_eq!(code(&blocked), "upgrading");
        assert_eq!(
            fixture.context.unavailable().map(|(code, _)| code),
            Some("upgrading")
        );
    }

    
    
    
    
    
    #[tokio::test(flavor = "current_thread")]
    async fn the_status_never_leads_the_published_root() {
        let progress = Arc::new(ImportProgress::importing());
        progress.set_total(1);
        progress.note_skipped();
        let fixture = context(Some(Arc::clone(&progress)));

        
        
        progress.finish();
        let (state, _) =
            execute_wire(history("storage_upgrade_status"), &fixture.context, false).await;
        assert_eq!(status(&state)["phase"], "starting");
        let (blocked, _) = execute_wire(
            request(wire_envelope::Body::Snapshot(WireSnapshot {})),
            &fixture.context,
            false,
        )
        .await;
        assert_eq!(code(&blocked), "upgrading");

        
        let _temp = publish(&fixture.context);
        let (state, _) =
            execute_wire(history("storage_upgrade_status"), &fixture.context, false).await;
        let state = status(&state);
        assert_eq!(state["phase"], "ready");
        assert_eq!(state["done"], 1);
        assert!(fixture.context.unavailable().is_none());
        let (answer, _) = execute_wire(
            request(wire_envelope::Body::Snapshot(WireSnapshot {})),
            &fixture.context,
            false,
        )
        .await;
        let answered = match answer.body.as_ref() {
            Some(wire_envelope::Body::Error(error)) => error.code.clone(),
            _ => "answered".to_owned(),
        };
        assert_ne!(answered, "upgrading");
        assert_ne!(answered, "STORAGE_UNAVAILABLE");
    }

    
    
    #[tokio::test(flavor = "current_thread")]
    async fn a_start_that_gave_up_is_a_definite_failure() {
        let fixture = context(None);
        fixture.startup.give_up();

        let (state, _) =
            execute_wire(history("storage_upgrade_status"), &fixture.context, false).await;
        assert_eq!(status(&state)["phase"], "failed");
        let (blocked, _) = execute_wire(
            request(wire_envelope::Body::Snapshot(WireSnapshot {})),
            &fixture.context,
            false,
        )
        .await;
        assert_eq!(code(&blocked), "STORAGE_UNAVAILABLE");
    }

    
    
    
    
    #[tokio::test(flavor = "current_thread")]
    async fn ready_means_session_commands_work() {
        for published in [false, true] {
            for importing in [false, true] {
                for gave_up in [false, true] {
                    let progress = importing.then(|| Arc::new(ImportProgress::importing()));
                    let fixture = context(progress);
                    if gave_up {
                        fixture.startup.give_up();
                    }
                    let _temp = published.then(|| publish(&fixture.context));

                    let (state, _) =
                        execute_wire(history("storage_upgrade_status"), &fixture.context, false)
                            .await;
                    let phase = status(&state)["phase"].clone();
                    assert_eq!(
                        phase == "ready",
                        fixture.context.unavailable().is_none(),
                        "published={published} importing={importing} gave_up={gave_up}: {phase}"
                    );
                    if phase == "ready" {
                        assert!(published, "only a published root may report ready");
                    }
                }
            }
        }
    }
}
