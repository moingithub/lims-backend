const express = require("express");
const fs = require("fs");
const path = require("path");
const multer = require("multer");
const { prisma, prismaErrorDetail, sendDeleteErrorResponse } = require("../lib/common");
const authorize = require("../middleware/authorize");
const logger = require("../lib/logger");
const {
  UPLOAD_TEMPLATE_DIRECTORY,
  EXCEL_CONTENT_TYPE,
  REPORT_TEMPLATE_MAX_BYTES,
  sanitizeReportTemplateBasename,
  displayNameFromFileName,
  resolveReportTemplatePath,
  validateReportTemplateFile,
  publicReportTemplate,
} = require("../lib/reportTemplates");

const router = express.Router();

async function unlinkIfExists(filePath) {
  if (!filePath) return;
  try {
    await fs.promises.unlink(filePath);
  } catch (err) {
    if (err?.code !== "ENOENT") throw err;
  }
}

const reportTemplateUpload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_TEMPLATE_DIRECTORY,
    filename: (_req, file, cb) => {
      cb(
        null,
        `${Date.now()}-${sanitizeReportTemplateBasename(file.originalname)}`,
      );
    },
  }),
  limits: { fileSize: REPORT_TEMPLATE_MAX_BYTES },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (ext === ".xlsx" || file.mimetype === EXCEL_CONTENT_TYPE) {
      cb(null, true);
    } else {
      cb(new Error("Only .xlsx files are allowed"), false);
    }
  },
});

function parseActiveQuery(value) {
  if (value === undefined) return undefined;
  const normalized = String(value).trim().toLowerCase();
  if (normalized === "true") return true;
  if (normalized === "false") return false;
  return { error: "active must be true or false" };
}

router.get("/", async (req, res) => {
  try {
    const where = {};
    const includeInactive =
      String(req.query.include_inactive || "").toLowerCase() === "true";
    const activeFilter = parseActiveQuery(req.query.active);
    if (activeFilter && activeFilter.error) {
      return res.status(400).json({ error: activeFilter.error });
    }
    if (activeFilter !== undefined) {
      where.active = activeFilter;
    } else if (!includeInactive) {
      where.active = true;
    }

    const rows = await prisma.report_templates.findMany({
      where,
      orderBy: [{ name: "asc" }, { id: "asc" }],
    });
    return res.json(rows.map(publicReportTemplate));
  } catch (err) {
    logger.error("Failed to fetch report templates", {
      message: err?.message,
      code: err?.code,
    });
    return res.status(500).json({
      error: "Failed to fetch report templates",
      detail: prismaErrorDetail(err),
    });
  }
});

router.get("/:id/download", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: "Invalid id" });
  }

  try {
    const template = await prisma.report_templates.findUnique({ where: { id } });
    if (!template) {
      return res.status(404).json({ error: "Report template not found" });
    }

    const filePath = resolveReportTemplatePath(template);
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

    return res.download(filePath, template.original_file_name, (err) => {
      if (err && !res.headersSent) {
        return res.status(500).json({
          error: "Failed to download report template",
          detail: prismaErrorDetail(err),
        });
      }
    });
  } catch (err) {
    logger.error("Failed to download report template", {
      message: err?.message,
      id,
    });
    return res.status(500).json({
      error: "Failed to download report template",
      detail: prismaErrorDetail(err),
    });
  }
});

router.get("/:id", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: "Invalid id" });
  }

  try {
    const template = await prisma.report_templates.findUnique({ where: { id } });
    if (!template) {
      return res.status(404).json({ error: "Report template not found" });
    }
    return res.json(publicReportTemplate(template));
  } catch (err) {
    return res.status(500).json({
      error: "Failed to fetch report template",
      detail: prismaErrorDetail(err),
    });
  }
});

router.post(
  "/",
  authorize("sample_checkin"),
  (req, res, next) => {
    reportTemplateUpload.single("file")(req, res, (err) => {
      if (!err) return next();
      if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
        return res.status(400).json({ error: "File is too large" });
      }
      return res.status(400).json({
        error: err.message || "Failed to upload report template",
      });
    });
  },
  async (req, res) => {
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

    const originalFileName = sanitizeReportTemplateBasename(
      req.file.originalname,
    );
    const requestedName =
      typeof req.body?.name === "string" ? req.body.name.trim() : "";
    const name = requestedName || displayNameFromFileName(originalFileName);
    if (!name) {
      await unlinkIfExists(req.file.path);
      return res.status(400).json({ error: "name is required" });
    }

    try {
      await validateReportTemplateFile(req.file.path);

      const duplicateByFileName = await prisma.report_templates.findFirst({
        where: { original_file_name: originalFileName },
        select: { id: true },
      });
      if (duplicateByFileName) {
        await unlinkIfExists(req.file.path);
        return res.status(400).json({
          error:
            "A report template with this file name already exists in the catalog",
        });
      }

      const created = await prisma.report_templates.create({
        data: {
          name,
          original_file_name: originalFileName,
          stored_file_name: storedFileName,
          active: true,
          created_by_id: Number(req.user.userId),
        },
      });
      return res.status(201).json(publicReportTemplate(created));
    } catch (err) {
      await unlinkIfExists(req.file.path);
      if (err?.status === 400) {
        return res.status(400).json({
          error: err.message,
          missing: err.missing,
        });
      }
      if (err?.code === "P2002") {
        const fields = Array.isArray(err?.meta?.target)
          ? err.meta.target
          : [];
        let error = "A report template with this name already exists";
        if (fields.includes("original_file_name")) {
          error =
            "A report template with this file name already exists in the catalog";
        } else if (fields.includes("stored_file_name")) {
          error = "This stored file name is already in use";
        }
        return res.status(400).json({ error });
      }
      logger.error("Failed to upload report template", {
        message: err?.message,
        code: err?.code,
      });
      const isProd = process.env.NODE_ENV === "production";
      return res.status(500).json({
        error: "Failed to upload report template",
        detail: prismaErrorDetail(err) ?? (!isProd ? err?.message : undefined),
      });
    }
  },
);

router.patch("/:id", authorize("sample_checkin"), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: "Invalid id" });
  }

  const data = {};
  if (req.body?.name !== undefined) {
    const name = String(req.body.name || "").trim();
    if (!name) return res.status(400).json({ error: "name is required" });
    data.name = name;
  }
  if (req.body?.active !== undefined) {
    if (typeof req.body.active !== "boolean") {
      return res.status(400).json({ error: "active must be true or false" });
    }
    data.active = req.body.active;
  }
  if (Object.keys(data).length === 0) {
    return res.status(400).json({ error: "name or active is required" });
  }

  try {
    const updated = await prisma.report_templates.update({
      where: { id },
      data,
    });
    return res.json(publicReportTemplate(updated));
  } catch (err) {
    if (err?.code === "P2025") {
      return res.status(404).json({ error: "Report template not found" });
    }
    if (err?.code === "P2002") {
      return res.status(400).json({
        error: "A report template with this name already exists",
      });
    }
    return res.status(500).json({
      error: "Failed to update report template",
      detail: prismaErrorDetail(err),
    });
  }
});

router.delete("/:id", authorize("sample_checkin"), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: "Invalid id" });
  }

  try {
    const existing = await prisma.report_templates.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ error: "Report template not found" });
    }
    await prisma.report_templates.delete({ where: { id } });
    await unlinkIfExists(resolveReportTemplatePath(existing));
    return res.json({ message: "Deleted" });
  } catch (err) {
    return sendDeleteErrorResponse(res, err, {
      notFoundLabel: "Report template",
      inUseName: "report template",
      fallbackError: "Failed to delete report template",
    });
  }
});

module.exports = router;
