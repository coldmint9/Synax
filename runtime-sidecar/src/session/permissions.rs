
















use super::contracts::{ApprovalAction, ApprovalMode, PermissionReply, SessionPolicy};
use serde_json::{Value, json};
use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard};
use tokio::sync::oneshot;





const RESOLVED_RETENTION: usize = 4096;


#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum AnswerKind {
    Permission,
    Interaction,
}



#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct PendingMeta {
    
    pub answer_id: String,
    pub session_id: String,
    pub run_id: String,
    pub loop_id: String,
    pub step: Option<u64>,
    pub tool_call_id: String,
    pub tool_name: String,
}


#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct PermissionAnswer {
    pub reply: PermissionReply,
    pub message: Option<String>,
}


#[derive(Clone, Debug, PartialEq)]
pub(crate) enum AnswerPayload {
    Permission(PermissionAnswer),
    
    
    Interaction(Value),
}


pub(crate) enum AnswerResolution {
    
    Fresh {
        meta: PendingMeta,
        sender: oneshot::Sender<AnswerPayload>,
    },
    
    Replayed { meta: PendingMeta },
    
    Conflict,
    
    RevisionMismatch { expected: u64, actual: u64 },
    
    Unknown,
}


struct Pending {
    kind: AnswerKind,
    meta: PendingMeta,
    
    revision: u64,
    sender: oneshot::Sender<AnswerPayload>,
}


struct Resolved {
    kind: AnswerKind,
    meta: PendingMeta,
    
    
    fingerprint: String,
}

#[derive(Default)]
struct PendingState {
    calls: HashMap<String, Pending>,
    resolved: HashMap<String, Resolved>,
    order: VecDeque<String>,
}


#[derive(Default)]
pub(crate) struct PendingAnswers {
    state: Mutex<PendingState>,
}

impl PendingAnswers {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    fn state(&self) -> MutexGuard<'_, PendingState> {
        
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    
    
    
    
    
    pub(crate) fn park(
        self: &Arc<Self>,
        kind: AnswerKind,
        meta: PendingMeta,
        revision: u64,
    ) -> (PendingGuard, oneshot::Receiver<AnswerPayload>) {
        let (sender, receiver) = oneshot::channel();
        let id = meta.answer_id.clone();
        let mut state = self.state();
        state.calls.insert(
            id.clone(),
            Pending {
                kind,
                meta,
                revision,
                sender,
            },
        );
        (
            PendingGuard {
                answers: Arc::clone(self),
                kind,
                id,
            },
            receiver,
        )
    }

    
    
    
    
    
    pub(crate) fn resolve(
        &self,
        kind: AnswerKind,
        session_id: &str,
        id: &str,
        revision: Option<u64>,
        fingerprint: &str,
    ) -> AnswerResolution {
        let mut state = self.state();
        if let Some(pending) = state.calls.get(id) {
            
            if pending.kind != kind || pending.meta.session_id != session_id {
                return AnswerResolution::Unknown;
            }
            if let Some(expected) = revision
                && expected != pending.revision
            {
                return AnswerResolution::RevisionMismatch {
                    expected,
                    actual: pending.revision,
                };
            }
            let Some(pending) = state.calls.remove(id) else {
                return AnswerResolution::Unknown;
            };
            let meta = pending.meta.clone();
            state.remember(id, kind, meta.clone(), fingerprint);
            return AnswerResolution::Fresh {
                meta,
                sender: pending.sender,
            };
        }
        match state.resolved.get(id) {
            Some(resolved) if resolved.kind == kind && resolved.meta.session_id == session_id => {
                if resolved.fingerprint == fingerprint {
                    AnswerResolution::Replayed {
                        meta: resolved.meta.clone(),
                    }
                } else {
                    AnswerResolution::Conflict
                }
            }
            _ => AnswerResolution::Unknown,
        }
    }
}

impl PendingState {
    fn remember(&mut self, id: &str, kind: AnswerKind, meta: PendingMeta, fingerprint: &str) {
        self.resolved.insert(
            id.to_owned(),
            Resolved {
                kind,
                meta,
                fingerprint: fingerprint.to_owned(),
            },
        );
        self.order.push_back(id.to_owned());
        while self.order.len() > RESOLVED_RETENTION {
            if let Some(oldest) = self.order.pop_front() {
                self.resolved.remove(&oldest);
            }
        }
    }
}


pub(crate) struct PendingGuard {
    answers: Arc<PendingAnswers>,
    kind: AnswerKind,
    id: String,
}

impl Drop for PendingGuard {
    fn drop(&mut self) {
        let mut state = self.answers.state();
        if state
            .calls
            .get(&self.id)
            .is_some_and(|pending| pending.kind == self.kind)
        {
            state.calls.remove(&self.id);
        }
    }
}








pub(crate) fn approval_required(approval: ApprovalMode, mutability: Option<&str>) -> bool {
    match approval {
        ApprovalMode::Never => false,
        ApprovalMode::Always => true,
        
        ApprovalMode::OnRisk => mutability != Some("read"),
    }
}


pub(crate) const RULE_DENIED_REASON: &str = "A permission rule denies this tool.";




pub(crate) const UNACCOUNTABLE_APPROVAL_REASON: &str =
    "No session can present this approval, so the call was blocked and recorded.";


#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ApprovalDecision {
    
    Run,
    
    
    
    Ask,
    
    
    Refused(&'static str),
    
    
    Blocked(&'static str),
}












pub(crate) fn approval_decision(
    policy: &SessionPolicy,
    tool_name: &str,
    mutability: Option<&str>,
) -> ApprovalDecision {
    let required = match policy.rule_for(tool_name) {
        Some(ApprovalAction::Allow) => return ApprovalDecision::Run,
        Some(ApprovalAction::Deny) => return ApprovalDecision::Refused(RULE_DENIED_REASON),
        Some(ApprovalAction::Ask) => true,
        None => approval_required(policy.approval, mutability),
    };
    if !required {
        ApprovalDecision::Run
    } else if policy.answerable {
        ApprovalDecision::Ask
    } else {
        ApprovalDecision::Blocked(UNACCOUNTABLE_APPROVAL_REASON)
    }
}


fn coarse_category(mutability: &str) -> &'static str {
    match mutability {
        "read" => "read",
        "write" => "write",
        
        _ => "high_risk",
    }
}



pub(crate) struct PermissionRequest<'a> {
    pub id: &'a str,
    pub session_id: &'a str,
    pub run_id: &'a str,
    pub tool_call_id: &'a str,
    pub tool_name: &'a str,
    pub step: Option<u64>,
    pub category: &'a str,
    pub mutability: &'a str,
    pub input: &'a Value,
}




pub(crate) fn permission_request_entity(request: &PermissionRequest<'_>, now: &str) -> Value {
    let step = request
        .step
        .map(|step| step.to_string())
        .unwrap_or_else(|| "0".to_owned());
    
    
    let mut args = serde_json::Map::new();
    for key in ["command", "path", "file_path", "query", "url", "workdir"] {
        if let Some(value) = request.input[key].as_str() {
            args.insert(key.to_owned(), Value::from(value));
        }
    }
    if let Some(argv) = request.input["argv"].as_array()
        && argv.iter().all(Value::is_string)
    {
        args.insert("argv".to_owned(), Value::Array(argv.clone()));
    }
    json!({
        "id": request.id,
        "sessionId": request.session_id,
        "runId": request.run_id,
        "stepId": Value::Null,
        "toolCallId": request.tool_call_id,
        "coarseCategory": coarse_category(request.mutability),
        "internalGate": "none",
        "action": "ask",
        "reason": format!(
            "The {} tool ({}) requires approval before it runs.",
            request.tool_name, request.mutability
        ),
        "patterns": ["*"],
        "userReply": Value::Null,
        "createdAt": now,
        "resolvedAt": Value::Null,
        "resumeToken": format!("{}:{}:{}", request.run_id, step, request.tool_call_id),
        "metadata": {
            "engine": "rust",
            "toolId": request.tool_name,
            "category": request.category,
            "args": args,
            "mutability": request.mutability,
            "allowedReplies": ["once", "always", "reject"],
        },
    })
}



pub(crate) fn interaction_request_entity(
    id: &str,
    session_id: &str,
    run_id: &str,
    tool_call_id: &str,
    request: &Value,
    revision: u64,
    now: &str,
) -> Value {
    json!({
        "id": id,
        "sessionId": session_id,
        "runId": run_id,
        "stepId": Value::Null,
        "toolCallId": tool_call_id,
        "kind": "clarification",
        "request": request,
        "revision": revision,
        "status": "pending",
        "response": Value::Null,
        "createdAt": now,
        "resolvedAt": Value::Null,
        "consumedAt": Value::Null,
        
        "engine": "rust",
    })
}







pub(crate) fn control_event_history_objects(payload: &Value) -> Vec<Value> {
    let mut objects = Vec::new();
    for (field, kind) in [
        ("permission", "runtime.permission"),
        ("interaction", "runtime.interaction"),
    ] {
        if let Some(value) = payload["chunk"][field].as_object()
            && value.get("id").and_then(Value::as_str).is_some()
        {
            objects.push(json!({"kind": kind, "value": value}));
        }
    }
    objects
}



pub(crate) fn permission_fingerprint(reply: PermissionReply) -> String {
    reply.as_str().to_owned()
}



pub(crate) fn interaction_fingerprint(reply: &Value) -> String {
    serde_json::to_string(reply).unwrap_or_else(|_| String::new())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::contracts::ApprovalRule;

    fn rule(pattern: &str, action: ApprovalAction) -> ApprovalRule {
        ApprovalRule {
            pattern: pattern.to_owned(),
            action,
        }
    }

    fn policy(approval: ApprovalMode, rules: Vec<ApprovalRule>) -> SessionPolicy {
        SessionPolicy {
            approval,
            rules,
            ..SessionPolicy::default()
        }
    }

    fn meta(id: &str) -> PendingMeta {
        PendingMeta {
            answer_id: id.to_owned(),
            session_id: "s_1".into(),
            run_id: "r_1".into(),
            loop_id: "aloop_1".into(),
            step: Some(2),
            tool_call_id: "call_1".into(),
            tool_name: "bash".into(),
        }
    }

    fn park(
        answers: &Arc<PendingAnswers>,
        id: &str,
        revision: u64,
    ) -> (PendingGuard, oneshot::Receiver<AnswerPayload>) {
        answers.park(AnswerKind::Permission, meta(id), revision)
    }

    #[test]
    fn approval_modes_gate_the_expected_classes() {
        assert!(!approval_required(ApprovalMode::Never, Some("write")));
        assert!(!approval_required(ApprovalMode::Never, None));
        assert!(approval_required(ApprovalMode::Always, Some("read")));
        assert!(approval_required(ApprovalMode::Always, None));
        assert!(!approval_required(ApprovalMode::OnRisk, Some("read")));
        assert!(approval_required(ApprovalMode::OnRisk, Some("write")));
        assert!(approval_required(ApprovalMode::OnRisk, Some("task")));
        
        assert!(approval_required(ApprovalMode::OnRisk, None));
    }

    #[test]
    fn a_projected_rule_wins_over_the_approval_mode() {
        
        let always = policy(
            ApprovalMode::Always,
            vec![rule("file.read", ApprovalAction::Allow)],
        );
        assert_eq!(
            approval_decision(&always, "file.read", Some("read")),
            ApprovalDecision::Run
        );
        
        assert_eq!(
            approval_decision(&always, "bash", Some("write")),
            ApprovalDecision::Ask
        );

        
        let never = policy(
            ApprovalMode::Never,
            vec![rule("bash", ApprovalAction::Deny)],
        );
        assert_eq!(
            approval_decision(&never, "bash", Some("write")),
            ApprovalDecision::Refused(RULE_DENIED_REASON)
        );

        
        let never = policy(ApprovalMode::Never, vec![rule("bash", ApprovalAction::Ask)]);
        assert_eq!(
            approval_decision(&never, "bash", Some("read")),
            ApprovalDecision::Ask
        );
    }

    #[test]
    fn the_last_matching_rule_wins_and_globs_match_the_tool_name() {
        let policy = policy(
            ApprovalMode::Never,
            vec![
                rule("*", ApprovalAction::Deny),
                rule("mcp__*", ApprovalAction::Ask),
                rule("mcp__safe_*", ApprovalAction::Allow),
            ],
        );
        assert_eq!(
            approval_decision(&policy, "mcp__safe_read", Some("read")),
            ApprovalDecision::Run
        );
        assert_eq!(
            approval_decision(&policy, "mcp__paid_write", Some("write")),
            ApprovalDecision::Ask
        );
        assert_eq!(
            approval_decision(&policy, "bash", Some("write")),
            ApprovalDecision::Refused(RULE_DENIED_REASON)
        );
    }

    #[test]
    fn an_unattended_run_still_asks_instead_of_refusing() {
        
        
        let mut on_risk = policy(ApprovalMode::OnRisk, Vec::new());
        on_risk.unattended = true;
        assert_eq!(
            approval_decision(&on_risk, "bash", Some("write")),
            ApprovalDecision::Ask
        );
        
        let mut asked = policy(ApprovalMode::Never, vec![rule("bash", ApprovalAction::Ask)]);
        asked.unattended = true;
        assert_eq!(
            approval_decision(&asked, "bash", Some("read")),
            ApprovalDecision::Ask
        );
        
        assert_eq!(
            approval_decision(&on_risk, "file.read", Some("read")),
            ApprovalDecision::Run
        );
    }

    #[test]
    fn a_run_no_session_can_answer_blocks_the_call() {
        
        
        let mut orphaned = policy(ApprovalMode::OnRisk, Vec::new());
        orphaned.unattended = true;
        orphaned.answerable = false;
        assert_eq!(
            approval_decision(&orphaned, "mcp__paid_write", Some("write")),
            ApprovalDecision::Blocked(UNACCOUNTABLE_APPROVAL_REASON)
        );
        
        assert_eq!(
            approval_decision(&orphaned, "file.read", Some("read")),
            ApprovalDecision::Run
        );
        
        let denied = policy(
            ApprovalMode::OnRisk,
            vec![rule("bash", ApprovalAction::Deny)],
        );
        assert_eq!(
            approval_decision(&denied, "bash", Some("write")),
            ApprovalDecision::Refused(RULE_DENIED_REASON)
        );
    }

    #[test]
    fn an_unmatched_unclassified_tool_stays_fail_closed() {
        let on_risk = policy(
            ApprovalMode::OnRisk,
            vec![rule("bash", ApprovalAction::Allow)],
        );
        assert_eq!(
            approval_decision(&on_risk, "unknown.tool", None),
            ApprovalDecision::Ask
        );
        let mut unattended = on_risk.clone();
        unattended.unattended = true;
        assert_eq!(
            approval_decision(&unattended, "unknown.tool", None),
            ApprovalDecision::Ask
        );
    }

    #[tokio::test]
    async fn an_answer_wakes_the_parked_call_once() {
        let answers = Arc::new(PendingAnswers::new());
        let (_guard, mut receiver) = park(&answers, "pd_1", 0);
        let resolution = answers.resolve(AnswerKind::Permission, "s_1", "pd_1", None, "once");
        let AnswerResolution::Fresh { meta, sender } = resolution else {
            panic!("expected a fresh answer");
        };
        assert_eq!(meta.run_id, "r_1");
        sender
            .send(AnswerPayload::Permission(PermissionAnswer {
                reply: PermissionReply::Once,
                message: None,
            }))
            .expect("send");
        assert!(matches!(
            receiver.try_recv(),
            Ok(AnswerPayload::Permission(PermissionAnswer {
                reply: PermissionReply::Once,
                ..
            }))
        ));

        
        assert!(matches!(
            answers.resolve(AnswerKind::Permission, "s_1", "pd_1", None, "once",),
            AnswerResolution::Replayed { .. }
        ));
        
        assert!(matches!(
            answers.resolve(AnswerKind::Permission, "s_1", "pd_1", None, "reject",),
            AnswerResolution::Conflict
        ));
        assert!(matches!(
            answers.resolve(AnswerKind::Permission, "s_1", "pd_missing", None, "once",),
            AnswerResolution::Unknown
        ));
    }

    #[tokio::test]
    async fn a_dropped_guard_forgets_the_parked_call() {
        let answers = Arc::new(PendingAnswers::new());
        {
            let (_guard, _receiver) = answers.park(AnswerKind::Permission, meta("pd_2"), 0);
        }
        assert!(matches!(
            answers.resolve(AnswerKind::Permission, "s_1", "pd_2", None, "once",),
            AnswerResolution::Unknown
        ));
    }

    #[tokio::test]
    async fn an_interaction_answer_must_name_the_parked_revision() {
        let answers = Arc::new(PendingAnswers::new());
        let (_guard, _receiver) = answers.park(AnswerKind::Interaction, meta("hitl_1"), 3);
        assert!(matches!(
            answers.resolve(AnswerKind::Interaction, "s_1", "hitl_1", Some(2), "{}",),
            AnswerResolution::RevisionMismatch {
                expected: 2,
                actual: 3
            }
        ));
        
        assert!(matches!(
            answers.resolve(AnswerKind::Interaction, "s_1", "hitl_1", Some(3), "{}",),
            AnswerResolution::Fresh { .. }
        ));
    }

    #[test]
    fn a_permission_entity_is_answerable_and_queryable() {
        let entity = permission_request_entity(
            &PermissionRequest {
                id: "pd_1",
                session_id: "s_1",
                run_id: "r_1",
                tool_call_id: "call_1",
                tool_name: "bash",
                input: &json!({"command": "pwd", "env": {"CUSTOM": "private"}}),
                step: Some(2),
                category: "shell",
                mutability: "write",
            },
            "2026-11-18T00:00:00.000Z",
        );
        assert_eq!(entity["action"], "ask");
        assert_eq!(entity["coarseCategory"], "write");
        assert_eq!(entity["metadata"]["engine"], "rust");
        assert_eq!(entity["metadata"]["toolId"], "bash");
        assert_eq!(entity["metadata"]["args"], json!({"command": "pwd"}));
        assert_eq!(entity["resumeToken"], "r_1:2:call_1");
        assert!(entity["resolvedAt"].is_null());
    }

    #[test]
    fn a_task_call_is_high_risk_on_the_card() {
        let entity = permission_request_entity(
            &PermissionRequest {
                id: "pd_1",
                session_id: "s_1",
                run_id: "r_1",
                tool_call_id: "call_1",
                tool_name: "subagent.delegate",
                input: &Value::Null,
                step: None,
                category: "task",
                mutability: "task",
            },
            "2026-11-18T00:00:00.000Z",
        );
        assert_eq!(entity["coarseCategory"], "high_risk");
    }

    #[test]
    fn interaction_history_objects_come_from_the_control_event() {
        let payload = json!({
            "chunk": {
                "type": "permission_requested",
                "permission": {"id": "pd_1", "sessionId": "s_1"},
                "interaction": {"id": "hitl_1", "sessionId": "s_1"}
            }
        });
        let objects = control_event_history_objects(&payload);
        assert_eq!(objects.len(), 2);
        assert_eq!(objects[0]["kind"], "runtime.permission");
        assert_eq!(objects[1]["kind"], "runtime.interaction");
        assert_eq!(
            control_event_history_objects(&json!({"chunk": {"type": "run_updated"}})).len(),
            0
        );
    }
}
