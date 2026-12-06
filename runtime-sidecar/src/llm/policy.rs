
use super::contract::ProviderRequest;
use serde_json::{Value, json};

pub(crate) fn prepare(mut input: ProviderRequest) -> ProviderRequest {
    input.prompt = super::expanded_messages(&input.prompt)
        .into_iter()
        .cloned()
        .collect();
    super::cache::prepare(&mut input);
    
    for message in &mut input.prompt {
        if message["role"] == "system" {
            let text = message["content"].as_str().unwrap_or("").trim();
            if text.starts_with("<system-reminder>") && text.ends_with("</system-reminder>") {
                message["role"] = json!("user");
            }
        }
    }
    
    let disabled = matches!(
        input.purpose.as_deref(),
        Some(
            "commit-message"
                | "session-title"
                | "input-optimization"
                | "context-compaction"
                | "context-signal"
                | "validate"
        )
    );
    let deepseek = input
        .provider_id
        .as_deref()
        .is_some_and(|id| id.to_lowercase().contains("deepseek"))
        || input
            .base_url
            .as_deref()
            .is_some_and(|url| url.contains("deepseek.com"));
    let zhipu = is_zhipu(&input);
    let reasoning = input.response_options["forceReasoning"]
        .as_bool()
        .unwrap_or(input.reasoning_capable);
    
    let suppressed = super::effort::suppressed(input.provider_id.as_deref(), &input.model);
    if !input.provider_options.is_object() {
        input.provider_options = json!({});
    }
    let namespace = if input.api_format == "anthropic" {
        "anthropic"
    } else {
        "openai"
    };
    if !input.provider_options[namespace].is_object() {
        input.provider_options[namespace] = json!({});
    }
    
    let requested_effort = input
        .reasoning_effort
        .as_deref()
        .filter(|value| *value != "none");
    let utility_effort = if disabled {
        match requested_effort {
            Some(value) => Some(value.to_owned()),
            None => ["none", "low", "medium", "high", "xhigh", "max"]
                .into_iter()
                .find(|effort| {
                    input
                        .supported_reasoning_efforts
                        .iter()
                        .any(|value| value == effort)
                })
                .or(if deepseek { Some("none") } else { None })
                .map(str::to_owned),
        }
    } else {
        None
    };
    let options = &mut input.provider_options[namespace];
    if input.api_format == "openai-responses" {
        if let Some(controls) = input.response_options.as_object() {
            options.as_object_mut().unwrap().extend(controls.clone());
        }
    }
    if zhipu
        && disabled
        && reasoning
        && !suppressed
        && matches!(input.api_format.as_str(), "openai" | "anthropic")
    {
        
        
        
        options["thinking"] = json!({"type": "disabled"});
        options.as_object_mut().unwrap().remove("reasoningEffort");
    } else if input.api_format == "openai" && deepseek && !suppressed {
        let enabled = !disabled && input.reasoning_effort.as_deref() != Some("none");
        options["thinking"] = json!({"type":if enabled { "enabled" } else { "disabled" }});
        if enabled {
            options["reasoningEffort"] = json!(input.reasoning_effort.as_deref().unwrap_or("high"));
            input.temperature = None;
        } else {
            options.as_object_mut().unwrap().remove("reasoningEffort");
        }
    } else if suppressed && matches!(input.api_format.as_str(), "openai" | "openai-responses") {
        
        options.as_object_mut().unwrap().remove("reasoningEffort");
        input.top_p = None;
        input.temperature = None;
    } else if reasoning && matches!(input.api_format.as_str(), "openai" | "openai-responses") {
        let requested = if disabled {
            utility_effort
        } else {
            Some(input.reasoning_effort.clone().unwrap_or_else(|| {
                if deepseek {
                    "high".into()
                } else {
                    "medium".into()
                }
            }))
        };
        let effort = requested
            .and_then(|value| clamp_effort(&value, &input.supported_reasoning_efforts, disabled));
        if let Some(ref effort) = effort {
            options["reasoningEffort"] = json!(effort);
        } else {
            
            options.as_object_mut().unwrap().remove("reasoningEffort");
        }
        if effort.as_deref() != Some("none") {
            input.top_p = None;
            input.temperature = None;
        }
    }
    if input.api_format != "anthropic" {
        for tool in &mut input.tools {
            if let Some(schema) = tool.get_mut("inputSchema") {
                strip_property_names(schema);
            }
        }
        if let Some(format) = &mut input.response_format {
            if let Some(schema) = format.get_mut("schema") {
                strip_property_names(schema);
            }
        }
    }
    input
}






fn is_zhipu(input: &ProviderRequest) -> bool {
    let named = input.provider_id.as_deref().is_some_and(|id| {
        let id = id.to_lowercase();
        id.contains("zhipu") || id.contains("z-ai") || id.contains("bigmodel")
    });
    let host = input
        .base_url
        .as_deref()
        .map(|url| {
            let rest = url.split("://").nth(1).unwrap_or(url);
            rest.split(['/', '?', '#'])
                .next()
                .unwrap_or("")
                .to_lowercase()
        })
        .unwrap_or_default();
    let host = host
        .rsplit_once(':')
        .map_or(host.as_str(), |(name, _)| name);
    named
        || ["bigmodel.cn", "z.ai"]
            .iter()
            .any(|domain| host == *domain || host.ends_with(&format!(".{domain}")))
}









fn clamp_effort(requested: &str, supported: &[String], utility: bool) -> Option<String> {
    if supported.is_empty() {
        return if requested == "none" && !utility {
            None
        } else {
            Some(requested.to_owned())
        };
    }
    if supported.iter().any(|value| value == requested) {
        return Some(requested.to_owned());
    }
    fn rank(value: &str) -> usize {
        match value {
            "none" => 0,
            "low" => 1,
            "medium" => 2,
            "high" => 3,
            "xhigh" => 4,
            "max" => 5,
            _ => usize::MAX,
        }
    }
    let candidates = supported
        .iter()
        .filter(|value| rank(value.as_str()) != usize::MAX);
    let target = rank(requested);
    if target == usize::MAX {
        return candidates.min_by_key(|value| rank(value.as_str())).cloned();
    }
    candidates
        .min_by_key(|value| (rank(value.as_str()).abs_diff(target), rank(value.as_str())))
        .cloned()
}

fn strip_property_names(value: &mut Value) {
    match value {
        Value::Object(object) => {
            object.remove("propertyNames");
            for value in object.values_mut() {
                strip_property_names(value);
            }
        }
        Value::Array(items) => {
            for item in items {
                strip_property_names(item);
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_explicit_none_is_not_sent_to_a_model_that_does_not_support_it() {
        
        let input: ProviderRequest =
            serde_json::from_value(json!({"apiFormat":"openai","model":"gpt-6-astra",
            "purpose":"context-compaction","reasoningCapable":true,"reasoningEffort":"none",
            "supportedReasoningEfforts":["low","medium","high","xhigh","max"]}))
            .unwrap();
        assert_eq!(
            prepare(input).provider_options["openai"]["reasoningEffort"],
            "low"
        );
    }

    #[test]
    fn utility_work_disables_thinking_whenever_the_model_allows_it() {
        
        for purpose in ["commit-message", "session-title", "context-compaction"] {
            let allows_none: ProviderRequest =
                serde_json::from_value(json!({"apiFormat":"openai","model":"gpt-6-sol",
                "purpose":purpose,"reasoningCapable":true,
                "supportedReasoningEfforts":["none","low","medium","high"]}))
                .unwrap();
            assert_eq!(
                prepare(allows_none).provider_options["openai"]["reasoningEffort"],
                "none",
                "{purpose} must switch thinking off when it can"
            );
            let must_think: ProviderRequest =
                serde_json::from_value(json!({"apiFormat":"openai","model":"gpt-6-sol",
                "purpose":purpose,"reasoningCapable":true,
                "supportedReasoningEfforts":["low","medium","high"]}))
                .unwrap();
            assert_eq!(
                prepare(must_think).provider_options["openai"]["reasoningEffort"],
                "low",
                "{purpose} must start at low when the model must think"
            );
        }
    }

    #[test]
    fn a_utility_caller_that_names_an_effort_keeps_it() {
        let input: ProviderRequest =
            serde_json::from_value(json!({"apiFormat":"openai","model":"gpt-6-sol",
            "purpose":"input-optimization","reasoningCapable":true,"reasoningEffort":"medium",
            "supportedReasoningEfforts":["none","low","medium","high"]}))
            .unwrap();
        assert_eq!(
            prepare(input).provider_options["openai"]["reasoningEffort"],
            "medium"
        );
    }

    #[test]
    fn a_commit_message_never_pays_for_deep_reasoning() {
        
        let input: ProviderRequest =
            serde_json::from_value(json!({"apiFormat":"openai","model":"gpt-6-sol",
            "purpose":"commit-message","reasoningCapable":true,
            "supportedReasoningEfforts":["low","medium","high"]}))
            .unwrap();
        assert_eq!(
            prepare(input).provider_options["openai"]["reasoningEffort"],
            "low"
        );
    }

    #[test]
    fn a_commit_message_keeps_its_explicit_disable_request() {
        let input: ProviderRequest =
            serde_json::from_value(json!({"apiFormat":"openai","model":"gpt-6-sol",
            "purpose":"commit-message","reasoningCapable":true,"reasoningEffort":"none",
            "supportedReasoningEfforts":["none","low","medium","high"]}))
            .unwrap();
        assert_eq!(
            prepare(input).provider_options["openai"]["reasoningEffort"],
            "none"
        );
    }

    #[test]
    fn a_commit_message_disables_deepseek_thinking_even_without_an_effort() {
        let input: ProviderRequest =
            serde_json::from_value(json!({"apiFormat":"openai","model":"deepseek-chat",
            "providerId":"deepseek","purpose":"commit-message","reasoningCapable":true}))
            .unwrap();
        assert_eq!(
            prepare(input).provider_options["openai"]["thinking"]["type"],
            "disabled"
        );
    }

    #[test]
    fn utility_work_disables_zhipu_thinking_on_both_protocols() {
        
        
        
        for (format, base_url) in [
            ("anthropic", "https://open.bigmodel.cn/api/anthropic"),
            ("openai", "https://open.bigmodel.cn/api/paas/v4"),
            ("openai", "https://api.z.ai/api/paas/v4"),
        ] {
            let input: ProviderRequest = serde_json::from_value(json!({
                "apiFormat": format, "model": "glm-5.4", "providerId": "custom-api:1795488325137",
                "baseUrl": base_url, "purpose": "commit-message", "reasoningCapable": true,
                "reasoningEffort": "low"}))
            .unwrap();
            let result = prepare(input);
            assert_eq!(
                result.provider_options[format]["thinking"]["type"], "disabled",
                "{base_url}"
            );
            assert!(
                result.provider_options[format]
                    .get("reasoningEffort")
                    .is_none(),
                "{base_url}"
            );
        }
    }

    #[test]
    fn zhipu_keeps_thinking_on_agent_turns_and_leaves_relays_on_the_generic_controls() {
        let agent: ProviderRequest = serde_json::from_value(json!({
            "apiFormat":"anthropic","model":"glm-5.4","baseUrl":"https://open.bigmodel.cn/api/anthropic",
            "purpose":"agent","reasoningCapable":true}))
        .unwrap();
        assert!(
            prepare(agent).provider_options["anthropic"]
                .get("thinking")
                .is_none()
        );
        let relay: ProviderRequest = serde_json::from_value(json!({
            "apiFormat":"openai","model":"glm-5.4","providerId":"custom-api:relay",
            "baseUrl":"https://relay.example.com/v1","purpose":"commit-message","reasoningCapable":true,
            "reasoningEffort":"low"}))
        .unwrap();
        let result = prepare(relay);
        assert!(result.provider_options["openai"].get("thinking").is_none());
        assert_eq!(result.provider_options["openai"]["reasoningEffort"], "low");
    }

    #[test]
    fn an_unknown_alias_drops_none_instead_of_sending_it() {
        
        let input: ProviderRequest =
            serde_json::from_value(json!({"apiFormat":"openai","model":"gateway-astra",
            "purpose":"agent","reasoningCapable":true,"reasoningEffort":"none"}))
            .unwrap();
        assert!(
            prepare(input).provider_options["openai"]
                .get("reasoningEffort")
                .is_none()
        );
    }

    #[test]
    fn an_unsupported_effort_falls_back_to_the_closest_supported() {
        let input: ProviderRequest =
            serde_json::from_value(json!({"apiFormat":"openai","model":"closest-astra",
            "purpose":"agent","reasoningCapable":true,"reasoningEffort":"max",
            "supportedReasoningEfforts":["low","medium","high"]}))
            .unwrap();
        assert_eq!(
            prepare(input).provider_options["openai"]["reasoningEffort"],
            "high"
        );
    }

    #[test]
    fn resolves_reasoning_and_schema_compatibility_without_host_sdk() {
        let input: ProviderRequest = serde_json::from_value(
            json!({"apiFormat":"openai-responses","model":"custom", "reasoningCapable":true,
            "reasoningEffort":"high","temperature":0.4,"responseOptions":{"store":false},
            "tools":[{"inputSchema":{"type":"object","propertyNames":{"type":"string"}}}]}),
        )
        .unwrap();
        let result = prepare(input);
        assert_eq!(result.temperature, None);
        assert_eq!(result.provider_options["openai"]["reasoningEffort"], "high");
        assert_eq!(result.provider_options["openai"]["store"], false);
        assert!(
            result.tools[0]["inputSchema"]
                .get("propertyNames")
                .is_none()
        );
    }
    #[test]
    fn utility_calls_disable_deepseek_thinking() {
        let input: ProviderRequest = serde_json::from_value(json!({"apiFormat":"openai","model":"fixture", "providerId":"deepseek", "purpose":"session-title"})).unwrap();
        assert_eq!(
            prepare(input).provider_options["openai"]["thinking"]["type"],
            "disabled"
        );
    }
    #[test]
    fn title_effort_uses_model_capabilities_and_unknown_aliases_use_defaults() {
        for protocol in ["openai", "openai-responses"] {
            let input:ProviderRequest=serde_json::from_value(json!({"apiFormat":protocol,"model":"gpt-6-sol",
                "purpose":"session-title","reasoningCapable":true,"reasoningEffort":"none","temperature":0.3,
                "supportedReasoningEfforts":["low","medium","high","xhigh","max"]})).unwrap();
            let result = prepare(input);
            assert_eq!(result.provider_options["openai"]["reasoningEffort"], "low");
            assert_eq!(result.temperature, None);
            let input:ProviderRequest=serde_json::from_value(json!({"apiFormat":protocol,"model":"gateway-alias",
                "purpose":"session-title","reasoningCapable":true,"reasoningEffort":"none","temperature":0.3})).unwrap();
            let result = prepare(input);
            assert!(
                result.provider_options["openai"]
                    .get("reasoningEffort")
                    .is_none()
            );
            assert_eq!(result.temperature, None);
        }
        let input:ProviderRequest=serde_json::from_value(json!({"apiFormat":"openai-responses","model":"allows-none",
            "purpose":"input-optimization","reasoningCapable":true,"supportedReasoningEfforts":["none"]})).unwrap();
        assert_eq!(
            prepare(input).provider_options["openai"]["reasoningEffort"],
            "none"
        );
    }
}
