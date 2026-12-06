



















use std::collections::{BTreeMap, HashMap};
use std::fs::{self, File};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::storage::jsonl::layout::{encode_session_component, shard};
use crate::storage::jsonl::portable_io::sync_directory;
use crate::storage::jsonl::seglog::{SegLog, Segment};

use super::error::FlowError;
use super::model::{
    AppendDraft, Channel, ChannelInput, HISTORY_CLEARED, LedgerRecord, META_FORMAT, Member,
    MetaRecord, MetaSnapshot, VoiceWindow, charter_value, history_cleared, now,
    take_voice_budget, validate_channel_id, validate_channel_settings, validate_kernel_draft,
    VOICE_BUDGET_WINDOW_MS,
};

const CHANNELS_DIR: &str = "channels";
const EVENTS_FILE: &str = "events.log";

#[cfg(test)]
pub(crate) const EVENTS_FILE_TEST: &str = EVENTS_FILE;
const META_FILE: &str = "meta.json";







const META_LOG_FILE: &str = "meta.log";
#[cfg(test)]
pub(crate) const META_LOG_TEST: &str = META_LOG_FILE;


const META_JOURNAL_COMPACT_ENTRIES: usize = 256;
#[cfg(test)]
pub(crate) const META_JOURNAL_COMPACT_TEST: usize = META_JOURNAL_COMPACT_ENTRIES;


#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MetaJournalEntry {
    key: String,
    #[serde(default)]
    value: Value,
    version: u64,
}
const META_NEXT_FILE: &str = "meta.json.next";

const FRAME_HEADER: u64 = 4;


pub const DEFAULT_LIMIT: u64 = 50;

pub const MAX_LIMIT: u64 = 500;


pub struct AppendOutcome {
    pub events: Vec<Value>,
    pub duplicates: Vec<bool>,
    pub head_seq: u64,
}


pub struct ReadPage {
    pub events: Vec<Value>,
    pub head_seq: u64,
    pub floor_seq: u64,
}



struct Receipt {
    seq: u64,
    hash: String,
}


struct ChannelHandle {
    dir: PathBuf,
    snapshot: MetaSnapshot,
    log: SegLog,
    
    meta_log: SegLog,
    
    journaled: usize,
    
    offsets: Vec<u64>,
    receipts: HashMap<String, Receipt>,
    floor_seq: u64,
}

impl ChannelHandle {
    fn open(dir: PathBuf) -> Result<Self, FlowError> {
        let snapshot =
            read_snapshot(&dir)?.ok_or_else(|| FlowError::NotFound(dir.display().to_string()))?;
        let ledger = dir.join(EVENTS_FILE);
        
        if let Err(error) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&ledger)
        {
            return Err(FlowError::Unavailable(error.to_string()));
        }
        let log = SegLog::open(&ledger)?;
        let meta_log = SegLog::open(&dir.join(META_LOG_FILE))?;
        let mut handle = Self {
            dir,
            snapshot,
            log,
            meta_log,
            journaled: 0,
            offsets: Vec::new(),
            receipts: HashMap::new(),
            floor_seq: 0,
        };
        handle.rebuild()?;
        handle.replay_meta_journal()?;
        Ok(handle)
    }

    fn head_seq(&self) -> u64 {
        self.offsets.len() as u64
    }

    
    fn rebuild(&mut self) -> Result<(), FlowError> {
        let mut offsets = Vec::new();
        let mut receipts: HashMap<String, Receipt> = HashMap::new();
        let mut floor = 0;
        let mut expected = 1u64;
        let end = self.log.len();
        self.log.visit(0, end, |offset, payload| {
            let record: LedgerRecord = serde_json::from_slice(payload).map_err(|error| {
                crate::storage::jsonl::JsonlError::corrupt(
                    &self.dir,
                    offset,
                    format!("flow record does not decode: {error}"),
                )
            })?;
            if record.seq != expected {
                return Err(crate::storage::jsonl::JsonlError::corrupt(
                    &self.dir,
                    offset,
                    format!(
                        "flow record seq {} where {expected} was expected",
                        record.seq
                    ),
                ));
            }
            expected += 1;
            if offsets.is_empty() {
                floor = record.seq;
            }
            
            
            
            if history_cleared(&record.event) {
                floor = record.seq + 1;
            }
            if let (Some(key), Some(hash)) = (&record.idempotency_key, &record.payload_hash) {
                receipts.entry(key.clone()).or_insert(Receipt {
                    seq: record.seq,
                    hash: hash.clone(),
                });
            }
            offsets.push(offset);
            Ok(())
        })?;
        self.offsets = offsets;
        
        
        receipts.retain(|_, receipt| receipt.seq > floor);
        self.receipts = receipts;
        self.floor_seq = floor;
        Ok(())
    }

    
    
    fn channel(&self) -> Channel {
        Channel {
            head_seq: self.head_seq(),
            ..self.snapshot.channel.clone()
        }
    }

    fn channel_id(&self) -> &str {
        &self.snapshot.channel.id
    }

    
    fn append_meta_journal(&mut self, entry: &MetaJournalEntry) -> Result<(), FlowError> {
        let payload = serde_json::to_vec(entry)?;
        self.meta_log.append(&[payload.as_slice()])?;
        self.meta_log.sync()?;
        self.journaled += 1;
        Ok(())
    }

    
    
    
    
    
    fn replay_meta_journal(&mut self) -> Result<(), FlowError> {
        let len = self.meta_log.len();
        let mut entries: Vec<MetaJournalEntry> = Vec::new();
        self.meta_log.visit(0, len, |_, payload| {
            if let Ok(entry) = serde_json::from_slice::<MetaJournalEntry>(payload) {
                entries.push(entry);
            }
            Ok(())
        })?;
        for entry in entries {
            let current = self
                .snapshot
                .meta
                .get(&entry.key)
                .map(|record| record.version)
                .unwrap_or(0);
            if entry.version > current {
                self.snapshot.meta.insert(
                    entry.key,
                    MetaRecord {
                        value: entry.value,
                        version: entry.version,
                    },
                );
                self.journaled += 1;
            }
        }
        Ok(())
    }

    
    
    
    
    fn compact_meta_journal(&mut self) -> Result<(), FlowError> {
        self.publish()?;
        self.meta_log.truncate(0, 0)?;
        self.meta_log.sync()?;
        self.journaled = 0;
        Ok(())
    }

    
    fn publish(&mut self) -> Result<(), FlowError> {
        let mut snapshot = self.snapshot.clone();
        snapshot.channel.head_seq = 0;
        publish_snapshot(&self.dir, &snapshot)
    }

    fn append(&mut self, drafts: &[AppendDraft]) -> Result<AppendOutcome, FlowError> {
        for draft in drafts {
            draft.validate()?;
        }
        
        let mut batch_keys: Vec<(&str, &str)> = Vec::new();
        for draft in drafts {
            let Some(key) = draft.idempotency_key.as_deref() else {
                continue;
            };
            let hash = draft.payload_hash.as_deref().unwrap_or_default();
            if let Some(existing) = self.receipts.get(key) {
                if existing.hash != hash {
                    return Err(FlowError::IdempotencyConflict {
                        key: key.to_owned(),
                    });
                }
                continue;
            }
            match batch_keys.iter().find(|(seen, _)| *seen == key) {
                Some((_, seen)) if *seen != hash => {
                    return Err(FlowError::IdempotencyConflict {
                        key: key.to_owned(),
                    });
                }
                Some(_) => {}
                None => batch_keys.push((key, hash)),
            }
        }

        let mut events = Vec::with_capacity(drafts.len());
        let mut duplicates = Vec::with_capacity(drafts.len());
        let mut written: Vec<&AppendDraft> = Vec::new();
        let mut frames: Vec<Vec<u8>> = Vec::new();
        
        let mut batch_events: Vec<(&str, Value)> = Vec::new();
        let mut next_seq = self.head_seq() + 1;

        for draft in drafts {
            let existing = match draft.idempotency_key.as_deref() {
                Some(key) => match self.receipts.get(key) {
                    Some(receipt) => Some(self.event_at(receipt.seq)?),
                    None => batch_events
                        .iter()
                        .find(|(seen, _)| *seen == key)
                        .map(|(_, event)| event.clone()),
                },
                None => None,
            };
            if let Some(event) = existing {
                events.push(event);
                duplicates.push(true);
                continue;
            }
            let at = now();
            let event = draft.event(next_seq, self.channel_id(), &at);
            let record = LedgerRecord {
                seq: next_seq,
                at,
                event: event.clone(),
                idempotency_key: draft.idempotency_key.clone(),
                payload_hash: draft.payload_hash.clone(),
            };
            frames.push(serde_json::to_vec(&record)?);
            written.push(draft);
            if let Some(key) = draft.idempotency_key.as_deref() {
                batch_events.push((key, event.clone()));
            }
            events.push(event);
            duplicates.push(false);
            next_seq += 1;
        }

        if !frames.is_empty() {
            let start_offset = self.log.len();
            let payloads: Vec<&[u8]> = frames.iter().map(Vec::as_slice).collect();
            
            self.log.append(&payloads)?;
            self.log.sync()?;
            let mut offset = start_offset;
            let first_seq = self.head_seq() + 1;
            if self.floor_seq == 0 {
                self.floor_seq = first_seq;
            }
            for (index, frame) in frames.iter().enumerate() {
                self.offsets.push(offset);
                offset += frame.len() as u64 + FRAME_HEADER;
                if let Some(key) = written[index].idempotency_key.as_deref() {
                    self.receipts.insert(
                        key.to_owned(),
                        Receipt {
                            seq: first_seq + index as u64,
                            hash: written[index].payload_hash.clone().unwrap_or_default(),
                        },
                    );
                }
            }
        }

        Ok(AppendOutcome {
            events,
            duplicates,
            head_seq: self.head_seq(),
        })
    }

    
    
    
    
    
    
    
    fn clear_history(&mut self) -> Result<(u64, u64), FlowError> {
        let seq = self.head_seq() + 1;
        let at = now();
        let event = serde_json::json!({
            "seq": seq,
            "channelId": self.channel_id(),
            "type": HISTORY_CLEARED,
            "at": at,
            "actor": { "kind": "system" },
            "payload": {},
        });
        let record = LedgerRecord {
            seq,
            at,
            event,
            idempotency_key: None,
            payload_hash: None,
        };
        let payload = serde_json::to_vec(&record)?;
        let start_offset = self.log.len();
        self.log.append(&[payload.as_slice()])?;
        self.log.sync()?;
        self.offsets.push(start_offset);
        self.floor_seq = seq + 1;
        
        
        self.receipts.clear();
        Ok((self.head_seq(), self.floor_seq))
    }

    
    fn event_at(&self, seq: u64) -> Result<Value, FlowError> {
        let start = *self
            .offsets
            .get(seq.saturating_sub(1) as usize)
            .ok_or_else(|| FlowError::Unavailable(format!("flow seq {seq} is not in the ledger")))?;
        let end = self
            .offsets
            .get(seq as usize)
            .copied()
            .unwrap_or_else(|| self.log.len());
        let mut found = None;
        self.log.visit(start, end, |offset, payload| {
            if found.is_none() {
                let record: LedgerRecord = serde_json::from_slice(payload).map_err(|error| {
                    crate::storage::jsonl::JsonlError::corrupt(&self.dir, offset, error.to_string())
                })?;
                found = Some(record.event);
            }
            Ok(())
        })?;
        found.ok_or_else(|| FlowError::Unavailable(format!("flow seq {seq} has no frame")))
    }

    fn read(
        &self,
        after: Option<u64>,
        before: Option<u64>,
        limit: Option<u64>,
    ) -> Result<ReadPage, FlowError> {
        let limit = limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT);
        let head = self.head_seq();
        let floor = self.floor_seq;
        let empty = ReadPage {
            events: Vec::new(),
            head_seq: head,
            floor_seq: floor,
        };
        if head == 0 {
            return Ok(empty);
        }
        let start = after
            .map(|value| value.saturating_add(1))
            .unwrap_or(floor)
            .max(floor)
            .max(1);
        let end = match before {
            Some(0) => return Ok(empty),
            Some(value) => (value - 1).min(head),
            None => head,
        };
        if start > end {
            return Ok(empty);
        }
        
        let (from, to) = if before.is_some() && after.is_none() {
            (start.max(end.saturating_sub(limit - 1)), end)
        } else {
            (start, end.min(start + limit - 1))
        };
        let from_offset = self.offsets[(from - 1) as usize];
        let to_offset = self
            .offsets
            .get(to as usize)
            .copied()
            .unwrap_or_else(|| self.log.len());
        let mut events = Vec::new();
        self.log.visit(from_offset, to_offset, |offset, payload| {
            let record: LedgerRecord = serde_json::from_slice(payload).map_err(|error| {
                crate::storage::jsonl::JsonlError::corrupt(&self.dir, offset, error.to_string())
            })?;
            if record.seq >= from && record.seq <= to {
                events.push(record.event);
            }
            Ok(())
        })?;
        Ok(ReadPage {
            events,
            head_seq: head,
            floor_seq: floor,
        })
    }

    fn list_members(&self) -> Vec<Member> {
        self.snapshot.members.values().cloned().collect()
    }

    fn meta(&self, key: &str) -> Option<MetaRecord> {
        self.snapshot.meta.get(key).cloned()
    }

    fn meta_page(&self, prefix: &str) -> Vec<(String, MetaRecord)> {
        self.snapshot
            .meta
            .iter()
            .filter(|(key, _)| key.starts_with(prefix))
            .map(|(key, record)| (key.clone(), record.clone()))
            .collect()
    }

    fn put_meta(
        &mut self,
        key: &str,
        value: Value,
        expected_version: u64,
    ) -> Result<u64, FlowError> {
        let current = self.snapshot.meta.get(key).map(|r| r.version).unwrap_or(0);
        if current != expected_version {
            return Err(FlowError::VersionConflict {
                key: key.to_owned(),
                actual: current,
                expected: expected_version,
            });
        }
        let version = current + 1;
        let previous = self.snapshot.meta.get(key).cloned();
        self.snapshot.meta.insert(
            key.to_owned(),
            MetaRecord {
                value: value.clone(),
                version,
            },
        );
        let entry = MetaJournalEntry {
            key: key.to_owned(),
            value,
            version,
        };
        if let Err(error) = self.append_meta_journal(&entry) {
            
            
            match previous {
                Some(record) => self.snapshot.meta.insert(key.to_owned(), record),
                None => self.snapshot.meta.remove(key),
            };
            return Err(error);
        }
        if self.journaled >= META_JOURNAL_COMPACT_ENTRIES {
            self.compact_meta_journal()?;
        }
        Ok(version)
    }
}


pub struct FlowStore {
    root: PathBuf,
    channels: Mutex<HashMap<String, Arc<Mutex<ChannelHandle>>>>,
    
    voice_budget: Mutex<HashMap<String, VoiceWindow>>,
}

impl FlowStore {
    pub fn open(root: impl Into<PathBuf>) -> Result<Self, FlowError> {
        let root = root.into();
        fs::create_dir_all(root.join(CHANNELS_DIR))?;
        Ok(Self {
            root,
            channels: Mutex::new(HashMap::new()),
            voice_budget: Mutex::new(HashMap::new()),
        })
    }

    fn channels_root(&self) -> PathBuf {
        self.root.join(CHANNELS_DIR)
    }

    
    
    pub fn channel_dir(&self, channel_id: &str) -> Result<PathBuf, FlowError> {
        validate_channel_id(channel_id)?;
        Ok(self
            .channels_root()
            .join(shard(channel_id))
            .join(encode_session_component(channel_id)))
    }

    fn guard(&self) -> MutexGuard<'_, HashMap<String, Arc<Mutex<ChannelHandle>>>> {
        self.channels
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    
    
    
    
    
    
    
    fn handle(&self, channel_id: &str) -> Result<Arc<Mutex<ChannelHandle>>, FlowError> {
        if let Some(handle) = self.guard().get(channel_id) {
            return Ok(handle.clone());
        }
        let dir = self.channel_dir(channel_id)?;
        let opened = match ChannelHandle::open(dir) {
            Ok(handle) => Arc::new(Mutex::new(handle)),
            Err(FlowError::NotFound(_)) => return Err(FlowError::NotFound(channel_id.to_owned())),
            Err(error) => return Err(error),
        };
        Ok(self
            .guard()
            .entry(channel_id.to_owned())
            .or_insert(opened)
            .clone())
    }

    
    
    
    
    
    fn with_channel<T>(
        &self,
        channel_id: &str,
        operation: impl FnOnce(&mut ChannelHandle) -> Result<T, FlowError>,
    ) -> Result<T, FlowError> {
        let handle = self.handle(channel_id)?;
        let mut channel = handle
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let result = operation(&mut channel);
        if matches!(result, Err(FlowError::Unavailable(_))) {
            drop(channel);
            self.guard().remove(channel_id);
        }
        result
    }

    pub fn create_channel(
        &self,
        input: ChannelInput,
        members: Vec<Member>,
    ) -> Result<Channel, FlowError> {
        input.validate()?;
        for member in &members {
            member.validate()?;
        }
        if members.len() > input.member_cap as usize {
            return Err(FlowError::Validation(
                "members exceed memberCap".into(),
            ));
        }
        let dir = self.channel_dir(&input.id)?;
        {
            
            let channels = self.guard();
            
            if channels.contains_key(&input.id) || read_snapshot(&dir)?.is_some() {
                drop(channels);
                return self.get_channel(&input.id);
            }
            fs::create_dir_all(&dir)?;
        let snapshot = MetaSnapshot {
            format: META_FORMAT,
            channel: input.channel(now()),
            members: members
                .into_iter()
                .map(|member| (member.agent_id.clone(), member))
                .collect(),
            meta: BTreeMap::new(),
        };
            publish_snapshot(&dir, &snapshot)?;
        }
        self.get_channel(&input.id)
    }

    pub fn get_channel(&self, channel_id: &str) -> Result<Channel, FlowError> {
        self.with_channel(channel_id, |channel| Ok(channel.channel()))
    }

    
    
    pub fn list_channels(&self, project_id: Option<&str>) -> Result<Vec<Channel>, FlowError> {
        let mut channels: Vec<Channel> = Vec::new();
        let shards = match fs::read_dir(self.channels_root()) {
            Ok(entries) => entries,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(channels),
            Err(error) => return Err(FlowError::Unavailable(error.to_string())),
        };
        for shard_entry in shards {
            let shard_dir = shard_entry?.path();
            if !shard_dir.is_dir() {
                continue;
            }
            for channel_entry in fs::read_dir(&shard_dir)? {
                let dir = channel_entry?.path();
                if !dir.is_dir() {
                    continue;
                }
                let Some(snapshot) = read_snapshot(&dir)? else {
                    continue;
                };
                if project_id.is_some_and(|id| snapshot.channel.project_id != id) {
                    continue;
                }
                let id = snapshot.channel.id.clone();
                
                let cached = self.guard().get(&id).cloned();
                let head = match cached {
                    Some(handle) => handle
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner())
                        .head_seq(),
                    None => Segment::open_readonly(&dir.join(EVENTS_FILE))?.frames()?,
                };
                channels.push(Channel {
                    head_seq: head,
                    ..snapshot.channel
                });
            }
        }
        channels.sort_by(|a, b| {
            a.created_at
                .cmp(&b.created_at)
                .then_with(|| a.id.cmp(&b.id))
        });
        Ok(channels)
    }

    pub fn patch_channel(
        &self,
        channel_id: &str,
        name: Option<String>,
        member_cap: Option<u32>,
        charter: Option<String>,
        settings: Option<Value>,
    ) -> Result<Channel, FlowError> {
        if let Some(cap) = member_cap
            && cap == 0
        {
            return Err(FlowError::Validation(
                "channel memberCap must be at least 1".into(),
            ));
        }
        if let Some(name) = &name
            && name.trim().is_empty()
        {
            return Err(FlowError::Validation("channel name is required".into()));
        }
        if let Some(settings) = &settings {
            validate_channel_settings(if settings.is_null() { None } else { Some(settings) })?;
        }
        self.with_channel(channel_id, |channel| {
            if let Some(name) = name {
                channel.snapshot.channel.name = name;
            }
            if let Some(cap) = member_cap {
                channel.snapshot.channel.member_cap = cap;
            }
            if charter.is_some() {
                channel.snapshot.channel.charter = charter_value(charter);
            }
            if settings.is_some() {
                
                channel.snapshot.channel.settings = settings.filter(|v| !v.is_null());
            }
            channel.publish()?;
            Ok(channel.channel())
        })
    }

    
    
    
    
    
    
    
    pub fn delete_channel(&self, channel_id: &str) -> Result<(), FlowError> {
        let dir = self.channel_dir(channel_id)?;
        let handle = self.guard().remove(channel_id);
        let known = handle.is_some() || read_snapshot(&dir)?.is_some();
        drop(handle);
        if !known {
            return Err(FlowError::NotFound(channel_id.to_owned()));
        }
        match fs::remove_dir_all(&dir) {
            Ok(()) => {}
            
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
        if let Some(shard) = dir.parent() {
            
            sync_directory(shard)?;
        }
        Ok(())
    }

    
    
    pub fn clear_channel_history(&self, channel_id: &str) -> Result<(u64, u64), FlowError> {
        self.with_channel(channel_id, ChannelHandle::clear_history)
    }

    pub fn list_members(&self, channel_id: &str) -> Result<Vec<Member>, FlowError> {
        self.with_channel(channel_id, |channel| Ok(channel.list_members()))
    }

    pub fn put_member(&self, channel_id: &str, member: Member) -> Result<(), FlowError> {
        member.validate()?;
        self.with_channel(channel_id, |channel| {
            let exists = channel.snapshot.members.contains_key(&member.agent_id);
            if !exists && channel.snapshot.members.len() >= channel.snapshot.channel.member_cap as usize
            {
                return Err(FlowError::Validation(
                    "members exceed memberCap".into(),
                ));
            }
            channel
                .snapshot
                .members
                .insert(member.agent_id.clone(), member.clone());
            channel.publish()
        })
    }

    pub fn remove_member(&self, channel_id: &str, agent_id: &str) -> Result<(), FlowError> {
        self.with_channel(channel_id, |channel| {
            if channel.snapshot.members.remove(agent_id).is_some() {
                return channel.publish();
            }
            Ok(())
        })
    }

    pub fn append(
        &self,
        channel_id: &str,
        drafts: &[AppendDraft],
    ) -> Result<AppendOutcome, FlowError> {
        self.with_channel(channel_id, |channel| {
            let member_ids: std::collections::HashSet<String> =
                channel.snapshot.members.keys().cloned().collect();
            let settings = channel.snapshot.channel.settings.clone();
            let mut charges = Vec::new();
            for draft in drafts {
                let key = draft.idempotency_key.as_deref();
                let recorded = key.is_some_and(|key| channel.receipts.contains_key(key));
                if let Some(charge) =
                    validate_kernel_draft(draft, &member_ids, settings.as_ref(), recorded)?
                {
                    charges.push(charge);
                }
            }
            if !charges.is_empty() {
                let now_ms = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|duration| duration.as_millis())
                    .unwrap_or(0);
                let mut windows = self
                    .voice_budget
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                
                let mut preview = windows.clone();
                for charge in &charges {
                    let key = format!("{channel_id}:{}", charge.key);
                    take_voice_budget(
                        &mut preview,
                        &key,
                        charge.limit,
                        now_ms,
                        VOICE_BUDGET_WINDOW_MS,
                    )?;
                }
                let outcome = channel.append(drafts)?;
                *windows = preview;
                Ok(outcome)
            } else {
                channel.append(drafts)
            }
        })
    }

    pub fn read(
        &self,
        channel_id: &str,
        after: Option<u64>,
        before: Option<u64>,
        limit: Option<u64>,
    ) -> Result<ReadPage, FlowError> {
        self.with_channel(channel_id, |channel| channel.read(after, before, limit))
    }

    pub fn get_meta(&self, channel_id: &str, key: &str) -> Result<Option<MetaRecord>, FlowError> {
        self.with_channel(channel_id, |channel| Ok(channel.meta(key)))
    }

    pub fn list_meta(
        &self,
        channel_id: &str,
        prefix: &str,
    ) -> Result<Vec<(String, MetaRecord)>, FlowError> {
        self.with_channel(channel_id, |channel| Ok(channel.meta_page(prefix)))
    }

    pub fn put_meta(
        &self,
        channel_id: &str,
        key: &str,
        value: Value,
        expected_version: u64,
    ) -> Result<u64, FlowError> {
        if key.trim().is_empty() {
            return Err(FlowError::Validation("meta key is required".into()));
        }
        self.with_channel(channel_id, |channel| {
            channel.put_meta(key, value.clone(), expected_version)
        })
    }
}

impl Drop for FlowStore {
    fn drop(&mut self) {
        let channels = self
            .channels
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        for handle in channels.values() {
            let mut channel = handle
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let _ = channel.log.sync();
            let _ = channel.meta_log.sync();
        }
    }
}



fn read_snapshot(dir: &Path) -> Result<Option<MetaSnapshot>, FlowError> {
    let mut unreadable = None;
    for name in [META_NEXT_FILE, META_FILE] {
        let path = dir.join(name);
        let bytes = match fs::read(&path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == ErrorKind::NotFound => continue,
            Err(error) => return Err(FlowError::Unavailable(error.to_string())),
        };
        match serde_json::from_slice::<MetaSnapshot>(&bytes) {
            Ok(snapshot) => return Ok(Some(snapshot)),
            Err(error) => unreadable = unreadable.or(Some((path, error.to_string()))),
        }
    }
    match unreadable {
        Some((path, error)) => Err(FlowError::Unavailable(format!(
            "flow metadata {} does not decode: {error}",
            path.display()
        ))),
        None => Ok(None),
    }
}


fn publish_snapshot(dir: &Path, snapshot: &MetaSnapshot) -> Result<(), FlowError> {
    let next = dir.join(META_NEXT_FILE);
    let published = dir.join(META_FILE);
    let bytes = serde_json::to_vec(snapshot).map_err(|error| {
        FlowError::Unavailable(format!("flow metadata does not serialize: {error}"))
    })?;
    let prepared = (|| -> std::io::Result<()> {
        let mut file = File::create(&next)?;
        file.write_all(&bytes)?;
        file.sync_data()?;
        drop(file);
        fs::rename(&next, &published)
    })();
    if let Err(error) = prepared {
        
        let _ = fs::remove_file(&next);
        return Err(error.into());
    }
    sync_directory(dir)?;
    Ok(())
}
