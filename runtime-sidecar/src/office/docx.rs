

















use office_oxide::core::xml::{DepthGuard, MAX_NESTING_DEPTH};
use office_oxide::docx::{
    BlockElement, DocxDocument, Paragraph, ParagraphContent, Run, RunContent, StyleSheet, Table,
    TableCell,
};
use office_oxide::read_options::{include_deleted_text, include_hidden_text};

use super::assets::PendingImage;
use super::{ExtractionStats, ImageSource, Result};


const CELL_PARAGRAPH_SEPARATOR: &str = " / ";


#[derive(Debug, Clone, Default)]
pub struct DocxExtraction {
    pub text: String,
    pub warnings: Vec<String>,
    pub stats: ExtractionStats,
    
    pub images: Vec<PendingImage>,
}

pub fn extract(document: &DocxDocument) -> Result<DocxExtraction> {
    let text = render_text(document);
    let mut warnings = Vec::new();
    let mut truncated = false;

    let paragraphs = text
        .lines()
        .filter(|line| !line.trim().is_empty())
        .count();
    for part in &document.unreadable_parts {
        warnings.push(format!("文档部件 {part} 无法读取，已跳过。"));
        truncated = true;
    }
    if document.unreadable_parts_omitted > 0 {
        warnings.push(format!(
            "另有 {} 个无法读取的部件未列出。",
            document.unreadable_parts_omitted
        ));
        truncated = true;
    }

    Ok(DocxExtraction {
        text,
        warnings,
        stats: ExtractionStats {
            paragraphs,
            truncated,
            ..ExtractionStats::default()
        },
        images: collect_images(document),
    })
}


fn render_text(document: &DocxDocument) -> String {
    let styles = document.styles.as_ref();
    let mut out = String::new();

    for header in document
        .headers_footers
        .iter()
        .filter(|hf| hf.active && hf.is_header)
    {
        render_blocks(&header.content, styles, &mut out);
    }
    render_blocks(&document.body.elements, styles, &mut out);
    for footer in document
        .headers_footers
        .iter()
        .filter(|hf| hf.active && !hf.is_header)
    {
        render_blocks(&footer.content, styles, &mut out);
    }
    
    for note in document.footnotes.iter().chain(document.endnotes.iter()) {
        render_blocks(&note.content, styles, &mut out);
    }
    
    for note in &document.comments {
        let mut body = String::new();
        render_blocks(&note.content, styles, &mut body);
        let body = body.trim();
        if body.is_empty() {
            continue;
        }
        if !out.is_empty() && !out.ends_with('\n') {
            out.push('\n');
        }
        out.push_str(&comment_marker(note.author.as_deref()));
        out.push_str(": ");
        out.push_str(body);
        out.push('\n');
    }

    while out.ends_with('\n') {
        out.pop();
    }
    out
}

fn render_blocks(elements: &[BlockElement], styles: Option<&StyleSheet>, out: &mut String) {
    for element in elements {
        match element {
            BlockElement::Paragraph(paragraph) => {
                render_paragraph(paragraph, styles, out);
                out.push('\n');
            }
            BlockElement::Table(table) => render_table(table, styles, out),
        }
    }
}

fn render_paragraph(paragraph: &Paragraph, styles: Option<&StyleSheet>, out: &mut String) {
    let style_id = paragraph
        .properties
        .as_ref()
        .and_then(|properties| properties.style_id.as_deref());
    for content in &paragraph.content {
        match content {
            ParagraphContent::Run(run) => render_run(run, style_id, styles, out),
            ParagraphContent::Hyperlink(link) => {
                for run in &link.runs {
                    render_run(run, style_id, styles, out);
                }
            }
        }
    }
}

fn render_run(
    run: &Run,
    style_id: Option<&str>,
    styles: Option<&StyleSheet>,
    out: &mut String,
) {
    
    if is_hidden(run, style_id, styles) {
        return;
    }
    for content in &run.content {
        match content {
            RunContent::Text(text) => out.push_str(text),
            
            RunContent::Break(_) => out.push('\n'),
            RunContent::Tab => out.push('\t'),
            
            RunContent::Drawing(drawing) => {
                let lines: Vec<&str> = drawing
                    .chart_text
                    .iter()
                    .chain(drawing.dgm_text.iter())
                    .map(String::as_str)
                    .collect();
                if lines.is_empty() {
                    continue;
                }
                if !out.is_empty() && !out.ends_with(['\n', ' ', '\t']) {
                    out.push('\n');
                }
                out.push_str(&lines.join("\n"));
                out.push('\n');
            }
            
            RunContent::TextBox(blocks) => {
                let mut inner = String::new();
                render_blocks(blocks, styles, &mut inner);
                let inner = inner.trim();
                if inner.is_empty() {
                    continue;
                }
                if !out.is_empty() && !out.ends_with(['\n', ' ', '\t']) {
                    out.push('\n');
                }
                out.push_str(inner);
                out.push('\n');
            }
            RunContent::FormField(field) => {
                if let Some(text) = &field.display_text {
                    out.push_str(text);
                }
            }
            
            RunContent::FootnoteRef(..)
            | RunContent::EndnoteRef(..)
            | RunContent::CommentRef(_)
            | RunContent::CommentRangeStart(_) => {}
            RunContent::DeferredPart(_) => {}
        }
    }
}

fn is_hidden(run: &Run, style_id: Option<&str>, styles: Option<&StyleSheet>) -> bool {
    if include_hidden_text() {
        return false;
    }
    match styles {
        Some(sheet) => sheet.effective_hidden(style_id, run.properties.as_ref()),
        None => run
            .properties
            .as_ref()
            .and_then(|properties| properties.hidden)
            .unwrap_or(false),
    }
}


fn render_table(table: &Table, styles: Option<&StyleSheet>, out: &mut String) {
    
    let Some(_depth) = DepthGuard::enter() else {
        out.push_str(&format!(
            "[nested table deeper than {MAX_NESTING_DEPTH} levels not shown — document truncated]\n"
        ));
        return;
    };
    let keep_deleted = include_deleted_text();
    for row in &table.rows {
        let cells = row.cells.iter().filter(|cell| {
            keep_deleted
                || !cell
                    .properties
                    .as_ref()
                    .is_some_and(|properties| properties.deleted)
        });
        for (index, cell) in cells.enumerate() {
            if index > 0 {
                out.push('\t');
            }
            out.push_str(&render_cell(cell, styles));
        }
        out.push('\n');
    }
}




fn render_cell(cell: &TableCell, styles: Option<&StyleSheet>) -> String {
    let mut segments: Vec<String> = Vec::new();
    for element in &cell.content {
        let mut block = String::new();
        render_blocks(std::slice::from_ref(element), styles, &mut block);
        let block = block.trim_end_matches('\n');
        if block.trim().is_empty() {
            continue;
        }
        segments.push(block.replace('\n', " "));
    }
    segments.join(CELL_PARAGRAPH_SEPARATOR)
}


fn comment_marker(author: Option<&str>) -> String {
    match author {
        Some(author) => format!("Comment ({author})"),
        None => "Comment".to_string(),
    }
}





fn collect_images(document: &DocxDocument) -> Vec<PendingImage> {
    let mut parts: Vec<(&String, &(std::sync::Arc<[u8]>, Option<String>))> =
        document.images.iter().collect();
    parts.sort_by(|a, b| a.0.cmp(b.0));
    parts
        .into_iter()
        .map(|(_rid, (data, ext))| {
            PendingImage::new(
                ImageSource::DocxInline,
                None,
                ext.as_deref().unwrap_or_default(),
                None,
                data.clone(),
            )
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::office::testkit::{
        REL_NS, REL_TYPES, RELS_NS, WORD_NS, content_types, root_rels, write_zip,
    };

    
    fn docx_with_two_paragraphs_in_a_cell(path: &std::path::Path) {
        let document = format!(
            r#"<?xml version="1.0"?><w:document {WORD_NS}><w:body><w:p><w:r><w:t>季度经营报告</w:t></w:r></w:p><w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>季度</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>收入</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>Q1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>第一段</w:t></w:r></w:p><w:p><w:r><w:t>第二段</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p><w:r><w:t>表格之后的收尾段落</w:t></w:r></w:p></w:body></w:document>"#
        );
        write_zip(
            path,
            &[
                (
                    "[Content_Types].xml",
                    content_types(
                        r#"<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>"#,
                    ),
                ),
                ("_rels/.rels", root_rels("word/document.xml")),
                ("word/document.xml", document),
            ],
        );
    }

    #[test]
    fn table_cell_paragraphs_are_joined_with_a_slash() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("table.docx");
        docx_with_two_paragraphs_in_a_cell(&path);

        let document = DocxDocument::open(&path).expect("open docx");
        let extraction = extract(&document).expect("extract docx");

        assert!(
            extraction.text.contains("第一段 / 第二段"),
            "{:?}",
            extraction.text
        );
        
        let lines: Vec<&str> = extraction.text.lines().collect();
        let header_row = lines
            .iter()
            .position(|line| *line == "季度\t收入")
            .unwrap_or_else(|| panic!("表头行缺失：{:?}", extraction.text));
        assert_eq!(lines[header_row + 1], "Q1\t第一段 / 第二段");
        assert_eq!(lines[0], "季度经营报告");
        assert_eq!(lines[header_row + 2], "表格之后的收尾段落");
    }

    
    
    #[test]
    fn table_free_text_matches_the_engine_rendering() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("report.docx");
        let document = format!(
            r#"<?xml version="1.0"?><w:document {WORD_NS} {REL_NS}><w:body><w:p><w:r><w:t>季度经营报告</w:t></w:r></w:p><w:p><w:r><w:t>第一行说明</w:t></w:r><w:r><w:br/></w:r><w:r><w:t>换行后的第二行</w:t></w:r></w:p><w:p><w:r><w:t>制表符</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>后置内容</w:t></w:r></w:p><w:p><w:r><w:rPr><w:vanish/></w:rPr><w:t>隐藏文字</w:t></w:r></w:p><w:p/><w:sectPr><w:headerReference w:type="default" r:id="rIdHeader1"/></w:sectPr></w:body></w:document>"#
        );
        let header = format!(
            r#"<?xml version="1.0"?><w:hdr {WORD_NS}><w:p><w:r><w:t>页眉：内部资料</w:t></w:r></w:p></w:hdr>"#
        );
        let document_rels = format!(
            r#"<?xml version="1.0"?><Relationships {RELS_NS}><Relationship Id="rIdHeader1" Type="{REL_TYPES}/header" Target="header1.xml"/></Relationships>"#
        );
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
                ("word/document.xml", document),
                ("word/_rels/document.xml.rels", document_rels),
                ("word/header1.xml", header),
            ],
        );

        let opened = DocxDocument::open(&path).expect("open docx");
        let extraction = extract(&opened).expect("extract docx");

        assert_eq!(extraction.text, opened.plain_text());
        assert!(
            extraction.text.starts_with("页眉：内部资料"),
            "{:?}",
            extraction.text
        );
        assert!(!extraction.text.contains("隐藏文字"), "{:?}", extraction.text);
    }
}
