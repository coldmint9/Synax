






use std::path::{Path, PathBuf};
use std::time::Instant;

use synax_runtime_sidecar::storage::jsonl::{history::HISTORY_FILE, layout, seglog};

fn main() {
    let Some(root) = std::env::args().nth(1) else {
        eprintln!("usage: storage_bench <store-root> [session-id]");
        std::process::exit(2);
    };
    let root = PathBuf::from(root);
    if let Some(session) = std::env::args().nth(2) {
        report_session(&root, &session);
        return;
    }
    let logs = collect(&root);
    println!("store={} logs={}", root.display(), logs.len());
    if logs.is_empty() {
        return;
    }

    let mut open = Vec::new();
    let mut tail_open = Vec::new();
    let mut read = Vec::new();
    let mut sealed = 0usize;
    let mut plain = 0usize;
    let mut failed = 0usize;
    let mut logical = 0u64;
    let mut blocks = 0u64;
    let mut largest: Vec<(u64, PathBuf)> = Vec::new();

    let started = Instant::now();
    for log in &logs {
        let has_blocks = layout::block_path(log).exists();
        let at = Instant::now();
        let segment = match seglog::Segment::open_readonly(log) {
            Ok(segment) => segment,
            Err(error) => {
                failed += 1;
                eprintln!("open failed: {} {error}", log.display());
                continue;
            }
        };
        open.push(at.elapsed().as_secs_f64() * 1000.0);
        let committed = segment.committed();
        drop(segment);
        
        
        let from = committed.saturating_sub(1024 * 1024);
        let at = Instant::now();
        let _ = seglog::Segment::open_readonly_from(log, from);
        tail_open.push(at.elapsed().as_secs_f64() * 1000.0);
        logical += committed;
        if has_blocks {
            sealed += 1;
            blocks += std::fs::metadata(layout::block_path(log))
                .map(|m| m.len())
                .unwrap_or(0);
        } else {
            plain += 1;
        }
        let end = committed.min(4096);
        let at = Instant::now();
        if let Err(error) = seglog::bytes_between(log, 0, end) {
            failed += 1;
            eprintln!("read failed: {} {error}", log.display());
        }
        read.push(at.elapsed().as_secs_f64() * 1000.0);
        largest.push((committed, log.clone()));
    }
    let scan = started.elapsed().as_secs_f64() * 1000.0;

    println!("--- open (index + block headers only) ---");
    summarise("open", &mut open);
    println!("--- open from a checkpoint 1 MiB behind the end ---");
    summarise("open-from", &mut tail_open);
    println!("--- first 4 KiB read ---");
    summarise("read", &mut read);
    println!("--- volume ---");
    println!(
        "sealed={sealed} plain={plain} failed={failed} logical={:.1}MiB blocks={:.1}MiB ratio={:.1}x",
        logical as f64 / 1048576.0,
        blocks as f64 / 1048576.0,
        if blocks > 0 {
            logical as f64 / blocks as f64
        } else {
            0.0
        }
    );
    println!("every log opened + first read: {scan:.0}ms");

    largest.sort_by(|left, right| right.0.cmp(&left.0));
    println!("--- full replay of the 3 largest logs ---");
    for (committed, log) in largest.iter().take(3) {
        let at = Instant::now();
        match seglog::read_all(log) {
            Ok(frames) => {
                let scanned = at.elapsed().as_secs_f64() * 1000.0;
                
                
                let parse = Instant::now();
                let mut parsed = 0usize;
                for (_, payload) in &frames {
                    if serde_json::from_slice::<serde_json::Value>(payload).is_ok() {
                        parsed += 1;
                    }
                }
                let parse_ms = parse.elapsed().as_secs_f64() * 1000.0;
                println!(
                    "{:.1}MiB: frame={:.0}ms parse={:.0}ms ({} frames, {parsed} parsed)",
                    *committed as f64 / 1048576.0,
                    scanned,
                    parse_ms,
                    frames.len()
                );
            }
            Err(error) => println!("{:.1}MiB: failed {error}", *committed as f64 / 1048576.0),
        }
    }
}



fn report_session(root: &Path, session: &str) {
    let Ok(directory) = layout::session_dir(root, session) else {
        eprintln!("invalid session id: {session}");
        std::process::exit(2);
    };
    let log = layout::history_dir(&directory).join(HISTORY_FILE);
    println!("session={session}");
    let active = directory.join("ACTIVE");
    println!(
        "active={} pid={}",
        active.exists(),
        std::fs::read_to_string(&active).unwrap_or_default().trim()
    );
    match seglog::Segment::open_readonly(&log) {
        Ok(segment) => {
            let committed = segment.committed();
            let prefix = segment.prefix_covered();
            println!(
                "history: committed={:.2}MiB sealed={:.2}MiB plain-tail={:.2}MiB recovery={:?}",
                committed as f64 / 1048576.0,
                prefix as f64 / 1048576.0,
                (committed - prefix) as f64 / 1048576.0,
                segment.recovery()
            );
        }
        Err(error) => println!("history: unreadable {error}"),
    }
    for name in [HISTORY_FILE, layout::BLOCKS_FILE, layout::BLOCK_INDEX_FILE] {
        let path = layout::history_dir(&directory).join(name);
        match std::fs::metadata(&path) {
            Ok(metadata) => println!("  {name}: {:.2}MiB", metadata.len() as f64 / 1048576.0),
            Err(_) => println!("  {name}: absent"),
        }
    }
    let mut segment_bytes = 0u64;
    if let Ok(segments) = std::fs::read_dir(directory.join("events-v2")) {
        for segment in segments.flatten() {
            let Ok(files) = std::fs::read_dir(segment.path()) else {
                continue;
            };
            for file in files.flatten() {
                segment_bytes += file.metadata().map(|m| m.len()).unwrap_or(0);
            }
        }
    }
    println!("events-v2: {:.2}MiB", segment_bytes as f64 / 1048576.0);
    for name in [
        "runtime-checkpoint.bin",
        "stream-receipts.ring",
        "list-summary.json",
    ] {
        if let Ok(metadata) = std::fs::metadata(directory.join(name)) {
            println!("  {name}: {:.2}MiB", metadata.len() as f64 / 1048576.0);
        }
    }
}

fn collect(root: &Path) -> Vec<PathBuf> {
    let mut logs = Vec::new();
    let Ok(shards) = std::fs::read_dir(root.join(layout::SESSIONS_DIR)) else {
        return logs;
    };
    for shard in shards.flatten() {
        if !shard.file_type().is_ok_and(|kind| kind.is_dir()) {
            continue;
        }
        let Ok(sessions) = std::fs::read_dir(shard.path()) else {
            continue;
        };
        for session in sessions.flatten() {
            if !session.file_type().is_ok_and(|kind| kind.is_dir()) {
                continue;
            }
            let log = layout::history_dir(&session.path()).join(HISTORY_FILE);
            if log.exists() {
                logs.push(log);
            }
        }
    }
    logs
}

fn summarise(label: &str, samples: &mut [f64]) {
    if samples.is_empty() {
        println!("{label}: no samples");
        return;
    }
    samples.sort_by(|left, right| left.partial_cmp(right).expect("finite"));
    let at = |fraction: f64| {
        let index = ((samples.len() - 1) as f64 * fraction).round() as usize;
        samples[index]
    };
    let total: f64 = samples.iter().sum();
    println!(
        "{label}: n={} p50={:.2}ms p95={:.2}ms max={:.2}ms total={:.0}ms",
        samples.len(),
        at(0.50),
        at(0.95),
        samples[samples.len() - 1],
        total
    );
}
