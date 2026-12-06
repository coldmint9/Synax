





use std::path::Path;
use std::path::PathBuf;
use std::time::Duration;

use futures_util::StreamExt;
use serde_json::Value;
use serde_json::json;

use super::host::TestHost;
use super::host::begin_ndjson;
use super::host::end_chunks;
use super::host::error_event;
use super::host::handler;
use super::host::progress_event;
use super::host::respond_json;
use super::host::result_event;
use super::host::short_tempdir;
use super::host::write_chunk;
use super::host::write_event;
use crate::session::contracts::ToolMutability;
use crate::session::contracts::ToolRoute;
use crate::session::tools::Cancellation;
use crate::session::tools::RpcToolCall;
use crate::session::tools::RpcToolClient;
use crate::session::tools::RpcToolEvent;
use crate::session::tools::RpcToolStream;
use crate::session::tools::ToolError;
use crate::session::tools::ToolOutput;
use crate::session::tools::ToolProgress;
use crate::session::tools::rpc::RpcEnsureOutcome;
use crate::session::tools::rpc::RpcSessionLimits;
use crate::session::tools::rpc::RpcSessionScope;
use crate::session::tools::rpc::RpcToolHostConfig;
use crate::session::tools::rpc::UdsRpcToolClient;

fn host_config(host: &TestHost) -> RpcToolHostConfig {
    RpcToolHostConfig::new(host.socket_path.clone(), "test-token")
        .with_request_timeout(Duration::from_secs(2))
        .with_default_deadline(Duration::from_secs(2))
}

fn client(host: &TestHost) -> UdsRpcToolClient {
    UdsRpcToolClient::new(host_config(host)).expect("valid client config")
}

fn call(call_id: &str) -> RpcToolCall {
    RpcToolCall {
        request_id: format!("req-{call_id}"),
        session_id: "s_1".into(),
        run_id: "r_1".into(),
        call_id: call_id.into(),
        tool: "browser.click".into(),
        input: json!({ "selector": "#go" }),
        workspace_root: PathBuf::from("/tmp/workspace"),
        read_only: false,
        deadline: None,
        idle_timeout: None,
    }
}

async fn collect(mut stream: RpcToolStream) -> (Vec<ToolProgress>, Result<ToolOutput, ToolError>) {
    let mut progress = Vec::new();
    loop {
        let event = tokio::time::timeout(Duration::from_secs(5), stream.next())
            .await
            .expect("the client stream stalled")
            .expect("the client stream ended without a terminal event");
        match event {
            RpcToolEvent::Progress(update) => progress.push(update),
            RpcToolEvent::Finished(result) => return (progress, result),
        }
    }
}

async fn cancel_handler(stream: &mut tokio::net::UnixStream, request: &Value) {
    let request_id = request["requestId"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    respond_json(
        stream,
        200,
        &json!({ "ok": true, "requestId": request_id, "cancelled": true }),
    )
    .await;
}

#[tokio::test]
async fn manifest_is_a_get_with_the_session_query_and_parses_descriptors() {
    let host = TestHost::start(handler(|_request, mut stream| async move {
        respond_json(
            &mut stream,
            200,
            &json!({
                "ok": true,
                "sessionId": "s_1",
                "tools": [{
                    "name": "browser.click",
                    "description": "Click an element in the session browser.",
                    "inputSchema": { "type": "object" },
                    "route": "rpc",
                    "category": "context",
                    "mutability": "write"
                }]
            }),
        )
        .await;
    }))
    .await;

    let tools = client(&host).manifest("s_1").await.expect("manifest");
    assert_eq!(tools.len(), 1);
    assert_eq!(tools[0].name, "browser.click");
    assert_eq!(tools[0].route, ToolRoute::Rpc);
    assert_eq!(tools[0].mutability, Some(ToolMutability::Write));
    assert_eq!(tools[0].category.as_deref(), Some("context"));
    assert_eq!(tools[0].input_schema, json!({ "type": "object" }));

    let request = &host.requests()[0];
    assert_eq!(request.method, "GET");
    assert_eq!(request.target, "/v1/manifest?sessionId=s_1");
    assert_eq!(request.header("authorization"), Some("Bearer test-token"));
}

#[tokio::test]
async fn ensure_posts_the_scope_and_camel_case_limits() {
    let host = TestHost::start(handler(|_request, mut stream| async move {
        respond_json(
            &mut stream,
            200,
            &json!({
                "ok": true,
                "created": true,
                "session": {
                    "sessionId": "s_1",
                    "workspaceRoot": "/tmp/workspace",
                    "allowedTools": ["browser.click"],
                    "limits": {
                        "maxConcurrentCalls": 2,
                        "maxInputBytes": 4096,
                        "deadlineMs": 3000
                    }
                }
            }),
        )
        .await;
    }))
    .await;

    let scope = RpcSessionScope {
        session_id: "s_1".into(),
        workspace_root: PathBuf::from("/tmp/workspace"),
        allowed_tools: vec!["browser.click".into()],
        read_only: true,
        unrestricted: true,
        limits: Some(RpcSessionLimits {
            max_concurrent_calls: Some(2),
            max_input_bytes: Some(4096),
            deadline_ms: Some(3000),
        }),
    };
    let outcome: RpcEnsureOutcome = client(&host).ensure_session(&scope).await.expect("ensure");
    assert!(outcome.created);

    let request = &host.requests()[0];
    assert_eq!(request.method, "POST");
    assert_eq!(request.target, "/v1/sessions/ensure");
    assert_eq!(request.header("authorization"), Some("Bearer test-token"));
    let body = request.json();
    assert_eq!(body["sessionId"], "s_1");
    assert_eq!(body["workspaceRoot"], "/tmp/workspace");
    assert_eq!(body["allowedTools"], json!(["browser.click"]));
    assert_eq!(body["readOnly"], true);
    assert_eq!(body["unrestricted"], true);
    assert_eq!(body["limits"]["maxConcurrentCalls"], 2);
    assert_eq!(body["limits"]["maxInputBytes"], 4096);
    assert_eq!(body["limits"]["deadlineMs"], 3000);
}

#[tokio::test]
async fn release_reports_cancelled_calls_and_disposal_errors() {
    let host = TestHost::start(handler(|_request, mut stream| async move {
        respond_json(
            &mut stream,
            200,
            &json!({
                "ok": true,
                "sessionId": "s_1",
                "released": true,
                "cancelled": ["req-a"],
                "errors": ["pty did not close"]
            }),
        )
        .await;
    }))
    .await;

    let outcome = client(&host).release_session("s_1").await.expect("release");
    assert!(outcome.released);
    assert_eq!(outcome.cancelled, vec!["req-a".to_string()]);
    assert_eq!(outcome.errors, vec!["pty did not close".to_string()]);

    let request = &host.requests()[0];
    assert_eq!(request.target, "/v1/sessions/release");
    assert_eq!(request.json()["sessionId"], "s_1");
}

#[tokio::test]
async fn execute_streams_progress_and_the_final_result() {
    let host = TestHost::start(handler(|_request, mut stream| async move {
        begin_ndjson(&mut stream).await;
        
        let mut line = serde_json::to_vec(&json!({
            "type": "progress",
            "requestId": "req-c1",
            "progress": { "message": "locating", "data": { "step": 1 } }
        }))
        .expect("event");
        line.push(b'\n');
        write_chunk(&mut stream, &line[..7]).await;
        write_chunk(&mut stream, &line[7..]).await;
        write_event(
            &mut stream,
            &result_event("req-c1", json!({ "clicked": true }), false),
        )
        .await;
        end_chunks(&mut stream).await;
    }))
    .await;

    let mut invocation = call("c1");
    invocation.deadline = Some(Duration::from_millis(1500));
    let (progress, outcome) = collect(client(&host).execute(invocation, Cancellation::new())).await;
    let output = outcome.expect("result");
    assert_eq!(output.result, json!({ "clicked": true }));
    assert!(!output.is_error);
    assert_eq!(progress.len(), 1);
    assert_eq!(progress[0].message.as_deref(), Some("locating"));
    assert_eq!(progress[0].data, Some(json!({ "step": 1 })));

    let requests = host.execute_requests();
    assert_eq!(requests.len(), 1);
    let body = requests[0].json();
    assert_eq!(requests[0].method, "POST");
    assert_eq!(body["requestId"], "req-c1");
    assert_eq!(body["sessionId"], "s_1");
    assert_eq!(body["runId"], "r_1");
    assert_eq!(body["callId"], "c1");
    assert_eq!(body["tool"], "browser.click");
    assert_eq!(body["input"]["selector"], "#go");
    assert_eq!(body["context"]["workspaceRoot"], "/tmp/workspace");
    assert_eq!(body["context"]["readOnly"], false);
    assert_eq!(body["deadlineMs"], 1500);
}

#[tokio::test]
async fn a_protocol_level_tool_error_is_a_successful_output() {
    let host = TestHost::start(handler(|_request, mut stream| async move {
        begin_ndjson(&mut stream).await;
        write_event(
            &mut stream,
            &result_event("req-c1", json!({ "code": "NOT_FOUND" }), true),
        )
        .await;
        end_chunks(&mut stream).await;
    }))
    .await;

    let (_, outcome) = collect(client(&host).execute(call("c1"), Cancellation::new())).await;
    let output = outcome.expect("isError results are content, not transport failures");
    assert!(output.is_error);
    assert_eq!(output.result, json!({ "code": "NOT_FOUND" }));
}

#[tokio::test]
async fn a_terminal_error_line_keeps_the_host_code() {
    let host = TestHost::start(handler(|_request, mut stream| async move {
        begin_ndjson(&mut stream).await;
        write_event(
            &mut stream,
            &error_event("req-c1", "DEADLINE_EXCEEDED", "the tool ran too long"),
        )
        .await;
        end_chunks(&mut stream).await;
    }))
    .await;

    let (_, outcome) = collect(client(&host).execute(call("c1"), Cancellation::new())).await;
    let error = outcome.expect_err("terminal error");
    assert_eq!(error.code, "DEADLINE_EXCEEDED");
    assert_eq!(error.message, "the tool ran too long");
}

#[tokio::test]
async fn a_preflight_json_error_keeps_the_host_code() {
    let host = TestHost::start(handler(|_request, mut stream| async move {
        respond_json(
            &mut stream,
            403,
            &json!({
                "ok": false,
                "error": { "code": "TOOL_NOT_ALLOWED", "message": "not in the allowlist" }
            }),
        )
        .await;
    }))
    .await;

    let (_, outcome) = collect(client(&host).execute(call("c1"), Cancellation::new())).await;
    let error = outcome.expect_err("pre-flight rejection");
    assert_eq!(error.code, "TOOL_NOT_ALLOWED");
    assert_eq!(error.message, "not in the allowlist");
    assert_eq!(host.execute_requests().len(), 1);
}

#[tokio::test]
async fn a_missing_session_on_the_manifest_keeps_the_host_code() {
    let host = TestHost::start(handler(|_request, mut stream| async move {
        respond_json(
            &mut stream,
            404,
            &json!({
                "ok": false,
                "error": { "code": "SESSION_NOT_FOUND", "message": "session is not ensured" }
            }),
        )
        .await;
    }))
    .await;

    let error = client(&host)
        .manifest("s_1")
        .await
        .expect_err("missing session");
    assert_eq!(error.code, "SESSION_NOT_FOUND");
}

#[tokio::test]
async fn an_unreachable_socket_is_tool_host_unavailable() {
    let dir = short_tempdir();
    let socket_path = dir.path().join("missing.sock");
    let config = RpcToolHostConfig::new(socket_path.clone(), "super-secret-token")
        .with_connect_timeout(Duration::from_millis(500))
        .with_request_timeout(Duration::from_millis(500));
    let client = UdsRpcToolClient::new(config).expect("config is valid");
    assert_eq!(client.socket_path(), Path::new(&socket_path));

    let error = client.manifest("s_1").await.expect_err("no host");
    assert_eq!(error.code, "TOOL_HOST_UNAVAILABLE");
    assert!(!error.message.contains("super-secret-token"));

    let (_, outcome) = collect(client.execute(call("c1"), Cancellation::new())).await;
    let error = outcome.expect_err("no host");
    assert_eq!(error.code, "TOOL_HOST_UNAVAILABLE");
    assert!(!error.message.contains("super-secret-token"));
}

#[tokio::test]
async fn a_cancel_before_dispatch_never_reaches_the_host() {
    let host = TestHost::start(handler(|_request, mut stream| async move {
        respond_json(&mut stream, 200, &json!({ "ok": true })).await;
    }))
    .await;

    let cancel = Cancellation::new();
    cancel.cancel();
    let (_, outcome) = collect(client(&host).execute(call("c1"), cancel)).await;
    let error = outcome.expect_err("cancelled");
    assert_eq!(error.code, "REQUEST_ABORTED");
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(host.request_count(), 0);
}

#[tokio::test]
async fn a_deadline_reports_outcome_unknown_and_cancels() {
    let host = TestHost::start(handler(|request, mut stream| async move {
        if request.path() == "/v1/cancel" {
            cancel_handler(&mut stream, &request.json()).await;
            return;
        }
        begin_ndjson(&mut stream).await;
        write_event(&mut stream, &progress_event("req-c1", "working")).await;
        tokio::time::sleep(Duration::from_secs(5)).await;
    }))
    .await;

    let mut invocation = call("c1");
    invocation.deadline = Some(Duration::from_millis(500));
    let (progress, outcome) = collect(client(&host).execute(invocation, Cancellation::new())).await;
    assert_eq!(progress.len(), 1);
    let error = outcome.expect_err("deadline");
    assert_eq!(error.code, "TOOL_OUTCOME_UNKNOWN");
    assert!(error.message.contains("may have run"));

    let requests = host
        .wait_for_requests(|requests| {
            requests
                .iter()
                .any(|request| request.path() == "/v1/cancel")
        })
        .await;
    let cancel = requests
        .iter()
        .find(|request| request.path() == "/v1/cancel")
        .expect("cancel request");
    assert_eq!(cancel.json()["requestId"], "req-c1");
    assert_eq!(
        requests
            .iter()
            .filter(|request| request.path() == "/v1/execute")
            .count(),
        1,
        "a timed-out call must never be retried automatically"
    );
}

#[tokio::test]
async fn heartbeats_reset_the_idle_window_of_a_liveness_governed_call() {
    let host = TestHost::start(handler(|request, mut stream| async move {
        if request.path() == "/v1/cancel" {
            cancel_handler(&mut stream, &request.json()).await;
            return;
        }
        begin_ndjson(&mut stream).await;
        
        
        for _ in 0..6 {
            write_event(
                &mut stream,
                &json!({ "type": "heartbeat", "requestId": "req-c1" }),
            )
            .await;
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        write_event(
            &mut stream,
            &result_event("req-c1", json!({ "ok": true }), false),
        )
        .await;
        end_chunks(&mut stream).await;
    }))
    .await;

    let mut invocation = call("c1");
    invocation.deadline = None;
    invocation.idle_timeout = Some(Duration::from_millis(200));
    let (progress, outcome) = collect(client(&host).execute(invocation, Cancellation::new())).await;
    assert!(progress.is_empty(), "heartbeats never surface as progress");
    assert_eq!(
        outcome.expect("liveness-governed result").result,
        json!({ "ok": true })
    );
}

#[tokio::test]
async fn silence_after_a_heartbeat_fails_a_liveness_governed_call() {
    let host = TestHost::start(handler(|request, mut stream| async move {
        if request.path() == "/v1/cancel" {
            cancel_handler(&mut stream, &request.json()).await;
            return;
        }
        begin_ndjson(&mut stream).await;
        write_event(
            &mut stream,
            &json!({ "type": "heartbeat", "requestId": "req-c1" }),
        )
        .await;
        tokio::time::sleep(Duration::from_secs(5)).await;
    }))
    .await;

    let mut invocation = call("c1");
    invocation.deadline = None;
    invocation.idle_timeout = Some(Duration::from_millis(200));
    let (progress, outcome) = collect(client(&host).execute(invocation, Cancellation::new())).await;
    assert!(progress.is_empty());
    let error = outcome.expect_err("silent call");
    assert_eq!(error.code, "TOOL_OUTCOME_UNKNOWN");
    assert!(error.message.contains("made no progress"));

    host.wait_for_requests(|requests| {
        requests
            .iter()
            .any(|request| request.path() == "/v1/cancel")
    })
    .await;
}

#[tokio::test]
async fn cancellation_during_a_stream_sends_cancel_and_ends_aborted() {
    let host = TestHost::start(handler(|request, mut stream| async move {
        if request.path() == "/v1/cancel" {
            cancel_handler(&mut stream, &request.json()).await;
            return;
        }
        begin_ndjson(&mut stream).await;
        write_event(&mut stream, &progress_event("req-c1", "working")).await;
        tokio::time::sleep(Duration::from_secs(5)).await;
    }))
    .await;

    let cancel = Cancellation::new();
    let mut stream = client(&host).execute(call("c1"), cancel.clone());
    let first = tokio::time::timeout(Duration::from_secs(2), stream.next())
        .await
        .expect("first event")
        .expect("stream");
    assert!(matches!(first, RpcToolEvent::Progress(_)));

    cancel.cancel();
    let end = tokio::time::timeout(Duration::from_secs(2), stream.next())
        .await
        .expect("terminal event")
        .expect("stream");
    match end {
        RpcToolEvent::Finished(Err(error)) => assert_eq!(error.code, "REQUEST_ABORTED"),
        other => panic!("expected REQUEST_ABORTED, got {other:?}"),
    }
    assert!(stream.next().await.is_none(), "the stream must end");

    let requests = host
        .wait_for_requests(|requests| {
            requests
                .iter()
                .any(|request| request.path() == "/v1/cancel")
        })
        .await;
    assert_eq!(
        requests
            .iter()
            .filter(|r| r.path() == "/v1/execute")
            .count(),
        1
    );
}

#[tokio::test]
async fn an_oversized_response_fails_without_retry() {
    let host = TestHost::start(handler(|_request, mut stream| async move {
        begin_ndjson(&mut stream).await;
        write_event(
            &mut stream,
            &json!({
                "type": "progress",
                "requestId": "req-c1",
                "progress": { "message": "x".repeat(4096) }
            }),
        )
        .await;
        end_chunks(&mut stream).await;
    }))
    .await;

    let bounded =
        UdsRpcToolClient::new(host_config(&host).with_max_response_bytes(256)).expect("client");
    let (_, outcome) = collect(bounded.execute(call("c1"), Cancellation::new())).await;
    let error = outcome.expect_err("oversized response");
    assert_eq!(error.code, "TOOL_RESPONSE_TOO_LARGE");
    assert_eq!(host.execute_requests().len(), 1);
}

#[tokio::test]
async fn a_disconnect_before_the_terminal_event_is_outcome_unknown() {
    let host = TestHost::start(handler(|_request, mut stream| async move {
        begin_ndjson(&mut stream).await;
        write_event(&mut stream, &progress_event("req-c1", "half")).await;
        
    }))
    .await;

    let (progress, outcome) = collect(client(&host).execute(call("c1"), Cancellation::new())).await;
    assert_eq!(progress.len(), 1);
    let error = outcome.expect_err("truncated stream");
    assert_eq!(error.code, "TOOL_OUTCOME_UNKNOWN");
}

#[tokio::test]
async fn a_malformed_stream_is_a_protocol_failure() {
    let host = TestHost::start(handler(|_request, mut stream| async move {
        begin_ndjson(&mut stream).await;
        write_chunk(&mut stream, b"this is not an event\n").await;
        end_chunks(&mut stream).await;
    }))
    .await;

    let (_, outcome) = collect(client(&host).execute(call("c1"), Cancellation::new())).await;
    let error = outcome.expect_err("malformed stream");
    assert_eq!(error.code, "TOOL_HOST_FAILED");
}

#[tokio::test]
async fn a_completed_call_is_replayed_without_a_second_execute() {
    let host = TestHost::start(handler(|_request, mut stream| async move {
        begin_ndjson(&mut stream).await;
        write_event(
            &mut stream,
            &result_event("req-dup", json!({ "clicked": true }), false),
        )
        .await;
        end_chunks(&mut stream).await;
    }))
    .await;

    let client = client(&host);
    let (_, first) = collect(client.execute(call("dup"), Cancellation::new())).await;
    assert_eq!(
        first.expect("first result").result,
        json!({ "clicked": true })
    );

    let (_, second) = collect(client.execute(call("dup"), Cancellation::new())).await;
    assert_eq!(
        second.expect("replayed result").result,
        json!({ "clicked": true })
    );
    assert_eq!(
        host.execute_requests().len(),
        1,
        "the recorded outcome must be replayed, not executed again"
    );
}

#[tokio::test]
async fn a_duplicate_in_flight_call_is_refused_locally() {
    let host = TestHost::start(handler(|request, mut stream| async move {
        if request.path() == "/v1/cancel" {
            cancel_handler(&mut stream, &request.json()).await;
            return;
        }
        begin_ndjson(&mut stream).await;
        write_event(&mut stream, &progress_event("req-same", "working")).await;
        tokio::time::sleep(Duration::from_secs(5)).await;
    }))
    .await;

    let client = client(&host);
    let mut first = client.execute(call("same"), Cancellation::new());
    let event = tokio::time::timeout(Duration::from_secs(2), first.next())
        .await
        .expect("first event")
        .expect("stream");
    assert!(matches!(event, RpcToolEvent::Progress(_)));

    let (_, outcome) = collect(client.execute(call("same"), Cancellation::new())).await;
    let error = outcome.expect_err("duplicate");
    assert_eq!(error.code, "REQUEST_IN_PROGRESS");
    assert_eq!(host.execute_requests().len(), 1);
    drop(first);
}

#[tokio::test]
async fn every_request_carries_the_bearer_token_and_no_body_for_get() {
    let host = TestHost::start(handler(|_request, mut stream| async move {
        respond_json(&mut stream, 200, &json!({ "ok": true, "tools": [] })).await;
    }))
    .await;

    client(&host).manifest("s_1").await.expect("manifest");
    let request = &host.requests()[0];
    assert_eq!(request.header("authorization"), Some("Bearer test-token"));
    assert!(request.body.is_empty());
    assert_eq!(request.header("connection"), Some("close"));
}
