




use std::io::Write;

pub const NS: &str = r#"xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main""#;
pub const WORD_NS: &str =
    r#"xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main""#;
pub const PPT_NS: &str = r#"xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main""#;
pub const REL_NS: &str =
    r#"xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships""#;
pub const RELS_NS: &str = r#"xmlns="http://schemas.openxmlformats.org/package/2006/relationships""#;
pub const REL_TYPES: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

pub fn write_zip(path: &std::path::Path, parts: &[(&str, String)]) {
    let parts: Vec<(&str, Vec<u8>)> = parts
        .iter()
        .map(|(name, body)| (*name, body.clone().into_bytes()))
        .collect();
    write_zip_bytes(path, &parts);
}


pub fn write_zip_bytes(path: &std::path::Path, parts: &[(&str, Vec<u8>)]) {
    let file = std::fs::File::create(path).expect("create fixture");
    let mut writer = zip::ZipWriter::new(file);
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    for (name, body) in parts {
        writer.start_file(*name, options).expect("start part");
        writer.write_all(body).expect("write part");
    }
    writer.finish().expect("finish fixture");
}


pub fn one_pixel_png() -> Vec<u8> {
    use base64::Engine as _;
    base64::engine::general_purpose::STANDARD
        .decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==")
        .expect("内置 PNG 夹具必须是合法 base64")
}





pub fn xlsx_with_image(path: &std::path::Path) {
    let content_types = format!(
        r#"<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/></Types>"#
    );
    let workbook = format!(
        r#"<?xml version="1.0"?><workbook {NS} {REL_NS}><sheets><sheet name="图片页" sheetId="1" r:id="rId1"/></sheets></workbook>"#
    );
    let workbook_rels = format!(
        r#"<?xml version="1.0"?><Relationships {RELS_NS}><Relationship Id="rId1" Type="{REL_TYPES}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>"#
    );
    let sheet = format!(
        r#"<?xml version="1.0"?><worksheet {NS} {REL_NS}><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>图</t></is></c></row></sheetData><drawing r:id="rId1"/></worksheet>"#
    );
    let sheet_rels = format!(
        r#"<?xml version="1.0"?><Relationships {RELS_NS}><Relationship Id="rId1" Type="{REL_TYPES}/drawing" Target="../drawings/drawing1.xml"/></Relationships>"#
    );
    let drawing = r#"<?xml version="1.0"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><xdr:oneCellAnchor><xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:ext cx="952500" cy="952500"/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="2" name="图片 1" descr="测试图片"/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId1"/></xdr:blipFill></xdr:pic><xdr:clientData/></xdr:oneCellAnchor></xdr:wsDr>"#;
    let drawing_rels = format!(
        r#"<?xml version="1.0"?><Relationships {RELS_NS}><Relationship Id="rId1" Type="{REL_TYPES}/image" Target="../media/image1.png"/></Relationships>"#
    );

    write_zip_bytes(
        path,
        &[
            ("[Content_Types].xml", content_types.into_bytes()),
            ("_rels/.rels", root_rels("xl/workbook.xml").into_bytes()),
            ("xl/workbook.xml", workbook.into_bytes()),
            ("xl/_rels/workbook.xml.rels", workbook_rels.into_bytes()),
            ("xl/worksheets/sheet1.xml", sheet.into_bytes()),
            ("xl/worksheets/_rels/sheet1.xml.rels", sheet_rels.into_bytes()),
            ("xl/drawings/drawing1.xml", drawing.as_bytes().to_vec()),
            (
                "xl/drawings/_rels/drawing1.xml.rels",
                drawing_rels.into_bytes(),
            ),
            ("xl/media/image1.png", one_pixel_png()),
        ],
    );
}

pub fn content_types(overrides: &str) -> String {
    format!(
        r#"<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>{overrides}</Types>"#
    )
}

pub fn root_rels(target: &str) -> String {
    format!(
        r#"<?xml version="1.0"?><Relationships {RELS_NS}><Relationship Id="rId1" Type="{REL_TYPES}/officeDocument" Target="{target}"/></Relationships>"#
    )
}
