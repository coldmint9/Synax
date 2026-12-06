

use crate::session::tools::{NativeTool, ToolContext, ToolOutput};
use serde_json::{Value, json};
use std::sync::Arc;

pub fn tools() -> Vec<NativeTool> {
    vec![NativeTool::new(
        "echo",
        "Return the input payload unchanged.",
        json!({
            "type": "object",
            "description": "Any JSON payload.",
            "additionalProperties": true
        }),
        Arc::new(|input: Value, _ctx: ToolContext| {
            Box::pin(async move { Ok(ToolOutput::new(json!({ "input": input }), false)) })
        }),
    )]
}
