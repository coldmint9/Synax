











use serde_json::{Value, json};
use std::collections::HashMap;

use super::{AuxRecord, HistoryError, Record};

fn invalid(text: &str) -> HistoryError {
    HistoryError::InvalidCommand(text.into())
}


pub(crate) fn fork_entity_id(target_id: &str, id: &str) -> String {
    format!(
        "fork_{}",
        &crate::storage::jsonl::layout::sha256_hex(format!("{target_id}\0{id}").as_bytes())[..32]
    )
}


pub(crate) struct ForkRemap {
    source: String,
    target: String,
    ids: HashMap<String, String>,
    objects: HashMap<String, String>,
}

impl ForkRemap {
    pub(crate) fn new(source: &str, target: &str) -> Self {
        Self {
            source: source.into(),
            target: target.into(),
            ids: HashMap::new(),
            objects: HashMap::new(),
        }
    }

    
    pub(crate) fn seed_entity(&mut self, id: &str) {
        let target = self.target.clone();
        self.ids
            .entry(id.to_owned())
            .or_insert_with(|| fork_entity_id(&target, id));
    }

    
    pub(crate) fn entity_count(&self) -> usize {
        self.ids.len()
    }

    
    pub(crate) fn mapped_object(&self, object_id: &str) -> Option<&String> {
        self.objects.get(object_id)
    }

    
    pub(crate) fn objects(&self) -> impl Iterator<Item = (&String, &String)> {
        self.objects.iter()
    }

    
    pub(crate) fn value(&self, value: &mut Value, field: &str) {
        match value {
            Value::String(text) => {
                if field == "sessionId" || field == "rootSessionId" {
                    if text == &self.source {
                        *text = self.target.clone();
                    }
                } else if !field.starts_with("forkedFrom")
                    && (field == "id"
                        || field == "refs"
                        || field == "sourceRefs"
                        || field.ends_with("Id")
                        || field.ends_with("Ids")
                        || field == "next_root"
                        || field == "object_id")
                {
                    if let Some(mapped) = self.objects.get(text).or_else(|| self.ids.get(text)) {
                        *text = mapped.clone();
                    }
                }
            }
            Value::Array(values) => {
                for value in values {
                    self.value(value, field);
                }
            }
            Value::Object(values) => {
                for (field, value) in values {
                    self.value(value, field);
                }
            }
            _ => {}
        }
    }

    
    pub(crate) fn record(&mut self, record: Record) -> Result<Option<Record>, HistoryError> {
        Ok(Some(match record {
            Record::HistoryObject(mut object) => {
                let original = object.object_id.clone();
                self.value(&mut object.value, "");
                
                
                if matches!(object.kind.as_str(), "runtime.run" | "runtime.step") {
                    if matches!(
                        object.value["status"].as_str(),
                        Some("running" | "queued" | "waiting_input" | "waiting_permission")
                    ) {
                        object.value["status"] = json!("interrupted");
                    }
                    if let Some(metadata) = object.value["metadata"].as_object_mut() {
                        for key in [
                            "executionLease",
                            "recovery",
                            "rustLoopId",
                            "rustLoopSequence",
                            "hostProcessId",
                            "runtime",
                        ] {
                            metadata.remove(key);
                        }
                    }
                } else if object.kind == "runtime.permission" && object.value["action"] == "ask" {
                    object.value["action"] = json!("deny");
                    object.value["resumeToken"] = Value::Null;
                } else if object.kind == "runtime.interaction" {
                    object.value["status"] = json!("cancelled");
                    object.value["resumeToken"] = Value::Null;
                } else if object.kind == "runtime.tool_call"
                    && matches!(object.value["status"].as_str(), Some("pending" | "running"))
                {
                    object.value["status"] = json!("cancelled");
                }
                for reference in &mut object.refs {
                    *reference = self.objects.get(reference).cloned().ok_or_else(|| {
                        invalid("fork source has a forward/missing object reference")
                    })?;
                }
                object.object_id = format!(
                    "sha256:{}",
                    crate::storage::jsonl::layout::sha256_hex(
                        &serialized(&(&object.kind, &object.value, &object.refs))?
                    )
                );
                self.objects.insert(original, object.object_id.clone());
                Record::HistoryObject(object)
            }
            Record::HistoryHead(mut head) => {
                head.session_id = self.target.clone();
                head.object_id = head
                    .object_id
                    .map(|id| {
                        self.objects
                            .get(&id)
                            .cloned()
                            .ok_or_else(|| invalid("fork head missing"))
                    })
                    .transpose()?;
                Record::HistoryHead(head)
            }
            Record::HistoryEntities(mut entities) => {
                entities.session_id = self.target.clone();
                entities.next_root = self
                    .objects
                    .get(&entities.next_root)
                    .cloned()
                    .ok_or_else(|| invalid("fork root missing"))?;
                for change in &mut entities.changes {
                    change.object_id = self
                        .objects
                        .get(&change.object_id)
                        .cloned()
                        .ok_or_else(|| invalid("fork change missing"))?;
                }
                Record::HistoryEntities(entities)
            }
            Record::HistoryAux(AuxRecord::Head(mut head)) => {
                head.session_id = self.target.clone();
                head.object_id = head
                    .object_id
                    .map(|id| {
                        self.objects
                            .get(&id)
                            .cloned()
                            .ok_or_else(|| invalid("fork head missing"))
                    })
                    .transpose()?;
                Record::HistoryAux(AuxRecord::Head(head))
            }
            Record::HistoryAux(AuxRecord::RebuildHead(mut head)) => {
                head.session_id = self.target.clone();
                head.object_id = head
                    .object_id
                    .map(|id| {
                        self.objects
                            .get(&id)
                            .cloned()
                            .ok_or_else(|| invalid("fork head missing"))
                    })
                    .transpose()?;
                Record::HistoryAux(AuxRecord::RebuildHead(head))
            }
            Record::HistoryAux(AuxRecord::TruncateHead(mut head)) => {
                head.session_id = self.target.clone();
                head.object_id = head
                    .object_id
                    .map(|id| {
                        self.objects
                            .get(&id)
                            .cloned()
                            .ok_or_else(|| invalid("fork head missing"))
                    })
                    .transpose()?;
                Record::HistoryAux(AuxRecord::TruncateHead(head))
            }
            Record::HistoryAux(AuxRecord::Set(mut key, mut value)) => {
                if key == "context\0active"
                    || key.starts_with("file\0restore")
                    || key.starts_with("file\0pending")
                    || key.starts_with("file\0claim")
                    || key.starts_with("file\0mutation")
                {
                    
                    
                    value = None;
                } else if let Some(value) = &mut value {
                    if key.starts_with("fork\0object\0") {
                        if let Some(id) = value.as_str().and_then(|id| self.objects.get(id)) {
                            *value = json!(id);
                        }
                    } else {
                        self.value(value, "");
                    }
                }
                if let Some(id) = key.strip_prefix("context\0step-boundary\0") {
                    if let Some(mapped) = self.ids.get(id) {
                        key = format!("context\0step-boundary\0{mapped}");
                    }
                }
                if let Some(id) = key.strip_prefix("pin\0") {
                    if let Some(mapped) = self.ids.get(id) {
                        key = format!("pin\0{mapped}");
                    }
                    
                    
                    
                    if let Some(pin) = &mut value {
                        pin["metadata"]["transcriptOnly"] = json!(true);
                    }
                }
                Record::HistoryAux(AuxRecord::Set(key, value))
            }
            Record::HistoryAux(AuxRecord::Gc(ids)) => Record::HistoryAux(AuxRecord::Gc(
                ids.into_iter()
                    .filter_map(|id| self.objects.get(&id).cloned())
                    .collect(),
            )),
            
            
            Record::HistoryReceipt(_) | Record::HistoryAux(AuxRecord::Receipt(_)) => {
                return Ok(None);
            }
            Record::HistoryAux(other) => Record::HistoryAux(other),
            Record::HistorySeal { c } => Record::HistorySeal { c },
            _ => return Err(invalid("unexpected non-history record in fork source")),
        }))
    }
}


fn serialized<T: serde::Serialize>(value: &T) -> Result<Vec<u8>, HistoryError> {
    serde_json::to_vec(value)
        .map_err(|error| HistoryError::InvalidCommand(format!("serialization: {error}")))
}
