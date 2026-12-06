


















use std::fs;
use std::path::{Path, PathBuf};

use super::super::error::{JsonlError, JsonlResult};
use super::super::layout;
use super::SessionHandle;


pub const DEFAULT_SEGMENT_EVENTS: u64 = 2048;

pub const DEFAULT_SEGMENT_BYTES: u64 = 4 * 1024 * 1024;

const MIN_SEGMENT_BYTES: u64 = 64 * 1024;

pub const ENABLED_ENV: &str = "SYNAX_EVENT_RETENTION";
pub const SEGMENT_EVENTS_ENV: &str = "SYNAX_EVENT_SEGMENT_EVENTS";
pub const SEGMENT_BYTES_ENV: &str = "SYNAX_EVENT_SEGMENT_BYTES";

fn enabled_from(raw: Option<&str>) -> bool {
    !matches!(raw.map(str::trim), Some("0" | "off" | "false" | "no"))
}

fn positive(raw: Option<&str>, default: u64, floor: u64) -> u64 {
    raw.and_then(|value| value.trim().parse::<u64>().ok())
        .filter(|value| *value >= floor)
        .unwrap_or(default)
}




static ENABLED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
static SEGMENT_EVENTS: std::sync::OnceLock<u64> = std::sync::OnceLock::new();
static SEGMENT_BYTES: std::sync::OnceLock<u64> = std::sync::OnceLock::new();


pub fn enabled() -> bool {
    *ENABLED.get_or_init(|| enabled_from(std::env::var(ENABLED_ENV).ok().as_deref()))
}


pub fn segment_events() -> u64 {
    *SEGMENT_EVENTS.get_or_init(|| {
        positive(
            std::env::var(SEGMENT_EVENTS_ENV).ok().as_deref(),
            DEFAULT_SEGMENT_EVENTS,
            1,
        )
    })
}


pub fn segment_bytes() -> u64 {
    *SEGMENT_BYTES.get_or_init(|| {
        positive(
            std::env::var(SEGMENT_BYTES_ENV).ok().as_deref(),
            DEFAULT_SEGMENT_BYTES,
            MIN_SEGMENT_BYTES,
        )
    })
}

fn events_dir(session_dir: &Path) -> PathBuf {
    session_dir.join(layout::EVENTS_DIR)
}






pub fn reclaim(handle: &SessionHandle, retain_from: u64) -> JsonlResult<u64> {
    if !enabled() {
        return Ok(0);
    }
    reclaim_in(&events_dir(&handle.session_dir()), retain_from).map_err(JsonlError::io)
}

fn reclaim_in(dir: &Path, retain_from: u64) -> std::io::Result<u64> {
    let mut segments = segments(dir)?;
    let Some(newest) = segments.iter().copied().max() else {
        return Ok(0);
    };
    segments.sort_unstable();
    let mut freed = 0u64;
    let mut removed = false;
    for segment in segments {
        if segment >= retain_from || segment == newest {
            continue;
        }
        let path = layout::segment_dir(dir, segment);
        freed = freed.saturating_add(directory_size(&path).unwrap_or(0));
        fs::remove_dir_all(&path)?;
        removed = true;
    }
    if removed {
        
        if let Ok(parent) = fs::File::open(dir) {
            let _ = parent.sync_all();
        }
    }
    Ok(freed)
}

fn segments(dir: &Path) -> std::io::Result<Vec<u64>> {
    let mut found = Vec::new();
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(found),
        Err(error) => return Err(error),
    };
    for entry in entries.flatten() {
        if !entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            continue;
        }
        let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
            continue;
        };
        if let Ok(number) = name.parse::<u64>() {
            found.push(number);
        }
    }
    Ok(found)
}

fn directory_size(dir: &Path) -> std::io::Result<u64> {
    let mut total = 0u64;
    let mut stack = vec![dir.to_path_buf()];
    while let Some(path) = stack.pop() {
        let entries = match fs::read_dir(&path) {
            Ok(entries) => entries,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error),
        };
        for entry in entries.flatten() {
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() {
                stack.push(entry.path());
            } else if let Ok(metadata) = entry.metadata() {
                total = total.saturating_add(metadata.len());
            }
        }
    }
    Ok(total)
}






pub fn reclaim_below(handle: &SessionHandle, checkpoint_segment: u64) {
    match reclaim(handle, checkpoint_segment) {
        Ok(0) => {}
        Ok(bytes) => tracing::debug!(
            event = "storage.event_segments_reclaimed",
            session_id = handle.id,
            checkpoint_segment,
            bytes,
            "Reclaimed event cache segments"
        ),
        Err(error) => tracing::warn!(
            event = "storage.event_segments_reclaim_failed",
            session_id = handle.id,
            checkpoint_segment,
            error = %error,
            "Event cache segments stay on disk; the session remains readable"
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn root(tag: &str) -> PathBuf {
        let path =
            std::env::temp_dir().join(format!("synax-retention-{tag}-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&path).unwrap();
        path
    }

    fn segment(dir: &Path, number: u64, bytes: usize) {
        let path = layout::segment_dir(dir, number);
        fs::create_dir_all(&path).unwrap();
        fs::write(path.join("evts.000000"), vec![b'x'; bytes]).unwrap();
    }

    #[test]
    fn reclaim_deletes_only_segments_older_than_the_anchor() {
        let dir = root("anchor");
        for number in 0..4 {
            segment(&dir, number, 128);
        }
        let freed = reclaim_in(&dir, 2).unwrap();
        assert_eq!(freed, 256);
        assert_eq!(segments(&dir).unwrap().len(), 2);
        assert!(!layout::segment_dir(&dir, 0).exists());
        assert!(!layout::segment_dir(&dir, 1).exists());
        assert!(layout::segment_dir(&dir, 2).exists());
        assert!(layout::segment_dir(&dir, 3).exists());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn reclaim_never_removes_the_newest_segment() {
        let dir = root("newest");
        for number in 0..2 {
            segment(&dir, number, 64);
        }
        
        reclaim_in(&dir, 99).unwrap();
        assert_eq!(segments(&dir).unwrap(), vec![1]);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn reclaim_of_a_missing_directory_is_a_no_op() {
        let dir = root("missing");
        assert_eq!(reclaim_in(&dir, 4).unwrap(), 0);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn segments_are_capped_below_the_old_sixteen_megabyte_default() {
        assert_eq!(
            positive(None, DEFAULT_SEGMENT_BYTES, MIN_SEGMENT_BYTES),
            4 * 1024 * 1024
        );
        assert_eq!(positive(None, DEFAULT_SEGMENT_EVENTS, 1), 2048);
        
        assert_eq!(
            positive(Some("1"), DEFAULT_SEGMENT_BYTES, MIN_SEGMENT_BYTES),
            DEFAULT_SEGMENT_BYTES
        );
        assert_eq!(
            positive(Some("8388608"), DEFAULT_SEGMENT_BYTES, MIN_SEGMENT_BYTES),
            8 * 1024 * 1024
        );
    }

    #[test]
    fn retention_is_enabled_unless_explicitly_disabled() {
        assert!(enabled_from(None));
        assert!(enabled_from(Some("on")));
        assert!(!enabled_from(Some("off")));
        assert!(!enabled_from(Some("0")));
        assert!(!enabled_from(Some("false")));
    }
}
