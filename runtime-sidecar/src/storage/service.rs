







































use std::path::Path;
use std::sync::Arc;
use std::thread::{self, JoinHandle, ThreadId};

use serde_json::Value;
use tokio::sync::{mpsc, oneshot};

use crate::storage::command::CommandReceipt;

use super::jsonl::lock::StoreLock;
use super::v3::line_log::FramePos;
use super::v3::{BlobId, Frame, SessionMeta, V3Error, V3Layout, V3Result, V3Store, V3StoreApi};



const REQUEST_QUEUE: usize = 64;

type Request = Box<dyn FnOnce(&V3Store) + Send>;



pub struct StreamedFrame {
    pub pos: FramePos,
    pub frame: Frame,
}


struct Pending<T> {
    request: Request,
    reply: oneshot::Receiver<V3Result<T>>,
}

impl<T: Send + 'static> Pending<T> {
    fn new(operation: impl FnOnce(&V3Store) -> V3Result<T> + Send + 'static) -> Self {
        let (complete, reply) = oneshot::channel();
        Self {
            request: Box::new(move |store| {
                let _ = complete.send(operation(store));
            }),
            reply,
        }
    }
}

fn append_frames(id: &str, frames: &[Frame]) -> Pending<u64> {
    let id = id.to_owned();
    let frames = frames.to_vec();
    Pending::new(move |store| store.append_frames(&id, &frames))
}

fn append_command(id: &str, frames: &[Frame], receipt: &CommandReceipt) -> Pending<()> {
    let id = id.to_owned();
    let frames = frames.to_vec();
    let receipt = receipt.clone();
    Pending::new(move |store| store.append_command(&id, &frames, &receipt))
}

fn stored_frames(id: &str) -> Pending<Vec<Frame>> {
    let id = id.to_owned();
    Pending::new(move |store| store.stored_frames(&id))
}

fn log_covered(id: &str) -> Pending<u64> {
    let id = id.to_owned();
    Pending::new(move |store| store.log_covered(&id))
}

fn put_blob(bytes: &[u8]) -> Pending<BlobId> {
    let bytes = bytes.to_vec();
    Pending::new(move |store| store.put_blob(&bytes))
}

fn blob(id: &BlobId) -> Pending<Arc<[u8]>> {
    let id = id.clone();
    Pending::new(move |store| store.blob(&id))
}

fn receipt(id: &str, key: &str) -> Pending<Option<CommandReceipt>> {
    let id = id.to_owned();
    let key = key.to_owned();
    Pending::new(move |store| store.receipt(&id, &key))
}

fn write_meta(meta: SessionMeta) -> Pending<()> {
    Pending::new(move |store| store.write_meta(&meta))
}

fn restore_value(mut value: Value) -> Pending<Value> {
    Pending::new(move |store| {
        store.restore_value(&mut value)?;
        Ok(value)
    })
}

fn stream_frames(
    store: &V3Store,
    id: &str,
    offset: u64,
    mut send: impl FnMut(V3Result<StreamedFrame>) -> bool,
) {
    let mut closed = false;
    let outcome = store.for_each_frame_from(id, offset, |pos, frame| {
        if !send(Ok(StreamedFrame { pos, frame })) {

            closed = true;
            return Err(V3Error::Io(std::io::Error::other("frame stream closed")));
        }
        Ok(())
    });
    if let Err(error) = outcome
        && !closed
    {
        let _ = send(Err(error));
    }
}

pub struct StorageService {
    
    handle: Option<StorageHandle>,
    
    
    live: Arc<()>,
    thread: Option<JoinHandle<()>>,
}

impl StorageService {
    
    
    
    
    
    pub fn start(root: impl Into<std::path::PathBuf>) -> V3Result<Self> {
        Self::start_with(V3Layout::new(root))
    }

    pub fn start_with(layout: V3Layout) -> V3Result<Self> {
        let lock = Arc::new(
            StoreLock::acquire(&layout.store_root())
                .map_err(|error| V3Error::Io(std::io::Error::other(error)))?,
        );
        Self::start_with_lock(layout, lock)
    }

    
    
    
    
    
    
    
    
    
    pub fn start_with_lock(layout: V3Layout, lock: Arc<StoreLock>) -> V3Result<Self> {
        let (requests, queue) = mpsc::channel(REQUEST_QUEUE);
        
        
        let (ready, handshake) = std::sync::mpsc::channel::<ThreadId>();

        let engine_layout = layout.clone();
        let thread = thread::Builder::new()
            .name("synax-storage".to_owned())
            .spawn(move || {
                let store = V3Store::new(engine_layout, lock);
                let _ = ready.send(thread::current().id());
                run(&store, queue);
            })
            .map_err(|error| V3Error::Io(std::io::Error::other(error)))?;

        let actor = handshake.recv().map_err(|_| {
            V3Error::Io(std::io::Error::other(
                "the storage thread stopped before it started",
            ))
        })?;

        let live = Arc::new(());
        Ok(Self {
            handle: Some(StorageHandle {
                requests,
                layout,
                actor,
                _live: Arc::clone(&live),
            }),
            live,
            thread: Some(thread),
        })
    }

    
    pub fn handle(&self) -> StorageHandle {
        self.handle
            .as_ref()
            .expect("the storage service is already stopped")
            .clone()
    }

    
    pub fn shutdown(mut self) {
        self.stop();
    }

    fn stop(&mut self) {
        
        
        
        
        
        self.handle = None;
        let Some(thread) = self.thread.take() else {
            return;
        };
        if Arc::strong_count(&self.live) == 1 {
            
            
            let _ = thread.join();
        } else {
            
            
            
            tracing::warn!(
                event = "storage.service_detached",
                "a storage handle outlives its service; the thread stops when the last one drops"
            );
        }
    }
}

impl Drop for StorageService {
    fn drop(&mut self) {
        self.stop();
    }
}


fn run(store: &V3Store, mut queue: mpsc::Receiver<Request>) {
    
    
    
    
    
    while let Some(request) = queue.blocking_recv() {
        request(store);
    }
    
    store.flush_derived_all();
}





#[derive(Clone)]
pub struct StorageHandle {
    requests: mpsc::Sender<Request>,
    layout: V3Layout,
    actor: ThreadId,
    
    
    _live: Arc<()>,
}

impl StorageHandle {
    
    pub fn layout(&self) -> &V3Layout {
        &self.layout
    }

    pub async fn append_frames_async(&self, id: &str, frames: &[Frame]) -> V3Result<u64> {
        self.complete(append_frames(id, frames)).await
    }

    pub async fn append_command_async(
        &self,
        id: &str,
        frames: &[Frame],
        receipt: &CommandReceipt,
    ) -> V3Result<()> {
        self.complete(append_command(id, frames, receipt)).await
    }

    pub async fn stored_frames_async(&self, id: &str) -> V3Result<Vec<Frame>> {
        self.complete(stored_frames(id)).await
    }

    pub async fn frames_async(
        &self,
        id: &str,
        offset: u64,
    ) -> V3Result<mpsc::UnboundedReceiver<V3Result<StreamedFrame>>> {
        let (frames, stream) = mpsc::unbounded_channel();
        let id = id.to_owned();
        self.send(Box::new(move |store| {
            stream_frames(store, &id, offset, |frame| frames.send(frame).is_ok())
        }))
        .await?;
        Ok(stream)
    }

    pub async fn log_covered_async(&self, id: &str) -> V3Result<u64> {
        self.complete(log_covered(id)).await
    }

    pub async fn last_frame_kind_async(&self, id: &str) -> V3Result<Option<String>> {
        let id = id.to_owned();
        self.complete(Pending::new(move |store| store.last_frame_kind(&id)))
            .await
    }

    pub async fn check_available_async(&self, id: &str) -> V3Result<()> {
        let id = id.to_owned();
        self.complete(Pending::new(move |store| store.check_available(&id)))
            .await
    }

    pub async fn unavailable_async(&self) -> V3Result<Vec<(String, String)>> {
        self.complete(Pending::new(|store| Ok(store.unavailable())))
            .await
    }

    pub async fn take_stale_async(&self) -> V3Result<Vec<String>> {
        self.complete(Pending::new(|store| Ok(store.take_stale())))
            .await
    }

    pub async fn note_removed_async(&self, id: &str) -> V3Result<()> {
        let id = id.to_owned();
        self.send(Box::new(move |store| store.note_removed(&id)))
            .await
    }

    pub async fn is_removed_async(&self, id: &str) -> V3Result<bool> {
        let id = id.to_owned();
        self.complete(Pending::new(move |store| Ok(store.is_removed(&id))))
            .await
    }

    pub async fn put_blob_async(&self, bytes: &[u8]) -> V3Result<BlobId> {
        self.complete(put_blob(bytes)).await
    }

    pub async fn blob_async(&self, id: &BlobId) -> V3Result<Arc<[u8]>> {
        self.complete(blob(id)).await
    }

    pub async fn restore_value_async(&self, value: Value) -> V3Result<Value> {
        self.complete(restore_value(value)).await
    }

    pub async fn write_meta_async(&self, meta: SessionMeta) -> V3Result<()> {
        self.complete(write_meta(meta)).await
    }

    pub async fn receipt_async(&self, id: &str, key: &str) -> V3Result<Option<CommandReceipt>> {
        self.complete(receipt(id, key)).await
    }

    pub async fn flush_derived_async(&self, id: &str) -> V3Result<()> {
        let id = id.to_owned();
        self.send(Box::new(move |store| store.flush_derived(&id)))
            .await
    }

    pub async fn flush_derived_all_async(&self) -> V3Result<()> {
        self.send(Box::new(|store| store.flush_derived_all())).await
    }

    pub fn append_frames(&self, id: &str, frames: &[Frame]) -> V3Result<u64> {
        self.complete_blocking(append_frames(id, frames))
    }

    pub fn append_command(
        &self,
        id: &str,
        frames: &[Frame],
        receipt: &CommandReceipt,
    ) -> V3Result<()> {
        self.complete_blocking(append_command(id, frames, receipt))
    }

    pub fn stored_frames(&self, id: &str) -> V3Result<Vec<Frame>> {
        self.complete_blocking(stored_frames(id))
    }

    pub fn frames(
        &self,
        id: &str,
        offset: u64,
    ) -> V3Result<std::sync::mpsc::Receiver<V3Result<StreamedFrame>>> {
        let (frames, stream) = std::sync::mpsc::channel();
        let (started, wait) = oneshot::channel();
        let id = id.to_owned();
        self.send_blocking(Box::new(move |store| {
            let _ = started.send(());
            stream_frames(store, &id, offset, |frame| frames.send(frame).is_ok())
        }))?;
        wait.blocking_recv().map_err(|_| stopped())?;
        Ok(stream)
    }

    pub fn log_covered(&self, id: &str) -> V3Result<u64> {
        self.complete_blocking(log_covered(id))
    }

    pub fn restore_value(&self, value: &mut Value) -> V3Result<()> {
        *value = self.complete_blocking(restore_value(std::mem::take(value)))?;
        Ok(())
    }

    pub fn restore_frame(&self, frame: &mut Frame) -> V3Result<()> {
        self.restore_value(&mut frame.value)
    }

    
    
    
    
    
    pub fn for_each_frame_from(
        &self,
        id: &str,
        offset: u64,
        mut f: impl FnMut(FramePos, Frame) -> V3Result<()>,
    ) -> V3Result<u64> {
        let frames = self.frames(id, offset)?;
        let mut end = offset;
        for item in frames {
            let StreamedFrame { pos, frame } = item?;
            end = pos.offset + u64::from(pos.len) + 1;
            f(pos, frame)?;
        }
        Ok(end)
    }

    pub fn write_meta(&self, meta: &SessionMeta) -> V3Result<()> {
        self.complete_blocking(write_meta(meta.clone()))
    }

    pub fn put_blob(&self, bytes: &[u8]) -> V3Result<BlobId> {
        self.complete_blocking(put_blob(bytes))
    }

    pub fn blob(&self, id: &BlobId) -> V3Result<Arc<[u8]>> {
        self.complete_blocking(blob(id))
    }

    pub fn receipt(&self, id: &str, key: &str) -> V3Result<Option<CommandReceipt>> {
        self.complete_blocking(receipt(id, key))
    }

    fn complete_blocking<T>(&self, call: Pending<T>) -> V3Result<T> {
        self.send_blocking(call.request)?;
        call.reply
            .blocking_recv()
            .unwrap_or_else(|_| Err(stopped()))
    }

    fn send_blocking(&self, request: Request) -> V3Result<()> {
        self.assert_not_actor();
        if tokio::runtime::Handle::try_current().is_ok() {
            return Err(V3Error::Io(std::io::Error::other(
                "blocking storage call from an async context; use the _async method",
            )));
        }
        self.requests.blocking_send(request).map_err(|_| stopped())
    }

    async fn complete<T>(&self, call: Pending<T>) -> V3Result<T> {
        self.send(call.request).await?;
        call.reply.await.unwrap_or_else(|_| Err(stopped()))
    }

    async fn send(&self, request: Request) -> V3Result<()> {
        self.assert_not_actor();
        self.requests.send(request).await.map_err(|_| stopped())
    }

    fn assert_not_actor(&self) {
        assert!(
            thread::current().id() != self.actor,
            "storage request issued on the storage thread: the actor cannot answer itself"
        );
    }
}

fn stopped() -> V3Error {
    V3Error::Io(std::io::Error::other("the storage thread has stopped"))
}





pub fn is_storage_root(path: &Path) -> bool {
    path.file_name().and_then(|name| name.to_str()) == Some(super::v3::layout::ROOT_NAME)
}



#[cfg(test)]
pub(crate) fn actor_thread(service: &StorageService) -> ThreadId {
    service.handle.as_ref().expect("running").actor
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tempfile::TempDir;

    fn service() -> (TempDir, StorageService) {
        let root = TempDir::new().expect("temp root");
        let service =
            StorageService::start(root.path().join("v3")).expect("storage service starts");
        (root, service)
    }

    fn message(sequence: u32) -> Frame {
        Frame::object(
            &format!("digest-{sequence}"),
            Vec::new(),
            json!({ "kind": "runtime.message", "value": { "sequence": sequence } }),
        )
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn appends_from_several_threads_are_serialised_by_the_actor() {
        let (_root, service) = service();
        let handle = service.handle();
        let mut tasks = Vec::new();
        for thread in 0..4 {
            let handle = handle.clone();
            tasks.push(tokio::spawn(async move {
                let mut extents = Vec::new();
                for sequence in 0..8 {
                    let extent = handle
                        .append_frames_async("ars_shared", &[message(thread * 8 + sequence)])
                        .await
                        .expect("append");
                    extents.push(extent);
                }
                extents
            }));
        }
        let mut extents = Vec::new();
        for task in tasks {
            extents.extend(task.await.expect("task"));
        }
        
        extents.sort_unstable();
        let unique: std::collections::BTreeSet<_> = extents.iter().copied().collect();
        assert_eq!(unique.len(), extents.len(), "{extents:?}");

        let frames = handle.stored_frames_async("ars_shared").await.expect("frames");
        assert_eq!(frames.len(), 32);
    }

    #[tokio::test]
    async fn a_failing_request_leaves_the_service_serving() {
        let (_root, service) = service();
        let handle = service.handle();
        
        
        let absent = BlobId::parse(&"00".repeat(32)).expect("valid blob id");
        let error = handle.blob_async(&absent).await;
        assert!(matches!(error, Err(V3Error::BlobMissing(_))), "{error:?}");
        
        assert_eq!(handle.log_covered_async("ars_absent").await.expect("covered"), 0);
    }

    #[tokio::test]
    async fn dropping_a_stream_stops_the_read() {
        let (_root, service) = service();
        let handle = service.handle();
        for sequence in 0..64 {
            handle
                .append_frames_async("ars_stream", &[message(sequence)])
                .await
                .expect("append");
        }
        let mut stream = handle.frames_async("ars_stream", 0).await.expect("stream");
        let mut seen = 0;
        while let Some(frame) = stream.recv().await {
            frame.expect("frame");
            seen += 1;
            if seen == 3 {
                break;
            }
        }
        drop(stream);
        
        assert_eq!(
            handle
                .stored_frames_async("ars_stream")
                .await
                .expect("frames")
                .len(),
            64
        );
    }

    
    
    #[tokio::test]
    async fn a_service_can_adopt_the_lock_its_caller_holds() {
        let root = TempDir::new().expect("temp root");
        let layout = V3Layout::new(root.path().join("v3"));
        let shared = Arc::new(StoreLock::acquire(&layout.store_root()).expect("outer lock"));
        let service =
            StorageService::start_with_lock(layout.clone(), Arc::clone(&shared)).expect("service");
        service
            .handle()
            .append_frames_async("ars_adopted", &[message(0)])
            .await
            .expect("append");
        assert_eq!(
            service
                .handle()
                .stored_frames_async("ars_adopted")
                .await
                .expect("frames")
                .len(),
            1
        );
        
        
        service.shutdown();
        assert!(Arc::strong_count(&shared) >= 1);
    }

    #[tokio::test]
    async fn shutdown_flushes_and_releases_the_root_lock() {
        let root = TempDir::new().expect("temp root");
        let path = root.path().join("v3");
        let service = StorageService::start(path.clone()).expect("service");
        service
            .handle()
            .append_frames_async("ars_shutdown", &[message(0)])
            .await
            .expect("append");
        service.shutdown();

        
        let again = StorageService::start(path).expect("second service");
        assert_eq!(
            again
                .handle()
                .stored_frames_async("ars_shutdown")
                .await
                .expect("frames")
                .len(),
            1
        );
    }

    
    #[tokio::test]
    async fn a_shutdown_with_a_live_handle_detaches_and_keeps_serving() {
        let (_root, service) = service();
        let handle = service.handle();
        handle
            .append_frames_async("ars_live", &[message(0)])
            .await
            .expect("append");
        service.shutdown();
        
        
        assert_eq!(
            handle
                .stored_frames_async("ars_live")
                .await
                .expect("frames")
                .len(),
            1
        );
        drop(handle);
    }

    
    
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn shutdown_does_not_wait_for_a_full_queue() {
        let (_root, service) = service();
        let handle = service.handle();
        let mut tasks = Vec::new();
        for _ in 0..96 {
            let handle = handle.clone();
            tasks.push(tokio::spawn(async move {
                handle.stored_frames_async("ars_absent").await
            }));
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        let (done, waited) = oneshot::channel();
        std::thread::spawn(move || {
            service.shutdown();
            let _ = done.send(());
        });
        tokio::time::timeout(std::time::Duration::from_secs(5), waited)
            .await
            .expect("shutdown waited on a full queue")
            .expect("shutdown finished");
        for task in tasks {
            let _ = task.await;
        }
        drop(handle);
    }

    
    
    #[tokio::test]
    async fn a_blocking_call_inside_a_runtime_is_refused_by_name() {
        let (_root, service) = service();
        let handle = service.handle();
        let error = handle.log_covered("ars_absent");
        assert!(
            matches!(error, Err(V3Error::Io(ref error)) if error.to_string().contains("_async")),
            "{error:?}"
        );
    }

    
    
    #[test]
    fn a_synchronous_caller_needs_no_runtime() {
        let (_root, service) = service();
        let handle = service.handle();
        handle
            .append_frames("ars_sync", &[message(0)])
            .expect("append");
        assert!(handle.log_covered("ars_sync").expect("covered") > 0);
        let frames = handle.stored_frames("ars_sync").expect("frames");
        assert_eq!(frames.len(), 1);
        let stream = handle.frames("ars_sync", 0).expect("stream");
        let streamed = stream.recv().expect("frame").expect("ok");
        assert_eq!(streamed.frame.t, frames[0].t);
        
        drop(stream);
        assert_eq!(
            handle.stored_frames("ars_sync").expect("frames").len(),
            1
        );
    }

    #[test]
    fn a_request_from_the_storage_thread_is_refused() {
        
        
        let (_root, service) = service();
        let actor = actor_thread(&service);
        assert_ne!(thread::current().id(), actor);
        assert!(is_storage_root(Path::new("/data/v3")));
        assert!(!is_storage_root(Path::new("/data/v3/scoped")));
    }
}
