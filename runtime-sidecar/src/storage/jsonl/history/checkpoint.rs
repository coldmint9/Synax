






use super::{
    Body, BodyReader, ChangeEntry, HISTORY_FILE, HistoryHead, HistoryObject, HistoryReceipt,
    HistorySession, SessionIndex, SessionState,
    fork_replay::HISTORY_FRAME_KINDS,
};
use crate::storage::jsonl::{
    JsonlResult,
    checkpoint::{self, Position},
    seglog::{HEADER_BYTES, blocklog::cache},
};
use crate::storage::v3::{V3Error, V3Store, V3StoreApi};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap, HashSet, VecDeque},
    path::{Path, PathBuf},
    sync::{Arc, OnceLock},
};

pub(super) const FILE: &str = "history-index.bin";







const SCHEMA: u32 = 2;







#[derive(Clone, Debug)]
pub(super) enum Target {
    
    V2,
    
    V3(PathBuf),
}






#[derive(Clone, Copy, Debug, Default)]
pub(super) struct Coverage {
    pub covered: u64,
    pub frames: u64,
}







#[derive(Deserialize)]
#[serde(tag = "at", rename_all = "snake_case")]
enum StoredObject {
    Inline { body: HistoryObject },
    Body { o: u64, n: u32 },
}



#[derive(Serialize)]
#[serde(tag = "at", rename_all = "snake_case")]
enum StoredRef<'a> {
    Inline { body: &'a HistoryObject },
    Body { o: u64, n: u32 },
}

fn should_save(offset: u64, previous: u64, force: bool) -> bool {
    offset != previous
        && (force || offset.saturating_sub(previous) >= previous.max(8 * 1024 * 1024))
}

#[derive(Serialize, Deserialize)]
struct IndexData<O, R = HashMap<String, HistoryReceipt>> {
    head: HistoryHead,
    current_head_revision: u64,
    order: BTreeMap<String, String>,
    identity: HashMap<String, String>,
    first_revision: HashMap<String, u64>,
    birth_order: Vec<((String, u64, String), String)>,
    objects: O,
    generation: u64,
    index_generation: u64,
    index_root: Option<String>,
    changes: Vec<((u64, usize), ChangeEntry)>,
    aux: BTreeMap<String, Option<serde_json::Value>>,
    blobs: HashSet<String>,
    metadata_scope: Option<String>,
    metadata_generation: u64,
    receipts: R,
}

#[derive(Serialize, Deserialize)]
struct Snapshot<O, R = HashMap<String, HistoryReceipt>> {
    schema: u32,
    session_id: String,
    position: Position,
    legacy: Option<Position>,
    index: IndexData<O, R>,
}

type CachedSnapshot = Snapshot<HashMap<String, StoredObject>>;







#[derive(Clone, Copy, PartialEq, Eq)]
struct SnapshotStamp {
    len: u64,
    modified_ns: u128,
    #[cfg(unix)]
    device: u64,
    #[cfg(unix)]
    inode: u64,
}

fn snapshot_stamp(path: &Path) -> Option<SnapshotStamp> {
    let metadata = std::fs::metadata(path).ok()?;
    let modified_ns = metadata
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?
        .as_nanos();
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Some(SnapshotStamp {
            len: metadata.len(),
            modified_ns,
            device: metadata.dev(),
            inode: metadata.ino(),
        })
    }
    #[cfg(not(unix))]
    {
        Some(SnapshotStamp {
            len: metadata.len(),
            modified_ns,
        })
    }
}








#[derive(Default)]
struct SnapshotCache {
    entries: VecDeque<CachedEntry>,
    bytes: usize,
}

struct CachedEntry {
    path: PathBuf,
    stamp: SnapshotStamp,
    weight: usize,
    snapshot: Arc<CachedSnapshot>,
}



const SNAPSHOT_CACHE_ENTRIES: usize = 16;
const SNAPSHOT_CACHE_BYTES: usize = 32 * 1024 * 1024;

impl SnapshotCache {
    
    fn get(&mut self, path: &Path, stamp: SnapshotStamp) -> Option<Arc<CachedSnapshot>> {
        let index = self
            .entries
            .iter()
            .position(|entry| entry.path == path && entry.stamp == stamp)?;
        let entry = self.entries.remove(index)?;
        let snapshot = entry.snapshot.clone();
        self.entries.push_back(entry);
        Some(snapshot)
    }

    fn put(
        &mut self,
        path: &Path,
        stamp: SnapshotStamp,
        weight: usize,
        snapshot: Arc<CachedSnapshot>,
    ) {
        self.forget(path);
        self.bytes = self.bytes.saturating_add(weight);
        self.entries.push_back(CachedEntry {
            path: path.to_path_buf(),
            stamp,
            weight,
            snapshot,
        });
        
        
        
        while self.entries.len() > 1
            && (self.entries.len() > SNAPSHOT_CACHE_ENTRIES || self.bytes > SNAPSHOT_CACHE_BYTES)
        {
            if let Some(evicted) = self.entries.pop_front() {
                self.bytes = self.bytes.saturating_sub(evicted.weight);
            }
        }
    }

    
    fn forget(&mut self, path: &Path) {
        while let Some(index) = self.entries.iter().position(|entry| entry.path == path) {
            if let Some(evicted) = self.entries.remove(index) {
                self.bytes = self.bytes.saturating_sub(evicted.weight);
            }
        }
    }
}

fn snapshot_cache() -> &'static Mutex<SnapshotCache> {
    static CACHE: OnceLock<Mutex<SnapshotCache>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(SnapshotCache::default()))
}


fn load_snapshot(path: &Path) -> Option<Arc<CachedSnapshot>> {
    let before = snapshot_stamp(path);
    if let Some(stamp) = before {
        if let Some(hit) = snapshot_cache().lock().get(path, stamp) {
            return Some(hit);
        }
    }
    let decoded = checkpoint::read_exact_version::<CachedSnapshot>(path, cache::VERSION_POINTERS)?;
    let snapshot = Arc::new(decoded);
    
    
    if let (Some(first), Some(second)) = (before, snapshot_stamp(path)) {
        if first == second {
            let weight = usize::try_from(second.len).unwrap_or(usize::MAX);
            snapshot_cache()
                .lock()
                .put(path, second, weight, snapshot.clone());
        }
    }
    Some(snapshot)
}

pub(super) fn read(directory: &Path, id: &str) -> Option<(SessionIndex, u64)> {
    let log = directory.join(HISTORY_FILE);
    
    
    
    let saved = load_snapshot(&directory.join(FILE))?;
    if saved.schema != SCHEMA
        || saved.session_id != id
        || saved.index.head.session_id != id
        || !saved.position.valid_log(&log)
    {
        return None;
    }
    let covered = saved.position.offset;
    let legacy_path = directory.join("history.000000");
    if let Some(legacy) = &saved.legacy {
        if std::fs::metadata(&legacy_path).ok()?.len() != legacy.offset
            || !legacy.valid(&legacy_path)
        {
            return None;
        }
    } else if legacy_path.exists() {
        return None;
    }
    let data = &saved.index;
    
    
    
    for slot in data.objects.values() {
        if let StoredObject::Body { o, n } = slot {
            let end = o
                .checked_add(HEADER_BYTES as u64)?
                .checked_add(u64::from(*n))?;
            if end > covered || *n as usize > crate::storage::jsonl::seglog::MAX_FRAME {
                return None;
            }
        }
    }
    
    
    
    
    
    if data
        .head
        .object_id
        .as_deref()
        .is_some_and(|id| !data.objects.contains_key(id))
    {
        return None;
    }
    let mut objects: HashMap<String, Arc<HistoryObject>> = HashMap::new();
    let mut bodies: HashMap<String, Body> = HashMap::new();
    
    
    for (id, slot) in &data.objects {
        match slot {
            StoredObject::Inline { body } => {
                objects.insert(id.clone(), Arc::new(body.clone()));
            }
            StoredObject::Body { o, n } => {
                bodies.insert(id.clone(), Body::own(*o, *n));
            }
        }
    }
    
    let reader = (!bodies.is_empty()).then(|| BodyReader::open(&log));
    let mut order = BTreeMap::new();
    for (key, id) in &data.order {
        let object = match objects.get(id) {
            Some(object) => object.clone(),
            None => {
                
                
                let body = bodies.get(id)?;
                reader.as_ref()?.load(id, body)?
            }
        };
        order.insert(key.clone(), object);
    }
    Some((
        SessionIndex {
            head: data.head.clone(),
            current_head_revision: data.current_head_revision,
            step_text: order
                .values()
                .filter_map(|object| super::step_text_key(object).map(|key| (key, object.clone())))
                .collect(),
            order: order.into_iter().collect(),
            identity: data
                .identity
                .iter()
                .map(|(key, id)| (key.clone(), id.clone()))
                .collect(),
            first_revision: data
                .first_revision
                .iter()
                .map(|(key, at)| (key.clone(), *at))
                .collect(),
            birth_order: data
                .birth_order
                .iter()
                .map(|(key, id)| (key.clone(), id.clone()))
                .collect(),
            objects: objects.into_iter().collect(),
            bodies: bodies.into_iter().collect(),
            reader,
            
            
            frame_reader: None,
            generation: data.generation,
            index_generation: data.index_generation,
            index_root: data.index_root.clone(),
            changes: data
                .changes
                .iter()
                .map(|(at, entry)| (*at, entry.clone()))
                .collect(),
            aux: data
                .aux
                .iter()
                .map(|(key, value)| (key.clone(), value.clone()))
                .collect(),
            blobs: data.blobs.iter().cloned().collect(),
            metadata_scope: data.metadata_scope.clone(),
            metadata_generation: data.metadata_generation,
            receipts: data
                .receipts
                .iter()
                .map(|(key, receipt)| (key.clone(), receipt.clone()))
                .collect(),
        },
        saved.position.offset,
    ))
}



pub(super) fn save_session(session: &HistorySession) -> JsonlResult<()> {
    match &session.checkpoint {
        Target::V2 => save_session_with(session, checkpoint::Pending::stage),
        Target::V3(path) => save_session_v3(session, path, false),
    }
}

fn save_session_with(
    session: &HistorySession,
    stage: impl FnOnce(checkpoint::Pending) -> JsonlResult<checkpoint::Staged>,
) -> JsonlResult<()> {
    let Some(_gate) = session.checkpoint_lock.try_lock() else {
        return Ok(());
    };
    let prepared = {
        let state = session.lock.lock();
        prepare(&state, false)?
            .map(|(pending, offset)| (pending, offset, state.checkpoint_generation))
    };
    let Some((pending, offset, generation)) = prepared else {
        return Ok(());
    };
    let staged = stage(pending)?;
    let mut state = session.lock.lock();
    
    
    if state.checkpoint_generation == generation {
        staged.publish()?;
        state.checkpoint_offset = offset;
    }
    Ok(())
}


pub(super) fn save(target: &Target, state: &mut SessionState, force: bool) -> JsonlResult<()> {
    match target {
        Target::V2 => {
            if state.failed {
                return Ok(());
            }
            if let Some((pending, offset)) = prepare(state, force)? {
                pending.stage()?.publish()?;
                state.checkpoint_offset = offset;
            }
            Ok(())
        }
        Target::V3(path) => save_state_v3(path, state, force),
    }
}

fn prepare(state: &SessionState, force: bool) -> JsonlResult<Option<(checkpoint::Pending, u64)>> {
    if state.failed || !state.file.supports_checkpoint() {
        return Ok(None);
    }
    let offset = state.file.position();
    
    
    if !should_save(offset, state.checkpoint_offset, force) {
        return Ok(None);
    }
    let directory = state.file.path().parent().expect("history directory");
    let index = &state.index;
    let legacy_path = directory.join("history.000000");
    let legacy = if legacy_path.exists() {
        Some(Position::capture(
            &legacy_path,
            std::fs::metadata(&legacy_path)?.len(),
        )?)
    } else {
        None
    };
    
    
    
    let visible: HashSet<&str> = index
        .order
        .values()
        .map(|object| object.object_id.as_str())
        .collect();
    
    
    
    
    let mut table: HashMap<String, StoredRef> = index
        .bodies
        .iter()
        .map(|(id, body)| {
            (
                id.clone(),
                StoredRef::Body {
                    o: body.offset,
                    n: body.len,
                },
            )
        })
        .collect();
    for (id, object) in &index.objects {
        if visible.contains(id.as_str()) || !index.bodies.contains_key(id) {
            
            
            table.insert(
                id.clone(),
                StoredRef::Inline {
                    body: object.as_ref(),
                },
            );
        }
    }
    let saved = Snapshot {
        schema: SCHEMA,
        session_id: index.head.session_id.clone(),
        
        
        position: Position::capture_log(state.file.path(), offset)?,
        legacy,
        index: index_data(
            index,
            table,
            index.receipts.iter().collect::<HashMap<_, _>>(),
        ),
    };
    Ok(Some((
        checkpoint::Pending::new_versioned(directory.join(FILE), &saved, cache::VERSION_POINTERS)?,
        offset,
    )))
}





fn index_data<O, R>(index: &SessionIndex, objects: O, receipts: R) -> IndexData<O, R> {
    IndexData {
        head: index.head.clone(),
        current_head_revision: index.current_head_revision,
        order: index
            .order
            .iter()
            .map(|(key, object)| (key.clone(), object.object_id.clone()))
            .collect(),
        identity: index
            .identity
            .iter()
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect(),
        first_revision: index
            .first_revision
            .iter()
            .map(|(k, v)| (k.clone(), *v))
            .collect(),
        birth_order: index
            .birth_order
            .iter()
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect(),
        objects,
        generation: index.generation,
        index_generation: index.index_generation,
        index_root: index.index_root.clone(),
        changes: index
            .changes
            .iter()
            .map(|(key, change)| (*key, change.clone()))
            .collect(),
        aux: index
            .aux
            .iter()
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect(),
        blobs: index.blobs.iter().cloned().collect(),
        metadata_scope: index.metadata_scope.clone(),
        metadata_generation: index.metadata_generation,
        receipts,
    }
}






pub(super) struct RestoredV3 {
    pub index: SessionIndex,
    
    pub coverage: Coverage,
    
    pub resumed: Option<Coverage>,
}








pub(super) fn load_v3(store: &V3Store, id: &str) -> Result<RestoredV3, V3Error> {
    load_v3_index(store, id, None)
}



pub(super) fn load_v3_owned(store: &Arc<V3Store>, id: &str) -> Result<RestoredV3, V3Error> {
    load_v3_index(store, id, Some(store))
}

fn load_v3_index(
    store: &V3Store,
    id: &str,
    owner: Option<&Arc<V3Store>>,
) -> Result<RestoredV3, V3Error> {
    
    
    let mut index = SessionIndex::empty(id);
    
    
    
    if let Some(owner) = owner {
        index.frame_reader = super::v3_bodies::V3BodyReader::open(owner, id);
    }
    
    
    let base_frames = super::fork_replay::for_each_base_frame(store, id, |frame| {
        if let Some(record) = frame.record {
            super::apply_record_at(
                &mut index,
                record,
                Some(Body {
                    offset: frame.offset,
                    len: frame.len,
                    log: frame.log,
                }),
            );
        }
        Ok(())
    })?;
    let covered = stream_tail(store, id, &mut index, 0)?;
    let frames = base_frames + u64::from(store.revision(id)?);
    Ok(RestoredV3 {
        index,
        coverage: Coverage { covered, frames },
        resumed: None,
    })
}














fn stream_tail(
    store: &V3Store,
    id: &str,
    index: &mut SessionIndex,
    start: u64,
) -> Result<u64, V3Error> {
    store.for_each_frame_from(id, start, |position, mut frame| {
        if !HISTORY_FRAME_KINDS.contains(&frame.t.as_str()) {
            return Ok(());
        }
        store.restore_frame(&mut frame)?;
        if let Some(record) = crate::storage::v3::project::record(&frame)? {
            
            
            let body = Body::own(position.offset, position.len);
            super::apply_record_at(index, record, Some(body));
        }
        Ok(())
    })
}







pub(super) fn rebuild_v3(_store: &V3Store, _id: &str) -> Result<bool, V3Error> {
    
    Ok(false)
}







fn save_session_v3(_session: &HistorySession, _path: &Path, _force: bool) -> JsonlResult<()> {
    
    Ok(())
}



fn save_state_v3(_path: &Path, _state: &mut SessionState, _force: bool) -> JsonlResult<()> {
    
    Ok(())
}



#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::jsonl::{file::AppendFile, record::Record};
    use serde_json::json;

    fn append(session: &HistorySession, value: serde_json::Value) {
        let record = Record::HistoryAux(super::super::AuxRecord::Set("test".into(), Some(value)));
        let mut state = session.lock.lock();
        state.file.commit(&[record.encode()]).unwrap();
        state
            .file
            .commit(&[Record::HistorySeal { c: 1 }.encode()])
            .unwrap();
        super::super::apply_record_at(&mut state.index, record, None);
    }

    fn setup() -> (std::path::PathBuf, Arc<HistorySession>) {
        let root =
            std::env::temp_dir().join(format!("synax-history-checkpoint-{}", uuid::Uuid::new_v4()));
        let session = Arc::new(HistorySession::open(&root, "s").unwrap());
        for _ in 0..5 {
            append(&session, json!("x".repeat(2 * 1024 * 1024)));
        }
        (root, session)
    }

    
    fn snapshot_fixture() -> (std::path::PathBuf, Arc<HistorySession>) {
        let root =
            std::env::temp_dir().join(format!("synax-history-snapshot-{}", uuid::Uuid::new_v4()));
        let session = Arc::new(HistorySession::open(&root, "s").unwrap());
        append(&session, json!("first"));
        (root, session)
    }

    fn save_now(session: &HistorySession) {
        let mut state = session.lock.lock();
        super::save(&Target::V2, &mut state, true).unwrap();
    }

    
    
    #[cfg(unix)]
    #[test]
    fn a_reopen_reuses_the_decoded_snapshot_without_reading_the_file() {
        use std::os::unix::fs::PermissionsExt;
        let (root, session) = snapshot_fixture();
        let directory = super::super::history_path(&root, "s").unwrap();
        save_now(&session);
        let (first, offset) = read(&directory, "s").unwrap();
        let path = directory.join(FILE);
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o000)).unwrap();
        
        
        let reopened = read(&directory, "s");
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
        let (second, second_offset) = reopened.expect("snapshot must come from the cache");
        assert_eq!(second_offset, offset);
        assert_eq!(second.head.object_id, first.head.object_id);
        assert_eq!(second.order.len(), first.order.len());
        assert_eq!(second.objects.len(), first.objects.len());
        drop(session);
        std::fs::remove_dir_all(root).unwrap();
    }

    
    
    #[test]
    fn a_replaced_checkpoint_is_decoded_again_instead_of_served_stale() {
        let (root, session) = snapshot_fixture();
        let directory = super::super::history_path(&root, "s").unwrap();
        save_now(&session);
        let (first, first_offset) = read(&directory, "s").unwrap();
        assert_eq!(first.aux.get("test"), Some(&Some(json!("first"))));
        append(&session, json!("second"));
        save_now(&session);
        let (second, second_offset) = read(&directory, "s").unwrap();
        assert_eq!(second.aux.get("test"), Some(&Some(json!("second"))));
        assert!(second_offset > first_offset);
        drop(session);
        std::fs::remove_dir_all(root).unwrap();
    }

    
    
    #[test]
    fn dropping_an_unchanged_session_keeps_its_checkpoint_page() {
        let (root, session) = snapshot_fixture();
        let directory = super::super::history_path(&root, "s").unwrap();
        save_now(&session);
        let path = directory.join(FILE);
        let before = std::fs::metadata(&path).unwrap();
        drop(session);
        let after = std::fs::metadata(&path).unwrap();
        assert_eq!(after.len(), before.len());
        assert_eq!(after.modified().unwrap(), before.modified().unwrap());
        std::fs::remove_dir_all(root).unwrap();
    }

    
    
    #[test]
    fn a_damaged_snapshot_is_not_revived_from_the_cache() {
        let (root, session) = snapshot_fixture();
        let directory = super::super::history_path(&root, "s").unwrap();
        save_now(&session);
        assert!(read(&directory, "s").is_some());
        let path = directory.join(FILE);
        let len = std::fs::metadata(&path).unwrap().len();
        std::fs::write(&path, vec![0xFFu8; len as usize]).unwrap();
        let file = std::fs::OpenOptions::new().write(true).open(&path).unwrap();
        file.set_times(
            std::fs::FileTimes::new()
                .set_modified(std::time::SystemTime::now() + std::time::Duration::from_secs(1)),
        )
        .unwrap();
        assert!(read(&directory, "s").is_none());
        drop(session);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn history_checkpoint_compression_allows_appends_and_replays_the_tail() {
        use std::{sync::mpsc, time::Duration};
        let (root, session) = setup();
        let offset = session.lock.lock().file.position();
        let (ready_tx, ready_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();
        let worker = {
            let session = session.clone();
            std::thread::spawn(move || {
                save_session_with(&session, |pending| {
                    assert!(session.lock.try_lock().is_some());
                    ready_tx.send(()).unwrap();
                    release_rx.recv_timeout(Duration::from_secs(10)).unwrap();
                    pending.stage()
                })
                .unwrap()
            })
        };
        ready_rx.recv_timeout(Duration::from_secs(10)).unwrap();
        assert!(session.lock.try_lock().is_some());
        append(&session, json!("newer"));
        save_session_with(&session, |_| panic!("must not queue a second full index")).unwrap();
        release_tx.send(()).unwrap();
        worker.join().unwrap();
        let directory = super::super::history_path(&root, "s").unwrap();
        let (mut index, saved) = read(&directory, "s").unwrap();
        assert_eq!(saved, offset);
        super::super::replay_into(&directory.join(HISTORY_FILE), &mut index, false, saved).unwrap();
        assert_eq!(index.aux.get("test").unwrap(), &Some(json!("newer")));
        drop(session);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn replacement_log_discards_inflight_checkpoint_without_advancing_its_offset() {
        let (root, session) = setup();
        let directory = super::super::history_path(&root, "s").unwrap();
        save_session_with(&session, |pending| {
            let staged = pending.stage()?;
            let path = directory.join("replacement");
            let mut replacement = AppendFile::open(&path)?;
            let record = Record::HistoryAux(super::super::AuxRecord::Set(
                "test".into(),
                Some(json!("replacement")),
            ));
            replacement.append(&record.encode())?;
            replacement.append(&Record::HistorySeal { c: 1 }.encode())?;
            replacement.sync()?;
            let destination = directory.join(HISTORY_FILE);
            std::fs::rename(&path, &destination)?;
            replacement.relocate(destination);
            let mut state = session.lock.lock();
            state.file = Box::new(crate::storage::session_log::V2SessionLog::from_append(
                replacement,
                directory.join("history.000000"),
            ));
            state.index = SessionIndex::empty("s");
            super::super::apply_record_at(&mut state.index, record, None);
            state.checkpoint_generation += 1;
            state.checkpoint_offset = 0;
            Ok(staged)
        })
        .unwrap();
        assert_eq!(session.lock.lock().checkpoint_offset, 0);
        assert!(!directory.join(FILE).exists());
        assert_eq!(std::fs::read_dir(&directory).unwrap().count(), 1);
        drop(session);
        let (index, _) = read(&directory, "s").unwrap();
        assert_eq!(index.aux.get("test").unwrap(), &Some(json!("replacement")));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn failed_history_checkpoint_remains_eligible_for_retry() {
        let (root, session) = setup();
        assert!(
            save_session_with(&session, |_| Err(std::io::Error::other(
                "injected checkpoint failure"
            )
            .into()))
            .is_err()
        );
        assert_eq!(session.lock.lock().checkpoint_offset, 0);
        save_session(&session).unwrap();
        {
            let state = session.lock.lock();
            assert_eq!(state.checkpoint_offset, state.file.position());
        }
        drop(session);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn automatic_snapshot_writes_are_amortized_linear() {
        let unit = 1024 * 1024;
        let mut previous = 0;
        let mut total = 0;
        for offset in (1..=1024).map(|n| n * unit) {
            if should_save(offset, previous, false) {
                total += offset;
                previous = offset;
            }
        }
        
        assert!(total < 2 * 1024 * unit);
        assert!(!should_save(previous, previous, true));
        assert!(should_save(previous + 1, previous, true));
    }

    

    use crate::storage::command::receipt_key;
    use crate::storage::jsonl::history::HistoryOps;
    use crate::storage::jsonl::history::ops::Engine;
    use crate::storage::jsonl::store::JsonlStore;
    use crate::storage::v3::{V3Layout, V3Store};
    use tempfile::TempDir;

    const V3_SESSION: &str = "s";

    
    
    struct Seed(u64);

    impl Seed {
        fn below(&mut self, bound: usize) -> usize {
            self.0 = self
                .0
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            ((self.0 >> 33) as usize) % bound.max(1)
        }
    }

    fn v3_message(id: &str, sequence: u64, content: &str) -> serde_json::Value {
        json!({
            "kind": "runtime.message",
            "value": {
                "id": id,
                "sessionId": V3_SESSION,
                "sequence": sequence,
                "content": content,
            }
        })
    }

    
    
    
    
    fn v3_pair(data: &Path) -> (Arc<JsonlStore>, Arc<V3Store>) {
        let layout = V3Layout::new(data);
        let jsonl = Arc::new(JsonlStore::open_lock_only(&layout.store_root()).unwrap());
        let store = Arc::new(V3Store::new(layout, jsonl.lock().clone()));
        (jsonl, store)
    }

    fn v3_ops(jsonl: &Arc<JsonlStore>, store: &Arc<V3Store>) -> HistoryOps {
        HistoryOps::with_engine(Arc::clone(jsonl), Engine::V3(Arc::clone(store)))
    }

    fn command(
        ops: &HistoryOps,
        request: &str,
        operation: &str,
        payload: &serde_json::Value,
    ) -> serde_json::Value {
        let bytes = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(ops.command_async(
                V3_SESSION.to_owned(),
                request.to_owned(),
                operation.to_owned(),
                serde_json::to_vec(payload).unwrap(),
            ))
            .unwrap_or_else(|error| panic!("{operation} failed: {error:?}"));
        serde_json::from_slice(&bytes).unwrap()
    }

    fn append_messages(ops: &HistoryOps, request: &str, messages: &[serde_json::Value]) {
        command(
            ops,
            request,
            "append_entities",
            &json!({ "objects": messages }),
        );
    }

    
    
    
    
    
    
    
    fn seed_v3(
        jsonl: &Arc<JsonlStore>,
        store: &Arc<V3Store>,
        total: usize,
        split: usize,
    ) -> (HistoryOps, Vec<u8>) {
        let layout = store.layout().clone();
        let ops = v3_ops(jsonl, store);
        let mut seed = Seed(0x5eed_1234);
        let mut sequence = 0u64;
        let mut checkpoint = Vec::new();
        for step in 0..total {
            let count = 1 + seed.below(3);
            let messages: Vec<_> = (0..count)
                .map(|_| {
                    sequence += 1;
                    let size = 16 + seed.below(2048);
                    v3_message(&format!("m-{sequence}"), sequence, &"x".repeat(size))
                })
                .collect();
            append_messages(&ops, &format!("req-{step}"), &messages);
            if step == split {
                let session = ops
                    .session_for_tests(V3_SESSION)
                    .expect("the command opened the session");
                let mut state = session.lock.lock();
                super::save(
                    &Target::V3(layout.history_ckpt_path(V3_SESSION).unwrap()),
                    &mut state,
                    true,
                )
                .unwrap();
                drop(state);
                checkpoint = std::fs::read(layout.history_ckpt_path(V3_SESSION).unwrap()).unwrap();
            }
        }
        
        
        ops.clear_cache_for_tests();
        (ops, checkpoint)
    }

    
    
    
    #[test]
    fn superseded_terminal_versions_stay_as_pointers_not_values() {
        let data = TempDir::new().expect("temp root");
        let (jsonl, store) = v3_pair(data.path());
        let ops = v3_ops(&jsonl, &store);
        const VERSIONS: usize = 64;
        for sequence in 0..VERSIONS {
            let value = json!({
                "id": "term-1",
                "sessionId": V3_SESSION,
                "projectId": "p",
                "outputTail": "x".repeat(2048),
                "outputSequence": sequence,
            });
            command(
                &ops,
                &format!("terminal-{sequence}"),
                "append_entities",
                &json!({ "objects": [{ "kind": "runtime.terminal", "value": value }] }),
            );
        }
        ops.clear_cache_for_tests();
        let index = super::load_v3_owned(&store, V3_SESSION)
            .expect("replay the frame log")
            .index;
        let inline: Vec<_> = index
            .objects
            .values()
            .filter(|object| object.value["id"] == json!("term-1"))
            .collect();
        assert_eq!(inline.len(), 1, "only the visible version stays inline");
        assert_eq!(
            inline[0].value["outputSequence"],
            json!(VERSIONS - 1),
            "the inline version is the newest"
        );
        assert!(
            index.bodies.len() >= VERSIONS,
            "every version keeps a pointer: {}",
            index.bodies.len()
        );
        let older = index
            .bodies
            .keys()
            .filter(|object_id| **object_id != inline[0].object_id)
            .filter_map(|object_id| index.object(object_id))
            .find(|object| object.value["id"] == json!("term-1"))
            .expect("an older terminal version resolves from its frame");
        assert!(
            older.value["outputSequence"].as_u64().unwrap_or(u64::MAX) < VERSIONS as u64 - 1,
            "the frame read returns that older version: {}",
            older.value
        );
    }

    
    
    
    
    fn fingerprint(index: &SessionIndex) -> serde_json::Value {
        fn sorted(pairs: impl Iterator<Item = serde_json::Value>) -> Vec<serde_json::Value> {
            let mut pairs: Vec<_> = pairs.collect();
            pairs.sort_by(|a, b| a[0].as_str().cmp(&b[0].as_str()));
            pairs
        }
        let mut blobs: Vec<String> = index.blobs.iter().cloned().collect();
        blobs.sort();
        json!({
            "head": index.head,
            "currentHeadRevision": index.current_head_revision,
            "indexRoot": index.index_root,
            "generation": index.generation,
            "indexGeneration": index.index_generation,
            "order": index
                .order
                .iter()
                .map(|(key, object)| json!([key, object.object_id]))
                .collect::<Vec<_>>(),
            "identity": sorted(index.identity.iter().map(|(k, v)| json!([k, v]))),
            "firstRevision": sorted(
                index.first_revision.iter().map(|(k, v)| json!([k, v])),
            ),
            "birthOrder": sorted(
                index.birth_order.iter().map(|(k, v)| json!([k, v])),
            ),
            "objects": sorted(
                index
                    .objects
                    .iter()
                    .map(|(id, object)| json!([id, serde_json::to_value(&**object).unwrap()])),
            ),
            "stepText": index
                .step_text
                .iter()
                .map(|((step, key), object)| json!([step, key, object.object_id]))
                .collect::<Vec<_>>(),
            "aux": index
                .aux
                .iter()
                .map(|(k, v)| json!([k, v]))
                .collect::<Vec<_>>(),
            "changes": index
                .changes
                .iter()
                .map(|((revision, offset), change)| {
                    json!([revision, offset, change.collection, change.object_id])
                })
                .collect::<Vec<_>>(),
            "blobs": blobs,
            "metadataScope": index.metadata_scope,
            "metadataGeneration": index.metadata_generation,
            "receipts": sorted(
                index
                    .receipts
                    .iter()
                    .map(|(key, receipt)| json!([key, receipt.identity, receipt.result])),
            ),
        })
    }

    
    fn page(index: &SessionIndex, limit: usize) -> Vec<serde_json::Value> {
        index
            .entity_keys("message")
            .take(limit)
            .map(|(key, object)| json!([key, object.object_id, object.value]))
            .collect()
    }

    
    
    
    #[test]
    #[ignore = "v3 has no checkpoints"]

    fn a_history_checkpoint_plus_the_tail_matches_a_full_replay() {
        let data = TempDir::new().expect("temp root");
        let (jsonl, store) = v3_pair(data.path());
        let layout = store.layout().clone();
        let path = layout.history_ckpt_path(V3_SESSION).unwrap();
        let (_ops, checkpoint) = seed_v3(&jsonl, &store, 12, 5);
        assert!(!checkpoint.is_empty(), "the split wrote a checkpoint");

        
        std::fs::remove_file(&path).unwrap();
        let full = super::load_v3(&store, V3_SESSION).expect("full replay");
        assert!(full.resumed.is_none());

        
        std::fs::write(&path, &checkpoint).unwrap();
        let split = super::load_v3(&store, V3_SESSION).expect("checkpoint replay");
        assert!(
            split
                .resumed
                .is_some_and(|resumed| resumed.covered < split.coverage.covered),
            "the checkpoint covered a strict prefix and the rest was streamed"
        );
        assert_eq!(fingerprint(&split.index), fingerprint(&full.index));
        assert_eq!(page(&split.index, 64), page(&full.index, 64));

        
        let key = receipt_key(V3_SESSION, "req-1");
        let receipt = full.index.receipts.get(&key).expect("the append receipt");
        let replayed = split.index.receipts.get(&key).expect("replayed receipt");
        assert_eq!(replayed.identity, receipt.identity);
        assert_eq!(replayed.result, receipt.result);

        
        let opened = HistorySession::open_v3(&store, V3_SESSION).expect("open");
        assert_eq!(fingerprint(&opened.read()), fingerprint(&full.index));
    }

    
    
    #[test]
    #[ignore = "v3 has no checkpoints"]

    fn closing_a_v3_session_writes_the_checkpoint_the_next_open_uses() {
        let data = TempDir::new().expect("temp root");
        let (jsonl, store) = v3_pair(data.path());
        let layout = store.layout().clone();
        let path = layout.history_ckpt_path(V3_SESSION).unwrap();
        
        let (_ops, forced) = seed_v3(&jsonl, &store, 4, usize::MAX);
        assert!(forced.is_empty());
        assert!(path.is_file(), "the close wrote a checkpoint");

        let opened = super::load_v3(&store, V3_SESSION).expect("open");
        assert!(
            opened.resumed.is_some(),
            "the open resumed from the checkpoint"
        );
        assert!(!page(&opened.index, 64).is_empty(), "the page came through");
        let session = HistorySession::open_v3(&store, V3_SESSION).expect("session");
        assert_eq!(fingerprint(&session.read()), fingerprint(&opened.index));
    }

}
