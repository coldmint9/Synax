




use std::collections::{HashMap, HashSet};

use office_oxide::xlsx::worksheet::{Worksheet, WorksheetPicture};
use office_oxide::xlsx::{Cell, CellValue, SheetState, XlsxDocument};

use super::assets::PendingImage;
use super::{ExtractionStats, ImageSource, Result};


#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ValueKind {
    Empty,
    Number,
    Text,
    Boolean,
    Error,
    Date,
}


#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CellData {
    
    pub a1: String,
    pub kind: ValueKind,
    
    
    pub display: String,
    
    pub formula: Option<String>,
}

impl CellData {
    
    fn is_blank(&self) -> bool {
        self.kind == ValueKind::Empty && self.formula.is_none()
    }
}


#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RowData {
    
    pub index: u32,
    pub cells: Vec<CellData>,
}


#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SheetData {
    pub name: String,
    
    pub hidden: bool,
    pub dimension: Option<String>,
    
    pub merged: Vec<String>,
    pub rows: Vec<RowData>,
    
    pub damage: Option<String>,
}


#[derive(Debug, Clone, Default)]
pub struct XlsxExtraction {
    pub sheets: Vec<SheetData>,
    pub warnings: Vec<String>,
    pub stats: ExtractionStats,
    
    pub images: Vec<PendingImage>,
}


pub fn extract(document: &XlsxDocument) -> Result<XlsxExtraction> {
    let mut out = XlsxExtraction::default();
    
    let fallback = DisplayFallback::new(document);
    let date_indices = &fallback.date_indices;
    let mut buffer = String::new();

    for sheet in &document.worksheets {
        let hidden = !matches!(sheet.state, SheetState::Visible);
        let mut rows = Vec::new();

        for row in &sheet.rows {
            let mut cells = Vec::new();
            for cell in &row.cells {
                let kind = kind_of_cell(cell, date_indices);
                let formula = cell.formula().map(str::to_owned);
                buffer.clear();
                write_display(document, cell, &fallback, &mut buffer);
                let data = CellData {
                    a1: cell.reference.to_string(),
                    kind,
                    display: std::mem::take(&mut buffer),
                    formula,
                };
                if data.is_blank() {
                    continue;
                }
                out.stats.cells += 1;
                cells.push(data);
            }
            if !cells.is_empty() {
                rows.push(RowData {
                    index: row.index,
                    cells,
                });
            }
        }

        
        let dropped = sheet.formulas_dropped;
        if dropped > 0 {
            out.warnings.push(format!(
                "工作表「{}」有 {dropped} 个公式超出限制被丢弃，单元格值仍保留。",
                sheet.name
            ));
        }
        if let Some(damage) = &sheet.damage {
            out.warnings.push(format!(
                "工作表「{}」的 XML 不完整：{damage}；仅保留损坏前已读取的内容。",
                sheet.name
            ));
            out.stats.truncated = true;
        }

        out.sheets.push(SheetData {
            name: sheet.name.clone(),
            hidden,
            dimension: sheet.dimension.clone(),
            merged: sheet.merged_cells.clone(),
            rows,
            damage: sheet.damage.clone(),
        });
        out.stats.sheets += 1;
    }

    append_workbook_warnings(document, &mut out);
    out.images = collect_images(document);
    Ok(out)
}






pub fn collect_images(document: &XlsxDocument) -> Vec<PendingImage> {
    let mut images = Vec::new();
    for sheet in &document.worksheets {
        
        for picture in sheet.images.iter() {
            images.push(pending_image(sheet, picture, ImageSource::Drawing));
        }
        
        for picture in &sheet.cell_images {
            images.push(pending_image(sheet, picture, ImageSource::CellImage));
        }
    }
    images
}

fn pending_image(
    sheet: &Worksheet,
    picture: &WorksheetPicture,
    source: ImageSource,
) -> PendingImage {
    PendingImage::new(
        source,
        Some(sheet.name.clone()),
        &picture.format,
        picture.alt_text.clone(),
        picture.data.clone(),
    )
}

fn append_workbook_warnings(document: &XlsxDocument, out: &mut XlsxExtraction) {
    for (name, error) in &document.unreadable_sheets {
        out.warnings
            .push(format!("工作表「{name}」无法解析，已跳过：{error}"));
    }
    if document.unreadable_sheets_omitted > 0 {
        out.warnings.push(format!(
            "另有 {} 个无法解析的工作表未列出。",
            document.unreadable_sheets_omitted
        ));
    }
    for (part, error) in &document.unreadable_parts {
        out.warnings
            .push(format!("文档部件 {part} 无法读取：{error}"));
    }
    if !out.warnings.is_empty() {
        out.stats.truncated = true;
    }
}


#[derive(Debug, Clone, Default)]
pub struct StreamRender {
    pub text: String,
    pub warnings: Vec<String>,
    pub stats: ExtractionStats,
    
    pub images: Vec<PendingImage>,
}






pub fn render_text(document: &XlsxDocument) -> Result<StreamRender> {
    let fallback = DisplayFallback::new(document);
    let date_indices = &fallback.date_indices;
    let mut cell_buffer = String::new();
    let mut row_buffer = String::new();
    let mut block = String::new();
    let mut text = String::new();
    let mut warnings: Vec<String> = Vec::new();
    let mut stats = ExtractionStats::default();
    let mut wrote_block = false;

    for sheet in &document.worksheets {
        block.clear();
        let mut wrote_row = false;
        for row in &sheet.rows {
            row_buffer.clear();
            for cell in &row.cells {
                let kind = kind_of_cell(cell, date_indices);
                let formula = cell.formula();
                if kind == ValueKind::Empty && formula.is_none() {
                    continue;
                }
                stats.cells += 1;
                if !row_buffer.is_empty() {
                    row_buffer.push('\t');
                }
                row_buffer.push_str(&cell.reference.to_string());
                row_buffer.push_str(": ");
                cell_buffer.clear();
                write_display(document, cell, &fallback, &mut cell_buffer);
                row_buffer.push_str(&cell_buffer);
                if let Some(formula) = formula {
                    row_buffer.push_str(" [公式: ");
                    row_buffer.push_str(formula);
                    row_buffer.push(']');
                }
            }
            if row_buffer.is_empty() {
                continue;
            }
            if !wrote_row {
                if !matches!(sheet.state, SheetState::Visible) {
                    block.push_str(&format!("工作表：{}（隐藏）", sheet.name));
                } else {
                    block.push_str(&format!("工作表：{}", sheet.name));
                }
                block.push('\n');
                wrote_row = true;
            } else {
                block.push('\n');
            }
            block.push_str(&row_buffer);
        }

        if wrote_row {
            if wrote_block {
                text.push_str("\n\n");
            }
            text.push_str(&block);
            wrote_block = true;
        }

        let dropped = sheet.formulas_dropped;
        if dropped > 0 {
            warnings.push(format!(
                "工作表「{}」有 {dropped} 个公式超出限制被丢弃，单元格值仍保留。",
                sheet.name
            ));
        }
        if let Some(damage) = &sheet.damage {
            warnings.push(format!(
                "工作表「{}」的 XML 不完整：{damage}；仅保留损坏前已读取的内容。",
                sheet.name
            ));
            stats.truncated = true;
        }
        stats.sheets += 1;
    }

    let mut tail = XlsxExtraction {
        sheets: Vec::new(),
        warnings,
        stats,
        images: Vec::new(),
    };
    append_workbook_warnings(document, &mut tail);
    Ok(StreamRender {
        text,
        warnings: tail.warnings,
        stats: tail.stats,
        images: collect_images(document),
    })
}



fn kind_of_cell(cell: &Cell, date_indices: &HashSet<u32>) -> ValueKind {
    if matches!(cell.value, CellValue::Date(_)) {
        return ValueKind::Date;
    }
    if cell
        .style_index
        .is_some_and(|index| date_indices.contains(&index))
    {
        return ValueKind::Date;
    }
    kind_of(&cell.value)
}

fn kind_of(value: &CellValue) -> ValueKind {
    match value {
        CellValue::Empty => ValueKind::Empty,
        CellValue::Number(_) => ValueKind::Number,
        CellValue::String(_) | CellValue::SharedString(_) => ValueKind::Text,
        CellValue::Boolean(_) => ValueKind::Boolean,
        CellValue::Error(_) => ValueKind::Error,
        CellValue::Date(_) => ValueKind::Date,
    }
}





























struct DisplayFallback {
    
    date_indices: HashSet<u32>,
    
    plans: HashMap<u32, FormatPlan>,
    date1904: bool,
}


#[derive(Debug, Clone)]
struct FormatPlan {
    
    code: String,
}

impl DisplayFallback {
    fn new(document: &XlsxDocument) -> Self {
        let date_indices = document.date_style_indices();
        let mut plans = HashMap::new();
        if let Some(styles) = document.styles.as_ref() {
            
            for style_index in date_indices.iter().copied() {
                let Some(code) = styles.number_format_for(style_index) else {
                    continue;
                };
                if let Some(plan) = plan_for(code) {
                    plans.insert(style_index, plan);
                }
            }
        }
        Self {
            date_indices,
            plans,
            date1904: document.workbook.date1904,
        }
    }
}


fn write_display(
    document: &XlsxDocument,
    cell: &Cell,
    fallback: &DisplayFallback,
    buf: &mut String,
) {
    document.write_cell_value_fast(cell, buf, &fallback.date_indices);
    if let Some(replacement) = fallback_display(cell, fallback, buf) {
        buf.clear();
        buf.push_str(&replacement);
    }
}



fn fallback_display(cell: &Cell, fallback: &DisplayFallback, engine: &str) -> Option<String> {
    let CellValue::Number(serial) = &cell.value else {
        return None;
    };
    let plan = fallback.plans.get(&cell.style_index?)?;
    let rendered = render_pattern(&plan.code, *serial, fallback.date1904)?;
    (rendered != engine).then_some(rendered)
}


fn plan_for(code: &str) -> Option<FormatPlan> {
    let parts = tokenize(code)?;
    let has_date = parts
        .iter()
        .any(|part| matches!(part, Part::Year(_) | Part::Day(_)));
    let has_time = parts
        .iter()
        .any(|part| matches!(part, Part::Hour(_) | Part::Second(_)));
    
    if has_date && has_time {
        return None;
    }
    
    if has_date && !code.contains('"') {
        return None;
    }
    
    if !has_date && !has_time {
        return None;
    }
    Some(FormatPlan {
        code: code.to_string(),
    })
}


#[derive(Debug, Clone, PartialEq, Eq)]
enum Part {
    Literal(String),
    Year(usize),
    
    MonthOrMinute(usize),
    Day(usize),
    Hour(usize),
    Second(usize),
}



fn tokenize(code: &str) -> Option<Vec<Part>> {
    let chars: Vec<char> = code.chars().collect();
    let mut parts: Vec<Part> = Vec::new();
    let mut literal = String::new();
    let mut index = 0;
    while index < chars.len() {
        let c = chars[index];
        match c {
            
            '"' => {
                index += 1;
                let mut closed = false;
                while index < chars.len() {
                    if chars[index] == '"' {
                        closed = true;
                        index += 1;
                        break;
                    }
                    literal.push(chars[index]);
                    index += 1;
                }
                if !closed {
                    return None;
                }
            }
            
            '\\' => {
                index += 1;
                literal.push(*chars.get(index)?);
                index += 1;
            }
            
            '_' | '*' => index += 2,
            
            '[' => {
                let mut inner = String::new();
                let mut closed = false;
                index += 1;
                while index < chars.len() {
                    if chars[index] == ']' {
                        closed = true;
                        index += 1;
                        break;
                    }
                    inner.push(chars[index]);
                    index += 1;
                }
                if !closed {
                    return None;
                }
                if inner.contains(['h', 'H', 's', 'S']) {
                    return None;
                }
            }
            'y' | 'Y' | 'm' | 'M' | 'd' | 'D' | 'h' | 'H' | 's' | 'S' => {
                let mut length = 1;
                while index + length < chars.len()
                    && chars[index + length].eq_ignore_ascii_case(&c)
                {
                    length += 1;
                }
                index += length;
                flush(&mut literal, &mut parts);
                parts.push(match c.to_ascii_lowercase() {
                    'y' => Part::Year(length),
                    'm' => Part::MonthOrMinute(length),
                    'd' => Part::Day(length),
                    'h' => Part::Hour(length),
                    _ => Part::Second(length),
                });
            }
            
            c if c.is_ascii_alphanumeric() => return None,
            
            c => {
                literal.push(c);
                index += 1;
            }
        }
    }
    flush(&mut literal, &mut parts);
    Some(parts)
}

fn flush(literal: &mut String, parts: &mut Vec<Part>) {
    if !literal.is_empty() {
        parts.push(Part::Literal(std::mem::take(literal)));
    }
}


fn render_pattern(code: &str, serial: f64, date1904: bool) -> Option<String> {
    let parts = tokenize(code)?;
    
    let time_code = parts
        .iter()
        .any(|part| matches!(part, Part::Hour(_) | Part::Second(_)));
    let fields = serial_fields(serial, date1904, !time_code)?;
    let mut out = String::new();
    for part in &parts {
        match part {
            Part::Literal(text) => out.push_str(text),
            Part::Year(length) => {
                if *length <= 2 {
                    out.push_str(&format!("{:02}", fields.year.rem_euclid(100)));
                } else {
                    out.push_str(&format!("{:04}", fields.year));
                }
            }
            Part::MonthOrMinute(length) => {
                let value = if time_code {
                    fields.minute
                } else {
                    fields.month
                };
                push_number(&mut out, value, *length)?;
            }
            Part::Day(length) => push_number(&mut out, fields.day, *length)?,
            Part::Hour(length) => push_number(&mut out, fields.hour, *length)?,
            Part::Second(length) => push_number(&mut out, fields.second, *length)?,
        }
    }
    Some(out)
}


fn push_number(out: &mut String, value: u32, length: usize) -> Option<()> {
    match length {
        1 => out.push_str(&value.to_string()),
        2 => out.push_str(&format!("{value:02}")),
        _ => return None,
    }
    Some(())
}


struct SerialFields {
    year: i64,
    month: u32,
    day: u32,
    hour: u32,
    minute: u32,
    second: u32,
}






fn serial_fields(serial: f64, date1904: bool, need_date: bool) -> Option<SerialFields> {
    
    if !serial.is_finite() || !(0.0..=2_958_465.0).contains(&serial) {
        return None;
    }
    let mut days = serial.trunc() as i64;
    let fraction = serial - serial.trunc();
    let mut total_seconds = (fraction * 86400.0).round() as i64;
    
    if total_seconds >= 86_400 {
        total_seconds -= 86_400;
        days += 1;
    }
    let hour = (total_seconds / 3600) as u32;
    let minute = ((total_seconds % 3600) / 60) as u32;
    let second = (total_seconds % 60) as u32;

    let (year, month, day) = if need_date {
        let (base_year, offset) = if date1904 {
            
            (1904, days)
        } else {
            if days < 1 || days == 60 {
                return None;
            }
            
            (1900, if days > 60 { days - 2 } else { days - 1 })
        };
        civil_from_days(days_from_civil(base_year, 1, 1) + offset)
    } else {
        (0, 0, 0)
    };
    Some(SerialFields {
        year,
        month,
        day,
        hour,
        minute,
        second,
    })
}


fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = if year >= 0 { year } else { year - 399 } / 400;
    let year_of_era = year - era * 400;
    let month_index = (month + 9) % 12;
    let day_of_year = (153 * month_index + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}


fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let days = days + 719_468;
    let era = if days >= 0 { days } else { days - 146_096 } / 146_097;
    let day_of_era = days - era * 146_097;
    let year_of_era =
        (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let year = year_of_era + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_index = (5 * day_of_year + 2) / 153;
    let day = (day_of_year - (153 * month_index + 2) / 5 + 1) as u32;
    let month = if month_index < 10 {
        month_index + 3
    } else {
        month_index - 9
    } as u32;
    (if month <= 2 { year + 1 } else { year }, month, day)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::office;
    use crate::office::testkit::{
        REL_NS, REL_TYPES, RELS_NS, NS, content_types as kit_content_types, one_pixel_png,
        root_rels as kit_root_rels, write_zip, xlsx_with_image,
    };

    fn content_types(overrides: &str) -> String {
        let overrides = format!(
            r#"<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>{overrides}"#
        );
        kit_content_types(&overrides)
    }

    fn root_rels() -> String {
        kit_root_rels("xl/workbook.xml")
    }

    fn styles() -> String {
        format!(
            r#"<?xml version="1.0"?><styleSheet {NS}><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/></numFmts><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>"#
        )
    }

    
    fn grid_fixture(path: &std::path::Path) {
        let workbook = format!(
            r#"<?xml version="1.0"?><workbook {NS} {REL_NS}><sheets><sheet name="数据" sheetId="1" r:id="rId1"/><sheet name="隐藏页" sheetId="2" state="hidden" r:id="rId2"/></sheets></workbook>"#
        );
        let workbook_rels = format!(
            r#"<?xml version="1.0"?><Relationships {RELS_NS}><Relationship Id="rId1" Type="{REL_TYPES}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="{REL_TYPES}/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="{REL_TYPES}/styles" Target="styles.xml"/></Relationships>"#
        );
        let shared = format!(
            r#"<?xml version="1.0"?><sst {NS}><si><t>收入</t></si></sst>"#
        );
        let sheet1 = format!(
            r#"<?xml version="1.0"?><worksheet {NS}><dimension ref="A1:F3"/><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>123.5</v></c><c r="C1" t="b"><v>1</v></c><c r="D1" t="e"><v>#DIV/0!</v></c><c r="E1" s="1"><v>45001</v></c><c r="F1"><f>B1*2</f><v>247</v></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>备注</t></is></c></row></sheetData><mergeCells count="1"><mergeCell ref="A2:C2"/></mergeCells></worksheet>"#
        );
        let sheet2 = format!(
            r#"<?xml version="1.0"?><worksheet {NS}><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>隐藏内容</t></is></c></row></sheetData></worksheet>"#
        );
        write_zip(
            path,
            &[
                ("[Content_Types].xml", content_types(r#"<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>"#)),
                ("_rels/.rels", root_rels()),
                ("xl/workbook.xml", workbook),
                ("xl/_rels/workbook.xml.rels", workbook_rels),
                ("xl/styles.xml", styles()),
                ("xl/sharedStrings.xml", shared),
                ("xl/worksheets/sheet1.xml", sheet1),
                ("xl/worksheets/sheet2.xml", sheet2),
            ],
        );
    }

    fn extract_fixture(name: &str) -> (tempfile::TempDir, XlsxExtraction) {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join(name);
        grid_fixture(&path);
        let document = office::open(&path).expect("open fixture");
        let xlsx = document.as_xlsx().expect("xlsx document");
        let extraction = extract(xlsx).expect("extract");
        (dir, extraction)
    }

    #[test]
    fn maps_cell_types_display_text_and_formulas() {
        let (_dir, extraction) = extract_fixture("grid.xlsx");
        let sheet = &extraction.sheets[0];
        assert_eq!(sheet.name, "数据");
        assert!(!sheet.hidden);
        assert_eq!(sheet.merged, vec!["A2:C2".to_string()]);

        let row = &sheet.rows[0];
        let by_address = |a1: &str| row.cells.iter().find(|c| c.a1 == a1).expect(a1).clone();

        assert_eq!(by_address("A1").kind, ValueKind::Text);
        assert_eq!(by_address("A1").display, "收入");
        assert_eq!(by_address("B1").kind, ValueKind::Number);
        assert_eq!(by_address("B1").display, "123.5");
        assert_eq!(by_address("C1").kind, ValueKind::Boolean);
        assert_eq!(by_address("D1").kind, ValueKind::Error);
        assert_eq!(by_address("D1").display, "#DIV/0!");
        
        assert_eq!(by_address("E1").kind, ValueKind::Date);
        assert_eq!(by_address("E1").display, "2023-03-16");
        
        assert_eq!(by_address("F1").formula.as_deref(), Some("B1*2"));
        assert_eq!(by_address("F1").display, "247");
    }

    #[test]
    fn keeps_hidden_sheets_and_counts_stats() {
        let (_dir, extraction) = extract_fixture("grid.xlsx");
        assert_eq!(extraction.sheets.len(), 2);
        let hidden = extraction.sheets.iter().find(|s| s.name == "隐藏页").expect("hidden sheet");
        assert!(hidden.hidden, "state=hidden 必须被标记");
        assert_eq!(hidden.rows[0].cells[0].display, "隐藏内容");
        assert_eq!(extraction.stats.sheets, 2);
        assert_eq!(extraction.stats.cells, 8);
        assert!(!extraction.stats.truncated);
        assert!(extraction.warnings.is_empty(), "{:?}", extraction.warnings);
    }

    #[test]
    fn document_limits_are_applied_per_document() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("grid.xlsx");
        grid_fixture(&path);

        
        office::open(&path).expect("default limits must accept the fixture");

        
        let mut options = office::limits::parse_options();
        options.limits.part_bytes = 64;
        let error = match office::open_with(&path, &options) {
            Ok(_) => panic!("part_bytes=64 must reject the fixture"),
            Err(error) => error,
        };
        assert!(
            matches!(error, office::OfficeError::Parse(_)),
            "expected parse error, got {error:?}"
        );
    }

    #[test]
    fn damaged_sheet_degrades_to_warning() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("damaged.xlsx");
        let workbook = format!(
            r#"<?xml version="1.0"?><workbook {NS} {REL_NS}><sheets><sheet name="好页" sheetId="1" r:id="rId1"/><sheet name="坏页" sheetId="2" r:id="rId2"/></sheets></workbook>"#
        );
        let workbook_rels = format!(
            r#"<?xml version="1.0"?><Relationships {RELS_NS}><Relationship Id="rId1" Type="{REL_TYPES}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="{REL_TYPES}/worksheet" Target="worksheets/sheet2.xml"/></Relationships>"#
        );
        let good = format!(
            r#"<?xml version="1.0"?><worksheet {NS}><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>好内容</t></is></c></row></sheetData></worksheet>"#
        );
        
        let broken = format!(
            r#"<?xml version="1.0"?><worksheet {NS}><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>坏内容</t></is></c></row><row r="2"><c r="A2""#
        );
        write_zip(
            &path,
            &[
                ("[Content_Types].xml", content_types(r#"<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>"#)),
                ("_rels/.rels", root_rels()),
                ("xl/workbook.xml", workbook),
                ("xl/_rels/workbook.xml.rels", workbook_rels),
                ("xl/styles.xml", styles()),
                ("xl/worksheets/sheet1.xml", good),
                ("xl/worksheets/sheet2.xml", broken),
            ],
        );

        let document = office::open(&path).expect("damaged workbook must still open");
        let extraction = extract(document.as_xlsx().expect("xlsx")).expect("extract");
        let good_sheet = extraction.sheets.iter().find(|s| s.name == "好页").expect("good sheet");
        assert_eq!(good_sheet.rows[0].cells[0].display, "好内容");
        assert!(
            !extraction.warnings.is_empty(),
            "损坏必须有 warning，而不是静默"
        );
        assert!(extraction.stats.truncated);
    }

    #[test]
    fn stream_matches_structured_render() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("grid.xlsx");
        grid_fixture(&path);
        let document = office::open(&path).expect("open fixture");
        let xlsx_document = document.as_xlsx().expect("xlsx");

        let structured = extract(xlsx_document).expect("structured");
        let expected = crate::office::render::xlsx(&structured);
        let streamed = render_text(xlsx_document).expect("streamed");

        assert_eq!(streamed.text, expected, "流式渲染必须与结构化渲染一致");
        assert_eq!(streamed.warnings, structured.warnings);
        assert_eq!(streamed.stats.cells, structured.stats.cells);
        assert_eq!(streamed.stats.sheets, structured.stats.sheets);
        
        assert_eq!(streamed.images.len(), structured.images.len());
    }

    
    #[test]
    fn collects_drawing_images_without_fabricating_anchor() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("images.xlsx");
        xlsx_with_image(&path);
        let document = office::open(&path).expect("open fixture");
        let xlsx_document = document.as_xlsx().expect("xlsx");

        let extraction = extract(xlsx_document).expect("extract");
        assert_eq!(extraction.images.len(), 1, "工作表图片必须被收集");
        let pending = &extraction.images[0];
        let image = &pending.image;
        assert_eq!(image.source, ImageSource::Drawing);
        assert_eq!(image.sheet.as_deref(), Some("图片页"));
        assert_eq!(
            image.anchor, None,
            "引擎只给 EMU 坐标，不得伪造 A1 地址"
        );
        assert_eq!(image.format, "png");
        assert_eq!(image.media_type, "image/png");
        assert_eq!(image.alt.as_deref(), Some("测试图片"));
        
        assert!(image.path.as_os_str().is_empty());
        assert_eq!(image.bytes, 0);
        assert_eq!(&*pending.data, one_pixel_png().as_slice());

        
        let streamed = render_text(xlsx_document).expect("streamed");
        assert_eq!(streamed.images.len(), 1);
        assert_eq!(streamed.images[0].image.sheet.as_deref(), Some("图片页"));
    }

    
    
    
    fn numfmt_styles() -> String {
        format!(
            r#"<?xml version="1.0"?><styleSheet {NS}><numFmts count="3"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/><numFmt numFmtId="165" formatCode="yyyy&quot;年&quot;m&quot;月&quot;d&quot;日&quot;"/><numFmt numFmtId="166" formatCode="h:mm:ss"/></numFmts><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="10" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>"#
        )
    }

    fn numfmt_fixture(path: &std::path::Path) {
        let workbook = format!(
            r#"<?xml version="1.0"?><workbook {NS} {REL_NS}><sheets><sheet name="日期" sheetId="1" r:id="rId1"/></sheets></workbook>"#
        );
        let workbook_rels = format!(
            r#"<?xml version="1.0"?><Relationships {RELS_NS}><Relationship Id="rId1" Type="{REL_TYPES}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="{REL_TYPES}/styles" Target="styles.xml"/></Relationships>"#
        );
        let sheet = format!(
            r#"<?xml version="1.0"?><worksheet {NS}><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>日期序列号与格式</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>日期</t></is></c><c r="B2" s="1"><v>45001</v></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>中文日期</t></is></c><c r="B3" s="2"><v>45031</v></c></row><row r="4"><c r="A4" t="inlineStr"><is><t>时间</t></is></c><c r="B4" s="3"><v>0.75</v></c></row><row r="5"><c r="A5" t="inlineStr"><is><t>百分比</t></is></c><c r="B5" s="4"><v>0.125</v></c></row><row r="6"><c r="A6" t="inlineStr"><is><t>无格式数字</t></is></c><c r="B6"><v>45001</v></c></row><row r="7"><c r="A7" t="inlineStr"><is><t>公式加日期</t></is></c><c r="B7" s="1"><f>B2+1</f><v>45002</v></c></row></sheetData></worksheet>"#
        );
        write_zip(
            path,
            &[
                ("[Content_Types].xml", content_types(r#"<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>"#)),
                ("_rels/.rels", root_rels()),
                ("xl/workbook.xml", workbook),
                ("xl/_rels/workbook.xml.rels", workbook_rels),
                ("xl/styles.xml", numfmt_styles()),
                ("xl/worksheets/sheet1.xml", sheet),
            ],
        );
    }

    fn numfmt_extract() -> (tempfile::TempDir, XlsxExtraction) {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("numfmt.xlsx");
        numfmt_fixture(&path);
        let document = office::open(&path).expect("open fixture");
        let extraction = extract(document.as_xlsx().expect("xlsx")).expect("extract");
        (dir, extraction)
    }

    fn display_of(extraction: &XlsxExtraction, a1: &str) -> CellData {
        extraction.sheets[0]
            .rows
            .iter()
            .flat_map(|row| row.cells.iter())
            .find(|cell| cell.a1 == a1)
            .unwrap_or_else(|| panic!("missing cell {a1}"))
            .clone()
    }

    
    
    #[test]
    fn renders_time_only_format_as_clock_time() {
        let (_dir, extraction) = numfmt_extract();
        let cell = display_of(&extraction, "B4");
        assert_eq!(cell.kind, ValueKind::Date, "时间格式仍属于日期/时间样式");
        assert_eq!(cell.display, "18:00:00");
    }

    
    
    #[test]
    fn renders_custom_chinese_date_code() {
        let (_dir, extraction) = numfmt_extract();
        let cell = display_of(&extraction, "B3");
        assert_eq!(cell.kind, ValueKind::Date);
        assert_eq!(cell.display, "2023年4月15日");
    }

    
    
    #[test]
    fn leaves_iso_dates_and_unformatted_numbers_alone() {
        let (_dir, extraction) = numfmt_extract();
        assert_eq!(display_of(&extraction, "B2").display, "2023-03-16");
        assert_eq!(display_of(&extraction, "B5").display, "12.50%");
        let plain = display_of(&extraction, "B6");
        assert_eq!(plain.kind, ValueKind::Number, "无格式单元格不能判成日期");
        assert_eq!(plain.display, "45001");
        assert_eq!(
            display_of(&extraction, "B7").formula.as_deref(),
            Some("B2+1")
        );
        assert_eq!(display_of(&extraction, "B7").display, "2023-03-17");
    }

    
    #[test]
    fn stream_applies_the_same_format_fallback() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("numfmt-stream.xlsx");
        numfmt_fixture(&path);
        let document = office::open(&path).expect("open fixture");
        let xlsx_document = document.as_xlsx().expect("xlsx");

        let structured = extract(xlsx_document).expect("structured");
        let streamed = render_text(xlsx_document).expect("streamed");
        assert_eq!(streamed.text, crate::office::render::xlsx(&structured));
        assert!(streamed.text.contains("B4: 18:00:00"), "{}", streamed.text);
        assert!(!streamed.text.contains("B4: 0.75"), "{}", streamed.text);
        assert!(streamed.text.contains("B6: 45001"), "{}", streamed.text);
        assert!(
            streamed.text.contains("B3: 2023年4月15日"),
            "{}",
            streamed.text
        );
    }
}
