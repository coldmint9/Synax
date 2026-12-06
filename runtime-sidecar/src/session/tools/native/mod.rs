



pub mod echo;
pub mod file;
pub mod search;

use super::NativeTool;


pub fn tools() -> Vec<NativeTool> {
    let mut tools = Vec::new();
    tools.extend(echo::tools());
    tools.extend(file::tools());
    tools.extend(search::tools());
    tools
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::tools::{
        Cancellation, ToolAccess, ToolContext, ToolRouter, UnavailableRpcToolClient,
    };
    use serde_json::json;
    use std::sync::Arc;

    fn router() -> ToolRouter {
        ToolRouter::with_rpc_names(tools(), Arc::new(UnavailableRpcToolClient), Vec::new())
    }

    #[test]
    fn every_registered_tool_is_owned_and_read_only() {
        let router = router();
        for tool in tools() {
            assert!(
                router.owns_native(&tool.name),
                "{} must be native",
                tool.name
            );
            assert_eq!(
                router.native_access(&tool.name),
                Some(ToolAccess::Read),
                "{} must stay read-only",
                tool.name
            );
        }
        for name in [
            "file.read",
            "file.list",
            "file.glob",
            "stat-batch",
            "rg",
            "grep.search",
        ] {
            assert!(router.owns_native(name), "{name} must be native");
        }
    }

    #[tokio::test]
    async fn a_read_only_session_can_run_the_native_read_tools() {
        let workspace = tempfile::tempdir().expect("workspace");
        std::fs::write(workspace.path().join("notes.txt"), "hello").expect("write");
        let output = router()
            .execute_native(
                "file.read",
                json!({"path": "notes.txt"}),
                ToolContext {
                    session_id: "s_test".into(),
                    run_id: "r_test".into(),
                    workspace_root: workspace.path().to_path_buf(),
                    read_only: true,
                    unrestricted: false,
                    idle_timeout_ms: None,
                    cancel: Cancellation::new(),
                },
            )
            .await
            .expect("read-only file.read");
        assert_eq!(output.result["content"], "hello");
    }
}
