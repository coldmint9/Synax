
use super::*;
use crate::storage::jsonl::portable_io::sync_directory;
use std::fs;

fn remove_directory(path: &std::path::Path) -> Result<(), HistoryError> {
    match fs::remove_dir_all(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.into()),
    }
}

impl HistoryTask {
    
    
    
    
    
    
    
    
    fn purge_v3(&self, id: &str) -> Result<(), HistoryError> {
        let Engine::V3(v3) = &self.engine else {
            return Ok(());
        };
        let store =
            crate::storage::v3::runtime_store::V3SessionStore::new(std::sync::Arc::clone(v3));
        match crate::storage::session_store_contract::SessionStore::remove(&store, id) {
            Ok(()) => Ok(()),
            
            Err(crate::storage::session_store_contract::StoreError::Io(error))
                if error.kind() == std::io::ErrorKind::NotFound =>
            {
                Ok(())
            }
            Err(error) => Err(HistoryError::FileIo(error.to_string())),
        }
    }

    pub(super) fn purge_session(&self, id: &str) -> Result<Vec<u8>, HistoryError> {
        
        
        self.purge_v3(id)?;
        let directory = layout::session_dir(self.root(), id).map_err(convert_io)?;
        let marker = layout::deletion_marker(self.root(), id);
        if marker.try_exists()? {
            let _summary_lifecycle = self.store.summary_lifecycle();
            
            
            if let Some(history) = self.sessions.peek(id) {
                let _checkpoint = history.checkpoint_lock.lock();
                let mut writer = history.lock.lock();
                writer.failed = true;
                writer.index = SessionIndex::empty(id);
                history.published.store(Arc::new(writer.index.clone()));
                history.encoded_values.lock().clear();
            }
            remove_directory(&directory)?;
            self.store.forget_deleted_session(id).map_err(convert_io)?;
            self.sessions.remove(id);
            return serialized(&serde_json::json!({"deleted":true}));
        }
        let handle = self.store.session(id).map_err(convert_io)?;
        let history = self.session(id)?;
        let _summary_lifecycle = self.store.summary_lifecycle();
        let _hot_checkpoint = handle.cell().checkpoint_lock.lock();
        let mut actor = handle.actor.lock();
        if actor.state.active_run_id.is_some()
            || actor
                .control
                .execution_lease
                .as_ref()
                .is_some_and(|lease| !lease.closed)
        {
            return Err(HistoryError::InvalidCommand(
                "Stop the session before permanently deleting it".into(),
            ));
        }
        let _history_checkpoint = history.checkpoint_lock.lock();
        let mut writer = history.lock.lock();
        let parent = marker.parent().expect("deletion marker parent");
        fs::create_dir_all(parent)?;
        fs::File::create(&marker)?.sync_all()?;
        sync_directory(parent)?;
        
        
        writer.failed = true;
        writer.index = SessionIndex::empty(id);
        history.published.store(Arc::new(writer.index.clone()));
        history.encoded_values.lock().clear();
        actor.header = crate::storage::jsonl::segment::PValue::Null;
        actor.projection = None;
        actor.events.clear();
        actor.receipts.clear();
        actor.subscribers.clear();
        handle.publish(&mut actor);
        remove_directory(&directory)?;
        sync_directory(directory.parent().expect("session shard"))?;
        self.store.forget_deleted_session(id).map_err(convert_io)?;
        self.sessions.remove(id);
        serialized(&serde_json::json!({"deleted":true}))
    }
}
