











use crate::agent::{context::ContextPolicy, runner::ContextToolCall};
use crate::llm::contract::ProviderRequest;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::fmt;
use std::ops::Deref;
use std::path::PathBuf;






pub const SESSION_PROTOCOL_VERSION: u32 = 1;






#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionSubmitRequest {
    pub session_id: String,
    pub run_id: Option<String>,
    pub request_id: Option<String>,
    
    pub protocol_version: u32,
    
    #[serde(default)]
    pub mode: SessionMode,
    pub input: SessionInput,
    pub(crate) provider: ProviderRequest,
    pub policy: SessionPolicy,
    pub context: SessionContext,
    #[serde(default)]
    pub tools: Vec<ToolDescriptor>,
    pub persist: bool,
    
    
    
    #[serde(default)]
    pub run_document: Option<Value>,
    
    #[serde(default)]
    pub epoch: Option<u64>,
    
    #[serde(default)]
    pub revision: Option<u64>,
    
    
    
    
    
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) context_policy: Option<ContextPolicy>,
    
    
    
    
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) max_payload_bytes: Option<usize>,
}






#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SessionMode {
    #[default]
    New,
    Resume,
    Continue,
}


#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionInput {
    pub message: String,
    #[serde(default)]
    pub content_parts: Vec<Value>,
    
    
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message_source: Option<String>,
    
    #[serde(default)]
    pub model: Option<String>,
    
    #[serde(default)]
    pub reasoning_effort: Option<String>,
    
    
    
    
    
    
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub references: Vec<Value>,
}







fn default_answerable() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionPolicy {
    pub workspace_root: PathBuf,
    #[serde(default)]
    pub access: Access,
    
    
    
    
    
    #[serde(default)]
    pub unrestricted: bool,
    #[serde(default)]
    pub approval: ApprovalMode,
    
    
    
    
    
    #[serde(default)]
    pub unattended: bool,
    
    
    
    
    
    
    
    
    #[serde(default = "default_answerable")]
    pub answerable: bool,
    
    
    
    
    
    
    #[serde(default)]
    pub rules: Vec<ApprovalRule>,
}


#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalRule {
    
    pub pattern: String,
    pub action: ApprovalAction,
}


#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ApprovalAction {
    Allow,
    Ask,
    Deny,
}

impl Default for SessionPolicy {
    fn default() -> Self {
        Self {
            workspace_root: PathBuf::new(),
            access: Access::default(),
            unrestricted: false,
            approval: ApprovalMode::default(),
            unattended: false,
            answerable: default_answerable(),
            rules: Vec::new(),
        }
    }
}

impl SessionPolicy {
    
    
    
    
    pub fn is_read_only(&self) -> bool {
        self.access == Access::ReadOnly
    }

    
    
    
    
    pub fn rule_for(&self, tool_name: &str) -> Option<ApprovalAction> {
        self.rules
            .iter()
            .rev()
            .find(|rule| glob_matches(&rule.pattern, tool_name))
            .map(|rule| rule.action)
    }

    
    
    
    
    
    pub fn apply_update(&mut self, update: &SessionPolicyUpdate) {
        if let Some(access) = update.access {
            self.access = access;
        }
        if let Some(unrestricted) = update.unrestricted {
            self.unrestricted = unrestricted;
        }
        if let Some(approval) = update.approval {
            self.approval = approval;
        }
        if let Some(rules) = &update.rules {
            self.rules = rules.clone();
        }
    }
}







#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionPolicyUpdate {
    #[serde(default)]
    pub access: Option<Access>,
    
    #[serde(default)]
    pub unrestricted: Option<bool>,
    #[serde(default)]
    pub approval: Option<ApprovalMode>,
    
    #[serde(default)]
    pub rules: Option<Vec<ApprovalRule>>,
}


fn glob_matches(pattern: &str, name: &str) -> bool {
    fn walk(pattern: &[u8], name: &[u8]) -> bool {
        match pattern.split_first() {
            None => name.is_empty(),
            Some((b'*', rest)) => {
                walk(rest, name) || (!name.is_empty() && walk(pattern, &name[1..]))
            }
            Some((b'?', rest)) => !name.is_empty() && walk(rest, &name[1..]),
            Some((byte, rest)) => name.first() == Some(byte) && walk(rest, &name[1..]),
        }
    }
    walk(pattern.as_bytes(), name.as_bytes())
}


#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Access {
    
    ReadOnly,
    
    #[default]
    WorkspaceWrite,
}





#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ApprovalMode {
    #[default]
    Never,
    OnRisk,
    Always,
}






#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionContext {
    #[serde(default)]
    pub system_prompt: String,
    
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) before_model_tools: Vec<ContextToolCall>,
    
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) retained_skills: Option<BTreeMap<String, String>>,
    
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub runtime_reminder: Option<String>,
    #[serde(default)]
    pub prompt: Vec<Value>,
    #[serde(default)]
    pub skills: Vec<Value>,
    #[serde(default)]
    pub memory: Value,
    
    #[serde(default)]
    pub flow: Value,
    #[serde(default)]
    pub references: Vec<Value>,
}


#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ToolDescriptor {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub input_schema: Value,
    
    
    #[serde(default)]
    pub model_schema: Value,
    pub route: ToolRoute,
    
    
    
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    
    
    
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mutability: Option<ToolMutability>,
    
    
    
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub idle_timeout_ms: Option<u64>,
}







#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ToolMutability {
    Read,
    Write,
    Task,
}

impl ToolMutability {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Read => "read",
            Self::Write => "write",
            Self::Task => "task",
        }
    }
}


#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ToolRoute {
    
    Native,
    
    Rpc,
}





#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionAnswerPermissionRequest {
    pub permission_id: String,
    pub reply: PermissionReply,
    #[serde(default)]
    pub message: Option<String>,
}


#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PermissionReply {
    
    Once,
    
    Always,
    
    Reject,
}

impl PermissionReply {
    
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Once => "once",
            Self::Always => "always",
            Self::Reject => "reject",
        }
    }
}


#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionAnswerInteractionRequest {
    pub interaction_id: String,
    
    #[serde(default)]
    pub revision: Option<u64>,
    
    pub reply: Value,
}


#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionAnswerReceipt {
    pub session_id: String,
    pub run_id: String,
    pub loop_id: String,
    
    
    pub resumed: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub replayed: bool,
}


#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSubmitReceipt {
    pub session_id: String,
    pub run_id: String,
    
    
    pub loop_id: String,
    pub accepted: bool,
    
    
    #[serde(default, skip_serializing_if = "is_false")]
    pub queued: bool,
}

fn is_false(value: &bool) -> bool {
    !*value
}






#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum SessionErrorCode {
    
    SessionBusy,
    InputQueueFull,
    RequestConflict,
    RequestAlreadyCompleted,
    StaleEpoch,
    StaleRevision,
    RunFinished,
    SessionDeleted,
    SessionNotFound,
    AdmissionUnavailable,
    AdmissionFailed,
    
    
    
    
    
    
    
    #[serde(rename = "session_unavailable")]
    SessionUnavailable,
    RunDocumentRequired,
    InvalidRunDocument,
    ProtocolVersionMismatch,
    
    InvalidId,
    InvalidCommand,
    InvalidInput,
    InvalidTool,
    ToolDenied,
    ToolNotAllowed,
    InvalidToolRoute,
    
    LoopStartFailed,
    LoopStopFailed,
    StopDriverTimeout,
    RunInterrupted,
    
    PermissionNotPending,
    InteractionNotPending,
    
    ReadOnlySession,
    ToolCancelled,
    ToolNotFound,
    ToolHostUnavailable,
    InvalidPath,
    InvalidWorkspace,
    IsDirectory,
    NotADirectory,
    NotFound,
    PermissionDenied,
    InvalidUtf8,
    FileIoError,
}

impl SessionErrorCode {
    
    pub fn as_str(self) -> &'static str {
        match self {
            Self::SessionBusy => "SESSION_BUSY",
            Self::InputQueueFull => "INPUT_QUEUE_FULL",
            Self::RequestConflict => "REQUEST_CONFLICT",
            Self::RequestAlreadyCompleted => "REQUEST_ALREADY_COMPLETED",
            Self::StaleEpoch => "STALE_EPOCH",
            Self::StaleRevision => "STALE_REVISION",
            Self::RunFinished => "RUN_FINISHED",
            Self::SessionDeleted => "SESSION_DELETED",
            Self::SessionNotFound => "SESSION_NOT_FOUND",
            Self::AdmissionUnavailable => "ADMISSION_UNAVAILABLE",
            Self::AdmissionFailed => "ADMISSION_FAILED",
            Self::SessionUnavailable => "session_unavailable",
            Self::RunDocumentRequired => "RUN_DOCUMENT_REQUIRED",
            Self::InvalidRunDocument => "INVALID_RUN_DOCUMENT",
            Self::ProtocolVersionMismatch => "PROTOCOL_VERSION_MISMATCH",
            Self::InvalidId => "INVALID_ID",
            Self::InvalidCommand => "INVALID_COMMAND",
            Self::InvalidInput => "INVALID_INPUT",
            Self::InvalidTool => "INVALID_TOOL",
            Self::ToolDenied => "TOOL_DENIED",
            Self::ToolNotAllowed => "TOOL_NOT_ALLOWED",
            Self::InvalidToolRoute => "INVALID_TOOL_ROUTE",
            Self::LoopStartFailed => "LOOP_START_FAILED",
            Self::LoopStopFailed => "LOOP_STOP_FAILED",
            Self::StopDriverTimeout => "STOP_DRIVER_TIMEOUT",
            Self::RunInterrupted => "RUN_INTERRUPTED",
            Self::PermissionNotPending => "PERMISSION_NOT_PENDING",
            Self::InteractionNotPending => "INTERACTION_NOT_PENDING",
            Self::ReadOnlySession => "READ_ONLY_SESSION",
            Self::ToolCancelled => "TOOL_CANCELLED",
            Self::ToolNotFound => "TOOL_NOT_FOUND",
            Self::ToolHostUnavailable => "TOOL_HOST_UNAVAILABLE",
            Self::InvalidPath => "INVALID_PATH",
            Self::InvalidWorkspace => "INVALID_WORKSPACE",
            Self::IsDirectory => "IS_DIRECTORY",
            Self::NotADirectory => "NOT_A_DIRECTORY",
            Self::NotFound => "NOT_FOUND",
            Self::PermissionDenied => "PERMISSION_DENIED",
            Self::InvalidUtf8 => "INVALID_UTF8",
            Self::FileIoError => "FILE_IO_ERROR",
        }
    }
}

impl fmt::Display for SessionErrorCode {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.as_str())
    }
}



impl Deref for SessionErrorCode {
    type Target = str;

    fn deref(&self) -> &str {
        self.as_str()
    }
}



impl PartialEq<&str> for SessionErrorCode {
    fn eq(&self, other: &&str) -> bool {
        self.as_str() == *other
    }
}



#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionError {
    pub code: SessionErrorCode,
    pub message: String,
}

impl SessionError {
    pub fn new(code: SessionErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

impl fmt::Display for SessionError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for SessionError {}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const SUBMIT_MIN: &str = include_str!("fixtures/session-contract/submit-min.json");
    const SUBMIT_FULL: &str = include_str!("fixtures/session-contract/submit-full.json");
    const STOP: &str = include_str!("fixtures/session-contract/stop.json");
    const RECEIPT: &str = include_str!("fixtures/session-contract/receipt.json");
    const ERROR: &str = include_str!("fixtures/session-contract/error.json");

    
    
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct StopFixture {
        loop_id: String,
    }

    #[test]
    fn submit_request_reads_camel_case_payload() {
        let request: SessionSubmitRequest = serde_json::from_value(json!({
            "sessionId": "s_1",
            "runId": null,
            "requestId": "submit:1",
            "protocolVersion": 1,
            "mode": "new",
            "input": {"message": "hi", "contentParts": [{"type": "text", "text": "hi"}]},
            "provider": {"apiFormat": "openai", "model": "fixture"},
            "policy": {
                "workspaceRoot": "/workspace",
                "access": "readOnly",
                "approval": "onRisk"
            },
            "context": {"systemPrompt": "system", "prompt": []},
            "tools": [{
                "name": "echo",
                "description": "echo",
                "inputSchema": {"type": "object"},
                "modelSchema": {"type": "object"},
                "route": "native"
            }],
            "persist": true,
            "epoch": 3,
            "revision": 7
        }))
        .expect("submit request");

        assert_eq!(request.session_id, "s_1");
        assert!(request.run_id.is_none());
        assert_eq!(request.protocol_version, SESSION_PROTOCOL_VERSION);
        assert_eq!(request.mode, SessionMode::New);
        assert_eq!(request.policy.workspace_root, PathBuf::from("/workspace"));
        assert_eq!(request.policy.access, Access::ReadOnly);
        assert_eq!(request.policy.approval, ApprovalMode::OnRisk);
        assert!(request.policy.is_read_only());
        assert_eq!(request.tools[0].route, ToolRoute::Native);
        assert_eq!(request.provider.model, "fixture");
        assert_eq!(request.epoch, Some(3));
        assert_eq!(request.revision, Some(7));
    }

    #[test]
    fn a_bridged_image_part_round_trips_on_the_submit() {
        let parts = json!([
            {"type": "text", "text": "look"},
            {
                "type": "image",
                "assetId": format!("asset_{}", "a".repeat(32)),
                "filename": "home.png",
                "mediaType": "image/png",
                "source": {"type": "base64", "data": "QUJD"},
                "providerOptions": {"openai": {"imageDetail": "high"}}
            }
        ]);
        let request: SessionSubmitRequest = serde_json::from_value(json!({
            "sessionId": "s_1",
            "protocolVersion": 1,
            "input": {"message": "look", "contentParts": parts},
            "provider": {"apiFormat": "openai", "model": "fixture"},
            "policy": {"workspaceRoot": "/workspace"},
            "context": {},
            "tools": [],
            "persist": false
        }))
        .expect("submit request");

        let encoded = serde_json::to_value(&request).expect("serialize");
        assert_eq!(encoded["input"]["contentParts"], parts);
    }

    #[test]
    fn policy_defaults_to_workspace_write_without_approval_prompts() {
        let policy: SessionPolicy = serde_json::from_value(json!({
            "workspaceRoot": "/workspace"
        }))
        .expect("policy");

        assert_eq!(policy.access, Access::WorkspaceWrite);
        assert_eq!(policy.approval, ApprovalMode::Never);
        assert!(!policy.unrestricted);
        assert!(!policy.is_read_only());
    }

    #[test]
    fn a_task_tool_mutability_is_accepted() {
        
        let tool: ToolDescriptor = serde_json::from_value(json!({
            "name": "subagent.delegate",
            "route": "rpc",
            "mutability": "task",
            "category": "task"
        }))
        .expect("task mutability");
        assert_eq!(tool.mutability, Some(ToolMutability::Task));
        assert_eq!(tool.mutability.map(ToolMutability::as_str), Some("task"));
    }

    #[test]
    fn an_answer_permission_request_reads_camel_case() {
        let request: SessionAnswerPermissionRequest = serde_json::from_value(json!({
            "permissionId": "pd_1",
            "reply": "once",
            "message": "go ahead"
        }))
        .expect("answer request");
        assert_eq!(request.permission_id, "pd_1");
        assert_eq!(request.reply, PermissionReply::Once);
        assert_eq!(request.reply.as_str(), "once");
        assert_eq!(request.message.as_deref(), Some("go ahead"));

        let bare: SessionAnswerPermissionRequest = serde_json::from_value(json!({
            "permissionId": "pd_1",
            "reply": "reject"
        }))
        .expect("bare answer");
        assert!(bare.message.is_none());
        assert!(
            serde_json::from_value::<SessionAnswerPermissionRequest>(json!({
                "permissionId": "pd_1",
                "reply": "maybe"
            }))
            .is_err()
        );
    }

    #[test]
    fn an_answer_interaction_request_carries_the_reply_verbatim() {
        let request: SessionAnswerInteractionRequest = serde_json::from_value(json!({
            "interactionId": "hitl_1",
            "revision": 3,
            "reply": {"revision": 3, "action": "submit", "answers": {"q1": "yes"}}
        }))
        .expect("interaction answer");
        assert_eq!(request.interaction_id, "hitl_1");
        assert_eq!(request.revision, Some(3));
        assert_eq!(request.reply["answers"]["q1"], "yes");

        let receipt = SessionAnswerReceipt {
            session_id: "s_1".into(),
            run_id: "r_1".into(),
            loop_id: "aloop_1".into(),
            resumed: true,
            replayed: false,
        };
        let encoded = serde_json::to_value(&receipt).expect("serialize");
        assert_eq!(encoded["resumed"], json!(true));
        assert!(
            encoded.get("replayed").is_none(),
            "a first answer omits the replay marker"
        );
    }

    #[test]
    fn run_snapshot_keeps_dynamic_context_sources() {
        let context: SessionContext = serde_json::from_value(json!({
            "systemPrompt": "system",
            "prompt": [{"role": "user", "content": "earlier"}],
            "skills": [{"id": "skill-1"}],
            "memory": {"profile": "focused"},
            "flow": {"channelId": "channel-1"},
            "references": [{"id": "reference-1"}]
        }))
        .expect("context snapshot");

        assert_eq!(context.prompt.len(), 1);
        assert_eq!(context.skills.len(), 1);
        assert_eq!(context.memory["profile"], "focused");
        assert_eq!(context.flow["channelId"], "channel-1");
        assert_eq!(context.references.len(), 1);
    }

    #[test]
    fn an_unknown_context_field_is_rejected() {
        let error = serde_json::from_value::<SessionContext>(json!({
            "steering": true
        }))
        .expect_err("unknown context field");
        assert!(error.to_string().contains("steering"), "{error}");
    }

    #[test]
    fn submit_request_serializes_back_to_camel_case() {
        let request: SessionSubmitRequest = serde_json::from_value(json!({
            "sessionId": "s_1",
            "protocolVersion": 1,
            "input": {"message": "hi"},
            "provider": {"apiFormat": "openai", "model": "fixture"},
            "policy": {"workspaceRoot": "/workspace"},
            "context": {},
            "tools": [{"name": "mcp.demo", "route": "rpc"}],
            "persist": false
        }))
        .expect("submit request");

        let encoded = serde_json::to_value(&request).expect("serialize");
        assert_eq!(encoded["sessionId"], "s_1");
        assert_eq!(encoded["protocolVersion"], 1);
        assert_eq!(encoded["policy"]["workspaceRoot"], "/workspace");
        assert_eq!(encoded["policy"]["access"], "workspaceWrite");
        assert_eq!(encoded["policy"]["approval"], "never");
        assert_eq!(encoded["tools"][0]["route"], "rpc");
        assert_eq!(encoded["input"]["contentParts"], json!([]));
        assert_eq!(encoded["mode"], "new");
    }

    #[test]
    fn a_submit_carries_the_turns_references_verbatim() {
        let request: SessionSubmitRequest = serde_json::from_value(json!({
            "sessionId": "s_1",
            "protocolVersion": 1,
            "input": {
                "message": "hi",
                "references": [
                    {"kind": "mcp", "id": "serena", "label": "serena"},
                    {"kind": "file", "id": "src/a.ts"}
                ]
            },
            "provider": {"apiFormat": "openai", "model": "fixture"},
            "policy": {"workspaceRoot": "/workspace"},
            "context": {},
            "persist": false
        }))
        .expect("submit request");

        assert_eq!(
            request.input.references,
            vec![
                json!({"kind": "mcp", "id": "serena", "label": "serena"}),
                json!({"kind": "file", "id": "src/a.ts"}),
            ]
        );
        let encoded = serde_json::to_value(&request).expect("serialize");
        assert_eq!(encoded["input"]["references"][0]["kind"], "mcp");
    }

    #[test]
    fn a_submit_without_references_omits_the_wire_key() {
        let request: SessionSubmitRequest = serde_json::from_value(json!({
            "sessionId": "s_1",
            "protocolVersion": 1,
            "input": {"message": "hi"},
            "provider": {"apiFormat": "openai", "model": "fixture"},
            "policy": {"workspaceRoot": "/workspace"},
            "context": {},
            "persist": false
        }))
        .expect("submit request");

        assert!(request.input.references.is_empty());
        let encoded = serde_json::to_value(&request).expect("serialize");
        assert!(
            encoded["input"].get("references").is_none(),
            "an unselected turn sends no reference list: {encoded}"
        );
    }

    #[test]
    fn an_unknown_policy_field_fails_the_submit() {
        let error = serde_json::from_value::<SessionPolicy>(json!({
            "workspaceRoot": "/workspace",
            "permissionMode": "yolo"
        }))
        .expect_err("unknown policy field");
        assert!(error.to_string().contains("permissionMode"), "{error}");
    }

    #[test]
    fn an_unknown_access_or_approval_is_rejected() {
        let access = serde_json::from_value::<SessionPolicy>(json!({
            "workspaceRoot": "/workspace",
            "access": "full"
        }));
        assert!(access.is_err(), "unknown access must not parse");

        let approval = serde_json::from_value::<SessionPolicy>(json!({
            "workspaceRoot": "/workspace",
            "approval": "sometimes"
        }));
        assert!(approval.is_err(), "unknown approval must not parse");
    }

    #[test]
    fn a_missing_protocol_version_is_rejected() {
        let error = serde_json::from_value::<SessionSubmitRequest>(json!({
            "sessionId": "s_1",
            "input": {"message": "hi"},
            "provider": {"apiFormat": "openai", "model": "fixture"},
            "policy": {"workspaceRoot": "/workspace"},
            "context": {},
            "persist": false
        }))
        .expect_err("missing protocol version");
        assert!(error.to_string().contains("protocolVersion"), "{error}");
    }

    #[test]
    fn an_unknown_submit_field_is_rejected() {
        let error = serde_json::from_value::<SessionSubmitRequest>(json!({
            "sessionId": "s_1",
            "protocolVersion": 1,
            "input": {"message": "hi"},
            "provider": {"apiFormat": "openai", "model": "fixture"},
            "policy": {"workspaceRoot": "/workspace"},
            "context": {},
            "persist": false,
            "steer": true
        }))
        .expect_err("unknown submit field");
        assert!(error.to_string().contains("steer"), "{error}");
    }

    #[test]
    fn an_unknown_mode_is_rejected() {
        let error = serde_json::from_value::<SessionMode>(json!("restart")).expect_err("mode");
        assert!(error.to_string().contains("restart"), "{error}");
    }

    #[test]
    fn a_submit_without_a_context_policy_keeps_compaction_off() {
        let request: SessionSubmitRequest = serde_json::from_value(json!({
            "sessionId": "s_1",
            "protocolVersion": 1,
            "input": {"message": "hi"},
            "provider": {"apiFormat": "openai", "model": "fixture"},
            "policy": {"workspaceRoot": "/workspace"},
            "context": {},
            "persist": false
        }))
        .expect("submit request");

        assert!(request.context_policy.is_none());
        assert!(request.max_payload_bytes.is_none());
        let encoded = serde_json::to_value(&request).expect("serialize");
        assert!(
            encoded.get("contextPolicy").is_none() && encoded.get("maxPayloadBytes").is_none(),
            "an absent policy keeps the established wire shape: {encoded}"
        );
    }

    #[test]
    fn a_submit_carries_an_optional_context_policy_and_payload_ceiling() {
        let request: SessionSubmitRequest = serde_json::from_value(json!({
            "sessionId": "s_1",
            "protocolVersion": 1,
            "input": {"message": "hi"},
            "provider": {"apiFormat": "openai", "model": "fixture"},
            "policy": {"workspaceRoot": "/workspace"},
            "context": {},
            "persist": false,
            "contextPolicy": {
                "contextLimit": 200_000,
                "inputLimit": 150_000,
                "outputReserve": 20_000,
                "keepRecentMessages": 6,
                "maxPayloadBytes": 900_000
            },
            "maxPayloadBytes": 600_000
        }))
        .expect("submit request");

        let policy = request.context_policy.as_ref().expect("context policy");
        assert_eq!(policy.context_limit, 200_000);
        assert_eq!(policy.input_limit, Some(150_000));
        assert_eq!(policy.output_reserve, 20_000);
        assert_eq!(policy.keep_recent_messages, 6);
        assert_eq!(policy.max_payload_bytes, Some(900_000));
        assert_eq!(request.max_payload_bytes, Some(600_000));

        let encoded = serde_json::to_value(&request).expect("serialize");
        assert_eq!(encoded["contextPolicy"]["contextLimit"], 200_000);
        assert_eq!(encoded["maxPayloadBytes"], 600_000);
    }

    #[test]
    fn error_codes_keep_their_wire_strings() {
        let codes = [
            (SessionErrorCode::SessionBusy, "SESSION_BUSY"),
            (SessionErrorCode::InputQueueFull, "INPUT_QUEUE_FULL"),
            (SessionErrorCode::RequestConflict, "REQUEST_CONFLICT"),
            (
                SessionErrorCode::RequestAlreadyCompleted,
                "REQUEST_ALREADY_COMPLETED",
            ),
            (SessionErrorCode::StaleEpoch, "STALE_EPOCH"),
            (SessionErrorCode::StaleRevision, "STALE_REVISION"),
            (SessionErrorCode::RunFinished, "RUN_FINISHED"),
            (SessionErrorCode::SessionDeleted, "SESSION_DELETED"),
            (SessionErrorCode::SessionNotFound, "SESSION_NOT_FOUND"),
            (
                SessionErrorCode::AdmissionUnavailable,
                "ADMISSION_UNAVAILABLE",
            ),
            (SessionErrorCode::AdmissionFailed, "ADMISSION_FAILED"),
            (SessionErrorCode::SessionUnavailable, "session_unavailable"),
            (
                SessionErrorCode::RunDocumentRequired,
                "RUN_DOCUMENT_REQUIRED",
            ),
            (SessionErrorCode::InvalidRunDocument, "INVALID_RUN_DOCUMENT"),
            (
                SessionErrorCode::ProtocolVersionMismatch,
                "PROTOCOL_VERSION_MISMATCH",
            ),
            (SessionErrorCode::InvalidId, "INVALID_ID"),
            (SessionErrorCode::InvalidCommand, "INVALID_COMMAND"),
            (SessionErrorCode::InvalidInput, "INVALID_INPUT"),
            (SessionErrorCode::InvalidTool, "INVALID_TOOL"),
            (SessionErrorCode::ToolDenied, "TOOL_DENIED"),
            (SessionErrorCode::ToolNotAllowed, "TOOL_NOT_ALLOWED"),
            (SessionErrorCode::InvalidToolRoute, "INVALID_TOOL_ROUTE"),
            (SessionErrorCode::LoopStartFailed, "LOOP_START_FAILED"),
            (SessionErrorCode::LoopStopFailed, "LOOP_STOP_FAILED"),
            (SessionErrorCode::StopDriverTimeout, "STOP_DRIVER_TIMEOUT"),
            (SessionErrorCode::RunInterrupted, "RUN_INTERRUPTED"),
            (
                SessionErrorCode::PermissionNotPending,
                "PERMISSION_NOT_PENDING",
            ),
            (
                SessionErrorCode::InteractionNotPending,
                "INTERACTION_NOT_PENDING",
            ),
            (SessionErrorCode::ReadOnlySession, "READ_ONLY_SESSION"),
            (SessionErrorCode::ToolCancelled, "TOOL_CANCELLED"),
            (SessionErrorCode::ToolNotFound, "TOOL_NOT_FOUND"),
            (
                SessionErrorCode::ToolHostUnavailable,
                "TOOL_HOST_UNAVAILABLE",
            ),
            (SessionErrorCode::InvalidPath, "INVALID_PATH"),
            (SessionErrorCode::InvalidWorkspace, "INVALID_WORKSPACE"),
            (SessionErrorCode::IsDirectory, "IS_DIRECTORY"),
            (SessionErrorCode::NotADirectory, "NOT_A_DIRECTORY"),
            (SessionErrorCode::NotFound, "NOT_FOUND"),
            (SessionErrorCode::PermissionDenied, "PERMISSION_DENIED"),
            (SessionErrorCode::InvalidUtf8, "INVALID_UTF8"),
            (SessionErrorCode::FileIoError, "FILE_IO_ERROR"),
        ];
        for (code, wire) in codes {
            assert_eq!(code.as_str(), wire);
            assert_eq!(code.to_string(), wire);
            assert_eq!(serde_json::to_value(code).expect("serialize"), json!(wire));
        }
    }

    #[test]
    fn an_unavailable_session_code_stays_lowercase_on_the_wire() {
        
        assert_eq!(
            serde_json::to_value(SessionErrorCode::SessionUnavailable).expect("serialize"),
            json!("session_unavailable")
        );
        assert_eq!(
            serde_json::from_value::<SessionErrorCode>(json!("session_unavailable"))
                .expect("deserialize"),
            SessionErrorCode::SessionUnavailable
        );
    }

    #[test]
    fn session_error_displays_code_and_message() {
        let error = SessionError::new(SessionErrorCode::SessionBusy, "another run is active");
        assert_eq!(error.to_string(), "SESSION_BUSY: another run is active");
        assert_eq!(
            serde_json::to_value(&error).expect("serialize"),
            json!({"code": "SESSION_BUSY", "message": "another run is active"})
        );
    }

    #[test]
    fn shared_submit_fixtures_deserialize() {
        let min: SessionSubmitRequest = serde_json::from_str(SUBMIT_MIN).expect("submit-min");
        assert_eq!(min.protocol_version, SESSION_PROTOCOL_VERSION);
        assert_eq!(min.policy.access, Access::WorkspaceWrite);
        assert_eq!(min.policy.approval, ApprovalMode::Never);
        assert!(min.run_id.is_none());
        assert!(min.request_id.is_none());
        assert!(min.tools.is_empty());

        let full: SessionSubmitRequest = serde_json::from_str(SUBMIT_FULL).expect("submit-full");
        assert_eq!(full.protocol_version, SESSION_PROTOCOL_VERSION);
        assert_eq!(full.mode, SessionMode::Continue);
        assert_eq!(full.policy.access, Access::ReadOnly);
        assert_eq!(full.policy.approval, ApprovalMode::Always);
        assert!(full.policy.is_read_only());
        assert_eq!(full.context.prompt.len(), 1);
        assert_eq!(full.context.skills.len(), 1);
        assert_eq!(full.context.before_model_tools[0].name, "skill_load");
        assert_eq!(full.tools.len(), 3);
        assert_eq!(full.tools[0].route, ToolRoute::Native);
        assert_eq!(full.tools[1].route, ToolRoute::Rpc);
        assert_eq!(full.provider.model, "gpt-test");
        assert!(full.run_document.is_some());
        assert_eq!(full.epoch, Some(12));
        assert_eq!(full.revision, Some(7));
    }

    #[test]
    fn the_full_submit_fixture_covers_every_wire_field() {
        let fixture: Value = serde_json::from_str(SUBMIT_FULL).expect("submit-full");
        let full: SessionSubmitRequest = serde_json::from_value(fixture.clone()).expect("submit");
        let encoded = serde_json::to_value(&full).expect("serialize");

        
        let fixture_fields = sorted_keys(&fixture);
        let encoded_fields = sorted_keys(&encoded);
        assert_eq!(fixture_fields, encoded_fields);

        assert_eq!(encoded["policy"], fixture["policy"]);
        assert_eq!(encoded["context"], fixture["context"]);
        assert_eq!(encoded["input"], fixture["input"]);
        assert_eq!(encoded["tools"], fixture["tools"]);
    }

    #[test]
    fn shared_stop_receipt_and_error_fixtures_deserialize() {
        let stop: StopFixture = serde_json::from_str(STOP).expect("stop");
        assert_eq!(stop.loop_id, "aloop_1");

        let receipt: SessionSubmitReceipt = serde_json::from_str(RECEIPT).expect("receipt");
        assert_eq!(receipt.session_id, "s_1");
        assert_eq!(receipt.run_id, "r_1");
        assert_eq!(receipt.loop_id, "aloop_1");
        assert!(receipt.accepted);
        assert!(!receipt.queued);

        let error: SessionError = serde_json::from_str(ERROR).expect("error");
        assert_eq!(error.code, SessionErrorCode::ProtocolVersionMismatch);
        assert_eq!(error.code.as_str(), "PROTOCOL_VERSION_MISMATCH");
    }

    #[test]
    fn a_queued_receipt_carries_the_queue_marker() {
        let receipt = SessionSubmitReceipt {
            session_id: "s_1".into(),
            run_id: "r_2".into(),
            loop_id: "aloop_1".into(),
            accepted: true,
            queued: true,
        };
        assert_eq!(
            serde_json::to_value(&receipt).expect("serialize")["queued"],
            json!(true)
        );
        assert!(
            serde_json::to_value(SessionSubmitReceipt {
                queued: false,
                ..receipt
            })
            .expect("serialize")
            .get("queued")
            .is_none(),
            "an immediate receipt keeps the shared fixture shape"
        );
    }

    fn sorted_keys(value: &Value) -> Vec<&str> {
        let mut keys: Vec<&str> = value
            .as_object()
            .expect("fixture object")
            .keys()
            .map(String::as_str)
            .collect();
        keys.sort_unstable();
        keys
    }
}
