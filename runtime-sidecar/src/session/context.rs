









use crate::agent::runner::{CompletionReview, StepContextRequest};
use crate::runtime::execution::ExecutionLease;
use crate::session::contracts::{SessionContext, SessionInput};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};



pub(crate) fn initial_prompt(context: &SessionContext, input: &SessionInput) -> Vec<Value> {
    let mut prompt = context.prompt.clone();
    prompt.push(user_message(input));
    prompt
}







pub(crate) fn continued_prompt(history: &[Value], input: &SessionInput) -> Vec<Value> {
    let mut prompt = history.to_vec();
    append_user_turn(&mut prompt, input);
    prompt
}

pub(crate) fn append_user_turn(prompt: &mut Vec<Value>, input: &SessionInput) {
    if !prompt
        .last()
        .is_some_and(|message| is_same_user_turn(message, input))
    {
        prompt.push(user_message(input));
    }
}


pub(crate) fn runtime_reminder_message(content: &str) -> Value {
    json!({"role": "user", "content": [{"type": "text", "text": content}]})
}




pub(crate) fn retain_skill_history(prompt: &mut Vec<Value>, retained: &BTreeMap<String, String>) {
    let mut calls = HashMap::new();
    for message in prompt
        .iter()
        .filter(|message| message["role"] == "assistant")
    {
        let Some(parts) = message["content"].as_array() else {
            continue;
        };
        for part in parts {
            let tool_name = part["toolName"].as_str().or_else(|| part["name"].as_str());
            if matches!(tool_name, Some("skill.load" | "skill_load"))
                && let (Some(call), Some(skill)) = (
                    part["toolCallId"].as_str().or_else(|| part["id"].as_str()),
                    part["input"]["skillId"].as_str(),
                )
            {
                calls.insert(call.to_owned(), skill.to_owned());
            }
        }
    }
    if calls.is_empty() && retained.is_empty() {
        return;
    }
    let mut replayed = HashSet::new();
    for message in prompt
        .iter_mut()
        .rev()
        .filter(|message| message["role"] == "tool")
    {
        let Some(parts) = message["content"].as_array_mut() else {
            continue;
        };
        for part in parts.iter_mut().rev() {
            let Some(skill) = part["toolCallId"].as_str().and_then(|id| calls.get(id)) else {
                continue;
            };
            if part["isError"] == true {
                continue;
            }
            let output = &part["output"];
            let body = output["content"]
                .as_str()
                .or_else(|| output["value"]["content"].as_str());
            if retained
                .get(skill)
                .is_some_and(|approved| body == Some(approved))
                && replayed.insert(skill.as_str())
            {
                continue;
            }
            part["output"] = json!({"skillId": skill, "loaded": true});
        }
    }
    let missing: Vec<_> = retained
        .iter()
        .filter(|(id, _)| !replayed.contains(id.as_str()))
        .collect();
    if !missing.is_empty() {
        let bodies: Vec<_> = missing
            .into_iter()
            .map(|(id, body)| json!({"id": id, "content": body}))
            .collect();
        prompt.push(runtime_reminder_message(&format!(
            "Runtime restored previously loaded and currently approved skill instructions:\n{}",
            json!(bodies),
        )));
    }
}


fn is_same_user_turn(message: &Value, input: &SessionInput) -> bool {
    if message["role"] != "user" {
        return false;
    }
    let content = &message["content"];
    if !input.content_parts.is_empty() {
        let Some(stored) = content.as_array() else {
            return false;
        };
        return stored.len() == input.content_parts.len()
            && stored
                .iter()
                .zip(&input.content_parts)
                .all(|(a, b)| is_same_part(a, b));
    }
    match content {
        Value::String(text) => text == &input.message,
        
        Value::Array(parts) => {
            parts.iter().all(|part| part["type"] == "text")
                && parts
                    .iter()
                    .filter_map(|part| part["text"].as_str())
                    .collect::<String>()
                    == input.message
        }
        _ => false,
    }
}





fn is_same_part(a: &Value, b: &Value) -> bool {
    if a == b {
        return true;
    }
    if a["type"] != b["type"] {
        return a["type"] == "text"
            && a["assetId"].is_string()
            && a["assetId"] == b["assetId"];
    }
    match a["type"].as_str() {
        Some("text") => a["text"] == b["text"],
        Some("image" | "audio" | "file" | "document" | "video") => {
            a["assetId"].is_string() && a["assetId"] == b["assetId"]
        }
        _ => false,
    }
}



fn user_message(input: &SessionInput) -> Value {
    if input.content_parts.is_empty() {
        json!({"role": "user", "content": input.message})
    } else {
        json!({"role": "user", "content": input.content_parts})
    }
}







pub(crate) fn step_prompt(first: bool, initial: &[Value]) -> Option<Vec<Value>> {
    first.then(|| initial.to_vec())
}






pub(crate) fn build_step_context(
    loop_id: &str,
    context_id: &str,
    system_prompt: &str,
    tools: Vec<Value>,
    prompt: Option<Vec<Value>>,
    lease: Option<ExecutionLease>,
) -> StepContextRequest {
    StepContextRequest {
        loop_id: loop_id.to_owned(),
        context_id: context_id.to_owned(),
        system_prompt: system_prompt.to_owned(),
        tools,
        before_model_tools: Vec::new(),
        completion_check: false,
        completion: None,
        prompt,
        compacted: false,
        execution_context: lease,
    }
}



pub(crate) fn build_completion_context(
    loop_id: &str,
    context_id: &str,
    summary: &str,
    lease: Option<ExecutionLease>,
) -> StepContextRequest {
    StepContextRequest {
        completion: Some(CompletionReview {
            content: summary.to_owned(),
            retry: None,
        }),
        ..build_step_context(loop_id, context_id, "", Vec::new(), None, lease)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn context() -> SessionContext {
        SessionContext {
            system_prompt: "system".into(),
            prompt: vec![
                json!({"role": "user", "content": "earlier"}),
                json!({"role": "assistant", "content": "answer"}),
            ],
            ..SessionContext::default()
        }
    }

    #[test]
    fn replay_keeps_one_approved_skill_body_and_restores_a_trimmed_body() {
        let mut prompt = vec![
            json!({"role": "assistant", "content": [
                {"type": "tool-call", "toolName": "skill.load", "toolCallId": "old", "input": {"skillId": "same"}},
                {"type": "tool-call", "toolName": "skill_load", "toolCallId": "new", "input": {"skillId": "same"}},
                {"type": "tool_use", "name": "skill_load", "id": "restricted", "input": {"skillId": "revoked"}},
            ]}),
            json!({"role": "tool", "content": [
                {"type": "tool-result", "toolCallId": "old", "output": {"content": "APPROVED_SKILL_BODY"}},
                {"type": "tool-result", "toolCallId": "new", "output": {"content": "APPROVED_SKILL_BODY"}},
                {"type": "tool-result", "toolCallId": "restricted", "output": {"content": "REVOKED_SKILL_BODY"}},
            ]}),
        ];
        let retained = BTreeMap::from([
            ("same".into(), "APPROVED_SKILL_BODY".into()),
            ("trimmed".into(), "RESTORED_SKILL_BODY".into()),
        ]);
        retain_skill_history(&mut prompt, &retained);
        let content = json!(prompt).to_string();
        assert_eq!(content.matches("APPROVED_SKILL_BODY").count(), 1);
        assert!(!content.contains("REVOKED_SKILL_BODY"));
        assert_eq!(prompt[1]["content"][0]["toolCallId"], "old");
        assert_eq!(prompt[1]["content"][0]["output"]["loaded"], true);
        assert_eq!(prompt[2]["role"], "user");
        assert!(
            prompt[2]["content"][0]["text"]
                .as_str()
                .unwrap()
                .contains("RESTORED_SKILL_BODY")
        );
    }

    fn input() -> SessionInput {
        SessionInput {
            message: "hello".into(),
            content_parts: Vec::new(),
            message_source: None,
            model: None,
            reasoning_effort: None,
            references: Vec::new(),
        }
    }

    #[test]
    fn initial_prompt_appends_the_submit_input_last() {
        let prompt = initial_prompt(&context(), &input());
        assert_eq!(
            prompt,
            vec![
                json!({"role": "user", "content": "earlier"}),
                json!({"role": "assistant", "content": "answer"}),
                json!({"role": "user", "content": "hello"}),
            ]
        );
    }

    #[test]
    fn content_parts_become_the_user_content_array() {
        let mut input = input();
        input.content_parts = vec![
            json!({"type": "text", "text": "look"}),
            json!({"type": "image", "source": {"type": "base64", "data": "AA=="}}),
        ];
        let snapshot = SessionContext {
            system_prompt: String::new(),
            prompt: Vec::new(),
            ..SessionContext::default()
        };
        let prompt = initial_prompt(&snapshot, &input);
        assert_eq!(prompt.len(), 1);
        assert_eq!(prompt[0]["role"], "user");
        assert_eq!(prompt[0]["content"], json!(input.content_parts));
    }

    #[test]
    fn first_context_request_replaces_the_prompt_and_later_ones_do_not() {
        let initial = initial_prompt(&context(), &input());
        assert_eq!(step_prompt(true, &initial), Some(initial.clone()));
        assert_eq!(step_prompt(false, &initial), None);
    }

    #[test]
    fn continued_prompt_replays_history_and_appends_this_input() {
        let history = vec![
            json!({"role": "user", "content": "first"}),
            json!({"role": "assistant", "content": [{"type": "text", "text": "answer"}]}),
        ];
        assert_eq!(
            continued_prompt(&history, &input()),
            vec![
                json!({"role": "user", "content": "first"}),
                json!({"role": "assistant", "content": [{"type": "text", "text": "answer"}]}),
                json!({"role": "user", "content": "hello"}),
            ]
        );
    }

    #[test]
    fn a_stored_copy_of_the_submit_input_is_not_duplicated() {
        
        let history = vec![
            json!({"role": "user", "content": "first"}),
            json!({"role": "assistant", "content": [{"type": "text", "text": "answer"}]}),
            json!({"role": "user", "content": "hello"}),
        ];
        assert_eq!(
            continued_prompt(&history, &input()),
            history,
            "the last stored turn already is this input"
        );
        
        let canonical = vec![json!({
            "role": "user",
            "content": [{"type": "text", "text": "hello"}],
        })];
        assert_eq!(continued_prompt(&canonical, &input()), canonical);
    }

    #[test]
    fn an_empty_history_starts_from_the_submit_input() {
        assert_eq!(
            continued_prompt(&[], &input()),
            vec![json!({"role": "user", "content": "hello"})]
        );
    }

    #[test]
    fn a_media_input_is_only_a_duplicate_when_the_parts_match() {
        let mut input = input();
        input.content_parts = vec![
            json!({"type": "text", "text": "look"}),
            json!({"type": "image", "source": {"type": "base64", "data": "AA=="}}),
        ];
        let stored = vec![json!({"role": "user", "content": input.content_parts.clone()})];
        assert_eq!(continued_prompt(&stored, &input), stored);

        let text_only = vec![json!({"role": "user", "content": "look"})];
        assert_eq!(continued_prompt(&text_only, &input).len(), 2);
    }

    #[test]
    fn a_materialized_stored_image_is_the_same_turn_as_its_reference() {
        let asset = format!("asset_{}", "a".repeat(32));
        let mut input = input();
        input.content_parts = vec![
            json!({"type": "text", "text": "look"}),
            json!({"type": "image", "assetId": asset, "mediaType": "image/png", "inline": false}),
        ];
        
        
        let stored = vec![json!({"role": "user", "content": [
            {"type": "text", "text": "look"},
            {
                "type": "image",
                "assetId": asset,
                "mediaType": "image/png",
                "source": {"type": "base64", "data": "QUJD"},
            },
        ]})];
        assert_eq!(continued_prompt(&stored, &input), stored);

        let mut other = input.clone();
        other.content_parts[1]["assetId"] = json!(format!("asset_{}", "b".repeat(32)));
        assert_eq!(
            continued_prompt(&stored, &other).len(),
            2,
            "a different attachment is a new turn"
        );
    }

    #[test]
    fn step_context_carries_system_prompt_tools_and_prompt() {
        let prompt = vec![json!({"role": "user", "content": "hello"})];
        let tools =
            vec![json!({"name": "echo", "description": "", "inputSchema": {"type": "object"}})];
        let lease = ExecutionLease {
            session_id: "s_1".into(),
            run_id: "r_1".into(),
            epoch: "4".into(),
            host_id: "host:1".into(),
            closed: false,
        };
        let built = build_step_context(
            "aloop_1",
            "aloop_1:1",
            "system",
            tools.clone(),
            Some(prompt.clone()),
            Some(lease.clone()),
        );
        assert_eq!(built.loop_id, "aloop_1");
        assert_eq!(built.context_id, "aloop_1:1");
        assert_eq!(built.system_prompt, "system");
        assert_eq!(built.tools, tools);
        assert_eq!(built.prompt, Some(prompt));
        assert_eq!(built.execution_context, Some(lease));
        assert!(!built.completion_check);
        assert!(built.completion.is_none());
        assert!(built.before_model_tools.is_empty());
    }

    #[test]
    fn completion_context_answers_the_review_phase() {
        let built = build_completion_context("aloop_1", "aloop_1:completion:1", "done", None);
        assert_eq!(built.context_id, "aloop_1:completion:1");
        assert_eq!(built.system_prompt, "");
        assert!(built.tools.is_empty());
        assert!(built.prompt.is_none());
        assert!(built.execution_context.is_none());
        assert!(!built.completion_check);
        let review = built.completion.expect("completion");
        assert_eq!(review.content, "done");
        assert!(review.retry.is_none());
    }
}
