




















use crate::storage::jsonl::portable_io::{PositionedFileExt, sync_directory};
use std::fs::File;
use std::io::{self, Read, Write};
use std::path::Path;


pub const MAGIC: [u8; 4] = *b"ZBLK";
pub const VERSION: u16 = 1;

pub const HEADER_BYTES: usize = 32;

pub const FLAG_ZSTD: u16 = 1 << 0;

pub const WINDOW_LOG: u32 = 23;

pub const MAX_BLOCK_BYTES: usize = 8 * 1024 * 1024;






pub const MAX_CACHE_BLOCK_BYTES: usize = 256 * 1024 * 1024;


pub const INDEX_MAGIC: [u8; 4] = *b"ZIDX";
pub const INDEX_VERSION: u16 = 1;
pub const INDEX_HEADER_BYTES: usize = 32;

pub const ENTRY_BYTES: usize = 32;
const MAX_INDEX_ENTRIES: u64 = 4 * 1024 * 1024;


#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Policy {
    pub name: &'static str,
    pub block_bytes: usize,
    pub level: i32,
}


pub const EVENTS: Policy = Policy {
    name: "events",
    block_bytes: 64 * 1024,
    level: 3,
};


pub const HISTORY: Policy = Policy {
    name: "history",
    block_bytes: 1024 * 1024,
    level: 3,
};


pub const DERIVED: Policy = Policy {
    name: "derived",
    block_bytes: 1024 * 1024,
    level: 1,
};








pub fn crc32(bytes: &[u8]) -> u32 {
    crc32fast::hash(bytes)
}




#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Fault {
    
    IndexMissing,
    
    IndexChecksum,
    
    IndexShape(&'static str),
    
    BlockHeader { block: usize, reason: &'static str },
    
    BlockChecksum { block: usize },
    
    BlockDecode { block: usize },
    
    Truncated { block: usize },
    
    Uncovered { requested: u64, covered: u64 },
}

impl std::fmt::Display for Fault {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::IndexMissing => write!(formatter, "block index is missing"),
            Self::IndexChecksum => write!(formatter, "block index checksum mismatch"),
            Self::IndexShape(reason) => write!(formatter, "block index is malformed: {reason}"),
            Self::BlockHeader { block, reason } => {
                write!(formatter, "block {block} header: {reason}")
            }
            Self::BlockChecksum { block } => write!(formatter, "block {block} crc mismatch"),
            Self::BlockDecode { block } => write!(formatter, "block {block} does not decode"),
            Self::Truncated { block } => write!(formatter, "block {block} is truncated"),
            Self::Uncovered { requested, covered } => write!(
                formatter,
                "logical offset {requested} exceeds the {covered}-byte block prefix"
            ),
        }
    }
}

pub type FaultResult<T> = Result<T, Fault>;




#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Header {
    
    pub logical_offset: u64,
    
    pub raw_len: u32,
    
    pub compressed_len: u32,
    
    pub crc32: u32,
    
    pub level: i8,
}

impl Header {
    pub fn encode(&self) -> [u8; HEADER_BYTES] {
        let mut out = [0u8; HEADER_BYTES];
        out[..4].copy_from_slice(&MAGIC);
        out[4..6].copy_from_slice(&VERSION.to_le_bytes());
        out[6..8].copy_from_slice(&FLAG_ZSTD.to_le_bytes());
        out[8..16].copy_from_slice(&self.logical_offset.to_le_bytes());
        out[16..20].copy_from_slice(&self.raw_len.to_le_bytes());
        out[20..24].copy_from_slice(&self.compressed_len.to_le_bytes());
        out[24..28].copy_from_slice(&self.crc32.to_le_bytes());
        out[28] = self.level as u8;
        out
    }

    pub fn decode(bytes: &[u8], block: usize) -> FaultResult<Self> {
        Self::decode_within(bytes, block, MAX_BLOCK_BYTES)
    }

    
    pub fn decode_within(bytes: &[u8], block: usize, limit: usize) -> FaultResult<Self> {
        if bytes.len() < HEADER_BYTES {
            return Err(Fault::Truncated { block });
        }
        if bytes[..4] != MAGIC {
            return Err(Fault::BlockHeader {
                block,
                reason: "bad magic",
            });
        }
        if u16::from_le_bytes([bytes[4], bytes[5]]) != VERSION {
            return Err(Fault::BlockHeader {
                block,
                reason: "unsupported version",
            });
        }
        let flags = u16::from_le_bytes([bytes[6], bytes[7]]);
        if flags != FLAG_ZSTD {
            return Err(Fault::BlockHeader {
                block,
                reason: "unsupported flags",
            });
        }
        let raw_len = u32::from_le_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
        let compressed_len = u32::from_le_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
        if raw_len as usize > limit || compressed_len as usize > limit {
            return Err(Fault::BlockHeader {
                block,
                reason: "block length out of range",
            });
        }
        Ok(Self {
            logical_offset: u64::from_le_bytes(bytes[8..16].try_into().expect("eight bytes")),
            raw_len,
            compressed_len,
            crc32: u32::from_le_bytes([bytes[24], bytes[25], bytes[26], bytes[27]]),
            level: bytes[28] as i8,
        })
    }
}


#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Entry {
    pub logical_offset: u64,
    
    pub block_offset: u64,
    pub raw_len: u32,
    pub compressed_len: u32,
    pub crc32: u32,
    pub level: i8,
}

impl Entry {
    fn encode(&self, out: &mut Vec<u8>) {
        out.extend_from_slice(&self.logical_offset.to_le_bytes());
        out.extend_from_slice(&self.block_offset.to_le_bytes());
        out.extend_from_slice(&self.raw_len.to_le_bytes());
        out.extend_from_slice(&self.compressed_len.to_le_bytes());
        out.extend_from_slice(&self.crc32.to_le_bytes());
        out.push(self.level as u8);
        out.extend_from_slice(&[0u8; 3]);
    }

    fn decode(bytes: &[u8]) -> Self {
        Self {
            logical_offset: u64::from_le_bytes(bytes[0..8].try_into().expect("eight bytes")),
            block_offset: u64::from_le_bytes(bytes[8..16].try_into().expect("eight bytes")),
            raw_len: u32::from_le_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]),
            compressed_len: u32::from_le_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]),
            crc32: u32::from_le_bytes([bytes[24], bytes[25], bytes[26], bytes[27]]),
            level: bytes[28] as i8,
        }
    }

    pub fn header(&self) -> Header {
        Header {
            logical_offset: self.logical_offset,
            raw_len: self.raw_len,
            compressed_len: self.compressed_len,
            crc32: self.crc32,
            level: self.level,
        }
    }

    
    pub fn end(&self) -> u64 {
        self.logical_offset + u64::from(self.raw_len)
    }
}


#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Index {
    
    pub covered: u64,
    
    
    pub tail_start: u64,
    pub entries: Vec<Entry>,
}

impl Index {
    pub fn encode(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(INDEX_HEADER_BYTES + self.entries.len() * ENTRY_BYTES);
        out.extend_from_slice(&INDEX_MAGIC);
        out.extend_from_slice(&INDEX_VERSION.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&(self.entries.len() as u32).to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&self.covered.to_le_bytes());
        out.extend_from_slice(&self.tail_start.to_le_bytes());
        for entry in &self.entries {
            entry.encode(&mut out);
        }
        let crc = crc32(&out);
        out[12..16].copy_from_slice(&crc.to_le_bytes());
        out
    }

    pub fn decode(bytes: &[u8]) -> FaultResult<Self> {
        if bytes.len() < INDEX_HEADER_BYTES {
            return Err(Fault::IndexShape("short header"));
        }
        if bytes[..4] != INDEX_MAGIC {
            return Err(Fault::IndexShape("bad magic"));
        }
        if u16::from_le_bytes([bytes[4], bytes[5]]) != INDEX_VERSION {
            return Err(Fault::IndexShape("unsupported version"));
        }
        let count = u32::from_le_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]) as u64;
        if count > MAX_INDEX_ENTRIES {
            return Err(Fault::IndexShape("too many entries"));
        }
        let expected = INDEX_HEADER_BYTES + count as usize * ENTRY_BYTES;
        if bytes.len() != expected {
            return Err(Fault::IndexShape("entry count disagrees with size"));
        }
        let stored = u32::from_le_bytes([bytes[12], bytes[13], bytes[14], bytes[15]]);
        let mut checked = bytes.to_vec();
        checked[12..16].copy_from_slice(&0u32.to_le_bytes());
        if crc32(&checked) != stored {
            return Err(Fault::IndexChecksum);
        }
        let mut entries = Vec::with_capacity(count as usize);
        for chunk in bytes[INDEX_HEADER_BYTES..].chunks_exact(ENTRY_BYTES) {
            entries.push(Entry::decode(chunk));
        }
        Ok(Self {
            covered: u64::from_le_bytes(bytes[16..24].try_into().expect("eight bytes")),
            tail_start: u64::from_le_bytes(bytes[24..32].try_into().expect("eight bytes")),
            entries,
        })
    }

    
    pub fn block_for(&self, logical: u64) -> Option<usize> {
        if logical >= self.covered {
            return None;
        }
        
        
        self.entries
            .partition_point(|entry| entry.logical_offset <= logical)
            .checked_sub(1)
    }
}




pub fn compress(raw: &[u8], level: i32) -> io::Result<Vec<u8>> {
    let mut encoder = zstd::stream::write::Encoder::new(Vec::new(), level)?;
    encoder.window_log(WINDOW_LOG)?;
    encoder.set_pledged_src_size(Some(raw.len() as u64))?;
    encoder.write_all(raw)?;
    encoder.finish()
}


pub fn decompress(payload: &[u8], raw_len: usize) -> io::Result<Vec<u8>> {
    let mut decoder = zstd::stream::read::Decoder::with_buffer(payload)?;
    decoder.window_log_max(WINDOW_LOG)?;
    let mut out = Vec::with_capacity(raw_len);
    decoder
        .by_ref()
        .take(raw_len as u64 + 1)
        .read_to_end(&mut out)?;
    if out.len() != raw_len {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "block decoded to the wrong length",
        ));
    }
    Ok(out)
}





pub struct Builder {
    policy: Policy,
    blocks: Vec<u8>,
    entries: Vec<Entry>,
    covered: u64,
    
    base: u64,
    pending: Vec<u8>,
}

impl Builder {
    
    pub fn new(policy: &Policy) -> Self {
        Self::resume(policy, 0, 0)
    }

    
    
    pub fn resume(policy: &Policy, covered: u64, base: u64) -> Self {
        Self {
            policy: *policy,
            blocks: Vec::new(),
            entries: Vec::new(),
            covered,
            base,
            pending: Vec::new(),
        }
    }

    
    pub fn push_frame(&mut self, frame: &[u8]) -> FaultResult<()> {
        self.pending.extend_from_slice(frame);
        self.seal_full_blocks();
        Ok(())
    }

    
    pub fn push_payload(&mut self, payload: &[u8]) -> FaultResult<()> {
        let length = u32::try_from(payload.len())
            .map_err(|_| Fault::IndexShape("frame exceeds the block limit"))?;
        self.pending.extend_from_slice(&length.to_le_bytes());
        self.pending.extend_from_slice(payload);
        self.seal_full_blocks();
        Ok(())
    }

    
    
    
    
    
    fn seal_full_blocks(&mut self) {
        while self.pending.len() >= self.policy.block_bytes {
            let rest = self.pending.split_off(self.policy.block_bytes);
            let raw = std::mem::replace(&mut self.pending, rest);
            self.seal(raw);
        }
    }

    fn flush(&mut self) {
        if self.pending.is_empty() {
            return;
        }
        let raw = std::mem::take(&mut self.pending);
        self.seal(raw);
    }

    fn seal(&mut self, raw: Vec<u8>) {
        let payload = compress(&raw, self.policy.level).expect("zstd compresses in memory");
        let entry = Entry {
            logical_offset: self.covered,
            block_offset: self.base + self.blocks.len() as u64,
            raw_len: raw.len() as u32,
            compressed_len: payload.len() as u32,
            crc32: crc32(&raw),
            level: self.policy.level as i8,
        };
        self.blocks.extend_from_slice(&entry.header().encode());
        self.blocks.extend_from_slice(&payload);
        self.entries.push(entry);
        self.covered += u64::from(entry.raw_len);
    }

    
    pub fn pending_len(&self) -> usize {
        self.pending.len()
    }

    
    pub fn covered(&self) -> u64 {
        self.covered
    }

    
    pub fn completed_bytes(&self) -> &[u8] {
        &self.blocks
    }

    
    pub fn completed_entries(&self) -> &[Entry] {
        &self.entries
    }

    
    
    
    
    
    pub fn flush_pending(&mut self) {
        self.flush();
    }

    
    
    pub fn finish(mut self) -> Blocks {
        self.flush();
        Blocks {
            bytes: self.blocks,
            entries: self.entries,
            covered: self.covered,
        }
    }
}


pub struct Blocks {
    pub bytes: Vec<u8>,
    pub entries: Vec<Entry>,
    pub covered: u64,
}


pub struct Encoded {
    pub bytes: Vec<u8>,
    pub index: Index,
    pub frames: u64,
}


pub fn encode(frames: &[Vec<u8>], policy: &Policy) -> Encoded {
    let mut builder = Builder::new(policy);
    for frame in frames {
        builder
            .push_payload(frame)
            .expect("frame within the block limit");
    }
    let blocks = builder.finish();
    Encoded {
        index: Index {
            covered: blocks.covered,
            tail_start: blocks.covered,
            entries: blocks.entries,
        },
        bytes: blocks.bytes,
        frames: frames.len() as u64,
    }
}






enum Backing {
    Memory(Vec<u8>),
    File { file: File, len: u64 },
}

impl Backing {
    fn len(&self) -> u64 {
        match self {
            Self::Memory(bytes) => bytes.len() as u64,
            Self::File { len, .. } => *len,
        }
    }

    fn read(&self, start: u64, end: u64, block: usize) -> FaultResult<Vec<u8>> {
        if end < start || end > self.len() {
            return Err(Fault::Truncated { block });
        }
        match self {
            Self::Memory(bytes) => Ok(bytes[start as usize..end as usize].to_vec()),
            Self::File { file, .. } => {
                let mut out = vec![0u8; (end - start) as usize];
                file.read_exact_at(&mut out, start)
                    .map_err(|_| Fault::Truncated { block })?;
                Ok(out)
            }
        }
    }
}


pub struct Reader {
    blocks: Backing,
    index: Index,
    
    limit: usize,
}

impl Reader {
    
    
    pub fn open(blocks: Vec<u8>, index: Index) -> FaultResult<Self> {
        Self::from_backing(Backing::Memory(blocks), index, MAX_BLOCK_BYTES)
    }

    
    
    
    
    pub fn open_file(file: File, len: u64, index: Index) -> FaultResult<Self> {
        Self::from_backing(Backing::File { file, len }, index, MAX_BLOCK_BYTES)
    }

    fn from_backing(blocks: Backing, index: Index, limit: usize) -> FaultResult<Self> {
        let reader = Self {
            blocks,
            index,
            limit,
        };
        reader.check_structure()?;
        Ok(reader)
    }

    
    pub fn open_verified(blocks: Vec<u8>, index: Index) -> FaultResult<Self> {
        let reader = Self::open(blocks, index)?;
        reader.verify_all()?;
        Ok(reader)
    }

    
    pub fn open_verified_cache(blocks: Vec<u8>, index: Index) -> FaultResult<Self> {
        let reader = Self::from_backing(Backing::Memory(blocks), index, MAX_CACHE_BLOCK_BYTES)?;
        reader.verify_all()?;
        Ok(reader)
    }

    
    pub fn verify_all(&self) -> FaultResult<()> {
        for number in 0..self.index.entries.len() {
            self.block(number)?;
        }
        Ok(())
    }

    pub fn index(&self) -> &Index {
        &self.index
    }

    pub fn covered(&self) -> u64 {
        self.index.covered
    }

    pub fn tail_start(&self) -> u64 {
        self.index.tail_start
    }

    fn check_structure(&self) -> FaultResult<()> {
        let total = self.blocks.len();
        let mut expected = 0u64;
        let mut cursor = 0u64;
        for (number, entry) in self.index.entries.iter().enumerate() {
            if entry.logical_offset != expected {
                return Err(Fault::BlockHeader {
                    block: number,
                    reason: "logical offset is not contiguous",
                });
            }
            if entry.block_offset != cursor {
                return Err(Fault::BlockHeader {
                    block: number,
                    reason: "block offset is not contiguous",
                });
            }
            let end = entry
                .block_offset
                .saturating_add(HEADER_BYTES as u64)
                .saturating_add(u64::from(entry.compressed_len));
            if end > total {
                return Err(Fault::Truncated { block: number });
            }
            
            
            let header_bytes = self.blocks.read(
                entry.block_offset,
                entry.block_offset + HEADER_BYTES as u64,
                number,
            )?;
            let header = Header::decode_within(&header_bytes, number, self.limit)?;
            if header != entry.header() {
                return Err(Fault::BlockHeader {
                    block: number,
                    reason: "header disagrees with the index",
                });
            }
            expected = entry.end();
            cursor = end;
        }
        if self.index.covered != expected {
            return Err(Fault::IndexShape("coverage disagrees with entries"));
        }
        if self.index.tail_start > self.index.covered {
            return Err(Fault::IndexShape("plain tail starts past the prefix"));
        }
        Ok(())
    }

    
    pub fn block(&self, number: usize) -> FaultResult<Vec<u8>> {
        let entry = self
            .index
            .entries
            .get(number)
            .ok_or(Fault::IndexShape("block number out of range"))?;
        let start = entry.block_offset as usize;
        let end = start + HEADER_BYTES + entry.compressed_len as usize;
        if end as u64 > self.blocks.len() {
            return Err(Fault::Truncated { block: number });
        }
        let bytes = self.blocks.read(start as u64, end as u64, number)?;
        let header = Header::decode_within(&bytes, number, self.limit)?;
        let raw = decompress(&bytes[HEADER_BYTES..], header.raw_len as usize)
            .map_err(|_| Fault::BlockDecode { block: number })?;
        if crc32(&raw) != header.crc32 {
            return Err(Fault::BlockChecksum { block: number });
        }
        Ok(raw)
    }

    
    pub fn range(&self, from: u64, to: u64) -> FaultResult<Vec<u8>> {
        if to > self.index.covered {
            return Err(Fault::Uncovered {
                requested: to,
                covered: self.index.covered,
            });
        }
        if from >= to {
            return Ok(Vec::new());
        }
        let mut out = Vec::with_capacity((to - from) as usize);
        let mut cursor = from;
        let mut number = self.index.block_for(from).unwrap_or(0);
        while cursor < to {
            let entry = self.index.entries.get(number).ok_or(Fault::Uncovered {
                requested: cursor,
                covered: self.index.covered,
            })?;
            let raw = self.block(number)?;
            let slice = slice_block(&raw, entry, cursor, to)?;
            out.extend_from_slice(slice);
            cursor += slice.len() as u64;
            number += 1;
        }
        Ok(out)
    }
}








pub fn slice_block<'a>(
    raw: &'a [u8],
    entry: &Entry,
    cursor: u64,
    to: u64,
) -> FaultResult<&'a [u8]> {
    let inside = cursor
        .checked_sub(entry.logical_offset)
        .ok_or(Fault::IndexShape("entry starts past the requested offset"))?;
    let end = entry
        .logical_offset
        .checked_add(u64::from(entry.raw_len))
        .ok_or(Fault::IndexShape("entry extent overflows"))?;
    let take = to
        .min(end)
        .checked_sub(cursor)
        .filter(|take| *take > 0)
        .ok_or(Fault::IndexShape("entry ends before the requested offset"))?;
    let start = usize::try_from(inside).map_err(|_| Fault::IndexShape("entry offset overflows"))?;
    let stop = usize::try_from(take)
        .ok()
        .and_then(|take| start.checked_add(take))
        .ok_or(Fault::IndexShape("entry extent overflows"))?;
    raw.get(start..stop)
        .ok_or(Fault::IndexShape("entry disagrees with its block length"))
}






pub fn verify(blocks: &[u8], entries: &[Entry], base: u64) -> FaultResult<()> {
    for (number, entry) in entries.iter().enumerate() {
        let start = entry
            .block_offset
            .checked_sub(base)
            .ok_or(Fault::BlockHeader {
                block: number,
                reason: "block precedes the verified extent",
            })? as usize;
        let end = start + HEADER_BYTES + entry.compressed_len as usize;
        if end > blocks.len() {
            return Err(Fault::Truncated { block: number });
        }
        let header = Header::decode(&blocks[start..end], number)?;
        if header != entry.header() {
            return Err(Fault::BlockHeader {
                block: number,
                reason: "header disagrees with the index",
            });
        }
        let raw = decompress(&blocks[start + HEADER_BYTES..end], header.raw_len as usize)
            .map_err(|_| Fault::BlockDecode { block: number })?;
        if crc32(&raw) != header.crc32 {
            return Err(Fault::BlockChecksum { block: number });
        }
    }
    Ok(())
}



pub fn publish(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let temporary = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| -> io::Result<()> {
        {
            let mut file = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&temporary)?;
            file.write_all(bytes)?;
            file.sync_all()?;
        }
        std::fs::rename(&temporary, path)?;
        if let Some(parent) = path.parent() {
            sync_directory(parent)?;
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&temporary);
    }
    result
}









pub mod cache {
    use super::{Index, Policy, Reader, encode, publish};
    use sha2::{Digest, Sha256};
    use std::path::Path;

    
    pub const VERSION: u8 = 3;
    
    
    
    
    
    
    
    
    pub const VERSION_POINTERS: u8 = 4;
    
    pub const HEADER_BYTES: usize = 73;
    const DIGEST: std::ops::Range<usize> = 1..65;
    const LENGTH: std::ops::Range<usize> = 65..73;
    const INDEX_LENGTH_BYTES: usize = 4;

    
    pub fn encode_file(raw: &[u8], policy: &Policy) -> Vec<u8> {
        encode_file_versioned(raw, policy, VERSION)
    }

    
    pub fn encode_file_versioned(raw: &[u8], policy: &Policy, version: u8) -> Vec<u8> {
        let encoded = encode(&[raw.to_vec()], policy);
        let index = encoded.index.encode();
        let mut out = Vec::with_capacity(
            HEADER_BYTES + INDEX_LENGTH_BYTES + index.len() + encoded.bytes.len(),
        );
        out.push(version);
        out.extend_from_slice(&[0u8; 64]);
        
        
        out.extend_from_slice(&encoded.index.covered.to_le_bytes());
        out.extend_from_slice(&(index.len() as u32).to_le_bytes());
        out.extend_from_slice(&index);
        out.extend_from_slice(&encoded.bytes);
        let checksum = sha256_hex(&out[HEADER_BYTES..]);
        out[DIGEST].copy_from_slice(checksum.as_bytes());
        out
    }

    
    pub fn decode(bytes: &[u8]) -> Option<Vec<u8>> {
        decode_versioned(bytes, VERSION)
    }

    
    pub fn decode_versioned(bytes: &[u8], version: u8) -> Option<Vec<u8>> {
        if bytes.len() < HEADER_BYTES + INDEX_LENGTH_BYTES {
            return None;
        }
        if bytes[0] != version {
            return None;
        }
        let stored = std::str::from_utf8(&bytes[DIGEST]).ok()?;
        if sha256_hex(&bytes[HEADER_BYTES..]) != stored {
            return None;
        }
        let framed_len = u64::from_le_bytes(bytes[LENGTH].try_into().ok()?);
        let index_len = u32::from_le_bytes(
            bytes[HEADER_BYTES..HEADER_BYTES + INDEX_LENGTH_BYTES]
                .try_into()
                .ok()?,
        ) as usize;
        let start = HEADER_BYTES + INDEX_LENGTH_BYTES;
        if start + index_len > bytes.len() {
            return None;
        }
        let index = Index::decode(&bytes[start..start + index_len]).ok()?;
        let reader =
            Reader::open_verified_cache(bytes[start + index_len..].to_vec(), index).ok()?;
        if reader.covered() != framed_len {
            return None;
        }
        let framed = reader.range(0, framed_len).ok()?;
        
        let payload = u32::from_le_bytes(framed.get(..4)?.try_into().ok()?) as usize;
        if payload + 4 != framed.len() {
            return None;
        }
        Some(framed[4..].to_vec())
    }

    
    pub fn write(path: &Path, raw: &[u8], policy: &Policy) -> std::io::Result<()> {
        publish(path, &encode_file(raw, policy))
    }

    
    pub fn read(path: &Path) -> Option<Vec<u8>> {
        decode(&std::fs::read(path).ok()?)
    }

    
    pub fn read_versioned(path: &Path, version: u8) -> Option<Vec<u8>> {
        decode_versioned(&std::fs::read(path).ok()?, version)
    }

    fn sha256_hex(bytes: &[u8]) -> String {
        let mut digest = Sha256::new();
        digest.update(bytes);
        let mut out = String::with_capacity(64);
        for byte in digest.finalize() {
            out.push(char::from_digit((byte >> 4) as u32, 16).expect("nibble"));
            out.push(char::from_digit((byte & 0xf) as u32, 16).expect("nibble"));
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frames(count: usize) -> Vec<Vec<u8>> {
        (0..count)
            .map(|index| {
                serde_json::to_vec(&serde_json::json!({
                    "sequence": index,
                    "kind": "runtime.message",
                    "text": format!("record {index} with repeated evidence payload")
                }))
                .unwrap()
            })
            .collect()
    }

    fn framed(frames: &[Vec<u8>]) -> Vec<u8> {
        let mut out = Vec::new();
        for frame in frames {
            out.extend_from_slice(&(frame.len() as u32).to_le_bytes());
            out.extend_from_slice(frame);
        }
        out
    }

    #[test]
    fn crc32_matches_the_ieee_vector() {
        assert_eq!(crc32(b"123456789"), 0xCBF4_3926);
        assert_eq!(crc32(b""), 0);
    }

    #[test]
    fn block_sizes_follow_the_declared_policies() {
        assert_eq!(EVENTS.block_bytes, 64 * 1024);
        assert_eq!(HISTORY.block_bytes, 1024 * 1024);
        assert_eq!(DERIVED.block_bytes, 1024 * 1024);
    }

    #[test]
    fn frames_round_trip_through_blocks_of_every_policy() {
        let frames = frames(64);
        for policy in [EVENTS, HISTORY, DERIVED] {
            let encoded = encode(&frames, &policy);
            let index = Index::decode(&encoded.index.encode()).unwrap();
            assert_eq!(index, encoded.index);
            let reader = Reader::open_verified(encoded.bytes.clone(), index).unwrap();
            assert_eq!(reader.covered(), framed(&frames).len() as u64);
            assert_eq!(reader.range(0, reader.covered()).unwrap(), framed(&frames));
            
            let one = reader.range(10, 40).unwrap();
            assert_eq!(one, framed(&frames)[10..40]);
            
            if policy.block_bytes == EVENTS.block_bytes {
                let tiny = Policy {
                    name: "tiny",
                    block_bytes: 512,
                    level: 1,
                };
                let split = encode(&frames, &tiny);
                assert!(
                    split.index.entries.len() > 1,
                    "tiny blocks split the stream"
                );
            }
        }
    }

    #[test]
    fn a_corrupt_payload_is_reported_as_a_block_checksum_fault() {
        let frames = frames(64);
        
        let policy = Policy {
            name: "tiny",
            block_bytes: 512,
            level: 1,
        };
        let encoded = encode(&frames, &policy);
        let reader = Reader::open_verified(encoded.bytes.clone(), encoded.index.clone()).unwrap();
        let damaged_block = 1usize;
        let payload_start =
            encoded.index.entries[damaged_block].block_offset as usize + HEADER_BYTES;
        let mut damaged = encoded.bytes.clone();
        damaged[payload_start] ^= 0xff;
        let broken = Reader::open(damaged.clone(), encoded.index.clone()).unwrap();
        
        
        assert!(broken.block(damaged_block).is_err());
        assert!(Reader::open_verified(damaged, encoded.index).is_err());
        
        assert!(reader.block(0).is_ok());
        assert!(reader.block(damaged_block).is_ok());
    }

    #[test]
    fn headers_and_indexes_reject_damage_and_wrong_versions() {
        let header = Header {
            logical_offset: 4096,
            raw_len: 100,
            compressed_len: 40,
            crc32: 7,
            level: 3,
        };
        let encoded = header.encode();
        assert_eq!(Header::decode(&encoded, 0).unwrap(), header);
        let mut wrong = encoded;
        wrong[0] = b'X';
        assert!(matches!(
            Header::decode(&wrong, 0),
            Err(Fault::BlockHeader { .. })
        ));
        let mut version = encoded;
        version[4] = 9;
        assert!(matches!(
            Header::decode(&version, 0),
            Err(Fault::BlockHeader { .. })
        ));

        let index = Index {
            covered: 512,
            tail_start: 512,
            entries: vec![Entry {
                logical_offset: 0,
                block_offset: 0,
                raw_len: 512,
                compressed_len: 100,
                crc32: 3,
                level: 3,
            }],
        };
        let bytes = index.encode();
        assert_eq!(Index::decode(&bytes).unwrap(), index);
        for offset in [0usize, 12, 20, bytes.len() - 1] {
            let mut damaged = bytes.clone();
            damaged[offset] ^= 0x01;
            assert!(Index::decode(&damaged).is_err(), "byte {offset}");
        }
        assert!(Index::decode(&bytes[..bytes.len() - 1]).is_err());
    }

    #[test]
    fn coverage_and_truncation_are_rejected() {
        let frames = frames(64);
        let encoded = encode(&frames, &EVENTS);
        assert!(Reader::open(encoded.bytes[..8].to_vec(), encoded.index.clone()).is_err());
        let mut index = encoded.index.clone();
        index.covered += 1;
        assert!(Reader::open(encoded.bytes.clone(), index).is_err());
        let reader = Reader::open(encoded.bytes.clone(), encoded.index.clone()).unwrap();
        assert!(matches!(
            reader.range(0, reader.covered() + 1),
            Err(Fault::Uncovered { .. })
        ));
    }

    #[test]
    fn a_damaged_index_entry_is_a_fault_not_a_panic() {
        let encoded = encode(&frames(64), &EVENTS);
        let entry = encoded.index.entries[0];
        let raw = vec![0u8; entry.raw_len as usize];
        
        
        let mut later = entry;
        later.logical_offset = 10;
        assert!(matches!(
            slice_block(&raw, &later, 0, 5),
            Err(Fault::IndexShape(_))
        ));
        assert!(matches!(
            slice_block(&raw, &entry, entry.end() + 1, entry.end() + 9),
            Err(Fault::IndexShape(_))
        ));
        let mut longer = entry;
        longer.raw_len += 16;
        assert!(matches!(
            slice_block(&raw, &longer, entry.end(), longer.end()),
            Err(Fault::IndexShape(_))
        ));
        let mut overflow = entry;
        overflow.logical_offset = u64::MAX;
        assert!(slice_block(&raw, &overflow, u64::MAX, u64::MAX).is_err());
        assert_eq!(slice_block(&raw, &entry, 0, 4).unwrap().len(), 4);

        
        let mut index = encoded.index.clone();
        index.tail_start = index.covered + 100;
        assert!(matches!(
            Reader::open(encoded.bytes.clone(), index),
            Err(Fault::IndexShape(_))
        ));
    }

    #[test]
    fn appending_blocks_continues_absolute_offsets() {
        let frames = frames(40);
        let first = encode(&frames[..20], &EVENTS);
        let mut resumed = Builder::resume(&EVENTS, first.index.covered, first.bytes.len() as u64);
        for frame in &frames[20..] {
            resumed.push_payload(frame).unwrap();
        }
        let more = resumed.finish();
        let mut blocks = first.bytes.clone();
        blocks.extend_from_slice(&more.bytes);
        let mut entries = first.index.entries.clone();
        entries.extend(more.entries);
        let index = Index {
            covered: more.covered,
            tail_start: more.covered,
            entries,
        };
        let reader = Reader::open_verified(blocks, index).unwrap();
        assert_eq!(reader.range(0, reader.covered()).unwrap(), framed(&frames));
    }

    #[test]
    fn cache_files_round_trip_and_one_damaged_byte_makes_them_stale() {
        let directory = std::env::temp_dir().join(format!("synax-cache-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&directory).unwrap();
        let path = directory.join("history-index.bin");
        let raw = serde_json::to_vec(&serde_json::json!({
            "items": (0..2000).map(|n| format!("value-{n}-{}", "x".repeat(64))).collect::<Vec<_>>()
        }))
        .unwrap();
        cache::write(&path, &raw, &DERIVED).unwrap();
        assert_eq!(cache::read(&path).as_deref(), Some(raw.as_slice()));
        let bytes = std::fs::read(&path).unwrap();
        assert_eq!(bytes[0], cache::VERSION);
        assert!(bytes.len() < raw.len() / 8);

        for offset in [0usize, 2, HEADER_BYTES + 8, bytes.len() - 1] {
            let mut damaged = bytes.clone();
            damaged[offset] ^= 0x01;
            std::fs::write(&path, &damaged).unwrap();
            assert!(cache::read(&path).is_none(), "byte {offset} is detected");
        }
        std::fs::write(&path, &bytes[..bytes.len() - 1]).unwrap();
        assert!(cache::read(&path).is_none());
        std::fs::write(&path, b"").unwrap();
        assert!(cache::read(&path).is_none());
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn blocks_stay_within_the_policy_for_a_frame_larger_than_one_block() {
        let payload = serde_json::to_vec(&serde_json::json!({
            "items": (0..60_000)
                .map(|n| format!("entry-{n}-{}", "y".repeat(64)))
                .collect::<Vec<_>>()
        }))
        .unwrap();
        assert!(payload.len() > 2 * DERIVED.block_bytes);
        let encoded = encode(&[payload.clone()], &DERIVED);
        assert!(
            encoded.index.entries.len() >= 3,
            "one frame spans several blocks"
        );
        assert!(
            encoded
                .index
                .entries
                .iter()
                .all(|entry| entry.raw_len as usize <= DERIVED.block_bytes),
            "no block outgrows the policy"
        );
        let reader = Reader::open_verified(encoded.bytes, encoded.index).unwrap();
        assert_eq!(
            reader.range(0, reader.covered()).unwrap()[4..],
            payload[..],
            "the length prefix and payload stay contiguous"
        );
    }

    #[test]
    fn caches_sealed_before_bounded_blocks_stay_readable() {
        
        
        
        let wide = Policy {
            name: "wide",
            block_bytes: 32 * 1024 * 1024,
            level: 1,
        };
        let raw = "x".repeat(MAX_BLOCK_BYTES + 4096);
        let bytes = cache::encode_file(raw.as_bytes(), &wide);
        assert_eq!(
            cache::decode(&bytes).as_deref(),
            Some(raw.as_bytes()),
            "a legacy single-block cache still decodes"
        );
    }

    #[test]
    fn publish_replaces_a_file_without_leaving_temporaries() {
        let directory =
            std::env::temp_dir().join(format!("synax-publish-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&directory).unwrap();
        let path = directory.join("blocks.idx");
        publish(&path, b"first").unwrap();
        publish(&path, b"second").unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"second");
        let entries: Vec<_> = std::fs::read_dir(&directory).unwrap().collect();
        assert_eq!(entries.len(), 1);
        std::fs::remove_dir_all(directory).unwrap();
    }
}
