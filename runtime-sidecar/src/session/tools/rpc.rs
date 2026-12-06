





































mod client;
mod config;
mod dedupe;
mod http;
mod scope;
mod transport;
mod wire;

#[cfg(all(test, unix))]
pub(crate) mod uds_tests;

pub use client::UdsRpcToolClient;
pub use config::RpcToolHostConfig;
pub use scope::{
    RPC_TOOL_CALL_DEADLINE, RpcEnsureOutcome, RpcReleaseOutcome, RpcSessionLimits, RpcSessionScope,
};

use super::{Cancellation, ToolContext, ToolError, ToolOutput};
use crate::session::contracts::ToolDescriptor;
use futures_util::Stream;
use serde_json::Value;
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::time::Duration;
use uuid::Uuid;


pub type BoxRpcFuture<'a, T> = Pin<Box<dyn Future<Output = Result<T, ToolError>> + Send + 'a>>;





#[derive(Debug, Clone)]
pub struct RpcToolCall {
    pub request_id: String,
    pub session_id: String,
    pub run_id: String,
    
    
    pub call_id: String,
    pub tool: String,
    pub input: Value,
    pub workspace_root: PathBuf,
    pub read_only: bool,
    
    
    pub deadline: Option<Duration>,
    
    
    pub idle_timeout: Option<Duration>,
}

impl RpcToolCall {
    
    
    
    
    
    
    
    
    
    
    pub fn from_context(tool: impl Into<String>, input: Value, context: &ToolContext) -> Self {
        let (deadline, idle_timeout) = match context.idle_timeout_ms {
            Some(ms) => (None, Some(Duration::from_millis(ms))),
            None => (Some(RPC_TOOL_CALL_DEADLINE), None),
        };
        Self {
            request_id: Uuid::new_v4().to_string(),
            session_id: context.session_id.clone(),
            run_id: context.run_id.clone(),
            call_id: Uuid::new_v4().to_string(),
            tool: tool.into(),
            input,
            workspace_root: context.workspace_root.clone(),
            read_only: context.read_only,
            deadline,
            idle_timeout,
        }
    }
}


#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ToolProgress {
    pub message: Option<String>,
    pub data: Option<Value>,
}


#[derive(Debug, Clone)]
pub enum RpcToolEvent {
    
    Progress(ToolProgress),
    
    
    
    Finished(Result<ToolOutput, ToolError>),
}






pub type RpcToolStream = Pin<Box<dyn Stream<Item = RpcToolEvent> + Send>>;








pub trait RpcToolClient: Send + Sync {
    
    
    fn execute(&self, call: RpcToolCall, cancel: Cancellation) -> RpcToolStream;

    
    
    
    
    
    fn manifest<'a>(&'a self, session_id: &'a str) -> BoxRpcFuture<'a, Vec<ToolDescriptor>>;

    
    
    
    
    
    
    fn ensure<'a>(&'a self, scope: &'a RpcSessionScope) -> BoxRpcFuture<'a, RpcEnsureOutcome> {
        Box::pin(async move {
            let _ = scope;
            Ok(RpcEnsureOutcome { created: false })
        })
    }

    
    
    fn release<'a>(&'a self, session_id: &'a str) -> BoxRpcFuture<'a, RpcReleaseOutcome> {
        Box::pin(async move {
            let _ = session_id;
            Ok(RpcReleaseOutcome::default())
        })
    }
}



#[derive(Debug, Default, Clone, Copy)]
pub struct UnavailableRpcToolClient;

impl RpcToolClient for UnavailableRpcToolClient {
    fn execute(&self, call: RpcToolCall, _cancel: Cancellation) -> RpcToolStream {
        let message = format!("no tool host is connected; cannot run {}", call.tool);
        Box::pin(futures_util::stream::once(async move {
            RpcToolEvent::Finished(Err(ToolError::new("TOOL_HOST_UNAVAILABLE", message)))
        }))
    }

    fn manifest<'a>(&'a self, session_id: &'a str) -> BoxRpcFuture<'a, Vec<ToolDescriptor>> {
        let message =
            format!("no tool host is connected; cannot read the manifest for {session_id}");
        Box::pin(async move { Err(ToolError::new("TOOL_HOST_UNAVAILABLE", message)) })
    }

    fn ensure<'a>(&'a self, scope: &'a RpcSessionScope) -> BoxRpcFuture<'a, RpcEnsureOutcome> {
        let message = format!(
            "no tool host is connected; cannot ensure the scope for {}",
            scope.session_id
        );
        Box::pin(async move { Err(ToolError::new("TOOL_HOST_UNAVAILABLE", message)) })
    }

    fn release<'a>(&'a self, session_id: &'a str) -> BoxRpcFuture<'a, RpcReleaseOutcome> {
        let message =
            format!("no tool host is connected; cannot release the scope for {session_id}");
        Box::pin(async move { Err(ToolError::new("TOOL_HOST_UNAVAILABLE", message)) })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::StreamExt;
    use serde_json::json;

    fn context() -> ToolContext {
        ToolContext {
            session_id: "s_test".into(),
            run_id: "r_test".into(),
            workspace_root: std::env::temp_dir(),
            read_only: true,
            unrestricted: false,
            idle_timeout_ms: None,
            cancel: Cancellation::new(),
        }
    }

    #[tokio::test]
    async fn a_call_carries_the_router_context() {
        let call =
            RpcToolCall::from_context("browser.click", json!({"selector": "#a"}), &context());
        assert_eq!(call.session_id, "s_test");
        assert_eq!(call.run_id, "r_test");
        assert_eq!(call.tool, "browser.click");
        assert_eq!(call.input, json!({"selector": "#a"}));
        assert!(call.read_only);
        assert_eq!(call.deadline, Some(RPC_TOOL_CALL_DEADLINE));
        assert!(!call.request_id.is_empty());
        assert!(!call.call_id.is_empty());
    }

    #[tokio::test]
    async fn unavailable_execute_yields_one_terminal_error() {
        let call = RpcToolCall::from_context("browser.click", json!({}), &context());
        let mut stream = UnavailableRpcToolClient.execute(call, Cancellation::new());
        let first = stream.next().await.expect("one terminal event");
        match first {
            RpcToolEvent::Finished(Err(error)) => {
                assert_eq!(error.code, "TOOL_HOST_UNAVAILABLE");
                assert!(error.message.contains("browser.click"));
            }
            other => panic!("expected a terminal error, got {other:?}"),
        }
        assert!(stream.next().await.is_none());
    }

    #[tokio::test]
    async fn unavailable_manifest_is_reported() {
        let error = UnavailableRpcToolClient
            .manifest("s_test")
            .await
            .expect_err("no tool host");
        assert_eq!(error.code, "TOOL_HOST_UNAVAILABLE");
    }

    #[tokio::test]
    async fn unavailable_ensure_and_release_are_reported() {
        let scope = RpcSessionScope {
            session_id: "s_test".into(),
            workspace_root: std::env::temp_dir(),
            allowed_tools: vec!["browser.click".into()],
            read_only: false,
            unrestricted: false,
            limits: None,
        };
        let error = UnavailableRpcToolClient
            .ensure(&scope)
            .await
            .expect_err("no tool host");
        assert_eq!(error.code, "TOOL_HOST_UNAVAILABLE");
        let error = UnavailableRpcToolClient
            .release("s_test")
            .await
            .expect_err("no tool host");
        assert_eq!(error.code, "TOOL_HOST_UNAVAILABLE");
    }
}
