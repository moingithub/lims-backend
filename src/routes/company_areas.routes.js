const express = require("express");
const {
  prisma,
  prismaErrorDetail,
  resourceInUseDeleteMessage,
  sendDeleteErrorResponse,
} = require("../lib/common");
const authorize = require("../middleware/authorize");

const router = express.Router();

async function isCompanyAreaInUse(areaId) {
  const [checkinCount, contactCount] = await Promise.all([
    prisma.sample_checkin.count({ where: { area_id: areaId } }),
    prisma.company_contacts.count({ where: { company_area_id: areaId } }),
  ]);
  return checkinCount > 0 || contactCount > 0;
}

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

// List company areas
router.get("/", async (req, res) => {
  try {
    const where = {};
    if (isCustomerWithCompany(req)) {
      where.company_id = Number(req.user.company_id);
    }
    const rows = await prisma.company_areas.findMany({
      where,
      orderBy: [{ company: { name: "asc" } }, { area: "asc" }, { id: "asc" }],
      include: {
        company: {
          select: { code: true, name: true },
        },
      },
    });
    const list = rows.map(({ company, ...area }) => ({
      ...area,
      company_code: company?.code ?? null,
      company_name: company?.name ?? null,
    }));
    return res.json(list);
  } catch (err) {
    return res.status(500).json({ error: "Failed to fetch company areas" });
  }
});

// Get company area by id
router.get("/:id", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0)
    return res.status(400).json({ error: "Invalid id" });

  try {
    const item = await prisma.company_areas.findUnique({ where: { id } });
    if (!item) return res.status(404).json({ error: "Company area not found" });

    if (isCustomerWithCompany(req)) {
      if (Number(item.company_id) !== Number(req.user.company_id)) {
        return res.status(403).json({ error: "Forbidden" });
      }
    }

    return res.json(item);
  } catch (err) {
    return res.status(500).json({ error: "Failed to fetch company area" });
  }
});

// Create company area
router.post("/", authorize("company_areas"), async (req, res) => {
  try {
    if (!req.user || !req.user.userId) {
      return res.status(401).json({ error: "Login required" });
    }
    const {
      company_id,
      area,
      description,
      gl_code,
      pay_key,
      po,
      authorized_by,
      cost_code,
      active,
    } = req.body || {};

    if (!area) {
      return res.status(400).json({ error: "Area is required" });
    }

    let companyIdToUse = company_id;
    if (isCustomerWithCompany(req)) {
      companyIdToUse = Number(req.user.company_id);
    }

    if (companyIdToUse == null) {
      return res.status(400).json({ error: "company_id is required" });
    }

    const companyId = Number(companyIdToUse);
    if (!Number.isInteger(companyId) || companyId <= 0)
      return res.status(400).json({ error: "Invalid company_id" });

    // Ensure company exists
    const company = await prisma.companies.findUnique({
      where: { id: companyId },
    });
    if (!company)
      return res.status(400).json({ error: "company_id does not exist" });

    const created = await prisma.company_areas.create({
      data: {
        company: { connect: { id: companyId } },
        area,
        description: description ?? null,
        gl_code:
          gl_code != null && gl_code !== "" ? String(gl_code).trim() : null,
        pay_key:
          pay_key != null && pay_key !== "" ? String(pay_key).trim() : null,
        po: po != null && po !== "" ? String(po).trim() : null,
        authorized_by:
          authorized_by != null && authorized_by !== ""
            ? String(authorized_by).trim()
            : null,
        cost_code:
          cost_code != null && cost_code !== ""
            ? String(cost_code).trim()
            : null,
        active: typeof active === "boolean" ? active : true,
        created_by:
          req.user && req.user.userId
            ? { connect: { id: Number(req.user.userId) } }
            : undefined,
      },
    });

    return res.status(201).json(created);
  } catch (err) {
    if (err && err.code === "P2002") {
      return res
        .status(400)
        .json({ error: "Area already exists for this company" });
    }
    if (err && err.code === "P2003") {
      const detail = prismaErrorDetail(err);
      return res
        .status(400)
        .json({ error: detail || "Invalid reference to related record" });
    }
    if (err && err.code === "P2011") {
      const detail = prismaErrorDetail(err);
      return res
        .status(400)
        .json({ error: detail || "Null constraint violated on a field" });
    }
    const detail = prismaErrorDetail(err);
    if (detail) return res.status(400).json({ error: detail });
    return res.status(500).json({ error: "Failed to create company area" });
  }
});

// Update company area
router.put("/:id", authorize("company_areas"), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0)
    return res.status(400).json({ error: "Invalid id" });

  try {
    const existing = await prisma.company_areas.findUnique({ where: { id } });
    if (!existing)
      return res.status(404).json({ error: "Company area not found" });

    if (isCustomerWithCompany(req)) {
      if (Number(existing.company_id) !== Number(req.user.company_id)) {
        return res.status(403).json({ error: "Forbidden" });
      }
    }

    const {
      company_id,
      area,
      description,
      gl_code,
      pay_key,
      po,
      authorized_by,
      cost_code,
      active,
    } = req.body || {};

    // If changing company_id, validate
    if (company_id !== undefined && company_id !== null) {
      const newCompanyId = Number(company_id);
      if (!Number.isInteger(newCompanyId) || newCompanyId <= 0)
        return res.status(400).json({ error: "Invalid company_id" });
      if (isCustomerWithCompany(req)) {
        if (Number(req.user.company_id) !== newCompanyId) {
          return res
            .status(403)
            .json({ error: "Forbidden to change to another company" });
        }
      }
      const company = await prisma.companies.findUnique({
        where: { id: newCompanyId },
      });
      if (!company)
        return res.status(400).json({ error: "company_id does not exist" });
    }

    const updated = await prisma.company_areas.update({
      where: { id },
      data: {
        ...(company_id !== undefined
          ? { company: { connect: { id: Number(company_id) } } }
          : {}),
        ...(area !== undefined ? { area } : {}),
        ...(description !== undefined ? { description } : {}),
        ...(gl_code !== undefined
          ? {
              gl_code:
                gl_code == null || gl_code === ""
                  ? null
                  : String(gl_code).trim(),
            }
          : {}),
        ...(pay_key !== undefined
          ? {
              pay_key:
                pay_key == null || pay_key === ""
                  ? null
                  : String(pay_key).trim(),
            }
          : {}),
        ...(po !== undefined
          ? {
              po: po == null || po === "" ? null : String(po).trim(),
            }
          : {}),
        ...(authorized_by !== undefined
          ? {
              authorized_by:
                authorized_by == null || authorized_by === ""
                  ? null
                  : String(authorized_by).trim(),
            }
          : {}),
        ...(cost_code !== undefined
          ? {
              cost_code:
                cost_code == null || cost_code === ""
                  ? null
                  : String(cost_code).trim(),
            }
          : {}),
        ...(active !== undefined ? { active: Boolean(active) } : {}),
      },
    });

    return res.json(updated);
  } catch (err) {
    if (err && err.code === "P2002") {
      return res
        .status(400)
        .json({ error: "Area already exists for this company" });
    }
    if (err && err.code === "P2003") {
      const detail = prismaErrorDetail(err);
      return res
        .status(400)
        .json({ error: detail || "Invalid reference to related record" });
    }
    if (err && err.code === "P2025")
      return res.status(404).json({ error: "Company area not found" });
    if (err && err.code === "P2011") {
      const detail = prismaErrorDetail(err);
      return res
        .status(400)
        .json({ error: detail || "Null constraint violated on a field" });
    }
    const detail = prismaErrorDetail(err);
    if (detail) return res.status(400).json({ error: detail });
    return res.status(500).json({ error: "Failed to update company area" });
  }
});

// Delete company area
router.delete("/:id", authorize("company_areas"), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0)
    return res.status(400).json({ error: "Invalid id" });

  try {
    const existing = await prisma.company_areas.findUnique({ where: { id } });
    if (!existing)
      return res.status(404).json({ error: "Company area not found" });

    if (isCustomerWithCompany(req)) {
      if (Number(existing.company_id) !== Number(req.user.company_id)) {
        return res.status(403).json({ error: "Forbidden" });
      }
    }

    if (await isCompanyAreaInUse(id)) {
      return res.status(409).json({
        error: resourceInUseDeleteMessage("company area"),
      });
    }

    await prisma.company_areas.delete({ where: { id } });
    return res.json({ message: "Company area deleted" });
  } catch (err) {
    return sendDeleteErrorResponse(res, err, {
      notFoundLabel: "Company area",
      inUseName: "company area",
      fallbackError: "Failed to delete company area",
    });
  }
});

module.exports = router;
