




















use crate::storage::jsonl::error::{JsonlError, JsonlResult};
use crate::storage::jsonl::record::ReceiptRecord;
use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};


pub const FILE: &str = "stream-receipts.ring";
const MAGIC: &[u8; 8] = b"SYNRING\x01";
const HEADER: u64 = 16;


const SLOT: u64 = 512;

const PREFIX: u64 = 24;
const MAX_RECORD: u64 = SLOT - PREFIX;


pub struct ReceiptRing {
    path: PathBuf,
    file: Option<File>,
    capacity: u64,
    next: u64,
    
    memory: std::collections::VecDeque<ReceiptRecord>,
}

impl ReceiptRing {
    
    
    
    
    
    pub fn in_memory(capacity: usize) -> Self {
        Self {
            path: PathBuf::new(),
            file: None,
            capacity: capacity.max(1) as u64,
            next: 1,
            memory: std::collections::VecDeque::new(),
        }
    }

    
    pub fn open(path: &Path, capacity: usize) -> JsonlResult<(Self, Vec<ReceiptRecord>)> {
        let capacity = capacity.max(1) as u64;
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(JsonlError::io)?;
        }
        let file = OpenOptions::new()
            .create(true)
            .read(true)
            .write(true)
            .truncate(false)
            .open(path)
            .map_err(JsonlError::io)?;
        let len = file.metadata().map_err(JsonlError::io)?.len();
        let mut ring = Self {
            path: path.to_owned(),
            file: Some(file),
            capacity,
            next: 1,
            memory: std::collections::VecDeque::new(),
        };
        let scan = match read_header(ring.file.as_mut().expect("file ring"), len)? {
            Header::Fresh => {
                ring.reset()?;
                return Ok((ring, Vec::new()));
            }
            Header::Current => scan_slots(ring.file.as_mut().expect("file ring"), len)?,
            Header::Short => {
                tracing::warn!(
                    event = "storage.stream_receipt_ring_reset",
                    path = %ring.path.display(),
                    bytes = len,
                    reason = "torn_header",
                    "Discarding a receipt ring shorter than its header"
                );
                ring.reset()?;
                return Ok((ring, Vec::new()));
            }
            Header::Foreign => {
                
                
                
                tracing::warn!(
                    event = "storage.stream_receipt_ring_reset",
                    path = %ring.path.display(),
                    bytes = len,
                    reason = "foreign_header",
                    "Discarding a receipt ring whose header this build does not know"
                );
                ring.reset()?;
                return Ok((ring, Vec::new()));
            }
        };
        let recovered = ring.recover(scan, len)?;
        Ok((ring, recovered))
    }

    
    
    
    
    pub fn push(&mut self, record: &ReceiptRecord) -> JsonlResult<bool> {
        let payload = serde_json::to_vec(record)?;
        if payload.len() as u64 > MAX_RECORD {
            tracing::warn!(
                event = "storage.stream_receipt_too_large",
                bytes = payload.len(),
                slot = MAX_RECORD,
                "Stream receipt does not fit its ring slot; the retry is judged by cursor"
            );
            return Ok(false);
        }
        if self.file.is_none() {
            self.memory.push_back(record.clone());
            while self.memory.len() as u64 > self.capacity {
                self.memory.pop_front();
            }
            self.next = self.next.saturating_add(1);
            return Ok(true);
        }
        let ordinal = self.next;
        let slot = (ordinal - 1) % self.capacity;
        let mut buffer = vec![0u8; SLOT as usize];
        buffer[0..8].copy_from_slice(&ordinal.to_le_bytes());
        buffer[8..16].copy_from_slice(&checksum(&payload).to_le_bytes());
        buffer[16..20].copy_from_slice(&(payload.len() as u32).to_le_bytes());
        buffer[PREFIX as usize..PREFIX as usize + payload.len()].copy_from_slice(&payload);
        let file = self.file.as_mut().expect("file ring");
        file.seek(SeekFrom::Start(HEADER + slot * SLOT))
            .map_err(JsonlError::io)?;
        file.write_all(&buffer).map_err(JsonlError::io)?;
        self.next = ordinal.saturating_add(1);
        Ok(true)
    }

    
    pub fn sync(&self) -> JsonlResult<()> {
        match &self.file {
            Some(file) => file.sync_data().map_err(JsonlError::io),
            None => Ok(()),
        }
    }

    pub fn capacity(&self) -> usize {
        self.capacity as usize
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    
    
    fn recover(&mut self, scan: Scan, len: u64) -> JsonlResult<Vec<ReceiptRecord>> {
        let file = self.file.as_mut().expect("file ring");
        let max_valid = scan.max_ordinal();
        check_torn(&self.path, &scan, self.capacity)?;
        
        
        let mut keep = scan.slots;
        while keep > 0 && scan.torn_at(keep - 1) {
            keep -= 1;
        }
        let keep_len = HEADER + keep * SLOT;
        if !scan.torn.is_empty() {
            tracing::warn!(
                event = "storage.stream_receipt_ring_recovered",
                path = %self.path.display(),
                torn_frames = scan.torn.len(),
                kept_frames = scan.frames.len(),
                next_ordinal = max_valid.saturating_add(1),
                "Recovered the receipt ring after an interrupted write; torn frames were dropped"
            );
        }
        if keep_len < len {
            file.set_len(keep_len).map_err(JsonlError::io)?;
            tracing::warn!(
                event = "storage.stream_receipt_ring_truncated",
                path = %self.path.display(),
                dropped_bytes = len - keep_len,
                kept_slots = keep,
                "Cut the receipt ring back to its last complete frame"
            );
        }
        let mut frames = scan.frames;
        frames.sort_by_key(|frame| frame.ordinal);
        if frames.len() as u64 > self.capacity {
            frames.drain(..frames.len() - self.capacity as usize);
        }
        self.next = frames
            .last()
            .map_or(1, |frame| frame.ordinal.saturating_add(1));
        Ok(frames.into_iter().map(|frame| frame.record).collect())
    }

    fn reset(&mut self) -> JsonlResult<()> {
        let file = self.file.as_mut().expect("file ring");
        
        
        
        file.set_len(0).map_err(JsonlError::io)?;
        let mut header = Vec::with_capacity(HEADER as usize);
        header.extend_from_slice(MAGIC);
        header.extend_from_slice(&(SLOT as u32).to_le_bytes());
        header.extend_from_slice(&[0u8; 4]);
        file.seek(SeekFrom::Start(0)).map_err(JsonlError::io)?;
        file.write_all(&header).map_err(JsonlError::io)?;
        self.next = 1;
        Ok(())
    }
}






pub fn read(path: &Path, capacity: usize) -> JsonlResult<Vec<ReceiptRecord>> {
    let mut file = match File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(JsonlError::io(error)),
    };
    let len = file.metadata().map_err(JsonlError::io)?.len();
    if !matches!(read_header(&mut file, len)?, Header::Current) {
        return Ok(Vec::new());
    }
    let scan = scan_slots(&mut file, len)?;
    check_torn(path, &scan, capacity.max(1) as u64)?;
    let mut frames = scan.frames;
    frames.sort_by_key(|frame| frame.ordinal);
    Ok(frames.into_iter().map(|frame| frame.record).collect())
}


enum Header {
    
    Fresh,
    
    Current,
    
    Short,
    
    Foreign,
}

fn read_header(file: &mut File, len: u64) -> JsonlResult<Header> {
    if len == 0 {
        return Ok(Header::Fresh);
    }
    if len < HEADER {
        return Ok(Header::Short);
    }
    let mut header = [0u8; HEADER as usize];
    file.seek(SeekFrom::Start(0)).map_err(JsonlError::io)?;
    file.read_exact(&mut header).map_err(JsonlError::io)?;
    let slot_size = u32::from_le_bytes(header[8..12].try_into().expect("four bytes"));
    Ok(if &header[..8] == MAGIC && u64::from(slot_size) == SLOT {
        Header::Current
    } else {
        Header::Foreign
    })
}



struct Scan {
    frames: Vec<Frame>,
    torn: Vec<Torn>,
    slots: u64,
}

struct Frame {
    ordinal: u64,
    record: ReceiptRecord,
}

struct Torn {
    offset: u64,
    ordinal: u64,
}

impl Scan {
    fn max_ordinal(&self) -> u64 {
        self.frames
            .iter()
            .map(|frame| frame.ordinal)
            .max()
            .unwrap_or(0)
    }

    fn torn_at(&self, slot: u64) -> bool {
        self.torn.iter().any(|torn| slot_index(torn.offset) == slot)
    }
}

fn scan_slots(file: &mut File, len: u64) -> JsonlResult<Scan> {
    let slots = len.saturating_sub(HEADER) / SLOT;
    let mut scan = Scan {
        frames: Vec::new(),
        torn: Vec::new(),
        slots,
    };
    let mut buffer = vec![0u8; SLOT as usize];
    for slot in 0..slots {
        let offset = HEADER + slot * SLOT;
        file.seek(SeekFrom::Start(offset)).map_err(JsonlError::io)?;
        file.read_exact(&mut buffer).map_err(JsonlError::io)?;
        if buffer.iter().all(|byte| *byte == 0) {
            
            
            continue;
        }
        let ordinal = u64::from_le_bytes(buffer[0..8].try_into().expect("eight bytes"));
        match decode_slot(&buffer) {
            Some(record) => scan.frames.push(Frame { ordinal, record }),
            None => scan.torn.push(Torn { offset, ordinal }),
        }
    }
    Ok(scan)
}

fn decode_slot(buffer: &[u8]) -> Option<ReceiptRecord> {
    let ordinal = u64::from_le_bytes(buffer[0..8].try_into().expect("eight bytes"));
    let stored = u64::from_le_bytes(buffer[8..16].try_into().expect("eight bytes"));
    let length = u64::from(u32::from_le_bytes(
        buffer[16..20].try_into().expect("four bytes"),
    ));
    if ordinal == 0 || length == 0 || length > MAX_RECORD {
        return None;
    }
    let payload = &buffer[PREFIX as usize..PREFIX as usize + length as usize];
    if checksum(payload) != stored {
        return None;
    }
    serde_json::from_slice::<ReceiptRecord>(payload).ok()
}









fn check_torn(path: &Path, scan: &Scan, capacity: u64) -> JsonlResult<()> {
    let max_valid = scan.max_ordinal();
    let write_slot = max_valid % capacity;
    let oldest = max_valid.saturating_sub(capacity);
    for torn in &scan.torn {
        let recoverable = slot_index(torn.offset) == write_slot
            || torn.ordinal > max_valid
            || (torn.ordinal != 0 && torn.ordinal <= oldest);
        if !recoverable {
            return Err(JsonlError::corrupt(
                path,
                torn.offset,
                "receipt ring frame failed to decode",
            ));
        }
    }
    Ok(())
}

fn slot_index(offset: u64) -> u64 {
    (offset - HEADER) / SLOT
}



fn checksum(payload: &[u8]) -> u64 {
    let mut hash = 0xcbf2_9ce4_8422_2325u64;
    for byte in payload {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    fn record(id: &str) -> ReceiptRecord {
        ReceiptRecord {
            sc: "stream".into(),
            id: id.into(),
            f: "f".repeat(64),
            at: 1_760_000_000_000,
            r: serde_json::json!({"session_id": "s", "run_id": "r", "first_sequence": 1}),
        }
    }

    fn path(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("synax-ring-{tag}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir.join(FILE)
    }

    fn write_records(path: &Path, capacity: usize, count: usize) -> Vec<String> {
        let (mut ring, _) = ReceiptRing::open(path, capacity).unwrap();
        let ids: Vec<String> = (0..count)
            .map(|index| format!("append:p:{index}"))
            .collect();
        for id in &ids {
            ring.push(&record(id)).unwrap();
        }
        ring.sync().unwrap();
        ids
    }

    fn ids(path: &Path, capacity: usize) -> Vec<String> {
        read(path, capacity)
            .unwrap()
            .into_iter()
            .map(|record| record.id)
            .collect()
    }

    fn file_len(path: &Path) -> u64 {
        std::fs::metadata(path).unwrap().len()
    }

    
    fn corrupt_slot(path: &Path, slot: u64) {
        let mut file = OpenOptions::new()
            .read(true)
            .write(true)
            .open(path)
            .unwrap();
        file.seek(SeekFrom::Start(HEADER + slot * SLOT + PREFIX + 4))
            .unwrap();
        file.write_all(b"x").unwrap();
        file.sync_all().unwrap();
    }

    #[test]
    fn the_ring_overwrites_its_oldest_slot_and_keeps_the_window_in_order() {
        let path = path("window");
        let (mut ring, recovered) = ReceiptRing::open(&path, 3).unwrap();
        assert!(recovered.is_empty());
        for index in 0..5 {
            ring.push(&record(&format!("append:p:{index}"))).unwrap();
        }
        ring.sync().unwrap();
        assert_eq!(ids(&path, 3), ["append:p:2", "append:p:3", "append:p:4"]);

        
        
        let (mut ring, recovered) = ReceiptRing::open(&path, 3).unwrap();
        assert_eq!(recovered.len(), 3);
        ring.push(&record("append:p:5")).unwrap();
        assert_eq!(ids(&path, 3), ["append:p:3", "append:p:4", "append:p:5"]);
        std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }

    #[test]
    fn a_torn_newest_slot_is_dropped_and_the_ring_keeps_writing() {
        let path = path("torn-newest");
        write_records(&path, 4, 3);
        corrupt_slot(&path, 2);
        let (mut ring, recovered) = ReceiptRing::open(&path, 4).unwrap();
        let recovered: Vec<String> = recovered.into_iter().map(|record| record.id).collect();
        assert_eq!(recovered, ["append:p:0", "append:p:1"]);
        assert_eq!(ring.next, 3);
        
        
        assert_eq!(file_len(&path), HEADER + 2 * SLOT);

        ring.push(&record("append:p:2")).unwrap();
        assert_eq!(ids(&path, 4), ["append:p:0", "append:p:1", "append:p:2"]);
        assert_eq!(file_len(&path), HEADER + 3 * SLOT);
        std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }

    #[test]
    fn a_half_written_tail_frame_is_cut_and_the_ring_continues() {
        let path = path("half-tail");
        write_records(&path, 4, 3);
        
        let full = HEADER + 3 * SLOT;
        let mut file = OpenOptions::new().write(true).open(&path).unwrap();
        let mut partial = vec![0u8; 137];
        partial[0..8].copy_from_slice(&4u64.to_le_bytes());
        file.set_len(full).unwrap();
        file.seek(SeekFrom::Start(full)).unwrap();
        file.write_all(&partial).unwrap();
        file.sync_all().unwrap();
        assert_eq!(file_len(&path), full + 137);

        let (mut ring, recovered) = ReceiptRing::open(&path, 4).unwrap();
        let recovered: Vec<String> = recovered.into_iter().map(|record| record.id).collect();
        assert_eq!(recovered, ["append:p:0", "append:p:1", "append:p:2"]);
        assert_eq!(ring.next, 4);
        assert_eq!(file_len(&path), full);

        ring.push(&record("append:p:3")).unwrap();
        assert_eq!(
            ids(&path, 4),
            ["append:p:0", "append:p:1", "append:p:2", "append:p:3"]
        );
        assert_eq!(file_len(&path), HEADER + 4 * SLOT);
        std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }

    #[test]
    fn a_missing_last_frame_is_recovered_and_its_ordinal_is_reused() {
        let path = path("missing-last");
        write_records(&path, 4, 3);
        
        let kept = HEADER + 2 * SLOT;
        OpenOptions::new()
            .write(true)
            .open(&path)
            .unwrap()
            .set_len(kept)
            .unwrap();

        let (mut ring, recovered) = ReceiptRing::open(&path, 4).unwrap();
        let recovered: Vec<String> = recovered.into_iter().map(|record| record.id).collect();
        assert_eq!(recovered, ["append:p:0", "append:p:1"]);
        assert_eq!(ring.next, 3);

        ring.push(&record("append:p:2")).unwrap();
        assert_eq!(ids(&path, 4), ["append:p:0", "append:p:1", "append:p:2"]);
        std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }

    #[test]
    fn a_torn_frame_at_the_next_write_slot_is_recovered_after_the_ring_wraps() {
        let path = path("wrapped");
        write_records(&path, 4, 5);
        
        
        corrupt_slot(&path, 0);
        let (mut ring, recovered) = ReceiptRing::open(&path, 4).unwrap();
        let recovered: Vec<String> = recovered.into_iter().map(|record| record.id).collect();
        assert_eq!(recovered, ["append:p:1", "append:p:2", "append:p:3"]);
        assert_eq!(ring.next, 5);

        ring.push(&record("append:p:4")).unwrap();
        assert_eq!(
            ids(&path, 4),
            ["append:p:1", "append:p:2", "append:p:3", "append:p:4"]
        );
        std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }

    #[test]
    fn a_corrupt_middle_frame_fails_the_open() {
        let path = path("middle");
        write_records(&path, 4, 4);
        corrupt_slot(&path, 1);
        let error = match ReceiptRing::open(&path, 4) {
            Ok(_) => panic!("a corrupt middle frame must fail the open"),
            Err(error) => error,
        };
        assert!(matches!(error, JsonlError::Corrupt { .. }), "{error}");
        assert!(
            error
                .to_string()
                .contains("receipt ring frame failed to decode")
        );
        assert!(read(&path, 4).is_err());
        std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }

    #[test]
    fn a_foreign_file_is_reset() {
        let path = path("foreign");
        std::fs::write(&path, b"not a ring").unwrap();
        let (_, recovered) = ReceiptRing::open(&path, 4).unwrap();
        assert!(recovered.is_empty());
        assert_eq!(file_len(&path), HEADER);
        std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }

    #[derive(Clone, Default)]
    struct Capture(Arc<Mutex<Vec<u8>>>);

    impl Write for Capture {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(bytes);
            Ok(bytes.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn recovering_a_torn_tail_leaves_an_observable_warning() {
        let path = path("warn");
        write_records(&path, 4, 3);
        OpenOptions::new()
            .write(true)
            .open(&path)
            .unwrap()
            .set_len(HEADER + 3 * SLOT + 64)
            .unwrap();

        let output = Capture::default();
        let writer = output.clone();
        let subscriber = tracing_subscriber::fmt()
            .json()
            .with_ansi(false)
            .with_max_level(tracing::Level::WARN)
            .with_writer(move || writer.clone())
            .finish();
        let dispatch = tracing::Dispatch::new(subscriber);
        {
            let _subscriber = tracing::dispatcher::set_default(&dispatch);
            let (_, recovered) = ReceiptRing::open(&path, 4).unwrap();
            assert_eq!(recovered.len(), 3);
        }
        let text = String::from_utf8(output.0.lock().unwrap().clone()).unwrap();
        assert!(
            text.contains("storage.stream_receipt_ring_truncated"),
            "recovery must be observable: {text}"
        );
        std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }
}
