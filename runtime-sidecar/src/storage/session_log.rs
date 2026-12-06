




















use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::storage::jsonl::error::JsonlError;
use crate::storage::jsonl::file::AppendFile;
use crate::storage::jsonl::record::Record;
use crate::storage::jsonl::seglog;
use crate::storage::v3::compat::record_frame;
use crate::storage::v3::{Frame, V3Error, V3Store, V3StoreApi};







pub(crate) fn decode_lines<T: serde::de::DeserializeOwned>(
    bytes: &[u8],
    label: &str,
) -> io::Result<(Vec<T>, u64)> {
    let mut lines: Vec<&[u8]> = bytes.split(|byte| *byte == b'\n').collect();
    
    lines.pop();
    let last = lines.len().checked_sub(1);
    let mut records = Vec::new();
    let mut end = 0u64;
    for (index, line) in lines.iter().enumerate() {
        match serde_json::from_slice::<T>(line) {
            Ok(record) => {
                records.push(record);
                end += line.len() as u64 + 1;
            }
            Err(_) if Some(index) == last => break,
            Err(error) => {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    format!("{label}: line {}: {error}", index + 1),
                ));
            }
        }
    }
    Ok((records, end))
}







pub mod minimal {
    use std::collections::HashMap;
    use std::fs::{self, File, OpenOptions};
    use std::io::{self, Read, Seek, SeekFrom, Write};
    use std::path::PathBuf;
    use std::sync::{Arc, Mutex, MutexGuard};

    use serde_json::Value;

    
    pub struct SessionLog {
        root: PathBuf,
        sessions: Mutex<HashMap<String, Arc<Mutex<Session>>>>,
    }

    struct Session {
        
        file: File,
        
        next: u64,
        
        len: u64,
        
        poisoned: bool,
    }

    impl SessionLog {
        
        pub fn open(root: PathBuf) -> io::Result<Self> {
            fs::create_dir_all(&root)?;
            Ok(Self {
                root,
                sessions: Mutex::new(HashMap::new()),
            })
        }

        
        
        
        
        pub fn append(&self, session: &str, entity: &Value) -> io::Result<u64> {
            let handle = self.handle(session)?;
            let mut state = lock_session(&handle);
            if state.poisoned {
                state.reload(session)?;
            }
            let mut line = serde_json::to_vec(entity)
                .map_err(|error| io::Error::new(io::ErrorKind::InvalidInput, error))?;
            line.push(b'\n');
            let before = state.len;
            if let Err(error) = state.file.write_all(&line) {
                
                state.poisoned = state.file.set_len(before).is_err();
                return Err(error);
            }
            state.len += line.len() as u64;
            let ordinal = state.next;
            state.next += 1;
            Ok(ordinal)
        }

        
        
        pub fn scan(&self, session: &str) -> io::Result<Vec<Value>> {
            let bytes = match fs::read(self.path(session)?) {
                Ok(bytes) => bytes,
                Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
                Err(error) => return Err(error),
            };
            decode(&bytes, session).map(|(entities, _)| entities)
        }

        
        
        
        
        
        pub fn truncate_tail(&self, session: &str) -> io::Result<()> {
            let handle = self.handle(session)?;
            lock_session(&handle).reload(session)
        }

        
        fn handle(&self, session: &str) -> io::Result<Arc<Mutex<Session>>> {
            let mut sessions = self
                .sessions
                .lock()
                .unwrap_or_else(|poison| poison.into_inner());
            if let Some(handle) = sessions.get(session) {
                return Ok(Arc::clone(handle));
            }
            let file = OpenOptions::new()
                .create(true)
                .read(true)
                .append(true)
                .open(self.path(session)?)?;
            let mut state = Session {
                file,
                next: 0,
                len: 0,
                poisoned: false,
            };
            state.reload(session)?;
            let handle = Arc::new(Mutex::new(state));
            sessions.insert(session.to_owned(), Arc::clone(&handle));
            Ok(handle)
        }

        fn path(&self, session: &str) -> io::Result<PathBuf> {
            let is_file_name = !session.is_empty()
                && session != "."
                && session != ".."
                && !session.contains(['/', '\\', '\0']);
            if !is_file_name {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    format!("session id {session:?} is not a file name"),
                ));
            }
            Ok(self.root.join(format!("{session}.jsonl")))
        }
    }

    impl Session {
        
        fn reload(&mut self, session: &str) -> io::Result<()> {
            self.file.seek(SeekFrom::Start(0))?;
            let mut bytes = Vec::new();
            self.file.read_to_end(&mut bytes)?;
            let (entities, end) = decode(&bytes, session)?;
            if bytes.len() as u64 > end {
                self.file.set_len(end)?;
            }
            self.next = entities.len() as u64;
            self.len = end;
            self.poisoned = false;
            Ok(())
        }
    }

    
    
    fn decode(bytes: &[u8], session: &str) -> io::Result<(Vec<Value>, u64)> {
        super::decode_lines::<Value>(bytes, &format!("session {session}"))
    }

    fn lock_session(handle: &Mutex<Session>) -> MutexGuard<'_, Session> {
        match handle.lock() {
            Ok(guard) => guard,
            Err(poison) => {
                let mut guard = poison.into_inner();
                guard.poisoned = true;
                guard
            }
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use serde_json::json;

        fn temp(tag: &str) -> PathBuf {
            std::env::temp_dir().join(format!("synax-minimal-log-{tag}-{}", uuid::Uuid::new_v4()))
        }

        fn entity(n: usize) -> Value {
            json!({ "kind": "message", "sequence": n, "text": format!("message {n}") })
        }

        
        fn complete_entities(bytes: &[u8]) -> Vec<Value> {
            let mut lines: Vec<&[u8]> = bytes.split(|byte| *byte == b'\n').collect();
            lines.pop();
            lines
                .iter()
                .filter_map(|line| serde_json::from_slice(line).ok())
                .collect()
        }

        #[test]
        fn appended_entities_scan_back_in_order() {
            let root = temp("roundtrip");
            let log = SessionLog::open(root.clone()).expect("open");
            let entities = vec![
                json!({ "kind": "message", "text": "こんにちは 🌊\nnot a line break" }),
                json!({ "kind": "tool_call", "arguments": { "paths": ["a", "b"], "ok": true } }),
                json!({ "kind": "run", "status": "done", "steps": 3 }),
            ];
            for (ordinal, value) in entities.iter().enumerate() {
                assert_eq!(log.append("s", value).expect("append"), ordinal as u64);
            }
            assert_eq!(log.scan("s").expect("scan"), entities);
            let bytes = fs::read(root.join("s.jsonl")).expect("file");
            assert_eq!(
                bytes.iter().filter(|byte| **byte == b'\n').count(),
                entities.len(),
                "one entity per line, even when its text holds a newline"
            );
            fs::remove_dir_all(root).expect("cleanup");
        }

        #[test]
        fn a_log_cut_at_any_byte_still_scans_clean_and_appends_clean() {
            let root = temp("cut");
            let log = SessionLog::open(root.clone()).expect("open");
            let first = json!({ "kind": "message", "text": "first record" });
            let second = json!({ "kind": "tool_call", "call": { "name": "read", "paths": ["x"] } });
            assert_eq!(log.append("image", &first).expect("first"), 0);
            assert_eq!(log.append("image", &second).expect("second"), 1);
            let image = fs::read(root.join("image.jsonl")).expect("image");

            for cut in 0..=image.len() {
                let session = format!("cut-{cut}");
                fs::write(root.join(format!("{session}.jsonl")), &image[..cut]).expect("cut");

                let complete = complete_entities(&image[..cut]);
                assert_eq!(
                    log.scan(&session).expect("scan"),
                    complete,
                    "cut at {cut}: only complete records"
                );

                let sentinel = json!({ "kind": "step", "cut": cut });
                let ordinal = log.append(&session, &sentinel).expect("append");
                assert_eq!(
                    ordinal,
                    complete.len() as u64,
                    "cut at {cut}: the ordinal resumes after the survivors"
                );

                let mut expected = complete;
                expected.push(sentinel);
                assert_eq!(
                    log.scan(&session).expect("scan after append"),
                    expected,
                    "cut at {cut}: the next append lands on a clean line"
                );
            }
            fs::remove_dir_all(root).expect("cleanup");
        }

        #[test]
        fn the_ordinal_resumes_after_a_reopen() {
            let root = temp("ordinal");
            let log = SessionLog::open(root.clone()).expect("open");
            assert_eq!(log.append("s", &entity(0)).expect("first"), 0);
            assert_eq!(log.append("s", &entity(1)).expect("second"), 1);
            drop(log);

            let reopened = SessionLog::open(root.clone()).expect("reopen");
            assert_eq!(reopened.append("s", &entity(2)).expect("third"), 2);
            assert_eq!(reopened.scan("s").expect("scan").len(), 3);
            fs::remove_dir_all(root).expect("cleanup");
        }

        #[test]
        fn concurrent_appends_are_serialized_and_never_interleave() {
            let root = temp("threads");
            let log = Arc::new(SessionLog::open(root.clone()).expect("open"));
            let threads = 8;
            let per_thread = 20;
            let workers: Vec<_> = (0..threads)
                .map(|thread| {
                    let log = Arc::clone(&log);
                    std::thread::spawn(move || {
                        (0..per_thread)
                            .map(|index| {
                                let value = json!({
                                    "kind": "message",
                                    "thread": thread,
                                    "index": index,
                                    "body": format!("{thread}:{index}:{}", "x".repeat(4096)),
                                });
                                log.append("s", &value).expect("append")
                            })
                            .collect::<Vec<u64>>()
                    })
                })
                .collect();
            let mut ordinals: Vec<u64> = workers
                .into_iter()
                .flat_map(|worker| worker.join().expect("worker"))
                .collect();
            ordinals.sort_unstable();
            assert_eq!(
                ordinals,
                (0..(threads * per_thread) as u64).collect::<Vec<_>>(),
                "every append got its own ordinal"
            );

            let entities = log.scan("s").expect("scan");
            assert_eq!(
                entities.len(),
                threads * per_thread,
                "every append is one intact line"
            );
            let mut seen = std::collections::HashSet::new();
            for value in &entities {
                seen.insert((
                    value["thread"].as_u64().expect("thread"),
                    value["index"].as_u64().expect("index"),
                ));
            }
            assert_eq!(seen.len(), threads * per_thread, "nothing lost or merged");
            fs::remove_dir_all(root).expect("cleanup");
        }

        #[test]
        fn a_missing_root_and_an_empty_file_hold_no_entities() {
            let base = temp("missing");
            let root = base.join("nested").join("store");
            assert!(!root.exists());
            let log = SessionLog::open(root.clone()).expect("open creates the root");
            assert!(root.is_dir());
            assert!(
                log.scan("unknown").expect("scan").is_empty(),
                "a session never written is empty"
            );

            fs::write(root.join("blank.jsonl"), b"").expect("blank file");
            assert!(
                log.scan("blank").expect("scan").is_empty(),
                "an empty file holds no entity"
            );
            assert_eq!(log.append("blank", &entity(0)).expect("append"), 0);
            assert_eq!(log.scan("blank").expect("scan"), vec![entity(0)]);
            fs::remove_dir_all(base).expect("cleanup");
        }

        #[test]
        fn a_torn_tail_is_skipped_by_scan_and_trimmed_by_the_next_append() {
            let root = temp("torn");
            let log = SessionLog::open(root.clone()).expect("open");

            let good = entity(0);
            let mut torn = serde_json::to_vec(&good).expect("encode");
            torn.push(b'\n');
            torn.extend_from_slice(b"{\"kind\":\"mess");
            fs::write(root.join("torn.jsonl"), &torn).expect("torn file");
            assert_eq!(log.scan("torn").expect("scan"), vec![good.clone()]);
            assert_eq!(
                log.append("torn", &entity(1)).expect("append"),
                1,
                "the torn tail was cut, not counted"
            );
            assert_eq!(
                log.scan("torn").expect("scan"),
                vec![good.clone(), entity(1)]
            );

            let mut damaged = serde_json::to_vec(&entity(2)).expect("encode");
            damaged.push(b'\n');
            damaged.extend_from_slice(b"not json\n");
            fs::write(root.join("damaged.jsonl"), &damaged).expect("damaged file");
            assert_eq!(log.scan("damaged").expect("scan"), vec![entity(2)]);
            assert_eq!(log.append("damaged", &entity(3)).expect("append"), 1);
            assert_eq!(
                log.scan("damaged").expect("scan"),
                vec![entity(2), entity(3)]
            );

            fs::remove_dir_all(root).expect("cleanup");
        }
    }
}


pub struct LogRecord {
    
    pub position: u64,
    
    pub bytes: Vec<u8>,
}


#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SealPolicy {
    
    
    Sealed,
    
    
    Complete,
}





pub trait SessionLog: Send {
    
    fn append(&mut self, records: &[Vec<u8>]) -> io::Result<()>;

    
    fn sync(&mut self) -> io::Result<()>;

    
    
    
    
    fn commit(&mut self, records: &[Vec<u8>]) -> io::Result<()> {
        self.append(records)?;
        self.sync()
    }

    
    
    
    
    
    fn seal_tail(
        &mut self,
        policy: &crate::storage::jsonl::seglog::blocklog::Policy,
        compress: crate::storage::jsonl::file::CompressionPolicy,
    ) -> io::Result<bool>;

    
    
    fn seal_all(
        &mut self,
        policy: &crate::storage::jsonl::seglog::blocklog::Policy,
    ) -> io::Result<bool>;

    
    
    
    
    fn supports_checkpoint(&self) -> bool;

    
    
    
    
    fn supports_bodies(&self) -> bool;

    
    fn position(&self) -> u64;

    
    fn replay_from(&self, token: u64, policy: SealPolicy) -> io::Result<(Vec<LogRecord>, u64)>;

    
    fn replay_all(&self, policy: SealPolicy) -> io::Result<Vec<LogRecord>>;

    
    
    fn truncate(&mut self, token: u64) -> io::Result<()>;

    
    fn path(&self) -> &Path;

    
    fn recovered(&self) -> bool;
}





pub fn visit_v2(
    path: &Path,
    start: u64,
    policy: SealPolicy,
    mut consume: impl FnMut(u64, &[u8]) -> Result<(), JsonlError>,
) -> Result<u64, JsonlError> {
    
    
    let sealed = match policy {
        SealPolicy::Sealed => {
            let mut last = None;
            let complete = seglog::visit_complete_from(path, start, |offset, bytes| {
                if matches!(
                    serde_json::from_slice::<Record>(bytes),
                    Ok(Record::HistorySeal { .. })
                ) {
                    last = Some(offset + bytes.len() as u64 + 4);
                }
                Ok(())
            })?;
            last.unwrap_or(start).min(complete)
        }
        SealPolicy::Complete => seglog::visit_complete_from(path, start, |_, _| Ok(()))?,
    };
    seglog::visit(
        path,
        start,
        sealed,
        |offset, bytes| match serde_json::from_slice::<Record>(bytes) {
            Ok(Record::HistorySeal { .. }) => Ok(()),
            _ => consume(offset, bytes),
        },
    )?;
    Ok(sealed)
}


pub struct V2SessionLog {
    file: AppendFile,
    legacy: PathBuf,
}

impl V2SessionLog {
    
    pub fn open(path: &Path, committed: u64, legacy: PathBuf) -> io::Result<Self> {
        let file = AppendFile::open_committed(path, committed).map_err(jsonl_io)?;
        Ok(Self { file, legacy })
    }

    
    
    pub fn from_append(file: AppendFile, legacy: PathBuf) -> Self {
        Self { file, legacy }
    }
}

impl SessionLog for V2SessionLog {
    fn append(&mut self, records: &[Vec<u8>]) -> io::Result<()> {
        for record in records {
            self.file.append(record).map_err(jsonl_io)?;
        }
        Ok(())
    }

    fn sync(&mut self) -> io::Result<()> {
        self.file.sync().map_err(jsonl_io)
    }

    fn position(&self) -> u64 {
        self.file.len()
    }

    fn seal_tail(
        &mut self,
        policy: &crate::storage::jsonl::seglog::blocklog::Policy,
        compress: crate::storage::jsonl::file::CompressionPolicy,
    ) -> io::Result<bool> {
        self.file.maybe_seal(policy, compress).map_err(jsonl_io)
    }

    fn seal_all(
        &mut self,
        policy: &crate::storage::jsonl::seglog::blocklog::Policy,
    ) -> io::Result<bool> {
        let committed = self.file.len();
        self.file.seal(committed, policy).map_err(jsonl_io)
    }

    fn supports_checkpoint(&self) -> bool {
        true
    }

    fn supports_bodies(&self) -> bool {
        true
    }

    fn replay_from(&self, token: u64, policy: SealPolicy) -> io::Result<(Vec<LogRecord>, u64)> {
        let mut out = Vec::new();
        let end = visit_v2(
            &self.file.path().to_path_buf(),
            token,
            policy,
            |offset, bytes| {
                out.push(LogRecord {
                    position: offset,
                    bytes: bytes.to_vec(),
                });
                Ok(())
            },
        )
        .map_err(jsonl_io)?;
        Ok((out, end))
    }

    fn replay_all(&self, policy: SealPolicy) -> io::Result<Vec<LogRecord>> {
        let mut out = Vec::new();
        visit_v2(&self.legacy, 0, policy, |offset, bytes| {
            out.push(LogRecord {
                position: offset,
                bytes: bytes.to_vec(),
            });
            Ok(())
        })
        .map_err(jsonl_io)?;
        let (rest, _) = self.replay_from(0, policy)?;
        out.extend(rest);
        Ok(out)
    }

    fn truncate(&mut self, token: u64) -> io::Result<()> {
        self.file.truncate(token).map_err(jsonl_io)
    }

    fn path(&self) -> &Path {
        self.file.path()
    }

    fn recovered(&self) -> bool {
        
        
        matches!(
            self.file.recovery(),
            crate::storage::jsonl::seglog::Recovery::Fallback
        )
    }
}


pub struct V3SessionLog {
    
    
    store: Arc<V3Store>,
    id: String,
    
    
    base_frames: u64,
    next: u64,
    
    path: PathBuf,
}

impl V3SessionLog {
    
    pub fn open(store: Arc<V3Store>, id: &str) -> io::Result<Self> {
        let next = match store.revision(id) {
            Ok(revision) => u64::from(revision),
            Err(V3Error::UnknownSession(_)) => 0,
            Err(error) => return Err(to_io(error)),
        };
        let directory = store.layout().session_dir(id).map_err(to_io)?;
        
        
        let base_frames = crate::storage::v3::fork_base::ForkBase::load(&directory, id)
            .map_err(to_io)?
            .map_or(0, |base| base.total_frames());
        let path = store
            .layout()
            .log_dir(id)
            .map_err(to_io)?
            .join(crate::storage::v3::line_log::LOG_FILE);
        Ok(Self {
            store,
            id: id.to_owned(),
            base_frames,
            next: base_frames + next,
            path,
        })
    }
}

impl SessionLog for V3SessionLog {
    fn append(&mut self, records: &[Vec<u8>]) -> io::Result<()> {
        let mut frames: Vec<Frame> = Vec::new();
        let mut blobs: Vec<(crate::storage::v3::BlobId, Vec<u8>)> = Vec::new();
        for bytes in records {
            let record: Record = serde_json::from_slice(bytes)
                .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
            match record_frame(&record, &mut blobs).map_err(to_io)? {
                Some(frame) => frames.push(frame),
                
                
                None => {}
            }
        }
        if frames.is_empty() {
            return Ok(());
        }
        
        for (_, bytes) in &blobs {
            self.store.put_blob(bytes).map_err(to_io)?;
        }
        self.store.append(&self.id, &frames).map_err(to_io)?;
        self.next += frames.len() as u64;
        Ok(())
    }

    fn sync(&mut self) -> io::Result<()> {
        self.store.seal_payloads().map_err(to_io)
    }

    fn position(&self) -> u64 {
        self.next
    }

    fn seal_tail(
        &mut self,
        _policy: &crate::storage::jsonl::seglog::blocklog::Policy,
        _compress: crate::storage::jsonl::file::CompressionPolicy,
    ) -> io::Result<bool> {
        
        Ok(false)
    }

    fn seal_all(
        &mut self,
        _policy: &crate::storage::jsonl::seglog::blocklog::Policy,
    ) -> io::Result<bool> {
        Ok(false)
    }

    fn supports_checkpoint(&self) -> bool {
        false
    }

    fn supports_bodies(&self) -> bool {
        false
    }

    fn replay_from(&self, token: u64, _policy: SealPolicy) -> io::Result<(Vec<LogRecord>, u64)> {
        let mut out = Vec::new();
        
        
        if token < self.base_frames {
            for (position, record) in crate::storage::jsonl::history::fork_replay::records_from(
                &self.store,
                &self.id,
                token,
            )
            .map_err(to_io)?
            {
                out.push(LogRecord {
                    position,
                    bytes: record.encode(),
                });
            }
        }
        let local = token.saturating_sub(self.base_frames);
        let frames = match self.store.frames(&self.id) {
            Ok(frames) => frames,
            Err(V3Error::UnknownSession(_)) => Vec::new(),
            Err(error) => return Err(to_io(error)),
        };
        for (ordinal, frame) in frames.iter().enumerate() {
            let position = ordinal as u64;
            if position < local {
                continue;
            }
            if let Some(record) = crate::storage::v3::project::record(frame).map_err(to_io)? {
                
                
                
                out.push(LogRecord {
                    position: self.base_frames + position,
                    bytes: record.encode(),
                });
            }
        }
        Ok((out, self.base_frames.saturating_add(frames.len() as u64)))
    }

    fn replay_all(&self, policy: SealPolicy) -> io::Result<Vec<LogRecord>> {
        Ok(self.replay_from(0, policy)?.0)
    }

    fn truncate(&mut self, _token: u64) -> io::Result<()> {
        
        
        Ok(())
    }

    fn path(&self) -> &Path {
        
        
        &self.path
    }

    fn recovered(&self) -> bool {
        false
    }
}

fn to_io(error: V3Error) -> io::Error {
    io::Error::other(error.to_string())
}

fn jsonl_io(error: JsonlError) -> io::Error {
    io::Error::other(error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::jsonl::history::HistoryObject;
    use crate::storage::v3::session::test_support::test_store;
    use crate::storage::v3::V3Layout;
    use serde_json::json;

    fn record(sequence: usize) -> Vec<u8> {
        Record::HistoryObject(HistoryObject {
            object_id: format!("sha256:m{sequence}"),
            kind: "runtime.message".to_owned(),
            value: json!({ "id": format!("m{sequence}"), "sessionId": "s1", "sequence": sequence }),
            refs: Vec::new(),
        })
        .encode()
    }

    fn temp(tag: &str) -> std::path::PathBuf {
        let root =
            std::env::temp_dir().join(format!("synax-session-log-{tag}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        root
    }

    #[test]
    fn a_v3_log_replays_what_it_appended_and_resumes_at_its_token() {
        let root = temp("v3");
        let layout = V3Layout::new(root.join("v3"));
        let store = test_store(layout.root());
        let mut log = V3SessionLog::open(store.clone(), "session-log").expect("open");
        assert_eq!(log.position(), 0, "a missing session starts empty");

        log.append(&[record(0), record(1)]).expect("append");
        log.sync().expect("sync");
        assert_eq!(log.position(), 2, "the token counts frames");

        log.append(&[record(2)]).expect("append one");
        let (tail, end) = log
            .replay_from(2, SealPolicy::Complete)
            .expect("replay from token");
        assert_eq!(end, 3);
        assert_eq!(tail.len(), 1, "only the record after the token");
        assert_eq!(tail[0].bytes, record(2));
        assert_eq!(log.replay_all(SealPolicy::Complete).expect("all").len(), 3);

        
        
        let reopened = V3SessionLog::open(store, "session-log").expect("reopen");
        assert_eq!(reopened.position(), 3);
        assert_eq!(
            reopened
                .replay_all(SealPolicy::Complete)
                .expect("all")
                .len(),
            3
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    
    
    
    
    
    
    
    #[test]
    fn history_records_round_trip_through_one_frame_mapping() {
        let root = temp("mapping");
        let layout = V3Layout::new(root.join("v3"));
        let head = Record::HistoryHead(crate::storage::jsonl::history::HistoryHead {
            session_id: "s1".into(),
            object_id: Some("sha256:m1".into()),
            revision: 2,
            updated_at: "2026-11-17T05:00:00Z".into(),
        });
        let encoded = vec![record(0), head.encode(), record(1)];

        let store = test_store(layout.root());
        let mut log = V3SessionLog::open(store.clone(), "s1").expect("open");
        log.append(&encoded[..2]).expect("first batch");
        log.append(&encoded[2..]).expect("second batch");

        let replayed: Vec<Vec<u8>> = log
            .replay_all(SealPolicy::Complete)
            .expect("replay")
            .into_iter()
            .map(|record| record.bytes)
            .collect();
        assert_eq!(replayed, encoded, "the seam replays exactly what it wrote");

        let projected: Vec<Vec<u8>> = store
            .frames("s1")
            .expect("frames")
            .iter()
            .filter_map(|frame| crate::storage::v3::project::record(frame).expect("projection"))
            .map(|record| record.encode())
            .collect();
        assert_eq!(
            projected, encoded,
            "frames project back to the same records"
        );

        let refused = crate::storage::v3::runtime_store::runtime_frame_from_line(&encoded[0]);
        assert!(
            matches!(
                refused,
                Err(crate::storage::session_store_contract::StoreError::Unsupported(_))
            ),
            "the runtime log must not accept a history record: {refused:?}"
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_v2_log_replays_what_it_appended_and_resumes_at_its_token() {
        let root = temp("v2");
        let path = root.join("history-v2.000000");
        let legacy = root.join("history.000000");
        let mut log = V2SessionLog::open(&path, 0, legacy).expect("open");
        assert_eq!(log.position(), 0);

        log.append(&[record(0), record(1)]).expect("append");
        log.sync().expect("sync");
        let token = log.position();
        assert!(token > 0, "the token is a byte offset");

        log.append(&[record(2)]).expect("append one");
        log.sync().expect("sync");
        let (tail, end) = log
            .replay_from(token, SealPolicy::Complete)
            .expect("replay from token");
        assert_eq!(tail.len(), 1, "only the record after the token");
        assert_eq!(tail[0].bytes, record(2));
        assert_eq!(end, log.position());
        assert_eq!(log.replay_all(SealPolicy::Complete).expect("all").len(), 3);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_sealed_replay_stops_before_the_unsealed_tail() {
        let root = temp("seal");
        let path = root.join("history-v2.000000");
        let mut log = V2SessionLog::open(&path, 0, root.join("history.000000")).expect("open");
        log.append(&[record(0)]).expect("append");
        log.append(&[Record::HistorySeal { c: 1 }.encode()])
            .expect("seal");
        log.append(&[record(1)]).expect("tail");
        log.sync().expect("sync");

        let sealed = log.replay_all(SealPolicy::Sealed).expect("sealed");
        let complete = log.replay_all(SealPolicy::Complete).expect("complete");
        assert_eq!(
            sealed.len(),
            1,
            "the tail after the last seal is uncommitted"
        );
        assert_eq!(complete.len(), 2, "a migration reads the tail too");
        std::fs::remove_dir_all(root).unwrap();
    }
}
