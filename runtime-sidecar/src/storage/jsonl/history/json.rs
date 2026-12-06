

use serde_json::Value;

use super::wire::HistoryError;


pub fn object(fields: &[(&str, Value)]) -> Value {
    let mut map = serde_json::Map::new();
    for (key, value) in fields {
        map.insert((*key).to_owned(), value.clone());
    }
    Value::Object(map)
}


pub fn empty() -> Value {
    Value::Object(serde_json::Map::new())
}


pub fn text(value: &str) -> Value {
    Value::String(value.to_owned())
}


pub fn number(value: u64) -> Value {
    Value::Number(value.into())
}


pub fn boolean(value: bool) -> Value {
    Value::Bool(value)
}


pub fn array(values: Vec<Value>) -> Value {
    Value::Array(values)
}


pub fn convert_value<T: serde::Serialize>(value: T) -> Result<Value, HistoryError> {
    serde_json::to_value(value)
        .map_err(|error| HistoryError::InvalidCommand(format!("serialization: {error}")))
}
