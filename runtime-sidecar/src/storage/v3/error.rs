

use std::path::PathBuf;

use thiserror::Error;

use super::BlobId;

pub type V3Result<T> = Result<T, V3Error>;

#[derive(Debug, Error)]
pub enum V3Error {
    #[error("io: {0}")]
    Io(#[from] std::io::Error),
    #[error("json: {0}")]
    Json(#[from] serde_json::Error),
    
    
    #[error("blob missing: {0}")]
    BlobMissing(BlobId),
    #[error("invalid blob id: {0}")]
    InvalidBlobId(String),
    #[error("not a v3 data root: {0}")]
    NotV3Root(PathBuf),
    #[error("unknown session: {0}")]
    UnknownSession(String),
    
    #[error("corrupt storage: {0}")]
    Corrupt(String),
    
    
    
    
    #[error("session unavailable ({kind}): {detail}")]
    Unavailable { kind: String, detail: String },
    
    #[error("import not verified: {0}")]
    NotVerified(String),
    #[error("v2 is read-only: {0}")]
    ReadOnlyV2(String),
}

impl V3Error {
    
    
    
    
    pub(crate) fn failure_kind(&self) -> Option<&'static str> {
        match self {
            Self::Corrupt(_) => Some("corrupt"),
            Self::BlobMissing(_) => Some("blob_missing"),
            _ => None,
        }
    }

    
    
    
    
    
    
    
    pub(crate) fn from_rendered(detail: &str) -> Self {
        if detail.starts_with("io: ") {
            return Self::Io(std::io::Error::other(detail.to_owned()));
        }
        if let Some(raw) = detail.split("blob missing: ").nth(1)
            && let Ok(id) = BlobId::parse(raw.trim())
        {
            return Self::BlobMissing(id);
        }
        Self::Corrupt(detail.to_owned())
    }
}
