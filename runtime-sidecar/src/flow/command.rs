











use std::sync::Arc;

use serde::Deserialize;
use serde_json::{Value, json};

use super::error::FlowError;
use super::model::{AppendDraft, ChannelInput, Member, MetaRecord};
use super::store::FlowStore;












pub const FLOW_REPLY_BUDGET_BYTES: usize = 1024 * 1024 - FLOW_REPLY_HEADROOM_BYTES;

pub const FLOW_REPLY_HEADROOM_BYTES: usize = 16 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateChannelRequest {
    channel: ChannelInput,
    #[serde(default)]
    members: Vec<Member>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChannelRequest {
    channel_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListChannelsRequest {
    #[serde(default)]
    project_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PatchChannelRequest {
    channel_id: String,
    #[serde(default)]
    patch: ChannelPatch,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct ChannelPatch {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    member_cap: Option<u32>,
    
    #[serde(default)]
    charter: Option<String>,
    
    #[serde(default)]
    settings: Option<Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PutMemberRequest {
    channel_id: String,
    member: Member,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RemoveMemberRequest {
    channel_id: String,
    agent_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AppendRequest {
    channel_id: String,
    #[serde(default)]
    drafts: Vec<AppendDraft>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReadRequest {
    channel_id: String,
    #[serde(default)]
    after: Option<u64>,
    #[serde(default)]
    before: Option<u64>,
    #[serde(default)]
    limit: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MetaRequest {
    channel_id: String,
    key: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListMetaRequest {
    channel_id: String,
    #[serde(default)]
    prefix: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PutMetaRequest {
    channel_id: String,
    key: String,
    #[serde(default)]
    value: Value,
    expected_version: u64,
}

impl FlowStore {
    
    pub async fn command(
        self: &Arc<Self>,
        operation: &str,
        payload: &[u8],
    ) -> Result<Vec<u8>, FlowError> {
        let store = Arc::clone(self);
        let operation = operation.to_owned();
        let payload = payload.to_vec();
        tokio::task::spawn_blocking(move || store.execute(&operation, &payload))
            .await
            .map_err(|error| FlowError::Unavailable(format!("flow ledger task failed: {error}")))?
    }

    
    
    pub fn execute(&self, operation: &str, payload: &[u8]) -> Result<Vec<u8>, FlowError> {
        self.execute_with_budget(operation, payload, FLOW_REPLY_BUDGET_BYTES)
    }

    
    
    
    
    
    
    
    pub fn execute_with_budget(
        &self,
        operation: &str,
        payload: &[u8],
        budget: usize,
    ) -> Result<Vec<u8>, FlowError> {
        let reply = self.dispatch(operation, payload, budget)?;
        if reply.len() <= budget {
            return Ok(reply);
        }
        Err(FlowError::PayloadTooLarge {
            operation: operation.to_owned(),
            bytes: reply.len(),
            budget,
        })
    }

    
    
    fn dispatch(&self, operation: &str, payload: &[u8], budget: usize) -> Result<Vec<u8>, FlowError> {
        match operation {
            "createChannel" => {
                let request: CreateChannelRequest = parse(payload)?;
                encode(&self.create_channel(request.channel, request.members)?)
            }
            "getChannel" => {
                let request: ChannelRequest = parse(payload)?;
                encode(&self.get_channel(&request.channel_id)?)
            }
            "listChannels" => {
                let request: ListChannelsRequest = parse(payload)?;
                encode(&self.list_channels(request.project_id.as_deref())?)
            }
            "patchChannel" => {
                let request: PatchChannelRequest = parse(payload)?;
                encode(&self.patch_channel(
                    &request.channel_id,
                    request.patch.name,
                    request.patch.member_cap,
                    request.patch.charter,
                    request.patch.settings,
                )?)
            }
            "deleteChannel" => {
                let request: ChannelRequest = parse(payload)?;
                self.delete_channel(&request.channel_id)?;
                encode(&json!({ "removed": request.channel_id }))
            }
            "clearChannelHistory" => {
                let request: ChannelRequest = parse(payload)?;
                let (head_seq, floor_seq) = self.clear_channel_history(&request.channel_id)?;
                encode(&json!({ "headSeq": head_seq, "floorSeq": floor_seq }))
            }
            "listMembers" => {
                let request: ChannelRequest = parse(payload)?;
                encode(&self.list_members(&request.channel_id)?)
            }
            "putMember" => {
                let request: PutMemberRequest = parse(payload)?;
                self.put_member(&request.channel_id, request.member)?;
                Ok(b"null".to_vec())
            }
            "removeMember" => {
                let request: RemoveMemberRequest = parse(payload)?;
                self.remove_member(&request.channel_id, &request.agent_id)?;
                Ok(b"null".to_vec())
            }
            "append" => {
                let request: AppendRequest = parse(payload)?;
                let outcome = self.append(&request.channel_id, &request.drafts)?;
                encode(&json!({
                    "events": outcome.events,
                    "duplicates": outcome.duplicates,
                    "headSeq": outcome.head_seq,
                }))
            }
            "read" => {
                let request: ReadRequest = parse(payload)?;
                let page = self.read(
                    &request.channel_id,
                    request.after,
                    request.before,
                    request.limit,
                )?;
                
                let keep_tail = request.before.is_some() && request.after.is_none();
                let events = fit_events(
                    page.events,
                    page.head_seq,
                    page.floor_seq,
                    budget,
                    keep_tail,
                )?;
                encode(&json!({
                    "events": events,
                    "headSeq": page.head_seq,
                    "floorSeq": page.floor_seq,
                }))
            }
            "getMeta" => {
                let request: MetaRequest = parse(payload)?;
                match self.get_meta(&request.channel_id, &request.key)? {
                    Some(record) => encode(&meta_json(&request.key, &record)),
                    None => Ok(b"null".to_vec()),
                }
            }
            "listMeta" => {
                let request: ListMetaRequest = parse(payload)?;
                let page: Vec<Value> = self
                    .list_meta(&request.channel_id, &request.prefix)?
                    .iter()
                    .map(|(key, record)| meta_json(key, record))
                    .collect();
                encode(&page)
            }
            "putMeta" => {
                let request: PutMetaRequest = parse(payload)?;
                let version = self.put_meta(
                    &request.channel_id,
                    &request.key,
                    request.value,
                    request.expected_version,
                )?;
                encode(&json!({ "version": version }))
            }
            other => Err(FlowError::Validation(format!(
                "unknown flow operation {other:?}"
            ))),
        }
    }
}

fn parse<T: for<'de> Deserialize<'de>>(payload: &[u8]) -> Result<T, FlowError> {
    if payload.is_empty() {
        return serde_json::from_slice(b"{}").map_err(FlowError::from);
    }
    serde_json::from_slice(payload).map_err(FlowError::from)
}

fn encode<T: serde::Serialize>(value: &T) -> Result<Vec<u8>, FlowError> {
    serde_json::to_vec(value)
        .map_err(|error| FlowError::Unavailable(format!("flow reply does not serialize: {error}")))
}










fn fit_events(
    events: Vec<Value>,
    head_seq: u64,
    floor_seq: u64,
    budget: usize,
    keep_tail: bool,
) -> Result<Vec<Value>, FlowError> {
    if events.is_empty() {
        return Ok(events);
    }
    let overhead = encode(&json!({ "events": [], "headSeq": head_seq, "floorSeq": floor_seq }))?.len();
    let mut sizes = Vec::with_capacity(events.len());
    for event in &events {
        sizes.push(serde_json::to_vec(event)?.len());
    }
    
    let fits = |used: usize, next: usize, kept: usize| overhead + used + next + kept <= budget;
    let total = events.len();
    let too_large = |bytes: usize| FlowError::PayloadTooLarge {
        operation: "read".into(),
        bytes: overhead + bytes,
        budget,
    };
    if keep_tail {
        let (mut used, mut kept) = (0usize, 0usize);
        for index in (0..total).rev() {
            if !fits(used, sizes[index], kept) {
                break;
            }
            used += sizes[index];
            kept += 1;
        }
        if kept == 0 {
            return Err(too_large(sizes[total - 1]));
        }
        Ok(events[total - kept..].to_vec())
    } else {
        let (mut used, mut kept) = (0usize, 0usize);
        for size in &sizes {
            if !fits(used, *size, kept) {
                break;
            }
            used += size;
            kept += 1;
        }
        if kept == 0 {
            return Err(too_large(sizes[0]));
        }
        Ok(events[..kept].to_vec())
    }
}



fn meta_json(key: &str, record: &MetaRecord) -> Value {
    json!({
        "key": key,
        "value": record.value,
        "version": record.version,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::flow::testkit::{channel, draft};

    fn store() -> (tempfile::TempDir, Arc<FlowStore>) {
        let dir = tempfile::tempdir().expect("tempdir");
        let store = Arc::new(FlowStore::open(dir.path()).expect("flow store"));
        (dir, store)
    }

    fn call(store: &FlowStore, operation: &str, payload: Value) -> Result<Value, FlowError> {
        let bytes = serde_json::to_vec(&payload).expect("payload");
        store
            .execute(operation, &bytes)
            .map(|reply| serde_json::from_slice(&reply).expect("reply is json"))
    }

    #[test]
    fn flow_commands_report_every_ledger_method() {
        let (_dir, store) = store();
        let created = call(
            &store,
            "createChannel",
            json!({
                "channel": {
                    "id": "ch_wire", "projectId": "p1", "kind": "group",
                    "name": "前端", "memberCap": 3,
                },
                "members": [],
            }),
        )
        .expect("create");
        assert_eq!(created["id"], json!("ch_wire"));
        assert_eq!(created["headSeq"], json!(0));

        let appended = call(
            &store,
            "append",
            json!({
                "channelId": "ch_wire",
                "drafts": [{
                    "type": "message.posted",
                    "actor": { "kind": "user" },
                    "payload": { "messageId": "m1", "text": "进来看看" },
                    "idempotencyKey": "msg:m1",
                    "payloadHash": "b".repeat(64),
                }],
            }),
        )
        .expect("append");
        assert_eq!(appended["headSeq"], json!(1));
        assert_eq!(appended["duplicates"], json!([false]));
        assert_eq!(appended["events"][0]["seq"], json!(1));
        assert_eq!(appended["events"][0]["channelId"], json!("ch_wire"));

        let page = call(
            &store,
            "read",
            json!({ "channelId": "ch_wire", "after": 0, "limit": 10 }),
        )
        .expect("read");
        assert_eq!(page["events"].as_array().expect("events").len(), 1);
        assert_eq!(page["floorSeq"], json!(1));

        let version = call(
            &store,
            "putMeta",
            json!({
                "channelId": "ch_wire", "key": "thread:t1",
                "value": { "id": "t1" }, "expectedVersion": 0,
            }),
        )
        .expect("putMeta");
        assert_eq!(version["version"], json!(1));

        let listed = call(
            &store,
            "listMeta",
            json!({ "channelId": "ch_wire", "prefix": "thread:" }),
        )
        .expect("listMeta");
        assert_eq!(listed[0]["key"], json!("thread:t1"));
        assert_eq!(listed[0]["version"], json!(1));

        assert_eq!(
            call(&store, "getMeta", json!({ "channelId": "ch_wire", "key": "none" }))
                .expect("getMeta"),
            Value::Null
        );

        let removed = call(&store, "deleteChannel", json!({ "channelId": "ch_wire" }))
            .expect("deleteChannel");
        assert_eq!(removed["removed"], json!("ch_wire"));
        let gone = call(&store, "getChannel", json!({ "channelId": "ch_wire" }))
            .expect_err("deleted channel");
        assert_eq!(gone.code(), "NOT_FOUND");
    }

    #[test]
    fn flow_command_errors_carry_the_ledger_code() {
        let (_dir, store) = store();
        let missing = call(&store, "getChannel", json!({ "channelId": "ch_none" }))
            .expect_err("missing channel");
        assert_eq!(missing.code(), "NOT_FOUND");
        let unknown = call(&store, "noSuchOperation", json!({})).expect_err("unknown");
        assert_eq!(unknown.code(), "VALIDATION");
        let broken = store
            .execute("append", b"not json")
            .expect_err("invalid payload");
        assert_eq!(broken.code(), "VALIDATION");
    }

    #[test]
    fn flow_channel_inputs_are_validated_at_the_edge() {
        let (_dir, store) = store();
        let created = store.create_channel(channel("ch_valid", "p1"), Vec::new());
        assert!(created.is_ok());
        let bad_kind = call(
            &store,
            "createChannel",
            json!({
                "channel": {
                    "id": "ch_bad", "projectId": "p1", "kind": "channel",
                    "name": "x", "memberCap": 2,
                },
                "members": [],
            }),
        );
        assert!(matches!(bad_kind, Err(FlowError::Validation(_))));
    }

    
    fn append_sized(store: &FlowStore, channel_id: &str, count: usize, size: usize) {
        let drafts: Vec<_> = (1..=count)
            .map(|index| {
                let mut draft = draft("message.posted", &format!("m{index}"), "");
                draft.payload = json!({
                    "messageId": format!("m{index}"),
                    "text": "x".repeat(size),
                });
                draft
            })
            .collect();
        for chunk in drafts.chunks(50) {
            store.append(channel_id, chunk).expect("append");
        }
    }

    fn read_payload(channel_id: &str, request: Value) -> Vec<u8> {
        let mut body = json!({ "channelId": channel_id });
        for (key, value) in request.as_object().expect("object") {
            body[key] = value.clone();
        }
        serde_json::to_vec(&body).expect("read payload")
    }

    #[test]
    fn reply_budget_stays_inside_one_control_frame() {
        assert!(
            FLOW_REPLY_BUDGET_BYTES + FLOW_REPLY_HEADROOM_BYTES
                <= crate::transport::socket::MAX_FRAME_BYTES
        );
    }

    #[test]
    fn read_reply_is_trimmed_to_one_control_frame() {
        let (_dir, store) = store();
        store
            .create_channel(channel("ch_page", "p1"), Vec::new())
            .expect("channel");
        append_sized(&store, "ch_page", 40, 400);
        let head = 40u64;
        let payload = read_payload("ch_page", json!({ "before": head + 1, "limit": 500 }));
        let reply = store
            .execute_with_budget("read", &payload, 8 * 1024)
            .expect("trimmed read");
        assert!(reply.len() <= 8 * 1024, "reply is {} bytes", reply.len());
        let page: Value = serde_json::from_slice(&reply).expect("json");
        let events = page["events"].as_array().expect("events");
        assert!(!events.is_empty());
        assert!(events.len() < head as usize);
        
        assert_eq!(events.last().expect("last")["seq"], json!(head));
        assert_eq!(page["headSeq"], json!(head));
        let first = events.first().expect("first")["seq"].as_u64().expect("seq");
        assert_eq!(events.len() as u64, head - first + 1);
    }

    #[test]
    fn trimmed_pages_cover_the_whole_log_without_gaps() {
        let (_dir, store) = store();
        store
            .create_channel(channel("ch_page", "p1"), Vec::new())
            .expect("channel");
        append_sized(&store, "ch_page", 60, 300);
        let head = 60u64;
        let mut before = head + 1;
        let mut seen: Vec<u64> = Vec::new();
        for _ in 0..40 {
            let payload = read_payload("ch_page", json!({ "before": before, "limit": 500 }));
            let reply = store
                .execute_with_budget("read", &payload, 4 * 1024)
                .expect("page");
            assert!(reply.len() <= 4 * 1024);
            let page: Value = serde_json::from_slice(&reply).expect("json");
            let events = page["events"].as_array().expect("events").clone();
            if events.is_empty() {
                break;
            }
            let seqs: Vec<u64> = events
                .iter()
                .map(|event| event["seq"].as_u64().expect("seq"))
                .collect();
            before = seqs[0];
            seen.extend(seqs.into_iter().rev());
        }
        seen.sort_unstable();
        assert_eq!(seen, (1..=head).collect::<Vec<u64>>());
    }

    #[test]
    fn forward_read_keeps_the_oldest_events_of_the_page() {
        let (_dir, store) = store();
        store
            .create_channel(channel("ch_page", "p1"), Vec::new())
            .expect("channel");
        append_sized(&store, "ch_page", 30, 300);
        let payload = read_payload("ch_page", json!({ "after": 0, "limit": 500 }));
        let reply = store
            .execute_with_budget("read", &payload, 4 * 1024)
            .expect("page");
        let page: Value = serde_json::from_slice(&reply).expect("json");
        let events = page["events"].as_array().expect("events");
        assert_eq!(events[0]["seq"], json!(1));
        assert!(events.len() < 30, "page kept {} events", events.len());
    }

    #[test]
    fn a_single_event_over_the_budget_names_the_operation() {
        let (_dir, store) = store();
        store
            .create_channel(channel("ch_page", "p1"), Vec::new())
            .expect("channel");
        append_sized(&store, "ch_page", 1, 4_000);
        let payload = read_payload("ch_page", json!({ "before": 2, "limit": 500 }));
        let error = store
            .execute_with_budget("read", &payload, 1_024)
            .expect_err("one event cannot fit");
        assert_eq!(error.code(), "PAYLOAD_TOO_LARGE");
        assert!(
            error
                .to_string()
                .contains("over the 1024-byte control frame budget"),
            "unexpected message: {error}"
        );
    }

    #[test]
    fn clear_channel_history_command_reports_the_new_head_and_floor() {
        let (_dir, store) = store();
        store
            .create_channel(channel("ch_clear", "p1"), Vec::new())
            .expect("channel");
        store
            .append("ch_clear", &[draft("message.posted", "m1", "msg:m1")])
            .expect("append");

        let cleared = call(
            &store,
            "clearChannelHistory",
            json!({ "channelId": "ch_clear" }),
        )
        .expect("clear");
        assert_eq!(cleared["headSeq"], json!(2));
        assert_eq!(cleared["floorSeq"], json!(3));

        
        
        let page = call(
            &store,
            "read",
            json!({ "channelId": "ch_clear", "after": 0, "limit": 10 }),
        )
        .expect("read");
        assert_eq!(page["events"], json!([]));
        assert_eq!(page["headSeq"], json!(2));
        assert_eq!(page["floorSeq"], json!(3));
        let channel = call(&store, "getChannel", json!({ "channelId": "ch_clear" }))
            .expect("getChannel");
        assert_eq!(channel["id"], json!("ch_clear"));
    }
}
