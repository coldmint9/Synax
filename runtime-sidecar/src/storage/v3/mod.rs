














pub mod blobs;
pub mod compat;
pub mod derived;
pub mod error;
pub(crate) mod failures;


pub mod fork_base;
pub mod import;
pub mod layout;
pub mod line_log;
pub mod list_index;
pub(crate) mod log_prefix;
pub mod project;
pub mod repair;
pub mod row_cache;
pub mod runtime_root;
pub mod runtime_store;
pub mod seal;
pub mod seal_queue;
pub mod session;
pub mod sink;

pub use error::{V3Error, V3Result};
pub use layout::V3Layout;
pub use session::V3Store;

use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};


#[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct BlobId(String);

impl BlobId {
    
    pub fn of(bytes: &[u8]) -> Self {
        let digest = Sha256::digest(bytes);
        let mut hex = String::with_capacity(64);
        for byte in digest {
            hex.push(char::from_digit((byte >> 4) as u32, 16).expect("nibble"));
            hex.push(char::from_digit((byte & 0xf) as u32, 16).expect("nibble"));
        }
        Self(hex)
    }

    
    pub fn parse(raw: &str) -> V3Result<Self> {
        let valid = raw.len() == 64
            && raw
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
        if valid {
            Ok(Self(raw.to_owned()))
        } else {
            Err(V3Error::InvalidBlobId(raw.to_owned()))
        }
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Display for BlobId {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl Serialize for BlobId {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.0)
    }
}

impl<'de> Deserialize<'de> for BlobId {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let raw = String::deserialize(deserializer)?;
        BlobId::parse(&raw).map_err(serde::de::Error::custom)
    }
}


pub fn blob_ref(id: &BlobId) -> Value {
    serde_json::json!({ "$blob": id.as_str() })
}


pub fn is_blob_ref(value: &Value) -> Option<&str> {
    let object = value.as_object()?;
    if object.len() != 1 {
        return None;
    }
    object.get("$blob").and_then(Value::as_str)
}


pub const FRAME_VERSION: u32 = 3;



pub const BLOB_THRESHOLD: usize = 2 * 1024;

pub const KIND_OBJ: &str = "obj";
pub const KIND_HEAD: &str = "head";
pub const KIND_INDEX: &str = "index";
pub const KIND_RECEIPT: &str = "rcpt";
pub const KIND_WORK: &str = "work";
pub const KIND_SEAL: &str = "seal";

pub const KIND_AUX: &str = "aux";




pub(crate) const RUNTIME_MARKER: &str = "runtimeMigrated";

pub const KNOWN_KINDS: [&str; 7] = [
    KIND_OBJ,
    KIND_HEAD,
    KIND_INDEX,
    KIND_RECEIPT,
    KIND_WORK,
    KIND_SEAL,
    KIND_AUX,
];



pub fn is_known_kind(kind: &str) -> bool {
    KNOWN_KINDS.contains(&kind)
}





#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Frame {
    
    pub v: u32,
    
    pub t: String,
    
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub refs: Vec<String>,
    #[serde(default)]
    pub value: Value,
}

impl Frame {
    pub fn new(kind: &str, value: Value) -> Self {
        Self {
            v: FRAME_VERSION,
            t: kind.to_owned(),
            id: None,
            refs: Vec::new(),
            value,
        }
    }

    pub fn object(id: &str, refs: Vec<String>, value: Value) -> Self {
        Self {
            id: Some(id.to_owned()),
            refs,
            ..Self::new(KIND_OBJ, value)
        }
    }

    pub fn decode(bytes: &[u8]) -> V3Result<Self> {
        let frame: Self = serde_json::from_slice(bytes)?;
        if frame.v != FRAME_VERSION {
            return Err(V3Error::Corrupt(format!(
                "unsupported frame version {} (expected {FRAME_VERSION})",
                frame.v
            )));
        }
        Ok(frame)
    }

    pub fn encode(&self) -> V3Result<Vec<u8>> {
        Ok(serde_json::to_vec(self)?)
    }

    pub fn is_known(&self) -> bool {
        is_known_kind(&self.t)
    }
}


#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Root {
    V2,
    V3,
}

impl Root {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::V2 => "v2",
            Self::V3 => "v3",
        }
    }
}











#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct SessionMeta {
    pub id: String,
    #[serde(default)]
    pub rev: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub head: Option<String>,
    #[serde(default)]
    pub root: Option<Root>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    
    
    
    
    
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub row: Option<Box<serde_json::value::RawValue>>,
    
    
    #[serde(default)]
    pub row_rev: u32,
    
    
    
    
    
    
    
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub covered: Option<u64>,
    
    
    
    
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub commits: Option<u64>,
    
    
    
    
    
    
    
    
    
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rev_at_covered: Option<u64>,
    #[serde(default, flatten)]
    pub extra: serde_json::Map<String, Value>,
}

impl PartialEq for SessionMeta {
    fn eq(&self, other: &Self) -> bool {
        self.id == other.id
            && self.rev == other.rev
            && self.head == other.head
            && self.root == other.root
            && self.created_at == other.created_at
            && self.updated_at == other.updated_at
            && self.title == other.title
            && raw_text(&self.row) == raw_text(&other.row)
            && self.row_rev == other.row_rev
            && self.covered == other.covered
            && self.commits == other.commits
            && self.rev_at_covered == other.rev_at_covered
            && self.extra == other.extra
    }
}

fn raw_text(row: &Option<Box<serde_json::value::RawValue>>) -> Option<&str> {
    row.as_deref().map(serde_json::value::RawValue::get)
}

impl SessionMeta {
    pub fn new(id: &str) -> Self {
        Self {
            id: id.to_owned(),
            root: Some(Root::V3),
            ..Self::default()
        }
    }

    
    
    
    
    
    
    pub fn row_is_fresh(&self) -> bool {
        self.row.is_some() && self.row_rev == self.rev
    }

    
    
    
    
    
    
    pub fn projects_no_row(&self) -> bool {
        self.row.is_none()
            && self
                .extra
                .get(crate::storage::v3::import::NO_ROW_REV)
                .and_then(serde_json::Value::as_u64)
                == Some(u64::from(self.rev))
    }
}





#[derive(Clone, Debug, PartialEq)]
pub struct V2Export {
    pub id: String,
    pub meta: SessionMeta,
    pub frames: Vec<Frame>,
    
    pub blobs: Vec<(BlobId, Vec<u8>)>,
    
    
    
    pub assets: Vec<(String, Vec<u8>)>,
    
    pub bytes: u64,
}





pub trait V3StoreApi: Send + Sync {
    fn session_ids(&self) -> V3Result<Vec<String>>;
    fn meta(&self, id: &str) -> V3Result<Option<SessionMeta>>;
    fn write_meta(&self, meta: &SessionMeta) -> V3Result<()>;
    fn revision(&self, id: &str) -> V3Result<u32>;
    
    fn append(&self, id: &str, frames: &[Frame]) -> V3Result<()>;
    
    fn frames(&self, id: &str) -> V3Result<Vec<Frame>>;
    fn put_blob(&self, bytes: &[u8]) -> V3Result<BlobId>;
    fn blob(&self, id: &BlobId) -> V3Result<Arc<[u8]>>;
    fn remove_session(&self, id: &str) -> V3Result<()>;
}

#[cfg(test)]
mod tests {
    use super::*;

    
    const LEGACY: &[u8] = br#"{"id":"ars_legacy","rev":7,"root":"v3","updatedAt":1700000000}"#;

    #[test]
    fn a_meta_without_the_row_fields_still_parses_and_serializes_as_before() {
        let meta: SessionMeta = serde_json::from_slice(LEGACY).expect("legacy meta");
        assert_eq!(meta.id, "ars_legacy");
        assert_eq!(meta.rev, 7);
        assert!(meta.row.is_none());
        assert_eq!(meta.row_rev, 0);
        assert!(!meta.row_is_fresh());
        
        
        
        let encoded = serde_json::to_vec(&meta).expect("encode");
        let text = String::from_utf8(encoded).expect("utf-8");
        assert!(!text.contains("\"row\":"), "{text}");
        let again: SessionMeta = serde_json::from_str(&text).expect("decode");
        assert_eq!(again, meta);
    }

    #[test]
    fn a_row_round_trips_byte_for_byte() {
        let raw = br#"{"id":"ars_row","rev":3,"row":{"id":"ars_row","updatedAt":"2026-11-17"},"row_rev":3}"#;
        let meta: SessionMeta = serde_json::from_slice(raw).expect("meta with a row");
        assert!(meta.row_is_fresh());
        assert_eq!(
            meta.row.as_deref().map(serde_json::value::RawValue::get),
            Some(r#"{"id":"ars_row","updatedAt":"2026-11-17"}"#)
        );
        let encoded = serde_json::to_vec(&meta).expect("encode");
        let again: SessionMeta = serde_json::from_slice(&encoded).expect("decode");
        assert_eq!(again, meta);
        assert_eq!(
            again.row.as_deref().map(serde_json::value::RawValue::get),
            meta.row.as_deref().map(serde_json::value::RawValue::get),
            "the row keeps its exact bytes"
        );
    }

    #[test]
    fn a_row_from_an_older_revision_is_not_fresh() {
        let mut meta = SessionMeta::new("ars_stale");
        meta.rev = 4;
        meta.row = Some(
            serde_json::value::to_raw_value(&serde_json::json!({ "id": "ars_stale" }))
                .expect("raw row"),
        );
        meta.row_rev = 3;
        assert!(!meta.row_is_fresh());
        meta.row_rev = 4;
        assert!(meta.row_is_fresh());
        meta.row = None;
        assert!(!meta.row_is_fresh());
    }
}
