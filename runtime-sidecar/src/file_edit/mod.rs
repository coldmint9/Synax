







use serde::Deserialize;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_INPUT_BYTES: usize = 8 * 1024 * 1024;
const MAX_FILE_BYTES: u64 = 256 * 1024 * 1024;
const MAX_OUTPUT_BYTES: u64 = 512 * 1024 * 1024;
const MAX_EDITS: usize = 4096;
const MAX_CANDIDATES: usize = 8;
const MTIME_TOLERANCE_MS: f64 = 1.0;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    pub workspace_root: String,
    pub path: String,
    pub edits: Vec<Edit>,
    #[serde(default)]
    pub expected_mtime_ms: Option<f64>,
    #[serde(default)]
    pub expected_size: Option<u64>,
    #[serde(default)]
    pub mode: Option<String>,
    #[serde(default)]
    pub max_file_bytes: Option<u64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Edit {
    pub old_string: String,
    pub new_string: String,
    #[serde(default)]
    pub replace_all: bool,
}

#[derive(Debug)]
struct EditFailure {
    code: &'static str,
    message: String,
    path: Option<String>,
    edit_index: Option<usize>,
    occurrences: Option<usize>,
    candidate_lines: Vec<usize>,
    recovery: Option<&'static str>,
}

impl EditFailure {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            path: None,
            edit_index: None,
            occurrences: None,
            candidate_lines: Vec::new(),
            recovery: None,
        }
    }

    fn path(mut self, path: &str) -> Self {
        self.path = Some(path.to_string());
        self
    }

    fn edit(mut self, index: usize) -> Self {
        self.edit_index = Some(index);
        self
    }

    fn occurrences(mut self, count: usize, lines: Vec<usize>) -> Self {
        self.occurrences = Some(count);
        self.candidate_lines = lines;
        self
    }

    fn recovery(mut self, recovery: &'static str) -> Self {
        self.recovery = Some(recovery);
        self
    }

    fn json(&self) -> String {
        let mut object = Map::new();
        object.insert("message".into(), json!(self.message));
        if let Some(path) = &self.path {
            object.insert("path".into(), json!(path));
        }
        if let Some(index) = self.edit_index {
            object.insert("editIndex".into(), json!(index));
        }
        if let Some(count) = self.occurrences {
            object.insert("occurrences".into(), json!(count));
        }
        if !self.candidate_lines.is_empty() {
            object.insert("candidateLines".into(), json!(self.candidate_lines));
        }
        if let Some(recovery) = self.recovery {
            object.insert("recovery".into(), json!(recovery));
        }
        Value::Object(object).to_string()
    }
}

pub fn apply(payload: &[u8]) -> Result<Vec<u8>, (String, String)> {
    if payload.len() > MAX_INPUT_BYTES {
        let failure = EditFailure::new(
            "EDIT_TOO_LARGE",
            "file.edit request exceeds the input limit",
        )
        .recovery("Split the edit into smaller replacements.");
        return Err((failure.code.into(), failure.json()));
    }
    let request: Request = serde_json::from_slice(payload).map_err(|error| {
        let failure = EditFailure::new(
            "EDIT_IO_ERROR",
            format!("invalid file.edit request: {error}"),
        )
        .recovery("Send { workspaceRoot, path, edits: [{ oldString, newString, replaceAll }] }.");
        (failure.code.into(), failure.json())
    })?;
    match apply_request(request) {
        Ok(state) => serde_json::to_vec(&state).map_err(|error| {
            let failure = EditFailure::new(
                "EDIT_IO_ERROR",
                format!("failed to encode edit result: {error}"),
            );
            (failure.code.into(), failure.json())
        }),
        Err(error) => Err((error.code.into(), error.json())),
    }
}

fn apply_request(request: Request) -> Result<Value, EditFailure> {
    let workspace =
        canonical_workspace(&request.workspace_root).map_err(|error| error.path(&request.path))?;
    let source_path =
        validate_relative(&request.path).map_err(|error| error.path(&request.path))?;
    let source = safe_join(&workspace, &source_path).map_err(|error| error.path(&source_path))?;

    let metadata =
        fs::metadata(&source).map_err(|error| io_failure("EDIT_IO_ERROR", &source_path, error))?;
    if !metadata.is_file() {
        return Err(
            EditFailure::new("EDIT_FILE_NOT_FOUND", format!("not a file: {source_path}"))
                .path(&source_path)
                .recovery("Use file.list to inspect directories, then edit a file path."),
        );
    }
    let max_file_bytes = request
        .max_file_bytes
        .unwrap_or(MAX_FILE_BYTES)
        .min(MAX_FILE_BYTES);
    if metadata.len() > max_file_bytes {
        return Err(EditFailure::new(
            "EDIT_TOO_LARGE",
            format!("file exceeds the edit size limit: {source_path}"),
        )
        .path(&source_path)
        .recovery("Split the change into smaller files or use file.generate."));
    }
    verify_expected(
        &metadata,
        request.expected_mtime_ms,
        request.expected_size,
        &source_path,
    )?;

    if request.edits.is_empty() {
        return Err(
            EditFailure::new("EDIT_IO_ERROR", "file.edit request has no edits").path(&source_path),
        );
    }
    if request.edits.len() > MAX_EDITS {
        return Err(EditFailure::new(
            "EDIT_TOO_LARGE",
            format!("too many edits in one call (max {MAX_EDITS})"),
        )
        .path(&source_path)
        .recovery("Split the edits into several calls."));
    }

    let original =
        fs::read(&source).map_err(|error| io_failure("EDIT_IO_ERROR", &source_path, error))?;
    
    
    let after_read =
        fs::metadata(&source).map_err(|error| io_failure("EDIT_IO_ERROR", &source_path, error))?;
    verify_expected(
        &after_read,
        request.expected_mtime_ms,
        request.expected_size,
        &source_path,
    )?;
    let (contents, replacements) = apply_edits(&source_path, &original, &request.edits)?;
    if contents.len() as u64 > MAX_OUTPUT_BYTES {
        return Err(EditFailure::new(
            "EDIT_TOO_LARGE",
            "file.edit output exceeds the total size limit",
        )
        .path(&source_path));
    }
    let changed = contents != original;
    if request.mode.as_deref() == Some("check") || !changed {
        return Ok(result_json(
            &source_path,
            changed,
            replacements,
            contents.len(),
        ));
    }

    let current =
        fs::read(&source).map_err(|error| io_failure("EDIT_IO_ERROR", &source_path, error))?;
    if digest(&current) != digest(&original) {
        return Err(EditFailure::new(
            "EDIT_STALE_BASELINE",
            format!("file changed during the edit: {source_path}"),
        )
        .path(&source_path)
        .recovery("Call file.read again, rebuild oldString from the current text, and retry."));
    }

    write_in_place(&source, &contents, &metadata, &source_path)?;
    Ok(result_json(
        &source_path,
        changed,
        replacements,
        contents.len(),
    ))
}

fn verify_expected(
    metadata: &fs::Metadata,
    expected_mtime_ms: Option<f64>,
    expected_size: Option<u64>,
    path: &str,
) -> Result<(), EditFailure> {
    if let Some(expected) = expected_mtime_ms {
        let actual = mtime_ms(metadata);
        if let Some(actual) = actual {
            if (actual - expected).abs() > MTIME_TOLERANCE_MS {
                return Err(stale_failure(
                    path,
                    "file changed on disk since it was read",
                ));
            }
        }
    }
    if let Some(expected) = expected_size {
        if metadata.len() != expected {
            return Err(stale_failure(path, "file size changed since it was read"));
        }
    }
    Ok(())
}

fn stale_failure(path: &str, reason: &str) -> EditFailure {
    EditFailure::new("EDIT_STALE_BASELINE", format!("{reason}: {path}"))
        .path(path)
        .recovery("Call file.read again, rebuild oldString from the current text, and retry.")
}

fn result_json(path: &str, changed: bool, replacements: usize, bytes: usize) -> Value {
    json!({
        "ok": true,
        "changed": changed,
        "bytes": if changed { bytes } else { 0 },
        "replacements": replacements,
        "path": path,
    })
}

fn io_failure(code: &'static str, path: &str, error: io::Error) -> EditFailure {
    let code = if error.kind() == io::ErrorKind::NotFound {
        "EDIT_FILE_NOT_FOUND"
    } else {
        code
    };
    let recovery = if code == "EDIT_FILE_NOT_FOUND" {
        "Use file.write to create the file, or correct the path."
    } else {
        "Check that the file is writable and retry; no partial write was applied."
    };
    EditFailure::new(code, format!("{path}: {error}"))
        .path(path)
        .recovery(recovery)
}

fn apply_edits(
    path: &str,
    original: &[u8],
    edits: &[Edit],
) -> Result<(Vec<u8>, usize), EditFailure> {
    let had_bom = original.starts_with(&[0xef, 0xbb, 0xbf]);
    let body = if had_bom { &original[3..] } else { original };
    let source = String::from_utf8(body.to_vec()).map_err(|_| {
        EditFailure::new(
            "EDIT_BINARY_UNSUPPORTED",
            format!("binary or non-UTF-8 file is not supported: {path}"),
        )
        .path(path)
        .recovery("Binary files cannot be edited as text; use the appropriate binary workflow.")
    })?;
    let crlf = source.matches("\r\n").count() > source.matches('\n').count() / 2;
    let mut current = normalize_newlines(&source);
    let mut replacements = 0usize;

    for (index, edit) in edits.iter().enumerate() {
        let old = normalize_newlines(&edit.old_string);
        let new = normalize_newlines(&edit.new_string);
        if old.is_empty() {
            return Err(EditFailure::new(
                "EDIT_OLD_STRING_EMPTY",
                "oldString must contain the exact text to replace",
            )
            .path(path)
            .edit(index)
            .recovery("Call file.read, copy the current source text into oldString, and retry."));
        }
        if old == new {
            return Err(
                EditFailure::new("EDIT_NO_OP", "oldString and newString are identical")
                    .path(path)
                    .edit(index)
                    .recovery("Change newString to the intended replacement, or skip the call."),
            );
        }

        if edit.replace_all {
            let count = current.match_indices(&old).count();
            if count == 0 {
                return Err(not_found(path, index));
            }
            current = current.replace(&old, &new);
            replacements += count;
        } else {
            let first = current.find(&old).ok_or_else(|| not_found(path, index))?;
            let step = old.chars().next().map(char::len_utf8).unwrap_or(1);
            
            
            
            
            let second = current[first + step..]
                .find(&old)
                .map(|offset| first + step + offset);
            if second.is_some() {
                let (count, lines) = occurrence_lines(&current, &old, MAX_CANDIDATES);
                return Err(EditFailure::new(
                    "EDIT_NOT_UNIQUE",
                    format!("oldString occurs {} times in {path} (edit {})", count, index + 1),
                )
                .path(path)
                .edit(index)
                .occurrences(count, lines)
                .recovery("Add surrounding lines until oldString occurs once, or set replaceAll when every occurrence should change."));
            }
            current.replace_range(first..first + old.len(), &new);
            replacements += 1;
        }
    }

    let mut output = current;
    if crlf {
        output = output.replace('\n', "\r\n");
    }
    let mut bytes = Vec::with_capacity(output.len() + usize::from(had_bom) * 3);
    if had_bom {
        bytes.extend_from_slice(&[0xef, 0xbb, 0xbf]);
    }
    bytes.extend_from_slice(output.as_bytes());
    Ok((bytes, replacements))
}

fn not_found(path: &str, index: usize) -> EditFailure {
    EditFailure::new(
        "EDIT_NOT_FOUND",
        format!("oldString was not found in {path} (edit {})", index + 1),
    )
    .path(path)
    .edit(index)
    .recovery(
        "Call file.read again and copy oldString exactly, including indentation and line endings.",
    )
}

fn occurrence_lines(text: &str, needle: &str, limit: usize) -> (usize, Vec<usize>) {
    let mut count = 0usize;
    let mut lines = Vec::new();
    let step = needle.chars().next().map(char::len_utf8).unwrap_or(1);
    let mut at = 0usize;
    while at <= text.len() {
        let Some(relative) = text[at..].find(needle) else {
            break;
        };
        let position = at + relative;
        count += 1;
        if lines.len() < limit {
            lines.push(line_of(text, position));
        }
        at = position + step;
    }
    (count, lines)
}

fn line_of(text: &str, offset: usize) -> usize {
    text[..offset].bytes().filter(|byte| *byte == b'\n').count() + 1
}

fn normalize_newlines(value: &str) -> String {
    value.replace("\r\n", "\n").replace('\r', "\n")
}

fn digest(bytes: &[u8]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hasher.finalize().into()
}

fn mtime_ms(metadata: &fs::Metadata) -> Option<f64> {
    metadata
        .modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()
        .map(|duration| duration.as_secs_f64() * 1000.0)
}

fn write_in_place(
    source: &Path,
    contents: &[u8],
    metadata: &fs::Metadata,
    source_path: &str,
) -> Result<(), EditFailure> {
    let temp = temp_path(source);
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    let mut file = options
        .open(&temp)
        .map_err(|error| io_failure("EDIT_IO_ERROR", source_path, error))?;
    file.write_all(contents)
        .map_err(|error| io_failure("EDIT_IO_ERROR", source_path, error))?;
    file.sync_all()
        .map_err(|error| io_failure("EDIT_IO_ERROR", source_path, error))?;
    drop(file);
    
    
    fs::set_permissions(&temp, metadata.permissions())
        .map_err(|error| io_failure("EDIT_IO_ERROR", source_path, error))?;
    if let Err(error) = fs::rename(&temp, source) {
        let _ = fs::remove_file(&temp);
        return Err(io_failure("EDIT_IO_ERROR", source_path, error));
    }
    Ok(())
}

fn canonical_workspace(input: &str) -> Result<PathBuf, EditFailure> {
    let root = PathBuf::from(input);
    if !root.is_absolute() || input.contains('\0') {
        return Err(EditFailure::new(
            "EDIT_PATH_ESCAPE",
            "workspace root must be an absolute path",
        ));
    }
    let root = fs::canonicalize(root).map_err(|error| {
        EditFailure::new(
            "EDIT_PATH_ESCAPE",
            format!("workspace root is unavailable: {error}"),
        )
    })?;
    if !root.is_dir() {
        return Err(EditFailure::new(
            "EDIT_PATH_ESCAPE",
            "workspace root is not a directory",
        ));
    }
    Ok(root)
}

fn validate_relative(input: &str) -> Result<String, EditFailure> {
    if input.is_empty() || input.contains('\0') {
        return Err(EditFailure::new(
            "EDIT_PATH_ESCAPE",
            "file path is empty or contains NUL",
        ));
    }
    let path = Path::new(input);
    if path.is_absolute() {
        return Err(EditFailure::new(
            "EDIT_PATH_ESCAPE",
            format!("absolute path is not allowed: {input}"),
        ));
    }
    for component in path.components() {
        match component {
            Component::Normal(_) | Component::CurDir => {}
            Component::ParentDir => {
                return Err(EditFailure::new(
                    "EDIT_PATH_ESCAPE",
                    format!("parent traversal is not allowed: {input}"),
                ));
            }
            Component::RootDir | Component::Prefix(_) => {
                return Err(EditFailure::new(
                    "EDIT_PATH_ESCAPE",
                    format!("invalid workspace path: {input}"),
                ));
            }
        }
    }
    Ok(path.to_string_lossy().replace('\\', "/"))
}

fn safe_join(root: &Path, relative: &str) -> Result<PathBuf, EditFailure> {
    let joined = root.join(relative);
    if joined.exists() {
        let canonical = fs::canonicalize(&joined).map_err(|error| {
            EditFailure::new(
                "EDIT_PATH_ESCAPE",
                format!("cannot resolve {relative}: {error}"),
            )
        })?;
        if !canonical.starts_with(root) {
            return Err(EditFailure::new(
                "EDIT_PATH_ESCAPE",
                format!("path escapes workspace: {relative}"),
            ));
        }
        return Ok(canonical);
    }
    let parent = joined.parent().unwrap_or(root);
    let canonical_parent = fs::canonicalize(parent).map_err(|error| {
        EditFailure::new(
            "EDIT_PATH_ESCAPE",
            format!("cannot resolve parent of {relative}: {error}"),
        )
    })?;
    if !canonical_parent.starts_with(root) {
        return Err(EditFailure::new(
            "EDIT_PATH_ESCAPE",
            format!("path escapes workspace: {relative}"),
        ));
    }
    Ok(joined)
}

fn temp_path(target: &Path) -> PathBuf {
    let name = target
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("file");
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    target.with_file_name(format!(".{name}.{}.{nanos}.tmp", std::process::id()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn workspace(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "synax-file-edit-{name}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn request(root: &Path, path: &str, edits: Vec<Edit>) -> Request {
        let source = root.join(path);
        let metadata = fs::metadata(&source).unwrap();
        Request {
            workspace_root: root.to_string_lossy().to_string(),
            path: path.to_string(),
            edits,
            expected_mtime_ms: mtime_ms(&metadata),
            expected_size: Some(metadata.len()),
            mode: Some("apply".into()),
            max_file_bytes: None,
        }
    }

    fn edit(old: &str, new: &str) -> Edit {
        Edit {
            old_string: old.into(),
            new_string: new.into(),
            replace_all: false,
        }
    }

    #[test]
    fn replaces_one_exact_match() {
        let root = workspace("one");
        fs::write(root.join("a.txt"), "old\n").unwrap();
        let state = apply_request(request(&root, "a.txt", vec![edit("old", "new")])).unwrap();
        assert_eq!(state["changed"], true);
        assert_eq!(fs::read_to_string(root.join("a.txt")).unwrap(), "new\n");
    }

    #[test]
    fn reports_missing_text() {
        let root = workspace("missing");
        fs::write(root.join("a.txt"), "old\n").unwrap();
        let error =
            apply_request(request(&root, "a.txt", vec![edit("absent", "new")])).unwrap_err();
        assert_eq!(error.code, "EDIT_NOT_FOUND");
        assert_eq!(error.edit_index, Some(0));
    }

    #[test]
    fn reports_ambiguous_text() {
        let root = workspace("ambiguous");
        fs::write(root.join("a.txt"), "same\nsame\n").unwrap();
        let error = apply_request(request(&root, "a.txt", vec![edit("same", "new")])).unwrap_err();
        assert_eq!(error.code, "EDIT_NOT_UNIQUE");
        assert_eq!(error.occurrences, Some(2));
        assert_eq!(error.candidate_lines, vec![1, 2]);
    }

    #[test]
    fn replaces_all_occurrences() {
        let root = workspace("all");
        fs::write(root.join("a.txt"), "same\nsame\n").unwrap();
        let mut all = edit("same", "new");
        all.replace_all = true;
        apply_request(request(&root, "a.txt", vec![all])).unwrap();
        assert_eq!(
            fs::read_to_string(root.join("a.txt")).unwrap(),
            "new\nnew\n"
        );
    }

    #[test]
    fn applies_edits_against_previous_output() {
        let root = workspace("sequential");
        fs::write(root.join("a.txt"), "one\n").unwrap();
        apply_request(request(
            &root,
            "a.txt",
            vec![edit("one", "two"), edit("two", "three")],
        ))
        .unwrap();
        assert_eq!(fs::read_to_string(root.join("a.txt")).unwrap(), "three\n");
    }

    #[test]
    fn chinese_old_string_does_not_panic() {
        let root = workspace("chinese");
        fs::write(root.join("a.txt"), "你好世界\n").unwrap();
        apply_request(request(&root, "a.txt", vec![edit("你好", "您好")])).unwrap();
        assert_eq!(
            fs::read_to_string(root.join("a.txt")).unwrap(),
            "您好世界\n"
        );
    }

    #[test]
    fn preserves_crlf_and_bom() {
        let root = workspace("crlf");
        fs::write(root.join("a.txt"), b"\xef\xbb\xbfone\r\ntwo\r\n").unwrap();
        apply_request(request(&root, "a.txt", vec![edit("two", "three")])).unwrap();
        assert_eq!(
            fs::read(root.join("a.txt")).unwrap(),
            b"\xef\xbb\xbfone\r\nthree\r\n"
        );
    }

    #[test]
    fn rejects_a_stale_baseline() {
        let root = workspace("stale");
        fs::write(root.join("a.txt"), "old\n").unwrap();
        let mut input = request(&root, "a.txt", vec![edit("old", "new")]);
        input.expected_size = Some(1);
        let error = apply_request(input).unwrap_err();
        assert_eq!(error.code, "EDIT_STALE_BASELINE");
    }

    #[test]
    fn check_mode_does_not_write() {
        let root = workspace("check");
        fs::write(root.join("a.txt"), "old\n").unwrap();
        let mut input = request(&root, "a.txt", vec![edit("old", "new")]);
        input.mode = Some("check".into());
        let state = apply_request(input).unwrap();
        assert_eq!(state["changed"], true);
        assert_eq!(fs::read_to_string(root.join("a.txt")).unwrap(), "old\n");
    }

    #[test]
    fn rejects_parent_traversal() {
        let error = validate_relative("../a.txt").unwrap_err();
        assert_eq!(error.code, "EDIT_PATH_ESCAPE");
    }
}
