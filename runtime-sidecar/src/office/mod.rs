





pub mod assets;
pub mod docx;
pub mod limits;
pub mod pptx;
pub mod render;
pub mod xlsx;

#[cfg(test)]
pub mod testkit;

use std::path::Path;

use office_oxide::Document;
use office_oxide::format::DocumentFormat;


#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OfficeKind {
    Docx,
    Xlsx,
    Pptx,
}

impl OfficeKind {
    
    pub fn from_media_type(media_type: &str) -> Option<Self> {
        match media_type {
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document" => {
                Some(Self::Docx)
            }
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" => Some(Self::Xlsx),
            "application/vnd.openxmlformats-officedocument.presentationml.presentation" => {
                Some(Self::Pptx)
            }
            _ => None,
        }
    }

    
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Docx => "docx",
            Self::Xlsx => "xlsx",
            Self::Pptx => "pptx",
        }
    }

    
    pub fn accepts(self, format: DocumentFormat) -> bool {
        matches!(
            (self, format),
            (Self::Docx, DocumentFormat::Docx)
                | (Self::Xlsx, DocumentFormat::Xlsx)
                | (Self::Pptx, DocumentFormat::Pptx)
        )
    }
}


#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImageSource {
    
    Drawing,
    
    CellImage,
    
    DocxInline,
    
    PptxSlide,
}


#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExtractedImage {
    pub source: ImageSource,
    
    
    pub sheet: Option<String>,
    
    
    
    
    pub anchor: Option<String>,
    
    pub media_type: String,
    
    pub format: String,
    
    pub alt: Option<String>,
    
    pub bytes: usize,
    
    
    pub path: std::path::PathBuf,
}


#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ExtractionStats {
    pub sheets: usize,
    pub cells: usize,
    pub slides: usize,
    pub paragraphs: usize,
    pub images_total: usize,
    pub images_skipped: usize,
    pub truncated: bool,
}


#[derive(Debug, Clone)]
pub struct ExtractionOutcome {
    pub kind: OfficeKind,
    
    pub text: String,
    pub warnings: Vec<String>,
    pub images: Vec<ExtractedImage>,
    pub stats: ExtractionStats,
}


#[derive(Debug, thiserror::Error)]
pub enum OfficeError {
    #[error("不支持的 Office 格式：{0}")]
    Unsupported(String),
    #[error("Office 文档超过限制：{0}")]
    TooLarge(String),
    #[error("Office 文档解析失败：{0}")]
    Parse(String),
}

pub type Result<T> = std::result::Result<T, OfficeError>;




pub fn open(path: &Path) -> Result<Document> {
    let options = limits::parse_options();
    open_with(path, &options)
}


pub fn open_with(
    path: &Path,
    options: &office_oxide::options::ParseOptions,
) -> Result<Document> {
    Document::open_with(path, options).map_err(|error| OfficeError::Parse(error.to_string()))
}




pub fn extract_file(path: &Path) -> Result<ExtractionOutcome> {
    extract_file_with_assets(path, None)
}




pub fn extract_file_with_assets(
    path: &Path,
    assets_dir: Option<&Path>,
) -> Result<ExtractionOutcome> {
    let document = open(path)?;
    extract_document_with_assets(&document, assets_dir)
}


pub fn extract_document(document: &Document) -> Result<ExtractionOutcome> {
    extract_document_with_assets(document, None)
}


pub fn extract_document_with_assets(
    document: &Document,
    assets_dir: Option<&Path>,
) -> Result<ExtractionOutcome> {
    match document.format() {
        DocumentFormat::Xlsx => {
            let inner = document
                .as_xlsx()
                .ok_or_else(|| OfficeError::Parse("缺少 XLSX 文档模型".to_string()))?;
            
            let rendered = xlsx::render_text(inner)?;
            let outcome = ExtractionOutcome {
                kind: OfficeKind::Xlsx,
                text: rendered.text,
                warnings: rendered.warnings,
                images: Vec::new(),
                stats: rendered.stats,
            };
            attach_images(outcome, rendered.images, assets_dir)
        }
        DocumentFormat::Docx => {
            let inner = document
                .as_docx()
                .ok_or_else(|| OfficeError::Parse("缺少 DOCX 文档模型".to_string()))?;
            let extraction = docx::extract(inner)?;
            let outcome = ExtractionOutcome {
                kind: OfficeKind::Docx,
                text: render::docx(&extraction),
                warnings: extraction.warnings,
                images: Vec::new(),
                stats: extraction.stats,
            };
            attach_images(outcome, extraction.images, assets_dir)
        }
        DocumentFormat::Pptx => {
            let inner = document
                .as_pptx()
                .ok_or_else(|| OfficeError::Parse("缺少 PPTX 文档模型".to_string()))?;
            let extraction = pptx::extract(inner)?;
            let outcome = ExtractionOutcome {
                kind: OfficeKind::Pptx,
                text: render::pptx(&extraction),
                warnings: extraction.warnings,
                images: Vec::new(),
                stats: extraction.stats,
            };
            attach_images(outcome, extraction.images, assets_dir)
        }
        
        other => Err(OfficeError::Unsupported(format!("{other:?}"))),
    }
}





fn attach_images(
    mut outcome: ExtractionOutcome,
    images: Vec<assets::PendingImage>,
    assets_dir: Option<&Path>,
) -> Result<ExtractionOutcome> {
    outcome.stats.images_total = images.len();
    match assets_dir {
        Some(dir) => {
            let stored = assets::store_images(dir, images.into_iter())?;
            outcome.warnings.extend(stored.warnings);
            outcome.stats.images_skipped = stored.skipped;
            outcome.images = stored.images;
        }
        None => {
            
            outcome.images = images
                .into_iter()
                .map(assets::PendingImage::into_unstored)
                .collect();
        }
    }
    Ok(outcome)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn media_types_map_to_kinds() {
        assert_eq!(
            OfficeKind::from_media_type(
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            ),
            Some(OfficeKind::Xlsx)
        );
        assert_eq!(
            OfficeKind::from_media_type(
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            ),
            Some(OfficeKind::Docx)
        );
        assert_eq!(
            OfficeKind::from_media_type(
                "application/vnd.openxmlformats-officedocument.presentationml.presentation"
            ),
            Some(OfficeKind::Pptx)
        );
        assert_eq!(OfficeKind::from_media_type("application/pdf"), None);
        
        assert_eq!(OfficeKind::from_media_type("application/vnd.ms-excel"), None);
    }

    #[test]
    fn kind_accepts_only_its_own_format() {
        assert!(OfficeKind::Xlsx.accepts(DocumentFormat::Xlsx));
        assert!(!OfficeKind::Xlsx.accepts(DocumentFormat::Docx));
        assert!(!OfficeKind::Docx.accepts(DocumentFormat::Xls));
    }

    mod extract {
        use super::super::*;
        use crate::office::testkit::{
            PPT_NS, REL_TYPES, RELS_NS, WORD_NS, content_types, one_pixel_png, root_rels,
            write_zip, xlsx_with_image,
        };

        #[test]
        fn xlsx_renders_sheet_blocks() {
            let dir = tempfile::tempdir().expect("tempdir");
            let path = dir.path().join("sales.xlsx");
            write_zip(
                &path,
                &[
                    (
                        "[Content_Types].xml",
                        content_types(
                            r#"<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>"#,
                        ),
                    ),
                    ("_rels/.rels", root_rels("xl/workbook.xml")),
                    (
                        "xl/workbook.xml",
                        format!(
                            r#"<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="数据" sheetId="1" r:id="rId1"/></sheets></workbook>"#
                        ),
                    ),
                    (
                        "xl/_rels/workbook.xml.rels",
                        format!(
                            r#"<?xml version="1.0"?><Relationships {RELS_NS}><Relationship Id="rId1" Type="{REL_TYPES}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>"#
                        ),
                    ),
                    (
                        "xl/worksheets/sheet1.xml",
                        r#"<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>收入</t></is></c><c r="B1"><v>1.5</v></c></row></sheetData></worksheet>"#
                            .to_string(),
                    ),
                ],
            );

            let outcome = extract_file(&path).expect("extract xlsx");
            assert_eq!(outcome.kind, OfficeKind::Xlsx);
            assert_eq!(outcome.text, "工作表：数据\nA1: 收入\tB1: 1.5");
            assert!(outcome.warnings.is_empty(), "{:?}", outcome.warnings);
            assert_eq!(outcome.stats.sheets, 1);
        }

        #[test]
        fn images_are_stored_only_when_a_directory_is_given() {
            let dir = tempfile::tempdir().expect("tempdir");
            let path = dir.path().join("images.xlsx");
            xlsx_with_image(&path);

            
            let metadata_only = extract_file_with_assets(&path, None).expect("extract");
            assert_eq!(metadata_only.images.len(), 1);
            assert!(metadata_only.images[0].path.as_os_str().is_empty());
            assert_eq!(metadata_only.images[0].bytes, one_pixel_png().len());
            assert_eq!(metadata_only.images[0].anchor, None);
            assert_eq!(metadata_only.stats.images_total, 1);
            assert_eq!(metadata_only.stats.images_skipped, 0);
            
            let legacy = extract_file(&path).expect("extract legacy");
            assert!(legacy.images[0].path.as_os_str().is_empty());

            
            let assets = dir.path().join("assets");
            let stored = extract_file_with_assets(&path, Some(&assets)).expect("extract with assets");
            let image = &stored.images[0];
            assert_eq!(
                image.path.file_name().unwrap().to_string_lossy(),
                "图片页-1.png"
            );
            assert_eq!(image.path.parent(), Some(assets.as_path()));
            assert_eq!(image.bytes, one_pixel_png().len());
            assert_eq!(
                std::fs::read(&image.path).expect("stored file"),
                one_pixel_png()
            );
            assert_eq!(stored.stats.images_total, 1);
            assert_eq!(stored.stats.images_skipped, 0);
        }

        #[test]
        fn docx_renders_paragraphs_and_headers() {
            let dir = tempfile::tempdir().expect("tempdir");
            let path = dir.path().join("report.docx");
            write_zip(
                &path,
                &[
                    (
                        "[Content_Types].xml",
                        content_types(
                            r#"<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>"#,
                        ),
                    ),
                    ("_rels/.rels", root_rels("word/document.xml")),
                    (
                        "word/document.xml",
                        format!(
                            r#"<?xml version="1.0"?><w:document {WORD_NS}><w:body><w:p><w:r><w:t>第一段</w:t></w:r></w:p><w:p><w:r><w:t>第二段</w:t></w:r></w:p></w:body></w:document>"#
                        ),
                    ),
                    (
                        "word/header1.xml",
                        format!(
                            r#"<?xml version="1.0"?><w:hdr {WORD_NS}><w:p><w:r><w:t>页眉</w:t></w:r></w:p></w:hdr>"#
                        ),
                    ),
                ],
            );

            let outcome = extract_file(&path).expect("extract docx");
            assert_eq!(outcome.kind, OfficeKind::Docx);
            assert!(outcome.text.contains("第一段"), "{:?}", outcome.text);
            assert!(outcome.text.contains("第二段"), "{:?}", outcome.text);
            assert!(outcome.stats.paragraphs >= 2);
        }

        #[test]
        fn docx_images_come_from_the_document_relationships() {
            let dir = tempfile::tempdir().expect("tempdir");
            let path = dir.path().join("report-with-image.docx");
            let content_types = content_types(
                r#"<Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>"#,
            );
            let document = format!(
                r#"<?xml version="1.0"?><w:document {WORD_NS}><w:body><w:p><w:r><w:t>正文</w:t></w:r></w:p></w:body></w:document>"#
            );
            let document_rels = format!(
                r#"<?xml version="1.0"?><Relationships {RELS_NS}><Relationship Id="rId1" Type="{REL_TYPES}/image" Target="media/image1.png"/></Relationships>"#
            );
            crate::office::testkit::write_zip_bytes(
                &path,
                &[
                    ("[Content_Types].xml", content_types.into_bytes()),
                    ("_rels/.rels", root_rels("word/document.xml").into_bytes()),
                    ("word/document.xml", document.into_bytes()),
                    ("word/_rels/document.xml.rels", document_rels.into_bytes()),
                    ("word/media/image1.png", one_pixel_png()),
                ],
            );

            let outcome = extract_file_with_assets(&path, None).expect("extract docx");
            assert_eq!(outcome.kind, OfficeKind::Docx);
            assert_eq!(outcome.images.len(), 1);
            let image = &outcome.images[0];
            assert_eq!(image.source, ImageSource::DocxInline);
            assert_eq!(image.sheet, None, "docx 没有 sheet / slide 容器");
            assert_eq!(image.anchor, None);
            assert_eq!(image.format, "png");
            assert_eq!(image.media_type, "image/png");
            assert_eq!(image.bytes, one_pixel_png().len());
        }

        #[test]
        fn pptx_pictures_are_collected_per_slide() {
            let dir = tempfile::tempdir().expect("tempdir");
            let path = dir.path().join("deck-with-image.pptx");
            let content_types = content_types(
                r#"<Default Extension="png" ContentType="image/png"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>"#,
            );
            let presentation = format!(
                r#"<?xml version="1.0"?><p:presentation {PPT_NS} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="1" r:id="rId2"/></p:sldIdLst></p:presentation>"#
            );
            let presentation_rels = format!(
                r#"<?xml version="1.0"?><Relationships {RELS_NS}><Relationship Id="rId2" Type="{REL_TYPES}/slide" Target="slides/slide1.xml"/></Relationships>"#
            );
            let slide = format!(
                r#"<?xml version="1.0"?><p:sld {PPT_NS} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:cSld><p:spTree><p:sp><p:txBody><a:bodyPr/><a:p><a:r><a:t>带图</a:t></a:r></a:p></p:txBody></p:sp><p:pic><p:nvPicPr><p:cNvPr id="3" name="图片 1" descr="幻灯片图片"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId1"/></p:blipFill><p:spPr/></p:pic></p:spTree></p:cSld></p:sld>"#
            );
            let slide_rels = format!(
                r#"<?xml version="1.0"?><Relationships {RELS_NS}><Relationship Id="rId1" Type="{REL_TYPES}/image" Target="../media/image1.png"/></Relationships>"#
            );
            crate::office::testkit::write_zip_bytes(
                &path,
                &[
                    ("[Content_Types].xml", content_types.into_bytes()),
                    ("_rels/.rels", root_rels("ppt/presentation.xml").into_bytes()),
                    ("ppt/presentation.xml", presentation.into_bytes()),
                    (
                        "ppt/_rels/presentation.xml.rels",
                        presentation_rels.into_bytes(),
                    ),
                    ("ppt/slides/slide1.xml", slide.into_bytes()),
                    ("ppt/slides/_rels/slide1.xml.rels", slide_rels.into_bytes()),
                    ("ppt/media/image1.png", one_pixel_png()),
                ],
            );

            let outcome = extract_file(&path).expect("extract pptx");
            assert!(outcome.text.contains("带图"), "{:?}", outcome.text);
            assert_eq!(outcome.images.len(), 1, "幻灯片图片必须被收集");
            let image = &outcome.images[0];
            assert_eq!(image.source, ImageSource::PptxSlide);
            assert_eq!(image.sheet.as_deref(), Some("slide1"));
            assert_eq!(image.anchor, None);
            assert_eq!(image.format, "png");
            assert_eq!(image.alt.as_deref(), Some("幻灯片图片"));
        }

        #[test]
        fn pptx_renders_slide_blocks_and_marks_hidden_slides() {
            let dir = tempfile::tempdir().expect("tempdir");
            let path = dir.path().join("deck.pptx");
            let slide = |text: &str, hidden: bool| {
                format!(
                    r#"<?xml version="1.0"?><p:sld {PPT_NS}><p:cSld><p:spTree><p:sp><p:txBody><a:bodyPr/><a:p><a:r><a:t>{text}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>"#
                )
                .replace("<p:sld ", if hidden { r#"<p:sld show="0" "# } else { "<p:sld " })
            };
            write_zip(
                &path,
                &[
                    (
                        "[Content_Types].xml",
                        content_types(
                            r#"<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/><Override PartName="/ppt/slides/slide2.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>"#,
                        ),
                    ),
                    ("_rels/.rels", root_rels("ppt/presentation.xml")),
                    (
                        "ppt/presentation.xml",
                        format!(
                            r#"<?xml version="1.0"?><p:presentation {PPT_NS} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="1" r:id="rId2"/><p:sldId id="2" r:id="rId3"/></p:sldIdLst></p:presentation>"#
                        ),
                    ),
                    (
                        "ppt/_rels/presentation.xml.rels",
                        format!(
                            r#"<?xml version="1.0"?><Relationships {RELS_NS}><Relationship Id="rId2" Type="{REL_TYPES}/slide" Target="slides/slide1.xml"/><Relationship Id="rId3" Type="{REL_TYPES}/slide" Target="slides/slide2.xml"/></Relationships>"#
                        ),
                    ),
                    ("ppt/slides/slide1.xml", slide("第一张", false)),
                    ("ppt/slides/slide2.xml", slide("第二张", true)),
                ],
            );

            let outcome = extract_file(&path).expect("extract pptx");
            assert_eq!(outcome.kind, OfficeKind::Pptx);
            assert!(outcome.text.contains("幻灯片 1"), "{:?}", outcome.text);
            assert!(outcome.text.contains("第一张"), "{:?}", outcome.text);
            assert!(outcome.text.contains("幻灯片 2（隐藏）"), "{:?}", outcome.text);
            assert_eq!(outcome.stats.slides, 2);
        }
    }
}
