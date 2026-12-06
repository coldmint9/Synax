use std::ops::Bound::{self, Excluded, Included};

use serde_json::Value;

use super::json::{array, convert_value, number, object, text};
use super::{ENTITY_PAGE_BYTES, EntityCursor, PAGE_LIMIT, map_end};
use crate::runtime::actor::RuntimeError;

#[derive(Debug, thiserror::Error)]
pub enum HistoryError {
    #[error("session has been permanently deleted")]
    SessionDeleted,
    #[error("READ_ONLY_HISTORY: history is sealed by a context checkpoint")]
    ReadOnlyHistory,
    #[error("Conversation changed. Refresh history.")]
    StaleCursor,
    #[error("file operation: {0}")]
    FileIo(String),
    #[error("file operation conflicts: {0}")]
    FileBusy(String),
    #[error("history object not found: {0}")]
    ObjectMissing(String),
    #[error("history request was reused with different input")]
    RequestConflict,
    #[error("history revision conflict: expected {expected}, actual {actual}")]
    RevisionConflict { expected: u64, actual: u64 },
    #[error("history command is invalid: {0}")]
    InvalidCommand(String),
    
    
    
    
    #[error("work_delta requires a fresh work anchor")]
    WorkAnchorRequired,
    
    
    
    
    #[error("session unavailable ({kind}): {detail}")]
    SessionUnavailable { kind: String, detail: String },
}

impl HistoryError {
    
    pub fn wire(&self) -> (&'static str, String) {
        match self {
            HistoryError::SessionDeleted => ("NOT_FOUND", self.to_string()),
            HistoryError::ReadOnlyHistory => ("READ_ONLY_HISTORY", self.to_string()),
            HistoryError::StaleCursor => (
                "HISTORY_STALE",
                "Conversation changed. Refresh history.".to_owned(),
            ),
            HistoryError::FileBusy(message) => ("FILE_BUSY", message.clone()),
            HistoryError::ObjectMissing(message) => ("OBJECT_MISSING", message.clone()),
            HistoryError::RequestConflict => (
                "REQUEST_CONFLICT",
                "history request was reused with different input".to_owned(),
            ),
            HistoryError::RevisionConflict { expected, actual } => (
                "REVISION_CONFLICT",
                format!("history revision conflict: expected {expected}, actual {actual}"),
            ),
            HistoryError::InvalidCommand(_) => ("INVALID_COMMAND", self.to_string()),
            HistoryError::WorkAnchorRequired => (
                "WORK_ANCHOR_REQUIRED",
                "work_delta requires a fresh work anchor".to_owned(),
            ),
            HistoryError::FileIo(_) => ("FILE_IO_ERROR", self.to_string()),
            HistoryError::SessionUnavailable { .. } => ("session_unavailable", self.to_string()),
        }
    }
}

impl From<std::io::Error> for HistoryError {
    fn from(error: std::io::Error) -> Self {
        HistoryError::FileIo(error.to_string())
    }
}

impl From<HistoryError> for RuntimeError {
    fn from(error: HistoryError) -> Self {
        match error {
            HistoryError::SessionDeleted => RuntimeError::SessionDeleted,
            HistoryError::RevisionConflict { expected, actual } => {
                RuntimeError::RevisionConflict { expected, actual }
            }
            HistoryError::RequestConflict => RuntimeError::RequestConflict,
            HistoryError::WorkAnchorRequired => {
                RuntimeError::InvalidCommand("work_delta requires a fresh work anchor".into())
            }
            HistoryError::SessionUnavailable { kind, detail } => {
                RuntimeError::SessionUnavailable { kind, detail }
            }
            other => RuntimeError::StorageUnavailable(other.to_string()),
        }
    }
}


pub(super) fn list_entity_page<'a, T: 'a, I>(
    session_id: &str,
    kind: &str,
    revision: u64,
    query: &Value,
    range: impl FnOnce((Bound<String>, Bound<String>)) -> I,
    project: impl Fn(&T, usize) -> Value,
) -> Result<Vec<u8>, HistoryError>
where
    I: DoubleEndedIterator<Item = (&'a String, &'a T)>,
{
    let reverse = query["reverse"].as_bool().unwrap_or(matches!(kind, "run" | "plan"));
    let limit = query["limit"].as_u64().unwrap_or(128).clamp(1, PAGE_LIMIT as u64) as usize;
    let max_bytes = query["maxBytes"].as_u64().unwrap_or(512 * 1024).clamp(8192, ENTITY_PAGE_BYTES as u64) as usize;
    let cursor: Option<EntityCursor> = query
        .get("cursor")
        .filter(|cursor| !cursor.is_null())
        .map(|cursor| {
            serde_json::from_value(cursor.clone())
                .map_err(|error| HistoryError::InvalidCommand(format!("serialization: {error}")))
        })
        .transpose()?;
    let prefix = format!("{kind}\0");
    if let Some(cursor) = &cursor {
        if cursor.session_id != session_id
            || cursor.kind != kind
            || cursor.reverse != reverse
            || !cursor.after.starts_with(&prefix)
        {
            return Err(HistoryError::InvalidCommand(
                "history entity cursor scope mismatch".into(),
            ));
        }
        if cursor.revision != revision {
            return Err(HistoryError::RevisionConflict {
                expected: cursor.revision,
                actual: revision,
            });
        }
    }
    let after = cursor.map(|cursor| cursor.after);
    let bounds = if reverse {
        let upper = after.unwrap_or_else(|| format!("{kind}\0~"));
        (Included(prefix), Excluded(upper))
    } else {
        let upper = Excluded(map_end(&prefix));
        (after.map_or(Included(prefix), Excluded), upper)
    };
    let matching = range(bounds);
    let (items, next) = if reverse {
        collect_entity_page(matching.rev(), limit, max_bytes, project)?
    } else {
        collect_entity_page(matching, limit, max_bytes, project)?
    };
    let cursor = match next {
        Some(after) => convert_value(&EntityCursor {
            session_id: session_id.to_owned(),
            kind: kind.to_owned(),
            revision,
            reverse,
            after,
        })?,
        None => Value::Null,
    };
    serde_json::to_vec(&object(&[
        ("items", array(items)),
        ("cursor", cursor),
        ("revision", number(revision)),
    ]))
    .map_err(|error| HistoryError::InvalidCommand(format!("serialization: {error}")))
}

fn collect_entity_page<'a, T: 'a>(
    matching: impl Iterator<Item = (&'a String, &'a T)>,
    limit: usize,
    max_bytes: usize,
    project: impl Fn(&T, usize) -> Value,
) -> Result<(Vec<Value>, Option<String>), HistoryError> {
    let mut items = Vec::new();
    let mut used = 4096;
    let mut last = None;
    for (key, entity) in matching {
        if items.len() == limit {
            return Ok((items, last));
        }
        let item = project(entity, max_bytes.saturating_sub(4096));
        let size = serde_json::to_vec(&item).map(|bytes| bytes.len()).unwrap_or(0) + 1;
        if used + size > max_bytes {
            if items.is_empty() {
                return Err(HistoryError::InvalidCommand("entity exceeds history page byte budget".into()));
            }
            return Ok((items, last));
        }
        used += size;
        last = Some(key.clone());
        items.push(item);
    }
    Ok((items, None))
}

pub(super) fn history_wire_value(value: &Value, object_id: &str, limit: usize) -> Value {
    let size = serde_json::to_vec(value).map(|bytes| bytes.len()).unwrap_or(0);
    if size <= limit {
        value.clone()
    } else {
        object(&[
            ("$historyObject", text(object_id)),
            ("bytes", number(size as u64)),
            ("id", value["id"].clone()),
        ])
    }
}

pub(super) fn serialized<T: serde::Serialize>(value: &T) -> Result<Vec<u8>, HistoryError> {
    serde_json::to_vec(value)
        .map_err(|error| HistoryError::InvalidCommand(format!("serialization: {error}")))
}

pub(super) fn encode_object_value(value: &Value) -> Result<String, HistoryError> {
    let encoded = serde_json::to_string(value)
        .map_err(|error| HistoryError::InvalidCommand(format!("serialization: {error}")))?;
    if encoded.len() > super::MAX_OBJECT_BYTES {
        return Err(HistoryError::InvalidCommand(
            "object value exceeds transfer budget".into(),
        ));
    }
    Ok(encoded)
}

fn text_chunk(text: &str, value: &Value, limit: usize, error: &str) -> Result<Value, HistoryError> {
    let offset = value["offset"].as_u64().unwrap_or(0) as usize;
    if offset > text.len() || !text.is_char_boundary(offset) {
        return Err(HistoryError::InvalidCommand(error.into()));
    }
    let mut end = offset.saturating_add(limit).min(text.len());
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    Ok(serde_json::json!({
        "text": &text[offset..end],
        "next": (end < text.len()).then_some(end),
    }))
}

pub(super) fn object_chunk(encoded: &str, value: &Value) -> Result<Vec<u8>, HistoryError> {
    serialized(&text_chunk(
        encoded,
        value,
        64 * 1024,
        "invalid object chunk offset",
    )?)
}

pub(super) fn message_content<'a>(
    value: &Value,
    revision: u64,
    lookup: impl FnOnce(&str) -> Option<&'a Value>,
) -> Result<Vec<u8>, HistoryError> {
    let expected = value["revision"].as_u64();
    if expected.is_some_and(|expected| expected != revision)
        || value["offset"].as_u64().unwrap_or(0) > 0 && expected.is_none()
    {
        return Err(HistoryError::StaleCursor);
    }
    let id = super::required_string(value, "messageId")?;
    let message = lookup(id).ok_or_else(|| HistoryError::ObjectMissing(id.to_owned()))?;
    let content = message["content"].as_str().unwrap_or("");
    let mut chunk = text_chunk(content, value, 8192, "invalid content offset")?;
    chunk["revision"] = number(revision);
    serialized(&chunk)
}

pub(super) fn checkpoint_item(id: &str, pin: &Value, sealed: bool) -> Value {
    let mut metadata = pin["metadata"].clone();
    if sealed {
        metadata["readOnly"] = Value::Bool(true);
    }
    serde_json::json!({"id": id, "objectId": pin["objectId"], "metadata": metadata})
}

pub(super) fn checkpoint_page<I>(
    session_id: &str,
    value: &Value,
    entries: impl FnOnce(String) -> I,
) -> Result<Vec<u8>, HistoryError>
where
    I: Iterator<Item = Value>,
{
    let after = value["cursor"]["after"].as_str().unwrap_or("");
    if !after.is_empty() && value["cursor"]["sessionId"].as_str() != Some(session_id) {
        return Err(HistoryError::InvalidCommand(
            "checkpoint cursor scope mismatch".into(),
        ));
    }
    let lower = if after.is_empty() {
        String::new()
    } else {
        format!("{after}\0")
    };
    let mut items: Vec<Value> = Vec::new();
    let mut bytes = 2048;
    let mut cursor = Value::Null;
    for item in entries(lower) {
        let cost = serde_json::to_vec(&item)
            .map(|bytes| bytes.len())
            .unwrap_or(0)
            + 1;
        if items.len() == 64 || bytes + cost > 900 * 1024 {
            if let Some(last) = items.last() {
                cursor = serde_json::json!({"sessionId": session_id, "after": last["id"]});
            }
            break;
        }
        bytes += cost;
        items.push(item);
    }
    serialized(&object(&[("items", array(items)), ("cursor", cursor)]))
}

pub(super) fn checkpoint_lookup(
    value: &Value,
    lookup: impl Fn(&str, bool) -> Option<Value>,
) -> Result<Vec<u8>, HistoryError> {
    let ids = value["ids"]
        .as_array()
        .filter(|ids| ids.len() <= 128)
        .ok_or_else(|| HistoryError::InvalidCommand("checkpoint lookup exceeds 128 ids".into()))?;
    let by_message = value["byMessage"] == true;
    let mut items = Vec::new();
    for id in ids {
        let requested = id
            .as_str()
            .filter(|id| id.len() <= 256)
            .ok_or_else(|| HistoryError::InvalidCommand("invalid checkpoint ID".into()))?;
        if let Some(item) = lookup(requested, by_message) {
            items.push(item);
        }
    }
    serialized(&serde_json::json!({"items": items}))
}
