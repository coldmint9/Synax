use serde_json::Value;





#[derive(Debug, thiserror::Error)]
#[error("request payload is {bytes} bytes, above this endpoint's {limit}-byte limit")]
pub(crate) struct RequestTooLarge {
    pub(crate) bytes: usize,
    pub(crate) limit: usize,
}




/// the request: the retry loop replays it up to three times, and the text stays
/// exactly the explanation the provider attached.
#[derive(Debug, thiserror::Error)]
#[error("{reason}")]
pub(crate) struct ModelRefusal {
    reason: String,
}

impl ModelRefusal {
    pub(crate) fn new(reason: impl Into<String>) -> Self {
        Self {
            reason: reason.into(),
        }
    }
}

#[derive(Debug, thiserror::Error)]
#[error(
    "provider returned invalid JSON arguments for tool '{tool_name}' (call '{call_id}'): {detail}"
)]
pub(crate) struct InvalidToolArguments {
    tool_name: String,
    call_id: String,
    detail: String,
    cut: Option<Cut>,
}




#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Cut {
    
    OutputLimit,
    
    NoFinishMarker,
    
    UnfinishedTail,
}

impl Cut {
    pub(super) fn label(self) -> &'static str {
        match self {
            Self::OutputLimit => "output-limit",
            Self::NoFinishMarker => "no-finish-marker",
            Self::UnfinishedTail => "unfinished-tail",
        }
    }

    fn detail(self) -> &'static str {
        match self {
            Self::OutputLimit => "the response reached the output token limit",
            Self::NoFinishMarker => "the provider ended the reply without a completion marker",
            Self::UnfinishedTail => "the argument JSON stopped before its closing brackets",
        }
    }
}

impl InvalidToolArguments {
    pub(super) fn new(tool_name: &str, call_id: &str, arguments: &str, cut: Option<Cut>) -> Self {
        let mut detail = match serde_json::from_str::<Value>(arguments) {
            Err(error) => error.to_string(),
            Ok(Value::String(inner)) => match serde_json::from_str::<Value>(&inner) {
                Err(error) => format!("encoded arguments: {error}"),
                Ok(_) => "expected a JSON object".into(),
            },
            Ok(_) => "expected a JSON object".into(),
        };
        if let Some(cut) = cut {
            detail.push_str("; ");
            detail.push_str(cut.detail());
        }
        Self {
            tool_name: tool_name.into(),
            call_id: call_id.into(),
            detail,
            cut,
        }
    }

    pub(crate) fn is_truncated(&self) -> bool {
        self.cut.is_some()
    }

    
    
    pub(super) fn cut(&self) -> Option<Cut> {
        self.cut
    }
}




struct Tail {
    open: Vec<char>,
    in_string: bool,
    escaped: bool,
}

fn scan_tail(trimmed: &str) -> Option<Tail> {
    let mut open = Vec::new();
    let mut in_string = false;
    let mut escaped = false;
    for ch in trimmed.chars() {
        if in_string {
            match ch {
                _ if escaped => escaped = false,
                '\\' => escaped = true,
                '"' => in_string = false,
                _ => {}
            }
            continue;
        }
        match ch {
            '"' => in_string = true,
            '{' | '[' => open.push(ch),
            '}' if open.pop() != Some('{') => return None,
            ']' if open.pop() != Some('[') => return None,
            '}' | ']' => {}
            _ => {}
        }
    }
    Some(Tail {
        open,
        in_string,
        escaped,
    })
}

fn closed(trimmed: &str, closers: &str) -> Result<Value, serde_json::Error> {
    let mut candidate = String::with_capacity(trimmed.len() + closers.len());
    candidate.push_str(trimmed);
    candidate.push_str(closers);
    serde_json::from_str::<Value>(&candidate)
}







pub(super) fn tail_is_unfinished(arguments: &str) -> bool {
    let trimmed = arguments.trim_end();
    let Some(tail) = scan_tail(trimmed) else {
        return false;
    };
    if tail.escaped {
        return false;
    }
    let mut closers = String::new();
    if tail.in_string {
        closers.push('"');
    }
    for opener in tail.open.iter().rev() {
        closers.push(if *opener == '{' { '}' } else { ']' });
    }
    if closers.is_empty() {
        return false;
    }
    closed(trimmed, &closers).is_ok()
}










pub(super) fn complete_tool_arguments(arguments: &str) -> Option<serde_json::Map<String, Value>> {
    let trimmed = arguments.trim_end();
    let tail = scan_tail(trimmed)?;
    if tail.open.is_empty() || tail.in_string || tail.escaped {
        return None;
    }
    let mut closers = String::new();
    for opener in tail.open.iter().rev() {
        closers.push(if *opener == '{' { '}' } else { ']' });
    }
    match closed(trimmed, &closers).ok()? {
        Value::Object(object) => Some(object),
        _ => None,
    }
}

pub(super) fn repair_tool_arguments(text: &str) -> Option<serde_json::Map<String, Value>> {
    fn parse(value: &str) -> Option<serde_json::Map<String, Value>> {
        match serde_json::from_str::<Value>(value).ok()? {
            Value::Object(object) => Some(object),
            _ => None,
        }
    }

    let trimmed = text.trim();
    if let Some(object) = parse(trimmed) {
        return Some(object);
    }
    let fenced = trimmed
        .strip_prefix("```json")
        .or_else(|| trimmed.strip_prefix("```JSON"))
        .and_then(|value| value.strip_suffix("```"))
        .map(str::trim);
    if let Some(object) = fenced.and_then(parse) {
        return Some(object);
    }

    let mut repaired = String::with_capacity(trimmed.len() + 32);
    let mut in_string = false;
    let mut escaped = false;
    for ch in trimmed.chars() {
        match ch {
            '"' if !escaped => {
                in_string = !in_string;
                repaired.push('"');
            }
            '\\' if in_string && !escaped => {
                escaped = true;
                repaired.push('\\');
            }
            '\n' if in_string => repaired.push_str("\\n"),
            '\r' if in_string => repaired.push_str("\\r"),
            '\t' if in_string => repaired.push_str("\\t"),
            ch if in_string && ch.is_control() => {
                repaired.push_str(&format!("\\u{:04x}", ch as u32));
            }
            ch => {
                repaired.push(ch);
                escaped = false;
            }
        }
        if escaped && ch != '\\' {
            escaped = false;
        }
    }
    parse(&repaired)
}

#[cfg(test)]
mod tests {
    use super::{
        Cut, InvalidToolArguments, complete_tool_arguments, repair_tool_arguments,
        tail_is_unfinished,
    };

    #[test]
    fn repairs_literal_control_bytes_inside_large_code_strings() {
        let repaired = repair_tool_arguments(
            "{\"path\":\"game.html\",\"content\":\"const title = \\\"鹈鹕\\\";\nconsole.log(title);\"}",
        )
        .expect("literal newline should be escaped");
        assert_eq!(repaired["path"], "game.html");
        assert_eq!(
            repaired["content"],
            "const title = \"鹈鹕\";\nconsole.log(title);"
        );
    }

    #[test]
    fn never_repairs_a_truncated_object() {
        assert!(
            repair_tool_arguments("{\"path\":\"game.html\",\"content\":\"const x = 1").is_none()
        );
    }

    #[test]
    fn strips_json_code_fences_without_changing_unicode() {
        let repaired = repair_tool_arguments("```json\n{\"text\":\"中文\"}\n```").unwrap();
        assert_eq!(repaired["text"], "中文");
    }

    #[test]
    fn a_payload_that_only_lacks_closing_brackets_was_cut() {
        assert!(tail_is_unfinished(
            "{\"edits\":[{\"find\":\"a\",\"replace\":\"b\"},{\"find\":\"c\""
        ));
        assert!(tail_is_unfinished(
            "{\"path\":\"game.html\",\"content\":\"const x = 1"
        ));
    }

    #[test]
    fn a_payload_written_wrong_is_not_a_cut() {
        
        assert!(!tail_is_unfinished("{\"bad\":"));
        assert!(!tail_is_unfinished("{\"a\":1 \"b\":2}"));
        assert!(!tail_is_unfinished("{\"a\":\"x\\"));
        assert!(!tail_is_unfinished("   "));
    }

    #[test]
    fn a_cut_between_values_is_completed_without_inventing_content() {
        let completed = complete_tool_arguments(
            "{\"path\":\"a\",\"edits\":[{\"find\":\"x\",\"replace\":\"y\"}",
        )
        .expect("closing the containers adds no content");
        assert_eq!(completed["path"], "a");
        assert_eq!(completed["edits"][0]["replace"], "y");
        assert_eq!(
            complete_tool_arguments("{\"a\":[1,2").expect("a cut array closes")["a"],
            serde_json::json!([1, 2])
        );
    }

    #[test]
    fn a_cut_inside_a_value_is_never_completed() {
        
        assert!(complete_tool_arguments("{\"path\":\"a\",\"content\":\"const x = 1").is_none());
        
        assert!(complete_tool_arguments("{\"path\":\"a\",").is_none());
        assert!(complete_tool_arguments("{\"path\":\"a\"}").is_none());
    }

    #[test]
    fn cut_evidence_decides_the_retry_and_names_its_reason() {
        let cut =
            InvalidToolArguments::new("patch", "call_0", "{\"edits\":[", Some(Cut::UnfinishedTail));
        assert!(cut.is_truncated());
        let message = cut.to_string();
        assert!(message.contains("call_0"), "{message}");
        assert!(
            message.contains("the argument JSON stopped before its closing brackets"),
            "{message}"
        );
        let malformed = InvalidToolArguments::new("patch", "call_1", "{\"bad\":", None);
        assert!(!malformed.is_truncated());
    }
}
