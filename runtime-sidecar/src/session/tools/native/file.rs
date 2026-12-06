











use crate::session::tools::{Cancellation, NativeTool, ToolContext, ToolError, ToolOutput};
use ignore::WalkBuilder;
use ignore::overrides::{Override, OverrideBuilder};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashSet;
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant, UNIX_EPOCH};


const DEFAULT_MAX_BYTES: u64 = 64_000;

const MIN_PAGE_BYTES: u64 = 4;

const HARD_MAX_BYTES: u64 = 64_000;

const SAMPLE_BYTES: u64 = 8_192;

const MAX_LINE_SCAN_BYTES: u64 = 16 * 1024 * 1024;

const DEFAULT_LINE_COUNT: u64 = 40;
const HARD_LINE_COUNT: u64 = 1_000;

const DEFAULT_LIST_LIMIT: u64 = 100;
const LIST_LIMIT_CAP: u64 = 300;
const DEFAULT_GLOB_LIMIT: u64 = 100;
const GLOB_LIMIT_CAP: u64 = 300;


const SEARCH_MAX_ENTRIES: u64 = 50_000;

pub(super) const DEFAULT_SEARCH_TIMEOUT_MS: u64 = 30_000;

pub(super) const MAX_RESULT_BYTES: usize = 1024 * 1024;
const MAX_STAT_PATHS: usize = 1_024;


pub fn tools() -> Vec<NativeTool> {
    vec![read_tool(), list_tool(), glob_tool(), stat_batch_tool()]
}




pub(super) struct Workspace {
    pub(super) root: PathBuf,
    
    pub(super) unrestricted: bool,
}

impl Workspace {
    pub(super) fn new(ctx: &ToolContext) -> Result<Self, ToolError> {
        let root = fs::canonicalize(&ctx.workspace_root).map_err(|error| {
            ToolError::new(
                "INVALID_WORKSPACE",
                format!(
                    "workspace root is unavailable ({}): {error}",
                    display(&ctx.workspace_root)
                ),
            )
        })?;
        if !root.is_dir() {
            return Err(ToolError::new(
                "INVALID_WORKSPACE",
                format!("workspace root is not a directory: {}", display(&root)),
            ));
        }
        Ok(Self {
            root,
            unrestricted: ctx.unrestricted,
        })
    }

    
    pub(super) fn relative(&self, path: &Path) -> String {
        match path.strip_prefix(&self.root) {
            Ok(relative) if relative.as_os_str().is_empty() => ".".to_owned(),
            Ok(relative) => relative
                .components()
                .map(|component| component.as_os_str().to_string_lossy())
                .collect::<Vec<_>>()
                .join("/"),
            Err(_) => display(path).replace('\\', "/"),
        }
    }
}



pub(super) enum ProbeOutcome {
    Found(PathBuf),
    
    Missing(ToolOutput),
    Failed(ToolError),
}





pub(super) fn probe(workspace: &Workspace, input: &str) -> ProbeOutcome {
    if input.contains('\0') {
        return ProbeOutcome::Failed(invalid_path("path contains a NUL byte"));
    }
    let candidate = Path::new(input);
    if !workspace.unrestricted {
        for component in candidate.components() {
            if matches!(component, Component::ParentDir) {
                return ProbeOutcome::Failed(invalid_path(format!(
                    "path must not contain '..': {input}"
                )));
            }
        }
    }
    let joined = if candidate.is_absolute() {
        candidate.to_path_buf()
    } else {
        workspace.root.join(candidate)
    };
    match fs::canonicalize(&joined) {
        Ok(path) => {
            if !workspace.unrestricted && !path.starts_with(&workspace.root) {
                return ProbeOutcome::Failed(invalid_path(format!(
                    "path escapes the workspace: {input}"
                )));
            }
            ProbeOutcome::Found(path)
        }
        Err(error)
            if matches!(
                error.kind(),
                std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
            ) =>
        {
            let reason = match error.kind() {
                std::io::ErrorKind::NotADirectory => "ENOTDIR",
                _ => "ENOENT",
            };
            let nearest =
                nearest_existing_directory(&joined).unwrap_or_else(|| workspace.root.clone());
            
            if !workspace.unrestricted
                && let Ok(canonical) = fs::canonicalize(&nearest)
                && !canonical.starts_with(&workspace.root)
            {
                return ProbeOutcome::Failed(invalid_path(format!(
                    "path escapes the workspace: {input}"
                )));
            }
            ProbeOutcome::Missing(not_found_output(workspace, &joined, &nearest, reason))
        }
        Err(error) => ProbeOutcome::Failed(io_error(&format!("cannot resolve {input}"), error)),
    }
}

fn nearest_existing_directory(absolute: &Path) -> Option<PathBuf> {
    let mut current = absolute.parent()?;
    loop {
        if current.is_dir() {
            return Some(current.to_path_buf());
        }
        current = current.parent()?;
    }
}


fn not_found_output(
    workspace: &Workspace,
    absolute: &Path,
    nearest: &Path,
    reason: &str,
) -> ToolOutput {
    ToolOutput::new(
        json!({
            "status": "not_found",
            "code": "READ_PATH_NOT_FOUND",
            "recoverable": true,
            "path": workspace.relative(absolute),
            "reason": reason,
            "suggestedCall": {
                "toolId": "file.list",
                "args": { "path": workspace.relative(nearest) },
            },
            "hint": "The requested path was not found; no target content was read or searched. Discover an existing path before retrying; do not repeat the unchanged call.",
        }),
        false,
    )
}






pub(super) async fn run_blocking<F>(work: F) -> Result<ToolOutput, ToolError>
where
    F: FnOnce() -> Result<ToolOutput, ToolError> + Send + 'static,
{
    tokio::task::spawn_blocking(work).await.map_err(|error| {
        ToolError::new(
            "TOOL_TASK_FAILED",
            format!("file tool task did not complete: {error}"),
        )
    })?
}



fn read_tool() -> NativeTool {
    NativeTool::new(
        "file.read",
        "Read a bounded UTF-8 page from an existing text file. Pick one paging mode per call: a line page (startLine, optional lineCount) or a byte page (byteOffset with expectedRevision). Rejects directories and binary files.",
        json!({
            "type": "object",
            "properties": {
                "path": {
                    "type": "string",
                    "minLength": 1,
                    "description": "File path relative to the workspace root."
                },
                "maxBytes": {
                    "type": "integer",
                    "minimum": 1,
                    "description": "Requested bytes per page (default 64000; effective range 4-64000). Larger requests are bounded, not rejected."
                },
                "byteOffset": {
                    "type": "integer",
                    "minimum": 0,
                    "description": "Byte offset for a later byte page; use the previous page's nextByteOffset."
                },
                "startLine": {
                    "type": "integer",
                    "minimum": 1,
                    "description": "1-based first line for a line page; continue it with nextStartLine."
                },
                "lineCount": {
                    "type": "integer",
                    "minimum": 1,
                    "description": "Requested lines; without startLine it counts from line 1 (default 40, effective cap 1000)."
                },
                "expectedRevision": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 256,
                    "description": "Revision returned by the previous page; required when byteOffset is non-zero."
                }
            },
            "required": ["path"],
            "additionalProperties": false
        }),
        Arc::new(|input: Value, ctx: ToolContext| {
            Box::pin(async move { run_blocking(move || read(input, ctx)).await })
        }),
    )
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReadInput {
    path: String,
    #[serde(default)]
    max_bytes: Option<u64>,
    #[serde(default)]
    byte_offset: Option<u64>,
    #[serde(default)]
    start_line: Option<u64>,
    #[serde(default)]
    line_count: Option<u64>,
    #[serde(default)]
    expected_revision: Option<String>,
}

fn read(input: Value, ctx: ToolContext) -> Result<ToolOutput, ToolError> {
    let input: ReadInput = serde_json::from_value(input)
        .map_err(|error| invalid_input(format!("invalid file.read input: {error}")))?;
    if input.path.is_empty() {
        return Err(invalid_input("path is required."));
    }
    if input.max_bytes == Some(0) {
        return Err(invalid_input("maxBytes must be a positive integer."));
    }
    if input.start_line == Some(0) {
        return Err(invalid_input("startLine must be at least 1."));
    }
    if input.line_count == Some(0) {
        return Err(invalid_input("lineCount must be at least 1."));
    }
    if let Some(revision) = &input.expected_revision {
        if revision.is_empty() || revision.chars().count() > 256 {
            return Err(invalid_input("expectedRevision must be 1-256 characters."));
        }
    }

    let line_start = input.start_line.or_else(|| input.line_count.map(|_| 1));
    let byte_offset = input.byte_offset.unwrap_or(0);
    if line_start.is_some() && byte_offset > 0 {
        return Err(invalid_input(
            "Page by lines (startLine, lineCount) or by bytes (byteOffset, expectedRevision), not both; drop byteOffset here.",
        ));
    }
    if byte_offset > 0 && input.expected_revision.is_none() {
        return Err(invalid_input(
            "expectedRevision is required when byteOffset is non-zero. Use the revision returned by the previous file.read page.",
        ));
    }

    
    if is_binary_path(Path::new(&input.path)) {
        return Err(ToolError::new(
            "BINARY_FILE",
            format!(
                "Refused: \"{}\" appears to be a binary file. file.read only supports text files.",
                input.path
            ),
        ));
    }

    let workspace = Workspace::new(&ctx)?;
    let path = match probe(&workspace, &input.path) {
        ProbeOutcome::Found(path) => path,
        
        ProbeOutcome::Missing(output) => {
            let path = output
                .result
                .get("path")
                .and_then(Value::as_str)
                .unwrap_or(input.path.as_str());
            return Err(ToolError::new(
                "NOT_FOUND",
                format!("cannot resolve {path}: no such file or directory"),
            ));
        }
        ProbeOutcome::Failed(error) => return Err(error),
    };

    let effective_max_bytes = input
        .max_bytes
        .unwrap_or(DEFAULT_MAX_BYTES)
        .clamp(MIN_PAGE_BYTES, HARD_MAX_BYTES);
    let effective_line_count = line_start.map(|_| {
        input
            .line_count
            .unwrap_or(DEFAULT_LINE_COUNT)
            .min(HARD_LINE_COUNT)
    });

    let page = read_page(
        &path,
        byte_offset,
        effective_max_bytes,
        input.expected_revision.as_deref(),
        line_start.map(|start| (start, effective_line_count.unwrap_or(DEFAULT_LINE_COUNT))),
    )?;

    let mut result = serde_json::Map::new();
    result.insert("path".into(), Value::String(workspace.relative(&page.path)));
    result.insert("content".into(), Value::String(page.content));
    result.insert("truncated".into(), Value::Bool(!page.eof));
    result.insert("totalBytes".into(), json!(page.total_bytes));
    let byte_cursor = line_start.is_none() || page.line_complete == Some(false);
    if byte_cursor {
        result.insert("byteOffset".into(), json!(page.byte_offset));
        result.insert(
            "nextByteOffset".into(),
            if page.eof {
                Value::Null
            } else {
                json!(page.byte_offset + page.bytes_read as u64)
            },
        );
    }
    if let (Some(start_line), Some(end_line)) = (page.start_line, page.end_line) {
        result.insert("startLine".into(), json!(start_line));
        result.insert("endLine".into(), json!(end_line));
        result.insert("lineCount".into(), json!(page.line_count));
        result.insert(
            "lineComplete".into(),
            Value::Bool(page.line_complete.unwrap_or(false)),
        );
        result.insert(
            "effectiveLineCount".into(),
            json!(effective_line_count.unwrap_or(DEFAULT_LINE_COUNT)),
        );
        result.insert(
            "nextStartLine".into(),
            if page.eof {
                Value::Null
            } else {
                json!(end_line + 1)
            },
        );
    }
    result.insert("eof".into(), Value::Bool(page.eof));
    result.insert("bytesRead".into(), json!(page.bytes_read));
    result.insert("revision".into(), Value::String(page.revision));
    result.insert("effectiveMaxBytes".into(), json!(effective_max_bytes));

    Ok(ToolOutput::new(Value::Object(result), false))
}

struct FilePage {
    path: PathBuf,
    content: String,
    total_bytes: u64,
    revision: String,
    eof: bool,
    byte_offset: u64,
    bytes_read: usize,
    start_line: Option<u64>,
    end_line: Option<i64>,
    line_count: Option<u64>,
    line_complete: Option<bool>,
}



fn read_page(
    path: &Path,
    byte_offset: u64,
    max_bytes: u64,
    expected_revision: Option<&str>,
    lines: Option<(u64, u64)>,
) -> Result<FilePage, ToolError> {
    let metadata = fs::metadata(path)
        .map_err(|error| io_error(&format!("cannot stat {}", display(path)), error))?;
    if metadata.is_dir() {
        return Err(ToolError::new(
            "IS_DIRECTORY",
            format!("file.read cannot read a directory: {}", display(path)),
        ));
    }
    if !metadata.is_file() {
        return Err(ToolError::new(
            "NOT_A_FILE",
            format!("path must point to a file: {}", display(path)),
        ));
    }
    let total_bytes = metadata.len();
    let revision = revision_of(&metadata);
    if let Some(expected) = expected_revision {
        if expected != revision {
            return Err(changed_error());
        }
    }
    if byte_offset > total_bytes {
        return Err(ToolError::new(
            "INVALID_PAGE",
            format!(
                "byteOffset exceeds file size {total_bytes}; use a returned nextByteOffset or restart at 0."
            ),
        ));
    }
    if let Some((start_line, line_count)) = lines {
        if start_line < 1 || line_count < 1 || line_count > HARD_LINE_COUNT {
            return Err(ToolError::new(
                "INVALID_PAGE",
                "Invalid line range: startLine >= 1, lineCount 1-1000, and no byteOffset.",
            ));
        }
    }

    let mut file = fs::File::open(path)
        .map_err(|error| io_error(&format!("cannot open {}", display(path)), error))?;
    let opened = file
        .metadata()
        .map_err(|error| io_error(&format!("cannot stat {}", display(path)), error))?;
    if !opened.is_file() || revision_of(&opened) != revision {
        return Err(changed_error());
    }

    let page_offset = match lines {
        Some((start_line, _)) => line_offset(&mut file, total_bytes, start_line)?,
        None => byte_offset,
    };
    let sample_length = total_bytes.min(SAMPLE_BYTES);
    let read_length = if page_offset == 0 {
        total_bytes.min(sample_length.max(max_bytes.saturating_add(1)))
    } else {
        (total_bytes - page_offset).min(max_bytes.saturating_add(1))
    };
    let buffer = read_range(&mut file, page_offset, read_length as usize)?;
    if page_offset == 0 {
        assert_text(&buffer)?;
    } else {
        let header = read_range(&mut file, 0, sample_length as usize)?;
        assert_text(&header)?;
    }
    assert_text(&buffer)?;
    if buffer.first().is_some_and(|byte| byte & 0xc0 == 0x80) {
        return Err(ToolError::new(
            "INVALID_PAGE_OFFSET",
            "byteOffset is inside a UTF-8 character. Use nextByteOffset returned by file.read.",
        ));
    }

    let mut end = (max_bytes as usize).min(buffer.len());
    if let Some((_, line_count)) = lines {
        let mut newline: Option<usize> = None;
        for count in 0..line_count {
            let search_from = newline.map(|index| index + 1).unwrap_or(0);
            match buffer[search_from..].iter().position(|byte| *byte == b'\n') {
                Some(relative) => {
                    let index = search_from + relative;
                    if index >= end {
                        break;
                    }
                    if count + 1 == line_count {
                        end = index + 1;
                    }
                    newline = Some(index);
                }
                None => break,
            }
        }
    }
    
    while end > 0 && end < buffer.len() && buffer[end] & 0xc0 == 0x80 {
        end -= 1;
    }
    if !buffer.is_empty() && end == 0 {
        return Err(ToolError::new(
            "INVALID_UTF8",
            "Invalid UTF-8 text at the requested page boundary.",
        ));
    }
    let bytes = &buffer[..end];
    let content = std::str::from_utf8(bytes).map_err(|_| {
        ToolError::new(
            "INVALID_UTF8",
            "Refused: file page is not valid UTF-8 text. Use a suitable media or encoding-aware tool.",
        )
    })?;
    let content = content.to_owned();

    if revision_of(
        &file
            .metadata()
            .map_err(|error| io_error(&format!("cannot stat {}", display(path)), error))?,
    ) != revision
        || revision_of(
            &fs::metadata(path)
                .map_err(|error| io_error(&format!("cannot stat {}", display(path)), error))?,
        ) != revision
    {
        return Err(changed_error());
    }

    let eof = page_offset + bytes.len() as u64 == total_bytes;
    let (start_line, end_line, line_count, line_complete) = match lines {
        Some((start_line, _)) => {
            let mut line_count = 0u64;
            if !bytes.is_empty() {
                line_count = bytes.iter().filter(|byte| **byte == b'\n').count() as u64;
                if bytes.last() != Some(&b'\n') {
                    line_count += 1;
                }
            }
            (
                Some(start_line),
                Some(start_line as i64 + line_count as i64 - 1),
                Some(line_count),
                Some(eof || bytes.last() == Some(&b'\n')),
            )
        }
        None => (None, None, None, None),
    };

    Ok(FilePage {
        path: path.to_path_buf(),
        content,
        total_bytes,
        revision,
        eof,
        byte_offset: page_offset,
        bytes_read: bytes.len(),
        start_line,
        end_line,
        line_count,
        line_complete,
    })
}



fn line_offset(file: &mut fs::File, size: u64, start_line: u64) -> Result<u64, ToolError> {
    let mut line = 1u64;
    let mut offset = 0u64;
    while line < start_line && offset < size {
        if offset >= MAX_LINE_SCAN_BYTES {
            return Err(ToolError::new(
                "LINE_SCAN_BUDGET",
                "Line lookup exceeds the 16 MiB scan budget. Use file.read byteOffset/nextByteOffset pagination with expectedRevision instead.",
            ));
        }
        let length = SAMPLE_BYTES
            .min(size - offset)
            .min(MAX_LINE_SCAN_BYTES - offset);
        let chunk = read_range(file, offset, length as usize)?;
        for (index, byte) in chunk.iter().enumerate() {
            if *byte == b'\n' {
                line += 1;
                if line == start_line {
                    return Ok(offset + index as u64 + 1);
                }
            }
        }
        offset += chunk.len() as u64;
    }
    if line < start_line {
        return Err(ToolError::new(
            "LINE_RANGE",
            "startLine exceeds the file line range. Re-read a lower range or use byte pagination.",
        ));
    }
    Ok(offset)
}

fn read_range(file: &mut fs::File, offset: u64, length: usize) -> Result<Vec<u8>, ToolError> {
    file.seek(SeekFrom::Start(offset))
        .map_err(|error| io_error("cannot seek while reading", error))?;
    let mut buffer = vec![0u8; length];
    let mut read = 0usize;
    while read < length {
        match file.read(&mut buffer[read..]) {
            Ok(0) => return Err(changed_error()),
            Ok(count) => read += count,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(io_error("cannot read file page", error)),
        }
    }
    Ok(buffer)
}


fn assert_text(bytes: &[u8]) -> Result<(), ToolError> {
    let sample = &bytes[..bytes.len().min(SAMPLE_BYTES as usize)];
    let nulls = sample.iter().filter(|byte| **byte == 0).count();
    if nulls as f64 > sample.len() as f64 * 0.01 {
        return Err(ToolError::new(
            "BINARY_CONTENT",
            "Refused: file contains binary content. file.read only supports text files.",
        ));
    }
    Ok(())
}


const BINARY_EXTENSIONS: &[&str] = &[
    ".png", ".jpg", ".jpeg", ".gif", ".bmp", ".ico", ".webp", ".svg", ".mp3", ".mp4", ".wav",
    ".avi", ".mov", ".mkv", ".flac", ".zip", ".tar", ".gz", ".bz2", ".7z", ".rar", ".xz", ".exe",
    ".dll", ".so", ".dylib", ".bin", ".o", ".a", ".woff", ".woff2", ".ttf", ".otf", ".eot", ".pdf",
    ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".sqlite", ".db", ".lock",
];

fn is_binary_path(path: &Path) -> bool {
    let Some(name) = path.file_name().map(|name| name.to_string_lossy()) else {
        return false;
    };
    let Some(index) = name.rfind('.') else {
        return false;
    };
    let extension = name[index..].to_ascii_lowercase();
    BINARY_EXTENSIONS.contains(&extension.as_str())
}

fn revision_of(metadata: &fs::Metadata) -> String {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        format!(
            "{}:{}:{}:{}.{:09}:{}.{:09}",
            metadata.dev(),
            metadata.ino(),
            metadata.len(),
            metadata.mtime(),
            metadata.mtime_nsec(),
            metadata.ctime(),
            metadata.ctime_nsec(),
        )
    }
    #[cfg(not(unix))]
    {
        let modified = metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        format!("{}:{modified}", metadata.len())
    }
}



fn list_tool() -> NativeTool {
    NativeTool::new(
        "file.list",
        "List the immediate entries of a workspace directory with workspace-relative paths.",
        json!({
            "type": "object",
            "properties": {
                "path": {
                    "type": "string",
                    "minLength": 1,
                    "description": "Existing directory relative to the workspace root; defaults to the root."
                },
                "limit": {
                    "type": "integer",
                    "minimum": 1,
                    "description": "Requested maximum immediate entries (default 100, effective cap 300)."
                }
            },
            "additionalProperties": false
        }),
        Arc::new(|input: Value, ctx: ToolContext| {
            Box::pin(async move { run_blocking(move || list(input, ctx)).await })
        }),
    )
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListInput {
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    limit: Option<u64>,
}

fn list(input: Value, ctx: ToolContext) -> Result<ToolOutput, ToolError> {
    let input: ListInput = serde_json::from_value(input)
        .map_err(|error| invalid_input(format!("invalid file.list input: {error}")))?;
    if input.path.as_deref() == Some("") {
        return Err(invalid_input("path must not be empty."));
    }
    if input.limit == Some(0) {
        return Err(invalid_input("limit must be a positive integer."));
    }
    let workspace = Workspace::new(&ctx)?;
    let directory = match probe(&workspace, input.path.as_deref().unwrap_or(".")) {
        ProbeOutcome::Found(path) => path,
        ProbeOutcome::Missing(output) => return Ok(output),
        ProbeOutcome::Failed(error) => return Err(error),
    };
    if !directory.is_dir() {
        return Err(ToolError::new(
            "NOT_A_DIRECTORY",
            format!("file.list expects a directory: {}", display(&directory)),
        ));
    }
    let effective_limit = input
        .limit
        .unwrap_or(DEFAULT_LIST_LIMIT)
        .min(LIST_LIMIT_CAP);

    let mut entries = Vec::new();
    for entry in fs::read_dir(&directory)
        .map_err(|error| io_error(&format!("cannot list {}", display(&directory)), error))?
    {
        let entry = entry
            .map_err(|error| io_error(&format!("cannot list {}", display(&directory)), error))?;
        let name = entry.file_name().to_string_lossy().into_owned();
        let kind = match entry.file_type() {
            Ok(file_type) if file_type.is_dir() => "directory",
            Ok(file_type) if file_type.is_file() => "file",
            _ => "other",
        };
        let path = workspace.relative(&directory.join(&name));
        entries.push((name, path, kind));
    }
    entries.sort_by(|left, right| left.0.cmp(&right.0));
    let truncated = entries.len() as u64 > effective_limit;
    let items: Vec<Value> = entries
        .into_iter()
        .take(effective_limit as usize)
        .map(|(name, path, kind)| json!({ "name": name, "path": path, "kind": kind }))
        .collect();

    let mut result = json!({
        "items": items,
        "effectiveLimit": effective_limit,
        "truncated": truncated,
        "hasMore": truncated,
    });
    let mut dropped = false;
    while serialized_len(&result) > MAX_RESULT_BYTES {
        let Some(items) = result["items"].as_array_mut() else {
            break;
        };
        if items.is_empty() {
            break;
        }
        items.pop();
        dropped = true;
    }
    if dropped {
        result["truncated"] = Value::Bool(true);
        result["hasMore"] = Value::Bool(true);
    }
    Ok(ToolOutput::new(result, false))
}



fn glob_tool() -> NativeTool {
    NativeTool::new(
        "file.glob",
        "Find files by path pattern. Matches are returned sorted by modification time, newest first.",
        json!({
            "type": "object",
            "properties": {
                "pattern": {
                    "type": "string",
                    "minLength": 1,
                    "description": "Glob pattern such as **/*.ts or src/**/*.tsx."
                },
                "path": {
                    "type": "string",
                    "minLength": 1,
                    "description": "Workspace-relative base directory (default: workspace root)."
                },
                "limit": {
                    "type": "integer",
                    "minimum": 1,
                    "description": "Requested maximum paths to return (default 100, effective cap 300)."
                },
                "timeoutMs": {
                    "type": "integer",
                    "minimum": 100,
                    "maximum": 120000
                },
                "includeIgnored": { "type": "boolean" }
            },
            "required": ["pattern"],
            "additionalProperties": false
        }),
        Arc::new(|input: Value, ctx: ToolContext| {
            let cancel = ctx.cancel.clone();
            Box::pin(async move { run_blocking(move || glob(input, ctx, cancel)).await })
        }),
    )
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GlobInput {
    pattern: String,
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    limit: Option<u64>,
    #[serde(default)]
    timeout_ms: Option<u64>,
    #[serde(default)]
    include_ignored: Option<bool>,
}

fn glob(input: Value, ctx: ToolContext, cancel: Cancellation) -> Result<ToolOutput, ToolError> {
    let input: GlobInput = serde_json::from_value(input)
        .map_err(|error| invalid_input(format!("invalid file.glob input: {error}")))?;
    if input.pattern.is_empty() {
        return Err(invalid_input("pattern must not be empty."));
    }
    if input.limit == Some(0) {
        return Err(invalid_input("limit must be a positive integer."));
    }
    let timeout_ms = validate_timeout(input.timeout_ms)?;
    let include_ignored = input.include_ignored.unwrap_or(false);
    let effective_limit = input
        .limit
        .unwrap_or(DEFAULT_GLOB_LIMIT)
        .clamp(1, GLOB_LIMIT_CAP);

    let workspace = Workspace::new(&ctx)?;
    let base = match probe(&workspace, input.path.as_deref().unwrap_or(".")) {
        ProbeOutcome::Found(path) => path,
        ProbeOutcome::Missing(output) => return Ok(output),
        ProbeOutcome::Failed(error) => return Err(error),
    };
    if !base.is_dir() {
        return Err(ToolError::new(
            "NOT_A_DIRECTORY",
            format!("path must point to a directory: {}", display(&base)),
        ));
    }
    let matcher = glob_matcher(&base, &input.pattern, "file.glob")?;

    let deadline = Instant::now() + Duration::from_millis(timeout_ms);
    let mut status = SearchStatus::Complete;
    let mut matched: Vec<PathBuf> = Vec::new();
    let mut entries = 0u64;
    for item in walk_builder(&base, include_ignored).build() {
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
        if entries > SEARCH_MAX_ENTRIES {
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
        if !workspace.unrestricted && !path.starts_with(&workspace.root) {
            continue;
        }
        if !matcher.matched(path, false).is_whitelist() {
            continue;
        }
        matched.push(path.to_path_buf());
        
        if matched.len() as u64 >= effective_limit {
            status = SearchStatus::LimitReached;
            break;
        }
    }

    let mut stats = stat_many(&matched).0;
    stats.sort_by(|left, right| {
        right
            .mtime_ms
            .partial_cmp(&left.mtime_ms)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| left.path.cmp(&right.path))
    });
    let files: Vec<Value> = stats
        .into_iter()
        .map(|entry| Value::String(workspace.relative(&entry.path)))
        .collect();

    let mut result = json!({
        "pattern": input.pattern,
        "files": files,
        "effectiveLimit": effective_limit,
        "status": status.as_str(),
        "partial": status.partial(),
    });
    let mut dropped = false;
    while serialized_len(&result) > MAX_RESULT_BYTES {
        let Some(files) = result["files"].as_array_mut() else {
            break;
        };
        if files.is_empty() {
            break;
        }
        files.pop();
        dropped = true;
    }
    if dropped {
        result["status"] = Value::String(SearchStatus::LimitReached.as_str().to_owned());
        result["partial"] = Value::Bool(true);
    }
    Ok(ToolOutput::new(result, false))
}

fn glob_matcher(base: &Path, pattern: &str, context: &str) -> Result<Override, ToolError> {
    let mut builder = OverrideBuilder::new(base);
    builder.add(pattern).map_err(|error| {
        invalid_input(format!(
            "{context} filePattern or excludePattern is not a valid glob; simplify it (for example \"*.ts\") and retry: {error}"
        ))
    })?;
    builder.build().map_err(|error| {
        invalid_input(format!(
            "{context} filePattern or excludePattern is not a valid glob; simplify it (for example \"*.ts\") and retry: {error}"
        ))
    })
}



pub(super) fn walk_builder(base: &Path, include_ignored: bool) -> WalkBuilder {
    let mut builder = WalkBuilder::new(base);
    builder
        .follow_links(false)
        .sort_by_file_path(|left, right| left.cmp(right));
    if include_ignored {
        builder
            .hidden(false)
            .ignore(false)
            .git_ignore(false)
            .git_global(false)
            .git_exclude(false)
            .parents(false);
    }
    builder
}




pub(super) struct StatEntry {
    pub(super) path: PathBuf,
    pub(super) size: u64,
    pub(super) mtime_ms: f64,
    pub(super) kind: &'static str,
}



pub(super) fn stat_many(paths: &[PathBuf]) -> (Vec<StatEntry>, Vec<(PathBuf, std::io::Error)>) {
    let mut seen = HashSet::new();
    let mut stats = Vec::new();
    let mut errors = Vec::new();
    for path in paths {
        if !seen.insert(path.clone()) {
            continue;
        }
        match fs::metadata(path) {
            Ok(metadata) => stats.push(StatEntry {
                path: path.clone(),
                size: metadata.len(),
                mtime_ms: mtime_ms(&metadata),
                kind: if metadata.is_dir() {
                    "directory"
                } else if metadata.is_file() {
                    "file"
                } else {
                    "other"
                },
            }),
            Err(error) => errors.push((path.clone(), error)),
        }
    }
    (stats, errors)
}

pub(super) fn mtime_ms(metadata: &fs::Metadata) -> f64 {
    metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

fn stat_batch_tool() -> NativeTool {
    NativeTool::new(
        "stat-batch",
        "Stat several workspace paths in one call; failed paths are reported individually.",
        json!({
            "type": "object",
            "properties": {
                "paths": {
                    "type": "array",
                    "items": { "type": "string", "minLength": 1 },
                    "minItems": 1,
                    "maxItems": MAX_STAT_PATHS
                }
            },
            "required": ["paths"],
            "additionalProperties": false
        }),
        Arc::new(|input: Value, ctx: ToolContext| {
            Box::pin(async move { run_blocking(move || stat_batch(input, ctx)).await })
        }),
    )
}

#[derive(Debug, Deserialize)]
struct StatBatchInput {
    paths: Vec<String>,
}

fn stat_batch(input: Value, ctx: ToolContext) -> Result<ToolOutput, ToolError> {
    let input: StatBatchInput = serde_json::from_value(input)
        .map_err(|error| invalid_input(format!("invalid stat-batch input: {error}")))?;
    if input.paths.is_empty() || input.paths.len() > MAX_STAT_PATHS {
        return Err(invalid_input(format!(
            "paths must contain 1-{MAX_STAT_PATHS} entries."
        )));
    }
    let workspace = Workspace::new(&ctx)?;
    let mut seen = HashSet::new();
    let mut stats = Vec::new();
    let mut errors = Vec::new();
    for requested in input.paths {
        if !seen.insert(requested.clone()) {
            continue;
        }
        match probe(&workspace, &requested) {
            ProbeOutcome::Found(path) => match stat_many(&[path]).0.into_iter().next() {
                Some(entry) => stats.push(json!({
                    "path": workspace.relative(&entry.path),
                    "size": entry.size,
                    "mtimeMs": entry.mtime_ms,
                    "kind": entry.kind,
                })),
                None => errors.push(json!({
                    "path": requested,
                    "code": "NOT_FOUND",
                    "message": "path could not be stat'ed.",
                })),
            },
            ProbeOutcome::Missing(output) => errors.push(json!({
                "path": output.result["path"].clone(),
                "code": output.result["code"].clone(),
                "message": output.result["hint"].clone(),
            })),
            ProbeOutcome::Failed(error) => errors.push(json!({
                "path": requested,
                "code": error.code,
                "message": error.message,
            })),
        }
    }
    let mut result = json!({ "stats": stats, "errors": errors });
    
    while serialized_len(&result) > MAX_RESULT_BYTES {
        let Some(errors) = result["errors"].as_array_mut() else {
            break;
        };
        if !errors.is_empty() {
            errors.pop();
            continue;
        }
        let Some(stats) = result["stats"].as_array_mut() else {
            break;
        };
        if stats.is_empty() {
            break;
        }
        stats.pop();
    }
    Ok(ToolOutput::new(result, false))
}





#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum SearchStatus {
    Complete,
    LimitReached,
    Timeout,
    Cancelled,
}

impl SearchStatus {
    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::Complete => "complete",
            Self::LimitReached => "limit_reached",
            Self::Timeout => "timeout",
            Self::Cancelled => "cancelled",
        }
    }

    pub(super) fn partial(self) -> bool {
        self != Self::Complete
    }
}


pub(super) fn validate_timeout(timeout_ms: Option<u64>) -> Result<u64, ToolError> {
    match timeout_ms {
        None => Ok(DEFAULT_SEARCH_TIMEOUT_MS),
        Some(value) if (100..=120_000).contains(&value) => Ok(value),
        Some(_) => Err(invalid_input(
            "timeoutMs must be an integer between 100 and 120000.",
        )),
    }
}

pub(super) fn serialized_len(value: &Value) -> usize {
    serde_json::to_vec(value)
        .map(|bytes| bytes.len())
        .unwrap_or(0)
}

fn invalid_input(message: impl Into<String>) -> ToolError {
    ToolError::new("INVALID_INPUT", message)
}

fn invalid_path(message: impl Into<String>) -> ToolError {
    ToolError::new("INVALID_PATH", message)
}

fn changed_error() -> ToolError {
    ToolError::new(
        "FILE_CHANGED",
        "File changed while reading. Restart file.read at byteOffset 0.",
    )
}

fn io_error(context: &str, error: std::io::Error) -> ToolError {
    let code = match error.kind() {
        std::io::ErrorKind::NotFound => "NOT_FOUND",
        std::io::ErrorKind::PermissionDenied => "PERMISSION_DENIED",
        _ => "FILE_IO_ERROR",
    };
    ToolError::new(code, format!("{context}: {error}"))
}

fn display(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;
    use tempfile::TempDir;

    fn context(root: &Path, read_only: bool) -> ToolContext {
        ToolContext {
            session_id: "s_test".into(),
            run_id: "r_test".into(),
            workspace_root: root.to_path_buf(),
            read_only,
            unrestricted: false,
            idle_timeout_ms: None,
            cancel: Cancellation::new(),
        }
    }

    fn unrestricted_context(root: &Path) -> ToolContext {
        ToolContext {
            unrestricted: true,
            ..context(root, false)
        }
    }

    fn temp_workspace() -> TempDir {
        tempfile::tempdir().expect("workspace")
    }

    fn read_ok(root: &Path, input: Value) -> Value {
        read(input, context(root, false)).expect("read").result
    }

    fn write(root: &Path, path: &str, content: impl AsRef<[u8]>) {
        let path = root.join(path);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).expect("mkdir");
        }
        fs::write(path, content).expect("write");
    }

    

    #[test]
    fn file_read_returns_workspace_relative_path_and_content() {
        let workspace = temp_workspace();
        write(workspace.path(), "notes.txt", "hello");
        let result = read_ok(workspace.path(), json!({"path": "notes.txt"}));
        assert_eq!(result["path"], "notes.txt");
        assert_eq!(result["content"], "hello");
        assert_eq!(result["truncated"], false);
        assert_eq!(result["totalBytes"], 5);
        assert_eq!(result["eof"], true);
        assert_eq!(result["bytesRead"], 5);
        assert_eq!(result["effectiveMaxBytes"], 64_000);
        assert_eq!(result["nextByteOffset"], Value::Null);
        assert!(
            result["revision"]
                .as_str()
                .is_some_and(|value| !value.is_empty())
        );
        
        assert!(result.get("startLine").is_none());
        assert!(result.get("nextStartLine").is_none());
    }

    #[test]
    fn file_read_accepts_an_absolute_path_inside_the_root() {
        let workspace = temp_workspace();
        write(workspace.path(), "notes.txt", "hello");
        let file = workspace.path().join("notes.txt");
        let result = read_ok(workspace.path(), json!({"path": file.to_string_lossy()}));
        assert_eq!(result["path"], "notes.txt");
        assert_eq!(result["content"], "hello");
    }

    #[test]
    fn file_read_clamps_max_bytes_and_stays_bounded() {
        let workspace = temp_workspace();
        write(workspace.path(), "big.txt", "x".repeat(2_000_000));
        let result = read_ok(
            workspace.path(),
            json!({"path": "big.txt", "maxBytes": 100_000}),
        );
        assert_eq!(result["effectiveMaxBytes"], 64_000);
        assert_eq!(result["bytesRead"], 64_000);
        assert_eq!(result["truncated"], true);
        assert_eq!(result["content"].as_str().expect("content").len(), 64_000);
    }

    #[test]
    fn file_read_below_four_bytes_uses_the_minimum_page() {
        let workspace = temp_workspace();
        write(workspace.path(), "notes.txt", "abcdef");
        let result = read_ok(
            workspace.path(),
            json!({"path": "notes.txt", "maxBytes": 1}),
        );
        assert_eq!(result["effectiveMaxBytes"], 4);
        assert_eq!(result["content"], "abcd");
        assert_eq!(result["nextByteOffset"], 4);
    }

    

    #[test]
    fn file_read_line_page_preserves_bom_crlf_and_utf8() {
        let workspace = temp_workspace();
        write(
            workspace.path(),
            "text.txt",
            "\u{feff}first\r\n甲🙂\r\nlast\n",
        );
        let result = read_ok(
            workspace.path(),
            json!({"path": "text.txt", "startLine": 2, "lineCount": 1}),
        );
        assert_eq!(result["content"], "甲🙂\r\n");
        assert_eq!(result["startLine"], 2);
        assert_eq!(result["endLine"], 2);
        assert_eq!(result["lineCount"], 1);
        assert_eq!(result["lineComplete"], true);
        assert_eq!(result["eof"], false);
        assert_eq!(result["nextStartLine"], 3);
        assert!(result.get("byteOffset").is_none());
        assert!(result.get("nextByteOffset").is_none());

        let next = read_ok(
            workspace.path(),
            json!({"path": "text.txt", "startLine": result["nextStartLine"]}),
        );
        assert_eq!(next["content"], "last\n");
    }

    #[test]
    fn file_read_line_count_without_start_line_starts_at_line_one() {
        let workspace = temp_workspace();
        write(workspace.path(), "text.txt", "one\ntwo\nthree\n");
        let result = read_ok(
            workspace.path(),
            json!({"path": "text.txt", "lineCount": 2}),
        );
        assert_eq!(result["content"], "one\ntwo\n");
        assert_eq!(result["startLine"], 1);
        assert_eq!(result["endLine"], 2);
        assert_eq!(result["lineCount"], 2);
        assert_eq!(result["nextStartLine"], 3);
    }

    #[test]
    fn file_read_normalizes_a_leftover_zero_byte_offset_on_a_line_page() {
        let workspace = temp_workspace();
        write(workspace.path(), "text.txt", "one\ntwo\nthree\n");
        let plain = read_ok(
            workspace.path(),
            json!({"path": "text.txt", "startLine": 2, "lineCount": 1}),
        );
        let leftover = read_ok(
            workspace.path(),
            json!({"path": "text.txt", "startLine": 2, "lineCount": 1, "byteOffset": 0}),
        );
        assert_eq!(leftover, plain);
        assert_eq!(leftover["content"], "two\n");
    }

    #[test]
    fn file_read_rejects_two_paging_modes() {
        let workspace = temp_workspace();
        write(workspace.path(), "text.txt", "one\ntwo\n");
        let error = read(
            json!({"path": "text.txt", "startLine": 1, "byteOffset": 4, "expectedRevision": "r"}),
            context(workspace.path(), false),
        )
        .expect_err("two anchors");
        assert_eq!(error.code, "INVALID_INPUT");
        assert!(error.message.contains("not both"));
    }

    #[test]
    fn file_read_requires_a_revision_for_a_later_byte_page() {
        let workspace = temp_workspace();
        write(workspace.path(), "text.txt", "abcdef");
        let error = read(
            json!({"path": "text.txt", "byteOffset": 2}),
            context(workspace.path(), false),
        )
        .expect_err("no revision");
        assert_eq!(error.code, "INVALID_INPUT");
        assert!(error.message.contains("expectedRevision"));
    }

    #[test]
    fn file_read_reassembles_utf8_across_page_budgets() {
        let workspace = temp_workspace();
        let text = "\u{feff}甲🙂e\u{301}乙\r\n\u{feff}".repeat(3);
        write(workspace.path(), "text.txt", &text);
        for budget in [4u64, 7, 64_000] {
            let mut pages = String::new();
            let mut offset = 0u64;
            let mut revision: Option<String> = None;
            for _ in 0..64 {
                let mut input = json!({
                    "path": "text.txt",
                    "maxBytes": budget,
                    "byteOffset": offset,
                });
                if let Some(revision) = &revision {
                    input["expectedRevision"] = json!(revision);
                }
                let page = read_ok(workspace.path(), input);
                assert_eq!(page["byteOffset"], offset);
                let content = page["content"].as_str().expect("content");
                assert_eq!(
                    content.len() as u64,
                    page["bytesRead"].as_u64().expect("bytes")
                );
                assert!(
                    page["bytesRead"].as_u64().expect("bytes")
                        <= page["effectiveMaxBytes"].as_u64().expect("budget")
                );
                pages.push_str(content);
                if page["nextByteOffset"].is_null() {
                    assert_eq!(page["eof"], true);
                    assert_eq!(page["truncated"], false);
                    break;
                }
                let next = page["nextByteOffset"].as_u64().expect("next");
                assert!(next > offset);
                offset = next;
                revision = page["revision"].as_str().map(str::to_owned);
            }
            assert_eq!(pages, text, "budget {budget}");
        }
    }

    #[test]
    fn file_read_reports_a_partial_last_line_with_a_byte_cursor() {
        let workspace = temp_workspace();
        write(workspace.path(), "text.txt", "header\n甲🙂tail\nlast\n");
        let page = read_ok(
            workspace.path(),
            json!({"path": "text.txt", "startLine": 2, "lineCount": 1, "maxBytes": 4}),
        );
        assert_eq!(page["content"], "甲");
        assert_eq!(page["lineComplete"], false);
        assert_eq!(page["startLine"], 2);
        assert_eq!(page["endLine"], 2);
        assert_eq!(page["lineCount"], 1);
        let next = page["nextByteOffset"].as_u64().expect("next");
        let rest = read_ok(
            workspace.path(),
            json!({
                "path": "text.txt",
                "byteOffset": next,
                "expectedRevision": page["revision"],
            }),
        );
        let mut joined = page["content"].as_str().unwrap().to_owned();
        joined.push_str(rest["content"].as_str().unwrap());
        assert_eq!(joined, "甲🙂tail\nlast\n");
    }

    #[test]
    fn file_read_handles_missing_final_newline_empty_lines_and_eof() {
        let workspace = temp_workspace();
        write(workspace.path(), "text.txt", "one\n\nlast");
        let result = read_ok(
            workspace.path(),
            json!({"path": "text.txt", "startLine": 2, "lineCount": 2}),
        );
        assert_eq!(result["content"], "\nlast");
        assert_eq!(result["lineCount"], 2);
        assert_eq!(result["endLine"], 3);
        assert_eq!(result["eof"], true);
        assert_eq!(result["lineComplete"], true);

        write(workspace.path(), "text.txt", "one\n");
        let trailing = read_ok(
            workspace.path(),
            json!({"path": "text.txt", "startLine": 2}),
        );
        assert_eq!(trailing["content"], "");
        assert_eq!(trailing["lineCount"], 0);
        assert_eq!(trailing["endLine"], 1);
        assert_eq!(trailing["eof"], true);

        write(workspace.path(), "text.txt", "");
        let empty = read_ok(
            workspace.path(),
            json!({"path": "text.txt", "startLine": 1}),
        );
        assert_eq!(empty["content"], "");
        assert_eq!(empty["lineCount"], 0);
        assert_eq!(empty["eof"], true);
    }

    #[test]
    fn file_read_rejects_a_start_line_beyond_the_file() {
        let workspace = temp_workspace();
        write(workspace.path(), "text.txt", "one\n\nlast");
        let error = read(
            json!({"path": "text.txt", "startLine": 4}),
            context(workspace.path(), false),
        )
        .expect_err("line range");
        assert_eq!(error.code, "LINE_RANGE");
    }

    #[test]
    fn file_read_bounds_line_lookup_work() {
        let workspace = temp_workspace();
        let file = workspace.path().join("sparse.txt");
        let handle = fs::File::create(&file).expect("create");
        handle.set_len(MAX_LINE_SCAN_BYTES + 2).expect("sparse");
        drop(handle);
        let error = read(
            json!({"path": "sparse.txt", "startLine": 2}),
            context(workspace.path(), false),
        )
        .expect_err("scan budget");
        assert_eq!(error.code, "LINE_SCAN_BUDGET");
        assert!(error.message.contains("16 MiB"));
    }

    #[test]
    fn file_read_rejects_stale_revisions() {
        let workspace = temp_workspace();
        write(workspace.path(), "text.txt", "a\nb\nc\n");
        let first = read_ok(
            workspace.path(),
            json!({"path": "text.txt", "startLine": 2, "lineCount": 1}),
        );
        write(workspace.path(), "text.txt", "a\nchanged\nc\n");
        let error = read(
            json!({
                "path": "text.txt",
                "startLine": 2,
                "expectedRevision": first["revision"],
            }),
            context(workspace.path(), false),
        )
        .expect_err("changed");
        assert_eq!(error.code, "FILE_CHANGED");
    }

    

    #[test]
    fn file_read_rejects_directories() {
        let workspace = temp_workspace();
        fs::create_dir(workspace.path().join("nested")).expect("mkdir");
        let error = read(json!({"path": "nested"}), context(workspace.path(), false))
            .expect_err("directory");
        assert_eq!(error.code, "IS_DIRECTORY");
    }

    #[test]
    fn file_read_rejects_binary_extensions() {
        let workspace = temp_workspace();
        write(workspace.path(), "image.png", "not text");
        let error = read(
            json!({"path": "image.png"}),
            context(workspace.path(), false),
        )
        .expect_err("binary extension");
        assert_eq!(error.code, "BINARY_FILE");
        assert!(error.message.contains("binary file"));
    }

    #[test]
    fn file_read_rejects_binary_content() {
        let workspace = temp_workspace();
        write(workspace.path(), "blob.bin", vec![0u8; 20]);
        
        write(workspace.path(), "blob.txt", vec![0u8; 20]);
        let error = read(
            json!({"path": "blob.txt"}),
            context(workspace.path(), false),
        )
        .expect_err("binary content");
        assert_eq!(error.code, "BINARY_CONTENT");
    }

    #[test]
    fn file_read_rejects_invalid_utf8() {
        let workspace = temp_workspace();
        write(workspace.path(), "binary.txt", [0xff, 0xfe, 0x41]);
        let error = read(
            json!({"path": "binary.txt"}),
            context(workspace.path(), false),
        )
        .expect_err("invalid utf8");
        assert_eq!(error.code, "INVALID_UTF8");
    }

    #[test]
    fn file_read_rejects_a_mid_character_offset() {
        let workspace = temp_workspace();
        write(workspace.path(), "text.txt", "甲🙂乙");
        let first = read_ok(workspace.path(), json!({"path": "text.txt", "maxBytes": 4}));
        let error = read(
            json!({
                "path": "text.txt",
                "byteOffset": 1,
                "expectedRevision": first["revision"],
            }),
            context(workspace.path(), false),
        )
        .expect_err("mid character");
        assert_eq!(error.code, "INVALID_PAGE_OFFSET");
    }

    #[test]
    fn file_read_rejects_offsets_past_the_end() {
        let workspace = temp_workspace();
        write(workspace.path(), "text.txt", "abcd");
        let first = read_ok(workspace.path(), json!({"path": "text.txt", "maxBytes": 4}));
        assert_eq!(first["nextByteOffset"], Value::Null);
        let error = read(
            json!({
                "path": "text.txt",
                "byteOffset": 5,
                "expectedRevision": first["revision"],
            }),
            context(workspace.path(), false),
        )
        .expect_err("beyond eof");
        assert_eq!(error.code, "INVALID_PAGE");
        assert!(error.message.contains("exceeds file size"));
    }

    #[test]
    fn file_read_rejects_parent_traversal_and_symlink_escapes() {
        let workspace = temp_workspace();
        let outside = temp_workspace();
        write(outside.path(), "secret.txt", "secret");
        let error = read(
            json!({"path": "../secret.txt"}),
            context(workspace.path(), false),
        )
        .expect_err("traversal");
        assert_eq!(error.code, "INVALID_PATH");

        let error = read(
            json!({"path": outside.path().join("secret.txt").to_string_lossy()}),
            context(workspace.path(), false),
        )
        .expect_err("outside root");
        assert_eq!(error.code, "INVALID_PATH");

        
        let error = read(
            json!({"path": outside.path().join("missing.txt").to_string_lossy()}),
            context(workspace.path(), false),
        )
        .expect_err("missing outside root");
        assert_eq!(error.code, "INVALID_PATH");

        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(
                outside.path().join("secret.txt"),
                workspace.path().join("link.txt"),
            )
            .expect("symlink");
            let error = read(
                json!({"path": "link.txt"}),
                context(workspace.path(), false),
            )
            .expect_err("symlink escape");
            assert_eq!(error.code, "INVALID_PATH");
        }
    }

    #[test]
    fn file_read_reaches_outside_the_workspace_when_the_boundary_is_released() {
        let workspace = temp_workspace();
        let outside = temp_workspace();
        write(outside.path(), "secret.txt", "secret");

        let output = read(
            json!({"path": outside.path().join("secret.txt").to_string_lossy()}),
            unrestricted_context(workspace.path()),
        )
        .expect("unrestricted read");
        assert!(!output.is_error);
        assert_eq!(output.result["content"], "secret");
    }

    #[test]
    fn file_read_reports_a_missing_path_as_not_found() {
        let workspace = temp_workspace();
        let error = read(
            json!({"path": "missing/deep.txt"}),
            context(workspace.path(), false),
        )
        .expect_err("missing file");
        assert_eq!(error.code, "NOT_FOUND");
        assert!(error.message.contains("no such file or directory"));
    }

    

    #[test]
    fn file_list_returns_sorted_immediate_entries_with_relative_paths() {
        let workspace = temp_workspace();
        write(workspace.path(), "b.txt", "b");
        write(workspace.path(), "a.txt", "a");
        write(workspace.path(), "nested/deep.txt", "d");

        let output = list(json!({}), context(workspace.path(), false)).expect("list");
        assert!(!output.is_error);
        assert_eq!(output.result["effectiveLimit"], 100);
        assert_eq!(output.result["truncated"], false);
        assert_eq!(output.result["hasMore"], false);
        let entries = output.result["items"].as_array().expect("items");
        let names: Vec<&str> = entries
            .iter()
            .filter_map(|entry| entry["name"].as_str())
            .collect();
        assert_eq!(names, vec!["a.txt", "b.txt", "nested"]);
        assert_eq!(entries[0]["path"], "a.txt");
        assert_eq!(entries[0]["kind"], "file");
        assert_eq!(entries[2]["kind"], "directory");
        assert_eq!(entries[2]["path"], "nested");
    }

    #[test]
    fn file_list_resolves_a_subdirectory_and_clamps_the_limit() {
        let workspace = temp_workspace();
        write(workspace.path(), "nested/deep.txt", "d");
        let output = list(
            json!({"path": "nested", "limit": 100_000}),
            context(workspace.path(), false),
        )
        .expect("list");
        assert_eq!(output.result["effectiveLimit"], 300);
        let entries = output.result["items"].as_array().expect("items");
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0]["name"], "deep.txt");
        assert_eq!(entries[0]["path"], "nested/deep.txt");
    }

    #[test]
    fn file_list_truncates_at_the_effective_limit() {
        let workspace = temp_workspace();
        for index in 0..5 {
            write(workspace.path(), &format!("f{index}.txt"), "x");
        }
        let output = list(json!({"limit": 2}), context(workspace.path(), false)).expect("list");
        assert_eq!(output.result["items"].as_array().expect("items").len(), 2);
        assert_eq!(output.result["truncated"], true);
        assert_eq!(output.result["hasMore"], true);
    }

    #[test]
    fn file_list_rejects_a_file_target() {
        let workspace = temp_workspace();
        write(workspace.path(), "notes.txt", "hello");
        let error = list(
            json!({"path": "notes.txt"}),
            context(workspace.path(), false),
        )
        .expect_err("file target");
        assert_eq!(error.code, "NOT_A_DIRECTORY");
    }

    #[test]
    fn file_list_rejects_traversal() {
        let workspace = temp_workspace();
        let error =
            list(json!({"path": "../"}), context(workspace.path(), false)).expect_err("traversal");
        assert_eq!(error.code, "INVALID_PATH");
    }

    

    #[test]
    fn file_glob_matches_nested_paths_and_sorts_newest_first() {
        let workspace = temp_workspace();
        write(workspace.path(), "src/a.txt", "new");
        write(workspace.path(), "src/nested/b.txt", "old");
        write(workspace.path(), "src/c.ts", "ts");
        let older = fs::metadata(workspace.path().join("src/nested/b.txt")).expect("stat");
        let file = fs::File::options()
            .write(true)
            .open(workspace.path().join("src/nested/b.txt"))
            .expect("open");
        file.set_times(
            fs::FileTimes::new().set_modified(older.modified().unwrap() - Duration::from_secs(60)),
        )
        .expect("utimes");

        let output = glob(
            json!({"pattern": "**/*.txt"}),
            context(workspace.path(), false),
            Cancellation::new(),
        )
        .expect("glob");
        assert_eq!(output.result["pattern"], "**/*.txt");
        assert_eq!(output.result["effectiveLimit"], 100);
        assert_eq!(output.result["status"], "complete");
        assert_eq!(output.result["partial"], false);
        assert_eq!(
            output.result["files"],
            json!(["src/a.txt", "src/nested/b.txt"])
        );
    }

    #[test]
    fn file_glob_basename_pattern_matches_at_any_depth() {
        let workspace = temp_workspace();
        write(workspace.path(), "a.txt", "a");
        write(workspace.path(), "nested/b.txt", "b");
        write(workspace.path(), "nested/c.md", "c");
        let output = glob(
            json!({"pattern": "*.txt"}),
            context(workspace.path(), false),
            Cancellation::new(),
        )
        .expect("glob");
        let mut files: Vec<&str> = output.result["files"]
            .as_array()
            .expect("files")
            .iter()
            .filter_map(Value::as_str)
            .collect();
        files.sort_unstable();
        assert_eq!(files, vec!["a.txt", "nested/b.txt"]);
    }

    #[test]
    fn file_glob_reports_limit_reached_when_the_cap_is_hit() {
        let workspace = temp_workspace();
        write(workspace.path(), "a.txt", "a");
        write(workspace.path(), "b.txt", "b");
        let output = glob(
            json!({"pattern": "**/*", "limit": 1}),
            context(workspace.path(), false),
            Cancellation::new(),
        )
        .expect("glob");
        assert_eq!(output.result["effectiveLimit"], 1);
        assert_eq!(output.result["files"].as_array().expect("files").len(), 1);
        assert_eq!(output.result["status"], "limit_reached");
        assert_eq!(output.result["partial"], true);
    }

    #[test]
    fn file_glob_honors_include_ignored() {
        let workspace = temp_workspace();
        write(workspace.path(), ".hidden.txt", "hidden");
        write(workspace.path(), "visible.txt", "visible");
        let default = glob(
            json!({"pattern": "*.txt"}),
            context(workspace.path(), false),
            Cancellation::new(),
        )
        .expect("glob");
        assert_eq!(default.result["files"], json!(["visible.txt"]));

        let included = glob(
            json!({"pattern": "*.txt", "includeIgnored": true}),
            context(workspace.path(), false),
            Cancellation::new(),
        )
        .expect("glob");
        let files = included.result["files"].as_array().expect("files");
        assert_eq!(files.len(), 2);
        assert!(files.iter().any(|value| value == ".hidden.txt"));
    }

    #[test]
    fn file_glob_rejects_a_non_directory_base_and_invalid_globs() {
        let workspace = temp_workspace();
        write(workspace.path(), "notes.txt", "hello");
        let error = glob(
            json!({"pattern": "*.txt", "path": "notes.txt"}),
            context(workspace.path(), false),
            Cancellation::new(),
        )
        .expect_err("file base");
        assert_eq!(error.code, "NOT_A_DIRECTORY");

        let error = glob(
            json!({"pattern": "a[["}),
            context(workspace.path(), false),
            Cancellation::new(),
        )
        .expect_err("bad glob");
        assert_eq!(error.code, "INVALID_INPUT");
        assert!(error.message.contains("glob"));
    }

    #[cfg(unix)]
    #[test]
    fn file_glob_does_not_descend_or_follow_symlinks_out_of_the_workspace() {
        let workspace = temp_workspace();
        let outside = temp_workspace();
        write(outside.path(), "secret.txt", "secret");
        std::os::unix::fs::symlink(outside.path(), workspace.path().join("escape"))
            .expect("symlink dir");
        std::os::unix::fs::symlink(
            outside.path().join("secret.txt"),
            workspace.path().join("secret-link.txt"),
        )
        .expect("symlink file");

        let output = glob(
            json!({"pattern": "**/*.txt"}),
            context(workspace.path(), false),
            Cancellation::new(),
        )
        .expect("glob");
        assert_eq!(output.result["files"], json!([]));
    }

    

    #[test]
    fn stat_batch_stats_each_distinct_path_once() {
        let workspace = temp_workspace();
        write(workspace.path(), "a.txt", "abc");
        let output = stat_batch(
            json!({"paths": ["a.txt", "a.txt", "a.txt"]}),
            context(workspace.path(), false),
        )
        .expect("stat");
        let stats = output.result["stats"].as_array().expect("stats");
        assert_eq!(stats.len(), 1);
        assert_eq!(stats[0]["path"], "a.txt");
        assert_eq!(stats[0]["size"], 3);
        assert_eq!(stats[0]["kind"], "file");
        assert_eq!(output.result["errors"].as_array().expect("errors").len(), 0);
    }

    #[test]
    fn stat_batch_reports_failures_per_path() {
        let workspace = temp_workspace();
        write(workspace.path(), "ok.txt", "ok");
        let output = stat_batch(
            json!({"paths": ["ok.txt", "missing.txt", "../escape.txt"]}),
            context(workspace.path(), false),
        )
        .expect("stat");
        assert_eq!(output.result["stats"].as_array().expect("stats").len(), 1);
        let errors = output.result["errors"].as_array().expect("errors");
        assert_eq!(errors.len(), 2);
        assert_eq!(errors[0]["path"], "missing.txt");
        assert_eq!(errors[0]["code"], "READ_PATH_NOT_FOUND");
        assert_eq!(errors[1]["path"], "../escape.txt");
        assert_eq!(errors[1]["code"], "INVALID_PATH");
    }

    #[test]
    fn stat_batch_rejects_an_empty_path_list() {
        let workspace = temp_workspace();
        let error =
            stat_batch(json!({"paths": []}), context(workspace.path(), false)).expect_err("empty");
        assert_eq!(error.code, "INVALID_INPUT");
    }
}
