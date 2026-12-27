// Duplicate require removed: express is already declared above
const express = require("express");
const multer = require("multer");
const Tesseract = require("tesseract.js");
const path = require("path");
const fs = require("fs");
const { runGeminiOcr } = require("../lib/geminiocr"); // adjust path as needed
const {
  createAnalysisReportWorkbook,
} = require("../lib/exportAnalysisReportWorkbook");
const {
  findDefaultActiveReportTemplate,
  resolveReportTemplatePath,
} = require("../lib/reportTemplates");

const {
  prisma,
  prismaErrorDetail,
  getAllowedValuesFromConstraints,
  normalizeToAllowed,
  sendDeleteErrorResponse,
  buildAnalysisReportDownloadFileName,
} = require("../lib/common");
const authorize = require("../middleware/authorize");
const logger = require("../lib/logger");
const { error } = require("console");

const TAG_IMAGE_UPLOAD_DIRECTORY = path.resolve(
  __dirname,
  "..",
  "..",
  "uploads",
  "tag_images",
);
if (!fs.existsSync(TAG_IMAGE_UPLOAD_DIRECTORY)) {
  fs.mkdirSync(TAG_IMAGE_UPLOAD_DIRECTORY, { recursive: true });
}

function parseOptionalFloat(value) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const cleaned = value.trim().replace(/[^0-9.+\-]/g, "");
    if (!cleaned) return null;
    const num = Number(cleaned);
    return Number.isFinite(num) ? num : null;
  }
  return null;
}

function decimalToNumericString(value) {
  if (value == null) return null;
  const num = Number(value);
  return Number.isFinite(num) ? String(num) : null;
}

function resolveSampleCheckinBaseCondition(bodyValue, company) {
  if (bodyValue != null && String(bodyValue).trim()) {
    return String(bodyValue).trim();
  }
  return decimalToNumericString(company?.pressure_base);
}

function resolveSampleCheckinPressureBaseFactor(bodyValue, company) {
  const fromBody = parseOptionalFloat(bodyValue);
  if (fromBody != null) return fromBody;
  const fromCompany = parseOptionalFloat(company?.pressure_base_factor);
  if (fromCompany != null) return fromCompany;
  return 0;
}

function parseOptionalDate(value, fieldName = "sample_date") {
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

const upload = multer({
  storage: multer.diskStorage({
    destination: TAG_IMAGE_UPLOAD_DIRECTORY,
    filename: (req, file, cb) => {
      cb(null, `${Date.now()}-${file.originalname}`);
    },
  }),
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith("image/")) {
      cb(null, true);
    } else {
      cb(new Error("Only image files are allowed"), false);
    }
  },
  limits: {
    fileSize: 5 * 1024 * 1024, // 5MB limit
  },
});
const router = express.Router();

router.post("/ocr", upload.single("file"), async (req, res) => {
  if (!req.file || !req.file.path) {
    return res.status(400).json({ error: "File is required" });
  }

  const filePath = path.resolve(req.file.path);
  const originalName = req.file.originalname;
  const extension = path.extname(originalName);
  const filename = path.basename(originalName, extension);

  try {
    const {
      data: { text },
    } = await Tesseract.recognize(filePath, "eng");

    return res.json({
      message: "File received and OCR processed",
      path: filePath,
      originalName: originalName,
      filename: filename,
      extension: extension,
      ocrText: text,
    });
  } catch (error) {
    console.error("OCR Error:", error);
    return res
      .status(500)
      .json({ error: "OCR processing failed", detail: error.message });
  }
});

// OCR_AI

router.post("/ocr_ai", upload.single("file"), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: "File is required" });
  }

  try {
    // Resolve file path and name details
    const filePath = path.resolve(req.file.path);
    const filename = path.basename(filePath);
    const apiPath = `/api/uploads/tag_images/${filename}`;

    // Read file from disk into buffer since multer is using diskStorage
    const fileBuffer = fs.readFileSync(req.file.path);

    const data = await runGeminiOcr(fileBuffer, req.file.mimetype);

    return res.json({
      message: "File received and OCR processed",
      path: apiPath,
      filename: filename,
      data: data,
    });
  } catch (error) {
    if (error instanceof SyntaxError) {
      return res.status(500).json({ error: "Invalid JSON returned by Gemini" });
    }
    return res
      .status(500)
      .json({ error: "OCR processing failed", detail: error.message });
  }
});

// Update work order lines fields in sample_checkin
router.put("/update_wo_lines/:id", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0)
    return res.status(400).json({ error: "Invalid id" });
  try {
    const existing = await prisma.sample_checkin.findUnique({ where: { id } });
    if (!existing)
      return res.status(404).json({ error: "Sample check-in not found" });

    const {
      analysis_type_id,
      rushed,
      standard_rate,
      applied_rate,
      sample_fee,
      h2_pop_fee,
      spot_composite_fee,
    } = req.body;

    const updates = {};
    if (analysis_type_id !== undefined)
      updates.analysis_type_id = Number(analysis_type_id);
    if (rushed !== undefined) updates.rushed = Boolean(rushed);
    if (standard_rate !== undefined)
      updates.standard_rate = Number(standard_rate);
    if (applied_rate !== undefined)
      updates.applied_rate =
        applied_rate === null ? null : Number(applied_rate);
    if (sample_fee !== undefined) updates.sample_fee = Number(sample_fee);
    if (h2_pop_fee !== undefined) updates.h2_pop_fee = Number(h2_pop_fee);
    if (spot_composite_fee !== undefined)
      updates.spot_composite_fee = Number(spot_composite_fee);

    const updated = await prisma.sample_checkin.update({
      where: { id },
      data: updates,
    });
    return res.json({ message: "Update successful", updated });
  } catch (err) {
    return res.status(500).json({
      error: "Failed to update work order lines",
      detail: err.message,
    });
  }
});

function isCustomerWithCompany(req) {
  return (
    req &&
    req.user &&
    typeof req.user.role === "string" &&
    req.user.role.trim().toLowerCase() === "customer" &&
    req.user.company_id !== undefined &&
    req.user.company_id !== null
  );
}

const SAMPLE_ANALYSIS_POSITION_SELECT = {
  sample_checkin_id: true,
  company_name: true,
  work_order_number: true,
  cylinder_number: true,
  analysis_number: true,
  status: true,
  analysis_position: true,
  import_machine_report_id: true,
  import_id: true,
};

// Helper: generate work order number like WO-2026-0001
async function generateWorkOrderNumber() {
  const year = new Date().getFullYear();
  const prefix = `WO-${year}-`;
  const last = await prisma.sample_checkin.findFirst({
    where: { work_order_number: { startsWith: prefix } },
    orderBy: { work_order_number: "desc" },
    select: { work_order_number: true },
  });

  const nextSeq = (() => {
    if (last && last.work_order_number) {
      const match = last.work_order_number.match(/^WO-\d{4}-(\d{4})$/);
      if (match && match[1]) {
        return Number(match[1]) + 1;
      }
    }
    return 1;
  })();

  const seqStr = String(nextSeq).padStart(4, "0");
  return `${prefix}${seqStr}`;
}

// List sample check-ins with optional filters
router.get("/", async (req, res) => {
  try {
    const where = {};
    if (isCustomerWithCompany(req)) {
      where.company_id = Number(req.user.company_id);
    } else if (req.query.company_id !== undefined) {
      const v = Number(req.query.company_id);
      if (Number.isInteger(v) && v > 0) where.company_id = v;
    }
    if (req.query.status) where.status = String(req.query.status);
    if (req.query.analysis_number)
      where.analysis_number = String(req.query.analysis_number);

    const list = await prisma.sample_checkin.findMany({
      where,
      orderBy: { id: "asc" },
    });
    // Add company_id to each response object (if not already present)
    const result = list.map((item) => ({
      ...item,
      company_id: item.company_id ?? null,
    }));
    return res.json(result);
  } catch (err) {
    return res.status(500).json({ error: "Failed to fetch sample check-ins" });
  }
});

function parseWorkordersReportSentQuery(value) {
  if (value === undefined) return undefined;
  const normalized = String(value).trim().toLowerCase();
  if (normalized === "true") return true;
  if (normalized === "false") return false;
  return { error: "report_sent must be true or false" };
}

function workOrderKey(row) {
  return row.work_order_number ?? `__no_work_order_${row.id}`;
}

function lineAmount(row, toNumber) {
  const baseRate = row.rushed
    ? toNumber(row.analysis_pricing?.rushed_rate)
    : toNumber(row.analysis_pricing?.standard_rate);
  const sampleFee = toNumber(row.analysis_pricing?.sample_fee);
  return baseRate + sampleFee;
}

// List work orders derived from sample check-ins
router.get("/workorders", async (req, res) => {
  try {
    const reportSentFilter = parseWorkordersReportSentQuery(
      req.query.report_sent,
    );
    if (reportSentFilter && reportSentFilter.error) {
      return res.status(400).json({ error: reportSentFilter.error });
    }

    const where = {};
    if (isCustomerWithCompany(req)) {
      where.company_id = Number(req.user.company_id);
    } else if (req.query.company_id !== undefined) {
      const v = Number(req.query.company_id);
      if (Number.isInteger(v) && v > 0) where.company_id = v;
    }
    if (req.query.status) where.status = String(req.query.status);

    const workorderSelect = {
      id: true,
      work_order_number: true,
      well_name: true,
      meter_number: true,
      created_at: true,
      status: true,
      cylinder_number: true,
      rushed: true,
      report_sent: true,
      company_id: true,
      company: { select: { name: true } },
      company_area: { select: { area: true } },
      company_contact: { select: { name: true } },
      analysis_pricing: {
        select: { standard_rate: true, rushed_rate: true, sample_fee: true },
      },
    };

    const toNumber = (v) => {
      if (v == null) return 0;
      if (typeof v === "object" && typeof v.toNumber === "function")
        return v.toNumber();
      return Number(v);
    };

    let rows;
    if (reportSentFilter === false) {
      const allRows = await prisma.sample_checkin.findMany({
        where,
        select: workorderSelect,
      });
      const unsentRows = allRows.filter((r) => r.report_sent === false);
      const workOrdersWithUnsent = new Set(
        unsentRows.map((r) => workOrderKey(r)),
      );
      rows = unsentRows.filter((r) =>
        workOrdersWithUnsent.has(workOrderKey(r)),
      );
      rows.sort(
        (a, b) =>
          new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
      );
    } else {
      if (reportSentFilter === true) {
        where.report_sent = true;
      }
      rows = await prisma.sample_checkin.findMany({
        where,
        orderBy: { created_at: "desc" },
        select: workorderSelect,
      });
    }

    const now = new Date();
    const workOrderCounts = rows.reduce((acc, r) => {
      const key = workOrderKey(r);
      acc.set(key, (acc.get(key) || 0) + 1);
      return acc;
    }, new Map());

    const workOrderAmounts = rows.reduce((acc, r) => {
      const key = workOrderKey(r);
      const amount = lineAmount(r, toNumber);
      acc.set(key, (acc.get(key) || 0) + amount);
      return acc;
    }, new Map());

    // For each row, if work_order_number exists, check workorder_headers for status
    const list = await Promise.all(
      rows.map(async (r) => {
        const key = workOrderKey(r);
        const amount =
          reportSentFilter === false
            ? (workOrderAmounts.get(key) ?? 0)
            : lineAmount(r, toNumber);
        const pendingSince = Math.max(
          0,
          Math.floor(
            (now.getTime() - new Date(r.created_at).getTime()) /
              (1000 * 60 * 60 * 24),
          ),
        );

        let status = r.status ?? null;
        if (r.work_order_number) {
          try {
            const wh = await prisma.workorder_headers.findUnique({
              where: { work_order_number: r.work_order_number },
              select: { status: true },
            });
            if (wh && wh.status === "Pending") {
              status = "Price Verified";
            }
          } catch (e) {
            // ignore error, fallback to original status
          }
        }

        return {
          id: r.id,
          work_order_number: r.work_order_number ?? null,
          company_id: r.company_id ?? null,
          company: r.company?.name ?? null,
          area: r.company_area?.area ?? null,
          contact_name: r.company_contact?.name ?? null,
          well_name: r.well_name ?? null,
          meter_number: r.meter_number ?? null,
          date: r.created_at,
          pending_since: pendingSince,
          cylinders: workOrderCounts.get(key) ?? 0,
          amount,
          status,
          report_sent: r.report_sent,
        };
      }),
    );

    return res.json(list);
  } catch (err) {
    return res.status(500).json({ error: "Failed to fetch work orders" });
  }
});

// Get work order details for edit by work order number
router.get("/workorders/by-number/:work_order_number", async (req, res) => {
  const workOrderNumber = String(req.params.work_order_number || "").trim();
  if (!workOrderNumber)
    return res.status(400).json({ error: "work_order_number is required" });
  try {
    const workOrderSample = await prisma.sample_checkin.findFirst({
      where: isCustomerWithCompany(req)
        ? {
            work_order_number: workOrderNumber,
            company_id: Number(req.user.company_id),
          }
        : { work_order_number: workOrderNumber },
      orderBy: { created_at: "asc" },
      select: {
        id: true,
        work_order_number: true,
        well_name: true,
        meter_number: true,
        created_at: true,
        status: true,
        company_id: true,
        company: { select: { name: true } },
      },
    });

    if (!workOrderSample)
      return res.status(404).json({ error: "Work order not found" });

    const where = isCustomerWithCompany(req)
      ? {
          work_order_number: workOrderSample.work_order_number,
          company_id: Number(req.user.company_id),
        }
      : { work_order_number: workOrderSample.work_order_number };

    const items = await prisma.sample_checkin.findMany({
      where,
      orderBy: { id: "asc" },
      select: {
        id: true,
        cylinder_number: true,
        analysis_number: true,
        cost_code: true,
        rushed: true,
        well_name: true,
        meter_number: true,
        sample_type: true,
        standard_rate: true,
        applied_rate: true,
        sample_fee: true,
        h2_pop_fee: true,
        spot_composite_fee: true,
        analysis_type_id: true,
        area_id: true,
        company_area: { select: { area: true } },
        analysis_pricing: { select: { analysis_type: true } },
      },
    });

    const toNumber = (v) => {
      if (v == null) return 0;
      if (typeof v === "object" && typeof v.toNumber === "function")
        return v.toNumber();
      return Number(v);
    };

    const line_items = items.map((item) => {
      const appliedRate = toNumber(item.applied_rate);
      return {
        id: item.id,
        cylinder_number: item.cylinder_number ?? null,
        analysis_number: item.analysis_number ?? null,
        cc_number: item.cost_code ?? null,
        rushed: Boolean(item.rushed ?? false),
        well_name: item.well_name ?? null,
        meter_number: item.meter_number ?? null,
        sample_type: item.sample_type ?? null,
        area_id: item.area_id ?? null,
        area: item.company_area?.area ?? null,
        analysis_type_id: item.analysis_type_id ?? null,
        analysis_type: item.analysis_pricing?.analysis_type ?? null,
        standard_rate: toNumber(item.standard_rate),
        applied_rate: appliedRate,
        sample_fee: toNumber(item.sample_fee),
        h2_pop_fee: toNumber(item.h2_pop_fee),
        spot_composite_fee: toNumber(item.spot_composite_fee),
        amount:
          appliedRate +
          toNumber(item.sample_fee) +
          toNumber(item.h2_pop_fee) +
          toNumber(item.spot_composite_fee),
      };
    });

    // Fetch workorder_headers for this work_order_number
    let wh = null;
    if (workOrderSample.work_order_number) {
      wh = await prisma.workorder_headers.findUnique({
        where: { work_order_number: workOrderSample.work_order_number },
        select: {
          mileage_fee: true,
          miscellaneous_charges: true,
          hourly_fee: true,
        },
      });
    }

    const work_order = {
      id: workOrderSample.id,
      work_order_number: workOrderSample.work_order_number ?? null,
      company_id: workOrderSample.company_id ?? null,
      company: workOrderSample.company?.name ?? null,
      date: workOrderSample.created_at,
      status: workOrderSample.status ?? null,
      mileage_fee: wh?.mileage_fee ?? 0,
      miscellaneous_charges: wh?.miscellaneous_charges ?? 0,
      hourly_fee: wh?.hourly_fee ?? 0,
    };

    return res.json({ work_order, line_items });
  } catch (err) {
    console.error("Error in /workorders/by-number/:work_order_number:", err);
    return res
      .status(500)
      .json({ error: "Failed to fetch work order", detail: err.message });
  }
});

function resolveAnalysisNumberYear(queryYear) {
  const parsed = Number(queryYear);
  if (Number.isInteger(parsed) && parsed > 2000 && parsed < 3000) {
    return parsed;
  }
  return new Date().getFullYear();
}

function maxAnalysisSequenceForYear(analysisNumbers, year) {
  let maxSequence = 0;
  const prefix = `${year}-`;
  for (const raw of analysisNumbers) {
    const value = typeof raw === "string" ? raw.trim() : "";
    if (!value.startsWith(prefix)) continue;
    const suffix = value.slice(prefix.length);
    if (!/^\d+$/.test(suffix)) continue;
    const sequence = Number.parseInt(suffix, 10);
    if (!Number.isNaN(sequence) && sequence > maxSequence) {
      maxSequence = sequence;
    }
  }
  return maxSequence;
}

// Global next analysis number (analysis_number is unique across all companies)
router.get(
  "/next_analysis_sequence",
  authorize("sample_checkin"),
  async (req, res) => {
    try {
      const year = resolveAnalysisNumberYear(req.query.year);
      const prefix = `${year}-`;
      const rows = await prisma.sample_checkin.findMany({
        where: { analysis_number: { startsWith: prefix } },
        select: { analysis_number: true },
      });
      const maxSequence = maxAnalysisSequenceForYear(
        rows.map((row) => row.analysis_number),
        year,
      );
      const nextSequence = maxSequence + 1;
      return res.json({
        year,
        next_sequence: nextSequence,
        next_analysis_number: `${year}-${String(nextSequence).padStart(5, "0")}`,
      });
    } catch (err) {
      logger.error?.("Failed to resolve next analysis sequence", err);
      return res
        .status(500)
        .json({ error: "Failed to resolve next analysis sequence" });
    }
  },
);

// List sample analysis positions from view
router.get("/analysis_positions", async (req, res) => {
  try {
    const where = {};
    if (isCustomerWithCompany(req)) {
      const company = await prisma.companies.findUnique({
        where: { id: Number(req.user.company_id) },
        select: { name: true },
      });
      if (!company) return res.json([]);
      where.company_name = company.name;
    }
    if (req.query.work_order_number) {
      where.work_order_number = String(req.query.work_order_number);
    }
    if (req.query.status) where.status = String(req.query.status);
    if (req.query.sample_checkin_id !== undefined) {
      const id = Number(req.query.sample_checkin_id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: "Invalid sample_checkin_id" });
      }
      where.sample_checkin_id = id;
    }
    if (req.query.analysis_position !== undefined) {
      const pos = Number(req.query.analysis_position);
      if (!Number.isInteger(pos) || pos <= 0) {
        return res.status(400).json({ error: "Invalid analysis_position" });
      }
      where.analysis_position = pos;
    }
    if (req.query.import_machine_report_id !== undefined) {
      const reportId = Number(req.query.import_machine_report_id);
      if (!Number.isInteger(reportId) || reportId <= 0) {
        return res
          .status(400)
          .json({ error: "Invalid import_machine_report_id" });
      }
      where.import_machine_report_id = reportId;
    }
    if (req.query.import_id) {
      where.import_id = String(req.query.import_id);
    }

    const list = await prisma.sample_analysis_position.findMany({
      where,
      select: SAMPLE_ANALYSIS_POSITION_SELECT,
      orderBy: [{ work_order_number: "asc" }, { analysis_position: "asc" }],
    });
    return res.json(list);
  } catch (err) {
    return res.status(500).json({
      error: "Failed to fetch sample analysis positions",
      detail: err.message,
    });
  }
});

// Get sample analysis position by sample_checkin_id from view
router.get("/analysis_positions/:sample_checkin_id", async (req, res) => {
  const sample_checkin_id = Number(req.params.sample_checkin_id);
  if (!Number.isInteger(sample_checkin_id) || sample_checkin_id <= 0) {
    return res.status(400).json({ error: "Invalid sample_checkin_id" });
  }
  try {
    const where = { sample_checkin_id };
    if (isCustomerWithCompany(req)) {
      const company = await prisma.companies.findUnique({
        where: { id: Number(req.user.company_id) },
        select: { name: true },
      });
      if (!company) return res.status(404).json({ error: "Record not found" });
      where.company_name = company.name;
    }

    const item = await prisma.sample_analysis_position.findFirst({
      where,
      select: SAMPLE_ANALYSIS_POSITION_SELECT,
    });
    if (!item)
      return res
        .status(404)
        .json({ error: "Sample analysis position not found" });
    return res.json(item);
  } catch (err) {
    return res.status(500).json({
      error: "Failed to fetch sample analysis position",
      detail: err.message,
    });
  }
});

// Download a populated copy of the analysis report template.
router.get("/:sampleCheckinId/analysis-report/download", async (req, res) => {
  const sampleCheckinId = Number(req.params.sampleCheckinId);
  if (!Number.isInteger(sampleCheckinId) || sampleCheckinId <= 0) {
    return res.status(400).json({ error: "Invalid sampleCheckinId" });
  }

  try {
    const existing = await prisma.sample_checkin.findUnique({
      where: { id: sampleCheckinId },
      select: {
        company_id: true,
        analysis_number: true,
        well_name: true,
        meter_number: true,
        sample_date: true,
      },
    });
    if (!existing) {
      return res.status(404).json({ error: "Sample check-in not found" });
    }
    if (isCustomerWithCompany(req)) {
      if (Number(existing.company_id) !== Number(req.user.company_id)) {
        return res.status(403).json({ error: "Forbidden" });
      }
    }

    const template = await findDefaultActiveReportTemplate();
    if (!template) {
      return res.status(404).json({ error: "No active report template found" });
    }
    const templatePath = resolveReportTemplatePath(template);
    if (!templatePath) {
      return res.status(404).json({ error: "Report template file not found" });
    }

    const workbookBuffer = await createAnalysisReportWorkbook(sampleCheckinId, {
      templatePath,
    });
    const fileName = buildAnalysisReportDownloadFileName(existing);
    res.set({
      "Content-Type":
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${fileName}"`,
      "Content-Length": workbookBuffer.length,
    });
    return res.send(workbookBuffer);
  } catch (err) {
    console.error("Error downloading analysis report:", err);
    return res.status(500).json({
      error: "Failed to generate analysis report",
      detail: prismaErrorDetail(err),
    });
  }
});

// Get by id
router.get("/:id", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0)
    return res.status(400).json({ error: "Invalid id" });
  try {
    const item = await prisma.sample_checkin.findUnique({ where: { id } });
    if (!item)
      return res.status(404).json({ error: "Sample check-in not found" });
    if (isCustomerWithCompany(req)) {
      if (Number(item.company_id) !== Number(req.user.company_id))
        return res.status(403).json({ error: "Forbidden" });
    }
    // Add company_id to response (if not already present)
    return res.json({ ...item, company_id: item.company_id ?? null });
  } catch (err) {
    return res.status(500).json({ error: "Failed to fetch sample check-in" });
  }
});

// Create sample check-in
router.post("/", authorize("sample_checkin"), async (req, res) => {
  try {
    if (!req.user || !req.user.userId) {
      return res.status(401).json({ error: "Login required" });
    }
    const {
      company_id,
      company_contact_id,
      analysis_type_id,
      area_id,
      customer_cylinder,
      rushed,
      sampled_by_lab,
      cylinder_id,
      cylinder_number,
      analysis_number,
      producer,
      well_name,
      meter_number,
      sample_type,
      flow_rate,
      pressure,
      pressure_unit,
      pressure_measured,
      temperature,
      amb_temp,
      sample_time,
      sample_date,
      instrument,
      last_instrument_verification,
      heating_method,
      hexanes_split,
      sample_method,
      effective_start_date,
      effective_end_date,
      sampled_by,
      analyzed_by,
      analyzed_on,
      authorized_by,
      base_condition,
      physical_constant,
      field_h2s,
      pressure_base_factor,
      cost_code,
      checkin_type,
      invoice_ref_name,
      invoice_ref_value,
      remarks,
      scanned_tag_image,
      work_order_number,
      status,
      standard_rate,
      applied_rate,
      sample_fee,
      h2_pop_fee,
      spot_composite_fee,
    } = req.body || {};

    // console.log(req.body);
    // Required core fields
    let companyId = company_id;
    if (isCustomerWithCompany(req)) companyId = Number(req.user.company_id);
    if (companyId == null)
      return res.status(400).json({ error: "company_id is required" });
    if (company_contact_id == null)
      return res.status(400).json({ error: "company_contact_id is required" });
    if (analysis_type_id == null)
      return res.status(400).json({ error: "analysis_type_id is required" });
    if (!analysis_number)
      return res.status(400).json({ error: "analysis_number is required" });
    if (!sample_type)
      return res.status(400).json({ error: "sample_type is required" });
    if (!checkin_type)
      return res.status(400).json({ error: "checkin_type is required" });
    if (!status) return res.status(400).json({ error: "status is required" });

    const isCustomerCylinder = Boolean(customer_cylinder ?? false);
    if (isCustomerCylinder) {
      if (!cylinder_number)
        return res.status(400).json({ error: "cylinder_number is required" });
    } else if (cylinder_id == null) {
      return res.status(400).json({ error: "cylinder_id is required" });
    }

    let compId = Number(companyId);
    const contactId = Number(company_contact_id);
    const analysisId = Number(analysis_type_id);
    const cylId = cylinder_id != null ? Number(cylinder_id) : null;
    const areaId = area_id != null ? Number(area_id) : null;
    if (!Number.isInteger(compId) || compId <= 0)
      return res.status(400).json({ error: "Invalid company_id" });
    if (!Number.isInteger(contactId) || contactId <= 0)
      return res.status(400).json({ error: "Invalid company_contact_id" });
    if (!Number.isInteger(analysisId) || analysisId <= 0)
      return res.status(400).json({ error: "Invalid analysis_type_id" });
    if (cylId != null && (!Number.isInteger(cylId) || cylId <= 0))
      return res.status(400).json({ error: "Invalid cylinder_id" });
    if (areaId != null && (!Number.isInteger(areaId) || areaId <= 0))
      return res.status(400).json({ error: "Invalid area_id" });

    // If area provided, ensure it exists and align company_id accordingly
    if (areaId != null) {
      const area = await prisma.company_areas.findUnique({
        where: { id: areaId },
      });
      if (!area)
        return res.status(400).json({ error: "area_id does not exist" });
      // For customers, area must belong to their company
      if (isCustomerWithCompany(req)) {
        if (Number(area.company_id) !== Number(req.user.company_id)) {
          return res
            .status(400)
            .json({ error: "area_id belongs to a different company" });
        }
        compId = Number(req.user.company_id);
      } else {
        // For non-customers, prefer area.company_id to keep consistency
        if (Number(area.company_id) !== compId) {
          compId = Number(area.company_id);
        }
      }
    }

    // Normalize and validate sample_type against DB constraint (dynamic from CHECK)
    const allowedSampleTypes =
      (await getAllowedValuesFromConstraints(
        "sample_checkin",
        "sample_type",
      )) || [];
    const finalSampleType = normalizeToAllowed(sample_type, allowedSampleTypes);
    if (!allowedSampleTypes.includes(finalSampleType)) {
      return res.status(400).json({
        error:
          allowedSampleTypes.length > 0
            ? `Invalid sample_type. Allowed: ${allowedSampleTypes.join(", ")}`
            : "Invalid sample_type",
      });
    }

    // Normalize and validate pressure_unit against DB constraint (dynamic)
    let finalPressureUnit = null;
    if (pressure_unit != null) {
      const allowedPressureUnits =
        (await getAllowedValuesFromConstraints(
          "sample_checkin",
          "pressure_unit",
        )) || [];
      finalPressureUnit = normalizeToAllowed(
        pressure_unit,
        allowedPressureUnits,
      );
      if (!allowedPressureUnits.includes(finalPressureUnit)) {
        return res.status(400).json({
          error:
            allowedPressureUnits.length > 0
              ? `Invalid pressure_unit. Allowed: ${allowedPressureUnits.join(
                  ", ",
                )}`
              : "Invalid pressure_unit",
        });
      }
    }

    // Normalize and validate checkin_type against DB constraint (dynamic)
    const allowedCheckinTypes =
      (await getAllowedValuesFromConstraints(
        "sample_checkin",
        "checkin_type",
      )) || [];
    const finalCheckinType = normalizeToAllowed(
      checkin_type,
      allowedCheckinTypes,
    );
    if (!allowedCheckinTypes.includes(finalCheckinType)) {
      return res.status(400).json({
        error:
          allowedCheckinTypes.length > 0
            ? `Invalid checkin_type. Allowed: ${allowedCheckinTypes.join(", ")}`
            : "Invalid checkin_type",
      });
    }

    // Validate existence and relationships (after possible compId adjustment)
    const [company, contact, analysis, cylinder] = await Promise.all([
      prisma.companies.findUnique({ where: { id: compId } }),
      prisma.company_contacts.findUnique({ where: { id: contactId } }),
      prisma.analysis_pricing.findUnique({
        where: { id: analysisId },
        select: { standard_rate: true, rushed_rate: true, sample_fee: true },
      }),
      !isCustomerCylinder && cylId != null
        ? prisma.cylinders.findUnique({ where: { id: cylId } })
        : null,
    ]);
    if (!company)
      return res.status(400).json({ error: "company_id does not exist" });
    if (!contact)
      return res
        .status(400)
        .json({ error: "company_contact_id does not exist" });
    if (Number(contact.company_id) !== compId) {
      return res
        .status(400)
        .json({ error: "company_contact does not belong to company_id" });
    }
    if (!analysis)
      return res.status(400).json({ error: "analysis_type_id does not exist" });
    if (!isCustomerCylinder && cylId != null && !cylinder)
      return res.status(400).json({ error: "cylinder_id does not exist" });

    const finalCylinderNumber = isCustomerCylinder
      ? String(cylinder_number)
      : String(cylinder.cylinder_number);
    const finalCylinderId = isCustomerCylinder ? null : cylId;

    // Determine applied_rate based on rushed
    const isRushed = Boolean(rushed ?? false);
    const isSampledByLab = Boolean(sampled_by_lab ?? false);
    const standardRate = analysis?.standard_rate ?? null;
    const rushedRate = analysis?.rushed_rate ?? null;
    const appliedRate = isRushed ? rushedRate : standardRate;
    const sampleFee = isSampledByLab ? (analysis?.sample_fee ?? null) : 0;

    // Always generate a new work order number for the sample check-in.
    // Legacy behavior (now commented): use provided work_order_number if given.
    let finalWorkOrderNumber = work_order_number
      ? String(work_order_number).trim()
      : null;
    if (!finalWorkOrderNumber) {
      finalWorkOrderNumber = await generateWorkOrderNumber();
    }

    // const finalWorkOrderNumber = await generateWorkOrderNumber();

    const finalBaseCondition = resolveSampleCheckinBaseCondition(
      base_condition,
      company,
    );
    const finalPressureBaseFactor = resolveSampleCheckinPressureBaseFactor(
      pressure_base_factor,
      company,
    );

    let parsedSampleDate;
    try {
      parsedSampleDate = parseOptionalDate(sample_date, "sample_date");
    } catch (err) {
      if (err?.status === 400) {
        return res.status(400).json({ error: err.message });
      }
      throw err;
    }
    let parsedLastInstrumentVerification;
    let parsedEffectiveStartDate;
    let parsedEffectiveEndDate;
    let parsedAnalyzedOn;
    try {
      parsedLastInstrumentVerification = parseOptionalDate(
        last_instrument_verification,
        "last_instrument_verification",
      );
      parsedEffectiveStartDate = parseOptionalDate(
        effective_start_date,
        "effective_start_date",
      );
      parsedEffectiveEndDate = parseOptionalDate(
        effective_end_date,
        "effective_end_date",
      );
      parsedAnalyzedOn = parseOptionalDate(analyzed_on, "analyzed_on");
    } catch (err) {
      if (err?.status === 400) {
        return res.status(400).json({ error: err.message });
      }
      throw err;
    }

    const created = await prisma.sample_checkin.create({
      data: {
        company: { connect: { id: compId } },
        company_contact: { connect: { id: contactId } },
        analysis_pricing: { connect: { id: analysisId } },
        cylinder:
          finalCylinderId != null
            ? { connect: { id: finalCylinderId } }
            : undefined,
        company_area: areaId != null ? { connect: { id: areaId } } : undefined,
        customer_cylinder: isCustomerCylinder,
        rushed: isRushed,
        sampled_by_lab: Boolean(sampled_by_lab ?? false),
        analysis_number: String(analysis_number),
        producer: producer ?? null,
        well_name: well_name ?? null,
        meter_number: meter_number ?? null,
        sample_type: finalSampleType,
        flow_rate: flow_rate ?? null,
        pressure: pressure ?? null,
        pressure_unit: finalPressureUnit,
        pressure_measured:
          pressure_measured != null
            ? String(pressure_measured).trim() || null
            : null,
        temperature: temperature ?? null,
        amb_temp: amb_temp != null ? String(amb_temp).trim() || null : null,
        sample_time:
          sample_time != null ? String(sample_time).trim() || null : null,
        sample_date: parsedSampleDate ?? null,
        instrument:
          instrument != null ? String(instrument).trim() || null : null,
        last_instrument_verification: parsedLastInstrumentVerification ?? null,
        heating_method:
          heating_method != null ? String(heating_method).trim() || null : null,
        hexanes_split:
          hexanes_split != null ? String(hexanes_split).trim() || null : null,
        sample_method:
          sample_method != null ? String(sample_method).trim() || null : null,
        effective_start_date: parsedEffectiveStartDate ?? null,
        effective_end_date: parsedEffectiveEndDate ?? null,
        sampled_by:
          sampled_by != null ? String(sampled_by).trim() || null : null,
        analyzed_by:
          analyzed_by != null ? String(analyzed_by).trim() || null : null,
        analyzed_on: parsedAnalyzedOn ?? null,
        authorized_by:
          authorized_by != null ? String(authorized_by).trim() || null : null,
        base_condition: finalBaseCondition,
        physical_constant:
          physical_constant != null
            ? String(physical_constant).trim() || null
            : null,
        field_h2s: parseOptionalFloat(field_h2s) ?? 0,
        pressure_base_factor: finalPressureBaseFactor,
        cost_code: cost_code ?? null,
        checkin_type: finalCheckinType,
        invoice_ref_name: invoice_ref_name ?? null,
        invoice_ref_value: invoice_ref_value ?? null,
        remarks: remarks ?? null,
        scanned_tag_image: scanned_tag_image ?? null,
        work_order_number: finalWorkOrderNumber,
        status: String(status),
        cylinder_number: finalCylinderNumber,
        standard_rate:
          standard_rate !== undefined ? Number(standard_rate) : standardRate,
        applied_rate:
          applied_rate !== undefined ? Number(applied_rate) : appliedRate,
        sample_fee: sample_fee !== undefined ? Number(sample_fee) : sampleFee,
        h2_pop_fee: h2_pop_fee !== undefined ? Number(h2_pop_fee) : 0,
        spot_composite_fee:
          spot_composite_fee !== undefined ? Number(spot_composite_fee) : 0,
        created_by: { connect: { id: Number(req.user.userId) } },
      },
    });
    return res.status(201).json(created);
  } catch (err) {
    if (err && err.code === "P2002") {
      // Unique on analysis_number
      return res.status(400).json({ error: "Duplicate analysis_number" });
    }
    const detail = prismaErrorDetail(err);

    if (detail) return res.status(400).json({ error: detail });
    logger.error("Failed to create sample check-in", {
      message: err?.message,
      code: err?.code,
      meta: err?.meta,
    });
    return res.status(500).json({
      error: "Failed to create sample check-in",
      detail: err?.message,
    });
  }
});

// Update analysis_position, import_machine_report_id, and/or pressure_measured
router.put(
  "/update_analysis_position/:id",
  authorize("sample_checkin"),
  async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0)
      return res.status(400).json({ error: "Invalid id" });

    const { analysis_position, import_machine_report_id, pressure_measured } =
      req.body || {};
    if (
      analysis_position === undefined &&
      import_machine_report_id === undefined &&
      pressure_measured === undefined
    ) {
      return res.status(400).json({
        error:
          "At least one of analysis_position, import_machine_report_id, or pressure_measured is required",
      });
    }

    const updates = {};

    if (analysis_position !== undefined) {
      if (analysis_position === null) {
        updates.analysis_position = null;
      } else {
        const pos = Number(analysis_position);
        if (!Number.isInteger(pos) || pos <= 0) {
          return res.status(400).json({ error: "Invalid analysis_position" });
        }
        updates.analysis_position = pos;
      }
    }

    if (import_machine_report_id !== undefined) {
      if (import_machine_report_id === null) {
        updates.import_machine_report_id = null;
      } else {
        const reportId = Number(import_machine_report_id);
        if (!Number.isInteger(reportId) || reportId <= 0) {
          return res.status(400).json({
            error: "Invalid import_machine_report_id",
          });
        }
        const report = await prisma.import_machine_reports.findUnique({
          where: { id: reportId },
          select: { id: true },
        });
        if (!report) {
          return res.status(400).json({
            error: "import_machine_report_id does not exist",
          });
        }
        updates.import_machine_report_id = reportId;
      }
    }

    if (pressure_measured !== undefined) {
      updates.pressure_measured =
        pressure_measured == null || pressure_measured === ""
          ? null
          : String(pressure_measured).trim() || null;
    }

    try {
      const existing = await prisma.sample_checkin.findUnique({
        where: { id },
      });
      if (!existing)
        return res.status(404).json({ error: "Sample check-in not found" });
      if (isCustomerWithCompany(req)) {
        if (Number(existing.company_id) !== Number(req.user.company_id))
          return res.status(403).json({ error: "Forbidden" });
      }

      const updated = await prisma.sample_checkin.update({
        where: { id },
        data: updates,
      });
      return res.json(updated);
    } catch (err) {
      if (err && err.code === "P2002") {
        const target = (err.meta && err.meta.target) || [];
        const tarr = Array.isArray(target) ? target : [target];
        if (
          tarr.some((t) => String(t).toLowerCase() === "work_order_number") &&
          tarr.some((t) => String(t).toLowerCase() === "analysis_position")
        ) {
          return res.status(400).json({
            error: "Duplicate analysis_position for this work_order_number",
          });
        }
      }
      if (err && err.code === "P2025")
        return res.status(404).json({ error: "Sample check-in not found" });
      const detail = prismaErrorDetail(err);
      if (detail) return res.status(400).json({ error: detail });
      return res
        .status(500)
        .json({ error: "Failed to update analysis position" });
    }
  },
);

// Update sample check-in
router.put("/:id", authorize("sample_checkin"), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0)
    return res.status(400).json({ error: "Invalid id" });
  try {
    const existing = await prisma.sample_checkin.findUnique({ where: { id } });
    if (!existing)
      return res.status(404).json({ error: "Sample check-in not found" });
    if (isCustomerWithCompany(req)) {
      if (Number(existing.company_id) !== Number(req.user.company_id))
        return res.status(403).json({ error: "Forbidden" });
    }

    const updates = {};
    const {
      company_id,
      company_contact_id,
      analysis_type_id,
      area_id,
      customer_cylinder,
      rushed,
      sampled_by_lab,
      cylinder_id,
      cylinder_number,
      analysis_number,
      producer,
      well_name,
      meter_number,
      sample_type,
      flow_rate,
      pressure,
      pressure_unit,
      pressure_measured,
      temperature,
      amb_temp,
      sample_time,
      sample_date,
      instrument,
      last_instrument_verification,
      heating_method,
      hexanes_split,
      sample_method,
      effective_start_date,
      effective_end_date,
      sampled_by,
      analyzed_by,
      analyzed_on,
      authorized_by,
      base_condition,
      physical_constant,
      field_h2s,
      pressure_base_factor,
      cost_code,
      checkin_type,
      invoice_ref_name,
      invoice_ref_value,
      remarks,
      scanned_tag_image,
      work_order_number,
      analysis_position,
      status,
      standard_rate,
      applied_rate,
      sample_fee,
      h2_pop_fee,
      spot_composite_fee,
      import_machine_report_id,
    } = req.body || {};

    const validateFK = async (model, idVal, name) => {
      const v = Number(idVal);
      if (!Number.isInteger(v) || v <= 0) return `${name} invalid`;
      const obj = await prisma[model].findUnique({ where: { id: v } });
      return obj ? null : `${name} does not exist`;
    };

    if (company_id !== undefined) {
      const errMsg = await validateFK("companies", company_id, "company_id");
      if (errMsg) return res.status(400).json({ error: errMsg });
      if (
        isCustomerWithCompany(req) &&
        Number(company_id) !== Number(req.user.company_id)
      )
        return res
          .status(403)
          .json({ error: "Forbidden to change company_id" });
      updates.company_id = Number(company_id);
    }

    if (company_contact_id !== undefined) {
      const errMsg = await validateFK(
        "company_contacts",
        company_contact_id,
        "company_contact_id",
      );
      if (errMsg) return res.status(400).json({ error: errMsg });
      const compId = updates.company_id ?? existing.company_id;
      const contact = await prisma.company_contacts.findUnique({
        where: { id: Number(company_contact_id) },
      });
      if (Number(contact.company_id) !== Number(compId))
        return res
          .status(400)
          .json({ error: "company_contact does not belong to company_id" });
      updates.company_contact_id = Number(company_contact_id);
    }

    if (analysis_type_id !== undefined) {
      const errMsg = await validateFK(
        "analysis_pricing",
        analysis_type_id,
        "analysis_type_id",
      );
      if (errMsg) return res.status(400).json({ error: errMsg });
      updates.analysis_type_id = Number(analysis_type_id);
    }

    if (area_id !== undefined) {
      if (area_id === null) {
        updates.area_id = null;
      } else {
        const errMsg = await validateFK("company_areas", area_id, "area_id");
        if (errMsg) return res.status(400).json({ error: errMsg });
        const compId = updates.company_id ?? existing.company_id;
        const area = await prisma.company_areas.findUnique({
          where: { id: Number(area_id) },
        });
        if (Number(area.company_id) !== Number(compId))
          return res
            .status(400)
            .json({ error: "area_id does not belong to company_id" });
        updates.area_id = Number(area_id);
      }
    }

    if (cylinder_id !== undefined) {
      if (cylinder_id === null) {
        updates.cylinder_id = null;
      } else {
        const errMsg = await validateFK(
          "cylinders",
          cylinder_id,
          "cylinder_id",
        );
        if (errMsg) return res.status(400).json({ error: errMsg });
        updates.cylinder_id = Number(cylinder_id);
      }
    }

    if (import_machine_report_id !== undefined) {
      if (import_machine_report_id === null) {
        updates.import_machine_report_id = null;
      } else {
        const errMsg = await validateFK(
          "import_machine_reports",
          import_machine_report_id,
          "import_machine_report_id",
        );
        if (errMsg) return res.status(400).json({ error: errMsg });
        updates.import_machine_report_id = Number(import_machine_report_id);
      }
    }

    if (customer_cylinder !== undefined)
      updates.customer_cylinder = Boolean(customer_cylinder);

    if (rushed !== undefined) updates.rushed = Boolean(rushed);

    if (sampled_by_lab !== undefined)
      updates.sampled_by_lab = Boolean(sampled_by_lab);

    if (cylinder_number !== undefined)
      updates.cylinder_number = cylinder_number ?? null;

    const nextCustomerCylinder =
      updates.customer_cylinder ?? existing.customer_cylinder ?? false;
    const nextCylinderId =
      updates.cylinder_id !== undefined
        ? updates.cylinder_id
        : existing.cylinder_id;
    const nextCylinderNumber =
      updates.cylinder_number !== undefined
        ? updates.cylinder_number
        : existing.cylinder_number;

    if (!nextCylinderNumber)
      return res.status(400).json({ error: "cylinder_number is required" });
    if (!nextCustomerCylinder && nextCylinderId == null) {
      return res.status(400).json({ error: "cylinder_id is required" });
    }

    if (analysis_number !== undefined)
      updates.analysis_number = String(analysis_number);
    if (producer !== undefined) updates.producer = producer ?? null;
    if (well_name !== undefined) updates.well_name = well_name ?? null;
    if (meter_number !== undefined) updates.meter_number = meter_number ?? null;
    if (sampled_by !== undefined) {
      updates.sampled_by =
        sampled_by == null || sampled_by === ""
          ? null
          : String(sampled_by).trim() || null;
    }
    if (amb_temp !== undefined) {
      updates.amb_temp =
        amb_temp == null || amb_temp === ""
          ? null
          : String(amb_temp).trim() || null;
    }
    if (sample_time !== undefined) {
      updates.sample_time =
        sample_time == null || sample_time === ""
          ? null
          : String(sample_time).trim() || null;
    }
    if (sample_date !== undefined) {
      try {
        updates.sample_date = parseOptionalDate(sample_date, "sample_date");
      } catch (err) {
        if (err?.status === 400) {
          return res.status(400).json({ error: err.message });
        }
        throw err;
      }
    }
    if (instrument !== undefined)
      updates.instrument =
        instrument == null || instrument === ""
          ? null
          : String(instrument).trim() || null;
    if (last_instrument_verification !== undefined) {
      try {
        updates.last_instrument_verification = parseOptionalDate(
          last_instrument_verification,
          "last_instrument_verification",
        );
      } catch (err) {
        if (err?.status === 400)
          return res.status(400).json({ error: err.message });
        throw err;
      }
    }
    if (heating_method !== undefined)
      updates.heating_method =
        heating_method == null || heating_method === ""
          ? null
          : String(heating_method).trim() || null;
    if (hexanes_split !== undefined)
      updates.hexanes_split =
        hexanes_split == null || hexanes_split === ""
          ? null
          : String(hexanes_split).trim() || null;
    if (sample_method !== undefined)
      updates.sample_method =
        sample_method == null || sample_method === ""
          ? null
          : String(sample_method).trim() || null;
    for (const [field, value] of [
      ["effective_start_date", effective_start_date],
      ["effective_end_date", effective_end_date],
      ["analyzed_on", analyzed_on],
    ]) {
      if (value !== undefined) {
        try {
          updates[field] = parseOptionalDate(value, field);
        } catch (err) {
          if (err?.status === 400)
            return res.status(400).json({ error: err.message });
          throw err;
        }
      }
    }
    if (analyzed_by !== undefined) {
      updates.analyzed_by =
        analyzed_by == null || analyzed_by === ""
          ? null
          : String(analyzed_by).trim() || null;
    }
    if (authorized_by !== undefined) {
      updates.authorized_by =
        authorized_by == null || authorized_by === ""
          ? null
          : String(authorized_by).trim() || null;
    }
    if (base_condition !== undefined) {
      updates.base_condition =
        base_condition == null || base_condition === ""
          ? null
          : String(base_condition).trim() || null;
    }
    if (physical_constant !== undefined) {
      updates.physical_constant =
        physical_constant == null || physical_constant === ""
          ? null
          : String(physical_constant).trim() || null;
    }
    if (sample_type !== undefined) {
      const allowedSampleTypes =
        (await getAllowedValuesFromConstraints(
          "sample_checkin",
          "sample_type",
        )) || [];
      const finalSampleType = normalizeToAllowed(
        sample_type,
        allowedSampleTypes,
      );
      if (!allowedSampleTypes.includes(finalSampleType)) {
        return res.status(400).json({
          error:
            allowedSampleTypes.length > 0
              ? `Invalid sample_type. Allowed: ${allowedSampleTypes.join(", ")}`
              : "Invalid sample_type",
        });
      }
      updates.sample_type = finalSampleType;
    }
    if (flow_rate !== undefined) updates.flow_rate = flow_rate ?? null;
    if (pressure !== undefined) updates.pressure = pressure ?? null;
    if (pressure_unit !== undefined) {
      const allowedPressureUnits =
        (await getAllowedValuesFromConstraints(
          "sample_checkin",
          "pressure_unit",
        )) || [];
      const finalPressureUnit = normalizeToAllowed(
        pressure_unit,
        allowedPressureUnits,
      );
      if (!allowedPressureUnits.includes(finalPressureUnit)) {
        return res.status(400).json({
          error:
            allowedPressureUnits.length > 0
              ? `Invalid pressure_unit. Allowed: ${allowedPressureUnits.join(
                  ", ",
                )}`
              : "Invalid pressure_unit",
        });
      }
      updates.pressure_unit = finalPressureUnit;
    }
    if (pressure_measured !== undefined) {
      updates.pressure_measured =
        pressure_measured == null || pressure_measured === ""
          ? null
          : String(pressure_measured).trim() || null;
    }
    if (temperature !== undefined) updates.temperature = temperature ?? null;
    if (field_h2s !== undefined) {
      updates.field_h2s = parseOptionalFloat(field_h2s) ?? 0;
    }
    if (pressure_base_factor !== undefined) {
      const factor = parseOptionalFloat(pressure_base_factor);
      if (factor == null) {
        return res.status(400).json({ error: "Invalid pressure_base_factor" });
      }
      updates.pressure_base_factor = factor;
    }
    if (cost_code !== undefined) updates.cost_code = cost_code ?? null;
    if (checkin_type !== undefined) {
      const allowedCheckinTypes =
        (await getAllowedValuesFromConstraints(
          "sample_checkin",
          "checkin_type",
        )) || [];
      const finalCheckinType = normalizeToAllowed(
        checkin_type,
        allowedCheckinTypes,
      );
      if (!allowedCheckinTypes.includes(finalCheckinType)) {
        return res.status(400).json({
          error:
            allowedCheckinTypes.length > 0
              ? `Invalid checkin_type. Allowed: ${allowedCheckinTypes.join(
                  ", ",
                )}`
              : "Invalid checkin_type",
        });
      }
      updates.checkin_type = finalCheckinType;
    }
    if (invoice_ref_name !== undefined)
      updates.invoice_ref_name = invoice_ref_name ?? null;
    if (invoice_ref_value !== undefined)
      updates.invoice_ref_value = invoice_ref_value ?? null;
    if (remarks !== undefined) updates.remarks = remarks ?? null;
    if (scanned_tag_image !== undefined)
      updates.scanned_tag_image = scanned_tag_image ?? null;
    if (work_order_number !== undefined)
      updates.work_order_number = work_order_number ?? null;
    if (analysis_position !== undefined) {
      if (analysis_position === null) {
        updates.analysis_position = null;
      } else {
        const pos = Number(analysis_position);
        if (!Number.isInteger(pos) || pos <= 0) {
          return res.status(400).json({ error: "Invalid analysis_position" });
        }
        updates.analysis_position = pos;
      }
    }
    if (status !== undefined) updates.status = String(status);
    if (standard_rate !== undefined)
      updates.standard_rate =
        standard_rate === null ? null : Number(standard_rate);
    if (applied_rate !== undefined)
      updates.applied_rate =
        applied_rate === null ? null : Number(applied_rate);
    if (sample_fee !== undefined)
      updates.sample_fee = sample_fee === null ? null : Number(sample_fee);
    if (h2_pop_fee !== undefined)
      updates.h2_pop_fee = h2_pop_fee === null ? null : Number(h2_pop_fee);
    if (spot_composite_fee !== undefined)
      updates.spot_composite_fee =
        spot_composite_fee === null ? null : Number(spot_composite_fee);

    const updated = await prisma.sample_checkin.update({
      where: { id },
      data: updates,
    });
    return res.json(updated);
  } catch (err) {
    if (err && err.code === "P2002") {
      const target = (err.meta && err.meta.target) || [];
      const tarr = Array.isArray(target) ? target : [target];
      if (tarr.some((t) => String(t).toLowerCase() === "analysis_number")) {
        return res.status(400).json({ error: "Duplicate analysis_number" });
      }
      if (
        tarr.some((t) => String(t).toLowerCase() === "work_order_number") &&
        tarr.some((t) => String(t).toLowerCase() === "analysis_position")
      ) {
        return res.status(400).json({
          error: "Duplicate analysis_position for this work_order_number",
        });
      }
      return res.status(400).json({ error: "Duplicate analysis_number" });
    }
    if (err && err.code === "P2025")
      return res.status(404).json({ error: "Sample check-in not found" });
    const detail = prismaErrorDetail(err);
    if (detail) return res.status(400).json({ error: detail });

    return res.status(500).json({ error: "Failed to update sample check-in" });
  }
});

// Delete sample check-in
router.delete("/:id", authorize("sample_checkin"), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0)
    return res.status(400).json({ error: "Invalid id" });
  try {
    const existing = await prisma.sample_checkin.findUnique({ where: { id } });
    if (!existing)
      return res.status(404).json({ error: "Sample check-in not found" });
    if (isCustomerWithCompany(req)) {
      if (Number(existing.company_id) !== Number(req.user.company_id))
        return res.status(403).json({ error: "Forbidden" });
    }
    if (existing.report_sent === true) {
      return res.status(409).json({
        error:
          "Sample check-in cannot be deleted after the report has been sent.",
      });
    }
    if (String(existing.status || "").trim() !== "Pending") {
      return res.status(409).json({
        error: "Sample check-in can only be deleted when status is Pending.",
      });
    }
    await prisma.sample_checkin.delete({ where: { id } });
    return res.json({ message: "Sample check-in deleted" });
  } catch (err) {
    return sendDeleteErrorResponse(res, err, {
      notFoundLabel: "Sample check-in",
      inUseName: "sample check-in",
      fallbackError: "Failed to delete sample check-in",
    });
  }
});

// Update status by work_order_number via URL param
router.put("/update_status_by_wo/:work_order_number", async (req, res) => {
  const work_order_number = String(req.params.work_order_number || "").trim();
  const { status } = req.body;
  if (!work_order_number || !status) {
    return res.status(400).json({
      error: "work_order_number (URL) and status (body) are required.",
    });
  }
  try {
    const updated = await prisma.sample_checkin.updateMany({
      where: { work_order_number },
      data: { status },
    });
    if (updated.count === 0) {
      return res
        .status(404)
        .json({ error: "No record found for the given work_order_number." });
    }
    res.json({ message: "Status updated successfully.", count: updated.count });
  } catch (error) {
    res
      .status(500)
      .json({ error: "Failed to update status.", details: error.message });
  }
});

module.exports = router;
