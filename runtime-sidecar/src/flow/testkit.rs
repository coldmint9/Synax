


use serde_json::json;

use super::model::{AppendDraft, ChannelInput, Member};
use super::store::FlowStore;
use crate::storage::jsonl::layout::sha256_hex;

pub fn channel(id: &str, project_id: &str) -> ChannelInput {
    ChannelInput {
        id: id.into(),
        project_id: project_id.into(),
        kind: "group".into(),
        name: format!("频道 {id}"),
        member_cap: 3,
        charter: None,
        settings: None,
    }
}

pub fn member(agent_id: &str) -> Member {
    Member {
        agent_id: agent_id.into(),
        name: format!("成员 {agent_id}"),
        role: "前端".into(),
        hue: 210,
        profile_id: None,
        joined_seq: 1,
        config: Default::default(),
    }
}



pub fn draft(kind: &str, message_id: &str, key: &str) -> AppendDraft {
    let payload = json!({ "messageId": message_id, "text": format!("内容 {message_id}") });
    let actor = json!({ "kind": "user" });
    let hash = sha256_hex(format!("{kind}|{actor}|{payload}").as_bytes());
    AppendDraft {
        kind: kind.into(),
        actor,
        payload,
        idempotency_key: (!key.is_empty()).then(|| key.to_owned()),
        payload_hash: (!key.is_empty()).then_some(hash),
    }
}


pub fn store() -> (tempfile::TempDir, FlowStore) {
    let dir = tempfile::tempdir().expect("tempdir");
    let store = FlowStore::open(dir.path()).expect("flow store");
    (dir, store)
}

pub fn peer_draft(from: &str, to: &str, hop: u32, key: &str) -> AppendDraft {
    let payload = json!({
        "messageId": key,
        "text": format!("peer {key}"),
        "hop": hop,
        "peer": { "kind": "inform", "correlationId": key, "to": to }
    });
    let actor = json!({ "kind": "agent", "agentId": from });
    let hash = sha256_hex(format!("message.posted|{actor}|{payload}").as_bytes());
    AppendDraft {
        kind: "message.posted".into(),
        actor,
        payload,
        idempotency_key: Some(key.to_owned()),
        payload_hash: Some(hash),
    }
}
