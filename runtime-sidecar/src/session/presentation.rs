use crate::agent::runner::{CompletionReview, ContextToolCall};
use reqwest::{Client, Url, redirect::Policy};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::Value;
use std::time::Duration;

pub(super) struct PresentationGateway {
    client: Client,
    endpoint: Url,
    token: String,
}

#[derive(Deserialize)]
pub(super) struct PresentationReview {
    #[serde(flatten)]
    pub(super) completion: CompletionReview,
    pub(super) presentation: Option<Value>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PresentationRequest<'a> {
    session_id: &'a str,
    run_id: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    content: Option<&'a str>,
}

impl PresentationGateway {
    pub(super) fn from_env() -> Option<Self> {
        let origin = std::env::var("SYNAX_TOOL_HOST_GATEWAY_URL").ok()?;
        let token = std::env::var("SYNAX_TOOL_HOST_GATEWAY_TOKEN").ok()?;
        let endpoint = Url::parse(&origin)
            .ok()?
            .join("/gateway/presentation")
            .ok()?;
        let client = Client::builder()
            .no_proxy()
            .redirect(Policy::none())
            .timeout(Duration::from_secs(10))
            .build()
            .ok()?;
        Some(Self {
            client,
            endpoint,
            token,
        })
    }

    pub(super) async fn prepare(
        &self,
        session_id: &str,
        run_id: &str,
    ) -> Result<Vec<ContextToolCall>, String> {
        self.request(PresentationRequest {
            session_id,
            run_id,
            content: None,
        })
        .await
    }

    pub(super) async fn review(
        &self,
        session_id: &str,
        run_id: &str,
        content: &str,
    ) -> Result<PresentationReview, String> {
        self.request(PresentationRequest {
            session_id,
            run_id,
            content: Some(content),
        })
        .await
    }

    async fn request<T: DeserializeOwned>(
        &self,
        body: PresentationRequest<'_>,
    ) -> Result<T, String> {
        let response = self
            .client
            .post(self.endpoint.clone())
            .bearer_auth(&self.token)
            .json(&body)
            .send()
            .await
            .map_err(|_| "Could not reach the presentation gateway".to_owned())?;
        if !response.status().is_success() {
            return Err(format!(
                "The presentation gateway returned {}",
                response.status()
            ));
        }
        response
            .json()
            .await
            .map_err(|_| "The presentation gateway returned an invalid response".to_owned())
    }
}
