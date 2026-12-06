


















use super::HistoryObject;
use serde_json::Value;


pub const HEAD_PREFIX: &str = "work-head\u{0}";

pub const DELTA_PREFIX: &str = "work-delta\u{0}";

pub const MAX_DELTAS: u64 = 64;


pub fn head_key(work_id: &str) -> String {
    format!("{HEAD_PREFIX}{work_id}")
}



pub fn delta_key(work_id: &str, seq: u64) -> String {
    format!("{DELTA_PREFIX}{work_id}\u{0}{seq:06}")
}



pub fn merge_patch(target: &mut Value, patch: &Value) {
    match (target, patch) {
        (Value::Object(target), Value::Object(patch)) => {
            for (key, value) in patch {
                if value.is_null() {
                    target.remove(key);
                } else {
                    merge_patch(target.entry(key.clone()).or_insert(Value::Null), value);
                }
            }
        }
        (target, patch) => *target = patch.clone(),
    }
}





pub fn fold(anchor: &HistoryObject, head: Option<&Value>, patches: &[Value]) -> Option<Value> {
    let head = head?;
    if head["base"].as_str() != Some(anchor.object_id.as_str()) {
        return None;
    }
    let count = head["count"].as_u64().unwrap_or(0) as usize;
    if count == 0 || patches.len() < count {
        return None;
    }
    let mut value = anchor.value.clone();
    for patch in patches.iter().take(count) {
        merge_patch(&mut value, patch);
    }
    Some(value)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn anchor(id: &str, value: Value) -> HistoryObject {
        HistoryObject {
            object_id: id.to_owned(),
            kind: "runtime.work".into(),
            value,
            refs: Vec::new(),
        }
    }

    #[test]
    fn objects_merge_and_null_removes() {
        let mut target = json!({"a": 1, "b": {"c": 2, "d": 3}, "e": 4});
        merge_patch(&mut target, &json!({"a": 9, "b": {"c": null}, "f": 5}));
        assert_eq!(target, json!({"a": 9, "b": {"d": 3}, "e": 4, "f": 5}));
    }

    #[test]
    fn arrays_and_scalars_replace_whole() {
        let mut target = json!({"ledger": [1, 2, 3], "status": "active"});
        merge_patch(&mut target, &json!({"ledger": [3], "status": "closing"}));
        assert_eq!(target, json!({"ledger": [3], "status": "closing"}));
    }

    #[test]
    fn patches_apply_in_sequence_order() {
        let base = anchor("obj_1", json!({"status": "active", "count": 0}));
        let head = json!({"base": "obj_1", "count": 2});
        let patches = vec![
            json!({"count": 1}),
            json!({"count": 2, "status": "closing"}),
        ];
        let folded = fold(&base, Some(&head), &patches).expect("folded");
        assert_eq!(folded, json!({"status": "closing", "count": 2}));
    }

    #[test]
    fn a_stale_base_is_ignored() {
        let base = anchor("obj_2", json!({"count": 0}));
        let head = json!({"base": "obj_1", "count": 1});
        assert!(fold(&base, Some(&head), &[json!({"count": 5})]).is_none());
    }

    #[test]
    fn a_missing_head_or_short_patch_list_is_ignored() {
        let base = anchor("obj_1", json!({"count": 0}));
        assert!(fold(&base, None, &[]).is_none());
        let head = json!({"base": "obj_1", "count": 3});
        assert!(fold(&base, Some(&head), &[json!({"count": 1})]).is_none());
    }
}
