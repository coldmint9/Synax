





use crate::storage::jsonl::JsonlError;

#[derive(Debug, thiserror::Error)]
pub enum FlowError {
    #[error("channel {0} not found")]
    NotFound(String),
    #[error("idempotency key {key} was already used with different content")]
    IdempotencyConflict { key: String },
    #[error("meta {key} is at version {actual}, expected {expected}")]
    VersionConflict {
        key: String,
        actual: u64,
        expected: u64,
    },
    #[error("{0}")]
    Validation(String),
    
    
    #[error("flow {operation} reply needs {bytes} bytes, over the {budget}-byte control frame budget")]
    PayloadTooLarge {
        operation: String,
        bytes: usize,
        budget: usize,
    },
    #[error("flow ledger unavailable: {0}")]
    Unavailable(String),
}

impl FlowError {
    
    pub fn code(&self) -> &'static str {
        match self {
            FlowError::NotFound(_) => "NOT_FOUND",
            FlowError::IdempotencyConflict { .. } => "IDEMPOTENCY_CONFLICT",
            FlowError::VersionConflict { .. } => "VERSION_CONFLICT",
            FlowError::Validation(_) => "VALIDATION",
            FlowError::PayloadTooLarge { .. } => "PAYLOAD_TOO_LARGE",
            FlowError::Unavailable(_) => "UNAVAILABLE",
        }
    }
}

impl From<JsonlError> for FlowError {
    fn from(error: JsonlError) -> Self {
        FlowError::Unavailable(error.to_string())
    }
}

impl From<std::io::Error> for FlowError {
    fn from(error: std::io::Error) -> Self {
        FlowError::Unavailable(error.to_string())
    }
}

impl From<serde_json::Error> for FlowError {
    fn from(error: serde_json::Error) -> Self {
        FlowError::Validation(error.to_string())
    }
}
