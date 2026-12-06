

#[cfg(test)]
mod tests;

use std::collections::{BTreeMap, HashMap};

use serde_json::Value;
use std::sync::Arc;





struct Entry {
    encoded: Arc<[u8]>,
    badge: Arc<[u8]>,
}
impl Entry {
    fn new(row: Value) -> Self {
        let row = super::list_projection::summary(&row);
        let encoded = serde_json::to_vec(&row).expect("JSON value").into();
        let badge = serde_json::to_vec(&super::list_projection::badge(&row))
            .expect("JSON value")
            .into();
        Self { encoded, badge }
    }

    
    
    fn decode(&self, session_id: &str) -> Option<Value> {
        match serde_json::from_slice::<Value>(&self.encoded) {
            Ok(row) => Some(row),
            Err(error) => {
                tracing::warn!(
                    event = "storage.list_row_undecodable",
                    session_id,
                    error = %error,
                    "List index row is not decodable JSON"
                );
                None
            }
        }
    }
}

use crate::storage::background_activity::{BackgroundActivity, BackgroundActivityIndex, SessionActivityView};
use crate::storage::jsonl::record::ListRecord;


pub type ListKey = (std::cmp::Reverse<String>, String);

const PAGE_ITEMS: usize = 64;
pub(crate) const PAGE_BYTES: usize = 900 * 1024;

#[derive(Default)]
pub struct ListIndex {
    rows: BTreeMap<ListKey, Entry>,
    by_id: HashMap<String, ListKey>,
    activity: BackgroundActivityIndex,
}

impl ListIndex {
    fn apply(&mut self, row: ListRecord) {
        
        if !row.del && !row.h.is_object() {
            return;
        }
        if let Some(previous) = self.by_id.remove(&row.s) {
            self.rows.remove(&previous);
        }
        if row.del {
            self.activity.remove(&row.s);
        } else {
            self.activity.update(&row.s, BackgroundActivity::from_row(&row.s, &row.h));
            let key = (std::cmp::Reverse(row.u.clone()), row.s.clone());
            self.by_id.insert(row.s, key.clone());
            self.rows.insert(key, Entry::new(row.h));
        }
    }

    pub fn upsert(&mut self, row: ListRecord) {
        self.apply(row);
    }

    
    
    pub fn insert_cached(&mut self, row: ListRecord) {
        if !self.by_id.contains_key(&row.s) {
            self.apply(row);
        }
    }

    pub fn clear(&mut self) {
        self.rows.clear();
        self.by_id.clear();
        self.activity = BackgroundActivityIndex::default();
    }

    pub(crate) fn session_activity_json(&self, after: Option<&str>, max_bytes: usize, view: SessionActivityView) -> Vec<u8> {
        self.activity.to_json(after, max_bytes, view, |_| false)
    }

    
    
    
    pub fn page(&self, after: Option<&ListKey>, limit: usize) -> (Vec<Value>, Option<ListKey>) {
        let limit = limit.clamp(1, PAGE_ITEMS);
        let mut items = Vec::new();
        let mut bytes = 2048usize;
        let mut scanned = 0usize;
        let mut next = None;
        let start = after.map_or(std::ops::Bound::Unbounded, std::ops::Bound::Excluded);
        for (key, entry) in self.rows.range((start, std::ops::Bound::Unbounded)) {
            let cost = entry.encoded.len() + 1;
            if scanned == limit || (scanned > 0 && bytes + cost > PAGE_BYTES) {
                return (items, next);
            }
            bytes += cost;
            scanned += 1;
            next = Some(key.clone());
            if let Some(row) = entry.decode(&key.1) {
                items.push(row);
            }
        }
        let more = self
            .rows
            .keys()
            .next_back()
            .is_some_and(|last| next.as_ref().is_some_and(|next| next != last));
        (items, if more { next } else { None })
    }

    pub fn len(&self) -> usize {
        self.rows.len()
    }

    pub fn get(&self, id: &str) -> Option<Value> {
        self.by_id
            .get(id)
            .and_then(|key| self.rows.get(key))
            .and_then(|entry| entry.decode(id))
    }

    
    
    pub fn page_json(&self, after: Option<&ListKey>, badges: bool) -> Vec<u8> {
        encode_page(&self.rows, after, |_, entry| {
            Some(if badges { &entry.badge } else { &entry.encoded })
        })
    }

    
    
    
    pub fn set_recovery_required(&mut self, id: &str, required: bool) {
        let Some(key) = self.by_id.get(id) else {
            return;
        };
        let Some(entry) = self.rows.get_mut(key) else {
            return;
        };
        let Some(mut row) = entry.decode(id) else {
            return;
        };
        if !row.is_object() || row["runtimeRecoveryRequired"] == Value::Bool(required) {
            return;
        }
        row["runtimeRecoveryRequired"] = Value::Bool(required);
        entry.encoded = serde_json::to_vec(&row).expect("JSON value").into();
    }

    
    pub fn encode_cursor(key: &ListKey) -> String {
        serde_json::to_string(key).unwrap_or_default()
    }

    pub fn decode_cursor(cursor: &str) -> Option<ListKey> {
        serde_json::from_str::<ListKey>(cursor).ok()
    }
}

pub(crate) fn encode_page<'a, E>(
    rows: &'a BTreeMap<ListKey, E>,
    after: Option<&ListKey>,
    project: impl Fn(&ListKey, &'a E) -> Option<&'a [u8]>,
) -> Vec<u8> {
    let start = after.map_or(std::ops::Bound::Unbounded, std::ops::Bound::Excluded);
    let mut bytes = Vec::with_capacity(8192);
    bytes.extend_from_slice(b"{\"items\":[");
    let mut count = 0;
    let mut last = None;
    let mut more = false;
    for (key, entry) in rows.range((start, std::ops::Bound::Unbounded)) {
        let Some(row) = project(key, entry) else { continue };
        if count == PAGE_ITEMS || (count > 0 && bytes.len() + row.len() + 2048 > PAGE_BYTES) {
            more = true;
            break;
        }
        if count > 0 {
            bytes.push(b',');
        }
        bytes.extend_from_slice(row);
        count += 1;
        last = Some(key);
    }
    bytes.extend_from_slice(b"],\"next\":");
    let cursor = if more {
        last.map(ListIndex::encode_cursor)
    } else {
        None
    };
    serde_json::to_writer(&mut bytes, &cursor).expect("list cursor");
    bytes.extend_from_slice(b",\"loading\":false}");
    bytes
}
