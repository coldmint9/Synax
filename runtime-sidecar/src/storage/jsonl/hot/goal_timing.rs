

use serde_json::{Value, json};

use crate::runtime::actor::RuntimeError;
use crate::storage::jsonl::segment::PValue;
use crate::storage::jsonl::session::{SessionHandle, Tx};

pub(super) const KEY: &str = "goalTiming";

fn metadata(session: &PValue) -> Option<&PValue> {
    session.get("sessionMetadata")
}

pub(super) fn goal_status(session: &PValue) -> Option<&str> {
    let goal = metadata(session)?.get("goal")?;
    if !matches!(goal.get("version"), Some(PValue::Number(number)) if number.as_u64() == Some(2)) {
        return None;
    }
    goal.get("status")?.as_str()
}

fn executing_run<'a>(session: &'a PValue, status: &str) -> Option<&'a str> {
    if status != "active"
        || metadata(session)?.get("mode")?.as_str() != Some("goal")
        || session
            .get("parentSessionId")
            .and_then(PValue::as_str)
            .is_some()
        || session.get("status")?.as_str() != Some("running")
    {
        return None;
    }
    session
        .get("activeRunId")?
        .as_str()
        .filter(|id| !id.is_empty())
}

fn numeric_field(value: Option<&PValue>, key: &str) -> Option<u64> {
    match value?.get(key)? {
        PValue::Number(value) => value.as_u64(),
        _ => None,
    }
}

fn elapsed_at(timing: Option<&PValue>, at: u64) -> u64 {
    let elapsed = numeric_field(timing, "elapsedMs").unwrap_or(0);
    let interval =
        numeric_field(timing, "runningSinceMs").map_or(0, |start| at.saturating_sub(start));
    elapsed.saturating_add(interval)
}

pub(super) fn timestamp_ms(value: &str) -> Option<u64> {
    chrono::DateTime::parse_from_rfc3339(value)
        .ok()
        .and_then(|value| value.timestamp_millis().try_into().ok())
}

pub(super) fn updated_at_ms(session: &PValue) -> Option<u64> {
    timestamp_ms(session.get("updatedAt")?.as_str()?)
}



pub(super) fn reconcile(
    before: &PValue,
    after: &mut PValue,
    transition_ms: impl FnOnce(&PValue) -> u64,
) -> Option<Value> {
    let previous = metadata(before)
        .and_then(|metadata| metadata.get(KEY))
        .filter(|value| value.is_object());
    let next = if let Some(status) = goal_status(after) {
        let run_id = executing_run(after, status);
        let old_run_id = previous
            .and_then(|timing| timing.get("runId"))
            .and_then(PValue::as_str);
        let new_goal = status == "active" && matches!(goal_status(before), None | Some("done"));
        if run_id == old_run_id && (!new_goal || previous.is_none()) {
            return None;
        }

        let at = transition_ms(after);
        let elapsed_ms = if new_goal {
            0
        } else {
            elapsed_at(previous, at)
        };
        json!({"elapsedMs": elapsed_ms, "runningSinceMs": run_id.map(|_| at), "runId": run_id})
    } else if previous.is_some() {
        Value::Null
    } else {
        return None;
    };

    after
        .get_mut("sessionMetadata")?
        .set(KEY, PValue::from_json(&next));
    Some(next)
}

impl SessionHandle {
    
    
    pub(crate) fn checkpoint_goal_timing(&self, stopped_at_ms: u64) -> Result<(), RuntimeError> {
        let mut actor = self.actor.lock();
        let Some(current) = &actor.projection else {
            return Ok(());
        };
        let timing = metadata(&current.session).and_then(|metadata| metadata.get(KEY));
        if numeric_field(timing, "runningSinceMs").is_none() {
            return Ok(());
        }

        let elapsed_ms = elapsed_at(timing, stopped_at_ms);
        let mut projection = current.clone();
        if let Some(metadata) = projection.session.get_mut("sessionMetadata") {
            metadata.set(
                KEY,
                PValue::from_json(&json!({
                    "elapsedMs": elapsed_ms, "runningSinceMs": null, "runId": null,
                })),
            );
        }
        let tx = Tx {
            cursor: actor.state.cursor,
            revision: actor.state.revision + 1,
            epoch: actor.state.epoch,
            header: Some(projection.session.clone()),
            projection,
            ..Default::default()
        };
        actor.write(self, tx)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pausing_a_goal_closes_its_interval_and_resuming_keeps_the_total() {
        let mut session = PValue::from_json(&json!({
            "status": "running", "activeRunId": "round",
            "sessionMetadata": {"mode": "goal", "goal": {"version": 2, "status": "active"}},
        }));
        let transition =
            |before: &PValue, after: &mut PValue, at| reconcile(before, after, |_| at).unwrap();
        let before = session.clone();
        assert_eq!(
            transition(&before, &mut session, 1_000)["runningSinceMs"],
            1_000
        );

        let before = session.clone();
        set_goal_status(&mut session, "paused");
        let paused = transition(&before, &mut session, 61_000);
        assert_eq!(
            paused,
            json!({"elapsedMs": 60_000, "runningSinceMs": null, "runId": null})
        );

        let before = session.clone();
        set_goal_status(&mut session, "active");
        let resumed = transition(&before, &mut session, 181_000);
        assert_eq!(
            resumed,
            json!({"elapsedMs": 60_000, "runningSinceMs": 181_000, "runId": "round"})
        );

        let before = session.clone();
        set_goal_status(&mut session, "done");
        assert_eq!(
            transition(&before, &mut session, 211_000)["elapsedMs"],
            90_000
        );

        let before = session.clone();
        set_goal_status(&mut session, "active");
        assert_eq!(transition(&before, &mut session, 400_000)["elapsedMs"], 0);
    }

    fn set_goal_status(session: &mut PValue, status: &str) {
        session
            .get_mut("sessionMetadata")
            .unwrap()
            .get_mut("goal")
            .unwrap()
            .set("status", PValue::String(status.into()));
    }
}
