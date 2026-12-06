
















use serde_json::Value;
use sha2::{Digest, Sha256};


pub const MAX_REQUEST_ID_BYTES: usize = 256;

pub const MAX_OPERATION_BYTES: usize = 64;


#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CommandReceipt {
    pub key: String,
    
    pub identity: String,
    pub result: Vec<u8>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CommandError {
    
    Conflict,
    
    Invalid(String),
}

impl std::fmt::Display for CommandError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Conflict => formatter.write_str("history request was reused with different input"),
            Self::Invalid(message) => write!(formatter, "history command is invalid: {message}"),
        }
    }
}

impl std::error::Error for CommandError {}



pub fn receipt_key(session_id: &str, request_id: &str) -> String {
    format!("{session_id}\0{request_id}")
}






pub fn receipt_identity(
    session_id: &str,
    operation: &str,
    value: &Value,
) -> Result<String, CommandError> {
    let tuple = ("history.v1", session_id, operation, value);
    let bytes = serde_json::to_vec(&tuple)
        .map_err(|error| CommandError::Invalid(format!("serialization: {error}")))?;
    Ok(sha256_hex(&bytes))
}



pub fn replay<'a>(
    receipt: &'a CommandReceipt,
    identity: &str,
) -> Result<&'a [u8], CommandError> {
    if receipt.identity == identity {
        Ok(&receipt.result)
    } else {
        Err(CommandError::Conflict)
    }
}





pub fn readonly_operation(operation: &str) -> bool {
    matches!(
        operation,
        "metadata_get"
            | "context_current"
            | "context_messages"
            | "context_prompt"
            | "context_measure"
            | "context_read"
            | "context_permissions"
            | "history_updates"
            | "execution_entities"
            | "execution_refs"
            | "metadata_page"
            | "head_read"
            | "history_sync"
            | "message_content"
            | "object_value_chunk"
            | "get_object"
            | "get_blob_chunk"
            | "get_blob_manifest"
            | "asset_get"
            | "asset_page"
            | "asset_has_binding"
            | "asset_list_bindings"
            | "list_checkpoints"
            | "lookup_checkpoints"
            | "fork_status"
            | "page"
            | "list_runs"
            | "list_messages"
            | "list_steps"
            | "list_parts"
            | "list_tool_calls"
            | "list_events"
            | "list_artifacts"
            | "list_plans"
            | "list_work"
            | "list_contexts"
            | "list_aux_usage"
            | "list_terminals"
            | "list_thinking"
            | "list_compactions"
            | "list_permissions"
            | "list_interactions"
            | "list_file_changes"
            | "file_cursor"
            | "file_pending"
            | "file_preview"
            | "verify"
            | "reconcile_stream"
            | "ack_history_outbox"
    )
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut hex = String::with_capacity(64);
    for byte in digest {
        hex.push(char::from_digit((byte >> 4) as u32, 16).expect("nibble"));
        hex.push(char::from_digit((byte & 0xf) as u32, 16).expect("nibble"));
    }
    hex
}

#[cfg(test)]
mod tests {
    use super::*;

    fn value(payload: Value) -> Value {
        payload
    }

    #[test]
    fn a_receipt_key_is_scoped_to_its_session() {
        assert_eq!(receipt_key("s1", "r1"), "s1\0r1");
        assert_ne!(receipt_key("s1", "r1"), receipt_key("s2", "r1"));
    }

    #[test]
    fn the_identity_covers_the_session_the_operation_and_the_payload() {
        let payload = value(serde_json::json!({ "id": "m1" }));
        let base = receipt_identity("s1", "append_entities", &payload).unwrap();
        assert_eq!(base.len(), 64);
        assert_eq!(
            base,
            receipt_identity("s1", "append_entities", &payload).unwrap(),
            "the same request fingerprints the same way"
        );
        assert_ne!(
            base,
            receipt_identity("s2", "append_entities", &payload).unwrap()
        );
        assert_ne!(
            base,
            receipt_identity("s1", "truncate_message", &payload).unwrap()
        );
        assert_ne!(
            base,
            receipt_identity("s1", "append_entities", &value(serde_json::json!({ "id": "m2" })))
                .unwrap()
        );
    }

    #[test]
    fn a_receipt_replays_only_the_request_it_was_committed_with() {
        let payload = value(serde_json::json!({ "id": "m1" }));
        let identity = receipt_identity("s1", "append_entities", &payload).unwrap();
        let receipt = CommandReceipt {
            key: receipt_key("s1", "r1"),
            identity: identity.clone(),
            result: b"{\"revision\":7}".to_vec(),
        };
        assert_eq!(replay(&receipt, &identity).unwrap(), receipt.result.as_slice());
        let other = receipt_identity("s1", "append_entities", &value(serde_json::json!({ "id": "m2" })))
            .unwrap();
        assert_eq!(replay(&receipt, &other), Err(CommandError::Conflict));
    }

    #[test]
    fn reads_are_exactly_the_operations_that_commit_no_receipt() {
        for operation in ["head_read", "history_sync", "list_messages", "asset_page", "verify"] {
            assert!(readonly_operation(operation), "{operation} must not replay");
        }
        for operation in ["append_entities", "truncate_message", "fork", "pin", "gc"] {
            assert!(!readonly_operation(operation), "{operation} must commit a receipt");
        }
    }
}
