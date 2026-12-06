




















use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use parking_lot::Mutex;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::storage::jsonl::lock::StoreLock;
use crate::storage::jsonl::portable_io::sync_directory;
use crate::storage::jsonl::session::list_row_from_records;
use crate::storage::jsonl::store::list_projection;
use crate::storage::jsonl::{assets, layout as v2_layout};

use super::compat::V2JsonlSource;
use super::layout::{
    READONLY_LOCK_FILE, SESSIONS_DIR, SIDECAR_DIR, UPGRADED_MARKER_FILE, V2_ROOT_NAME,
};
use super::session::V3Store;
use super::{
    BlobId, Root, SessionMeta, V2Export, V3Error, V3Layout, V3Result, V3StoreApi,
    is_blob_ref,
};


pub const IMPORTED_FILE: &str = "imported.json";

pub const IMPORTED_FROM: &str = "importedFrom";

pub const IMPORT_FAILED: &str = "importFailed";

pub const FAILED_KIND: &str = "import_failed";








pub const NO_ROW_REV: &str = "noRowRev";







pub fn default_workers() -> usize {
    std::env::var("SYNAX_IMPORT_WORKERS")
        .ok()
        .and_then(|value| value.trim().parse::<usize>().ok())
        .filter(|workers| *workers > 0)
        .unwrap_or_else(|| {
            std::thread::available_parallelism()
                .map(|parallelism| parallelism.get())
                .unwrap_or(4)
                .clamp(1, 16)
        })
}

const SAMPLE_OBJECTS: usize = 32;

const STAGING_PREFIX: &str = ".import-";

const REPLACED_PREFIX: &str = ".replaced-";


pub const COPIES_KEPT_SECS: i64 = 30 * 24 * 60 * 60;


#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ConvertReport {
    pub frames: usize,
    
    pub bytes_in: u64,
    
    pub bytes_out: u64,
}


#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImportFailure {
    pub id: String,
    pub error: String,
}


#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ImportOutcome {
    
    pub sessions: usize,
    
    pub skipped: usize,
    
    
    pub converted: Vec<String>,
    pub failed: Vec<ImportFailure>,
    pub bytes: u64,
    pub ms: u64,
}

impl ImportOutcome {
    
    pub fn json(&self) -> Value {
        serde_json::json!({
            "sessions": self.sessions,
            "failed": self.failed.len(),
            "bytes": self.bytes,
            "ms": self.ms,
        })
    }
}


#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImportedRecord {
    
    pub source: String,
    pub at: i64,
    pub sessions: usize,
    #[serde(default)]
    pub failed: Vec<ImportFailure>,
    
    
    
    
    
    
    #[serde(
        default,
        rename = "copiesKeptUntil",
        alias = "copies_kept_until",
        skip_serializing_if = "Option::is_none"
    )]
    pub copies_kept_until: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportActivity {
    stage: &'static str,
    processed: usize,
    total: Option<usize>,
    #[serde(skip)]
    started: Instant,
    #[serde(skip)]
    session_started: Instant,
}

impl ImportProgress {
    fn stage(&self, id: &str, stage: &'static str, total: Option<usize>) {
        let now = Instant::now();
        let previous = {
            let mut active = self.active.lock();
            let session_started = active.get(id).map_or(now, |item| item.session_started);
            active.insert(id.to_owned(), ImportActivity {
                stage,
                processed: 0,
                total,
                started: now,
                session_started,
            })
        };
        Self::log_stage(id, previous);
    }

    fn processed(&self, id: &str, count: usize) {
        if let Some(activity) = self.active.lock().get_mut(id) {
            activity.processed = activity.processed.max(count);
        }
    }

    fn clear_activity(&self, id: &str) {
        let previous = self.active.lock().remove(id);
        Self::log_stage(id, previous);
    }

    fn log_stage(id: &str, activity: Option<ImportActivity>) {
        if let Some(activity) = activity {
            let elapsed = activity.started.elapsed();
            if elapsed.as_secs() >= 1 {
                tracing::info!(
                    event = "storage.import_stage",
                    session_id = id,
                    stage = activity.stage,
                    processed = activity.processed,
                    ms = elapsed.as_millis() as u64,
                    "v2 import stage finished"
                );
            }
        }
    }
}





#[derive(Debug)]
pub struct ImportProgress {
    total: AtomicUsize,
    done: AtomicUsize,
    failed: AtomicUsize,
    importing: AtomicBool,
    active: Mutex<BTreeMap<String, ImportActivity>>,
}

impl Default for ImportProgress {
    fn default() -> Self {
        Self {
            total: AtomicUsize::new(0),
            done: AtomicUsize::new(0),
            failed: AtomicUsize::new(0),
            importing: AtomicBool::new(false),
            active: Mutex::default(),
        }
    }
}

impl ImportProgress {
    
    pub fn importing() -> Self {
        Self {
            importing: AtomicBool::new(true),
            ..Self::default()
        }
    }

    pub fn set_total(&self, total: usize) {
        self.total.store(total, Ordering::Release);
    }

    pub fn note_converted(&self) {
        self.done.fetch_add(1, Ordering::Release);
    }

    pub fn note_skipped(&self) {
        self.done.fetch_add(1, Ordering::Release);
    }

    pub fn note_failed(&self) {
        self.failed.fetch_add(1, Ordering::AcqRel);
        self.done.fetch_add(1, Ordering::Release);
    }

    
    
    pub fn finish(&self) {
        self.importing.store(false, Ordering::Release);
    }

    pub fn is_importing(&self) -> bool {
        self.importing.load(Ordering::Acquire)
    }

    
    pub fn status(&self) -> Value {
        let active = self.active.lock();
        let activity = active.values().min_by_key(|item| item.session_started);
        let mut snapshot = serde_json::json!({
            "phase": if self.is_importing() { "importing" } else { "ready" },
            "done": self.done.load(Ordering::Acquire),
            "total": self.total.load(Ordering::Acquire),
            "failed": self.failed.load(Ordering::Acquire),
        });
        if let Some(activity) = activity {
            snapshot["activity"] = serde_json::json!(activity);
        }
        snapshot
    }
}


pub fn imported_path(layout: &V3Layout) -> PathBuf {
    layout.sidecar().join(IMPORTED_FILE)
}



pub fn imported(layout: &V3Layout) -> Option<ImportedRecord> {
    let bytes = fs::read(imported_path(layout)).ok()?;
    serde_json::from_slice(&bytes).ok()
}




pub fn source_root(layout: &V3Layout) -> Option<PathBuf> {
    let in_place = layout.sidecar().join("jsonl");
    if in_place.join(SESSIONS_DIR).is_dir() {
        return Some(in_place);
    }
    let sibling = layout
        .root()
        .parent()?
        .join(V2_ROOT_NAME)
        .join(SIDECAR_DIR)
        .join("jsonl");
    sibling.join(SESSIONS_DIR).is_dir().then_some(sibling)
}




pub fn mark_imported(layout: &V3Layout, record: &ImportedRecord) -> V3Result<()> {
    write_atomic_json(&imported_path(layout), &serde_json::to_value(record)?)
}





fn write_atomic_json(path: &Path, value: &Value) -> V3Result<()> {
    let parent = path.parent().ok_or_else(|| {
        V3Error::Corrupt(format!("marker path has no parent: {}", path.display()))
    })?;
    fs::create_dir_all(parent)?;
    let bytes = serde_json::to_vec(value)?;
    let staging = parent.join(format!(
        ".{}.{}.tmp",
        path.file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default(),
        uuid::Uuid::new_v4()
    ));
    let published = (|| -> V3Result<()> {
        {
            use std::io::Write;
            let mut file = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&staging)?;
            file.write_all(&bytes)?;
            file.sync_all()?;
        }
        fs::rename(&staging, path)?;
        sync_directory(parent)?;
        Ok(())
    })();
    if published.is_err() {
        let _ = fs::remove_file(&staging);
    }
    published
}







pub fn freeze_v2_root(layout: &V3Layout) -> V3Result<()> {
    let Some(home) = layout.root().parent() else {
        return Ok(());
    };
    let v2 = home.join(V2_ROOT_NAME);
    if !v2.is_dir() {
        
        return Ok(());
    }
    let at = now();
    
    
    write_atomic_json(
        &v2.join(READONLY_LOCK_FILE),
        &serde_json::json!({
            "pid": std::process::id(),
            "version": env!("CARGO_PKG_VERSION"),
            "at": at,
        }),
    )?;
    let marker = v2.join(UPGRADED_MARKER_FILE);
    if !marker.is_file() {
        write_atomic_json(
            &marker,
            &serde_json::json!({
                "at": at,
                "root": layout.root().display().to_string(),
            }),
        )?;
    }
    Ok(())
}










pub fn convert_one(
    source: &V2JsonlSource,
    store: &V3Store,
    staged: &V3Store,
    id: &str,
) -> V3Result<ConvertReport> {
    convert(source, store, staged, id, None, None)
}








pub fn replace_one(
    source: &V2JsonlSource,
    store: &V3Store,
    staged: &V3Store,
    id: &str,
) -> V3Result<ConvertReport> {
    convert(source, store, staged, id, Some(REPLACED_PREFIX), None)
}

fn convert(
    source: &V2JsonlSource,
    store: &V3Store,
    staged: &V3Store,
    id: &str,
    replace: Option<&str>,
    progress: Option<&ImportProgress>,
) -> V3Result<ConvertReport> {
    let staging = staged.layout().session_dir(id)?;
    
    
    
    
    staged.release_writer(id);
    remove_dir_if_present(&staging)?;
    let track = |stage, total| {
        if let Some(progress) = progress {
            progress.stage(id, stage, total);
        }
    };
    track("reading", None);
    let mut export = source.export_with_progress(id, |records| {
        if let Some(progress) = progress {
            progress.processed(id, records);
        }
    })?;
    track("payloads", Some(export.assets.len() + export.blobs.len()));
    for (index, (digest, bytes)) in export.assets.iter().enumerate() {
        write_asset(store.layout(), digest, bytes)?;
        if let Some(progress) = progress {
            progress.processed(id, index + 1);
        }
    }
    write_payloads(store, id, &export, progress)?;
    export.assets.clear();
    export.blobs.clear();

    
    
    let expected = if progress.is_none() {
        Some(super::project::ReplayState::of(&source.index(id)?))
    } else {
        None
    };
    track("writing", Some(export.frames.len()));
    staged.append_with_progress(id, &export.frames, |encoded| {
        if let Some(progress) = progress {
            progress.processed(id, encoded);
        }
    })?;
    track("verifying", Some(export.frames.len()));
    verify_and_publish_meta(source, store, staged, &export, expected.as_ref(), progress)?;
    track("publishing", None);
    let report = ConvertReport {
        frames: export.frames.len(),
        bytes_in: export.bytes,
        ..ConvertReport::default()
    };
    let final_dir = store.layout().session_dir(id)?;
    publish(&staging, &final_dir, replace)?;
    Ok(ConvertReport {
        bytes_out: directory_bytes(&final_dir).unwrap_or_default(),
        ..report
    })
}


fn write_payloads(
    store: &V3Store,
    id: &str,
    export: &V2Export,
    progress: Option<&ImportProgress>,
) -> V3Result<()> {
    let completed = AtomicUsize::new(export.assets.len());
    let write = |(blob, bytes): &(BlobId, Vec<u8>)| {
        let written = store.put_blob(bytes)?;
        if written != *blob {
            return Err(V3Error::Corrupt(format!("{id}: payload {blob} hashes to {written}")));
        }
        if let Some(progress) = progress {
            let count = completed.fetch_add(1, Ordering::Relaxed) + 1;
            if count.is_multiple_of(64) || count == export.assets.len() + export.blobs.len() {
                progress.processed(id, count);
            }
        }
        Ok(())
    };
    
    
    if export.blobs.len() >= 64 && rayon::current_thread_index().is_some() {
        export.blobs.par_iter().with_min_len(16).try_for_each(write)?;
    } else {
        export.blobs.iter().try_for_each(write)?;
    }
    if !export.blobs.is_empty() {
        store.seal_payloads()?;
    }
    Ok(())
}



fn publish_meta(
    source: &V2JsonlSource,
    staged: &V3Store,
    export: &V2Export,
    projected: Option<Value>,
) -> V3Result<SessionMeta> {
    let id = &export.id;
    let mut meta = staged.meta(id)?.unwrap_or_else(|| SessionMeta::new(id));
    let rev = meta.rev;
    
    
    
    
    let row = projected.or_else(|| {
        export
            .frames
            .is_empty()
            .then(|| source.summary_row(id))
            .flatten()
            .filter(Value::is_object)
    });
    if let Some(row) = &row {
        meta.row = Some(serde_json::value::to_raw_value(row)?);
        meta.row_rev = rev;
    }
    
    
    meta.root = export.meta.root.or(Some(Root::V2));
    meta.head = export.meta.head.clone().or(meta.head);
    meta.created_at = export.meta.created_at.or(meta.created_at);
    meta.updated_at = export.meta.updated_at.or(meta.updated_at);
    meta.title = export.meta.title.clone().or(meta.title);
    for (key, value) in &export.meta.extra {
        meta.extra.insert(key.clone(), value.clone());
    }
    meta.extra.insert(
        IMPORTED_FROM.to_owned(),
        Value::String(source.root().display().to_string()),
    );
    meta.extra.remove(IMPORT_FAILED);
    
    
    
    if row.is_none() {
        meta.extra.insert(NO_ROW_REV.to_owned(), Value::from(rev));
    } else {
        meta.extra.remove(NO_ROW_REV);
    }
    staged.write_meta(&meta)?;
    super::row_cache::read(staged.layout(), id)?
        .ok_or_else(|| V3Error::NotVerified(format!("{id}: meta.json vanished after its write")))
}


fn verify_and_publish_meta(
    source: &V2JsonlSource,
    store: &V3Store,
    staged: &V3Store,
    export: &V2Export,
    expected: Option<&super::project::ReplayState>,
    progress: Option<&ImportProgress>,
) -> V3Result<()> {
    
    
    
    let id = &export.id;
    let mut history = expected.map(|_| crate::storage::jsonl::history::SessionIndex::empty(id));
    let mut runtime = Vec::new();
    let frame_count = export.frames.len();
    let sample_step = frame_count.div_ceil(SAMPLE_OBJECTS).max(1);
    let mut seen = 0usize;
    staged.for_each_frame_from(id, 0, |_, mut frame| {
        if export.frames.get(seen) != Some(&frame) {
            return Err(V3Error::NotVerified(format!("{id}: frame {seen} does not round-trip")));
        }
        if seen.is_multiple_of(sample_step) {
            hash_markers(store, &frame.value)?;
        }
        if frame.t.starts_with(super::runtime_store::RECORD_FRAME_PREFIX) {
            store.restore_frame(&mut frame)?;
            runtime.push(super::runtime_store::record_of(&frame)
                .map_err(|error| V3Error::Corrupt(format!("{id}: runtime record: {error}")))?);
        } else if let Some(history) = &mut history {
            store.restore_frame(&mut frame)?;
            super::project::apply_frame(history, &frame)?;
        }
        seen += 1;
        if (seen.is_multiple_of(1024) || seen == frame_count)
            && let Some(progress) = progress
        {
            progress.processed(id, seen);
        }
        Ok(())
    })?;
    if seen != frame_count {
        return Err(V3Error::NotVerified(format!("{id}: log has {seen} frames, source has {frame_count}")));
    }
    if let Some(progress) = progress {
        progress.stage(id, "projecting", None);
    }
    let row = list_row_from_records(&staged.layout().stand_in(), id, &runtime)
        .map_err(|error| V3Error::Corrupt(format!("{id}: list row: {error}")))?;
    let projected = row.h.is_object().then(|| list_projection::summary(&row.h));
    let meta = publish_meta(source, staged, export, projected.clone())?;
    
    if meta.rev != export.meta.rev || meta.head != export.meta.head {
        return Err(V3Error::NotVerified(format!(
            "{id}: head rev {} != source rev {}",
            meta.rev, export.meta.rev
        )));
    }
    if let (Some(mut history), Some(expected)) = (history, expected) {
        super::project::finish_head(&mut history, &meta);
        let state = super::project::ReplayState::of(&history);
        if let Some(field) = state.difference(expected) {
            return Err(V3Error::NotVerified(format!(
                "{id}: replay differs from the v2 log at {field} (only_v3={:?} only_v2={:?})",
                state.order_gap(expected),
                expected.order_gap(&state)
            )));
        }
    }
    
    
    
    
    
    match (projected, source.summary_row(id)) {
        (Some(projected), Some(published)) => {
            if let Some(field) = row_difference(&published, &projected) {
                return Err(V3Error::NotVerified(format!(
                    "{id}: converted list row differs from the v2 list-summary at {field:?}"
                )));
            }
        }
        (None, Some(published)) if export.frames.is_empty() => {
            
            
            
            
            
            let served = meta
                .row
                .as_deref()
                .and_then(|raw| serde_json::from_str::<Value>(raw.get()).ok());
            if served
                .as_ref()
                .is_none_or(|served| row_difference(&published, served).is_some())
            {
                return Err(V3Error::NotVerified(format!(
                    "{id}: the v2 list row of an empty session was not carried over"
                )));
            }
        }
        (None, Some(_)) => {
            return Err(V3Error::NotVerified(format!(
                "{id}: the v2 root published a list row the conversion does not project"
            )));
        }
        _ => {}
    }
    Ok(())
}






fn row_difference(published: &Value, projected: &Value) -> Option<String> {
    let (Some(published), Some(projected)) = (published.as_object(), projected.as_object()) else {
        return Some("row".to_owned());
    };
    let mut keys: BTreeSet<&str> = published.keys().map(String::as_str).collect();
    keys.extend(projected.keys().map(String::as_str));
    for key in keys {
        if key == "unavailable" {
            continue;
        }
        if published.get(key) != projected.get(key) {
            return Some(key.to_owned());
        }
    }
    None
}


fn hash_markers(store: &V3Store, value: &Value) -> V3Result<()> {
    if let Some(raw) = is_blob_ref(value) {
        let id = BlobId::parse(raw)?;
        let bytes = store.blob(&id)?;
        if BlobId::of(&bytes) != id {
            return Err(V3Error::NotVerified(format!(
                "payload {id} does not hash to its address"
            )));
        }
        return Ok(());
    }
    match value {
        Value::Array(items) => {
            for item in items {
                hash_markers(store, item)?;
            }
        }
        Value::Object(map) => {
            for child in map.values() {
                hash_markers(store, child)?;
            }
        }
        _ => {}
    }
    Ok(())
}


fn write_asset(layout: &V3Layout, digest: &str, bytes: &[u8]) -> V3Result<()> {
    let written = assets::put(&layout.stand_in(), bytes)
        .map_err(|error| V3Error::Corrupt(format!("asset {digest}: {error}")))?;
    if written != digest {
        return Err(V3Error::Corrupt(format!(
            "asset digest mismatch: a delta references {digest}, its bytes hash to {written}"
        )));
    }
    Ok(())
}





fn publish(staging: &Path, final_dir: &Path, replace: Option<&str>) -> V3Result<()> {
    let shard = final_dir.parent().ok_or_else(|| {
        V3Error::Corrupt(format!(
            "session path has no shard: {}",
            final_dir.display()
        ))
    })?;
    fs::create_dir_all(shard)?;
    let aside = match replace {
        Some(prefix) if final_dir.exists() => {
            let aside = shard.join(format!(
                "{prefix}{}-{}",
                final_dir
                    .file_name()
                    .map(|name| name.to_string_lossy().into_owned())
                    .unwrap_or_default(),
                uuid::Uuid::new_v4()
            ));
            fs::rename(final_dir, &aside)?;
            Some(aside)
        }
        _ => None,
    };
    match fs::rename(staging, final_dir) {
        Ok(()) => {
            if let Some(aside) = aside {
                remove_dir_if_present(&aside)?;
            }
            sync_directory(shard)?;
            Ok(())
        }
        Err(error) => {
            
            
            if let Some(aside) = aside {
                let _ = fs::rename(&aside, final_dir);
            }
            Err(error.into())
        }
    }
}

fn remove_dir_if_present(path: &Path) -> V3Result<()> {
    match fs::remove_dir_all(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.into()),
    }
}







fn discard_staging(layout: &V3Layout) -> V3Result<()> {
    let sessions = layout.sessions();
    let entries = match fs::read_dir(&sessions) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.into()),
    };
    for entry in entries {
        let entry = entry?;
        if !entry.file_type()?.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if is_staging_name(&name) {
            remove_dir_if_present(&entry.path())?;
            continue;
        }
        for child in fs::read_dir(entry.path())? {
            let child = child?;
            if is_staging_name(&child.file_name().to_string_lossy()) {
                remove_dir_if_present(&child.path())?;
            }
        }
    }
    Ok(())
}

fn is_staging_name(name: &str) -> bool {
    name.starts_with(STAGING_PREFIX) || name.starts_with(REPLACED_PREFIX)
}












pub fn recover_interrupted_swaps(layout: &V3Layout) -> V3Result<()> {
    let sessions = layout.sessions();
    let shards = match fs::read_dir(&sessions) {
        Ok(shards) => shards,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.into()),
    };
    for shard in shards {
        let shard = shard?;
        if !shard.file_type()?.is_dir() {
            continue;
        }
        for entry in fs::read_dir(shard.path())? {
            let entry = entry?;
            if !entry.file_type()?.is_dir() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            let Some(id) = replaced_id(&name) else {
                continue;
            };
            let Ok(final_dir) = layout.session_dir(id) else {
                continue;
            };
            if final_dir.exists() {
                
                
                remove_dir_if_present(&entry.path())?;
                continue;
            }
            tracing::warn!(
                event = "storage.replaced_session_recovered",
                session_id = %id,
                aside = %name,
                "a replacement was interrupted before its second rename; moving the aside back"
            );
            fs::rename(entry.path(), &final_dir)?;
            sync_directory(&shard.path())?;
        }
    }
    Ok(())
}





fn replaced_id(name: &str) -> Option<&str> {
    const UUID_LEN: usize = 36;
    let rest = name.strip_prefix(REPLACED_PREFIX)?;
    if rest.len() <= UUID_LEN + 1 {
        return None;
    }
    
    let (id, tail) = rest.split_at(rest.len() - UUID_LEN - 1);
    let uuid = tail.strip_prefix('-')?;
    let looks_like_uuid = uuid.len() == UUID_LEN
        && uuid.bytes().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => byte == b'-',
            _ => byte.is_ascii_hexdigit(),
        });
    (looks_like_uuid && !id.is_empty()).then_some(id)
}



pub fn dry_run(layout: &V3Layout, source: &V2JsonlSource) -> V3Result<(usize, u64)> {
    let mut sessions = 0usize;
    let mut bytes = 0u64;
    for id in source.ids()? {
        
        
        
        if layout
            .meta_path(&id)
            .map(|path| path.is_file())
            .unwrap_or(false)
        {
            continue;
        }
        sessions += 1;
        if let Ok(directory) = v2_layout::session_dir(source.root(), &id) {
            bytes += directory_bytes(&directory).unwrap_or_default();
        }
    }
    Ok((sessions, bytes))
}






fn next_session(queue: &Mutex<VecDeque<(String, bool)>>) -> Option<(String, bool)> {
    queue.lock().pop_front()
}








#[cfg(test)]
mod probe {
    use std::path::{Path, PathBuf};
    use std::sync::Mutex;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;

    static ARMED: Mutex<Option<(PathBuf, u64)>> = Mutex::new(None);
    static ACTIVE: AtomicUsize = AtomicUsize::new(0);
    static PEAK: AtomicUsize = AtomicUsize::new(0);

    
    pub struct Armed;

    pub fn arm(root: &Path, hold_ms: u64) -> Armed {
        *ARMED.lock().expect("probe lock") = Some((root.to_path_buf(), hold_ms));
        ACTIVE.store(0, Ordering::SeqCst);
        PEAK.store(0, Ordering::SeqCst);
        Armed
    }

    
    pub fn peak() -> usize {
        PEAK.load(Ordering::SeqCst)
    }

    impl Drop for Armed {
        fn drop(&mut self) {
            *ARMED.lock().expect("probe lock") = None;
        }
    }

    
    pub fn enter(root: &Path) -> Option<Guard> {
        let hold = {
            let armed = ARMED.lock().expect("probe lock");
            match armed.as_ref() {
                Some((armed_root, hold_ms)) if armed_root == root => *hold_ms,
                _ => return None,
            }
        };
        let now = ACTIVE.fetch_add(1, Ordering::SeqCst) + 1;
        PEAK.fetch_max(now, Ordering::SeqCst);
        if hold > 0 {
            std::thread::sleep(Duration::from_millis(hold));
        }
        Some(Guard)
    }

    pub struct Guard;

    impl Drop for Guard {
        fn drop(&mut self) {
            ACTIVE.fetch_sub(1, Ordering::SeqCst);
        }
    }
}






pub fn run(
    store: &V3Store,
    source: &V2JsonlSource,
    lock: Arc<StoreLock>,
    workers: usize,
    progress: &ImportProgress,
) -> V3Result<ImportOutcome> {
    let started = Instant::now();
    let layout = store.layout().clone();
    
    
    
    let mut ids = source.ids()?;
    progress.set_total(ids.len());
    layout.prepare()?;
    
    recover_interrupted_swaps(&layout)?;
    discard_staging(&layout)?;
    
    
    
    
    
    ids.sort_by_cached_key(|id| {
        let bytes = v2_layout::session_dir(source.root(), id)
            .ok()
            .map(|directory| directory_bytes(&directory).unwrap_or_default())
            .unwrap_or_default();
        std::cmp::Reverse(bytes)
    });
    let mut outcome = ImportOutcome::default();
    
    
    
    let mut queue = VecDeque::new();
    for id in ids {
        
        
        
        
        
        
        
        let exists = layout
            .session_dir(&id)
            .map(|directory| directory.is_dir())
            .unwrap_or(false);
        match store.meta(&id) {
            Ok(Some(meta)) if is_failed_row(&meta) => {
                
                
                
                
                
                
                queue.push_back((id, true));
            }
            Ok(Some(meta)) => {
                
                
                if meta.extra.get(IMPORTED_FROM).and_then(Value::as_str)
                    != Some(source.root().to_string_lossy().as_ref())
                {
                    tracing::debug!(
                        event = "storage.import_foreign_meta",
                        session_id = %id,
                        "session already exists in the v3 root under another source; keeping it"
                    );
                }
                outcome.skipped += 1;
                progress.note_skipped();
            }
            Ok(None) => queue.push_back((id, exists)),
            Err(error) => {
                tracing::warn!(
                    event = "storage.import_meta_unreadable",
                    session_id = %id,
                    existing_directory = exists,
                    error = %error,
                    "session metadata could not be read; converting it again"
                );
                queue.push_back((id, exists));
            }
        }
    }
    let queue = Mutex::new(queue);
    let failures = Mutex::new(Vec::new());
    let converted_ids = Mutex::new(Vec::new());
    let layout_ref = &layout;
    let bytes = AtomicU64::new(0);
    let converted = AtomicUsize::new(0);
    let workers = workers.max(1);
    let pool = rayon::ThreadPoolBuilder::new()
        .num_threads(workers)
        .build()
        .map_err(std::io::Error::other)?;
    pool.scope(|scope| {
        for worker in 0..workers {
            let queue = &queue;
            let failures = &failures;
            let converted_ids = &converted_ids;
            let bytes = &bytes;
            let converted = &converted;
            let lock = Arc::clone(&lock);
            scope.spawn(move |_| {
                let staging_root = layout_ref
                    .sessions()
                    .join(format!("{STAGING_PREFIX}{worker}"));
                
                
                
                
                let staged = V3Store::new(layout_ref.staged(&staging_root), lock);
                
                
                
                
                
                while let Some((id, replace)) = next_session(&queue) {
                    
                    
                    
                    let session_started = Instant::now();
                    let result = {
                        #[cfg(test)]
                        let _probe = probe::enter(layout_ref.root());
                        convert(
                            source, store, &staged, &id,
                            replace.then_some(REPLACED_PREFIX), Some(progress),
                        )
                    };
                    progress.clear_activity(&id);
                    match result {
                        Ok(report) => {
                            converted.fetch_add(1, Ordering::Relaxed);
                            bytes.fetch_add(report.bytes_in, Ordering::Relaxed);
                            tracing::info!(
                                event = "storage.import_session",
                                session_id = %id,
                                frames = report.frames,
                                bytes = report.bytes_in,
                                ms = session_started.elapsed().as_millis() as u64,
                                "converted one v2 session"
                            );
                            converted_ids.lock().push(id.clone());
                            progress.note_converted();
                        }
                        Err(error) => {
                            tracing::warn!(
                                event = "storage.import_session_failed",
                                session_id = %id,
                                error = %error,
                                "v2 session could not be converted; it is listed as import_failed"
                            );
                            
                            
                            if let Ok(path) = staged.layout().session_dir(&id) {
                                let _ = remove_dir_if_present(&path);
                            }
                            write_failed_row(store, layout_ref, source, &id, &error);
                            failures.lock().push(ImportFailure {
                                id,
                                error: error.to_string(),
                            });
                            progress.note_failed();
                        }
                    }
                }
            });
        }
    });
    
    
    discard_staging(&layout)?;
    outcome.sessions = converted.load(Ordering::Relaxed);
    outcome.bytes = bytes.load(Ordering::Relaxed);
    outcome.converted = converted_ids.into_inner();
    outcome.failed = failures.into_inner();
    outcome.ms = started.elapsed().as_millis() as u64;
    
    
    
    
    
    let previous = imported(&layout);
    let record = ImportedRecord {
        source: source.root().display().to_string(),
        at: now(),
        sessions: previous.as_ref().map(|p| p.sessions).unwrap_or_default() + outcome.sessions,
        failed: outcome.failed.clone(),
        copies_kept_until: previous.and_then(|p| p.copies_kept_until),
    };
    mark_imported(&layout, &record)?;
    
    
    
    
    if let Err(error) = note_kept_copies(&layout) {
        tracing::warn!(
            event = "storage.import_copies_marker_failed",
            error = %error,
            "could not record when the session copies become deletable"
        );
    }
    tracing::info!(
        event = "storage.import_pass",
        sessions = outcome.sessions,
        skipped = outcome.skipped,
        failed = outcome.failed.len(),
        bytes = outcome.bytes,
        ms = outcome.ms,
        "Converted v2 sessions into the v3 root"
    );
    Ok(outcome)
}







fn write_failed_row(
    store: &V3Store,
    layout: &V3Layout,
    source: &V2JsonlSource,
    id: &str,
    error: &V3Error,
) {
    
    
    
    
    
    
    let refresh_placeholder = store
        .meta(id)
        .map(|meta| meta.is_some_and(|meta| is_failed_row(&meta)))
        .unwrap_or(false);
    let has_marker = layout
        .meta_path(id)
        .map(|path| path.is_file())
        .unwrap_or(false);
    if has_marker && !refresh_placeholder {
        tracing::warn!(
            event = "storage.import_failed_row_kept",
            session_id = %id,
            error = %error,
            "the session has a meta.json this pass did not write; keeping it instead of listing import_failed"
        );
        return;
    }
    let mut row = failed_row(source, layout, id);
    if !row.is_object() {
        row = serde_json::json!({ "id": id });
    }
    if let Some(object) = row.as_object_mut() {
        object.insert(
            "unavailable".into(),
            serde_json::json!({ "kind": FAILED_KIND }),
        );
    }
    let mut extra = Map::new();
    extra.insert(
        IMPORTED_FROM.to_owned(),
        Value::String(source.root().display().to_string()),
    );
    extra.insert(
        IMPORT_FAILED.to_owned(),
        serde_json::json!({ "error": error.to_string(), "at": now() }),
    );
    let Ok(raw) = serde_json::value::to_raw_value(&row) else {
        return;
    };
    let meta = SessionMeta {
        id: id.to_owned(),
        rev: 0,
        head: None,
        root: Some(Root::V2),
        created_at: row_text(&row, "createdAt").as_deref().and_then(iso_millis),
        updated_at: row_text(&row, "updatedAt").as_deref().and_then(iso_millis),
        title: row_text(&row, "title"),
        row: Some(raw),
        
        
        row_rev: 0,
        
        covered: None,
        commits: None,
        rev_at_covered: None,
        extra,
    };
    if let Err(error) = store.write_meta(&meta) {
        tracing::warn!(
            event = "storage.import_failed_row_write",
            session_id = %id,
            error = %error,
            "failed session could not be listed as import_failed"
        );
    }
}






fn is_failed_row(meta: &SessionMeta) -> bool {
    meta.extra.contains_key(IMPORT_FAILED) && meta.rev == 0
}



fn failed_row(source: &V2JsonlSource, layout: &V3Layout, id: &str) -> Value {
    if let Some(row) = source.summary_row(id) {
        if row.is_object() {
            return row;
        }
    }
    let Ok(export) = source.runtime_export(id) else {
        return Value::Null;
    };
    let Ok(records) = super::runtime_store::records_of(&export.frames) else {
        return Value::Null;
    };
    match list_row_from_records(&layout.stand_in(), id, &records) {
        Ok(row) if row.h.is_object() => list_projection::summary(&row.h),
        _ => Value::Null,
    }
}

fn row_text(row: &Value, key: &str) -> Option<String> {
    row.get(key)?.as_str().map(str::to_owned)
}


fn iso_millis(raw: &str) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(raw)
        .ok()
        .map(|at| at.timestamp_millis())
}

fn directory_bytes(root: &Path) -> V3Result<u64> {
    let mut total = 0u64;
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        for entry in fs::read_dir(&dir)? {
            let entry = entry?;
            let meta = entry.metadata()?;
            if meta.is_dir() {
                stack.push(entry.path());
            } else {
                total += meta.len();
            }
        }
    }
    Ok(total)
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|age| age.as_secs() as i64)
        .unwrap_or_default()
}


#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct CleanupReport {
    pub deleted: usize,
    pub kept: usize,
}








pub fn note_kept_copies(layout: &V3Layout) -> V3Result<()> {
    let Some(mut record) = imported(layout) else {
        return Ok(());
    };
    if record.copies_kept_until.is_some() || !has_orphan_copy(layout) {
        return Ok(());
    }
    record.copies_kept_until = Some(record.at + COPIES_KEPT_SECS);
    mark_imported(layout, &record)
}



fn session_copies(
    layout: &V3Layout,
    copies: &Path,
) -> Option<impl Iterator<Item = (PathBuf, String, PathBuf)>> {
    let originals = layout.root().parent()?
        .join(V2_ROOT_NAME)
        .join(SIDECAR_DIR)
        .join("jsonl")
        .join(SESSIONS_DIR);
    let shards = fs::read_dir(copies).ok()?;
    Some(v2_layout::session_directories(shards).filter_map(move |entry| {
        let target = entry.path();
        let shard = target.parent()?.file_name()?;
        let component = entry.file_name().to_string_lossy().into_owned();
        let original = originals.join(shard).join(&component);
        Some((target, v2_layout::decode_session_component(&component), original))
    }))
}

fn has_orphan_copy(layout: &V3Layout) -> bool {
    let copies = layout.store_root().join(SESSIONS_DIR);
    session_copies(layout, &copies).is_some_and(|mut entries| {
        entries.any(|(_, id, original)| !converted_into(layout, &id) && !original.is_dir())
    })
}















pub fn cleanup_copies(layout: &V3Layout, record: &ImportedRecord, now: i64) -> CleanupReport {
    let mut report = CleanupReport::default();
    let copies = layout.store_root().join(SESSIONS_DIR);
    if !copies.is_dir() {
        return report;
    }
    let Some(entries) = session_copies(layout, &copies) else {
        return report;
    };
    let expired = record.copies_kept_until.is_some_and(|until| now >= until);
    for (target, id, original) in entries {
        let superseded = v3_supersedes_copy(layout, &id, &original);
        let sweep = !superseded && !original.is_dir() && expired;
        if !superseded && !sweep {
            report.kept += 1;
            continue;
        }
        if !may_delete_session_copy(&copies, &target) {
            report.kept += 1;
            continue;
        }
        match fs::remove_dir_all(&target) {
            Ok(()) => report.deleted += 1,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => {
                tracing::warn!(
                    event = "storage.import_copy_delete_failed",
                    path = %target.display(),
                    error = %error,
                    "could not delete a converted session copy"
                );
                report.kept += 1;
            }
        }
    }
    report
}







fn v3_supersedes_copy(layout: &V3Layout, id: &str, original: &Path) -> bool {
    let Some(meta) = v3_session_meta(layout, id) else {
        return false;
    };
    !is_failed_row(&meta) || original.is_dir()
}


fn v3_session_meta(layout: &V3Layout, id: &str) -> Option<SessionMeta> {
    let path = layout.meta_path(id).ok()?;
    let bytes = fs::read(path).ok()?;
    serde_json::from_slice(&bytes).ok()
}







fn converted_into(layout: &V3Layout, id: &str) -> bool {
    v3_session_meta(layout, id).is_some_and(|meta| !is_failed_row(&meta))
}




fn may_delete_session_copy(copies: &Path, target: &Path) -> bool {
    if is_session_copy(copies, target) {
        return true;
    }
    tracing::warn!(
        event = "storage.import_copy_path_rejected",
        path = %target.display(),
        "refused to delete a path outside the jsonl session tree"
    );
    false
}


fn is_session_copy(copies: &Path, target: &Path) -> bool {
    let parent = match target.parent() {
        Some(parent) => parent,
        None => return false,
    };
    if parent.parent() != Some(copies) {
        return false;
    }
    
    
    parent
        .file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|shard| shard.len() == 2 && shard.bytes().all(|b| b.is_ascii_hexdigit()))
        && target.file_name().is_some()
        && copies.ends_with(Path::new(SIDECAR_DIR).join("jsonl").join(SESSIONS_DIR))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::storage::jsonl::delta::Change;
    use crate::storage::jsonl::history::{HISTORY_FILE, HistoryHead, HistoryObject};
    use crate::storage::jsonl::record::Record;
    use crate::storage::jsonl::seglog;
    use crate::storage::runtime_root::RuntimeRoot;
    use crate::storage::v3::runtime_root::V3RuntimeRoot;
    use crate::storage::v3::session::test_support::test_store;

    fn temp_root(tag: &str) -> PathBuf {
        let path =
            std::env::temp_dir().join(format!("synax-import-{tag}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&path).unwrap();
        path
    }

    
    fn v2_root(tag: &str) -> PathBuf {
        let root = temp_root(tag);
        std::fs::create_dir_all(root.join(SESSIONS_DIR)).unwrap();
        root
    }

    pub(crate) fn write_v2_session(root: &Path, id: &str, rows: usize) {
        write_history_with_content(root, id, rows, |_| "x".repeat(64));
    }

    fn write_history_with_content(root: &Path, id: &str, rows: usize, content: impl Fn(usize) -> String) {
        let directory = v2_layout::session_dir(root, id).expect("valid id");
        let history = v2_layout::history_dir(&directory);
        std::fs::create_dir_all(&history).unwrap();
        let mut log = seglog::SegLog::open(&history.join(HISTORY_FILE)).unwrap();
        let mut records: Vec<Vec<u8>> = Vec::new();
        let mut head = None;
        for index in 0..rows {
            let object = HistoryObject {
                object_id: format!("obj-{index}"),
                kind: "runtime.message".to_owned(),
                value: serde_json::json!({
                    "id": format!("m-{index}"),
                    "sessionId": id,
                    "sequence": index,
                    "content": content(index),
                }),
                refs: Vec::new(),
            };
            head = Some(object.object_id.clone());
            records.push(serde_json::to_vec(&Record::HistoryObject(object)).unwrap());
        }
        records.push(
            serde_json::to_vec(&Record::HistoryHead(HistoryHead {
                session_id: id.to_owned(),
                object_id: head,
                revision: rows as u64,
                updated_at: "2026-11-01T00:00:00Z".to_owned(),
            }))
            .unwrap(),
        );
        let slices: Vec<&[u8]> = records.iter().map(Vec::as_slice).collect();
        log.append(&slices).unwrap();
        log.sync().unwrap();
    }

    
    pub(crate) fn write_v2_runtime(root: &Path, id: &str, title: &str) {
        let directory = v2_layout::session_dir(root, id).expect("valid id");
        let segment = directory.join(v2_layout::EVENTS_DIR).join("000000");
        std::fs::create_dir_all(&segment).unwrap();
        let delta = Record::Delta {
            c: 1,
            changes: vec![
                Change::Set {
                    path: vec!["projection".into(), "session".into(), "id".into()],
                    value: serde_json::json!(id),
                },
                Change::TextRef {
                    path: vec![
                        "projection".into(),
                        "session".into(),
                        "sessionMetadata".into(),
                        "latestSystemPrompt".into(),
                    ],
                    digest: crate::storage::jsonl::assets::put(root, b"system prompt").unwrap(),
                },
                Change::Set {
                    path: vec!["projection".into(), "session".into(), "title".into()],
                    value: serde_json::json!(title),
                },
                Change::Set {
                    path: vec!["projection".into(), "session".into(), "updatedAt".into()],
                    value: serde_json::json!("2026-11-02T00:00:00Z"),
                },
            ],
        };
        let commit = Record::Commit { c: 1, n: 2 };
        let records = [
            serde_json::to_vec(&delta).unwrap(),
            serde_json::to_vec(&commit).unwrap(),
        ];
        let mut log = seglog::SegLog::open(&segment.join(v2_layout::LOG_FILE)).unwrap();
        let slices: Vec<&[u8]> = records.iter().map(Vec::as_slice).collect();
        log.append(&slices).unwrap();
        log.sync().unwrap();
    }

    
    
    #[test]
    #[ignore]
    fn benchmark_import_with_one_large_session() {
        for workload in ["messages", "payloads"] {
            let fixture = tempfile::tempdir().unwrap();
            let source_root = fixture.path().join("v2");
            for n in 0..100 {
                let id = format!("session-{n}");
                if n < 99 {
                    write_v2_session(&source_root, &id, 5);
                } else if workload == "messages" {
                    write_v2_session(&source_root, &id, 30_000);
                } else {
                    write_history_with_content(&source_root, &id, 6_000, |n| {
                        let prefix = if n % 2 == 0 { 0 } else { n };
                        format!("{prefix}{}", "x".repeat(3072))
                    });
                }
                write_v2_runtime(&source_root, &id, &id);
            }
            let source = V2JsonlSource::from_root(&source_root);
            for _ in 0..3 {
                let target = tempfile::tempdir().unwrap();
                let layout = V3Layout::new(target.path());
                let (lock, store) = store_for(&layout);
                let outcome = run(&store, &source, lock, 4, &ImportProgress::default()).unwrap();
                assert!(outcome.failed.is_empty(), "{:?}", outcome.failed);
                assert_eq!(outcome.sessions, 100);
                eprintln!("{workload}: {} ms, {} source bytes", outcome.ms, outcome.bytes);
            }
        }
    }

    #[test]
    #[ignore = "migration performance benchmark"]
    fn benchmark_import_with_repeated_history_gc() {
        use crate::storage::jsonl::history::AuxRecord;

        let fixture = tempfile::tempdir().unwrap();
        let source_root = fixture.path().join("v2");
        let id = "long-session";
        write_v2_session(&source_root, id, 30_000);
        let session = v2_layout::session_dir(&source_root, id).unwrap();
        let mut log = seglog::SegLog::open(&v2_layout::history_dir(&session).join(HISTORY_FILE)).unwrap();
        let gc: Vec<_> = (0..256)
            .map(|i| serde_json::to_vec(&Record::HistoryAux(AuxRecord::Gc(vec![format!("obj-{i}")]))).unwrap())
            .collect();
        log.append(&gc.iter().map(Vec::as_slice).collect::<Vec<_>>()).unwrap();
        log.sync().unwrap();
        let source = V2JsonlSource::from_root(&source_root);

        for full_replay in [true, false] {
            let target = tempfile::tempdir().unwrap();
            let layout = V3Layout::new(target.path());
            layout.prepare().unwrap();
            let (lock, store) = store_for(&layout);
            let staged = staged_for(&store, &lock, "replay-benchmark");
            let progress = ImportProgress::default();
            let started = Instant::now();
            let report = convert(&source, &store, &staged, id, None, (!full_replay).then_some(&progress)).unwrap();
            assert_eq!(report.frames, 30_257);
            eprintln!("full_replay={full_replay}: {} ms", started.elapsed().as_millis());
        }
    }

    #[test]
    fn progress_reports_the_oldest_active_session_until_it_finishes() {
        let progress = ImportProgress::importing();
        progress.set_total(108);
        for _ in 0..106 {
            progress.note_converted();
        }
        progress.stage("oldest", "reading", None);
        progress.stage("newer", "reading", None);
        progress.stage("oldest", "verifying", Some(8000));
        progress.processed("oldest", 1024);
        let status = progress.status();
        assert_eq!(status["done"], 106);
        assert_eq!(status["activity"], serde_json::json!({
            "stage": "verifying", "processed": 1024, "total": 8000,
        }));
        progress.clear_activity("oldest");
        progress.note_converted();
        assert_eq!(progress.status()["done"], 107);
        assert_eq!(progress.status()["activity"]["stage"], "reading");
    }

    fn store_for(layout: &V3Layout) -> (Arc<StoreLock>, V3Store) {
        let lock = Arc::new(StoreLock::acquire(&layout.store_root()).expect("lock"));
        let store = V3Store::new(layout.clone(), Arc::clone(&lock));
        (lock, store)
    }

    
    
    
    fn seed_v2_runtime(root: &Path, id: &str, title: &str) {
        use crate::storage::jsonl::hot::HotOps;
        use crate::storage::jsonl::store::JsonlStore;

        let store = Arc::new(JsonlStore::open(root).expect("v2 store"));
        let ops = HotOps::new(Arc::clone(&store) as Arc<dyn RuntimeRoot>);
        let seed = serde_json::json!({
            "id": id,
            "projectId": "proj",
            "status": "queued",
            "title": title,
            "createdAt": "2026-10-01T00:00:00Z",
            "updatedAt": "2026-10-02T00:00:00Z",
        });
        ops.ui_snapshot(id, Some(serde_json::to_vec(&seed).unwrap().as_slice()))
            .expect("seed the v2 session");
        
        
        store.flush().expect("flush the v2 store");
    }

    fn v2_events_log(root: &Path, id: &str) -> PathBuf {
        let directory = v2_layout::session_dir(root, id).expect("valid id");
        v2_layout::segment_dir(&directory.join(v2_layout::EVENTS_DIR), 0).join(v2_layout::LOG_FILE)
    }

    
    
    
    
    #[test]
    fn an_empty_v2_session_converts_and_keeps_the_published_row() {
        let v2 = v2_root("empty-session");
        let id = "session-empty";
        let directory = v2_layout::session_dir(&v2, id).expect("valid id");
        std::fs::create_dir_all(directory.join(v2_layout::EVENTS_DIR).join("000000")).unwrap();
        std::fs::write(
            directory
                .join(v2_layout::EVENTS_DIR)
                .join("000000")
                .join(v2_layout::LOG_FILE),
            b"",
        )
        .unwrap();
        
        let published = serde_json::json!({
            "schema": 4,
            "segment": 0,
            "files": { "bytes": 0, "modified_seconds": 1_793_719_858_i64, "modified_nanos": 0 },
            "row": {
                "s": id,
                "u": "",
                "h": {
                    "id": id,
                    "title": "empty",
                    "status": "idle",
                    "pendingPermissionCount": 0,
                    "runtimeRecoveryRequired": false,
                    "sessionMetadata": null,
                    "updatedAt": "2026-11-03T00:00:00Z",
                },
                "del": false,
            },
        });
        std::fs::write(
            directory.join("list-summary.json"),
            serde_json::to_vec(&published).unwrap(),
        )
        .unwrap();

        let target = V3Layout::new(temp_root("empty-session-target").join("v3"));
        target.prepare().unwrap();
        let (lock, store) = store_for(&target);
        let source = V2JsonlSource::from_root(&v2);
        let outcome = run(&store, &source, lock, 2, &ImportProgress::default()).unwrap();
        assert!(outcome.failed.is_empty(), "{:?}", outcome.failed);

        let meta = crate::storage::v3::row_cache::read(&target, id)
            .expect("meta read")
            .expect("the empty session converted");
        assert_eq!(meta.rev, 0);
        assert!(meta.row_is_fresh(), "the v2 row is the session's list row");
        let stored: Value =
            serde_json::from_str(meta.row.as_deref().expect("row").get()).expect("row json");
        
        
        
        assert_eq!(stored, published["row"]["h"]);
        assert!(!meta.extra.contains_key(IMPORT_FAILED));
    }

    
    
    
    #[test]
    fn a_history_only_session_records_that_it_projects_no_row() {
        use crate::storage::v3::list_index::V3ListIndex;

        let v2 = v2_root("no-row");
        let id = "history-only";
        write_v2_session(&v2, id, 2);

        let target = V3Layout::new(temp_root("no-row-target").join("v3"));
        target.prepare().unwrap();
        let (lock, store) = store_for(&target);
        let source = V2JsonlSource::from_root(&v2);
        let outcome = run(&store, &source, lock, 2, &ImportProgress::default()).unwrap();
        assert!(outcome.failed.is_empty(), "{:?}", outcome.failed);

        let meta = crate::storage::v3::row_cache::read(&target, id)
            .expect("meta read")
            .expect("the session converted");
        assert!(
            meta.projects_no_row(),
            "the no-row verdict is persisted with its revision: {meta:?}"
        );

        let index = V3ListIndex::default();
        index.load(&store);
        assert!(
            index.summary(id).is_none(),
            "a session with no list row is not in the list"
        );
        assert!(
            !index.pending().contains(&id.to_owned()),
            "and it is not a permanent pending placeholder"
        );
    }

    
    
    #[test]
    fn an_aside_name_yields_the_session_id_it_moved() {
        let uuid = uuid::Uuid::new_v4();
        for id in [
            "auto-resume",
            "session-a63ff7c7-d983-4fda-ac3f-83a2a2e4a5f7",
            "asset:asset_a8b3",
            "terminals:ws_60e5",
        ] {
            let name = format!("{REPLACED_PREFIX}{id}-{uuid}");
            assert_eq!(replaced_id(&name), Some(id), "{name}");
        }
        assert_eq!(replaced_id(".import-0"), None);
        assert_eq!(
            replaced_id(&format!("{REPLACED_PREFIX}id-not-a-uuid")),
            None
        );
    }

    
    
    
    #[test]
    fn an_interrupted_replacement_is_recovered_before_the_sweep() {
        let layout = V3Layout::new(temp_root("replaced-recovery").join("v3"));
        layout.prepare().unwrap();
        let id = "ars_interrupted_swap";
        let final_dir = layout.session_dir(id).expect("session dir");
        let shard = final_dir.parent().expect("shard").to_path_buf();
        let aside = shard.join(format!("{REPLACED_PREFIX}{id}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&aside).unwrap();
        std::fs::write(aside.join("meta.json"), br#"{"id":"ars_interrupted_swap"}"#).unwrap();
        assert!(!final_dir.exists(), "the crash left no session directory");

        recover_interrupted_swaps(&layout).expect("recover");
        assert!(
            final_dir.join("meta.json").is_file(),
            "the aside is the session again"
        );
        assert!(!aside.exists(), "the aside is gone, not duplicated");

        
        discard_staging(&layout).expect("sweep");
        assert!(final_dir.join("meta.json").is_file());
    }

    #[test]
    fn a_superseded_aside_is_swept_not_restored() {
        let layout = V3Layout::new(temp_root("replaced-superseded").join("v3"));
        layout.prepare().unwrap();
        let id = "ars_swap_done";
        let final_dir = layout.session_dir(id).expect("session dir");
        std::fs::create_dir_all(&final_dir).unwrap();
        let aside = final_dir
            .parent()
            .unwrap()
            .join(format!("{REPLACED_PREFIX}{id}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&aside).unwrap();

        recover_interrupted_swaps(&layout).expect("recover");
        assert!(final_dir.is_dir());
        assert!(
            !aside.exists(),
            "a completed swap's aside is swept, never moved back"
        );
    }

    fn staged_for(store: &V3Store, lock: &Arc<StoreLock>, tag: &str) -> V3Store {
        let root = store
            .layout()
            .sessions()
            .join(format!("{STAGING_PREFIX}{tag}"));
        V3Store::new(store.layout().staged(root), Arc::clone(lock))
    }

    #[test]
    fn a_conversion_writes_a_verified_session_and_skips_it_on_the_next_pass() {
        let source_root = v2_root("convert-source");
        write_v2_session(&source_root, "ars_import_probe", 4);
        write_v2_runtime(&source_root, "ars_import_probe", "from-v2");
        let target = temp_root("convert-target").join("v3");
        let layout = V3Layout::new(&target);
        layout.prepare().unwrap();
        let (lock, store) = store_for(&layout);
        let source = V2JsonlSource::from_root(&source_root);

        let progress = ImportProgress::default();
        let first = run(&store, &source, lock.clone(), 1, &progress).expect("pass");
        assert_eq!(first.failed.len(), 0, "{first:?}");
        assert_eq!(first.sessions, 1, "{first:?}");
        assert!(imported_path(&layout).is_file());
        assert_eq!(progress.status()["done"], 1);

        
        
        
        assert!(layout.meta_path("ars_import_probe").unwrap().is_file());
        let digest = crate::storage::jsonl::layout::sha256_hex(b"system prompt");
        assert!(
            crate::storage::jsonl::assets::get(&layout.stand_in(), &digest)
                .unwrap()
                .is_some(),
            "the TextRef asset is resolvable from the v3 root"
        );
        assert!(
            !layout
                .sessions()
                .join(format!("{STAGING_PREFIX}0"))
                .exists()
        );

        let second = run(&store, &source, lock.clone(), 1, &progress).expect("second pass");
        assert_eq!(second.sessions, 0, "{second:?}");
        assert_eq!(second.skipped, 1, "{second:?}");
        
        
        assert_eq!(
            imported(&layout).expect("imported.json").sessions,
            1,
            "a second pass keeps the count of the pass that converted"
        );

        
        
        drop(store);
        drop(lock);
        let root = V3RuntimeRoot::open(test_store(layout.root()));
        let summary = root
            .session_summary("ars_import_probe")
            .expect("row projects")
            .expect("the converted session is listed");
        assert_eq!(summary["title"], "from-v2");
        drop(root);

        std::fs::remove_dir_all(&source_root).unwrap();
        std::fs::remove_dir_all(target.parent().unwrap()).unwrap();
    }

    #[test]
    fn a_large_payload_is_stored_as_a_blob_the_reader_resolves() {
        let source_root = v2_root("blob-source");
        write_v2_session(&source_root, "ars_blob_src", 1);
        let target = temp_root("blob-target").join("v3");
        let layout = V3Layout::new(&target);
        layout.prepare().unwrap();
        let (lock, store) = store_for(&layout);
        
        let directory = v2_layout::session_dir(&source_root, "ars_blob_src").unwrap();
        std::fs::remove_dir_all(v2_layout::history_dir(&directory)).unwrap();
        let big = "x".repeat(crate::storage::v3::BLOB_THRESHOLD + 32);
        crate::storage::v3::compat::doubles::seed_v2_session(
            &source_root,
            "ars_blob_src",
            vec![(
                "runtime.message".to_owned(),
                serde_json::json!({ "id": "m0", "content": big }),
            )],
        );
        let source = V2JsonlSource::from_root(&source_root);
        let outcome = run(&store, &source, lock, 1, &ImportProgress::default()).expect("pass");
        assert_eq!(outcome.failed.len(), 0, "{outcome:?}");

        
        
        let stored = store.stored_frames("ars_blob_src").unwrap();
        let marker = stored
            .iter()
            .find_map(|frame| {
                let value = frame.value.get("value")?;
                let content = value.get("content")?;
                is_blob_ref(content).map(str::to_owned)
            })
            .expect("the large payload is externalised");
        let id = BlobId::parse(&marker).unwrap();
        assert_eq!(&*store.blob(&id).unwrap(), big.as_bytes());

        std::fs::remove_dir_all(&source_root).unwrap();
        std::fs::remove_dir_all(target.parent().unwrap()).unwrap();
    }

    #[test]
    fn a_source_session_with_no_records_still_gets_metadata() {
        let source_root = v2_root("empty-source");
        
        
        let directory = v2_layout::session_dir(&source_root, "ars_empty_src").unwrap();
        std::fs::create_dir_all(v2_layout::history_dir(&directory)).unwrap();
        let target = temp_root("empty-target").join("v3");
        let layout = V3Layout::new(&target);
        layout.prepare().unwrap();
        let (lock, store) = store_for(&layout);
        let source = V2JsonlSource::from_root(&source_root);

        let outcome = run(&store, &source, lock, 1, &ImportProgress::default()).expect("pass");
        assert_eq!(outcome.sessions, 1, "{outcome:?}");
        assert_eq!(outcome.failed.len(), 0, "{outcome:?}");
        let meta = store.meta("ars_empty_src").unwrap().expect("meta");
        assert_eq!(meta.rev, 0);
        assert!(
            meta.row.is_none(),
            "nothing was committed, so there is no row"
        );

        std::fs::remove_dir_all(&source_root).unwrap();
        std::fs::remove_dir_all(target.parent().unwrap()).unwrap();
    }

    #[test]
    fn a_bad_source_session_is_listed_as_import_failed_and_does_not_block_the_rest() {
        let source_root = v2_root("failed-source");
        write_v2_session(&source_root, "ars_good", 2);
        write_v2_session(&source_root, "ars_bad", 2);
        let directory = v2_layout::session_dir(&source_root, "ars_bad").unwrap();
        let log = v2_layout::history_dir(&directory).join(HISTORY_FILE);
        std::fs::write(&log, b"\xff\xff\xff\xffnot-a-record").unwrap();
        let target = temp_root("failed-target").join("v3");
        let layout = V3Layout::new(&target);
        layout.prepare().unwrap();
        let (lock, store) = store_for(&layout);
        let source = V2JsonlSource::from_root(&source_root);

        let outcome = run(&store, &source, lock, 1, &ImportProgress::default()).expect("pass");
        assert_eq!(outcome.sessions, 1, "{outcome:?}");
        assert_eq!(outcome.failed.len(), 1, "{outcome:?}");
        assert_eq!(outcome.failed[0].id, "ars_bad");

        
        let meta = store.meta("ars_bad").unwrap().expect("failed meta");
        let row: Value = serde_json::from_str(meta.row.as_deref().expect("row").get()).unwrap();
        assert_eq!(row["unavailable"]["kind"], FAILED_KIND);
        assert!(meta.row_is_fresh());
        assert!(!layout.log_dir("ars_bad").unwrap().exists());
        let record = imported(&layout).expect("imported.json");
        assert_eq!(record.failed.len(), 1);

        std::fs::remove_dir_all(&source_root).unwrap();
        std::fs::remove_dir_all(target.parent().unwrap()).unwrap();
    }

    #[test]
    fn a_failed_session_is_retried_by_the_next_pass_and_stays_in_failed() {
        let source_root = v2_root("retry-source");
        write_v2_session(&source_root, "ars_good", 2);
        write_v2_session(&source_root, "ars_bad", 2);
        let directory = v2_layout::session_dir(&source_root, "ars_bad").unwrap();
        let log = v2_layout::history_dir(&directory).join(HISTORY_FILE);
        std::fs::write(&log, b"\xff\xff\xff\xffnot-a-record").unwrap();
        let target = temp_root("retry-target").join("v3");
        let layout = V3Layout::new(&target);
        layout.prepare().unwrap();
        let (lock, store) = store_for(&layout);
        let source = V2JsonlSource::from_root(&source_root);

        let first =
            run(&store, &source, lock.clone(), 1, &ImportProgress::default()).expect("pass");
        assert_eq!(first.failed.len(), 1, "{first:?}");
        
        
        
        
        std::fs::remove_file(imported_path(&layout)).unwrap();

        let second =
            run(&store, &source, lock, 1, &ImportProgress::default()).expect("second pass");
        assert_eq!(
            second.skipped, 1,
            "the converted session is kept: {second:?}"
        );
        assert_eq!(second.failed.len(), 1, "{second:?}");
        assert_eq!(second.failed[0].id, "ars_bad");
        assert_eq!(imported(&layout).expect("imported.json").failed.len(), 1);

        std::fs::remove_dir_all(&source_root).unwrap();
        std::fs::remove_dir_all(target.parent().unwrap()).unwrap();
    }

    #[test]
    fn a_failed_session_converts_once_the_source_reads_again() {
        let source_root = v2_root("retry-fixed-source");
        write_v2_session(&source_root, "ars_bad", 2);
        let directory = v2_layout::session_dir(&source_root, "ars_bad").unwrap();
        let log = v2_layout::history_dir(&directory).join(HISTORY_FILE);
        std::fs::write(&log, b"\xff\xff\xff\xffnot-a-record").unwrap();
        let target = temp_root("retry-fixed-target").join("v3");
        let layout = V3Layout::new(&target);
        layout.prepare().unwrap();
        let (lock, store) = store_for(&layout);
        let source = V2JsonlSource::from_root(&source_root);

        let first =
            run(&store, &source, lock.clone(), 1, &ImportProgress::default()).expect("pass");
        assert_eq!(first.failed.len(), 1, "{first:?}");
        assert!(!layout.log_dir("ars_bad").unwrap().exists());

        
        
        
        std::fs::remove_dir_all(&directory).unwrap();
        write_v2_session(&source_root, "ars_bad", 2);

        let second =
            run(&store, &source, lock, 1, &ImportProgress::default()).expect("second pass");
        assert_eq!(second.sessions, 1, "{second:?}");
        assert_eq!(second.failed.len(), 0, "{second:?}");
        let meta = store.meta("ars_bad").unwrap().expect("meta");
        assert!(!meta.extra.contains_key(IMPORT_FAILED));
        assert!(
            layout.log_dir("ars_bad").unwrap().exists(),
            "the placeholder is replaced by the converted session"
        );
        assert!(!store.stored_frames("ars_bad").unwrap().is_empty());
        assert!(imported(&layout).expect("imported.json").failed.is_empty());

        std::fs::remove_dir_all(&source_root).unwrap();
        std::fs::remove_dir_all(target.parent().unwrap()).unwrap();
    }

    
    
    
    
    
    
    
    
    
    #[test]
    fn a_session_with_an_unreadable_meta_is_converted_instead_of_failed() {
        let source_root = v2_root("bad-meta-source");
        write_v2_session(&source_root, "ars_bad_meta", 3);
        write_v2_runtime(&source_root, "ars_bad_meta", "recovered");
        let target = temp_root("bad-meta-target").join("v3");
        let layout = V3Layout::new(&target);
        layout.prepare().unwrap();
        
        
        let marker = layout.meta_path("ars_bad_meta").unwrap();
        std::fs::create_dir_all(marker.parent().unwrap()).unwrap();
        std::fs::write(&marker, b"{ \"id\": \"ars_bad_meta\", \"rev\": 4").unwrap();
        let (lock, store) = store_for(&layout);
        let source = V2JsonlSource::from_root(&source_root);

        let outcome = run(&store, &source, lock, 1, &ImportProgress::default()).expect("pass");
        assert_eq!(outcome.sessions, 1, "{outcome:?}");
        assert!(outcome.failed.is_empty(), "{outcome:?}");
        assert!(imported(&layout).expect("imported.json").failed.is_empty());

        
        
        let meta = store.meta("ars_bad_meta").unwrap().expect("converted meta");
        assert!(!meta.extra.contains_key(IMPORT_FAILED));
        assert_eq!(
            meta.rev,
            source.export("ars_bad_meta").unwrap().meta.rev,
            "the source's revision is the one that survives"
        );
        assert!(layout.log_dir("ars_bad_meta").unwrap().is_dir());
        assert!(!store.stored_frames("ars_bad_meta").unwrap().is_empty());
        
        let shard = layout.meta_path("ars_bad_meta").unwrap();
        let shard = shard.parent().unwrap().parent().unwrap().to_path_buf();
        let leftovers: Vec<String> = std::fs::read_dir(&shard)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|name| name.starts_with(".replaced-") || name.starts_with(STAGING_PREFIX))
            .collect();
        assert!(leftovers.is_empty(), "{leftovers:?}");

        drop(store);
        std::fs::remove_dir_all(&source_root).unwrap();
        std::fs::remove_dir_all(target.parent().unwrap()).unwrap();
    }

    
    
    
    #[test]
    fn a_failed_conversion_keeps_the_meta_it_could_not_read() {
        let source_root = v2_root("bad-meta-fail-source");
        write_v2_session(&source_root, "ars_bad_meta", 2);
        let directory = v2_layout::session_dir(&source_root, "ars_bad_meta").unwrap();
        std::fs::write(
            v2_layout::history_dir(&directory).join(HISTORY_FILE),
            b"\xff\xff\xff\xffnot-a-record",
        )
        .unwrap();
        let target = temp_root("bad-meta-fail-target").join("v3");
        let layout = V3Layout::new(&target);
        layout.prepare().unwrap();
        let marker = layout.meta_path("ars_bad_meta").unwrap();
        std::fs::create_dir_all(marker.parent().unwrap()).unwrap();
        let broken = b"{ \"id\": \"ars_bad_meta\", \"rev\": 9, \"head\": \"sha256:start\"".to_vec();
        std::fs::write(&marker, &broken).unwrap();
        let (lock, store) = store_for(&layout);
        let source = V2JsonlSource::from_root(&source_root);

        let outcome = run(&store, &source, lock, 1, &ImportProgress::default()).expect("pass");
        assert_eq!(outcome.failed.len(), 1, "{outcome:?}");
        assert_eq!(outcome.failed[0].id, "ars_bad_meta");
        
        
        assert_eq!(std::fs::read(&marker).unwrap(), broken);
        assert_eq!(imported(&layout).expect("imported.json").failed.len(), 1);

        drop(store);
        std::fs::remove_dir_all(&source_root).unwrap();
        std::fs::remove_dir_all(target.parent().unwrap()).unwrap();
    }

    
    
    
    
    
    #[test]
    fn a_checkpoint_past_a_truncated_log_fails_only_that_session() {
        let source_root = v2_root("short-log-source");
        seed_v2_runtime(&source_root, "ars_short_log", "truncated");
        
        write_v2_session(&source_root, "ars_healthy", 2);
        write_v2_runtime(&source_root, "ars_healthy", "healthy");

        let log = v2_events_log(&source_root, "ars_short_log");
        let full = std::fs::metadata(&log).expect("events log").len();
        assert!(full > 200, "fixture log is too short to truncate: {full}");
        let truncated = std::fs::OpenOptions::new()
            .write(true)
            .open(&log)
            .expect("open the events log");
        truncated.set_len(100).expect("truncate the events log");
        drop(truncated);

        let target = temp_root("short-log-target").join("v3");
        let layout = V3Layout::new(&target);
        layout.prepare().unwrap();
        let (lock, store) = store_for(&layout);
        let source = V2JsonlSource::from_root(&source_root);

        let outcome = run(&store, &source, lock, 1, &ImportProgress::default()).expect("pass");
        assert_eq!(outcome.sessions, 1, "{outcome:?}");
        assert_eq!(outcome.failed.len(), 1, "{outcome:?}");
        assert_eq!(outcome.failed[0].id, "ars_short_log");
        assert!(
            outcome.failed[0].error.contains("checkpoint"),
            "the truncation is named: {outcome:?}"
        );
        
        
        assert!(layout.log_dir("ars_healthy").unwrap().is_dir());
        assert!(!store.stored_frames("ars_healthy").unwrap().is_empty());
        let meta = store
            .meta("ars_short_log")
            .unwrap()
            .expect("import_failed row");
        assert_eq!(meta.rev, 0);
        assert!(meta.extra.contains_key(IMPORT_FAILED), "{meta:?}");
        assert_eq!(imported(&layout).expect("imported.json").failed.len(), 1);

        drop(store);
        std::fs::remove_dir_all(&source_root).unwrap();
        std::fs::remove_dir_all(target.parent().unwrap()).unwrap();
    }

    
    
    
    
    #[test]
    fn an_unconvertible_session_keeps_the_v2_title_and_timestamps() {
        let title = "Side chat beside the primary conversation.";
        let source_root = v2_root("failed-row-source");
        seed_v2_runtime(&source_root, "ars_unreadable", title);
        
        
        let directory = v2_layout::session_dir(&source_root, "ars_unreadable").unwrap();
        let history = v2_layout::history_dir(&directory);
        std::fs::create_dir_all(&history).unwrap();
        std::fs::write(history.join(HISTORY_FILE), b"not a record").unwrap();
        std::fs::write(
            v2_events_log(&source_root, "ars_unreadable"),
            b"not a record",
        )
        .unwrap();
        let checkpoint = directory.join(crate::storage::jsonl::session::checkpoint::FILE);
        let _ = std::fs::remove_file(&checkpoint);
        let _ = std::fs::remove_file(crate::storage::jsonl::checkpoint::backup_path(&checkpoint));

        let target = temp_root("failed-row-target").join("v3");
        let layout = V3Layout::new(&target);
        layout.prepare().unwrap();
        let (lock, store) = store_for(&layout);
        let source = V2JsonlSource::from_root(&source_root);

        let outcome = run(&store, &source, lock, 1, &ImportProgress::default()).expect("pass");
        assert_eq!(outcome.failed.len(), 1, "{outcome:?}");

        let meta = store
            .meta("ars_unreadable")
            .unwrap()
            .expect("import_failed row");
        assert_eq!(meta.rev, 0, "nothing was committed");
        assert_eq!(meta.title.as_deref(), Some(title), "{meta:?}");
        let row: Value = serde_json::from_str(meta.row.as_ref().expect("row").get()).unwrap();
        assert_eq!(row["id"], "ars_unreadable");
        assert_eq!(row["title"], title);
        assert_eq!(row["createdAt"], "2026-10-01T00:00:00Z");
        assert_eq!(row["updatedAt"], "2026-10-02T00:00:00Z");
        assert_eq!(row["unavailable"]["kind"], FAILED_KIND);
        assert!(meta.created_at.is_some(), "{meta:?}");
        assert!(meta.updated_at.is_some(), "{meta:?}");

        drop(store);
        std::fs::remove_dir_all(&source_root).unwrap();
        std::fs::remove_dir_all(target.parent().unwrap()).unwrap();
    }

    
    
    
    
    
    #[test]
    fn an_asset_pseudo_session_answers_asset_reads_after_conversion() {
        use crate::storage::jsonl::history::{AuxRecord, Engine, HistoryError, HistoryOps};
        use crate::storage::jsonl::store::JsonlStore;

        let session = "asset:asset_probe";
        let assets = [
            serde_json::json!({
                "assetId": "asset_probe",
                "projectId": "proj",
                "filename": "shot.png",
                "mediaType": "image/png",
                "sha256": "b".repeat(64),
                "size": 4096,
                "createdAt": "2026-11-01T00:00:00Z",
            }),
            serde_json::json!({
                "assetId": "asset_second",
                "projectId": "proj",
                "filename": "notes.txt",
                "mediaType": "text/plain",
                "sha256": "c".repeat(64),
                "size": 12,
                "createdAt": "2026-11-02T00:00:00Z",
            }),
        ];
        let source_root = v2_root("asset-source");
        let mut records: Vec<Record> = assets
            .iter()
            .map(|asset| {
                let id = asset["assetId"].as_str().expect("asset id");
                Record::HistoryAux(AuxRecord::Set(format!("asset\0{id}"), Some(asset.clone())))
            })
            .collect();
        records.push(Record::HistoryHead(HistoryHead {
            session_id: session.to_owned(),
            object_id: None,
            revision: assets.len() as u64,
            updated_at: "2026-11-02T00:00:00Z".to_owned(),
        }));
        
        
        records.push(Record::HistorySeal {
            c: records.len() as u64,
        });
        crate::storage::v3::compat::doubles::seed_v2_records(&source_root, session, records);
        
        
        let directory = v2_layout::session_dir(&source_root, session).unwrap();
        assert_eq!(
            directory.file_name().unwrap().to_str().unwrap(),
            "@asset~asset_probe"
        );

        let read =
            |ops: &HistoryOps, operation: &str, payload: Value| -> Result<Vec<u8>, HistoryError> {
                tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .unwrap()
                    .block_on(ops.command_async(
                        session.to_owned(),
                        "req-asset".to_owned(),
                        operation.to_owned(),
                        serde_json::to_vec(&payload).unwrap(),
                    ))
            };
        
        
        let v2 = Arc::new(JsonlStore::open_lock_only(&source_root).expect("v2 store"));
        let v2_ops = HistoryOps::new(v2);
        let want_get = read(
            &v2_ops,
            "asset_get",
            serde_json::json!({ "assetId": "asset_probe" }),
        )
        .expect("v2 asset_get");
        let want_page = read(&v2_ops, "asset_page", serde_json::json!({})).expect("v2 asset_page");
        assert_eq!(
            serde_json::from_slice::<Value>(&want_get).unwrap()["assetId"],
            "asset_probe"
        );
        assert_eq!(
            serde_json::from_slice::<Value>(&want_page).unwrap()["items"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        drop(v2_ops);

        let target = temp_root("asset-target").join("v3");
        let layout = V3Layout::new(&target);
        layout.prepare().unwrap();
        let (lock, store) = store_for(&layout);
        let source = V2JsonlSource::from_root(&source_root);
        let outcome = run(&store, &source, lock, 1, &ImportProgress::default()).expect("pass");
        assert_eq!(outcome.sessions, 1, "{outcome:?}");
        assert!(outcome.failed.is_empty(), "{outcome:?}");
        drop(store);

        
        
        let jsonl =
            Arc::new(JsonlStore::open_lock_only(&layout.store_root()).expect("lock-only jsonl"));
        let v3 = Arc::new(V3Store::new(layout.clone(), jsonl.lock().clone()));
        let v3_ops = HistoryOps::with_engine(jsonl, Engine::V3(v3));
        let got_get = read(
            &v3_ops,
            "asset_get",
            serde_json::json!({ "assetId": "asset_probe" }),
        )
        .expect("v3 asset_get");
        let got_page = read(&v3_ops, "asset_page", serde_json::json!({})).expect("v3 asset_page");
        assert_eq!(got_get, want_get);
        assert_eq!(got_page, want_page);

        drop(v3_ops);
        std::fs::remove_dir_all(&source_root).unwrap();
        std::fs::remove_dir_all(target.parent().unwrap()).unwrap();
    }

    
    
    
    #[test]
    fn a_healthy_session_converts_and_its_row_matches_the_v2_summary() {
        let source_root = v2_root("row-match-source");
        seed_v2_runtime(&source_root, "ars_row_match", "from-records");
        assert!(
            v2_layout::session_dir(&source_root, "ars_row_match")
                .unwrap()
                .join("list-summary.json")
                .is_file(),
            "the v2 store published a list row for the comparison"
        );

        let target = temp_root("row-match-target").join("v3");
        let layout = V3Layout::new(&target);
        layout.prepare().unwrap();
        let (lock, store) = store_for(&layout);
        let source = V2JsonlSource::from_root(&source_root);

        let outcome = run(&store, &source, lock, 1, &ImportProgress::default()).expect("pass");
        assert_eq!(outcome.sessions, 1, "{outcome:?}");
        assert!(outcome.failed.is_empty(), "{outcome:?}");
        assert!(layout.log_dir("ars_row_match").unwrap().is_dir());

        drop(store);
        std::fs::remove_dir_all(&source_root).unwrap();
        std::fs::remove_dir_all(target.parent().unwrap()).unwrap();
    }

    
    
    
    
    #[test]
    fn a_projected_row_that_differs_from_the_v2_summary_is_not_verified() {
        let source_root = v2_root("row-drift-source");
        seed_v2_runtime(&source_root, "ars_row_drift", "from-records");
        let summary_path = v2_layout::session_dir(&source_root, "ars_row_drift")
            .unwrap()
            .join("list-summary.json");
        let mut summary: Value =
            serde_json::from_slice(&std::fs::read(&summary_path).unwrap()).unwrap();
        assert_eq!(summary["row"]["h"]["title"], "from-records");
        summary["row"]["h"]["title"] = Value::String("from-summary".to_owned());
        std::fs::write(&summary_path, serde_json::to_vec(&summary).unwrap()).unwrap();

        let target = temp_root("row-drift-target").join("v3");
        let layout = V3Layout::new(&target);
        layout.prepare().unwrap();
        let (lock, store) = store_for(&layout);
        let source = V2JsonlSource::from_root(&source_root);

        let outcome = run(&store, &source, lock, 1, &ImportProgress::default()).expect("pass");
        assert_eq!(outcome.sessions, 0, "{outcome:?}");
        assert_eq!(outcome.failed.len(), 1, "{outcome:?}");
        assert_eq!(outcome.failed[0].id, "ars_row_drift");
        assert!(
            outcome.failed[0].error.contains("list-summary"),
            "the disagreement is named: {outcome:?}"
        );
        assert!(
            !layout.log_dir("ars_row_drift").unwrap().is_dir(),
            "nothing was published for an unverified session"
        );
        let meta = store
            .meta("ars_row_drift")
            .unwrap()
            .expect("import_failed row");
        assert_eq!(meta.rev, 0);
        assert!(meta.extra.contains_key(IMPORT_FAILED), "{meta:?}");
        assert_eq!(imported(&layout).expect("imported.json").failed.len(), 1);

        drop(store);
        std::fs::remove_dir_all(&source_root).unwrap();
        std::fs::remove_dir_all(target.parent().unwrap()).unwrap();
    }

    
    
    
    
    
    
    #[test]
    fn a_converted_payload_is_published_in_the_blob_store() {
        let source_root = v2_root("shard-source");
        let big = "x".repeat(crate::storage::v3::BLOB_THRESHOLD + 32);
        crate::storage::v3::compat::doubles::seed_v2_session(
            &source_root,
            "ars_shard",
            vec![(
                "runtime.message".to_owned(),
                serde_json::json!({ "id": "m0", "content": big }),
            )],
        );
        let target = temp_root("shard-target").join("v3");
        let layout = V3Layout::new(&target);
        layout.prepare().unwrap();
        let (lock, store) = store_for(&layout);
        let source = V2JsonlSource::from_root(&source_root);
        let outcome =
            run(&store, &source, lock.clone(), 1, &ImportProgress::default()).expect("pass");
        assert_eq!(outcome.failed.len(), 0, "{outcome:?}");
        let blob = store
            .stored_frames("ars_shard")
            .unwrap()
            .iter()
            .find_map(|frame| {
                let content = frame.value.get("value")?.get("content")?;
                is_blob_ref(content).map(|raw| BlobId::parse(raw).unwrap())
            })
            .expect("the large payload is externalised");
        
        assert!(
            fs::read_dir(layout.blobs())
                .map(|entries| entries.count())
                .unwrap_or(0)
                > 0,
            "the payload blob was written"
        );
        assert!(
            fs::read_dir(layout.payloads())
                .map(|entries| entries.count())
                .unwrap_or(0)
                == 0,
            "the old payload shard stream must stay empty"
        );
        drop(store);
        drop(lock);

        
        let fresh = test_store(layout.root());
        assert_eq!(&*fresh.blob(&blob).unwrap(), big.as_bytes());

        drop(fresh);
        std::fs::remove_dir_all(&source_root).unwrap();
        std::fs::remove_dir_all(target.parent().unwrap()).unwrap();
    }

    
    
    
    
    
    
    
    
    
    
    
    
    #[test]
    fn the_workers_convert_sessions_at_the_same_time() {
        let source_root = v2_root("parallel-source");
        let sessions = 8;
        for index in 0..sessions {
            write_v2_session(&source_root, &format!("ars_parallel_{index}"), 2);
        }
        let source = V2JsonlSource::from_root(&source_root);
        let pass = |root: &Path, workers: usize| {
            let layout = V3Layout::new(root);
            layout.prepare().unwrap();
            let (lock, store) = store_for(&layout);
            let outcome =
                run(&store, &source, lock, workers, &ImportProgress::default()).expect("pass");
            assert_eq!(outcome.sessions, sessions, "{outcome:?}");
        };

        let serial_root = temp_root("parallel-serial").join("v3");
        let four_root = temp_root("parallel-four").join("v3");
        {
            let _armed = probe::arm(&serial_root, 200);
            pass(&serial_root, 1);
            assert_eq!(probe::peak(), 1, "one worker cannot overlap itself");
        }
        {
            let _armed = probe::arm(&four_root, 200);
            pass(&four_root, 4);
            assert!(
                probe::peak() >= 2,
                "four workers must convert at the same time, peak was {}",
                probe::peak()
            );
        }

        std::fs::remove_dir_all(&source_root).unwrap();
        std::fs::remove_dir_all(serial_root.parent().unwrap()).unwrap();
        std::fs::remove_dir_all(four_root.parent().unwrap()).unwrap();
    }

    #[test]
    fn a_pass_records_when_the_copies_with_no_original_become_deletable() {
        let home = temp_root("pass-keeps-copies");
        let layout = V3Layout::new(home.join("v3"));
        layout.prepare().unwrap();
        
        
        let copies = layout.sidecar().join("jsonl").join(SESSIONS_DIR);
        let id = "ars_orphan_copy";
        std::fs::create_dir_all(
            copies
                .join(v2_layout::shard(id))
                .join(v2_layout::encode_session_component(id)),
        )
        .unwrap();
        let source_root = v2_root("pass-keeps-copies-source");
        write_v2_session(&source_root, "ars_import_probe", 1);
        let (lock, store) = store_for(&layout);
        let source = V2JsonlSource::from_root(&source_root);

        let outcome =
            run(&store, &source, lock.clone(), 1, &ImportProgress::default()).expect("pass");
        assert_eq!(outcome.failed.len(), 0, "{outcome:?}");
        let record = imported(&layout).expect("imported.json");
        assert_eq!(
            record.copies_kept_until,
            Some(record.at + COPIES_KEPT_SECS),
            "the pass that converted is the one that knows which copies have no original"
        );
        
        
        run(&store, &source, lock, 1, &ImportProgress::default()).expect("second pass");
        let again = imported(&layout).expect("imported.json");
        assert_eq!(again.copies_kept_until, record.copies_kept_until);
        assert_eq!(again.sessions, record.sessions);

        drop(store);
        std::fs::remove_dir_all(&source_root).unwrap();
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn a_marker_that_does_not_hash_to_its_address_fails_verification() {
        let source_root = v2_root("tamper-source");
        
        
        let big = "x".repeat(crate::storage::v3::BLOB_THRESHOLD + 32);
        crate::storage::v3::compat::doubles::seed_v2_session(
            &source_root,
            "ars_tamper",
            vec![(
                "runtime.message".to_owned(),
                serde_json::json!({ "id": "m0", "content": big }),
            )],
        );
        let target = temp_root("tamper-target").join("v3");
        let layout = V3Layout::new(&target);
        layout.prepare().unwrap();
        let (lock, store) = store_for(&layout);
        let staged = staged_for(&store, &lock, "tamper");
        let source = V2JsonlSource::from_root(&source_root);
        let export = source.export("ars_tamper").expect("export");
        assert_eq!(
            export.blobs.len(),
            1,
            "the fixture payload must be externalised, or there is no marker to tamper with"
        );
        let expected =
            crate::storage::v3::project::ReplayState::of(&source.index("ars_tamper").unwrap());
        
        
        let blobs = crate::storage::v3::blobs::BlobStore::new(store.layout());
        for (blob, bytes) in &export.blobs {
            assert_eq!(&blobs.put(bytes).unwrap(), blob, "addressed by its bytes");
        }
        staged.append("ars_tamper", &export.frames).unwrap();
        
        
        let blob = export
            .frames
            .iter()
            .find_map(|frame| {
                let mut found = None;
                let mut walk = |value: &Value| {
                    if found.is_none() {
                        if let Some(raw) = is_blob_ref(value) {
                            found = BlobId::parse(raw).ok();
                        }
                    }
                };
                fn visit(value: &Value, walk: &mut dyn FnMut(&Value)) {
                    walk(value);
                    match value {
                        Value::Array(items) => items.iter().for_each(|item| visit(item, walk)),
                        Value::Object(map) => map.values().for_each(|child| visit(child, walk)),
                        _ => {}
                    }
                }
                visit(&frame.value, &mut walk);
                found
            })
            .expect("the converted frame carries the payload marker");
        std::fs::write(layout.blob_path(&blob), b"tampered").unwrap();
        let error = verify_and_publish_meta(
            &source,
            &store,
            &staged,
            &export,
            Some(&expected),
            None,
        )
        .expect_err("a tampered payload must not verify");
        assert!(
            matches!(&error, V3Error::NotVerified(reason) if reason.contains("hash")),
            "{error}"
        );
        std::fs::remove_dir_all(&source_root).unwrap();
        std::fs::remove_dir_all(target.parent().unwrap()).unwrap();
    }

    #[test]
    fn an_interrupted_pass_leaves_no_staging_directory() {
        let source_root = v2_root("staging-source");
        write_v2_session(&source_root, "ars_staging", 1);
        let target = temp_root("staging-target").join("v3");
        let layout = V3Layout::new(&target);
        layout.prepare().unwrap();
        let (lock, store) = store_for(&layout);
        
        
        let stale = layout
            .staged(&layout.sessions().join(format!("{STAGING_PREFIX}0")))
            .session_dir("ars_staging")
            .unwrap();
        std::fs::create_dir_all(&stale).unwrap();
        std::fs::write(stale.join("meta.json"), b"{}").unwrap();

        let source = V2JsonlSource::from_root(&source_root);
        let outcome = run(&store, &source, lock, 1, &ImportProgress::default()).expect("pass");
        assert_eq!(outcome.sessions, 1, "{outcome:?}");
        assert!(
            !layout
                .sessions()
                .join(format!("{STAGING_PREFIX}0"))
                .exists()
        );
        assert!(layout.meta_path("ars_staging").unwrap().is_file());

        std::fs::remove_dir_all(&source_root).unwrap();
        std::fs::remove_dir_all(target.parent().unwrap()).unwrap();
    }

    #[test]
    fn replace_one_swaps_a_damaged_copy_after_the_new_one_verifies() {
        let source_root = v2_root("replace-source");
        write_v2_session(&source_root, "ars_replace", 3);
        let target = temp_root("replace-target").join("v3");
        let layout = V3Layout::new(&target);
        layout.prepare().unwrap();
        let (lock, store) = store_for(&layout);
        let staged = staged_for(&store, &lock, "replace");
        let source = V2JsonlSource::from_root(&source_root);
        convert_one(&source, &store, &staged, "ars_replace").unwrap();
        
        let log = layout.log_dir("ars_replace").unwrap();
        let first = std::fs::read_dir(&log)
            .unwrap()
            .flatten()
            .next()
            .expect("log file")
            .path();
        std::fs::write(&first, b"\xff\xff\xff\xff").unwrap();

        let report = replace_one(&source, &store, &staged, "ars_replace").unwrap();
        assert_eq!(report.frames, 4);
        let restored = store.frames("ars_replace").unwrap();
        assert_eq!(restored.len(), 4);

        drop(lock);
        std::fs::remove_dir_all(&source_root).unwrap();
        std::fs::remove_dir_all(target.parent().unwrap()).unwrap();
    }

    #[test]
    fn source_root_prefers_the_copy_inside_the_v3_root() {
        let home = temp_root("source-root");
        let layout = V3Layout::new(home.join("v3"));
        assert_eq!(source_root(&layout), None, "nothing to convert");

        let sibling = home.join(V2_ROOT_NAME).join(SIDECAR_DIR).join("jsonl");
        std::fs::create_dir_all(sibling.join(SESSIONS_DIR)).unwrap();
        assert_eq!(source_root(&layout), Some(sibling.clone()));

        let in_place = layout.sidecar().join("jsonl");
        std::fs::create_dir_all(in_place.join(SESSIONS_DIR)).unwrap();
        assert_eq!(source_root(&layout), Some(in_place));

        std::fs::remove_dir_all(home).unwrap();
    }

    
    fn write_converted_meta(layout: &V3Layout, id: &str) {
        let meta = SessionMeta {
            title: Some(format!("title of {id}")),
            ..SessionMeta::new(id)
        };
        crate::storage::v3::row_cache::write_atomic(layout, &meta).unwrap();
    }

    
    fn write_failed_meta(layout: &V3Layout, id: &str) {
        let mut meta = SessionMeta::new(id);
        meta.extra.insert(
            IMPORT_FAILED.to_owned(),
            serde_json::json!({ "error": "x" }),
        );
        crate::storage::v3::row_cache::write_atomic(layout, &meta).unwrap();
    }

    #[test]
    fn a_copy_is_deleted_as_soon_as_the_v3_root_has_the_session() {
        let home = temp_root("cleanup");
        let layout = V3Layout::new(home.join("v3"));
        layout.prepare().unwrap();
        let copies = layout.sidecar().join("jsonl").join(SESSIONS_DIR);
        let originals = home
            .join(V2_ROOT_NAME)
            .join(SIDECAR_DIR)
            .join("jsonl")
            .join(SESSIONS_DIR);
        
        
        for (id, original) in [("ars_has_original", true), ("ars_no_original", false)] {
            let component = v2_layout::encode_session_component(id);
            std::fs::create_dir_all(copies.join(v2_layout::shard(id)).join(&component)).unwrap();
            write_converted_meta(&layout, id);
            if original {
                std::fs::create_dir_all(originals.join(v2_layout::shard(id)).join(&component))
                    .unwrap();
            }
        }
        
        
        let unconverted = "ars_unconverted";
        let unconverted_component = v2_layout::encode_session_component(unconverted);
        std::fs::create_dir_all(
            copies
                .join(v2_layout::shard(unconverted))
                .join(&unconverted_component),
        )
        .unwrap();
        let record = ImportedRecord {
            source: originals.display().to_string(),
            at: 0,
            sessions: 2,
            failed: Vec::new(),
            copies_kept_until: None,
        };
        let report = cleanup_copies(&layout, &record, 100);
        assert_eq!(report.deleted, 2, "{report:?}");
        assert_eq!(report.kept, 1);
        for id in ["ars_has_original", "ars_no_original"] {
            let component = v2_layout::encode_session_component(id);
            assert!(!copies.join(v2_layout::shard(id)).join(&component).exists());
        }
        assert!(
            copies
                .join(v2_layout::shard(unconverted))
                .join(&unconverted_component)
                .is_dir()
        );
        
        let kept_original = v2_layout::encode_session_component("ars_has_original");
        assert!(
            originals
                .join(v2_layout::shard("ars_has_original"))
                .join(&kept_original)
                .is_dir()
        );

        
        
        let record = ImportedRecord {
            copies_kept_until: Some(50),
            ..record
        };
        let report = cleanup_copies(&layout, &record, 100);
        assert_eq!(report.deleted, 1, "{report:?}");
        std::fs::remove_dir_all(home).unwrap();
    }

    
    
    
    
    #[test]
    fn a_failed_conversion_keeps_its_copy_only_while_no_original_exists() {
        let home = temp_root("cleanup-failed");
        let layout = V3Layout::new(home.join("v3"));
        layout.prepare().unwrap();
        let copies = layout.sidecar().join("jsonl").join(SESSIONS_DIR);
        let originals = home
            .join(V2_ROOT_NAME)
            .join(SIDECAR_DIR)
            .join("jsonl")
            .join(SESSIONS_DIR);
        for (id, original) in [("ars_failed_original", true), ("ars_failed_orphan", false)] {
            let component = v2_layout::encode_session_component(id);
            let shard = v2_layout::shard(id);
            std::fs::create_dir_all(copies.join(&shard).join(&component)).unwrap();
            write_failed_meta(&layout, id);
            if original {
                std::fs::create_dir_all(originals.join(&shard).join(&component)).unwrap();
            }
        }
        
        
        let broken = "ars_broken_copy";
        let broken_component = v2_layout::encode_session_component(broken);
        std::fs::create_dir_all(
            copies
                .join(v2_layout::shard(broken))
                .join(&broken_component),
        )
        .unwrap();
        std::fs::create_dir_all(
            originals
                .join(v2_layout::shard(broken))
                .join(&broken_component),
        )
        .unwrap();
        let meta = layout.meta_path(broken).unwrap();
        std::fs::create_dir_all(meta.parent().unwrap()).unwrap();
        std::fs::write(&meta, b"{ not a row").unwrap();

        let record = ImportedRecord {
            source: originals.display().to_string(),
            at: 0,
            sessions: 0,
            failed: Vec::new(),
            copies_kept_until: None,
        };
        let report = cleanup_copies(&layout, &record, 100);
        assert_eq!(report.deleted, 1, "{report:?}");
        assert_eq!(report.kept, 2, "{report:?}");
        let deleted = v2_layout::encode_session_component("ars_failed_original");
        assert!(
            !copies
                .join(v2_layout::shard("ars_failed_original"))
                .join(&deleted)
                .exists()
        );
        let orphan = v2_layout::encode_session_component("ars_failed_orphan");
        assert!(
            copies
                .join(v2_layout::shard("ars_failed_orphan"))
                .join(&orphan)
                .is_dir()
        );
        assert!(
            copies
                .join(v2_layout::shard(broken))
                .join(&broken_component)
                .is_dir()
        );
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn a_copy_with_no_original_gets_a_keep_deadline() {
        let home = temp_root("kept-until");
        let layout = V3Layout::new(home.join("v3"));
        layout.prepare().unwrap();
        mark_imported(
            &layout,
            &ImportedRecord {
                source: home
                    .join(V2_ROOT_NAME)
                    .join(SIDECAR_DIR)
                    .join("jsonl")
                    .display()
                    .to_string(),
                at: 1_000,
                sessions: 0,
                failed: Vec::new(),
                copies_kept_until: None,
            },
        )
        .unwrap();
        assert!(!has_orphan_copy(&layout), "nothing to keep yet");
        let copies = layout.sidecar().join("jsonl").join(SESSIONS_DIR);
        
        
        let served = "ars_served_copy";
        std::fs::create_dir_all(
            copies
                .join(v2_layout::shard(served))
                .join(v2_layout::encode_session_component(served)),
        )
        .unwrap();
        write_converted_meta(&layout, served);
        assert!(
            !has_orphan_copy(&layout),
            "a served copy needs no keep window"
        );
        
        
        let id = "ars_orphan_copy";
        std::fs::create_dir_all(
            copies
                .join(v2_layout::shard(id))
                .join(v2_layout::encode_session_component(id)),
        )
        .unwrap();
        assert!(has_orphan_copy(&layout));
        let kept = layout
            .sidecar()
            .join("jsonl")
            .join(SESSIONS_DIR)
            .join(v2_layout::shard(id))
            .join(v2_layout::encode_session_component(id));
        let current = imported(&layout).expect("imported.json");
        let report = cleanup_copies(&layout, &current, current.at);
        assert_eq!(report.deleted, 1, "{report:?}");
        assert_eq!(report.kept, 1, "{report:?}");
        assert!(
            kept.is_dir(),
            "a copy the v3 root does not have is never deleted"
        );
        note_kept_copies(&layout).unwrap();
        let record = imported(&layout).expect("imported.json");
        assert_eq!(record.copies_kept_until, Some(1_000 + COPIES_KEPT_SECS));
        
        
        let raw: Value =
            serde_json::from_slice(&std::fs::read(imported_path(&layout)).unwrap()).unwrap();
        assert_eq!(raw["copiesKeptUntil"], 1_000 + COPIES_KEPT_SECS);
        assert!(raw.get("copies_kept_until").is_none());
        
        note_kept_copies(&layout).unwrap();
        assert_eq!(
            imported(&layout).unwrap().copies_kept_until,
            Some(1_000 + COPIES_KEPT_SECS)
        );
        
        std::fs::write(
            imported_path(&layout),
            br#"{"source":"","at":1000,"sessions":0,"failed":[],"copies_kept_until":7}"#,
        )
        .unwrap();
        assert_eq!(
            imported(&layout).expect("legacy marker").copies_kept_until,
            Some(7)
        );
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn the_v2_root_is_marked_read_only_once_v3_serves_it() {
        let home = temp_root("freeze");
        let layout = V3Layout::new(home.join("v3"));
        layout.prepare().unwrap();
        
        freeze_v2_root(&layout).unwrap();
        assert!(!home.join(V2_ROOT_NAME).exists());

        let v2 = home.join(V2_ROOT_NAME);
        std::fs::create_dir_all(&v2).unwrap();
        freeze_v2_root(&layout).unwrap();
        let lock: Value =
            serde_json::from_slice(&std::fs::read(v2.join(READONLY_LOCK_FILE)).unwrap()).unwrap();
        assert_eq!(lock["pid"], std::process::id());
        let marker: Value =
            serde_json::from_slice(&std::fs::read(v2.join(UPGRADED_MARKER_FILE)).unwrap()).unwrap();
        assert_eq!(marker["root"], layout.root().display().to_string());
        
        
        let before = std::fs::read(v2.join(UPGRADED_MARKER_FILE)).unwrap();
        freeze_v2_root(&layout).unwrap();
        assert_eq!(
            std::fs::read(v2.join(UPGRADED_MARKER_FILE)).unwrap(),
            before
        );
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn a_path_outside_the_session_tree_is_refused_and_left_alone() {
        let home = temp_root("cleanup-guard");
        let layout = V3Layout::new(home.join("v3"));
        layout.prepare().unwrap();
        let copies = layout.sidecar().join("jsonl").join(SESSIONS_DIR);
        std::fs::create_dir_all(&copies).unwrap();
        assert!(!is_session_copy(&copies, &copies.join("aa")));
        assert!(!is_session_copy(
            &copies,
            &home.join("v3").join("meta.json")
        ));
        assert!(is_session_copy(&copies, &copies.join("aa").join("ars_x")));

        
        
        let outside = layout
            .sidecar()
            .join("jsonl")
            .join("elsewhere")
            .join("aa")
            .join("ars_x");
        std::fs::create_dir_all(&outside).unwrap();
        assert!(!may_delete_session_copy(&copies, &outside));
        assert!(outside.is_dir(), "a rejected path is never deleted");
        
        
        std::fs::create_dir_all(copies.join("aa").join("ars_x")).unwrap();
        assert!(!may_delete_session_copy(&copies, &copies.join("aa")));
        assert!(copies.join("aa").join("ars_x").is_dir());
        std::fs::remove_dir_all(home).unwrap();
    }
}
