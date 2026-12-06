import { zipSync, strToU8 } from "fflate";
export const officeTypes = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};








const REL_TYPES =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const REL_NS = `xmlns:r="${REL_TYPES}"`;
const RELS_NS =
  'xmlns="http://schemas.openxmlformats.org/package/2006/relationships"';
const WORD_NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const SHEET_NS =
  'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const DRAWING_NS =
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
const PPT_NS = `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" ${DRAWING_NS}`;
const XDR_NS = `xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" ${DRAWING_NS} ${REL_NS}`;
const XML = '<?xml version="1.0"?>';

const contentTypes = (overrides = ""): string =>
  `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>${overrides}</Types>`;
const rootRels = (target: string): string =>
  `${XML}<Relationships ${RELS_NS}><Relationship Id="rId1" Type="${REL_TYPES}/officeDocument" Target="${target}"/></Relationships>`;
const imageRels = (target: string): string =>
  `${XML}<Relationships ${RELS_NS}><Relationship Id="rId1" Type="${REL_TYPES}/image" Target="${target}"/></Relationships>`;


function zip(
  mainPart: string,
  overrides: string,
  files: Record<string, string | Uint8Array>,
): Buffer {
  const parts: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(contentTypes(overrides)),
    "_rels/.rels": strToU8(rootRels(mainPart)),
  };
  for (const [key, value] of Object.entries(files))
    parts[key] = typeof value === "string" ? strToU8(value) : value;
  return Buffer.from(zipSync(parts));
}

const DOCX_OVERRIDES =
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>';
const XLSX_OVERRIDES =
  '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>';
const PPTX_OVERRIDES =
  '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/><Override PartName="/ppt/slides/slide2.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>';

const docxBody = (extra = ""): string =>
  `${XML}<w:document ${WORD_NS}><w:body><w:p><w:r><w:t>文档段落 &amp; 内容</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>表格单元</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>42</w:t></w:r></w:p></w:tc></w:tr></w:tbl>${extra}</w:body></w:document>`;

const xlsxSheet = (extra = ""): string =>
  `${XML}<worksheet ${SHEET_NS} ${REL_NS}><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1"><v>123.5</v></c><c r="D1" t="inlineStr"><is><t>中文</t></is></c><c r="E1" t="b"><v>1</v></c><c r="F1"><f>C1*2</f><v>247</v></c></row></sheetData>${extra}</worksheet>`;

const pptxSlide = (text: string, extra = ""): string =>
  `${XML}<p:sld ${PPT_NS} ${REL_NS}><p:cSld><p:spTree><p:sp><p:txBody><a:bodyPr/><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>${extra}</p:spTree></p:cSld></p:sld>`;

const pptxPicture = (id = "rId1"): string =>
  `<p:pic><p:nvPicPr><p:cNvPr id="3" name="图片 1" descr="幻灯片图片"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${id}"/></p:blipFill><p:spPr/></p:pic>`;


const chartGraphic = (): string => `<a:graphic ${DRAWING_NS}><a:chart/></a:graphic>`;

export function documentFixtures() {
  return {
    docx: zip("word/document.xml", DOCX_OVERRIDES, {
      "word/document.xml": docxBody(),
    }),
    xlsx: zip("xl/workbook.xml", XLSX_OVERRIDES, {
      "xl/workbook.xml": `${XML}<workbook ${SHEET_NS} ${REL_NS}><sheets><sheet name="销售" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `${XML}<Relationships ${RELS_NS}><Relationship Id="rId1" Type="${REL_TYPES}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
      "xl/sharedStrings.xml": `${XML}<sst ${SHEET_NS}><si><t>收入</t></si></sst>`,
      "xl/worksheets/sheet1.xml": xlsxSheet(),
    }),
    pptx: zip("ppt/presentation.xml", PPTX_OVERRIDES, {
      "ppt/presentation.xml": `${XML}<p:presentation ${PPT_NS} ${REL_NS}><p:sldIdLst><p:sldId id="1" r:id="rId2"/><p:sldId id="2" r:id="rId1"/></p:sldIdLst></p:presentation>`,
      "ppt/_rels/presentation.xml.rels": `${XML}<Relationships ${RELS_NS}><Relationship Id="rId1" Type="${REL_TYPES}/slide" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="${REL_TYPES}/slide" Target="slides/slide2.xml"/></Relationships>`,
      "ppt/slides/slide1.xml": pptxSlide("第二张"),
      "ppt/slides/slide2.xml": pptxSlide("第一张"),
    }),
    pdf: makePdf(),
  };
}

export function makePdf(
  content = "PDF text layer",
  drawing = "",
  pageCount = 1,
) {
  const stream = `BT /F1 12 Tf 72 720 Td (${content}) Tj ET\n${drawing}`;
  const fontId = 3 + pageCount;
  const streamId = fontId + 1;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${Array.from({ length: pageCount }, (_, i) => `${3 + i} 0 R`).join(" ")}] /Count ${pageCount} >>`,
    ...Array.from(
      { length: pageCount },
      () =>
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${streamId} 0 R >>`,
    ),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  let value = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(value));
    value += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(value);
  value += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets
    .slice(1)
    .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
    .join(
      "",
    )}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(value);
}

export const flowchartDrawing =
  "0 0 1 RG 2 w 72 600 100 40 re S 72 500 100 40 re S 122 600 m 122 540 l S 117 545 m 122 540 l 127 545 l S";

export const bitmapDrawing =
  "q 120 0 0 120 72 500 cm BI /W 2 /H 2 /CS /RGB /BPC 8 /F /AHx ID FF000000FF000000FFFFFFFF> EI Q";






export function officeVisualFixture(
  kind: "docx" | "xlsx" | "pptx",
  image: Uint8Array,
  drawingOnly = false,
): Buffer {
  if (kind === "docx") {
    const drawing = drawingOnly
      ? `${XML}<w:document ${WORD_NS}><w:body><w:p><w:r><w:drawing>${chartGraphic()}</w:drawing></w:r></w:p></w:body></w:document>`
      : docxBody();
    return zip("word/document.xml", DOCX_OVERRIDES, {
      "word/document.xml": drawing,
      ...(drawingOnly
        ? {}
        : {
            "word/_rels/document.xml.rels": imageRels("media/image1.png"),
            "word/media/image1.png": image,
          }),
    });
  }
  if (kind === "pptx") {
    
    
    return zip("ppt/presentation.xml", PPTX_OVERRIDES, {
      "ppt/presentation.xml": `${XML}<p:presentation ${PPT_NS} ${REL_NS}><p:sldIdLst><p:sldId id="1" r:id="rId2"/><p:sldId id="2" r:id="rId1"/></p:sldIdLst></p:presentation>`,
      "ppt/_rels/presentation.xml.rels": `${XML}<Relationships ${RELS_NS}><Relationship Id="rId1" Type="${REL_TYPES}/slide" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="${REL_TYPES}/slide" Target="slides/slide2.xml"/></Relationships>`,
      "ppt/slides/slide1.xml": pptxSlide(
        "第二张",
        drawingOnly ? chartGraphic() : pptxPicture(),
      ),
      "ppt/slides/slide2.xml": pptxSlide("第一张"),
      ...(drawingOnly
        ? {}
        : {
            "ppt/slides/_rels/slide1.xml.rels": imageRels("../media/image1.png"),
            "ppt/media/image1.png": image,
          }),
    });
  }
  const drawing = drawingOnly
    ? `${XML}<xdr:wsDr ${XDR_NS}>${chartGraphic()}</xdr:wsDr>`
    : `${XML}<xdr:wsDr ${XDR_NS}><xdr:oneCellAnchor><xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:ext cx="952500" cy="952500"/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="2" name="图片 1" descr="测试图片"/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId1"/></xdr:blipFill></xdr:pic><xdr:clientData/></xdr:oneCellAnchor></xdr:wsDr>`;
  return zip(
    "xl/workbook.xml",
    `${XLSX_OVERRIDES}<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`,
    {
      "xl/workbook.xml": `${XML}<workbook ${SHEET_NS} ${REL_NS}><sheets><sheet name="销售" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `${XML}<Relationships ${RELS_NS}><Relationship Id="rId1" Type="${REL_TYPES}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
      "xl/sharedStrings.xml": `${XML}<sst ${SHEET_NS}><si><t>收入</t></si></sst>`,
      "xl/worksheets/sheet1.xml": xlsxSheet('<drawing r:id="drawing1"/>'),
      "xl/worksheets/_rels/sheet1.xml.rels": `${XML}<Relationships ${RELS_NS}><Relationship Id="drawing1" Type="${REL_TYPES}/drawing" Target="../drawings/drawing1.xml"/></Relationships>`,
      "xl/drawings/drawing1.xml": drawing,
      ...(drawingOnly
        ? {}
        : {
            "xl/drawings/_rels/drawing1.xml.rels": imageRels(
              "../media/image1.png",
            ),
            "xl/media/image1.png": image,
          }),
    },
  );
}
