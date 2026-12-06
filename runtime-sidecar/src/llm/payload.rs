






use serde_json::{Map, Value};

const MEDIA_JSON_OVERHEAD_BYTES: usize = 128;
const SENTINEL: &str = "__wire_media__";
const MEDIA_TYPES: &[&str] = &[
    "image",
    "file",
    "document",
    "audio",
    "video",
    "attachment",
    "image_url",
    "input_image",
    "output_image",
    "input_file",
    "input_audio",
    "image-data",
    "file-data",
    "file-url",
];

fn base64_len(bytes: usize) -> usize {
    bytes.div_ceil(3) * 4
}

fn is_media(map: &Map<String, Value>) -> bool {
    map.get("type")
        .and_then(Value::as_str)
        .is_some_and(|kind| MEDIA_TYPES.contains(&kind))
}


fn payload_len(value: &Value) -> Option<usize> {
    match value {
        Value::Array(items)
            if !items.is_empty()
                && items
                    .iter()
                    .all(|item| item.as_u64().is_some_and(|byte| byte <= 255)) =>
        {
            Some(base64_len(items.len()))
        }
        
        Value::Object(fields)
            if !fields.is_empty()
                && fields
                    .keys()
                    .all(|key| key.parse::<usize>().is_ok()) =>
        {
            Some(base64_len(fields.len()))
        }
        Value::String(text) if !text.is_empty() => Some(match text.find(";base64,") {
            Some(marker) => text.len() - marker - ";base64,".len(),
            
            None => text.len(),
        }),
        _ => None,
    }
}

fn media_bytes(map: &Map<String, Value>) -> usize {
    for key in ["data", "image", "bytes"] {
        if let Some(bytes) = map.get(key).and_then(payload_len) {
            return bytes;
        }
    }
    if let Some(source) = map.get("source").and_then(Value::as_object) {
        for key in ["data", "url"] {
            if let Some(bytes) = source.get(key).and_then(payload_len) {
                return bytes;
            }
        }
    }
    let declared = map
        .get("size")
        .and_then(Value::as_u64)
        .or_else(|| {
            map.get("asset")
                .and_then(Value::as_object)
                .and_then(|asset| asset.get("size"))
                .and_then(Value::as_u64)
        })
        .unwrap_or(0);
    base64_len(declared as usize)
}




fn project(value: &Value, media: &mut usize, sentinel: &mut usize) -> Value {
    match value {
        Value::Array(items) => Value::Array(
            items
                .iter()
                .map(|item| project(item, media, sentinel))
                .collect(),
        ),
        Value::Object(fields) => {
            if is_media(fields) {
                *media += media_bytes(fields) + MEDIA_JSON_OVERHEAD_BYTES;
                *sentinel += SENTINEL.len();
                return Value::String(SENTINEL.to_owned());
            }
            Value::Object(
                fields
                    .iter()
                    .map(|(key, item)| (key.clone(), project(item, media, sentinel)))
                    .collect(),
            )
        }
        other => other.clone(),
    }
}


pub(crate) fn wire_bytes(prompt: &[Value], tools: &[Value]) -> usize {
    let mut media = 0usize;
    let mut sentinel = 0usize;
    let prompt = Value::Array(
        prompt
            .iter()
            .map(|message| project(message, &mut media, &mut sentinel))
            .collect(),
    );
    let tools = Value::Array(
        tools
            .iter()
            .map(|tool| project(tool, &mut media, &mut sentinel))
            .collect(),
    );
    let serialized = serde_json::to_vec(&serde_json::json!({
        "prompt": prompt,
        "tools": tools,
    }))
    .map(|bytes| bytes.len())
    .unwrap_or(0);
    serialized.saturating_sub(sentinel) + media
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn text_only_counts_its_own_json() {
        let prompt = vec![json!({"role":"user","content":"hello"})];
        let bytes = wire_bytes(&prompt, &[]);
        assert!(bytes > 0 && bytes < 128, "{bytes}");
    }

    #[test]
    fn an_attachment_costs_its_base64_size() {
        let prompt = vec![json!({"role":"user","content":[{
            "type":"image","mediaType":"image/png","size":600_000
        }]})];
        let bytes = wire_bytes(&prompt, &[]);
        assert!(bytes >= base64_len(600_000), "{bytes}");
        assert!(bytes < base64_len(600_000) + 512, "{bytes}");
    }

    #[test]
    fn materialized_bytes_are_charged_like_a_reference() {
        let referenced = wire_bytes(
            &[json!({"role":"user","content":[{"type":"image","size":300_000}]})],
            &[],
        );
        let packed: Map<String, Value> = (0..300_000)
            .map(|index| (index.to_string(), json!(1)))
            .collect();
        let materialized = wire_bytes(
            &[json!({"role":"user","content":[{"type":"image","data":packed}]})],
            &[],
        );
        assert_eq!(referenced, materialized);
    }

    #[test]
    fn fourteen_screenshots_exceed_a_ten_megabyte_body() {
        let prompt: Vec<Value> = (0..14)
            .map(|index| {
                json!({"role":"user","content":[{
                    "type":"tool-result","toolCallId":format!("call_{index}"),
                    "output":{"type":"content","value":[{"type":"image","size":600_000}]}
                }]})
            })
            .collect();
        assert!(wire_bytes(&prompt, &[]) > 10 * 1024 * 1024);
    }
}
