



















use super::HistoryObject;
use crate::storage::cache_budget::{Access, BudgetCache, BudgetPolicy, Pressure};
use crate::storage::jsonl::{record::Record, seglog};
use crate::storage::metrics::{ResidentLayer, storage_metrics};
use parking_lot::Mutex;
use std::{
    path::{Path, PathBuf},
    sync::{
        Arc, OnceLock,
        atomic::{AtomicU64, Ordering},
    },
};










#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Body {
    pub offset: u64,
    pub len: u32,
    pub log: u32,
}

impl Body {
    
    pub fn own(offset: u64, len: u32) -> Self {
        Self {
            offset,
            len,
            log: 0,
        }
    }

    
    
    pub fn end(&self) -> Option<u64> {
        self.offset
            .checked_add(seglog::HEADER_BYTES as u64)?
            .checked_add(u64::from(self.len))
    }

    
    pub fn weight(&self) -> usize {
        seglog::HEADER_BYTES + self.len as usize
    }
}



const PROCESS_BODY_BUDGET_BYTES: usize = 256 * 1024 * 1024;


pub(crate) fn shared_budget() -> Arc<BudgetCache<Arc<HistoryObject>>> {
    static BUDGET: OnceLock<Arc<BudgetCache<Arc<HistoryObject>>>> = OnceLock::new();
    BUDGET
        .get_or_init(|| {
            let budget = Arc::new(BudgetCache::new(BudgetPolicy::new(
                PROCESS_BODY_BUDGET_BYTES,
            )));
            
            
            storage_metrics().pressure(
                Pressure::Normal,
                budget.policy().high_bytes as u64,
                budget.pin_bytes() as u64,
            );
            budget
        })
        .clone()
}


pub struct BodyReader {
    path: PathBuf,
    
    
    scope: String,
    budget: Arc<BudgetCache<Arc<HistoryObject>>>,
    
    
    last: Mutex<Option<(String, Arc<HistoryObject>)>>,
    reads: AtomicU64,
    bytes: AtomicU64,
}

impl BodyReader {
    pub fn open(path: &Path) -> Arc<Self> {
        Self::open_with_budget(path, shared_budget())
    }

    
    
    pub(crate) fn open_with_budget(
        path: &Path,
        budget: Arc<BudgetCache<Arc<HistoryObject>>>,
    ) -> Arc<Self> {
        static SCOPES: AtomicU64 = AtomicU64::new(1);
        let scope = format!("body:{}\u{1f}", SCOPES.fetch_add(1, Ordering::Relaxed));
        Arc::new(Self {
            path: path.to_path_buf(),
            scope,
            budget,
            last: Mutex::new(None),
            reads: AtomicU64::new(0),
            bytes: AtomicU64::new(0),
        })
    }

    
    pub(crate) fn key(&self, object_id: &str) -> String {
        format!("{}{object_id}", self.scope)
    }

    
    pub fn load(&self, object_id: &str, body: &Body) -> Option<Arc<HistoryObject>> {
        let key = self.key(object_id);
        if let Some(found) = self.budget.get(&key, Access::Open) {
            storage_metrics().bodies_hit();
            return Some(found);
        }
        storage_metrics().bodies_miss();
        
        if let Some((cached_id, object)) = self.last.lock().as_ref() {
            if cached_id == object_id {
                return Some(object.clone());
            }
        }
        let frame = seglog::bytes_between(&self.path, body.offset, body.end()?).ok()?;
        
        if frame.len() != seglog::HEADER_BYTES + body.len as usize {
            return None;
        }
        let declared = u32::from_le_bytes(frame.get(..seglog::HEADER_BYTES)?.try_into().ok()?);
        if declared != body.len {
            return None;
        }
        let record: Record = serde_json::from_slice(frame.get(seglog::HEADER_BYTES..)?).ok()?;
        let Record::HistoryObject(object) = record else {
            return None;
        };
        if object.object_id != object_id {
            return None;
        }
        self.reads.fetch_add(1, Ordering::Relaxed);
        self.bytes.fetch_add(frame.len() as u64, Ordering::Relaxed);
        storage_metrics().bodies_read(frame.len() as u64);
        let object = Arc::new(object);
        
        
        if self.budget.was_evicted(&key) {
            self.budget.record_body_read(frame.len() as u64);
        }
        self.budget.record_body_written(frame.len() as u64);
        let admitted = self
            .budget
            .insert(&key, object.clone(), body.weight(), Access::Open);
        
        *self.last.lock() = Some((object_id.to_owned(), object.clone()));
        if admitted {
            storage_metrics()
                .set_resident(ResidentLayer::Bodies, self.budget.resident_bytes() as u64);
        }
        Some(object)
    }

    
    pub fn reads(&self) -> u64 {
        self.reads.load(Ordering::Relaxed)
    }

    
    pub fn bytes(&self) -> u64 {
        self.bytes.load(Ordering::Relaxed)
    }

    
    
    
    
    pub fn release(&self) -> usize {
        self.last.lock().take();
        let removed = self.budget.forget_prefix(&self.scope);
        storage_metrics().set_resident(ResidentLayer::Bodies, self.budget.resident_bytes() as u64);
        removed
    }
}

impl Drop for BodyReader {
    fn drop(&mut self) {
        self.budget.forget_prefix(&self.scope);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::cache_budget::BudgetCache;
    use serde_json::json;

    fn object(id: &str) -> Arc<HistoryObject> {
        Arc::new(HistoryObject {
            object_id: id.to_owned(),
            kind: "runtime.message".into(),
            value: json!({ "id": id, "content": "body" }),
            refs: Vec::new(),
        })
    }

    fn budget(high: usize) -> Arc<BudgetCache<Arc<HistoryObject>>> {
        Arc::new(BudgetCache::new(BudgetPolicy::new(high)))
    }

    #[test]
    fn a_closed_reader_returns_only_its_own_bytes_to_the_budget() {
        let budget = budget(16 * 1024 * 1024);
        let first = BodyReader::open_with_budget(Path::new("/logs/a.history"), budget.clone());
        let second = BodyReader::open_with_budget(Path::new("/logs/b.history"), budget.clone());
        assert!(budget.insert(&first.key("m1"), object("m1"), 4_096, Access::Open));
        assert!(budget.insert(&second.key("m1"), object("m1"), 8_192, Access::Open));
        assert_eq!(budget.resident_bytes(), 4_096 + 8_192);
        assert_eq!(first.release(), 1);
        assert_eq!(
            budget.resident_bytes(),
            8_192,
            "the other session kept its body"
        );
        assert!(budget.contains(&second.key("m1")));
        
        assert_eq!(first.release(), 0);
        assert_eq!(second.release(), 1);
        assert_eq!(budget.resident_bytes(), 0);
    }

    #[test]
    fn a_scan_read_never_materializes_or_takes_residency() {
        let budget = budget(4 * 1024 * 1024);
        let reader = BodyReader::open_with_budget(Path::new("/logs/a.history"), budget.clone());
        assert!(budget.get(&reader.key("m1"), Access::Scan).is_none());
        assert!(!budget.insert(&reader.key("m1"), object("m1"), 4_096, Access::Scan));
        assert_eq!(budget.resident_bytes(), 0);
        assert_eq!(budget.stats().opens, 0, "a scan is not an open");
    }

    #[test]
    fn a_body_frame_weighs_its_header_plus_payload() {
        let body = Body {
            offset: 128,
            len: 1_024,
            log: 0,
        };
        assert_eq!(body.weight(), seglog::HEADER_BYTES + 1_024);
        assert_eq!(body.end(), Some(128 + seglog::HEADER_BYTES as u64 + 1_024));
    }
}
