



use std::path::PathBuf;

use synax_runtime_sidecar::storage::jsonl::seglog;

fn main() {
    let Some(path) = std::env::args().nth(1) else {
        eprintln!("usage: plainify_probe <history-log-path>");
        std::process::exit(2);
    };
    let path = PathBuf::from(path);
    let segment = match seglog::Segment::open_readonly(&path) {
        Ok(segment) => segment,
        Err(error) => {
            eprintln!("open failed: {error}");
            std::process::exit(1);
        }
    };
    let committed = segment.committed();
    let prefix = segment.prefix_covered();
    let bytes = match segment.bytes(0, committed) {
        Ok(bytes) => bytes,
        Err(error) => {
            eprintln!("read failed: {error}");
            std::process::exit(1);
        }
    };
    drop(segment);
    if let Err(error) = std::fs::write(&path, &bytes) {
        eprintln!("write failed: {error}");
        std::process::exit(1);
    }
    if let Err(error) = seglog::drop_blocks(&path) {
        eprintln!("drop blocks failed: {error}");
        std::process::exit(1);
    }
    println!(
        "plainified: committed={committed} prefix_was={prefix} written={}",
        bytes.len()
    );
}
