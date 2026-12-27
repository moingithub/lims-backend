// backend/prisma/seed.js
require("dotenv").config();
const { PrismaClient } = require("@prisma/client");
const { PrismaPg } = require("@prisma/adapter-pg");
const { Pool } = require("pg");
const bcrypt = require("bcrypt");

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({ adapter });

// Defaults requested
const ADMIN_NAME = process.env.ADMIN_NAME || "admin";
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || "admin@lims.com";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "admin123!";
// we'll determine admin role id after upserting roles
const ADMIN_COMPANY_ID = process.env.ADMIN_COMPANY_ID
  ? Number(process.env.ADMIN_COMPANY_ID)
  : null;

// If your schema uses a different field name for roles/modules change these keys.
// e.g., if your roles table uses "role_name" instead of "name", set roleKey = "role_name".
const roleKey = "name";
const moduleKey = "name";

// role descriptions to use when seeding
const roleDescriptions = {
  Admin: "Full System Access",
  Employee: "Lab Operation Access",
  Customer: "Access to their company data",
};

// Canonical list of module names that should exist in the modules table.
// These should align with authorize("<name>") usage in the routers.
const DEFAULT_MODULE_NAMES = [
  "roles",
  "users",
  "modules",
  "companies",
  "role_modules",
  "company_areas",
  "company_contacts",
  "cylinders",
  "analysis_pricing",
  "dashboard",
  "cylinder_checkout",
  "sample_checkin",
  "work_orders",
  "generate_invoice",
  "invoices",
  "cylinder_master",
  "company_master",
  "contacts",
  "gas_component_master",
  "cylinder_inventory",
  "analysis_reports",
  "open_checkouts",
  "role_module",
];

const DEFAULT_GAS_COMPONENTS = [
  {
    component_code: "H2S",
    component_name: "Hydrogen Sulfide",
    chemical_formula: "H2S",
    calculation_formula: null,
    comments: "Measured directly by GC.",
    display_order: 1,
    is_active: true,
    molecular_weight: "34.0809",
    gal_per_lb_mol: null,
    gross_heating_value: "637.1",
    has_gpm: false,
  },
  {
    component_code: "O2",
    component_name: "Oxygen",
    chemical_formula: "O2",
    calculation_formula: null,
    comments: "Measured directly by GC.",
    display_order: 2,
    is_active: true,
    molecular_weight: "31.9988",
    gal_per_lb_mol: null,
    gross_heating_value: "0",
    has_gpm: false,
  },
  {
    component_code: "N2",
    component_name: "Nitrogen",
    chemical_formula: "N2",
    calculation_formula: null,
    comments: "Measured directly by GC.",
    display_order: 3,
    is_active: true,
    molecular_weight: "28.0135",
    gal_per_lb_mol: null,
    gross_heating_value: "0",
    has_gpm: false,
  },
  {
    component_code: "C1",
    component_name: "Methane",
    chemical_formula: "CH4",
    calculation_formula: null,
    comments: "Primary constituent of natural gas.",
    display_order: 4,
    is_active: true,
    molecular_weight: "16.0425",
    gal_per_lb_mol: null,
    gross_heating_value: "1010.0",
    has_gpm: false,
  },
  {
    component_code: "CO2",
    component_name: "Carbon Dioxide",
    chemical_formula: "CO2",
    calculation_formula: null,
    comments: "Measured directly by GC.",
    display_order: 5,
    is_active: true,
    molecular_weight: "44.01",
    gal_per_lb_mol: null,
    gross_heating_value: "0",
    has_gpm: false,
  },
  {
    component_code: "C2",
    component_name: "Ethane",
    chemical_formula: "C2H6",
    calculation_formula: null,
    comments: "Measured directly by GC.",
    display_order: 6,
    is_active: true,
    molecular_weight: "30.07",
    gal_per_lb_mol: "10.1259",
    gross_heating_value: "1769.7",
    has_gpm: true,
  },
  {
    component_code: "C3",
    component_name: "Propane",
    chemical_formula: "C3H8",
    calculation_formula: null,
    comments: "Measured directly by GC.",
    display_order: 7,
    is_active: true,
    molecular_weight: "44.097",
    gal_per_lb_mol: "10.4327",
    gross_heating_value: "2516.1",
    has_gpm: true,
  },
  {
    component_code: "IC4",
    component_name: "Isobutane",
    chemical_formula: "C4H10",
    calculation_formula: null,
    comments: "Branched butane isomer.",
    display_order: 8,
    is_active: true,
    molecular_weight: "58.123",
    gal_per_lb_mol: "12.3859",
    gross_heating_value: "3251.9",
    has_gpm: true,
  },
  {
    component_code: "NC4",
    component_name: "Normal Butane",
    chemical_formula: "C4H10",
    calculation_formula: null,
    comments: "Straight-chain butane.",
    display_order: 9,
    is_active: true,
    molecular_weight: "58.123",
    gal_per_lb_mol: "11.9371",
    gross_heating_value: "3261.5",
    has_gpm: true,
  },
  {
    component_code: "IC5",
    component_name: "Isopentane",
    chemical_formula: "C5H12",
    calculation_formula: null,
    comments: "Branched pentane isomer.",
    display_order: 10,
    is_active: true,
    molecular_weight: "72.15",
    gal_per_lb_mol: "13.8595",
    gross_heating_value: "4000.9",
    has_gpm: true,
  },
  {
    component_code: "NC5",
    component_name: "Normal Pentane",
    chemical_formula: "C5H12",
    calculation_formula: null,
    comments: "Straight-chain pentane.",
    display_order: 11,
    is_active: true,
    molecular_weight: "72.15",
    gal_per_lb_mol: "13.713",
    gross_heating_value: "4008.7",
    has_gpm: true,
  },
  {
    component_code: "C6+",
    component_name: "Hexanes+",
    chemical_formula: "C6+",
    calculation_formula: null,
    comments: "Aggregate of C6 and heavier hydrocarbons.",
    display_order: 12,
    is_active: true,
    molecular_weight: "86.178",
    gal_per_lb_mol: "16.392",
    gross_heating_value: "4752.0",
    has_gpm: true,
  },
];

async function seedGasComponents() {
  for (const component of DEFAULT_GAS_COMPONENTS) {
    await prisma.gas_component_master.upsert({
      where: { component_code: component.component_code },
      create: component,
      update: {
        component_name: component.component_name,
        chemical_formula: component.chemical_formula,
        calculation_formula: component.calculation_formula,
        comments: component.comments,
        display_order: component.display_order,
        is_active: component.is_active,
        molecular_weight: component.molecular_weight,
        gal_per_lb_mol: component.gal_per_lb_mol,
        gross_heating_value: component.gross_heating_value,
        has_gpm: component.has_gpm,
      },
    });
  }
}

async function upsertRole(roleName) {
  // Use upsert by unique field - ensure the DB has a unique constraint on the chosen key.
  const where = {};
  where[roleKey] = roleName;

  const create = {
    [roleKey]: roleName,
    description: roleDescriptions[roleName] || "Default auto-created role",
    active: true,
  };
  // update does nothing if it already exists
  const update = {};

  return prisma.roles.upsert({
    where,
    create,
    update,
  });
}

async function upsertRoles(names) {
  const results = [];
  for (const n of names) {
    const r = await upsertRole(n);
    results.push(r);
  }
  return results;
}

async function upsertAdminUser(roleId, companyId = null) {
  const hashed = await bcrypt.hash(ADMIN_PASSWORD, 10);
  const companyPart = companyId ? { company_id: companyId } : {};
  console.log("Seeding admin with company_id:", companyId);
  return prisma.users.upsert({
    where: { email: ADMIN_EMAIL },
    update: {
      name: ADMIN_NAME,
      password: hashed,
      role_id: roleId,
      active: true,
      ...companyPart,
    },
    create: {
      name: ADMIN_NAME,
      email: ADMIN_EMAIL,
      password: hashed,
      role_id: roleId,
      active: true,
      ...companyPart,
    },
  });
}

async function getOrCreateDefaultCompany() {
  const code = process.env.DEFAULT_COMPANY_CODE || "DEFAULT";
  const name = process.env.DEFAULT_COMPANY_NAME || "Default Company";
  const phone = process.env.DEFAULT_COMPANY_PHONE || "";
  const billing_address = process.env.DEFAULT_COMPANY_BILLING_ADDRESS || "";
  const where = { code };
  return prisma.companies.upsert({
    where,
    create: {
      code,
      name,
      phone,
      email: "",
      billing_address,
      active: true,
    },
    update: {},
  });
}

async function ensureAdminHasAllModules(roleId, createdByUserId) {
  const modules = await prisma.modules.findMany();
  for (const m of modules) {
    // find existing mapping
    const existing = await prisma.role_modules.findFirst({
      where: { role_id: roleId, module_id: m.id },
    });
    if (!existing) {
      await prisma.role_modules.create({
        data: {
          role: { connect: { id: roleId } },
          module: { connect: { id: m.id } },
          active: true,
          created_by: { connect: { id: createdByUserId } },
        },
      });
    }
  }
}

async function createDefaultModulesIfEmpty(createdByUserId = 1) {
  // Always ensure the canonical set of modules exists; upsert keeps this idempotent
  for (const n of DEFAULT_MODULE_NAMES) {
    const where = {};
    where[moduleKey] = n;
    await prisma.modules.upsert({
      where,
      create: {
        [moduleKey]: n,
        description: n,
        created_by: { connect: { id: createdByUserId } },
        active: true,
      },
      update: {},
    });
  }
}

async function main() {
  if (
    process.env.NODE_ENV === "production" &&
    !String(process.env.ADMIN_PASSWORD || "").trim()
  ) {
    console.error(
      "Refusing to seed in production without a non-empty ADMIN_PASSWORD.",
    );
    process.exit(1);
  }

  console.log("Seeding database with default admin user...");

  // ensure the three fixed roles exist
  const fixedRoles = ["Admin", "Employee", "Customer"];
  const roles = await upsertRoles(fixedRoles);

  // find admin role id (case-insensitive match)
  const adminRole = roles.find((r) => String(r.name).toLowerCase() === "admin");
  const roleId = adminRole ? adminRole.id : roles[0].id;

  // ensure admin user exists with specified defaults
  let companyId = ADMIN_COMPANY_ID;
  if (!companyId) {
    const company = await getOrCreateDefaultCompany();
    companyId = company.id;
  } else {
    const existing = await prisma.companies.findUnique({
      where: { id: companyId },
    });
    if (!existing) {
      console.warn(
        `ADMIN_COMPANY_ID=${companyId} was provided but no company found; creating default company instead.`,
      );
      const company = await getOrCreateDefaultCompany();
      companyId = company.id;
    }
  }

  const adminUser = await upsertAdminUser(roleId, companyId);

  // seed modules using the real admin id as created_by
  await createDefaultModulesIfEmpty(adminUser.id);

  // ensure role_modules mapping for admin role (grant admin all modules)
  await ensureAdminHasAllModules(roleId, adminUser.id);

  // --- Seed initial records for newly created models ---
  // company_areas (unique: company_id + area)
  try {
    const defaultArea = await prisma.company_areas.findFirst({
      where: { company_id: companyId, area: "HQ" },
    });
    if (!defaultArea) {
      await prisma.company_areas.create({
        data: {
          company: { connect: { id: companyId } },
          area: "HQ",
          description: "Headquarters",
          po: "PO-DEFAULT",
          authorized_by: "Admin",
          cost_code: "CC-DEFAULT",
          active: true,
          created_by: { connect: { id: adminUser.id } },
        },
      });
    }
  } catch (e) {
    console.warn("Seed: company_areas skipped:", e?.message || e);
  }

  // company_contacts (unique: company_id + name)
  try {
    const existingContact = await prisma.company_contacts.findFirst({
      where: { company_id: companyId, name: "John Doe" },
    });
    if (!existingContact) {
      await prisma.company_contacts.create({
        data: {
          company: { connect: { id: companyId } },
          name: "John Doe",
          phone: "+1-555-0001",
          email: "john.doe@example.com",
          active: true,
          created_by: { connect: { id: adminUser.id } },
        },
      });
    }
  } catch (e) {
    console.warn("Seed: company_contacts skipped:", e?.message || e);
  }

  // cylinders (unique: cylinder_number)
  try {
    await prisma.cylinders.upsert({
      where: { cylinder_number: "30001" },
      create: {
        cylinder_number: "30001",
        // per additional-db-scripts.sql: cylinder_type IN ('Gas','Liquid')
        cylinder_type: "Gas",
        track_inventory: true,
        // per additional-db-scripts.sql: status IN ('Clean Cylinder','Checked Out','Checked In')
        status: "Clean Cylinder",
        active: true,
        created_by: { connect: { id: adminUser.id } },
      },
      update: {},
    });
  } catch (e) {
    console.warn("Seed: cylinders skipped:", e?.message || e);
  }

  // analysis_pricing (unique: analysis_type)
  try {
    await prisma.analysis_pricing.upsert({
      where: { analysis_type: "Water Hardness" },
      create: {
        analysis_type: "Water Hardness",
        description: "Standard water hardness analysis",
        standard_rate: "100.00",
        rushed_rate: "150.00",
        sample_fee: "25.00",
        active: true,
        created_by: { connect: { id: adminUser.id } },
      },
      update: {},
    });
  } catch (e) {
    console.warn("Seed: analysis_pricing skipped:", e?.message || e);
  }

  // gas_component_master (unique: component_code)
  try {
    await seedGasComponents();
  } catch (e) {
    console.warn("Seed: gas_component_master skipped:", e?.message || e);
  }

  console.log("Seeding complete.");
  console.log(`Admin user: ${ADMIN_EMAIL}`);
  console.log(
    "Remember to change the default password or set ADMIN_PASSWORD via env.",
  );
}

main()
  .catch((e) => {
    console.error("Seed error:", e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
