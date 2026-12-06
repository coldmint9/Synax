use crate::session::tools::DeliveryEffect;
use serde_json::Value;

const REVIEW: &str = "Before finishing, review this turn's acceptance with acceptance.review. Run every authorized check you can. Use pending for actionable work and blocked only with the attempted check and specific missing prerequisite.";
const REFRESH: &str = "The delivery changed after the last acceptance review. Update acceptance.review with current evidence before finishing.";
const VERIFY_CHANGE: &str = "The delivery changed and has no passing check. Verify the affected behavior before reporting completion. For a test or build, set verification:true on the bash call. For another kind of check or a concrete blocker, record the actual observation with acceptance.review.";

pub(super) fn is_tool(name: &str, id: &str) -> bool {
    name.bytes().eq(id.bytes())
        || name
            .bytes()
            .eq(id.bytes().map(|c| if c == b'.' { b'_' } else { c }))
}

pub(super) fn enabled(run: &Value) -> bool {
    run.pointer("/metadata/turnAcceptanceRequired")
        .and_then(Value::as_bool)
        == Some(true)
}

#[derive(Clone, Default)]
pub(super) struct Progress {
    changed: bool,
    checked: bool,
    reviewed: bool,
    review_current: bool,
}

impl Progress {
    pub(super) fn tool_result(&mut self, name: &str, is_error: bool, effect: DeliveryEffect) {
        if is_tool(name, "acceptance.review") && !is_error {
            self.reviewed = true;
            self.review_current = true;
        }
        match effect {
            DeliveryEffect::None => {}
            DeliveryEffect::Changed => {
                self.changed = true;
                self.checked = false;
                self.review_current = false;
            }
            DeliveryEffect::CheckPassed => self.checked = !is_error,
            DeliveryEffect::CheckFailed => {
                self.checked = false;
                self.review_current = false;
            }
        }
    }

    fn delivery_problem(&self, has_review: bool) -> Option<&'static str> {
        if has_review && !self.review_current && self.changed {
            return Some(REFRESH);
        }
        (self.changed && !has_review && !self.checked).then_some(VERIFY_CHANGE)
    }

    pub(super) fn tool_problem(
        &self,
        name: &str,
        input: &Value,
        _flow_executor: bool,
        command_problem: Option<&'static str>,
    ) -> Option<&'static str> {
        let goal_terminal = is_tool(name, "goal.update")
            && matches!(input["action"].as_str(), Some("done" | "blocked"));
        let terminal = is_tool(name, "closeout.report")
            || goal_terminal
            || (is_tool(name, "flow.post")
                && (input["completed"] == true || input.pointer("/commit/done").is_some()));
        if terminal {
            if let Some(problem) = command_problem {
                return Some(problem);
            }
            if let Some(problem) = self.delivery_problem(self.reviewed) {
                return Some(problem);
            }
        }
        None
    }

    pub(super) fn final_problem(&self, session: &Value, run: &Value) -> Option<String> {
        if !enabled(run) {
            return None;
        }
        let metadata = &session["sessionMetadata"];
        let flow_executor = is_flow_executor(session);
        let active_goal = metadata["mode"] == "goal"
            && metadata.pointer("/goal/status").and_then(Value::as_str) == Some("active");
        
        if flow_executor
            && metadata["mode"] == "super"
            && matches!(
                metadata
                    .pointer("/superGraph/phase")
                    .and_then(Value::as_str),
                Some("running" | "planning")
            )
        {
            return None;
        }
        let review = run
            .pointer("/metadata/turnAcceptance/items")
            .and_then(Value::as_array);
        if let Some(problem) = self.delivery_problem(review.is_some()) {
            return Some(problem.into());
        }
        if active_goal && review.is_none_or(Vec::is_empty) {
            return Some(REVIEW.into());
        }
        let items = review.map(Vec::as_slice).unwrap_or_default();
        let plan = &metadata["plan"];
        if plan["status"] == "approved"
            && (plan["approvedRunId"]
                .as_str()
                .is_some_and(|id| run["id"] == id)
                || plan["executionId"]
                    .as_str()
                    .is_some_and(|id| run["metadata"]["goalExecutionId"] == id))
            && let Some(problem) =
                missing_criteria(&plan["acceptanceCriteria"], items, "approved plan")
        {
            return Some(problem);
        }
        let mut pending: Vec<_> = items
            .iter()
            .filter(|item| item["status"] == "pending")
            .filter_map(|item| item["criterion"].as_str())
            .collect();
        if active_goal {
            if !metadata
                .pointer("/goal/doneWhen")
                .is_some_and(Value::is_string)
            {
                return Some("Define the goal and its acceptance criteria with goal.update before yielding a work round.".into());
            }
            if let Some(problem) =
                missing_criteria(&metadata["goal"]["acceptanceCriteria"], items, "goal")
            {
                return Some(problem);
            }
            if pending.is_empty() {
                return Some("Every goal criterion has been assessed. Call goal.update with done when all passed, or blocked when a reviewed blocker prevents completion.".into());
            }
            
            return None;
        }
        if !pending.is_empty() {
            pending.truncate(12);
            return Some(format!(
                "Acceptance still has actionable work: {pending:?}. Continue it in this turn and refresh acceptance.review. Report only concrete blockers that prevent further progress."
            ));
        }
        None
    }
}

fn missing_criteria(required: &Value, items: &[Value], source: &str) -> Option<String> {
    let missing: Vec<_> = required
        .as_array()?
        .iter()
        .filter_map(Value::as_str)
        .filter(|criterion| !items.iter().any(|item| item["criterion"] == *criterion))
        .collect();
    (!missing.is_empty()).then(|| format!(
        "Record the results of these required {source} checks in acceptance.review: {missing:?}."
    ))
}

pub(super) fn is_flow_executor(session: &Value) -> bool {
    session
        .pointer("/sessionMetadata/flow/role")
        .and_then(Value::as_str)
        == Some("executor")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn run(status: &str) -> Value {
        json!({"metadata":{
            "turnAcceptanceRequired": true,
            "turnAcceptance":{"items":[{"criterion":"Open the affected page","status":status}]}
        }})
    }

    #[test]
    fn chat_continues_with_pending_or_stale_acceptance_and_can_report_a_real_blocker() {
        let session = json!({"sessionMetadata":{"mode":"chat"}});
        let mut progress = Progress::default();
        let unreviewed = json!({"metadata":{"turnAcceptanceRequired":true}});
        assert!(progress.final_problem(&session, &unreviewed).is_none());
        progress.tool_result("file_edit", false, DeliveryEffect::Changed);
        assert!(progress.final_problem(&session, &unreviewed).is_some());
        progress.tool_result("acceptance_review", false, DeliveryEffect::None);
        assert!(
            progress
                .final_problem(&session, &run("pending"))
                .unwrap()
                .contains("Open the affected page")
        );
        assert!(progress.final_problem(&session, &run("passed")).is_none());
        progress.tool_result("file_edit", false, DeliveryEffect::Changed);
        assert_eq!(
            progress.final_problem(&session, &run("passed")).as_deref(),
            Some(REFRESH)
        );
        assert!(
            progress
                .tool_problem("closeout_report", &Value::Null, false, None)
                .is_some()
        );
        progress.tool_result("acceptance_review", true, DeliveryEffect::None);
        assert!(progress.final_problem(&session, &run("blocked")).is_some());
        progress.tool_result("acceptance_review", false, DeliveryEffect::None);
        assert!(progress.final_problem(&session, &run("blocked")).is_none());
    }

    #[test]
    fn flow_executor_ends_a_turn_without_a_structured_result() {
        
        
        let session = json!({"sessionMetadata":{"mode":"chat","flow":{"role":"executor"}}});
        let mut progress = Progress::default();
        progress.tool_result("acceptance_review", false, DeliveryEffect::None);
        assert!(progress.final_problem(&session, &run("passed")).is_none());
        progress.tool_result("file_write", false, DeliveryEffect::Changed);
        assert_eq!(
            progress.final_problem(&session, &run("passed")).as_deref(),
            Some(REFRESH)
        );
    }

    #[test]
    fn only_the_run_executing_an_approved_plan_owes_its_checks() {
        let session = json!({"sessionMetadata":{"mode":"chat","plan":{
            "status":"approved","approvedRunId":"plan-run","acceptanceCriteria":["Open the affected page"]
        }}});
        let mut execution = json!({"id":"plan-run","metadata":{"turnAcceptanceRequired":true}});
        let progress = Progress::default();
        assert!(
            progress
                .final_problem(&session, &execution)
                .unwrap()
                .contains("Open the affected page")
        );
        execution["id"] = json!("later-chat");
        assert!(progress.final_problem(&session, &execution).is_none());
        execution = run("passed");
        execution["id"] = json!("plan-run");
        assert!(progress.final_problem(&session, &execution).is_none());
    }

    #[test]
    fn active_goal_yields_only_after_reviewing_all_criteria_and_never_after_a_stale_review() {
        let mut session = json!({"sessionMetadata":{"mode":"goal","goal":{
            "status":"active", "doneWhen":"Observe the changed behavior",
            "acceptanceCriteria":["Open the affected page", "Exercise the changed control"]
        }}});
        let mut progress = Progress::default();
        assert!(
            progress
                .final_problem(&session, &run("pending"))
                .unwrap()
                .contains("Exercise the changed control")
        );
        session["sessionMetadata"]["goal"]["acceptanceCriteria"] =
            json!(["Open the affected page"]);
        assert!(progress.final_problem(&session, &run("pending")).is_none());
        assert!(
            progress
                .final_problem(&session, &run("passed"))
                .unwrap()
                .contains("goal.update")
        );
        progress.tool_result("file_write", false, DeliveryEffect::Changed);
        assert!(
            progress
                .tool_problem("goal_update", &json!({"action":"done"}), false, None)
                .is_some()
        );
        assert!(
            progress
                .tool_problem("goal_update", &json!({"action":"check"}), false, None)
                .is_none()
        );
        progress.tool_result("acceptance_review", false, DeliveryEffect::None);
        assert!(
            progress
                .tool_problem("goal_update", &json!({"action":"done"}), true, None)
                .is_none()
        );
        assert_eq!(
            progress.tool_problem(
                "goal_update",
                &json!({"action":"done"}),
                true,
                Some("Wait for the check")
            ),
            Some("Wait for the check"),
        );
        progress.tool_result("bash", false, DeliveryEffect::CheckFailed);
        assert_eq!(
            progress.tool_problem("goal_update", &json!({"action":"done"}), true, None),
            Some(REFRESH),
        );
    }
}
