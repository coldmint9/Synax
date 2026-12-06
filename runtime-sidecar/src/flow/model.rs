




use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::error::FlowError;


pub const EVENT_TYPES: &[&str] = &[
    "message.posted",
    "route.decided",
    "thread.created",
    "thread.updated",
    "card.posted",
    "card.updated",
    "member.joined",
    "member.updated",
    "member.left",
    "delivery.accepted",
];


const ACTOR_KINDS: &[&str] = &["user", "agent", "system"];






pub const HISTORY_CLEARED: &str = "history.cleared";


pub fn history_cleared(event: &Value) -> bool {
    event.get("type").and_then(Value::as_str) == Some(HISTORY_CLEARED)
}


pub fn now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}


pub fn validate_channel_id(id: &str) -> Result<(), FlowError> {
    let valid = !id.is_empty()
        && id.len() <= 200
        && !matches!(id, "." | "..")
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b':'));
    if valid {
        Ok(())
    } else {
        Err(FlowError::Validation(format!("invalid channel id {id:?}")))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Channel {
    pub id: String,
    pub project_id: String,
    
    pub kind: String,
    pub name: String,
    pub member_cap: u32,
    
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub charter: Option<String>,
    
    
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub settings: Option<Value>,
    
    #[serde(default)]
    pub head_seq: u64,
    pub created_at: String,
}


#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelInput {
    pub id: String,
    pub project_id: String,
    pub kind: String,
    pub name: String,
    pub member_cap: u32,
    #[serde(default)]
    pub charter: Option<String>,
    #[serde(default)]
    pub settings: Option<Value>,
}


pub fn charter_value(charter: Option<String>) -> Option<String> {
    charter.map(|c| c.trim().to_string()).filter(|c| !c.is_empty())
}

impl ChannelInput {
    pub fn validate(&self) -> Result<(), FlowError> {
        validate_channel_id(&self.id)?;
        
        
        if !matches!(self.kind.as_str(), "container" | "group" | "direct") {
            return Err(FlowError::Validation(format!(
                "channel kind must be container, group or direct, got {:?}",
                self.kind
            )));
        }
        if self.name.trim().is_empty() {
            return Err(FlowError::Validation("channel name is required".into()));
        }
        
        
        if self.member_cap == 0 {
            return Err(FlowError::Validation(
                "channel memberCap must be at least 1".into(),
            ));
        }
        validate_channel_settings(self.settings.as_ref())?;
        Ok(())
    }

    pub fn channel(&self, created_at: String) -> Channel {
        Channel {
            id: self.id.clone(),
            project_id: self.project_id.clone(),
            kind: self.kind.clone(),
            name: self.name.clone(),
            member_cap: self.member_cap,
            charter: charter_value(self.charter.clone()),
            settings: self.settings.clone(),
            head_seq: 0,
            created_at,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Member {
    pub agent_id: String,
    pub name: String,
    pub role: String,
    pub hue: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile_id: Option<String>,
    #[serde(default)]
    pub joined_seq: u64,
    
    
    
    #[serde(flatten)]
    pub config: Map<String, Value>,
}

impl Member {
    pub fn validate(&self) -> Result<(), FlowError> {
        if self.agent_id.trim().is_empty() {
            return Err(FlowError::Validation("member agentId is required".into()));
        }
        Ok(())
    }
}


#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MetaRecord {
    pub value: Value,
    pub version: u64,
}





#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MetaSnapshot {
    
    pub format: u32,
    pub channel: Channel,
    pub members: std::collections::BTreeMap<String, Member>,
    pub meta: std::collections::BTreeMap<String, MetaRecord>,
}

pub const META_FORMAT: u32 = 1;



#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LedgerRecord {
    pub seq: u64,
    pub at: String,
    pub event: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub idempotency_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub payload_hash: Option<String>,
}


#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppendDraft {
    #[serde(rename = "type")]
    pub kind: String,
    pub actor: Value,
    pub payload: Value,
    
    
    #[serde(default)]
    pub idempotency_key: Option<String>,
    
    #[serde(default)]
    pub payload_hash: Option<String>,
}

impl AppendDraft {
    pub fn validate(&self) -> Result<(), FlowError> {
        if !EVENT_TYPES.contains(&self.kind.as_str()) {
            return Err(FlowError::Validation(format!(
                "unknown flow event type {:?}",
                self.kind
            )));
        }
        let actor_kind = self
            .actor
            .get("kind")
            .and_then(Value::as_str)
            .ok_or_else(|| FlowError::Validation("event actor.kind is required".into()))?;
        if !ACTOR_KINDS.contains(&actor_kind) {
            return Err(FlowError::Validation(format!(
                "unknown flow actor kind {actor_kind:?}"
            )));
        }
        if !self.payload.is_object() {
            return Err(FlowError::Validation(
                "flow event payload must be a JSON object".into(),
            ));
        }
        if let Some(key) = &self.idempotency_key
            && key.trim().is_empty()
        {
            return Err(FlowError::Validation(
                "idempotencyKey must not be blank".into(),
            ));
        }
        if let Some(hash) = &self.payload_hash {
            let valid = hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit());
            if !valid {
                return Err(FlowError::Validation(
                    "payloadHash must be a 64 character sha256 hex digest".into(),
                ));
            }
        }
        if self.idempotency_key.is_some() && self.payload_hash.is_none() {
            return Err(FlowError::Validation(
                "payloadHash is required when idempotencyKey is set".into(),
            ));
        }
        Ok(())
    }

    
    pub fn event(&self, seq: u64, channel_id: &str, at: &str) -> Value {
        let mut map = Map::new();
        map.insert("seq".into(), Value::from(seq));
        map.insert("channelId".into(), Value::from(channel_id));
        map.insert("type".into(), Value::from(self.kind.clone()));
        map.insert("at".into(), Value::from(at));
        map.insert("actor".into(), self.actor.clone());
        map.insert("payload".into(), self.payload.clone());
        Value::Object(map)
    }
}



pub const DEFAULT_HOP_LIMIT: u32 = 4;
pub const DEFAULT_BUDGET: u32 = 6;
pub const DEFAULT_CONCURRENCY: u32 = 4;
pub const HOP_LIMIT_RANGE: (u32, u32) = (1, 12);
pub const BUDGET_RANGE: (u32, u32) = (1, 60);
pub const CONCURRENCY_RANGE: (u32, u32) = (1, 16);
pub const VOICE_BUDGET_WINDOW_MS: u128 = 60_000;




pub fn is_collaboration_kind(kind: &str) -> bool {
    matches!(kind, "container" | "group")
}

fn clamp_setting(value: &Value, range: (u32, u32), fallback: u32) -> u32 {
    let Some(number) = value.as_f64() else {
        return fallback;
    };
    if !number.is_finite() {
        return fallback;
    }
    let rounded = number.round();
    if rounded < range.0 as f64 {
        return range.0;
    }
    if rounded > range.1 as f64 {
        return range.1;
    }
    rounded as u32
}

fn setting_number(settings: Option<&Value>, key: &str, range: (u32, u32), fallback: u32) -> u32 {
    settings
        .and_then(Value::as_object)
        .and_then(|object| object.get(key))
        .map(|value| clamp_setting(value, range, fallback))
        .unwrap_or(fallback)
}


pub fn channel_hop_limit(settings: Option<&Value>) -> u32 {
    setting_number(settings, "hop", HOP_LIMIT_RANGE, DEFAULT_HOP_LIMIT)
}


pub fn channel_budget_limit(settings: Option<&Value>) -> u32 {
    setting_number(settings, "budget", BUDGET_RANGE, DEFAULT_BUDGET)
}


pub fn validate_channel_settings(settings: Option<&Value>) -> Result<(), FlowError> {
    let Some(value) = settings else {
        return Ok(());
    };
    if value.is_null() {
        return Ok(());
    }
    let Some(object) = value.as_object() else {
        return Err(FlowError::Validation(
            "channel settings must be a JSON object".into(),
        ));
    };
    for (key, range) in [
        ("hop", HOP_LIMIT_RANGE),
        ("budget", BUDGET_RANGE),
        ("concurrency", CONCURRENCY_RANGE),
    ] {
        let Some(raw) = object.get(key) else {
            continue;
        };
        if raw.is_null() {
            continue;
        }
        let Some(number) = raw.as_f64() else {
            return Err(FlowError::Validation(format!(
                "channel settings.{key} must be a number"
            )));
        };
        if !number.is_finite() {
            return Err(FlowError::Validation(format!(
                "channel settings.{key} must be a finite number"
            )));
        }
        let rounded = number.round();
        if rounded < range.0 as f64 || rounded > range.1 as f64 {
            return Err(FlowError::Validation(format!(
                "channel settings.{key} must be between {} and {}",
                range.0, range.1
            )));
        }
    }
    Ok(())
}


pub fn message_hop(payload: &Value) -> u32 {
    payload
        .get("hop")
        .and_then(Value::as_f64)
        .filter(|value| value.is_finite() && *value > 0.0)
        .map(|value| value.floor() as u32)
        .unwrap_or(0)
}


pub fn hop_over_cap(hop: u32, cap: u32) -> bool {
    hop > cap.max(1)
}


pub fn peer_target(payload: &Value) -> Option<&str> {
    let peer = payload.get("peer")?;
    if !peer.is_object() {
        return None;
    }
    peer.get("to")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
}

fn card_kind(payload: &Value) -> Option<&str> {
    payload
        .get("card")
        .and_then(|card| card.get("kind"))
        .and_then(Value::as_str)
        .or_else(|| payload.get("kind").and_then(Value::as_str))
}

fn handoff_agent_ids(payload: &Value) -> Vec<&str> {
    let card = payload.get("card").unwrap_or(payload);
    let data = card.get("data").unwrap_or(card);
    ["fromAgentId", "toAgentId", "from", "to"]
        .iter()
        .filter_map(|key| data.get(*key).and_then(Value::as_str))
        .filter(|id| !id.is_empty() && (id.starts_with("ag_") || id.contains('_')))
        .collect()
}


pub struct VoiceCharge {
    pub key: String,
    pub limit: u32,
}


pub fn validate_kernel_draft(
    draft: &AppendDraft,
    member_ids: &std::collections::HashSet<String>,
    settings: Option<&Value>,
    already_recorded: bool,
) -> Result<Option<VoiceCharge>, FlowError> {
    if already_recorded {
        return Ok(None);
    }
    if draft.kind == "card.posted" || draft.kind == "card.updated" {
        if card_kind(&draft.payload) != Some("handoff") {
            return Ok(None);
        }
        for agent_id in handoff_agent_ids(&draft.payload) {
            if !member_ids.contains(agent_id) {
                return Err(FlowError::Validation(format!(
                    "handoff agent {agent_id} is not a member of the channel"
                )));
            }
        }
        return Ok(None);
    }
    if draft.kind != "message.posted" {
        return Ok(None);
    }
    let Some(to) = peer_target(&draft.payload) else {
        return Ok(None);
    };
    if draft
        .idempotency_key
        .as_ref()
        .is_none_or(|key| key.trim().is_empty())
    {
        return Err(FlowError::Validation(
            "peer writes require an idempotencyKey".into(),
        ));
    }
    let actor_kind = draft.actor.get("kind").and_then(Value::as_str).unwrap_or("");
    let from = draft
        .actor
        .get("agentId")
        .and_then(Value::as_str)
        .unwrap_or("");
    if actor_kind != "agent" || from.is_empty() {
        return Err(FlowError::Validation(
            "peer writes require an agent actor".into(),
        ));
    }
    if !member_ids.contains(from) {
        return Err(FlowError::Validation(format!(
            "peer actor {from} is not a member of the channel"
        )));
    }
    if !member_ids.contains(to) {
        return Err(FlowError::Validation(format!(
            "peer target {to} is not a member of the channel"
        )));
    }
    if from == to {
        return Err(FlowError::Validation("peer cannot target the sender".into()));
    }
    let hop = message_hop(&draft.payload);
    let cap = channel_hop_limit(settings);
    if hop == 0 || hop_over_cap(hop, cap) {
        return Err(FlowError::Validation(format!(
            "hop {hop} exceeds channel limit {cap}"
        )));
    }
    Ok(Some(VoiceCharge {
        key: format!("{from}"),
        limit: channel_budget_limit(settings),
    }))
}

#[derive(Debug, Default, Clone)]
pub struct VoiceWindow {
    pub start_ms: u128,
    pub count: u32,
}


pub fn take_voice_budget(
    windows: &mut std::collections::HashMap<String, VoiceWindow>,
    key: &str,
    limit: u32,
    now_ms: u128,
    window_ms: u128,
) -> Result<(), FlowError> {
    let per_window = limit.max(1);
    match windows.get_mut(key) {
        Some(window) if now_ms.saturating_sub(window.start_ms) < window_ms => {
            if window.count < per_window {
                window.count += 1;
                Ok(())
            } else {
                let retry = window_ms.saturating_sub(now_ms.saturating_sub(window.start_ms));
                Err(FlowError::Validation(format!(
                    "budget exceeded; retry in {} ms",
                    retry
                )))
            }
        }
        _ => {
            windows.insert(
                key.to_owned(),
                VoiceWindow {
                    start_ms: now_ms,
                    count: 1,
                },
            );
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn draft(kind: &str) -> AppendDraft {
        AppendDraft {
            kind: kind.into(),
            actor: serde_json::json!({ "kind": "user" }),
            payload: serde_json::json!({ "messageId": "m1" }),
            idempotency_key: Some("msg:m1".into()),
            payload_hash: Some("a".repeat(64)),
        }
    }

    #[test]
    fn flow_drafts_accept_known_event_types_only() {
        assert!(draft("message.posted").validate().is_ok());
        assert!(matches!(
            draft("message.deleted").validate(),
            Err(FlowError::Validation(_))
        ));
    }

    #[test]
    fn flow_drafts_require_a_hash_when_keyed() {
        let mut keyed = draft("message.posted");
        keyed.payload_hash = None;
        assert!(matches!(keyed.validate(), Err(FlowError::Validation(_))));
        let mut unkeyed = draft("message.posted");
        unkeyed.idempotency_key = None;
        unkeyed.payload_hash = None;
        assert!(unkeyed.validate().is_ok());
        let mut short = draft("message.posted");
        short.payload_hash = Some("abc".into());
        assert!(matches!(short.validate(), Err(FlowError::Validation(_))));
    }

    #[test]
    fn flow_events_carry_the_ledger_assigned_fields() {
        let event = draft("message.posted").event(7, "ch_1", "2026-11-12T00:00:00.000Z");
        assert_eq!(event["seq"], serde_json::json!(7));
        assert_eq!(event["channelId"], serde_json::json!("ch_1"));
        assert_eq!(event["type"], serde_json::json!("message.posted"));
        assert_eq!(event["at"], serde_json::json!("2026-11-12T00:00:00.000Z"));
        assert_eq!(event["payload"]["messageId"], serde_json::json!("m1"));
    }

    #[test]
    fn flow_channel_ids_cannot_escape_their_directory() {
        for bad in ["", ".", "..", "a/b", "a\\b", "a b"] {
            assert!(validate_channel_id(bad).is_err(), "{bad:?}");
        }
        assert!(validate_channel_id("flw_01-2.3:4").is_ok());
    }

    #[test]
    fn flow_channels_may_have_no_default_workspace() {
        
        
        let mut input = crate::flow::testkit::channel("flw_dm_1", "");
        assert!(input.validate().is_ok());
        assert_eq!(input.channel("2026-01-01T00:00:00.000Z".into()).project_id, "");
        input.project_id = "p1".into();
        assert!(input.validate().is_ok());
        
        input.name = "   ".into();
        assert!(matches!(input.validate(), Err(FlowError::Validation(_))));
    }

    #[test]
    fn flow_channel_settings_reject_out_of_range_limits() {
        assert!(validate_channel_settings(None).is_ok());
        assert!(validate_channel_settings(Some(&serde_json::json!({"hop": 4}))).is_ok());
        assert!(matches!(
            validate_channel_settings(Some(&serde_json::json!({"hop": 0}))),
            Err(FlowError::Validation(_))
        ));
        assert!(matches!(
            validate_channel_settings(Some(&serde_json::json!({"budget": 61}))),
            Err(FlowError::Validation(_))
        ));
        assert_eq!(channel_hop_limit(None), DEFAULT_HOP_LIMIT);
        assert!(hop_over_cap(5, 4));
        assert!(!hop_over_cap(4, 4));
    }

    #[test]
    fn flow_channel_kinds_write_container_and_read_stored_group() {
        let input = |kind: &str| ChannelInput {
            id: "ch_kind".into(),
            project_id: "p1".into(),
            kind: kind.into(),
            name: "容器".into(),
            member_cap: 2,
            charter: None,
            settings: None,
        };
        assert!(input("container").validate().is_ok());
        assert!(input("group").validate().is_ok());
        assert!(input("direct").validate().is_ok());
        assert!(matches!(input("channel").validate(), Err(FlowError::Validation(_))));
        assert!(is_collaboration_kind("container"));
        assert!(is_collaboration_kind("group"));
        assert!(!is_collaboration_kind("direct"));
    }

    #[test]
    fn flow_peer_drafts_require_members_and_a_legal_hop() {
        let mut members = std::collections::HashSet::new();
        members.insert("ag_a".into());
        members.insert("ag_b".into());
        let mut draft = draft("message.posted");
        draft.actor = serde_json::json!({ "kind": "agent", "agentId": "ag_a" });
        draft.payload = serde_json::json!({
            "messageId": "m1",
            "text": "hi",
            "hop": 1,
            "peer": { "kind": "inform", "correlationId": "c1", "to": "ag_b" }
        });
        assert!(validate_kernel_draft(&draft, &members, None, false).is_ok());
        draft.payload["hop"] = serde_json::json!(5);
        assert!(matches!(
            validate_kernel_draft(&draft, &members, None, false),
            Err(FlowError::Validation(message)) if message.contains("hop")
        ));
        draft.payload["hop"] = serde_json::json!(1);
        draft.payload["peer"]["to"] = serde_json::json!("ag_missing");
        assert!(matches!(
            validate_kernel_draft(&draft, &members, None, false),
            Err(FlowError::Validation(message)) if message.contains("ag_missing")
        ));
    }
}
