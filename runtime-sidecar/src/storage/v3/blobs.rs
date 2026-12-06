






















use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::sync::Arc;



const BLOB_MAGIC: &[u8; 4] = b"ZBLB";


const BLOB_WINDOW_LOG: u32 = 23;
const BLOB_LEVEL: i32 = 3;

use super::{BlobId, V3Error, V3Layout, V3Result};



pub struct BlobStore {
    layout: V3Layout,
}

impl BlobStore {
    pub fn new(layout: &V3Layout) -> Self {
        Self {
            layout: layout.clone(),
        }
    }

    
    
    
    
    
    
    pub fn put(&self, bytes: &[u8]) -> V3Result<BlobId> {
        let id = BlobId::of(bytes);
        let path = self.layout.blob_path(&id);
        if path.is_file() {
            return Ok(id);
        }
        let directory = path
            .parent()
            .ok_or_else(|| corrupt(&format!("blob path has no shard directory: {}", path.display())))?
            .to_path_buf();
        fs::create_dir_all(&directory)?;
        
        
        
        let staging = directory.join(format!("{}.{}.tmp", id.as_str(), uuid::Uuid::new_v4()));
        let stored = encode_blob(bytes)?;
        let published = self.publish(&staging, &path, &stored);
        if published.is_err() {
            let _ = fs::remove_file(&staging);
        }
        published?;
        Ok(id)
    }

    fn publish(&self, staging: &std::path::Path, path: &std::path::Path, bytes: &[u8]) -> V3Result<()> {
        {
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(staging)?;
            file.write_all(bytes)?;
        }
        match fs::rename(staging, path) {
            Ok(()) => {}
            
            
            
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                fs::remove_file(staging)?;
            }
            Err(error) => return Err(error.into()),
        }
        Ok(())
    }

    
    pub fn get(&self, id: &BlobId) -> V3Result<Arc<[u8]>> {
        match fs::read(self.layout.blob_path(id)) {
            Ok(bytes) => Ok(Arc::from(decode_blob(&bytes)?)),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                Err(V3Error::BlobMissing(id.clone()))
            }
            Err(error) => Err(error.into()),
        }
    }

    
    
    pub fn contains(&self, id: &BlobId) -> bool {
        self.layout.blob_path(id).is_file()
    }

    
    
    pub fn bytes_len(&self, id: &BlobId) -> V3Result<u64> {
        match fs::read(self.layout.blob_path(id)) {
            
            
            Ok(stored) if stored.len() >= 8 && &stored[..4] == BLOB_MAGIC => Ok(u32::from_le_bytes([
                stored[4], stored[5], stored[6], stored[7],
            ]) as u64),
            Ok(stored) => Ok(stored.len() as u64),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                Err(V3Error::BlobMissing(id.clone()))
            }
            Err(error) => Err(error.into()),
        }
    }

    pub fn layout(&self) -> &V3Layout {
        &self.layout
    }
}


fn encode_blob(bytes: &[u8]) -> V3Result<Vec<u8>> {
    let mut compressor = zstd::bulk::Compressor::new(BLOB_LEVEL)?;
    compressor.set_parameter(zstd::zstd_safe::CParameter::WindowLog(BLOB_WINDOW_LOG))?;
    let compressed = compressor.compress(bytes)?;
    if compressed.len() + 8 >= bytes.len() {
        return Ok(bytes.to_vec());
    }
    let mut out = Vec::with_capacity(8 + compressed.len());
    out.extend_from_slice(BLOB_MAGIC);
    out.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
    out.extend_from_slice(&compressed);
    Ok(out)
}

fn decode_blob(stored: &[u8]) -> V3Result<Vec<u8>> {
    if stored.len() < 8 || &stored[..4] != BLOB_MAGIC {
        return Ok(stored.to_vec());
    }
    let expected = u32::from_le_bytes([stored[4], stored[5], stored[6], stored[7]]) as usize;
    let decoded = zstd::bulk::decompress(&stored[8..], expected)?;
    if decoded.len() != expected {
        return Err(corrupt(&format!(
            "blob length {} does not match its header {expected}",
            decoded.len()
        )));
    }
    Ok(decoded)
}

fn corrupt(message: &str) -> V3Error {
    V3Error::Corrupt(message.to_owned())
}

#[cfg(test)]
mod tests {
    use super::super::BLOB_THRESHOLD;
    use super::*;
    use tempfile::TempDir;

    const BIG: usize = BLOB_THRESHOLD + 1024;

    fn store() -> (TempDir, BlobStore) {
        let root = TempDir::new().expect("temp root");
        let layout = V3Layout::new(root.path().join("v3"));
        (root, BlobStore::new(&layout))
    }

    fn shard_files(store: &BlobStore, id: &BlobId) -> Vec<String> {
        let shard = store.layout().blobs().join(&id.as_str()[..2]);
        let mut names: Vec<String> = fs::read_dir(&shard)
            .expect("shard directory")
            .map(|entry| entry.expect("dir entry").file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn put_is_deduplicated_by_content() {
        let (_root, store) = store();
        let payload = vec![b'a'; BIG];
        let first = store.put(&payload).expect("first put");
        let second = store.put(&payload).expect("second put");
        assert_eq!(first, second);
        assert_eq!(first, BlobId::of(&payload));
        assert!(store.contains(&first));
        assert_eq!(store.bytes_len(&first).expect("length"), BIG as u64,
            "the length is logical, not the compressed file size");
        
        assert_eq!(shard_files(&store, &first), vec![first.as_str().to_owned()]);
        
        let other = store.put(b"another payload").expect("third put");
        assert_ne!(other, first);
        assert_eq!(store.get(&first).expect("original").as_ref(), payload.as_slice());
    }

    #[test]
    fn put_publishes_atomically() {
        let (_root, store) = store();
        let payload = vec![b'z'; BIG];
        let id = store.put(&payload).expect("put");
        
        
        let path = store.layout().blob_path(&id);
        assert!(path.is_file());
        
        assert_eq!(path.file_name().and_then(|name| name.to_str()), Some(id.as_str()));
        assert!(fs::read(&path).expect("published bytes").len() < BIG,
            "a long payload is stored compressed");
        assert_eq!(shard_files(&store, &id).len(), 1);
        
        
        let again = store.put(&payload).expect("second put");
        assert_eq!(again, id);
        assert!(fs::read(&path).expect("published bytes").len() < BIG,
            "a long payload is stored compressed");
    }

    #[test]
    fn missing_blob_is_an_error_not_an_empty_payload() {
        let (_root, store) = store();
        let absent = BlobId::of(b"never written");
        assert!(!store.contains(&absent));
        match store.get(&absent) {
            Err(V3Error::BlobMissing(id)) => assert_eq!(id, absent),
            other => panic!("expected BlobMissing, got {other:?}"),
        }
        match store.bytes_len(&absent) {
            Err(V3Error::BlobMissing(id)) => assert_eq!(id, absent),
            other => panic!("expected BlobMissing, got {other:?}"),
        }
    }

    #[test]
    fn concurrent_put_of_the_same_content_never_fails() {
        let (_root, store) = store();
        let store = &store;
        let payload = vec![b'c'; BIG];
        let ids = std::thread::scope(|scope| {
            let handles: Vec<_> = (0..8)
                .map(|_| scope.spawn(|| store.put(&payload)))
                .collect();
            handles
                .into_iter()
                .map(|handle| handle.join().expect("thread").expect("put"))
                .collect::<Vec<_>>()
        });
        assert_eq!(ids.len(), 8);
        assert!(ids.iter().all(|id| *id == ids[0]));
        assert_eq!(store.get(&ids[0]).expect("payload").as_ref(), payload.as_slice());
        assert_eq!(shard_files(store, &ids[0]).len(), 1, "staging files must not survive");
    }
}
