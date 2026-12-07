


//! replayed without duplicating what the reader saw. A refusal is replayed the
//! same way, up to [`REFUSAL_RETRIES`] times: a streaming classifier that cuts a
//! turn short is probabilistic, so the same request usually passes on a later
//! attempt, and each replay waits this loop's exponential backoff.
use futures_util::{StreamExt, stream::BoxStream};
use rig_core::{ProviderResponseError, error::ProviderError};
use serde_json::{Value, json};
use std::{io::ErrorKind, time::Duration};

type Error = Box<dyn std::error::Error + Send + Sync>;
pub(crate) const MAX_RETRIES: usize = 10;



pub(crate) const WRAPPED_UPSTREAM_RETRIES: usize = 2;





pub(crate) const IN_STREAM_FAILURE_RETRIES: usize = 2;

/// classifier fired, not that the request was wrong, so the same request is
/// asked again instead of failing the whole run. Each replay waits the loop's
/// exponential backoff (2 s, 4 s, 8 s with jitter), which is what gives a
/// probabilistic classifier a different draw; a fourth verdict is final.
pub(crate) const REFUSAL_RETRIES: usize = 3;

const MAX_PROVIDER_WAIT: Duration = Duration::from_secs(300);

#[derive(Debug, thiserror::Error)]
#[error("{source} (retried {retries} times; 已重试 {retries} 次)")]
pub(crate) struct RetriesExhausted {
    retries: usize,
    #[source]
    source: Error,
}

fn response_code(response: &ProviderResponseError) -> Option<String> {
    response.machine_code().or_else(|| {
        let body = serde_json::from_str::<Value>(&response.body).ok()?;
        body.get("code")?.as_str().map(str::to_owned)
    })
}

fn status_from_code(code: &str) -> Option<u16> {
    let suffix = code
        .strip_prefix("http_")
        .or_else(|| code.strip_prefix("HTTP_"))?;
    if suffix.len() != 3 || !suffix.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    suffix
        .parse()
        .ok()
        .filter(|status| (100..=599).contains(status))
}

fn provider_response_status(response: &ProviderResponseError) -> Option<u16> {
    response.status.map(|status| status.as_u16()).or_else(|| {
        response_code(response)
            .as_deref()
            .and_then(status_from_code)
    })
}



const UPSTREAM_FAULT_WORDS: &[&str] = &[
    "upstream", "上游", "gateway", "网关", "proxy", "代理", "relay", "中继", "中转",
];


fn response_message(response: &ProviderResponseError) -> Option<String> {
    let body = serde_json::from_str::<Value>(&response.body).ok()?;
    ["/message", "/error/message", "/response/error/message", "/error"]
        .iter()
        .find_map(|path| body.pointer(path).and_then(Value::as_str))
        .map(str::to_owned)
}




fn response_codes(response: &ProviderResponseError) -> Vec<String> {
    let mut codes: Vec<String> = response.code.iter().cloned().collect();
    let Ok(body) = serde_json::from_str::<Value>(&response.body) else {
        return codes;
    };
    collect_code(&mut codes, body.get("code"));
    for path in ["/error", "/response/error"] {
        let Some(error) = body.pointer(path) else {
            continue;
        };
        for field in ["code", "type", "status"] {
            collect_code(&mut codes, error.get(field));
        }
    }
    codes
}

fn collect_code(codes: &mut Vec<String>, value: Option<&Value>) {
    if let Some(code) = value
        .and_then(Value::as_str)
        .filter(|code| !code.is_empty())
    {
        codes.push(code.to_owned());
    }
}



const PERMANENT_CODES: &[&str] = &[
    "invalid_api_key",
    "authentication_error",
    "permission_denied",
    "permission_error",
    "invalid_request_error",
    "context_length_exceeded",
    "content_policy_violation",
    "model_not_found",
];



pub(crate) fn names_context_overflow(message: &str) -> bool {
    let message = message.to_ascii_lowercase();
    [
        "context_length_exceeded",
        "maximum context length",
        "prompt is too long",
        "input is too long",
    ]
    .iter()
    .any(|name| message.contains(name))
}



pub(crate) fn rejected_prompt_counts(
    error: &(dyn std::error::Error + 'static),
) -> Option<(usize, usize)> {
    let response = error.downcast_ref::<ProviderError>()?.provider_response()?;
    let message = response_message(response).unwrap_or_else(|| response.body.clone());
    let (_, counts) = message.split_once("prompt is too long:")?;
    let (actual, maximum) = counts.trim().split_once(" tokens ")?;
    let maximum = maximum.trim_start().strip_prefix('>')?.split_whitespace().next()?;
    let actual = actual.parse().ok()?;
    let maximum = maximum.parse().ok()?;
    (maximum > 0 && actual > maximum).then_some((actual, maximum))
}

fn permanent_verdict(response: &ProviderResponseError) -> bool {
    response_codes(response)
        .iter()
        .any(|code| PERMANENT_CODES.contains(&code.as_str()))
}




fn wrapped_client_status(status: u16) -> bool {
    matches!(status, 400 | 422)
}








fn wrapped_upstream_failure(response: &ProviderResponseError, status: u16) -> bool {
    if !wrapped_client_status(status) {
        return false;
    }
    response_message(response).is_some_and(|message| {
        let message = message.to_lowercase();
        UPSTREAM_FAULT_WORDS
            .iter()
            .any(|word| message.contains(word))
    })
}



fn wrapped_upstream(error: &(dyn std::error::Error + 'static)) -> bool {
    error
        .downcast_ref::<ProviderError>()
        .and_then(ProviderError::provider_response)
        .is_some_and(|response| {
            provider_response_status(response)
                .is_some_and(|status| wrapped_upstream_failure(response, status))
        })
}



pub(crate) fn gateway_wrapped_failure(error: &(dyn std::error::Error + 'static)) -> bool {
    wrapped_upstream(error)
}

pub(crate) fn http_status(error: &(dyn std::error::Error + 'static)) -> Option<u16> {
    if let Some(error) = error.downcast_ref::<ProviderError>() {
        return error
            .provider_response()
            .and_then(provider_response_status)
            .or_else(|| error.report().http_status);
    }
    error.source().and_then(http_status)
}

fn retryable_status(status: u16) -> bool {
    matches!(status, 408 | 425 | 429) || (500..600).contains(&status)
}

fn network_error(error: &(dyn std::error::Error + 'static)) -> bool {
    if error.is::<super::deadline::IdleTimeout>() {
        return true;
    }
    if let Some(error) = error.downcast_ref::<ProviderError>() {
        let report = error.report();
        return report.kind == rig_core::error::ErrorKind::Http && report.retryable;
    }
    if let Some(error) = error.downcast_ref::<reqwest::Error>() {
        return error.is_connect() || error.is_timeout() || error.is_body() || error.is_decode();
    }
    if let Some(error) = error.downcast_ref::<std::io::Error>() {
        return matches!(
            error.kind(),
            ErrorKind::AddrInUse
                | ErrorKind::AddrNotAvailable
                | ErrorKind::BrokenPipe
                | ErrorKind::ConnectionAborted
                | ErrorKind::ConnectionRefused
                | ErrorKind::ConnectionReset
                | ErrorKind::HostUnreachable
                | ErrorKind::NetworkDown
                | ErrorKind::NetworkUnreachable
                | ErrorKind::NotConnected
                | ErrorKind::TimedOut
                | ErrorKind::UnexpectedEof
                | ErrorKind::WriteZero
        );
    }
    error.source().is_some_and(network_error)
}





fn statusless_provider_fault(error: &(dyn std::error::Error + 'static)) -> bool {
    error
        .downcast_ref::<ProviderError>()
        .and_then(ProviderError::provider_response)
        .is_some_and(|response| {
            response.status.is_none()
                && provider_response_status(response).is_none()
                && !response.refusal
                && response.transient != Some(false)
                && !permanent_verdict(response)
        })
}







fn refusal_failure(error: &(dyn std::error::Error + 'static)) -> bool {
    if error.is::<super::errors::ModelRefusal>() {
        return true;
    }
    if error
        .downcast_ref::<ProviderError>()
        .and_then(ProviderError::provider_response)
        .is_some_and(|response| response.refusal)
    {
        return true;
    }
    error.source().is_some_and(refusal_failure)
}

















pub(crate) fn payload_too_large(error: &(dyn std::error::Error + 'static)) -> bool {
    if error.is::<super::errors::RequestTooLarge>() {
        return true;
    }
    if let Some(response) = error
        .downcast_ref::<ProviderError>()
        .and_then(ProviderError::provider_response)
    {
        if provider_response_status(response) == Some(413) {
            return true;
        }
        let body = response.body.to_lowercase();
        return [
            "request_too_large",
            "payload_too_large",
            "request too large",
            "payload too large",
            "body too large",
        ]
        .iter()
        .any(|word| body.contains(word));
    }
    error.source().is_some_and(payload_too_large)
}






pub(crate) fn payload_limit(error: &(dyn std::error::Error + 'static)) -> Option<usize> {
    if let Some(error) = error.downcast_ref::<super::errors::RequestTooLarge>() {
        return Some(error.limit);
    }
    error.source().and_then(payload_limit)
}

pub(crate) fn retryable_failure(error: &(dyn std::error::Error + 'static)) -> bool {
    if names_context_overflow(&error.to_string()) {
        return false;
    }
    if error.is::<super::deadline::IdleTimeout>() {
        return true;
    }
    if let Some(error) = error.downcast_ref::<ProviderError>() {
        if let Some(response) = error.provider_response() {
            
            if response.refusal || response.transient == Some(false) {
                return false;
            }
            if let Some(status) = provider_response_status(response) {
                return retryable_status(status) || wrapped_upstream_failure(response, status);
            }
        }
        if error.is_retryable() {
            return true;
        }
        
        return error
            .provider_response()
            .is_some_and(|response| !permanent_verdict(response));
    }
    if let Some(status) = http_status(error) {
        return retryable_status(status);
    }
    if let Some(error) = error.downcast_ref::<reqwest::Error>() {
        return error.is_connect() || error.is_timeout() || error.is_body() || error.is_decode();
    }
    if network_error(error) {
        return true;
    }
    error.source().is_some_and(retryable_failure)
}

pub(crate) fn retry_delay(attempt: usize) -> Duration {
    let seconds = (2_u64.saturating_mul(2_u64.saturating_pow(attempt as u32))).min(300);
    
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| u64::from(elapsed.subsec_nanos()))
        .unwrap_or(0);
    
    let permille = 900 + nanos % 201;
    Duration::from_millis(seconds.saturating_mul(permille))
}





pub(crate) fn wait_before_retry(attempt: usize, error: &(dyn std::error::Error + 'static)) -> Duration {
    error
        .downcast_ref::<ProviderError>()
        .and_then(ProviderError::provider_response)
        .and_then(retry_after_hint)
        .unwrap_or_else(|| retry_delay(attempt))
}




fn retry_after_hint(response: &ProviderResponseError) -> Option<Duration> {
    let from_headers = response.headers.as_ref().and_then(|headers| {
        let read = |name: &str| {
            headers
                .get(name)
                .and_then(|value| value.to_str().ok())
                .map(str::to_owned)
        };
        wait_hint(read("retry-after-ms").as_deref(), read("retry-after").as_deref())
    });
    let body = from_headers.or_else(|| {
        let body = serde_json::from_str::<Value>(&response.body).ok()?;
        ["/response/error/headers", "/error/headers", "/headers"]
            .iter()
            .find_map(|path| {
                let headers = body.pointer(path)?;
                let milliseconds = header_text(headers.get("retry-after-ms"));
                let wait = header_text(headers.get("retry-after"));
                wait_hint(milliseconds.as_deref(), wait.as_deref())
            })
    });
    body.map(|wait| wait.min(MAX_PROVIDER_WAIT))
}

fn wait_hint(milliseconds: Option<&str>, wait: Option<&str>) -> Option<Duration> {
    milliseconds
        .and_then(|value| value.trim().parse::<u64>().ok())
        .filter(|milliseconds| *milliseconds > 0)
        .map(Duration::from_millis)
        .or_else(|| wait.and_then(parse_retry_after))
}




fn parse_retry_after(value: &str) -> Option<Duration> {
    let value = value.trim();
    if let Ok(seconds) = value.parse::<u64>() {
        return (seconds > 0).then(|| Duration::from_secs(seconds));
    }
    let at = chrono::DateTime::parse_from_rfc2822(value)
        .map(|at| at.with_timezone(&chrono::Utc))
        .or_else(|_| {
            chrono::NaiveDateTime::parse_from_str(value, "%a, %d %b %Y %H:%M:%S GMT")
                .map(|at| at.and_utc())
        })
        .ok()?;
    let wait = at.signed_duration_since(chrono::Utc::now()).num_milliseconds();
    (wait > 0).then(|| Duration::from_millis(wait as u64))
}

fn header_text(value: Option<&Value>) -> Option<String> {
    match value? {
        Value::Number(number) => Some(number.to_string()),
        Value::String(text) => Some(text.trim().to_owned()),
        _ => None,
    }
}


pub(crate) fn failure_reason(error: &(dyn std::error::Error + 'static)) -> &'static str {
    match http_status(error) {
        Some(429) => "rate_limit",
        Some(_) => "upstream",
        None if statusless_provider_fault(error) => "upstream",
        None => "network",
    }
}








pub(crate) fn delivers_content(event: &Value) -> bool {
    matches!(
        event["type"].as_str(),
        Some(
            "text-delta"
                | "reasoning-delta"
                | "tool-call"
                | "assistant-message"
                | "structured-output"
                | "media-partial"
                | "media-result"
        )
    )
}

pub(crate) fn with_retry(
    request: impl FnMut() -> BoxStream<'static, Result<Value, Error>> + Send + 'static,
    max_retries: usize,
) -> BoxStream<'static, Result<Value, Error>> {
    with_retry_after_content(request, max_retries, false)
}






fn unrepeatable_content(event: &Value) -> bool {
    matches!(
        event["type"].as_str(),
        Some(
            "tool-call" | "assistant-message" | "structured-output" | "media-partial" | "media-result"
        )
    )
}






pub(crate) fn with_retry_after_content(
    mut request: impl FnMut() -> BoxStream<'static, Result<Value, Error>> + Send + 'static,
    max_retries: usize,
    retry_after_content: bool,
) -> BoxStream<'static, Result<Value, Error>> {
    Box::pin(async_stream::try_stream! {
        let mut attempt = 0;
        let mut small_attempts = 0usize;
        let mut refusal_attempts = 0usize;
        let mut retry = Value::Null;
        loop {
            if attempt > 0 {
                tracing::info!(event = "provider.retrying", attempt, max_retries, "Retrying provider request");
                retry["phase"] = json!("retrying");
                retry["nextRetryAt"] = Value::Null;
                yield json!({"type":"retry_status","retry":retry});
            }
            let mut stream = request();
            
            let mut content_started = false;
            let mut unrepeatable = false;
            
            let mut recovery_announced = false;
            let mut failure = None;
            while let Some(event) = stream.next().await {
                match event {
                    Ok(event) => {
                        if event["type"] == "stream-start" {
                            if attempt == 0 { yield event; }
                            continue;
                        }
                        
                        let content = delivers_content(&event);
                        if content && !content_started && attempt > 0 && !recovery_announced {
                            recovery_announced = true;
                            tracing::info!(event = "provider.recovered", attempt, "Provider request recovered");
                            retry["phase"] = json!("recovered");
                            yield json!({"type":"retry_status","retry":retry});
                        }
                        content_started = content_started || content;
                        unrepeatable = unrepeatable || unrepeatable_content(&event);
                        yield event;
                    }
                    Err(error) => { failure = Some(error); break; }
                }
            }
            
            drop(stream);
            let Some(error) = failure else { break; };
            let status = http_status(error.as_ref());
            let network = status.is_none() && network_error(error.as_ref());
            
            let wrapped = wrapped_upstream(error.as_ref());
            let in_stream = statusless_provider_fault(error.as_ref());
            
            let refusal = refusal_failure(error.as_ref());
            
            let replayable_fault = (wrapped || in_stream || refusal) && !unrepeatable;
            let retryable_content = !content_started || retry_after_content || replayable_fault;
            
            let retryable = retryable_failure(error.as_ref()) || refusal;
            if !retryable_content || !retryable || max_retries == 0 {
                tracing::warn!(event = "provider.retry_skipped", attempt, content_started,
                    unrepeatable, refusal, status_code = status,
                    error_kind = crate::logging::error_kind(error.as_ref()),
                    "Provider failure will not be retried");
                Err(error)?;
                unreachable!();
            }
            let limited = wrapped || in_stream;
            let (budget, used) = if in_stream {
                (IN_STREAM_FAILURE_RETRIES, small_attempts)
            } else if wrapped {
                (WRAPPED_UPSTREAM_RETRIES, small_attempts)
            } else if refusal {
                (REFUSAL_RETRIES, refusal_attempts)
            } else {
                (max_retries, attempt)
            };
            retry = json!({
                "reason": if refusal { "refusal" } else if network { "network" } else if status == Some(429) { "rate_limit" } else { "upstream" },
                "phase":"waiting", "group":1, "attempt":used,
                "maxRetries":budget, "nextRetryAt":null,
                "error":error.to_string().chars().take(1000).collect::<String>()
            });
            
            let delay = wait_before_retry(attempt, error.as_ref());
            if used >= budget {
                tracing::error!(event = "provider.retries_exhausted", attempt, max_retries = budget,
                    wrapped, refusal, status_code = status, "Provider retry budget exhausted");
                retry["phase"] = json!("exhausted");
                yield json!({"type":"retry_status","retry":retry});
                Err(RetriesExhausted { retries: attempt, source: error })?;
            }
            if limited { small_attempts += 1; }
            if refusal { refusal_attempts += 1; }
            attempt += 1;
            tracing::warn!(event = "provider.retry_scheduled", attempt, max_retries = budget,
                status_code = status, delay_ms = delay.as_millis() as u64, network, wrapped,
                in_stream, refusal, "Provider retry scheduled");
            retry["attempt"] = json!(if refusal {
                refusal_attempts
            } else if limited {
                small_attempts
            } else {
                attempt
            });
            retry["nextRetryAt"] = json!(chrono::Utc::now().timestamp_millis() + delay.as_millis() as i64);
            yield json!({"type":"retry_status","retry":retry});
            tokio::time::sleep(delay).await;
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };

    fn failure(status: u16) -> Error {
        ProviderError::from_http_response(
            http::StatusCode::from_u16(status).unwrap(),
            "upstream failure",
        )
        .into()
    }

    fn statusless_failure(code: &str) -> Error {
        ProviderError::from_provider_body(
            json!({"type":"error","code":code,"message":"upstream failure"}).to_string(),
        )
        .into()
    }

    fn network_failure() -> Error {
        ProviderError::from_transport_error(rig_core::http_client::Error::StreamEnded).into()
    }

    
    
    fn refusal_error() -> Error {
        super::super::errors::ModelRefusal::new("The model refused to complete the request").into()
    }

    #[test]
    fn a_provider_flagged_refusal_is_also_a_refusal() {
        let flagged = ProviderError::ProviderResponse(
            rig_core::ProviderResponseError::without_status(
                json!({"type":"error","message":"blocked"}).to_string(),
            )
            .with_refusal(true),
        );
        assert!(refusal_failure(&flagged));
        assert!(refusal_failure(refusal_error().as_ref()));
        assert!(!refusal_failure(failure(503).as_ref()));
    }

    #[test]
    fn retries_transient_http_statuses_only() {
        for status in 100..=599 {
            assert_eq!(
                retryable_status(status),
                matches!(status, 408 | 425 | 429) || status >= 500
            );
            assert_eq!(http_status(failure(status).as_ref()), Some(status));
        }
    }

    #[tokio::test(start_paused = true)]
    async fn exhausts_ten_retries_with_exponential_delays_capped_at_five_minutes() {
        for status in [429, 500, 501, 503, 529, 599] {
            let calls = Arc::new(AtomicUsize::new(0));
            let count = calls.clone();
            let started = tokio::time::Instant::now();
            let mut stream = with_retry(
                move || {
                    count.fetch_add(1, Ordering::SeqCst);
                    Box::pin(futures_util::stream::iter(vec![Err(failure(status))]))
                },
                MAX_RETRIES,
            );
            let mut waits = Vec::new();
            let mut final_error = None;
            while let Some(event) = stream.next().await {
                match event {
                    Ok(event) if event["retry"]["phase"] == "waiting" => {
                        waits.push(
                            tokio::time::Instant::now()
                                .duration_since(started)
                                .as_secs(),
                        );
                        assert_eq!(event["retry"]["attempt"], waits.len());
                        assert_eq!(event["retry"]["maxRetries"], 10);
                        assert_eq!(
                            event["retry"]["reason"],
                            if status == 429 {
                                "rate_limit"
                            } else {
                                "upstream"
                            }
                        );
                    }
                    Err(error) => final_error = Some(error),
                    _ => {}
                }
            }
            assert_eq!(calls.load(Ordering::SeqCst), 11);
            assert_eq!(waits.first(), Some(&0));
            let expected = [2u64, 4, 8, 16, 32, 64, 128, 256, 300, 300];
            assert_eq!(waits.len(), expected.len());
            let mut previous = 0u64;
            for (index, arrived) in waits.iter().enumerate().skip(1) {
                let gap = arrived - previous;
                previous = *arrived;
                let base = expected[index - 1];
                assert!(
                    gap >= base * 9 / 10 && gap <= base * 11 / 10 + 1,
                    "gap {index} was {gap}s, expected about {base}s"
                );
            }
            let total = started.elapsed();
            assert!(
                total >= Duration::from_secs(999) && total <= Duration::from_secs(1221),
                "total backoff was {total:?}"
            );
            let error = final_error.unwrap();
            assert!(error.is::<RetriesExhausted>());
            assert_eq!(http_status(error.as_ref()), Some(status));
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_summarizer_may_retry_after_text_was_delivered() {
        let calls = Arc::new(AtomicUsize::new(0));
        let count = calls.clone();
        let mut stream = with_retry_after_content(
            move || {
                let attempt = count.fetch_add(1, Ordering::SeqCst);
                Box::pin(futures_util::stream::iter(if attempt == 0 {
                    vec![
                        Ok(json!({"type":"text-delta","id":"t","delta":"partial"})),
                        Err(failure(500)),
                    ]
                } else {
                    vec![Ok(json!({"type":"text-delta","id":"t","delta":"complete"}))]
                }))
            },
            3,
            true,
        );
        let mut texts = Vec::new();
        let mut retried = false;
        while let Some(event) = stream.next().await {
            let event = event.unwrap();
            if event["type"] == "text-delta" {
                texts.push(event["delta"].as_str().unwrap().to_owned());
            }
            if event["retry"]["phase"] == "retrying" {
                retried = true;
            }
        }
        assert!(retried);
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        assert_eq!(texts, ["partial", "complete"]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_conversation_never_retries_after_text_was_delivered() {
        let calls = Arc::new(AtomicUsize::new(0));
        let count = calls.clone();
        let mut stream = with_retry(
            move || {
                count.fetch_add(1, Ordering::SeqCst);
                Box::pin(futures_util::stream::iter(vec![
                    Ok(json!({"type":"text-delta","id":"t","delta":"partial"})),
                    Err(failure(500)),
                ]))
            },
            3,
        );
        let mut failed = false;
        while let Some(event) = stream.next().await {
            if event.is_err() {
                failed = true;
            }
        }
        assert!(failed);
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn recovers_and_shares_budget_between_rate_limits_and_server_errors() {
        let mut calls = 0;
        let mut stream = with_retry(
            move || {
                calls += 1;
                Box::pin(futures_util::stream::iter(match calls {
                    1 => vec![Err(failure(503))],
                    2 => vec![Err(failure(429))],
                    _ => vec![
                        Ok(json!({"type":"text-delta","delta":"ok"})),
                        Ok(json!({"type":"finish"})),
                    ],
                }))
            },
            MAX_RETRIES,
        );
        let mut phases = Vec::new();
        let mut text = String::new();
        while let Some(event) = stream.next().await {
            let event = event.unwrap();
            if let Some(phase) = event["retry"]["phase"].as_str() {
                phases.push(phase.to_owned());
            }
            if let Some(delta) = event["delta"].as_str() {
                text.push_str(delta);
            }
        }
        assert_eq!(
            phases,
            ["waiting", "retrying", "waiting", "retrying", "recovered"]
        );
        assert_eq!(text, "ok");
    }

    #[tokio::test(start_paused = true)]
    async fn does_not_retry_other_statuses_disabled_retries_or_partial_output() {
        for (status, retries, partial) in [
            (400, 10, false),
            (401, 10, false),
            (403, 10, false),
            (422, 10, false),
            (503, 0, false),
            (503, 10, true),
        ] {
            let calls = Arc::new(AtomicUsize::new(0));
            let count = calls.clone();
            let mut stream = with_retry(
                move || {
                    count.fetch_add(1, Ordering::SeqCst);
                    let mut events = Vec::new();
                    if partial {
                        events.push(Ok(json!({"type":"text-delta","delta":"partial"})));
                    }
                    events.push(Err(failure(status)));
                    Box::pin(futures_util::stream::iter(events))
                },
                retries,
            );
            while let Some(event) = stream.next().await {
                if let Ok(event) = event {
                    assert_ne!(event["type"], "retry_status");
                }
            }
            assert_eq!(calls.load(Ordering::SeqCst), 1);
        }
    }

    #[tokio::test(start_paused = true)]
    async fn dropping_a_waiting_request_cancels_further_retries() {
        let calls = Arc::new(AtomicUsize::new(0));
        let count = calls.clone();
        let mut stream = with_retry(
            move || {
                count.fetch_add(1, Ordering::SeqCst);
                Box::pin(futures_util::stream::iter(vec![Err(failure(503))]))
            },
            MAX_RETRIES,
        );
        assert_eq!(
            stream.next().await.unwrap().unwrap()["retry"]["phase"],
            "waiting"
        );
        
        assert!(futures_util::poll!(stream.next()).is_pending());
        drop(stream);
        tokio::time::advance(Duration::from_secs(300)).await;
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn retries_a_transport_fault_that_reported_no_status() {
        
        let truncated: Error = ProviderError::Truncated.into();
        assert_eq!(http_status(truncated.as_ref()), None);
        assert!(retryable_failure(truncated.as_ref()));
        assert_eq!(failure_reason(truncated.as_ref()), "network");
    }

    #[tokio::test(start_paused = true)]
    async fn retries_first_token_timeout_without_an_http_status() {
        for body in [
            json!({"type":"error","code":"stream_first_token_timeout","message":"上游流式响应异常","sequence_number":0}),
            json!({"error":{"code":"stream_first_token_timeout"}}),
        ] {
            let mut calls = 0;
            let mut stream = with_retry(
                move || {
                    calls += 1;
                    Box::pin(futures_util::stream::iter(if calls == 1 {
                        vec![Err(
                            ProviderError::from_provider_body(body.to_string()).into()
                        )]
                    } else {
                        vec![Ok(json!({"type":"text-delta","delta":"recovered reply"}))]
                    }))
                },
                1,
            );
            let mut phases = Vec::new();
            let mut text = String::new();
            while let Some(event) = stream.next().await {
                let event = event.unwrap();
                if let Some(phase) = event["retry"]["phase"].as_str() {
                    phases.push(phase.to_owned());
                }
                if let Some(delta) = event["delta"].as_str() {
                    text.push_str(delta);
                }
            }
            assert_eq!(phases, ["waiting", "retrying", "recovered"]);
            assert_eq!(text, "recovered reply");
        }
    }

    #[tokio::test(start_paused = true)]
    async fn retries_statusless_http_503_before_first_content() {
        let calls = Arc::new(AtomicUsize::new(0));
        let count = calls.clone();
        let mut stream = with_retry(
            move || {
                let call = count.fetch_add(1, Ordering::SeqCst);
                Box::pin(futures_util::stream::iter(if call == 0 {
                    vec![Err(statusless_failure("http_503"))]
                } else {
                    vec![
                        Ok(json!({"type":"text-delta","delta":"recovered"})),
                        Ok(json!({"type":"finish"})),
                    ]
                }))
            },
            1,
        );
        let mut phases = Vec::new();
        let mut text = String::new();
        while let Some(event) = stream.next().await {
            let event = event.unwrap();
            if let Some(phase) = event["retry"]["phase"].as_str() {
                phases.push(phase.to_owned());
            }
            if let Some(delta) = event["delta"].as_str() {
                text.push_str(delta);
            }
        }
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        assert_eq!(phases, ["waiting", "retrying", "recovered"]);
        assert_eq!(text, "recovered");
    }

    #[tokio::test(start_paused = true)]
    async fn retries_network_unavailable_before_first_content() {
        let calls = Arc::new(AtomicUsize::new(0));
        let count = calls.clone();
        let mut stream = with_retry(
            move || {
                let call = count.fetch_add(1, Ordering::SeqCst);
                Box::pin(futures_util::stream::iter(if call == 0 {
                    vec![Err(network_failure())]
                } else {
                    vec![Ok(json!({"type":"text-delta","delta":"recovered"}))]
                }))
            },
            1,
        );
        while stream.next().await.is_some() {}
        assert_eq!(calls.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn first_token_timeout_does_not_override_a_permanent_verdict() {
        let body = r#"{"type":"error","code":"stream_first_token_timeout"}"#;
        let unauthorized = ProviderError::from_http_response(http::StatusCode::UNAUTHORIZED, body);
        assert!(!retryable_failure(&unauthorized));
        for response in [
            rig_core::ProviderResponseError::without_status(body).with_refusal(true),
            rig_core::ProviderResponseError::without_status(body).with_transient(Some(false)),
            rig_core::ProviderResponseError::without_status(r#"{"code":"invalid_api_key"}"#),
        ] {
            assert!(!retryable_failure(&ProviderError::ProviderResponse(
                response
            )));
        }
    }

    #[tokio::test(start_paused = true)]
    async fn retries_a_refusal_even_after_the_answer_started() {
        let calls = Arc::new(AtomicUsize::new(0));
        let count = calls.clone();
        let mut stream = with_retry(
            move || {
                let call = count.fetch_add(1, Ordering::SeqCst);
                Box::pin(futures_util::stream::iter(if call == 0 {
                    vec![
                        Ok(json!({"type":"text-delta","id":"text-1","delta":"half"})),
                        Err(refusal_error()),
                    ]
                } else {
                    vec![Ok(
                        json!({"type":"text-delta","id":"text-1","delta":"whole"}),
                    )]
                }))
            },
            MAX_RETRIES,
        );
        let mut phases = Vec::new();
        let mut reasons = Vec::new();
        let mut text = String::new();
        while let Some(event) = stream.next().await {
            let event = event.unwrap();
            if let Some(phase) = event["retry"]["phase"].as_str() {
                phases.push(phase.to_owned());
            }
            if let Some(reason) = event["retry"]["reason"].as_str() {
                reasons.push(reason.to_owned());
            }
            if let Some(delta) = event["delta"].as_str() {
                text.push_str(delta);
            }
        }
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        assert_eq!(phases, ["waiting", "retrying", "recovered"]);
        
        assert!(reasons.iter().all(|reason| reason == "refusal"));
        assert!(text.ends_with("whole"));
    }

    #[tokio::test(start_paused = true)]
    async fn refusals_stop_at_the_budget() {
        let calls = Arc::new(AtomicUsize::new(0));
        let count = calls.clone();
        let mut stream = with_retry(
            move || {
                count.fetch_add(1, Ordering::SeqCst);
                Box::pin(futures_util::stream::iter(vec![Err(refusal_error())]))
            },
            MAX_RETRIES,
        );
        let mut last_phase = None;
        let mut final_error = None;
        while let Some(event) = stream.next().await {
            match event {
                Ok(event) => {
                    if let Some(phase) = event["retry"]["phase"].as_str() {
                        last_phase = Some(phase.to_owned());
                    }
                }
                Err(error) => final_error = Some(error),
            }
        }
        assert_eq!(calls.load(Ordering::SeqCst), 1 + REFUSAL_RETRIES);
        assert_eq!(last_phase.as_deref(), Some("exhausted"));
        let error = final_error.unwrap();
        assert!(error.is::<RetriesExhausted>());
        assert!(error.to_string().contains("已重试 3 次"));
    }

    #[tokio::test(start_paused = true)]
    async fn a_refusal_after_a_delivered_tool_call_is_not_replayed() {
        let calls = Arc::new(AtomicUsize::new(0));
        let count = calls.clone();
        let mut stream = with_retry(
            move || {
                count.fetch_add(1, Ordering::SeqCst);
                Box::pin(futures_util::stream::iter(vec![
                    Ok(
                        json!({"type":"tool-call","toolCallId":"call-1","toolName":"bash","input":{}}),
                    ),
                    Err(refusal_error()),
                ]))
            },
            MAX_RETRIES,
        );
        let mut final_error = None;
        while let Some(event) = stream.next().await {
            if let Err(error) = event {
                final_error = Some(error);
            }
        }
        
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        assert!(!final_error.unwrap().is::<RetriesExhausted>());
    }

    #[test]
    fn a_reported_status_decides_retryability() {
        for status in [400u16, 401, 403, 404, 408, 422, 425, 429, 500, 503, 529] {
            assert_eq!(
                retryable_failure(failure(status).as_ref()),
                retryable_status(status)
            );
        }
        assert_eq!(failure_reason(failure(429).as_ref()), "rate_limit");
        assert_eq!(failure_reason(failure(503).as_ref()), "upstream");
    }

    #[test]
    fn statusless_http_codes_decide_retryability() {
        for code in ["http_429", "http_500", "http_503", "HTTP_599"] {
            let error = statusless_failure(code);
            assert!(retryable_failure(error.as_ref()), "{code} should retry");
            assert_eq!(
                http_status(error.as_ref()),
                Some(code[5..].parse().unwrap())
            );
            assert_eq!(
                failure_reason(error.as_ref()),
                if code.ends_with("429") {
                    "rate_limit"
                } else {
                    "upstream"
                }
            );
        }
        
        for code in ["http_400", "http_401", "http_422"] {
            let error: Error = ProviderError::from_provider_body(
                json!({"type":"error","code":code,"message":"invalid request"}).to_string(),
            )
            .into();
            assert!(!retryable_failure(error.as_ref()), "{code} must not retry");
        }
    }

    #[test]
    fn permanent_provider_verdict_wins_over_statusless_http_code() {
        let error: Error = ProviderError::from_provider_body(
            json!({"type":"error","code":"http_503"}).to_string(),
        )
        .with_transient(Some(false))
        .into();
        assert!(!retryable_failure(error.as_ref()));
    }

    #[test]
    fn network_transport_failures_are_retryable() {
        let error = network_failure();
        assert!(retryable_failure(error.as_ref()));
        assert_eq!(http_status(error.as_ref()), None);
        assert_eq!(failure_reason(error.as_ref()), "network");

        let reset: Error = std::io::Error::new(std::io::ErrorKind::ConnectionReset, "reset").into();
        assert!(retryable_failure(reset.as_ref()));
    }

    #[test]
    fn a_spent_provider_budget_stays_a_transient_failure() {
        
        let exhausted: Error = Box::new(RetriesExhausted {
            retries: MAX_RETRIES,
            source: failure(503),
        });
        assert!(retryable_failure(exhausted.as_ref()));
        assert_eq!(http_status(exhausted.as_ref()), Some(503));
    }

    #[test]
    fn step_backoff_starts_at_two_seconds_and_doubles_with_jitter() {
        for (attempt, base) in [2u64, 4, 8].into_iter().enumerate() {
            let delay = retry_delay(attempt).as_millis() as u64;
            let expected = base * 1000;
            assert!(
                delay >= expected * 9 / 10 && delay <= expected * 11 / 10,
                "attempt {attempt} waited {delay}ms"
            );
        }
    }

    #[tokio::test(start_paused = true)]
    async fn bookkeeping_frames_do_not_spend_the_retry_budget() {
        
        let calls = Arc::new(AtomicUsize::new(0));
        let count = calls.clone();
        let mut stream = with_retry(
            move || {
                let call = count.fetch_add(1, Ordering::SeqCst);
                Box::pin(futures_util::stream::iter(if call == 0 {
                    vec![
                        Ok(json!({"type":"execution-status","phase":"waiting_model"})),
                        Ok(json!({"type":"stream-start"})),
                        Ok(json!({"type":"raw","rawValue":{"error":"too many requests"}})),
                        Err(failure(429)),
                    ]
                } else {
                    vec![
                        Ok(json!({"type":"text-delta","delta":"ok"})),
                        Ok(json!({"type":"finish"})),
                    ]
                }))
            },
            MAX_RETRIES,
        );
        let mut text = String::new();
        let mut recovered = false;
        while let Some(event) = stream.next().await {
            let event = event.unwrap();
            if event["retry"]["phase"] == "recovered" {
                recovered = true;
            }
            if let Some(delta) = event["delta"].as_str() {
                text.push_str(delta);
            }
        }
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        assert_eq!(text, "ok");
        assert!(recovered);
    }

    
    
    fn wrapped_upstream_body() -> String {
        json!({"type":"error","code":"http_400","message":"上游流式响应异常","sequence_number":0})
            .to_string()
    }

    fn wrapped_upstream_error() -> Error {
        ProviderError::from_provider_body(wrapped_upstream_body()).into()
    }

    #[test]
    fn retries_an_upstream_fault_mislabelled_as_a_client_error() {
        let error = wrapped_upstream_error();
        assert_eq!(http_status(error.as_ref()), Some(400));
        assert!(retryable_failure(error.as_ref()));
        assert_eq!(failure_reason(error.as_ref()), "upstream");
    }

    #[test]
    fn a_client_error_that_blames_the_request_stays_permanent() {
        for body in [
            json!({"type":"error","code":"http_400","message":"invalid tool schema"}),
            json!({"type":"error","code":"http_400","message":"content policy violation"}),
            json!({"type":"error","code":"http_400","message":"messages: field required"}),
            
            json!({"type":"error","code":"http_401","message":"upstream rejected the api key"}),
        ] {
            let error: Error = ProviderError::from_provider_body(body.to_string()).into();
            assert!(!retryable_failure(error.as_ref()), "{body} must not retry");
        }
    }

    #[test]
    fn a_permanent_verdict_wins_over_upstream_wording() {
        let error: Error = ProviderError::from_provider_body(wrapped_upstream_body())
            .with_transient(Some(false))
            .into();
        assert!(!retryable_failure(error.as_ref()));
    }

    #[test]
    fn a_gateway_message_may_be_nested() {
        let error: Error = ProviderError::from_provider_body(
            json!({"error":{"code":"http_400","message":"upstream stream aborted"}}).to_string(),
        )
        .into();
        assert!(retryable_failure(error.as_ref()));
    }

    #[tokio::test(start_paused = true)]
    async fn a_mislabelled_client_error_spends_only_the_wrapped_budget() {
        let calls = Arc::new(AtomicUsize::new(0));
        let count = calls.clone();
        let mut stream = with_retry(
            move || {
                count.fetch_add(1, Ordering::SeqCst);
                Box::pin(futures_util::stream::iter(vec![Err(
                    wrapped_upstream_error(),
                )]))
            },
            MAX_RETRIES,
        );
        let mut waits = 0;
        let mut final_error = None;
        while let Some(event) = stream.next().await {
            match event {
                Ok(event) if event["retry"]["phase"] == "waiting" => {
                    waits += 1;
                    assert_eq!(event["retry"]["attempt"], waits);
                    assert_eq!(event["retry"]["maxRetries"], WRAPPED_UPSTREAM_RETRIES);
                    assert_eq!(event["retry"]["reason"], "upstream");
                }
                Err(error) => final_error = Some(error),
                _ => {}
            }
        }
        assert_eq!(calls.load(Ordering::SeqCst), 1 + WRAPPED_UPSTREAM_RETRIES);
        assert_eq!(waits, WRAPPED_UPSTREAM_RETRIES);
        let error = final_error.unwrap();
        assert!(error.is::<RetriesExhausted>());
        assert_eq!(http_status(error.as_ref()), Some(400));
    }

    #[tokio::test(start_paused = true)]
    async fn recovers_when_the_mislabelled_client_error_clears() {
        let mut calls = 0;
        let mut stream = with_retry(
            move || {
                calls += 1;
                Box::pin(futures_util::stream::iter(if calls == 1 {
                    vec![Err(wrapped_upstream_error())]
                } else {
                    vec![
                        Ok(json!({"type":"text-delta","delta":"ok"})),
                        Ok(json!({"type":"finish"})),
                    ]
                }))
            },
            MAX_RETRIES,
        );
        let mut phases = Vec::new();
        let mut text = String::new();
        while let Some(event) = stream.next().await {
            let event = event.unwrap();
            if let Some(phase) = event["retry"]["phase"].as_str() {
                phases.push(phase.to_owned());
            }
            if let Some(delta) = event["delta"].as_str() {
                text.push_str(delta);
            }
        }
        assert_eq!(phases, ["waiting", "retrying", "recovered"]);
        assert_eq!(text, "ok");
    }

    
    
    
    fn overloaded_stream_failure() -> Error {
        ProviderError::from_provider_body(
            json!({
                "type": "response.failed",
                "sequence_number": 4,
                "response": {
                    "id": "resp_test",
                    "object": "response",
                    "status": "failed",
                    "error": {
                        "type": "service_unavailable_error",
                        "code": "server_error",
                        "message": "Our servers are currently overloaded. Please try again later.",
                        "headers": {"retry-after": "6", "retry-after-ms": "6000"}
                    }
                }
            })
            .to_string(),
        )
        .into()
    }

    #[test]
    fn an_in_stream_failure_is_retryable_and_still_names_no_status() {
        let error = overloaded_stream_failure();
        assert_eq!(http_status(error.as_ref()), None);
        assert!(retryable_failure(error.as_ref()));
        assert_eq!(failure_reason(error.as_ref()), "upstream");
    }

    #[tokio::test(start_paused = true)]
    async fn retries_an_in_stream_failure_before_content() {
        let mut calls = 0;
        let mut stream = with_retry(
            move || {
                calls += 1;
                Box::pin(futures_util::stream::iter(if calls == 1 {
                    vec![Err(overloaded_stream_failure())]
                } else {
                    vec![
                        Ok(json!({"type":"text-delta","delta":"ok"})),
                        Ok(json!({"type":"finish"})),
                    ]
                }))
            },
            MAX_RETRIES,
        );
        let mut phases = Vec::new();
        let mut text = String::new();
        while let Some(event) = stream.next().await {
            let event = event.unwrap();
            if let Some(phase) = event["retry"]["phase"].as_str() {
                phases.push(phase.to_owned());
            }
            if let Some(delta) = event["delta"].as_str() {
                text.push_str(delta);
            }
        }
        assert_eq!(phases, ["waiting", "retrying", "recovered"]);
        assert_eq!(text, "ok");
    }

    #[tokio::test(start_paused = true)]
    async fn an_enduring_in_stream_failure_spends_only_the_small_budget() {
        let calls = Arc::new(AtomicUsize::new(0));
        let count = calls.clone();
        let mut stream = with_retry(
            move || {
                count.fetch_add(1, Ordering::SeqCst);
                Box::pin(futures_util::stream::iter(vec![Err(
                    overloaded_stream_failure(),
                )]))
            },
            MAX_RETRIES,
        );
        let mut waits = 0;
        let mut final_error = None;
        while let Some(event) = stream.next().await {
            match event {
                Ok(event) if event["retry"]["phase"] == "waiting" => {
                    waits += 1;
                    assert_eq!(event["retry"]["attempt"], waits);
                    assert_eq!(event["retry"]["maxRetries"], IN_STREAM_FAILURE_RETRIES);
                    assert_eq!(event["retry"]["reason"], "upstream");
                }
                Err(error) => final_error = Some(error),
                _ => {}
            }
        }
        assert_eq!(waits, IN_STREAM_FAILURE_RETRIES);
        assert_eq!(calls.load(Ordering::SeqCst), 1 + IN_STREAM_FAILURE_RETRIES);
        let error = final_error.unwrap();
        assert!(error.is::<RetriesExhausted>());
        assert_eq!(http_status(error.as_ref()), None);
    }

    #[tokio::test(start_paused = true)]
    async fn retries_an_upstream_fault_that_interrupted_a_started_answer() {
        
        let calls = Arc::new(AtomicUsize::new(0));
        let count = calls.clone();
        let mut stream = with_retry(
            move || {
                let attempt = count.fetch_add(1, Ordering::SeqCst);
                Box::pin(futures_util::stream::iter(if attempt == 0 {
                    vec![
                        Ok(json!({"type":"reasoning-delta","delta":"weighing"})),
                        Ok(json!({"type":"text-delta","delta":"partial"})),
                        Err(overloaded_stream_failure()),
                    ]
                } else {
                    vec![
                        Ok(json!({"type":"text-delta","delta":"answer"})),
                        Ok(json!({"type":"finish"})),
                    ]
                }))
            },
            MAX_RETRIES,
        );
        let mut phases = Vec::new();
        let mut deltas = Vec::new();
        while let Some(event) = stream.next().await {
            let event = event.unwrap();
            if let Some(phase) = event["retry"]["phase"].as_str() {
                phases.push(phase.to_owned());
            }
            if let Some(delta) = event["delta"].as_str() {
                deltas.push(delta.to_owned());
            }
        }
        assert_eq!(phases, ["waiting", "retrying", "recovered"]);
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        assert_eq!(deltas.last().map(String::as_str), Some("answer"));
    }

    #[tokio::test(start_paused = true)]
    async fn an_interrupted_answer_spends_only_the_small_budget() {
        
        let calls = Arc::new(AtomicUsize::new(0));
        let count = calls.clone();
        let mut stream = with_retry(
            move || {
                count.fetch_add(1, Ordering::SeqCst);
                Box::pin(futures_util::stream::iter(vec![
                    Ok(json!({"type":"text-delta","delta":"partial"})),
                    Err(overloaded_stream_failure()),
                ]))
            },
            MAX_RETRIES,
        );
        let mut waits = 0;
        let mut final_error = None;
        while let Some(event) = stream.next().await {
            match event {
                Ok(event) if event["retry"]["phase"] == "waiting" => {
                    waits += 1;
                    assert_eq!(event["retry"]["maxRetries"], IN_STREAM_FAILURE_RETRIES);
                }
                Err(error) => final_error = Some(error),
                _ => {}
            }
        }
        assert_eq!(waits, IN_STREAM_FAILURE_RETRIES);
        assert_eq!(calls.load(Ordering::SeqCst), 1 + IN_STREAM_FAILURE_RETRIES);
        assert!(final_error.unwrap().is::<RetriesExhausted>());
    }

    #[tokio::test(start_paused = true)]
    async fn a_delivered_tool_call_is_never_replayed() {
        
        let calls = Arc::new(AtomicUsize::new(0));
        let count = calls.clone();
        let mut stream = with_retry(
            move || {
                count.fetch_add(1, Ordering::SeqCst);
                Box::pin(futures_util::stream::iter(vec![
                    Ok(json!({"type":"tool-call","toolCallId":"call-1","toolName":"bash"})),
                    Err(overloaded_stream_failure()),
                ]))
            },
            MAX_RETRIES,
        );
        let mut failed = false;
        while let Some(event) = stream.next().await {
            if event.is_err() {
                failed = true;
            }
        }
        assert!(failed);
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn a_gateway_server_error_naming_a_prompt_overflow_never_replays() {
        let body = r#"{"type":"error","code":"server_error","message":"prompt is too long: 1060729 tokens \u003e 902500 maximum","sequence_number":1}"#;
        for error in [
            ProviderError::from_provider_body(body),
            ProviderError::from_http_response(http::StatusCode::BAD_GATEWAY, body),
        ] {
            assert_eq!(rejected_prompt_counts(&error), Some((1_060_729, 902_500)));
            assert!(!retryable_failure(&error));
            let exhausted = RetriesExhausted {
                retries: 2,
                source: error.into(),
            };
            assert!(!retryable_failure(&exhausted));
        }
    }

    #[test]
    fn a_permanent_in_stream_failure_stays_fatal() {
        for code in [
            "context_length_exceeded",
            "invalid_api_key",
            "content_policy_violation",
        ] {
            let error: Error = ProviderError::from_provider_body(
                json!({
                    "type": "response.failed",
                    "response": {"status": "failed", "error": {"code": code, "message": "no"}}
                })
                .to_string(),
            )
            .into();
            assert!(!retryable_failure(error.as_ref()), "{code} must not retry");
        }
    }

    #[tokio::test(start_paused = true)]
    async fn waits_as_long_as_the_provider_asked() {
        let mut calls = 0;
        let started = tokio::time::Instant::now();
        let mut stream = with_retry(
            move || {
                calls += 1;
                Box::pin(futures_util::stream::iter(if calls == 1 {
                    vec![Err(overloaded_stream_failure())]
                } else {
                    vec![Ok(json!({"type":"text-delta","delta":"ok"}))]
                }))
            },
            MAX_RETRIES,
        );
        let mut retried_after = None;
        while let Some(event) = stream.next().await {
            let event = event.unwrap();
            if event["retry"]["phase"] == "retrying" {
                retried_after = Some(started.elapsed());
            }
        }
        assert_eq!(retried_after, Some(Duration::from_secs(6)));
    }

    #[test]
    fn a_provider_wait_is_capped_and_falls_back_to_the_backoff() {
        let capped: Error = ProviderError::from_provider_body(
            json!({"error": {"headers": {"retry-after": "9999"}}}).to_string(),
        )
        .into();
        assert_eq!(wait_before_retry(0, capped.as_ref()), MAX_PROVIDER_WAIT);

        let hinted: Error = ProviderError::from_provider_body(
            json!({"error": {"headers": {"retry-after-ms": 1500}}}).to_string(),
        )
        .into();
        assert_eq!(
            wait_before_retry(0, hinted.as_ref()),
            Duration::from_millis(1500)
        );

        
        let backoff = wait_before_retry(2, failure(503).as_ref()).as_millis() as u64;
        assert!(backoff >= 7_200 && backoff <= 8_800, "backoff was {backoff}ms");
    }
}
