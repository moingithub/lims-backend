const fs = require("fs");
const path = require("path");
const JSZip = require("jszip");
const { prisma } = require("./common");
const {
  REQUIRED_REPORT_CELL_ADDRESSES,
} = require("./exportAnalysisReportWorkbook");

const UPLOAD_TEMPLATE_DIRECTORY = path.resolve(
  __dirname,
  "..",
  "..",
  "uploads",
  "report_templates",
);
const EXCEL_CONTENT_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const REPORT_TEMPLATE_MAX_BYTES = 15 * 1024 * 1024;

if (!fs.existsSync(UPLOAD_TEMPLATE_DIRECTORY)) {
  fs.mkdirSync(UPLOAD_TEMPLATE_DIRECTORY, { recursive: true });
}

function sanitizeReportTemplateBasename(originalName) {
  const base = path.basename(String(originalName || "template.xlsx"));
  const trimmed = base.replace(/[^\w.\-()+ ]/g, "_").trim();
  return trimmed || "template.xlsx";
}

function displayNameFromFileName(fileName) {
  const base = path.basename(String(fileName || ""));
  return base.replace(/\.xlsx$/i, "").trim() || base;
}

function resolveReportTemplatePath(template) {
  if (!template) return null;
  const stored = path.basename(String(template.stored_file_name || ""));
  if (!stored) return null;

  const full = path.resolve(UPLOAD_TEMPLATE_DIRECTORY, stored);
  if (path.dirname(full) !== UPLOAD_TEMPLATE_DIRECTORY) return null;
  return full;
}

async function validateReportTemplateFile(filePath) {
  let zip;
  try {
    zip = await JSZip.loadAsync(await fs.promises.readFile(filePath));
  } catch (err) {
    const error = new Error("File is not a valid .xlsx workbook");
    error.status = 400;
    error.cause = err;
    throw error;
  }

  const sheetFile = zip.file("xl/worksheets/sheet2.xml");
  const sharedStringsFile = zip.file("xl/sharedStrings.xml");
  if (!sheetFile) {
    const error = new Error(
      "Report template must contain a second worksheet (Report sheet)",
    );
    error.status = 400;
    throw error;
  }
  if (!sharedStringsFile) {
    const error = new Error("Report template is missing shared strings");
    error.status = 400;
    throw error;
  }

  const xml = await sheetFile.async("string");
  const missing = REQUIRED_REPORT_CELL_ADDRESSES.filter(
    (address) => xml.indexOf(`r="${address}"`) < 0,
  );
  if (missing.length > 0) {
    const error = new Error(
      `Report template must match the unified cell layout. Missing cells: ${missing.join(", ")}`,
    );
    error.status = 400;
    error.missing = missing;
    throw error;
  }
}

async function findDefaultActiveReportTemplate() {
  return prisma.report_templates.findFirst({
    where: { active: true },
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });
}

async function findReportTemplateForGenerate({
  reportTemplateId,
  reportTemplateName,
}) {
  if (reportTemplateId != null) {
    const id = Number(reportTemplateId);
    if (!Number.isInteger(id) || id <= 0) {
      return {
        error: { status: 400, body: { error: "Invalid report_template_id" } },
      };
    }
    const template = await prisma.report_templates.findUnique({ where: { id } });
    if (!template) {
      return {
        error: { status: 404, body: { error: "Report template not found" } },
      };
    }
    return { template };
  }

  if (typeof reportTemplateName === "string" && reportTemplateName.trim()) {
    const templateName = reportTemplateName.trim();
    if (path.basename(templateName) !== templateName) {
      return {
        error: { status: 400, body: { error: "Invalid report_template_name" } },
      };
    }
    const template = await prisma.report_templates.findFirst({
      where: {
        OR: [
          { original_file_name: templateName },
          { stored_file_name: templateName },
          { name: templateName },
          { name: displayNameFromFileName(templateName) },
        ],
      },
    });
    if (template) return { template };

    return {
      error: { status: 404, body: { error: "Report template not found" } },
    };
  }

  return {
    error: {
      status: 400,
      body: { error: "report_template_id or report_template_name is required" },
    },
  };
}

function publicReportTemplate(row) {
  return {
    id: row.id,
    name: row.name,
    original_file_name: row.original_file_name,
    active: row.active,
    created_by_id: row.created_by_id ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

module.exports = {
  UPLOAD_TEMPLATE_DIRECTORY,
  EXCEL_CONTENT_TYPE,
  REPORT_TEMPLATE_MAX_BYTES,
  sanitizeReportTemplateBasename,
  displayNameFromFileName,
  resolveReportTemplatePath,
  validateReportTemplateFile,
  findDefaultActiveReportTemplate,
  findReportTemplateForGenerate,
  publicReportTemplate,
};
