





use std::fs::OpenOptions;
use std::io::Write;

use serde_json::{Value, json};

use super::error::FlowError;
use super::store::{DEFAULT_LIMIT, EVENTS_FILE_TEST, FlowStore};
use super::testkit::{channel, draft, member, peer_draft, store};

fn seeded() -> (tempfile::TempDir, FlowStore) {
    let (dir, store) = store();
    store
        .create_channel(channel("ch_a", "p1"), vec![member("ag_a")])
        .expect("create channel");
    (dir, store)
}

#[test]
fn flow_ledger_assigns_monotonic_seq_and_reports_head() {
    let (_dir, store) = seeded();
    let outcome = store
        .append(
            "ch_a",
            &[
                draft("message.posted", "m1", "msg:m1"),
                draft("route.decided", "r1", ""),
            ],
        )
        .expect("append");
    assert_eq!(outcome.head_seq, 2);
    assert_eq!(outcome.duplicates, vec![false, false]);
    assert_eq!(outcome.events[0]["seq"], json!(1));
    assert_eq!(outcome.events[1]["seq"], json!(2));
    assert_eq!(outcome.events[0]["channelId"], json!("ch_a"));
    assert_eq!(outcome.events[0]["type"], json!("message.posted"));
    assert!(outcome.events[0]["at"].is_string());

    let channel = store.get_channel("ch_a").expect("channel");
    assert_eq!(channel.head_seq, 2);

    let page = store.read("ch_a", None, None, None).expect("read");
    assert_eq!(page.head_seq, 2);
    assert_eq!(page.floor_seq, 1);
    assert_eq!(page.events.len(), 2);
}

#[test]
fn flow_ledger_returns_the_original_event_for_a_repeated_key() {
    let (_dir, store) = seeded();
    store
        .append("ch_a", &[draft("message.posted", "m1", "msg:m1")])
        .expect("append");
    let replay = store
        .append("ch_a", &[draft("message.posted", "m1", "msg:m1")])
        .expect("replay");
    assert_eq!(replay.duplicates, vec![true]);
    assert_eq!(replay.head_seq, 1);
    assert_eq!(replay.events[0]["seq"], json!(1));

    let conflict = store.append("ch_a", &[draft("message.posted", "m2", "msg:m1")]);
    assert!(matches!(
        conflict,
        Err(FlowError::IdempotencyConflict { .. })
    ));
    assert_eq!(store.get_channel("ch_a").expect("channel").head_seq, 1);
}

#[test]
fn flow_append_batch_is_atomic_when_one_draft_conflicts() {
    let (_dir, store) = seeded();
    store
        .append("ch_a", &[draft("message.posted", "m1", "msg:m1")])
        .expect("append");

    let outcome = store.append(
        "ch_a",
        &[
            draft("message.posted", "m2", "msg:m2"),
            
            draft("message.posted", "other", "msg:m1"),
        ],
    );
    assert!(matches!(
        outcome,
        Err(FlowError::IdempotencyConflict { .. })
    ));
    let page = store.read("ch_a", None, None, None).expect("read");
    assert_eq!(page.head_seq, 1);
    assert_eq!(page.events.len(), 1);
    assert_eq!(page.events[0]["payload"]["messageId"], json!("m1"));
}

#[test]
fn flow_append_batch_dedupes_keys_within_one_call() {
    let (_dir, store) = seeded();
    let outcome = store
        .append(
            "ch_a",
            &[
                draft("message.posted", "m1", "msg:m1"),
                draft("message.posted", "m1", "msg:m1"),
            ],
        )
        .expect("append");
    assert_eq!(outcome.duplicates, vec![false, true]);
    assert_eq!(outcome.head_seq, 1);
    assert_eq!(outcome.events[0], outcome.events[1]);
}

#[test]
fn flow_meta_compare_and_set_rejects_stale_versions() {
    let (dir, store) = seeded();
    assert!(
        store
            .get_meta("ch_a", "thread:t1")
            .expect("get meta")
            .is_none()
    );
    let version = store
        .put_meta("ch_a", "thread:t1", json!({ "title": "第一版" }), 0)
        .expect("create meta");
    assert_eq!(version, 1);
    
    assert!(matches!(
        store.put_meta("ch_a", "thread:t1", json!({ "title": "重复" }), 0),
        Err(FlowError::VersionConflict { actual: 1, .. })
    ));
    assert_eq!(
        store
            .put_meta("ch_a", "thread:t1", json!({ "title": "第二版" }), 1)
            .expect("update meta"),
        2
    );
    store
        .put_meta("ch_a", "mailbox:ag_a", json!({ "through": 3 }), 0)
        .expect("mailbox meta");

    let listed = store.list_meta("ch_a", "thread:").expect("list meta");
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].0, "thread:t1");
    assert_eq!(listed[0].1.version, 2);
    assert_eq!(listed[0].1.value["title"], json!("第二版"));

    
    drop(store);
    let reopened = FlowStore::open(dir.path()).expect("reopen");
    let record = reopened
        .get_meta("ch_a", "thread:t1")
        .expect("get meta")
        .expect("record");
    assert_eq!(record.version, 2);
    assert_eq!(record.value["title"], json!("第二版"));
    assert_eq!(
        reopened
            .list_meta("ch_a", "mailbox:")
            .expect("list meta")
            .len(),
        1
    );
}

#[test]
fn flow_ledger_recovers_from_a_torn_tail() {
    let (dir, store) = seeded();
    store
        .append(
            "ch_a",
            &[
                draft("message.posted", "m1", "msg:m1"),
                draft("message.posted", "m2", "msg:m2"),
            ],
        )
        .expect("append");
    let ledger = store
        .channel_dir("ch_a")
        .expect("channel dir")
        .join(EVENTS_FILE_TEST);
    drop(store);

    
    let mut file = OpenOptions::new().append(true).open(&ledger).expect("open");
    file.write_all(&200u32.to_le_bytes()).expect("length");
    file.write_all(&[1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
        .expect("payload");
    file.sync_data().expect("sync");

    let reopened = FlowStore::open(dir.path()).expect("reopen");
    let channel = reopened.get_channel("ch_a").expect("channel");
    assert_eq!(channel.head_seq, 2);
    let page = reopened.read("ch_a", None, None, None).expect("read");
    assert_eq!(page.events.len(), 2);
    assert_eq!(page.events[1]["seq"], json!(2));

    
    let next = reopened
        .append("ch_a", &[draft("message.posted", "m3", "msg:m3")])
        .expect("append after repair");
    assert_eq!(next.events[0]["seq"], json!(3));
    assert_eq!(next.head_seq, 3);
}

#[test]
fn flow_ledger_rebuilds_head_and_receipts_after_restart() {
    let (dir, store) = seeded();
    for index in 1..=3 {
        let id = format!("m{index}");
        store
            .append("ch_a", &[draft("message.posted", &id, &format!("msg:{id}"))])
            .expect("append");
    }
    drop(store);

    let reopened = FlowStore::open(dir.path()).expect("reopen");
    assert_eq!(reopened.get_channel("ch_a").expect("channel").head_seq, 3);
    
    let replay = reopened
        .append("ch_a", &[draft("message.posted", "m2", "msg:m2")])
        .expect("replay");
    assert_eq!(replay.duplicates, vec![true]);
    assert_eq!(replay.events[0]["seq"], json!(2));
    assert_eq!(replay.head_seq, 3);
    assert!(matches!(
        reopened.append("ch_a", &[draft("message.posted", "m9", "msg:m2")]),
        Err(FlowError::IdempotencyConflict { .. })
    ));
}

#[test]
fn flow_read_pages_by_cursor_before_and_limit() {
    let (_dir, store) = seeded();
    let drafts: Vec<_> = (1..=16)
        .map(|index| draft("message.posted", &format!("m{index}"), ""))
        .collect();
    store.append("ch_a", &drafts).expect("append");

    let after = store
        .read("ch_a", Some(4), None, Some(3))
        .expect("forward page");
    let seqs: Vec<_> = after
        .events
        .iter()
        .map(|event| event["seq"].as_u64().expect("seq"))
        .collect();
    assert_eq!(seqs, vec![5, 6, 7]);
    assert_eq!(after.head_seq, 16);

    let before = store
        .read("ch_a", None, Some(9), Some(3))
        .expect("backward page");
    let seqs: Vec<_> = before
        .events
        .iter()
        .map(|event| event["seq"].as_u64().expect("seq"))
        .collect();
    assert_eq!(seqs, vec![6, 7, 8]);

    let past_the_end = store
        .read("ch_a", Some(100), None, None)
        .expect("empty page");
    assert!(past_the_end.events.is_empty());
    assert_eq!(past_the_end.head_seq, 16);

    let first = store.read("ch_a", None, Some(0), None).expect("nothing yet");
    assert!(first.events.is_empty());

    let all: Vec<_> = (1..=DEFAULT_LIMIT + 4)
        .map(|index| draft("message.posted", &format!("b{index}"), ""))
        .collect();
    store.append("ch_a", &all).expect("append more");
    assert_eq!(
        store
            .read("ch_a", None, None, None)
            .expect("default page")
            .events
            .len() as u64,
        DEFAULT_LIMIT
    );
    assert_eq!(
        store
            .read("ch_a", None, None, Some(10_000))
            .expect("clamped page")
            .events
            .len(),
        16 + DEFAULT_LIMIT as usize + 4
    );
}

#[test]
fn flow_missing_channel_reports_not_found_everywhere() {
    let (_dir, store) = store();
    let error = store.get_channel("ch_missing").expect_err("missing");
    assert_eq!(error.code(), "NOT_FOUND");
    for error in [
        store
            .append("ch_missing", &[draft("message.posted", "m1", "")])
            .map(|_| ()),
        store.read("ch_missing", None, None, None).map(|_| ()),
        store.get_meta("ch_missing", "thread:t").map(|_| ()),
        store.put_meta("ch_missing", "thread:t", json!({}), 0).map(|_| ()),
        store.list_members("ch_missing").map(|_| ()),
        store.patch_channel("ch_missing", Some("x".into()), None, None, None).map(|_| ()),
    ] {
        assert!(matches!(error, Err(FlowError::NotFound(_))), "{error:?}");
    }
    assert!(
        store
            .list_channels(Some("p1"))
            .expect("list channels")
            .is_empty()
    );
}

#[test]
fn flow_members_and_channels_follow_the_port() {
    let (dir, store) = seeded();
    assert_eq!(store.list_members("ch_a").expect("members").len(), 1);

    store
        .put_member("ch_a", member("ag_b"))
        .expect("put member");
    let members = store.list_members("ch_a").expect("members");
    assert_eq!(members.len(), 2);
    assert_eq!(members[1].agent_id, "ag_b");

    store.remove_member("ch_a", "ag_b").expect("remove member");
    
    store.remove_member("ch_a", "ag_b").expect("remove again");
    assert_eq!(store.list_members("ch_a").expect("members").len(), 1);

    let patched = store
        .patch_channel("ch_a", Some("改名后".into()), Some(5), None, None)
        .expect("patch");
    assert_eq!(patched.name, "改名后");
    assert_eq!(patched.member_cap, 5);
    assert_eq!(patched.charter, None);

    
    let chartered = store
        .patch_channel("ch_a", None, None, Some("  主干迭代  ".into()), None)
        .expect("charter");
    assert_eq!(chartered.charter.as_deref(), Some("主干迭代"));
    let kept = store.patch_channel("ch_a", None, Some(5), None, None).expect("keep");
    assert_eq!(kept.charter.as_deref(), Some("主干迭代"));
    let cleared = store
        .patch_channel("ch_a", None, None, Some(" ".into()), None)
        .expect("clear");
    assert_eq!(cleared.charter, None);

    
    let configured = store
        .patch_channel(
            "ch_a",
            None,
            None,
            None,
            Some(json!({ "concurrency": 6, "guardrails": { "network": true } })),
        )
        .expect("settings");
    assert_eq!(
        configured.settings.as_ref().and_then(|v| v.get("concurrency")),
        Some(&json!(6))
    );
    let kept = store.patch_channel("ch_a", None, Some(5), None, None).expect("keep");
    assert!(kept.settings.is_some());
    let reset = store
        .patch_channel("ch_a", None, None, None, Some(Value::Null))
        .expect("reset");
    assert_eq!(reset.settings, None);

    
    let mut configured = member("ag_c");
    configured.config.insert("model".into(), json!("provider/model"));
    configured.config.insert("permissionTier".into(), json!("unrestricted"));
    configured.config.insert("skillIds".into(), json!(["a", "b"]));
    store.put_member("ch_a", configured.clone()).expect("configured");
    let read = store.list_members("ch_a").expect("members");
    let back = read.iter().find(|m| m.agent_id == "ag_c").expect("ag_c");
    assert_eq!(back, &configured);
    assert_eq!(
        serde_json::to_value(back).expect("json")["permissionTier"],
        json!("unrestricted")
    );
    store.remove_member("ch_a", "ag_c").expect("remove configured");

    
    store
        .append("ch_a", &[draft("message.posted", "m1", "msg:m1")])
        .expect("append");
    let again = store
        .create_channel(channel("ch_a", "p1"), vec![member("ag_z")])
        .expect("create again");
    assert_eq!(again.head_seq, 1);
    assert_eq!(again.name, "改名后");
    assert_eq!(store.list_members("ch_a").expect("members").len(), 1);

    store
        .create_channel(channel("ch_other", "p2"), Vec::new())
        .expect("other project");
    let listed = store.list_channels(Some("p1")).expect("list");
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].id, "ch_a");
    assert_eq!(listed[0].head_seq, 1);
    
    let all = store.list_channels(None).expect("all channels");
    assert_eq!(all.len(), 2);
    assert!(all.iter().any(|c| c.id == "ch_other"));

    
    drop(store);
    let reopened = FlowStore::open(dir.path()).expect("reopen");
    let listed = reopened.list_channels(Some("p1")).expect("list");
    assert_eq!(listed[0].head_seq, 1);
    assert_eq!(listed[0].name, "改名后");
}

#[test]
fn flow_delete_removes_the_channel_and_its_history() {
    let (dir, store) = seeded();
    store
        .append("ch_a", &[draft("message.posted", "m1", "msg:m1")])
        .expect("append");
    let channel_dir = store.channel_dir("ch_a").expect("channel dir");

    store.delete_channel("ch_a").expect("delete");
    assert!(!channel_dir.exists(), "the channel directory is gone");
    assert!(matches!(
        store.get_channel("ch_a"),
        Err(FlowError::NotFound(_))
    ));
    assert!(store
        .list_channels(Some("p1"))
        .expect("list")
        .is_empty());
    
    drop(store);
    let reopened = FlowStore::open(dir.path()).expect("reopen");
    assert!(matches!(
        reopened.get_channel("ch_a"),
        Err(FlowError::NotFound(_))
    ));
    assert!(matches!(
        reopened.delete_channel("ch_a"),
        Err(FlowError::NotFound(_))
    ));
}

#[test]
fn flow_concurrent_first_appends_share_one_writer() {
    let (dir, store) = seeded();
    drop(store);
    let store = std::sync::Arc::new(FlowStore::open(dir.path()).expect("reopen"));
    let threads: Vec<_> = (0..8)
        .map(|index| {
            let store = store.clone();
            std::thread::spawn(move || {
                let id = format!("c{index}");
                store
                    .append("ch_a", &[draft("message.posted", &id, &format!("msg:{id}"))])
                    .expect("append")
            })
        })
        .collect();
    let mut seqs: Vec<u64> = threads
        .into_iter()
        .map(|thread| thread.join().expect("thread").events[0]["seq"].as_u64().expect("seq"))
        .collect();
    seqs.sort_unstable();
    assert_eq!(seqs, (1..=8).collect::<Vec<u64>>());
    drop(store);
    let reopened = FlowStore::open(dir.path()).expect("reopen");
    assert_eq!(reopened.get_channel("ch_a").expect("channel").head_seq, 8);
}

#[test]
fn flow_meta_ignores_a_torn_unpublished_snapshot() {
    let (dir, store) = seeded();
    store
        .put_meta("ch_a", "thread:t1", json!({ "title": "已发布" }), 0)
        .expect("meta");
    let channel_dir = store.channel_dir("ch_a").expect("channel dir");
    drop(store);
    
    std::fs::write(channel_dir.join("meta.json.next"), b"{\"format\":1,\"chan").expect("torn");
    let reopened = FlowStore::open(dir.path()).expect("reopen");
    let record = reopened
        .get_meta("ch_a", "thread:t1")
        .expect("meta")
        .expect("record");
    assert_eq!(record.version, 1);
    assert_eq!(
        reopened
            .put_meta("ch_a", "thread:t1", json!({ "title": "第二版" }), 1)
            .expect("cas after recovery"),
        2
    );
}

#[test]
fn flow_meta_survives_restart_through_the_journal() {
    let (dir, store) = seeded();
    store
        .put_meta("ch_a", "thread:t1", json!({"state": "open"}), 0)
        .expect("first");
    store
        .put_meta("ch_a", "thread:t1", json!({"state": "done"}), 1)
        .expect("second");
    drop(store);

    let reopened = FlowStore::open(dir.path()).expect("reopen");
    let record = reopened
        .get_meta("ch_a", "thread:t1")
        .expect("meta")
        .expect("present");
    assert_eq!(record.value, json!({"state": "done"}));
    assert_eq!(record.version, 2);
    
    assert!(matches!(
        reopened.put_meta("ch_a", "thread:t1", json!({}), 0),
        Err(FlowError::VersionConflict { .. })
    ));
}

#[test]
fn flow_meta_journal_compacts_into_the_snapshot() {
    let (dir, store) = seeded();
    for index in 0..super::store::META_JOURNAL_COMPACT_TEST {
        store
            .put_meta("ch_a", &format!("k:{index}"), json!({"i": index}), 0)
            .expect("meta");
    }
    let journal = store
        .channel_dir("ch_a")
        .expect("channel dir")
        .join(super::store::META_LOG_TEST);
    assert_eq!(
        std::fs::metadata(&journal).expect("journal").len(),
        0,
        "the threshold publishes the snapshot and empties the journal"
    );
    drop(store);

    let reopened = FlowStore::open(dir.path()).expect("reopen");
    let last = super::store::META_JOURNAL_COMPACT_TEST - 1;
    let record = reopened
        .get_meta("ch_a", &format!("k:{last}"))
        .expect("meta")
        .expect("present");
    assert_eq!(record.value, json!({"i": last}));
    assert_eq!(record.version, 1);
    let first = reopened
        .get_meta("ch_a", "k:0")
        .expect("meta")
        .expect("present");
    assert_eq!(first.version, 1, "the whole snapshot survived rotation");
}

#[test]
fn flow_meta_journal_ignores_a_torn_tail() {
    let (dir, store) = seeded();
    store
        .put_meta("ch_a", "k", json!({"v": 1}), 0)
        .expect("meta");
    let journal = store
        .channel_dir("ch_a")
        .expect("channel dir")
        .join(super::store::META_LOG_TEST);
    drop(store);
    OpenOptions::new()
        .append(true)
        .open(&journal)
        .expect("open journal")
        .write_all(b"\x40\x00\x00\x00{")
        .expect("torn tail");

    let reopened = FlowStore::open(dir.path()).expect("reopen");
    let record = reopened
        .get_meta("ch_a", "k")
        .expect("meta")
        .expect("present");
    assert_eq!(record.value, json!({"v": 1}));
    assert_eq!(record.version, 1);
}

#[test]
fn flow_clear_keeps_the_channel_and_never_reuses_a_seq() {
    let (dir, store) = seeded();
    store
        .append(
            "ch_a",
            &[
                draft("message.posted", "m1", "msg:m1"),
                draft("message.posted", "m2", "msg:m2"),
            ],
        )
        .expect("append");

    let (head, floor) = store.clear_channel_history("ch_a").expect("clear");
    
    
    assert_eq!((head, floor), (3, 4));
    let page = store.read("ch_a", None, None, None).expect("read");
    assert!(page.events.is_empty(), "nothing survives a clear");
    assert_eq!((page.head_seq, page.floor_seq), (3, 4));

    
    let channel = store.get_channel("ch_a").expect("channel");
    assert_eq!(channel.head_seq, 3);
    assert_eq!(channel.name, "频道 ch_a");
    assert_eq!(store.list_members("ch_a").expect("members").len(), 1);
    store
        .put_meta("ch_a", "read", json!({ "seq": 2 }), 0)
        .expect("meta");

    
    assert!(
        store
            .read("ch_a", Some(2), None, None)
            .expect("old cursor")
            .events
            .is_empty()
    );
    
    assert!(
        store
            .read("ch_a", None, Some(4), None)
            .expect("up to the marker")
            .events
            .is_empty()
    );

    
    let next = store
        .append("ch_a", &[draft("message.posted", "m3", "msg:m3")])
        .expect("append after clear");
    assert_eq!(next.events[0]["seq"], json!(4));
    let page = store.read("ch_a", None, None, None).expect("read again");
    assert_eq!(page.events.len(), 1);
    assert_eq!(page.events[0]["type"], json!("message.posted"));

    
    drop(store);
    let reopened = FlowStore::open(dir.path()).expect("reopen");
    assert_eq!(reopened.get_channel("ch_a").expect("channel").head_seq, 4);
    let page = reopened
        .read("ch_a", None, None, None)
        .expect("read after reopen");
    assert_eq!(page.events.len(), 1);
    assert_eq!(page.floor_seq, 4);
    assert_eq!(reopened.list_members("ch_a").expect("members").len(), 1);
}

#[test]
fn flow_clear_forgets_the_idempotency_keys_of_cleared_frames() {
    let (_dir, store) = seeded();
    store
        .append("ch_a", &[draft("message.posted", "m1", "msg:m1")])
        .expect("append");
    store.clear_channel_history("ch_a").expect("clear");

    
    
    let replay = store
        .append("ch_a", &[draft("message.posted", "m1", "msg:m1")])
        .expect("append after clear");
    assert_eq!(replay.duplicates, vec![false]);
    assert_eq!(replay.events[0]["seq"], json!(3));
    let fresh = store
        .append("ch_a", &[draft("message.posted", "m9", "msg:m9")])
        .expect("new key");
    assert_eq!(fresh.duplicates, vec![false]);
}

#[test]
fn flow_clear_leaves_other_channels_alone() {
    let (_dir, store) = seeded();
    store
        .create_channel(channel("ch_b", "p1"), vec![member("ag_b")])
        .expect("channel b");
    store
        .append("ch_a", &[draft("message.posted", "m1", "msg:m1")])
        .expect("a");
    store
        .append("ch_b", &[draft("message.posted", "n1", "msg:n1")])
        .expect("b");

    store.clear_channel_history("ch_a").expect("clear a");

    let other = store.read("ch_b", None, None, None).expect("read b");
    assert_eq!(other.events.len(), 1);
    assert_eq!(other.floor_seq, 1);
    assert!(matches!(
        store.clear_channel_history("ch_missing"),
        Err(FlowError::NotFound(_))
    ));
}

#[test]
fn flow_peer_append_requires_both_members_and_rejects_over_hop() {
    let (_dir, store) = seeded();
    store.put_member("ch_a", member("ag_b")).expect("member b");
    let ok = store
        .append("ch_a", &[peer_draft("ag_a", "ag_b", 1, "peer:ok")])
        .expect("legal peer write");
    assert_eq!(ok.duplicates, vec![false]);
    assert_eq!(ok.events[0]["payload"]["peer"]["to"], json!("ag_b"));

    let missing = store.append("ch_a", &[peer_draft("ag_a", "ag_missing", 1, "peer:missing")]);
    assert!(matches!(missing, Err(FlowError::Validation(message)) if message.contains("ag_missing")));

    let over = store.append("ch_a", &[peer_draft("ag_a", "ag_b", 5, "peer:over")]);
    assert!(matches!(over, Err(FlowError::Validation(message)) if message.contains("hop")));

    
    let replay = store
        .append("ch_a", &[peer_draft("ag_a", "ag_b", 1, "peer:ok")])
        .expect("replay");
    assert_eq!(replay.duplicates, vec![true]);
}

#[test]
fn flow_peer_append_enforces_the_proactive_budget() {
    let (_dir, store) = store();
    let mut input = channel("ch_budget", "p1");
    input.settings = Some(json!({ "budget": 1, "hop": 4 }));
    store
        .create_channel(input, vec![member("ag_a"), member("ag_b")])
        .expect("create");
    store
        .append("ch_budget", &[peer_draft("ag_a", "ag_b", 1, "peer:b1")])
        .expect("first");
    let second = store.append("ch_budget", &[peer_draft("ag_a", "ag_b", 1, "peer:b2")]);
    assert!(matches!(second, Err(FlowError::Validation(message)) if message.contains("budget")));
}

#[test]
fn flow_channel_settings_and_member_cap_are_checked_on_write() {
    let (_dir, store) = store();
    let mut bad = channel("ch_bad_settings", "p1");
    bad.settings = Some(json!({ "hop": 0 }));
    assert!(matches!(
        store.create_channel(bad, vec![member("ag_a")]),
        Err(FlowError::Validation(_))
    ));

    let (_dir, store) = seeded();
    store.put_member("ch_a", member("ag_b")).expect("b");
    store.put_member("ch_a", member("ag_c")).expect("c");
    let overflow = store.put_member("ch_a", member("ag_d"));
    assert!(matches!(overflow, Err(FlowError::Validation(message)) if message.contains("memberCap")));
}

#[test]
fn flow_container_channels_enforce_peer_rules_and_stored_group_reads_back() {
    let (dir, store) = store();
    let mut container = channel("ch_container", "p1");
    container.kind = "container".into();
    container.settings = Some(json!({ "budget": 1, "hop": 4 }));
    store
        .create_channel(container, vec![member("ag_a"), member("ag_b")])
        .expect("container create");
    store
        .create_channel(channel("ch_stored_group", "p1"), vec![member("ag_a"), member("ag_b")])
        .expect("stored group create");

    store
        .append("ch_container", &[peer_draft("ag_a", "ag_b", 1, "peer:c1")])
        .expect("legal peer write on a container");
    let missing = store.append("ch_container", &[peer_draft("ag_a", "ag_missing", 1, "peer:cm")]);
    assert!(matches!(missing, Err(FlowError::Validation(message)) if message.contains("ag_missing")));
    let over = store.append("ch_container", &[peer_draft("ag_a", "ag_b", 5, "peer:co")]);
    assert!(matches!(over, Err(FlowError::Validation(message)) if message.contains("hop")));
    let spent = store.append("ch_container", &[peer_draft("ag_a", "ag_b", 1, "peer:c2")]);
    assert!(matches!(spent, Err(FlowError::Validation(message)) if message.contains("budget")));
    store
        .append("ch_stored_group", &[peer_draft("ag_a", "ag_b", 1, "peer:g1")])
        .expect("legal peer write on a stored group");
    drop(store);

    
    let reopened = FlowStore::open(dir.path()).expect("reopen");
    assert_eq!(reopened.get_channel("ch_container").expect("container").kind, "container");
    assert_eq!(reopened.get_channel("ch_stored_group").expect("group").kind, "group");
    let wire: Value = serde_json::from_slice(
        &reopened
            .execute("getChannel", br#"{"channelId":"ch_stored_group"}"#)
            .expect("getChannel"),
    )
    .expect("json");
    assert_eq!(wire["kind"], json!("group"));
}
