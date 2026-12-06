





























use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

use parking_lot::RwLock;
use serde_json::Value;

use crate::storage::background_activity::{BackgroundActivity, BackgroundActivityIndex, SessionActivityView};
use crate::storage::jsonl::store::{ListIndex, ListKey, list_projection};

use crate::storage::jsonl::store::list_index::encode_page;
#[cfg(test)]
use crate::storage::jsonl::store::list_index::PAGE_BYTES;

use super::SessionMeta;
use super::layout::V3Layout;
use super::row_cache;
use super::session::V3Store;



const LOAD_WORKERS: usize = 8;

const PARALLEL_FROM: usize = 32;



struct Entry {
    encoded: Arc<[u8]>,
    badge: Option<Box<[u8]>>,
    rev: u32,
    pending: bool,
    unavailable: Option<String>,
    activity: BackgroundActivity,
}

impl Entry {
    fn from_row(id: &str, row: &Value, encoded: Arc<[u8]>, rev: u32) -> (ListKey, Self) {
        let updated_at = row["updatedAt"].as_str().unwrap_or_default().to_owned();
        let key = (std::cmp::Reverse(updated_at), id.to_owned());
        let badge = row.is_object().then(|| {
            serde_json::to_vec(&list_projection::badge(row))
                .expect("badge JSON")
                .into_boxed_slice()
        });
        let entry = Self {
            encoded,
            badge,
            rev,
            pending: false,
            unavailable: None,
            activity: BackgroundActivity::from_row(id, row),
        };
        (key, entry)
    }
}

#[derive(Default)]
struct Inner {
    rows: BTreeMap<ListKey, Entry>,
    by_id: HashMap<String, ListKey>,
    loaded: bool,
    activity: BackgroundActivityIndex,
}

impl Inner {
    fn row(&self, id: &str) -> Option<&Entry> {
        self.rows.get(self.by_id.get(id)?)
    }

    fn row_mut(&mut self, id: &str) -> Option<&mut Entry> {
        self.rows.get_mut(self.by_id.get(id)?)
    }

    fn insert(&mut self, key: ListKey, mut entry: Entry) {
        self.activity.update(&key.1, std::mem::take(&mut entry.activity));
        if let Some(previous) = self.by_id.insert(key.1.clone(), key.clone()) {
            self.rows.remove(&previous);
        }
        self.rows.insert(key, entry);
    }

    fn remove(&mut self, id: &str) {
        if let Some(previous) = self.by_id.remove(id) {
            self.rows.remove(&previous);
        }
        self.activity.remove(id);
    }
}



#[derive(Default)]
pub struct V3ListIndex {
    inner: RwLock<Inner>,
}

impl V3ListIndex {
    
    
    
    
    
    
    
    
    
    pub fn load(&self, store: &V3Store) {
        #[cfg(test)]
        load_gate::wait();
        let layout = store.layout();
        
        
        let ids: Vec<String> = list_session_ids(layout)
            .into_iter()
            .filter(|id| !store.is_fenced(id))
            .collect();
        let mut built: Vec<(ListKey, Entry)> = Vec::with_capacity(ids.len());
        if ids.len() < PARALLEL_FROM {
            built.extend(ids.iter().filter_map(|id| entry_for(layout, id)));
        } else {
            let chunk = ids.len().div_ceil(LOAD_WORKERS);
            let mut parts: Vec<Vec<(ListKey, Entry)>> = std::thread::scope(|scope| {
                let workers: Vec<_> = ids
                    .chunks(chunk)
                    .map(|chunk| {
                        scope.spawn(move || {
                            chunk
                                .iter()
                                .filter_map(|id| entry_for(layout, id))
                                .collect::<Vec<_>>()
                        })
                    })
                    .collect();
                workers
                    .into_iter()
                    .map(|worker| worker.join().expect("v3 list index loader panicked"))
                    .collect()
            });
            for part in &mut parts {
                built.append(part);
            }
        }
        let mut inner = self.inner.write();
        for (key, entry) in built {
            let id = &key.1;
            if store.is_removed(id) {
                continue;
            }
            if let Some(existing) = inner.row(id) {
                let supersedes = entry.rev > existing.rev
                    || entry.rev == existing.rev && existing.pending && !entry.pending;
                if !supersedes {
                    continue;
                }
            }
            inner.insert(key, entry);
        }
        inner.loaded = true;
    }

    
    pub fn is_ready(&self) -> bool {
        self.inner.read().loaded
    }

    
    
    pub fn upsert(&self, id: &str, encoded: Arc<[u8]>, rev: u32) {
        let row = decode_row(id, &encoded).unwrap_or_default();
        let (key, entry) = Entry::from_row(id, &row, encoded, rev);
        let mut inner = self.inner.write();
        if inner.row(id).is_some_and(|row| row.rev > rev) {
            return;
        }
        inner.insert(key, entry);
    }

    pub fn remove(&self, id: &str) {
        self.inner.write().remove(id);
    }

    
    
    
    
    
    pub fn mark_unavailable(&self, id: &str, kind: &str) {
        let mut inner = self.inner.write();
        if let Some(entry) = inner.row_mut(id) {
            entry.unavailable = Some(kind.to_owned());
            inner.activity.remove(id);
        }
    }

    
    
    
    
    
    
    
    pub fn reset_from_meta(&self, meta: &SessionMeta) {
        let mut inner = self.inner.write();
        inner.remove(&meta.id);
        let Some((key, entry)) = entry_from_meta(meta) else {
            
            return;
        };
        inner.insert(key, entry);
    }

    
    
    
    
    
    pub fn unavailable_ids(&self) -> Vec<(String, String)> {
        let inner = self.inner.read();
        let mut out: Vec<_> = inner.rows.iter()
            .filter_map(|(key, entry)| entry.unavailable.as_ref().map(|kind| (key.1.clone(), kind.clone())))
            .collect();
        out.sort();
        out
    }

    
    pub fn pending(&self) -> Vec<String> {
        let inner = self.inner.read();
        let mut pending: Vec<_> = inner.rows.iter()
            .filter(|(_, entry)| entry.pending)
            .map(|(key, _)| key.1.clone())
            .collect();
        pending.sort();
        pending
    }

    
    
    
    
    
    
    
    pub fn summary(&self, id: &str) -> Option<Value> {
        let inner = self.inner.read();
        let entry = inner.row(id)?;
        if entry.pending {
            return None;
        }
        decode_row(id, &entry.encoded)
    }

    pub fn len(&self) -> usize {
        self.inner.read().rows.len()
    }

    
    
    
    pub fn resident_bytes(&self) -> u64 {
        let inner = self.inner.read();
        inner
            .rows
            .iter()
            .map(|((changed_at, id), entry)| {
                let badge_bytes = entry.badge.as_deref().map_or(0, <[u8]>::len);
                (entry.encoded.len() + badge_bytes + changed_at.0.len() + id.len()) as u64
            })
            .sum()
    }

    
    
    pub fn set_recovery_required(&self, id: &str, required: bool) {
        let mut inner = self.inner.write();
        let Some(entry) = inner.row_mut(id) else {
            return;
        };
        let Some(mut row) = decode_row(id, &entry.encoded) else {
            return;
        };
        if row["runtimeRecoveryRequired"] == Value::Bool(required) {
            return;
        }
        row["runtimeRecoveryRequired"] = Value::Bool(required);
        entry.encoded = serde_json::to_vec(&row).expect("JSON value").into();
    }

    pub fn clear(&self) {
        let mut inner = self.inner.write();
        inner.rows.clear();
        inner.by_id.clear();
        inner.activity = BackgroundActivityIndex::default();
        inner.loaded = true;
    }

    pub(super) fn session_activity_json(
        &self,
        after: Option<&str>,
        max_bytes: usize,
        view: SessionActivityView,
        removed: impl Fn(&str) -> bool,
    ) -> Vec<u8> {
        self.inner.read().activity.to_json(after, max_bytes, view, removed)
    }

    
    
    
    
    pub fn page(
        &self,
        after: Option<&str>,
        badges: bool,
        removed: &dyn Fn(&str) -> bool,
    ) -> Vec<u8> {
        let cursor = after.and_then(ListIndex::decode_cursor);
        encode_page(&self.inner.read().rows, cursor.as_ref(), |key, entry| {
            if removed(&key.1) {
                None
            } else if badges {
                entry.badge.as_deref()
            } else {
                Some(&entry.encoded)
            }
        })
    }
}







#[cfg(test)]
pub(crate) mod load_gate {
    use std::sync::{Condvar, Mutex};

    static OPEN: Mutex<bool> = Mutex::new(true);
    static RELEASED: Condvar = Condvar::new();

    fn open() -> std::sync::MutexGuard<'static, bool> {
        OPEN.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub(crate) struct Hold(());

    impl Drop for Hold {
        fn drop(&mut self) {
            *open() = true;
            RELEASED.notify_all();
        }
    }

    
    pub(crate) fn hold() -> Hold {
        *open() = false;
        Hold(())
    }

    pub(crate) fn wait() {
        let mut open = open();
        while !*open {
            open = RELEASED
                .wait(open)
                .unwrap_or_else(|poisoned| poisoned.into_inner());
        }
    }
}






fn list_session_ids(layout: &V3Layout) -> Vec<String> {
    let sessions = layout.sessions();
    let shards = match std::fs::read_dir(&sessions) {
        Ok(shards) => shards,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Vec::new(),
        Err(error) => {
            tracing::warn!(
                event = "storage.list_index_unreadable",
                root = %sessions.display(),
                %error,
                "could not list the v3 session shards"
            );
            return Vec::new();
        }
    };
    let mut ids: Vec<String> = crate::storage::jsonl::layout::session_directories(shards)
        .filter_map(|entry| {
            let id = entry.file_name().into_string().ok()?;
            (!id.starts_with('.')).then_some(id)
        })
        .collect();
    ids.sort();
    ids
}


fn entry_for(layout: &V3Layout, id: &str) -> Option<(ListKey, Entry)> {
    let meta = match row_cache::read(layout, id) {
        Ok(Some(meta)) => meta,
        
        
        Ok(None) if row_cache::log_exists(layout, id) => SessionMeta::new(id),
        Ok(None) => return None,
        Err(error) => {
            if row_cache::log_exists(layout, id) {
                tracing::warn!(
                    event = "storage.list_index_row_unreadable",
                    session_id = id,
                    error = %error,
                    "rebuilding a session whose row cache could not be read"
                );
                SessionMeta::new(id)
            } else {
                tracing::warn!(
                    event = "storage.list_index_row_unreadable",
                    session_id = id,
                    error = %error,
                    "skipping an unreadable session meta while loading the list index"
                );
                return None;
            }
        }
    };
    entry_from_meta(&meta)
}

fn entry_from_meta(meta: &SessionMeta) -> Option<(ListKey, Entry)> {
    
    
    
    
    if meta.projects_no_row() {
        return None;
    }
    if meta.row_is_fresh()
        && let Some(raw) = meta.row.as_deref()
    {
        let encoded: Arc<[u8]> = Arc::from(raw.get().as_bytes());
        let row = decode_row(&meta.id, &encoded).unwrap_or_default();
        let (key, mut entry) = Entry::from_row(&meta.id, &row, encoded, meta.rev);
        
        
        entry.unavailable = row["unavailable"]["kind"].as_str().map(str::to_owned);
        return Some((key, entry));
    }
    let row = placeholder(meta);
    let encoded = serde_json::to_vec(&row).expect("placeholder row").into();
    let (key, mut entry) = Entry::from_row(&meta.id, &row, encoded, meta.rev);
    
    entry.pending = true;
    Some((key, entry))
}











fn placeholder(meta: &SessionMeta) -> Value {
    if let Some(raw) = meta.row.as_deref()
        && let Ok(Value::Object(mut row)) = serde_json::from_str::<Value>(raw.get())
    {
        row.insert("pending".into(), Value::Bool(true));
        
        
        if meta.updated_at.is_some() {
            row.insert("updatedAt".into(), Value::String(updated_at_text(meta)));
        }
        if let Some(title) = &meta.title {
            row.entry("title".to_owned())
                .or_insert_with(|| Value::String(title.clone()));
        }
        return Value::Object(row);
    }
    let mut row = serde_json::Map::new();
    row.insert("id".into(), Value::String(meta.id.clone()));
    if let Some(title) = &meta.title {
        row.insert("title".into(), Value::String(title.clone()));
    }
    row.insert("updatedAt".into(), Value::String(updated_at_text(meta)));
    row.insert("pending".into(), Value::Bool(true));
    Value::Object(row)
}






fn updated_at_text(meta: &SessionMeta) -> String {
    let Some(at) = meta.updated_at else {
        return String::new();
    };
    
    let millis = if at.abs() < 100_000_000_000 {
        at * 1000
    } else {
        at
    };
    chrono::DateTime::from_timestamp_millis(millis)
        .map(|at| at.to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
        .unwrap_or_default()
}

fn decode_row(session_id: &str, encoded: &[u8]) -> Option<Value> {
    match serde_json::from_slice(encoded) {
        Ok(row) => Some(row),
        Err(error) => {
            tracing::warn!(
                event = "storage.list_row_undecodable",
                session_id,
                error = %error,
                "v3 list index row is not decodable JSON"
            );
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use serde_json::json;
    use tempfile::TempDir;

    use super::*;
    use crate::storage::jsonl::record::ListRecord;
    use crate::storage::v3::SessionMeta;
    use crate::storage::v3::layout::V3Layout;
    use crate::storage::v3::session::frame_reads;
    use crate::storage::v3::session::test_support::test_store;

    fn layout() -> (TempDir, V3Layout) {
        let root = TempDir::new().expect("temp root");
        let layout = V3Layout::new(root.path().join("v3"));
        layout.prepare().expect("prepare");
        (root, layout)
    }

    
    
    fn write_meta(layout: &V3Layout, id: &str, rev: u32, updated_at: i64, row: Option<Value>) {
        let path = row_cache::path(layout, id).expect("meta path");
        std::fs::create_dir_all(path.parent().expect("dir")).expect("session dir");
        let mut meta = SessionMeta::new(id);
        meta.rev = rev;
        meta.updated_at = Some(updated_at);
        meta.title = Some(format!("title of {id}"));
        if let Some(row) = row {
            meta.row = Some(serde_json::value::to_raw_value(&row).expect("raw row"));
            meta.row_rev = rev;
        }
        std::fs::write(path, serde_json::to_vec(&meta).expect("meta json")).expect("write meta");
    }

    
    
    fn write_no_row_meta(layout: &V3Layout, id: &str, rev: u32, updated_at: i64) {
        let path = row_cache::path(layout, id).expect("meta path");
        std::fs::create_dir_all(path.parent().expect("dir")).expect("session dir");
        let mut meta = SessionMeta::new(id);
        meta.rev = rev;
        meta.updated_at = Some(updated_at);
        meta.title = Some(format!("title of {id}"));
        meta.extra.insert(
            crate::storage::v3::import::NO_ROW_REV.to_owned(),
            json!(rev),
        );
        std::fs::write(path, serde_json::to_vec(&meta).expect("meta json")).expect("write meta");
    }

    
    
    fn write_all(layout: &V3Layout, rows: &[(String, u32, i64, Option<Value>)]) {
        let chunk = rows.len().div_ceil(8).max(1);
        std::thread::scope(|scope| {
            for chunk in rows.chunks(chunk) {
                scope.spawn(move || {
                    for (id, rev, at, row) in chunk {
                        write_meta(layout, id, *rev, *at, row.clone());
                    }
                });
            }
        });
    }

    
    fn committed_row(id: &str, updated_at: &str) -> Value {
        json!({
            "id": id,
            "projectId": format!("p-{id}"),
            "status": "queued",
            "title": format!("title of {id}"),
            "updatedAt": updated_at,
        })
    }

    fn updated_at(index: i64) -> String {
        let mut meta = SessionMeta::new("s");
        meta.updated_at = Some(1_700_000_000 + index);
        updated_at_text(&meta)
    }

    fn next_of(page: &[u8]) -> Option<String> {
        let value: Value = serde_json::from_slice(page).expect("page json");
        value["next"].as_str().map(str::to_owned)
    }

    fn ids_of(page: &[u8]) -> Vec<String> {
        let value: Value = serde_json::from_slice(page).expect("page json");
        value["items"]
            .as_array()
            .expect("items")
            .iter()
            .map(|row| row["id"].as_str().expect("id").to_owned())
            .collect()
    }

    
    fn all_ids(index: &V3ListIndex) -> Vec<String> {
        let mut ids = Vec::new();
        let mut cursor = None;
        loop {
            let page = index.page(cursor.as_deref(), false, &|_| false);
            ids.extend(ids_of(&page));
            match next_of(&page) {
                Some(next) => cursor = Some(next),
                None => break,
            }
        }
        ids
    }

    #[test]
    fn a_thousand_sessions_load_and_page_in_order() {
        let (_root, layout) = layout();
        let store = test_store(layout.root());
        let mut pending = Vec::new();
        let mut rows = Vec::with_capacity(1000);
        for step in 0..1000 {
            let id = format!("ars-{step:04}");
            let at = 1_700_000_000 + step;
            let row = (step % 3 == 0).then(|| committed_row(&id, &updated_at(step)));
            if row.is_none() {
                pending.push(id.clone());
            }
            rows.push((id, 1, at, row));
        }
        write_all(&layout, &rows);
        let index = V3ListIndex::default();
        index.load(&store);
        assert!(index.is_ready());
        assert_eq!(index.len(), 1000);
        assert_eq!(index.pending(), pending, "only the rows that are missing");

        
        let ids = all_ids(&index);
        assert_eq!(ids.len(), 1000, "every session is paged out once");
        let mut expected: Vec<String> = (0..1000).map(|step| format!("ars-{step:04}")).collect();
        expected.reverse();
        assert_eq!(ids, expected);

        
        
        let first_page: Value =
            serde_json::from_slice(&index.page(None, false, &|_| false)).expect("first page");
        let items = first_page["items"].as_array().expect("items");
        assert_eq!(items[0]["id"], json!("ars-0999"));
        assert_eq!(items[0]["projectId"], json!("p-ars-0999"));
        assert!(items[0].get("pending").is_none());
        let placeholder = items
            .iter()
            .find(|row| row["id"] == json!("ars-0998"))
            .expect("the missing-row session is listed");
        assert_eq!(placeholder["pending"], json!(true));
        assert_eq!(placeholder["title"], json!("title of ars-0998"));
        assert_eq!(placeholder["updatedAt"], json!(updated_at(998)));
        assert!(placeholder.get("projectId").is_none());
    }

    #[test]
    fn an_upsert_moves_the_row_to_its_new_position() {
        let (_root, layout) = layout();
        let store = test_store(layout.root());
        for (step, id) in ["a", "b", "c"].iter().enumerate() {
            write_meta(
                &layout,
                id,
                1,
                1_700_000_000 + step as i64,
                Some(committed_row(id, &updated_at(step as i64))),
            );
        }
        let index = V3ListIndex::default();
        index.load(&store);
        assert_eq!(all_ids(&index), vec!["c", "b", "a"]);

        let renamed = committed_row("a", &updated_at(9));
        index.upsert(
            "a",
            Arc::from(serde_json::to_vec(&renamed).expect("row")),
            2,
        );
        assert_eq!(all_ids(&index), vec!["a", "c", "b"]);
        assert_eq!(
            index.summary("a").expect("row")["updatedAt"],
            json!(updated_at(9))
        );

        
        index.upsert(
            "a",
            Arc::from(serde_json::to_vec(&committed_row("a", &updated_at(0))).expect("row")),
            1,
        );
        assert_eq!(
            index.summary("a").expect("row")["updatedAt"],
            json!(updated_at(9))
        );
        assert_eq!(all_ids(&index), vec!["a", "c", "b"]);
    }

    #[test]
    fn background_activity_reads_only_live_ids_and_tracks_lifecycle() {
        let (_root, layout) = layout();
        let store = test_store(layout.root());
        let index = V3ListIndex::default();

        let id = "active";
        let row = json!({
            "id": id, "status": "completed",
            "sessionMetadata": {
                "backgroundTaskWatch": {
                    "sessionId": id, "runId": "run", "processId": "process", "nextStep": "",
                    "workId": null, "planRevision": null, "executionId": null,
                },
                "superGraph": { "phase": "done", "nodes": [{ "status": "waiting_input" }] },
            },
        });
        let encoded = |row: &Value| -> Arc<[u8]> { serde_json::to_vec(row).unwrap().into() };
        write_meta(&layout, id, 1, 1_700_000_000, Some(row.clone()));
        index.load(&store);

        let read = |expected: Value, visited: usize| {
            let calls = std::cell::Cell::new(0);
            let snapshot = index.session_activity_json(None, 900 * 1024, SessionActivityView::Sidebar, |_| {
                calls.set(calls.get() + 1);
                false
            });
            assert_eq!(serde_json::from_slice::<Value>(&snapshot).unwrap(), expected);
            assert_eq!(calls.get(), visited);
        };
        let active = json!({ "sessionIds": [id], "superSessionIds": [id] });
        let empty = json!({ "sessionIds": [], "superSessionIds": [] });
        read(active.clone(), 1);

        for n in 0..10_000 {
            let idle_id = format!("idle-{n}");
            index.upsert(&idle_id, encoded(&json!({ "id": idle_id, "status": "completed" })), 1);
        }
        assert_eq!(index.len(), 10_001);
        read(active.clone(), 1);

        let mut inactive = row.clone();
        inactive["sessionMetadata"]["archivedAt"] = json!("archived");
        index.upsert(id, encoded(&inactive), 2);
        index.upsert(id, encoded(&row), 1); 
        read(empty.clone(), 0);
        index.upsert(id, encoded(&row), 3);
        read(active.clone(), 1);
        index.mark_unavailable(id, "corrupt");
        read(empty.clone(), 0);
        index.upsert(id, encoded(&row), 4);
        assert_eq!(
            serde_json::from_slice::<Value>(&index.session_activity_json(None, 900 * 1024, SessionActivityView::Sidebar, |_| true)).unwrap(),
            empty
        );
        index.remove(id);
        read(empty, 0);
    }

    #[test]
    fn background_activity_cursor_pages_only_active_ids() {
        let index = V3ListIndex::default();
        for id in ["active-a", "active-z"] {
            let row = json!({
                "id": id, "status": "completed",
                "sessionMetadata": { "superGraph": { "phase": "running" } },
            });
            index.upsert(id, serde_json::to_vec(&row).unwrap().into(), 1);
        }
        let read = |after| {
            serde_json::from_slice::<Value>(&index.session_activity_json(after, 200, SessionActivityView::Sidebar, |_| false))
                .unwrap()
        };
        assert_eq!(
            read(None),
            json!({ "sessionIds": [], "superSessionIds": ["active-a"], "next": "active-a" })
        );
        assert_eq!(
            read(Some("active-a")),
            json!({ "sessionIds": [], "superSessionIds": ["active-z"] })
        );
    }

    
    
    #[test]
    fn a_fresh_index_is_not_ready_until_its_load_finishes() {
        let (_root, layout) = layout();
        let store = test_store(layout.root());
        let index = V3ListIndex::default();
        assert!(!index.is_ready());
        index.load(&store);
        assert!(index.is_ready());
    }

    #[test]
    fn a_missing_row_is_a_pending_placeholder() {
        let (_root, layout) = layout();
        let store = test_store(layout.root());
        write_meta(&layout, "only", 3, 1_700_000_000, None);
        let index = V3ListIndex::default();
        index.load(&store);
        assert_eq!(index.pending(), vec!["only".to_owned()]);
        assert!(
            index.summary("only").is_none(),
            "a placeholder is not the session's committed summary"
        );
        let page: Value = serde_json::from_slice(&index.page(None, false, &|_| false)).expect("page");
        assert_eq!(
            page["items"],
            json!([{
                "id": "only",
                "title": "title of only",
                "updatedAt": updated_at(0),
                "pending": true,
            }])
        );

        
        let row = committed_row("only", &updated_at(0));
        index.upsert("only", Arc::from(serde_json::to_vec(&row).expect("row")), 4);
        assert!(index.pending().is_empty());
        assert_eq!(
            index.summary("only").expect("row")["projectId"],
            json!("p-only")
        );
        let page: Value = serde_json::from_slice(&index.page(None, false, &|_| false)).expect("page");
        assert_eq!(page["items"][0]["projectId"], json!("p-only"));
    }

    
    
    
    
    #[test]
    fn a_stale_row_keeps_the_identity_the_project_filter_needs() {
        let (_root, layout) = layout();
        let store = test_store(layout.root());
        let path = row_cache::path(&layout, "stale").expect("meta path");
        std::fs::create_dir_all(path.parent().expect("session dir")).expect("create dir");
        let mut meta = SessionMeta::new("stale");
        meta.rev = 7;
        meta.updated_at = Some(1_700_000_007);
        meta.title = Some("title of stale".to_owned());
        meta.row = Some(
            serde_json::value::to_raw_value(&json!({
                "id": "stale",
                "projectId": "p-stale",
                "title": "title of stale",
                "createdAt": "2026-01-01T00:00:00.000Z",
                "updatedAt": updated_at(0),
                "status": "running",
            }))
            .expect("row"),
        );
        meta.row_rev = 4;
        std::fs::write(&path, serde_json::to_vec(&meta).expect("meta json")).expect("write meta");

        let index = V3ListIndex::default();
        index.load(&store);
        assert_eq!(index.pending(), vec!["stale".to_owned()]);
        let page: Value =
            serde_json::from_slice(&index.page(None, false, &|_| false)).expect("page");
        let row = &page["items"][0];
        assert_eq!(row["id"], json!("stale"));
        assert_eq!(row["projectId"], json!("p-stale"));
        assert_eq!(row["createdAt"], json!("2026-01-01T00:00:00.000Z"));
        assert_eq!(row["pending"], json!(true));
        assert_eq!(
            row["updatedAt"],
            json!(updated_at(7)),
            "the placeholder carries the latest commit time"
        );
    }

    
    
    
    #[test]
    fn a_session_that_projects_no_row_is_not_listed_and_not_pending() {
        let (_root, layout) = layout();
        let store = test_store(layout.root());
        write_no_row_meta(&layout, "asset:asset_pseudo", 4, 1_700_000_000);
        write_meta(
            &layout,
            "runtime",
            1,
            1_700_000_001,
            Some(committed_row("runtime", &updated_at(1))),
        );

        let index = V3ListIndex::default();
        index.load(&store);
        assert_eq!(index.len(), 1, "only the session with a row is listed");
        assert_eq!(all_ids(&index), vec!["runtime"]);
        assert!(
            index.pending().is_empty(),
            "the pseudo-session is not a pending placeholder"
        );
        assert!(
            index.summary("asset:asset_pseudo").is_none(),
            "a session with no row has no committed summary"
        );
        let page: Value = serde_json::from_slice(&index.page(None, false, &|_| false)).expect("page");
        assert_eq!(
            page["items"].as_array().expect("items").len(),
            1,
            "a default page carries no pseudo-session row"
        );
    }

    
    #[test]
    fn serving_a_page_never_reads_frames() {
        let (_root, layout) = layout();
        let store = test_store(layout.root());
        write_meta(
            &layout,
            "fresh",
            1,
            1_700_000_000,
            Some(committed_row("fresh", &updated_at(0))),
        );
        write_meta(&layout, "pending", 1, 1_700_000_001, None);
        let index = V3ListIndex::default();
        index.load(&store);
        frame_reads::take();
        let page = index.page(None, false, &|_| false);
        assert_eq!(ids_of(&page), vec!["pending", "fresh"]);
        assert_eq!(frame_reads::take(), 0, "a page never replays a session");
    }

    
    
    #[test]
    fn pages_are_byte_identical_to_the_jsonl_index() {
        let (_root, layout) = layout();
        let store = test_store(layout.root());
        let mut reference = ListIndex::default();
        let mut rows = Vec::with_capacity(140);
        let removed = |id: &str| matches!(id, "row-139" | "row-138" | "row-075" | "row-000");
        for step in 0..140 {
            let id = format!("row-{step:03}");
            let row = (step % 4 != 0).then(|| committed_row(&id, &updated_at(step)));
            rows.push((id.clone(), 1, 1_700_000_000 + step, row.clone()));
            if removed(&id) {
                continue;
            }
            let header = row.unwrap_or_else(|| {
                json!({
                    "id": id,
                    "title": format!("title of {id}"),
                    "updatedAt": updated_at(step),
                    "pending": true,
                })
            });
            reference.upsert(ListRecord {
                s: id,
                u: updated_at(step),
                h: header,
                del: false,
            });
        }
        write_all(&layout, &rows);
        let index = V3ListIndex::default();
        index.load(&store);

        for badges in [false, true] {
            let mut cursor = None;
            let mut pages = 0;
            loop {
                let expected = reference.page_json(
                    cursor
                        .as_deref()
                        .and_then(ListIndex::decode_cursor)
                        .as_ref(),
                    badges,
                );
                let actual = index.page(cursor.as_deref(), badges, &removed);
                assert_eq!(
                    String::from_utf8(actual.clone()).expect("utf8"),
                    String::from_utf8(expected).expect("utf8"),
                    "page {pages} of the {} view differs",
                    if badges { "badge" } else { "row" }
                );
                pages += 1;
                match next_of(&actual) {
                    Some(next) => cursor = Some(next),
                    None => break,
                }
            }
            assert!(pages > 1, "the walk crosses a page boundary");
        }
    }

    #[test]
    fn badges_use_the_projected_row_size_for_paging() {
        let index = V3ListIndex::default();
        let mut large_title = committed_row("large-title", &updated_at(3));
        large_title["title"] = json!("x".repeat(PAGE_BYTES));
        let mut large_badge = committed_row("large-badge", &updated_at(2));
        large_badge["blockedReason"] = json!("x".repeat(PAGE_BYTES));
        for row in [
            committed_row("first", &updated_at(4)),
            large_title,
            large_badge,
            committed_row("last", &updated_at(1)),
        ] {
            let id = row["id"].as_str().expect("id");
            index.upsert(id, serde_json::to_vec(&row).expect("row").into(), 1);
        }

        let first = index.page(None, true, &|_| false);
        assert_eq!(ids_of(&first), ["first", "large-title"]);
        let cursor = next_of(&first).expect("first cursor");
        let second = index.page(Some(&cursor), true, &|_| false);
        assert_eq!(ids_of(&second), ["large-badge"]);
        let cursor = next_of(&second).expect("second cursor");
        let third = index.page(Some(&cursor), true, &|_| false);
        assert_eq!(ids_of(&third), ["last"]);
        assert_eq!(next_of(&third), None);
    }

    
    
    #[test]
    fn a_repair_resets_the_entry_to_the_placeholder_its_meta_describes() {
        let index = V3ListIndex::default();
        let id = "ars_repaired";
        let stale = serde_json::to_vec(&committed_row(id, "2026-11-17T00:00:00Z")).expect("row");
        index.upsert(id, Arc::from(stale), 9);
        index.mark_unavailable(id, "corrupt");
        assert!(index.summary(id).is_some());

        let mut repaired = SessionMeta::new(id);
        repaired.rev = 2;
        repaired.title = Some("kept title".to_owned());
        repaired.updated_at = Some(1_700_000_000);
        index.reset_from_meta(&repaired);

        assert!(
            index.summary(id).is_none(),
            "a placeholder is not a committed summary"
        );
        assert_eq!(index.pending(), vec![id.to_owned()]);
        let page = index.page(None, false, &|_| false);
        let page: Value = serde_json::from_slice(&page).expect("page json");
        assert_eq!(page["items"][0]["pending"], json!(true));
        assert_eq!(page["items"][0]["title"], json!("kept title"));
    }
}
