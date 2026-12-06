





























use crate::storage::jsonl::portable_io::{PositionedFileExt, sync_directory, truncate_file};
use std::cell::OnceCell;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use super::error::{JsonlError, JsonlResult};
use super::layout;





#[path = "blocklog.rs"]
pub mod blocklog;

use blocklog::{Builder, Index, Policy};


pub const MAX_FRAME: usize = 4 * 1024 * 1024;

pub const HEADER_BYTES: usize = 4;


const TAIL_CHUNK: usize = 64 * 1024;


#[derive(Debug, Clone, Copy)]
pub struct FrameMeta {
    pub offset: u64,
    pub length: u32,
}


pub struct Tail {
    
    pub frames: Vec<FrameMeta>,
    
    pub end: u64,
    
    
    pub torn: bool,
}


pub fn frame_at(file: &File, offset: u64, file_len: u64) -> JsonlResult<Option<(Vec<u8>, u64)>> {
    if offset + HEADER_BYTES as u64 > file_len {
        return Ok(None);
    }
    let mut header = [0u8; HEADER_BYTES];
    file.read_exact_at(&mut header, offset)?;
    let length = u32::from_le_bytes(header) as usize;
    if length == 0 || length > MAX_FRAME {
        return Ok(None);
    }
    let start = offset + HEADER_BYTES as u64;
    if start + length as u64 > file_len {
        return Ok(None);
    }
    let mut payload = vec![0u8; length];
    file.read_exact_at(&mut payload, start)?;
    Ok(Some((payload, start + length as u64)))
}


fn frame_length_at(file: &File, offset: u64, file_len: u64) -> JsonlResult<Option<u32>> {
    if offset + HEADER_BYTES as u64 > file_len {
        return Ok(None);
    }
    let mut header = [0u8; HEADER_BYTES];
    file.read_exact_at(&mut header, offset)?;
    let length = u32::from_le_bytes(header);
    if length == 0 || length as usize > MAX_FRAME {
        return Ok(None);
    }
    if offset + HEADER_BYTES as u64 + u64::from(length) > file_len {
        return Ok(None);
    }
    Ok(Some(length))
}







pub fn frame_in(segment: &Segment, offset: u64, end: u64) -> JsonlResult<Option<(Vec<u8>, u64)>> {
    let start = offset + HEADER_BYTES as u64;
    if start > end {
        return Ok(None);
    }
    let header = segment.bytes(offset, start)?;
    let Some(header) = header.get(..HEADER_BYTES) else {
        return Ok(None);
    };
    let length = u32::from_le_bytes([header[0], header[1], header[2], header[3]]) as usize;
    if length == 0 || length > MAX_FRAME {
        return Ok(None);
    }
    let next = start + length as u64;
    if next > end {
        return Ok(None);
    }
    Ok(Some((segment.bytes(start, next)?, next)))
}


fn frame_at_slice(bytes: &[u8], offset: usize) -> Option<(usize, usize)> {
    if offset + HEADER_BYTES > bytes.len() {
        return None;
    }
    let length = u32::from_le_bytes(bytes[offset..offset + HEADER_BYTES].try_into().ok()?) as usize;
    if length == 0 || length > MAX_FRAME {
        return None;
    }
    let start = offset + HEADER_BYTES;
    if start + length > bytes.len() {
        return None;
    }
    Some((start, start + length))
}


pub fn scan(path: &Path, offset: u64) -> JsonlResult<Tail> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(Tail {
                frames: Vec::new(),
                end: offset,
                torn: false,
            });
        }
        Err(error) => return Err(JsonlError::io(error)),
    };
    let len = file.metadata()?.len();
    let mut cursor = offset;
    let mut frames = Vec::new();
    
    
    while let Some(length) = frame_length_at(&file, cursor, len)? {
        frames.push(FrameMeta {
            offset: cursor,
            length,
        });
        cursor += HEADER_BYTES as u64 + u64::from(length);
    }
    Ok(Tail {
        frames,
        end: cursor,
        torn: cursor != len,
    })
}




struct Frames<'a, F: FnMut(u64, &[u8]) -> JsonlResult<()>> {
    
    base: u64,
    carry: Vec<u8>,
    consume: &'a mut F,
}

impl<'a, F: FnMut(u64, &[u8]) -> JsonlResult<()>> Frames<'a, F> {
    fn new(base: u64, consume: &'a mut F) -> Self {
        Self {
            base,
            carry: Vec::new(),
            consume,
        }
    }

    
    
    fn feed(&mut self, at: u64, bytes: &[u8]) -> JsonlResult<()> {
        if self.carry.is_empty() {
            self.base = at;
        }
        self.carry.extend_from_slice(bytes);
        {
            let Self {
                base,
                carry,
                consume,
            } = self;
            let mut offset = 0usize;
            while let Some((payload_start, next)) = frame_at_slice(carry, offset) {
                let logical = *base + offset as u64;
                let payload = &carry[payload_start..next];
                consume(logical, payload)?;
                offset = next;
            }
            carry.drain(..offset);
            *base += offset as u64;
        }
        Ok(())
    }
}




#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Recovery {
    
    Plain,
    
    Blocks,
    
    
    Fallback,
}










#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PrefixCheck {
    Full,
    Lazy,
}








pub struct Segment {
    path: PathBuf,
    file: Option<File>,
    prefix: Option<blocklog::Reader>,
    
    tail_start: u64,
    
    committed: u64,
    
    tail_bytes: u64,
    tail_frames: u64,
    
    dropped: u64,
    recovery: Recovery,
    prefix_frames: OnceCell<u64>,
}

impl Segment {
    
    
    pub(super) fn release_prefix(&mut self) {
        self.prefix = None;
    }

    pub fn open(path: &Path) -> JsonlResult<Self> {
        Self::load(path, true, PrefixCheck::Full, 0)
    }

    
    pub fn open_readonly(path: &Path) -> JsonlResult<Self> {
        Self::load(path, false, PrefixCheck::Lazy, 0)
    }

    
    
    
    
    
    
    pub fn open_readonly_from(path: &Path, from: u64) -> JsonlResult<Self> {
        Self::load(path, false, PrefixCheck::Lazy, from)
    }

    
    
    
    pub fn open_lazy(path: &Path) -> JsonlResult<Self> {
        Self::load(path, true, PrefixCheck::Lazy, 0)
    }

    
    
    pub fn open_lazy_from(path: &Path, from: u64) -> JsonlResult<Self> {
        Self::load(path, true, PrefixCheck::Lazy, from)
    }

    fn load(path: &Path, repair: bool, check: PrefixCheck, scan_from: u64) -> JsonlResult<Self> {
        
        
        
        let staged = layout::unseal_staged_path(path);
        if repair {
            remove_optional(&layout::unseal_temp_path(path))?;
            if staged.exists() {
                finish_unseal(path)?;
            }
        } else if staged.exists() {
            return Self::load_staged(path, &staged, scan_from);
        }
        let blocks_path = layout::block_path(path);
        let index_path = layout::block_index_path(path);
        let pending_path = layout::block_index_pending_path(path);
        let plain_metadata = fs::metadata(path);
        let plain_missing = matches!(
            &plain_metadata,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound
        );
        let plain_len = match plain_metadata {
            Ok(metadata) => metadata.len(),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => 0,
            Err(error) => return Err(JsonlError::io(error)),
        };
        
        
        
        
        if plain_missing {
            return Ok(Self {
                path: path.to_path_buf(),
                file: None,
                prefix: None,
                tail_start: 0,
                committed: 0,
                tail_bytes: 0,
                tail_frames: 0,
                dropped: 0,
                recovery: Recovery::Plain,
                prefix_frames: OnceCell::new(),
            });
        }
        
        
        let block_len = match fs::metadata(&blocks_path) {
            Ok(metadata) => metadata.len(),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => 0,
            Err(error) => return Err(JsonlError::io(error)),
        };
        let pending = read_optional(&pending_path)?;
        let published = read_optional(&index_path)?;
        let index_seen = pending.is_some() || published.is_some();

        
        
        let mut chosen = None;
        for (bytes, is_pending) in [(pending.as_deref(), true), (published.as_deref(), false)] {
            let Some(bytes) = bytes else { continue };
            let Ok(index) = Index::decode(bytes) else {
                continue;
            };
            let Ok(file) = File::open(&blocks_path) else {
                continue;
            };
            let Ok(reader) = blocklog::Reader::open_file(file, block_len, index) else {
                continue;
            };
            
            
            
            if plain_len == 0 && check == PrefixCheck::Full {
                
                
                
                if reader.verify_all().is_err() {
                    continue;
                }
            }
            chosen = Some((reader, is_pending));
            break;
        }

        let Some((reader, adopted_pending)) = chosen else {
            if index_seen {
                
                
                return Err(JsonlError::corrupt(
                    path,
                    plain_len,
                    "compressed prefix is unreadable",
                ));
            }
            if block_len > 0 && plain_len == 0 {
                return Err(JsonlError::corrupt(
                    path,
                    0,
                    "block file has no index and the plain log is empty",
                ));
            }
            
            let mut segment = Self {
                path: path.to_path_buf(),
                file: open_plain(path, repair)?,
                prefix: None,
                tail_start: 0,
                committed: 0,
                tail_bytes: 0,
                tail_frames: 0,
                dropped: 0,
                recovery: Recovery::Plain,
                prefix_frames: OnceCell::new(),
            };
            if block_len > 0 {
                segment.recovery = Recovery::Fallback;
                if repair {
                    drop_blocks(path)?;
                }
            }
            segment.load_tail(plain_len, scan_from, repair)?;
            return Ok(segment);
        };

        let tail_start = reader.tail_start();
        let mut segment = Self {
            path: path.to_path_buf(),
            file: open_plain(path, repair)?,
            committed: tail_start,
            tail_start,
            tail_bytes: 0,
            tail_frames: 0,
            dropped: 0,
            recovery: Recovery::Blocks,
            prefix: Some(reader),
            prefix_frames: OnceCell::new(),
        };
        if adopted_pending && repair {
            
            
            
            segment.truncate_plain(0)?;
            fs::rename(&pending_path, &index_path).map_err(JsonlError::io)?;
            sync_dir(path)?;
            segment.dropped = plain_len;
            segment.committed = segment.tail_start;
            segment.tail_bytes = 0;
        } else if adopted_pending {
            
            segment.committed = segment.tail_start;
            segment.tail_bytes = 0;
        } else {
            segment.load_tail(plain_len, scan_from, repair)?;
        }
        Ok(segment)
    }

    
    fn load_staged(path: &Path, staged: &Path, scan_from: u64) -> JsonlResult<Self> {
        let file = File::open(staged).map_err(JsonlError::io)?;
        let plain_len = file.metadata().map_err(JsonlError::io)?.len();
        let mut segment = Self {
            path: path.to_path_buf(),
            file: Some(file),
            prefix: None,
            tail_start: 0,
            committed: 0,
            tail_bytes: 0,
            tail_frames: 0,
            dropped: 0,
            recovery: Recovery::Plain,
            prefix_frames: OnceCell::new(),
        };
        segment.load_tail(plain_len, scan_from, false)?;
        Ok(segment)
    }

    fn load_tail(&mut self, plain_len: u64, scan_from: u64, repair: bool) -> JsonlResult<()> {
        
        
        
        let from = scan_from.saturating_sub(self.tail_start);
        let (complete, frames) = scan_plain(self.file.as_ref(), from, plain_len)?;
        self.dropped = plain_len - complete;
        if repair && complete != plain_len {
            self.truncate_plain(complete)?;
        }
        self.tail_bytes = complete;
        self.tail_frames = frames;
        self.committed = self.tail_start + complete;
        Ok(())
    }

    fn truncate_plain(&self, length: u64) -> JsonlResult<()> {
        let Some(file) = self.file.as_ref() else {
            return Ok(());
        };
        file.set_len(length).map_err(JsonlError::io)?;
        file.sync_all().map_err(JsonlError::io)
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn recovery(&self) -> Recovery {
        self.recovery
    }

    
    pub fn tail_start(&self) -> u64 {
        self.tail_start
    }

    
    pub fn prefix_covered(&self) -> u64 {
        self.prefix.as_ref().map_or(0, |prefix| prefix.covered())
    }

    
    pub fn committed(&self) -> u64 {
        self.committed
    }

    
    pub fn dropped_bytes(&self) -> u64 {
        self.dropped
    }

    
    pub fn logical_len(&self) -> u64 {
        self.tail_start + self.tail_bytes
    }

    
    pub fn frames(&self) -> JsonlResult<u64> {
        if let Some(count) = self.prefix_frames.get() {
            return Ok(*count + self.tail_frames);
        }
        let count = self.count_prefix_frames()?;
        let _ = self.prefix_frames.set(count);
        Ok(count + self.tail_frames)
    }

    fn count_prefix_frames(&self) -> JsonlResult<u64> {
        let Some(prefix) = self.prefix.as_ref() else {
            return Ok(0);
        };
        let mut count = 0u64;
        let mut consume = |_: u64, _: &[u8]| -> JsonlResult<()> {
            count += 1;
            Ok(())
        };
        
        
        self.visit(0, prefix.covered(), &mut consume)?;
        Ok(count)
    }

    
    pub fn observe_len(&mut self, length: u64) {
        self.committed = length;
        self.tail_bytes = length.saturating_sub(self.tail_start);
    }

    
    pub fn bytes(&self, from: u64, to: u64) -> JsonlResult<Vec<u8>> {
        if from > to || to > self.logical_len() {
            return Err(JsonlError::corrupt(
                &self.path,
                from,
                "read exceeds the committed extent",
            ));
        }
        let mut out = Vec::with_capacity((to - from) as usize);
        if from < self.tail_start {
            let end = to.min(self.tail_start);
            let prefix = self.prefix.as_ref().ok_or_else(|| {
                JsonlError::corrupt(&self.path, from, "prefix does not cover the request")
            })?;
            out.extend(
                prefix
                    .range(from, end)
                    .map_err(|fault| JsonlError::corrupt(&self.path, from, &fault.to_string()))?,
            );
        }
        if to > from.max(self.tail_start) {
            let start = from.max(self.tail_start);
            let mut raw = vec![0u8; (to - start) as usize];
            let file = self
                .file
                .as_ref()
                .ok_or_else(|| JsonlError::corrupt(&self.path, start, "plain tail is missing"))?;
            file.read_exact_at(&mut raw, start - self.tail_start)
                .map_err(JsonlError::io)?;
            out.extend_from_slice(&raw);
        }
        Ok(out)
    }

    
    pub fn visit(
        &self,
        from: u64,
        to: u64,
        mut consume: impl FnMut(u64, &[u8]) -> JsonlResult<()>,
    ) -> JsonlResult<u64> {
        let live = self.logical_len();
        if from > to || to > live {
            return Err(JsonlError::corrupt(
                &self.path,
                from,
                "committed extent exceeds file",
            ));
        }
        let mut frames = Frames::new(from, &mut consume);
        let mut cursor = from;
        if cursor < to && cursor < self.tail_start {
            let end = to.min(self.tail_start);
            self.visit_prefix(cursor, end, &mut |offset, payload| {
                frames.feed(offset, payload)
            })?;
            cursor = end;
        }
        
        
        while cursor < to {
            let chunk = TAIL_CHUNK.min((to - cursor) as usize);
            let bytes = self.bytes(cursor, cursor + chunk as u64)?;
            frames.feed(cursor, &bytes)?;
            cursor += chunk as u64;
        }
        Ok(self.committed)
    }

    fn visit_prefix(
        &self,
        from: u64,
        to: u64,
        consume: &mut dyn FnMut(u64, &[u8]) -> JsonlResult<()>,
    ) -> JsonlResult<()> {
        let Some(prefix) = self.prefix.as_ref() else {
            if from == to {
                return Ok(());
            }
            return Err(JsonlError::corrupt(
                &self.path,
                from,
                "prefix does not cover the request",
            ));
        };
        if from == to {
            return Ok(());
        }
        let mut cursor = from;
        let mut number = prefix.index().block_for(from).unwrap_or(0);
        while cursor < to {
            let entry =
                prefix.index().entries.get(number).ok_or_else(|| {
                    JsonlError::corrupt(&self.path, cursor, "prefix is incomplete")
                })?;
            let raw = prefix
                .block(number)
                .map_err(|fault| JsonlError::corrupt(&self.path, cursor, &fault.to_string()))?;
            let slice = blocklog::slice_block(&raw, entry, cursor, to)
                .map_err(|fault| JsonlError::corrupt(&self.path, cursor, &fault.to_string()))?;
            consume(cursor, slice)?;
            cursor += slice.len() as u64;
            number += 1;
        }
        Ok(())
    }

    
    pub fn read_all(&self) -> JsonlResult<Vec<(u64, Vec<u8>)>> {
        let mut frames = Vec::new();
        let end = self.logical_len();
        self.visit(0, end, |offset, payload| {
            frames.push((offset, payload.to_vec()));
            Ok(())
        })?;
        Ok(frames)
    }
}


fn open_plain(path: &Path, repair: bool) -> JsonlResult<Option<File>> {
    match OpenOptions::new()
        .read(true)
        .write(repair)
        .create(repair)
        .open(path)
    {
        Ok(file) => Ok(Some(file)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(JsonlError::io(error)),
    }
}

fn read_optional(path: &Path) -> JsonlResult<Option<Vec<u8>>> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(JsonlError::io(error)),
    }
}






fn scan_plain(file: Option<&File>, from: u64, len: u64) -> JsonlResult<(u64, u64)> {
    let Some(file) = file else {
        return Ok((from.min(len), 0));
    };
    if from >= len {
        return Ok((from, 0));
    }
    let mut end = from;
    let mut frames = 0u64;
    {
        let mut consume = |offset: u64, payload: &[u8]| -> JsonlResult<()> {
            frames += 1;
            end = offset + HEADER_BYTES as u64 + payload.len() as u64;
            Ok(())
        };
        let mut feeder = Frames::new(from, &mut consume);
        let mut buffer = vec![0u8; TAIL_CHUNK];
        let mut cursor = from;
        while cursor < len {
            let chunk = TAIL_CHUNK.min((len - cursor) as usize);
            file.read_exact_at(&mut buffer[..chunk], cursor)
                .map_err(JsonlError::io)?;
            feeder.feed(cursor, &buffer[..chunk])?;
            cursor += chunk as u64;
        }
    }
    Ok((end, frames))
}

fn sync_dir(path: &Path) -> JsonlResult<()> {
    if let Some(parent) = path.parent() {
        sync_directory(parent).map_err(JsonlError::io)?;
    }
    Ok(())
}










pub fn seal(path: &Path, committed: u64, policy: &Policy) -> JsonlResult<Option<u64>> {
    
    
    let segment = Segment::open_lazy(path)?;
    let tail_start = segment.tail_start();
    let end = committed.min(segment.committed());
    if end <= tail_start {
        return Ok(None);
    }
    let blocks_path = layout::block_path(path);
    let index_path = layout::block_index_path(path);
    let pending_path = layout::block_index_pending_path(path);

    
    
    let base = segment
        .prefix
        .as_ref()
        .and_then(|prefix| prefix.index().entries.last())
        .map_or(0, |entry| {
            entry.block_offset + blocklog::HEADER_BYTES as u64 + u64::from(entry.compressed_len)
        });
    let mut builder = Builder::resume(policy, tail_start, base);
    
    
    
    {
        let mut consume = |offset: u64, payload: &[u8]| -> JsonlResult<()> {
            
            
            builder
                .push_payload(payload)
                .map_err(|fault| JsonlError::corrupt(&blocks_path, offset, &fault.to_string()))
        };
        let mut feeder = Frames::new(tail_start, &mut consume);
        let mut cursor = tail_start;
        while cursor < end {
            let chunk = TAIL_CHUNK.min((end - cursor) as usize);
            let bytes = segment.bytes(cursor, cursor + chunk as u64)?;
            feeder.feed(cursor, &bytes)?;
            cursor += chunk as u64;
        }
    }
    let blocks = builder.finish();
    if blocks.entries.is_empty() {
        return Ok(None);
    }
    let covered = blocks.covered;

    
    
    {
        let file = OpenOptions::new()
            .create(true)
            .write(true)
            .read(true)
            .open(&blocks_path)
            .map_err(JsonlError::io)?;
        if file.metadata().map_err(JsonlError::io)?.len() != base {
            file.set_len(base).map_err(JsonlError::io)?;
        }
        file.write_all_at(&blocks.bytes, base)
            .map_err(JsonlError::io)?;
        file.sync_all().map_err(JsonlError::io)?;
    }
    
    
    
    blocklog::verify(&blocks.bytes, &blocks.entries, base)
        .map_err(|fault| JsonlError::corrupt(&blocks_path, base, &fault.to_string()))?;
    
    let mut entries = match segment.prefix.as_ref() {
        Some(prefix) => prefix.index().entries.clone(),
        None => Vec::new(),
    };
    entries.extend(blocks.entries);
    let index = Index {
        covered,
        tail_start: covered,
        entries,
    };
    blocklog::publish(&pending_path, &index.encode()).map_err(JsonlError::io)?;
    
    {
        let file = OpenOptions::new()
            .write(true)
            .open(path)
            .map_err(JsonlError::io)?;
        file.set_len(0).map_err(JsonlError::io)?;
        file.sync_all().map_err(JsonlError::io)?;
    }
    
    fs::rename(&pending_path, &index_path).map_err(JsonlError::io)?;
    sync_dir(path)?;
    Ok(Some(covered))
}















pub fn unseal(path: &Path, to: u64) -> JsonlResult<()> {
    let segment = Segment::open_lazy(path)?;
    if to >= segment.prefix_covered() {
        return Ok(());
    }
    let temporary = layout::unseal_temp_path(path);
    let staged = layout::unseal_staged_path(path);
    let written = (|| -> JsonlResult<()> {
        let mut file = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .open(&temporary)
            .map_err(JsonlError::io)?;
        
        let mut cursor = 0u64;
        while cursor < to {
            let chunk = (TAIL_CHUNK as u64).min(to - cursor);
            file.write_all(&segment.bytes(cursor, cursor + chunk)?)
                .map_err(JsonlError::io)?;
            cursor += chunk;
        }
        file.sync_all().map_err(JsonlError::io)
    })();
    if let Err(error) = written {
        let _ = fs::remove_file(&temporary);
        return Err(error);
    }
    drop(segment);
    fs::rename(&temporary, &staged).map_err(JsonlError::io)?;
    sync_dir(path)?;
    finish_unseal(path)
}



fn finish_unseal(path: &Path) -> JsonlResult<()> {
    let staged = layout::unseal_staged_path(path);
    drop_blocks(path)?;
    {
        let mut source = File::open(&staged).map_err(JsonlError::io)?;
        let mut plain = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(false)
            .open(path)
            .map_err(JsonlError::io)?;
        plain.set_len(0).map_err(JsonlError::io)?;
        std::io::copy(&mut source, &mut plain).map_err(JsonlError::io)?;
        plain.sync_all().map_err(JsonlError::io)?;
    }
    fs::remove_file(&staged).map_err(JsonlError::io)?;
    sync_dir(path)
}

fn remove_optional(path: &Path) -> JsonlResult<()> {
    match fs::remove_file(path) {
        Ok(()) => sync_dir(path),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(JsonlError::io(error)),
    }
}






pub fn drop_blocks(path: &Path) -> JsonlResult<()> {
    let mut removed = false;
    for target in [
        layout::block_index_pending_path(path),
        layout::block_index_path(path),
        layout::block_path(path),
    ] {
        match fs::remove_file(&target) {
            Ok(()) => removed = true,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(JsonlError::io(error)),
        }
    }
    if removed {
        sync_dir(path)?;
    }
    Ok(())
}




pub fn read_all(path: &Path) -> JsonlResult<Vec<(u64, Vec<u8>)>> {
    Segment::open_readonly(path)?.read_all()
}


pub fn visit(
    path: &Path,
    start: u64,
    end: u64,
    consume: impl FnMut(u64, &[u8]) -> JsonlResult<()>,
) -> JsonlResult<()> {
    let segment = Segment::open_readonly(path)?;
    if end > segment.committed() {
        return Err(JsonlError::corrupt(
            path,
            start,
            "committed extent exceeds file",
        ));
    }
    segment.visit(start, end, consume)?;
    Ok(())
}


pub fn visit_complete_from(
    path: &Path,
    start: u64,
    mut consume: impl FnMut(u64, &[u8]) -> JsonlResult<()>,
) -> JsonlResult<u64> {
    let segment = match Segment::open_readonly_from(path, start) {
        Ok(segment) => segment,
        Err(error) => return Err(error),
    };
    let end = segment.committed();
    if start > end {
        return Err(JsonlError::corrupt(path, start, "cursor exceeds log"));
    }
    segment.visit(start, end, &mut consume)?;
    Ok(end)
}


pub fn visit_complete(
    path: &Path,
    mut consume: impl FnMut(u64, &[u8]) -> JsonlResult<()>,
) -> JsonlResult<u64> {
    visit_complete_from(path, 0, &mut consume)
}


pub fn bytes_between(path: &Path, from: u64, to: u64) -> JsonlResult<Vec<u8>> {
    
    
    
    Segment::open_readonly_from(path, to)?.bytes(from, to)
}




pub struct SegLog {
    path: PathBuf,
    file: std::sync::Arc<File>,
    len: u64,
    frames: u64,
    dirty: bool,
    segment: Segment,
}

impl SegLog {
    
    
    pub fn open(path: &Path) -> JsonlResult<Self> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(JsonlError::io)?;
        }
        let segment = Segment::open(path)?;
        let file = OpenOptions::new()
            .create(true)
            .read(true)
            .append(true)
            .open(path)
            .map_err(JsonlError::io)?;
        let frames = segment.frames()?;
        Ok(Self {
            path: path.to_path_buf(),
            file: std::sync::Arc::new(file),
            len: segment.committed(),
            frames,
            dirty: false,
            segment,
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn len(&self) -> u64 {
        self.len
    }

    pub fn frames(&self) -> u64 {
        self.frames
    }

    
    pub fn recovery(&self) -> Recovery {
        self.segment.recovery()
    }

    
    pub fn append(&mut self, payloads: &[&[u8]]) -> JsonlResult<()> {
        let mut buf = Vec::with_capacity(payloads.iter().map(|p| p.len() + HEADER_BYTES).sum());
        for payload in payloads {
            if payload.len() > MAX_FRAME {
                return Err(JsonlError::corrupt(
                    &self.path,
                    self.len,
                    "frame exceeds MAX_FRAME",
                ));
            }
            buf.extend_from_slice(&(payload.len() as u32).to_le_bytes());
            buf.extend_from_slice(payload);
        }
        if let Err(error) = self.file.write_all(&buf) {
            
            
            let _ = truncate_file(&self.path, self.len - self.segment.tail_start());
            return Err(JsonlError::io(error));
        }
        self.len += buf.len() as u64;
        self.frames += payloads.len() as u64;
        self.dirty = true;
        self.segment.observe_len(self.len);
        Ok(())
    }

    
    pub fn shared(&self) -> std::sync::Arc<File> {
        self.file.clone()
    }

    pub fn clear_dirty(&mut self) {
        self.dirty = false;
    }

    
    pub fn sync(&mut self) -> JsonlResult<()> {
        if self.dirty {
            self.file.sync_data().map_err(JsonlError::io)?;
            self.dirty = false;
        }
        Ok(())
    }

    
    pub fn seal(&mut self, committed: u64, policy: &Policy) -> JsonlResult<bool> {
        let Some(end) = seal(&self.path, committed.min(self.len), policy)? else {
            return Ok(false);
        };
        self.len = end;
        self.segment = Segment::open(&self.path)?;
        self.frames = self.segment.frames()?;
        Ok(true)
    }

    
    pub fn visit(
        &self,
        from: u64,
        to: u64,
        consume: impl FnMut(u64, &[u8]) -> JsonlResult<()>,
    ) -> JsonlResult<u64> {
        self.segment.visit(from, to, consume)
    }

    
    pub fn truncate(&mut self, offset: u64, frames: u64) -> JsonlResult<()> {
        if offset < self.segment.prefix_covered() {
            self.segment.release_prefix();
            unseal(&self.path, offset)?;
            self.segment = Segment::open(&self.path)?;
        }
        truncate_file(&self.path, offset - self.segment.tail_start()).map_err(JsonlError::io)?;
        self.len = offset;
        self.frames = frames;
        self.dirty = true;
        self.segment.observe_len(offset);
        Ok(())
    }

    
    pub fn rewrite(&mut self, payloads: &[&[u8]]) -> JsonlResult<()> {
        let mut buf = Vec::new();
        for payload in payloads {
            buf.extend_from_slice(&(payload.len() as u32).to_le_bytes());
            buf.extend_from_slice(payload);
        }
        let mut fresh = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&self.path)
            .map_err(JsonlError::io)?;
        fresh.write_all(&buf).map_err(JsonlError::io)?;
        self.file = std::sync::Arc::new(fresh);
        self.len = buf.len() as u64;
        self.frames = payloads.len() as u64;
        self.dirty = true;
        self.segment.release_prefix();
        drop_blocks(&self.path)?;
        self.segment = Segment::open(&self.path)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(tag: &str) -> PathBuf {
        let path =
            std::env::temp_dir().join(format!("synax-seglog-{tag}-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&path).unwrap();
        path
    }

    fn events(count: usize, prefix: &str) -> Vec<Vec<u8>> {
        (0..count)
            .map(|index| {
                serde_json::to_vec(&serde_json::json!({
                    "schema": 1,
                    "sequence": index,
                    "event": {
                        "kind": "message_delta",
                        "sessionId": "ses_0123456789",
                        "runId": "run_0123456789",
                        "stepId": format!("step_{index:04}"),
                        "delta": format!("{prefix} streamed evidence chunk number {index}"),
                        "updatedAt": "2026-11-02T10:00:00.000Z"
                    }
                }))
                .unwrap()
            })
            .collect()
    }

    fn append_all(log: &mut SegLog, frames: &[Vec<u8>]) {
        let borrowed: Vec<&[u8]> = frames.iter().map(|frame| frame.as_slice()).collect();
        log.append(&borrowed).unwrap();
    }

    fn read_map(path: &Path) -> Vec<(u64, Vec<u8>)> {
        read_all(path).unwrap()
    }

    #[test]
    fn frames_round_trip_and_report_their_offsets() {
        let dir = dir("roundtrip");
        let path = dir.join("f.log");
        let mut log = SegLog::open(&path).unwrap();
        log.append(&[b"{\"a\":1}", b"{\"b\":2}"]).unwrap();
        assert_eq!(log.frames(), 2);
        let frames = read_all(&path).unwrap();
        assert_eq!(frames[0].1, b"{\"a\":1}");
        assert_eq!(frames[1].0, 7 + 4);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_torn_tail_is_dropped_at_every_byte_boundary() {
        let dir = dir("torn");
        let path = dir.join("f.log");
        let mut log = SegLog::open(&path).unwrap();
        log.append(&[
            b"{\"first\":true}",
            b"{\"second\":\"payload with \\\" and \\n\"}",
        ])
        .unwrap();
        log.sync().unwrap();
        let complete = fs::read(&path).unwrap();
        let boundary = 4 + b"{\"first\":true}".len();

        for cut in boundary + 1..complete.len() {
            let torn = dir.join(format!("torn-{cut}.log"));
            fs::write(&torn, &complete[..cut]).unwrap();
            let mut reopened = SegLog::open(&torn).unwrap();
            assert_eq!(reopened.len(), boundary as u64, "cut at {cut}");
            assert_eq!(reopened.frames(), 1);
            reopened.append(&[b"{}"]).unwrap();
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_payload_with_newlines_stays_one_frame() {
        let dir = dir("newline");
        let path = dir.join("f.log");
        let mut log = SegLog::open(&path).unwrap();
        log.append(&[b"{\"text\":\"a\\nb\\nc\"}"]).unwrap();
        let frames = read_all(&path).unwrap();
        assert_eq!(frames.len(), 1);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_failed_append_leaves_the_previous_frames_intact() {
        let dir = dir("fail");
        let path = dir.join("f.log");
        let mut log = SegLog::open(&path).unwrap();
        log.append(&[b"{\"ok\":true}"]).unwrap();
        let huge = vec![b'x'; MAX_FRAME + 1];
        assert!(log.append(&[&huge]).is_err());
        assert_eq!(read_all(&path).unwrap().len(), 1);
        fs::remove_dir_all(dir).unwrap();
    }

    

    #[test]
    fn a_plain_segment_opens_without_creating_any_block_file() {
        let dir = dir("plain");
        let path = dir.join("evts.000000");
        let mut log = SegLog::open(&path).unwrap();
        append_all(&mut log, &events(40, "plain"));
        log.sync().unwrap();
        drop(log);
        let before: Vec<_> = std::fs::read_dir(&dir).unwrap().collect();
        assert_eq!(before.len(), 1);

        let segment = Segment::open_readonly(&path).unwrap();
        assert_eq!(segment.recovery(), Recovery::Plain);
        assert_eq!(segment.tail_start(), 0);
        assert_eq!(segment.prefix_covered(), 0);
        assert_eq!(segment.frames().unwrap(), 40);
        
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        assert!(!layout::block_path(&path).exists());
        assert!(!layout::block_index_path(&path).exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_sealed_prefix_replays_with_an_empty_plain_tail() {
        let dir = dir("blocks-only");
        let path = dir.join("evts.000000");
        let frames = events(400, "blocks");
        let mut log = SegLog::open(&path).unwrap();
        append_all(&mut log, &frames);
        log.sync().unwrap();
        let raw_bytes = log.len();
        assert!(log.seal(log.len(), &blocklog::EVENTS).unwrap());
        assert_eq!(fs::metadata(&path).unwrap().len(), 0);

        let segment = Segment::open(&path).unwrap();
        assert_eq!(segment.recovery(), Recovery::Blocks);
        assert_eq!(segment.tail_start(), raw_bytes);
        assert_eq!(segment.committed(), raw_bytes);
        assert_eq!(segment.frames().unwrap(), 400);
        let restored: Vec<Vec<u8>> = read_map(&path).into_iter().map(|(_, f)| f).collect();
        assert_eq!(restored, frames);
        
        let stored = fs::metadata(layout::block_path(&path)).unwrap().len();
        assert!(stored * 100 <= raw_bytes * 15, "{stored} vs {raw_bytes}");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_mixed_segment_replays_the_prefix_then_the_plain_tail() {
        let dir = dir("mixed");
        let path = dir.join("evts.000000");
        let first = events(200, "first");
        let mut log = SegLog::open(&path).unwrap();
        append_all(&mut log, &first);
        log.sync().unwrap();
        let sealed = log.len();
        assert!(log.seal(sealed, &blocklog::EVENTS).unwrap());
        let second = events(40, "second");
        append_all(&mut log, &second);
        log.sync().unwrap();
        assert!(fs::metadata(&path).unwrap().len() > 0);

        let segment = Segment::open(&path).unwrap();
        assert_eq!(segment.recovery(), Recovery::Blocks);
        assert_eq!(segment.tail_start(), sealed);
        assert_eq!(segment.committed(), log.len());
        let restored: Vec<Vec<u8>> = segment
            .read_all()
            .unwrap()
            .into_iter()
            .map(|(_, f)| f)
            .collect();
        let mut expected = first.clone();
        expected.extend(second.clone());
        assert_eq!(restored, expected);
        
        let offsets: Vec<u64> = read_map(&path)
            .into_iter()
            .map(|(offset, _)| offset)
            .collect();
        let mut expected_offset = 0u64;
        for (index, frame) in expected.iter().enumerate() {
            assert_eq!(offsets[index], expected_offset);
            expected_offset += (frame.len() + HEADER_BYTES) as u64;
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_torn_tail_stays_invisible_across_the_block_boundary() {
        let dir = dir("mixed-torn");
        let path = dir.join("evts.000000");
        let mut log = SegLog::open(&path).unwrap();
        append_all(&mut log, &events(64, "torn"));
        log.sync().unwrap();
        let sealed = log.len();
        assert!(log.seal(sealed, &blocklog::EVENTS).unwrap());
        log.append(&[b"{\"committed\":false}"]).unwrap();
        log.sync().unwrap();
        let committed = log.len();
        drop(log);
        
        let mut file = OpenOptions::new().append(true).open(&path).unwrap();
        file.write_all(&(500u32).to_le_bytes()).unwrap();
        file.write_all(b"{\"partial\":").unwrap();
        file.sync_all().unwrap();
        drop(file);

        let segment = Segment::open(&path).unwrap();
        assert_eq!(segment.committed(), committed);
        
        assert_eq!(fs::metadata(&path).unwrap().len(), committed - sealed);
        let restored = read_map(&path);
        assert_eq!(restored.len(), 65);
        assert_eq!(restored.last().unwrap().1, b"{\"committed\":false}");
        assert_eq!(read_all(&path).unwrap().len(), 65);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn an_unpublished_block_file_falls_back_to_the_plain_log() {
        let dir = dir("fault-no-index");
        let path = dir.join("evts.000000");
        let frames = events(80, "fallback");
        let mut log = SegLog::open(&path).unwrap();
        append_all(&mut log, &frames);
        log.sync().unwrap();
        drop(log);
        
        let encoded = blocklog::encode(&frames, &blocklog::EVENTS);
        fs::write(layout::block_path(&path), &encoded.bytes).unwrap();
        assert!(!layout::block_index_path(&path).exists());

        let segment = Segment::open(&path).unwrap();
        assert_eq!(segment.recovery(), Recovery::Fallback);
        assert_eq!(segment.tail_start(), 0);
        let restored: Vec<Vec<u8>> = segment
            .read_all()
            .unwrap()
            .into_iter()
            .map(|(_, f)| f)
            .collect();
        assert_eq!(restored, frames);
        
        assert!(!layout::block_path(&path).exists());
        assert_eq!(read_all(&path).unwrap().len(), 80);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_prepared_index_replaces_a_plain_tail_that_was_not_truncated() {
        let dir = dir("fault-no-truncate");
        let path = dir.join("evts.000000");
        let frames = events(120, "prepared");
        let mut log = SegLog::open(&path).unwrap();
        append_all(&mut log, &frames);
        log.sync().unwrap();
        let committed = log.len();
        assert!(log.seal(committed, &blocklog::EVENTS).unwrap());
        drop(log);

        
        
        let index_path = layout::block_index_path(&path);
        let pending_path = layout::block_index_pending_path(&path);
        let index = fs::read(&index_path).unwrap();
        fs::write(&pending_path, &index).unwrap();
        fs::remove_file(&index_path).unwrap();
        let mut plain = Vec::new();
        for frame in &frames {
            plain.extend_from_slice(&(frame.len() as u32).to_le_bytes());
            plain.extend_from_slice(frame);
        }
        fs::write(&path, &plain).unwrap();

        let segment = Segment::open(&path).unwrap();
        assert_eq!(segment.recovery(), Recovery::Blocks);
        assert_eq!(segment.committed(), committed);
        
        assert_eq!(fs::metadata(&path).unwrap().len(), 0);
        assert!(index_path.exists());
        assert!(!pending_path.exists());
        let restored: Vec<Vec<u8>> = segment
            .read_all()
            .unwrap()
            .into_iter()
            .map(|(_, f)| f)
            .collect();
        assert_eq!(restored, frames);
        assert_eq!(read_all(&path).unwrap().len(), 120);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_damaged_block_prefix_is_detected_instead_of_serving_wrong_bytes() {
        let dir = dir("fault-crc");
        let path = dir.join("evts.000000");
        let mut log = SegLog::open(&path).unwrap();
        append_all(&mut log, &events(160, "crc"));
        log.sync().unwrap();
        assert!(log.seal(log.len(), &blocklog::EVENTS).unwrap());
        drop(log);
        let blocks = layout::block_path(&path);
        let mut bytes = fs::read(&blocks).unwrap();
        
        let damaged = blocklog::HEADER_BYTES + 8;
        bytes[damaged] ^= 0xff;
        fs::write(&blocks, &bytes).unwrap();

        
        
        let error = match Segment::open(&path) {
            Ok(_) => panic!("recovery accepted a damaged compressed prefix"),
            Err(error) => error,
        };
        assert!(error.to_string().contains("prefix"), "{error}");
        assert!(read_all(&path).is_err());

        
        
        let frames = events(160, "crc");
        let mut plain = Vec::new();
        for frame in &frames {
            plain.extend_from_slice(&(frame.len() as u32).to_le_bytes());
            plain.extend_from_slice(frame);
        }
        fs::write(&path, &plain).unwrap();
        fs::remove_file(layout::block_index_path(&path)).unwrap();
        let segment = Segment::open(&path).unwrap();
        assert_eq!(segment.recovery(), Recovery::Fallback);
        assert_eq!(segment.read_all().unwrap().len(), 160);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn an_old_plain_directory_is_readable_and_needs_no_migration() {
        let dir = dir("legacy");
        let path = dir.join("history/history-v2.000000");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let frames = events(50, "legacy");
        let mut plain = Vec::new();
        for frame in &frames {
            plain.extend_from_slice(&(frame.len() as u32).to_le_bytes());
            plain.extend_from_slice(frame);
        }
        fs::write(&path, &plain).unwrap();
        let listing: Vec<_> = fs::read_dir(path.parent().unwrap())
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(listing.len(), 1);

        let segment = Segment::open_readonly(&path).unwrap();
        assert_eq!(segment.recovery(), Recovery::Plain);
        assert_eq!(segment.committed(), plain.len() as u64);
        assert_eq!(segment.frames().unwrap(), 50);
        let mut log = SegLog::open(&path).unwrap();
        assert_eq!(log.len(), plain.len() as u64);
        assert_eq!(log.frames(), 50);
        log.append(&[b"{\"appended\":true}"]).unwrap();
        
        let after: Vec<_> = fs::read_dir(path.parent().unwrap())
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(after.len(), 1);
        assert_eq!(read_all(&path).unwrap().len(), 51);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn truncating_inside_the_prefix_unseals_the_segment() {
        let dir = dir("unseal");
        let path = dir.join("evts.000000");
        let frames = events(100, "unseal");
        let mut log = SegLog::open(&path).unwrap();
        append_all(&mut log, &frames);
        log.sync().unwrap();
        assert!(log.seal(log.len(), &blocklog::EVENTS).unwrap());
        let keep = (frames[0].len() + HEADER_BYTES + frames[1].len() + HEADER_BYTES) as u64;
        log.truncate(keep, 2).unwrap();
        assert_eq!(log.len(), keep);
        assert_eq!(log.frames(), 2);
        assert!(!layout::block_path(&path).exists());
        assert!(!layout::block_index_path(&path).exists());
        let restored: Vec<Vec<u8>> = read_map(&path).into_iter().map(|(_, f)| f).collect();
        assert_eq!(restored, frames[..2].to_vec());
        log.append(&[b"{\"after\":1}"]).unwrap();
        assert_eq!(read_all(&path).unwrap().len(), 3);
        fs::remove_dir_all(dir).unwrap();
    }

    fn framed(frames: &[Vec<u8>]) -> Vec<u8> {
        let mut out = Vec::new();
        for frame in frames {
            out.extend_from_slice(&(frame.len() as u32).to_le_bytes());
            out.extend_from_slice(frame);
        }
        out
    }

    
    fn sealed(tag: &str, frames: &[Vec<u8>], keep: usize) -> (PathBuf, PathBuf, u64) {
        let dir = dir(tag);
        let path = dir.join("evts.000000");
        let mut log = SegLog::open(&path).unwrap();
        append_all(&mut log, frames);
        log.sync().unwrap();
        assert!(log.seal(log.len(), &blocklog::EVENTS).unwrap());
        drop(log);
        (dir, path, framed(&frames[..keep]).len() as u64)
    }

    fn payloads(path: &Path) -> Vec<Vec<u8>> {
        read_map(path).into_iter().map(|(_, frame)| frame).collect()
    }

    fn no_unseal_leftovers(path: &Path) {
        assert!(!layout::unseal_temp_path(path).exists());
        assert!(!layout::unseal_staged_path(path).exists());
    }

    #[test]
    fn an_unseal_interrupted_before_its_commit_point_keeps_the_old_log() {
        let frames = events(120, "unseal-early");
        let (dir, path, keep) = sealed("unseal-early", &frames, 3);
        
        let partial = &framed(&frames[..3])[..(keep as usize) / 2];
        fs::write(layout::unseal_temp_path(&path), partial).unwrap();
        
        let probe = Segment::open_readonly(&path).unwrap();
        assert_eq!(probe.frames().unwrap(), 120);
        assert!(layout::unseal_temp_path(&path).exists());

        let segment = Segment::open(&path).unwrap();
        assert_eq!(segment.recovery(), Recovery::Blocks);
        assert_eq!(segment.read_all().unwrap().len(), 120);
        no_unseal_leftovers(&path);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn an_unseal_interrupted_after_its_commit_point_rolls_forward_at_every_step() {
        let frames = events(120, "unseal-late");
        let expected = frames[..3].to_vec();
        
        let stages: [(&str, bool, bool, Option<usize>); 5] = [
            ("staged", true, true, None),
            ("index-gone", false, true, None),
            ("blocks-gone", false, false, None),
            ("plain-empty", false, false, Some(0)),
            ("plain-torn", false, false, Some(7)),
        ];
        for (tag, keep_index, keep_blocks, plain) in stages {
            let (dir, path, keep) = sealed(tag, &frames, 3);
            let copy = framed(&expected);
            assert_eq!(copy.len() as u64, keep);
            fs::write(layout::unseal_staged_path(&path), &copy).unwrap();
            if !keep_index {
                fs::remove_file(layout::block_index_path(&path)).unwrap();
            }
            if !keep_blocks {
                fs::remove_file(layout::block_path(&path)).unwrap();
            }
            if let Some(length) = plain {
                fs::write(&path, &copy[..length]).unwrap();
            }

            
            assert_eq!(payloads(&path), expected, "{tag}");
            assert!(layout::unseal_staged_path(&path).exists(), "{tag}");

            let log = SegLog::open(&path).unwrap();
            assert_eq!(log.len(), keep, "{tag}");
            assert_eq!(log.frames(), 3, "{tag}");
            assert_eq!(log.recovery(), Recovery::Plain, "{tag}");
            assert_eq!(fs::read(&path).unwrap(), copy, "{tag}");
            assert!(!layout::block_path(&path).exists(), "{tag}");
            assert!(!layout::block_index_path(&path).exists(), "{tag}");
            no_unseal_leftovers(&path);
            assert_eq!(payloads(&path), expected, "{tag}");
            fs::remove_dir_all(dir).unwrap();
        }
    }

    #[test]
    fn a_completed_unseal_leaves_no_staging_files_and_appends_survive_reopen() {
        let frames = events(120, "unseal-done");
        let (dir, path, keep) = sealed("unseal-done", &frames, 5);
        unseal(&path, keep).unwrap();
        no_unseal_leftovers(&path);
        assert_eq!(fs::metadata(&path).unwrap().len(), keep);
        let mut log = SegLog::open(&path).unwrap();
        log.append(&[b"{\"after\":1}"]).unwrap();
        log.sync().unwrap();
        drop(log);
        let reopened = SegLog::open(&path).unwrap();
        assert_eq!(reopened.frames(), 6);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_damaged_tail_start_is_rejected_instead_of_panicking() {
        let frames = events(120, "tail-start");
        let (dir, path, _) = sealed("tail-start", &frames, 0);
        let index_path = layout::block_index_path(&path);
        let mut index = Index::decode(&fs::read(&index_path).unwrap()).unwrap();
        index.tail_start = index.covered + 64;
        fs::write(&index_path, index.encode()).unwrap();
        assert!(Segment::open_readonly(&path).is_err());
        assert!(Segment::open(&path).is_err());
        assert!(read_all(&path).is_err());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn scan_reports_frame_extents_from_headers() {
        let dir = dir("scan");
        let path = dir.join("f.log");
        let frames = events(5, "scan");
        let mut bytes = framed(&frames);
        bytes.extend_from_slice(&[9, 0, 0, 0, 1]);
        fs::write(&path, &bytes).unwrap();
        let tail = scan(&path, 0).unwrap();
        assert_eq!(tail.frames.len(), 5);
        assert!(tail.torn);
        assert_eq!(tail.end, bytes.len() as u64 - 5);
        for (meta, frame) in tail.frames.iter().zip(&frames) {
            assert_eq!(meta.length as usize, frame.len());
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn sealing_twice_keeps_offsets_and_frames_continuous() {
        let dir = dir("seal-twice");
        let path = dir.join("evts.000000");
        let frames = events(300, "twice");
        let mut log = SegLog::open(&path).unwrap();
        append_all(&mut log, &frames[..120]);
        log.seal(log.len(), &blocklog::EVENTS).unwrap();
        append_all(&mut log, &frames[120..250]);
        log.seal(log.len(), &blocklog::EVENTS).unwrap();
        append_all(&mut log, &frames[250..]);
        let segment = Segment::open(&path).unwrap();
        assert_eq!(segment.recovery(), Recovery::Blocks);
        assert_eq!(segment.frames().unwrap(), 300);
        let restored: Vec<Vec<u8>> = segment
            .read_all()
            .unwrap()
            .into_iter()
            .map(|(_, f)| f)
            .collect();
        assert_eq!(restored, frames);
        assert_eq!(log.frames(), 300);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn block_storage_holds_events_and_history_within_a_fifteenth() {
        
        let root = std::env::temp_dir().join(format!("synax-data-{}", uuid::Uuid::new_v4()));
        let events_path = root.join("sessions/ab/ses/000000/evts.000000");
        let history_path = root.join("sessions/ab/ses/history/history-v2.000000");
        fs::create_dir_all(events_path.parent().unwrap()).unwrap();
        fs::create_dir_all(history_path.parent().unwrap()).unwrap();

        
        let event_frames = events(2000, "bounded replay");
        let mut events_log = SegLog::open(&events_path).unwrap();
        append_all(&mut events_log, &event_frames);
        events_log.sync().unwrap();
        let events_raw = events_log.len();
        assert!(events_log.seal(events_raw, &blocklog::EVENTS).unwrap());
        let events_stored = fs::metadata(layout::block_path(&events_path))
            .unwrap()
            .len()
            + fs::metadata(&events_path).unwrap().len()
            + fs::metadata(layout::block_index_path(&events_path))
                .unwrap()
                .len();
        assert!(
            events_stored * 100 <= events_raw * 15,
            "events stored {events_stored} of {events_raw}"
        );

        
        let objects: Vec<Vec<u8>> = (0..20)
            .map(|index| {
                let parts: Vec<serde_json::Value> = (0..40)
                    .map(|part| {
                        serde_json::json!({
                            "id": format!("part_{index}_{part}"),
                            "sessionId": "ses_0123456789",
                            "stepId": format!("step_{index}"),
                            "kind": "text",
                            "sequence": part,
                            "content": "The runtime appended this evidence after the tool call returned."
                        })
                    })
                    .collect();
                serde_json::to_vec(&serde_json::json!({
                    "kind": "runtime.part",
                    "value": {
                        "id": format!("object_{index}"),
                        "sessionId": "ses_0123456789",
                        "stepId": format!("step_{index}"),
                        "parts": parts,
                        "createdAt": "2026-11-02T10:00:00.000Z"
                    }
                }))
                .unwrap()
            })
            .collect();
        let mut history_log = SegLog::open(&history_path).unwrap();
        append_all(&mut history_log, &objects);
        history_log.sync().unwrap();
        let history_raw = history_log.len();
        assert!(history_log.seal(history_raw, &blocklog::HISTORY).unwrap());
        let history_stored = fs::metadata(layout::block_path(&history_path))
            .unwrap()
            .len()
            + fs::metadata(&history_path).unwrap().len();
        assert!(
            history_stored * 100 <= history_raw * 15,
            "history stored {history_stored} of {history_raw}"
        );

        
        assert_eq!(read_all(&events_path).unwrap().len(), 2000);
        assert_eq!(read_all(&history_path).unwrap().len(), 20);
        fs::remove_dir_all(root).unwrap();
    }
}
