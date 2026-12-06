








use super::file::{
    MAX_RESULT_BYTES, ProbeOutcome, SearchStatus, Workspace, probe, run_blocking, serialized_len,
    validate_timeout, walk_builder,
};
use crate::session::tools::{Cancellation, NativeTool, ToolContext, ToolError, ToolOutput};
use ignore::overrides::{Override, OverrideBuilder};
use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;
use std::fs;
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

const DEFAULT_SEARCH_LIMIT: u64 = 50;
const SEARCH_LIMIT_CAP: u64 = 200;
const SEARCH_CONTEXT_LINES_CAP: u64 = 5;

const SEARCH_MAX_FILE_BYTES: u64 = 256_000;

const SEARCH_MAX_ENTRIES: u64 = 50_000;
const SEARCH_MAX_SCAN_BYTES: u64 = 64 * 1024 * 1024;
const SAMPLE_BYTES: usize = 8_192;
const SEARCH_PREVIEW_MAX_CHARS: u64 = 240;

pub fn tools() -> Vec<NativeTool> {
    vec![grep_search_tool(), rg_tool()]
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SearchKind {
    
    Grep,
    
    Rg,
}

fn grep_search_tool() -> NativeTool {
    NativeTool::new(
        "grep.search",
        "Search workspace text as a fixed string or regex. Fixed-string by default; supports glob filters, context lines, word boundary and multiline matching.",
        search_schema(SearchKind::Grep),
        Arc::new(|input: Value, ctx: ToolContext| {
            let cancel = ctx.cancel.clone();
            Box::pin(async move {
                run_blocking(move || search(input, ctx, SearchKind::Grep, cancel)).await
            })
        }),
    )
}

fn rg_tool() -> NativeTool {
    NativeTool::new(
        "rg",
        "Search workspace text as a literal or regex pattern. Matching is fixed-string unless regex=true, and case-insensitive unless caseSensitive=true. Oversized limit and contextLines requests clamp to the effective caps.",
        search_schema(SearchKind::Rg),
        Arc::new(|input: Value, ctx: ToolContext| {
            let cancel = ctx.cancel.clone();
            Box::pin(async move {
                run_blocking(move || search(input, ctx, SearchKind::Rg, cancel)).await
            })
        }),
    )
}

fn search_schema(kind: SearchKind) -> Value {
    let limit_max = match kind {
        SearchKind::Grep => Some(SEARCH_LIMIT_CAP),
        SearchKind::Rg => None,
    };
    let context_max = match kind {
        SearchKind::Grep => Some(SEARCH_CONTEXT_LINES_CAP),
        SearchKind::Rg => None,
    };
    let mut limit = json!({
        "type": "integer",
        "minimum": 1,
        "description": "Requested maximum results (default 50, effective cap 200)."
    });
    if let Some(maximum) = limit_max {
        limit["maximum"] = json!(maximum);
    }
    let mut context_lines = json!({
        "type": "integer",
        "minimum": 0,
        "description": "Context lines around each match (default 0, effective cap 5)."
    });
    if let Some(maximum) = context_max {
        context_lines["maximum"] = json!(maximum);
    }
    let mut properties = serde_json::Map::new();
    properties.insert(
        "query".into(),
        json!({
            "type": "string",
            "minLength": 1,
            "description": "Text or regex pattern to search for. Fixed-string unless regex=true."
        }),
    );
    properties.insert(
        "path".into(),
        json!({
            "type": "string",
            "minLength": 1,
            "description": "File or directory to search under (default: workspace root)."
        }),
    );
    properties.insert("limit".into(), limit);
    properties.insert("caseSensitive".into(), json!({ "type": "boolean" }));
    properties.insert(
        "regex".into(),
        json!({
            "type": "boolean",
            "description": "Treat query as regex (default false = fixed-string)."
        }),
    );
    properties.insert(
        "filePattern".into(),
        json!({
            "type": "string",
            "description": "Include glob, for example *.ts or src/**/*.tsx."
        }),
    );
    properties.insert(
        "excludePattern".into(),
        json!({
            "type": "string",
            "description": "Exclude glob, for example *.test.ts."
        }),
    );
    properties.insert("contextLines".into(), context_lines);
    properties.insert("wordBoundary".into(), json!({ "type": "boolean" }));
    properties.insert("multiline".into(), json!({ "type": "boolean" }));
    properties.insert(
        "timeoutMs".into(),
        json!({
            "type": "integer",
            "minimum": 100,
            "maximum": 120000
        }),
    );
    properties.insert("includeIgnored".into(), json!({ "type": "boolean" }));
    json!({
        "type": "object",
        "properties": properties,
        "required": ["query"],
        "additionalProperties": false
    })
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SearchInput {
    #[serde(default)]
    query: Option<String>,
    #[serde(default)]
    timeout_ms: Option<u64>,
    #[serde(default)]
    include_ignored: Option<bool>,
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    limit: Option<u64>,
    #[serde(default)]
    case_sensitive: Option<bool>,
    #[serde(default)]
    regex: Option<bool>,
    #[serde(default)]
    file_pattern: Option<String>,
    #[serde(default)]
    exclude_pattern: Option<String>,
    #[serde(default)]
    context_lines: Option<u64>,
    #[serde(default)]
    word_boundary: Option<bool>,
    #[serde(default)]
    multiline: Option<bool>,
}


#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct PreparedPattern {
    
    pub(super) query: String,
    
    pub(super) multiline: bool,
}







pub(super) fn prepare_pattern(query: &str, regex: bool, multiline: bool) -> PreparedPattern {
    let normalised = query.replace("\r\n", "\n");
    let text = normalised.trim_end_matches('\n');
    let spans_lines =
        text.contains('\n') || (regex && (text.contains("\\n") || text.contains("\\r")));
    PreparedPattern {
        query: text.to_owned(),
        multiline: multiline || spans_lines,
    }
}

fn search(
    input: Value,
    ctx: ToolContext,
    kind: SearchKind,
    cancel: Cancellation,
) -> Result<ToolOutput, ToolError> {
    let input: SearchInput = serde_json::from_value(input)
        .map_err(|error| invalid_input(format!("invalid search input: {error}")))?;
    let Some(query) = input.query.as_deref().filter(|query| !query.is_empty()) else {
        return Err(invalid_input(
            "query is required. Provide a text or regex pattern to search for. Available options: query (required), path, limit, caseSensitive, regex, filePattern, excludePattern, contextLines, wordBoundary, multiline.",
        ));
    };
    if input.limit == Some(0) {
        return Err(invalid_input("limit must be a positive integer."));
    }
    if kind == SearchKind::Grep {
        if input.limit.is_some_and(|limit| limit > SEARCH_LIMIT_CAP) {
            return Err(invalid_input(format!(
                "limit must not exceed {SEARCH_LIMIT_CAP}."
            )));
        }
        if input
            .context_lines
            .is_some_and(|context| context > SEARCH_CONTEXT_LINES_CAP)
        {
            return Err(invalid_input(format!(
                "contextLines must not exceed {SEARCH_CONTEXT_LINES_CAP}."
            )));
        }
    }
    let timeout_ms = validate_timeout(input.timeout_ms)?;
    let regex_mode = input.regex.unwrap_or(false);
    let pattern = prepare_pattern(query, regex_mode, input.multiline.unwrap_or(false));
    if pattern.query.is_empty() {
        return Err(invalid_input(
            "query contains only line breaks. Provide the text to search for on a line instead.",
        ));
    }
    let limit = input
        .limit
        .unwrap_or(DEFAULT_SEARCH_LIMIT)
        .min(SEARCH_LIMIT_CAP);
    let context_lines = input
        .context_lines
        .unwrap_or(0)
        .min(SEARCH_CONTEXT_LINES_CAP) as usize;

    let workspace = Workspace::new(&ctx)?;
    let target = match probe(&workspace, input.path.as_deref().unwrap_or(".")) {
        ProbeOutcome::Found(path) => path,
        ProbeOutcome::Missing(output) => return Ok(output),
        ProbeOutcome::Failed(error) => return Err(error),
    };
    let metadata = fs::metadata(&target)
        .map_err(|error| io_error(format!("cannot stat {}", target.display()), error))?;
    let (cwd, single_file) = if metadata.is_dir() {
        (target.clone(), None)
    } else if metadata.is_file() {
        (
            target
                .parent()
                .map(Path::to_path_buf)
                .unwrap_or_else(|| target.clone()),
            Some(target.clone()),
        )
    } else {
        return Err(invalid_input("path must point to a file or directory."));
    };
    let glob_filter = build_glob_filter(
        &cwd,
        input.file_pattern.as_deref(),
        input.exclude_pattern.as_deref(),
    )?;
    let matcher = compile_pattern(
        &pattern,
        regex_mode,
        input.case_sensitive.unwrap_or(false),
        input.word_boundary.unwrap_or(false),
    )?;

    let deadline = Instant::now() + Duration::from_millis(timeout_ms);
    let mut scan = Scan::new(context_lines, limit as usize);
    let mut status = SearchStatus::Complete;

    if let Some(file) = single_file {
        if cancel.is_cancelled() {
            status = SearchStatus::Cancelled;
        } else if allowed(&glob_filter, &file) && metadata.len() <= SEARCH_MAX_FILE_BYTES {
            scan_file(&file, &workspace, &matcher, &mut scan)?;
        }
    } else {
        let mut entries = 0u64;
        for item in walk_builder(&cwd, input.include_ignored.unwrap_or(false))
            .max_filesize(Some(SEARCH_MAX_FILE_BYTES))
            .build()
        {
            if cancel.is_cancelled() {
                status = SearchStatus::Cancelled;
                break;
            }
            if Instant::now() >= deadline {
                status = SearchStatus::Timeout;
                break;
            }
            let Ok(entry) = item else { continue };
            if entry.depth() == 0 {
                continue;
            }
            entries += 1;
            if entries > SEARCH_MAX_ENTRIES || scan.bytes >= SEARCH_MAX_SCAN_BYTES {
                status = SearchStatus::LimitReached;
                break;
            }
            let Some(file_type) = entry.file_type() else {
                continue;
            };
            if !file_type.is_file() {
                continue;
            }
            let path = entry.path();
            if (!workspace.unrestricted && !path.starts_with(&workspace.root))
                || !allowed(&glob_filter, path)
            {
                continue;
            }
            let Ok(file_metadata) = entry.metadata() else {
                continue;
            };
            if !file_metadata.is_file() || file_metadata.len() > SEARCH_MAX_FILE_BYTES {
                continue;
            }
            scan_file(path, &workspace, &matcher, &mut scan)?;
            if scan.limit_reached {
                break;
            }
        }
    }
    if scan.limit_reached {
        status = SearchStatus::LimitReached;
    }

    let mut result = json!({
        "query": pattern.query,
        "hits": scan.hits,
        "status": status.as_str(),
        "partial": status.partial(),
        "scannedFiles": scan.files,
        "scannedBytes": scan.bytes,
    });
    if kind == SearchKind::Rg {
        result["effectiveLimit"] = json!(limit);
        result["effectiveContextLines"] = json!(context_lines);
    }
    while serialized_len(&result) > MAX_RESULT_BYTES {
        let Some(hits) = result["hits"].as_array_mut() else {
            break;
        };
        if hits.is_empty() {
            break;
        }
        hits.pop();
        result["status"] = Value::String(SearchStatus::LimitReached.as_str().to_owned());
        result["partial"] = Value::Bool(true);
    }
    Ok(ToolOutput::new(result, false))
}

struct Scan {
    hits: Vec<Hit>,
    limit: usize,
    limit_reached: bool,
    files: u64,
    bytes: u64,
    context_lines: usize,
}

impl Scan {
    fn new(context_lines: usize, limit: usize) -> Self {
        Self {
            hits: Vec::new(),
            limit,
            limit_reached: false,
            files: 0,
            bytes: 0,
            context_lines,
        }
    }
}



fn scan_file(
    path: &Path,
    workspace: &Workspace,
    matcher: &Regex,
    scan: &mut Scan,
) -> Result<(), ToolError> {
    let bytes = fs::read(path)
        .map_err(|error| io_error(format!("cannot read {}", path.display()), error))?;
    if looks_binary(&bytes) {
        return Ok(());
    }
    scan.files += 1;
    scan.bytes += bytes.len() as u64;
    let text = String::from_utf8_lossy(&bytes);
    let text_bytes = text.as_bytes();
    let mut line_starts = vec![0usize];
    for (index, byte) in text_bytes.iter().enumerate() {
        if *byte == b'\n' {
            line_starts.push(index + 1);
        }
    }
    let line_count =
        line_starts.len() - usize::from(text_bytes.last() == Some(&b'\n') && line_starts.len() > 1);
    let line_text = |index: usize| -> String {
        let from = line_starts[index];
        let to = line_starts
            .get(index + 1)
            .copied()
            .unwrap_or(text_bytes.len());
        strip_line_ending(&String::from_utf8_lossy(&text_bytes[from..to]))
    };
    let mut seen_lines = HashSet::new();
    for matched in matcher.find_iter(&text) {
        let start_line = line_index(&line_starts, matched.start());
        let end_offset = matched.end().saturating_sub(1).max(matched.start());
        let end_line = line_index(&line_starts, end_offset);
        
        if !seen_lines.insert(start_line) {
            continue;
        }
        let from = line_starts[start_line];
        let to = line_starts
            .get(end_line + 1)
            .copied()
            .unwrap_or(text_bytes.len());
        let preview = strip_line_ending(&String::from_utf8_lossy(&text_bytes[from..to]));
        let (preview, preview_metadata) = preview_value(&preview);
        let (context_before, context_before_metadata, context_after, context_after_metadata) =
            if scan.context_lines > 0 {
                let before_from = start_line.saturating_sub(scan.context_lines);
                let before: Vec<String> = (before_from..start_line)
                    .map(|index| line_text(index))
                    .collect();
                let after_to = (end_line + 1 + scan.context_lines).min(line_count);
                let after: Vec<String> = (end_line + 1..after_to)
                    .map(|index| line_text(index))
                    .collect();
                (
                    Some(before.iter().map(|line| preview_value(line).0).collect()),
                    Some(before.iter().map(|line| preview_value(line).1).collect()),
                    Some(after.iter().map(|line| preview_value(line).0).collect()),
                    Some(after.iter().map(|line| preview_value(line).1).collect()),
                )
            } else {
                (None, None, None, None)
            };
        scan.hits.push(Hit {
            path: workspace.relative(path),
            line: start_line + 1,
            preview,
            preview_metadata,
            context_before,
            context_before_metadata,
            context_after,
            context_after_metadata,
        });
        if scan.hits.len() >= scan.limit {
            scan.limit_reached = true;
            break;
        }
    }
    Ok(())
}

fn line_index(line_starts: &[usize], offset: usize) -> usize {
    line_starts
        .partition_point(|start| *start <= offset)
        .saturating_sub(1)
}

fn strip_line_ending(line: &str) -> String {
    match line.strip_suffix('\n') {
        Some(line) => line.strip_suffix('\r').unwrap_or(line).to_owned(),
        None => line.to_owned(),
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct PreviewMetadata {
    truncated: bool,
    original_length: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Hit {
    path: String,
    line: usize,
    preview: String,
    preview_metadata: PreviewMetadata,
    #[serde(skip_serializing_if = "Option::is_none")]
    context_before: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    context_before_metadata: Option<Vec<PreviewMetadata>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    context_after: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    context_after_metadata: Option<Vec<PreviewMetadata>>,
}


fn preview_value(text: &str) -> (String, PreviewMetadata) {
    let original_length = text.encode_utf16().count();
    let mut units = 0u64;
    let mut end = 0usize;
    for (index, character) in text.char_indices() {
        let width = character.len_utf16() as u64;
        if units + width > SEARCH_PREVIEW_MAX_CHARS {
            break;
        }
        units += width;
        end = index + character.len_utf8();
    }
    (
        text[..end].to_owned(),
        PreviewMetadata {
            truncated: end < text.len(),
            original_length,
        },
    )
}

fn looks_binary(bytes: &[u8]) -> bool {
    let sample = &bytes[..bytes.len().min(SAMPLE_BYTES)];
    let nulls = sample.iter().filter(|byte| **byte == 0).count();
    nulls as f64 > sample.len() as f64 * 0.01
}

fn compile_pattern(
    pattern: &PreparedPattern,
    regex_mode: bool,
    case_sensitive: bool,
    word_boundary: bool,
) -> Result<Regex, ToolError> {
    let body = if regex_mode {
        pattern.query.clone()
    } else {
        regex::escape(&pattern.query)
    };
    let body = if word_boundary {
        format!(r"\b(?:{body})\b")
    } else {
        body
    };
    let mut builder = RegexBuilder::new(&body);
    builder.case_insensitive(!case_sensitive);
    if pattern.multiline {
        builder.multi_line(true).dot_matches_new_line(true);
    }
    builder.build().map_err(|error| {
        invalid_input(format!(
            "The query is not a valid pattern; correct it, or retry with regex: false to search it as fixed text. {error}"
        ))
    })
}

fn build_glob_filter(
    cwd: &Path,
    include: Option<&str>,
    exclude: Option<&str>,
) -> Result<Option<Override>, ToolError> {
    if include.is_none() && exclude.is_none() {
        return Ok(None);
    }
    let mut builder = OverrideBuilder::new(cwd);
    if let Some(include) = include {
        builder.add(include).map_err(glob_error)?;
    }
    if let Some(exclude) = exclude {
        builder.add(&format!("!{exclude}")).map_err(glob_error)?;
    }
    Ok(Some(builder.build().map_err(glob_error)?))
}

fn glob_error(error: ignore::Error) -> ToolError {
    invalid_input(format!(
        "filePattern or excludePattern is not a valid glob; simplify it (for example \"*.ts\") and retry: {error}"
    ))
}

fn allowed(filter: &Option<Override>, path: &Path) -> bool {
    filter
        .as_ref()
        .map(|filter| !filter.matched(path, false).is_ignore())
        .unwrap_or(true)
}

fn invalid_input(message: impl Into<String>) -> ToolError {
    ToolError::new("INVALID_INPUT", message)
}

fn io_error(context: String, error: std::io::Error) -> ToolError {
    let code = match error.kind() {
        std::io::ErrorKind::NotFound => "NOT_FOUND",
        std::io::ErrorKind::PermissionDenied => "PERMISSION_DENIED",
        _ => "FILE_IO_ERROR",
    };
    ToolError::new(code, format!("{context}: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::tools::Cancellation;
    use serde_json::Value;
    use std::path::Path;
    use tempfile::TempDir;

    fn context(root: &Path) -> ToolContext {
        ToolContext {
            session_id: "s_test".into(),
            run_id: "r_test".into(),
            workspace_root: root.to_path_buf(),
            read_only: false,
            unrestricted: false,
            idle_timeout_ms: None,
            cancel: Cancellation::new(),
        }
    }

    fn workspace() -> TempDir {
        tempfile::tempdir().expect("workspace")
    }

    fn write(root: &Path, path: &str, content: impl AsRef<[u8]>) {
        let path = root.join(path);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).expect("mkdir");
        }
        fs::write(path, content).expect("write");
    }

    fn run(root: &Path, kind: SearchKind, input: Value) -> Value {
        search(input, context(root), kind, Cancellation::new())
            .expect("search")
            .result
    }

    

    #[test]
    fn prepare_pattern_matches_the_typescript_contract() {
        assert_eq!(
            prepare_pattern("needle", false, false),
            PreparedPattern {
                query: "needle".into(),
                multiline: false
            }
        );
        assert_eq!(
            prepare_pattern("needle\n", false, false),
            PreparedPattern {
                query: "needle".into(),
                multiline: false
            }
        );
        assert_eq!(
            prepare_pattern("needle\r\n\r\n", false, false),
            PreparedPattern {
                query: "needle".into(),
                multiline: false
            }
        );
        assert_eq!(
            prepare_pattern("alpha\r\nbeta\r\n", false, false),
            PreparedPattern {
                query: "alpha\nbeta".into(),
                multiline: true
            }
        );
        assert_eq!(
            prepare_pattern("alpha\\nbeta", true, false),
            PreparedPattern {
                query: "alpha\\nbeta".into(),
                multiline: true
            }
        );
        assert_eq!(
            prepare_pattern("alpha\\nbeta", false, false).multiline,
            false
        );
        assert_eq!(prepare_pattern("\n\n", false, false).query, "");
        assert!(prepare_pattern("needle", false, true).multiline);
    }

    #[test]
    fn search_rejects_a_query_with_only_line_breaks() {
        let workspace = workspace();
        let error = search(
            json!({"query": "\n"}),
            context(workspace.path()),
            SearchKind::Grep,
            Cancellation::new(),
        )
        .expect_err("empty query");
        assert_eq!(error.code, "INVALID_INPUT");
        assert!(error.message.contains("only line breaks"));
    }

    #[test]
    fn search_requires_a_query() {
        let workspace = workspace();
        for input in [json!({}), json!({"query": ""})] {
            let error = search(
                input,
                context(workspace.path()),
                SearchKind::Grep,
                Cancellation::new(),
            )
            .expect_err("query required");
            assert_eq!(error.code, "INVALID_INPUT");
            assert!(error.message.contains("query is required"));
        }
    }

    

    #[test]
    fn search_is_fixed_string_and_case_insensitive_by_default() {
        let workspace = workspace();
        write(workspace.path(), "a.txt", "Needle here\nother\n");
        write(workspace.path(), "b.txt", "needle there\n");

        let result = run(
            workspace.path(),
            SearchKind::Grep,
            json!({"query": "needle"}),
        );
        assert_eq!(result["query"], "needle");
        assert_eq!(result["status"], "complete");
        assert_eq!(result["partial"], false);
        let hits = result["hits"].as_array().expect("hits");
        assert_eq!(hits.len(), 2);
        let paths: Vec<&str> = hits.iter().filter_map(|hit| hit["path"].as_str()).collect();
        assert_eq!(paths, vec!["a.txt", "b.txt"]);
        assert_eq!(hits[0]["line"], 1);
        assert_eq!(hits[0]["preview"], "Needle here");
        assert_eq!(hits[0]["previewMetadata"]["truncated"], false);
        assert_eq!(hits[0]["previewMetadata"]["originalLength"], 11);
        assert!(hits[0].get("contextBefore").is_none());

        let sensitive = run(
            workspace.path(),
            SearchKind::Grep,
            json!({"query": "needle", "caseSensitive": true}),
        );
        assert_eq!(sensitive["hits"].as_array().expect("hits").len(), 1);
        assert_eq!(sensitive["hits"][0]["path"], "b.txt");
    }

    #[test]
    fn search_honors_regex_mode() {
        let workspace = workspace();
        write(workspace.path(), "a.txt", "foo(1)\nfoo1\n");
        let literal = run(
            workspace.path(),
            SearchKind::Grep,
            json!({"query": "foo(1)"}),
        );
        assert_eq!(literal["hits"].as_array().expect("hits").len(), 1);
        assert_eq!(literal["hits"][0]["preview"], "foo(1)");

        let regex = run(
            workspace.path(),
            SearchKind::Grep,
            json!({"query": "foo\\(\\d\\)", "regex": true}),
        );
        assert_eq!(regex["hits"].as_array().expect("hits").len(), 1);

        let alternation = run(
            workspace.path(),
            SearchKind::Grep,
            json!({"query": "foo\\(1\\)|foo1", "regex": true}),
        );
        assert_eq!(alternation["hits"].as_array().expect("hits").len(), 2);
    }

    #[test]
    fn search_reports_an_invalid_regex_as_a_query_problem() {
        let workspace = workspace();
        write(workspace.path(), "a.txt", "text\n");
        let error = search(
            json!({"query": "foo(", "regex": true}),
            context(workspace.path()),
            SearchKind::Grep,
            Cancellation::new(),
        )
        .expect_err("invalid regex");
        assert_eq!(error.code, "INVALID_INPUT");
        assert!(error.message.contains("not a valid pattern"));
        assert!(error.message.contains("regex: false"));
    }

    #[test]
    fn search_matches_word_boundaries() {
        let workspace = workspace();
        write(workspace.path(), "a.txt", "cat concatenate cat\n");
        let result = run(
            workspace.path(),
            SearchKind::Grep,
            json!({"query": "cat", "wordBoundary": true}),
        );
        assert_eq!(result["hits"].as_array().expect("hits").len(), 1);
        assert_eq!(result["hits"][0]["preview"], "cat concatenate cat");
    }

    #[test]
    fn search_matches_a_multiline_query() {
        let workspace = workspace();
        write(workspace.path(), "a.txt", "alpha\nbeta\ngamma\n");
        let result = run(
            workspace.path(),
            SearchKind::Grep,
            json!({"query": "alpha\nbeta\n"}),
        );
        assert_eq!(result["query"], "alpha\nbeta");
        let hits = result["hits"].as_array().expect("hits");
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0]["line"], 1);
        assert_eq!(hits[0]["preview"], "alpha\nbeta");
    }

    

    #[test]
    fn search_matches_inside_a_single_file_target() {
        let workspace = workspace();
        write(workspace.path(), "nested/a.txt", "needle\n");
        write(workspace.path(), "nested/b.txt", "needle\n");
        let result = run(
            workspace.path(),
            SearchKind::Grep,
            json!({"query": "needle", "path": "nested/a.txt"}),
        );
        let hits = result["hits"].as_array().expect("hits");
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0]["path"], "nested/a.txt");
    }

    #[test]
    fn search_applies_include_and_exclude_globs() {
        let workspace = workspace();
        write(workspace.path(), "src/a.ts", "needle\n");
        write(workspace.path(), "src/a.test.ts", "needle\n");
        write(workspace.path(), "src/b.md", "needle\n");
        let result = run(
            workspace.path(),
            SearchKind::Grep,
            json!({
                "query": "needle",
                "filePattern": "*.ts",
                "excludePattern": "*.test.ts",
            }),
        );
        let hits = result["hits"].as_array().expect("hits");
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0]["path"], "src/a.ts");
    }

    #[test]
    fn search_skips_hidden_files_unless_ignored_are_included() {
        let workspace = workspace();
        write(workspace.path(), ".hidden.txt", "needle\n");
        write(workspace.path(), "visible.txt", "needle\n");
        let default = run(
            workspace.path(),
            SearchKind::Grep,
            json!({"query": "needle"}),
        );
        assert_eq!(default["hits"].as_array().expect("hits").len(), 1);
        let included = run(
            workspace.path(),
            SearchKind::Grep,
            json!({"query": "needle", "includeIgnored": true}),
        );
        assert_eq!(included["hits"].as_array().expect("hits").len(), 2);
    }

    #[test]
    fn search_skips_large_and_binary_files() {
        let workspace = workspace();
        write(workspace.path(), "large.txt", "needle\n".repeat(40_000));
        write(workspace.path(), "binary.txt", [0u8, 0, 0, b'n']);
        write(workspace.path(), "small.txt", "needle\n");
        let result = run(
            workspace.path(),
            SearchKind::Grep,
            json!({"query": "needle"}),
        );
        let hits = result["hits"].as_array().expect("hits");
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0]["path"], "small.txt");
    }

    #[cfg(unix)]
    #[test]
    fn search_does_not_follow_symlinks_out_of_the_workspace() {
        let root = workspace();
        let outside = workspace();
        write(outside.path(), "secret.txt", "needle\n");
        std::os::unix::fs::symlink(
            outside.path().join("secret.txt"),
            root.path().join("link.txt"),
        )
        .expect("symlink");
        let result = run(root.path(), SearchKind::Grep, json!({"query": "needle"}));
        assert_eq!(result["hits"], json!([]));
    }

    #[test]
    fn search_reports_a_missing_path_as_recoverable_data() {
        let workspace = workspace();
        write(workspace.path(), "a.txt", "needle\n");
        let output = search(
            json!({"query": "needle", "path": "missing"}),
            context(workspace.path()),
            SearchKind::Grep,
            Cancellation::new(),
        )
        .expect("not found is data");
        assert!(!output.is_error);
        assert_eq!(output.result["status"], "not_found");
        assert_eq!(output.result["code"], "READ_PATH_NOT_FOUND");
        assert_eq!(output.result["suggestedCall"]["toolId"], "file.list");
    }

    

    #[test]
    fn search_truncates_previews_and_reports_the_original_length() {
        let workspace = workspace();
        let line = format!("needle{}\n", "x".repeat(500));
        write(workspace.path(), "a.txt", &line);
        let result = run(
            workspace.path(),
            SearchKind::Grep,
            json!({"query": "needle"}),
        );
        let hit = &result["hits"][0];
        let preview = hit["preview"].as_str().expect("preview");
        assert_eq!(preview.len(), 240);
        assert_eq!(hit["previewMetadata"]["truncated"], true);
        assert_eq!(hit["previewMetadata"]["originalLength"], 506);
    }

    #[test]
    fn search_returns_context_lines_with_metadata() {
        let workspace = workspace();
        write(workspace.path(), "a.txt", "before\nline needle\nafter\n");
        let result = run(
            workspace.path(),
            SearchKind::Grep,
            json!({"query": "needle", "contextLines": 1}),
        );
        let hit = &result["hits"][0];
        assert_eq!(hit["contextBefore"], json!(["before"]));
        assert_eq!(hit["contextAfter"], json!(["after"]));
        assert_eq!(
            hit["contextBeforeMetadata"],
            json!([{"truncated": false, "originalLength": 6}])
        );
        assert_eq!(
            hit["contextAfterMetadata"],
            json!([{"truncated": false, "originalLength": 5}])
        );
    }

    #[test]
    fn search_reports_one_hit_per_matched_line() {
        let workspace = workspace();
        write(workspace.path(), "a.txt", "needle needle needle\nother\n");
        let result = run(
            workspace.path(),
            SearchKind::Grep,
            json!({"query": "needle"}),
        );
        let hits = result["hits"].as_array().expect("hits");
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0]["line"], 1);
        assert_eq!(hits[0]["preview"], "needle needle needle");
    }

    #[test]
    fn search_stops_at_the_limit_and_reports_limit_reached() {
        let workspace = workspace();
        write(
            workspace.path(),
            "a.txt",
            (1..=10)
                .map(|i| format!("needle {i}\n"))
                .collect::<String>(),
        );
        let result = run(
            workspace.path(),
            SearchKind::Grep,
            json!({"query": "needle", "limit": 3}),
        );
        assert_eq!(result["hits"].as_array().expect("hits").len(), 3);
        assert_eq!(result["status"], "limit_reached");
        assert_eq!(result["partial"], true);
        assert_eq!(result["scannedFiles"], 1);
        assert!(result["scannedBytes"].as_u64().expect("bytes") > 0);
    }

    #[test]
    fn rg_reports_effective_budgets_and_clamps_oversized_requests() {
        let workspace = workspace();
        write(workspace.path(), "a.txt", "needle\n".repeat(10));
        let result = run(
            workspace.path(),
            SearchKind::Rg,
            json!({"query": "needle", "limit": 9_999, "contextLines": 9_999}),
        );
        assert_eq!(result["effectiveLimit"], 200);
        assert_eq!(result["effectiveContextLines"], 5);
        assert_eq!(result["hits"].as_array().expect("hits").len(), 10);
        assert_eq!(result["status"], "complete");
        assert!(result.get("query").is_some());
    }

    #[test]
    fn grep_rejects_budgets_above_its_schema_caps() {
        let workspace = workspace();
        write(workspace.path(), "a.txt", "needle\n");
        for input in [
            json!({"query": "needle", "limit": 201}),
            json!({"query": "needle", "contextLines": 6}),
        ] {
            let error = search(
                input,
                context(workspace.path()),
                SearchKind::Grep,
                Cancellation::new(),
            )
            .expect_err("schema cap");
            assert_eq!(error.code, "INVALID_INPUT");
        }
    }

    #[test]
    fn search_rejects_an_invalid_glob_filter() {
        let workspace = workspace();
        write(workspace.path(), "a.txt", "needle\n");
        let error = search(
            json!({"query": "needle", "filePattern": "a[["}),
            context(workspace.path()),
            SearchKind::Grep,
            Cancellation::new(),
        )
        .expect_err("bad glob");
        assert_eq!(error.code, "INVALID_INPUT");
        assert!(error.message.contains("glob"));
    }

    #[test]
    fn search_rejects_an_invalid_timeout() {
        let workspace = workspace();
        let error = search(
            json!({"query": "needle", "timeoutMs": 99}),
            context(workspace.path()),
            SearchKind::Grep,
            Cancellation::new(),
        )
        .expect_err("timeout");
        assert_eq!(error.code, "INVALID_INPUT");
    }

    #[test]
    fn search_caps_the_result_body() {
        let workspace = workspace();
        let long = "甲".repeat(200);
        let mut content = String::new();
        for _ in 0..300 {
            content.push_str("needle ");
            content.push_str(&long);
            content.push('\n');
        }
        write(workspace.path(), "big.txt", &content);
        let result = run(
            workspace.path(),
            SearchKind::Grep,
            json!({"query": "needle", "limit": 200, "contextLines": 5}),
        );
        assert!(serialized_len(&result) <= MAX_RESULT_BYTES);
        assert_eq!(result["status"], "limit_reached");
        assert_eq!(result["partial"], true);
        assert!(
            result["hits"].as_array().expect("hits").len() < 200,
            "the body cap must drop hits before the sidecar answers"
        );
    }

    #[test]
    fn search_honors_cancellation() {
        let workspace = workspace();
        write(workspace.path(), "a.txt", "needle\n");
        let cancel = Cancellation::new();
        cancel.cancel();
        let result = search(
            json!({"query": "needle"}),
            ToolContext {
                cancel: cancel.clone(),
                ..context(workspace.path())
            },
            SearchKind::Grep,
            cancel,
        )
        .expect("cancelled search")
        .result;
        assert_eq!(result["status"], "cancelled");
        assert_eq!(result["partial"], true);
        assert_eq!(result["hits"], json!([]));
    }
}
