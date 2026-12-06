












use std::collections::HashMap;
use std::collections::HashSet;
use std::collections::VecDeque;

use crate::session::tools::ToolError;
use crate::session::tools::ToolOutput;


#[derive(Debug, Clone)]
pub(crate) enum TerminalOutcome {
    Output(ToolOutput),
    Error(ToolError),
}

impl TerminalOutcome {
    pub(crate) fn into_result(self) -> Result<ToolOutput, ToolError> {
        match self {
            Self::Output(output) => Ok(output),
            Self::Error(error) => Err(error),
        }
    }
}


#[derive(Debug)]
pub(crate) enum Begin {
    
    Fresh,
    
    InFlight,
    
    Completed(TerminalOutcome),
}

struct CachedOutcome {
    outcome: TerminalOutcome,
    bytes: usize,
}


pub(crate) struct Dedupe {
    in_flight: HashSet<String>,
    completed: HashMap<String, CachedOutcome>,
    
    
    order: VecDeque<String>,
    completed_bytes: usize,
    max_calls: usize,
    max_bytes: usize,
}

impl Dedupe {
    pub(crate) fn new(max_calls: usize, max_bytes: usize) -> Self {
        Self {
            in_flight: HashSet::new(),
            completed: HashMap::new(),
            order: VecDeque::new(),
            completed_bytes: 0,
            max_calls,
            max_bytes,
        }
    }

    
    
    pub(crate) fn begin(&mut self, call_id: &str) -> Begin {
        if let Some(cached) = self.completed.get(call_id) {
            return Begin::Completed(cached.outcome.clone());
        }
        if !self.in_flight.insert(call_id.to_owned()) {
            return Begin::InFlight;
        }
        Begin::Fresh
    }

    
    pub(crate) fn finish(&mut self, call_id: &str) {
        self.in_flight.remove(call_id);
    }

    
    
    
    pub(crate) fn record(&mut self, call_id: &str, outcome: TerminalOutcome) {
        if self.max_calls == 0 || self.max_bytes == 0 {
            return;
        }
        let bytes = outcome_size(&outcome);
        if bytes > self.max_bytes {
            
            return;
        }
        if let Some(previous) = self.completed.remove(call_id) {
            self.completed_bytes = self.completed_bytes.saturating_sub(previous.bytes);
        }
        self.completed_bytes += bytes;
        self.completed
            .insert(call_id.to_owned(), CachedOutcome { outcome, bytes });
        self.order.push_back(call_id.to_owned());
        self.evict();
    }

    fn evict(&mut self) {
        while self.completed.len() > self.max_calls || self.completed_bytes > self.max_bytes {
            let Some(oldest) = self.order.pop_front() else {
                break;
            };
            if let Some(removed) = self.completed.remove(&oldest) {
                self.completed_bytes = self.completed_bytes.saturating_sub(removed.bytes);
                if self.completed.len() <= self.max_calls && self.completed_bytes <= self.max_bytes
                {
                    break;
                }
            }
        }
    }
}



fn outcome_size(outcome: &TerminalOutcome) -> usize {
    match outcome {
        TerminalOutcome::Output(output) => output.result.to_string().len() + 64,
        TerminalOutcome::Error(error) => error.code.len() + error.message.len() + 64,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;
    use serde_json::json;

    fn output(value: Value) -> TerminalOutcome {
        TerminalOutcome::Output(ToolOutput::new(value, false))
    }

    #[test]
    fn a_fresh_call_is_dispatched_once_and_then_replayed() {
        let mut dedupe = Dedupe::new(8, 8 * 1024);
        assert!(matches!(dedupe.begin("c1"), Begin::Fresh));
        assert!(matches!(dedupe.begin("c1"), Begin::InFlight));
        dedupe.finish("c1");
        
        assert!(matches!(dedupe.begin("c1"), Begin::Fresh));
        dedupe.finish("c1");
        dedupe.record("c1", output(json!({"ok": true})));
        match dedupe.begin("c1") {
            Begin::Completed(TerminalOutcome::Output(result)) => {
                assert_eq!(result.result, json!({"ok": true}));
            }
            other => panic!("expected a replay, got {other:?}"),
        }
    }

    #[test]
    fn completed_entries_are_evicted_oldest_first() {
        let mut dedupe = Dedupe::new(2, 8 * 1024);
        for call in ["c1", "c2", "c3"] {
            assert!(matches!(dedupe.begin(call), Begin::Fresh));
            dedupe.finish(call);
            dedupe.record(call, output(json!({"call": call})));
        }
        assert!(matches!(dedupe.begin("c1"), Begin::Fresh));
        match dedupe.begin("c3") {
            Begin::Completed(_) => {}
            other => panic!("expected c3 to survive, got {other:?}"),
        }
    }

    #[test]
    fn one_outcome_larger_than_the_budget_is_not_cached() {
        let mut dedupe = Dedupe::new(8, 256);
        let big = "x".repeat(512);
        dedupe.begin("big");
        dedupe.finish("big");
        dedupe.record("big", output(json!({ "payload": big })));
        assert!(matches!(dedupe.begin("big"), Begin::Fresh));
    }
}
