










use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

static FORK_PROGRESS: OnceLock<Mutex<HashMap<String, Value>>> = OnceLock::new();

fn progress_map() -> &'static Mutex<HashMap<String, Value>> {
    FORK_PROGRESS.get_or_init(|| Mutex::new(HashMap::new()))
}


pub(crate) fn fork_progress(target_id: &str) -> Option<Value> {
    progress_map().lock().ok()?.get(target_id).cloned()
}

pub(crate) fn clear_progress(target_id: &str) {
    if let Ok(mut map) = progress_map().lock() {
        map.remove(target_id);
    }
}



pub(crate) struct Progress<'a> {
    target_id: &'a str,
    total: u64,
    stage: &'static str,
    done: u64,
    records: u64,
    floor: u64,
    ceiling: u64,
    started: Instant,
    last_percent: u64,
    last_at: Instant,
}

impl<'a> Progress<'a> {
    pub(crate) fn new(target_id: &'a str, total: u64) -> Self {
        let mut progress = Self {
            target_id,
            total,
            stage: "scan",
            done: 0,
            records: 0,
            floor: 0,
            ceiling: 45,
            started: Instant::now(),
            last_percent: u64::MAX,
            last_at: Instant::now(),
        };
        progress.publish();
        progress
    }

    
    
    pub(crate) fn phase(&mut self, stage: &'static str, floor: u64, ceiling: u64) {
        self.stage = stage;
        self.done = 0;
        self.floor = floor;
        self.ceiling = ceiling;
        self.last_percent = u64::MAX;
        self.publish();
    }

    pub(crate) fn stage(&mut self, stage: &'static str, done: u64) {
        self.stage = stage;
        self.done = done;
        self.last_percent = u64::MAX;
        self.publish();
    }

    pub(crate) fn advance(&mut self, done: u64, records: u64) {
        self.done = done;
        self.records = records;
        let percent = self.percent();
        if percent == self.last_percent && self.last_at.elapsed().as_millis() < 200 {
            return;
        }
        self.publish();
    }

    
    
    pub(crate) fn percent(&self) -> u64 {
        let ratio = if self.total == 0 {
            1.0
        } else {
            (self.done as f64 / self.total as f64).min(1.0)
        };
        let span = self.ceiling.saturating_sub(self.floor);
        (self.floor + (ratio * span as f64) as u64).min(self.ceiling)
    }

    fn publish(&mut self) {
        self.last_percent = self.percent();
        self.last_at = Instant::now();
        if let Ok(mut map) = progress_map().lock() {
            map.insert(
                self.target_id.to_owned(),
                json!({
                    "stage": self.stage,
                    "percent": self.last_percent,
                    "bytes": self.done,
                    "total": self.total,
                    "records": self.records,
                    "elapsedMs": self.started.elapsed().as_millis() as u64,
                }),
            );
        }
    }
}
