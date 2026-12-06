






use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use super::line_log::{LOG_FILE, LineLog};
use super::log_prefix::{self, PrefixStat, PrefixView};
use super::{V3Error, V3Result};
use crate::storage::jsonl::portable_io::sync_directory;
use crate::storage::jsonl::seglog::blocklog::{self, Index, Policy};


pub const BLOCK_BYTES: usize = 2 * 1024 * 1024;

pub const ZSTD_LEVEL: i32 = 3;

pub const TAIL_THRESHOLD: u64 = 2 * 1024 * 1024;

pub const BYTE_BUDGET: u64 = 16 * 1024 * 1024;

pub const TIME_BUDGET: Duration = Duration::from_secs(5);


pub const V3_LOG: Policy = Policy {
    name: "v3_log",
    block_bytes: BLOCK_BYTES,
    level: ZSTD_LEVEL,
};



pub const ENABLE_ENV: &str = "SYNAX_V3_PREFIX_COMPRESSION";

pub fn enabled_from_env() -> bool {
    enabled_from(std::env::var_os(ENABLE_ENV).as_deref())
}

pub fn enabled_from(value: Option<&std::ffi::OsStr>) -> bool {
    match value.and_then(|value| value.to_str()).map(str::trim) {
        None => true,
        Some(value) => !matches!(
            value.to_ascii_lowercase().as_str(),
            "0" | "false" | "off" | "no" | "disable" | "disabled"
        ),
    }
}


#[derive(Debug, Clone)]
pub struct SealConfig {
    pub enabled: bool,
    pub tail_threshold: u64,
    pub policy: Policy,
    pub byte_budget: u64,
    pub time_budget: Duration,
}

impl Default for SealConfig {
    fn default() -> Self {
        Self {
            enabled: enabled_from_env(),
            tail_threshold: TAIL_THRESHOLD,
            policy: V3_LOG,
            byte_budget: BYTE_BUDGET,
            time_budget: TIME_BUDGET,
        }
    }
}

impl SealConfig {
    pub fn test() -> Self {
        Self {
            enabled: true,
            tail_threshold: 4 * 1024,
            policy: Policy {
                name: "v3_log_test",
                block_bytes: 4 * 1024,
                level: ZSTD_LEVEL,
            },
            byte_budget: 16 * 1024,
            time_budget: Duration::from_secs(5),
        }
    }
}


#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct SealCrash {
    pub after_blocks: bool,
    pub after_index: bool,
}


#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SealOutcome {
    
    Idle,
    
    Sealed {
        covered: u64,
        sealed_bytes: u64,
        remaining_tail: u64,
    },
    
    
    Partial {
        covered: u64,
        sealed_bytes: u64,
        remaining_tail: u64,
        reason: PartialReason,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PartialReason {
    Budget,
    Preempted,
}





pub fn seal_prefix(
    log: &LineLog,
    config: &SealConfig,
    preempt: &AtomicBool,
    crash: SealCrash,
) -> V3Result<SealOutcome> {
    if !config.enabled {
        return Ok(SealOutcome::Idle);
    }
    let dir = log.dir();
    let view = log_prefix::recover(dir)?;
    if view.tail_complete() < config.tail_threshold {
        return Ok(SealOutcome::Idle);
    }
    if preempt.load(Ordering::SeqCst) {
        return Ok(SealOutcome::Partial {
            covered: view.tail_start(),
            sealed_bytes: 0,
            remaining_tail: view.tail_complete(),
            reason: PartialReason::Preempted,
        });
    }

    let prepared = prepare_blocks(dir, &view, config, preempt)?;
    let Some(prepared) = prepared else {
        return Ok(SealOutcome::Idle);
    };
    if prepared.entries.is_empty() {
        return Ok(SealOutcome::Idle);
    }

    commit_blocks(dir, &view, prepared, config, crash)
}

struct Prepared {
    bytes: Vec<u8>,
    entries: Vec<blocklog::Entry>,
    covered: u64,
    drop_plain: u64,
    new_frames: u64,
    previous: Index,
    published_end: u64,
    stopped: Option<PartialReason>,
}

fn prepare_blocks(
    dir: &Path,
    view: &PrefixView,
    config: &SealConfig,
    preempt: &AtomicBool,
) -> V3Result<Option<Prepared>> {
    let previous = view.index.clone().unwrap_or_default();
    let published_end = previous
        .entries
        .last()
        .map(|entry| {
            entry.block_offset + blocklog::HEADER_BYTES as u64 + u64::from(entry.compressed_len)
        })
        .unwrap_or(0);
    let mut builder = blocklog::Builder::resume(&config.policy, previous.covered, published_end);
    let deadline = Instant::now() + config.time_budget;
    let mut drop_plain = 0u64;
    let mut new_frames = 0u64;
    let mut stopped = None;
    let mut last_complete_drop = 0u64;
    let mut last_complete_frames = 0u64;

    let result = log_prefix::for_each_from_inner(
        dir,
        view.tail_start(),
        None,
        u64::MAX,
        false,
        |_, frame| {
            if stopped.is_some() {
                return Ok(());
            }
            let sealed = builder.covered().saturating_sub(previous.covered);
            if sealed >= config.byte_budget && last_complete_drop > 0 {
                stopped = Some(PartialReason::Budget);
                return Ok(());
            }
            if Instant::now() >= deadline && last_complete_drop > 0 {
                stopped = Some(PartialReason::Budget);
                return Ok(());
            }
            if preempt.load(Ordering::SeqCst) && last_complete_drop > 0 {
                stopped = Some(PartialReason::Preempted);
                return Ok(());
            }
            let mut line = frame.encode()?;
            line.push(b'\n');
            let pending_before = builder.pending_len();
            builder
                .push_frame(&line)
                .map_err(|fault| V3Error::Corrupt(format!("seal: {fault}")))?;
            drop_plain += line.len() as u64;
            new_frames += 1;
            if pending_before + line.len() > config.policy.block_bytes {
                
                builder.flush_pending();
            }
            if builder.pending_len() == 0 {
                last_complete_drop = drop_plain;
                last_complete_frames = new_frames;
            }
            Ok(())
        },
    );
    
    
    result?;

    if last_complete_drop == 0 {
        return Ok(None);
    }
    let entries = builder.completed_entries().to_vec();
    let bytes = builder.completed_bytes().to_vec();
    if entries.is_empty() {
        return Ok(None);
    }
    let covered = entries
        .last()
        .map(|entry| entry.end())
        .unwrap_or(previous.covered);
    Ok(Some(Prepared {
        bytes,
        entries,
        covered,
        drop_plain: last_complete_drop,
        new_frames: last_complete_frames,
        previous,
        published_end,
        stopped,
    }))
}

fn commit_blocks(
    dir: &Path,
    _view: &PrefixView,
    prepared: Prepared,
    _config: &SealConfig,
    crash: SealCrash,
) -> V3Result<SealOutcome> {
    let blocks_path = log_prefix::blocks_path(dir);
    
    {
        if let Ok(meta) = fs::metadata(&blocks_path)
            && meta.len() != prepared.published_end
        {
            let file = OpenOptions::new()
                .create(true)
                .write(true)
                .open(&blocks_path)?;
            file.set_len(prepared.published_end)?;
        }
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&blocks_path)?;
        file.write_all(&prepared.bytes)?;
        file.sync_all()?;
    }
    
    let file = File::open(&blocks_path)?;
    let mut written = vec![0u8; prepared.bytes.len()];
    use crate::storage::jsonl::portable_io::PositionedFileExt;
    file.read_exact_at(&mut written, prepared.published_end)?;
    if written != prepared.bytes {
        let _ = OpenOptions::new()
            .write(true)
            .open(&blocks_path)
            .and_then(|file| file.set_len(prepared.published_end));
        return Err(V3Error::Corrupt(
            "sealed blocks did not read back as written".into(),
        ));
    }
    if let Err(fault) = blocklog::verify(&written, &prepared.entries, prepared.published_end) {
        let _ = OpenOptions::new()
            .write(true)
            .open(&blocks_path)
            .and_then(|file| file.set_len(prepared.published_end));
        return Err(V3Error::Corrupt(format!(
            "sealed block crc failed: {fault}"
        )));
    }
    if crash.after_blocks {
        return Err(V3Error::Corrupt(
            "injected crash after writing blocks".into(),
        ));
    }

    let mut entries = prepared.previous.entries;
    entries.extend(prepared.entries);
    let index = Index {
        covered: prepared.covered,
        tail_start: prepared.covered,
        entries,
    };
    let staged = dir.join(log_prefix::INDEX_NEXT_FILE);
    blocklog::publish(&staged, &index.encode()).map_err(V3Error::from)?;
    fs::rename(&staged, log_prefix::index_path(dir))?;
    sync_directory(dir)?;

    let previous_frames = log_prefix::read_stat(dir)
        .filter(|stat| stat.covered == prepared.previous.covered)
        .map(|stat| stat.frames)
        .unwrap_or(0);
    let _ = log_prefix::write_stat(
        dir,
        &PrefixStat {
            frames: previous_frames + prepared.new_frames,
            covered: prepared.covered,
        },
    );

    if crash.after_index {
        return Err(V3Error::Corrupt(
            "injected crash after publishing index".into(),
        ));
    }

    
    
    let current = log_prefix::inspect(dir)?;
    if current.pending_drop() != prepared.drop_plain
        && current.plain_origin + prepared.drop_plain != current.tail_start()
        && !plain_starts_with_drop(dir, &current, prepared.drop_plain)?
    {
        
        
    } else {
        log_prefix::drop_plain_prefix(&dir.join(LOG_FILE), prepared.drop_plain)?;
    }

    let remaining = log_prefix::inspect(dir)?.tail_complete();
    if let Some(reason) = prepared.stopped {
        Ok(SealOutcome::Partial {
            covered: prepared.covered,
            sealed_bytes: prepared.drop_plain,
            remaining_tail: remaining,
            reason,
        })
    } else {
        Ok(SealOutcome::Sealed {
            covered: prepared.covered,
            sealed_bytes: prepared.drop_plain,
            remaining_tail: remaining,
        })
    }
}

fn plain_starts_with_drop(dir: &Path, view: &PrefixView, drop: u64) -> V3Result<bool> {
    let path = dir.join(LOG_FILE);
    let Ok(file) = File::open(&path) else {
        return Ok(false);
    };
    if view.plain_len < drop {
        return Ok(false);
    }
    
    
    let _ = file;
    Ok(view.pending_drop() == drop || view.plain_origin + drop == view.tail_start())
}


pub fn should_enqueue(log: &LineLog, config: &SealConfig) -> V3Result<bool> {
    if !config.enabled {
        return Ok(false);
    }
    Ok(log_prefix::inspect(log.dir())?.tail_complete() >= config.tail_threshold)
}


pub fn inspect(log: &LineLog) -> V3Result<PrefixView> {
    log_prefix::inspect(log.dir())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::v3::Frame;
    use serde_json::json;
    use std::path::PathBuf;

    fn frame(sequence: u64, pad: usize) -> Frame {
        Frame::new(
            "runtime.message",
            json!({ "id": format!("m{sequence}"), "pad": "x".repeat(pad) }),
        )
    }

    fn temp(tag: &str) -> PathBuf {
        std::env::temp_dir().join(format!("synax-v3-seal-{tag}-{}", uuid::Uuid::new_v4()))
    }
    fn never() -> AtomicBool {
        AtomicBool::new(false)
    }

    #[test]
    fn a_sealed_prefix_round_trips_to_the_original_frames() {
        let dir = temp("roundtrip");
        let log = LineLog::open(&dir).expect("open");
        let frames: Vec<_> = (0..40).map(|n| frame(n, 200)).collect();
        log.append(&frames).expect("append");
        let original = log.read_all().expect("original");
        let outcome =
            seal_prefix(&log, &SealConfig::test(), &never(), SealCrash::default()).expect("seal");
        match outcome {
            SealOutcome::Sealed { .. } | SealOutcome::Partial { .. } => {}
            other => panic!("expected a seal, got {other:?}"),
        }
        assert!(dir.join(log_prefix::BLOCKS_FILE).is_file());
        assert!(dir.join(log_prefix::INDEX_FILE).is_file());
        let again = LineLog::open(&dir).expect("reopen");
        assert_eq!(again.read_all().expect("read"), original);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_crash_before_the_index_is_published_keeps_the_plaintext() {
        let dir = temp("crash-blocks");
        let log = LineLog::open(&dir).expect("open");
        let frames: Vec<_> = (0..40).map(|n| frame(n, 200)).collect();
        log.append(&frames).expect("append");
        let original = log.read_all().expect("original");
        let err = seal_prefix(
            &log,
            &SealConfig::test(),
            &never(),
            SealCrash {
                after_blocks: true,
                after_index: false,
            },
        )
        .expect_err("injected crash");
        assert!(err.to_string().contains("after writing blocks"));
        
        assert!(!dir.join(log_prefix::INDEX_FILE).is_file());
        let again = LineLog::open(&dir).expect("reopen");
        assert_eq!(again.read_all().expect("read"), original);
        
        seal_prefix(&log, &SealConfig::test(), &never(), SealCrash::default()).expect("retry");
        let third = LineLog::open(&dir).expect("reopen after retry");
        assert_eq!(third.read_all().expect("read"), original);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_crash_after_publishing_the_index_is_recovered_without_data_loss() {
        let dir = temp("crash-index");
        let log = LineLog::open(&dir).expect("open");
        let frames: Vec<_> = (0..40).map(|n| frame(n, 200)).collect();
        log.append(&frames).expect("append");
        let original = log.read_all().expect("original");
        let err = seal_prefix(
            &log,
            &SealConfig::test(),
            &never(),
            SealCrash {
                after_blocks: false,
                after_index: true,
            },
        )
        .expect_err("injected crash");
        assert!(err.to_string().contains("after publishing index"));
        assert!(dir.join(log_prefix::INDEX_FILE).is_file());
        
        assert!(
            fs::metadata(dir.join(LOG_FILE)).expect("meta").len()
                >= original
                    .iter()
                    .map(|f| f.encode().unwrap().len() + 1)
                    .sum::<usize>() as u64
                    - 4096
        );
        let again = LineLog::open(&dir).expect("open recovers");
        assert_eq!(again.read_all().expect("read"), original);
        
        let view = log_prefix::inspect(&dir).expect("view");
        assert_eq!(
            view.pending_drop(),
            0,
            "recover truncates the sealed prefix"
        );
        assert!(view.tail_start() > 0);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_budget_stop_leaves_the_remaining_tail_plain_and_can_continue() {
        let dir = temp("budget");
        let log = LineLog::open(&dir).expect("open");
        let frames: Vec<_> = (0..80).map(|n| frame(n, 200)).collect();
        log.append(&frames).expect("append");
        let original = log.read_all().expect("original");
        let mut config = SealConfig::test();
        config.byte_budget = 4 * 1024;
        let first = seal_prefix(&log, &config, &never(), SealCrash::default()).expect("first");
        match first {
            SealOutcome::Partial {
                remaining_tail,
                reason: PartialReason::Budget,
                ..
            } => assert!(remaining_tail > 0, "a leftover tail stays plaintext"),
            other => panic!("expected a budget stop, got {other:?}"),
        }
        let mid = log.read_all().expect("mid");
        assert_eq!(mid, original);
        let second = seal_prefix(&log, &config, &never(), SealCrash::default()).expect("second");
        assert!(matches!(
            second,
            SealOutcome::Sealed { .. } | SealOutcome::Partial { .. }
        ));
        assert_eq!(log.read_all().expect("after"), original);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn compression_can_be_turned_off_and_a_damaged_index_falls_back_to_plaintext() {
        let dir = temp("degrade");
        let log = LineLog::open(&dir).expect("open");
        let frames: Vec<_> = (0..40).map(|n| frame(n, 200)).collect();
        log.append(&frames).expect("append");
        let original = log.read_all().expect("original");
        let mut off = SealConfig::test();
        off.enabled = false;
        assert_eq!(
            seal_prefix(&log, &off, &never(), SealCrash::default()).expect("disabled"),
            SealOutcome::Idle
        );
        assert!(!dir.join(log_prefix::BLOCKS_FILE).is_file());

        
        
        
        
        
        
        
        
        seal_prefix(
            &log,
            &SealConfig::test(),
            &never(),
            SealCrash {
                after_blocks: false,
                after_index: true,
            },
        )
        .expect_err("stop before truncate");
        fs::write(dir.join(log_prefix::INDEX_FILE), b"not an index").expect("corrupt index");
        fs::write(dir.join(log_prefix::BLOCKS_FILE), b"XXXX not blocks").expect("corrupt blocks");
        let again = LineLog::open(&dir).expect("opens as plaintext");
        assert_eq!(again.read_all().expect("read"), original);
        again.append(&[frame(99, 8)]).expect("append still works");
        assert_eq!(
            again.read_all().expect("appended").len(),
            original.len() + 1
        );
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_shared_log_is_not_truncated_in_place() {
        use std::os::unix::fs::MetadataExt;
        let dir = temp("nlink");
        let fork = temp("nlink-fork");
        fs::create_dir_all(&fork).expect("fork dir");
        let log = LineLog::open(&dir).expect("open");
        let frames: Vec<_> = (0..40).map(|n| frame(n, 200)).collect();
        log.append(&frames).expect("append");
        let original = log.read_all().expect("original");
        let src = dir.join(LOG_FILE);
        let dst = fork.join(LOG_FILE);
        fs::hard_link(&src, &dst).expect("link");
        assert!(fs::metadata(&src).expect("meta").nlink() > 1);

        seal_prefix(&log, &SealConfig::test(), &never(), SealCrash::default()).expect("seal");
        
        
        let linked = fs::read(&dst).expect("linked bytes");
        let mut expected = Vec::new();
        for frame in &original {
            expected.extend(frame.encode().unwrap());
            expected.push(b'\n');
        }
        assert_eq!(linked, expected, "the shared inode was not truncated");
        assert_eq!(log.read_all().expect("source"), original);
        let _ = fs::remove_dir_all(dir);
        let _ = fs::remove_dir_all(fork);
    }

    #[test]
    fn new_writes_preempt_an_in_flight_seal() {
        let dir = temp("preempt");
        let log = LineLog::open(&dir).expect("open");
        let frames: Vec<_> = (0..40).map(|n| frame(n, 200)).collect();
        log.append(&frames).expect("append");
        let preempt = AtomicBool::new(true);
        let outcome = seal_prefix(&log, &SealConfig::test(), &preempt, SealCrash::default())
            .expect("preempt");
        assert!(
            matches!(
                outcome,
                SealOutcome::Partial {
                    reason: PartialReason::Preempted,
                    sealed_bytes: 0,
                    ..
                }
            ),
            "a preemption before any block is sealed leaves plaintext, got {outcome:?}"
        );
        assert!(!dir.join(log_prefix::INDEX_FILE).is_file());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn fork_shares_blocks_and_keeps_a_private_tail_after_the_source_is_deleted() {
        use std::os::unix::fs::MetadataExt;
        let dir = temp("fork-share");
        let fork = temp("fork-share-dst");
        let log = LineLog::open(&dir).expect("open");
        let frames: Vec<_> = (0..40).map(|n| frame(n, 200)).collect();
        log.append(&frames).expect("append");
        let original = log.read_all().expect("original");
        seal_prefix(&log, &SealConfig::test(), &never(), SealCrash::default()).expect("seal");
        
        
        log.append(&[frame(99, 200)]).expect("tail");
        let all = log.read_all().expect("all");
        log_prefix::link_prefix(&dir, &fork).expect("link prefix");
        log_prefix::copy_tail_slice(&dir, &fork, all.len() as u64).expect("copy tail");
        assert!(
            fs::metadata(dir.join(log_prefix::BLOCKS_FILE))
                .expect("blocks")
                .nlink()
                > 1,
            "the fork hard-links the sealed prefix"
        );
        
        log.append(&[frame(100, 200)]).expect("later");
        let _ = fs::remove_dir_all(&dir);
        let copy = LineLog::open_readonly(&fork)
            .expect("open fork")
            .expect("exists");
        assert_eq!(copy.read_all().expect("read fork"), all);
        let sealed_frames = log_prefix::read_stat(&fork).expect("sealed frame count").frames;
        let total_frames = all.len() as u64;
        assert!(sealed_frames > total_frames - sealed_frames);
        for limit in [total_frames, sealed_frames + 1, sealed_frames, 1, 0] {
            let mut bounded = Vec::new();
            copy.for_each_n_from(0, Some(limit), |_, frame| {
                bounded.push(frame);
                Ok(())
            })
            .expect("read frozen fork frames");
            assert_eq!(bounded.len() as u64, limit);
            assert_eq!(bounded, all[..limit as usize], "frame limit {limit}");
        }
        assert_ne!(all, original, "the frozen fork includes the tail slice");
        let _ = fs::remove_dir_all(fork);
    }

    #[test]
    fn a_reopen_from_the_seal_boundary_replays_only_the_tail() {
        let dir = temp("ckpt-tail");
        let log = LineLog::open(&dir).expect("open");
        let frames: Vec<_> = (0..40).map(|n| frame(n, 200)).collect();
        log.append(&frames).expect("append");
        seal_prefix(&log, &SealConfig::test(), &never(), SealCrash::default()).expect("seal");
        let tail_start = log.tail_start().expect("tail start");
        assert!(tail_start > 0);
        let mut leftover = 0u64;
        log.for_each_from(tail_start, |_, _| {
            leftover += 1;
            Ok(())
        })
        .expect("count leftover");
        log.append(&[frame(99, 80), frame(100, 80)]).expect("tail");
        crate::storage::v3::line_log::replay_probe::take();
        let mut replayed = 0u64;
        log.for_each_from(tail_start, |_, _| {
            replayed += 1;
            Ok(())
        })
        .expect("replay tail");
        assert_eq!(
            replayed,
            leftover + 2,
            "an open from the seal boundary visits only the plaintext tail"
        );
        assert_eq!(
            crate::storage::v3::line_log::replay_probe::take(),
            (leftover + 2) as usize,
            "the sealed prefix is not decoded on an open from its boundary"
        );
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_short_tail_is_not_sealed() {
        let dir = temp("short");
        let log = LineLog::open(&dir).expect("open");
        log.append(&[frame(1, 8)]).expect("append");
        assert_eq!(
            seal_prefix(&log, &SealConfig::test(), &never(), SealCrash::default()).expect("idle"),
            SealOutcome::Idle
        );
        assert!(!dir.join(log_prefix::BLOCKS_FILE).is_file());
        let _ = fs::remove_dir_all(dir);
    }
}
