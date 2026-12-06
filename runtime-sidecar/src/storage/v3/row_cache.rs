






use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use super::layout::META_FILE;
use super::{SessionMeta, V3Error, V3Layout, V3Result};


pub fn read(layout: &V3Layout, id: &str) -> V3Result<Option<SessionMeta>> {
    let path = layout.meta_path(id)?;
    match fs::read(&path) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(|error| V3Error::Corrupt(format!("{}: {error}", path.display()))),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}





pub fn write_atomic(layout: &V3Layout, meta: &SessionMeta) -> V3Result<()> {
    let path = layout.meta_path(&meta.id)?;
    let directory = path
        .parent()
        .ok_or_else(|| V3Error::Corrupt(format!("meta path has no directory: {}", path.display())))?
        .to_path_buf();
    fs::create_dir_all(&directory)?;
    let bytes = serde_json::to_vec(meta)?;
    let staging = directory.join(format!("{META_FILE}.{}.tmp", uuid::Uuid::new_v4()));
    let published = publish(&staging, &path, &bytes, true);
    if published.is_err() {
        let _ = fs::remove_file(&staging);
    }
    published
}






pub fn write_cached(layout: &V3Layout, meta: &SessionMeta) -> V3Result<()> {
    let path = layout.meta_path(&meta.id)?;
    let directory = path
        .parent()
        .ok_or_else(|| V3Error::Corrupt(format!("meta path has no directory: {}", path.display())))?
        .to_path_buf();
    fs::create_dir_all(&directory)?;
    let bytes = serde_json::to_vec(meta)?;
    let staging = directory.join(format!("{META_FILE}.{}.tmp", uuid::Uuid::new_v4()));
    let published = publish(&staging, &path, &bytes, false);
    if published.is_err() {
        let _ = fs::remove_file(&staging);
    }
    published
}

fn publish(staging: &Path, path: &Path, bytes: &[u8], sync: bool) -> V3Result<()> {
    {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(staging)?;
        file.write_all(bytes)?;
        if sync {
            file.sync_all()?;
        }
    }
    fs::rename(staging, path)?;
    Ok(())
}






pub fn scan(layout: &V3Layout) -> V3Result<Vec<SessionMeta>> {
    let sessions = layout.sessions();
    let shards = match fs::read_dir(&sessions) {
        Ok(shards) => shards,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error.into()),
    };
    let mut rows = Vec::new();
    for shard in shards {
        let shard = match shard {
            Ok(shard) => shard,
            Err(error) => {
                tracing::warn!(root = %sessions.display(), %error, "skipping unreadable session shard");
                continue;
            }
        };
        if !shard.file_type().map(|kind| kind.is_dir()).unwrap_or(false) {
            continue;
        }
        let entries = match fs::read_dir(shard.path()) {
            Ok(entries) => entries,
            Err(error) => {
                tracing::warn!(shard = %shard.path().display(), %error, "skipping unreadable session shard");
                continue;
            }
        };
        for entry in entries {
            let entry = match entry {
                Ok(entry) => entry,
                Err(error) => {
                    tracing::warn!(shard = %shard.path().display(), %error, "skipping unreadable session entry");
                    continue;
                }
            };
            
            
            
            if !entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false) {
                continue;
            }
            let path = entry.path().join(META_FILE);
            let id = entry.file_name().to_string_lossy().into_owned();
            let bytes = match fs::read(&path) {
                Ok(bytes) => bytes,
                Err(error) if error.kind() == io::ErrorKind::NotFound => {
                    
                    
                    
                    if session_dir_has_log(&entry.path()) {
                        rows.push(SessionMeta::new(&id));
                    }
                    continue;
                }
                Err(error) => {
                    tracing::warn!(path = %path.display(), %error, "skipping unreadable session meta");
                    continue;
                }
            };
            match serde_json::from_slice::<SessionMeta>(&bytes) {
                Ok(row) => rows.push(row),
                Err(error) => {
                    tracing::warn!(path = %path.display(), %error, "skipping unreadable session meta");
                    if session_dir_has_log(&entry.path()) {
                        rows.push(SessionMeta::new(&id));
                    }
                }
            }
        }
    }
    rows.sort_by(|left, right| left.id.cmp(&right.id));
    Ok(rows)
}


pub fn log_exists(layout: &V3Layout, id: &str) -> bool {
    layout
        .log_dir(id)
        .map(|dir| dir.join(super::line_log::LOG_FILE).is_file())
        .unwrap_or(false)
}


fn session_dir_has_log(session_dir: &Path) -> bool {
    session_dir
        .join("log")
        .join(super::line_log::LOG_FILE)
        .is_file()
}


pub fn path(layout: &V3Layout, id: &str) -> V3Result<PathBuf> {
    layout.meta_path(id)
}

#[cfg(test)]
mod tests {
    use super::super::Root;
    use super::*;
    use tempfile::TempDir;

    fn layout() -> (TempDir, V3Layout) {
        let root = TempDir::new().expect("temp root");
        let layout = V3Layout::new(root.path().join("v3"));
        layout.prepare().expect("prepare");
        (root, layout)
    }

    fn row(id: &str, rev: u32) -> SessionMeta {
        SessionMeta {
            id: id.to_owned(),
            rev,
            head: Some(format!("head-{rev}")),
            created_at: Some(1_700_000_000),
            updated_at: Some(1_700_000_100),
            title: Some(format!("title of {id}")),
            ..SessionMeta::new(id)
        }
    }

    #[test]
    fn round_trips_a_row() {
        let (_root, layout) = layout();
        let id = "ars_meta_roundtrip";
        assert_eq!(read(&layout, id).expect("absent meta"), None);
        let row = row(id, 12);
        write_atomic(&layout, &row).expect("write");
        assert_eq!(read(&layout, id).expect("read"), Some(row.clone()));
        assert_eq!(row.root, Some(Root::V3));
        assert!(path(&layout, id).expect("path").is_file());
    }

    #[test]
    fn write_replaces_the_whole_row() {
        let (_root, layout) = layout();
        let id = "ars_meta_replace";
        write_atomic(&layout, &row(id, 1)).expect("first write");
        write_atomic(&layout, &row(id, 2)).expect("second write");
        let stored = read(&layout, id).expect("read").expect("row");
        assert_eq!(stored.rev, 2);
        assert_eq!(stored.head.as_deref(), Some("head-2"));
        
        let directory = path(&layout, id)
            .expect("path")
            .parent()
            .expect("dir")
            .to_path_buf();
        let names: Vec<String> = fs::read_dir(directory)
            .expect("list")
            .map(|entry| {
                entry
                    .expect("entry")
                    .file_name()
                    .to_string_lossy()
                    .into_owned()
            })
            .collect();
        assert_eq!(names, vec![META_FILE.to_owned()]);
    }

    #[test]
    fn scan_skips_a_damaged_row_instead_of_failing() {
        let (_root, layout) = layout();
        for id in ["ars_meta_a", "ars_meta_b", "ars_meta_c"] {
            write_atomic(&layout, &row(id, 1)).expect("write");
        }
        assert_eq!(scan(&layout).expect("scan").len(), 3);
        fs::write(path(&layout, "ars_meta_b").expect("path"), b"{ not json").expect("damage");
        let rows = scan(&layout).expect("scan");
        let ids: Vec<&str> = rows.iter().map(|row| row.id.as_str()).collect();
        assert_eq!(ids, vec!["ars_meta_a", "ars_meta_c"]);
        
        
        fs::create_dir_all(layout.session_dir("ars_meta_empty").expect("dir")).expect("create");
        assert_eq!(scan(&layout).expect("scan").len(), 2);
        let elsewhere = V3Layout::new(layout.root().join("absent"));
        assert!(scan(&elsewhere).expect("scan").is_empty());
    }

    #[test]
    fn read_reports_a_damaged_row_and_rejects_an_escaping_id() {
        let (_root, layout) = layout();
        let id = "ars_meta_damaged";
        write_atomic(&layout, &row(id, 1)).expect("write");
        fs::write(path(&layout, id).expect("path"), b"{").expect("damage");
        match read(&layout, id) {
            Err(V3Error::Corrupt(message)) => assert!(message.contains("meta.json")),
            other => panic!("expected a corrupt row, got {other:?}"),
        }
        assert!(read(&layout, "../escape").is_err());
        assert!(write_atomic(&layout, &row("../escape", 1)).is_err());
    }
}
