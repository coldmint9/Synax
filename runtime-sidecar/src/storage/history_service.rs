











use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use crate::storage::jsonl::history::{HistoryError, HistoryOps, SessionIndex};


pub type HistoryFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;


pub trait HistoryService: Send + Sync {
    
    fn command_async<'a>(
        &'a self,
        session_id: String,
        request_id: String,
        operation: String,
        payload: Vec<u8>,
    ) -> HistoryFuture<'a, Result<Vec<u8>, HistoryError>>;

    
    
    fn compacted_index(
        &self,
        _session_id: &str,
    ) -> Result<Option<Arc<SessionIndex>>, HistoryError> {
        Ok(None)
    }

    
    
    fn over_capacity(&self) -> bool;

    
    fn evict_idle(&self) -> usize;

    
    fn clear_cache_for_tests(&self);
}

impl HistoryService for HistoryOps {
    fn compacted_index(&self, session_id: &str) -> Result<Option<Arc<SessionIndex>>, HistoryError> {
        HistoryOps::compacted_index(self, session_id)
    }

    fn command_async<'a>(
        &'a self,
        session_id: String,
        request_id: String,
        operation: String,
        payload: Vec<u8>,
    ) -> HistoryFuture<'a, Result<Vec<u8>, HistoryError>> {
        Box::pin(async move {
            HistoryOps::command_async(self, session_id, request_id, operation, payload).await
        })
    }

    fn over_capacity(&self) -> bool {
        HistoryOps::over_capacity(self)
    }

    fn evict_idle(&self) -> usize {
        HistoryOps::evict_idle(self)
    }

    fn clear_cache_for_tests(&self) {
        HistoryOps::clear_cache_for_tests(self)
    }
}
