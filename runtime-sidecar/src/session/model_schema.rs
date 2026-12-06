






use serde_json::{json, Value};

pub const ACTION_TITLE_KEY: &str = "actionTitle";

fn action_title_property() -> Value {
    json!({
        "type": "string",
        "minLength": 1,
        "maxLength": 80,
        "description": "Very short English phrase naming what this call does, shown to the user. Always write it in English, whatever language the user writes in. Do not start with a verb or end with a period."
    })
}





pub fn with_action_title(schema: &Value) -> Value {
    let mut out = match schema {
        Value::Object(_) => schema.clone(),
        Value::Null => json!({ "type": "object" }),
        other => return other.clone(),
    };
    let Some(object) = out.as_object_mut() else {
        return out;
    };
    if object.get("type").is_none() {
        object.insert("type".into(), json!("object"));
    }
    let properties = object.entry("properties").or_insert_with(|| json!({}));
    if let Some(map) = properties.as_object_mut() {
        if !map.contains_key(ACTION_TITLE_KEY) {
            map.insert(ACTION_TITLE_KEY.into(), action_title_property());
        }
    }
    let required = object.entry("required").or_insert_with(|| json!([]));
    if let Some(items) = required.as_array_mut() {
        let already = items
            .iter()
            .any(|item| item.as_str() == Some(ACTION_TITLE_KEY));
        if !already {
            items.insert(0, json!(ACTION_TITLE_KEY));
        }
    }
    out
}





pub fn omit_action_title(input: Value) -> Value {
    match input {
        Value::Object(mut map) => {
            map.remove(ACTION_TITLE_KEY);
            Value::Object(map)
        }
        other => other,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn injects_a_required_action_title_without_dropping_existing_fields() {
        let schema = json!({
            "type": "object",
            "properties": { "command": { "type": "string" } },
            "required": ["command"]
        });
        let projected = with_action_title(&schema);
        assert_eq!(projected["required"], json!(["actionTitle", "command"]));
        assert_eq!(
            projected["properties"]["command"],
            json!({ "type": "string" })
        );
        assert_eq!(projected["properties"]["actionTitle"]["maxLength"], 80);
        
        
        let description = projected["properties"]["actionTitle"]["description"]
            .as_str()
            .expect("action title description");
        assert!(description.contains("English phrase"), "{description}");
        assert!(
            description.contains("Always write it in English"),
            "{description}"
        );
        assert_eq!(with_action_title(&projected), projected);
    }

    #[test]
    fn projects_a_bare_object_schema() {
        let projected = with_action_title(&json!({ "type": "object" }));
        assert_eq!(projected["required"], json!(["actionTitle"]));
        assert!(projected["properties"].get("actionTitle").is_some());
    }

    #[test]
    fn omits_action_title_without_dropping_other_fields() {
        let input = json!({"actionTitle": "Read fixture", "path": "readme.txt"});
        assert_eq!(omit_action_title(input), json!({"path": "readme.txt"}));
        assert_eq!(
            omit_action_title(json!({"path": "readme.txt"})),
            json!({"path": "readme.txt"})
        );
        assert_eq!(omit_action_title(json!("x")), json!("x"));
    }
}
