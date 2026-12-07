













use parking_lot::Mutex;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tokio::sync::Mutex as AsyncMutex;

use super::rpc::{RpcReleaseOutcome, RpcSessionScope};
use super::{RpcToolClient, ToolError};


pub(crate) struct ToolHostSessions {
    client: Arc<dyn RpcToolClient>,
    slots: Mutex<HashMap<String, Arc<SessionSlot>>>,
    
    
    idle_release: Duration,
}




pub(crate) const DEFAULT_TOOL_HOST_IDLE_RELEASE: Duration = Duration::from_secs(30 * 60);






#[derive(Debug, Clone)]
pub(crate) struct ToolHostScope {
    manifest: Arc<HashSet<String>>,
    generation: u64,
}

impl ToolHostScope {
    
    pub(crate) fn exposes(&self, tool: &str) -> bool {
        self.manifest.contains(tool)
    }

    pub(crate) fn generation(&self) -> u64 {
        self.generation
    }

    
    
    
    
    pub(crate) fn error_invalidates_scope(code: &str) -> bool {
        matches!(
            code,
            "SESSION_NOT_FOUND"
                | "SESSION_RELEASED"
                | "TOOL_HOST_UNAVAILABLE"
                | "TOOL_OUTCOME_UNKNOWN"
                | "TOOL_HOST_FAILED"
        )
    }
}

impl ToolHostSessions {
    pub(crate) fn new(client: Arc<dyn RpcToolClient>) -> Self {
        Self {
            client,
            slots: Mutex::new(HashMap::new()),
            idle_release: DEFAULT_TOOL_HOST_IDLE_RELEASE,
        }
    }

    
    #[cfg(test)]
    pub(crate) fn with_idle_release(mut self, idle: Duration) -> Self {
        self.idle_release = idle;
        self
    }

    
    pub(crate) fn idle_release(&self) -> Duration {
        self.idle_release
    }

    
    
    
    
    
    
    pub(crate) async fn admit_extra(&self, session_id: &str, tool: &str) {
        let slot = self.slot(session_id);
        let mut state = slot.state.lock().await;
        if !state.extras.iter().any(|name| name == tool) {
            state.extras.push(tool.to_owned());
        }
    }

    
    
    
    
    
    
    pub(crate) async fn ensure(
        &self,
        session_id: &str,
        workspace_root: &Path,
        read_only: bool,
        unrestricted: bool,
        allowed_tools: Vec<String>,
    ) -> Result<ToolHostScope, ToolError> {
        let slot = self.slot(session_id);
        let mut state = slot.state.lock().await;
        let mut allowed_tools = allowed_tools;
        for extra in &state.extras {
            if !allowed_tools.iter().any(|name| name == extra) {
                allowed_tools.push(extra.clone());
            }
        }
        allowed_tools.sort();
        allowed_tools.dedup();
        if let Some(ensured) = &mut state.ensured
            && ensured.workspace_root == workspace_root
            && ensured.allowed_tools == allowed_tools
            && ensured.read_only == read_only
            && ensured.unrestricted == unrestricted
        {
            let generation = slot.bump_generation();
            ensured.generation = generation;
            if let Some(manifest) = &ensured.manifest {
                return Ok(ToolHostScope {
                    manifest: Arc::clone(manifest),
                    generation,
                });
            }
            
            let manifest = self.read_manifest(session_id).await?;
            ensured.manifest = Some(Arc::clone(&manifest));
            return Ok(ToolHostScope {
                manifest,
                generation,
            });
        }
        let scope = RpcSessionScope {
            session_id: session_id.to_owned(),
            workspace_root: workspace_root.to_owned(),
            allowed_tools: allowed_tools.clone(),
            read_only,
            unrestricted,
            
            limits: Some(RpcSessionScope::default_limits()),
        };
        self.client.ensure(&scope).await?;
        
        let generation = slot.bump_generation();
        state.ensured = Some(EnsuredScope {
            workspace_root: workspace_root.to_owned(),
            allowed_tools,
            read_only,
            unrestricted,
            manifest: None,
            generation,
        });
        let manifest = self.read_manifest(session_id).await?;
        if let Some(ensured) = &mut state.ensured
            && ensured.generation == generation
        {
            ensured.manifest = Some(Arc::clone(&manifest));
        }
        Ok(ToolHostScope {
            manifest,
            generation,
        })
    }

    
    async fn read_manifest(&self, session_id: &str) -> Result<Arc<HashSet<String>>, ToolError> {
        let descriptors = self.client.manifest(session_id).await?;
        Ok(Arc::new(
            descriptors
                .into_iter()
                .map(|descriptor| descriptor.name)
                .collect::<HashSet<_>>(),
        ))
    }

    /// Read the acquisition identity without waiting for a host request.
    pub(crate) fn generation_snapshot(&self, session_id: &str) -> Option<u64> {
        let slot = self.slots.lock().get(session_id).cloned()?;
        let generation = slot.generation.load(Ordering::SeqCst);
        (generation > 0).then_some(generation)
    }

    
    
    
    
    
    pub(crate) async fn generation(&self, session_id: &str) -> Option<u64> {
        let slot = self.slots.lock().get(session_id).cloned()?;
        let state = slot.state.lock().await;
        state.ensured.as_ref().map(|ensured| ensured.generation)
    }

    
    
    
    
    
    
    pub(crate) async fn release_if_unchanged(
        &self,
        session_id: &str,
        generation: u64,
    ) -> Result<RpcReleaseOutcome, ToolError> {
        let Some(slot) = self.slots.lock().get(session_id).cloned() else {
            return Ok(RpcReleaseOutcome::default());
        };
        let mut state = slot.state.lock().await;
        let current = state.ensured.as_ref().map(|ensured| ensured.generation);
        if current != Some(generation) {
            return Ok(RpcReleaseOutcome::default());
        }
        let outcome = self.client.release(session_id).await;
        
        state.ensured = None;
        outcome
    }

    
    
    
    
    
    
    
    pub(crate) async fn invalidate_if_unchanged(&self, session_id: &str, generation: u64) {
        let Some(slot) = self.slots.lock().get(session_id).cloned() else {
            return;
        };
        let mut state = slot.state.lock().await;
        if state
            .ensured
            .as_ref()
            .is_some_and(|ensured| ensured.generation == generation)
        {
            state.ensured = None;
        }
    }

    fn slot(&self, session_id: &str) -> Arc<SessionSlot> {
        let mut slots = self.slots.lock();
        slots
            .entry(session_id.to_owned())
            .or_insert_with(|| Arc::new(SessionSlot::default()))
            .clone()
    }
}

impl std::fmt::Debug for ToolHostSessions {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("ToolHostSessions")
            .field("sessions", &self.slots.lock().len())
            .finish_non_exhaustive()
    }
}

struct SessionSlot {
    state: AsyncMutex<SlotState>,
    
    generation: AtomicU64,
}

impl Default for SessionSlot {
    fn default() -> Self {
        Self {
            state: AsyncMutex::new(SlotState::default()),
            generation: AtomicU64::new(0),
        }
    }
}

impl SessionSlot {
    fn bump_generation(&self) -> u64 {
        self.generation.fetch_add(1, Ordering::SeqCst) + 1
    }
}

#[derive(Default)]
struct SlotState {
    ensured: Option<EnsuredScope>,
    
    
    
    
    extras: Vec<String>,
}

struct EnsuredScope {
    workspace_root: PathBuf,
    
    
    allowed_tools: Vec<String>,
    
    
    read_only: bool,
    
    
    unrestricted: bool,
    
    
    manifest: Option<Arc<HashSet<String>>>,
    generation: u64,
}

#[cfg(test)]
mod tests {
    use super::super::{BoxRpcFuture, Cancellation, RpcEnsureOutcome, RpcToolCall, RpcToolStream};
    use super::*;
    use crate::session::contracts::{ToolDescriptor, ToolRoute};
    use crate::session::tools::rpc::RpcSessionLimits;
    use std::sync::atomic::AtomicUsize;

    #[derive(Default)]
    struct FakeClient {
        ensures: AtomicUsize,
        manifests: AtomicUsize,
        releases: AtomicUsize,
        
        failing_manifests: AtomicUsize,
        
        scopes: Mutex<Vec<(String, bool, Option<RpcSessionLimits>, Vec<String>, bool)>>,
        tools: Vec<String>,
    }

    impl RpcToolClient for FakeClient {
        fn execute(&self, _call: RpcToolCall, _cancel: Cancellation) -> RpcToolStream {
            Box::pin(futures_util::stream::empty())
        }

        fn manifest<'a>(&'a self, _session_id: &'a str) -> BoxRpcFuture<'a, Vec<ToolDescriptor>> {
            self.manifests.fetch_add(1, Ordering::SeqCst);
            if self.failing_manifests.load(Ordering::SeqCst) > 0 {
                self.failing_manifests.fetch_sub(1, Ordering::SeqCst);
                return Box::pin(async {
                    Err(ToolError::new(
                        "TOOL_HOST_UNAVAILABLE",
                        "manifest unavailable",
                    ))
                });
            }
            let tools = self
                .tools
                .iter()
                .map(|name| ToolDescriptor {
                    name: name.clone(),
                    description: name.clone(),
                    input_schema: serde_json::json!({"type": "object"}),
                    model_schema: serde_json::Value::Null,
                    route: ToolRoute::Rpc,
                    category: None,
                    mutability: None,
                    idle_timeout_ms: None,
                })
                .collect::<Vec<_>>();
            Box::pin(async move { Ok(tools) })
        }

        fn ensure<'a>(&'a self, scope: &'a RpcSessionScope) -> BoxRpcFuture<'a, RpcEnsureOutcome> {
            self.ensures.fetch_add(1, Ordering::SeqCst);
            self.scopes.lock().push((
                scope.session_id.clone(),
                scope.read_only,
                scope.limits,
                scope.allowed_tools.clone(),
                scope.unrestricted,
            ));
            Box::pin(async { Ok(RpcEnsureOutcome { created: true }) })
        }

        fn release<'a>(&'a self, _session_id: &'a str) -> BoxRpcFuture<'a, RpcReleaseOutcome> {
            self.releases.fetch_add(1, Ordering::SeqCst);
            Box::pin(async {
                Ok(RpcReleaseOutcome {
                    released: true,
                    cancelled: Vec::new(),
                    errors: Vec::new(),
                })
            })
        }
    }

    fn client(tools: &[&str]) -> (Arc<FakeClient>, ToolHostSessions) {
        let fake = Arc::new(FakeClient {
            tools: tools.iter().map(|name| (*name).to_owned()).collect(),
            ..FakeClient::default()
        });
        let client: Arc<dyn RpcToolClient> = fake.clone();
        (fake, ToolHostSessions::new(client))
    }

    fn workspace() -> PathBuf {
        PathBuf::from("/tmp/workspace")
    }

    #[tokio::test]
    async fn an_admitted_extra_is_reused_by_a_declaration_only_ensure() {
        let (fake, sessions) = client(&["file.read", "mcp.demo.run"]);
        sessions.admit_extra("s_1", "mcp.demo.run").await;
        let first = sessions
            .ensure("s_1", &workspace(), false, false, vec!["file.read".into()])
            .await
            .expect("ensure");
        assert!(first.exposes("mcp.demo.run"));
        
        
        let second = sessions
            .ensure("s_1", &workspace(), false, false, vec!["file.read".into()])
            .await
            .expect("ensure");
        assert!(second.exposes("mcp.demo.run"));
        assert_eq!(fake.ensures.load(Ordering::SeqCst), 1);
        assert_eq!(
            fake.scopes.lock()[0].3,
            vec!["file.read".to_owned(), "mcp.demo.run".to_owned()]
        );
    }

    #[tokio::test]
    async fn an_unchanged_scope_ensures_and_reads_the_manifest_once() {
        let (fake, sessions) = client(&["file.read", "rg"]);
        let first = sessions
            .ensure(
                "s_1",
                &workspace(),
                false,
                false,
                vec!["file.read".into(), "rg".into()],
            )
            .await
            .expect("ensure");
        assert!(first.exposes("file.read"));
        assert!(first.exposes("rg"));
        
        let second = sessions
            .ensure(
                "s_1",
                &workspace(),
                false,
                false,
                vec!["rg".into(), "file.read".into()],
            )
            .await
            .expect("reuse");
        assert!(second.generation() > first.generation());
        assert_eq!(fake.ensures.load(Ordering::SeqCst), 1);
        assert_eq!(fake.manifests.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn a_changed_scope_re_ensures_the_session() {
        let (fake, sessions) = client(&["file.read", "rg"]);
        sessions
            .ensure("s_1", &workspace(), false, false, vec!["file.read".into()])
            .await
            .expect("first scope");
        sessions
            .ensure("s_1", &workspace(), false, false, vec!["rg".into()])
            .await
            .expect("second scope");
        assert_eq!(fake.ensures.load(Ordering::SeqCst), 2);
        assert_eq!(fake.manifests.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn a_changed_unrestricted_tier_re_ensures_the_session() {
        let (fake, sessions) = client(&["file.read"]);
        sessions
            .ensure("s_1", &workspace(), false, false, vec!["file.read".into()])
            .await
            .expect("bounded scope");
        sessions
            .ensure("s_1", &workspace(), false, true, vec!["file.read".into()])
            .await
            .expect("unrestricted scope");
        assert_eq!(fake.ensures.load(Ordering::SeqCst), 2);
        assert!(!fake.scopes.lock()[0].4);
        assert!(fake.scopes.lock()[1].4);
    }

    #[tokio::test]
    async fn releasing_an_unsured_or_stale_generation_does_nothing() {
        let (fake, sessions) = client(&["file.read"]);
        let outcome = sessions
            .release_if_unchanged("s_1", 1)
            .await
            .expect("no scope");
        assert!(!outcome.released);
        assert_eq!(fake.releases.load(Ordering::SeqCst), 0);

        sessions
            .ensure("s_1", &workspace(), false, false, vec!["file.read".into()])
            .await
            .expect("ensure");
        let generation = sessions.generation("s_1").await.expect("live scope");
        let outcome = sessions
            .release_if_unchanged("s_1", generation - 1)
            .await
            .expect("stale generation");
        assert!(!outcome.released);
        assert_eq!(fake.releases.load(Ordering::SeqCst), 0);
        assert_eq!(sessions.generation("s_1").await, Some(generation));
    }

    #[tokio::test]
    async fn a_newer_run_keeps_the_scope_an_older_run_meant_to_release() {
        let (fake, sessions) = client(&["file.read"]);
        sessions
            .ensure("s_1", &workspace(), false, false, vec!["file.read".into()])
            .await
            .expect("first run");
        let old_generation = sessions.generation("s_1").await.expect("live scope");
        
        sessions
            .ensure("s_1", &workspace(), false, false, vec!["file.read".into()])
            .await
            .expect("second run");
        let outcome = sessions
            .release_if_unchanged("s_1", old_generation)
            .await
            .expect("stale release");
        assert!(!outcome.released);
        assert_eq!(fake.releases.load(Ordering::SeqCst), 0);
        assert!(sessions.generation("s_1").await.is_some());
    }

    #[tokio::test]
    async fn the_matching_generation_releases_the_scope_once() {
        let (fake, sessions) = client(&["file.read"]);
        sessions
            .ensure("s_1", &workspace(), false, false, vec!["file.read".into()])
            .await
            .expect("ensure");
        let generation = sessions.generation("s_1").await.expect("live scope");
        let outcome = sessions
            .release_if_unchanged("s_1", generation)
            .await
            .expect("release");
        assert!(outcome.released);
        assert_eq!(fake.releases.load(Ordering::SeqCst), 1);
        assert_eq!(sessions.generation("s_1").await, None);
        assert!(
            !sessions
                .release_if_unchanged("s_1", generation)
                .await
                .expect("idempotent")
                .released
        );
        assert_eq!(fake.releases.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn an_invalidated_scope_is_re_ensured_by_the_next_call() {
        let (fake, sessions) = client(&["file.read"]);
        let scope = sessions
            .ensure("s_1", &workspace(), false, false, vec!["file.read".into()])
            .await
            .expect("ensure");
        sessions
            .invalidate_if_unchanged("s_1", scope.generation())
            .await;
        assert_eq!(sessions.generation("s_1").await, None);
        let again = sessions
            .ensure("s_1", &workspace(), false, false, vec!["file.read".into()])
            .await
            .expect("re-ensure");
        assert!(again.exposes("file.read"));
        assert_eq!(fake.ensures.load(Ordering::SeqCst), 2);
        assert_eq!(fake.manifests.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn a_stale_invalidation_does_not_clear_a_newer_scope() {
        let (_, sessions) = client(&["file.read"]);
        let first = sessions
            .ensure("s_1", &workspace(), false, false, vec!["file.read".into()])
            .await
            .expect("first acquisition");
        let second = sessions
            .ensure("s_1", &workspace(), false, false, vec!["file.read".into()])
            .await
            .expect("second acquisition");
        sessions
            .invalidate_if_unchanged("s_1", first.generation())
            .await;
        assert_eq!(
            sessions.generation("s_1").await,
            Some(second.generation()),
            "an older acquisition must not invalidate a newer one"
        );
    }

    #[tokio::test]
    async fn the_access_mode_is_part_of_the_scope() {
        let (fake, sessions) = client(&["file.read"]);
        sessions
            .ensure("s_1", &workspace(), false, false, vec!["file.read".into()])
            .await
            .expect("write scope");
        sessions
            .ensure("s_1", &workspace(), true, false, vec!["file.read".into()])
            .await
            .expect("read scope");
        assert_eq!(fake.ensures.load(Ordering::SeqCst), 2);
        assert!(fake.scopes.lock()[1].1);
    }

    #[tokio::test]
    async fn ensure_declares_the_call_bound_the_tools_allow() {
        let (fake, sessions) = client(&["bash"]);
        sessions
            .ensure("s_1", &workspace(), false, false, vec!["bash".into()])
            .await
            .expect("ensure");
        let scopes = fake.scopes.lock();
        assert_eq!(
            scopes[0].2.and_then(|limits| limits.deadline_ms),
            Some(
                u64::try_from(super::super::rpc::RPC_TOOL_CALL_DEADLINE.as_millis()).expect("fits")
            ),
            "without a declared bound the host falls back to a shorter default and kills a legal call"
        );
    }

    #[tokio::test]
    async fn a_failed_manifest_still_leaves_a_releasable_scope() {
        let (fake, sessions) = client(&["file.read"]);
        fake.failing_manifests.store(1, Ordering::SeqCst);
        let error = sessions
            .ensure("s_1", &workspace(), false, false, vec!["file.read".into()])
            .await
            .expect_err("manifest unavailable");
        assert_eq!(error.code, "TOOL_HOST_UNAVAILABLE");
        assert_eq!(fake.ensures.load(Ordering::SeqCst), 1);
        let generation = sessions.generation("s_1").await.expect("scope recorded");
        let released = sessions
            .release_if_unchanged("s_1", generation)
            .await
            .expect("release");
        assert!(released.released);
        assert_eq!(fake.releases.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn the_next_ensure_retries_only_the_manifest() {
        let (fake, sessions) = client(&["file.read"]);
        fake.failing_manifests.store(1, Ordering::SeqCst);
        sessions
            .ensure("s_1", &workspace(), false, false, vec!["file.read".into()])
            .await
            .expect_err("manifest unavailable");
        let scope = sessions
            .ensure("s_1", &workspace(), false, false, vec!["file.read".into()])
            .await
            .expect("manifest retry");
        assert!(scope.exposes("file.read"));
        assert_eq!(fake.ensures.load(Ordering::SeqCst), 1);
        assert_eq!(fake.manifests.load(Ordering::SeqCst), 2);
    }
}
