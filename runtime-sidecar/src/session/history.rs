

















use crate::agent::context::{composition, composition_detail};
use crate::llm::contract::{ImageInput, ProviderRequest};
use crate::session::contracts::SessionInput;
use crate::storage::history_service::HistoryService;
use crate::storage::jsonl::history::{AuxRecord, SessionIndex, published_checkpoint};
use crate::storage::jsonl::record::Record;
use crate::storage::v3::{
    BlobId, Frame, KIND_AUX, KIND_HEAD, KIND_INDEX, KIND_OBJ, V3Error, V3Layout, V3Result, V3Store,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::io::BufRead;
use std::sync::Arc;


const MAX_TOOL_OUTPUT_TEXT: usize = 4_000;

const MIB: u64 = 1024 * 1024;


const HISTORY_WINDOW_BYTES: u64 = 4 * MIB;


const HISTORY_WINDOWS: [u64; 5] = [HISTORY_WINDOW_BYTES, 8 * MIB, 16 * MIB, 32 * MIB, 64 * MIB];


const MAX_REPLAY_PAYLOAD_BYTES: u64 = 32 * MIB;


const MISSING_PAYLOAD_PREFIX: &str = "[missing payload ";


const OVER_BUDGET_PAYLOAD_PREFIX: &str = "[payload over replay budget ";


#[derive(Debug, Clone, Default, PartialEq)]
pub struct StepHistory {
    
    pub prompt: Vec<Value>,
    
    pub tokens: usize,
    
    pub truncated: bool,
    
    pub resumed: bool,
}







#[derive(Debug, Clone)]
pub struct SessionHistory {
    store: Arc<V3Store>,
}

#[derive(Clone, Copy)]
struct ReplayOptions<'a> {
    media_bytes: usize,
    input: Option<&'a SessionInput>,
    image_input: Option<&'a ImageInput>,
}

impl From<usize> for ReplayOptions<'_> {
    fn from(media_bytes: usize) -> Self {
        Self {
            media_bytes,
            input: None,
            image_input: None,
        }
    }
}

impl SessionHistory {
    pub fn new(store: Arc<V3Store>) -> Self {
        Self { store }
    }

    pub fn layout(&self) -> &V3Layout {
        self.store.layout()
    }

    
    
    
    
    
    
    pub async fn load(&self, session_id: &str, budget: usize, media_bytes: usize) -> StepHistory {
        self.load_prompt(session_id, budget, media_bytes, None, None)
            .await
    }

    
    pub(crate) async fn load_compacted_prompt(
        &self,
        writer: Arc<dyn HistoryService>,
        session_id: &str,
        budget: usize,
        media_bytes: usize,
        input: SessionInput,
        image_input: Option<ImageInput>,
    ) -> V3Result<Option<StepHistory>> {
        let store = self.store.clone();
        let session_id = session_id.to_owned();
        tokio::task::spawn_blocking(move || {
            let index = writer
                .compacted_index(&session_id)
                .map_err(|error| V3Error::Corrupt(error.to_string()))?;
            let Some(index) = index else { return Ok(None) };
            let Some((checkpoint, object)) = published_checkpoint(&index)
                .map_err(|error| V3Error::Corrupt(error.to_string()))?
            else {
                return Ok(None);
            };
            assemble_prompt(
                &store,
                &index,
                budget,
                ReplayOptions {
                    media_bytes,
                    input: Some(&input),
                    image_input: image_input.as_ref(),
                },
                Some((
                    checkpoint.through_revision,
                    checkpoint.summary_message(&object.value["summary"]),
                )),
            )
            .map(Some)
        })
        .await
        .map_err(|error| V3Error::Corrupt(format!("history read task failed: {error}")))?
    }

    
    pub(crate) async fn load_prompt(
        &self,
        session_id: &str,
        budget: usize,
        media_bytes: usize,
        input: Option<SessionInput>,
        image_input: Option<ImageInput>,
    ) -> StepHistory {
        match self
            .try_load_prompt(session_id, budget, media_bytes, input, image_input)
            .await
        {
            Ok(history) => history,
            Err(error) => {
                tracing::warn!(
                    event = "session.history_unreadable",
                    session_id,
                    error = %error,
                    "Session history could not be read; the run continues without it"
                );
                StepHistory::default()
            }
        }
    }

    
    pub async fn try_load(
        &self,
        session_id: &str,
        budget: usize,
        media_bytes: usize,
    ) -> V3Result<StepHistory> {
        self.try_load_prompt(session_id, budget, media_bytes, None, None)
            .await
    }

    async fn try_load_prompt(
        &self,
        session_id: &str,
        budget: usize,
        media_bytes: usize,
        input: Option<SessionInput>,
        image_input: Option<ImageInput>,
    ) -> V3Result<StepHistory> {
        let store = Arc::clone(&self.store);
        let session_id = session_id.to_owned();
        tokio::task::spawn_blocking(move || {
            read_history(
                &store,
                &session_id,
                budget,
                ReplayOptions {
                    media_bytes,
                    input: input.as_ref(),
                    image_input: image_input.as_ref(),
                },
            )
        })
        .await
        .map_err(|error| V3Error::Corrupt(format!("history read task failed: {error}")))?
    }

    pub(crate) async fn prepare_prompt(
        &self,
        prompt: Vec<Value>,
        media_bytes: usize,
        image_input: Option<ImageInput>,
    ) -> Result<Vec<Value>, tokio::task::JoinError> {
        let store = Arc::clone(&self.store);
        tokio::task::spawn_blocking(move || {
            apply_media_budget(Some(&store), prompt, media_bytes, image_input.as_ref()).0
        })
        .await
    }
}

fn read_history<'a>(
    store: &Arc<V3Store>,
    session_id: &str,
    budget: usize,
    options: impl Into<ReplayOptions<'a>>,
) -> V3Result<StepHistory> {
    let options = options.into();
    
    let Ok(meta_path) = store.layout().meta_path(session_id) else {
        return Ok(StepHistory::default());
    };
    if !meta_path.is_file() {
        return Ok(StepHistory::default());
    }
    
    
    
    let forked = crate::storage::jsonl::history::fork_replay::has_base(store, session_id)?;
    if !forked {
        let Some(log) = crate::storage::v3::line_log::LineLog::open_existing(
            store.layout().log_dir(session_id)?,
        )?
        else {
            return Ok(StepHistory::default());
        };
        let length = std::fs::metadata(log.log_path())?.len();
        for window in HISTORY_WINDOWS {
            let start = length.saturating_sub(window);
            if start == 0 {
                break;
            }
            
            let mut payloads = PayloadBudget::new();
            let replay = collect_index(store, session_id, start, &mut payloads)?;
            
            if replay.reshaped || replay.index.entity_keys("message").next().is_none() {
                break;
            }
            let history = assemble_history(store, replay.index, budget, options)?;
            
            if !(history.truncated || history.tokens > budget) {
                continue;
            }
            
            if payloads.degraded {
                break;
            }
            
            if payloads.spent == 0 {
                return Ok(history);
            }
            
            drop(history);
            let mut charged = payload_budget_at(store, &log, start)?;
            let replay = collect_index(store, session_id, start, &mut charged)?;
            if replay.reshaped || replay.index.entity_keys("message").next().is_none() {
                break;
            }
            let history = assemble_history(store, replay.index, budget, options)?;
            if history.truncated || history.tokens > budget {
                return Ok(history);
            }
        }
    }
    let index = collect_full_index(store, session_id, &mut PayloadBudget::new())?;
    assemble_history(store, index, budget, options)
}


struct WindowReplay {
    index: SessionIndex,
    reshaped: bool,
}





fn collect_index(
    store: &V3Store,
    session_id: &str,
    start: u64,
    payloads: &mut PayloadBudget,
) -> V3Result<WindowReplay> {
    let mut index = SessionIndex::empty(session_id);
    let mut reshaped = false;
    store.for_each_frame_from(session_id, start, |_, mut frame| {
        match frame.t.as_str() {
            KIND_OBJ => fold_frame(store, &mut index, &mut frame, payloads),
            KIND_AUX => reshaped |= aux_reshapes(store, &mut frame),
            
            _ => {}
        }
        Ok(())
    })?;
    Ok(WindowReplay { index, reshaped })
}













fn aux_reshapes(store: &V3Store, frame: &mut Frame) -> bool {
    let mut value = frame.value.clone();
    if store.restore_value(&mut value).is_err() {
        return false;
    }
    let Ok(aux) = serde_json::from_value::<AuxRecord>(value) else {
        return false;
    };
    matches!(
        aux,
        AuxRecord::TruncateHead(_)
            | AuxRecord::RebuildHead(_)
            | AuxRecord::Gc(_)
            | AuxRecord::Unknown
    )
}





fn collect_full_index(
    store: &Arc<V3Store>,
    session_id: &str,
    payloads: &mut PayloadBudget,
) -> V3Result<SessionIndex> {
    let mut index = SessionIndex::empty(session_id);
    
    
    index.frame_reader =
        crate::storage::jsonl::history::v3_bodies::V3BodyReader::open(store, session_id);
    
    
    
    
    crate::storage::jsonl::history::fork_replay::for_each_base_frame(store, session_id, |frame| {
        if let Some(record) = frame.record {
            fold_record(
                &mut index,
                record,
                Some(crate::storage::jsonl::history::bodies::Body {
                    offset: frame.offset,
                    len: frame.len,
                    log: frame.log,
                }),
            );
        }
        Ok(())
    })?;
    store.for_each_frame_from(session_id, 0, |_, mut frame| {
        if frame.t == KIND_OBJ {
            fold_frame(store, &mut index, &mut frame, payloads);
            return Ok(());
        }
        
        if !matches!(frame.t.as_str(), KIND_AUX | KIND_HEAD | KIND_INDEX) {
            return Ok(());
        }
        if frame.t == KIND_AUX && store.restore_value(&mut frame.value).is_err() {
            
            return Ok(());
        }
        match crate::storage::v3::project::record(&frame) {
            Ok(Some(record)) => {
                let mut lookup = |_: &str| None;
                let _ = index.apply_at(record, &mut lookup, None);
            }
            Ok(None) => {}
            
            Err(_) if frame.t == KIND_AUX => {}
            Err(error) => return Err(error),
        }
        Ok(())
    })?;
    Ok(index)
}


fn fold_record(
    index: &mut SessionIndex,
    record: Record,
    body: Option<crate::storage::jsonl::history::bodies::Body>,
) {
    match &record {
        Record::HistoryObject(object) if !object.kind.starts_with("runtime.") => return,
        Record::HistoryObject(_)
        | Record::HistoryAux(_)
        | Record::HistoryHead(_)
        | Record::HistoryEntities(_) => {}
        _ => return,
    }
    let mut lookup = |_: &str| None;
    let _ = index.apply_at(record, &mut lookup, body);
}


fn restore_replay_frame(store: &V3Store, frame: &mut Frame, payloads: &mut PayloadBudget) {
    restore_payloads(store, &mut frame.value, payloads);
    if frame.t == KIND_OBJ
        && let Value::String(text) = &frame.value
        && let Ok(parsed) = serde_json::from_str::<Value>(text)
    {
        frame.value = parsed;
    }
}


fn fold_frame(
    store: &V3Store,
    index: &mut SessionIndex,
    frame: &mut Frame,
    payloads: &mut PayloadBudget,
) {
    if projects_into_history(frame) {
        restore_replay_frame(store, frame, payloads);
    }
    fold_object(index, frame);
}





fn projects_into_history(frame: &Frame) -> bool {
    match frame.value.get("kind").and_then(Value::as_str) {
        Some(kind) => matches!(kind, "runtime.message" | "runtime.tool_call"),
        
        None => true,
    }
}


fn fold_object(index: &mut SessionIndex, frame: &Frame) {
    let runtime = frame
        .value
        .get("kind")
        .and_then(Value::as_str)
        .is_some_and(|kind| kind.starts_with("runtime."));
    if !runtime {
        return;
    }
    let Ok(Some(record)) = crate::storage::v3::project::record(frame) else {
        return;
    };
    let mut lookup = |_: &str| None;
    let _ = index.apply_at(record, &mut lookup, None);
}


struct PayloadBudget {
    remaining: u64,
    spent: u64,
    
    degraded: bool,
    
    sizing: bool,
}

impl PayloadBudget {
    fn new() -> Self {
        Self {
            remaining: MAX_REPLAY_PAYLOAD_BYTES,
            spent: 0,
            degraded: false,
            sizing: false,
        }
    }

    
    fn sizing() -> Self {
        Self {
            sizing: true,
            ..Self::new()
        }
    }

    
    fn take(&mut self, size: u64) -> bool {
        if size > self.remaining {
            return false;
        }
        self.remaining -= size;
        self.spent += size;
        true
    }
}


fn payload_budget_at(
    store: &V3Store,
    log: &crate::storage::v3::line_log::LineLog,
    start: u64,
) -> V3Result<PayloadBudget> {
    const MARKER_KEY: &[u8] = b"\"$blob\"";
    let mut payloads = PayloadBudget::sizing();
    let mut reader = std::io::BufReader::new(std::fs::File::open(log.log_path())?);
    let mut offset = 0u64;
    let mut line = Vec::new();
    loop {
        let line_start = offset;
        line.clear();
        let read = reader.read_until(b'\n', &mut line)?;
        if read == 0 || line_start >= start {
            break;
        }
        offset += read as u64;
        if !line.ends_with(b"\n") {
            break;
        }
        if !line
            .windows(MARKER_KEY.len())
            .any(|part| part == MARKER_KEY)
        {
            continue;
        }
        let mut frame: Frame = serde_json::from_slice(&line)
            .map_err(|error| V3Error::Corrupt(format!("payload budget frame: {error}")))?;
        if frame.t == KIND_OBJ && projects_into_history(&frame) {
            restore_payloads(store, &mut frame.value, &mut payloads);
        }
    }
    payloads.sizing = false;
    Ok(payloads)
}






fn restore_payloads(store: &V3Store, value: &mut Value, payloads: &mut PayloadBudget) {
    let Some((id, hint)) = blob_marker(value).map(|(id, hint)| (id.to_owned(), hint)) else {
        match value {
            Value::Array(items) => {
                for item in items.iter_mut() {
                    restore_payloads(store, item, payloads);
                }
            }
            Value::Object(fields) => {
                for child in fields.values_mut() {
                    restore_payloads(store, child, payloads);
                }
            }
            _ => {}
        }
        return;
    };
    *value = match payload_text(store, &id, hint, payloads) {
        Ok(text) => Value::String(text),
        Err(notice) => notice,
    };
}





fn payload_text(
    store: &V3Store,
    id: &str,
    hint: Option<u64>,
    payloads: &mut PayloadBudget,
) -> Result<String, Value> {
    let Ok(blob) = BlobId::parse(id) else {
        return Err(missing_payload_notice(id));
    };
    let size = match hint {
        Some(size) => size,
        None => store
            .blobs()
            .bytes_len(&blob)
            .map_err(|_| missing_payload_notice(id))?,
    };
    if size > payloads.remaining {
        payloads.degraded = true;
        return Err(over_budget_notice(id, size));
    }
    if payloads.sizing {
        payloads.take(size);
        return Ok(String::new());
    }
    let bytes = store
        .blobs()
        .get(&blob)
        .map_err(|_| missing_payload_notice(id))?;
    if !payloads.take(bytes.len() as u64) {
        payloads.degraded = true;
        return Err(over_budget_notice(id, bytes.len() as u64));
    }
    String::from_utf8(bytes.to_vec()).map_err(|_| missing_payload_notice(id))
}


fn blob_marker(value: &Value) -> Option<(&str, Option<u64>)> {
    let fields = value.as_object()?;
    if fields.len() > 2 || (fields.len() == 2 && !fields.contains_key("n")) {
        return None;
    }
    let id = fields.get("$blob").and_then(Value::as_str)?;
    Some((id, fields.get("n").and_then(Value::as_u64)))
}

fn missing_payload_notice(id: &str) -> Value {
    Value::String(format!("{MISSING_PAYLOAD_PREFIX}{id}]"))
}



fn over_budget_notice(id: &str, size: u64) -> Value {
    Value::String(format!("{OVER_BUDGET_PAYLOAD_PREFIX}{id}; {size} bytes]"))
}

fn contains_degraded_payload(value: &Value) -> bool {
    match value {
        Value::String(text) => {
            text.starts_with(MISSING_PAYLOAD_PREFIX) || text.starts_with(OVER_BUDGET_PAYLOAD_PREFIX)
        }
        Value::Array(items) => items.iter().any(contains_degraded_payload),
        Value::Object(fields) => fields.values().any(contains_degraded_payload),
        _ => false,
    }
}


fn assemble_history<'a>(
    store: &V3Store,
    index: SessionIndex,
    budget: usize,
    options: impl Into<ReplayOptions<'a>>,
) -> V3Result<StepHistory> {
    assemble_prompt(store, &index, budget, options.into(), None)
}

fn assemble_prompt(
    store: &V3Store,
    index: &SessionIndex,
    budget: usize,
    options: ReplayOptions<'_>,
    checkpoint: Option<(u64, Value)>,
) -> V3Result<StepHistory> {
    let (messages, tools): (Box<dyn Iterator<Item = _>>, Box<dyn Iterator<Item = _>>) =
        if let Some((revision, _)) = &checkpoint {
            (
                Box::new(index.entities_after("message", *revision)),
                Box::new(index.entities_after("tool", *revision)),
            )
        } else {
            (
                Box::new(index.entity_keys("message").map(|(_, message)| message)),
                Box::new(index.entity_keys("tool").map(|(_, call)| call)),
            )
        };
    let calls = tool_call_records(tools.map(|call| &call.value));
    let mut units = Vec::new();
    let mut emitted = HashSet::new();
    for message in messages {
        let unit = project_message(&message.value, &calls, &mut emitted);
        if !unit.is_empty() {
            let starts_turn = message.value["role"] == "user" && unit[0]["role"] == "user";
            units.push((unit, starts_turn));
        }
    }
    if units.is_empty() && checkpoint.is_none() {
        return Ok(StepHistory::default());
    }
    
    
    
    
    let prefix = checkpoint.map(|(_, summary)| summary);
    let reserved = prefix.as_ref().map_or(0, crate::llm::message_text_tokens);
    let (mut prompt, tokens, truncated) = trim_units(units, budget.saturating_sub(reserved))?;
    let compacted = prefix.is_some();
    if let Some(summary) = prefix {
        prompt = drop_orphan_tool_results(prompt);
        prompt.insert(0, summary);
    }
    let history_len = prompt.len();
    if let Some(input) = options.input {
        super::context::append_user_turn(&mut prompt, input);
    }
    let (prompt, media_changed) = apply_media_budget(
        Some(store),
        prompt,
        options.media_bytes,
        options.image_input,
    );
    let tokens = if media_changed || compacted {
        if history_len == 0 {
            0
        } else {
            composition(&provider_request(&prompt[..history_len])?)
                .map_err(|error| V3Error::Corrupt(format!("history token accounting: {error}")))?
                .total
        }
    } else {
        tokens
    };
    Ok(StepHistory {
        prompt,
        tokens,
        truncated,
        resumed: true,
    })
}


pub(crate) fn media_share(max_request_bytes: Option<usize>) -> usize {
    max_request_bytes
        .map(|limit| limit.saturating_mul(3) / 5)
        .unwrap_or(DEFAULT_REPLAY_MEDIA_BYTES)
}


const DEFAULT_REPLAY_MEDIA_BYTES: usize = 4 * 1024 * 1024;


struct StoredAsset {
    directory: std::path::PathBuf,
    chunks: u64,
    size: u64,
}


const MAX_REPLAY_ASSET_BYTES: u64 = 32 * 1024 * 1024;

const MAX_REPLAY_ASSET_CHUNKS: u64 = 1024;

fn stored_asset(store: &V3Store, asset_id: &str) -> Option<StoredAsset> {
    if !is_asset_id(asset_id) {
        return None;
    }
    let root = store.layout().store_root();
    let session =
        crate::storage::jsonl::layout::session_dir(&root, &format!("asset:{asset_id}")).ok()?;
    let directory = crate::storage::jsonl::layout::history_dir(&session)
        .join("blobs")
        .join(crate::storage::jsonl::layout::sha256_hex(
            asset_id.as_bytes(),
        ));
    let manifest: Value =
        serde_json::from_slice(&std::fs::read(directory.join("manifest.json")).ok()?).ok()?;
    let chunks = manifest["total"].as_u64()?;
    let size = manifest["size"].as_u64()?;
    if chunks == 0 || chunks > MAX_REPLAY_ASSET_CHUNKS || size == 0 || size > MAX_REPLAY_ASSET_BYTES
    {
        return None;
    }
    Some(StoredAsset {
        directory,
        chunks,
        size,
    })
}

impl StoredAsset {
    fn read(&self) -> Option<Vec<u8>> {
        let mut bytes = Vec::with_capacity(self.size as usize);
        for index in 0..self.chunks {
            bytes.extend_from_slice(
                &std::fs::read(self.directory.join(format!("{index:08}.chunk"))).ok()?,
            );
        }
        (bytes.len() as u64 == self.size).then_some(bytes)
    }
}

fn is_asset_id(asset_id: &str) -> bool {
    let Some(digest) = asset_id.strip_prefix("asset_") else {
        return false;
    };
    digest.len() == 32
        && digest
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}


fn encoded_media_bytes(raw: u64) -> usize {
    raw.div_ceil(3) as usize * 4
}






fn materialized_media(
    store: &V3Store,
    part: &Value,
    remaining: usize,
    max_file_bytes: u64,
) -> Option<(usize, Value)> {
    if !matches!(
        part["type"].as_str(),
        Some("image" | "audio" | "file" | "document")
    ) {
        return None;
    }
    let asset = stored_asset(store, part["assetId"].as_str()?)?;
    let spent = encoded_media_bytes(asset.size);
    if spent > remaining || asset.size > max_file_bytes {
        return None;
    }
    let data = STANDARD.encode(asset.read()?);
    let mut media = part.clone();
    if let Some(object) = media.as_object_mut() {
        object.remove("inline");
        object.remove("data");
        object.remove("image");
        object.insert("source".to_owned(), json!({"type": "base64", "data": data}));
    }
    Some((spent, media))
}





pub(crate) fn apply_media_budget(
    store: Option<&V3Store>,
    prompt: Vec<Value>,
    media_bytes: usize,
    image_input: Option<&ImageInput>,
) -> (Vec<Value>, bool) {
    let mut remaining = media_bytes;
    let mut changed = false;
    let mut prompt = prompt;
    for message in prompt.iter_mut().rev() {
        let user = message["role"] == "user";
        let Some(parts) = message["content"].as_array_mut() else {
            continue;
        };
        for part in parts.iter_mut().rev() {
            if !is_media_part(part) {
                continue;
            }
            let user_asset = user && part["assetId"].as_str().is_some_and(is_asset_id);
            let max_file_bytes = if user_asset {
                image_input
                    .filter(|input| can_inline_user_image(part, input))
                    .map_or(0, |input| input.max_file_bytes as u64)
            } else {
                u64::MAX
            };
            if max_file_bytes > 0 && !contains_degraded_payload(part) {
                if inline_media(part) {
                    let bytes = inline_media_bytes(part);
                    if bytes <= remaining {
                        remaining -= bytes;
                        continue;
                    }
                } else if let Some((bytes, image)) =
                    store.and_then(|store| materialized_media(store, part, remaining, max_file_bytes))
                {
                    remaining -= bytes;
                    *part = image;
                    changed = true;
                    continue;
                }
            }
            *part = if user_asset {
                user_attachment_reference(part)
            } else {
                media_reference_notice(part)
            };
            changed = true;
        }
    }
    (prompt, changed)
}

fn can_inline_user_image(part: &Value, input: &ImageInput) -> bool {
    matches!(part["type"].as_str(), Some("image" | "file"))
        && part["mediaType"].as_str().is_some_and(|media_type| {
            input
                .media_types
                .iter()
                .any(|supported| supported == media_type)
        })
        && part["size"]
            .as_u64()
            .is_none_or(|size| size <= input.max_file_bytes as u64)
}





fn tool_call_records<'a>(calls: impl Iterator<Item = &'a Value>) -> HashMap<String, Value> {
    let mut records = HashMap::new();
    for value in calls {
        if let Some(id) = value["id"].as_str() {
            records.insert(id.to_owned(), value.clone());
        }
        if let Some(model_id) = value["modelToolCallId"].as_str() {
            records.insert(model_id.to_owned(), value.clone());
        }
    }
    records
}





fn project_message(
    message: &Value,
    calls: &HashMap<String, Value>,
    emitted: &mut HashSet<String>,
) -> Vec<Value> {
    if !is_input_message(message) {
        return Vec::new();
    }
    let mut unit = Vec::new();
    let canonical = &message["metadata"]["rustMessage"];
    if canonical.is_object() {
        let continuations = canonical["continuationMessages"]
            .as_array()
            .filter(|messages| !messages.is_empty());
        let replay: &[Value] = continuations
            .map(Vec::as_slice)
            .unwrap_or(std::slice::from_ref(canonical));
        for candidate in replay {
            if candidate.is_object() {
                push_provider_message(&mut unit, candidate, emitted);
            }
        }
        return unit;
    }
    let role = message["role"].as_str().unwrap_or_default();
    if matches!(role, "user" | "assistant")
        && let Some(parts) = message["contentParts"].as_array()
    {
        let parts = model_content_parts(parts);
        if !parts.is_empty() {
            let candidate = json!({"role": role, "content": parts});
            push_provider_message(&mut unit, &candidate, emitted);
            return unit;
        }
    }
    if role == "tool"
        && let Some(call_id) = message["metadata"]["modelToolCallId"].as_str()
        && emitted.contains(call_id)
    {
        let record = calls.get(call_id);
        let tool_name = record
            .and_then(|record| record["toolId"].as_str())
            .or_else(|| message["metadata"]["toolName"].as_str())
            .unwrap_or_default();
        let output = record.map(tool_output).unwrap_or_else(
            || json!({"type": "text", "value": message["content"].as_str().unwrap_or_default()}),
        );
        let candidate = json!({
            "role": "tool",
            "content": [{
                "type": "tool-result",
                "toolCallId": call_id,
                "toolName": tool_name,
                "output": output,
            }],
        });
        push_provider_message(&mut unit, &candidate, emitted);
        return unit;
    }
    if role == "tool" {
        
        return Vec::new();
    }
    let candidate = json!({
        "role": role,
        "content": [{"type": "text", "text": message["content"].as_str().unwrap_or_default()}],
    });
    push_provider_message(&mut unit, &candidate, emitted);
    unit
}






fn is_input_message(message: &Value) -> bool {
    if message["metadata"]["source"] == "subagent_summary" {
        return false;
    }
    match message["role"].as_str() {
        Some("user" | "assistant" | "tool") => true,
        Some("system") => {
            message["metadata"]["source"] == "runtime_reminder"
                && message["metadata"]["rustMessage"]["role"] == "user"
        }
        _ => false,
    }
}



fn push_provider_message(out: &mut Vec<Value>, message: &Value, emitted: &mut HashSet<String>) {
    let mut message = message.clone();
    if let Some(parts) = message["content"].as_array() {
        let kept: Vec<Value> = parts
            .iter()
            .filter(|part| match part["type"].as_str() {
                Some("tool-result" | "tool_result") => part["toolCallId"]
                    .as_str()
                    .or_else(|| part["tool_use_id"].as_str())
                    .is_some_and(|id| emitted.contains(id)),
                _ => true,
            })
            .cloned()
            .collect();
        if kept.is_empty() && !parts.is_empty() {
            return;
        }
        message["content"] = Value::Array(kept);
    }
    register_tool_calls(&message, emitted);
    out.push(message);
}


fn register_tool_calls(message: &Value, emitted: &mut HashSet<String>) {
    if message["role"] != "assistant" {
        return;
    }
    for part in message["content"].as_array().into_iter().flatten() {
        if !matches!(part["type"].as_str(), Some("tool-call" | "tool_use")) {
            continue;
        }
        if let Some(id) = part["toolCallId"].as_str().or_else(|| part["id"].as_str()) {
            emitted.insert(id.to_owned());
        }
    }
}


fn model_content_parts(parts: &[Value]) -> Vec<Value> {
    parts
        .iter()
        .filter_map(|part| match part["type"].as_str() {
            Some("text") => Some(part.clone()),
            Some("tool-call" | "tool_use" | "tool-result" | "tool_result") => Some(part.clone()),
            _ if is_media_part(part) => Some(part.clone()),
            _ => None,
        })
        .collect()
}

fn is_media_part(part: &Value) -> bool {
    matches!(
        part["type"].as_str(),
        Some("image" | "file" | "document" | "audio" | "video")
    )
}


fn inline_media_bytes(part: &Value) -> usize {
    fn size(value: &Value) -> usize {
        match value {
            Value::String(text) => text.len(),
            Value::Array(items) => items.len(),
            Value::Object(fields) if fields.get("externalized") != Some(&Value::Bool(true)) => {
                fields
                    .get("data")
                    .or_else(|| fields.get("url"))
                    .map_or(0, size)
            }
            _ => 0,
        }
    }
    let mut bytes = 0;
    for key in ["data", "image"] {
        if let Some(value) = part.get(key) {
            bytes = bytes.max(size(value));
        }
    }
    for pointer in ["/source/data", "/source/url"] {
        if let Some(value) = part.pointer(pointer) {
            bytes = bytes.max(size(value));
        }
    }
    bytes
}

fn inline_media(part: &Value) -> bool {
    fn usable(value: &Value) -> bool {
        match value {
            Value::String(_) | Value::Array(_) => true,
            Value::Object(fields) => {
                fields.get("externalized") != Some(&Value::Bool(true))
                    && (fields.contains_key("data") || fields.contains_key("url"))
            }
            _ => false,
        }
    }
    ["data", "image"]
        .iter()
        .any(|key| part.get(*key).is_some_and(usable))
        || part.pointer("/source/data").is_some_and(usable)
        || part.pointer("/source/url").is_some_and(usable)
}


fn user_attachment_reference(part: &Value) -> Value {
    let asset_id = &part["assetId"];
    let mut reference = json!({ "assetId": asset_id });
    for key in ["filename", "mediaType", "size"] {
        if let Some(value) = part.get(key) {
            reference[key] = value.clone();
        }
    }
    json!({
        "type": "text",
        "assetId": asset_id,
        "text": format!("Attachment: {reference}. When you need its contents, call media.read with this assetId."),
    })
}

fn media_reference_notice(part: &Value) -> Value {
    let reference = json!({
        "assetId": part.get("assetId").cloned().unwrap_or(Value::Null),
        "filename": part.get("filename").cloned().unwrap_or(Value::Null),
    });
    json!({
        "type": "text",
        "text": format!("Attached media: {reference}. Use this assetId with media.read or media.generate."),
    })
}


fn tool_output(record: &Value) -> Value {
    match record["status"].as_str() {
        Some("denied") => json!({
            "type": "execution-denied",
            "reason": record["error"].as_str()
                .filter(|reason| !reason.is_empty())
                .or_else(|| record["outputSummary"].as_str())
                .unwrap_or("Tool execution was denied."),
        }),
        Some("failed" | "cancelled" | "pending" | "running") => json!({
            "type": "error-text",
            "value": record["error"].as_str()
                .filter(|reason| !reason.is_empty())
                .unwrap_or("Tool execution did not complete."),
        }),
        _ => match record.get("outputRef") {
            Some(Value::String(text)) => json!({"type": "text", "value": trim_tool_text(text)}),
            Some(value) if !value.is_null() => {
                let text = value.to_string();
                if text.len() <= MAX_TOOL_OUTPUT_TEXT {
                    json!({"type": "json", "value": value})
                } else {
                    json!({"type": "text", "value": trim_tool_text(&text)})
                }
            }
            _ => json!({
                "type": "text",
                "value": record["outputSummary"].as_str().unwrap_or_default(),
            }),
        },
    }
}

fn trim_tool_text(text: &str) -> String {
    if text.len() <= MAX_TOOL_OUTPUT_TEXT {
        return text.to_owned();
    }
    let end = text
        .char_indices()
        .map(|(index, _)| index)
        .take_while(|index| *index <= MAX_TOOL_OUTPUT_TEXT)
        .last()
        .unwrap_or(0);
    format!(
        "{}… [Tool text truncated; inspect the source or rerun if needed.]",
        &text[..end]
    )
}

fn provider_request(prompt: &[Value]) -> V3Result<ProviderRequest> {
    serde_json::from_value(json!({
        "apiFormat": "openai",
        "model": "session-history",
        "prompt": prompt,
    }))
    .map_err(|error| V3Error::Corrupt(format!("history prompt is not a provider request: {error}")))
}







fn trim_units(units: Vec<(Vec<Value>, bool)>, budget: usize) -> V3Result<(Vec<Value>, usize, bool)> {
    let prompt: Vec<Value> = units.iter().flat_map(|(unit, _)| unit).cloned().collect();
    let (measured, per_message) = composition_detail(&provider_request(&prompt)?)
        .map_err(|error| V3Error::Corrupt(format!("history token accounting: {error}")))?;
    if measured.total <= budget {
        return Ok((prompt, measured.total, false));
    }
    let mut ranges = Vec::with_capacity(units.len());
    let mut cursor = 0;
    for (unit, _) in &units {
        ranges.push((cursor, cursor + unit.len()));
        cursor += unit.len();
    }
    let overhead = measured
        .total
        .saturating_sub(per_message.iter().sum::<usize>());
    let mut used = overhead;
    let mut start = units.len();
    while start > 0 {
        let (from, to) = ranges[start - 1];
        let unit_tokens: usize = per_message[from..to].iter().sum();
        if used.saturating_add(unit_tokens) > budget {
            break;
        }
        used += unit_tokens;
        start -= 1;
    }
    while units.get(start).is_some_and(|(_, starts_turn)| !starts_turn) {
        start += 1;
    }
    let kept: Vec<Value> = units.into_iter().skip(start).flat_map(|(unit, _)| unit).collect();
    let kept = drop_orphan_tool_results(kept);
    let tokens = if kept.is_empty() {
        0
    } else {
        composition(&provider_request(&kept)?)
            .map_err(|error| V3Error::Corrupt(format!("history token accounting: {error}")))?
            .total
    };
    Ok((kept, tokens, true))
}


fn drop_orphan_tool_results(prompt: Vec<Value>) -> Vec<Value> {
    let mut calls = HashSet::new();
    let mut kept = Vec::with_capacity(prompt.len());
    for message in prompt {
        if message["role"] == "assistant" {
            register_tool_calls(&message, &mut calls);
            kept.push(message);
            continue;
        }
        let Some(parts) = message["content"].as_array() else {
            kept.push(message);
            continue;
        };
        let filtered: Vec<Value> = parts
            .iter()
            .filter(|part| match part["type"].as_str() {
                Some("tool-result" | "tool_result") => part["toolCallId"]
                    .as_str()
                    .or_else(|| part["tool_use_id"].as_str())
                    .is_some_and(|id| calls.contains(id)),
                _ => true,
            })
            .cloned()
            .collect();
        if filtered.is_empty() && !parts.is_empty() {
            continue;
        }
        let mut message = message;
        message["content"] = Value::Array(filtered);
        kept.push(message);
    }
    kept
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::jsonl::lock::StoreLock;
    use crate::storage::v3::{Frame, SessionMeta, V3Store, V3StoreApi};
    use serde_json::json;
    use tempfile::TempDir;

    fn layout(tag: &str) -> (TempDir, V3Layout) {
        let root = TempDir::new().unwrap_or_else(|error| panic!("temp root {tag}: {error}"));
        let layout = V3Layout::new(root.path().join("v3"));
        (root, layout)
    }

    
    fn store(layout: &V3Layout) -> Arc<V3Store> {
        let lock = StoreLock::acquire(&layout.sidecar()).expect("store lock");
        Arc::new(V3Store::new(layout.clone(), Arc::new(lock)))
    }

    fn append(store: &Arc<V3Store>, session_id: &str, frames: Vec<Frame>) {
        store
            .append(session_id, &frames)
            .expect("append history frames");
    }

    fn message(
        object: &str,
        session_id: &str,
        sequence: u64,
        role: &str,
        content: &str,
        metadata: Value,
    ) -> Frame {
        Frame::object(
            object,
            Vec::new(),
            json!({
                "kind": "runtime.message",
                "value": {
                    "id": format!("message-{sequence}"),
                    "sessionId": session_id,
                    "sequence": sequence,
                    "role": role,
                    "content": content,
                    "metadata": metadata,
                },
            }),
        )
    }

    fn text(value: &str) -> Value {
        json!({"type": "text", "text": value})
    }

    fn user(value: &str) -> Value {
        json!({"role": "user", "content": [text(value)]})
    }

    fn assistant_text(value: &str) -> Value {
        json!({"role": "assistant", "content": [text(value)]})
    }

    const ALL_MEDIA: usize = usize::MAX;
    const ASSET_A: &str = "asset_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    fn inline_image(asset_id: &str, data: &str) -> Value {
        json!({
            "type": "image",
            "assetId": asset_id,
            "filename": "home.png",
            "mediaType": "image/png",
            "source": {"type": "base64", "data": data},
        })
    }

    fn legacy_inline_image(source: &str, data: &str) -> Value {
        inline_image(&format!("legacy-{source}"), data)
    }

    fn media_message(object: &str, session_id: &str, sequence: u64, parts: Value) -> Frame {
        Frame::object(
            object,
            Vec::new(),
            json!({
                "kind": "runtime.message",
                "value": {
                    "id": format!("message-{sequence}"),
                    "sessionId": session_id,
                    "sequence": sequence,
                    "role": "user",
                    "content": "look",
                    "contentParts": parts,
                    "metadata": {},
                },
            }),
        )
    }

    fn reference_image(asset_id: &str) -> Value {
        json!({
            "type": "image",
            "assetId": asset_id,
            "filename": "home.png",
            "mediaType": "image/png",
            "inline": false,
        })
    }

    
    fn write_asset(layout: &V3Layout, asset_id: &str, bytes: &[u8]) {
        let session = crate::storage::jsonl::layout::session_dir(
            &layout.store_root(),
            &format!("asset:{asset_id}"),
        )
        .expect("asset session dir");
        let directory = crate::storage::jsonl::layout::history_dir(&session)
            .join("blobs")
            .join(crate::storage::jsonl::layout::sha256_hex(
                asset_id.as_bytes(),
            ));
        std::fs::create_dir_all(&directory).expect("asset blob dir");
        std::fs::write(directory.join("00000000.chunk"), bytes).expect("asset chunk");
        std::fs::write(
            directory.join("manifest.json"),
            json!({
                "blobId": asset_id,
                "total": 1,
                "size": bytes.len(),
                "sha256": "0".repeat(64),
            })
            .to_string(),
        )
        .expect("asset manifest");
    }

    fn token_count(prompt: &[Value]) -> usize {
        composition(&provider_request(prompt).expect("provider request"))
            .expect("token accounting")
            .total
    }

    fn inlined_images(prompt: &[Value]) -> usize {
        prompt
            .iter()
            .flat_map(|message| message["content"].as_array().into_iter().flatten())
            .filter(|part| part["type"] == "image")
            .count()
    }

    #[tokio::test]
    async fn replays_committed_turns_in_sequence_order() {
        let (_root, layout) = layout("order");
        let store = store(&layout);
        let session = "session-order";
        let call = json!({
            "type": "tool-call",
            "toolCallId": "call_1",
            "toolName": "file.read",
            "input": {"path": "a.txt"},
        });
        let result = json!({
            "type": "tool-result",
            "toolCallId": "call_1",
            "toolName": "file.read",
            "output": {"type": "text", "value": "contents"},
        });
        
        append(
            &store,
            session,
            vec![
                message(
                    "sha256:tool",
                    session,
                    3,
                    "tool",
                    "contents",
                    json!({
                        "modelToolCallId": "call_1",
                        "rustMessage": {"role": "tool", "content": [result.clone()]},
                    }),
                ),
                message(
                    "sha256:user",
                    session,
                    1,
                    "user",
                    "read the file",
                    json!({}),
                ),
                message(
                    "sha256:assistant-call",
                    session,
                    2,
                    "assistant",
                    "",
                    json!({"rustMessage": {"role": "assistant", "content": [call.clone()]}}),
                ),
                message(
                    "sha256:assistant-reply",
                    session,
                    4,
                    "assistant",
                    "It says contents.",
                    json!({"rustMessage": {"role": "assistant", "content": [text("It says contents.")]}}),
                ),
            ],
        );

        let history = SessionHistory::new(store)
            .load(session, 100_000, ALL_MEDIA)
            .await;

        assert!(history.resumed);
        assert!(!history.truncated);
        assert_eq!(
            history.prompt,
            vec![
                user("read the file"),
                json!({"role": "assistant", "content": [call]}),
                json!({"role": "tool", "content": [result]}),
                assistant_text("It says contents."),
            ]
        );
        assert!(history.tokens > 0);
    }

    #[tokio::test]
    async fn a_tool_message_without_its_replay_copy_uses_the_tool_call_record() {
        let (_root, layout) = layout("tool-record");
        let store = store(&layout);
        let session = "session-tool-record";
        let call = json!({
            "type": "tool-call",
            "toolCallId": "call_9",
            "toolName": "rg",
            "input": {"pattern": "x"},
        });
        append(
            &store,
            session,
            vec![
                message("sha256:u", session, 1, "user", "search", json!({})),
                message(
                    "sha256:a",
                    session,
                    2,
                    "assistant",
                    "",
                    json!({"rustMessage": {"role": "assistant", "content": [call]}}),
                ),
                message(
                    "sha256:t",
                    session,
                    3,
                    "tool",
                    "ok",
                    json!({"modelToolCallId": "call_9"}),
                ),
                Frame::object(
                    "sha256:tc",
                    Vec::new(),
                    json!({
                        "kind": "runtime.tool_call",
                        "value": {
                            "id": "tool-9",
                            "sessionId": session,
                            "toolId": "rg",
                            "modelToolCallId": "call_9",
                            "status": "completed",
                            "outputRef": "ok",
                            "outputSummary": "ok",
                            "startedAt": "2026-01-01T00:00:00Z",
                        },
                    }),
                ),
            ],
        );

        let history = SessionHistory::new(store)
            .load(session, 100_000, ALL_MEDIA)
            .await;

        assert_eq!(
            history.prompt[2],
            json!({
                "role": "tool",
                "content": [{
                    "type": "tool-result",
                    "toolCallId": "call_9",
                    "toolName": "rg",
                    "output": {"type": "text", "value": "ok"},
                }],
            })
        );
    }

    #[tokio::test]
    async fn continuations_replace_the_stored_message_and_internal_rows_stay_out() {
        let (_root, layout) = layout("continuations");
        let store = store(&layout);
        let session = "session-continuations";
        let call = json!({
            "type": "tool-call",
            "toolCallId": "call_2",
            "toolName": "read",
            "input": {},
        });
        let result = json!({
            "type": "tool-result",
            "toolCallId": "call_2",
            "toolName": "read",
            "output": {"type": "text", "value": "done"},
        });
        append(
            &store,
            session,
            vec![
                message("sha256:u1", session, 1, "user", "go", json!({})),
                message(
                    "sha256:a1",
                    session,
                    2,
                    "assistant",
                    "displayed text",
                    json!({
                        "rustMessage": {
                            "role": "assistant",
                            "content": [text("displayed text")],
                            "continuationMessages": [
                                {"role": "assistant", "content": [{"type": "reasoning", "text": "thinking"}]},
                                {"role": "assistant", "content": [call.clone()]},
                            ],
                        },
                    }),
                ),
                message(
                    "sha256:t1",
                    session,
                    3,
                    "tool",
                    "done",
                    json!({"rustMessage": {"role": "tool", "content": [result.clone()]}}),
                ),
                message(
                    "sha256:reminder",
                    session,
                    4,
                    "system",
                    "reminder",
                    json!({
                        "source": "runtime_reminder",
                        "rustMessage": {"role": "user", "content": [text("reminder")]},
                    }),
                ),
                message(
                    "sha256:summary",
                    session,
                    5,
                    "assistant",
                    "summary",
                    json!({"source": "subagent_summary"}),
                ),
                message(
                    "sha256:system",
                    session,
                    6,
                    "system",
                    "system note",
                    json!({}),
                ),
            ],
        );

        let history = SessionHistory::new(store)
            .load(session, 100_000, ALL_MEDIA)
            .await;

        assert_eq!(
            history.prompt,
            vec![
                user("go"),
                json!({"role": "assistant", "content": [{"type": "reasoning", "text": "thinking"}]}),
                json!({"role": "assistant", "content": [call]}),
                json!({"role": "tool", "content": [result]}),
                user("reminder"),
            ]
        );
        assert!(
            !serde_json::to_string(&history.prompt)
                .expect("prompt")
                .contains("displayed text")
        );
        assert!(
            !serde_json::to_string(&history.prompt)
                .expect("prompt")
                .contains("summary")
        );
    }

    #[tokio::test]
    async fn a_tool_message_without_its_call_is_not_replayed() {
        
        let (_root, layout) = layout("orphan-tool");
        let store = store(&layout);
        let session = "session-orphan-tool";
        append(
            &store,
            session,
            vec![
                message("sha256:u", session, 1, "user", "start", json!({})),
                message(
                    "sha256:t",
                    session,
                    2,
                    "tool",
                    "orphan result",
                    json!({
                        "modelToolCallId": "call_missing",
                        "rustMessage": {"role": "tool", "content": [{
                            "type": "tool-result",
                            "toolCallId": "call_missing",
                            "output": {"type": "text", "value": "orphan"},
                        }]},
                    }),
                ),
                message("sha256:a", session, 3, "assistant", "done", json!({})),
            ],
        );

        let history = SessionHistory::new(store)
            .load(session, 100_000, ALL_MEDIA)
            .await;

        assert_eq!(history.prompt, vec![user("start"), assistant_text("done")]);
        assert!(
            history
                .prompt
                .iter()
                .all(|message| message["role"] != "tool")
        );
    }

    #[tokio::test]
    async fn an_oversized_history_keeps_the_newest_turn() {
        let (_root, layout) = layout("trim");
        let store = store(&layout);
        let session = "session-trim";
        let old = "old context ".repeat(6_000);
        append(
            &store,
            session,
            vec![
                message("sha256:u1", session, 1, "user", &old, json!({})),
                message("sha256:a1", session, 2, "assistant", &old, json!({})),
                message(
                    "sha256:u2",
                    session,
                    3,
                    "user",
                    "latest question",
                    json!({}),
                ),
                message(
                    "sha256:a2",
                    session,
                    4,
                    "assistant",
                    "latest answer",
                    json!({}),
                ),
            ],
        );
        let tail = vec![user("latest question"), assistant_text("latest answer")];
        let tail_tokens = token_count(&tail);

        let full = SessionHistory::new(Arc::clone(&store))
            .load(session, 1_000_000, ALL_MEDIA)
            .await;
        let trimmed = SessionHistory::new(store)
            .load(session, tail_tokens, ALL_MEDIA)
            .await;

        assert!(full.tokens > tail_tokens, "the old turn must cost budget");
        assert!(trimmed.truncated);
        assert_eq!(trimmed.prompt, tail);
        assert_eq!(trimmed.tokens, tail_tokens);
    }

    #[tokio::test]
    async fn trimming_does_not_start_the_conversation_at_a_runtime_reminder() {
        let (_root, layout) = layout("trim-reminder");
        let store = store(&layout);
        let session = "session-trim-reminder";
        let reminder = "<system-reminder>old runtime state</system-reminder>";
        append(
            &store,
            session,
            vec![
                message(
                    "sha256:u1", session, 1, "user", &"old context ".repeat(100), json!({}),
                ),
                message(
                    "sha256:reminder",
                    session,
                    2,
                    "system",
                    reminder,
                    json!({"source": "runtime_reminder", "rustMessage": user(reminder)}),
                ),
                message("sha256:u2", session, 3, "user", "new question", json!({})),
            ],
        );
        let budget = token_count(&[user(reminder), user("new question")]);
        let history = SessionHistory::new(store).load(session, budget, ALL_MEDIA).await;

        assert!(history.truncated);
        assert_eq!(history.prompt, vec![user("new question")]);
    }

    #[tokio::test]
    async fn trimming_never_keeps_an_orphan_tool_result() {
        let (_root, layout) = layout("trim-tool");
        let store = store(&layout);
        let session = "session-trim-tool";
        let call = json!({
            "type": "tool-call",
            "toolCallId": "call_3",
            "toolName": "read",
            "input": {},
        });
        let old = "old result ".repeat(6_000);
        append(
            &store,
            session,
            vec![
                message("sha256:u1", session, 1, "user", "begin", json!({})),
                message(
                    "sha256:a1",
                    session,
                    2,
                    "assistant",
                    "",
                    json!({"rustMessage": {"role": "assistant", "content": [call]}}),
                ),
                message(
                    "sha256:t1",
                    session,
                    3,
                    "tool",
                    &old,
                    json!({"rustMessage": {"role": "tool", "content": [{
                        "type": "tool-result",
                        "toolCallId": "call_3",
                        "toolName": "read",
                        "output": {"type": "text", "value": old},
                    }]}}),
                ),
                message("sha256:u2", session, 4, "user", "latest", json!({})),
                message("sha256:a2", session, 5, "assistant", "done", json!({})),
            ],
        );
        let tail = vec![user("latest"), assistant_text("done")];
        let tail_tokens = token_count(&tail);

        let trimmed = SessionHistory::new(store)
            .load(session, tail_tokens, ALL_MEDIA)
            .await;

        assert!(trimmed.truncated);
        assert_eq!(trimmed.prompt, tail);
        assert!(
            trimmed
                .prompt
                .iter()
                .all(|message| message["role"] != "tool")
        );
    }

    #[tokio::test]
    async fn a_budget_below_the_first_turn_returns_an_empty_truncated_prompt() {
        let (_root, layout) = layout("tiny-budget");
        let store = store(&layout);
        let session = "session-tiny-budget";
        append(
            &store,
            session,
            vec![
                message("sha256:u", session, 1, "user", "hello", json!({})),
                message("sha256:a", session, 2, "assistant", "hi", json!({})),
            ],
        );

        let history = SessionHistory::new(store).load(session, 0, ALL_MEDIA).await;

        assert!(history.resumed);
        assert!(history.truncated);
        assert!(history.prompt.is_empty());
        assert_eq!(history.tokens, 0);
    }

    
    
    
    
    
    #[tokio::test]
    async fn a_runtime_record_is_skipped() {
        let (_root, layout) = layout("rec-skip");
        let store = store(&layout);
        let session = "session-rec-skip";
        append(
            &store,
            session,
            vec![message("sha256:u", session, 1, "user", "hello", json!({}))],
        );

        
        store
            .append(
                session,
                &[Frame::new("rec.delta_v2", json!({"not": "a delta record"}))],
            )
            .expect("append a runtime record");

        let history = SessionHistory::new(store)
            .load(session, 100_000, ALL_MEDIA)
            .await;

        assert!(history.resumed);
        assert_eq!(history.prompt, vec![user("hello")]);
    }

    #[tokio::test]
    async fn a_missing_or_empty_session_is_an_empty_history() {
        let (_root, layout) = layout("empty");
        let store = store(&layout);
        let missing = SessionHistory::new(Arc::clone(&store))
            .load("nowhere", 1_000, ALL_MEDIA)
            .await;
        assert_eq!(missing, StepHistory::default());

        store
            .write_meta(&SessionMeta::new("empty-session"))
            .expect("write meta");
        let empty = SessionHistory::new(store)
            .load("empty-session", 1_000, ALL_MEDIA)
            .await;
        assert_eq!(empty, StepHistory::default());
    }

    #[test]
    fn the_media_share_leaves_room_for_the_prompt_beside_it() {
        assert_eq!(media_share(Some(1_000)), 600);
        assert_eq!(media_share(None), DEFAULT_REPLAY_MEDIA_BYTES);
    }

    #[tokio::test]
    async fn stored_user_images_replay_as_references_regardless_of_budget() {
        let (_root, layout) = layout("media-budget");
        let store = store(&layout);
        let session = "session-media-budget";
        append(
            &store,
            session,
            vec![media_message(
                "sha256:media",
                session,
                1,
                json!([
                    text("look"),
                    inline_image(ASSET_A, &"A".repeat(1_500)),
                    inline_image("asset_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", &"B".repeat(1_500)),
                ]),
            )],
        );

        let history = SessionHistory::new(store)
            .load(session, 100_000, 1_600)
            .await;

        let parts = history.prompt[0]["content"].as_array().expect("parts");
        assert_eq!(parts.len(), 3);
        assert_eq!(parts[1]["type"], "text", "the older image is a reference");
        assert!(
            parts[1]["text"]
                .as_str()
                .unwrap_or_default()
                .contains(ASSET_A),
            "{parts:?}"
        );
        assert_eq!(parts[2]["type"], "text", "the newest image is also a reference");
        let inline: usize = parts.iter().map(inline_media_bytes).sum();
        assert_eq!(inline, 0);
    }

    #[tokio::test]
    async fn a_stored_asset_replays_as_a_read_tool_reference() {
        let (_root, layout) = layout("asset-ref-fits");
        let store = store(&layout);
        let session = "session-asset-ref-fits";
        write_asset(&layout, ASSET_A, b"ABC");
        append(
            &store,
            session,
            vec![media_message(
                "sha256:media",
                session,
                1,
                json!([text("look"), reference_image(ASSET_A)]),
            )],
        );

        let history = SessionHistory::new(store)
            .load(session, 100_000, 10_000)
            .await;

        let part = &history.prompt[0]["content"][1];
        assert_eq!(part["type"], "text");
        assert!(part.get("source").is_none(), "{part}");
        assert_eq!(part["assetId"], ASSET_A);
        assert!(part["text"].as_str().unwrap().contains("media.read"));
    }

    #[tokio::test]
    async fn a_new_attachment_gets_the_shared_image_budget_before_replayed_attachments() {
        let (_root, layout) = layout("asset-ref-latest");
        let store = store(&layout);
        let session = "session-asset-ref-latest";
        let next_asset = "asset_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
        write_asset(&layout, ASSET_A, b"old");
        write_asset(&layout, next_asset, b"new");
        append(
            &store,
            session,
            vec![media_message(
                "sha256:media",
                session,
                1,
                json!([text("before"), reference_image(ASSET_A)]),
            )],
        );
        let input = SessionInput {
            message: "after".into(),
            content_parts: vec![text("after"), reference_image(next_asset)],
            message_source: None,
            model: None,
            reasoning_effort: None,
            references: Vec::new(),
        };
        let history = SessionHistory::new(store)
            .load_prompt(
                session,
                100_000,
                4,
                Some(input),
                Some(ImageInput {
                    media_types: vec!["image/png".into()],
                    max_file_bytes: 3,
                }),
            )
            .await;

        assert_eq!(history.prompt[0]["content"][1]["type"], "text");
        assert_eq!(history.prompt[0]["content"][1]["assetId"], ASSET_A);
        assert_eq!(history.prompt[1]["content"][1]["source"]["data"], "bmV3");
    }

    #[tokio::test]
    async fn a_stored_asset_reference_over_the_budget_replays_as_a_notice() {
        let (_root, layout) = layout("asset-ref-over");
        let store = store(&layout);
        let session = "session-asset-ref-over";
        write_asset(&layout, ASSET_A, &[b'A'; 1_500]);
        append(
            &store,
            session,
            vec![media_message(
                "sha256:media",
                session,
                1,
                json!([text("look"), reference_image(ASSET_A)]),
            )],
        );

        let history = SessionHistory::new(store).load(session, 100_000, 100).await;

        let part = &history.prompt[0]["content"][1];
        assert_eq!(part["type"], "text", "{part}");
        assert!(
            part["text"].as_str().unwrap_or_default().contains(ASSET_A),
            "{part}"
        );
        assert!(part.get("source").is_none(), "{part}");
    }

    #[tokio::test]
    async fn a_missing_asset_reference_replays_as_a_notice() {
        let (_root, layout) = layout("asset-ref-missing");
        let store = store(&layout);
        let session = "session-asset-ref-missing";
        append(
            &store,
            session,
            vec![media_message(
                "sha256:media",
                session,
                1,
                json!([text("look"), reference_image(ASSET_A)]),
            )],
        );

        let history = SessionHistory::new(store)
            .load(session, 100_000, ALL_MEDIA)
            .await;

        let part = &history.prompt[0]["content"][1];
        assert_eq!(part["type"], "text", "{part}");
        assert!(
            part["text"].as_str().unwrap_or_default().contains(ASSET_A),
            "{part}"
        );
    }

    fn log_path(store: &V3Store, session_id: &str) -> std::path::PathBuf {
        store
            .layout()
            .log_dir(session_id)
            .expect("log dir")
            .join(crate::storage::v3::line_log::LOG_FILE)
    }

    
    fn read_history_full(
        store: &Arc<V3Store>,
        session_id: &str,
        budget: usize,
        media_bytes: usize,
    ) -> V3Result<StepHistory> {
        let index = collect_full_index(store, session_id, &mut PayloadBudget::new())?;
        assemble_history(store, index, budget, media_bytes)
    }

    
    
    
    
    fn append_entities_batch(
        store: &Arc<V3Store>,
        session_id: &str,
        revision: u64,
        objects: Vec<Frame>,
    ) {
        use crate::storage::jsonl::history::{
            AuxRecord, ChangeEntry, HistoryEntities, HistoryHead, HistoryReceipt,
        };

        let mut frames = objects;
        let ids: Vec<String> = frames.iter().filter_map(|frame| frame.id.clone()).collect();
        let root_id = format!("sha256:root-{revision}");
        frames.push(Frame::object(
            &root_id,
            ids.iter().rev().cloned().collect(),
            json!({
                "kind": "runtime.session.root",
                "value": {"sessionId": session_id, "revision": revision},
            }),
        ));
        let head = HistoryHead {
            session_id: session_id.to_owned(),
            object_id: Some(root_id.clone()),
            revision,
            updated_at: "2026-01-01T00:00:00Z".to_owned(),
        };
        let mut blobs = Vec::new();
        frames.push(
            crate::storage::v3::compat::aux_frame(&AuxRecord::Head(head), &mut blobs)
                .expect("aux head frame"),
        );
        frames.push(
            crate::storage::v3::compat::index_frame(&HistoryEntities {
                session_id: session_id.to_owned(),
                revision,
                updated_at: "2026-01-01T00:00:00Z".to_owned(),
                next_root: root_id,
                generation: 0,
                changes: ids
                    .iter()
                    .map(|id| ChangeEntry {
                        collection: "messages".to_owned(),
                        object_id: id.clone(),
                    })
                    .collect(),
            })
            .expect("index frame"),
        );
        frames.push(
            crate::storage::v3::compat::receipt_frame(&HistoryReceipt {
                key: format!("receipt-{revision}"),
                identity: format!("identity-{revision}"),
                result: b"{}".to_vec(),
            })
            .expect("receipt frame"),
        );
        append(store, session_id, frames);
    }

    fn tool_call(object: &str, session_id: &str, sequence: u64) -> Frame {
        tool_call_with_output(object, session_id, sequence, &"x".repeat(1_900))
    }

    fn tool_call_with_output(object: &str, session_id: &str, sequence: u64, output: &str) -> Frame {
        Frame::object(
            object,
            Vec::new(),
            json!({
                "kind": "runtime.tool_call",
                "value": {
                    "id": format!("tool-{sequence}"),
                    "sessionId": session_id,
                    "toolId": "rg",
                    "modelToolCallId": format!("call-{sequence}"),
                    "status": "completed",
                    "outputSummary": output,
                    "startedAt": "2026-01-01T00:00:00Z",
                },
            }),
        )
    }

    #[tokio::test]
    async fn a_windowed_read_matches_the_full_read_on_a_five_megabyte_log() {
        use crate::storage::v3::line_log::{LineLog, replay_probe};

        let (_root, layout) = layout("window-equal");
        let store = store(&layout);
        let session = "session-window-equal";
        let mut frames = Vec::new();
        for sequence in 1..=10 {
            frames.push(message(
                &format!("sha256:old-{sequence}"),
                session,
                sequence,
                "user",
                &format!("old context {sequence}"),
                json!({}),
            ));
        }
        for sequence in 0..2_600 {
            frames.push(tool_call(
                &format!("sha256:tool-{sequence}"),
                session,
                sequence,
            ));
        }
        frames.push(message(
            "sha256:recent",
            session,
            1_000,
            "user",
            &"recent context ".repeat(80),
            json!({}),
        ));
        frames.push(message(
            "sha256:latest-u",
            session,
            1_001,
            "user",
            "latest question",
            json!({}),
        ));
        frames.push(message(
            "sha256:latest-a",
            session,
            1_002,
            "assistant",
            "latest answer",
            json!({}),
        ));
        append(&store, session, frames);
        let log = LineLog::open_existing(store.layout().log_dir(session).expect("log dir"))
            .expect("open log")
            .expect("log exists");
        let total = log.read_all().expect("read log").len();
        let bytes = std::fs::metadata(log.log_path()).expect("log").len();
        assert!(
            bytes > 5 * 1024 * 1024,
            "the log is over five megabytes: {bytes}"
        );

        let tail = vec![user("latest question"), assistant_text("latest answer")];
        let budget = token_count(&tail);
        let _ = replay_probe::take();
        let windowed = read_history(&store, session, budget, ALL_MEDIA).expect("windowed read");
        let replayed = replay_probe::take();
        let full = read_history_full(&store, session, budget, ALL_MEDIA).expect("full read");

        assert!(full.truncated, "the full read drops the old turns");
        assert_eq!(windowed.prompt, full.prompt);
        assert_eq!(windowed.tokens, full.tokens);
        assert_eq!(windowed.prompt, tail);
        assert!(windowed.truncated);
        assert!(
            replayed < total,
            "the window answered, not the whole log: {replayed} of {total} frames"
        );
    }

    #[tokio::test]
    async fn a_torn_last_line_is_ignored() {
        let (_root, layout) = layout("window-torn");
        let store = store(&layout);
        let session = "session-window-torn";
        append(
            &store,
            session,
            vec![
                message("sha256:u", session, 1, "user", "hello", json!({})),
                message("sha256:a", session, 2, "assistant", "hi", json!({})),
            ],
        );
        let mut file = std::fs::OpenOptions::new()
            .append(true)
            .open(log_path(&store, session))
            .expect("log");
        std::io::Write::write_all(
            &mut file,
            br#"{"v":3,"t":"obj","id":"sha256:torn","value":{"kind":"runtime.message","#,
        )
        .expect("tear the tail");
        drop(file);

        let history = SessionHistory::new(store)
            .load(session, 100_000, ALL_MEDIA)
            .await;

        assert_eq!(history.prompt, vec![user("hello"), assistant_text("hi")]);
    }

    #[tokio::test]
    async fn a_partial_first_line_at_the_window_boundary_is_dropped() {
        let (_root, layout) = layout("window-partial");
        let store = store(&layout);
        let session = "session-window-partial";
        let chunk = "p".repeat(1_000);
        let parts: Vec<Value> = (0..4_600).map(|_| text(&chunk)).collect();
        let big = Frame::object(
            "sha256:big",
            Vec::new(),
            json!({
                "kind": "runtime.message",
                "value": {
                    "id": "message-big",
                    "sessionId": session,
                    "sequence": 1,
                    "role": "user",
                    "content": "look",
                    "contentParts": parts,
                    "metadata": {},
                },
            }),
        );
        append(
            &store,
            session,
            vec![
                big,
                message("sha256:tail", session, 2, "user", "tail message", json!({})),
            ],
        );
        let bytes = std::fs::metadata(log_path(&store, session))
            .expect("log")
            .len();
        assert!(
            bytes > HISTORY_WINDOW_BYTES,
            "the boundary falls inside the first line: {bytes}"
        );

        
        let tail = vec![user("tail message")];
        let budget = token_count(&tail);
        let history = SessionHistory::new(store)
            .load(session, budget, ALL_MEDIA)
            .await;

        assert_eq!(history.prompt, tail);
    }

    #[tokio::test]
    async fn a_frame_that_straddles_the_window_start_still_spends_its_payload() {
        const PIECE: usize = 8 * 1024 * 1024;
        const ASSET_B: &str = "asset_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
        const ASSET_C: &str = "asset_cccccccccccccccccccccccccccccccc";
        const ASSET_D: &str = "asset_dddddddddddddddddddddddddddddddd";

        let (_root, layout) = layout("window-straddle-payload");
        let store = store(&layout);
        let session = "session-window-straddle-payload";
        let chunk = "p".repeat(1_000);
        let parts: Vec<Value> = (0..4_600)
            .map(|_| json!({"type": "noise", "payload": chunk}))
            .collect();
        let straddle = Frame::object(
            "sha256:straddle",
            Vec::new(),
            json!({
                "kind": "runtime.message",
                "value": {
                    "id": "message-straddle",
                    "sessionId": session,
                    "sequence": 1,
                    "role": "user",
                    "content": "",
                    "contentParts": parts,
                    "metadata": {"pad": "S".repeat(3 * 1024 * 1024)},
                },
            }),
        );
        append(
            &store,
            session,
            vec![
                straddle,
                message(
                    "sha256:straddle-recent",
                    session,
                    2,
                    "user",
                    &"recent context ".repeat(80),
                    json!({}),
                ),
                media_message(
                    "sha256:straddle-media",
                    session,
                    3,
                    json!([
                        text("look"),
                        legacy_inline_image(ASSET_A, &"A".repeat(PIECE)),
                        legacy_inline_image(ASSET_B, &"B".repeat(PIECE)),
                        legacy_inline_image(ASSET_C, &"C".repeat(PIECE)),
                        legacy_inline_image(ASSET_D, &"D".repeat(PIECE)),
                    ]),
                ),
            ],
        );

        
        let bytes = std::fs::read(log_path(&store, session)).expect("log");
        let boundary = bytes.len() as u64 - HISTORY_WINDOW_BYTES;
        let at = bytes
            .windows(b"\"message-straddle\"".len())
            .position(|window| window == b"\"message-straddle\"")
            .expect("the straddle message is in the log") as u64;
        let line_end = at
            + bytes[at as usize..]
                .iter()
                .position(|byte| *byte == b'\n')
                .expect("the straddle line ends") as u64
            + 1;
        assert!(
            boundary < line_end,
            "the boundary splits the straddle line: {boundary} < {line_end}"
        );

        let everything =
            read_history_full(&store, session, usize::MAX, ALL_MEDIA).expect("full read");
        let media = everything.prompt.last().cloned().expect("media turn");
        let budget = token_count(std::slice::from_ref(&media));
        let windowed = read_history(&store, session, budget, ALL_MEDIA).expect("windowed read");
        let full = read_history_full(&store, session, budget, ALL_MEDIA).expect("full read");

        assert_eq!(
            inlined_images(&full.prompt),
            3,
            "the straddle pad spends 3 MiB"
        );
        assert_eq!(inlined_images(&windowed.prompt), 3);
        assert_eq!(windowed.prompt, full.prompt);
        assert_eq!(windowed.tokens, full.tokens);
    }

    #[tokio::test]
    async fn a_reshaping_record_in_the_window_matches_the_full_read() {
        use crate::storage::jsonl::history::{AuxRecord, HistoryHead};

        let (_root, layout) = layout("window-reshape");
        let store = store(&layout);
        let session = "session-window-reshape";
        let head = |object_id: &str, revision: u64| HistoryHead {
            session_id: session.to_owned(),
            object_id: Some(object_id.to_owned()),
            revision,
            updated_at: "2026-01-01T00:00:00Z".to_owned(),
        };
        let aux = |record: AuxRecord| {
            Frame::new(KIND_AUX, serde_json::to_value(record).expect("aux record"))
        };
        let user_frame = |object: &str, sequence: u64, content: &str, refs: Vec<String>| {
            Frame::object(
                object,
                refs,
                json!({
                    "kind": "runtime.message",
                    "value": {
                        "id": format!("message-{sequence}"),
                        "sessionId": session,
                        "sequence": sequence,
                        "role": "user",
                        "content": content,
                        "metadata": {},
                    },
                }),
            )
        };
        let mut frames = vec![user_frame("sha256:trunc-a", 1, "kept question", Vec::new())];
        for sequence in 0..2_600 {
            frames.push(tool_call(
                &format!("sha256:reshape-filler-{sequence}"),
                session,
                sequence,
            ));
        }
        
        frames.push(user_frame(
            "sha256:trunc-b",
            2,
            &"rolled back answer ".repeat(4_000),
            Vec::new(),
        ));
        frames.push(aux(AuxRecord::TruncateHead(head("sha256:trunc-a", 3))));
        frames.push(user_frame(
            "sha256:trunc-c",
            3,
            "new question",
            vec!["sha256:trunc-a".to_owned()],
        ));
        frames.push(aux(AuxRecord::RebuildHead(head("sha256:trunc-c", 4))));
        append(&store, session, frames);
        let bytes = std::fs::metadata(log_path(&store, session))
            .expect("log")
            .len();
        assert!(bytes > HISTORY_WINDOW_BYTES, "{bytes}");

        
        use crate::storage::v3::line_log::{LineLog, replay_probe};
        let total = LineLog::open_existing(store.layout().log_dir(session).expect("log dir"))
            .expect("open log")
            .expect("log exists")
            .read_all()
            .expect("read log")
            .len();
        let visible = vec![user("kept question"), user("new question")];
        let budget = token_count(&visible);
        let _ = replay_probe::take();
        let windowed = read_history(&store, session, budget, ALL_MEDIA).expect("windowed read");
        let replayed = replay_probe::take();
        let full = read_history_full(&store, session, budget, ALL_MEDIA).expect("full read");

        assert!(
            replayed > total,
            "a TruncateHead forces the full replay: {replayed} of {total} frames"
        );
        assert_eq!(full.prompt, visible);
        assert_eq!(windowed.prompt, full.prompt);
    }

    #[tokio::test]
    async fn a_window_under_the_budget_expands_to_the_full_read() {
        let (_root, layout) = layout("window-expand");
        let store = store(&layout);
        let session = "session-window-expand";
        let mut frames = Vec::new();
        for sequence in 1..=10 {
            frames.push(message(
                &format!("sha256:expand-{sequence}"),
                session,
                sequence,
                "user",
                &format!("question {sequence}"),
                json!({}),
            ));
            for index in 0..450 {
                frames.push(tool_call(
                    &format!("sha256:expand-filler-{sequence}-{index}"),
                    session,
                    sequence * 1_000 + index,
                ));
            }
        }
        append(&store, session, frames);
        let bytes = std::fs::metadata(log_path(&store, session))
            .expect("log")
            .len();
        assert!(
            bytes > 2 * HISTORY_WINDOW_BYTES,
            "several windows are needed: {bytes}"
        );

        let budget = 1_000_000;
        let windowed = SessionHistory::new(Arc::clone(&store))
            .load(session, budget, ALL_MEDIA)
            .await;
        let full = read_history_full(&store, session, budget, ALL_MEDIA).expect("full read");

        assert!(!full.truncated);
        assert_eq!(windowed.prompt, full.prompt);
        assert_eq!(windowed.prompt.len(), 10);
    }

    #[tokio::test]
    async fn a_window_without_messages_falls_back_to_the_full_log() {
        let (_root, layout) = layout("window-fallback");
        let store = store(&layout);
        let session = "session-window-fallback";
        let mut frames = vec![message(
            "sha256:first",
            session,
            1,
            "user",
            "the only question",
            json!({}),
        )];
        for sequence in 0..2_600 {
            frames.push(tool_call(
                &format!("sha256:tool-{sequence}"),
                session,
                sequence,
            ));
        }
        append(&store, session, frames);
        let bytes = std::fs::metadata(log_path(&store, session))
            .expect("log")
            .len();
        assert!(bytes > HISTORY_WINDOW_BYTES, "{bytes}");

        let history = SessionHistory::new(store)
            .load(session, 100_000, ALL_MEDIA)
            .await;

        assert_eq!(history.prompt, vec![user("the only question")]);
    }

    #[tokio::test]
    async fn an_append_entities_batch_ending_in_aux_and_index_keeps_the_window() {
        use crate::storage::v3::line_log::{LineLog, replay_probe};

        let (_root, layout) = layout("window-batch");
        let store = store(&layout);
        let session = "session-window-batch";
        for revision in 1..=24 {
            let mut objects = Vec::new();
            for index in 0..200 {
                objects.push(tool_call(
                    &format!("sha256:batch-{revision}-tool-{index}"),
                    session,
                    revision * 1_000 + index,
                ));
            }
            objects.push(message(
                &format!("sha256:batch-{revision}-message"),
                session,
                revision,
                "user",
                &format!("question {revision}"),
                json!({}),
            ));
            append_entities_batch(&store, session, revision, objects);
        }
        append_entities_batch(
            &store,
            session,
            25,
            vec![
                message(
                    "sha256:latest-u",
                    session,
                    1_001,
                    "user",
                    "latest question",
                    json!({}),
                ),
                message(
                    "sha256:latest-a",
                    session,
                    1_002,
                    "assistant",
                    "latest answer",
                    json!({}),
                ),
            ],
        );
        let log = LineLog::open_existing(store.layout().log_dir(session).expect("log dir"))
            .expect("open log")
            .expect("log exists");
        let total = log.read_all().expect("read log").len();
        let bytes = std::fs::metadata(log.log_path()).expect("log").len();
        assert!(
            bytes > 2 * HISTORY_WINDOW_BYTES,
            "the log spans several windows: {bytes}"
        );

        let tail = vec![user("latest question"), assistant_text("latest answer")];
        let budget = token_count(&tail);
        let _ = replay_probe::take();
        let history = read_history(&store, session, budget, ALL_MEDIA).expect("windowed read");
        let replayed = replay_probe::take();

        assert_eq!(history.prompt, tail);
        assert!(history.truncated);
        assert!(replayed > 0, "the window was replayed");
        assert!(
            replayed < total,
            "the read answered from the window, not the whole log: {replayed} of {total} frames"
        );
    }

    #[tokio::test]
    async fn an_exactly_fitting_window_that_split_a_call_from_its_result_expands() {
        let (_root, layout) = layout("window-split");
        let store = store(&layout);
        let session = "session-window-split";
        let call = json!({
            "type": "tool-call",
            "toolCallId": "call_split",
            "toolName": "file.read",
            "input": {"path": "a.txt"},
        });
        let result = json!({
            "type": "tool-result",
            "toolCallId": "call_split",
            "toolName": "file.read",
            "output": {"type": "text", "value": "contents"},
        });

        let mut frames = Vec::new();
        for sequence in 1..=10 {
            frames.push(message(
                &format!("sha256:split-old-{sequence}"),
                session,
                sequence,
                "user",
                &format!("old context {sequence}"),
                json!({}),
            ));
        }
        for sequence in 0..2_600 {
            frames.push(tool_call(
                &format!("sha256:split-filler-{sequence}"),
                session,
                sequence,
            ));
        }
        frames.push(message(
            "sha256:split-u",
            session,
            1_001,
            "user",
            "read the file",
            json!({}),
        ));
        let chunk = "c".repeat(1_000);
        let parts: Vec<Value> = (0..4_400).map(|_| text(&chunk)).collect();
        frames.push(Frame::object(
            "sha256:split-call",
            Vec::new(),
            json!({
                "kind": "runtime.message",
                "value": {
                    "id": "message-split-call",
                    "sessionId": session,
                    "sequence": 1_002,
                    "role": "assistant",
                    "content": "",
                    "contentParts": parts,
                    "metadata": {"rustMessage": {"role": "assistant", "content": [call]}},
                },
            }),
        ));
        frames.push(message(
            "sha256:split-result",
            session,
            1_003,
            "tool",
            "contents",
            json!({
                "modelToolCallId": "call_split",
                "rustMessage": {"role": "tool", "content": [result]},
            }),
        ));
        frames.push(message(
            "sha256:split-final",
            session,
            1_004,
            "assistant",
            "final answer",
            json!({"rustMessage": {"role": "assistant", "content": [text("final answer")]}}),
        ));
        append(&store, session, frames);

        
        let bytes = std::fs::read(log_path(&store, session)).expect("log");
        let boundary = bytes.len() as u64 - HISTORY_WINDOW_BYTES;
        let at = bytes
            .windows(b"\"message-split-call\"".len())
            .position(|window| window == b"\"message-split-call\"")
            .expect("the call message is in the log") as u64;
        let line_start = bytes[..at as usize]
            .iter()
            .rposition(|byte| *byte == b'\n')
            .map_or(0, |position| position + 1) as u64;
        let line_end = at
            + bytes[at as usize..]
                .iter()
                .position(|byte| *byte == b'\n')
                .expect("the call line ends") as u64
            + 1;
        assert!(
            line_start < boundary && boundary < line_end,
            "the 4 MiB boundary splits the call line: {boundary} in {line_start}..{line_end}"
        );

        let tail = vec![assistant_text("final answer")];
        let budget = token_count(&tail);
        let windowed = SessionHistory::new(Arc::clone(&store))
            .load(session, budget, ALL_MEDIA)
            .await;
        let full = read_history_full(&store, session, budget, ALL_MEDIA).expect("full read");

        assert!(full.truncated);
        assert!(
            full.prompt.is_empty(),
            "an assistant turn cannot open a prompt: {:?}",
            full.prompt
        );
        assert_eq!(windowed.prompt, full.prompt);
        assert_eq!(windowed.tokens, full.tokens);
    }

    #[tokio::test]
    async fn payloads_past_the_read_budget_replay_as_references() {
        const ASSET_B: &str = "asset_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
        const ASSET_C: &str = "asset_cccccccccccccccccccccccccccccccc";
        const PIECE: usize = 16 * 1024 * 1024;

        let (_root, layout) = layout("payload-budget");
        let store = store(&layout);
        let session = "session-payload-budget";
        let first = "A".repeat(PIECE);
        let second = "B".repeat(PIECE);
        let small = "C".repeat(4_096);
        append(
            &store,
            session,
            vec![media_message(
                "sha256:media",
                session,
                1,
                json!([
                    text("look"),
                    legacy_inline_image(ASSET_A, &first),
                    legacy_inline_image(ASSET_B, &second),
                    legacy_inline_image(ASSET_C, &small),
                    text(&"q".repeat(3_000)),
                ]),
            )],
        );

        let history = SessionHistory::new(store)
            .load(session, 100_000, ALL_MEDIA)
            .await;

        let parts = history.prompt[0]["content"].as_array().expect("parts");
        assert_eq!(parts.len(), 5);
        assert_eq!(
            parts[1]["source"]["data"].as_str().map(str::len),
            Some(PIECE)
        );
        assert_eq!(
            parts[2]["source"]["data"].as_str().map(str::len),
            Some(PIECE)
        );
        let image_notice = &parts[3];
        assert_eq!(image_notice["type"], "text", "{image_notice}");
        assert!(
            image_notice["text"]
                .as_str()
                .unwrap_or_default()
                .contains(ASSET_C),
            "{image_notice}"
        );
        let text_notice = parts[4]["text"].as_str().expect("text notice");
        assert!(
            text_notice.starts_with(OVER_BUDGET_PAYLOAD_PREFIX),
            "{text_notice}"
        );
    }

    #[tokio::test]
    async fn a_windowed_read_cannot_inline_payloads_the_full_read_degrades() {
        let (_root, layout) = layout("window-payload-budget");
        let store = store(&layout);
        let session = "session-window-payload-budget";
        let mut frames = Vec::new();
        
        for sequence in 0..40 {
            frames.push(tool_call_with_output(
                &format!("sha256:budget-tool-{sequence}"),
                session,
                sequence,
                &format!("{sequence:02}{}", "o".repeat(900 * 1024 - 2)),
            ));
        }
        for sequence in 0..2_600 {
            frames.push(tool_call(
                &format!("sha256:budget-filler-{sequence}"),
                session,
                sequence,
            ));
        }
        for sequence in 0..5 {
            frames.push(message(
                &format!("sha256:budget-old-{sequence}"),
                session,
                sequence,
                "user",
                &"old context ".repeat(1_500),
                json!({}),
            ));
        }
        frames.push(message(
            "sha256:budget-u900",
            session,
            1_001,
            "user",
            &"q".repeat(900 * 1024),
            json!({}),
        ));
        frames.push(message(
            "sha256:budget-u400",
            session,
            1_002,
            "user",
            &"r".repeat(400 * 1024),
            json!({}),
        ));
        frames.push(message(
            "sha256:budget-a",
            session,
            1_003,
            "assistant",
            "the answer",
            json!({}),
        ));
        append(&store, session, frames);
        let bytes = std::fs::metadata(log_path(&store, session))
            .expect("log")
            .len();
        assert!(
            bytes > HISTORY_WINDOW_BYTES,
            "the window starts mid-log: {bytes}"
        );

        let tail = vec![
            user(&"q".repeat(900 * 1024)),
            user(&"r".repeat(400 * 1024)),
            assistant_text("the answer"),
        ];
        let budget = token_count(&tail);
        let windowed = read_history(&store, session, budget, ALL_MEDIA).expect("windowed read");
        let full = read_history_full(&store, session, budget, ALL_MEDIA).expect("full read");

        let text = serde_json::to_string(&full.prompt).expect("full prompt");
        assert!(
            text.contains("921600 bytes"),
            "the 900 KiB user payload is over the replay budget"
        );
        assert!(
            text.contains("409600 bytes"),
            "the 400 KiB user payload is over the replay budget"
        );
        assert_eq!(windowed.prompt, full.prompt);
        assert_eq!(windowed.tokens, full.tokens);
        assert_eq!(windowed.truncated, full.truncated);
    }

    #[tokio::test]
    async fn a_windowed_read_inlines_the_same_payloads_as_the_full_read() {
        use crate::storage::v3::line_log::{LineLog, replay_probe};

        const PIECE: usize = 10 * 1024 * 1024;
        const ASSET_B: &str = "asset_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
        const ASSET_C: &str = "asset_cccccccccccccccccccccccccccccccc";

        let (_root, layout) = layout("window-payload");
        let store = store(&layout);
        let session = "session-window-payload";
        let mut frames = vec![message(
            "sha256:window-payload-question",
            session,
            1,
            "user",
            "the only question",
            json!({}),
        )];
        for sequence in 0..6_000 {
            frames.push(tool_call(
                &format!("sha256:window-payload-filler-{sequence}"),
                session,
                sequence,
            ));
        }
        frames.push(message(
            "sha256:window-payload-recent",
            session,
            2,
            "user",
            &"recent context ".repeat(80),
            json!({}),
        ));
        frames.push(media_message(
            "sha256:window-payload-media",
            session,
            3,
            json!([
                text("look"),
                legacy_inline_image(ASSET_A, &"A".repeat(PIECE)),
                legacy_inline_image(ASSET_B, &"B".repeat(PIECE)),
                legacy_inline_image(ASSET_C, &"C".repeat(PIECE)),
            ]),
        ));
        append(&store, session, frames);
        let log = LineLog::open_existing(store.layout().log_dir(session).expect("log dir"))
            .expect("open log")
            .expect("log exists");
        let total = log.read_all().expect("read log").len();
        let bytes = std::fs::metadata(log.log_path()).expect("log").len();
        assert!(bytes > HISTORY_WINDOW_BYTES, "{bytes}");

        let everything =
            read_history_full(&store, session, usize::MAX, ALL_MEDIA).expect("full read");
        assert_eq!(
            everything.prompt.len(),
            3,
            "question, recent turn and media turn"
        );
        let media = everything.prompt.last().cloned().expect("media turn");
        let budget = token_count(std::slice::from_ref(&media));
        let _ = replay_probe::take();
        let windowed = read_history(&store, session, budget, ALL_MEDIA).expect("windowed read");
        let replayed = replay_probe::take();
        let full = read_history_full(&store, session, budget, ALL_MEDIA).expect("full read");

        assert_eq!(
            inlined_images(&full.prompt),
            3,
            "the replay budget fits every payload"
        );
        assert_eq!(
            inlined_images(&windowed.prompt),
            inlined_images(&full.prompt)
        );
        assert_eq!(windowed.prompt, full.prompt);
        assert_eq!(windowed.prompt, vec![media]);
        assert!(windowed.truncated);
        assert!(
            replayed < total,
            "the window answered, not the whole log: {replayed} of {total} frames"
        );
    }

    #[tokio::test]
    async fn a_window_that_spends_the_replay_budget_falls_back_to_the_full_log() {
        use crate::storage::v3::line_log::{LineLog, replay_probe};

        const PIECE: usize = 10 * 1024 * 1024;
        const ASSET_B: &str = "asset_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
        const ASSET_C: &str = "asset_cccccccccccccccccccccccccccccccc";
        const ASSET_D: &str = "asset_dddddddddddddddddddddddddddddddd";

        let (_root, layout) = layout("window-degrade");
        let store = store(&layout);
        let session = "session-window-degrade";
        let mut frames = Vec::new();
        
        for sequence in 0..40 {
            frames.push(tool_call_with_output(
                &format!("sha256:degrade-tool-{sequence}"),
                session,
                sequence,
                &format!("{sequence:02}{}", "o".repeat(900 * 1024 - 2)),
            ));
        }
        for sequence in 0..2_600 {
            frames.push(tool_call(
                &format!("sha256:degrade-filler-{sequence}"),
                session,
                sequence,
            ));
        }
        frames.push(message(
            "sha256:degrade-recent",
            session,
            2,
            "user",
            &"recent context ".repeat(80),
            json!({}),
        ));
        frames.push(media_message(
            "sha256:degrade-media",
            session,
            3,
            json!([
                text("look"),
                text(&"t".repeat(900 * 1024)),
                inline_image(ASSET_A, &"A".repeat(PIECE)),
                inline_image(ASSET_B, &"B".repeat(PIECE)),
                inline_image(ASSET_C, &"C".repeat(PIECE)),
                inline_image(ASSET_D, &"D".repeat(PIECE)),
            ]),
        ));
        append(&store, session, frames);
        let log = LineLog::open_existing(store.layout().log_dir(session).expect("log dir"))
            .expect("open log")
            .expect("log exists");
        let total = log.read_all().expect("read log").len();
        let bytes = std::fs::metadata(log.log_path()).expect("log").len();
        assert!(bytes > HISTORY_WINDOW_BYTES, "{bytes}");

        let full = read_history_full(&store, session, usize::MAX, ALL_MEDIA).expect("full read");
        assert_eq!(
            inlined_images(&full.prompt),
            0,
            "the log start spends the payload budget"
        );
        let budget = full.tokens;
        let _ = replay_probe::take();
        let windowed = read_history(&store, session, budget, ALL_MEDIA).expect("windowed read");
        let replayed = replay_probe::take();

        assert_eq!(windowed.prompt, full.prompt);
        assert_eq!(windowed.tokens, full.tokens);
        assert!(
            replayed >= total,
            "the degraded window fell back to the whole log: {replayed} of {total} frames"
        );
    }

    #[tokio::test]
    async fn an_externalized_payload_replays_as_its_bytes() {
        let (_root, layout) = layout("blob-resolve");
        let store = store(&layout);
        let session = "session-blob-resolve";
        let body = "blob payload ".repeat(400);
        append(
            &store,
            session,
            vec![message("sha256:u", session, 1, "user", &body, json!({}))],
        );
        let raw = std::fs::read_to_string(log_path(&store, session)).expect("log text");
        assert!(raw.contains("$blob"), "the payload is a marker on disk");

        let history = SessionHistory::new(store)
            .load(session, 100_000, ALL_MEDIA)
            .await;

        assert_eq!(history.prompt, vec![user(&body)]);
    }

    #[tokio::test]
    async fn an_externalized_media_payload_replays_inline() {
        let (_root, layout) = layout("blob-media");
        let store = store(&layout);
        let session = "session-blob-media";
        let data = "A".repeat(4_000);
        append(
            &store,
            session,
            vec![media_message(
                "sha256:media",
                session,
                1,
                json!([text("look"), legacy_inline_image(ASSET_A, &data)]),
            )],
        );
        let raw = std::fs::read_to_string(log_path(&store, session)).expect("log text");
        assert!(
            raw.contains("$blob"),
            "the media payload is a marker on disk"
        );

        let history = SessionHistory::new(store)
            .load(session, 100_000, ALL_MEDIA)
            .await;

        assert_eq!(history.prompt[0]["content"][1]["source"]["data"], data);
    }

    #[tokio::test]
    async fn a_missing_payload_replays_as_a_text_notice() {
        let (_root, layout) = layout("blob-missing-text");
        let store = store(&layout);
        let session = "session-blob-missing-text";
        let body = "lost payload ".repeat(400);
        append(
            &store,
            session,
            vec![message("sha256:u", session, 1, "user", &body, json!({}))],
        );
        let blob = BlobId::of(body.as_bytes());
        std::fs::remove_file(store.layout().blob_path(&blob)).expect("drop the payload");

        let history = SessionHistory::new(store)
            .try_load(session, 100_000, ALL_MEDIA)
            .await
            .expect("a missing payload degrades instead of failing");

        assert!(history.resumed);
        let notice = history.prompt[0]["content"][0]["text"]
            .as_str()
            .expect("text notice");
        assert!(notice.contains("missing payload"), "{notice}");
        assert!(notice.contains(blob.as_str()), "{notice}");
    }

    #[tokio::test]
    async fn a_missing_media_payload_replays_as_a_reference_notice() {
        let (_root, layout) = layout("blob-missing-media");
        let store = store(&layout);
        let session = "session-blob-missing-media";
        let data = "B".repeat(4_000);
        append(
            &store,
            session,
            vec![media_message(
                "sha256:media",
                session,
                1,
                json!([text("look"), inline_image(ASSET_A, &data)]),
            )],
        );
        let blob = BlobId::of(data.as_bytes());
        std::fs::remove_file(store.layout().blob_path(&blob)).expect("drop the payload");

        let history = SessionHistory::new(store)
            .try_load(session, 100_000, ALL_MEDIA)
            .await
            .expect("a missing payload degrades instead of failing");

        let part = &history.prompt[0]["content"][1];
        assert_eq!(part["type"], "text", "{part}");
        assert!(
            part["text"].as_str().unwrap_or_default().contains(ASSET_A),
            "{part}"
        );
    }

    
    
    
    #[tokio::test]
    async fn a_large_receipt_replays_without_corrupting_history() {
        use crate::storage::jsonl::history::{AuxRecord, HistoryReceipt};

        let (_root, layout) = layout("aux-receipt-blob");
        let store = store(&layout);
        let session = "session-aux-receipt";
        append_entities_batch(
            &store,
            session,
            1,
            vec![message("m1", session, 1, "user", "hello", json!({}))],
        );
        let receipt = AuxRecord::Receipt(HistoryReceipt {
            key: "receipt-1".into(),
            identity: "identity-1".into(),
            result: "R".repeat(3_000).into_bytes(),
        });
        let mut blobs = Vec::new();
        let frame =
            crate::storage::v3::compat::aux_frame(&receipt, &mut blobs).expect("aux receipt frame");
        for (_id, bytes) in blobs {
            store.put_blob(&bytes).expect("receipt payload");
        }
        append(&store, session, vec![frame]);

        let history = SessionHistory::new(store)
            .try_load(session, 100_000, ALL_MEDIA)
            .await
            .expect("a large receipt must not corrupt the history");
        assert!(
            history
                .prompt
                .iter()
                .any(|message| message["content"].to_string().contains("hello")),
            "{:?}",
            history.prompt
        );
    }

    #[test]
    fn a_text_only_prompt_keeps_the_token_count_the_trim_measured() {
        let (_root, layout) = layout("media-budget-text");
        let store = store(&layout);
        let prompt = vec![json!({
            "role": "user",
            "content": [{ "type": "text", "text": "no media here" }],
        })];
        let (budgeted, changed) = apply_media_budget(Some(&store), prompt.clone(), 0, None);
        assert!(
            !changed,
            "a prompt without media must not ask to be measured again"
        );
        assert_eq!(budgeted, prompt);
    }

    #[test]
    fn replacing_a_media_part_asks_for_a_new_measurement() {
        let (_root, layout) = layout("media-budget-image");
        let store = store(&layout);
        let prompt = vec![json!({
            "role": "user",
            "content": [{ "type": "image", "data": "AAAA" }],
        })];
        let (budgeted, changed) = apply_media_budget(Some(&store), prompt.clone(), 0, None);
        assert!(changed, "a replaced part moves the token count");
        assert_ne!(budgeted, prompt);
        assert_eq!(budgeted[0]["content"][0]["type"], json!("text"));
    }
}
