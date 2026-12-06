



use super::docx::DocxExtraction;
use super::pptx::PptxExtraction;
use super::xlsx::XlsxExtraction;


pub fn xlsx(extraction: &XlsxExtraction) -> String {
    let mut blocks: Vec<String> = Vec::new();
    for sheet in &extraction.sheets {
        if sheet.rows.is_empty() {
            
            continue;
        }
        let header = if sheet.hidden {
            format!("工作表：{}（隐藏）", sheet.name)
        } else {
            format!("工作表：{}", sheet.name)
        };
        let mut block = header;
        block.push('\n');
        let mut lines: Vec<String> = Vec::with_capacity(sheet.rows.len());
        for row in &sheet.rows {
            let mut line = String::new();
            for (position, cell) in row.cells.iter().enumerate() {
                if position > 0 {
                    line.push('\t');
                }
                line.push_str(&cell.a1);
                line.push_str(": ");
                line.push_str(&cell.display);
                if let Some(formula) = &cell.formula {
                    line.push_str(" [公式: ");
                    line.push_str(formula);
                    line.push(']');
                }
            }
            if !line.is_empty() {
                lines.push(line);
            }
        }
        if lines.is_empty() {
            continue;
        }
        block.push_str(&lines.join("\n"));
        blocks.push(block);
    }
    blocks.join("\n\n")
}


pub fn docx(extraction: &DocxExtraction) -> String {
    extraction.text.trim().to_string()
}


pub fn pptx(extraction: &PptxExtraction) -> String {
    let mut blocks: Vec<String> = Vec::with_capacity(extraction.slides.len());
    for slide in &extraction.slides {
        let header = if slide.hidden {
            format!("幻灯片 {}（隐藏）", slide.index)
        } else {
            format!("幻灯片 {}", slide.index)
        };
        blocks.push(format!("{header}\n{}", slide.text));
    }
    blocks.join("\n\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::office::pptx::SlideData;
    use crate::office::xlsx::{CellData, RowData, SheetData, ValueKind};

    fn cell(a1: &str, display: &str) -> CellData {
        CellData {
            a1: a1.to_string(),
            kind: ValueKind::Text,
            display: display.to_string(),
            formula: None,
        }
    }

    #[test]
    fn xlsx_keeps_addresses_tabs_and_formula_notes() {
        let extraction = XlsxExtraction {
            sheets: vec![
                SheetData {
                    name: "销售".to_string(),
                    hidden: false,
                    dimension: Some("A1:F1".to_string()),
                    merged: vec![],
                    rows: vec![RowData {
                        index: 1,
                        cells: vec![
                            cell("A1", "收入"),
                            CellData {
                                a1: "F1".to_string(),
                                kind: ValueKind::Number,
                                display: "247".to_string(),
                                formula: Some("B1*2".to_string()),
                            },
                        ],
                    }],
                    damage: None,
                },
                SheetData {
                    name: "隐藏页".to_string(),
                    hidden: true,
                    dimension: None,
                    merged: vec![],
                    rows: vec![RowData {
                        index: 1,
                        cells: vec![cell("A1", "隐藏内容")],
                    }],
                    damage: None,
                },
            ],
            ..XlsxExtraction::default()
        };

        assert_eq!(
            xlsx(&extraction),
            "工作表：销售\nA1: 收入\tF1: 247 [公式: B1*2]\n\n工作表：隐藏页（隐藏）\nA1: 隐藏内容"
        );
    }

    #[test]
    fn xlsx_skips_empty_sheets() {
        let extraction = XlsxExtraction {
            sheets: vec![SheetData {
                name: "空页".to_string(),
                hidden: false,
                dimension: None,
                merged: vec![],
                rows: vec![],
                damage: None,
            }],
            ..XlsxExtraction::default()
        };
        assert_eq!(xlsx(&extraction), "");
    }

    #[test]
    fn pptx_renders_slide_headers() {
        let extraction = PptxExtraction {
            slides: vec![
                SlideData {
                    index: 1,
                    hidden: false,
                    text: "第一张".to_string(),
                },
                SlideData {
                    index: 3,
                    hidden: true,
                    text: "隐藏页".to_string(),
                },
            ],
            ..PptxExtraction::default()
        };
        assert_eq!(
            pptx(&extraction),
            "幻灯片 1\n第一张\n\n幻灯片 3（隐藏）\n隐藏页"
        );
    }

    #[test]
    fn docx_trims_outer_whitespace_only() {
        let extraction = DocxExtraction {
            text: "\n\n第一段\n\n第二段\n\n".to_string(),
            ..DocxExtraction::default()
        };
        assert_eq!(docx(&extraction), "第一段\n\n第二段");
    }
}
