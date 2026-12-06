






use std::time::Instant;

use synax_runtime_sidecar::office;

fn main() {
    let path = match std::env::args().nth(1) {
        Some(path) => std::path::PathBuf::from(path),
        None => {
            eprintln!("用法：cargo run --release --example office_extract -- <file>");
            std::process::exit(2);
        }
    };
    let started = Instant::now();
    match office::extract_file(&path) {
        Ok(outcome) => {
            let elapsed = started.elapsed();
            println!(
                "kind={} textChars={} images={} warnings={} elapsed={:.1}ms",
                outcome.kind.as_str(),
                outcome.text.len(),
                outcome.images.len(),
                outcome.warnings.len(),
                elapsed.as_secs_f64() * 1000.0
            );
            println!(
                "stats sheets={} cells={} slides={} paragraphs={} truncated={}",
                outcome.stats.sheets,
                outcome.stats.cells,
                outcome.stats.slides,
                outcome.stats.paragraphs,
                outcome.stats.truncated
            );
            for warning in &outcome.warnings {
                println!("warning: {warning}");
            }
        }
        Err(error) => {
            eprintln!("解析失败：{error}");
            std::process::exit(1);
        }
    }
}
