




use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use super::BlobId;
use super::error::{V3Error, V3Result};


pub const ROOT_NAME: &str = "v3";

pub const V2_ROOT_NAME: &str = "v2";

pub const SIDECAR_DIR: &str = "runtime-sidecar";
pub const SESSIONS_DIR: &str = "sessions";
pub const BLOBS_DIR: &str = "blobs";
pub const METRICS_DIR: &str = "metrics";
pub const PAYLOADS_DIR: &str = "payloads";




pub const STAND_IN_DIR: &str = "receipts";
pub const META_FILE: &str = "meta.json";
pub const INDEX_FILE: &str = "index.bin";
pub const BLOBS_REF_FILE: &str = "blobs.ref";

pub const RUNTIME_CKPT_FILE: &str = "runtime.ckpt";

pub const HISTORY_CKPT_FILE: &str = "history.ckpt";
pub const READONLY_LOCK_FILE: &str = "readonly.lock";
pub const UPGRADED_MARKER_FILE: &str = "upgraded-to-v3.json";


pub fn shard(session_id: &str) -> String {
    let digest = Sha256::digest(session_id.as_bytes());
    let mut out = String::with_capacity(2);
    for byte in &digest[..1] {
        out.push(char::from_digit((byte >> 4) as u32, 16).expect("nibble"));
        out.push(char::from_digit((byte & 0xf) as u32, 16).expect("nibble"));
    }
    out
}



pub fn validate_session_id(id: &str) -> V3Result<()> {
    let valid = !id.is_empty()
        && id.len() <= 200
        && !matches!(id, "." | "..")
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b':' | b'@'));

    if valid {
        Ok(())
    } else {
        Err(V3Error::Corrupt(format!("invalid session id: {id:?}")))
    }
}








#[derive(Clone, Debug, PartialEq, Eq)]
pub struct V3Layout {
    root: PathBuf,
    sessions_root: Option<PathBuf>,
}

impl V3Layout {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self {
            root: root.into(),
            sessions_root: None,
        }
    }

    
    
    
    
    
    
    
    pub fn staged(&self, sessions_root: impl Into<PathBuf>) -> Self {
        Self {
            root: self.root.clone(),
            sessions_root: Some(sessions_root.into()),
        }
    }

    
    
    
    
    pub fn open_checked(root: impl Into<PathBuf>) -> V3Result<Self> {
        let layout = Self::new(root);
        match layout.root.file_name().and_then(|name| name.to_str()) {
            Some(ROOT_NAME) => Ok(layout),
            _ => Err(V3Error::NotV3Root(layout.root)),
        }
    }

    
    
    
    
    pub fn from_store_root(store_root: &Path) -> Option<Self> {
        let data = store_root.parent()?.parent()?;
        Self::open_checked(data).ok()
    }

    
    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn sidecar(&self) -> PathBuf {
        self.root.join(SIDECAR_DIR)
    }

    
    
    
    
    
    
    
    pub fn store_root(&self) -> PathBuf {
        self.sidecar().join("jsonl")
    }

    
    
    
    
    
    
    
    pub fn stand_in(&self) -> PathBuf {
        self.sidecar().join(STAND_IN_DIR)
    }

    pub fn sessions(&self) -> PathBuf {
        self.sessions_root
            .clone()
            .unwrap_or_else(|| self.sidecar().join(SESSIONS_DIR))
    }

    pub fn session_dir(&self, session_id: &str) -> V3Result<PathBuf> {
        validate_session_id(session_id)?;
        Ok(self.sessions().join(shard(session_id)).join(session_id))
    }

    pub fn meta_path(&self, session_id: &str) -> V3Result<PathBuf> {
        Ok(self.session_dir(session_id)?.join(META_FILE))
    }

    pub fn index_path(&self, session_id: &str) -> V3Result<PathBuf> {
        Ok(self.session_dir(session_id)?.join(INDEX_FILE))
    }

    pub fn blobs_ref_path(&self, session_id: &str) -> V3Result<PathBuf> {
        Ok(self.session_dir(session_id)?.join(BLOBS_REF_FILE))
    }

    
    
    pub fn runtime_ckpt_path(&self, session_id: &str) -> V3Result<PathBuf> {
        Ok(self.session_dir(session_id)?.join(RUNTIME_CKPT_FILE))
    }

    
    pub fn history_ckpt_path(&self, session_id: &str) -> V3Result<PathBuf> {
        Ok(self.session_dir(session_id)?.join(HISTORY_CKPT_FILE))
    }

    pub fn log_dir(&self, session_id: &str) -> V3Result<PathBuf> {
        Ok(self.session_dir(session_id)?.join("log"))
    }

    pub fn blobs(&self) -> PathBuf {
        self.sidecar().join(BLOBS_DIR)
    }

    pub fn blob_path(&self, blob: &BlobId) -> PathBuf {
        let raw = blob.as_str();
        self.blobs().join(&raw[..2]).join(raw)
    }

    pub fn metrics(&self) -> PathBuf {
        self.sidecar().join(METRICS_DIR)
    }

    pub fn metrics_path(&self, session_id: &str) -> V3Result<PathBuf> {
        validate_session_id(session_id)?;
        Ok(self.metrics().join(format!("{session_id}.jsonl")))
    }

    
    pub fn payloads(&self) -> PathBuf {
        self.sidecar().join(PAYLOADS_DIR)
    }

    
    pub fn prepare(&self) -> V3Result<()> {
        for dir in [
            self.sidecar(),
            self.sessions(),
            self.blobs(),
            self.metrics(),
        ] {
            std::fs::create_dir_all(&dir)?;
        }
        Ok(())
    }

    
    pub fn prepare_session(&self, session_id: &str) -> V3Result<PathBuf> {
        let dir = self.session_dir(session_id)?;
        std::fs::create_dir_all(dir.join("log"))?;
        Ok(dir)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_derive_from_the_root() {
        let layout = V3Layout::new("/tmp/v3");
        assert_eq!(
            layout.sessions(),
            Path::new("/tmp/v3/runtime-sidecar/sessions")
        );
        assert_eq!(layout.blobs(), Path::new("/tmp/v3/runtime-sidecar/blobs"));
        
        
        assert_eq!(
            layout.store_root(),
            Path::new("/tmp/v3/runtime-sidecar/jsonl")
        );
    }

    #[test]
    fn session_dir_is_sharded_and_validated() {
        let layout = V3Layout::new("/tmp/v3");
        let dir = layout
            .session_dir("ars_940f10c545e44601806e1364c7c4fa7e")
            .unwrap();
        assert!(dir.ends_with("ars_940f10c545e44601806e1364c7c4fa7e"));
        assert_eq!(
            dir.parent().unwrap(),
            layout
                .sessions()
                .join(shard("ars_940f10c545e44601806e1364c7c4fa7e"))
        );
        assert!(layout.session_dir("../escape").is_err());
        assert!(layout.session_dir("").is_err());
    }

    #[test]
    fn blob_path_is_two_level() {
        let layout = V3Layout::new("/tmp/v3");
        let blob = BlobId::of(b"hello");
        let path = layout.blob_path(&blob);
        assert_eq!(
            path.parent().unwrap(),
            layout.blobs().join(&blob.as_str()[..2])
        );
        assert_eq!(path.file_name().unwrap().to_str().unwrap(), blob.as_str());
    }

    #[test]
    fn checked_root_requires_v3_component() {
        assert!(V3Layout::open_checked("/tmp/home/.synax/v3").is_ok());
        match V3Layout::open_checked("/tmp/home/.synax/v2") {
            Err(V3Error::NotV3Root(_)) => {}
            other => panic!("expected NotV3Root, got {other:?}"),
        }
    }
}
