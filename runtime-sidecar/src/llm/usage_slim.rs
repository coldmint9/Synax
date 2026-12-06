








use serde_json::{Map, Value};



const SCALAR_KEYS: [&str; 11] = [
    "input_tokens",
    "output_tokens",
    "prompt_tokens",
    "completion_tokens",
    "total_tokens",
    "cache_read_input_tokens",
    "cache_creation_input_tokens",
    "prompt_cache_hit_tokens",
    "prompt_cache_miss_tokens",
    "cached_input_tokens",
    "reasoning_tokens",
];


const NESTED_KEYS: [(&str, &[&str]); 5] = [
    (
        "prompt_tokens_details",
        &["cached_tokens", "reasoning_tokens"],
    ),
    ("input_tokens_details", &["cached_tokens"]),
    ("completion_tokens_details", &["reasoning_tokens"]),
    ("output_tokens_details", &["reasoning_tokens"]),
    (
        "cache_creation",
        &["ephemeral_5m_input_tokens", "ephemeral_1h_input_tokens"],
    ),
];













pub(crate) fn slim_raw_usage(usage: &Value) -> Value {
    let Some(input) = usage.as_object() else {
        return Value::Null;
    };
    let mut kept = Map::new();
    let mut dropped_keys = 0usize;
    let mut max_dropped_key_len = 0usize;
    for (key, value) in input {
        if SCALAR_KEYS.contains(&key.as_str()) {
            kept.insert(key.clone(), counter(value));
            continue;
        }
        let Some(children) = nested_children(key) else {
            dropped_keys += 1;
            max_dropped_key_len = max_dropped_key_len.max(key.len());
            continue;
        };
        let nested = value.as_object();
        let mut details = Map::new();
        for child in children {
            if let Some(value) = nested.and_then(|nested| nested.get(*child)) {
                details.insert((*child).to_owned(), counter(value));
            }
        }
        if let Some(nested) = nested {
            for child in nested.keys() {
                if !children.contains(&child.as_str()) {
                    dropped_keys += 1;
                    max_dropped_key_len = max_dropped_key_len.max(child.len());
                }
            }
        }
        kept.insert(key.clone(), Value::Object(details));
    }
    if dropped_keys > 0 {
        tracing::info!(
            event = "provider.usage_slim",
            dropped_keys = dropped_keys,
            max_dropped_key_len = max_dropped_key_len,
            "Dropped provider usage fields outside the token whitelist"
        );
    }
    Value::Object(kept)
}

fn nested_children(key: &str) -> Option<&'static [&'static str]> {
    NESTED_KEYS
        .iter()
        .find(|(known, _)| *known == key)
        .map(|(_, children)| *children)
}


fn counter(value: &Value) -> Value {
    value.as_u64().map_or(Value::Null, Value::from)
}

#[cfg(test)]
mod tests {
    use super::slim_raw_usage;
    use serde_json::{Value, json};
    use std::io::Write;
    use std::sync::{Arc, Mutex};

    #[derive(Clone, Default)]
    struct Capture(Arc<Mutex<Vec<u8>>>);
    impl Write for Capture {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(bytes);
            Ok(bytes.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    fn capture() -> (Capture, tracing::Dispatch) {
        let output = Capture::default();
        let writer = output.clone();
        let subscriber = tracing_subscriber::fmt()
            .json()
            .with_ansi(false)
            .with_max_level(tracing::Level::TRACE)
            .with_writer(move || writer.clone())
            .finish();
        (output, tracing::Dispatch::new(subscriber))
    }

    fn rows(output: &Capture) -> Vec<Value> {
        String::from_utf8(output.0.lock().unwrap().clone())
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }

    fn full_usage() -> Value {
        json!({
            "input_tokens": 1234,
            "output_tokens": 567,
            "prompt_tokens": 1234,
            "completion_tokens": 567,
            "total_tokens": 1801,
            "cache_read_input_tokens": 900,
            "cache_creation_input_tokens": 11,
            "prompt_cache_hit_tokens": 700,
            "prompt_cache_miss_tokens": 534,
            "cached_input_tokens": 900,
            "reasoning_tokens": 42,
            "prompt_tokens_details": {"cached_tokens": 900, "reasoning_tokens": 42, "audio_tokens": 3},
            "input_tokens_details": {"cached_tokens": 900},
            "completion_tokens_details": {"reasoning_tokens": 42},
            "output_tokens_details": {"reasoning_tokens": 42},
            "cache_creation": {"ephemeral_5m_input_tokens": 7, "ephemeral_1h_input_tokens": 4},
        })
    }

    fn whitelisted() -> Value {
        json!({
            "input_tokens": 1234,
            "output_tokens": 567,
            "prompt_tokens": 1234,
            "completion_tokens": 567,
            "total_tokens": 1801,
            "cache_read_input_tokens": 900,
            "cache_creation_input_tokens": 11,
            "prompt_cache_hit_tokens": 700,
            "prompt_cache_miss_tokens": 534,
            "cached_input_tokens": 900,
            "reasoning_tokens": 42,
            "prompt_tokens_details": {"cached_tokens": 900, "reasoning_tokens": 42},
            "input_tokens_details": {"cached_tokens": 900},
            "completion_tokens_details": {"reasoning_tokens": 42},
            "output_tokens_details": {"reasoning_tokens": 42},
            "cache_creation": {"ephemeral_5m_input_tokens": 7, "ephemeral_1h_input_tokens": 4},
        })
    }

    #[test]
    fn drops_a_megabyte_of_attribution_and_keeps_every_counter() {
        let payload = "a".repeat(6 * 1024);
        let items: Vec<Value> = (0..200)
            .map(|index| json!({"attribution_id": index, "payload": payload}))
            .collect();
        let mut usage = full_usage();
        usage["attribution"] = json!({"items": items});
        assert!(serde_json::to_vec(&usage).unwrap().len() > 1024 * 1024);

        let slimmed = slim_raw_usage(&usage);
        let bytes = serde_json::to_vec(&slimmed).unwrap();
        assert!(
            bytes.len() < 2048,
            "slimmed usage kept {} bytes",
            bytes.len()
        );
        assert_eq!(slimmed, whitelisted());
    }

    #[test]
    fn keeps_presence_for_invalid_values_and_omits_absent_keys() {
        let usage = json!({
            "input_tokens": -5,
            "output_tokens": 1.5,
            "prompt_tokens": "120",
            "total_tokens": null,
            "input_tokens_details": {"cached_tokens": [1]},
            "output_tokens_details": "unknown",
            "cache_creation": {},
            "service_tier": "standard",
            "attribution": {"items": []},
        });
        assert_eq!(
            slim_raw_usage(&usage),
            json!({
                "input_tokens": null,
                "output_tokens": null,
                "prompt_tokens": null,
                "total_tokens": null,
                "input_tokens_details": {"cached_tokens": null},
                "output_tokens_details": {},
                "cache_creation": {},
            })
        );
    }

    #[test]
    fn a_payload_without_usage_behaves_like_an_absent_one() {
        assert_eq!(slim_raw_usage(&Value::Null), Value::Null);
        assert_eq!(slim_raw_usage(&json!("usage")), Value::Null);
        assert_eq!(slim_raw_usage(&json!([1, 2])), Value::Null);
        assert_eq!(slim_raw_usage(&json!({})), json!({}));
    }

    
    
    #[test]
    fn keeps_the_key_names_the_node_normalizer_reads() {
        let slimmed = slim_raw_usage(&full_usage());
        let mut keys: Vec<&str> = slimmed
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        keys.sort_unstable();
        let mut expected = vec![
            "input_tokens",
            "output_tokens",
            "prompt_tokens",
            "completion_tokens",
            "total_tokens",
            "cache_read_input_tokens",
            "cache_creation_input_tokens",
            "prompt_cache_hit_tokens",
            "prompt_cache_miss_tokens",
            "cached_input_tokens",
            "reasoning_tokens",
            "prompt_tokens_details",
            "input_tokens_details",
            "completion_tokens_details",
            "output_tokens_details",
            "cache_creation",
        ];
        expected.sort_unstable();
        assert_eq!(keys, expected);
        assert_eq!(
            slimmed["prompt_tokens_details"],
            json!({"cached_tokens": 900, "reasoning_tokens": 42})
        );
    }

    #[test]
    fn reports_the_dropped_shape_without_the_dropped_content() {
        let (output, dispatch) = capture();
        let _subscriber = tracing::dispatcher::set_default(&dispatch);
        let usage = json!({
            "input_tokens": 5,
            "attribution": {"items": ["secret-attribution-payload"]},
        });
        assert_eq!(slim_raw_usage(&usage), json!({"input_tokens": 5}));
        let rows = rows(&output);
        let row = rows
            .iter()
            .find(|row| row["fields"]["event"] == "provider.usage_slim")
            .expect("slimmed usage reports its dropped fields");
        assert_eq!(row["fields"]["dropped_keys"], 1);
        assert_eq!(row["fields"]["max_dropped_key_len"], 11);
        assert!(!serde_json::to_string(&rows).unwrap().contains("secret-"));
    }
}
