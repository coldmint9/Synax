










use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use super::error::{JsonlError, JsonlResult};
use super::seglog::{self, MAX_FRAME, Recovery, Segment, blocklog::Policy};
use crate::storage::jsonl::portable_io::truncate_file;







#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CompressionPolicy {
    pub enabled: bool,
    
    pub threshold: usize,
}

impl CompressionPolicy {
    pub const OFF: Self = Self {
        enabled: false,
        threshold: usize::MAX,
    };

    
    
    
    
    
    
    
    
    pub const DEFAULT: Self = Self {
        enabled: true,
        threshold: 1024 * 1024,
    };

    
    
    pub fn from_env() -> Self {
        static CACHED: std::sync::OnceLock<CompressionPolicy> = std::sync::OnceLock::new();
        *CACHED.get_or_init(|| {
            let enabled = std::env::var("SYNAX_STORAGE_COMPRESS")
                .map(|value| !matches!(value.as_str(), "0" | "false" | "off"))
                .unwrap_or(Self::DEFAULT.enabled);
            let threshold = std::env::var("SYNAX_STORAGE_TAIL_BYTES")
                .ok()
                .and_then(|value| value.parse::<usize>().ok())
                .filter(|value| *value > 0)
                .unwrap_or(Self::DEFAULT.threshold);
            Self {
                enabled,
                threshold,
            }
        })
    }
}

pub struct AppendFile {
    path: PathBuf,
    file: Arc<File>,
    len: u64,
    segment: Segment,
}

impl AppendFile {
    
    
    pub fn open(path: &Path) -> JsonlResult<Self> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(JsonlError::io)?;
        }
        
        
        let segment = Segment::open_lazy(path)?;
        let file = OpenOptions::new()
            .create(true)
            .read(true)
            .append(true)
            .open(path)
            .map_err(JsonlError::io)?;
        if segment.dropped_bytes() > 0 {
            tracing::warn!(
                event = "storage.tail_recovered",
                retained_bytes = segment.committed(),
                dropped_bytes = segment.dropped_bytes(),
                "Recovered incomplete storage tail"
            );
        }
        let len = segment.committed();
        Ok(Self {
            path: path.to_path_buf(),
            file: Arc::new(file),
            len,
            segment,
        })
    }

    
    pub fn open_committed(path: &Path, length: u64) -> JsonlResult<Self> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(JsonlError::io)?;
        }
        
        
        let mut segment = Segment::open_lazy_from(path, length)?;
        let actual = segment.committed();
        if actual < length {
            return Err(JsonlError::corrupt(path, actual, "missing committed bytes"));
        }
        if actual != length {
            if length < segment.prefix_covered() {
                
                
                segment.release_prefix();
                seglog::unseal(path, length)?;
                segment = Segment::open_lazy(path)?;
            }
            let target = length - segment.tail_start();
            let plain = OpenOptions::new()
                .create(true)
                .write(true)
                .open(path)
                .map_err(JsonlError::io)?;
            plain.set_len(target).map_err(JsonlError::io)?;
            plain.sync_all().map_err(JsonlError::io)?;
            drop(plain);
            segment.observe_len(length);
        }
        let file = OpenOptions::new()
            .create(true)
            .read(true)
            .append(true)
            .open(path)
            .map_err(JsonlError::io)?;
        Ok(Self {
            path: path.to_owned(),
            file: Arc::new(file),
            len: length,
            segment,
        })
    }

    pub fn truncate(&mut self, length: u64) -> JsonlResult<()> {
        if length < self.segment.prefix_covered() {
            self.segment.release_prefix();
            seglog::unseal(&self.path, length)?;
            self.segment = Segment::open(&self.path)?;
        }
        let target = length.saturating_sub(self.segment.tail_start());
        truncate_file(&self.path, target).map_err(JsonlError::io)?;
        self.len = length;
        self.segment.observe_len(length);
        Ok(())
    }

    pub fn path(&self) -> &Path {
        &self.path
    }
    
    pub(crate) fn relocate(&mut self, path: PathBuf) {
        self.path = path;
    }

    pub fn len(&self) -> u64 {
        self.len
    }

    
    pub fn prefix_covered(&self) -> u64 {
        self.segment.prefix_covered()
    }

    
    pub fn recovery(&self) -> Recovery {
        self.segment.recovery()
    }

    pub fn handle(&self) -> Arc<File> {
        self.file.clone()
    }

    
    pub fn sync(&self) -> JsonlResult<()> {
        self.file.sync_data().map_err(JsonlError::io)
    }

    
    pub fn read_tail(&self, offset: u64) -> JsonlResult<Vec<Vec<u8>>> {
        if offset >= self.len {
            return Ok(Vec::new());
        }
        let mut out = Vec::new();
        self.segment.visit(offset, self.len, |_, payload| {
            out.push(payload.to_vec());
            Ok(())
        })?;
        Ok(out)
    }

    
    
    
    
    
    pub fn seal(&mut self, committed: u64, policy: &Policy) -> JsonlResult<bool> {
        let Some(end) = seglog::seal(&self.path, committed.min(self.len), policy)? else {
            return Ok(false);
        };
        self.len = end;
        self.segment = Segment::open_lazy(&self.path)?;
        Ok(true)
    }

    
    
    
    
    
    
    pub fn maybe_seal(&mut self, policy: &Policy, compress: CompressionPolicy) -> JsonlResult<bool> {
        if !compress.enabled {
            return Ok(false);
        }
        let tail = self.len.saturating_sub(self.segment.prefix_covered());
        if tail < compress.threshold as u64 {
            return Ok(false);
        }
        self.seal(self.len, policy)
    }

    
    pub fn append_sealing(
        &mut self,
        payload: &[u8],
        policy: &Policy,
        compress: CompressionPolicy,
    ) -> JsonlResult<bool> {
        self.append(payload)?;
        self.maybe_seal(policy, compress)
    }

    pub fn append(&mut self, payload: &[u8]) -> JsonlResult<()> {
        if payload.len() > MAX_FRAME {
            return Err(JsonlError::corrupt(
                &self.path,
                self.len,
                "frame exceeds MAX_FRAME",
            ));
        }
        let mut buf = Vec::with_capacity(payload.len() + 4);
        buf.extend_from_slice(&(payload.len() as u32).to_le_bytes());
        buf.extend_from_slice(payload);
        if let Err(error) = (&*self.file).write_all(&buf) {
            tracing::error!(
                event = "storage.append_failed",
                error_kind = crate::logging::error_kind(&error),
                offset = self.len,
                bytes = buf.len(),
                "Storage append failed"
            );
            let _ = truncate_file(
                &self.path,
                self.len.saturating_sub(self.segment.tail_start()),
            );
            return Err(JsonlError::io(error));
        }
        self.len += buf.len() as u64;
        self.segment.observe_len(self.len);
        Ok(())
    }
}


pub fn sync_files(files: &[Arc<File>]) -> JsonlResult<()> {
    for file in files {
        file.sync_data().map_err(|error| {
            tracing::error!(
                event = "storage.sync_failed",
                error_kind = crate::logging::error_kind(&error),
                "Storage sync failed"
            );
            JsonlError::io(error)
        })?;
    }
    Ok(())
}


pub fn read_frames(path: &Path) -> JsonlResult<Vec<Vec<u8>>> {
    Ok(seglog::read_all(path)?
        .into_iter()
        .map(|(_, payload)| payload)
        .collect())
}


pub fn frame(payload: &[u8], out: &mut Vec<u8>) {
    out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
    out.extend_from_slice(payload);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(tag: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("synax-file-{tag}-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn appends_and_recovery_keep_logical_offsets_across_a_seal() {
        let dir = dir("seal");
        let path = dir.join("history-v2.000000");
        let mut file = AppendFile::open(&path).unwrap();
        for index in 0..64 {
            file.append(format!("{{\"sequence\":{index}}}").as_bytes())
                .unwrap();
        }
        file.sync().unwrap();
        let raw = file.len();
        assert!(file.seal(raw, &seglog::blocklog::HISTORY).unwrap());
        assert_eq!(file.len(), raw);
        assert_eq!(fs::metadata(&path).unwrap().len(), 0);
        assert_eq!(file.read_tail(0).unwrap().len(), 64);
        file.append(b"{\"sequence\":64}").unwrap();
        assert_eq!(file.read_tail(0).unwrap().len(), 65);

        
        drop(file);
        let reopened = AppendFile::open(&path).unwrap();
        assert_eq!(reopened.len(), raw + 19);
        assert_eq!(read_frames(&path).unwrap().len(), 65);
        assert_eq!(reopened.recovery(), Recovery::Blocks);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn append_folds_the_tail_once_the_policy_threshold_is_crossed() {
        let dir = dir("fold");
        let path = dir.join("log.000000");
        let mut file = AppendFile::open(&path).unwrap();
        let compress = CompressionPolicy {
            enabled: true,
            threshold: 64,
        };
        let payload = vec![b'a'; 20];
        
        assert!(!file
            .append_sealing(&payload, &seglog::blocklog::EVENTS, compress)
            .unwrap());
        assert!(!file
            .append_sealing(&payload, &seglog::blocklog::EVENTS, compress)
            .unwrap());
        assert!(file
            .append_sealing(&payload, &seglog::blocklog::EVENTS, compress)
            .unwrap());
        assert_eq!(file.prefix_covered(), file.len());
        assert_eq!(fs::metadata(&path).unwrap().len(), 0);
        assert_eq!(file.read_tail(0).unwrap().len(), 3);

        
        let before = file.len();
        assert!(!file
            .append_sealing(&payload, &seglog::blocklog::EVENTS, compress)
            .unwrap());
        assert_eq!(file.len(), before + 24);
        drop(file);
        let reopened = AppendFile::open(&path).unwrap();
        assert_eq!(reopened.len(), before + 24);
        assert_eq!(read_frames(&path).unwrap().len(), 4);
        assert_eq!(reopened.recovery(), Recovery::Blocks);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn disabled_compression_keeps_a_plain_tail() {
        let dir = dir("plain");
        let path = dir.join("log.000000");
        let mut file = AppendFile::open(&path).unwrap();
        for _ in 0..8 {
            assert!(!file
                .append_sealing(&vec![b'x'; 512], &seglog::blocklog::EVENTS, CompressionPolicy::OFF)
                .unwrap());
        }
        assert_eq!(file.prefix_covered(), 0);
        assert_eq!(fs::metadata(&path).unwrap().len(), file.len());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn open_committed_unseals_when_the_length_reaches_into_the_prefix() {
        let dir = dir("committed");
        let path = dir.join("history-v2.000000");
        let mut file = AppendFile::open(&path).unwrap();
        let first = b"{\"first\":true}";
        file.append(first).unwrap();
        file.sync().unwrap();
        let one = file.len();
        for index in 0..32 {
            file.append(format!("{{\"later\":{index}}}").as_bytes())
                .unwrap();
        }
        file.sync().unwrap();
        assert!(file.seal(file.len(), &seglog::blocklog::HISTORY).unwrap());
        drop(file);

        let mut reopened = AppendFile::open_committed(&path, one).unwrap();
        assert_eq!(reopened.len(), one);
        assert_eq!(reopened.prefix_covered(), 0);
        assert_eq!(read_frames(&path).unwrap(), vec![first.to_vec()]);
        reopened.append(b"{\"replacement\":true}").unwrap();
        assert_eq!(read_frames(&path).unwrap().len(), 2);
        fs::remove_dir_all(dir).unwrap();
    }
}
