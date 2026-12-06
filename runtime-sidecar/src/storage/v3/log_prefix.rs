






use std::fs::{self, File, OpenOptions};
use std::io::{self, BufRead, BufReader, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::line_log::{self, FramePos, LOG_FILE, MAX_FRAME_BYTES};
use super::{Frame, V3Error, V3Result};
use crate::storage::jsonl::portable_io::{PositionedFileExt, sync_directory};
use crate::storage::jsonl::seglog::blocklog::{self, Index};


pub const BLOCKS_FILE: &str = "blocks.bin";

pub const INDEX_FILE: &str = "blocks.idx";

pub const INDEX_NEXT_FILE: &str = "blocks.idx.next";

pub const STAT_FILE: &str = "blocks.stat";

const FINGERPRINT: u64 = 256;


#[derive(Debug, Clone)]
pub struct PrefixView {
    pub index: Option<Index>,
    
    
    
    
    
    pub plain_origin: u64,
    pub plain_len: u64,
    pub plain_complete: u64,
}

impl PrefixView {
    pub fn tail_start(&self) -> u64 {
        self.index.as_ref().map(|index| index.covered).unwrap_or(0)
    }

    
    pub fn logical_covered(&self) -> u64 {
        self.plain_origin + self.plain_complete
    }

    
    pub fn tail_complete(&self) -> u64 {
        let drop = self.pending_drop();
        self.plain_complete.saturating_sub(drop)
    }

    
    
    pub fn pending_drop(&self) -> u64 {
        let start = self.tail_start();
        start.saturating_sub(self.plain_origin)
    }
}


pub fn inspect(dir: &Path) -> V3Result<PrefixView> {
    let index = published_index(dir);
    let log_path = dir.join(LOG_FILE);
    let (plain_len, plain_complete, file) = match File::open(&log_path) {
        Ok(file) => {
            let length = file.metadata()?.len();
            let complete = last_newline_end(&file, length)?;
            (length, complete, Some(file))
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => (0, 0, None),
        Err(error) => return Err(error.into()),
    };
    let plain_origin = match (index.as_ref(), file.as_ref()) {
        (Some(index), Some(file)) => {
            detect_plain_origin(dir, index, file, plain_len).unwrap_or(index.covered)
        }
        (Some(index), None) => index.covered,
        (None, _) => 0,
    };
    Ok(PrefixView {
        index,
        plain_origin,
        plain_len,
        plain_complete,
    })
}



pub fn recover(dir: &Path) -> V3Result<PrefixView> {
    cleanup_unpublished(dir);
    let view = inspect(dir)?;
    let drop = view.pending_drop();
    if drop == 0 {
        return Ok(view);
    }
    drop_plain_prefix(&dir.join(LOG_FILE), drop)?;
    inspect(dir)
}


pub fn published_index(dir: &Path) -> Option<Index> {
    let path = dir.join(INDEX_FILE);
    if let Ok(bytes) = fs::read(&path)
        && let Ok(index) = Index::decode(&bytes)
        && index_matches_blocks(dir, &index)
    {
        return Some(index);
    }
    rebuild_index(&dir.join(BLOCKS_FILE))
}

fn index_matches_blocks(dir: &Path, index: &Index) -> bool {
    let path = dir.join(BLOCKS_FILE);
    let Ok(meta) = fs::metadata(&path) else {
        return false;
    };
    let length = meta.len();
    match index.entries.last() {
        None => index.covered == 0,
        Some(entry) => {
            let end = entry.block_offset
                + blocklog::HEADER_BYTES as u64
                + u64::from(entry.compressed_len);
            end <= length
                && index.covered == entry.end()
                && (index.tail_start == index.covered || index.tail_start == 0)
        }
    }
}



pub fn rebuild_index(path: &Path) -> Option<Index> {
    let file = File::open(path).ok()?;
    let length = file.metadata().ok()?.len();
    if length == 0 {
        return None;
    }
    let mut offset = 0u64;
    let mut logical = 0u64;
    let mut entries = Vec::new();
    let mut header = [0u8; blocklog::HEADER_BYTES];
    while offset + blocklog::HEADER_BYTES as u64 <= length {
        if file.read_exact_at(&mut header, offset).is_err() {
            break;
        }
        let Ok(decoded) = blocklog::Header::decode(&header, entries.len()) else {
            break;
        };
        if decoded.logical_offset != logical {
            break;
        }
        let end = offset + blocklog::HEADER_BYTES as u64 + u64::from(decoded.compressed_len);
        if end > length {
            break;
        }
        entries.push(blocklog::Entry {
            logical_offset: decoded.logical_offset,
            block_offset: offset,
            raw_len: decoded.raw_len,
            compressed_len: decoded.compressed_len,
            crc32: decoded.crc32,
            level: decoded.level,
        });
        logical += u64::from(decoded.raw_len);
        offset = end;
    }
    if entries.is_empty() {
        return None;
    }
    Some(Index {
        covered: logical,
        tail_start: logical,
        entries,
    })
}



pub fn cleanup_unpublished(dir: &Path) {
    let staged = dir.join(INDEX_NEXT_FILE);
    if staged.exists() {
        let _ = fs::remove_file(&staged);
    }
    let Some(index) = published_index(dir) else {
        
        
        
        return;
    };
    let path = dir.join(BLOCKS_FILE);
    let Ok(meta) = fs::metadata(&path) else {
        return;
    };
    let published_end = index
        .entries
        .last()
        .map(|entry| {
            entry.block_offset + blocklog::HEADER_BYTES as u64 + u64::from(entry.compressed_len)
        })
        .unwrap_or(0);
    if meta.len() > published_end {
        let _ = OpenOptions::new()
            .write(true)
            .open(&path)
            .and_then(|file| file.set_len(published_end));
    }
}

fn detect_plain_origin(dir: &Path, index: &Index, file: &File, file_len: u64) -> Option<u64> {
    if index.entries.is_empty() || file_len == 0 {
        return Some(index.covered);
    }
    let blocks = File::open(dir.join(BLOCKS_FILE)).ok()?;
    let blocks_len = blocks.metadata().ok()?.len();
    let reader = blocklog::Reader::open_file(blocks, blocks_len, index.clone()).ok()?;
    let fp_len = FINGERPRINT.min(file_len) as usize;
    let mut start = vec![0u8; fp_len];
    file.read_exact_at(&mut start, 0).ok()?;
    let mut candidates = vec![0u64];
    candidates.extend(index.entries.iter().map(|entry| entry.logical_offset));
    for origin in candidates {
        if origin >= index.covered {
            continue;
        }
        let drop = index.covered - origin;
        if file_len < drop {
            continue;
        }
        let check = fp_len.min(drop as usize);
        let Ok(expected) = reader.range(origin, origin + check as u64) else {
            continue;
        };
        if expected != start[..check] {
            continue;
        }
        let Ok(prefix) = reader.range(origin, index.covered) else {
            continue;
        };
        let mut actual = vec![0u8; drop as usize];
        if file.read_exact_at(&mut actual, 0).is_err() {
            continue;
        }
        if actual == prefix {
            return Some(origin);
        }
    }
    Some(index.covered)
}


pub fn nlink(path: &Path) -> u64 {
    use std::os::unix::fs::MetadataExt;
    fs::metadata(path).map(|meta| meta.nlink()).unwrap_or(1)
}



pub fn ensure_unique_inode(path: &Path) -> V3Result<()> {
    if !path.is_file() || nlink(path) <= 1 {
        return Ok(());
    }
    let temporary = unique_temp(path, "uniq");
    fs::copy(path, &temporary)?;
    File::open(&temporary)?.sync_all()?;
    fs::rename(&temporary, path)?;
    if let Some(parent) = path.parent() {
        sync_directory(parent)?;
    }
    Ok(())
}



pub fn drop_plain_prefix(path: &Path, drop: u64) -> V3Result<()> {
    if drop == 0 {
        return Ok(());
    }
    if !path.is_file() {
        return Ok(());
    }
    let length = fs::metadata(path)?.len();
    if drop > length {
        return Err(V3Error::Corrupt(format!(
            "{}: cannot drop {drop} bytes from a {length}-byte tail",
            path.display()
        )));
    }
    let temporary = unique_temp(path, "tail");
    {
        let mut src = File::open(path)?;
        src.seek(SeekFrom::Start(drop))?;
        let mut dst = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&temporary)?;
        io::copy(&mut src, &mut dst)?;
        dst.sync_all()?;
    }
    fs::rename(&temporary, path)?;
    if let Some(parent) = path.parent() {
        sync_directory(parent)?;
    }
    Ok(())
}

fn unique_temp(path: &Path, tag: &str) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(format!(".{tag}.{}", uuid::Uuid::new_v4()));
    PathBuf::from(name)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PrefixStat {
    pub frames: u64,
    pub covered: u64,
}

pub fn write_stat(dir: &Path, stat: &PrefixStat) -> V3Result<()> {
    let path = dir.join(STAT_FILE);
    let temporary = unique_temp(&path, "stat");
    fs::write(&temporary, serde_json::to_vec(stat)?)?;
    File::open(&temporary)?.sync_all()?;
    fs::rename(&temporary, &path)?;
    sync_directory(dir)?;
    Ok(())
}

pub fn read_stat(dir: &Path) -> Option<PrefixStat> {
    let bytes = fs::read(dir.join(STAT_FILE)).ok()?;
    serde_json::from_slice(&bytes).ok()
}


pub fn prefix_frames(dir: &Path, index: &Index) -> V3Result<u64> {
    if let Some(stat) = read_stat(dir)
        && stat.covered == index.covered
    {
        return Ok(stat.frames);
    }
    let mut frames = 0u64;
    for_each_from(dir, 0, Some(u64::MAX), index.covered, |_, _| {
        frames += 1;
        Ok(())
    })?;
    Ok(frames)
}

pub fn blocks_path(dir: &Path) -> PathBuf {
    dir.join(BLOCKS_FILE)
}

pub fn index_path(dir: &Path) -> PathBuf {
    dir.join(INDEX_FILE)
}




pub fn for_each_from(
    dir: &Path,
    offset: u64,
    limit: Option<u64>,
    end: u64,
    f: impl FnMut(FramePos, Frame) -> V3Result<()>,
) -> V3Result<u64> {
    for_each_from_inner(dir, offset, limit, end, true, f)
}

pub(crate) fn for_each_from_inner(
    dir: &Path,
    offset: u64,
    limit: Option<u64>,
    end: u64,
    note: bool,
    mut f: impl FnMut(FramePos, Frame) -> V3Result<()>,
) -> V3Result<u64> {
    let view = inspect(dir)?;
    let logical_end = view.logical_covered().min(end);
    if offset >= logical_end || limit == Some(0) {
        #[cfg(test)]
        if note {
            line_log::replay_probe::note(0);
        }
        return Ok(offset.min(logical_end));
    }
    let mut delivered = 0u64;
    let mut replayed = offset;
    let tail_start = view.tail_start();
    if offset < tail_start && offset < logical_end {
        if let Some(index) = view.index.as_ref() {
            let stop = tail_start.min(logical_end);
            replayed = for_each_prefix(dir, index, offset, stop, limit, &mut delivered, &mut f)?;
            if limit.is_some_and(|limit| delivered >= limit) || replayed >= logical_end {
                #[cfg(test)]
                if note {
                    line_log::replay_probe::note(delivered as usize);
                }
                return Ok(replayed);
            }
        }
    }
    let physical = if replayed >= view.plain_origin {
        replayed - view.plain_origin
    } else if tail_start > view.plain_origin {
        
        tail_start.saturating_sub(view.plain_origin)
    } else {
        0
    };
    
    let tail_replayed = for_each_plain(
        &dir.join(LOG_FILE),
        view.plain_origin,
        physical,
        limit,
        logical_end,
        &mut delivered,
        &mut f,
    )?;
    if tail_replayed > replayed {
        replayed = tail_replayed;
    }
    #[cfg(test)]
    if note {
        line_log::replay_probe::note(delivered as usize);
    }
    Ok(replayed)
}

fn for_each_prefix(
    dir: &Path,
    index: &Index,
    from: u64,
    to: u64,
    limit: Option<u64>,
    delivered: &mut u64,
    f: &mut impl FnMut(FramePos, Frame) -> V3Result<()>,
) -> V3Result<u64> {
    if from >= to {
        return Ok(from);
    }
    let path = dir.join(BLOCKS_FILE);
    let file = File::open(&path)?;
    let length = file.metadata()?.len();
    let reader = blocklog::Reader::open_file(file, length, index.clone())
        .map_err(|fault| V3Error::Corrupt(format!("{}: {fault}", path.display())))?;
    let mut leftover = Vec::new();
    let mut logical = from;
    let start_block = index.block_for(from).unwrap_or(0);
    for number in start_block..index.entries.len() {
        if logical >= to {
            break;
        }
        let entry = &index.entries[number];
        if entry.logical_offset >= to {
            break;
        }
        let raw = reader
            .block(number)
            .map_err(|fault| V3Error::Corrupt(format!("{}: {fault}", path.display())))?;
        let skip = from
            .saturating_sub(entry.logical_offset)
            .min(raw.len() as u64) as usize;
        leftover.extend_from_slice(&raw[skip..]);
        let mut consumed = 0usize;
        while let Some(rel) = leftover[consumed..].iter().position(|byte| *byte == b'\n') {
            if logical >= to {
                break;
            }
            let line = &leftover[consumed..consumed + rel];
            if line.len() > MAX_FRAME_BYTES {
                return Err(V3Error::Corrupt(format!(
                    "{}: frame of {} bytes exceeds the line bound",
                    path.display(),
                    line.len()
                )));
            }
            let frame = Frame::decode(line).map_err(|error| {
                V3Error::Corrupt(format!("{}: frame at {logical}: {error}", path.display()))
            })?;
            f(
                FramePos {
                    offset: logical,
                    len: line.len() as u32,
                },
                frame,
            )?;
            *delivered += 1;
            logical += line.len() as u64 + 1;
            consumed += rel + 1;
            if limit.is_some_and(|limit| *delivered >= limit) {
                return Ok(logical);
            }
        }
        leftover.drain(..consumed);
    }
    if !leftover.is_empty() && logical < to {
        return Err(V3Error::Corrupt(format!(
            "{}: sealed prefix ends mid-frame at {logical}",
            dir.display()
        )));
    }
    Ok(logical)
}

fn for_each_plain(
    path: &Path,
    origin: u64,
    physical: u64,
    limit: Option<u64>,
    logical_end: u64,
    delivered: &mut u64,
    f: &mut impl FnMut(FramePos, Frame) -> V3Result<()>,
) -> V3Result<u64> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(origin + physical),
        Err(error) => return Err(error.into()),
    };
    let length = file.metadata()?.len();
    if physical >= length {
        return Ok(origin + length.min(physical));
    }
    let mut start = physical;
    if physical > 0 {
        let mut previous = [0u8; 1];
        file.read_exact_at(&mut previous, physical - 1)?;
        if previous[0] != b'\n' {
            let mut reader = BufReader::with_capacity(line_log::TAIL_SCAN_CHUNK, &file);
            reader.seek(SeekFrom::Start(physical))?;
            let mut skipped = Vec::new();
            if reader.read_until(b'\n', &mut skipped)? == 0 {
                return Ok(origin + length);
            }
            start = physical + skipped.len() as u64;
        }
    }
    let mut reader = BufReader::with_capacity(line_log::TAIL_SCAN_CHUNK, &file);
    reader.seek(SeekFrom::Start(start))?;
    let mut position = start;
    let mut replayed = origin + start;
    let mut line = Vec::new();
    loop {
        if limit.is_some_and(|limit| *delivered >= limit) {
            break;
        }
        if origin + position >= logical_end {
            break;
        }
        line.clear();
        if reader.read_until(b'\n', &mut line)? == 0 {
            break;
        }
        if line.last() != Some(&b'\n') {
            break;
        }
        line.pop();
        let logical = origin + position;
        let frame = match serde_json::from_slice::<Frame>(&line) {
            Ok(frame) => frame,
            Err(error) if position + line.len() as u64 + 1 >= length => {
                tracing::warn!(
                    path = %path.display(),
                    %error,
                    "ignoring an incomplete trailing frame"
                );
                break;
            }
            Err(error) => {
                return Err(V3Error::Corrupt(format!(
                    "{}: frame at {logical}: {error}",
                    path.display()
                )));
            }
        };
        f(
            FramePos {
                offset: logical,
                len: line.len() as u32,
            },
            frame,
        )?;
        *delivered += 1;
        position += line.len() as u64 + 1;
        replayed = origin + position;
    }
    Ok(replayed)
}

pub(crate) fn last_newline_end(file: &File, length: u64) -> V3Result<u64> {
    line_log::last_newline_end(file, length)
}

pub fn link_prefix(source: &Path, destination: &Path) -> V3Result<()> {
    fs::create_dir_all(destination)?;
    for name in [BLOCKS_FILE, INDEX_FILE, STAT_FILE] {
        let from = source.join(name);
        if !from.is_file() {
            continue;
        }
        let to = destination.join(name);
        if to.exists() {
            continue;
        }
        match fs::hard_link(&from, &to) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(_) => {
                fs::copy(&from, &to)?;
                File::open(&to)?.sync_all()?;
            }
        }
    }
    Ok(())
}



pub fn copy_tail_slice(source: &Path, destination: &Path, frames: u64) -> V3Result<()> {
    fs::create_dir_all(destination)?;
    let dest = destination.join(LOG_FILE);
    let view = inspect(source)?;
    let skip = match view.index.as_ref() {
        Some(index) => prefix_frames(source, index)?,
        None => 0,
    };
    let take = frames.saturating_sub(skip);
    let mut bytes = Vec::new();
    if take > 0 {
        let mut copied = 0u64;
        for_each_from(
            source,
            view.tail_start(),
            Some(take),
            u64::MAX,
            |_, frame| {
                let payload = frame.encode()?;
                bytes.extend_from_slice(&payload);
                bytes.push(b'\n');
                copied += 1;
                Ok(())
            },
        )?;
        let _ = copied;
    }
    {
        let mut file = OpenOptions::new()
            .create(true)
            .truncate(true)
            .write(true)
            .open(&dest)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
    }
    if let Some(parent) = dest.parent() {
        sync_directory(parent)?;
    }
    Ok(())
}
