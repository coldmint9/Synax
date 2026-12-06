

use super::{
    Error,
    completion::provider_events,
    contract::ProviderRequest,
    errors::{Cut, InvalidToolArguments},
};
use futures_util::{StreamExt, stream::BoxStream};
use rig_core::message::{AssistantContent, Message};
use serde_json::{Value, json};

const MAX_CONTINUATIONS: usize = 8;
const CONTINUE: &str = "Your previous response reached its output token limit. Continue exactly where it stopped. Do not repeat the text already delivered, add a new preamble, or describe this continuation. Finish the requested work.";
const RETRY_TOOLS: &str = "Your previous response reached its output token limit while producing tool calls. None of those calls were executed. Reissue the intended calls with complete valid JSON; split large writes into smaller calls. Do not repeat text already delivered.";



const REISSUE_CUT: &str = "Your previous reply ended before its tool arguments were complete JSON, so none of those calls were executed. Reissue the same calls with complete valid JSON. If a value is long, split it across several smaller calls. Do not repeat text already delivered.";



const MAX_TOOL_ARGUMENT_CONTINUATIONS: usize = 3;
const TOOL_ARGUMENTS_INCOMPLETE: &str = "TOOL_ARGUMENTS_INCOMPLETE: the provider kept returning cut tool arguments and none of the partial calls were executed. Retry the step, or ask for the work to be split into smaller calls";



const RESUME: &str = "Your previous reply was interrupted before it finished. Continue exactly where it stopped. Do not repeat the text already delivered, add a new preamble, or describe this interruption. Finish the requested work.";
const INTERRUPTED_LIMIT: &str = "OUTPUT_CONTINUATION_LIMIT: the reply was interrupted repeatedly and could not be completed; partial text was retained";



pub(crate) fn continuing_provider_events(
    input: ProviderRequest,
    input_budget: Option<usize>,
    count_input: fn(&ProviderRequest) -> Result<usize, Error>,
) -> BoxStream<'static, Result<Value, Error>> {
    continuing(input, input_budget, count_input, provider_events)
}




fn continuing<F>(
    mut input: ProviderRequest,
    input_budget: Option<usize>,
    count_input: fn(&ProviderRequest) -> Result<usize, Error>,
    mut attempt_stream: F,
) -> BoxStream<'static, Result<Value, Error>>
where
    F: FnMut(ProviderRequest) -> BoxStream<'static, Result<Value, Error>> + Send + 'static,
{
    Box::pin(async_stream::try_stream! {
        let mut chain = Vec::new();
        let mut text = String::new();
        let mut output_tokens = 0u64;
        let mut thinking_tokens = 0u64;
        let mut usage = Value::Null;
        let mut provider_requests = Vec::new();
        let mut raw_usage_complete = true;
        let mut no_progress = 0;
        let mut rejected_calls = 0usize;
        for attempt in 0..=MAX_CONTINUATIONS {
            if attempt > 0 {
                if let Some(budget) = input_budget {
                    if count_input(&input)? > budget {
                        Err("OUTPUT_CONTINUATION_CONTEXT_LIMIT: not enough context to continue the partial answer")?;
                    }
                }
            }
            let mut stream = attempt_stream(input.clone());
            let previous_usage = usage.clone();
            let previous_raw_complete = raw_usage_complete;
            provider_requests.push(Value::Null);
            if attempt > 0 {
                yield json!({"type":"usage", "usage": reported_usage(&usage, &provider_requests)});
            }
            let mut assistant = None;
            let mut calls = Vec::new();
            let mut finish = None;
            let mut truncated_call = false;
            
            let mut output_limit = false;
            let mut cut = false;
            let mut prefix = Prefix::new(&text);
            let before = text.len();
            let base_output = output_tokens;
            let base_thinking = thinking_tokens;
            while let Some(event) = stream.next().await {
                let mut event = match event {
                    Ok(event) => event,
                    Err(error) if error.downcast_ref::<InvalidToolArguments>().is_some_and(|error| error.is_truncated()) => {
                        output_limit = error
                            .downcast_ref::<InvalidToolArguments>()
                            .and_then(InvalidToolArguments::cut)
                            == Some(Cut::OutputLimit);
                        truncated_call = true;
                        break;
                    }
                    
                    Err(error) if is_interrupted(error.as_ref()) => {
                        cut = true;
                        break;
                    }
                    Err(error) => Err(error)?,
                };
                match event["type"].as_str() {
                    Some("text-delta") => {
                        output_tokens = base_output + event["outputTokens"].as_u64().unwrap_or(0);
                        event["outputTokens"] = json!(output_tokens);
                        if attempt > 0 { event.as_object_mut().unwrap().remove("firstTokenTiming"); }
                        let delta = prefix.push(event["delta"].as_str().unwrap_or_default(), false);
                        if !delta.is_empty() {
                            text.push_str(&delta);
                            event["delta"] = json!(delta);
                            yield event;
                        }
                    }
                    Some("reasoning-delta") => {
                        thinking_tokens = base_thinking + event["thinkingTokens"].as_u64().unwrap_or(0);
                        event["thinkingTokens"] = json!(thinking_tokens);
                        yield event;
                    }
                    Some("usage") => {
                        raw_usage_complete = previous_raw_complete && event["usage"]["raw"].is_object();
                        provider_requests[attempt] = event["usage"].clone();
                        
                        usage = previous_usage.clone();
                        add_usage(&mut usage, &event["usage"]);
                        if !raw_usage_complete {
                            if let Some(usage) = usage.as_object_mut() { usage.remove("raw"); }
                        }
                        event["usage"] = reported_usage(&usage, &provider_requests);
                        yield event;
                    }
                    Some("assistant-message") => assistant = event.get("message").cloned(),
                    Some("tool-call") => calls.push(event),
                    Some("finish") => finish = Some(event),
                    Some("stream-start") if attempt > 0 => {},
                    _ => yield event,
                }
            }
            let suffix = prefix.push("", true);
            if !suffix.is_empty() {
                text.push_str(&suffix);
                yield json!({"type":"text-delta","id":"rust-continuation-tail","delta":suffix,"outputTokens":output_tokens});
            }
            let length_stop = finish
                .as_ref()
                .is_some_and(|event| event["finishReason"] == "length");
            let limited = truncated_call || cut || length_stop;
            let mut assistant = match assistant {
                Some(assistant) => assistant,
                
                None if cut || truncated_call => partial_assistant(&text),
                None => Err("provider continuation is missing assistant content")?,
            };
            if limited {
                if truncated_call {
                    rejected_calls += 1;
                    if rejected_calls > MAX_TOOL_ARGUMENT_CONTINUATIONS {
                        Err(TOOL_ARGUMENTS_INCOMPLETE)?;
                    }
                } else {
                    no_progress = if text.len() == before { no_progress + 1 } else { 0 };
                }
                if attempt == MAX_CONTINUATIONS || (!truncated_call && no_progress >= 2) {
                    Err(if cut {
                        INTERRUPTED_LIMIT
                    } else {
                        "OUTPUT_CONTINUATION_LIMIT: repeated output truncation could not complete the answer; partial text was retained"
                    })?;
                }
                let had_calls = truncated_call || !calls.is_empty();
                if let Some(partial) = without_tools(assistant)? {
                    input.prompt.push(partial.clone());
                    chain.push(partial);
                }
                
                let instruction_text = if had_calls {
                    if output_limit || length_stop { RETRY_TOOLS } else { REISSUE_CUT }
                } else if cut {
                    RESUME
                } else {
                    CONTINUE
                };
                let instruction = json!({"role":"user","content":[{"type":"text","text":instruction_text}]});
                input.prompt.push(instruction.clone());
                chain.push(instruction);
                tracing::info!(event = "provider.output_continuation", attempt = attempt + 1,
                    max_continuations = MAX_CONTINUATIONS, tool_batch_discarded = had_calls,
                    interrupted = cut,
                    "Continuing an incomplete response in the same agent step");
                continue;
            }
            let finish = finish.ok_or("provider continuation ended without a finish marker")?;
            if finish["finishReason"] == "content-filter" {
                Err("Provider response was stopped by a content filter")?;
            }
            if !chain.is_empty() {
                chain.push(assistant.clone());
                let mut parts = assistant["content"].as_array().cloned().unwrap_or_default();
                parts.retain(|part| part["type"] != "text");
                if !text.is_empty() { parts.insert(0, json!({"type":"text","text":text})); }
                
                assistant = json!({"role":"assistant","content":parts,"continuationMessages":chain});
            }
            yield json!({"type":"assistant-message","message":assistant});
            for call in calls { yield call; }
            yield finish;
            break;
        }
    })
}

fn reported_usage(usage: &Value, provider_requests: &[Value]) -> Value {
    let mut reported = usage.clone();
    reported["providerRequestCount"] = json!(provider_requests.len());
    if provider_requests.len() > 1 {
        reported["providerRequests"] = json!(provider_requests);
    }
    reported
}





fn is_interrupted(error: &(dyn std::error::Error + 'static)) -> bool {
    if let Some(error) = error.downcast_ref::<rig_core::error::ProviderError>() {
        return matches!(error, rig_core::error::ProviderError::Truncated);
    }
    error.source().is_some_and(is_interrupted)
}




fn partial_assistant(text: &str) -> Value {
    let content = if text.is_empty() {
        Vec::new()
    } else {
        vec![json!({"type":"text","text":text})]
    };
    json!({"role":"assistant","content":content})
}

fn without_tools(mut message: Value) -> Result<Option<Value>, Error> {
    if let Some(parts) = message["content"].as_array_mut() {
        parts.retain(|part| !matches!(part["type"].as_str(), Some("tool_use" | "tool-call")));
    }
    if let Some(rig) = message.get_mut("rigMessage") {
        let mut parsed: Message = serde_json::from_value(rig.clone())?;
        if let Message::Assistant(assistant) = &mut parsed {
            assistant
                .content
                .retain(|part| !matches!(part, AssistantContent::ToolCall(_)));
        }
        *rig = serde_json::to_value(parsed)?;
    }
    Ok(message["content"]
        .as_array()
        .is_some_and(|parts| !parts.is_empty())
        .then_some(message))
}


fn add_usage(total: &mut Value, next: &Value) {
    merge_usage(total, next);
    if let Some(raw) = total.get_mut("raw") {
        *raw = super::usage_slim::slim_raw_usage(raw);
    }
}

fn merge_usage(total: &mut Value, next: &Value) {
    match (&mut *total, next) {
        (Value::Object(total), Value::Object(next)) => {
            for (key, value) in next {
                merge_usage(total.entry(key.clone()).or_insert(Value::Null), value);
            }
        }
        
        
        (_, Value::Null) => {}
        (total, Value::Number(next)) if next.as_u64().is_some() => {
            *total = json!(
                total
                    .as_u64()
                    .unwrap_or(0)
                    .saturating_add(next.as_u64().unwrap())
            );
        }
        (total, next) if total.is_null() => *total = next.clone(),
        _ => {}
    }
}



struct Prefix {
    tail: String,
    pending: String,
    decided: bool,
}
impl Prefix {
    fn new(previous: &str) -> Self {
        let tail = previous
            .chars()
            .rev()
            .take(512)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<String>();
        Self {
            decided: tail.chars().count() < 24,
            tail,
            pending: String::new(),
        }
    }
    fn push(&mut self, delta: &str, flush: bool) -> String {
        if self.decided {
            return delta.to_owned();
        }
        self.pending.push_str(delta);
        let candidates = self
            .tail
            .char_indices()
            .map(|(index, _)| &self.tail[index..])
            .filter(|suffix| suffix.chars().count() >= 24)
            .collect::<Vec<_>>();
        if !flush
            && candidates
                .iter()
                .any(|suffix| suffix.starts_with(&self.pending))
        {
            return String::new();
        }
        let overlap = candidates
            .iter()
            .filter(|suffix| self.pending.starts_with(**suffix))
            .map(|suffix| suffix.len())
            .max()
            .unwrap_or(0);
        self.decided = true;
        self.pending.drain(..overlap);
        std::mem::take(&mut self.pending)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::stream;
    use std::sync::{Arc, Mutex};

    type Attempts =
        Box<dyn FnMut(ProviderRequest) -> BoxStream<'static, Result<Value, Error>> + Send>;

    #[derive(Clone)]
    enum Step {
        Event(Value),
        
        Cut,
        
        Fail,
        
        TruncatedCall,
        
        OutputLimitCall,
    }

    fn request() -> ProviderRequest {
        serde_json::from_value(json!({
            "apiFormat":"openai",
            "model":"test-model",
            "prompt":[{"role":"user","content":"hello"}]
        }))
        .expect("test request")
    }

    
    fn scripted(steps: Vec<Vec<Step>>) -> (Attempts, Arc<Mutex<Vec<ProviderRequest>>>) {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let record = seen.clone();
        let mut attempt = 0usize;
        let source = move |input: ProviderRequest| {
            record.lock().unwrap().push(input);
            let steps = steps.get(attempt).cloned().unwrap_or_default();
            attempt += 1;
            stream::iter(steps.into_iter().map(|step| match step {
                Step::Event(event) => Ok(event),
                Step::Cut => Err(Box::new(rig_core::error::ProviderError::Truncated) as Error),
                Step::Fail => {
                    Err(Box::new(std::io::Error::other("upstream rejected the request")) as Error)
                }
                Step::TruncatedCall => Err(Box::new(InvalidToolArguments::new(
                    "write",
                    "call-0",
                    "{\"path\":\"a\",\"content\":\"x",
                    Some(Cut::UnfinishedTail),
                )) as Error),
                Step::OutputLimitCall => Err(Box::new(InvalidToolArguments::new(
                    "write",
                    "call-0",
                    "{\"path\":\"a\",\"content\":\"x",
                    Some(Cut::OutputLimit),
                )) as Error),
            }))
            .boxed()
        };
        (Box::new(source), seen)
    }

    async fn collect(mut stream: BoxStream<'static, Result<Value, Error>>) -> Vec<Value> {
        let mut events = Vec::new();
        while let Some(event) = stream.next().await {
            events.push(event.expect("the continued reply must not fail"));
        }
        events
    }

    async fn first_failure(mut stream: BoxStream<'static, Result<Value, Error>>) -> Error {
        while let Some(event) = stream.next().await {
            if let Err(error) = event {
                return error;
            }
        }
        panic!("the step was expected to fail");
    }

    fn text_deltas(events: &[Value]) -> String {
        events
            .iter()
            .filter(|event| event["type"] == "text-delta")
            .filter_map(|event| event["delta"].as_str())
            .collect()
    }

    fn final_assistant(events: &[Value]) -> Value {
        events
            .iter()
            .find(|event| event["type"] == "assistant-message")
            .expect("one merged assistant message")
            .clone()
    }

    #[tokio::test]
    async fn a_reply_the_provider_cut_is_continued_instead_of_failing_the_step() {
        let (source, seen) = scripted(vec![
            vec![
                Step::Event(json!({"type":"stream-start","warnings":[]})),
                Step::Event(
                    json!({"type":"text-delta","id":"a","delta":"Hello wor","outputTokens":2}),
                ),
                Step::Cut,
            ],
            vec![
                Step::Event(json!({"type":"stream-start","warnings":[]})),
                Step::Event(json!({"type":"text-delta","id":"b","delta":"ld.","outputTokens":1})),
                Step::Event(json!({"type":"assistant-message","message":{
                    "role":"assistant","content":[{"type":"text","text":"Hello world."}]}})),
                Step::Event(json!({"type":"finish","finishReason":"stop"})),
            ],
        ]);
        let events = collect(continuing(request(), None, |_| Ok(0), source)).await;

        assert_eq!(text_deltas(&events), "Hello world.");
        let assistant = final_assistant(&events);
        assert_eq!(assistant["message"]["content"][0]["text"], "Hello world.");
        assert_eq!(
            events
                .iter()
                .filter(|event| event["type"] == "finish")
                .count(),
            1,
            "the continued reply ends exactly once"
        );
        assert_eq!(
            assistant["message"]["continuationMessages"]
                .as_array()
                .map(Vec::len),
            Some(3),
            "the cut turn, the instruction and the final turn are replayed"
        );

        let prompts = seen.lock().unwrap().clone();
        assert_eq!(prompts.len(), 2);
        let retried = &prompts[1].prompt;
        assert_eq!(
            retried[retried.len() - 2]["content"][0]["text"],
            "Hello wor"
        );
        assert_eq!(retried[retried.len() - 1]["content"][0]["text"], RESUME);
    }

    #[tokio::test]
    async fn a_cut_tool_batch_is_discarded_instead_of_half_executed() {
        let (source, seen) = scripted(vec![
            vec![
                Step::Event(json!({"type":"stream-start","warnings":[]})),
                Step::Event(
                    json!({"type":"text-delta","id":"a","delta":"Let me write that file.","outputTokens":4}),
                ),
                Step::Event(
                    json!({"type":"tool-call","id":"call-1","name":"write","arguments":{"path":"a"}}),
                ),
                Step::Cut,
            ],
            vec![
                Step::Event(json!({"type":"stream-start","warnings":[]})),
                Step::Event(
                    json!({"type":"tool-call","id":"call-2","name":"write","arguments":{"path":"a","content":"x"}}),
                ),
                Step::Event(json!({"type":"assistant-message","message":{
                    "role":"assistant","content":[{"type":"text","text":"Let me write that file."}]}})),
                Step::Event(json!({"type":"finish","finishReason":"tool-calls"})),
            ],
        ]);
        let events = collect(continuing(request(), None, |_| Ok(0), source)).await;

        let calls = events
            .iter()
            .filter(|event| event["type"] == "tool-call")
            .collect::<Vec<_>>();
        assert_eq!(calls.len(), 1, "the cut batch must not reach the runner");
        assert_eq!(calls[0]["id"], "call-2");

        let prompts = seen.lock().unwrap().clone();
        let retried = &prompts[1].prompt;
        assert_eq!(
            retried[retried.len() - 1]["content"][0]["text"],
            REISSUE_CUT,
            "an interrupted tool batch is reissued, never completed by guesswork"
        );
        let partial = &retried[retried.len() - 2];
        assert_eq!(partial["role"], "assistant");
        assert_eq!(
            partial["content"],
            json!([{"type":"text","text":"Let me write that file."}])
        );
    }

    #[tokio::test]
    async fn repeated_interruptions_end_with_a_limit_error_instead_of_looping() {
        let (source, _seen) = scripted(vec![
            vec![
                Step::Event(json!({"type":"stream-start","warnings":[]})),
                Step::Cut,
            ],
            vec![
                Step::Event(json!({"type":"stream-start","warnings":[]})),
                Step::Cut,
            ],
        ]);
        let failure = first_failure(continuing(request(), None, |_| Ok(0), source)).await;
        let message = failure.to_string();
        assert!(message.contains("OUTPUT_CONTINUATION_LIMIT"), "{message}");
        assert!(message.contains("interrupted repeatedly"), "{message}");
    }

    #[tokio::test]
    async fn an_unrelated_failure_still_ends_the_step_without_a_continuation() {
        let (source, seen) = scripted(vec![vec![
            Step::Event(json!({"type":"stream-start","warnings":[]})),
            Step::Event(json!({"type":"text-delta","id":"a","delta":"partial","outputTokens":1})),
            Step::Fail,
        ]]);
        let failure = first_failure(continuing(request(), None, |_| Ok(0), source)).await;
        assert!(
            failure
                .to_string()
                .contains("upstream rejected the request"),
            "{failure}"
        );
        assert_eq!(
            seen.lock().unwrap().len(),
            1,
            "no attempt is made to continue"
        );
    }

    #[test]
    fn drops_only_a_substantial_repeated_suffix_across_unicode_chunks() {
        let previous = "The first part has already been delivered to the user. 中文输出结束。";
        let mut prefix = Prefix::new(previous);
        assert_eq!(prefix.push("already been delivered", false), "");
        assert_eq!(
            prefix.push(" to the user. 中文输出结束。 Next part.", false),
            " Next part."
        );
        assert_eq!(prefix.push(" More.", false), " More.");
        assert_eq!(
            Prefix::new("the").push("the next part", true),
            "the next part"
        );
    }
    #[test]
    fn sums_raw_and_normalized_usage_without_adding_reasoning_twice() {
        let mut total = json!({"inputTokens":10,"outputTokens":8,"reasoningTokens":6,"raw":{"input_tokens":10,"output_tokens":8,"output_tokens_details":{"reasoning_tokens":6}}});
        add_usage(
            &mut total,
            &json!({"inputTokens":20,"outputTokens":5,"reasoningTokens":2,"raw":{"input_tokens":20,"output_tokens":5,"output_tokens_details":{"reasoning_tokens":2}}}),
        );
        assert_eq!(total["outputTokens"], 13);
        assert_eq!(total["raw"]["input_tokens"], 30);
        assert_eq!(total["raw"]["output_tokens_details"]["reasoning_tokens"], 8);
    }
    #[test]
    fn sums_each_attempt_counter_and_keeps_the_raw_union_whitelisted() {
        let mut total = json!({"inputTokens":100,"outputTokens":40,"cachedInputTokens":20,
            "raw":{"input_tokens":100,"output_tokens":40,"cached_input_tokens":20,
                "output_tokens_details":{"reasoning_tokens":5}}});
        add_usage(
            &mut total,
            &json!({"inputTokens":7,"outputTokens":3,
                "raw":{"input_tokens":7,"output_tokens":3,"cached_input_tokens":5,
                    "cache_read_input_tokens":11,"output_tokens_details":{"reasoning_tokens":2},
                    "attribution":{"items":[{"id":1}]}}}),
        );
        assert_eq!(total["inputTokens"], 107);
        assert_eq!(total["outputTokens"], 43);
        assert_eq!(total["cachedInputTokens"], 20);
        assert_eq!(
            total["raw"],
            json!({"input_tokens":107,"output_tokens":43,
                "cached_input_tokens":25,"cache_read_input_tokens":11,
                "output_tokens_details":{"reasoning_tokens":7}})
        );
    }
    #[test]
    fn an_unknown_attempt_counter_preserves_the_measured_subtotal() {
        let mut total = json!({"raw":{"cache_read_input_tokens":20}});
        add_usage(&mut total, &json!({"raw":{"cache_read_input_tokens":null}}));
        assert_eq!(total["raw"], json!({"cache_read_input_tokens":20}));
    }

    #[tokio::test]
    async fn preserves_each_attempts_usage_and_uses_its_latest_snapshot() {
        let first = json!({"inputTokens":100,"outputTokens":10,"cachedInputTokens":80});
        let second = json!({"inputTokens":null,"outputTokens":20});
        let (source, _) = scripted(vec![
            vec![
                Step::Event(json!({"type":"text-delta","id":"s","delta":"first", "outputTokens":10})),
                Step::Event(json!({"type":"usage","usage":first})),
                Step::Cut,
            ],
            vec![
                Step::Event(json!({"type":"usage","usage":{"inputTokens":null,"outputTokens":5}})),
                Step::Event(json!({"type":"usage","usage":second})),
                Step::Event(json!({"type":"assistant-message","message":{"role":"assistant","content":[]}})),
                Step::Event(json!({"type":"finish","finishReason":"stop"})),
            ],
        ]);
        let events = collect(continuing(request(), None, |_| Ok(0), source)).await;
        let usage: Vec<_> = events.iter().filter(|event| event["type"] == "usage").collect();
        assert_eq!(usage[1]["usage"]["providerRequests"], json!([first, null]));
        let final_usage = &usage.last().unwrap()["usage"];
        assert_eq!(final_usage["providerRequests"], json!([first, second]));
        assert_eq!(final_usage["providerRequestCount"], 2);
        assert_eq!(final_usage["inputTokens"], 100);
        assert_eq!(final_usage["outputTokens"], 30);
    }

    #[tokio::test]
    async fn a_cut_argument_payload_is_reissued_instead_of_failing_the_step() {
        let (source, seen) = scripted(vec![
            vec![Step::TruncatedCall],
            vec![
                Step::Event(json!({"type":"assistant-message","message":{
                    "role":"assistant","content":[]}})),
                Step::Event(json!({"type":"tool-call","id":"call-1","name":"write",
                    "arguments":{"path":"a","content":"x"}})),
                Step::Event(json!({"type":"finish","finishReason":"tool-calls"})),
            ],
        ]);
        let events = collect(continuing(request(), None, |_| Ok(0), source)).await;

        let calls = events
            .iter()
            .filter(|event| event["type"] == "tool-call")
            .collect::<Vec<_>>();
        assert_eq!(calls.len(), 1, "the cut batch must not reach the runner");
        assert_eq!(calls[0]["id"], "call-1");

        let prompts = seen.lock().unwrap().clone();
        assert_eq!(prompts.len(), 2);
        assert_eq!(
            prompts[1].prompt.last().unwrap()["content"][0]["text"],
            REISSUE_CUT,
            "a cut tool batch is told what happened, not a limit it never hit"
        );
    }

    #[tokio::test]
    async fn repeated_cut_tool_calls_stop_after_their_own_budget() {
        let steps = (0..6).map(|_| vec![Step::TruncatedCall]).collect();
        let (source, seen) = scripted(steps);
        let failure = first_failure(continuing(request(), None, |_| Ok(0), source)).await;
        assert!(failure.to_string().contains(TOOL_ARGUMENTS_INCOMPLETE));
        assert_eq!(
            seen.lock().unwrap().len(),
            MAX_TOOL_ARGUMENT_CONTINUATIONS + 1,
            "a tool-only retry cannot borrow the text progress budget"
        );
    }

    #[tokio::test]
    async fn a_batch_the_output_limit_cut_is_told_about_the_limit() {
        let (source, seen) = scripted(vec![
            vec![Step::OutputLimitCall],
            vec![
                Step::Event(json!({"type":"assistant-message","message":{
                    "role":"assistant","content":[]}})),
                Step::Event(json!({"type":"tool-call","id":"call-1","name":"write",
                    "arguments":{"path":"a","content":"x"}})),
                Step::Event(json!({"type":"finish","finishReason":"tool-calls"})),
            ],
        ]);
        let events = collect(continuing(request(), None, |_| Ok(0), source)).await;
        assert_eq!(
            events
                .iter()
                .filter(|event| event["type"] == "tool-call")
                .count(),
            1
        );
        let prompts = seen.lock().unwrap().clone();
        assert_eq!(
            prompts[1].prompt.last().unwrap()["content"][0]["text"],
            RETRY_TOOLS,
            "only a reported output limit may be named as one"
        );
    }
}
