







pub(crate) mod host_session;
pub mod native;
pub mod rpc;

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;
use std::fmt;
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use tokio::sync::Notify;

pub(crate) use host_session::{ToolHostScope, ToolHostSessions};
pub use rpc::{
    BoxRpcFuture, RpcEnsureOutcome, RpcReleaseOutcome, RpcSessionScope, RpcToolCall, RpcToolClient,
    RpcToolEvent, RpcToolStream, ToolProgress, UnavailableRpcToolClient,
};






#[derive(Debug, Clone, Default)]
pub struct Cancellation {
    cancelled: Arc<AtomicBool>,
    notify: Arc<Notify>,
}

impl Cancellation {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        self.notify.notify_waiters();
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    
    
    pub async fn cancelled(&self) {
        loop {
            if self.is_cancelled() {
                return;
            }
            
            let notified = self.notify.notified();
            if self.is_cancelled() {
                return;
            }
            notified.await;
        }
    }
}


#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ToolAccess {
    
    Read,
    
    Write,
}

impl ToolAccess {
    
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Read => "read",
            Self::Write => "write",
        }
    }
}


#[derive(Debug, Clone)]
pub struct ToolContext {
    pub session_id: String,
    pub run_id: String,
    pub workspace_root: PathBuf,
    pub read_only: bool,
    
    pub unrestricted: bool,
    
    
    pub idle_timeout_ms: Option<u64>,
    
    pub cancel: Cancellation,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DeliveryEffect {
    #[default]
    None,
    Changed,
    CheckPassed,
    CheckFailed,
}

impl DeliveryEffect {
    pub(crate) fn is_none(&self) -> bool {
        *self == Self::None
    }
}



#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolOutput {
    pub result: Value,
    pub is_error: bool,
    #[serde(default, skip_serializing_if = "DeliveryEffect::is_none")]
    pub delivery_effect: DeliveryEffect,
}

impl ToolOutput {
    pub fn new(result: Value, is_error: bool) -> Self {
        Self {
            result,
            is_error,
            delivery_effect: DeliveryEffect::None,
        }
    }
}


#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolError {
    pub code: String,
    pub message: String,
}

impl ToolError {
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }
}

impl fmt::Display for ToolError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for ToolError {}



pub type NativeToolFn = Arc<
    dyn Fn(
            Value,
            ToolContext,
        ) -> Pin<Box<dyn Future<Output = Result<ToolOutput, ToolError>> + Send>>
        + Send
        + Sync,
>;


#[derive(Clone)]
pub struct NativeTool {
    pub name: String,
    pub description: String,
    pub input_schema: Value,
    
    pub access: ToolAccess,
    pub execute: NativeToolFn,
}

impl NativeTool {
    
    pub fn new(
        name: impl Into<String>,
        description: impl Into<String>,
        input_schema: Value,
        execute: NativeToolFn,
    ) -> Self {
        Self {
            name: name.into(),
            description: description.into(),
            input_schema,
            access: ToolAccess::Read,
            execute,
        }
    }

    
    pub fn writing(
        name: impl Into<String>,
        description: impl Into<String>,
        input_schema: Value,
        execute: NativeToolFn,
    ) -> Self {
        Self {
            access: ToolAccess::Write,
            ..Self::new(name, description, input_schema, execute)
        }
    }
}


pub struct ToolRouter {
    native: Vec<NativeTool>,
    rpc: Arc<dyn RpcToolClient>,
    
    
    
    
    rpc_names: Option<HashSet<String>>,
}

impl ToolRouter {
    pub fn new(native: Vec<NativeTool>, rpc: Arc<dyn RpcToolClient>) -> Self {
        Self {
            native,
            rpc,
            rpc_names: None,
        }
    }

    
    pub fn with_rpc_names(
        native: Vec<NativeTool>,
        rpc: Arc<dyn RpcToolClient>,
        rpc_names: impl IntoIterator<Item = String>,
    ) -> Self {
        Self {
            native,
            rpc,
            rpc_names: Some(rpc_names.into_iter().collect()),
        }
    }

    
    
    pub fn names(&self) -> Vec<String> {
        let mut names = self.native_names();
        if let Some(rpc_names) = &self.rpc_names {
            let mut extra: Vec<String> = rpc_names.iter().cloned().collect();
            extra.sort();
            names.extend(extra);
        }
        names
    }

    
    pub fn native_names(&self) -> Vec<String> {
        self.native.iter().map(|tool| tool.name.clone()).collect()
    }

    
    pub fn owns_native(&self, name: &str) -> bool {
        self.native.iter().any(|tool| tool.name == name)
    }

    
    pub fn native_access(&self, name: &str) -> Option<ToolAccess> {
        self.native
            .iter()
            .find(|tool| tool.name == name)
            .map(|tool| tool.access)
    }

    
    
    pub fn model_schemas(&self) -> Vec<Value> {
        self.native
            .iter()
            .map(|tool| tool.input_schema.clone())
            .collect()
    }

    
    
    
    pub async fn execute_native(
        &self,
        name: &str,
        input: Value,
        ctx: ToolContext,
    ) -> Result<ToolOutput, ToolError> {
        let tool = self
            .native
            .iter()
            .find(|tool| tool.name == name)
            .ok_or_else(|| {
                ToolError::new(
                    "INVALID_TOOL_ROUTE",
                    format!("tool is not implemented natively: {name}"),
                )
            })?;
        if ctx.read_only && tool.access == ToolAccess::Write {
            return Err(ToolError::new(
                "READ_ONLY_SESSION",
                format!("a read-only session cannot run {name}"),
            ));
        }
        (tool.execute)(input, ctx).await
    }

    
    
    
    
    
    
    
    pub fn start_rpc(
        &self,
        name: &str,
        input: Value,
        ctx: &ToolContext,
    ) -> Result<RpcToolStream, ToolError> {
        if self
            .rpc_names
            .as_ref()
            .is_some_and(|known| !known.contains(name))
        {
            return Err(ToolError::new(
                "TOOL_NOT_FOUND",
                format!("tool is not registered: {name}"),
            ));
        }
        let call = RpcToolCall::from_context(name, input, ctx);
        Ok(self.rpc.execute(call, ctx.cancel.clone()))
    }

    
    
    
    
    
    
    
    
    pub async fn execute_rpc(
        &self,
        name: &str,
        input: Value,
        ctx: ToolContext,
    ) -> Result<ToolOutput, ToolError> {
        let mut events = self.start_rpc(name, input, &ctx)?;
        while let Some(event) = events.next().await {
            match event {
                RpcToolEvent::Progress(progress) => {
                    tracing::debug!(
                        tool = name,
                        message = progress.message.as_deref().unwrap_or_default(),
                        "Tool host progress"
                    );
                }
                RpcToolEvent::Finished(result) => return result,
            }
        }
        Err(ToolError::new(
            "TOOL_HOST_FAILED",
            format!("tool host ended the stream for {name} without a result"),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn context() -> ToolContext {
        ToolContext {
            session_id: "s_test".into(),
            run_id: "r_test".into(),
            workspace_root: std::env::temp_dir(),
            read_only: false,
            unrestricted: false,
            idle_timeout_ms: None,
            cancel: Cancellation::new(),
        }
    }

    fn strict_router() -> ToolRouter {
        ToolRouter::with_rpc_names(
            native::tools(),
            Arc::new(UnavailableRpcToolClient),
            Vec::new(),
        )
    }

    #[tokio::test]
    async fn echo_routes_through_the_router() {
        let output = strict_router()
            .execute_native("echo", json!({"hello": "world"}), context())
            .await
            .expect("echo");
        assert!(!output.is_error);
        assert_eq!(output.result, json!({"input": {"hello": "world"}}));
    }

    #[tokio::test]
    async fn unknown_tool_is_not_found() {
        let error = strict_router()
            .execute_rpc("missing.tool", json!({}), context())
            .await
            .expect_err("unknown tool");
        assert_eq!(error.code, "TOOL_NOT_FOUND");
    }

    #[tokio::test]
    async fn a_native_route_for_an_unowned_name_is_rejected() {
        let error = strict_router()
            .execute_native("missing.tool", json!({}), context())
            .await
            .expect_err("not native");
        assert_eq!(error.code, "INVALID_TOOL_ROUTE");
    }

    #[tokio::test]
    async fn unavailable_tool_host_is_reported() {
        let router = ToolRouter::new(native::tools(), Arc::new(UnavailableRpcToolClient));
        let error = router
            .execute_rpc("browser.click", json!({}), context())
            .await
            .expect_err("host unavailable");
        assert_eq!(error.code, "TOOL_HOST_UNAVAILABLE");
    }

    struct RecordingRpc;

    impl RpcToolClient for RecordingRpc {
        fn execute(&self, call: RpcToolCall, _cancel: Cancellation) -> RpcToolStream {
            let result = ToolOutput::new(
                json!({"routedTo": "rpc", "tool": call.tool, "input": call.input}),
                false,
            );
            Box::pin(futures_util::stream::once(async move {
                RpcToolEvent::Finished(Ok(result))
            }))
        }

        fn manifest<'a>(
            &'a self,
            _session_id: &'a str,
        ) -> BoxRpcFuture<'a, Vec<crate::session::contracts::ToolDescriptor>> {
            Box::pin(async { Ok(Vec::new()) })
        }
    }

    #[tokio::test]
    async fn non_native_tools_route_to_the_rpc_client() {
        let router = ToolRouter::new(native::tools(), Arc::new(RecordingRpc));
        let output = router
            .execute_rpc("mcp.demo.ping", json!({"x": 1}), context())
            .await
            .expect("rpc");
        assert_eq!(output.result["tool"], "mcp.demo.ping");
        assert_eq!(output.result["input"], json!({"x": 1}));
    }

    
    struct StreamingRpc;

    impl RpcToolClient for StreamingRpc {
        fn execute(&self, call: RpcToolCall, _cancel: Cancellation) -> RpcToolStream {
            assert_eq!(call.session_id, "s_test");
            Box::pin(futures_util::stream::iter(vec![
                RpcToolEvent::Progress(ToolProgress {
                    message: Some("half".into()),
                    data: None,
                }),
                RpcToolEvent::Finished(Ok(ToolOutput::new(json!({"done": true}), false))),
            ]))
        }

        fn manifest<'a>(
            &'a self,
            _session_id: &'a str,
        ) -> BoxRpcFuture<'a, Vec<crate::session::contracts::ToolDescriptor>> {
            Box::pin(async { Ok(Vec::new()) })
        }
    }

    #[tokio::test]
    async fn progress_is_consumed_before_the_final_result() {
        let router = ToolRouter::new(native::tools(), Arc::new(StreamingRpc));
        let output = router
            .execute_rpc("browser.screenshot", json!({}), context())
            .await
            .expect("rpc");
        assert_eq!(output.result, json!({"done": true}));
    }

    
    struct SilentRpc;

    impl RpcToolClient for SilentRpc {
        fn execute(&self, _call: RpcToolCall, _cancel: Cancellation) -> RpcToolStream {
            Box::pin(futures_util::stream::empty())
        }

        fn manifest<'a>(
            &'a self,
            _session_id: &'a str,
        ) -> BoxRpcFuture<'a, Vec<crate::session::contracts::ToolDescriptor>> {
            Box::pin(async { Ok(Vec::new()) })
        }
    }

    #[tokio::test]
    async fn a_stream_without_a_terminal_item_is_a_protocol_failure() {
        let router = ToolRouter::new(native::tools(), Arc::new(SilentRpc));
        let error = router
            .execute_rpc("browser.click", json!({}), context())
            .await
            .expect_err("no terminal item");
        assert_eq!(error.code, "TOOL_HOST_FAILED");
    }

    #[tokio::test]
    async fn start_rpc_hands_the_raw_stream_to_the_caller() {
        let router = ToolRouter::new(native::tools(), Arc::new(StreamingRpc));
        let ctx = context();
        let mut events = router
            .start_rpc("browser.screenshot", json!({}), &ctx)
            .expect("stream");
        let first = events.next().await.expect("progress");
        assert!(matches!(first, RpcToolEvent::Progress(_)));
        let terminal = events.next().await.expect("terminal");
        assert!(matches!(
            terminal,
            RpcToolEvent::Finished(Ok(ToolOutput { .. }))
        ));
    }

    #[test]
    fn start_rpc_refuses_a_name_outside_the_known_manifest() {
        let router = strict_router();
        let error = match router.start_rpc("browser.click", json!({}), &context()) {
            Ok(_) => panic!("a name outside the manifest must not reach the host"),
            Err(error) => error,
        };
        assert_eq!(error.code, "TOOL_NOT_FOUND");
    }

    #[tokio::test]
    async fn a_read_only_session_refuses_a_writing_tool() {
        let router = ToolRouter::new(
            vec![NativeTool::writing(
                "file.write",
                "write",
                json!({"type": "object"}),
                Arc::new(|_input: Value, _ctx: ToolContext| {
                    Box::pin(async move { Ok(ToolOutput::new(json!({"written": true}), false)) })
                }),
            )],
            Arc::new(UnavailableRpcToolClient),
        );
        let error = router
            .execute_native(
                "file.write",
                json!({}),
                ToolContext {
                    read_only: true,
                    ..context()
                },
            )
            .await
            .expect_err("read-only");
        assert_eq!(error.code, "READ_ONLY_SESSION");
        let output = router
            .execute_native("file.write", json!({}), context())
            .await
            .expect("writable");
        assert_eq!(output.result, json!({"written": true}));
    }

    #[test]
    fn names_and_schemas_describe_native_tools() {
        let router = strict_router();
        let names = router.names();
        assert!(names.contains(&"echo".to_string()));
        assert!(names.contains(&"file.read".to_string()));
        assert!(names.contains(&"file.list".to_string()));
        let schemas = router.model_schemas();
        assert_eq!(schemas.len(), names.len());
        for schema in schemas {
            assert_eq!(schema["type"], "object");
        }
    }

    #[test]
    fn cancellation_is_observed_by_every_clone() {
        let cancel = Cancellation::new();
        assert!(!cancel.clone().is_cancelled());
        cancel.cancel();
        assert!(cancel.is_cancelled());
        assert!(cancel.clone().is_cancelled());
    }
}
