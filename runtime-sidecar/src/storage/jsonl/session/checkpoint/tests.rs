use super::*;
use crate::storage::jsonl::{hot::HotOps, store::JsonlStore};
use serde_json::json;
use std::{sync::mpsc, time::Duration};

fn setup() -> (std::path::PathBuf, HotOps, SessionHandle) {
    let root = std::env::temp_dir().join(format!("synax-checkpoint-lock-{}", uuid::Uuid::new_v4()));
    let ops = HotOps::new(Arc::new(JsonlStore::open(&root).unwrap()));
    ops.ui_snapshot(
        "s",
        Some(br#"{"id":"s","projectId":"p","status":"queued","title":"before","updatedAt":"2026-10-23T00:00:00Z"}"#),
    )
    .unwrap();
    let handle = ops.handle("s").unwrap();
    (root, ops, handle)
}
fn patch(ops: &HotOps, id: &str) {
    let fence = ops.snapshot("s").unwrap();
    ops.control(
        "s",
        id,
        fence.epoch,
        fence.revision,
        "session_patch",
        &serde_json::to_vec(&json!({"patch":{"title":id}})).unwrap(),
    )
    .unwrap();
}

#[test]
fn checkpoint_compression_allows_writes_and_bounds_inflight_copies() {
    let (root, ops, handle) = setup();
    let captured = handle.actor.lock().commit;
    let (ready_tx, ready_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel();
    let worker = {
        let handle = handle.clone();
        std::thread::spawn(move || {
            save_with(
                &handle,
                true,
                |pending| {
                    assert!(handle.actor.try_lock().is_some());
                    ready_tx.send(()).unwrap();
                    release_rx.recv_timeout(Duration::from_secs(10)).unwrap();
                    pending.stage()
                },
                &mut |_| {},
            )
            .unwrap()
        })
    };
    ready_rx.recv_timeout(Duration::from_secs(10)).unwrap();
    assert!(handle.actor.try_lock().is_some());
    patch(&ops, "after capture");
    save_with(
        &handle,
        false,
        |_| panic!("must skip an in-flight snapshot"),
        &mut |_| {},
    )
    .unwrap();
    let expected = handle.read().projection.to_json();
    release_tx.send(()).unwrap();
    worker.join().unwrap();
    assert_eq!(read(&handle.session_dir(), "s").unwrap().commit, captured);
    let loaded = super::super::load::load(&root, "s").unwrap();
    assert_eq!(loaded.checkpoint_commit, captured);
    assert_eq!(loaded.replayed_commits, 1);
    assert_eq!(loaded.projection.to_json(), expected);
    drop(loaded);
    save(&handle, true).unwrap();
    assert_eq!(
        read(&handle.session_dir(), "s").unwrap().commit,
        handle.actor.lock().commit
    );
    drop(handle);
    drop(ops);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn failed_checkpoint_does_not_advance_the_saved_commit_or_suppress_retry() {
    let (root, ops, handle) = setup();
    save(&handle, true).unwrap();
    let file = handle.session_dir().join(FILE);
    let prior = std::fs::read(&file).unwrap();
    let saved = handle.actor.lock().checkpoint_commit;
    patch(&ops, "after failure");
    assert!(
        save_with(
            &handle,
            true,
            |_| Err(std::io::Error::other("injected write failure").into()),
            &mut |_| {},
        )
        .is_err()
    );
    assert_eq!(handle.actor.lock().checkpoint_commit, saved);
    assert_eq!(std::fs::read(&file).unwrap(), prior);
    save(&handle, true).unwrap();
    assert!(handle.actor.lock().checkpoint_commit > saved);
    assert_eq!(
        read(&handle.session_dir(), "s").unwrap().projection.session["title"],
        "after failure"
    );
    drop(handle);
    drop(ops);
    std::fs::remove_dir_all(root).unwrap();
}

#[cfg(unix)]
fn inode(path: &std::path::Path) -> u64 {
    use std::os::unix::fs::MetadataExt;
    std::fs::metadata(path).unwrap().ino()
}

#[test]
fn a_publish_keeps_the_replaced_checkpoint_through_a_hard_link() {
    let (root, ops, handle) = setup();
    let file = handle.session_dir().join(FILE);
    let backup = crate::storage::jsonl::checkpoint::backup_path(&file);
    save(&handle, true).unwrap();
    let first = std::fs::read(&file).unwrap();
    #[cfg(unix)]
    let first_inode = inode(&file);
    patch(&ops, "second");
    save(&handle, true).unwrap();
    
    assert_eq!(std::fs::read(&backup).unwrap(), first);
    assert_ne!(std::fs::read(&file).unwrap(), first);
    #[cfg(unix)]
    {
        
        
        assert_eq!(inode(&backup), first_inode);
        assert_ne!(inode(&file), first_inode);
    }
    drop(handle);
    drop(ops);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn a_damaged_primary_falls_back_to_the_checkpoint_it_replaced() {
    let (root, ops, handle) = setup();
    let file = handle.session_dir().join(FILE);
    let backup = crate::storage::jsonl::checkpoint::backup_path(&file);
    save(&handle, true).unwrap();
    let saved = read(&handle.session_dir(), "s").unwrap().commit;
    patch(&ops, "after backup");
    save(&handle, true).unwrap();
    assert!(read(&handle.session_dir(), "s").unwrap().commit > saved);
    assert!(backup.is_file());
    
    
    std::fs::write(&file, b"torn").unwrap();
    let restored = super::super::load::load(&root, "s").unwrap();
    assert_eq!(restored.checkpoint_commit, saved);
    assert!(restored.replayed_commits >= 1);
    assert_eq!(restored.header["title"], "after backup");
    drop(restored);
    drop(handle);
    drop(ops);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn a_backup_written_as_a_full_copy_still_loads() {
    
    
    let (root, ops, handle) = setup();
    let file = handle.session_dir().join(FILE);
    let backup = crate::storage::jsonl::checkpoint::backup_path(&file);
    save(&handle, true).unwrap();
    let earlier = std::fs::read(&file).unwrap();
    let earlier_commit = read(&handle.session_dir(), "s").unwrap().commit;
    patch(&ops, "later");
    save(&handle, true).unwrap();
    std::fs::remove_file(&backup).unwrap();
    std::fs::write(&backup, &earlier).unwrap();
    std::fs::write(&file, b"torn").unwrap();
    let restored = super::super::load::load(&root, "s").unwrap();
    assert_eq!(restored.checkpoint_commit, earlier_commit);
    drop(restored);
    drop(handle);
    drop(ops);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn a_roll_during_publication_keeps_the_published_segment() {
    let (root, ops, handle) = setup();
    patch(&ops, "first");
    
    let published = save_hooked(&handle, true, &mut |handle| {
        {
            let mut actor = handle.actor.lock();
            actor.files.jsonl_mut().unwrap().extent.frames =
                super::super::retention::segment_events();
        }
        patch(&ops, "roll inside publish");
    })
    .unwrap()
    .expect("a forced checkpoint publishes");
    
    
    assert_eq!(published.segment, 0);
    
    
    assert_eq!(handle.actor.lock().retain_from_segment, Some(1));
    assert!(read(&handle.session_dir(), "s").is_some());
    drop(handle);
    drop(ops);
    std::fs::remove_dir_all(root).unwrap();
}
