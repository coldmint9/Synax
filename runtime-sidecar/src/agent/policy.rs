

use serde::{Deserialize, Serialize};
use serde_json::Value;
use super::acceptance::is_tool;

const CONTROL_TOOLS: &[&str] = &[
    "acceptance.review",
    "human.ask",
    "plan.propose",
    "plan.execute",
    "mode.switch",
    "goal.update",
    "design.implement",
    "closeout.report",
    "command.manage",
    "task.watch",
    "task_watch",
];

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RuntimeBinding {
    pub session_id: String,
    pub run_id: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Disposition {
    pub status: String,
    pub reason: String,
    pub summary: String,
}

pub(crate) enum Decision {
    Continue,
    Correct(String),
    Finish(Disposition),
}

fn finish(status: &str, reason: &str, summary: &str) -> Decision {
    Decision::Finish(Disposition {
        status: status.into(),
        reason: reason.into(),
        summary: summary.into(),
    })
}




pub(crate) fn is_independent_subagent(session: &Value) -> bool {
    session
        .pointer("/sessionMetadata/subagentLifecycle")
        .and_then(Value::as_str)
        == Some("independent")
}



pub(crate) fn before_model(session: &Value, root: &Value, run: &Value) -> Decision {
    if session
        .pointer("/sessionMetadata/runtimeControl")
        .is_some_and(|control| !control.is_null())
        || root
            .pointer("/sessionMetadata/runtimeControl")
            .is_some_and(|control| !control.is_null())
    {
        return finish(
            "interrupted",
            "execution_stopping",
            "Execution shutdown was requested.",
        );
    }
    if matches!(
        session["status"].as_str(),
        Some("paused" | "interrupted" | "cancelled")
    ) || matches!(
        root["status"].as_str(),
        Some("paused" | "interrupted" | "cancelled")
    ) {
        return finish(
            "interrupted",
            "session_stopped",
            "Session was stopped by the user.",
        );
    }
    if let Some(watch) = session.pointer("/sessionMetadata/backgroundTaskWatch")
        && watch["runId"].is_string()
        && watch["runId"] == run["id"]
        && watch["sessionId"] == session["id"]
    {
        return finish("completed", "waiting_background_task", "Watching the background task.");
    }
    if let Some(handoff) = run.pointer("/metadata/roundHandoff") {
        if let Some(summary) = handoff["summary"].as_str() {
            return finish("completed", "round_yielded", summary);
        }
    }
    if root
        .pointer("/sessionMetadata/mode")
        .and_then(Value::as_str)
        == Some("goal")
    {
        let goal = &root["sessionMetadata"]["goal"];
        let reason = goal["reason"].as_str().filter(|text| !text.trim().is_empty());
        match goal["status"].as_str() {
            
            Some("done" | "completed")
                if goal.pointer("/summary/status").and_then(Value::as_str) != Some("pending") =>
            {
                let summary = goal
                    .pointer("/check/note")
                    .and_then(Value::as_str)
                    .or(reason)
                    .unwrap_or("Goal done.");
                return finish("completed", "goal_completed", summary);
            }
            
            
            Some("done" | "completed") => {}
            Some("paused") => {
                return finish("completed", "goal_paused", reason.unwrap_or("Goal paused."));
            }
            
            Some("blocked" | "budget_exhausted" | "cancelled") => {
                return finish("blocked", "goal_stopped", reason.unwrap_or("Goal blocked."));
            }
            _ => {}
        }
    }
    if matches!(
        run["status"].as_str(),
        Some("completed" | "blocked" | "failed" | "interrupted" | "cancelled")
    ) {
        return finish(
            run["status"].as_str().unwrap(),
            run["stopReason"].as_str().unwrap_or("completed"),
            session["resultSummary"].as_str().unwrap_or("Run settled."),
        );
    }
    Decision::Continue
}

pub(crate) fn final_answer(session: &Value, root: &Value, run: &Value, text: &str) -> Decision {
    let decision = before_model(session, root, run);
    if !matches!(decision, Decision::Continue) {
        return decision;
    }
    if let Some(problem) = command_completion_problem(run) {
        return Decision::Correct(problem.into());
    }
    if text.trim().is_empty() {
        return Decision::Correct(
            "An empty response cannot complete this turn. Provide a result or a concrete blocker."
                .into(),
        );
    }
    finish("completed", "completed", text)
}

pub(super) fn command_completion_problem(run: &Value) -> Option<&'static str> {
    run
        .pointer("/metadata/commandTasks")
        .and_then(Value::as_array)
        .is_some_and(|tasks| {
            tasks
                .iter()
                .any(|task| task["state"] != "settled" || task["deliveredStep"].is_null())
        })
        .then_some("Commands are still running or completion results are queued. Assess dependencies with command.manage, continue independent work after backgrounding, or wait. Aggregate completion results from the next step before finishing.")
}

pub(crate) fn validate_tool_batch(events: &[Value]) -> Option<&'static str> {
    let calls: Vec<_> = events
        .iter()
        .filter(|event| event["type"] == "tool-call")
        .collect();
    (calls.len() > 1 && calls.iter().any(|call| {
        let name = call["toolName"].as_str().unwrap_or_default();
        CONTROL_TOOLS.iter().any(|id| is_tool(name, id))
    }))
        .then_some("Control tools must be the only call in a step. No operation from this batch was executed. Submit the control operation separately.")
}

pub(crate) fn interaction_result(tool_name: &str, result: &Value) -> Option<Disposition> {
    let (status, reason, summary) = match (tool_name, result["action"].as_str()) {
        ("plan.propose" | "plan.execute", Some("save" | "cancel")) => {
            ("completed", "plan_saved", "Plan saved for later execution.")
        }
        ("human.ask", Some("cancel")) => (
            "blocked",
            "input_cancelled",
            "User cancelled the requested input.",
        ),
        _ => return None,
    };
    Some(Disposition {
        status: status.into(),
        reason: reason.into(),
        summary: summary.into(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn running() -> Value {
        json!({"id":"s","parentSessionId":null,"status":"running","sessionMetadata":{"mode":"chat"}})
    }
    #[test]
    fn an_active_goal_round_may_end_with_plain_text() {
        let mut session = running();
        session["sessionMetadata"] = json!({"mode":"goal","goal":{"version":2,"status":"active"}});
        assert!(matches!(
            final_answer(&session, &session, &json!({"status":"running"}), "Round report"),
            Decision::Finish(Disposition{reason,..}) if reason == "completed"
        ));
    }
    #[test]
    fn a_pending_summary_may_be_written_as_plain_text() {
        let mut session = running();
        session["sessionMetadata"] = json!({"mode":"goal","goal":{"status":"done","summary":{"status":"pending"},"check":{"note":"tests pass"}}});
        assert!(matches!(
            final_answer(&session, &session, &json!({"status":"running"}), "Shipped the fix; tests pass."),
            Decision::Finish(Disposition{reason, summary, ..}) if reason == "completed" && summary == "Shipped the fix; tests pass."
        ));
        session["sessionMetadata"]["goal"]["summary"]["status"] = json!("written");
        assert!(matches!(
            final_answer(&session, &session, &json!({"status":"running"}), "Shipped the fix; tests pass."),
            Decision::Finish(Disposition{reason, ..}) if reason == "goal_completed"
        ));
    }
    #[test]
    fn persisted_goal_state_ends_the_run() {
        let mut session = running();
        let run = json!({"status":"running"});
        let reason_for = |session: &Value| match before_model(session, session, &run) {
            Decision::Finish(Disposition { status, reason, summary }) => Some((status, reason, summary)),
            _ => None,
        };
        session["sessionMetadata"] = json!({"mode":"goal","goal":{"status":"done","check":{"note":"tests pass"}}});
        assert_eq!(reason_for(&session), Some(("completed".into(), "goal_completed".into(), "tests pass".into())));
        session["sessionMetadata"]["goal"] = json!({"status":"done","check":{"note":"tests pass"},"summary":{"status":"written","at":"2026-11-27T00:00:00.000Z"}});
        assert_eq!(reason_for(&session).map(|r| r.1), Some("goal_completed".into()));
        session["sessionMetadata"]["goal"] = json!({"status":"done","check":{"note":"tests pass"},"summary":{"status":"pending","at":"2026-11-27T00:00:00.000Z"}});
        assert!(reason_for(&session).is_none());
        session["sessionMetadata"]["goal"] = json!({"status":"paused","reason":"Paused by you."});
        assert_eq!(reason_for(&session), Some(("completed".into(), "goal_paused".into(), "Paused by you.".into())));
        session["sessionMetadata"]["goal"] = json!({"status":"blocked","reason":"No credentials"});
        assert_eq!(reason_for(&session), Some(("blocked".into(), "goal_stopped".into(), "No credentials".into())));
        
        session["sessionMetadata"]["goal"] = json!({"status":"completed"});
        assert_eq!(reason_for(&session).map(|r| r.1), Some("goal_completed".into()));
        session["sessionMetadata"]["goal"] = json!({"status":"budget_exhausted"});
        assert_eq!(reason_for(&session).map(|r| r.1), Some("goal_stopped".into()));
        session["sessionMetadata"]["goal"] = json!({"status":"active"});
        assert!(reason_for(&session).is_none());
        
        session["sessionMetadata"] = json!({"mode":"chat","goal":{"status":"blocked"}});
        assert!(reason_for(&session).is_none());
    }
    #[test]
    fn chat_and_children_do_not_inherit_root_acceptance() {
        let session = running();
        assert!(matches!(
            final_answer(&session, &session, &json!({}), "Partial result"),
            Decision::Finish(_)
        ));
        let mut child = session.clone();
        child["parentSessionId"] = json!("parent");
        let mut root = session.clone();
        root["sessionMetadata"] = json!({"mode":"goal","goal":{"status":"active"}});
        assert!(matches!(
            final_answer(&child, &root, &json!({}), "Child result"),
            Decision::Finish(_)
        ));
    }
    #[test]
    fn an_independent_subagent_is_not_stopped_by_its_ancestor() {
        let root = json!({"id":"p","parentSessionId":null,"status":"interrupted","sessionMetadata":{"mode":"chat"}});
        let run = json!({"status":"running"});
        
        let child = json!({"id":"c","parentSessionId":"p","status":"running","sessionMetadata":{"mode":"chat"}});
        assert!(matches!(
            before_model(&child, &root, &run),
            Decision::Finish(Disposition{reason,..}) if reason == "session_stopped"
        ));
        
        let independent = json!({"id":"c","parentSessionId":"p","status":"running",
            "sessionMetadata":{"mode":"chat","subagentLifecycle":"independent"}});
        assert!(matches!(
            before_model(&independent, &independent, &run),
            Decision::Continue
        ));
        let mut stopped = independent.clone();
        stopped["sessionMetadata"]["runtimeControl"] = json!({"state":"stopping"});
        assert!(matches!(
            before_model(&stopped, &stopped, &run),
            Decision::Finish(Disposition{reason,..}) if reason == "execution_stopping"
        ));
    }
    #[test]
    fn saved_plans_and_cancelled_forms_have_distinct_terminal_results() {
        assert_eq!(
            interaction_result("plan.propose", &json!({"action":"save"}))
                .unwrap()
                .reason,
            "plan_saved"
        );
        assert_eq!(
            interaction_result("human.ask", &json!({"action":"cancel"}))
                .unwrap()
                .status,
            "blocked"
        );
        assert!(interaction_result("human.ask", &json!({"action":"skip"})).is_none());
        assert!(interaction_result("plan.propose", &json!({"action":"execute"})).is_none());
    }
    #[test]
    fn mixed_control_batches_are_rejected_before_execution() {
        assert!(
            validate_tool_batch(&[
                json!({"type":"tool-call","toolName":"human.ask"}),
                json!({"type":"tool-call","toolName":"file.write"})
            ])
            .is_some()
        );
        assert!(
            validate_tool_batch(&[
                json!({"type":"tool-call","toolName":"closeout.report"}),
                json!({"type":"tool-call","toolName":"file.read"})
            ])
            .is_some()
        );
        assert!(
            validate_tool_batch(&[
                json!({"type":"tool-call","toolName":"file.read"}),
                json!({"type":"tool-call","toolName":"file.read"})
            ])
            .is_none()
        );
    }

    #[test]
    fn monitored_commands_must_settle_and_be_delivered_before_final_answer() {
        let session = running();
        for task in [
            json!({"state":"assessment_required"}),
            json!({"state":"background"}),
            json!({"state":"settled"}),
        ] {
            assert!(matches!(
                final_answer(
                    &session,
                    &session,
                    &json!({"metadata":{"commandTasks":[task]}}),
                    "Done"
                ),
                Decision::Correct(_)
            ));
        }
        assert!(matches!(
            final_answer(
                &session,
                &session,
                &json!({"metadata":{"commandTasks":[{"state":"settled","deliveredStep":3}]}}),
                "Done"
            ),
            Decision::Finish(_)
        ));
    }
}
