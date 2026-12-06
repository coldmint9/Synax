










pub(crate) mod bodies;
mod cache;
mod checkpoint;
pub mod compaction;
mod files;
pub(crate) mod fork_progress;
pub(crate) mod fork_remap;
pub(crate) mod fork_replay;
mod json;
mod metadata;
pub(crate) mod v3_bodies;


mod minimal_service;
mod ops;
mod sync;
mod wire;
mod work_delta;

#[cfg(test)]
mod tests;

pub use minimal_service::MinimalHistory;
pub use ops::{Engine, HistoryOps};
pub(crate) use ops::published_checkpoint;
pub use wire::HistoryError;

use bodies::{Body, BodyReader};
use im::{HashMap, HashSet, OrdMap as BTreeMap};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use arc_swap::ArcSwap;
use parking_lot::Mutex;

use super::layout;
use super::record::Record;
use crate::storage::session_log::{SessionLog, V2SessionLog};



pub(crate) fn receipt_key(session_id: &str, request_id: &str) -> String {
    crate::storage::command::receipt_key(session_id, request_id)
}



pub(crate) fn receipt_identity(
    session_id: &str,
    operation: &str,
    value: &serde_json::Value,
) -> Result<String, HistoryError> {
    crate::storage::command::receipt_identity(session_id, operation, value).map_err(|error| {
        match error {
            crate::storage::command::CommandError::Conflict => HistoryError::RequestConflict,
            crate::storage::command::CommandError::Invalid(message) => {
                HistoryError::InvalidCommand(message)
            }
        }
    })
}


pub(crate) use crate::storage::command::readonly_operation;


pub const HISTORY_FILE: &str = "history-v2.000000";

pub const LEGACY_HISTORY_FILE: &str = "history.000000";













pub const ACTIVE_FILE: &str = "ACTIVE";


const MAX_OBJECT_BYTES: usize = 4 * 1024 * 1024;
const MAX_COMMAND_BYTES: usize = 8 * 1024 * 1024;
const MAX_BLOB_CHUNK_BYTES: usize = 256 * 1024;
const MAX_BLOB_CHUNKS: u64 = 1024;
const PAGE_LIMIT: usize = 256;
const PAGE_CURSOR_MAX_ITEMS: usize = 4096;
const ENTITY_PAGE_BYTES: usize = 768 * 1024;

fn map_end(prefix: &str) -> String {
    let mut end = prefix.to_owned();
    end.push(char::MAX);
    end
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryObject {
    pub object_id: String,
    pub kind: String,
    pub value: serde_json::Value,
    #[serde(default)]
    pub refs: Vec<String>,
}

#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryHead {
    pub session_id: String,
    pub object_id: Option<String>,
    pub revision: u64,
    pub updated_at: String,
}


#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct HistoryReceipt {
    pub key: String,
    pub identity: String,
    
    #[serde(with = "receipt_bytes")]
    pub result: Vec<u8>,
}






mod receipt_bytes {
    use base64::{Engine, engine::general_purpose::STANDARD};
    use serde::{Deserialize, Deserializer, Serializer, de::Error as _};

    pub fn serialize<S: Serializer>(value: &[u8], serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&STANDARD.encode(value))
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Vec<u8>, D::Error> {
        #[derive(Deserialize)]
        #[serde(untagged)]
        enum Stored {
            Base64(String),
            Array(Vec<u8>),
        }
        match Stored::deserialize(deserializer)? {
            Stored::Base64(encoded) => STANDARD.decode(encoded).map_err(D::Error::custom),
            Stored::Array(bytes) => Ok(bytes),
        }
    }
}


#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntities {
    pub session_id: String,
    pub revision: u64,
    #[serde(default)]
    pub updated_at: String,
    pub next_root: String,
    pub generation: u64,
    
    
    pub changes: Vec<ChangeEntry>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeEntry {
    pub collection: String,
    pub object_id: String,
}



#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AuxRecord {
    Head(HistoryHead),
    
    
    RebuildHead(HistoryHead),
    
    
    TruncateHead(HistoryHead),
    Generation(u64),
    
    IndexGeneration(u64),
    Set(String, Option<serde_json::Value>),
    Receipt(HistoryReceipt),
    Gc(Vec<String>),
    #[serde(other)]
    Unknown,
}

impl Record {
    
    
    pub fn encode(&self) -> Vec<u8> {
        match self {
            Record::HistoryReceipt(receipt) => {
                serde_json::to_vec(&Record::HistoryAux(AuxRecord::Receipt(receipt.clone())))
                    .expect("records serialize")
            }
            other => serde_json::to_vec(other).expect("records serialize"),
        }
    }
}


#[derive(Clone)]
pub struct SessionIndex {
    
    pub head: HistoryHead,
    
    pub current_head_revision: u64,
    
    pub order: BTreeMap<String, Arc<HistoryObject>>,
    
    pub identity: HashMap<String, String>,
    
    pub first_revision: HashMap<String, u64>,
    pub birth_order: BTreeMap<(String, u64, String), String>,
    
    pub step_text: BTreeMap<(String, String), Arc<HistoryObject>>,
    
    
    pub objects: HashMap<String, Arc<HistoryObject>>,
    
    
    pub bodies: HashMap<String, Body>,
    
    pub reader: Option<Arc<BodyReader>>,
    
    
    pub frame_reader: Option<Arc<v3_bodies::V3BodyReader>>,
    
    pub generation: u64,
    
    pub index_generation: u64,
    
    pub index_root: Option<String>,
    
    pub changes: BTreeMap<(u64, usize), ChangeEntry>,
    
    pub aux: BTreeMap<String, Option<serde_json::Value>>,
    pub blobs: HashSet<String>,
    pub metadata_scope: Option<String>,
    pub metadata_generation: u64,
    pub receipts: HashMap<String, HistoryReceipt>,
}

impl SessionIndex {
    pub(crate) fn empty(session_id: &str) -> Self {
        let mut head = HistoryHead::default();
        head.session_id = session_id.to_owned();
        Self {
            head,
            current_head_revision: 0,
            order: BTreeMap::new(),
            identity: HashMap::new(),
            first_revision: HashMap::new(),
            birth_order: BTreeMap::new(),
            step_text: BTreeMap::new(),
            objects: HashMap::new(),
            bodies: HashMap::new(),
            reader: None,
            frame_reader: None,
            generation: 0,
            index_generation: 0,
            index_root: None,
            changes: BTreeMap::new(),
            aux: BTreeMap::new(),
            blobs: HashSet::new(),
            metadata_scope: None,
            metadata_generation: 0,
            receipts: HashMap::new(),
        }
    }

    
    
    fn clone_index(index: &SessionIndex) -> SessionIndex {
        SessionIndex {
            head: index.head.clone(),
            current_head_revision: index.current_head_revision,
            order: index.order.clone(),
            identity: index.identity.clone(),
            first_revision: index.first_revision.clone(),
            birth_order: index.birth_order.clone(),
            step_text: index.step_text.clone(),
            objects: index.objects.clone(),
            bodies: index.bodies.clone(),
            reader: index.reader.clone(),
            frame_reader: index.frame_reader.clone(),
            generation: index.generation,
            index_generation: index.index_generation,
            index_root: index.index_root.clone(),
            changes: index.changes.clone(),
            aux: index.aux.clone(),
            blobs: index.blobs.clone(),
            metadata_scope: index.metadata_scope.clone(),
            metadata_generation: index.metadata_generation,
            receipts: index.receipts.clone(),
        }
    }

    
    pub fn entity_keys(&self, kind: &str) -> impl Iterator<Item = (&String, &Arc<HistoryObject>)> {
        let prefix = format!("{kind}\0");
        let identity_prefix = prefix.clone();
        self.order
            .range(prefix.clone()..map_end(&prefix))
            .take_while(move |(key, _)| key.starts_with(&prefix))
            .filter(move |(key, _)| self.is_newest(&identity_prefix, key))
    }

    
    pub(crate) fn entities_after(
        &self,
        kind: &str,
        revision: u64,
    ) -> impl Iterator<Item = &Arc<HistoryObject>> {
        let from = (kind.to_owned(), revision.saturating_add(1), String::new());
        let end = (kind.to_owned(), u64::MAX, char::MAX.to_string());
        self.birth_order.range(from..=end).filter_map(|(_, identity)| {
            self.identity.get(identity).and_then(|key| self.order.get(key))
        })
    }

    
    pub fn entity_keys_rev(
        &self,
        kind: &str,
    ) -> impl Iterator<Item = (&String, &Arc<HistoryObject>)> {
        let prefix = format!("{kind}\0");
        let identity_prefix = prefix.clone();
        self.order
            .range(prefix.clone()..map_end(&prefix))
            .rev()
            .take_while(move |(key, _)| key.starts_with(&prefix))
            .filter(move |(key, _)| self.is_newest(&identity_prefix, key))
    }

    pub fn entity_keys_before(
        &self,
        kind: &str,
        before: Option<&str>,
    ) -> impl Iterator<Item = (&String, &Arc<HistoryObject>)> {
        let prefix = format!("{kind}\0");
        let upper = before
            .map(str::to_owned)
            .unwrap_or_else(|| map_end(&prefix));
        self.order.range(prefix..upper).rev()
    }

    
    pub fn apply(
        &mut self,
        record: Record,
        lookup: &mut dyn FnMut(&str) -> Option<Arc<HistoryObject>>,
    ) -> Result<(), HistoryError> {
        self.apply_at(record, lookup, None)
    }

    
    
    
    
    
    
    pub fn apply_at(
        &mut self,
        record: Record,
        lookup: &mut dyn FnMut(&str) -> Option<Arc<HistoryObject>>,
        body: Option<Body>,
    ) -> Result<(), HistoryError> {
        match record {
            Record::HistoryObject(object) => {
                if let Some(body) = body {
                    self.bodies.insert(object.object_id.clone(), body);
                }
                self.object_inserted(Arc::new(object));
            }
            Record::HistoryHead(head) => self.head = head,
            Record::HistoryEntities(entities) => {
                for (offset, change) in entities.changes.iter().enumerate() {
                    if let Some(object) = self
                        .object(&change.object_id)
                        .or_else(|| lookup(&change.object_id))
                    {
                        if object.kind == "runtime.step"
                            && object.value["metadata"]["kind"] != "context-compaction"
                            && matches!(
                                object.value["status"].as_str(),
                                Some("completed" | "failed" | "cancelled" | "interrupted")
                            )
                        {
                            let id = object.value["id"].as_str().unwrap_or_default();
                            let born = self
                                .first_revision
                                .get(&identity_key("step", &entities.session_id, id))
                                .copied()
                                .unwrap_or(entities.revision);
                            let key = "context\0latest-boundary";
                            let boundary = serde_json::json!({"throughStepId":id,
                                "throughRevision":entities.revision,"rootId":entities.next_root,"firstRevision":born});
                            self.aux.insert(
                                format!("context\0step-boundary\0{id}"),
                                Some(boundary.clone()),
                            );
                            if self
                                .aux_value(key)
                                .and_then(|v| v["firstRevision"].as_u64())
                                .is_none_or(|old| born >= old)
                            {
                                self.aux.insert(key.into(), Some(boundary));
                            }
                        }
                        self.changes.insert(
                            (entities.revision, offset),
                            ChangeEntry {
                                collection: change.collection.clone(),
                                object_id: change.object_id.clone(),
                            },
                        );
                        
                        
                        
                        let identity = identity_key(
                            &change.collection,
                            &entities.session_id,
                            object.value["id"].as_str().unwrap_or_default(),
                        );
                        if !self.identity.contains_key(&identity) {
                            self.object_inserted(object);
                        }
                    }
                }
                self.current_head_revision = entities.revision;
                self.index_root = Some(entities.next_root.clone());
            }
            Record::HistoryReceipt(receipt) => {
                self.receipts.insert(receipt.key.clone(), receipt);
            }
            Record::HistoryAux(aux) => match aux {
                AuxRecord::Head(head) => {
                    self.index_root = head.object_id.clone();
                    self.head = head;
                }
                AuxRecord::RebuildHead(head) => {
                    if let Some(root) = head.object_id.as_deref() {
                        let objects = self.objects_view();
                        self.rebuild(root, &mut |id| objects.get(id))?;
                    }
                    self.head = head;
                }
                AuxRecord::TruncateHead(head) => {
                    if let Some(root) = head.object_id.as_deref() {
                        let objects = self.objects_view();
                        self.rebuild(root, &mut |id| objects.get(id))?;
                    }
                    self.changes.clear();
                    let hints: Vec<_> = self
                        .aux_entries("context\0hint\0")
                        .map(|(key, value)| {
                            let retained: Vec<_> = value
                                .as_array()
                                .into_iter()
                                .flatten()
                                .filter(|hint| {
                                    hint["id"].as_str().is_some_and(|id| {
                                        self.identity.contains_key(&identity_key(
                                            "message",
                                            &head.session_id,
                                            id,
                                        ))
                                    })
                                })
                                .cloned()
                                .collect();
                            (key.clone(), serde_json::json!(retained))
                        })
                        .collect();
                    for (key, value) in hints {
                        self.aux.insert(key, Some(value));
                    }
                    self.current_head_revision = head.revision;
                    self.head = head;
                }
                AuxRecord::Generation(generation) => self.generation = generation,
                AuxRecord::IndexGeneration(generation) => self.index_generation = generation,
                AuxRecord::Set(key, value) => {
                    if let Some(pin) = key.strip_prefix("pin\0") {
                        if let Some(old) = self
                            .aux_value(&key)
                            .and_then(|v| v["metadata"]["messageId"].as_str())
                            .map(str::to_owned)
                        {
                            let query = format!("pin-query\0{old}");
                            if self.aux_value(&query).and_then(serde_json::Value::as_str)
                                == Some(pin)
                            {
                                self.aux.remove(&query);
                            }
                        }
                        if let Some(message) = value
                            .as_ref()
                            .and_then(|v| v["metadata"]["messageId"].as_str())
                        {
                            self.aux.insert(
                                format!("pin-query\0{message}"),
                                Some(serde_json::json!(pin)),
                            );
                        }
                    }
                    self.aux.insert(key, value);
                }
                AuxRecord::Receipt(receipt) => {
                    self.receipts.insert(receipt.key.clone(), receipt);
                }
                AuxRecord::Gc(object_ids) => {
                    for object_id in object_ids {
                        self.objects.remove(&object_id);
                        
                        
                        self.bodies.remove(&object_id);
                    }
                    self.order = self
                        .order
                        .iter()
                        .filter(|(_, object)| self.objects.contains_key(&object.object_id))
                        .map(|(key, object)| (key.clone(), object.clone()))
                        .collect();
                    self.identity.retain(|_, key| self.order.contains_key(key));
                }
                AuxRecord::Unknown => {}
            },
            Record::HistorySeal { .. } | _ => {}
        }
        Ok(())
    }

    
    pub fn set_head(&mut self, head: HistoryHead) {
        self.head = head;
    }

    
    pub fn set_current_head_revision(&mut self, revision: u64) {
        self.current_head_revision = revision;
    }

    
    pub fn set_generation(&mut self, generation: u64) {
        self.generation = generation;
    }

    
    pub fn set_index_generation(&mut self, generation: u64) {
        self.index_generation = generation.max(self.index_generation);
    }

    
    pub fn set_index_root(&mut self, root: Option<String>) {
        self.index_root = root;
    }

    
    pub fn set_metadata_generation(&mut self, revision: u64) {
        self.metadata_generation = revision;
    }

    
    pub fn object_inserted(&mut self, object: Arc<HistoryObject>) {
        self.objects
            .insert(object.object_id.clone(), object.clone());
        let Some(kind) = indexed_kind(&object.kind, &object.value) else {
            return;
        };
        let Some(owner) = object.value["sessionId"].as_str() else {
            return;
        };
        let Some(id) = object.value["id"].as_str() else {
            return;
        };
        if kind == "message" {
            if let Some(sequence) = object.value["sequence"].as_u64() {
                let key = "context\0message-sequence";
                if sequence
                    > self
                        .aux_value(key)
                        .and_then(serde_json::Value::as_u64)
                        .unwrap_or(0)
                {
                    self.aux
                        .insert(key.into(), Some(serde_json::json!(sequence)));
                }
            }
            if let Some(source) = object.value["metadata"]["source"].as_str().filter(|s| {
                matches!(
                    *s,
                    "git_merge_task" | "git_merge_receipt" | "subagent_summary"
                )
            }) {
                let key = format!("context\0hint\0{source}");
                let mut hints = self
                    .aux_value(&key)
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default();
                hints.retain(|entry| entry["id"] != id);
                hints.push(serde_json::json!({"id":id,"objectId":object.object_id}));
                if hints.len() > 16 {
                    hints.remove(0);
                }
                self.aux.insert(key, Some(serde_json::json!(hints)));
            }
        }
        let identity = identity_key(kind, owner, id);
        if !self.first_revision.contains_key(&identity) {
            let revision = self.current_head_revision + 1;
            self.first_revision.insert(identity.clone(), revision);
            self.birth_order.insert(
                (
                    kind.into(),
                    revision,
                    order_key(kind, &object.value, id, owner),
                ),
                identity.clone(),
            );
        }
        if let Some(previous) = self.identity.remove(&identity) {
            if let Some(old) = self.order.remove(&previous) {
                if let Some(key) = step_text_key(&old) {
                    self.step_text.remove(&key);
                }
                
                
                
                
                
                if old.object_id != object.object_id
                    && self.bodies.contains_key(&old.object_id)
                    && (self.reader.is_some() || self.frame_reader.is_some())
                {
                    self.objects.remove(&old.object_id);
                }
            }
        }
        if object.kind == "runtime.tombstone" {
            return;
        }
        let key = order_key(kind, &object.value, id, owner);
        self.identity.insert(identity, key.clone());
        if let Some(key) = step_text_key(&object) {
            self.step_text.insert(key, object.clone());
        }
        self.order.insert(key, object);
    }

    
    
    pub fn rebuild(
        &mut self,
        root: &str,
        lookup: &mut dyn FnMut(&str) -> Option<Arc<HistoryObject>>,
    ) -> Result<(), HistoryError> {
        self.order.clear();
        self.identity.clear();
        self.step_text.clear();
        let mut visited = HashSet::new();
        let mut pending = vec![root.to_owned()];
        while let Some(id) = pending.pop() {
            if visited.insert(id.clone()).is_some() {
                continue;
            }
            let Some(object) = lookup(&id) else {
                return Err(HistoryError::ObjectMissing(id));
            };
            pending.extend(object.refs.iter().cloned());
            let Some(kind) = indexed_kind(&object.kind, &object.value) else {
                continue;
            };
            let Some(owner) = object.value["sessionId"].as_str() else {
                continue;
            };
            let Some(entity_id) = object.value["id"].as_str() else {
                continue;
            };
            let identity = identity_key(kind, owner, entity_id);
            
            
            if self.identity.contains_key(&identity) || object.kind == "runtime.tombstone" {
                continue;
            }
            let key = order_key(kind, &object.value, entity_id, owner);
            self.identity.insert(identity, key.clone());
            if let Some(key) = step_text_key(&object) {
                self.step_text.insert(key, object.clone());
            }
            self.order.insert(key, object);
        }
        self.index_root = Some(root.to_owned());
        
        
        
        let boundary = self
            .entity_keys_rev("step")
            .find(|(_, value)| {
                value.value["metadata"]["kind"] != "context-compaction"
                    && matches!(
                        value.value["status"].as_str(),
                        Some("completed" | "failed" | "interrupted" | "cancelled")
                    )
            })
            .and_then(|(_, value)| value.value["id"].as_str())
            .and_then(|id| self.aux_value(&format!("context\0step-boundary\0{id}")))
            .cloned();
        self.aux.insert("context\0latest-boundary".into(), boundary);
        Ok(())
    }

    
    pub fn set_metadata_scope(&mut self, scope: String) {
        self.metadata_scope = Some(scope);
    }

    
    
    
    
    
    pub fn object(&self, object_id: &str) -> Option<Arc<HistoryObject>> {
        if let Some(object) = self.objects.get(object_id) {
            return Some(object.clone());
        }
        let body = self.bodies.get(object_id)?;
        if let Some(reader) = self.reader.as_ref() {
            return reader.load(object_id, body);
        }
        self.frame_reader.as_ref()?.load(object_id, body)
    }

    
    
    
    
    
    
    pub fn serialized_value(&self, kind: &str, object: &HistoryObject) -> serde_json::Value {
        if kind != "work" || object.kind != "runtime.work" {
            return object.value.clone();
        }
        let Some(work_id) = object.value.get("id").and_then(serde_json::Value::as_str) else {
            return object.value.clone();
        };
        let head = self.aux_value(&work_delta::head_key(work_id));
        let patches = self.work_patches(work_id);
        work_delta::fold(object, head, &patches).unwrap_or_else(|| object.value.clone())
    }

    
    pub fn work_patches(&self, work_id: &str) -> Vec<serde_json::Value> {
        let prefix = format!("{}{}\0", work_delta::DELTA_PREFIX, work_id);
        self.aux
            .range(prefix.clone()..)
            .take_while(|(key, _)| key.starts_with(&prefix))
            .filter_map(|(_, value)| value.clone())
            .collect()
    }

    
    
    
    
    pub fn has(&self, object_id: &str) -> bool {
        self.objects.contains_key(object_id) || self.bodies.contains_key(object_id)
    }

    
    pub fn object_ids(&self) -> impl Iterator<Item = &String> {
        self.objects.keys().chain(
            self.bodies
                .keys()
                .filter(|id| !self.objects.contains_key(*id)),
        )
    }

    
    pub fn body_reads(&self) -> u64 {
        self.reader.as_ref().map_or(0, |reader| reader.reads())
    }

    
    pub fn objects_view(&self) -> IndexObjects {
        IndexObjects {
            objects: self.objects.clone(),
            bodies: self.bodies.clone(),
            reader: self.reader.clone(),
        }
    }

    
    pub fn aux_value(&self, key: &str) -> Option<&serde_json::Value> {
        self.aux.get(key).and_then(Option::as_ref)
    }

    
    pub fn aux_entries(&self, prefix: &str) -> impl Iterator<Item = (&String, &serde_json::Value)> {
        let start = prefix.to_owned();
        let end = map_end(prefix);
        self.aux
            .range(start..end)
            .filter_map(|(key, value)| value.as_ref().map(|value| (key, value)))
    }

    
    fn is_newest(&self, _scope: &str, key: &str) -> bool {
        
        
        self.order.contains_key(key)
    }
}







pub struct IndexObjects {
    objects: HashMap<String, Arc<HistoryObject>>,
    bodies: HashMap<String, Body>,
    reader: Option<Arc<BodyReader>>,
}

impl IndexObjects {
    pub fn get(&self, object_id: &str) -> Option<Arc<HistoryObject>> {
        if let Some(object) = self.objects.get(object_id) {
            return Some(object.clone());
        }
        let body = self.bodies.get(object_id)?;
        self.reader.as_ref()?.load(object_id, body)
    }

    pub fn has(&self, object_id: &str) -> bool {
        self.objects.contains_key(object_id) || self.bodies.contains_key(object_id)
    }
}



pub struct SessionState {
    failed: bool,
    pub file: Box<dyn SessionLog>,
    pub index: SessionIndex,
    pub published: Arc<ArcSwap<SessionIndex>>,
    
    checkpoint_offset: u64,
    
    checkpoint_generation: u64,
}

pub struct HistorySession {
    checkpoint_lock: Mutex<()>,
    session_id: String,
    
    directory: PathBuf,
    
    checkpoint: checkpoint::Target,
    lock: Mutex<SessionState>,
    
    encoded_values: Mutex<std::collections::VecDeque<(String, Arc<String>)>>,
    published: Arc<ArcSwap<SessionIndex>>,
}

impl HistorySession {
    pub fn open(root: &Path, session_id: &str) -> Result<Self, HistoryError> {
        let session_directory = layout::session_dir(root, session_id).map_err(convert_io)?;
        let dir = layout::history_dir(&session_directory);
        
        
        if let Ok(entries) = std::fs::read_dir(&dir) {
            for entry in entries {
                let entry = entry?;
                if entry.file_name().to_string_lossy().starts_with(".fork-") {
                    let kind = entry.file_type()?;
                    if kind.is_dir() {
                        std::fs::remove_dir_all(entry.path())?;
                    } else {
                        std::fs::remove_file(entry.path())?;
                    }
                }
            }
        }
        let phase = std::time::Instant::now();
        let restored = checkpoint::read(&dir, session_id);
        tracing::debug!(
            event = "history.open_phase",
            phase = "snapshot",
            elapsed_ms = phase.elapsed().as_millis() as u64,
            restored = restored.is_some(),
        );
        let (mut index, start) = restored.unwrap_or_else(|| (SessionIndex::empty(session_id), 0));
        if start == 0 {
            let legacy = std::time::Instant::now();
            replay_into(&dir.join("history.000000"), &mut index, true, 0).map_err(convert_io)?;
            tracing::debug!(
                event = "history.open_phase",
                phase = "legacy_replay",
                elapsed_ms = legacy.elapsed().as_millis() as u64,
            );
        }
        let path = dir.join(HISTORY_FILE);
        let replay = std::time::Instant::now();
        let committed = replay_into(&path, &mut index, false, start).map_err(convert_io)?;
        tracing::debug!(
            event = "history.open_phase",
            phase = "replay",
            from = start,
            elapsed_ms = replay.elapsed().as_millis() as u64,
        );
        
        
        
        
        let open_file = std::time::Instant::now();
        let file: Box<dyn SessionLog> = Box::new(
            V2SessionLog::open(&path, committed, dir.join(LEGACY_HISTORY_FILE))
                .map_err(io_error)?,
        );
        tracing::debug!(
            event = "history.open_phase",
            phase = "append_open",
            elapsed_ms = open_file.elapsed().as_millis() as u64,
        );
        
        
        
        
        if let Err(error) = std::fs::write(
            session_directory.join(ACTIVE_FILE),
            std::process::id().to_string(),
        ) {
            tracing::warn!(
                event = "storage.history_active_marker_failed",
                error = %error,
                "Offline compaction may skip this session"
            );
        }
        Ok(Self::finish(
            session_directory,
            file,
            index,
            checkpoint::Target::V2,
            checkpoint::Coverage {
                covered: start,
                frames: start,
            },
        ))
    }

    
    
    
    
    
    
    
    
    
    
    
    
    
    
    pub fn open_v3(
        store: &Arc<crate::storage::v3::V3Store>,
        session_id: &str,
    ) -> Result<Self, HistoryError> {
        let layout = store.layout();
        
        
        
        if let Some(meta) = crate::storage::v3::row_cache::read(layout, session_id)
            .map_err(|error| HistoryError::FileIo(error.to_string()))?
            && meta.rev == 0
            && meta
                .extra
                .contains_key(crate::storage::v3::import::IMPORT_FAILED)
        {
            return Err(HistoryError::SessionUnavailable {
                kind: crate::storage::v3::import::FAILED_KIND.to_owned(),
                detail: "the v2 conversion of this session failed".to_owned(),
            });
        }
        let log = crate::storage::session_log::V3SessionLog::open(Arc::clone(store), session_id)
            .map_err(io_error)?;
        let restored = checkpoint::load_v3_owned(store, session_id)
            .map_err(|error| HistoryError::InvalidCommand(error.to_string()))?;
        let start = log.position();
        let directory = layout
            .session_dir(session_id)
            .map_err(|error| HistoryError::FileIo(error.to_string()))?;
        
        
        
        crate::storage::v3::fork_base::clear_staging(&directory);
        tracing::debug!(
            event = "history.open_v3",
            session_id,
            frames = start,
            from_checkpoint = restored.resumed.is_some(),
            covered = restored.coverage.covered,
            "Opened a session on the v3 frame log"
        );
        Ok(Self::finish(
            directory,
            Box::new(log),
            restored.index,
            checkpoint::Target::V3(
                layout
                    .history_ckpt_path(session_id)
                    .map_err(|error| HistoryError::FileIo(error.to_string()))?,
            ),
            restored.coverage,
        ))
    }

    fn finish(
        directory: PathBuf,
        file: Box<dyn SessionLog>,
        index: SessionIndex,
        checkpoint: checkpoint::Target,
        coverage: checkpoint::Coverage,
    ) -> Self {
        let published = Arc::new(ArcSwap::from_pointee(index.clone()));
        Self {
            checkpoint_lock: Mutex::new(()),
            session_id: index.head.session_id.clone(),
            directory,
            checkpoint,
            lock: Mutex::new(SessionState {
                failed: false,
                checkpoint_offset: coverage.frames,
                checkpoint_generation: 0,
                file,
                index,
                published: published.clone(),
            }),
            encoded_values: Mutex::new(std::collections::VecDeque::new()),
            published,
        }
    }

    pub fn session_id(&self) -> &str {
        &self.session_id
    }

    pub fn read(&self) -> arc_swap::Guard<Arc<SessionIndex>> {
        self.published.load()
    }

    
    
    
    
    
    pub fn compact_log(
        &self,
        policy: &super::seglog::blocklog::Policy,
    ) -> super::JsonlResult<bool> {
        let mut state = self.lock.lock();
        if state.file.position() == 0 {
            return Ok(false);
        }
        state
            .file
            .seal_all(policy)
            .map_err(super::error::JsonlError::io)
    }
}

impl Drop for HistorySession {
    fn drop(&mut self) {
        if let Err(error) = checkpoint::save(&self.checkpoint, self.lock.get_mut(), true) {
            tracing::warn!(event = "storage.history_checkpoint_failed", error = %error,
                "History index will be rebuilt from committed logs");
        }
        
        
        
        
        
        
        let _ = std::fs::remove_file(self.directory.join(ACTIVE_FILE));
    }
}







pub(crate) fn v3_index(
    store: &crate::storage::v3::V3Store,
    id: &str,
) -> crate::storage::v3::V3Result<SessionIndex> {
    checkpoint::load_v3(store, id).map(|restored| restored.index)
}




pub(crate) fn rebuild_v3_checkpoint(
    store: &crate::storage::v3::V3Store,
    id: &str,
) -> crate::storage::v3::V3Result<bool> {
    checkpoint::rebuild_v3(store, id)
}



pub(crate) fn replay_into(
    path: &Path,
    index: &mut SessionIndex,
    legacy: bool,
    start: u64,
) -> super::JsonlResult<u64> {
    let mut sealed = None;
    let complete = super::seglog::visit_complete_from(path, start, |offset, bytes| {
        if matches!(
            serde_json::from_slice::<Record>(bytes)?,
            Record::HistorySeal { .. }
        ) {
            sealed = Some(offset + bytes.len() as u64 + 4);
        }
        Ok(())
    })?;
    let end = sealed.unwrap_or(if legacy { complete } else { start });
    super::seglog::visit(path, start, end, |offset, bytes| {
        let record = serde_json::from_slice(bytes)?;
        if !matches!(record, Record::HistorySeal { .. }) {
            
            
            
            let body = if legacy {
                None
            } else {
                u32::try_from(bytes.len())
                    .ok()
                    .map(|len| Body::own(offset, len))
            };
            apply_record_at(index, record, body);
        }
        Ok(())
    })?;
    Ok(end)
}










pub(crate) fn replay_session(
    directory: &Path,
    session_id: &str,
) -> super::JsonlResult<SessionIndex> {
    let mut index = SessionIndex::empty(session_id);
    replay_complete(&directory.join(LEGACY_HISTORY_FILE), &mut index, 0, true)?;
    replay_complete(&directory.join(HISTORY_FILE), &mut index, 0, false)?;
    Ok(index)
}


fn replay_complete(
    path: &Path,
    index: &mut SessionIndex,
    start: u64,
    legacy: bool,
) -> super::JsonlResult<()> {
    super::seglog::visit_complete_from(path, start, |offset, bytes| {
        let record = serde_json::from_slice(bytes)?;
        if !matches!(record, Record::HistorySeal { .. }) {
            
            
            let body = if legacy {
                None
            } else {
                u32::try_from(bytes.len())
                    .ok()
                    .map(|len| Body::own(offset, len))
            };
            apply_record_at(index, record, body);
        }
        Ok(())
    })?;
    Ok(())
}

fn apply_record_at(index: &mut SessionIndex, record: Record, body: Option<Body>) {
    let mut lookup = |_: &str| None;
    let _ = index.apply_at(record, &mut lookup, body);
}

fn entity_index_kind(kind: &str) -> Option<&'static str> {
    match kind {
        "runtime.run" => Some("run"),
        "runtime.message" => Some("message"),
        "runtime.step" => Some("step"),
        "runtime.part" => Some("part"),
        "runtime.tool_call" => Some("tool"),
        "runtime.event" => Some("event"),
        "runtime.artifact" => Some("artifact"),
        "runtime.plan" => Some("plan"),
        "runtime.work" => Some("work"),
        "runtime.context" => Some("context"),
        "runtime.aux_usage" => Some("aux"),
        "runtime.thinking" => Some("thinking"),
        "runtime.compaction" => Some("compaction"),
        "runtime.permission" => Some("permission"),
        "runtime.interaction" => Some("interaction"),
        "runtime.file_change" => Some("file_change"),
        "runtime.terminal" => Some("terminal"),
        _ => None,
    }
}

fn indexed_kind(kind: &str, value: &serde_json::Value) -> Option<&'static str> {
    entity_index_kind(if kind == "runtime.tombstone" {
        value["entityKind"].as_str()?
    } else {
        kind
    })
}



fn change_collection(kind: &str, value: &serde_json::Value) -> Option<&'static str> {
    match indexed_kind(kind, value)? {
        "message" => Some("messages"),
        "run" => Some("runs"),
        "step" => Some("steps"),
        "tool" => Some("toolCalls"),
        "event" => Some("events"),
        "permission" => Some("permissions"),
        _ => None,
    }
}

fn identity_key(kind: &str, owner: &str, id: &str) -> String {
    format!("{kind}\0{owner}\0{id}")
}

fn step_text_key(object: &HistoryObject) -> Option<(String, String)> {
    if indexed_kind(&object.kind, &object.value) != Some("part")
        || object.value["kind"] != "text"
        || object.kind == "runtime.tombstone"
    {
        return None;
    }
    Some((
        object.value["stepId"].as_str()?.to_owned(),
        format!(
            "{:020}/{}",
            object.value["sequence"].as_u64().unwrap_or(0),
            object.value["id"].as_str()?
        ),
    ))
}

fn entity_order(kind: &str, value: &serde_json::Value) -> String {
    let number = match kind {
        "message" | "part" | "file_change" => value["sequence"].as_u64(),
        "plan" => value["revision"].as_u64(),
        _ => None,
    };
    if let Some(number) = number {
        return format!("0/{number:020}");
    }
    let timestamp = ["createdAt", "startedAt", "timestamp"]
        .iter()
        .find_map(|field| value[*field].as_str())
        .unwrap_or("");
    format!("1/{}", layout::hex(timestamp.as_bytes()))
}

fn order_key(kind: &str, value: &serde_json::Value, id: &str, owner: &str) -> String {
    format!("{}\0{}\0{}\0{}", kind, entity_order(kind, value), id, owner)
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntityCursor {
    pub session_id: String,
    pub kind: String,
    pub revision: u64,
    pub reverse: bool,
    pub after: String,
}

fn required_string<'a>(value: &'a serde_json::Value, key: &str) -> Result<&'a str, HistoryError> {
    value[key]
        .as_str()
        .filter(|item| !item.is_empty())
        .ok_or_else(|| HistoryError::InvalidCommand(format!("{key} is required")))
}

fn required_u64(value: &serde_json::Value, key: &str) -> Result<u64, HistoryError> {
    value[key]
        .as_u64()
        .ok_or_else(|| HistoryError::InvalidCommand(format!("{key} is required")))
}

fn validate_object_id(object_id: &str) -> Result<(), HistoryError> {
    let digest = object_id
        .strip_prefix("sha256:")
        .filter(|digest| digest.len() == 64)
        .ok_or_else(|| HistoryError::InvalidCommand("history object id is invalid".into()))?;
    if !digest.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(HistoryError::InvalidCommand(
            "history object id is invalid".into(),
        ));
    }
    Ok(())
}

fn decode_hex(value: &str) -> Result<Vec<u8>, HistoryError> {
    if value.len() % 2 != 0 {
        return Err(HistoryError::InvalidCommand("blob chunk is not hex".into()));
    }
    let mut out = Vec::with_capacity(value.len() / 2);
    for pair in value.as_bytes().chunks_exact(2) {
        let text = std::str::from_utf8(pair)
            .map_err(|_| HistoryError::InvalidCommand("blob chunk is not hex".into()))?;
        let byte = u8::from_str_radix(text, 16)
            .map_err(|_| HistoryError::InvalidCommand("blob chunk is not hex".into()))?;
        out.push(byte);
    }
    Ok(out)
}

fn encode_hex(bytes: &[u8]) -> String {
    layout::hex(bytes)
}

fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339()
}


fn io_error(error: std::io::Error) -> HistoryError {
    HistoryError::FileIo(error.to_string())
}

fn convert_io(error: crate::storage::jsonl::error::JsonlError) -> HistoryError {
    if matches!(
        error,
        crate::storage::jsonl::error::JsonlError::Runtime(
            crate::runtime::actor::RuntimeError::SessionDeleted
        )
    ) {
        return HistoryError::SessionDeleted;
    }
    HistoryError::InvalidCommand(error.to_string())
}

fn history_path(root: &Path, session_id: &str) -> Result<PathBuf, HistoryError> {
    Ok(layout::history_dir(
        &layout::session_dir(root, session_id).map_err(convert_io)?,
    ))
}
