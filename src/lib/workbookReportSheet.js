const REPORT_SHEET_NAME = "report";

function normalizeReportSheetName(name) {
  return String(name || "").trim().toLowerCase();
}

function parseWorkbookSheets(workbookXml) {
  const sheets = [];
  const tagPattern = /<sheet\b([^>]*)\/?>/g;
  let match;
  while ((match = tagPattern.exec(workbookXml))) {
    const attrs = match[1];
    const name = attrs.match(/\bname="([^"]*)"/)?.[1];
    const rId = attrs.match(/\br:id="([^"]+)"/)?.[1];
    if (name != null && rId) {
      sheets.push({ name, rId });
    }
  }
  return sheets;
}

function resolveRelationshipTarget(relsXml, rId) {
  const relationships = relsXml.match(/<Relationship\b[^>]*\/>/g) || [];
  for (const relationship of relationships) {
    const id = relationship.match(/\bId="([^"]+)"/)?.[1];
    if (id !== rId) continue;
    return relationship.match(/\bTarget="([^"]+)"/)?.[1] ?? null;
  }
  return null;
}

function toWorksheetZipPath(target) {
  const normalized = String(target || "")
    .trim()
    .replace(/^\//, "")
    .replace(/\\/g, "/");
  if (!normalized) return null;
  return normalized.startsWith("xl/") ? normalized : `xl/${normalized}`;
}

function resolveReportWorksheetZipPath(workbookXml, relsXml) {
  const matchingSheets = parseWorkbookSheets(workbookXml).filter(
    (sheet) => normalizeReportSheetName(sheet.name) === REPORT_SHEET_NAME,
  );
  if (matchingSheets.length === 0) {
    const error = new Error(
      'Report template must contain a worksheet named "Report" (case-insensitive)',
    );
    error.status = 400;
    throw error;
  }

  const target = resolveRelationshipTarget(relsXml, matchingSheets[0].rId);
  const zipPath = toWorksheetZipPath(target);
  if (!zipPath || !/^xl\/worksheets\/sheet\d+\.xml$/i.test(zipPath)) {
    const error = new Error(
      'Report worksheet "Report" is not a standard worksheet part',
    );
    error.status = 400;
    throw error;
  }
  return zipPath;
}

async function loadReportWorksheetFromZip(zip) {
  const workbookFile = zip.file("xl/workbook.xml");
  const relsFile = zip.file("xl/_rels/workbook.xml.rels");
  if (!workbookFile || !relsFile) {
    const error = new Error("Workbook structure is missing workbook metadata");
    error.status = 400;
    throw error;
  }

  const workbookXml = await workbookFile.async("string");
  const relsXml = await relsFile.async("string");
  const zipPath = resolveReportWorksheetZipPath(workbookXml, relsXml);
  const sheetFile = zip.file(zipPath);
  if (!sheetFile) {
    const error = new Error(`Report worksheet part not found: ${zipPath}`);
    error.status = 400;
    throw error;
  }

  return {
    zipPath,
    xml: await sheetFile.async("string"),
  };
}

module.exports = {
  REPORT_SHEET_NAME,
  normalizeReportSheetName,
  resolveReportWorksheetZipPath,
  loadReportWorksheetFromZip,
};