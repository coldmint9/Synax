use super::{Error, contract::ProviderRequest};
use crate::runtime::resources::{self, ResourceGuard, ResourceRequest};
use futures_util::{StreamExt, stream::BoxStream};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::time::Duration;


pub(super) fn schedule(
    input: ProviderRequest,
    create: impl FnOnce(ProviderRequest) -> BoxStream<'static, Result<Value, Error>> + Send + 'static,
) -> BoxStream<'static, Result<Value, Error>> {
    Box::pin(async_stream::try_stream! {
        let scheduler = resources::shared();
        let id = uuid::Uuid::new_v4().to_string();
        let session = input.cache_policy["sessionId"].as_str().unwrap_or("background").to_owned();
        let root = input.cache_policy["rootSessionId"].as_str().unwrap_or(&session).to_owned();
        let mut credentials: Vec<_> = input.headers.iter().collect(); credentials.sort();
        let key_bytes = serde_json::to_vec(&(&input.provider_id, &input.base_url, &input.api_key, credentials))?;
        let key = format!("{:x}", Sha256::digest(key_bytes));
        let background = input.purpose.as_deref() == Some("session-title");
        
        let configured_total_ms = std::env::var("SYNAX_PROVIDER_REQUEST_TIMEOUT_MS")
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .filter(|v| (1_000..=86_400_000).contains(v));
        let timeout_ms = configured_total_ms.unwrap_or(1_800_000);
        let timeout_ms = if background { timeout_ms.min(20_000) } else { timeout_ms };
        let stream_deadline_ms = if background { Some(timeout_ms) } else { configured_total_ms };
        let request = ResourceRequest { id: id.clone(), resource: format!("provider:{key}"), session_id: session,
            root_session_id: root, owner_id: format!("rust:{id}"), run_id: id.clone(), epoch: "rust".into(),
            expires_at: resources::now_ms() + if background { 2_000 } else { 300_000 }, timeout_ms, background };
        let _guard = ResourceGuard { scheduler: scheduler.clone(), request: request.clone() };
        let mut status = scheduler.request(request.clone()).map_err(|e| -> Error { e.into() })?;
        if status.state == "queued" { yield json!({"type":"execution-status","phase":"queued_resources","resource":"provider","queuedAt":status.queued_at}); }
        while status.state == "queued" {
            status = scheduler.wait(request.clone(), 300_000).await.map_err(|e| -> Error { e.into() })?;
        }
        if status.state != "running" { Err::<(), Error>(format!("provider resource admission: {}", status.state).into())?; }
        yield json!({"type":"execution-status","phase":"waiting_model","resource":"provider","queuedAt":status.queued_at,"startedAt":status.started_at,"deadline":status.deadline});
        let mut events = create(input);
        let deadline = async move {
            match stream_deadline_ms {
                Some(ms) => tokio::time::sleep(Duration::from_millis(ms)).await,
                
                None => std::future::pending::<()>().await,
            }
        };
        tokio::pin!(deadline);
        let mut heartbeat = tokio::time::interval(Duration::from_secs(10));
        loop {
            let event = tokio::select! {
                _ = &mut deadline => Some(Err::<Option<Value>, Error>("provider request total deadline exceeded".into())),
                _ = heartbeat.tick() => Some(scheduler.request(request.clone()).map(|_| None).map_err(|e| -> Error { e.into() })),
                event = events.next() => event.map(|e| e.map(Some)),
            };
            let Some(event) = event else { break };
            if let Some(value) = event? { yield value; }
        }
    })
}
