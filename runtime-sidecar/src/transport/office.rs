





use std::path::{Path, PathBuf};

use crate::office::{self, ExtractionOutcome, OfficeError, OfficeKind};
use crate::transport::protocol::{
    WireError, WireOfficeExtractCommand, WireOfficeExtractError, WireOfficeExtractImage,
    WireOfficeExtractState, WireOfficeExtractStats, wire_envelope,
};



pub const MAX_RESPONSE_TEXT_CHARS: usize = crate::office::limits::MAX_TEXT_CHARS;










pub const MAX_INLINE_TEXT_BYTES: usize = 256 * 1024;


pub const TEXT_SPILL_DIR: &str = "synax-office-extract";


#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OfficeExtractFailure {
    
    Unavailable(String),
    
    InvalidRequest(String),
    
    TooLarge(String),
    
    Unsupported(String),
    
    ParseFailed(String),
    
    StorageFailed(String),
}

impl OfficeExtractFailure {
    
    pub fn code(&self) -> &'static str {
        match self {
            Self::Unavailable(_) => "Unavailable",
            Self::InvalidRequest(_) => "InvalidRequest",
            Self::TooLarge(_) => "TooLarge",
            Self::Unsupported(_) => "Unsupported",
            Self::ParseFailed(_) => "ParseFailed",
            Self::StorageFailed(_) => "StorageFailed",
        }
    }

    
    pub fn message(&self) -> &str {
        match self {
            Self::Unavailable(message)
            | Self::InvalidRequest(message)
            | Self::TooLarge(message)
            | Self::Unsupported(message)
            | Self::ParseFailed(message)
            | Self::StorageFailed(message) => message,
        }
    }
}




fn classify(error: OfficeError) -> OfficeExtractFailure {
    match error {
        OfficeError::Unsupported(detail) => OfficeExtractFailure::Unsupported(detail),
        OfficeError::TooLarge(detail) => OfficeExtractFailure::TooLarge(detail),
        OfficeError::Parse(detail) => OfficeExtractFailure::ParseFailed(detail),
    }
}




pub fn private_transport_error(local_control: bool) -> Option<wire_envelope::Body> {
    if local_control {
        return None;
    }
    Some(wire_envelope::Body::Error(WireError {
        code: "FORBIDDEN".to_string(),
        message: "office extraction requires private control transport".to_string(),
        expected: None,
        actual: None,
        kind: None,
    }))
}





fn enabled() -> bool {
    !matches!(
        std::env::var("SYNAX_RUNTIME_OFFICE_EXTRACT").as_deref(),
        Ok("0") | Ok("off") | Ok("false")
    )
}


pub fn execute(command: &WireOfficeExtractCommand) -> wire_envelope::Body {
    match run(command, enabled()) {
        Ok(state) => wire_envelope::Body::OfficeExtractState(state),
        Err(failure) => {
            wire_envelope::Body::OfficeExtractState(failed(&command.request_id, failure))
        }
    }
}





pub async fn execute_blocking(command: WireOfficeExtractCommand) -> wire_envelope::Body {
    let request_id = command.request_id.clone();
    match tokio::task::spawn_blocking(move || execute(&command)).await {
        Ok(body) => body,
        Err(error) => wire_envelope::Body::OfficeExtractState(failed(
            &request_id,
            OfficeExtractFailure::ParseFailed(format!("office extraction task failed: {error}")),
        )),
    }
}


fn run(
    command: &WireOfficeExtractCommand,
    enabled: bool,
) -> std::result::Result<WireOfficeExtractState, OfficeExtractFailure> {
    if !enabled {
        return Err(OfficeExtractFailure::Unavailable(
            "office extraction is disabled in the runtime sidecar".to_string(),
        ));
    }
    
    let path = request_path(&command.path)?;
    
    let declared = OfficeKind::from_media_type(&command.media_type).ok_or_else(|| {
        OfficeExtractFailure::Unsupported(format!("不支持的 mediaType：{}", command.media_type))
    })?;
    
    let mut outcome =
        office::extract_file_with_assets(&path, Some(&assets_dir(&command.request_id)))
            .map_err(classify)?;
    if declared != outcome.kind {
        
        outcome.warnings.push(format!(
            "声明的 mediaType（{}）与实际格式（{}）不一致",
            command.media_type,
            outcome.kind.as_str()
        ));
    }
    check_text_size(&outcome.text, MAX_RESPONSE_TEXT_CHARS)?;
    to_state(&command.request_id, outcome)
}


fn request_path(raw: &str) -> std::result::Result<PathBuf, OfficeExtractFailure> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(OfficeExtractFailure::InvalidRequest(
            "office extraction requires a file path".to_string(),
        ));
    }
    let path = PathBuf::from(trimmed);
    if !path.is_absolute() {
        return Err(OfficeExtractFailure::InvalidRequest(format!(
            "office extraction requires an absolute path: {trimmed}"
        )));
    }
    if path.is_dir() {
        return Err(OfficeExtractFailure::InvalidRequest(format!(
            "office extraction requires a file path, received a directory: {trimmed}"
        )));
    }
    Ok(path)
}


fn check_text_size(
    text: &str,
    limit: usize,
) -> std::result::Result<(), OfficeExtractFailure> {
    
    if text.len() <= limit {
        return Ok(());
    }
    let chars = text.chars().count();
    if chars > limit {
        return Err(OfficeExtractFailure::TooLarge(format!(
            "extracted text is {chars} characters, limit is {limit}"
        )));
    }
    Ok(())
}







pub const ASSETS_SPILL_DIR: &str = "synax-office-assets";




fn assets_dir(request_id: &str) -> PathBuf {
    std::env::temp_dir()
        .join(ASSETS_SPILL_DIR)
        .join(spill_file_stem(request_id))
}

fn spill_dir() -> PathBuf {
    std::env::temp_dir().join(TEXT_SPILL_DIR)
}


fn spill_file_stem(request_id: &str) -> String {
    let stem: String = request_id
        .chars()
        .filter(|character| {
            character.is_ascii_alphanumeric() || *character == '-' || *character == '_'
        })
        .take(128)
        .collect();
    if stem.is_empty() {
        "office-text".to_string()
    } else {
        stem
    }
}




fn write_spilled_text(
    root: &Path,
    request_id: &str,
    text: &str,
) -> std::result::Result<String, OfficeExtractFailure> {
    std::fs::create_dir_all(root)
        .map_err(|error| storage_failure(root, &error))?;
    let path = root.join(format!("{}.txt", spill_file_stem(request_id)));
    std::fs::write(&path, text.as_bytes()).map_err(|error| storage_failure(&path, &error))?;
    Ok(path.to_string_lossy().into_owned())
}


fn storage_failure(path: &Path, error: &std::io::Error) -> OfficeExtractFailure {
    OfficeExtractFailure::StorageFailed(format!(
        "failed to persist extracted text at {}: {error}",
        path.display()
    ))
}



fn to_state(
    request_id: &str,
    outcome: ExtractionOutcome,
) -> std::result::Result<WireOfficeExtractState, OfficeExtractFailure> {
    to_state_in(request_id, outcome, &spill_dir(), MAX_INLINE_TEXT_BYTES)
}


fn to_state_in(
    request_id: &str,
    outcome: ExtractionOutcome,
    spill_root: &Path,
    inline_limit: usize,
) -> std::result::Result<WireOfficeExtractState, OfficeExtractFailure> {
    
    let text_chars = outcome.text.chars().count();
    let (text, text_path) = if outcome.text.len() > inline_limit {
        let path = write_spilled_text(spill_root, request_id, &outcome.text)?;
        (String::new(), Some(path))
    } else {
        (outcome.text, None)
    };
    Ok(WireOfficeExtractState {
        request_id: request_id.to_string(),
        ok: true,
        text,
        text_path,
        text_chars: text_chars as u64,
        warnings: outcome.warnings,
        stats: Some(WireOfficeExtractStats {
            sheets: outcome.stats.sheets as u64,
            cells: outcome.stats.cells as u64,
            slides: outcome.stats.slides as u64,
            paragraphs: outcome.stats.paragraphs as u64,
            images_total: outcome.stats.images_total as u64,
            truncated: outcome.stats.truncated,
        }),
        images: outcome
            .images
            .into_iter()
            .map(|image| WireOfficeExtractImage {
                path: image.path.to_string_lossy().into_owned(),
                media_type: image.media_type,
                format: image.format,
                alt: image.alt,
                sheet: image.sheet,
                anchor: image.anchor,
            })
            .collect(),
        error: None,
    })
}


fn failed(request_id: &str, failure: OfficeExtractFailure) -> WireOfficeExtractState {
    WireOfficeExtractState {
        request_id: request_id.to_string(),
        ok: false,
        text: String::new(),
        text_path: None,
        text_chars: 0,
        warnings: Vec::new(),
        stats: None,
        images: Vec::new(),
        error: Some(WireOfficeExtractError {
            code: failure.code().to_string(),
            message: failure.message().to_string(),
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::office::{ExtractedImage, ExtractionStats, ImageSource};

    fn command(path: &str) -> WireOfficeExtractCommand {
        WireOfficeExtractCommand {
            request_id: "req-office-1".to_string(),
            filename: "sales.xlsx".to_string(),
            media_type:
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet".to_string(),
            path: path.to_string(),
        }
    }

    #[test]
    fn office_errors_map_to_stable_codes() {
        assert_eq!(
            classify(OfficeError::Unsupported("xls".to_string())).code(),
            "Unsupported"
        );
        assert_eq!(
            classify(OfficeError::TooLarge("package".to_string())).code(),
            "TooLarge"
        );
        let parse = classify(OfficeError::Parse("truncated zip".to_string()));
        assert_eq!(parse.code(), "ParseFailed");
        
        assert_eq!(parse.message(), "truncated zip");
    }

    #[test]
    fn disabled_runtime_reports_unavailable_before_touching_the_file() {
        let failure = run(&command("/tmp/does-not-exist.xlsx"), false).unwrap_err();
        assert_eq!(failure.code(), "Unavailable");
        let state = failed("req-office-1", failure);
        assert!(!state.ok);
        assert!(state.text.is_empty());
        assert_eq!(
            state.error.as_ref().map(|error| error.code.as_str()),
            Some("Unavailable")
        );
    }

    #[test]
    fn relative_and_directory_paths_are_rejected() {
        assert_eq!(
            request_path("uploads/report.xlsx").unwrap_err().code(),
            "InvalidRequest"
        );
        assert_eq!(request_path("   ").unwrap_err().code(), "InvalidRequest");
        let dir = tempfile::tempdir().expect("tempdir");
        assert_eq!(
            request_path(&dir.path().to_string_lossy())
                .unwrap_err()
                .code(),
            "InvalidRequest"
        );
        assert_eq!(
            request_path("/tmp/report.xlsx").unwrap(),
            PathBuf::from("/tmp/report.xlsx")
        );
    }

    #[test]
    fn oversize_text_is_rejected_as_too_large() {
        assert!(check_text_size("1234", 4).is_ok());
        assert_eq!(check_text_size("12345", 4).unwrap_err().code(), "TooLarge");
        
        assert!(check_text_size("中文", 2).is_ok());
        assert_eq!(check_text_size("中文中", 2).unwrap_err().code(), "TooLarge");
        assert_eq!(MAX_RESPONSE_TEXT_CHARS, 20_000_000);
    }

    #[test]
    fn outcome_maps_into_response_without_inlining_image_bytes() {
        let outcome = ExtractionOutcome {
            kind: OfficeKind::Xlsx,
            text: "工作表：数据\nA1: 收入".to_string(),
            warnings: vec!["降级读取".to_string()],
            images: vec![ExtractedImage {
                source: ImageSource::Drawing,
                sheet: Some("数据".to_string()),
                anchor: Some("A1:C3".to_string()),
                media_type: "image/png".to_string(),
                format: "png".to_string(),
                alt: Some("示例图".to_string()),
                bytes: 4096,
                path: PathBuf::from("/tmp/synax-office/a1.png"),
            }],
            stats: ExtractionStats {
                sheets: 1,
                cells: 2,
                slides: 0,
                paragraphs: 0,
                images_total: 1,
                images_skipped: 0,
                truncated: false,
            },
        };

        let state = to_state("req-office-1", outcome).expect("inline response");
        assert_eq!(state.request_id, "req-office-1");
        assert!(state.ok);
        assert!(state.error.is_none());
        assert!(state.text.contains("A1: 收入"));
        assert_eq!(state.warnings, vec!["降级读取".to_string()]);
        let stats = state.stats.expect("stats");
        assert_eq!((stats.sheets, stats.cells, stats.images_total), (1, 2, 1));
        assert!(!stats.truncated);
        assert_eq!(state.images.len(), 1);
        let image = &state.images[0];
        assert_eq!(image.path, "/tmp/synax-office/a1.png");
        assert_eq!(image.media_type, "image/png");
        assert_eq!(image.format, "png");
        assert_eq!(image.alt.as_deref(), Some("示例图"));
        assert_eq!(image.sheet.as_deref(), Some("数据"));
        assert_eq!(image.anchor.as_deref(), Some("A1:C3"));
    }

    
    fn text_outcome(text: String) -> ExtractionOutcome {
        ExtractionOutcome {
            kind: OfficeKind::Xlsx,
            text,
            warnings: Vec::new(),
            images: Vec::new(),
            stats: ExtractionStats {
                sheets: 1,
                cells: 0,
                slides: 0,
                paragraphs: 0,
                images_total: 0,
                images_skipped: 0,
                truncated: false,
            },
        }
    }

    #[test]
    fn small_text_stays_inline_without_a_path() {
        let text = "工作表：数据\nA1: 收入".to_string();
        let expected_chars = text.chars().count() as u64;
        let state = to_state("req-inline", text_outcome(text.clone())).expect("inline response");
        assert_eq!(state.text, text);
        assert!(state.text_path.is_none());
        assert_eq!(state.text_chars, expected_chars);
        assert!(state.ok);
        assert!(state.error.is_none());
    }

    #[test]
    fn oversize_text_is_spilled_to_a_file_and_reported_by_path() {
        let root = tempfile::tempdir().expect("tempdir");
        
        let text = "a".repeat(MAX_INLINE_TEXT_BYTES + 1);
        let expected = text.clone();
        let state = to_state_in(
            "req-spill",
            text_outcome(text),
            root.path(),
            MAX_INLINE_TEXT_BYTES,
        )
        .expect("spilled response");

        
        assert!(state.text.is_empty());
        assert_eq!(state.text_chars, MAX_INLINE_TEXT_BYTES as u64 + 1);
        let path = PathBuf::from(state.text_path.expect("text path"));
        assert_eq!(path.parent(), Some(root.path()));
        assert_eq!(path.file_name().and_then(|name| name.to_str()), Some("req-spill.txt"));

        let written = std::fs::read_to_string(&path).expect("spilled file exists");
        assert_eq!(written, expected);
        assert_eq!(written.chars().count() as u64, state.text_chars);
        
        assert!(MAX_INLINE_TEXT_BYTES <= 1024 * 1024 / 4);
    }

    #[test]
    fn threshold_counts_utf8_bytes_not_characters() {
        
        let text = "中".repeat(MAX_INLINE_TEXT_BYTES / 3 + 100);
        assert!(text.len() > MAX_INLINE_TEXT_BYTES);
        let root = tempfile::tempdir().expect("tempdir");
        let state = to_state_in(
            "req-cjk",
            text_outcome(text.clone()),
            root.path(),
            MAX_INLINE_TEXT_BYTES,
        )
        .expect("spilled response");
        assert!(state.text.is_empty());
        assert_eq!(state.text_chars, text.chars().count() as u64);
        let written = std::fs::read_to_string(state.text_path.expect("text path"))
            .expect("spilled file exists");
        assert_eq!(written, text);
    }

    #[test]
    fn unwritable_spill_target_reports_storage_failed() {
        let root = tempfile::tempdir().expect("tempdir");
        
        let blocker = root.path().join("not-a-directory");
        std::fs::write(&blocker, b"x").expect("blocker file");
        let failure = to_state_in(
            "req-broken",
            text_outcome("b".repeat(MAX_INLINE_TEXT_BYTES + 1)),
            &blocker,
            MAX_INLINE_TEXT_BYTES,
        )
        .expect_err("spill must fail");
        assert_eq!(failure.code(), "StorageFailed");
        assert!(failure.message().contains("failed to persist extracted text"));
    }

    #[test]
    fn spill_file_names_cannot_escape_the_spill_directory() {
        assert_eq!(spill_file_stem("req-1"), "req-1");
        assert_eq!(spill_file_stem("../../etc/passwd"), "etcpasswd");
        assert_eq!(spill_file_stem("../../../"), "office-text");
        assert_eq!(spill_file_stem(""), "office-text");
        
        assert_eq!(spill_dir().file_name().and_then(|name| name.to_str()), Some(TEXT_SPILL_DIR));
    }

    #[test]
    fn office_commands_are_limited_to_the_private_control_transport() {
        assert!(private_transport_error(true).is_none());
        let denied = private_transport_error(false).expect("denied on shared transports");
        match denied {
            wire_envelope::Body::Error(error) => {
                assert_eq!(error.code, "FORBIDDEN");
                assert!(error.message.contains("private control transport"));
            }
            other => panic!("expected wire error, got {other:?}"),
        }
    }
}
