









use super::contract::ProviderRequest;
use rig_core::{ProviderResponseError, error::ProviderError};
use serde_json::Value;
use std::collections::HashSet;
use std::sync::{Mutex, OnceLock};




const MAX_LEARNED: usize = 128;

fn registry() -> &'static Mutex<HashSet<String>> {
    static LEARNED: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    LEARNED.get_or_init(|| Mutex::new(HashSet::new()))
}

fn key(provider_id: Option<&str>, model: &str) -> String {
    format!("{}\u{1f}{model}", provider_id.unwrap_or("-"))
}


pub(crate) fn suppressed(provider_id: Option<&str>, model: &str) -> bool {
    let key = key(provider_id, model);
    registry()
        .lock()
        .map(|learned| learned.contains(&key))
        .unwrap_or(false)
}

fn remember(provider_id: Option<&str>, model: &str) {
    let key = key(provider_id, model);
    if let Ok(mut learned) = registry().lock() {
        if learned.len() >= MAX_LEARNED {
            learned.clear();
        }
        learned.insert(key);
    }
}

fn body(response: &ProviderResponseError) -> Option<Value> {
    serde_json::from_str::<Value>(&response.body).ok()
}

fn status(response: &ProviderResponseError) -> Option<u16> {
    response.status.map(|status| status.as_u16())
}





pub(crate) fn is_effort_rejection(error: &(dyn std::error::Error + 'static)) -> bool {
    let Some(response) = error
        .downcast_ref::<ProviderError>()
        .and_then(ProviderError::provider_response)
    else {
        return false;
    };
    if !matches!(status(response), Some(400 | 422)) {
        return false;
    }
    let value = body(response);
    let param = value
        .as_ref()
        .and_then(|body| body.pointer("/error/param"))
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_lowercase();
    let code = value
        .as_ref()
        .and_then(|body| body.pointer("/error/code"))
        .and_then(Value::as_str)
        .unwrap_or_default();
    let message = value
        .as_ref()
        .and_then(|body| body.pointer("/error/message"))
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_lowercase();
    param.contains("reasoning")
        || message.contains("reasoning.effort")
        || message.contains("reasoning effort")
        || (code == "unsupported_value" && message.contains("reasoning"))
}







pub(crate) fn without_effort(
    input: &ProviderRequest,
    error: &(dyn std::error::Error + 'static),
) -> Option<ProviderRequest> {
    if !is_effort_rejection(error) {
        return None;
    }
    tracing::warn!(
        event = "provider.reasoning_effort_rejected",
        provider_id = input.provider_id.as_deref().unwrap_or("unknown"),
        model = %input.model,
        effort = input.reasoning_effort.as_deref().unwrap_or("-"),
        "Provider rejected the reasoning effort; retrying without it"
    );
    remember(input.provider_id.as_deref(), &input.model);
    let mut next = input.clone();
    next.reasoning_effort = None;
    if let Some(namespaces) = next.provider_options.as_object_mut() {
        for options in namespaces.values_mut() {
            if let Some(options) = options.as_object_mut() {
                options.remove("reasoningEffort");
                options.remove("thinking");
            }
        }
    }
    Some(next)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn request(model: &str) -> ProviderRequest {
        
        serde_json::from_value(json!({
            "apiFormat": "openai",
            "model": model,
            "providerId": "custom-api",
            "reasoningCapable": true,
            "reasoningEffort": "none",
            "providerOptions": {"openai": {"reasoningEffort": "none", "thinking": {"type": "enabled"}}}
        }))
        .unwrap()
    }

    fn rejection(error: Value) -> super::super::Error {
        ProviderError::from_http_response(http::StatusCode::BAD_REQUEST, error.to_string()).into()
    }

    fn unsupported_effort() -> super::super::Error {
        rejection(json!({
            "error": {
                "message": "Unsupported value: 'none' is not supported with the 'effort-learner' model. Supported values are: 'low', 'medium', 'high', 'xhigh', and 'max'.",
                "type": "invalid_request_error",
                "param": "reasoning.effort",
                "code": "unsupported_value"
            }
        }))
    }

    #[test]
    fn an_unsupported_effort_is_remembered_and_stripped_from_the_wire() {
        let input = request("effort-learner");
        let error = unsupported_effort();
        assert!(is_effort_rejection(error.as_ref()));
        let next = without_effort(&input, error.as_ref()).expect("rejection must be adapted");
        assert_eq!(next.reasoning_effort, None);
        assert!(next.provider_options["openai"].get("reasoningEffort").is_none());
        assert!(next.provider_options["openai"].get("thinking").is_none());
        assert!(suppressed(Some("custom-api"), "effort-learner"));
    }

    #[test]
    fn an_unrelated_bad_request_is_not_adapted() {
        let input = request("schema-learner");
        let error = rejection(json!({
            "error": {
                "message": "Invalid schema for function 'file_read'.",
                "type": "invalid_request_error",
                "param": "tools[0].function.parameters",
                "code": "invalid_schema"
            }
        }));
        assert!(!is_effort_rejection(error.as_ref()));
        assert!(without_effort(&input, error.as_ref()).is_none());
        assert!(!suppressed(Some("custom-api"), "schema-learner"));
    }

    #[test]
    fn a_server_fault_that_mentions_the_parameter_is_not_a_capability_verdict() {
        let input = request("outage-learner");
        let error: super::super::Error = ProviderError::from_http_response(
            http::StatusCode::BAD_GATEWAY,
            json!({"error": {"message": "reasoning.effort rejected upstream", "param": "reasoning.effort"}})
                .to_string(),
        )
        .into();
        assert!(!is_effort_rejection(error.as_ref()));
        assert!(without_effort(&input, error.as_ref()).is_none());
    }
}
