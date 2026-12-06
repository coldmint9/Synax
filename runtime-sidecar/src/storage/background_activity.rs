

use std::{collections::BTreeMap, ops::Bound, sync::LazyLock};

use regex::Regex;
use serde::Serialize;
use serde_json::Value;

pub(super) struct BackgroundActivityIndex {
    sessions: BTreeMap<String, BackgroundActivity>,
    incarnation: uuid::Uuid,
    revision: u64,
}

impl Default for BackgroundActivityIndex {
    fn default() -> Self {
        Self {
            sessions: BTreeMap::new(),
            incarnation: uuid::Uuid::new_v4(),
            revision: 0,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum SessionActivityView {
    Sidebar,
    Maintenance,
}

#[derive(Default)]
pub(super) struct BackgroundActivity {
    task_watch: bool,
    super_run: bool,
    approval: bool,
    waiting_input: Option<Option<String>>,
}

impl BackgroundActivityIndex {
    pub(super) fn update(&mut self, id: &str, activity: BackgroundActivity) {
        self.revision += 1;
        if !activity.task_watch && !activity.super_run && !activity.approval
            && activity.waiting_input.is_none()
        {
            self.sessions.remove(id);
        } else if let Some(current) = self.sessions.get_mut(id) {
            *current = activity;
        } else {
            self.sessions.insert(id.to_owned(), activity);
        }
    }

    pub(super) fn remove(&mut self, id: &str) {
        self.revision += 1;
        self.sessions.remove(id);
    }

    pub(super) fn to_json(
        &self,
        after: Option<&str>,
        max_bytes: usize,
        view: SessionActivityView,
        removed: impl Fn(&str) -> bool,
    ) -> Vec<u8> {
        #[derive(Default, Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Snapshot<'a> {
            session_ids: Vec<&'a str>,
            super_session_ids: Vec<&'a str>,
            #[serde(skip_serializing_if = "Option::is_none")]
            next: Option<&'a str>,
        }
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct WaitingInput<'a> {
            id: &'a str,
            active_run_id: Option<&'a str>,
        }
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Maintenance<'a> {
            revision: String,
            pending_approvals: Vec<&'a str>,
            waiting_input: Vec<WaitingInput<'a>>,
            #[serde(skip_serializing_if = "Option::is_none")]
            next: Option<&'a str>,
        }
        let mut snapshot = Snapshot::default();
        let mut approvals = Vec::new();
        let mut interactions = Vec::new();
        let start = after.map_or(Bound::Unbounded, Bound::Excluded);
        let mut bytes = 128;
        let mut last = None;
        for (id, activity) in self.sessions.range::<str, _>((start, Bound::Unbounded)) {
            let count = match view {
                SessionActivityView::Sidebar => usize::from(activity.task_watch) + usize::from(activity.super_run),
                SessionActivityView::Maintenance => usize::from(activity.approval) + usize::from(activity.waiting_input.is_some()),
            };
            if count == 0 || removed(id) {
                continue;
            }
            
            let mut cost = (id.len() * 6 + 3) * (count + 1);
            if view == SessionActivityView::Maintenance
                && let Some(run_id) = &activity.waiting_input
            {
                cost += 48 + run_id.as_ref().map_or(0, |id| id.len() * 6);
            }
            if last.is_some() && bytes + cost > max_bytes {
                snapshot.next = last;
                break;
            }
            match view {
                SessionActivityView::Sidebar => {
                    if activity.task_watch {
                        snapshot.session_ids.push(id);
                    }
                    if activity.super_run {
                        snapshot.super_session_ids.push(id);
                    }
                }
                SessionActivityView::Maintenance => {
                    if activity.approval {
                        approvals.push(id.as_str());
                    }
                    if let Some(run_id) = &activity.waiting_input {
                        interactions.push(WaitingInput { id, active_run_id: run_id.as_deref() });
                    }
                }
            }
            bytes += cost;
            last = Some(id.as_str());
        }
        match view {
            SessionActivityView::Sidebar => serde_json::to_vec(&snapshot),
            SessionActivityView::Maintenance => serde_json::to_vec(&Maintenance {
                revision: format!("{}:{}", self.incarnation, self.revision),
                pending_approvals: approvals,
                waiting_input: interactions,
                next: snapshot.next,
            }),
        }
        .expect("session activity JSON")
    }
}

impl BackgroundActivity {
    pub(super) fn from_row(id: &str, row: &Value) -> Self {
        let metadata = &row["sessionMetadata"];
        if id.is_empty() || id.contains(':') || truthy(&row["pending"])
            || truthy(&row["unavailable"])
        {
            return Self::default();
        }
        
        
        let approval = row["pendingPermissionCount"].as_f64() != Some(0.0);
        let waiting_input = (row["status"].as_str() == Some("waiting_input"))
            .then(|| row["activeRunId"].as_str().map(str::to_owned));
        if truthy(&row["activeRunId"])
            || truthy(&metadata["runtimeControl"])
            || truthy(&metadata["archivedAt"])
            || truthy(&metadata["deletedAt"])
            || !projects_completed(row)
        {
            return Self { approval, waiting_input, ..Self::default() };
        }

        
        
        let super_run = match metadata["superWorkspace"]["runs"].as_array() {
            Some(runs) => runs.iter().any(super_run_active),
            None => super_run_active(&metadata["superGraph"]),
        };
        let watch = &metadata["backgroundTaskWatch"];
        let task_watch = watch["sessionId"].as_str() == Some(id)
            && valid_armed_watch(watch)
            && !truthy(&row["parentSessionId"])
            && !truthy(&metadata["manualStop"])
            && !["blockedReason", "resultSummary"]
                .iter()
                .filter_map(|key| row[*key].as_str())
                .any(|reason| USER_STOP_REASON.is_match(reason));
        Self {
            task_watch,
            super_run,
            approval,
            waiting_input,
        }
    }
}




fn projects_completed(row: &Value) -> bool {
    match row["status"].as_str() {
        Some(
            "stopping" | "queued" | "running" | "waiting_permission" | "waiting_input" | "paused"
            | "failed",
        ) => false,
        Some("cancelled" | "interrupted") => {
            matches!(row["profileId"].as_str(), Some("synax" | "goal"))
        }
        _ => true,
    }
}

fn valid_armed_watch(watch: &Value) -> bool {
    ["runId", "processId", "nextStep"]
        .iter()
        .all(|key| watch[*key].is_string())
        && ["workId", "executionId"].iter().all(|key| {
            watch
                .get(*key)
                .is_some_and(|value| value.is_null() || value.is_string())
        })
        && watch
            .get("planRevision")
            .is_some_and(|value| value.is_null() || value.is_number())
        && ["cancelled", "paused"]
            .iter()
            .all(|key| matches!(watch.get(*key), None | Some(Value::Bool(false))))
}

fn super_run_active(run: &Value) -> bool {
    matches!(run["phase"].as_str(), Some("planning" | "running"))
        || run["nodes"].as_array().is_some_and(|nodes| {
            nodes.iter().any(|node| {
                node.is_object()
                    && !matches!(
                        node["status"].as_str(),
                        Some("completed" | "failed" | "cancelled" | "archived")
                    )
            })
        })
}



static USER_STOP_REASON: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new("(?i:user requested session stop|deleted by user|archived by user)")
        .expect("user stop reason regex")
});

fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(value) => *value,
        Value::String(value) => !value.is_empty(),
        Value::Number(value) => value.as_f64() != Some(0.0),
        Value::Array(_) | Value::Object(_) => true,
    }
}
