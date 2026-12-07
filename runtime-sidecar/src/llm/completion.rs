
use super::{
    Error,
    client::model,
    contract::ProviderRequest,
    errors::{
        Cut, InvalidToolArguments, ModelRefusal, complete_tool_arguments, repair_tool_arguments,
        tail_is_unfinished,
    },
    request::request,
    usage_slim::slim_raw_usage,
};
use futures_util::{StreamExt, stream::BoxStream};
use rig_core::{
    completion::FinishReason,
    message::{AssistantContent, AssistantMessage, Message, Reasoning},
    streaming::{Item, StreamEvent},
};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

/// What a turn the provider's classifier ended reports. The same wording the
/// retry loop shows after its last replay, so one verdict reads as one thing.
const CONTENT_FILTER: &str = "Provider response was stopped by a content filter";


pub(crate) fn provider_events(input: ProviderRequest) -> BoxStream<'static, Result<Value, Error>> {
    let span = tracing::error_span!("provider", provider_request_id = %uuid::Uuid::new_v4(),
        provider_id = input.provider_id.as_deref().unwrap_or("unknown"), model = %input.model,
        api_format = %input.api_format, operation = "completion");
    let input = super::policy::prepare(input);
    
    if let Some(limit) = input.max_request_bytes {
        let bytes = super::payload::wire_bytes(&input.prompt, &input.tools);
        if bytes > limit {
            tracing::warn!(event = "provider.payload_rejected", payload_bytes = bytes,
                limit, over_by = bytes.saturating_sub(limit), model = %input.model,
                "Refusing to send a request above the endpoint's byte limit");
            let error: Error = Box::new(super::errors::RequestTooLarge { bytes, limit });
            return Box::pin(futures_util::stream::once(async move { Err(error) }));
        }
        tracing::debug!(event = "provider.payload_measured", payload_bytes = bytes,
            limit, model = %input.model, "Provider request fits the byte limit");
    }
    let max_retries = input
        .max_retries
        .unwrap_or(crate::llm::retry::MAX_RETRIES)
        .min(crate::llm::retry::MAX_RETRIES);
    crate::logging::observe_stream(effort_adapted(input, max_retries), span)
}








fn effort_adapted(
    input: ProviderRequest,
    max_retries: usize,
) -> BoxStream<'static, Result<Value, Error>> {
    Box::pin(async_stream::try_stream! {
        let mut current = input;
        let mut repaired = false;
        let mut started = false;
        loop {
            let mut delivered = false;
            let mut failure: Option<Error> = None;
            let mut stream = crate::llm::retry::with_retry_after_content(
                {
                    let input = current.clone();
                    move || super::scheduling::schedule(input.clone(), provider_events_once)
                },
                max_retries,
                current.retry_after_content,
            );
            while let Some(event) = stream.next().await {
                match event {
                    Ok(value) => {
                        
                        if value["type"] == "stream-start" {
                            if started {
                                continue;
                            }
                            started = true;
                        } else if crate::llm::retry::delivers_content(&value) {
                            delivered = true;
                        }
                        yield value;
                    }
                    Err(error) => {
                        failure = Some(error);
                        break;
                    }
                }
            }
            
            drop(stream);
            let Some(error) = failure else { break };
            if !repaired && !delivered {
                if let Some(next) = super::effort::without_effort(&current, error.as_ref()) {
                    current = next;
                    repaired = true;
                    tracing::info!(
                        event = "provider.retrying_without_effort",
                        model = %current.model,
                        "Retrying the provider request without reasoning controls"
                    );
                    continue;
                }
            }
            Err(error)?;
        }
    })
}


fn now_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum TaggedTextKind {
    Text,
    Reasoning,
}

const OPEN_REASONING_TAGS: [&str; 2] = ["<thinking>", "<think>"];
const CLOSE_REASONING_TAGS: [&str; 2] = ["</thinking>", "</think>"];





struct TaggedReasoning {
    enabled: bool,
    in_reasoning: bool,
    buffer: String,
    transformed: bool,
}

impl TaggedReasoning {
    fn new(enabled: bool) -> Self {
        Self {
            enabled,
            in_reasoning: false,
            buffer: String::new(),
            transformed: false,
        }
    }

    fn push(&mut self, chunk: &str) -> Vec<(TaggedTextKind, String)> {
        if !self.enabled {
            return if chunk.is_empty() {
                Vec::new()
            } else {
                vec![(TaggedTextKind::Text, chunk.to_owned())]
            };
        }
        self.buffer.push_str(chunk);
        self.drain(false)
    }

    fn finish(&mut self) -> Vec<(TaggedTextKind, String)> {
        if !self.enabled {
            return Vec::new();
        }
        self.drain(true)
    }

    fn transformed(&self) -> bool {
        self.transformed
    }

    fn drain(&mut self, flush: bool) -> Vec<(TaggedTextKind, String)> {
        let mut output = Vec::new();
        loop {
            let (tags, kind) = if self.in_reasoning {
                (&CLOSE_REASONING_TAGS[..], TaggedTextKind::Reasoning)
            } else {
                (&OPEN_REASONING_TAGS[..], TaggedTextKind::Text)
            };
            if let Some((index, length)) = find_tag(&self.buffer, tags) {
                if index > 0 {
                    output.push((kind, self.buffer[..index].to_owned()));
                }
                self.buffer = self.buffer[index + length..].to_owned();
                self.in_reasoning = !self.in_reasoning;
                self.transformed = true;
                continue;
            }

            let keep = if flush { 0 } else { possible_tag_prefix(&self.buffer, tags) };
            let emit_length = self.buffer.len().saturating_sub(keep);
            if emit_length > 0 {
                output.push((kind, self.buffer[..emit_length].to_owned()));
                self.buffer = self.buffer[emit_length..].to_owned();
            }
            break;
        }
        output
    }
}

fn find_tag(text: &str, tags: &[&str]) -> Option<(usize, usize)> {
    let lower = text.to_ascii_lowercase();
    tags.iter()
        .filter_map(|tag| lower.find(tag).map(|index| (index, tag.len())))
        .min_by_key(|(index, _)| *index)
}


fn possible_tag_prefix(text: &str, tags: &[&str]) -> usize {
    let lower = text.to_ascii_lowercase();
    tags.iter()
        .flat_map(|tag| (1..tag.len()).filter_map(|length| {
            lower.ends_with(&tag[..length]).then_some(length)
        }))
        .max()
        .unwrap_or(0)
}

fn assistant_blocks_from_tagged_text(text: &str) -> (Vec<AssistantContent>, bool) {
    let mut parser = TaggedReasoning::new(true);
    let mut parts = parser.push(text);
    parts.extend(parser.finish());
    let transformed = parser.transformed();
    let blocks = parts
        .into_iter()
        .filter_map(|(kind, text)| {
            if text.is_empty() {
                return None;
            }
            Some(match kind {
                TaggedTextKind::Text => AssistantContent::text(text),
                TaggedTextKind::Reasoning => {
                    AssistantContent::Reasoning(Reasoning::new(text))
                }
            })
        })
        .collect();
    (blocks, transformed)
}

fn normalize_tagged_reasoning_choice(choice: Vec<AssistantContent>) -> Vec<AssistantContent> {
    choice
        .into_iter()
        .flat_map(|block| match block {
            AssistantContent::Text(text) => {
                let (blocks, transformed) = assistant_blocks_from_tagged_text(&text.text);
                if transformed {
                    blocks
                } else {
                    vec![AssistantContent::Text(text)]
                }
            }
            block => vec![block],
        })
        .collect()
}





fn missing_text_suffix<'a>(final_text: &'a str, emitted: &str) -> Option<&'a str> {
    if emitted.is_empty() {
        return (!final_text.is_empty()).then_some(final_text);
    }
    final_text
        .strip_prefix(emitted)
        .filter(|suffix| !suffix.is_empty())
}

fn provider_events_once(input: ProviderRequest) -> BoxStream<'static, Result<Value, Error>> {
    Box::pin(async_stream::try_stream! {
        let (input, tool_names) = crate::llm::tool_names::ToolNames::prepare(input)?;
        let request = request(&input)?;
        let (model, response_activity) = model(&input)?;
        let mut stream = model.stream(request)?;
        yield json!({"type":"stream-start","warnings":[]});
        
        let mut output_count = super::tokenizer::TokenStream::new();
        let mut first_text_at: Option<u64> = None;
        
        let mut first_reasoning_at: Option<u64> = None;
        let mut reasoning_count = super::tokenizer::TokenStream::new();
        let mut reasoning_sent = HashMap::<usize, String>::new();
        
        let mut emitted_text = String::new();
        let mut tagged_reasoning = TaggedReasoning::new(input.api_format == "openai-responses");
        let idle_timeout = super::deadline::configured_timeout();
        
        let first_event_timeout = super::deadline::configured_first_event_timeout();
        let mut awaiting_first_event = true;
        loop {
            let item = if awaiting_first_event {
                let next = tokio::select! {
                    item = super::deadline::next(stream.next(), first_event_timeout) => Some(item),
                    _ = response_activity.wait() => {
                        awaiting_first_event = false;
                        None
                    }
                };
                let Some(item) = next else { continue };
                item?
            } else {
                super::deadline::next(stream.next(), idle_timeout).await?
            };
            let Some(item) = item else { break };
            awaiting_first_event = false;
            match item? {
                Item::Event(StreamEvent::Text { part, text }) => {
                    for (kind, delta) in tagged_reasoning.push(&text) {
                        match kind {
                            TaggedTextKind::Text => {
                                emitted_text.push_str(&delta);
                                let timing = if first_text_at.is_none() && !delta.is_empty() {
                                    let now = now_millis();
                                    first_text_at = Some(now);
                                    json!({"rustFirstTokenAt":now})
                                } else { Value::Null };
                                let output_tokens = output_count.push(&delta);
                                yield json!({"type":"text-delta","id":format!("rust-text-{}",part.index()),"delta":delta,
                                    "outputTokens":output_tokens,"firstTokenTiming":timing});
                            }
                            TaggedTextKind::Reasoning => {
                                reasoning_sent.entry(part.index()).or_default().push_str(&delta);
                                let thinking_tokens = reasoning_count.push(&delta);
                                let timing = if first_reasoning_at.is_none() && !delta.is_empty() {
                                    let now = now_millis();
                                    first_reasoning_at = Some(now);
                                    json!({"rustFirstReasoningAt":now})
                                } else { Value::Null };
                                yield json!({"type":"reasoning-delta","id":format!("rust-reasoning-{}",part.index()),"delta":delta,
                                    "thinkingTokens":thinking_tokens,"firstTokenTiming":timing});
                            }
                        }
                    }
                }
                Item::Event(StreamEvent::Reasoning { part, text }) => {
                    reasoning_sent.entry(part.index()).or_default().push_str(&text);
                    let thinking_tokens = reasoning_count.push(&text);
                    let timing = if first_reasoning_at.is_none() && !text.is_empty() {
                        let now = now_millis();
                        first_reasoning_at = Some(now);
                        json!({"rustFirstReasoningAt":now})
                    } else { Value::Null };
                    yield json!({"type":"reasoning-delta","id":format!("rust-reasoning-{}",part.index()),"delta":text,
                        "thinkingTokens":thinking_tokens,"firstTokenTiming":timing});
                }
                Item::Event(StreamEvent::End { part, content: AssistantContent::Reasoning(reasoning) }) => {
                    
                    let sent = reasoning_sent.entry(part.index()).or_default();
                    if let Some(suffix) = reasoning.text.strip_prefix(sent.as_str()) {
                        if !suffix.is_empty() {
                            let thinking_tokens = reasoning_count.push(suffix);
                            let timing = if first_reasoning_at.is_none() {
                                let now = now_millis();
                                first_reasoning_at = Some(now);
                                json!({"rustFirstReasoningAt":now})
                            } else { Value::Null };
                            yield json!({"type":"reasoning-delta","id":format!("rust-reasoning-{}",part.index()),"delta":suffix,
                                "thinkingTokens":thinking_tokens,"firstTokenTiming":timing});
                        }
                    }
                    if let Some(native) = reasoning.native {
                        if let Some(signature) = native.item.get("signature") {
                            yield json!({"type":"reasoning-signature","id":format!("rust-reasoning-{}",part.index()),"delta":signature});
                        }
                        if input.api_format == "openai-responses" {
                            yield json!({"type":"raw","rawValue":{"type":"provider.opaque_reasoning","provider":"openai-responses","data":native.item}});
                        }
                    }
                }
                Item::Unknown(raw) => yield json!({"type":"raw","rawValue":raw.value()}),
                _ => {}
            }
        }
        for (kind, delta) in tagged_reasoning.finish() {
            match kind {
                TaggedTextKind::Text => {
                    emitted_text.push_str(&delta);
                    let timing = if first_text_at.is_none() && !delta.is_empty() {
                        let now = now_millis();
                        first_text_at = Some(now);
                        json!({"rustFirstTokenAt":now})
                    } else { Value::Null };
                    let output_tokens = output_count.push(&delta);
                    yield json!({"type":"text-delta","id":"rust-text-final","delta":delta,
                        "outputTokens":output_tokens,"firstTokenTiming":timing});
                }
                TaggedTextKind::Reasoning => {
                    reasoning_sent.entry(usize::MAX).or_default().push_str(&delta);
                    let thinking_tokens = reasoning_count.push(&delta);
                    let timing = if first_reasoning_at.is_none() && !delta.is_empty() {
                        let now = now_millis();
                        first_reasoning_at = Some(now);
                        json!({"rustFirstReasoningAt":now})
                    } else { Value::Null };
                    yield json!({"type":"reasoning-delta","id":"rust-reasoning-final","delta":delta,
                        "thinkingTokens":thinking_tokens,"firstTokenTiming":timing});
                }
            }
        }
        let mut response = stream.finish().await?;
        
        let truncated =
            truncation_reason(response.error.as_deref(), !response.choice.is_empty() || response.usage.output_tokens.is_some_and(|tokens| tokens > 0))
                .map(str::to_owned);
        if let Some(reason) = &truncated {
            tracing::warn!(event = "provider.incomplete", reason = %reason,
                "Provider ended the response early; keeping the truncated answer");
            response.error = None;
            response = response.with_finish_reason(FinishReason::Length);
        } else if let Some(error) = &response.error {
            Err(turn_failure(error.clone(), response.finish_reason()))?;
        }
        if input.api_format == "openai-responses" {
            response.choice = normalize_tagged_reasoning_choice(std::mem::take(&mut response.choice));
        }
        
        let final_text: String = response.choice.iter().filter_map(|part| match part {
            AssistantContent::Text(text) => Some(text.text.as_str()),
            _ => None,
        }).collect();
        if let Some(suffix) = missing_text_suffix(&final_text, &emitted_text) {
            tracing::warn!(event = "provider.text_completed", streamed = emitted_text.len(),
                final_length = final_text.len(), appended = suffix.len(),
                "Provider delivered message text only in its terminal item");
            let output_tokens = output_count.push(suffix);
            yield json!({"type":"text-delta","id":"rust-text-final","delta":suffix,
                "outputTokens":output_tokens,"firstTokenTiming":Value::Null});
            emitted_text.push_str(suffix);
        }
        if input.response_format.as_ref().is_some_and(|format| format["type"] == "json") {
            let text: String = response.choice.iter().filter_map(|part| match part {
                AssistantContent::Text(text) => Some(text.text.as_str()),
                _ => None,
            }).collect();
            let value: Value = serde_json::from_str(&text)?;
            yield json!({"type":"structured-output","value":value});
        }
        let usage = &response.usage;
        let raw_usage = slim_raw_usage(&response.raw["usage"]);
        yield json!({"type":"raw","rawValue":response.raw});
        yield json!({"type":"usage","usage":{"source":"native","protocol":input.api_format,"adapter":input.adapter,
            "inputTokens":usage.input_tokens,"outputTokens":usage.output_tokens,
            "cachedInputTokens":usage.cached_input_tokens,"cacheWriteTokens":usage.cache_creation_input_tokens,"reasoningTokens":usage.reasoning_tokens,
            "raw":raw_usage}});
        let finish_reason = response.finish_reason();
        // A classifier verdict ended the turn instead of answering it. Raised
        // here, inside the attempt, so the retry loop owns the replay: a finish
        // marker would read as a completed turn, and an assistant message
        // yielded first would make the replay unrepeatable.
        if finish_reason == Some(FinishReason::ContentFilter) {
            Err(ModelRefusal::new(CONTENT_FILTER))?;
        }
        let message = response.message().unwrap_or_else(|| Message::Assistant(AssistantMessage::new(vec![])));
        let content: Vec<Value> = response.choice.iter().map(display_block).collect();
        yield json!({"type":"assistant-message","message":{"role":"assistant","content":content,"rigMessage":message,
            "producer":super::messages::producer(&input)}});
        
        let finish_label = match &finish_reason {
            None => "none",
            Some(FinishReason::Stop) => "stop",
            Some(FinishReason::ToolCalls) => "tool-calls",
            Some(FinishReason::Length) => "length",
            Some(FinishReason::ContentFilter) => "content-filter",
            Some(FinishReason::Other(_)) => "other",
            Some(_) => "unknown",
        };
        let limited = truncated.is_some() || matches!(&finish_reason, Some(FinishReason::Length));
        let mut ids = HashSet::new();
        let mut calls = Vec::new();
        for call in response.tool_calls() {
            let id = call.id.to_string();
            if !ids.insert(id.clone()) { Err(format!("provider returned duplicate tool call ID '{id}'"))?; }
            let name = call.function.name.as_str();
            let runtime_name = tool_names.runtime_name(name);
            let arguments = if let Some(raw) = &call.function.invalid_arguments {
                match repair_tool_arguments(raw) {
                    Some(repaired) => Value::Object(repaired),
                    
                    None => match complete_tool_arguments(raw) {
                        Some(completed) => {
                            tracing::warn!(event = "provider.arguments_completed",
                                tool = %runtime_name, call = %id, arguments_length = raw.len(),
                                finish_reason = finish_label, output_tokens = ?usage.output_tokens,
                                "Provider cut tool arguments between values; closed the containers");
                            Value::Object(completed)
                        }
                        None => {
                            let cut = cut_evidence(raw, limited, finish_reason.is_none());
                            tracing::warn!(event = "provider.invalid_tool_arguments",
                                tool = %runtime_name, call = %id, arguments_length = raw.len(),
                                finish_reason = finish_label, output_tokens = ?usage.output_tokens,
                                output_cap = ?input.max_output_tokens,
                                cut = cut.map(Cut::label).unwrap_or("malformed"),
                                "Provider returned unparseable tool arguments");
                            Err(InvalidToolArguments::new(runtime_name, &id, raw, cut))?
                        }
                    },
                }
            } else {
                Value::Object(call.function.arguments.clone())
            };
            calls.push(json!({"type":"tool-call","toolCallId":id,"toolName":runtime_name,"input":arguments}));
        }
        for call in calls { yield call; }
        let (reason, raw) = match response.finish_reason() {
            Some(FinishReason::Stop) => ("stop", "stop".to_owned()),
            Some(FinishReason::ToolCalls) => ("tool-calls", "tool_use".to_owned()),
            Some(FinishReason::Length) => ("length", truncated.unwrap_or_else(|| "max_tokens".to_owned())),
            Some(FinishReason::ContentFilter) => ("content-filter", "content_filter".to_owned()),
            Some(FinishReason::Other(raw)) => ("other", raw),
            Some(_) => ("other", "unknown".to_owned()),
            None => Err("provider stream ended without a completion marker")?,
        };
        yield json!({"type":"finish","finishReason":reason,"rawFinishReason":raw});
    })
}





fn incomplete_reason(error: &str) -> Option<&str> {
    let reason = error
        .strip_prefix("Response incomplete")?
        .trim_start_matches(':')
        .trim();
    Some(reason)
}




fn truncation_reason<'a>(error: Option<&'a str>, has_answer: bool) -> Option<&'a str> {
    if !has_answer {
        return None;
    }
    error.and_then(incomplete_reason).filter(|reason| {
        matches!(
            *reason,
            "length" | "max_output_tokens" | "max_tokens" | "max_completion_tokens"
        )
    })
}






fn cut_evidence(arguments: &str, limited: bool, finish_missing: bool) -> Option<Cut> {
    if limited {
        Some(Cut::OutputLimit)
    } else if finish_missing {
        Some(Cut::NoFinishMarker)
    } else if tail_is_unfinished(arguments) {
        Some(Cut::UnfinishedTail)
    } else {
        None
    }
}





/// the retry loop replay the request: the classifier fires per attempt, and the
/// same request usually passes on a later one. Every other verdict stays the
/// provider's own text.
fn turn_failure(reason: String, finish: Option<FinishReason>) -> Error {
    if finish == Some(FinishReason::ContentFilter) {
        Box::new(ModelRefusal::new(reason))
    } else {
        reason.into()
    }
}

fn display_block(block: &AssistantContent) -> Value {
    match block {
        AssistantContent::Text(text) => json!({"type":"text","text":text.text}),
        AssistantContent::ToolCall(call) => {
            json!({"type":"tool_use","id":call.id.to_string(),"name":call.function.name.as_str(),"input":call.function.arguments})
        }
        AssistantContent::Reasoning(reasoning) => {
            json!({"type":"thinking","thinking":reasoning.text})
        }
        AssistantContent::Opaque(opaque) => json!({"type":"opaque_reasoning","data":opaque.item}),
        _ => serde_json::to_value(block).unwrap_or(Value::Null),
    }
}

#[cfg(test)]
mod tests {
    use super::{
        Cut, ModelRefusal, TaggedReasoning, TaggedTextKind, assistant_blocks_from_tagged_text,
        cut_evidence, incomplete_reason, missing_text_suffix, truncation_reason, turn_failure,
    };
    use rig_core::completion::FinishReason;

    #[test]
    fn a_refusal_verdict_is_typed_and_keeps_the_provider_text() {
        let refusal = turn_failure(
            "The model refused to complete the request".to_owned(),
            Some(FinishReason::ContentFilter),
        );
        assert!(refusal.is::<ModelRefusal>());
        assert_eq!(
            refusal.to_string(),
            "The model refused to complete the request"
        );

        
        let other = turn_failure("the reply ended early".to_owned(), Some(FinishReason::Stop));
        assert!(!other.is::<ModelRefusal>());
        assert_eq!(other.to_string(), "the reply ended early");
    }

    #[test]
    fn routes_tagged_reasoning_when_sse_chunks_split_the_tags() {
        let mut parser = TaggedReasoning::new(true);
        let mut parts = Vec::new();
        for chunk in ["<thin", "king>plan", "ning</think", "ing>answer"] {
            parts.extend(parser.push(chunk));
        }
        parts.extend(parser.finish());
        assert_eq!(
            parts.iter()
                .map(|(kind, text)| (*kind, text.as_str()))
                .collect::<Vec<_>>(),
            vec![
                (TaggedTextKind::Reasoning, "plan"),
                (TaggedTextKind::Reasoning, "ning"),
                (TaggedTextKind::Text, "answer"),
            ]
        );
        assert_eq!(
            parts.iter()
                .filter(|(kind, _)| *kind == TaggedTextKind::Reasoning)
                .map(|(_, text)| text.as_str())
                .collect::<String>(),
            "planning"
        );
    }

    #[test]
    fn treats_an_unclosed_thinking_block_as_reasoning_at_stream_end() {
        let mut parser = TaggedReasoning::new(true);
        let mut parts = parser.push("<thinking>private plan");
        parts.extend(parser.finish());
        assert_eq!(
            parts.iter()
                .map(|(kind, text)| (*kind, text.as_str()))
                .collect::<Vec<_>>(),
            vec![(TaggedTextKind::Reasoning, "private plan")]
        );
    }

    #[test]
    fn leaves_ordinary_text_unchanged_and_removes_tags_from_final_blocks() {
        let (plain, changed) = assistant_blocks_from_tagged_text("a < b");
        assert!(!changed);
        assert_eq!(plain.len(), 1);

        let (blocks, changed) = assistant_blocks_from_tagged_text(
            "<THINKING>inspect tools</THINKING>final answer",
        );
        assert!(changed);
        assert!(matches!(blocks[0], rig_core::message::AssistantContent::Reasoning(_)));
        assert!(matches!(blocks[1], rig_core::message::AssistantContent::Text(_)));
    }

    #[test]
    fn keeps_a_cut_short_answer_instead_of_failing_the_turn() {
        assert_eq!(
            truncation_reason(Some("Response incomplete: length"), true),
            Some("length")
        );
        assert_eq!(
            truncation_reason(Some("Response incomplete: max_output_tokens"), true),
            Some("max_output_tokens")
        );
        assert_eq!(
            truncation_reason(Some("Response incomplete: max_tool_calls"), true),
            None
        );
        assert_eq!(
            truncation_reason(Some("Response incomplete without a provider reason"), true),
            None
        );
    }

    #[test]
    fn keeps_reported_failures_fatal() {
        assert_eq!(
            truncation_reason(
                Some("Response failed: server_error: upstream refused"),
                true
            ),
            None
        );
        assert_eq!(
            truncation_reason(Some("Response cancelled: client closed the request"), true),
            None
        );
        assert_eq!(
            truncation_reason(Some("Response ended while in_progress"), true),
            None
        );
        assert_eq!(
            truncation_reason(Some("error decoding response body"), true),
            None
        );
        assert_eq!(truncation_reason(None, true), None);
    }

    #[test]
    fn keeps_a_turn_without_an_answer_fatal() {
        assert_eq!(
            truncation_reason(Some("Response incomplete: length"), false),
            None
        );
        assert_eq!(
            incomplete_reason("Response incomplete: length"),
            Some("length")
        );
    }

    #[test]
    fn a_cut_argument_payload_is_truncation_and_nothing_else_is() {
        assert_eq!(
            cut_evidence("{\"edits\":[{\"find\":\"a\"", false, false),
            Some(Cut::UnfinishedTail)
        );
        assert_eq!(cut_evidence("{\"bad\":", false, false), None);
        assert_eq!(
            cut_evidence("{\"bad\":", true, false),
            Some(Cut::OutputLimit)
        );
        assert_eq!(
            cut_evidence("{\"bad\":", false, true),
            Some(Cut::NoFinishMarker)
        );
        assert_eq!(cut_evidence("{\"a\":1}", false, false), None);
    }

    #[test]
    fn completes_text_a_gateway_delivered_only_in_its_terminal_item() {
        
        assert_eq!(missing_text_suffix("abcdef", "abc"), Some("def"));
        assert_eq!(missing_text_suffix("abcdef", ""), Some("abcdef"));
        
        assert_eq!(missing_text_suffix("abcdef", "abcdef"), None);
        assert_eq!(missing_text_suffix("abcdef", "xyz"), None);
        assert_eq!(missing_text_suffix("", ""), None);
    }
}
