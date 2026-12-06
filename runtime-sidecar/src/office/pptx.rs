







use office_oxide::pptx::{PptxDocument, Shape};

use super::assets::PendingImage;
use super::{ExtractionStats, ImageSource, Result};


#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SlideData {
    
    pub index: usize,
    pub hidden: bool,
    pub text: String,
}

#[derive(Debug, Clone, Default)]
pub struct PptxExtraction {
    pub slides: Vec<SlideData>,
    pub warnings: Vec<String>,
    pub stats: ExtractionStats,
    
    pub images: Vec<PendingImage>,
}

pub fn extract(document: &PptxDocument) -> Result<PptxExtraction> {
    let mut out = PptxExtraction::default();

    for (position, slide) in document.slides.iter().enumerate() {
        let text = document
            .slide_plain_text(position)
            .unwrap_or_default()
            .trim()
            .to_string();
        if text.is_empty() {
            
            out.stats.slides += 1;
            continue;
        }
        out.slides.push(SlideData {
            index: position + 1,
            hidden: slide.hidden,
            text,
        });
        out.stats.slides += 1;
    }

    for (part, reason) in &document.unreadable_parts {
        out.warnings
            .push(format!("演示文稿部件 {part} 无法读取，已跳过：{reason}"));
    }
    out.stats.truncated = !out.warnings.is_empty();
    out.images = collect_images(document);
    Ok(out)
}


fn collect_images(document: &PptxDocument) -> Vec<PendingImage> {
    let mut images = Vec::new();
    for (position, slide) in document.slides.iter().enumerate() {
        let container = Some(format!("slide{}", position + 1));
        collect_shapes(&slide.shapes, &container, &mut images);
    }
    images
}

fn collect_shapes(
    shapes: &[Shape],
    container: &Option<String>,
    images: &mut Vec<PendingImage>,
) {
    for shape in shapes {
        match shape {
            Shape::Picture(picture) => {
                
                let Some(data) = &picture.data else { continue };
                images.push(PendingImage::new(
                    ImageSource::PptxSlide,
                    container.clone(),
                    picture.format.as_deref().unwrap_or_default(),
                    picture.alt_text.clone(),
                    data.clone(),
                ));
            }
            Shape::Group(group) => collect_shapes(&group.children, container, images),
            _ => {}
        }
    }
}
