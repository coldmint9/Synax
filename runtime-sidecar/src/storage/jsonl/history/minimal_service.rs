




















use std::collections::{BTreeMap, HashMap};
use std::io;
use std::path::PathBuf;
use std::sync::Arc;

use parking_lot::Mutex;
use serde_json::Value;
use sha2::{Digest, Sha256};

use super::json::{array, boolean, convert_value, empty, number, object, text};
use super::wire::{self, history_wire_value, list_entity_page, serialized};
use super::{
    HistoryError, HistoryHead, HistoryReceipt, MAX_COMMAND_BYTES,
    MAX_OBJECT_BYTES, PAGE_LIMIT, identity_key, indexed_kind, now_iso, order_key,
    readonly_operation, receipt_identity, receipt_key, required_string, validate_object_id,
};
use crate::storage::jsonl::layout;
use crate::storage::session_log::minimal::SessionLog;


const MARKER_KEY: &str = "$history";

const MARKER_COMMIT: &str = "commit";

const ROOT_KIND: &str = "runtime.session.root";







#[derive(Clone)]
pub struct MinimalHistory {
    log: Arc<SessionLog>,
    locks: Arc<Mutex<HashMap<String, Arc<Mutex<()>>>>>,
}

impl MinimalHistory {
    
    pub fn open(root: PathBuf) -> io::Result<Self> {
        Ok(Self::with_log(Arc::new(SessionLog::open(root)?)))
    }

    
    pub fn with_log(log: Arc<SessionLog>) -> Self {
        Self {
            log,
            locks: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    
    
    
    
    pub fn command(
        &self,
        session_id: &str,
        request_id: &str,
        operation: &str,
        payload: &[u8],
    ) -> Result<Vec<u8>, HistoryError> {
        if session_id.is_empty()
            || request_id.is_empty()
            || request_id.len() > crate::storage::command::MAX_REQUEST_ID_BYTES
            || operation.is_empty()
            || operation.len() > crate::storage::command::MAX_OPERATION_BYTES
            || payload.len() > MAX_COMMAND_BYTES
        {
            return Err(HistoryError::InvalidCommand(
                "history command exceeds bounds".into(),
            ));
        }
        layout::validate_session_id(session_id)
            .map_err(|error| HistoryError::InvalidCommand(error.to_string()))?;
        let value: Value = if payload.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(payload)
                .map_err(|error| HistoryError::InvalidCommand(format!("serialization: {error}")))?
        };
        let lock = self.session_lock(session_id);
        let _guard = lock.lock();
        let transcript = self.transcript(session_id)?;
        let readonly = readonly_operation(operation);
        let key = receipt_key(session_id, request_id);
        let identity = receipt_identity(session_id, operation, &value)?;
        if !readonly && let Some(stored) = transcript.receipts.get(&key) {
            return if stored.identity == identity {
                Ok(stored.result.clone())
            } else {
                Err(HistoryError::RequestConflict)
            };
        }
        if let Some(kind) = list_kind(operation) {
            return list_indexed(&transcript, session_id, kind, &value);
        }
        match operation {
            "head_read" => serialized(&transcript.head),
            "list_checkpoints" => list_checkpoints(&transcript, session_id, &value),
            "lookup_checkpoints" => lookup_checkpoints(&transcript, &value),
            "get_object" => get_object(&transcript, &value),
            "object_value_chunk" => object_value_chunk(&transcript, &value),
            "message_content" => message_content(&transcript, session_id, &value),
            "verify" => verify(&transcript),
            "append_entities" => {
                self.append_entities(session_id, &transcript, &value, &key, &identity)
            }
            "checkpoint" => self.checkpoint(session_id, &transcript, &value, &key, &identity),
            "pin" => self.pin(session_id, &transcript, &value, &key, &identity),
            "unpin" => self.unpin(session_id, &value, &key, &identity),
            _ => Err(HistoryError::InvalidCommand(format!(
                "history operation is not available on the minimal log: {operation}"
            ))),
        }
    }

    fn session_lock(&self, session_id: &str) -> Arc<Mutex<()>> {
        let mut locks = self.locks.lock();
        Arc::clone(
            locks
                .entry(session_id.to_owned())
                .or_insert_with(|| Arc::new(Mutex::new(()))),
        )
    }

    fn transcript(&self, session_id: &str) -> Result<Transcript, HistoryError> {
        let values = self.log.scan(session_id).map_err(HistoryError::from)?;
        Transcript::from_values(session_id, values)
    }

    
    fn finish(
        &self,
        session_id: &str,
        lines: &[Value],
        head: Option<&HistoryHead>,
        pin: Option<Value>,
        receipt: HistoryReceipt,
    ) -> Result<(), HistoryError> {
        for line in lines {
            self.log
                .append(session_id, line)
                .map_err(HistoryError::from)?;
        }
        let commit = commit_line(head, pin, receipt)?;
        self.log
            .append(session_id, &commit)
            .map_err(HistoryError::from)?;
        Ok(())
    }

    fn append_entities(
        &self,
        session_id: &str,
        transcript: &Transcript,
        value: &Value,
        key: &str,
        identity: &str,
    ) -> Result<Vec<u8>, HistoryError> {
        let if_absent = value["ifAbsent"].as_bool() == Some(true);
        let requested = value["objects"]
            .as_array()
            .filter(|objects| !objects.is_empty() && objects.len() <= PAGE_LIMIT)
            .ok_or_else(|| {
                HistoryError::InvalidCommand("append requires 1..=256 entities".into())
            })?;
        let mut planned: Vec<(Value, String)> = Vec::new();
        for entry in requested {
            let kind = required_string(entry, "kind")?;
            let entity = entry
                .get("value")
                .filter(|value| value.is_object())
                .cloned()
                .ok_or_else(|| HistoryError::InvalidCommand("object value is required".into()))?;
            let collection = indexed_kind(kind, &entity).ok_or_else(|| {
                HistoryError::InvalidCommand(
                    "entity kind or session does not match append scope".into(),
                )
            })?;
            if entity["sessionId"].as_str() != Some(session_id) {
                return Err(HistoryError::InvalidCommand(
                    "entity kind or session does not match append scope".into(),
                ));
            }
            let id = required_string(&entity, "id")?;
            let refs = entry
                .get("refs")
                .map(parse_refs)
                .transpose()?
                .unwrap_or_default();
            let encoded = serialized(&(kind, &entity, &refs))?;
            if encoded.len() > MAX_OBJECT_BYTES {
                return Err(HistoryError::InvalidCommand(
                    "history object exceeds bounds".into(),
                ));
            }
            let object_id = digest(&encoded);
            if if_absent
                && transcript
                    .identity
                    .contains_key(&identity_key(collection, session_id, id))
            {
                continue;
            }
            if transcript.objects.contains_key(&object_id) {
                continue;
            }
            planned.push((entity_line(kind, &entity, &refs), object_id));
        }
        if if_absent && planned.is_empty() {
            let result = serialized(&transcript.head)?;
            self.finish(
                session_id,
                &[],
                None,
                None,
                HistoryReceipt {
                    key: key.to_owned(),
                    identity: identity.to_owned(),
                    result: result.clone(),
                },
            )?;
            return Ok(result);
        }
        if let Some(expected) = value.get("expectedRevision").and_then(Value::as_u64)
            && expected != transcript.head.revision
        {
            return Err(HistoryError::RevisionConflict {
                expected,
                actual: transcript.head.revision,
            });
        }
        let revision = transcript
            .head
            .revision
            .checked_add(1)
            .ok_or_else(|| HistoryError::InvalidCommand("history revision overflow".into()))?;
        let mut refs: Vec<String> = planned.iter().rev().map(|(_, id)| id.clone()).collect();
        if let Some(previous) = transcript.head.object_id.clone() {
            refs.push(previous);
        }
        let root_value = object(&[
            ("sessionId", text(session_id)),
            ("revision", number(revision)),
        ]);
        let root_id = object_digest(ROOT_KIND, &root_value, &refs)?;
        let head = HistoryHead {
            session_id: session_id.to_owned(),
            object_id: Some(root_id),
            revision,
            updated_at: now_iso(),
        };
        let result = serialized(&head)?;
        let mut lines: Vec<Value> = planned.into_iter().map(|(line, _)| line).collect();
        lines.push(entity_line(ROOT_KIND, &root_value, &refs));
        self.finish(
            session_id,
            &lines,
            Some(&head),
            None,
            HistoryReceipt {
                key: key.to_owned(),
                identity: identity.to_owned(),
                result: result.clone(),
            },
        )?;
        Ok(result)
    }

    fn checkpoint(
        &self,
        session_id: &str,
        transcript: &Transcript,
        value: &Value,
        key: &str,
        identity: &str,
    ) -> Result<Vec<u8>, HistoryError> {
        let object_id = required_string(value, "objectId")?.to_owned();
        transcript.object(&object_id)?;
        if let Some(expected) = value.get("expectedRevision").and_then(Value::as_u64)
            && expected != transcript.head.revision
        {
            return Err(HistoryError::RevisionConflict {
                expected,
                actual: transcript.head.revision,
            });
        }
        let pin_id = value
            .get("pinId")
            .and_then(Value::as_str)
            .filter(|pin| !pin.is_empty())
            .unwrap_or(&object_id)
            .to_owned();
        let metadata = value.get("metadata").cloned().unwrap_or_else(empty);
        let result = serialized(&object(&[
            ("pinId", text(&pin_id)),
            ("objectId", text(&object_id)),
            ("metadata", metadata.clone()),
        ]))?;
        let pin = pin_record(&pin_id, &object_id, metadata);
        self.finish(
            session_id,
            &[],
            None,
            Some(pin),
            HistoryReceipt {
                key: key.to_owned(),
                identity: identity.to_owned(),
                result: result.clone(),
            },
        )?;
        Ok(result)
    }

    fn pin(
        &self,
        session_id: &str,
        transcript: &Transcript,
        value: &Value,
        key: &str,
        identity: &str,
    ) -> Result<Vec<u8>, HistoryError> {
        let pin_id = required_string(value, "pinId")?.to_owned();
        let object_id = required_string(value, "objectId")?.to_owned();
        transcript.object(&object_id)?;
        let result = serialized(&object(&[
            ("pinId", text(&pin_id)),
            ("objectId", text(&object_id)),
        ]))?;
        let pin = pin_record(&pin_id, &object_id, empty());
        self.finish(
            session_id,
            &[],
            None,
            Some(pin),
            HistoryReceipt {
                key: key.to_owned(),
                identity: identity.to_owned(),
                result: result.clone(),
            },
        )?;
        Ok(result)
    }

    fn unpin(
        &self,
        session_id: &str,
        value: &Value,
        key: &str,
        identity: &str,
    ) -> Result<Vec<u8>, HistoryError> {
        let pin_id = required_string(value, "pinId")?.to_owned();
        let result = serialized(&object(&[
            ("pinId", text(&pin_id)),
            ("removed", boolean(true)),
        ]))?;
        let pin = object(&[("id", text(&pin_id)), ("removed", boolean(true))]);
        self.finish(
            session_id,
            &[],
            None,
            Some(pin),
            HistoryReceipt {
                key: key.to_owned(),
                identity: identity.to_owned(),
                result: result.clone(),
            },
        )?;
        Ok(result)
    }
}

impl crate::storage::history_service::HistoryService for MinimalHistory {
    fn command_async<'a>(
        &'a self,
        session_id: String,
        request_id: String,
        operation: String,
        payload: Vec<u8>,
    ) -> crate::storage::history_service::HistoryFuture<'a, Result<Vec<u8>, HistoryError>> {
        let history = self.clone();
        Box::pin(async move {
            tokio::task::spawn_blocking(move || {
                history.command(&session_id, &request_id, &operation, &payload)
            })
            .await
            .map_err(|error| {
                HistoryError::InvalidCommand(format!("history task failed: {error}"))
            })?
        })
    }

    fn over_capacity(&self) -> bool {
        false
    }

    fn evict_idle(&self) -> usize {
        0
    }

    fn clear_cache_for_tests(&self) {
        self.locks.lock().clear();
    }
}


struct Transcript {
    head: HistoryHead,
    
    order: BTreeMap<String, Arc<Stored>>,
    
    identity: HashMap<String, String>,
    
    objects: HashMap<String, Arc<Stored>>,
    
    pins: BTreeMap<String, Value>,
    
    pin_queries: HashMap<String, String>,
    receipts: HashMap<String, HistoryReceipt>,
}


struct Stored {
    object_id: String,
    kind: String,
    value: Value,
    refs: Vec<String>,
}

impl Transcript {
    fn empty(session_id: &str) -> Self {
        let mut head = HistoryHead::default();
        head.session_id = session_id.to_owned();
        Self {
            head,
            order: BTreeMap::new(),
            identity: HashMap::new(),
            objects: HashMap::new(),
            pins: BTreeMap::new(),
            pin_queries: HashMap::new(),
            receipts: HashMap::new(),
        }
    }

    fn from_values(session_id: &str, values: Vec<Value>) -> Result<Self, HistoryError> {
        let mut transcript = Self::empty(session_id);
        for record in values {
            match record.get(MARKER_KEY).and_then(Value::as_str) {
                Some(MARKER_COMMIT) => transcript.apply_commit(&record)?,
                Some(_) => {}
                None => transcript.apply_entity(&record)?,
            }
        }
        Ok(transcript)
    }

    fn apply_entity(&mut self, entity: &Value) -> Result<(), HistoryError> {
        let kind = entity
            .get("kind")
            .and_then(Value::as_str)
            .ok_or_else(|| damaged("an entity has no kind"))?;
        let value = entity
            .get("value")
            .filter(|value| value.is_object())
            .cloned()
            .ok_or_else(|| damaged("an entity has no object value"))?;
        let refs = entity
            .get("refs")
            .map(parse_refs)
            .transpose()?
            .unwrap_or_default();
        let object_id = object_digest(kind, &value, &refs)?;
        let stored = Arc::new(Stored {
            object_id: object_id.clone(),
            kind: kind.to_owned(),
            value: value.clone(),
            refs,
        });
        self.objects.insert(object_id, Arc::clone(&stored));
        let Some(collection) = indexed_kind(kind, &value) else {
            return Ok(());
        };
        let (Some(owner), Some(id)) = (value["sessionId"].as_str(), value["id"].as_str()) else {
            return Ok(());
        };
        let identity = identity_key(collection, owner, id);
        if let Some(previous) = self.identity.remove(&identity) {
            self.order.remove(&previous);
        }
        if kind == "runtime.tombstone" {
            return Ok(());
        }
        let key = order_key(collection, &value, id, owner);
        self.identity.insert(identity, key.clone());
        self.order.insert(key, stored);
        Ok(())
    }

    fn apply_commit(&mut self, record: &Value) -> Result<(), HistoryError> {
        if let Some(revision) = record.get("revision").and_then(Value::as_u64) {
            self.head.revision = revision;
            self.head.object_id = record
                .get("objectId")
                .and_then(Value::as_str)
                .map(str::to_owned);
            self.head.updated_at = record
                .get("updatedAt")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned();
        }
        if let Some(pin) = record.get("pin") {
            self.apply_pin(pin)?;
        }
        if let Some(receipt) = record.get("receipt") {
            let receipt: HistoryReceipt = serde_json::from_value(receipt.clone())
                .map_err(|error| damaged(&format!("receipt: {error}")))?;
            self.receipts.insert(receipt.key.clone(), receipt);
        }
        Ok(())
    }

    fn apply_pin(&mut self, pin: &Value) -> Result<(), HistoryError> {
        let id = pin
            .get("id")
            .and_then(Value::as_str)
            .ok_or_else(|| damaged("a pin has no id"))?;
        if pin["removed"] == Value::Bool(true) {
            self.pins.remove(id);
            self.pin_queries.retain(|_, pin_id| pin_id != id);
            return Ok(());
        }
        let object_id = pin
            .get("objectId")
            .and_then(Value::as_str)
            .ok_or_else(|| damaged("a pin has no object id"))?;
        let metadata = pin.get("metadata").cloned().unwrap_or_else(empty);
        if let Some(previous) = self.pins.get(id)
            && let Some(message) = previous["metadata"]["messageId"].as_str()
            && self
                .pin_queries
                .get(message)
                .is_some_and(|pin_id| pin_id == id)
        {
            self.pin_queries.remove(message);
        }
        self.pins.insert(
            id.to_owned(),
            object(&[
                ("objectId", text(object_id)),
                ("metadata", metadata.clone()),
            ]),
        );
        if let Some(message) = metadata["messageId"].as_str() {
            self.pin_queries.insert(message.to_owned(), id.to_owned());
        }
        Ok(())
    }

    fn object(&self, object_id: &str) -> Result<&Arc<Stored>, HistoryError> {
        if let Some(stored) = self.objects.get(object_id) {
            return Ok(stored);
        }
        if self.head.object_id.as_deref() == Some(object_id) {
            return Err(HistoryError::StaleCursor);
        }
        Err(HistoryError::ObjectMissing(object_id.to_owned()))
    }
}

fn list_kind(operation: &str) -> Option<&'static str> {
    Some(match operation {
        "list_runs" => "run",
        "list_messages" => "message",
        "list_steps" => "step",
        "list_parts" => "part",
        "list_tool_calls" => "tool",
        "list_events" => "event",
        "list_artifacts" => "artifact",
        "list_plans" => "plan",
        "list_work" => "work",
        "list_contexts" => "context",
        "list_aux_usage" => "aux",
        "list_thinking" => "thinking",
        "list_compactions" => "compaction",
        "list_terminals" => "terminal",
        "list_permissions" => "permission",
        "list_interactions" => "interaction",
        "list_file_changes" => "file_change",
        _ => return None,
    })
}

fn list_indexed(
    transcript: &Transcript,
    session_id: &str,
    kind: &str,
    value: &Value,
) -> Result<Vec<u8>, HistoryError> {
    let chunked = value["chunked"].as_bool() == Some(true);
    list_entity_page(
        session_id,
        kind,
        transcript.head.revision,
        value,
        |bounds| transcript.order.range(bounds),
        |stored: &Arc<Stored>, limit| {
            if chunked {
                history_wire_value(&stored.value, &stored.object_id, limit)
            } else {
                stored.value.clone()
            }
        },
    )
}

fn list_checkpoints(
    transcript: &Transcript,
    session_id: &str,
    value: &Value,
) -> Result<Vec<u8>, HistoryError> {
    wire::checkpoint_page(session_id, value, |lower| {
        transcript
            .pins
            .range(lower..)
            .map(|(id, pin)| wire::checkpoint_item(id, pin, false))
    })
}

fn lookup_checkpoints(transcript: &Transcript, value: &Value) -> Result<Vec<u8>, HistoryError> {
    wire::checkpoint_lookup(value, |id, by_message| {
        let id = if by_message {
            transcript.pin_queries.get(id)?
        } else {
            id
        };
        Some(wire::checkpoint_item(id, transcript.pins.get(id)?, false))
    })
}

fn get_object(transcript: &Transcript, value: &Value) -> Result<Vec<u8>, HistoryError> {
    let object_id = required_string(value, "objectId")?;
    validate_object_id(object_id)?;
    let stored = transcript.object(object_id)?;
    serialized(&object(&[
        ("objectId", text(&stored.object_id)),
        ("kind", text(&stored.kind)),
        ("value", stored.value.clone()),
        (
            "refs",
            array(stored.refs.iter().map(|item| text(item)).collect()),
        ),
    ]))
}

fn object_value_chunk(transcript: &Transcript, value: &Value) -> Result<Vec<u8>, HistoryError> {
    let object_id = required_string(value, "objectId")?;
    validate_object_id(object_id)?;
    let stored = transcript.object(object_id)?;
    wire::object_chunk(&wire::encode_object_value(&stored.value)?, value)
}

fn message_content(
    transcript: &Transcript,
    session_id: &str,
    value: &Value,
) -> Result<Vec<u8>, HistoryError> {
    wire::message_content(value, transcript.head.revision, |id| {
        let key = transcript
            .identity
            .get(&identity_key("message", session_id, id))?;
        Some(&transcript.order.get(key)?.value)
    })
}

fn verify(transcript: &Transcript) -> Result<Vec<u8>, HistoryError> {
    let mut invalid = Vec::new();
    for (object_id, stored) in &transcript.objects {
        if &object_digest(&stored.kind, &stored.value, &stored.refs)? != object_id {
            invalid.push(format!("{object_id}:content-hash"));
        }
        for reference in &stored.refs {
            if !transcript.objects.contains_key(reference) {
                invalid.push(format!("{object_id}:missing-ref:{reference}"));
            }
        }
    }
    for (pin_id, pin) in &transcript.pins {
        let object_id = pin["objectId"].as_str().unwrap_or_default();
        if !transcript.objects.contains_key(object_id) {
            invalid.push(format!("{pin_id}:missing-pin:{object_id}"));
        }
    }
    if let Some(head) = &transcript.head.object_id
        && !transcript.objects.contains_key(head)
    {
        invalid.push(format!("head:missing:{head}"));
    }
    let ok = invalid.is_empty();
    serialized(&object(&[
        ("objects", number(transcript.objects.len() as u64)),
        (
            "invalid",
            array(invalid.into_iter().map(|item| text(&item)).collect()),
        ),
        ("ok", boolean(ok)),
    ]))
}

fn commit_line(
    head: Option<&HistoryHead>,
    pin: Option<Value>,
    receipt: HistoryReceipt,
) -> Result<Value, HistoryError> {
    let mut fields: Vec<(&str, Value)> = vec![(MARKER_KEY, text(MARKER_COMMIT))];
    if let Some(head) = head {
        fields.push(("revision", number(head.revision)));
        fields.push((
            "objectId",
            head.object_id.as_deref().map_or(Value::Null, text),
        ));
        fields.push(("updatedAt", text(&head.updated_at)));
    }
    if let Some(pin) = pin {
        fields.push(("pin", pin));
    }
    fields.push(("receipt", convert_value(&receipt)?));
    Ok(object(&fields))
}

fn pin_record(pin_id: &str, object_id: &str, metadata: Value) -> Value {
    object(&[
        ("id", text(pin_id)),
        ("objectId", text(object_id)),
        ("metadata", metadata),
    ])
}

fn entity_line(kind: &str, value: &Value, refs: &[String]) -> Value {
    let mut fields: Vec<(&str, Value)> = vec![("kind", text(kind)), ("value", value.clone())];
    if !refs.is_empty() {
        fields.push(("refs", array(refs.iter().map(|item| text(item)).collect())));
    }
    object(&fields)
}

fn parse_refs(value: &Value) -> Result<Vec<String>, HistoryError> {
    value
        .as_array()
        .and_then(|items| {
            items
                .iter()
                .map(|item| item.as_str().map(str::to_owned))
                .collect::<Option<Vec<_>>>()
        })
        .ok_or_else(|| HistoryError::InvalidCommand("object refs must be strings".into()))
}

fn object_digest(kind: &str, value: &Value, refs: &[String]) -> Result<String, HistoryError> {
    let identity = serialized(&(kind, value, refs))?;
    Ok(digest(&identity))
}

fn digest(encoded: &[u8]) -> String {
    format!("sha256:{:x}", Sha256::digest(encoded))
}



fn damaged(message: &str) -> HistoryError {
    HistoryError::FileIo(format!("history log is damaged: {message}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::history_service::HistoryService;
    use serde_json::json;

    fn temp_root(tag: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "synax-minimal-history-{tag}-{}",
            uuid::Uuid::new_v4()
        ))
    }

    fn open_history(root: &std::path::Path) -> MinimalHistory {
        MinimalHistory::open(root.to_path_buf()).expect("open minimal history")
    }

    fn call(
        history: &MinimalHistory,
        session: &str,
        request: &str,
        operation: &str,
        payload: Value,
    ) -> Result<Value, HistoryError> {
        let bytes = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(history.command_async(
                session.to_owned(),
                request.to_owned(),
                operation.to_owned(),
                serde_json::to_vec(&payload).unwrap(),
            ))?;
        Ok(serde_json::from_slice(&bytes).expect("reply json"))
    }

    fn ok(
        history: &MinimalHistory,
        session: &str,
        request: &str,
        operation: &str,
        payload: Value,
    ) -> Value {
        call(history, session, request, operation, payload)
            .unwrap_or_else(|error| panic!("{operation} failed: {error:?}"))
    }

    fn objects(items: Value) -> Value {
        json!({ "objects": items })
    }

    fn message(id: &str, sequence: u64, content: &str) -> Value {
        json!({
            "kind": "runtime.message",
            "value": {
                "id": id,
                "sessionId": "s",
                "sequence": sequence,
                "content": content,
            },
        })
    }

    fn lines(root: &std::path::Path, session: &str) -> Vec<Value> {
        let bytes = std::fs::read(root.join(format!("{session}.jsonl"))).expect("log file");
        bytes
            .split(|byte| *byte == b'\n')
            .filter(|line| !line.is_empty())
            .map(|line| serde_json::from_slice(line).expect("log line"))
            .collect()
    }

    #[test]
    fn append_writes_finalized_entities_and_advances_the_head() {
        let root = temp_root("append");
        let history = open_history(&root);
        let first = ok(
            &history,
            "s",
            "append",
            "append_entities",
            objects(json!([
                message("m1", 1, "hello"),
                message("m2", 2, "world")
            ])),
        );
        assert_eq!(first["revision"], 1);
        assert_eq!(first["sessionId"], "s");
        assert!(
            first["objectId"]
                .as_str()
                .is_some_and(|id| id.starts_with("sha256:")),
            "{first}"
        );
        assert_eq!(ok(&history, "s", "head", "head_read", Value::Null), first);

        let listed = ok(&history, "s", "messages", "list_messages", json!({}));
        assert_eq!(listed["revision"], 1);
        assert!(listed["cursor"].is_null());
        let items = listed["items"].as_array().unwrap();
        assert_eq!(items.len(), 2);
        assert_eq!(items[0]["content"], "hello");
        assert_eq!(items[1]["content"], "world");

        let records = lines(&root, "s");
        assert_eq!(records.len(), 4, "two entities, one root, one commit");
        assert_eq!(records[2]["kind"], ROOT_KIND);
        assert_eq!(records[3][MARKER_KEY], MARKER_COMMIT);
        assert_eq!(
            std::fs::read_dir(&root).unwrap().count(),
            1,
            "the log is the only file the service writes"
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn receipts_replay_and_fence_a_changed_request() {
        let root = temp_root("receipts");
        let history = open_history(&root);
        let payload = objects(json!([message("m", 1, "hello")]));
        let first = ok(&history, "s", "append", "append_entities", payload.clone());
        assert_eq!(
            ok(&history, "s", "append", "append_entities", payload.clone()),
            first,
            "the same request id and input replay the stored reply"
        );
        let changed = objects(json!([message("n", 2, "x")]));
        assert!(matches!(
            call(&history, "s", "append", "append_entities", changed),
            Err(HistoryError::RequestConflict)
        ));
        assert!(matches!(
            call(
                &history,
                "s",
                "stale",
                "append_entities",
                json!({ "expectedRevision": 0, "objects": [message("n", 2, "x")] }),
            ),
            Err(HistoryError::RevisionConflict {
                expected: 0,
                actual: 1
            })
        ));
        let second = ok(
            &history,
            "s",
            "append-2",
            "append_entities",
            json!({ "expectedRevision": 1, "objects": [message("m", 2, "again")] }),
        );
        assert_eq!(second["revision"], 2);

        let mut foreign = message("foreign", 3, "no");
        foreign["value"]["sessionId"] = json!("other");
        let rejected = objects(json!([message("orphan", 3, "no"), foreign]));
        assert!(call(&history, "s", "bad", "append_entities", rejected).is_err());
        assert_eq!(
            ok(&history, "s", "head", "head_read", Value::Null)["revision"],
            2
        );

        drop(history);
        let reopened = open_history(&root);
        assert_eq!(ok(&reopened, "s", "head", "head_read", Value::Null), second);
        assert_eq!(
            ok(&reopened, "s", "append", "append_entities", payload),
            first,
            "the receipt survives a reopen"
        );
        assert_eq!(
            ok(&reopened, "s", "messages", "list_messages", json!({}))["items"][0]["content"],
            "again"
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn lists_filter_by_kind_order_and_page_with_a_revision_cursor() {
        let root = temp_root("lists");
        let history = open_history(&root);
        ok(
            &history,
            "s",
            "seed",
            "append_entities",
            objects(json!([
                message("m1", 1, "one"),
                message("m2", 2, "two"),
                message("m3", 3, "three"),
                {"kind":"runtime.run","value":{"id":"r1","sessionId":"s","status":"completed","createdAt":"2026-11-19T00:00:01Z"}},
                {"kind":"runtime.run","value":{"id":"r2","sessionId":"s","status":"completed","createdAt":"2026-11-19T00:00:02Z"}},
                {"kind":"runtime.tool_call","value":{"id":"t1","sessionId":"s","status":"completed"}},
            ])),
        );
        let runs = ok(&history, "s", "runs", "list_runs", json!({}));
        let ids: Vec<_> = runs["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|run| run["id"].as_str().unwrap())
            .collect();
        assert_eq!(ids, ["r2", "r1"], "runs list newest first by default");

        let page = ok(
            &history,
            "s",
            "page-1",
            "list_messages",
            json!({ "limit": 2 }),
        );
        assert_eq!(page["items"].as_array().unwrap().len(), 2);
        let cursor = page["cursor"].clone();
        assert_eq!(cursor["kind"], "message");
        assert_eq!(cursor["revision"], 1);
        let rest = ok(
            &history,
            "s",
            "page-2",
            "list_messages",
            json!({ "limit": 2, "cursor": cursor.clone() }),
        );
        assert_eq!(rest["items"].as_array().unwrap().len(), 1);
        assert_eq!(rest["items"][0]["content"], "three");
        assert!(rest["cursor"].is_null());

        ok(
            &history,
            "s",
            "next-revision",
            "append_entities",
            objects(json!([message("m4", 4, "four")])),
        );
        assert!(matches!(
            call(
                &history,
                "s",
                "stale",
                "list_messages",
                json!({ "cursor": cursor })
            ),
            Err(HistoryError::RevisionConflict {
                expected: 1,
                actual: 2
            })
        ));
        assert!(matches!(
            call(
                &history,
                "s",
                "wrong-kind",
                "list_messages",
                json!({ "cursor": {
                    "sessionId": "s", "kind": "run", "revision": 2,
                    "reverse": false, "after": "run\u{0}x"
                }})
            ),
            Err(HistoryError::InvalidCommand(_))
        ));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn if_absent_appends_only_missing_entities() {
        let root = temp_root("if-absent");
        let history = open_history(&root);
        ok(
            &history,
            "s",
            "first",
            "append_entities",
            objects(json!([message("m1", 1, "one")])),
        );
        let second = ok(
            &history,
            "s",
            "second",
            "append_entities",
            json!({ "ifAbsent": true, "objects": [message("m1", 1, "one"), message("m2", 2, "two")] }),
        );
        assert_eq!(second["revision"], 2);
        let listed = ok(&history, "s", "list", "list_messages", json!({}));
        assert_eq!(listed["items"].as_array().unwrap().len(), 2);

        let unchanged = ok(
            &history,
            "s",
            "third",
            "append_entities",
            json!({ "ifAbsent": true, "expectedRevision": 0, "objects": [message("m1", 1, "one")] }),
        );
        assert_eq!(
            unchanged["revision"], 2,
            "nothing missing means no revision bump and no fence"
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn checkpoint_pins_are_queryable_and_survive_a_reopen() {
        let root = temp_root("checkpoints");
        let history = open_history(&root);
        let head = ok(
            &history,
            "s",
            "seed",
            "append_entities",
            objects(json!([message("m", 1, "hello")])),
        );
        let pin = ok(
            &history,
            "s",
            "pin",
            "checkpoint",
            json!({
                "objectId": head["objectId"],
                "pinId": "selected",
                "metadata": { "kind": "reply", "messageId": "m" },
            }),
        );
        assert_eq!(pin["pinId"], "selected");
        let listed = ok(&history, "s", "list", "list_checkpoints", json!({}));
        let items = listed["items"].as_array().unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0]["id"], "selected");
        assert_eq!(items[0]["objectId"], head["objectId"]);
        assert_eq!(items[0]["metadata"]["messageId"], "m");

        let by_id = ok(
            &history,
            "s",
            "lookup",
            "lookup_checkpoints",
            json!({ "ids": ["selected", "missing"] }),
        );
        assert_eq!(by_id["items"].as_array().unwrap().len(), 1);
        let by_message = ok(
            &history,
            "s",
            "lookup-message",
            "lookup_checkpoints",
            json!({ "ids": ["m"], "byMessage": true }),
        );
        assert_eq!(by_message["items"][0]["id"], "selected");

        assert!(matches!(
            call(
                &history,
                "s",
                "bad-object",
                "checkpoint",
                json!({ "objectId": "sha256:not-present" })
            ),
            Err(HistoryError::ObjectMissing(_))
        ));
        assert!(matches!(
            call(
                &history,
                "s",
                "stale",
                "checkpoint",
                json!({ "objectId": head["objectId"], "expectedRevision": 0 })
            ),
            Err(HistoryError::RevisionConflict {
                expected: 0,
                actual: 1
            })
        ));

        drop(history);
        let reopened = open_history(&root);
        assert_eq!(
            ok(&reopened, "s", "list", "list_checkpoints", json!({})),
            listed,
            "pins are read back from the log"
        );
        let removed = ok(
            &reopened,
            "s",
            "unpin",
            "unpin",
            json!({ "pinId": "selected" }),
        );
        assert_eq!(removed["removed"], true);
        assert!(
            ok(&reopened, "s", "list-2", "list_checkpoints", json!({}))["items"]
                .as_array()
                .unwrap()
                .is_empty()
        );
        assert!(
            ok(
                &reopened,
                "s",
                "lookup-2",
                "lookup_checkpoints",
                json!({ "ids": ["m"], "byMessage": true })
            )["items"]
                .as_array()
                .unwrap()
                .is_empty()
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_batch_without_its_commit_line_replays_without_duplicates() {
        let root = temp_root("crash-window");
        let history = open_history(&root);
        let payload = objects(json!([message("m1", 1, "one"), message("m2", 2, "two")]));
        let head = ok(&history, "s", "append", "append_entities", payload.clone());
        let path = root.join("s.jsonl");
        let bytes = std::fs::read(&path).unwrap();
        let end = bytes
            .iter()
            .rposition(|byte| *byte == b'\n')
            .expect("commit line");
        let cut = bytes[..end]
            .iter()
            .rposition(|byte| *byte == b'\n')
            .map(|offset| offset + 1)
            .expect("root line");
        std::fs::write(&path, &bytes[..cut]).unwrap();

        let reopened = open_history(&root);
        assert_eq!(
            ok(&reopened, "s", "head", "head_read", Value::Null)["revision"],
            0,
            "a batch without its commit line did not advance the head"
        );
        assert_eq!(
            ok(&reopened, "s", "list", "list_messages", json!({}))["items"]
                .as_array()
                .unwrap()
                .len(),
            2,
            "finalized entity lines are still readable"
        );

        let retried = ok(&reopened, "s", "append", "append_entities", payload);
        assert_eq!(retried["revision"], 1);
        let listed = ok(&reopened, "s", "list-2", "list_messages", json!({}));
        assert_eq!(listed["items"].as_array().unwrap().len(), 2);
        let entity_lines = lines(&root, "s")
            .iter()
            .filter(|line| line["kind"] == "runtime.message")
            .count();
        assert_eq!(entity_lines, 2, "the retry did not duplicate entity lines");
        drop(head);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_torn_tail_is_cut_before_the_next_append() {
        let root = temp_root("torn");
        let history = open_history(&root);
        ok(
            &history,
            "s",
            "seed",
            "append_entities",
            objects(json!([message("m1", 1, "one")])),
        );
        let path = root.join("s.jsonl");
        let mut bytes = std::fs::read(&path).unwrap();
        bytes.extend_from_slice(b"{\"kind\":\"runtime.mess");
        std::fs::write(&path, &bytes).unwrap();

        let reopened = open_history(&root);
        assert_eq!(
            ok(&reopened, "s", "list", "list_messages", json!({}))["items"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        ok(
            &reopened,
            "s",
            "append-2",
            "append_entities",
            objects(json!([message("m2", 2, "two")])),
        );
        let listed = ok(&reopened, "s", "list-2", "list_messages", json!({}));
        assert_eq!(listed["items"].as_array().unwrap().len(), 2);
        assert_eq!(
            ok(&reopened, "s", "verify", "verify", Value::Null)["ok"],
            true
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_chunked_list_points_at_the_object_it_deferred() {
        let root = temp_root("chunked");
        let history = open_history(&root);
        ok(
            &history,
            "s",
            "seed",
            "append_entities",
            objects(json!([message("m", 1, &"x".repeat(9_000))])),
        );
        let listed = ok(
            &history,
            "s",
            "list",
            "list_messages",
            json!({ "chunked": true, "maxBytes": 8192 }),
        );
        let item = &listed["items"][0];
        let object_id = item["$historyObject"].as_str().expect("deferred object");
        assert!(item["bytes"].as_u64().unwrap() > 4096);

        let chunk = ok(
            &history,
            "s",
            "chunk",
            "object_value_chunk",
            json!({ "objectId": object_id, "offset": 0 }),
        );
        assert!(chunk["text"].as_str().unwrap().starts_with("{\"id\":\"m\""));
        assert!(chunk["next"].is_null());
        let object = ok(
            &history,
            "s",
            "object",
            "get_object",
            json!({ "objectId": object_id }),
        );
        assert_eq!(object["kind"], "runtime.message");
        assert_eq!(object["value"]["id"], "m");
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn message_content_slices_a_long_message_under_its_revision() {
        let root = temp_root("message-content");
        let history = open_history(&root);
        ok(
            &history,
            "s",
            "seed",
            "append_entities",
            objects(json!([message("m", 1, &"y".repeat(20_000))])),
        );
        let first = ok(
            &history,
            "s",
            "content",
            "message_content",
            json!({ "messageId": "m", "revision": 1 }),
        );
        assert_eq!(first["text"].as_str().unwrap().len(), 8192);
        assert_eq!(first["next"], 8192);
        assert_eq!(first["revision"], 1);
        let mut text = first["text"].as_str().unwrap().to_owned();
        let mut offset = first["next"].clone();
        while !offset.is_null() {
            let chunk = ok(
                &history,
                "s",
                "content-next",
                "message_content",
                json!({ "messageId": "m", "offset": offset, "revision": 1 }),
            );
            text.push_str(chunk["text"].as_str().unwrap());
            offset = chunk["next"].clone();
        }
        assert_eq!(text.len(), 20_000, "every byte arrives in 8 KiB chunks");
        assert!(matches!(
            call(
                &history,
                "s",
                "stale",
                "message_content",
                json!({ "messageId": "m", "revision": 0 })
            ),
            Err(HistoryError::StaleCursor)
        ));
        assert!(matches!(
            call(
                &history,
                "s",
                "missing",
                "message_content",
                json!({ "messageId": "nope", "revision": 1 })
            ),
            Err(HistoryError::ObjectMissing(_))
        ));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn unsupported_operations_say_so_instead_of_writing() {
        let root = temp_root("unsupported");
        let history = open_history(&root);
        let error = call(&history, "s", "fork", "fork", json!({})).unwrap_err();
        assert!(matches!(
            error,
            HistoryError::InvalidCommand(ref message)
                if message.contains("minimal log")
        ));
        assert!(matches!(
            call(&history, "s", "", "head_read", Value::Null),
            Err(HistoryError::InvalidCommand(_))
        ));
        std::fs::remove_dir_all(root).unwrap();
    }
}
