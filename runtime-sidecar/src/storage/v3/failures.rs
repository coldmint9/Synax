




















use parking_lot::Mutex;
use std::{
    collections::{HashMap, HashSet},
    time::{Duration, Instant},
};






pub(crate) const RETRY_AFTER: Duration = Duration::from_secs(30);


pub(crate) const LOG_WINDOW: Duration = Duration::from_secs(10 * 60);


const MAX_ENTRIES: usize = 256;





pub(crate) const UNKNOWN_COVERAGE: u64 = u64::MAX;


#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Parked {
    pub(crate) kind: String,
    pub(crate) detail: String,
}

struct Failure {
    kind: String,
    detail: String,
    at: Instant,
}



struct LogWindow {
    at: Instant,
    suppressed: u64,
}

#[derive(Default)]
struct Inner {
    entries: HashMap<(String, u64), Failure>,
    
    
    suspects: HashSet<String>,
    logged: HashMap<(String, String), LogWindow>,
}

#[derive(Default)]
pub(crate) struct Failures {
    inner: Mutex<Inner>,
}

impl Failures {
    
    
    pub(crate) fn knows(&self, id: &str) -> bool {
        self.inner.lock().suspects.contains(id)
    }

    
    
    
    pub(crate) fn check(&self, id: &str, covered: u64, now: Instant) -> Option<Parked> {
        let mut inner = self.inner.lock();
        let key = (id.to_owned(), covered);
        let Some(failure) = inner.entries.get(&key) else {
            
            
            
            inner.entries.retain(|(entry, _), _| entry != id);
            inner.suspects.remove(id);
            return None;
        };
        if now.saturating_duration_since(failure.at) < RETRY_AFTER {
            return Some(Parked {
                kind: failure.kind.clone(),
                detail: failure.detail.clone(),
            });
        }
        inner.entries.remove(&key);
        if !inner.entries.keys().any(|(entry, _)| entry == id) {
            inner.suspects.remove(id);
        }
        None
    }

    
    pub(crate) fn park(&self, id: &str, covered: u64, kind: &str, detail: &str, now: Instant) {
        let mut inner = self.inner.lock();
        
        
        inner.entries.retain(|(entry, _), _| entry != id);
        if inner.entries.len() >= MAX_ENTRIES {
            inner
                .entries
                .retain(|_, failure| now.saturating_duration_since(failure.at) < RETRY_AFTER);
            if inner.entries.len() >= MAX_ENTRIES {
                return;
            }
        }
        inner.entries.insert(
            (id.to_owned(), covered),
            Failure {
                kind: kind.to_owned(),
                detail: detail.to_owned(),
                at: now,
            },
        );
        inner.suspects.insert(id.to_owned());
        let repeats = inner.note_corruption(id, kind, now);
        drop(inner);
        if let Some(repeats) = repeats {
            tracing::error!(
                event = "storage.corrupt",
                session_id = %id,
                kind,
                repeats,
                detail,
                "session log cannot be replayed; refusing reads until it changes"
            );
        }
    }

    
    pub(crate) fn unavailable(&self) -> Vec<(String, String)> {
        let inner = self.inner.lock();
        let mut rows: Vec<(String, String)> = inner
            .entries
            .iter()
            .map(|((id, _), failure)| (id.clone(), failure.kind.clone()))
            .collect();
        rows.sort();
        rows
    }

    
    pub(crate) fn forget(&self, id: &str) {
        let mut inner = self.inner.lock();
        inner.entries.retain(|(entry, _), _| entry != id);
        inner.suspects.remove(id);
    }

    pub(crate) fn clear(&self) {
        let mut inner = self.inner.lock();
        inner.entries.clear();
        inner.suspects.clear();
        inner.logged.clear();
    }
}

impl Inner {
    
    
    fn note_corruption(&mut self, id: &str, kind: &str, now: Instant) -> Option<u64> {
        let key = (id.to_owned(), kind.to_owned());
        match self.logged.get_mut(&key) {
            Some(window) if now.saturating_duration_since(window.at) < LOG_WINDOW => {
                window.suppressed = window.suppressed.saturating_add(1);
                None
            }
            Some(window) => {
                let repeats = window.suppressed;
                *window = LogWindow {
                    at: now,
                    suppressed: 0,
                };
                Some(repeats)
            }
            None => {
                if self.logged.len() >= MAX_ENTRIES {
                    self.logged
                        .retain(|_, window| now.saturating_duration_since(window.at) < LOG_WINDOW);
                }
                self.logged.insert(
                    key,
                    LogWindow {
                        at: now,
                        suppressed: 0,
                    },
                );
                Some(0)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn start() -> Instant {
        Instant::now()
    }

    #[test]
    fn a_failure_is_reused_for_the_same_coverage() {
        let failures = Failures::default();
        let now = start();
        failures.park("s", 128, "corrupt", "torn block", now);

        let parked = failures
            .check("s", 128, now)
            .expect("same coverage still parked");
        assert_eq!(parked.kind, "corrupt");
        assert_eq!(parked.detail, "torn block");
        assert!(failures.check("other", 128, now).is_none());
    }

    #[test]
    fn a_write_that_moves_the_coverage_invalidates_the_failure() {
        let failures = Failures::default();
        let now = start();
        failures.park("s", 128, "blob_missing", "blob missing: abc", now);

        
        assert!(failures.check("s", 256, now).is_none());
        assert!(
            !failures.knows("s"),
            "the entry is dropped when it is spent"
        );
    }

    #[test]
    fn a_failure_is_retried_after_the_window() {
        let failures = Failures::default();
        let now = start();
        failures.park("s", 128, "corrupt", "torn block", now);
        assert!(
            failures
                .check("s", 128, now + RETRY_AFTER - Duration::from_millis(1))
                .is_some()
        );
        assert!(failures.check("s", 128, now + RETRY_AFTER).is_none());
    }

    #[test]
    fn corruption_is_logged_once_per_window_and_carries_the_suppressed_count() {
        let failures = Failures::default();
        let now = start();
        let mut inner = failures.inner.lock();
        
        assert_eq!(inner.note_corruption("s", "corrupt", now), Some(0));
        
        assert_eq!(
            inner.note_corruption("s", "corrupt", now + Duration::from_secs(60)),
            None
        );
        assert_eq!(
            inner.note_corruption("s", "corrupt", now + LOG_WINDOW - Duration::from_secs(1)),
            None
        );
        
        assert_eq!(
            inner.note_corruption("s", "corrupt", now + LOG_WINDOW),
            Some(2)
        );
        
        assert_eq!(inner.note_corruption("s", "blob_missing", now), Some(0));
        assert_eq!(inner.note_corruption("other", "corrupt", now), Some(0));
    }

    #[test]
    fn forgetting_and_clearing_drop_the_registry() {
        let failures = Failures::default();
        let now = start();
        failures.park("a", 1, "corrupt", "a", now);
        failures.park("b", 1, "corrupt", "b", now);
        assert_eq!(failures.unavailable().len(), 2);

        failures.forget("a");
        assert!(failures.check("a", 1, now).is_none());
        assert_eq!(failures.unavailable(), vec![("b".into(), "corrupt".into())]);

        failures.clear();
        assert!(!failures.knows("b"));
        assert!(failures.unavailable().is_empty());
    }
}
