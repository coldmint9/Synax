







use std::path::PathBuf;
use std::time::Duration;

use serde::Serialize;

use crate::session::tools::ToolError;







pub const RPC_TOOL_CALL_DEADLINE: Duration = Duration::from_secs(15 * 60);





#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RpcSessionLimits {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_concurrent_calls: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_input_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub deadline_ms: Option<u64>,
}


#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RpcSessionScope {
    pub session_id: String,
    pub workspace_root: PathBuf,
    
    
    
    pub allowed_tools: Vec<String>,
    
    
    pub read_only: bool,
    
    
    pub unrestricted: bool,
    pub limits: Option<RpcSessionLimits>,
}

impl RpcSessionScope {
    
    
    pub(crate) fn default_limits() -> RpcSessionLimits {
        RpcSessionLimits {
            max_concurrent_calls: None,
            max_input_bytes: None,
            deadline_ms: Some(
                u64::try_from(RPC_TOOL_CALL_DEADLINE.as_millis()).unwrap_or(u64::MAX),
            ),
        }
    }
    
    
    
    pub(crate) fn workspace_root_str(&self) -> Result<&str, ToolError> {
        if !self.workspace_root.is_absolute() {
            return Err(ToolError::new(
                "INVALID_WORKSPACE",
                format!(
                    "tool host workspace must be absolute: {}",
                    self.workspace_root.display()
                ),
            ));
        }
        self.workspace_root.to_str().ok_or_else(|| {
            ToolError::new(
                "INVALID_WORKSPACE",
                "tool host workspace is not valid UTF-8",
            )
        })
    }
}


#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RpcEnsureOutcome {
    
    pub created: bool,
}


#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RpcReleaseOutcome {
    pub released: bool,
    
    pub cancelled: Vec<String>,
    
    pub errors: Vec<String>,
}
