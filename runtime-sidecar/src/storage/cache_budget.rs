





























use parking_lot::Mutex;
use std::{
    collections::{HashMap, HashSet},
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};


pub const MIB: u64 = 1024 * 1024;


const BUDGET_CEILING: u64 = 512 * MIB;

const PHYSICAL_SHARE: u64 = 25;



const OVERSIZED_SLOTS: usize = 8;


const MAX_DOUBLINGS: u8 = 3;

const PIN_WARN_INTERVAL: Duration = Duration::from_secs(60);





#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Access {
    
    Open,
    
    Scan,
}


#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Pressure {
    Normal,
    Warning,
    Critical,
}

impl Pressure {
    
    pub fn divisor(self) -> u64 {
        match self {
            Self::Normal => 1,
            Self::Warning => 2,
            Self::Critical => 4,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Normal => "normal",
            Self::Warning => "warning",
            Self::Critical => "critical",
        }
    }
}




pub fn scaled_budget(level: Pressure, physical_mb: u64, pin_bytes: u64) -> u64 {
    let ceiling = physical_mb.saturating_mul(MIB) / PHYSICAL_SHARE;
    (ceiling.min(BUDGET_CEILING) / level.divisor()).max(pin_bytes)
}


#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BudgetPolicy {
    
    pub high_bytes: usize,
    
    pub low_bytes: usize,
    
    pub min_residency: Duration,
    
    pub second_chance: Duration,
    
    pub max_entry_bytes: usize,
}

impl Default for BudgetPolicy {
    fn default() -> Self {
        Self::new(BUDGET_CEILING as usize)
    }
}

impl BudgetPolicy {
    pub fn new(high_bytes: usize) -> Self {
        let high = high_bytes.max(1);
        Self {
            high_bytes: high,
            low_bytes: high / 4 * 3,
            min_residency: Duration::from_secs(30),
            second_chance: Duration::from_secs(60),
            max_entry_bytes: high,
        }
    }

    
    pub fn scaled(level: Pressure, physical_mb: u64, pin_bytes: u64) -> Self {
        Self::new(scaled_budget(level, physical_mb, pin_bytes) as usize)
    }

    
    pub fn oversized_threshold(&self) -> usize {
        self.low_bytes / 2
    }
}


pub trait Clock: Send + Sync {
    fn now(&self) -> Duration;
}

struct SystemClock(Instant);

impl Clock for SystemClock {
    fn now(&self) -> Duration {
        self.0.elapsed()
    }
}


#[cfg(test)]
pub(crate) struct ManualClock {
    millis: AtomicU64,
}

#[cfg(test)]
impl ManualClock {
    pub(crate) fn shared() -> Arc<Self> {
        Arc::new(Self {
            millis: AtomicU64::new(0),
        })
    }

    pub(crate) fn advance(&self, delta: Duration) {
        self.millis
            .fetch_add(delta.as_millis() as u64, Ordering::SeqCst);
    }
}

#[cfg(test)]
impl Clock for ManualClock {
    fn now(&self) -> Duration {
        Duration::from_millis(self.millis.load(Ordering::SeqCst))
    }
}

struct Entry<V> {
    value: V,
    weight: usize,
    last_used: Duration,
    protected_until: Duration,
    oversized: bool,
    doublings: u8,
}

struct RecentlyEvicted {
    at: Duration,
    doublings: u8,
}

struct State<V> {
    entries: HashMap<String, Entry<V>>,
    
    recently_evicted: HashMap<String, RecentlyEvicted>,
    
    pinned: HashSet<String>,
    
    normal_bytes: usize,
    
    oversized_bytes: usize,
    last_pin_warning: Option<Duration>,
}

impl<V> Default for State<V> {
    fn default() -> Self {
        Self {
            entries: HashMap::new(),
            recently_evicted: HashMap::new(),
            pinned: HashSet::new(),
            normal_bytes: 0,
            oversized_bytes: 0,
            last_pin_warning: None,
        }
    }
}


#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct CacheStats {
    pub hits: u64,
    pub misses: u64,
    pub evictions: u64,
    
    pub reopens: u64,
    
    pub opens: u64,
    pub resident_bytes: u64,
    pub pin_bytes: u64,
    pub entries: u64,
    
    pub read_bytes: u64,
    
    pub written_bytes: u64,
}

impl CacheStats {
    
    pub fn hit_ratio(&self) -> f64 {
        if self.opens == 0 {
            return 0.0;
        }
        self.hits as f64 / self.opens as f64
    }

    
    pub fn thrash_rate(&self) -> f64 {
        if self.evictions == 0 {
            return 0.0;
        }
        self.reopens as f64 / self.evictions as f64
    }

    
    pub fn reopen_per_100(&self) -> f64 {
        if self.opens == 0 {
            return 0.0;
        }
        self.reopens as f64 * 100.0 / self.opens as f64
    }

    
    pub fn body_reread_ratio(&self) -> f64 {
        if self.written_bytes == 0 {
            return 0.0;
        }
        self.read_bytes as f64 / self.written_bytes as f64
    }
}





pub struct BudgetCache<V> {
    policy: Mutex<BudgetPolicy>,
    clock: Arc<dyn Clock>,
    state: Mutex<State<V>>,
    hits: AtomicU64,
    misses: AtomicU64,
    evictions: AtomicU64,
    reopens: AtomicU64,
    opens: AtomicU64,
    read_bytes: AtomicU64,
    written_bytes: AtomicU64,
}

impl<V> BudgetCache<V> {
    pub fn new(policy: BudgetPolicy) -> Self {
        Self::with_clock(policy, Arc::new(SystemClock(Instant::now())))
    }

    pub fn with_clock(policy: BudgetPolicy, clock: Arc<dyn Clock>) -> Self {
        Self {
            policy: Mutex::new(policy),
            clock,
            state: Mutex::new(State::default()),
            hits: AtomicU64::new(0),
            misses: AtomicU64::new(0),
            evictions: AtomicU64::new(0),
            reopens: AtomicU64::new(0),
            opens: AtomicU64::new(0),
            read_bytes: AtomicU64::new(0),
            written_bytes: AtomicU64::new(0),
        }
    }

    pub fn policy(&self) -> BudgetPolicy {
        *self.policy.lock()
    }

    
    pub fn resident_bytes(&self) -> usize {
        let state = self.state.lock();
        state.normal_bytes.saturating_add(state.oversized_bytes)
    }

    
    
    pub fn pin_bytes(&self) -> usize {
        let state = self.state.lock();
        state
            .pinned
            .iter()
            .filter_map(|key| state.entries.get(key))
            .map(|entry| entry.weight)
            .sum()
    }

    pub fn entry_count(&self) -> usize {
        self.state.lock().entries.len()
    }

    
    pub fn contains(&self, key: &str) -> bool {
        self.state.lock().entries.contains_key(key)
    }

    
    
    pub fn was_evicted(&self, key: &str) -> bool {
        let policy = self.policy();
        let now = self.clock.now();
        let state = self.state.lock();
        state
            .recently_evicted
            .get(key)
            .is_some_and(|record| now.saturating_sub(record.at) <= policy.second_chance)
    }

    
    pub fn remove(&self, key: &str) -> bool {
        let mut state = self.state.lock();
        let Some(entry) = state.entries.remove(key) else {
            return false;
        };
        state.forget(&entry);
        true
    }

    
    
    pub fn forget_prefix(&self, prefix: &str) -> usize {
        let mut state = self.state.lock();
        let doomed: Vec<String> = state
            .entries
            .keys()
            .filter(|key| key.starts_with(prefix))
            .cloned()
            .collect();
        let mut removed = 0;
        for key in doomed {
            if let Some(entry) = state.entries.remove(&key) {
                state.forget(&entry);
                removed += 1;
            }
        }
        removed
    }

    pub fn pin(&self, key: &str) {
        self.state.lock().pinned.insert(key.to_owned());
    }

    pub fn unpin(&self, key: &str) {
        self.state.lock().pinned.remove(key);
    }

    pub fn set_pinned<'a>(&self, keys: impl IntoIterator<Item = &'a str>) {
        let mut state = self.state.lock();
        state.pinned = keys.into_iter().map(str::to_owned).collect();
    }

    pub fn is_pinned(&self, key: &str) -> bool {
        self.state.lock().pinned.contains(key)
    }

    
    
    pub fn apply_pressure(&self, level: Pressure, physical_mb: u64) {
        let pin = self.pin_bytes() as u64;
        let high = scaled_budget(level, physical_mb, pin) as usize;
        let mut policy = self.policy.lock();
        policy.high_bytes = high.max(1);
        policy.low_bytes = policy.high_bytes / 4 * 3;
        policy.max_entry_bytes = policy.max_entry_bytes.min(policy.high_bytes.max(1));
    }

    
    pub fn record_body_read(&self, bytes: u64) {
        self.read_bytes.fetch_add(bytes, Ordering::Relaxed);
    }

    
    pub fn record_body_written(&self, bytes: u64) {
        self.written_bytes.fetch_add(bytes, Ordering::Relaxed);
    }

    pub fn stats(&self) -> CacheStats {
        let state = self.state.lock();
        let pin_bytes: usize = state
            .pinned
            .iter()
            .filter_map(|key| state.entries.get(key))
            .map(|entry| entry.weight)
            .sum();
        CacheStats {
            hits: self.hits.load(Ordering::Relaxed),
            misses: self.misses.load(Ordering::Relaxed),
            evictions: self.evictions.load(Ordering::Relaxed),
            reopens: self.reopens.load(Ordering::Relaxed),
            opens: self.opens.load(Ordering::Relaxed),
            resident_bytes: state.normal_bytes.saturating_add(state.oversized_bytes) as u64,
            pin_bytes: pin_bytes as u64,
            entries: state.entries.len() as u64,
            read_bytes: self.read_bytes.load(Ordering::Relaxed),
            written_bytes: self.written_bytes.load(Ordering::Relaxed),
        }
    }

    fn sweep(&self, state: &mut State<V>, policy: &BudgetPolicy, now: Duration) -> usize {
        let pinned_bytes: usize = {
            let State { entries, pinned, .. } = &*state;
            pinned
                .iter()
                .filter_map(|key| entries.get(key))
                .map(|entry| entry.weight)
                .sum()
        };
        
        
        if pinned_bytes > policy.high_bytes {
            let due = state
                .last_pin_warning
                .is_none_or(|at| now.saturating_sub(at) >= PIN_WARN_INTERVAL);
            if due {
                state.last_pin_warning = Some(now);
                tracing::warn!(
                    target: "storage",
                    key = "cache.pinned_over_budget",
                    pinned_bytes,
                    budget = policy.high_bytes,
                    "pinned entries exceed the cache budget; skipping eviction"
                );
            }
            return 0;
        }
        
        
        if state.normal_bytes < policy.high_bytes {
            return 0;
        }
        let mut candidates: Vec<(u8, Duration, String)> = {
            let State {
                entries, pinned, ..
            } = &*state;
            entries
                .iter()
                
                
                .filter(|(key, entry)| {
                    !entry.oversized
                        && !pinned.contains(*key)
                        && now >= entry.protected_until
                })
                .map(|(key, entry)| (entry.doublings, entry.last_used, key.clone()))
                .collect()
        };
        
        
        candidates.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
        let mut evicted: usize = 0;
        for (_, _, key) in candidates {
            
            if state.normal_bytes <= policy.low_bytes {
                break;
            }
            let Some(entry) = state.entries.remove(&key) else {
                continue;
            };
            state.normal_bytes = state.normal_bytes.saturating_sub(entry.weight);
            state.recently_evicted.insert(
                key,
                RecentlyEvicted {
                    at: now,
                    doublings: entry.doublings,
                },
            );
            evicted += 1;
        }
        state
            .recently_evicted
            .retain(|_, record| now.saturating_sub(record.at) <= policy.second_chance);
        if evicted > 0 {
            self.evictions.fetch_add(evicted as u64, Ordering::Relaxed);
        }
        evicted
    }

    
    
    fn trim_oversized(&self, state: &mut State<V>) -> usize {
        let mut evicted: usize = 0;
        loop {
            let oversized = {
                let State {
                    entries, pinned, ..
                } = &*state;
                entries
                    .iter()
                    .filter(|(key, entry)| entry.oversized && !pinned.contains(*key))
                    .map(|(key, entry)| (key.clone(), entry.last_used))
                    .collect::<Vec<_>>()
            };
            if oversized.len() <= OVERSIZED_SLOTS {
                break;
            }
            let Some((key, _)) = oversized.into_iter().min_by_key(|(_, used)| *used) else {
                break;
            };
            if let Some(entry) = state.entries.remove(&key) {
                state.oversized_bytes = state.oversized_bytes.saturating_sub(entry.weight);
                evicted += 1;
            }
        }
        if evicted > 0 {
            self.evictions.fetch_add(evicted as u64, Ordering::Relaxed);
        }
        evicted
    }
}

impl<V> State<V> {
    fn forget(&mut self, entry: &Entry<V>) {
        if entry.oversized {
            self.oversized_bytes = self.oversized_bytes.saturating_sub(entry.weight);
        } else {
            self.normal_bytes = self.normal_bytes.saturating_sub(entry.weight);
        }
    }
}

impl<V: Clone> BudgetCache<V> {
    
    
    pub fn get(&self, key: &str, access: Access) -> Option<V> {
        if access == Access::Scan {
            return None;
        }
        let now = self.clock.now();
        self.opens.fetch_add(1, Ordering::Relaxed);
        let mut state = self.state.lock();
        match state.entries.get_mut(key) {
            Some(entry) => {
                entry.last_used = now;
                let value = entry.value.clone();
                self.hits.fetch_add(1, Ordering::Relaxed);
                Some(value)
            }
            None => {
                self.misses.fetch_add(1, Ordering::Relaxed);
                None
            }
        }
    }

    
    pub fn insert(&self, key: &str, value: V, weight: usize, access: Access) -> bool {
        
        if access == Access::Scan || weight == 0 {
            return false;
        }
        let policy = self.policy();
        if weight > policy.max_entry_bytes {
            return false;
        }
        let now = self.clock.now();
        let mut state = self.state.lock();
        if let Some(entry) = state.entries.get_mut(key) {
            
            
            entry.last_used = now;
            entry.value = value;
            return true;
        }
        
        
        let doublings = match state.recently_evicted.remove(key) {
            Some(record) if now.saturating_sub(record.at) <= policy.second_chance => {
                self.reopens.fetch_add(1, Ordering::Relaxed);
                record.doublings.saturating_add(1).min(MAX_DOUBLINGS)
            }
            _ => 0,
        };
        
        let protected_until = now.saturating_add(
            policy
                .min_residency
                .saturating_mul(1u32.checked_shl(u32::from(doublings)).unwrap_or(u32::MAX)),
        );
        let oversized = weight > policy.oversized_threshold();
        let entry = Entry {
            value,
            weight,
            last_used: now,
            protected_until,
            oversized,
            doublings,
        };
        state.entries.insert(key.to_owned(), entry);
        if oversized {
            state.oversized_bytes = state.oversized_bytes.saturating_add(weight);
            self.trim_oversized(&mut state);
        } else {
            state.normal_bytes = state.normal_bytes.saturating_add(weight);
            
            if state.normal_bytes >= policy.high_bytes {
                self.sweep(&mut state, &policy, now);
            }
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ENTRY: usize = 64 * 1024;

    
    
    struct Lcg(u64);

    impl Lcg {
        fn seed(seed: u64) -> Self {
            Self(seed)
        }

        fn next_unit(&mut self) -> f64 {
            self.0 = self
                .0
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            
            (self.0 >> 11) as f64 / (1u64 << 53) as f64
        }
    }

    
    fn zipf_cdf(n: usize, s: f64) -> Vec<f64> {
        let weights: Vec<f64> = (1..=n).map(|rank| (rank as f64).powf(-s)).collect();
        let total: f64 = weights.iter().sum();
        let mut acc = 0.0;
        weights
            .into_iter()
            .map(|weight| {
                acc += weight / total;
                acc
            })
            .collect()
    }

    fn sample(cdf: &[f64], unit: f64) -> usize {
        cdf.partition_point(|edge| *edge < unit)
            .min(cdf.len().saturating_sub(1))
    }

    fn json_case(case: &str, stats: &CacheStats, extra: &str) -> String {
        format!(
            "{{\"case\":\"{case}\",\"hit_ratio\":{:.4},\"thrash_rate\":{:.4},\"reopen_per_100\":{:.4}{extra}}}",
            stats.hit_ratio(),
            stats.thrash_rate(),
            stats.reopen_per_100()
        )
    }

    
    
    #[test]
    fn zipf_hot_working_set_holds_the_hit_floor_without_thrashing() {
        const KEYS: usize = 200;
        const SLOTS: usize = 40;
        const ACCESSES: usize = 4_000;
        let clock = ManualClock::shared();
        let cache = BudgetCache::with_clock(BudgetPolicy::new(SLOTS * ENTRY), clock.clone());
        let cdf = zipf_cdf(KEYS, 2.0);
        let mut rng = Lcg::seed(0x5eed);
        for _ in 0..ACCESSES {
            
            
            clock.advance(Duration::from_secs(3));
            let key = format!("body:{}", sample(&cdf, rng.next_unit()));
            if cache.get(&key, Access::Open).is_none() {
                
                
                
                if cache.was_evicted(&key) {
                    cache.record_body_read(ENTRY as u64);
                }
                cache.record_body_written(ENTRY as u64);
                assert!(cache.insert(&key, ENTRY, ENTRY, Access::Open));
            }
        }
        let stats = cache.stats();
        assert!(
            stats.hit_ratio() >= 0.85,
            "hit ratio {:.4} fell under the 0.85 floor ({stats:?})",
            stats.hit_ratio()
        );
        assert!(
            stats.thrash_rate() <= 0.05,
            "thrash rate {:.4} over the 0.05 gate ({stats:?})",
            stats.thrash_rate()
        );
        assert!(
            stats.resident_bytes as usize <= SLOTS * ENTRY * 2,
            "resident {} did not stay near the {} budget",
            stats.resident_bytes,
            SLOTS * ENTRY
        );
        assert!(stats.evictions > 0, "the working set never crossed the budget");
        assert!(
            stats.body_reread_ratio() <= 0.2,
            "body reread ratio {:.4} over the 0.2 gate ({stats:?})",
            stats.body_reread_ratio()
        );
        println!(
            "{}",
            json_case(
                "zipf-hot",
                &stats,
                &format!(
                    ",\"keys\":{KEYS},\"slots\":{SLOTS},\"accesses\":{ACCESSES},\"evictions\":{},\"resident_bytes\":{},\"body_reread_ratio\":{:.4}",
                    stats.evictions,
                    stats.resident_bytes,
                    stats.body_reread_ratio()
                )
            )
        );
    }

    
    
    #[test]
    fn a_scan_sweep_admits_nothing_and_the_next_open_hits() {
        let clock = ManualClock::shared();
        let cache = BudgetCache::with_clock(BudgetPolicy::new(40 * ENTRY), clock.clone());
        for index in 0..200 {
            let key = format!("body:{index}");
            clock.advance(Duration::from_millis(10));
            assert!(cache.get(&key, Access::Scan).is_none());
            assert!(!cache.insert(&key, ENTRY, ENTRY, Access::Scan));
        }
        let after_scan = cache.resident_bytes();
        assert_eq!(after_scan, 0, "a scan must not occupy the history budget");
        let scanned = cache.stats();
        assert_eq!(
            scanned.hits + scanned.misses,
            0,
            "scan reads are neither hits nor misses ({scanned:?})"
        );
        let hot = "body:0";
        assert!(cache.get(hot, Access::Open).is_none());
        cache.insert(hot, ENTRY, ENTRY, Access::Open);
        let post_open_hit = cache.get(hot, Access::Open).is_some();
        assert!(post_open_hit, "the warm open hits");
        let stats = cache.stats();
        assert_eq!((stats.hits, stats.misses), (1, 1));
        println!(
            "{}",
            json_case(
                "scan-then-open",
                &stats,
                &format!(
                    ",\"scan_resident_bytes\":{after_scan},\"post_open_hit\":{post_open_hit},\"scanned\":200,\"resident_bytes\":{}",
                    stats.resident_bytes
                )
            )
        );
    }

    
    
    #[test]
    fn alternating_giants_take_their_own_slots_instead_of_replaying() {
        const HIGH: usize = 40 * MIB as usize;
        const GIANT: usize = 16 * MIB as usize;
        let clock = ManualClock::shared();
        let cache = BudgetCache::with_clock(BudgetPolicy::new(HIGH), clock.clone());
        
        cache.insert("state:s", 1usize, MIB as usize, Access::Open);
        for round in 0..3 {
            for giant in 0..5 {
                clock.advance(Duration::from_secs(2));
                let key = format!("body:giant:{giant}");
                if cache.get(&key, Access::Open).is_none() {
                    cache.record_body_read(GIANT as u64);
                    assert!(cache.insert(&key, round * 5 + giant, GIANT, Access::Open));
                }
            }
        }
        let stats = cache.stats();
        assert_eq!(
            stats.evictions, 0,
            "oversized giants evicted each other ({stats:?})"
        );
        assert!(
            stats.reopen_per_100() <= 5.0,
            "reopen per 100 {:.2} over the gate ({stats:?})",
            stats.reopen_per_100()
        );
        assert!(cache.contains("state:s"), "the small state entry survived");
        assert!(stats.hit_ratio() >= 0.6, "hit ratio {:.2}", stats.hit_ratio());
        println!(
            "{}",
            json_case(
                "alternating-giants",
                &stats,
                &format!(
                    ",\"giants\":5,\"giant_bytes\":{GIANT},\"budget_bytes\":{HIGH},\"evictions\":{}",
                    stats.evictions
                )
            )
        );
    }

    
    
    #[test]
    fn an_oversized_body_holds_its_own_slot_without_clearing_the_others() {
        const HIGH: usize = 40 * MIB as usize;
        const SMALL: usize = MIB as usize;
        const GIANT: usize = 20 * MIB as usize;
        let clock = ManualClock::shared();
        let cache = BudgetCache::with_clock(BudgetPolicy::new(HIGH), clock.clone());
        for index in 0..4 {
            clock.advance(Duration::from_secs(31));
            cache.insert(&format!("body:small:{index}"), index, SMALL, Access::Open);
        }
        clock.advance(Duration::from_secs(31));
        assert!(cache.insert("body:giant:0", 9usize, GIANT, Access::Open));
        clock.advance(Duration::from_secs(31));
        assert!(cache.insert("body:giant:1", 10usize, GIANT, Access::Open));
        let survivors = (0..4)
            .filter(|index| cache.contains(&format!("body:small:{index}")))
            .count();
        assert_eq!(
            survivors, 4,
            "an oversized entry evicted the normal working set"
        );
        assert!(cache.contains("body:giant:0") && cache.contains("body:giant:1"));
        let stats = cache.stats();
        assert_eq!(stats.evictions, 0, "nothing should have been evicted");
        println!(
            "{}",
            json_case(
                "oversized",
                &stats,
                &format!(
                    ",\"survivors\":{survivors},\"giant_bytes\":{GIANT},\"budget_bytes\":{HIGH},\"evictions\":{}",
                    stats.evictions
                )
            )
        );
    }

    
    
    #[test]
    fn a_pin_set_over_budget_warns_instead_of_evicting() {
        const HIGH: usize = 40 * MIB as usize;
        let clock = ManualClock::shared();
        let cache = BudgetCache::with_clock(BudgetPolicy::new(HIGH), clock.clone());
        cache.insert("body:pinned:a", 1usize, 30 * MIB as usize, Access::Open);
        cache.pin("body:pinned:a");
        cache.insert("body:pinned:b", 2usize, 20 * MIB as usize, Access::Open);
        cache.pin("body:pinned:b");
        assert!(cache.pin_bytes() > HIGH, "the pin set has to exceed the budget");
        for index in 0..10 {
            clock.advance(Duration::from_secs(31));
            cache.insert(&format!("body:cold:{index}"), index, 8 * MIB as usize, Access::Open);
        }
        let stats = cache.stats();
        assert_eq!(stats.evictions, 0, "a saturated pin set evicted anyway");
        assert!(cache.contains("body:pinned:a") && cache.contains("body:pinned:b"));
        assert!(
            stats.resident_bytes as usize > HIGH,
            "the pinned set is allowed to stay above the budget"
        );
        println!(
            "{}",
            json_case(
                "pinned-over-budget",
                &stats,
                &format!(
                    ",\"evictions\":{},\"budget_bytes\":{HIGH},\"resident_bytes\":{}",
                    stats.evictions, stats.resident_bytes
                )
            )
        );
    }

    
    
    #[test]
    fn eviction_is_one_batch_from_the_high_to_the_low_watermark() {
        let policy = BudgetPolicy::new(10 * ENTRY);
        
        assert_eq!(policy.low_bytes, 7 * ENTRY + ENTRY / 2);
        let clock = ManualClock::shared();
        let cache = BudgetCache::with_clock(policy, clock.clone());
        
        for index in 0..10 {
            clock.advance(Duration::from_secs(1));
            cache.insert(&format!("body:{index}"), index, ENTRY, Access::Open);
        }
        assert_eq!(cache.entry_count(), 10);
        assert_eq!(cache.stats().evictions, 0, "fresh entries were evicted");
        assert_eq!(cache.resident_bytes(), 10 * ENTRY);
        
        
        clock.advance(Duration::from_secs(31));
        cache.insert("body:late", 99usize, ENTRY, Access::Open);
        let stats = cache.stats();
        assert_eq!(
            stats.evictions, 4,
            "one pass must reach the low watermark ({stats:?})"
        );
        assert_eq!(cache.resident_bytes(), 7 * ENTRY);
        assert!(cache.contains("body:late"));
        
        clock.advance(Duration::from_secs(31));
        cache.insert("body:later", 100usize, ENTRY, Access::Open);
        assert_eq!(cache.resident_bytes(), 8 * ENTRY);
        assert_eq!(cache.stats().evictions, 4);
    }

    
    
    #[test]
    fn a_reopened_key_keeps_its_place_over_a_key_that_never_came_back() {
        let policy = BudgetPolicy::new(8 * ENTRY);
        let clock = ManualClock::shared();
        let cache = BudgetCache::with_clock(policy, clock.clone());
        
        for name in ["a", "b", "c", "d", "e", "f"] {
            clock.advance(Duration::from_secs(1));
            cache.insert(&format!("body:{name}"), 1usize, ENTRY, Access::Open);
        }
        clock.advance(Duration::from_secs(26));
        cache.insert("body:g", 1usize, ENTRY, Access::Open);
        
        clock.advance(Duration::from_secs(1));
        cache.insert("body:h", 1usize, ENTRY, Access::Open);
        assert_eq!(cache.stats().evictions, 2);
        assert!(!cache.contains("body:a") && !cache.contains("body:b"));
        
        cache.insert("body:a", 1usize, ENTRY, Access::Open);
        assert_eq!(cache.stats().reopens, 1);
        assert!(cache.stats().thrash_rate() > 0.0);
        
        
        clock.advance(Duration::from_secs(61));
        for name in ["c", "d", "e", "f", "g", "h"] {
            assert!(cache.get(&format!("body:{name}"), Access::Open).is_some());
        }
        cache.insert("body:i", 1usize, ENTRY, Access::Open);
        assert!(
            cache.contains("body:a"),
            "the re-opened key gave up its doubled retention"
        );
        assert_eq!(cache.stats().evictions, 4);
    }

    
    #[test]
    fn scaled_budget_follows_pressure_and_never_drops_below_pins() {
        const GIB_MB: u64 = 16 * 1024;
        
        assert_eq!(scaled_budget(Pressure::Normal, GIB_MB, 0), 512 * MIB);
        assert_eq!(scaled_budget(Pressure::Warning, GIB_MB, 0), 256 * MIB);
        assert_eq!(scaled_budget(Pressure::Critical, GIB_MB, 0), 128 * MIB);
        
        assert_eq!(
            scaled_budget(Pressure::Normal, 1024, 0),
            1024 * MIB / 25
        );
        
        assert_eq!(
            scaled_budget(Pressure::Critical, GIB_MB, 200 * MIB),
            200 * MIB
        );
        let clock = ManualClock::shared();
        let cache = BudgetCache::with_clock(BudgetPolicy::new(256 * MIB as usize), clock);
        
        assert!(cache.insert("body:pinned", 1usize, 200 * MIB as usize, Access::Open));
        cache.pin("body:pinned");
        cache.apply_pressure(Pressure::Critical, GIB_MB);
        
        assert_eq!(cache.policy().high_bytes as u64, 200 * MIB);
        assert_eq!(cache.policy().low_bytes, cache.policy().high_bytes / 4 * 3);
    }
}
