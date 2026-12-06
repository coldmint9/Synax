











use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;

use super::line_log::{LOG_FILE, LineLog};
use super::row_cache;
use super::{
    BlobId, Frame, Root, SessionMeta, V3Error, V3Layout, V3Result, V3Store, V3StoreApi, is_blob_ref,
};


pub const MODE_TRUNCATE: &str = "truncate";

pub const MODE_CONVERT: &str = "convert";


#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepairReport {
    
    pub mode: &'static str,
    
    pub keep_frames: u64,
    
    
    pub drop_frames: u64,
    
    pub keep_commit: u64,
    
    pub missing_payloads: usize,
    
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quarantine: Option<String>,
    
    #[serde(skip_serializing_if = "Option::is_none")]
    pub frames: Option<u64>,
}



pub fn repair_session(store: &V3Store, id: &str, dry_run: bool) -> V3Result<RepairReport> {
    
    
    store.release_writer(id);
    let layout = store.layout();
    let Some(log) = LineLog::open_existing(layout.log_dir(id)?)? else {
        return Err(V3Error::UnknownSession(id.to_owned()));
    };
    let path = log.log_path();
    let bytes = fs::read(&path)?;
    let (frames, end) = decode_complete(&bytes, &path)?;
    let residual = bytes.len() as u64 > end;
    let keep_frames = frames.len() as u64;
    let keep_commit = frames
        .iter()
        .filter(|frame| frame.t == "rec.commit_v2")
        .count() as u64;
    let missing_payloads = missing_payloads(store, &frames);
    let mut quarantine = None;
    if !dry_run && residual {
        let copy = quarantine_path(&layout, id)?;
        fs::copy(&path, &copy)?;
        let file = OpenOptions::new().write(true).open(&path)?;
        file.set_len(end)?;
        
        
        let mut meta = row_cache::read(&layout, id)?.unwrap_or_else(|| SessionMeta::new(id));
        meta.rev = u32::try_from(keep_frames).map_err(|_| {
            V3Error::Corrupt("frame count exceeds the revision number space".to_owned())
        })?;
        
        
        
        
        
        meta.covered = Some(end);
        meta.commits = Some(keep_commit);
        meta.rev_at_covered = Some(u64::from(meta.rev));
        meta.root.get_or_insert(Root::V3);
        meta.row = None;
        meta.row_rev = 0;
        row_cache::write_atomic(&layout, &meta)?;
        quarantine = Some(copy.display().to_string());
    }
    Ok(RepairReport {
        mode: MODE_TRUNCATE,
        keep_frames,
        drop_frames: u64::from(residual),
        keep_commit,
        missing_payloads,
        quarantine,
        frames: None,
    })
}

fn decode_complete(bytes: &[u8], path: &Path) -> V3Result<(Vec<Frame>, u64)> {
    crate::storage::session_log::decode_lines::<Frame>(bytes, &path.display().to_string())
        .map_err(V3Error::from)
}

fn quarantine_path(layout: &V3Layout, id: &str) -> V3Result<PathBuf> {
    Ok(layout
        .log_dir(id)?
        .join(format!("{LOG_FILE}.repair-{}", uuid::Uuid::new_v4())))
}






fn missing_payloads(store: &V3Store, frames: &[Frame]) -> usize {
    let mut missing = HashSet::new();
    for frame in frames {
        visit_blob_refs(&frame.value, &mut |raw| {
            let Ok(id) = BlobId::parse(raw) else {
                
                missing.insert(raw.to_owned());
                return;
            };
            if store.blob(&id).is_err() {
                missing.insert(raw.to_owned());
            }
        });
    }
    missing.len()
}

fn visit_blob_refs(value: &Value, visit: &mut impl FnMut(&str)) {
    if let Some(id) = is_blob_ref(value) {
        visit(id);
        return;
    }
    match value {
        Value::Object(map) => {
            for value in map.values() {
                visit_blob_refs(value, visit);
            }
        }
        Value::Array(items) => {
            for value in items {
                visit_blob_refs(value, visit);
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tempfile::TempDir;

    const ID: &str = "repair-session";

    fn store() -> (TempDir, std::sync::Arc<V3Store>, V3Layout) {
        let dir = TempDir::new().expect("temp root");
        let layout = V3Layout::new(dir.path().join("v3"));
        layout.prepare().expect("prepare root");
        let store = super::super::session::test_support::test_store(layout.root());
        (dir, store, layout)
    }

    fn log(layout: &V3Layout) -> LineLog {
        LineLog::open(layout.log_dir(ID).expect("log dir")).expect("open log")
    }

    #[test]
    fn a_torn_tail_is_truncated_and_quarantined() {
        let (_dir, store, layout) = store();
        let log = log(&layout);
        log.append(&[Frame::new("test", json!({"n": 1}))])
            .expect("append frame");
        let path = log.log_path();
        let mut file = OpenOptions::new().append(true).open(&path).expect("open");
        use std::io::Write;
        file.write_all(br#"{"v":3,"t":"test","value":{"n":"#)
            .expect("write torn tail");

        let dry = repair_session(&store, ID, true).expect("dry run");
        assert_eq!(dry.keep_frames, 1);
        assert_eq!(dry.drop_frames, 1);
        assert!(dry.quarantine.is_none());

        let applied = repair_session(&store, ID, false).expect("apply");
        assert_eq!(applied.keep_frames, 1);
        assert!(applied.quarantine.is_some());
        assert_eq!(
            LineLog::open_existing(layout.log_dir(ID).expect("dir"))
                .expect("reopen")
                .expect("log")
                .read_all()
                .expect("read")
                .len(),
            1
        );
    }

    
    
    
    
    #[test]
    fn a_repair_publishes_the_extent_its_revision_describes() {
        let (_dir, store, layout) = store();
        let log = log(&layout);
        for n in 0..3 {
            log.append(&[Frame::new("test", json!({ "n": n }))])
                .expect("append");
        }
        let healthy = log.covered().expect("covered");
        let mut meta = SessionMeta::new(ID);
        meta.rev = 3;
        meta.covered = Some(healthy);
        meta.commits = Some(0);
        row_cache::write_atomic(&layout, &meta).expect("publish the healthy triple");

        for n in 3..5 {
            log.append(&[Frame::new("test", json!({ "n": n }))])
                .expect("append");
        }
        let mut file = OpenOptions::new()
            .append(true)
            .open(log.log_path())
            .expect("open");
        {
            use std::io::Write;
            file.write_all(br#"{"v":3,"t":"test","value":{"n":"#)
                .expect("write torn tail");
        }
        drop(file);

        let applied = repair_session(&store, ID, false).expect("repair");
        assert_eq!(applied.keep_frames, 5);

        let repaired = row_cache::read(&layout, ID)
            .expect("read meta")
            .expect("meta");
        assert_eq!(repaired.rev, 5);
        assert_eq!(
            repaired.covered,
            Some(log.covered().expect("covered")),
            "the extent must be the cut point the revision counts from"
        );
        assert_eq!(repaired.commits, Some(0));
    }

    #[test]
    fn a_healthy_log_needs_no_repair() {
        let (_dir, store, layout) = store();
        let log = log(&layout);
        log.append(&[
            Frame::new("test", json!({"n": 1})),
            Frame::new("rec.commit_v2", json!({"c": 1, "n": 2})),
        ])
        .expect("append frames");

        let report = repair_session(&store, ID, true).expect("dry run");
        assert_eq!(report.keep_frames, 2);
        assert_eq!(report.drop_frames, 0);
        assert_eq!(report.keep_commit, 1);
        assert!(report.quarantine.is_none());
    }

    #[test]
    fn a_missing_payload_is_reported_not_rewritten() {
        let (_dir, store, layout) = store();
        let log = log(&layout);
        log.append(&[Frame::new("test", json!({"$blob": "sha256:missing"}))])
            .expect("append frame");

        let report = repair_session(&store, ID, true).expect("dry run");
        assert_eq!(report.missing_payloads, 1);
        assert_eq!(report.keep_frames, 1);
    }
}
