













use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use super::{ExtractedImage, ImageSource, OfficeError, Result};


pub const MAX_IMAGE_BYTES: usize = 5 * 1024 * 1024;

pub const MAX_TOTAL_IMAGE_BYTES: usize = 20 * 1024 * 1024;


const DOCX_CONTAINER: &str = "document";

const FALLBACK_CONTAINER: &str = "image";

const MAX_STEM_CHARS: usize = 40;





#[derive(Debug, Clone)]
pub struct PendingImage {
    pub image: ExtractedImage,
    
    pub data: Arc<[u8]>,
}

impl PendingImage {
    
    
    
    
    pub fn new(
        source: ImageSource,
        container: Option<String>,
        format: &str,
        alt: Option<String>,
        data: Arc<[u8]>,
    ) -> Self {
        let format = normalize_format(format, &data);
        Self {
            image: ExtractedImage {
                source,
                sheet: container,
                
                anchor: None,
                media_type: media_type_of(&format).to_string(),
                format,
                alt,
                bytes: 0,
                path: PathBuf::new(),
            },
            data,
        }
    }

    
    pub fn into_unstored(self) -> ExtractedImage {
        ExtractedImage {
            bytes: self.data.len(),
            ..self.image
        }
    }
}


#[derive(Debug, Default)]
pub struct StoredImages {
    
    pub images: Vec<ExtractedImage>,
    
    pub warnings: Vec<String>,
    
    pub skipped: usize,
}




pub fn store_images(
    dir: &Path,
    images: impl Iterator<Item = PendingImage>,
) -> Result<StoredImages> {
    
    std::fs::create_dir_all(dir).map_err(|error| {
        OfficeError::Parse(format!(
            "图片输出目录不可用：{}：{error}",
            dir.display()
        ))
    })?;

    let mut out = StoredImages::default();
    let mut total_bytes: usize = 0;
    
    let mut counters: BTreeMap<String, usize> = BTreeMap::new();

    for pending in images {
        let stem = container_stem(&pending.image);
        let index = {
            let counter = counters.entry(stem.clone()).or_insert(0);
            *counter += 1;
            *counter
        };
        let file_name = format!("{stem}-{index}.{}", extension_of(&pending.image.format));
        let size = pending.data.len();

        if size > MAX_IMAGE_BYTES {
            out.warnings.push(format!(
                "图片 {file_name} 有 {size} 字节，超过单图上限 {} MiB，已跳过。",
                MAX_IMAGE_BYTES / (1024 * 1024)
            ));
            out.skipped += 1;
            continue;
        }
        
        if total_bytes + size > MAX_TOTAL_IMAGE_BYTES {
            out.warnings.push(format!(
                "图片 {file_name} 会使图片累计超过 {} MiB 上限，已跳过。",
                MAX_TOTAL_IMAGE_BYTES / (1024 * 1024)
            ));
            out.skipped += 1;
            continue;
        }

        let path = dir.join(&file_name);
        std::fs::write(&path, &*pending.data).map_err(|error| {
            OfficeError::Parse(format!("图片写入失败：{}：{error}", path.display()))
        })?;

        total_bytes += size;
        out.images.push(ExtractedImage {
            bytes: size,
            path,
            ..pending.image
        });
    }

    Ok(out)
}


fn container_stem(image: &ExtractedImage) -> String {
    let raw = match (&image.sheet, image.source) {
        (Some(name), _) => name.clone(),
        (None, ImageSource::DocxInline) => DOCX_CONTAINER.to_string(),
        (None, ImageSource::PptxSlide) => "slide".to_string(),
        (None, ImageSource::Drawing | ImageSource::CellImage) => FALLBACK_CONTAINER.to_string(),
    };
    sanitize_stem(&raw)
}





fn sanitize_stem(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len().min(MAX_STEM_CHARS));
    let mut kept = 0usize;
    for ch in raw.chars() {
        if kept >= MAX_STEM_CHARS {
            break;
        }
        if ch.is_alphanumeric() || ch == '-' || ch == '_' {
            out.push(ch);
        } else {
            out.push('_');
        }
        kept += 1;
    }
    let trimmed = out.trim_matches('_').to_string();
    if trimmed.is_empty() {
        FALLBACK_CONTAINER.to_string()
    } else {
        trimmed
    }
}


fn extension_of(format: &str) -> String {
    if !format.is_empty()
        && format.len() <= 5
        && format.chars().all(|ch| ch.is_ascii_alphanumeric())
    {
        return format.to_string();
    }
    "bin".to_string()
}


fn normalize_format(format: &str, data: &[u8]) -> String {
    let trimmed = format.trim().to_ascii_lowercase();
    if !trimmed.is_empty() {
        return trimmed;
    }
    guess_format(data).unwrap_or("bin").to_string()
}


pub fn guess_format(data: &[u8]) -> Option<&'static str> {
    if data.starts_with(&[0x89, b'P', b'N', b'G']) {
        return Some("png");
    }
    if data.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("jpeg");
    }
    if data.starts_with(b"GIF8") {
        return Some("gif");
    }
    if data.len() > 12 && &data[0..4] == b"RIFF" && &data[8..12] == b"WEBP" {
        return Some("webp");
    }
    if data.starts_with(b"BM") {
        return Some("bmp");
    }
    if data.starts_with(&[0x49, 0x49, 0x2A, 0x00]) || data.starts_with(&[0x4D, 0x4D, 0x00, 0x2A]) {
        return Some("tiff");
    }
    None
}


fn media_type_of(format: &str) -> &'static str {
    match format {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "tif" | "tiff" => "image/tiff",
        "svg" => "image/svg+xml",
        "emf" => "image/emf",
        "wmf" => "image/wmf",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pending(container: Option<&str>, format: &str, size: usize) -> PendingImage {
        PendingImage::new(
            ImageSource::Drawing,
            container.map(str::to_string),
            format,
            None,
            Arc::from(vec![0xABu8; size]),
        )
    }

    #[test]
    fn stores_with_container_and_sequence_names() {
        let dir = tempfile::tempdir().expect("tempdir");
        let target = dir.path().join("assets/run-1");
        let stored = store_images(
            &target,
            vec![
                pending(Some("数据"), "png", 8),
                pending(Some("数据"), "png", 4),
                pending(Some("图/表"), "jpeg", 6),
                PendingImage::new(
                    ImageSource::PptxSlide,
                    Some("slide2".to_string()),
                    "png",
                    Some("替代文本".to_string()),
                    Arc::from(vec![0u8; 3]),
                ),
            ]
            .into_iter(),
        )
        .expect("store");

        
        assert!(target.is_dir());
        let names: Vec<String> = stored
            .images
            .iter()
            .map(|image| image.path.file_name().unwrap().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, vec!["数据-1.png", "数据-2.png", "图_表-1.jpeg", "slide2-1.png"]);
        
        assert_eq!(stored.images[0].bytes, 8);
        assert!(stored.images[0].path.is_absolute());
        let written = std::fs::read(&stored.images[0].path).expect("read back");
        assert_eq!(written.len(), 8);
        assert!(stored.warnings.is_empty(), "{:?}", stored.warnings);
        assert_eq!(stored.skipped, 0);
        assert_eq!(stored.images[3].alt.as_deref(), Some("替代文本"));
    }

    #[test]
    fn skips_oversized_image_and_counts_warning() {
        let dir = tempfile::tempdir().expect("tempdir");
        let stored = store_images(
            dir.path(),
            vec![
                pending(Some("页"), "png", MAX_IMAGE_BYTES + 1),
                pending(Some("页"), "png", 16),
            ]
            .into_iter(),
        )
        .expect("store");

        assert_eq!(stored.images.len(), 1, "超限图片必须被跳过");
        assert_eq!(stored.skipped, 1);
        assert_eq!(stored.warnings.len(), 1);
        assert!(
            stored.warnings[0].contains("超过单图上限 5 MiB"),
            "{:?}",
            stored.warnings
        );
        
        assert_eq!(
            stored.images[0].path.file_name().unwrap().to_string_lossy(),
            "页-2.png"
        );
        assert!(!dir.path().join("页-1.png").exists());
    }

    #[test]
    fn skips_when_total_budget_is_exhausted() {
        let dir = tempfile::tempdir().expect("tempdir");
        
        let stored = store_images(
            dir.path(),
            (0..6).map(|_| pending(Some("大图"), "png", 4 * 1024 * 1024)),
        )
        .expect("store");

        assert_eq!(stored.images.len(), 5);
        assert_eq!(stored.skipped, 1);
        assert!(
            stored.warnings[0].contains("超过 20 MiB 上限"),
            "{:?}",
            stored.warnings
        );
        let total: usize = stored.images.iter().map(|image| image.bytes).sum();
        assert!(total <= MAX_TOTAL_IMAGE_BYTES);
    }

    #[test]
    fn write_failure_returns_error_instead_of_panic() {
        let dir = tempfile::tempdir().expect("tempdir");
        
        std::fs::create_dir(dir.path().join("页-1.png")).expect("blocking dir");
        let error = store_images(dir.path(), vec![pending(Some("页"), "png", 4)].into_iter())
            .expect_err("写入失败必须返回错误");
        assert!(
            matches!(error, OfficeError::Parse(ref detail) if detail.contains("图片写入失败")),
            "{error:?}"
        );
    }

    #[test]
    fn unstored_images_keep_metadata_without_fake_path() {
        let pending = pending(Some("页"), "png", 5);
        let image = pending.into_unstored();
        assert_eq!(image.bytes, 5);
        assert!(
            image.path.as_os_str().is_empty(),
            "没有输出目录时不得编造路径"
        );
        assert_eq!(image.anchor, None);
        assert_eq!(image.media_type, "image/png");
    }

    #[test]
    fn format_falls_back_to_signature_and_binary() {
        let png = PendingImage::new(
            ImageSource::DocxInline,
            None,
            "",
            None,
            Arc::from(vec![0x89, b'P', b'N', b'G', 0x0D]),
        );
        assert_eq!(png.image.format, "png");
        assert_eq!(png.image.media_type, "image/png");

        let unknown = PendingImage::new(
            ImageSource::DocxInline,
            None,
            "",
            None,
            Arc::from(vec![0x00, 0x01]),
        );
        assert_eq!(unknown.image.format, "bin");
        assert_eq!(unknown.image.media_type, "application/octet-stream");
        assert_eq!(container_stem(&unknown.image), "document");
    }
}
