












use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use super::{Frame, V3Error, V3Result};
use crate::storage::jsonl::portable_io::PositionedFileExt;
use crate::storage::jsonl::seglog::blocklog;
use crate::storage::session_log::decode_lines;


pub const LOG_FILE: &str = "000000";

pub const MAX_FRAME_BYTES: usize = 64 * 1024 * 1024;

const LEGACY_LOG_SUFFIX: &str = ".blocklog";

const LEGACY_INDEX_SUFFIX: &str = ".idx";

const STAGED_SUFFIX: &str = ".next";


pub(crate) const TAIL_SCAN_CHUNK: usize = 64 * 1024;


const LEGACY_DERIVED_FILES: [&str; 4] = ["index.bin", "meta.json", "history.ckpt", "runtime.ckpt"];


#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FramePos {
    pub offset: u64,
    
    pub len: u32,
}


pub struct LineLog {
    dir: PathBuf,
}

impl LineLog {
    
    
    
    
    
    pub fn open(dir: impl Into<PathBuf>) -> V3Result<Self> {
        let log = Self { dir: dir.into() };
        fs::create_dir_all(&log.dir)?;
        log.migrate_legacy_container()?;
        
        let _ = super::log_prefix::recover(&log.dir);
        if !log.log_path().is_file() {
            OpenOptions::new()
                .create(true)
                .write(true)
                .open(log.log_path())?;
        }
        Ok(log)
    }

    
    
    
    
    pub fn open_existing(dir: impl AsRef<Path>) -> V3Result<Option<Self>> {
        let log = Self {
            dir: dir.as_ref().to_path_buf(),
        };
        log.migrate_legacy_container()?;
        Ok(log.log_path().is_file().then_some(log))
    }

    
    
    
    
    
    pub fn open_readonly(dir: impl AsRef<Path>) -> V3Result<Option<Self>> {
        let log = Self {
            dir: dir.as_ref().to_path_buf(),
        };
        Ok(log.log_path().is_file().then_some(log))
    }

    fn staged_path(&self) -> PathBuf {
        let mut name = self.log_path().into_os_string();
        name.push(STAGED_SUFFIX);
        PathBuf::from(name)
    }

    fn legacy_log_path(&self) -> PathBuf {
        let mut name = self.log_path().into_os_string();
        name.push(LEGACY_LOG_SUFFIX);
        PathBuf::from(name)
    }

    fn index_path(&self) -> PathBuf {
        let mut name = self.log_path().into_os_string();
        name.push(LEGACY_INDEX_SUFFIX);
        PathBuf::from(name)
    }

    fn legacy_index_path(&self) -> PathBuf {
        let mut name = self.index_path().into_os_string();
        name.push(LEGACY_LOG_SUFFIX);
        PathBuf::from(name)
    }

    
    
    
    
    
    
    
    
    
    
    
    
    fn migrate_legacy_container(&self) -> V3Result<()> {
        let log = self.log_path();
        let staged = self.staged_path();
        if !log.is_file() {
            
            if staged.is_file() {
                fs::rename(&staged, &log)?;
            }
            return Ok(());
        }
        if !is_block_container(&log)? {
            return Ok(());
        }
        let frames = read_block_container(&log, &self.index_path())?;
        let mut bytes = Vec::new();
        for frame in &frames {
            let payload = frame.encode()?;
            if payload.len() > MAX_FRAME_BYTES {
                return Err(V3Error::Corrupt(format!(
                    "{}: frame of {} bytes exceeds the line bound",
                    log.display(),
                    payload.len()
                )));
            }
            bytes.extend_from_slice(&payload);
            bytes.push(b'\n');
        }
        {
            let mut file = OpenOptions::new()
                .create(true)
                .truncate(true)
                .write(true)
                .open(&staged)?;
            file.write_all(&bytes)?;
            file.sync_all()?;
        }
        
        decode_lines::<Frame>(&bytes, &staged.display().to_string())?;
        let backup = self.legacy_log_path();
        if backup.exists() {
            fs::remove_file(&backup)?;
        }
        fs::rename(&log, &backup)?;
        if self.index_path().is_file() {
            let index_backup = self.legacy_index_path();
            let _ = fs::remove_file(&index_backup);
            let _ = fs::rename(self.index_path(), &index_backup);
        }
        fs::rename(&staged, &log)?;
        
        if let Some(root) = self
            .dir
            .file_name()
            .filter(|name| *name == "log")
            .and_then(|_| self.dir.parent())
        {
            for name in LEGACY_DERIVED_FILES {
                let path = root.join(name);
                if path.is_file() {
                    let _ = fs::remove_file(path);
                }
            }
        }
        tracing::info!(
            path = %log.display(),
            frames = frames.len(),
            "upgraded a block-container session log to the minimal store"
        );
        Ok(())
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    pub fn log_path(&self) -> PathBuf {
        self.dir.join(LOG_FILE)
    }

    
    
    
    
    
    
    
    
    pub fn covered(&self) -> V3Result<u64> {
        Ok(super::log_prefix::inspect(&self.dir)?.logical_covered())
    }

    
    pub fn tail_len(&self) -> V3Result<u64> {
        Ok(super::log_prefix::inspect(&self.dir)?.tail_complete())
    }

    
    pub fn tail_start(&self) -> V3Result<u64> {
        Ok(super::log_prefix::inspect(&self.dir)?.tail_start())
    }

    
    
    
    
    
    
    
    
    
    pub fn truncate_tail(&self) -> V3Result<u64> {
        let _ = super::log_prefix::recover(&self.dir);
        super::log_prefix::ensure_unique_inode(&self.log_path())?;
        let tail_start = self.tail_start()?;
        let file = match File::open(self.log_path()) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(tail_start),
            Err(error) => return Err(error.into()),
        };
        let length = file.metadata()?.len();
        let end = last_newline_end(&file, length)?;
        if end < length {
            
            let file = OpenOptions::new().write(true).open(self.log_path())?;
            file.set_len(end)?;
            return Ok(tail_start + end);
        }
        if end == 0 {
            return Ok(tail_start);
        }
        
        
        let start = last_newline_before(&file, end - 1)?.map_or(0, |at| at + 1);
        let mut reader = io::BufReader::with_capacity(TAIL_SCAN_CHUNK, &file);
        reader.seek(SeekFrom::Start(start))?;
        let mut line = reader.take(end - start);
        if serde_json::from_reader::<_, Frame>(&mut line).is_ok() {
            return Ok(tail_start + end);
        }
        let file = OpenOptions::new().write(true).open(self.log_path())?;
        file.set_len(start)?;
        Ok(tail_start + start)
    }

    
    
    
    
    
    
    
    
    
    
    
    pub fn append(&self, frames: &[Frame]) -> V3Result<Vec<FramePos>> {
        self.append_with_progress(frames, |_| {})
    }

    pub(super) fn append_with_progress(
        &self,
        frames: &[Frame],
        mut encoded: impl FnMut(usize),
    ) -> V3Result<Vec<FramePos>> {
        if frames.is_empty() {
            return Ok(Vec::new());
        }
        let _ = super::log_prefix::recover(&self.dir);
        super::log_prefix::ensure_unique_inode(&self.log_path())?;
        let tail_start = self.tail_start()?;
        
        
        let mut file = OpenOptions::new()
            .create(true)
            .read(true)
            .append(true)
            .open(self.log_path())?;
        let length = file.metadata()?.len();
        let physical = last_newline_end(&file, length)?;
        if physical < length {
            file.set_len(physical)?;
        }
        let mut offset = tail_start + physical;
        let mut positions = Vec::with_capacity(frames.len());
        let mut bytes = Vec::new();
        for (index, frame) in frames.iter().enumerate() {
            let start = bytes.len();
            serde_json::to_writer(&mut bytes, frame)?;
            let length = bytes.len() - start;
            if length > MAX_FRAME_BYTES {
                return Err(V3Error::Corrupt(format!(
                    "frame of {length} bytes exceeds the {MAX_FRAME_BYTES} byte line bound"
                )));
            }
            positions.push(FramePos {
                offset,
                len: length as u32,
            });
            bytes.push(b'\n');
            offset += length as u64 + 1;
            let count = index + 1;
            if count.is_multiple_of(1024) || count == frames.len() {
                encoded(count);
            }
        }
        if let Err(error) = file.write_all(&bytes) {
            let _ = file.set_len(positions[0].offset.saturating_sub(tail_start));
            return Err(error.into());
        }
        Ok(positions)
    }

    
    pub fn read_all(&self) -> V3Result<Vec<Frame>> {
        let mut frames = Vec::new();
        super::log_prefix::for_each_from_inner(&self.dir, 0, None, u64::MAX, false, |_, frame| {
            frames.push(frame);
            Ok(())
        })?;
        Ok(frames)
    }

    
    
    
    
    
    
    
    pub fn for_each_from(
        &self,
        offset: u64,
        f: impl FnMut(FramePos, Frame) -> V3Result<()>,
    ) -> V3Result<u64> {
        self.for_each_n_from(offset, None, f)
    }

    
    
    
    
    
    pub fn for_each_n_from(
        &self,
        offset: u64,
        limit: Option<u64>,
        f: impl FnMut(FramePos, Frame) -> V3Result<()>,
    ) -> V3Result<u64> {
        super::log_prefix::for_each_from(&self.dir, offset, limit, u64::MAX, f)
    }

    pub fn frame_kind_at(&self, offset: u64) -> V3Result<Option<String>> {
        let mut kind = None;
        super::log_prefix::for_each_from_inner(
            &self.dir,
            offset,
            Some(1),
            u64::MAX,
            false,
            |_, frame| {
                kind = Some(frame.t);
                Ok(())
            },
        )?;
        Ok(kind)
    }

    pub fn last_frame_kind(&self) -> V3Result<Option<String>> {
        let view = super::log_prefix::inspect(&self.dir)?;
        if view.plain_complete > view.pending_drop() {
            let file = File::open(self.log_path())?;
            let length = view.plain_len;
            let end = last_newline_end(&file, length)?;
            if end == 0 {
                return Ok(None);
            }
            let start = last_newline_before(&file, end - 1)?.map_or(0, |at| at + 1);
            let mut reader = io::BufReader::with_capacity(TAIL_SCAN_CHUNK, &file);
            reader.seek(SeekFrom::Start(start))?;
            let mut line = reader.take(end - start);
            return Ok(serde_json::from_reader::<_, Frame>(&mut line)
                .ok()
                .map(|frame| frame.t));
        }
        if view.tail_start() == 0 {
            return Ok(None);
        }
        
        let mut kind = None;
        let start = view.tail_start().saturating_sub(1);
        super::log_prefix::for_each_from_inner(
            &self.dir,
            start,
            Some(1),
            view.tail_start(),
            false,
            |_, frame| {
                kind = Some(frame.t);
                Ok(())
            },
        )?;
        
        
        if kind.is_none() && view.tail_start() > 0 {
            let mut last = None;
            super::log_prefix::for_each_from_inner(
                &self.dir,
                0,
                None,
                view.tail_start(),
                false,
                |_, frame| {
                    last = Some(frame.t);
                    Ok(())
                },
            )?;
            kind = last;
        }
        Ok(kind)
    }

    
    pub fn rollback_to(&self, base: u64) -> V3Result<()> {
        let _ = super::log_prefix::recover(&self.dir);
        super::log_prefix::ensure_unique_inode(&self.log_path())?;
        let tail_start = self.tail_start()?;
        if base < tail_start {
            return Err(V3Error::Corrupt(format!(
                "{}: cannot roll back into the sealed prefix at {tail_start}",
                self.log_path().display()
            )));
        }
        let file = OpenOptions::new().write(true).open(self.log_path())?;
        file.set_len(base - tail_start)?;
        Ok(())
    }
}





pub(crate) fn last_newline_end(file: &File, length: u64) -> V3Result<u64> {
    if length == 0 {
        return Ok(0);
    }
    let mut buffer = vec![0u8; TAIL_SCAN_CHUNK.min(length as usize)];
    let mut end = length;
    while end > 0 {
        let take = buffer.len().min(end as usize);
        let start = end - take as u64;
        file.read_exact_at(&mut buffer[..take], start)?;
        if let Some(at) = buffer[..take].iter().rposition(|byte| *byte == b'\n') {
            return Ok(start + at as u64 + 1);
        }
        end = start;
    }
    Ok(0)
}


pub(crate) fn last_newline_before(file: &File, before: u64) -> V3Result<Option<u64>> {
    if before == 0 {
        return Ok(None);
    }
    let mut buffer = vec![0u8; TAIL_SCAN_CHUNK.min(before as usize)];
    let mut end = before;
    while end > 0 {
        let take = buffer.len().min(end as usize);
        let start = end - take as u64;
        file.read_exact_at(&mut buffer[..take], start)?;
        if let Some(at) = buffer[..take].iter().rposition(|byte| *byte == b'\n') {
            return Ok(Some(start + at as u64));
        }
        end = start;
    }
    Ok(None)
}


fn is_block_container(path: &Path) -> V3Result<bool> {
    let mut file = File::open(path)?;
    let mut magic = [0u8; 4];
    match file.read_exact(&mut magic) {
        Ok(()) => Ok(magic == blocklog::MAGIC),
        Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => Ok(false),
        Err(error) => Err(error.into()),
    }
}


fn read_block_container(log: &Path, index: &Path) -> V3Result<Vec<Frame>> {
    let file = File::open(log)?;
    let length = file.metadata()?.len();
    let index = legacy_index(&file, length, index)?;
    let reader = blocklog::Reader::open_file(file, length, index)
        .map_err(|fault| V3Error::Corrupt(format!("{}: {fault}", log.display())))?;
    let covered = reader.covered();
    let bytes = reader
        .range(0, covered)
        .map_err(|fault| V3Error::Corrupt(format!("{}: {fault}", log.display())))?;
    decode_legacy_records(&bytes, log)
}



fn legacy_index(file: &File, length: u64, index: &Path) -> V3Result<blocklog::Index> {
    let mut prepared = index.as_os_str().to_os_string();
    prepared.push(".next");
    for candidate in [PathBuf::from(prepared), index.to_path_buf()] {
        let Ok(bytes) = fs::read(&candidate) else {
            continue;
        };
        if let Ok(index) = blocklog::Index::decode(&bytes) {
            return Ok(index);
        }
    }
    scan_blocks(file, length)
}


fn scan_blocks(file: &File, length: u64) -> V3Result<blocklog::Index> {
    let mut entries = Vec::new();
    let mut base = 0u64;
    while base + blocklog::HEADER_BYTES as u64 <= length {
        let mut header = [0u8; blocklog::HEADER_BYTES];
        file.read_exact_at(&mut header, base)?;
        let Ok(header) = blocklog::Header::decode(&header, entries.len()) else {
            break;
        };
        let end = base + blocklog::HEADER_BYTES as u64 + u64::from(header.compressed_len);
        if end > length {
            break;
        }
        entries.push(blocklog::Entry {
            logical_offset: header.logical_offset,
            block_offset: base,
            raw_len: header.raw_len,
            compressed_len: header.compressed_len,
            crc32: header.crc32,
            level: header.level,
        });
        base = end;
    }
    let covered = entries
        .last()
        .map(|entry| entry.logical_offset + u64::from(entry.raw_len))
        .unwrap_or(0);
    Ok(blocklog::Index {
        covered,
        tail_start: covered,
        entries,
    })
}



fn decode_legacy_records(bytes: &[u8], log: &Path) -> V3Result<Vec<Frame>> {
    let mut frames = Vec::new();
    let mut at = 0usize;
    while at + 4 <= bytes.len() {
        let len = u32::from_le_bytes(
            bytes[at..at + 4]
                .try_into()
                .expect("four bytes of length prefix"),
        ) as usize;
        let start = at + 4;
        if len == 0 || len > MAX_FRAME_BYTES || start + len > bytes.len() {
            break;
        }
        let frame: Frame = serde_json::from_slice(&bytes[start..start + len]).map_err(|error| {
            V3Error::Corrupt(format!("{}: frame at {at}: {error}", log.display()))
        })?;
        frames.push(frame);
        at = start + len;
    }
    if at < bytes.len() {
        tracing::warn!(
            path = %log.display(),
            dropped = bytes.len() - at,
            "ignoring an incomplete trailing frame while upgrading a block log"
        );
    }
    Ok(frames)
}



#[cfg(test)]
pub(crate) mod replay_probe {
    use std::cell::Cell;

    thread_local! {
        static COUNT: Cell<usize> = const { Cell::new(0) };
    }

    pub(crate) fn note(frames: usize) {
        COUNT.with(|count| count.set(count.get() + frames));
    }

    
    pub(crate) fn take() -> usize {
        COUNT.with(|count| count.replace(0))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn frame(sequence: u64) -> Frame {
        Frame::new("runtime.message", json!({ "id": format!("m{sequence}") }))
    }

    fn temp(tag: &str) -> PathBuf {
        std::env::temp_dir().join(format!("synax-v3-line-log-{tag}-{}", uuid::Uuid::new_v4()))
    }

    #[test]
    fn appends_read_back_in_order_with_byte_offsets() {
        let dir = temp("order");
        let log = LineLog::open(&dir).expect("open");
        let positions = log.append(&[frame(1), frame(2), frame(3)]).expect("append");
        assert_eq!(positions[0].offset, 0);
        assert_eq!(
            positions[1].offset,
            positions[0].offset + u64::from(positions[0].len) + 1
        );
        let frames = log.read_all().expect("read");
        assert_eq!(frames.len(), 3);
        assert_eq!(frames[1].value["id"], "m2");
        assert_eq!(log.covered().expect("covered"), {
            let last = positions[2];
            last.offset + u64::from(last.len) + 1
        });
        assert_eq!(
            log.frame_kind_at(positions[1].offset).expect("kind"),
            Some("runtime.message".to_owned())
        );
        assert_eq!(
            log.last_frame_kind().expect("last"),
            Some("runtime.message".to_owned())
        );
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_torn_tail_is_cut_before_the_next_append() {
        let dir = temp("torn");
        let log = LineLog::open(&dir).expect("open");
        log.append(&[frame(1)]).expect("append");
        let mut file = OpenOptions::new()
            .append(true)
            .open(log.log_path())
            .expect("file");
        
        file.write_all(&frame(99).encode().unwrap()).expect("tear");
        drop(file);
        let mut streamed = Vec::new();
        log.for_each_from(0, |_, frame| {
            streamed.push(frame);
            Ok(())
        })
        .unwrap();
        assert_eq!(streamed, vec![frame(1)]);
        
        log.append(&[frame(2)]).expect("append after tear");
        let frames = log.read_all().expect("read");
        assert_eq!(frames.len(), 2);
        assert_eq!(frames[1].value["id"], "m2");
        let bytes = fs::read(log.log_path()).expect("bytes");
        assert!(bytes.ends_with(b"\n"));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn replay_from_an_offset_skips_the_prefix() {
        let dir = temp("offset");
        let log = LineLog::open(&dir).expect("open");
        let positions = log.append(&[frame(1), frame(2), frame(3)]).expect("append");
        let mut seen = Vec::new();
        let end = log
            .for_each_from(positions[1].offset, |_, frame| {
                seen.push(frame.value["id"].as_str().unwrap_or_default().to_owned());
                Ok(())
            })
            .expect("replay");
        assert_eq!(seen, vec!["m2", "m3"]);
        assert_eq!(end, log.covered().expect("covered"));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_missing_log_reads_as_empty_and_open_leaves_no_session() {
        let dir = temp("missing");
        assert!(LineLog::open_existing(&dir).expect("probe").is_none());
        assert!(!dir.exists(), "a probe must not create the directory");
        let log = LineLog::open(&dir).expect("open");
        assert!(log.read_all().expect("read").is_empty());
        assert_eq!(log.covered().expect("covered"), 0);
        let _ = fs::remove_dir_all(dir);
    }

    
    
    
    #[test]
    fn the_tail_scan_crosses_a_line_larger_than_one_chunk() {
        let dir = temp("tail-chunk");
        let log = LineLog::open(&dir).expect("open");
        let big = Frame::new(
            "runtime.message",
            json!({ "id": "big", "text": "x".repeat(TAIL_SCAN_CHUNK * 3) }),
        );
        let positions = log.append(&[frame(2), big]).expect("append");
        let complete = positions[1].offset + u64::from(positions[1].len) + 1;
        assert_eq!(log.covered().expect("covered"), complete);
        assert_eq!(
            log.last_frame_kind().expect("last"),
            Some("runtime.message".to_owned())
        );
        
        assert_eq!(log.truncate_tail().expect("whole tail"), complete);

        
        let mut file = OpenOptions::new()
            .append(true)
            .open(log.log_path())
            .expect("file");
        file.write_all(&vec![b'x'; TAIL_SCAN_CHUNK * 3])
            .expect("tear");
        drop(file);
        assert_eq!(log.covered().expect("covered with a torn tail"), complete);
        assert_eq!(log.truncate_tail().expect("cut"), complete);
        let _ = fs::remove_dir_all(dir);
    }

    
    
    #[test]
    fn a_final_line_that_does_not_decode_is_cut_on_open() {
        let dir = temp("bad-final-line");
        let log = LineLog::open(&dir).expect("open");
        log.append(&[frame(1)]).expect("append");
        let mut file = OpenOptions::new()
            .append(true)
            .open(log.log_path())
            .expect("file");
        let bad = b"{\"v\":3,\"t\":\"runtime.message\",\"oops\"}\n";
        file.write_all(bad).expect("bad line");
        drop(file);
        let before = log.covered().expect("covered counts the line");
        assert_eq!(log.truncate_tail().expect("cut"), before - bad.len() as u64);
        let frames = log.read_all().expect("read");
        assert_eq!(frames.len(), 1);
        let _ = fs::remove_dir_all(dir);
    }

    
    
    #[test]
    fn replay_reads_a_frame_across_reader_chunks() {
        let dir = temp("replay-chunks");
        let log = LineLog::open(&dir).expect("open");
        let big = Frame::new(
            "runtime.message",
            json!({ "id": "big", "text": "y".repeat(TAIL_SCAN_CHUNK * 2 + 17) }),
        );
        let positions = log.append(&[big, frame(2)]).expect("append");
        let mut seen = Vec::new();
        log.for_each_from(0, |_, frame| {
            seen.push(frame.value["id"].as_str().unwrap_or_default().to_owned());
            Ok(())
        })
        .expect("replay");
        assert_eq!(seen, vec!["big", "m2"]);
        assert_eq!(
            log.for_each_from(positions[1].offset, |_, _| Ok(()))
                .expect("tail replay"),
            positions[1].offset + u64::from(positions[1].len) + 1
        );
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn upgrades_a_block_container_log_once() {
        let root = temp("legacy-blocklog");
        let dir = root.join("log");
        fs::create_dir_all(&dir).expect("dir");
        
        
        let frames = vec![frame(1), frame(2)];
        let mut builder = blocklog::Builder::new(&blocklog::HISTORY);
        for frame in &frames {
            builder
                .push_payload(&frame.encode().expect("encode"))
                .expect("push");
        }
        let blocks = builder.finish();
        fs::write(dir.join(LOG_FILE), &blocks.bytes).expect("blocks");
        let index = blocklog::Index {
            covered: blocks.covered,
            tail_start: blocks.covered,
            entries: blocks.entries.clone(),
        };
        blocklog::publish(&dir.join("000000.idx"), &index.encode()).expect("index");
        fs::write(root.join("meta.json"), b"{}").expect("derived");

        let log = LineLog::open(&dir).expect("open migrates");
        assert_eq!(log.read_all().expect("read"), frames);
        assert!(dir.join("000000.blocklog").is_file());
        assert!(dir.join("000000.idx.blocklog").is_file());
        assert!(!dir.join("000000.idx").is_file());
        assert!(!root.join("meta.json").is_file());
        
        assert_eq!(
            LineLog::open(&dir)
                .expect("reopen")
                .read_all()
                .expect("read"),
            frames
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn finishes_an_interrupted_upgrade_from_the_staged_file() {
        let dir = temp("legacy-staged");
        fs::create_dir_all(&dir).expect("dir");
        let log = LineLog { dir: dir.clone() };
        let mut bytes = frame(7).encode().expect("encode");
        bytes.push(b'\n');
        fs::write(log.staged_path(), bytes).expect("staged");
        let opened = LineLog::open(&dir).expect("open");
        assert_eq!(opened.read_all().expect("read"), vec![frame(7)]);
        assert!(!log.staged_path().is_file());
        let _ = fs::remove_dir_all(dir);
    }
}
