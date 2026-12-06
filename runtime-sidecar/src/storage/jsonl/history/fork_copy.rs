

use super::*;
use crate::storage::jsonl::portable_io::PositionedFileExt;
use crate::storage::jsonl::{
    record::Record,
    seglog::{self, Segment},
};
use serde_json::json;
use std::fs::{self, File};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};

use super::super::fork_progress::{Progress, clear_progress};
use super::super::fork_remap::ForkRemap;

fn invalid(text: &str) -> HistoryError {
    HistoryError::InvalidCommand(text.into())
}

fn validate_fork_source(
    index: &SessionIndex,
    source_id: &str,
    value: &Value,
) -> Result<(), HistoryError> {
    if value["allowSourceChanges"] != true {
        let expected = required_u64(value, "expectedRevision")?;
        if expected != index.head.revision {
            return Err(HistoryError::RevisionConflict {
                expected,
                actual: index.head.revision,
            });
        }
    }
    if value["fullHistory"] != true {
        let pin = required_string(value, "checkpointId")?;
        let saved = index
            .aux_value(&format!("pin\0{pin}"))
            .ok_or_else(|| HistoryError::ObjectMissing(pin.into()))?;
        let message_id = saved["metadata"]["messageId"]
            .as_str()
            .ok_or_else(|| invalid("fork checkpoint has no message"))?;
        let key = super::super::identity_key("message", source_id, message_id);
        let boundary = index
            .aux_value("context\0current")
            .and_then(|v| v["throughRevision"].as_u64());
        if boundary.is_some_and(|boundary| {
            index
                .first_revision
                .get(&key)
                .is_some_and(|r| *r <= boundary)
        }) {
            return Err(HistoryError::ReadOnlyHistory);
        }
    }
    Ok(())
}

fn write_record(file: &mut BufWriter<File>, record: &Record) -> Result<(), HistoryError> {
    let bytes = record.encode();
    if bytes.len() > crate::storage::jsonl::seglog::MAX_FRAME {
        return Err(invalid("fork record exceeds frame bounds"));
    }
    file.write_all(&(bytes.len() as u32).to_le_bytes())?;
    file.write_all(&bytes)?;
    Ok(())
}



struct ForkSource {
    head: super::super::HistoryHead,
    revision: u64,
    pin_ids: Vec<String>,
    context_current: Option<Value>,
    object_count: usize,
    log: Segment,
    length: u64,
    legacy: Option<(Segment, u64)>,
    resources: Vec<ResourceExtent>,
}



fn aborted() -> crate::storage::jsonl::error::JsonlError {
    crate::storage::jsonl::error::JsonlError::io(std::io::Error::new(
        std::io::ErrorKind::Other,
        "fork copy aborted",
    ))
}




fn scan_entity_ids(
    log: &Segment,
    end: u64,
    remap: &mut ForkRemap,
    progress: &mut Progress<'_>,
) -> Result<(), HistoryError> {
    let mut failure: Option<HistoryError> = None;
    let outcome = log.visit(0, end, |offset, payload| {
        if failure.is_some() {
            return Ok(());
        }
        match serde_json::from_slice::<Record>(payload) {
            Ok(Record::HistoryObject(object)) => {
                if indexed_kind(&object.kind, &object.value).is_some() {
                    if let Some(id) = object.value["id"].as_str() {
                        remap.seed_entity(id);
                    }
                }
            }
            Ok(_) => {}
            Err(_) => {
                failure = Some(invalid("invalid fork source record"));
                return Err(aborted());
            }
        }
        progress.advance(
            offset + payload.len() as u64 + seglog::HEADER_BYTES as u64,
            remap.entity_count() as u64,
        );
        Ok(())
    });
    if let Some(error) = failure {
        return Err(error);
    }
    outcome.map_err(convert_io)?;
    Ok(())
}


fn copy_frames(
    log: &Segment,
    end: u64,
    base: u64,
    remap: &mut ForkRemap,
    output: &mut BufWriter<File>,
    progress: &mut Progress<'_>,
) -> Result<u64, HistoryError> {
    let mut failure: Option<HistoryError> = None;
    let mut records = 0_u64;
    let outcome = log.visit(0, end, |offset, payload| {
        if failure.is_some() {
            return Ok(());
        }
        let record = match serde_json::from_slice::<Record>(payload) {
            Ok(record) => record,
            Err(_) => {
                failure = Some(invalid("invalid fork source record"));
                return Err(aborted());
            }
        };
        match remap.record(record) {
            Ok(Some(record)) => {
                if let Err(error) = write_record(output, &record) {
                    failure = Some(error);
                    return Err(aborted());
                }
                records += 1;
            }
            Ok(None) => {}
            Err(error) => {
                failure = Some(error);
                return Err(aborted());
            }
        }
        progress.advance(
            base + offset + payload.len() as u64 + seglog::HEADER_BYTES as u64,
            records,
        );
        Ok(())
    });
    if let Some(error) = failure {
        return Err(error);
    }
    outcome.map_err(convert_io)?;
    Ok(records)
}

impl HistoryTask {
    pub(super) fn fork_copy(
        &self,
        target_id: &str,
        request_id: &str,
        value: &Value,
    ) -> Result<Vec<u8>, HistoryError> {
        let source_id = required_string(value, "sourceSessionId")?;
        if source_id == target_id {
            return Err(invalid("fork target must differ from source"));
        }
        let target = self.session(target_id)?;
        let receipt_key = receipt_key(target_id, request_id);
        let identity = receipt_identity(target_id, "fork_copy", value)?;
        {
            let mut guard = target.lock.lock();
            if guard.failed && guard.index.receipts.contains_key(&receipt_key) {
                match &self.engine {
                    Engine::V3(store) => {
                        let path = store
                            .layout()
                            .log_dir(target_id)
                            .map_err(v3_io)?
                            .join(crate::storage::v3::line_log::LOG_FILE);
                        File::open(path)?.sync_all()?;
                    }
                    Engine::V2 => {
                        File::open(history_path(self.root(), target_id)?)?.sync_all()?;
                    }
                }
                guard.failed = false;
            }
            if guard.failed {
                return Err(invalid("fork target writer requires reopen"));
            }
            if let Some(receipt) = guard.index.receipts.get(&receipt_key) {
                if receipt.identity != identity {
                    return Err(HistoryError::RequestConflict);
                }
                if let Engine::V3(store) = &self.engine {
                    let directory = store.layout().session_dir(target_id).map_err(v3_io)?;
                    crate::storage::v3::fork_base::clear_staging(&directory);
                }
                return Ok(receipt.result.clone());
            }
        }
        layout::validate_session_id(source_id).map_err(convert_io)?;
        let source = self.session(source_id)?;
        
        
        if let Engine::V3(store) = &self.engine {
            return self.fork_copy_v3(
                store,
                &target,
                &source,
                target_id,
                source_id,
                request_id,
                value,
                receipt_key,
                identity,
            );
        }
        let pins = ResourcePins::new(
            history_path(self.root(), target_id)?
                .join(format!(".fork-pins-{}", uuid::Uuid::new_v4())),
        )?;
        
        
        let captured = {
            let guard = source.lock.lock();
            validate_fork_source(&guard.index, source_id, value)?;
            let directory = history_path(self.root(), source_id)?;
            
            
            
            
            let legacy_path = directory.join("history.000000");
            let legacy = if legacy_path.exists() {
                let length = fs::metadata(&legacy_path)?.len();
                let log = Segment::open_readonly(&legacy_path).map_err(convert_io)?;
                Some((log, length))
            } else {
                None
            };
            let source_log = Segment::open_readonly(&directory.join(super::super::HISTORY_FILE))
                .map_err(convert_io)?;
            let mut resources = Vec::new();
            let source_dir = history_path(self.root(), source_id)?;
            for name in ["blobs", "metadata"] {
                capture_resources(
                    &source_dir.join(name),
                    Path::new(name),
                    &pins.0,
                    &mut resources,
                )?;
            }
            let head = guard.index.head.clone();
            let revision = head.revision;
            let pin_ids: Vec<String> = guard
                .index
                .aux_entries("pin\0")
                .map(|(key, _)| key.trim_start_matches("pin\0").to_owned())
                .collect();
            let context_current = guard.index.aux_value("context\0current").cloned();
            let object_count = guard.index.object_ids().count();
            ForkSource {
                head,
                revision,
                pin_ids,
                context_current,
                object_count,
                log: source_log,
                length: guard.file.position(),
                legacy,
                resources,
            }
        };
        let mut guard = target.lock.lock();
        layout::ensure_not_deleted(self.root(), target_id).map_err(convert_io)?;
        if let Some(receipt) = guard.index.receipts.get(&receipt_key) {
            if receipt.identity != identity {
                return Err(HistoryError::RequestConflict);
            }
            return Ok(receipt.result.clone());
        }
        if guard.index.order.values().any(|object| {
            object.kind != "runtime.context"
                && !(object.kind == "runtime.event" && object.value["type"] == "session_started")
        }) {
            return Err(invalid("fork target history must be empty"));
        }
        let directory = history_path(self.root(), target_id)?;
        let staging = directory.join(format!(
            ".fork-{}",
            layout::sha256_hex(request_id.as_bytes())
        ));
        
        
        if staging.exists() {
            fs::remove_dir_all(&staging)?;
        }
        fs::create_dir_all(&staging)?;
        let result = (|| {
            let mut remap = ForkRemap::new(source_id, target_id);
            let total =
                captured.length + captured.legacy.as_ref().map(|(_, end)| *end).unwrap_or(0);
            let mut progress = Progress::new(target_id, total);
            
            
            
            
            if let Some((legacy_log, end)) = &captured.legacy {
                scan_entity_ids(legacy_log, *end, &mut remap, &mut progress)?;
            }
            scan_entity_ids(&captured.log, captured.length, &mut remap, &mut progress)?;
            for id in &captured.pin_ids {
                remap.seed_entity(id);
            }
            let path = staging.join(super::super::HISTORY_FILE);
            let mut output = BufWriter::with_capacity(256 * 1024, File::create(&path)?);
            progress.phase("copy", 45, 95);
            let mut copied_records = 0_u64;
            let mut base = 0_u64;
            if let Some((legacy_log, end)) = &captured.legacy {
                copied_records += copy_frames(
                    legacy_log,
                    *end,
                    base,
                    &mut remap,
                    &mut output,
                    &mut progress,
                )?;
                base += *end;
            }
            copied_records += copy_frames(
                &captured.log,
                captured.length,
                base,
                &mut remap,
                &mut output,
                &mut progress,
            )?;
            let copied_bytes = total;
            progress.stage("publish", total);
            let mut final_head = captured.head.clone();
            final_head.session_id = target_id.into();
            final_head.object_id = final_head
                .object_id
                .map(|id| {
                    remap
                        .mapped_object(&id)
                        .cloned()
                        .ok_or_else(|| invalid("fork final head missing"))
                })
                .transpose()?;
            write_record(
                &mut output,
                &Record::HistoryAux(AuxRecord::RebuildHead(final_head)),
            )?;
            
            
            
            for (old, new) in remap.objects() {
                write_record(
                    &mut output,
                    &Record::HistoryAux(AuxRecord::Set(
                        format!("fork\0object\0{old}"),
                        Some(json!(new)),
                    )),
                )?;
            }
            let current = captured.context_current.clone().map(|mut v| {
                remap.value(&mut v, "");
                v
            });
            write_record(
                &mut output,
                &Record::HistoryAux(AuxRecord::Set("context\0current".into(), current)),
            )?;
            write_record(
                &mut output,
                &Record::HistoryAux(AuxRecord::Set("context\0active".into(), None)),
            )?;
            let metadata = value.get("sessionMetadata").cloned().unwrap_or(Value::Null);
            let mut transformed_metadata = metadata;
            remap.value(&mut transformed_metadata, "");
            let result = serialized(
                &json!({"revision":captured.revision,"objectCount":captured.object_count,
                "sourceRevision":captured.revision,"copiedBytes":copied_bytes,"copiedRecords":copied_records,
                "sessionMetadata":transformed_metadata}),
            )?;
            write_record(
                &mut output,
                &Record::HistoryReceipt(HistoryReceipt {
                    key: receipt_key,
                    identity,
                    result: result.clone(),
                }),
            )?;
            write_record(
                &mut output,
                &Record::HistorySeal {
                    c: captured.revision,
                },
            )?;
            output.flush()?;
            output.get_ref().sync_all()?;
            drop(output);
            for resource in &captured.resources {
                copy_resource(resource, &staging)?;
            }
            for name in ["blobs", "metadata"] {
                if staging.join(name).exists() {
                    
                    
                    if directory.join(name).exists() {
                        fs::remove_dir_all(directory.join(name))?;
                    }
                    fs::rename(staging.join(name), directory.join(name))?;
                }
            }
            
            let mut index = SessionIndex::empty(target_id);
            let committed =
                super::super::replay_into(&path, &mut index, false, 0).map_err(convert_io)?;
            if committed != fs::metadata(&path)?.len() {
                return Err(invalid("fork copy has an uncommitted tail"));
            }
            let destination = directory.join(super::super::HISTORY_FILE);
            let mut replacement =
                crate::storage::jsonl::file::AppendFile::open_committed(&path, committed)
                    .map_err(convert_io)?;
            replacement.relocate(destination.clone());
            #[cfg(test)]
            if value["testFailBeforePublish"] == true {
                return Err(HistoryError::FileIo("injected publish failure".into()));
            }
            fs::rename(&path, destination)?;
            guard.file = Box::new(crate::storage::session_log::V2SessionLog::from_append(
                replacement,
                directory.join(super::super::LEGACY_HISTORY_FILE),
            ));
            guard.index = index;
            guard.checkpoint_offset = 0;
            guard.checkpoint_generation += 1;
            guard.published.store(Arc::new(guard.index.clone()));
            target.published.store(Arc::new(guard.index.clone()));
            #[cfg(unix)]
            if let Err(error) = File::open(&directory).and_then(|file| file.sync_all()) {
                guard.failed = true;
                return Err(error.into());
            }
            Ok(result)
        })();
        clear_progress(target_id);
        let cleanup = fs::remove_dir_all(&staging);
        match result {
            Err(error) => Err(error),
            Ok(result) => {
                cleanup?;
                Ok(result)
            }
        }
    }

    
    
    
    
    
    
    
    #[allow(clippy::too_many_arguments)]
    fn fork_copy_v3(
        &self,
        store: &std::sync::Arc<crate::storage::v3::V3Store>,
        target: &std::sync::Arc<HistorySession>,
        source: &std::sync::Arc<HistorySession>,
        target_id: &str,
        source_id: &str,
        request_id: &str,
        value: &Value,
        receipt_key: String,
        identity: String,
    ) -> Result<Vec<u8>, HistoryError> {
        use crate::storage::v3::V3StoreApi;
        use crate::storage::v3::fork_base::{self, BaseEntry, ForkBase};

        let target_directory = store.layout().session_dir(target_id).map_err(v3_io)?;
        let source_directory = store.layout().session_dir(source_id).map_err(v3_io)?;
        
        
        let (head, own_frames, object_count, bases, own_name, staging) = {
            let guard = source.lock.lock();
            let head = &guard.index.head;
            validate_fork_source(&guard.index, source_id, value)?;
            let source_base = ForkBase::load(&source_directory, source_id).map_err(v3_io)?;
            let bases = source_base.map(|base| base.bases).unwrap_or_default();
            if bases.last().is_some_and(|entry| entry.to != source_id) {
                return Err(invalid("fork source base chain does not end at the source"));
            }
            let own_frames = u64::from(store.revision(source_id).map_err(v3_io)?);
            let staging = fork_base::staging_dir(&target_directory, request_id);
            fork_base::discard_staging(&staging);
            fs::create_dir_all(&staging)?;
            
            
            
            for entry in &bases {
                let linked_dir = source_directory.join(fork_base::FORK_DIR).join(&entry.log);
                let linked = linked_dir.join(crate::storage::v3::line_log::LOG_FILE);
                fork_base::link_log(&staging, &entry.log, &linked).map_err(v3_io)?;
                crate::storage::v3::log_prefix::link_prefix(&linked_dir, &staging.join(&entry.log))
                    .map_err(v3_io)?;
            }
            let own_name = fork_base::log_name(bases.len());
            let own_dir = store.layout().log_dir(source_id).map_err(v3_io)?;
            let own_log = own_dir.join(crate::storage::v3::line_log::LOG_FILE);
            if own_log.is_file() {
                
                
                
                crate::storage::v3::log_prefix::link_prefix(&own_dir, &staging.join(&own_name))
                    .map_err(v3_io)?;
                crate::storage::v3::log_prefix::copy_tail_slice(
                    &own_dir,
                    &staging.join(&own_name),
                    own_frames,
                )
                .map_err(v3_io)?;
            } else {
                fork_base::empty_log(&staging, &own_name).map_err(v3_io)?;
            }
            (
                head.clone(),
                own_frames,
                
                
                guard.index.objects.len() + guard.index.bodies.len(),
                bases,
                own_name,
                staging,
            )
        };
        let revision = head.revision;
        let mut guard = target.lock.lock();
        layout::ensure_not_deleted(self.root(), target_id).map_err(convert_io)?;
        if let Some(receipt) = guard.index.receipts.get(&receipt_key) {
            fork_base::discard_staging(&staging);
            if receipt.identity != identity {
                return Err(HistoryError::RequestConflict);
            }
            return Ok(receipt.result.clone());
        }
        
        
        if let Some(base) = ForkBase::load(&target_directory, target_id).map_err(v3_io)? {
            fork_base::discard_staging(&staging);
            if base.request.as_deref() != Some(request_id)
                || base.identity.as_deref() != Some(identity.as_str())
            {
                return Err(HistoryError::RequestConflict);
            }
            let result = base
                .result
                .clone()
                .ok_or_else(|| invalid("fork base has no result"))?;
            let bytes = serialized(&result)?;
            if !guard.index.receipts.contains_key(&receipt_key) {
                append_fork_receipt(&mut guard, receipt_key, identity, bytes.clone())?;
            }
            
            
            
            self.sessions.remove(target_id);
            return Ok(bytes);
        }
        
        
        
        if guard.index.head.object_id.is_some()
            || guard.index.order.values().any(|object| {
                object.kind != "runtime.context"
                    && !(object.kind == "runtime.event"
                        && object.value["type"] == "session_started")
            })
        {
            fork_base::discard_staging(&staging);
            return Err(invalid("fork target history must be empty"));
        }
        let mut metadata = value.get("sessionMetadata").cloned().unwrap_or(Value::Null);
        ForkRemap::new(source_id, target_id).value(&mut metadata, "");
        let result = json!({
            "revision": revision,
            "objectCount": object_count,
            "sourceRevision": revision,
            "copiedBytes": 0,
            "copiedRecords": 0,
            "sessionMetadata": metadata,
        });
        let bytes = serialized(&result)?;
        let mut entries = bases;
        entries.push(BaseEntry {
            session: source_id.into(),
            from: source_id.into(),
            to: target_id.into(),
            frames: own_frames,
            log: own_name,
        });
        let mut base = ForkBase::new(target_id, staging.clone(), entries);
        base.request = Some(request_id.into());
        base.identity = Some(identity.clone());
        base.result = Some(result);
        if let Err(error) = fork_base::write_manifest(&staging, &base) {
            fork_base::discard_staging(&staging);
            return Err(v3_io(error));
        }
        if let Err(error) = fork_base::publish(&staging, &target_directory) {
            fork_base::discard_staging(&staging);
            return Err(v3_io(error));
        }
        tracing::info!(
            event = "storage.v3_fork_linked",
            target_session_id = target_id,
            source_session_id = source_id,
            bases = base.bases.len(),
            inherited_frames = base.total_frames(),
            own_frames,
            "Linked a forked session instead of copying its records"
        );
        
        
        append_fork_receipt(&mut guard, receipt_key, identity, bytes.clone())?;
        
        
        
        
        
        self.sessions.remove(target_id);
        Ok(bytes)
    }
}





fn append_fork_receipt(
    guard: &mut SessionState,
    key: String,
    identity: String,
    result: Vec<u8>,
) -> Result<(), HistoryError> {
    let receipt = Record::HistoryReceipt(HistoryReceipt {
        key,
        identity,
        result,
    });
    guard
        .file
        .commit(&[receipt.encode()])
        .map_err(|error| HistoryError::FileIo(error.to_string()))
}

fn v3_io(error: crate::storage::v3::V3Error) -> HistoryError {
    HistoryError::FileIo(error.to_string())
}

struct ResourceExtent {
    relative: PathBuf,
    pinned: PathBuf,
    length: u64,
}
struct ResourcePins(PathBuf);
impl ResourcePins {
    fn new(path: PathBuf) -> Result<Self, HistoryError> {
        fs::create_dir_all(&path)?;
        Ok(Self(path))
    }
}
impl Drop for ResourcePins {
    fn drop(&mut self) {
        if let Err(error) = fs::remove_dir_all(&self.0) {
            tracing::warn!(event="storage.fork_pin_cleanup_failed",error_kind=?error.kind(),"Temporary resource pins will be cleaned on reopen");
        }
    }
}




fn capture_resources(
    source: &Path,
    relative: &Path,
    pins: &Path,
    captured: &mut Vec<ResourceExtent>,
) -> Result<(), HistoryError> {
    let entries = match fs::read_dir(source) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.into()),
    };
    for entry in entries {
        let entry = entry?;
        let kind = entry.file_type()?;
        if kind.is_symlink() {
            return Err(invalid("fork resources cannot contain symlinks"));
        }
        let target = relative.join(entry.file_name());
        if kind.is_dir() {
            capture_resources(&entry.path(), &target, pins, captured)?;
        } else if kind.is_file() {
            let pinned = pins.join(&target);
            fs::create_dir_all(
                pinned
                    .parent()
                    .ok_or_else(|| invalid("invalid resource pin"))?,
            )?;
            fs::hard_link(entry.path(), &pinned)?;
            captured.push(ResourceExtent {
                relative: target,
                length: fs::metadata(&pinned)?.len(),
                pinned,
            });
        }
    }
    Ok(())
}

fn copy_resource(resource: &ResourceExtent, staging: &Path) -> Result<(), HistoryError> {
    let target = staging.join(&resource.relative);
    fs::create_dir_all(
        target
            .parent()
            .ok_or_else(|| invalid("invalid fork resource path"))?,
    )?;
    
    
    let source = File::open(&resource.pinned)?;
    if source.metadata()?.len() == resource.length && fs::copy(&resource.pinned, &target).is_ok() {
        let file = fs::OpenOptions::new().write(true).open(&target)?;
        if file.metadata()?.len() < resource.length {
            return Err(invalid("fork resource was truncated"));
        }
        file.set_len(resource.length)?;
        file.sync_all()?;
        return Ok(());
    }
    let mut output = BufWriter::with_capacity(256 * 1024, File::create(&target)?);
    let mut buffer = [0_u8; 64 * 1024];
    let mut offset = 0;
    while offset < resource.length {
        let length = (resource.length - offset).min(buffer.len() as u64) as usize;
        source.read_exact_at(&mut buffer[..length], offset)?;
        output.write_all(&buffer[..length])?;
        offset += length as u64;
    }
    output.flush()?;
    output.get_ref().sync_all()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn resource_snapshot_ignores_later_appends_and_survives_unlink() {
        let root = std::env::temp_dir().join(format!("fork-resource-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(root.join("source")).unwrap();
        fs::write(root.join("source/a"), b"committed").unwrap();
        let mut captured = Vec::new();
        let pins = ResourcePins::new(root.join("pins")).unwrap();
        capture_resources(
            &root.join("source"),
            Path::new("blobs"),
            &pins.0,
            &mut captured,
        )
        .unwrap();
        fs::OpenOptions::new()
            .append(true)
            .open(root.join("source/a"))
            .unwrap()
            .write_all(b"later")
            .unwrap();
        fs::remove_dir_all(root.join("source")).unwrap();
        copy_resource(&captured[0], &root.join("target")).unwrap();
        assert_eq!(fs::read(root.join("target/blobs/a")).unwrap(), b"committed");
        drop(pins);
        fs::remove_dir_all(root).unwrap();
    }
}
