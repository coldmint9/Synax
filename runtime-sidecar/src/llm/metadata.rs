

use crate::llm::contract::ProviderRequest;
use bytes::Bytes;
use rig_core::{
    http_client::{self, HeaderMap, HttpMiddleware, Method, Uri},
    wasm_compat::WasmBoxedFuture,
};
use serde_json::{Value, json};
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};







pub(crate) struct ResponseActivity {
    ready: AtomicBool,
    notify: tokio::sync::Notify,
}

impl ResponseActivity {
    pub(crate) fn new() -> Arc<Self> {
        Arc::new(Self {
            ready: AtomicBool::new(false),
            notify: tokio::sync::Notify::new(),
        })
    }

    fn mark_ready(&self) {
        self.ready.store(true, Ordering::Release);
        self.notify.notify_waiters();
    }

    pub(crate) fn is_ready(&self) -> bool {
        self.ready.load(Ordering::Acquire)
    }

    pub(crate) async fn wait(&self) {
        if self.is_ready() {
            return;
        }
        loop {
            let notified = self.notify.notified();
            if self.is_ready() {
                return;
            }
            notified.await;
            if self.is_ready() {
                return;
            }
        }
    }
}

pub(crate) struct RequestMetadata {
    headers: HeaderMap,
    
    
    suppress_beta_headers: bool,
    protocol: String,
    boundaries: Vec<Boundary>,
    image_details: Vec<Option<String>>,
    response_activity: Arc<ResponseActivity>,
}
struct Boundary {
    section: &'static str,
    signature: Value,
    key: &'static str,
    value: Option<Value>,
}

fn cache(value: &Value, protocol: &str) -> Option<Value> {
    if protocol == "anthropic" {
        value
            .pointer("/providerOptions/anthropic/cacheControl")
            .or_else(|| value.pointer("/providerOptions/anthropic/cache_control"))
            .cloned()
    } else if protocol == "openai" {
        value
            .pointer("/providerOptions/openai/promptCacheBreakpoint")
            .cloned()
    } else {
        None
    }
}
impl RequestMetadata {
    pub(crate) fn new(
        input: &ProviderRequest,
        response_activity: Arc<ResponseActivity>,
    ) -> Result<Self, Box<dyn std::error::Error + Send + Sync>> {
        let mut headers = HeaderMap::new();
        for (key, value) in &input.headers {
            headers.insert(key.parse::<http::HeaderName>()?, value.parse()?);
        }
        let protocol = &input.api_format;
        let key = if protocol == "anthropic" {
            "cache_control"
        } else {
            "prompt_cache_breakpoint"
        };
        let mut boundaries = Vec::new();
        for tool in &input.tools {
            boundaries.push(Boundary {
                section: "tools",
                signature: json!({"name":tool["name"]}),
                key,
                value: cache(tool, protocol),
            });
        }
        for message in &input.prompt {
            let section = if protocol == "anthropic" && message["role"] == "system" {
                "system"
            } else {
                "messages"
            };
            let parts = message["content"]
                .as_array()
                .cloned()
                .unwrap_or_else(|| vec![json!({"type":"text","text":message["content"]})]);
            let last = parts.len().saturating_sub(1);
            for (index, part) in parts.iter().enumerate() {
                let signature = match part["type"].as_str() {
                    Some("text") => json!({"type":"text","text":part["text"]}),
                    Some("tool-call" | "tool_use") if protocol == "anthropic" => {
                        json!({"type":"tool_use","id":part.get("toolCallId").or_else(||part.get("id"))})
                    }
                    Some("tool-result" | "tool_result") if protocol == "anthropic" => {
                        json!({"type":"tool_result","tool_use_id":part.get("toolCallId").or_else(||part.get("tool_use_id"))})
                    }
                    Some("image" | "file") if protocol == "anthropic" => json!({"type":"image"}),
                    _ => continue,
                };
                let value = cache(part, protocol)
                    .or_else(|| cache(&part["output"], protocol))
                    .or_else(|| {
                        if index == last {
                            cache(message, protocol)
                        } else {
                            None
                        }
                    });
                boundaries.push(Boundary {
                    section,
                    signature,
                    key,
                    value,
                });
            }
        }
        Ok(Self {
            headers,
            suppress_beta_headers: input.suppress_beta_headers,
            protocol: protocol.clone(),
            boundaries,
            image_details: image_details(&json!(input.prompt)),
            response_activity,
        })
    }

    fn apply(&self, body: &mut Value) {
        apply_image_details(body, &mut self.image_details.iter());
        for section in ["tools", "system", "messages"] {
            let mut entries = Vec::new();
            paths(&body[section], format!("/{section}"), &mut entries);
            let mut cursor = 0;
            for boundary in self
                .boundaries
                .iter()
                .filter(|item| item.section == section)
            {
                let matched = entries
                    .iter()
                    .enumerate()
                    .skip(cursor)
                    .find(|(_, (_, value))| {
                        boundary.signature.as_object().is_some_and(|signature| {
                            signature
                                .iter()
                                .all(|(key, expected)| value.get(key) == Some(expected))
                        })
                    });
                let Some((index, (path, _))) = matched else {
                    continue;
                };
                cursor = index + 1;
                if let Some(marker) = &boundary.value {
                    if let Some(target) = body.pointer_mut(path) {
                        target[boundary.key] = marker.clone();
                    }
                }
            }
        }
        if self.protocol == "openai" {
            if let Some(messages) = body["messages"].as_array_mut() {
                for message in messages {
                    if let Some(parts) = message["content"].as_array() {
                        if parts.len() == 1
                            && parts[0]["type"] == "text"
                            && parts[0].as_object().is_some_and(|part| part.len() == 2)
                        {
                            message["content"] = parts[0]["text"].clone();
                        }
                    }
                }
            }
        }
    }
}
fn image_details(value: &Value) -> Vec<Option<String>> {
    let mut details = Vec::new();
    match value {
        Value::Array(items) => {
            for item in items {
                details.extend(image_details(item));
            }
        }
        Value::Object(object) => {
            if value["type"] == "image"
                || (value["type"] == "file"
                    && value["mediaType"]
                        .as_str()
                        .is_some_and(|media| media.starts_with("image/")))
            {
                details.push(
                    value
                        .pointer("/providerOptions/openai/imageDetail")
                        .and_then(Value::as_str)
                        .map(str::to_owned),
                );
            } else {
                for key in ["content", "output", "value"] {
                    if let Some(child) = object.get(key) {
                        details.extend(image_details(child));
                    }
                }
            }
        }
        _ => {}
    }
    details
}

fn apply_image_details<'a>(
    value: &mut Value,
    details: &mut impl Iterator<Item = &'a Option<String>>,
) {
    match value {
        Value::Array(items) => {
            for item in items {
                apply_image_details(item, details);
            }
        }
        Value::Object(object) => match object.get("type").and_then(Value::as_str) {
            Some("input_image") if object.contains_key("image_url") => {
                if let Some(Some(detail)) = details.next() {
                    object.insert("detail".into(), json!(detail));
                }
            }
            Some("image_url") if object.contains_key("image_url") => {
                if let Some(Some(detail)) = details.next() {
                    object.get_mut("image_url").unwrap()["detail"] = json!(detail);
                }
            }
            _ => {
                for key in ["input", "messages", "content", "output"] {
                    if let Some(child) = object.get_mut(key) {
                        apply_image_details(child, details);
                    }
                }
            }
        },
        _ => {}
    }
}
fn paths(value: &Value, path: String, output: &mut Vec<(String, Value)>) {
    match value {
        Value::Array(items) => {
            for (index, item) in items.iter().enumerate() {
                paths(item, format!("{path}/{index}"), output);
            }
        }
        Value::Object(map) => {
            if map.contains_key("type") || map.contains_key("name") {
                output.push((path.clone(), value.clone()));
            }
            for key in ["content", "function"] {
                if let Some(value) = map.get(key) {
                    paths(value, format!("{path}/{key}"), output);
                }
            }
        }
        _ => {}
    }
}

fn responses_storage(body: &mut Value) -> Result<(), super::Error> {
    
    if body["store"].is_null()
        && body["previous_response_id"].is_null()
        && body["conversation"].is_null()
        && body["background"] != true
    {
        body["store"] = json!(false);
    }
    if body["store"] == false {
        
        if body["include"].is_null() {
            body["include"] = json!([]);
        }
        let includes = body["include"]
            .as_array_mut()
            .ok_or("Responses include must be an array")?;
        if !includes
            .iter()
            .any(|item| item == "reasoning.encrypted_content")
        {
            includes.push(json!("reasoning.encrypted_content"));
        }
    }
    Ok(())
}




fn sanitize_thinking_blocks(body: &mut Value) {
    let Some(messages) = body.get_mut("messages").and_then(Value::as_array_mut) else {
        return;
    };
    for message in messages {
        let Some(parts) = message.get_mut("content").and_then(Value::as_array_mut) else {
            continue;
        };
        for part in parts {
            let allowed: &[&str] = match part.get("type").and_then(Value::as_str) {
                Some("thinking") => &["type", "thinking", "signature", "cache_control"],
                Some("redacted_thinking") => &["type", "data", "cache_control"],
                _ => continue,
            };
            let Some(block) = part.as_object_mut() else {
                continue;
            };
            block.retain(|key, _| allowed.contains(&key.as_str()));
        }
    }
}

impl HttpMiddleware for RequestMetadata {
    fn before_request_headers<'a>(
        &'a self,
        _: &'a Method,
        _: &'a Uri,
        headers: &'a mut HeaderMap,
    ) -> WasmBoxedFuture<'a, http_client::Result<()>> {
        Box::pin(async move {
            headers.extend(self.headers.clone());
            if self.suppress_beta_headers {
                headers.remove("anthropic-beta");
            }
            Ok(())
        })
    }
    fn before_request_body<'a>(
        &'a self,
        _: &'a Method,
        _: &'a Uri,
        _: &'a HeaderMap,
        body: Bytes,
    ) -> WasmBoxedFuture<'a, http_client::Result<Bytes>> {
        Box::pin(async move {
            let mut value: Value = serde_json::from_slice(&body)
                .map_err(|error| http_client::Error::Instance(Box::new(error)))?;
            self.apply(&mut value);
            if self.protocol == "anthropic" {
                sanitize_thinking_blocks(&mut value);
            }
            if self.protocol == "openai-responses" {
                responses_storage(&mut value).map_err(http_client::Error::Instance)?;
            }
            crate::llm::tool_names::validate_body(&value, &self.protocol)
                .map_err(http_client::Error::Instance)?;
            Ok(Bytes::from(serde_json::to_vec(&value).map_err(
                |error| http_client::Error::Instance(Box::new(error)),
            )?))
        })
    }

    fn after_response<'a>(
        &'a self,
        _: &'a Method,
        _: &'a Uri,
        _: http::StatusCode,
        _: &'a HeaderMap,
    ) -> WasmBoxedFuture<'a, http_client::Result<()>> {
        Box::pin(async move {
            self.response_activity.mark_ready();
            Ok(())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::{RequestMetadata, ResponseActivity, sanitize_thinking_blocks};
    use crate::llm::contract::ProviderRequest;
    use bytes::Bytes;
    use rig_core::http_client::{HeaderMap, HttpMiddleware, Method, Uri};
    use serde_json::{Value, json};

    fn anthropic_input() -> ProviderRequest {
        serde_json::from_value(json!({"apiFormat":"anthropic","model":"fixture"})).unwrap()
    }

    #[tokio::test]
    async fn anthropic_wire_body_drops_non_protocol_thinking_keys() {
        let metadata = RequestMetadata::new(&anthropic_input(), ResponseActivity::new()).unwrap();
        let body = json!({
            "messages": [{ "role": "assistant", "content": [
                { "type": "thinking", "thinking": "reasoning", "signature": "sig", "estimated_tokens": 42 },
                { "type": "redacted_thinking", "data": "abc", "estimated_tokens": 7 }
            ] }]
        });
        let sent = metadata
            .before_request_body(
                &Method::POST,
                &Uri::from_static("https://gateway.test/v1/messages"),
                &HeaderMap::new(),
                Bytes::from(serde_json::to_vec(&body).unwrap()),
            )
            .await
            .unwrap();
        let value: Value = serde_json::from_slice(&sent).unwrap();
        assert_eq!(
            value["messages"][0]["content"][0],
            json!({ "type": "thinking", "thinking": "reasoning", "signature": "sig" })
        );
        assert_eq!(
            value["messages"][0]["content"][1],
            json!({ "type": "redacted_thinking", "data": "abc" })
        );
    }

    #[test]
    fn thinking_blocks_keep_only_protocol_keys() {
        let mut body = json!({
            "messages": [
                { "role": "user", "content": [{ "type": "text", "text": "hi" }] },
                { "role": "assistant", "content": [
                    {
                        "type": "thinking",
                        "thinking": "reasoning",
                        "signature": "sig",
                        "estimated_tokens": 42,
                        "cache_control": { "type": "ephemeral" }
                    },
                    { "type": "redacted_thinking", "data": "abc", "estimated_tokens": 7 },
                    { "type": "text", "text": "391", "extra": 1 }
                ] }
            ]
        });

        sanitize_thinking_blocks(&mut body);

        assert_eq!(
            body["messages"][1]["content"][0],
            json!({
                "type": "thinking",
                "thinking": "reasoning",
                "signature": "sig",
                "cache_control": { "type": "ephemeral" }
            })
        );
        assert_eq!(
            body["messages"][1]["content"][1],
            json!({ "type": "redacted_thinking", "data": "abc" })
        );
        
        assert_eq!(body["messages"][1]["content"][2]["extra"], 1);
        assert_eq!(body["messages"][0]["content"][0]["text"], "hi");
    }
}
