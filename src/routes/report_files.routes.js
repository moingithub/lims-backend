const express = require("express");
const fs = require("fs");
const path = require("path");
const multer = require("multer");
const { prisma, prismaErrorDetail, buildAnalysisReportDownloadFileName } = require("../lib/common");
const {
  createAnalysisReportWorkbook,
} = require("../lib/exportAnalysisReportWorkbook");
const {
  resolveReportTemplatePath,
  findReportTemplateForGenerate,
} = require("../lib/reportTemplates");
const authorize = require("../middleware/authorize");
const logger = require("../lib/logger");

const router = express.Router();
const EXCEL_CONTENT_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const CUSTOMER_REPORT_UPLOAD_DIR = path.resolve(
  __dirname,
  "..",
  "..",
  "uploads",
  "customer_reports",
);
const CUSTOMER_REPORT_MAX_BYTES = 15 * 1024 * 1024;

if (!fs.existsSync(CUSTOMER_REPORT_UPLOAD_DIR)) {
  fs.mkdirSync(CUSTOMER_REPORT_UPLOAD_DIR, { recursive: true });
}

function sanitizeCustomerReportBasename(originalName) {
  const base = path.basename(String(originalName || "report.xlsx"));
  const trimmed = base.replace(/[^\w.\-()+ ]/g, "_").trim();
  return trimmed || "report.xlsx";
}

function customerReportPublicPath(storedFileName) {
  const base = path.basename(String(storedFileName || ""));
  if (!base) return null;
  return `/api/uploads/customer_reports/${encodeURIComponent(base)}`;
}

function resolveStoredCustomerReportPath(storedFileName) {
  const base = path.basename(String(storedFileName || ""));
  if (!base) return null;
  const full = path.resolve(CUSTOMER_REPORT_UPLOAD_DIR, base);
  if (path.dirname(full) !== CUSTOMER_REPORT_UPLOAD_DIR) return null;
  return full;
}

async function unlinkIfExists(filePath) {
  if (!filePath) return;
  try {
    await fs.promises.unlink(filePath);
  } catch (err) {
    if (err?.code !== "ENOENT") throw err;
  }
}

const customerReportUpload = multer({
  storage: multer.diskStorage({
    destination: CUSTOMER_REPORT_UPLOAD_DIR,
    filename: (req, file, cb) => {
      const id = Number(req.params.sample_checkin_id);
      const prefix =
        Number.isInteger(id) && id > 0 ? `${id}-` : "";
      cb(
        null,
        `${prefix}${Date.now()}-${sanitizeCustomerReportBasename(file.originalname)}`,
      );
    },
  }),
  limits: { fileSize: CUSTOMER_REPORT_MAX_BYTES },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (ext === ".xlsx" || file.mimetype === EXCEL_CONTENT_TYPE) {
      cb(null, true);
    } else {
      cb(new Error("Only .xlsx files are allowed"), false);
    }
  },
});

function isCustomerWithCompany(req) {
  return (
    req.user &&
    typeof req.user.role === "string" &&
    req.user.role.trim().toLowerCase() === "customer" &&
    req.user.company_id !== undefined &&
    req.user.company_id !== null
  );
}

function normalizePressureMeasured(value) {
  if (value == null || value === "") return null;
  return String(value).trim() || null;
}

function normalizeOptionalString(value) {
  if (value == null || value === "") return null;
  return String(value).trim() || null;
}

function parseOptionalDate(value, fieldName) {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  let date;
  if (value instanceof Date) {
    date = value;
  } else if (typeof value === "string") {
    const dayMonthYear = value.trim().match(/^(\d{2})-(\d{2})-(\d{4})$/);
    date = dayMonthYear
      ? new Date(
          Date.UTC(
            Number(dayMonthYear[3]),
            Number(dayMonthYear[2]) - 1,
            Number(dayMonthYear[1]),
          ),
        )
      : new Date(value);
  } else {
    date = new Date(value);
  }
  if (Number.isNaN(date.getTime())) {
    const err = new Error(`Invalid ${fieldName}`);
    err.status = 400;
    throw err;
  }
  return date;
}

const REPORT_FILE_PATCH_FIELD_NAMES = [
  "pressure_measured",
  "status",
  "instrument",
  "analyzed_on",
  "analyzed_by",
  "effective_start_date",
  "effective_end_date",
  "sample_method",
];

function buildReportFileCheckinUpdateData(body) {
  const data = {};
  let hasAny = false;

  if (Object.prototype.hasOwnProperty.call(body, "pressure_measured")) {
    data.pressure_measured = normalizePressureMeasured(body.pressure_measured);
    hasAny = true;
  }
  if (Object.prototype.hasOwnProperty.call(body, "status")) {
    const status = body.status == null ? "" : String(body.status).trim();
    if (!status) {
      return { error: { status: 400, body: { error: "status cannot be empty" } } };
    }
    data.status = status;
    hasAny = true;
  }
  if (Object.prototype.hasOwnProperty.call(body, "instrument")) {
    data.instrument = normalizeOptionalString(body.instrument);
    hasAny = true;
  }
  if (Object.prototype.hasOwnProperty.call(body, "analyzed_by")) {
    data.analyzed_by = normalizeOptionalString(body.analyzed_by);
    hasAny = true;
  }
  if (Object.prototype.hasOwnProperty.call(body, "sample_method")) {
    data.sample_method = normalizeOptionalString(body.sample_method);
    hasAny = true;
  }

  for (const field of [
    "analyzed_on",
    "effective_start_date",
    "effective_end_date",
  ]) {
    if (!Object.prototype.hasOwnProperty.call(body, field)) continue;
    try {
      data[field] = parseOptionalDate(body[field], field);
      hasAny = true;
    } catch (err) {
      if (err?.status === 400) {
        return { error: { status: 400, body: { error: err.message } } };
      }
      throw err;
    }
  }

  return { data, hasAny };
}

async function assertSampleCheckinAccess(req, sampleCheckinId, extraSelect = {}) {
  const existing = await prisma.sample_checkin.findUnique({
    where: { id: sampleCheckinId },
    select: { id: true, company_id: true, ...extraSelect },
  });
  if (!existing) {
    return { error: { status: 404, body: { error: "Sample check-in not found" } } };
  }
  if (
    isCustomerWithCompany(req) &&
    Number(existing.company_id) !== Number(req.user.company_id)
  ) {
    return { error: { status: 403, body: { error: "Forbidden" } } };
  }
  return { existing };
}

function parseReportSentBody(body) {
  if (!Object.prototype.hasOwnProperty.call(body || {}, "report_sent")) {
    return { error: "report_sent is required" };
  }
  const value = body.report_sent;
  if (value === null || value === "") {
    return { error: "report_sent must be true or false" };
  }
  if (typeof value === "boolean") {
    return { value };
  }
  if (value === "true" || value === 1 || value === "1") {
    return { value: true };
  }
  if (value === "false" || value === 0 || value === "0") {
    return { value: false };
  }
  return { error: "report_sent must be true or false" };
}

function parseReportSentQuery(value) {
  if (value === undefined) return undefined;
  const normalized = String(value).trim().toLowerCase();
  if (normalized === "true") return true;
  if (normalized === "false") return false;
  return { error: "report_sent must be true or false" };
}

async function respondReportFileListRow(res, sampleCheckinId) {
  const row = await prisma.report_file_list.findFirst({
    where: { sample_checkin_id: sampleCheckinId },
  });
  if (!row) {
    return res.status(404).json({
      error: "Updated check-in not found in report file list",
    });
  }
  return res.json(row);
}

router.get("/", authorize("sample_checkin"), async (req, res) => {
  try {
    const reportSentFilter = parseReportSentQuery(req.query.report_sent);
    if (reportSentFilter && typeof reportSentFilter === "object") {
      return res.status(400).json({ error: reportSentFilter.error });
    }

    const where = {};
    if (isCustomerWithCompany(req)) {
      where.company_id = Number(req.user.company_id);
    }
    if (reportSentFilter === true || reportSentFilter === false) {
      where.report_sent = reportSentFilter;
    }

    const rows = await prisma.report_file_list.findMany({
      where,
      orderBy: { sample_checkin_id: "desc" },
    });
    return res.json(rows);
  } catch (err) {
    logger.error("Failed to fetch report file list", {
      message: err?.message,
      code: err?.code,
      meta: err?.meta,
    });
    return res.status(500).json({
      error: "Failed to fetch report file list",
      detail: prismaErrorDetail(err),
    });
  }
});

router.post(
  "/:sample_checkin_id/customer_report/upload",
  authorize("sample_checkin"),
  customerReportUpload.single("file"),
  async (req, res) => {
    const sampleCheckinId = Number(req.params.sample_checkin_id);
    if (!Number.isInteger(sampleCheckinId) || sampleCheckinId <= 0) {
      if (req.file?.path) await unlinkIfExists(req.file.path);
      return res.status(400).json({ error: "Invalid sample_checkin_id" });
    }
    if (!req.user?.userId) {
      if (req.file?.path) await unlinkIfExists(req.file.path);
      return res.status(401).json({ error: "Login required" });
    }
    if (!req.file) {
      return res.status(400).json({ error: "File is required" });
    }

    const storedFileName = path.basename(
      req.file.filename || req.file.path || "",
    );
    if (!storedFileName) {
      await unlinkIfExists(req.file.path);
      return res.status(400).json({ error: "Invalid uploaded file name" });
    }
    const originalFileName = sanitizeCustomerReportBasename(
      req.file.originalname,
    );

    try {
      const access = await assertSampleCheckinAccess(req, sampleCheckinId, {
        customer_report_stored_file_name: true,
      });
      if (access.error) {
        await unlinkIfExists(req.file.path);
        return res
          .status(access.error.status)
          .json(access.error.body);
      }

      const previousStored =
        access.existing.customer_report_stored_file_name ?? null;
      const uploadedAt = new Date();

      await prisma.sample_checkin.update({
        where: { id: sampleCheckinId },
        data: {
          customer_report_stored_file_name: storedFileName,
          customer_report_original_file_name: originalFileName,
          customer_report_uploaded_at: uploadedAt,
          customer_report_uploaded_by_id: Number(req.user.userId),
        },
      });

      if (previousStored && previousStored !== storedFileName) {
        await unlinkIfExists(
          resolveStoredCustomerReportPath(previousStored),
        );
      }

      return res.status(201).json({
        sample_checkin_id: sampleCheckinId,
        stored_file_name: storedFileName,
        original_file_name: originalFileName,
        uploaded_at: uploadedAt,
        path: customerReportPublicPath(storedFileName),
      });
    } catch (err) {
      await unlinkIfExists(req.file.path);
      logger.error("Failed to upload customer report", {
        message: err?.message,
        sampleCheckinId,
      });
      const isProd = process.env.NODE_ENV === "production";
      return res.status(500).json({
        error: "Failed to upload customer report",
        detail:
          prismaErrorDetail(err) ?? (!isProd ? err?.message : undefined),
      });
    }
  },
);

router.get(
  "/:sample_checkin_id/customer_report/download",
  authorize("sample_checkin"),
  async (req, res) => {
    const sampleCheckinId = Number(req.params.sample_checkin_id);
    if (!Number.isInteger(sampleCheckinId) || sampleCheckinId <= 0) {
      return res.status(400).json({ error: "Invalid sample_checkin_id" });
    }

    try {
      const access = await assertSampleCheckinAccess(req, sampleCheckinId, {
        customer_report_stored_file_name: true,
        customer_report_original_file_name: true,
        analysis_number: true,
        well_name: true,
        meter_number: true,
        sample_date: true,
      });
      if (access.error) {
        return res
          .status(access.error.status)
          .json(access.error.body);
      }

      const stored = access.existing.customer_report_stored_file_name;
      if (!stored) {
        return res.status(404).json({
          error: "No customer report file uploaded for this sample check-in",
        });
      }

      const filePath = resolveStoredCustomerReportPath(stored);
      if (!filePath) {
        return res.status(404).json({ error: "Invalid stored file name" });
      }

      try {
        await fs.promises.access(filePath, fs.constants.R_OK);
      } catch (err) {
        if (err.code === "ENOENT") {
          return res.status(404).json({ error: "Stored file not found" });
        }
        throw err;
      }

      const downloadName =
        access.existing.customer_report_original_file_name ||
        buildAnalysisReportDownloadFileName(access.existing);

      return res.download(filePath, downloadName, (err) => {
        if (err && !res.headersSent) {
          return res.status(500).json({
            error: "Failed to download customer report",
            detail: prismaErrorDetail(err),
          });
        }
      });
    } catch (err) {
      logger.error("Failed to download customer report", {
        message: err?.message,
        sampleCheckinId,
      });
      return res.status(500).json({
        error: "Failed to download customer report",
        detail: prismaErrorDetail(err),
      });
    }
  },
);

router.delete(
  "/:sample_checkin_id/customer_report",
  authorize("sample_checkin"),
  async (req, res) => {
    const sampleCheckinId = Number(req.params.sample_checkin_id);
    if (!Number.isInteger(sampleCheckinId) || sampleCheckinId <= 0) {
      return res.status(400).json({ error: "Invalid sample_checkin_id" });
    }

    try {
      const access = await assertSampleCheckinAccess(req, sampleCheckinId, {
        customer_report_stored_file_name: true,
      });
      if (access.error) {
        return res
          .status(access.error.status)
          .json(access.error.body);
      }

      const stored = access.existing.customer_report_stored_file_name;
      if (!stored) {
        return res.status(404).json({
          error: "No customer report file uploaded for this sample check-in",
        });
      }

      await unlinkIfExists(resolveStoredCustomerReportPath(stored));

      await prisma.sample_checkin.update({
        where: { id: sampleCheckinId },
        data: {
          customer_report_stored_file_name: null,
          customer_report_original_file_name: null,
          customer_report_uploaded_at: null,
          customer_report_uploaded_by_id: null,
        },
      });

      return respondReportFileListRow(res, sampleCheckinId);
    } catch (err) {
      logger.error("Failed to delete customer report", {
        message: err?.message,
        sampleCheckinId,
      });
      const isProd = process.env.NODE_ENV === "production";
      return res.status(500).json({
        error: "Failed to delete customer report",
        detail:
          prismaErrorDetail(err) ?? (!isProd ? err?.message : undefined),
      });
    }
  },
);

router.patch(
  "/:sample_checkin_id/report_sent",
  authorize("sample_checkin"),
  async (req, res) => {
    const sampleCheckinId = Number(req.params.sample_checkin_id);
    if (!Number.isInteger(sampleCheckinId) || sampleCheckinId <= 0) {
      return res.status(400).json({ error: "Invalid sample_checkin_id" });
    }

    const parsed = parseReportSentBody(req.body);
    if (parsed.error) {
      return res.status(400).json({ error: parsed.error });
    }

    try {
      const access = await assertSampleCheckinAccess(req, sampleCheckinId);
      if (access.error) {
        return res.status(access.error.status).json(access.error.body);
      }

      await prisma.sample_checkin.update({
        where: { id: sampleCheckinId },
        data: { report_sent: parsed.value },
      });

      return respondReportFileListRow(res, sampleCheckinId);
    } catch (err) {
      logger.error("Failed to update report_sent", {
        message: err?.message,
        code: err?.code,
        meta: err?.meta,
        sampleCheckinId,
      });
      const isProd = process.env.NODE_ENV === "production";
      return res.status(500).json({
        error: "Failed to update report_sent",
        detail: prismaErrorDetail(err) ?? (!isProd ? err?.message : null),
      });
    }
  },
);

router.patch(
  "/:sample_checkin_id",
  authorize("sample_checkin"),
  async (req, res) => {
    const sampleCheckinId = Number(req.params.sample_checkin_id);
    if (!Number.isInteger(sampleCheckinId) || sampleCheckinId <= 0) {
      return res.status(400).json({ error: "Invalid sample_checkin_id" });
    }

    const body = req.body || {};
    const buildResult = buildReportFileCheckinUpdateData(body);
    if (buildResult.error) {
      return res
        .status(buildResult.error.status)
        .json(buildResult.error.body);
    }
    if (!buildResult.hasAny) {
      return res.status(400).json({
        error: `At least one of ${REPORT_FILE_PATCH_FIELD_NAMES.join(", ")} is required`,
      });
    }
    const data = buildResult.data;

    try {
      const access = await assertSampleCheckinAccess(req, sampleCheckinId);
      if (access.error) {
        return res.status(access.error.status).json(access.error.body);
      }

      await prisma.sample_checkin.update({
        where: { id: sampleCheckinId },
        data,
      });

      return respondReportFileListRow(res, sampleCheckinId);
    } catch (err) {
      logger.error("Failed to update report file check-in", {
        message: err?.message,
        code: err?.code,
        meta: err?.meta,
        sampleCheckinId,
      });
      const isProd = process.env.NODE_ENV === "production";
      return res.status(500).json({
        error: "Failed to update report file check-in",
        detail: prismaErrorDetail(err) ?? (!isProd ? err?.message : null),
      });
    }
  },
);

router.post("/", authorize("sample_checkin"), async (req, res) => {
  const sampleCheckinId = Number(req.body?.sample_checkin);
  if (!Number.isInteger(sampleCheckinId) || sampleCheckinId <= 0) {
    return res.status(400).json({ error: "Invalid sample_checkin" });
  }

  try {
    const access = await assertSampleCheckinAccess(req, sampleCheckinId, {
      analysis_number: true,
      well_name: true,
      meter_number: true,
      sample_date: true,
    });
    if (access.error) {
      return res.status(access.error.status).json(access.error.body);
    }
    const existing = access.existing;

    const resolved = await findReportTemplateForGenerate({
      reportTemplateId: req.body?.report_template_id,
      reportTemplateName: req.body?.report_template_name,
    });
    if (resolved.error) {
      return res.status(resolved.error.status).json(resolved.error.body);
    }
    const template = resolved.template;
    if (template.active === false) {
      return res.status(400).json({ error: "Report template is inactive" });
    }

    const resolvedTemplatePath = resolveReportTemplatePath(template);
    if (!resolvedTemplatePath) {
      return res.status(400).json({ error: "Invalid report template file" });
    }

    try {
      await fs.promises.access(resolvedTemplatePath, fs.constants.R_OK);
    } catch (err) {
      if (err.code === "ENOENT") {
        return res.status(404).json({ error: "Report template not found" });
      }
      throw err;
    }

    const workbookBuffer = await createAnalysisReportWorkbook(sampleCheckinId, {
      templatePath: resolvedTemplatePath,
    });

    const fileName = buildAnalysisReportDownloadFileName(existing);

    res.set({
      "Content-Type": EXCEL_CONTENT_TYPE,
      "Content-Disposition": `attachment; filename="${fileName}"`,
      "Content-Length": workbookBuffer.length,
      "Access-Control-Expose-Headers": "Content-Disposition",
    });
    return res.send(workbookBuffer);
  } catch (err) {
    logger.error("Failed to generate report file", {
      message: err?.message,
      code: err?.code,
      meta: err?.meta,
      sampleCheckinId,
      reportTemplateId: req.body?.report_template_id,
      templateName: req.body?.report_template_name,
    });
    const message = err?.message || "";
    if (/Cell [A-Z]+\d+ not found/i.test(message)) {
      return res.status(400).json({
        error: message,
        hint:
          "Report template must match the unified cell layout (e.g. B13 for Producer). Try GA 2261 Report Release 2.0.xlsx or re-save the template with cell B13.",
      });
    }
    const isProd = process.env.NODE_ENV === "production";
    return res.status(500).json({
      error: "Failed to generate report file",
      detail: isProd ? undefined : message || err?.message,
    });
  }
});

module.exports = router;
