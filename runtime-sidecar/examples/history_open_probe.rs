





use std::path::PathBuf;
use std::time::Instant;

use synax_runtime_sidecar::storage::jsonl::history::HistorySession;

fn main() {
    
    
    let _ = tracing_subscriber::fmt()
        .with_max_level(tracing::Level::DEBUG)
        .with_writer(std::io::stderr)
        .try_init();
    let mut args = std::env::args().skip(1);
    let Some(root) = args.next() else {
        eprintln!("usage: history_open_probe <store-root> <session-id>");
        std::process::exit(2);
    };
    let Some(session) = args.next() else {
        eprintln!("usage: history_open_probe <store-root> <session-id>");
        std::process::exit(2);
    };
    let root = PathBuf::from(root);
    let started = Instant::now();
    let opened = match HistorySession::open(&root, &session) {
        Ok(opened) => opened,
        Err(error) => {
            eprintln!("open failed: {error}");
            std::process::exit(1);
        }
    };
    let elapsed = started.elapsed().as_secs_f64() * 1000.0;
    let index = opened.read();
    println!(
        "open={elapsed:.1}ms messages={} aux={} order={}",
        index.entity_keys("message").count(),
        index.aux_entries("").count(),
        index.order.len(),
    );
}
