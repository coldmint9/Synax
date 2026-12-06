






use futures_util::future::BoxFuture;
use serde_json::Value;
use std::fmt;






#[derive(Debug, Clone, Copy)]
pub(crate) enum RunRecord<'a> {
    
    Event { event: &'a Value },
    
    RuntimeReminder { content: &'a str },
    
    ToolResult {
        tool_call_id: &'a str,
        is_error: bool,
        result: &'a Value,
    },
    
    
    
    Abandoned { error: &'a str },
}







#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum RecordError {
    
    
    Backpressure,
    
    
    WriterStopped,
    
    
    Persist(String),
}

impl fmt::Display for RecordError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Backpressure => formatter.write_str("run recorder queue is full"),
            Self::WriterStopped => formatter.write_str("run recorder writer has stopped"),
            Self::Persist(error) => write!(formatter, "run recorder could not persist: {error}"),
        }
    }
}

impl std::error::Error for RecordError {}







pub(crate) trait RunRecorder: Send + Sync {
    fn record(&self, record: RunRecord<'_>) -> Result<(), RecordError>;

    
    
    
    
    
    fn flush(&self) -> BoxFuture<'_, Result<(), RecordError>>;

    
    
    fn close(&self) -> BoxFuture<'_, Result<(), RecordError>>;

    
    
    
    
    
    
    
    
    
    fn close_with(&self, _status: &str, _reason: &str) -> BoxFuture<'_, Result<(), RecordError>> {
        self.close()
    }
}



#[derive(Debug, Default, Clone, Copy)]
pub(crate) struct NullRecorder;

impl RunRecorder for NullRecorder {
    fn record(&self, _record: RunRecord<'_>) -> Result<(), RecordError> {
        Ok(())
    }

    fn flush(&self) -> BoxFuture<'_, Result<(), RecordError>> {
        Box::pin(async { Ok(()) })
    }

    fn close(&self) -> BoxFuture<'_, Result<(), RecordError>> {
        Box::pin(async { Ok(()) })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::Mutex;

    
    
    #[derive(Default)]
    struct CountingRecorder {
        seen: Mutex<Vec<String>>,
    }

    impl RunRecorder for CountingRecorder {
        fn record(&self, record: RunRecord<'_>) -> Result<(), RecordError> {
            let label = match record {
                RunRecord::Event { event } => {
                    format!("event:{}", event["type"].as_str().unwrap_or_default())
                }
                RunRecord::RuntimeReminder { .. } => "runtime-reminder".to_owned(),
                RunRecord::ToolResult { tool_call_id, .. } => format!("tool:{tool_call_id}"),
                RunRecord::Abandoned { error } => format!("abandoned:{error}"),
            };
            self.seen.lock().unwrap().push(label);
            Ok(())
        }

        fn flush(&self) -> BoxFuture<'_, Result<(), RecordError>> {
            Box::pin(async { Ok(()) })
        }

        fn close(&self) -> BoxFuture<'_, Result<(), RecordError>> {
            Box::pin(async { Ok(()) })
        }
    }

    #[test]
    fn recorder_receives_events_and_tool_results_in_order() {
        let counting = std::sync::Arc::new(CountingRecorder::default());
        let recorder: std::sync::Arc<dyn RunRecorder> = counting.clone();
        let event = json!({"type": "loop-started"});
        let result = json!({"input": "x"});
        recorder
            .record(RunRecord::Event { event: &event })
            .expect("event");
        recorder
            .record(RunRecord::ToolResult {
                tool_call_id: "call_1",
                is_error: false,
                result: &result,
            })
            .expect("tool result");

        assert_eq!(
            counting.seen.lock().unwrap().as_slice(),
            ["event:loop-started", "tool:call_1"]
        );
    }

    #[test]
    fn null_recorder_accepts_every_record() {
        let case = json!({"type": "done", "sequence": 2});
        NullRecorder
            .record(RunRecord::Event { event: &case })
            .expect("event");
        NullRecorder
            .record(RunRecord::ToolResult {
                tool_call_id: "call_1",
                is_error: true,
                result: &case,
            })
            .expect("tool result");
        NullRecorder
            .record(RunRecord::Abandoned {
                error: "step context rejected",
            })
            .expect("abandoned");
    }
}
