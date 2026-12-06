





use std::sync::Arc;

use tokio::sync::{mpsc, oneshot};

use super::SessionHandle;


pub struct SyncRequest {
    pub handle: SessionHandle,
    pub done: oneshot::Sender<Result<(), String>>,
}


pub fn sync_session(handle: &SessionHandle) {
    let files = {
        let actor = handle.actor.lock();
        
        
        actor
            .files
            .jsonl()
            .map(|publisher| publisher.log.handle())
            .into_iter()
            .collect::<Vec<_>>()
    };
    super::super::file::sync_files(&files).expect("fsync is fatal");
}


pub async fn wait_durable(
    requests: &mpsc::Sender<SyncRequest>,
    handle: &SessionHandle,
) -> Result<(), String> {
    let (done, wait) = oneshot::channel();
    requests
        .send(SyncRequest {
            handle: handle.clone(),
            done,
        })
        .await
        .map_err(|_| "storage sync thread has stopped".to_owned())?;
    wait.await
        .map_err(|_| "storage sync thread has stopped".to_owned())?
}

pub type SyncSender = Arc<mpsc::Sender<SyncRequest>>;
