



































use std::any::Any;
use std::path::Path;
use std::pin::Pin;

use futures_util::future::Future;
use serde_json::Value;

use crate::storage::jsonl::error::JsonlResult;
use crate::storage::jsonl::record::ListRecord;
use crate::storage::jsonl::session::SessionHandle;
use crate::storage::jsonl::store::JsonlStore;
use crate::storage::session_store_contract::StoreEngine;




pub trait RuntimeRoot: Send + Sync {
    
    fn engine(&self) -> StoreEngine;

    
    fn root(&self) -> &Path;

    
    
    
    
    
    fn session(&self, session_id: &str) -> JsonlResult<SessionHandle>;

    
    fn session_exists(&self, session_id: &str) -> bool;

    
    fn session_summary(&self, session_id: &str) -> JsonlResult<Option<Value>>;

    
    
    
    
    fn list_page_json(&self, after: Option<&str>, badges: bool) -> Vec<u8>;

    
    fn session_activity_json(&self, after: Option<&str>, max_bytes: usize, view: super::background_activity::SessionActivityView) -> Vec<u8>;

    
    fn update_list(&self, row: ListRecord) -> JsonlResult<()>;

    
    
    
    
    
    
    
    
    
    fn register_created(&self, _session_id: &str, _session: &Value) -> JsonlResult<()> {
        Ok(())
    }

    
    
    
    
    
    
    fn created_session(&self, _session_id: &str) -> JsonlResult<Option<Value>> {
        Ok(None)
    }

    
    fn set_recovery_required(&self, session_id: &str, required: bool);

    
    
    fn unavailable_sessions(&self) -> Vec<(String, String)>;

    
    fn index_ready(&self) -> Result<bool, String>;

    
    fn wait_for_index_scan(&self) -> Pin<Box<dyn Future<Output = ()> + Send + '_>>;

    
    fn evict_idle(&self) -> usize;

    
    fn flush(&self) -> JsonlResult<()>;

    
    fn flush_for_shutdown(&self, stopped_at_ms: u64) -> JsonlResult<()>;

    
    fn flush_session(&self, session_id: &str) -> JsonlResult<()>;

    
    fn flush_process_leases(&self, session_id: &str) -> JsonlResult<()>;

    
    fn reset_all(&self) -> JsonlResult<()>;

    
    
    
    
    fn as_any(&self) -> &dyn Any;

}




impl RuntimeRoot for JsonlStore {
    fn engine(&self) -> StoreEngine {
        StoreEngine::Jsonl
    }

    fn root(&self) -> &Path {
        JsonlStore::root(self)
    }

    fn session(&self, session_id: &str) -> JsonlResult<SessionHandle> {
        JsonlStore::session(self, session_id)
    }

    fn session_exists(&self, session_id: &str) -> bool {
        JsonlStore::session_exists(self, session_id)
    }

    fn session_summary(&self, session_id: &str) -> JsonlResult<Option<Value>> {
        JsonlStore::session_summary(self, session_id)
    }

    fn list_page_json(&self, after: Option<&str>, badges: bool) -> Vec<u8> {
        let cursor = after.and_then(crate::storage::jsonl::store::ListIndex::decode_cursor);
        self.list()
            .read()
            .page_json(cursor.as_ref(), badges)
    }

    fn session_activity_json(&self, after: Option<&str>, max_bytes: usize, view: super::background_activity::SessionActivityView) -> Vec<u8> {
        self.list().read().session_activity_json(after, max_bytes, view)
    }

    fn update_list(&self, row: ListRecord) -> JsonlResult<()> {
        JsonlStore::update_list(self, row)
    }

    fn set_recovery_required(&self, session_id: &str, required: bool) {
        self.list()
            .write()
            .set_recovery_required(session_id, required);
    }

    fn unavailable_sessions(&self) -> Vec<(String, String)> {
        JsonlStore::unavailable_sessions(self)
    }

    fn index_ready(&self) -> Result<bool, String> {
        JsonlStore::index_ready(self)
    }

    fn wait_for_index_scan(&self) -> Pin<Box<dyn Future<Output = ()> + Send + '_>> {
        Box::pin(JsonlStore::wait_for_index_scan(self))
    }

    fn evict_idle(&self) -> usize {
        JsonlStore::evict_idle(self)
    }

    fn flush(&self) -> JsonlResult<()> {
        JsonlStore::flush(self)
    }

    fn flush_for_shutdown(&self, stopped_at_ms: u64) -> JsonlResult<()> {
        JsonlStore::flush_for_shutdown(self, stopped_at_ms)
    }

    fn flush_session(&self, session_id: &str) -> JsonlResult<()> {
        JsonlStore::flush_session(self, session_id)
    }

    fn flush_process_leases(&self, session_id: &str) -> JsonlResult<()> {
        JsonlStore::flush_process_leases(self, session_id)
    }

    fn reset_all(&self) -> JsonlResult<()> {
        JsonlStore::reset_all(self)
    }

    fn as_any(&self) -> &dyn Any {
        self
    }


}
