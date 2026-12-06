use super::*;
use serde_json::json;

fn row(id: &str, status: &str) -> ListRecord {
    ListRecord {
        s: id.into(),
        u: id.into(),
        del: false,
        h: json!({
            "id":id,"projectId":"p","profileId":"synax","status":status,"updatedAt":id,
            "parentSessionId":null,"sessionMetadata":{
                "pinned":true,"runtimeControl":{"state":"stopping"},
                "mcpToolDefinitions":{"schema":"x".repeat(190_000)},
                "latestSystemPrompt":"y".repeat(100_000),"inputQueue":[{"text":"queued"}]
            }
        }),
    }
}

#[test]
fn encoded_views_page_without_detail_artifacts_and_follow_updates_and_deletions() {
    let mut index = ListIndex::default();
    for i in 0..130 {
        index.upsert(row(&format!("s-{i:03}"), "running"));
    }
    for badges in [false, true] {
        let mut cursor = None;
        let mut ids = Vec::new();
        let mut bytes = 0;
        loop {
            let page = index.page_json(cursor.as_ref(), badges);
            bytes += page.len();
            let page: Value = serde_json::from_slice(&page).unwrap();
            for item in page["items"].as_array().unwrap() {
                assert!(item["sessionMetadata"].get("mcpToolDefinitions").is_none());
                assert!(item["sessionMetadata"].get("inputQueue").is_none());
                assert_eq!(
                    item["sessionMetadata"]["runtimeControl"]["state"],
                    "stopping"
                );
                assert_eq!(item["sessionMetadata"].get("pinned").is_some(), !badges);
                ids.push(item["id"].as_str().unwrap().to_owned());
            }
            cursor = page["next"].as_str().and_then(ListIndex::decode_cursor);
            if cursor.is_none() {
                break;
            }
        }
        assert_eq!(ids.len(), 130);
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), 130);
        assert!(
            bytes < 60_000,
            "transport size must be independent of tool schemas"
        );
    }
    index.upsert(row("s-129", "completed"));
    let page: Value = serde_json::from_slice(&index.page_json(None, true)).unwrap();
    assert_eq!(page["items"][0]["status"], "completed");
    let mut deleted = row("s-129", "completed");
    deleted.del = true;
    index.upsert(deleted);
    assert!(index.get("s-129").is_none());
    assert_eq!(index.len(), 129);
    index.set_recovery_required("s-128", true);
    let page: Value = serde_json::from_slice(&index.page_json(None, false)).unwrap();
    assert_eq!(page["items"][0]["runtimeRecoveryRequired"], true);
}



#[test]
fn decoded_pages_equal_the_encoded_pages_row_by_row() {
    let mut index = ListIndex::default();
    for i in 0..130 {
        index.upsert(row(&format!("s-{i:03}"), "running"));
    }
    let mut cursor = None;
    let mut seen = Vec::new();
    let mut pages = 0;
    loop {
        let (items, next) = index.page(cursor.as_ref(), 64);
        let page: Value = serde_json::from_slice(&index.page_json(cursor.as_ref(), false)).unwrap();
        let encoded = page["items"].as_array().unwrap();
        assert_eq!(items.len(), encoded.len(), "page {pages}");
        for (decoded, encoded) in items.iter().zip(encoded) {
            assert_eq!(decoded, encoded, "page {pages}");
            seen.push(decoded["id"].as_str().unwrap().to_owned());
        }
        assert_eq!(
            next.as_ref().map(ListIndex::encode_cursor),
            page["next"].as_str().map(str::to_owned),
            "page {pages}"
        );
        pages += 1;
        cursor = next;
        if cursor.is_none() {
            break;
        }
    }
    assert_eq!(pages, 3);
    seen.sort();
    seen.dedup();
    assert_eq!(seen.len(), 130);
}

#[test]
fn undecodable_rows_are_skipped_without_failing_the_page() {
    let mut index = ListIndex::default();
    for i in 0..5 {
        index.upsert(row(&format!("s-{i}"), "running"));
    }
    let key = index.by_id.get("s-2").cloned().unwrap();
    index.rows.get_mut(&key).unwrap().encoded = Arc::from(&b"not json"[..]);

    
    let (items, next) = index.page(None, 64);
    let ids: Vec<&str> = items.iter().map(|row| row["id"].as_str().unwrap()).collect();
    assert_eq!(ids, ["s-4", "s-3", "s-1", "s-0"]);
    
    assert!(next.is_none());
    assert_eq!(index.len(), 5);
    assert!(index.get("s-2").is_none());
    assert_eq!(index.get("s-3").unwrap()["id"], "s-3");
    
    index.set_recovery_required("s-2", true);
    assert!(index.get("s-2").is_none());
}

#[test]
fn undecodable_row_keeps_its_cursor_slot_inside_a_bounded_page() {
    let mut index = ListIndex::default();
    for i in 0..5 {
        index.upsert(row(&format!("s-{i}"), "running"));
    }
    let key = index.by_id.get("s-3").cloned().unwrap();
    index.rows.get_mut(&key).unwrap().encoded = Arc::from(&b"{"[..]);

    let (first, next) = index.page(None, 2);
    assert_eq!(first.len(), 1);
    assert_eq!(first[0]["id"], "s-4");
    assert_eq!(next.as_ref().unwrap().1, "s-3");
    let (second, next) = index.page(next.as_ref(), 2);
    let ids: Vec<&str> = second.iter().map(|row| row["id"].as_str().unwrap()).collect();
    assert_eq!(ids, ["s-2", "s-1"]);
    assert_eq!(next.as_ref().unwrap().1, "s-1");
    let (third, next) = index.page(next.as_ref(), 2);
    assert_eq!(third.len(), 1);
    assert_eq!(third[0]["id"], "s-0");
    assert!(next.is_none());
}




#[test]
fn entries_keep_one_encoding_and_decode_on_demand() {
    let mut index = ListIndex::default();
    for i in 0..1000 {
        index.upsert(row(&format!("s-{i:04}"), "running"));
    }
    assert_eq!(index.len(), 1000);

    let entry = index.rows.values().next().unwrap();
    let Entry { encoded, badge } = entry;
    assert!(serde_json::from_slice::<Value>(encoded).unwrap().is_object());
    assert!(serde_json::from_slice::<Value>(badge).unwrap().is_object());
    assert_eq!(
        std::mem::size_of::<Entry>(),
        2 * std::mem::size_of::<Arc<[u8]>>(),
        "an entry is exactly its two shared encodings"
    );

    
    
    let (items, next) = index.page(None, 64);
    assert_eq!(items.len(), 64);
    assert!(next.is_some());
    for item in &items {
        let id = item["id"].as_str().unwrap();
        assert_eq!(&index.get(id).unwrap(), item);
        assert_eq!(&index.get(id).unwrap(), item);
    }
}
