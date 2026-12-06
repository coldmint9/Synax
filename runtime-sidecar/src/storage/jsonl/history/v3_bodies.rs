










use std::fs::File;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use parking_lot::Mutex;

use crate::storage::jsonl::portable_io::PositionedFileExt;
use crate::storage::metrics::storage_metrics;
use crate::storage::v3::{Frame, V3Store};

use super::bodies::Body;
use super::{HistoryObject, Record};



pub struct V3BodyReader {
    store: Arc<V3Store>,
    
    
    logs: Vec<PathBuf>,
    
    
    last: Mutex<Option<(String, Arc<HistoryObject>)>>,
    reads: AtomicU64,
}

impl V3BodyReader {
    
    pub fn open(store: &Arc<V3Store>, session_id: &str) -> Option<Arc<Self>> {
        let directory = store.layout().session_dir(session_id).ok()?;
        let own = store
            .layout()
            .log_dir(session_id)
            .ok()?
            .join(crate::storage::v3::line_log::LOG_FILE);
        let mut logs = vec![own];
        match crate::storage::v3::fork_base::ForkBase::load(&directory, session_id) {
            Ok(Some(base)) => {
                for index in 0..base.bases.len() {
                    
                    
                    logs.push(base.log_path(index).unwrap_or_default());
                }
            }
            Ok(None) => {}
            Err(error) => {
                tracing::warn!(
                    event = "storage.fork_base_unreadable",
                    session_id,
                    %error,
                    "Object bodies inherited from a fork base will not resolve"
                );
                return None;
            }
        }
        Some(Arc::new(Self {
            store: Arc::clone(store),
            logs,
            last: Mutex::new(None),
            reads: AtomicU64::new(0),
        }))
    }

    
    pub fn load(&self, object_id: &str, body: &Body) -> Option<Arc<HistoryObject>> {
        if let Some((cached_id, object)) = self.last.lock().as_ref()
            && cached_id == object_id
        {
            storage_metrics().bodies_hit();
            return Some(Arc::clone(object));
        }
        storage_metrics().bodies_miss();
        let file = File::open(self.logs.get(body.log as usize)?).ok()?;
        let mut bytes = vec![0u8; body.len as usize];
        file.read_exact_at(&mut bytes, body.offset).ok()?;
        let mut frame: Frame = serde_json::from_slice(&bytes).ok()?;
        
        
        self.store.restore_frame(&mut frame).ok()?;
        let record = crate::storage::v3::project::record(&frame).ok()??;
        let Record::HistoryObject(object) = record else {
            return None;
        };
        if object.object_id != object_id {
            return None;
        }
        self.reads.fetch_add(1, Ordering::Relaxed);
        storage_metrics().bodies_read(bytes.len() as u64);
        let object = Arc::new(object);
        *self.last.lock() = Some((object_id.to_owned(), Arc::clone(&object)));
        Some(object)
    }

    
    pub fn reads(&self) -> u64 {
        self.reads.load(Ordering::Relaxed)
    }
}
