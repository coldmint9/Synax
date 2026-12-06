








use super::{HistorySession, wire::HistoryError};
use crate::storage::metrics::storage_metrics;
use crate::storage::session_cache::SessionCache;
use parking_lot::Mutex;
use std::{
    collections::HashMap,
    sync::Arc,
    time::{Duration, Instant},
};



const SECOND_CHANCE: Duration = Duration::from_secs(60);

#[derive(Default)]
pub(super) struct HistoryCache {
    conversations: SessionCache<Arc<HistorySession>>,
    metadata: SessionCache<Arc<HistorySession>>,
    
    recently_evicted: Mutex<HashMap<String, Instant>>,
}






fn release_bodies(session: &Arc<HistorySession>) {
    if let Some(reader) = session.read().reader.clone() {
        reader.release();
    }
}

impl HistoryCache {
    fn partition(&self, id: &str) -> &SessionCache<Arc<HistorySession>> {
        if id.starts_with("metadata:") {
            &self.metadata
        } else {
            &self.conversations
        }
    }

    pub fn get_or_try_init(
        &self,
        id: &str,
        open: impl FnOnce() -> Result<Arc<HistorySession>, HistoryError>,
    ) -> Result<Arc<HistorySession>, HistoryError> {
        let cache = self.partition(id);
        let resident = cache.peek(id).is_some();
        storage_metrics().history_access(resident);
        if !resident && self.take_reopen(id) {
            
            storage_metrics().history_evictions(0, 1);
        }
        cache.get_or_try_init(id, open)
    }

    
    
    fn take_reopen(&self, id: &str) -> bool {
        let mut evicted = self.recently_evicted.lock();
        let now = Instant::now();
        evicted.retain(|_, at| now.saturating_duration_since(*at) <= SECOND_CHANCE);
        evicted.remove(id).is_some()
    }

    fn remember_eviction(&self, id: &str) {
        self.recently_evicted
            .lock()
            .insert(id.to_owned(), Instant::now());
    }

    pub fn peek(&self, id: &str) -> Option<Arc<HistorySession>> {
        self.partition(id).peek(id)
    }

    pub fn remove(&self, id: &str) {
        if let Some(session) = self.peek(id) {
            release_bodies(&session);
        }
        self.partition(id).remove(id);
    }

    
    
    pub fn conversations_len(&self) -> usize {
        self.conversations.len()
    }

    pub fn clear(&self) {
        for session in self
            .conversations
            .values()
            .iter()
            .chain(self.metadata.values().iter())
        {
            release_bodies(session);
        }
        self.conversations.clear();
        self.metadata.clear();
    }

    pub fn evict(
        &self,
        capacity: usize,
        idle: Duration,
        mut release: impl FnMut(&Arc<HistorySession>) -> bool,
    ) -> usize {
        
        
        let mut release_and_return_bodies = |session: &Arc<HistorySession>| {
            if !release(session) {
                return false;
            }
            self.remember_eviction(session.session_id());
            release_bodies(session);
            true
        };
        let removed = self
            .conversations
            .evict(capacity, idle, &mut release_and_return_bodies)
            + self.metadata.evict(
                if capacity == 0 { 0 } else { 32 },
                idle,
                &mut release_and_return_bodies,
            );
        if removed > 0 {
            storage_metrics().history_evictions(removed as u64, 0);
        }
        removed
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::cache_budget::{Access, BudgetCache, BudgetPolicy};
    use crate::storage::jsonl::history::HistoryObject;
    use serde_json::json;

    #[test]
    fn metadata_reads_do_not_evict_recent_conversations() {
        let root = std::env::temp_dir().join(format!("history-cache-{}", uuid::Uuid::new_v4()));
        let cache = HistoryCache::default();
        let conversation = cache
            .get_or_try_init("s", || HistorySession::open(&root, "s").map(Arc::new))
            .unwrap();
        let identity = Arc::downgrade(&conversation);
        drop(conversation);
        for i in 0..20 {
            let id = format!("metadata:scope-{i}");
            cache
                .get_or_try_init(&id, || {
                    HistorySession::open(&root, &format!("scope-{i}")).map(Arc::new)
                })
                .unwrap();
            cache.evict(4, Duration::from_secs(300), |session| {
                Arc::strong_count(session) == 1
            });
        }
        assert!(identity.upgrade().is_some());
        assert_eq!(
            cache.evict(0, Duration::ZERO, |session| Arc::strong_count(session) == 1),
            21
        );
        assert!(identity.upgrade().is_none());
        drop(cache);
        std::fs::remove_dir_all(root).unwrap();
    }

    
    
    #[test]
    fn releasing_a_reader_returns_its_bodies_to_the_shared_budget() {
        let budget = Arc::new(BudgetCache::new(BudgetPolicy::new(8 * 1024 * 1024)));
        let reader = crate::storage::jsonl::history::bodies::BodyReader::open_with_budget(
            std::path::Path::new("/logs/s.history"),
            budget.clone(),
        );
        let object = Arc::new(HistoryObject {
            object_id: "m1".into(),
            kind: "runtime.message".into(),
            value: json!({ "id": "m1" }),
            refs: Vec::new(),
        });
        
        
        assert!(budget.insert(&reader.key("m1"), object, 4_096, Access::Open));
        assert!(budget.resident_bytes() > 0);
        assert_eq!(reader.release(), 1);
        assert_eq!(budget.resident_bytes(), 0);
    }
}
