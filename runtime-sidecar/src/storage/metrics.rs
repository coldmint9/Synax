










use crate::storage::cache_budget::{MIB, Pressure, scaled_budget};
use crate::storage::jsonl::store::JsonlStore;
use std::sync::{
    OnceLock,
    atomic::{AtomicU64, Ordering},
};


#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ResidentBytes {
    pub total: u64,
    
    pub history: u64,
    
    pub bodies: u64,
    
    pub snapshots: u64,
    
    pub list: u64,
    
    pub hot: u64,
    
    pub blobs: u64,
    
    
    pub v3_handles: u64,
    
    
    pub v3_list: u64,
    
    
    
    
    
    
    pub v3_history: u64,
}


#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct CacheCounters {
    pub history_hit: u64,
    pub history_miss: u64,
    pub history_evict: u64,
    pub history_reopen: u64,
    pub bodies_hit: u64,
    pub bodies_miss: u64,
    pub bodies_read: u64,
    pub bodies_bytes: u64,
    pub list_rows: u64,
    pub list_bytes: u64,
    pub blobs_hit: u64,
    pub blobs_miss: u64,
}


#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PressureSample {
    pub level: Pressure,
    pub budget: u64,
    pub pin: u64,
}

impl Default for PressureSample {
    fn default() -> Self {
        Self {
            level: Pressure::Normal,
            budget: 0,
            pin: 0,
        }
    }
}


#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct StorageSnapshot {
    pub resident: ResidentBytes,
    pub cache: CacheCounters,
    pub pressure: PressureSample,
}

impl StorageSnapshot {
    
    pub fn resident_row(&self) -> String {
        let r = self.resident;
        format!(
            "storage.resident_bytes total={} history={} bodies={} snapshots={} list={} hot={} blobs={} v3_handles={} v3_list={} v3_history={}",
            r.total,
            r.history,
            r.bodies,
            r.snapshots,
            r.list,
            r.hot,
            r.blobs,
            r.v3_handles,
            r.v3_list,
            r.v3_history
        )
    }

    
    pub fn cache_row(&self) -> String {
        let c = self.cache;
        format!(
            "storage.cache_stats history{{hit={},miss={},evict={},reopen={}}} bodies{{hit={},miss={},read={},bytes={}}} list{{rows={},bytes={}}} blobs{{hit={},miss={}}}",
            c.history_hit,
            c.history_miss,
            c.history_evict,
            c.history_reopen,
            c.bodies_hit,
            c.bodies_miss,
            c.bodies_read,
            c.bodies_bytes,
            c.list_rows,
            c.list_bytes,
            c.blobs_hit,
            c.blobs_miss
        )
    }

    
    pub fn pressure_row(&self) -> String {
        format!(
            "storage.pressure level={} budget={} pin={}",
            self.pressure.level.as_str(),
            self.pressure.budget,
            self.pressure.pin
        )
    }

    
    pub fn rows(&self) -> [String; 3] {
        [
            self.resident_row(),
            self.cache_row(),
            self.pressure_row(),
        ]
    }
}











#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct V3Sample {
    pub handles: u64,
    pub list: u64,
    
    pub lists: u64,
    
    pub replays: u64,
    
    pub rebuilds: u64,
    
    pub rebuild_replays: u64,
}





pub fn list_replays_row(lists: u64, replays: u64) -> String {
    format!("storage.list_replays lists={lists} replays={replays}")
}






pub fn rebuild_replays_row(visits: u64, replays: u64) -> String {
    format!("storage.rebuild_replays visits={visits} replays={replays}")
}





#[derive(Debug, Default)]
pub struct StorageMetrics {
    history_bytes: AtomicU64,
    bodies_bytes: AtomicU64,
    snapshots_bytes: AtomicU64,
    list_bytes: AtomicU64,
    hot_bytes: AtomicU64,
    blobs_bytes: AtomicU64,
    v3_handles_bytes: AtomicU64,
    v3_list_bytes: AtomicU64,
    v3_history_bytes: AtomicU64,
    history_hit: AtomicU64,
    history_miss: AtomicU64,
    history_evict: AtomicU64,
    history_reopen: AtomicU64,
    bodies_hit: AtomicU64,
    bodies_miss: AtomicU64,
    bodies_read: AtomicU64,
    bodies_read_bytes: AtomicU64,
    list_rows: AtomicU64,
    list_row_bytes: AtomicU64,
    blobs_hit: AtomicU64,
    blobs_miss: AtomicU64,
    budget: AtomicU64,
    pin: AtomicU64,
    level: AtomicU64,
}


pub fn storage_metrics() -> &'static StorageMetrics {
    static METRICS: OnceLock<StorageMetrics> = OnceLock::new();
    METRICS.get_or_init(StorageMetrics::default)
}

fn level_code(level: Pressure) -> u64 {
    match level {
        Pressure::Normal => 0,
        Pressure::Warning => 1,
        Pressure::Critical => 2,
    }
}

impl StorageMetrics {
    
    
    pub fn set_resident(&self, layer: ResidentLayer, bytes: u64) {
        let slot = match layer {
            ResidentLayer::History => &self.history_bytes,
            ResidentLayer::Bodies => &self.bodies_bytes,
            ResidentLayer::Snapshots => &self.snapshots_bytes,
            ResidentLayer::List => &self.list_bytes,
            ResidentLayer::Hot => &self.hot_bytes,
            ResidentLayer::Blobs => &self.blobs_bytes,
            ResidentLayer::V3Handles => &self.v3_handles_bytes,
            ResidentLayer::V3List => &self.v3_list_bytes,
            ResidentLayer::V3History => &self.v3_history_bytes,
        };
        slot.store(bytes, Ordering::Relaxed);
    }

    pub fn bodies_hit(&self) {
        self.bodies_hit.fetch_add(1, Ordering::Relaxed);
    }

    pub fn bodies_miss(&self) {
        self.bodies_miss.fetch_add(1, Ordering::Relaxed);
    }

    
    pub fn bodies_read(&self, bytes: u64) {
        self.bodies_read.fetch_add(1, Ordering::Relaxed);
        self.bodies_read_bytes
            .fetch_add(bytes, Ordering::Relaxed);
    }

    
    pub fn history_access(&self, hit: bool) {
        let slot = if hit {
            &self.history_hit
        } else {
            &self.history_miss
        };
        slot.fetch_add(1, Ordering::Relaxed);
    }

    pub fn history_accesses(&self, hits: u64, misses: u64) {
        self.history_hit.fetch_add(hits, Ordering::Relaxed);
        self.history_miss.fetch_add(misses, Ordering::Relaxed);
    }

    
    
    pub fn history_evictions(&self, evicted: u64, reopened: u64) {
        self.history_evict.fetch_add(evicted, Ordering::Relaxed);
        self.history_reopen.fetch_add(reopened, Ordering::Relaxed);
    }

    
    pub fn list_page(&self, rows: u64, bytes: u64) {
        self.list_rows.fetch_add(rows, Ordering::Relaxed);
        self.list_row_bytes.fetch_add(bytes, Ordering::Relaxed);
    }

    pub fn blob_access(&self, hit: bool) {
        let slot = if hit { &self.blobs_hit } else { &self.blobs_miss };
        slot.fetch_add(1, Ordering::Relaxed);
    }

    
    pub fn pressure(&self, level: Pressure, budget: u64, pin: u64) {
        self.level.store(level_code(level), Ordering::Relaxed);
        self.budget.store(budget, Ordering::Relaxed);
        self.pin.store(pin, Ordering::Relaxed);
    }

    pub fn snapshot(&self) -> StorageSnapshot {
        let history = self.history_bytes.load(Ordering::Relaxed);
        let bodies = self.bodies_bytes.load(Ordering::Relaxed);
        let snapshots = self.snapshots_bytes.load(Ordering::Relaxed);
        let list = self.list_bytes.load(Ordering::Relaxed);
        let hot = self.hot_bytes.load(Ordering::Relaxed);
        let blobs = self.blobs_bytes.load(Ordering::Relaxed);
        let v3_handles = self.v3_handles_bytes.load(Ordering::Relaxed);
        let v3_list = self.v3_list_bytes.load(Ordering::Relaxed);
        let v3_history = self.v3_history_bytes.load(Ordering::Relaxed);
        StorageSnapshot {
            resident: ResidentBytes {
                total: history
                    .saturating_add(bodies)
                    .saturating_add(snapshots)
                    .saturating_add(list)
                    .saturating_add(hot)
                    .saturating_add(blobs)
                    .saturating_add(v3_handles)
                    .saturating_add(v3_list)
                    .saturating_add(v3_history),
                history,
                bodies,
                snapshots,
                list,
                hot,
                blobs,
                v3_handles,
                v3_list,
                v3_history,
            },
            cache: CacheCounters {
                history_hit: self.history_hit.load(Ordering::Relaxed),
                history_miss: self.history_miss.load(Ordering::Relaxed),
                history_evict: self.history_evict.load(Ordering::Relaxed),
                history_reopen: self.history_reopen.load(Ordering::Relaxed),
                bodies_hit: self.bodies_hit.load(Ordering::Relaxed),
                bodies_miss: self.bodies_miss.load(Ordering::Relaxed),
                bodies_read: self.bodies_read.load(Ordering::Relaxed),
                bodies_bytes: self.bodies_read_bytes.load(Ordering::Relaxed),
                list_rows: self.list_rows.load(Ordering::Relaxed),
                list_bytes: self.list_row_bytes.load(Ordering::Relaxed),
                blobs_hit: self.blobs_hit.load(Ordering::Relaxed),
                blobs_miss: self.blobs_miss.load(Ordering::Relaxed),
            },
            pressure: PressureSample {
                level: match self.level.load(Ordering::Relaxed) {
                    2 => Pressure::Critical,
                    1 => Pressure::Warning,
                    _ => Pressure::Normal,
                },
                budget: self.budget.load(Ordering::Relaxed),
                pin: self.pin.load(Ordering::Relaxed),
            },
        }
    }

    
    
    
    
    
    
    
    pub fn emit(&self) {
        for row in self.snapshot().rows() {
            log_row(&row);
        }
    }

    
    
    
    
    
    pub fn emit_list_replays(&self, lists: u64, replays: u64) {
        log_row(&list_replays_row(lists, replays));
    }

    
    pub fn emit_rebuild_replays(&self, visits: u64, replays: u64) {
        log_row(&rebuild_replays_row(visits, replays));
    }
}



fn log_row(row: &str) {
    if tracing::enabled!(target: "storage", tracing::Level::INFO) {
        tracing::info!(target: "storage", "{row}");
    } else {
        tracing::info!(channel = "storage", "{row}");
    }
}









pub fn sample_and_emit(store: &JsonlStore, v3: V3Sample) {
    let metrics = storage_metrics();
    metrics.sample(store);
    metrics.set_resident(ResidentLayer::V3Handles, v3.handles);
    metrics.set_resident(ResidentLayer::V3List, v3.list);
    metrics.sample_pressure();
    metrics.emit();
    metrics.emit_list_replays(v3.lists, v3.replays);
    metrics.emit_rebuild_replays(v3.rebuilds, v3.rebuild_replays);
}

impl StorageMetrics {
    
    
    
    
    
    
    pub fn sample(&self, store: &JsonlStore) {
        let list_bytes = store.list().read().page_json(None, false).len() as u64;
        self.set_resident(ResidentLayer::List, list_bytes);
        
        
        self.set_resident(ResidentLayer::Hot, store.cached_sessions() as u64);
    }

    
    
    pub fn observe_pressure(&self, level: Pressure, physical_mb: u64) -> PressureSample {
        let pin = self.pin.load(Ordering::Relaxed);
        let budget = if physical_mb == 0 {
            
            
            self.budget.load(Ordering::Relaxed)
        } else {
            scaled_budget(level, physical_mb, pin)
        };
        self.pressure(level, budget, pin);
        PressureSample { level, budget, pin }
    }

    
    
    pub fn sample_pressure(&self) -> PressureSample {
        let level = probe_level().unwrap_or(Pressure::Normal);
        self.observe_pressure(level, probe_physical_mb().unwrap_or(0))
    }
}


fn physical_mb(bytes: u64) -> u64 {
    bytes / MIB
}





fn parse_macos_pressure(raw: &str) -> Option<Pressure> {
    Some(match raw.trim().parse::<u64>().ok()? {
        2 => Pressure::Warning,
        4 => Pressure::Critical,
        _ => Pressure::Normal,
    })
}




#[cfg(any(target_os = "linux", test))]
fn pressure_from_available(available_kb: u64, total_kb: u64) -> Pressure {
    if total_kb == 0 {
        return Pressure::Normal;
    }
    match available_kb.saturating_mul(100) / total_kb {
        25.. => Pressure::Normal,
        10..=24 => Pressure::Warning,
        _ => Pressure::Critical,
    }
}


#[cfg(any(target_os = "linux", test))]
fn parse_meminfo(raw: &str) -> Option<(u64, u64)> {
    let mut available = None;
    let mut total = None;
    for line in raw.lines() {
        let Some((key, rest)) = line.split_once(':') else {
            continue;
        };
        let value = rest
            .split_whitespace()
            .next()
            .and_then(|value| value.parse::<u64>().ok());
        match (key, value) {
            ("MemTotal", Some(value)) => total = Some(value),
            ("MemAvailable", Some(value)) => available = Some(value),
            _ => {}
        }
    }
    Some((available?, total?))
}

#[cfg(target_os = "macos")]
fn sysctl(name: &str) -> Option<String> {
    let output = std::process::Command::new("sysctl")
        .arg("-n")
        .arg(name)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    String::from_utf8(output.stdout).ok()
}

#[cfg(target_os = "macos")]
fn probe_level() -> Option<Pressure> {
    parse_macos_pressure(&sysctl("kern.memorystatus_vm_pressure_level")?)
}

#[cfg(target_os = "macos")]
fn probe_physical_mb() -> Option<u64> {
    let bytes = sysctl("hw.memsize")?.trim().parse::<u64>().ok()?;
    Some(physical_mb(bytes))
}

#[cfg(target_os = "linux")]
fn meminfo() -> Option<(u64, u64)> {
    parse_meminfo(&std::fs::read_to_string("/proc/meminfo").ok()?)
}

#[cfg(target_os = "linux")]
fn probe_level() -> Option<Pressure> {
    let (available, total) = meminfo()?;
    Some(pressure_from_available(available, total))
}

#[cfg(target_os = "linux")]
fn probe_physical_mb() -> Option<u64> {
    let (_, total_kb) = meminfo()?;
    Some(total_kb / 1024)
}


#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn probe_level() -> Option<Pressure> {
    None
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn probe_physical_mb() -> Option<u64> {
    None
}


#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ResidentLayer {
    History,
    Bodies,
    Snapshots,
    List,
    Hot,
    Blobs,
    
    V3Handles,
    
    V3List,
    
    V3History,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rows_keep_the_design_field_names_and_order() {
        let metrics = StorageMetrics::default();
        metrics.set_resident(ResidentLayer::History, 1_024);
        metrics.set_resident(ResidentLayer::Bodies, 2_048);
        metrics.set_resident(ResidentLayer::Snapshots, 4_096);
        metrics.set_resident(ResidentLayer::List, 512);
        metrics.set_resident(ResidentLayer::Hot, 256);
        metrics.set_resident(ResidentLayer::Blobs, 65_536);
        metrics.set_resident(ResidentLayer::V3Handles, 8_192);
        metrics.set_resident(ResidentLayer::V3List, 1_024);
        metrics.set_resident(ResidentLayer::V3History, 2_048);
        metrics.history_accesses(7, 3);
        metrics.history_evictions(2, 1);
        metrics.bodies_hit();
        metrics.bodies_miss();
        metrics.bodies_read(4_096);
        metrics.list_page(40, 8_192);
        metrics.blob_access(true);
        metrics.pressure(Pressure::Warning, 256 * 1024 * 1024, 16 * 1024 * 1024);
        let snapshot = metrics.snapshot();
        assert_eq!(
            snapshot.resident.total,
            1_024 + 2_048 + 4_096 + 512 + 256 + 65_536 + 8_192 + 1_024 + 2_048
        );
        assert_eq!(
            snapshot.rows(),
            [
                "storage.resident_bytes total=84736 history=1024 bodies=2048 snapshots=4096 list=512 hot=256 blobs=65536 v3_handles=8192 v3_list=1024 v3_history=2048".to_string(),
                "storage.cache_stats history{hit=7,miss=3,evict=2,reopen=1} bodies{hit=1,miss=1,read=1,bytes=4096} list{rows=40,bytes=8192} blobs{hit=1,miss=0}".to_string(),
                "storage.pressure level=warning budget=268435456 pin=16777216".to_string(),
            ]
        );
        
        for field in [
            "storage.resident_bytes total=",
            " history=",
            " bodies=",
            " snapshots=",
            " list=",
            " hot=",
            " blobs=",
            " v3_handles=",
            " v3_list=",
            " v3_history=",
            "storage.cache_stats history{hit=",
            ",miss=",
            ",evict=",
            ",reopen=",
            "} bodies{hit=",
            ",read=",
            ",bytes=",
            "} list{rows=",
            "} blobs{hit=",
            "storage.pressure level=",
            " budget=",
            " pin=",
        ] {
            assert!(
                snapshot.rows().iter().any(|row| row.contains(field)),
                "missing {field:?}"
            );
        }
    }

    
    
    #[test]
    fn the_list_replay_row_carries_both_numbers() {
        assert_eq!(
            list_replays_row(12, 0),
            "storage.list_replays lists=12 replays=0"
        );
        assert_eq!(
            list_replays_row(0, 0),
            "storage.list_replays lists=0 replays=0"
        );
        
        let v3 = V3Sample {
            lists: 4,
            replays: 1,
            ..Default::default()
        };
        assert_eq!((v3.lists, v3.replays), (4, 1));
    }

    #[test]
    fn pressure_levels_come_from_the_os_readings() {
        assert_eq!(parse_macos_pressure("1\n"), Some(Pressure::Normal));
        assert_eq!(parse_macos_pressure("2"), Some(Pressure::Warning));
        assert_eq!(parse_macos_pressure("4"), Some(Pressure::Critical));
        
        assert_eq!(parse_macos_pressure("7"), Some(Pressure::Normal));
        assert_eq!(parse_macos_pressure(""), None);

        let meminfo = "MemTotal:       32768000 kB\nMemFree:  1 kB\nMemAvailable:   24000000 kB\n";
        assert_eq!(parse_meminfo(meminfo), Some((24_000_000, 32_768_000)));
        assert_eq!(parse_meminfo("MemTotal: 10 kB\n"), None);
        assert_eq!(pressure_from_available(24_000_000, 32_768_000), Pressure::Normal);
        assert_eq!(pressure_from_available(6_000_000, 32_768_000), Pressure::Warning);
        assert_eq!(pressure_from_available(1_000_000, 32_768_000), Pressure::Critical);
        assert_eq!(pressure_from_available(0, 0), Pressure::Normal);
    }

    #[test]
    fn the_budget_halves_per_pressure_step_and_never_drops_below_the_pin_set() {
        
        
        let physical = physical_mb(24 * 1024 * MIB);
        assert_eq!(physical, 24 * 1024);
        assert_eq!(scaled_budget(Pressure::Normal, physical, 0), 512 * MIB);
        assert_eq!(scaled_budget(Pressure::Warning, physical, 0), 256 * MIB);
        assert_eq!(scaled_budget(Pressure::Critical, physical, 0), 128 * MIB);

        let metrics = StorageMetrics::default();
        metrics.pressure(Pressure::Normal, 512 * MIB, 200 * MIB);
        let sample = metrics.observe_pressure(Pressure::Critical, physical);
        assert_eq!(sample.level, Pressure::Critical);
        assert_eq!(sample.pin, 200 * MIB);
        assert_eq!(sample.budget, 200 * MIB);
        
        assert_eq!(
            metrics.observe_pressure(Pressure::Normal, 0).budget,
            200 * MIB
        );
        assert!(metrics.snapshot().pressure_row().starts_with("storage.pressure level=normal budget="));
    }

    #[test]
    fn sampling_an_empty_store_fills_the_rows_without_panicking() {
        let root = tempfile::tempdir().expect("temp dir");
        let store = JsonlStore::open(root.path()).expect("store");
        let metrics = StorageMetrics::default();
        metrics.sample(&store);
        let snapshot = metrics.snapshot();
        assert_eq!(snapshot.resident.hot, 0);
        
        assert_eq!(
            snapshot.resident.list,
            br#"{"items":[],"next":null,"loading":false}"#.len() as u64
        );
        assert_eq!(snapshot.resident.total, snapshot.resident.list);
        let rows = snapshot.rows();
        assert!(rows[0].starts_with("storage.resident_bytes total="));
        assert!(rows[1].starts_with("storage.cache_stats "));
        assert!(rows[2].starts_with("storage.pressure level="));
        
        metrics.emit();
    }

    #[test]
    fn an_unwired_layer_reports_zero_instead_of_a_stale_total() {
        let metrics = StorageMetrics::default();
        metrics.set_resident(ResidentLayer::Bodies, 1_000);
        
        metrics.set_resident(ResidentLayer::Bodies, 400);
        let snapshot = metrics.snapshot();
        assert_eq!(snapshot.resident.bodies, 400);
        assert_eq!(snapshot.resident.snapshots, 0);
        assert_eq!(snapshot.resident.total, 400);
        assert!(snapshot.cache_row().contains("history{hit=0,miss=0,evict=0,reopen=0}"));
    }
}
