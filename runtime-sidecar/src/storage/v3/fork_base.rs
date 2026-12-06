















use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};

use super::error::{V3Error, V3Result};
use super::line_log::{FramePos, LineLog, LOG_FILE};
use super::Frame;


pub const FORK_DIR: &str = "fork";

pub const MANIFEST_FILE: &str = "base.json";

const VERSION: u32 = 1;


#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct BaseEntry {
    
    pub session: String,
    
    pub from: String,
    
    pub to: String,
    
    pub frames: u64,
    
    pub log: String,
}

impl BaseEntry {
    fn link_dir(&self, root: &Path) -> PathBuf {
        root.join(&self.log)
    }
}


#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ForkBase {
    version: u32,
    target: String,
    
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request: Option<String>,
    
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub identity: Option<String>,
    
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    pub bases: Vec<BaseEntry>,
    
    #[serde(skip)]
    dir: PathBuf,
}

impl ForkBase {
    pub fn new(target: &str, dir: PathBuf, bases: Vec<BaseEntry>) -> Self {
        Self {
            version: VERSION,
            target: target.to_owned(),
            request: None,
            identity: None,
            result: None,
            bases,
            dir,
        }
    }

    
    pub fn load(session_dir: &Path, target: &str) -> V3Result<Option<Self>> {
        let dir = session_dir.join(FORK_DIR);
        let path = dir.join(MANIFEST_FILE);
        let bytes = match fs::read(&path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error.into()),
        };
        let mut base: Self = serde_json::from_slice(&bytes).map_err(|error| {
            V3Error::Corrupt(format!("{}: {error}", path.display()))
        })?;
        if base.version != VERSION {
            return Err(V3Error::Corrupt(format!(
                "{}: unsupported fork base version {}",
                path.display(),
                base.version
            )));
        }
        if base.target != target {
            return Err(V3Error::Corrupt(format!(
                "{}: fork base belongs to {}",
                path.display(),
                base.target
            )));
        }
        base.dir = dir;
        Ok(Some(base))
    }

    
    pub fn exists(session_dir: &Path) -> bool {
        session_dir.join(FORK_DIR).join(MANIFEST_FILE).is_file()
    }

    
    pub fn total_frames(&self) -> u64 {
        self.bases.iter().map(|entry| entry.frames).sum()
    }

    
    pub fn log_path(&self, index: usize) -> Option<PathBuf> {
        self.bases
            .get(index)
            .map(|entry| entry.link_dir(&self.dir).join(LOG_FILE))
    }

    
    
    
    
    
    
    pub fn visit(
        &self,
        mut f: impl FnMut(usize, u64, FramePos, Frame) -> V3Result<()>,
    ) -> V3Result<()> {
        let mut ordinal = 0u64;
        for (index, entry) in self.bases.iter().enumerate() {
            let dir = entry.link_dir(&self.dir);
            let log = LineLog::open_readonly(&dir)?.ok_or_else(|| {
                V3Error::Corrupt(format!("{}: fork base log is missing", dir.display()))
            })?;
            let mut delivered = 0u64;
            log.for_each_n_from(0, Some(entry.frames), |position, frame| {
                delivered += 1;
                let current = ordinal;
                ordinal += 1;
                f(index, current, position, frame)
            })?;
            
            
            if delivered != entry.frames {
                return Err(V3Error::Corrupt(format!(
                    "{}: fork base holds {delivered} of {} frames",
                    dir.display(),
                    entry.frames
                )));
            }
        }
        Ok(())
    }
}


pub fn log_name(index: usize) -> String {
    format!("base-{index:04}")
}





pub fn staging_dir(session_dir: &Path, request: &str) -> PathBuf {
    let key = crate::storage::jsonl::layout::sha256_hex(request.as_bytes());
    session_dir.join(format!(".fork-{}", &key[..32]))
}







pub fn link_log(staging: &Path, name: &str, source: &Path) -> V3Result<()> {
    let dir = staging.join(name);
    fs::create_dir_all(&dir)?;
    let destination = dir.join(LOG_FILE);
    if destination.exists() {
        return Ok(());
    }
    match fs::hard_link(source, &destination) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => Ok(()),
        Err(_) => {
            fs::copy(source, &destination)?;
            fs::File::open(&destination)?.sync_all()?;
            Ok(())
        }
    }
}





pub fn empty_log(staging: &Path, name: &str) -> V3Result<()> {
    let dir = staging.join(name);
    fs::create_dir_all(&dir)?;
    fs::File::create(dir.join(LOG_FILE))?.sync_all()?;
    Ok(())
}


pub fn write_manifest(staging: &Path, base: &ForkBase) -> V3Result<()> {
    let path = staging.join(MANIFEST_FILE);
    let temporary = staging.join(format!("{MANIFEST_FILE}.next"));
    let bytes = serde_json::to_vec(base)?;
    fs::write(&temporary, &bytes)?;
    fs::File::open(&temporary)?.sync_all()?;
    fs::rename(&temporary, &path)?;
    crate::storage::jsonl::portable_io::sync_directory(staging)?;
    Ok(())
}





pub fn publish(staging: &Path, session_dir: &Path) -> V3Result<()> {
    let destination = session_dir.join(FORK_DIR);
    if destination.exists() {
        return Err(V3Error::Corrupt(format!(
            "{}: a fork base was already published",
            destination.display()
        )));
    }
    fs::rename(staging, &destination)?;
    crate::storage::jsonl::portable_io::sync_directory(session_dir)?;
    Ok(())
}


pub fn discard_staging(staging: &Path) {
    if let Err(error) = fs::remove_dir_all(staging)
        && error.kind() != std::io::ErrorKind::NotFound
    {
        tracing::warn!(
            event = "storage.fork_staging_cleanup_failed",
            path = %staging.display(),
            error = %error,
            "A staging directory will be cleaned on the next fork attempt"
        );
    }
}






pub fn clear_staging(session_dir: &Path) {
    let Ok(entries) = fs::read_dir(session_dir) else {
        return;
    };
    for entry in entries.flatten() {
        if entry
            .file_name()
            .to_string_lossy()
            .starts_with(".fork-")
        {
            discard_staging(&entry.path());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(session: &str, from: &str, to: &str, frames: u64, log: &str) -> BaseEntry {
        BaseEntry {
            session: session.into(),
            from: from.into(),
            to: to.into(),
            frames,
            log: log.into(),
        }
    }

    #[test]
    fn a_manifest_round_trips_and_rejects_another_target() {
        let root = std::env::temp_dir().join(format!("fork-base-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(root.join(FORK_DIR)).unwrap();
        let mut base = ForkBase::new(
            "target",
            root.join(FORK_DIR),
            vec![entry("source", "source", "target", 7, "base-0000")],
        );
        base.request = Some("r".into());
        write_manifest(&root.join(FORK_DIR), &base).unwrap();
        let loaded = ForkBase::load(&root, "target").unwrap().expect("base");
        assert_eq!(loaded.total_frames(), 7);
        assert_eq!(loaded.bases, base.bases);
        assert!(ForkBase::load(&root, "other").is_err());
        fs::remove_dir_all(root).unwrap();
    }
}
