






use serde::Deserialize;
use serde::Serialize;
use serde_json::Value;

use super::scope::RpcSessionLimits;
use crate::session::tools::DeliveryEffect;
use crate::session::contracts::ToolDescriptor;


#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EnsureBody<'a> {
    pub session_id: &'a str,
    pub workspace_root: &'a str,
    pub allowed_tools: &'a [String],
    
    
    pub read_only: bool,
    
    
    pub unrestricted: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub limits: Option<&'a RpcSessionLimits>,
}


#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ExecuteBody<'a> {
    pub request_id: &'a str,
    pub session_id: &'a str,
    pub run_id: &'a str,
    pub call_id: &'a str,
    pub tool: &'a str,
    pub input: &'a Value,
    pub context: ExecuteContext<'a>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub deadline_ms: Option<u64>,
    
    
    #[serde(skip_serializing_if = "Option::is_none")]
    pub idle_timeout_ms: Option<u64>,
}




#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ExecuteContext<'a> {
    pub workspace_root: &'a str,
    pub read_only: bool,
}


#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CancelBody<'a> {
    pub request_id: &'a str,
}


#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReleaseBody<'a> {
    pub session_id: &'a str,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EnsureResponse {
    #[serde(default)]
    pub created: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CancelResponse {
    #[serde(default)]
    pub cancelled: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReleaseResponse {
    #[serde(default)]
    pub released: bool,
    #[serde(default)]
    pub cancelled: Vec<String>,
    #[serde(default)]
    pub errors: Vec<String>,
}




#[derive(Debug, Deserialize)]
pub(crate) struct ManifestResponse {
    #[serde(default)]
    pub tools: Vec<ToolDescriptor>,
}


#[derive(Debug, Deserialize)]
#[serde(tag = "type")]
pub(crate) enum ExecuteEvent {
    #[serde(rename = "progress")]
    Progress {
        #[serde(default, rename = "requestId")]
        request_id: Option<String>,
        #[serde(default)]
        progress: ProgressBody,
    },
    
    
    #[serde(rename = "heartbeat")]
    Heartbeat {
        #[serde(default, rename = "requestId")]
        request_id: Option<String>,
    },
    #[serde(rename = "result")]
    Result {
        #[serde(default, rename = "requestId")]
        request_id: Option<String>,
        #[serde(default)]
        result: Value,
        #[serde(default, rename = "isError")]
        is_error: bool,
        #[serde(default, rename = "deliveryEffect")]
        delivery_effect: DeliveryEffect,
    },
    #[serde(rename = "error")]
    Error {
        #[serde(default, rename = "requestId")]
        request_id: Option<String>,
        error: WireError,
    },
}

impl ExecuteEvent {
    
    
    pub(crate) fn request_id(&self) -> Option<&str> {
        match self {
            Self::Progress { request_id, .. }
            | Self::Heartbeat { request_id, .. }
            | Self::Result { request_id, .. }
            | Self::Error { request_id, .. } => request_id.as_deref(),
        }
    }
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct ProgressBody {
    #[serde(default)]
    pub message: Option<String>,
    #[serde(default)]
    pub data: Option<Value>,
}


#[derive(Debug, Deserialize)]
pub(crate) struct WireError {
    pub code: String,
    pub message: String,
}
