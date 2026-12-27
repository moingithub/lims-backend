-- =============================================================================
-- MANUAL ONLY — not used by Prisma migrate, seed, deploy, or npm scripts.
-- Location (prisma/scripts/) is intentionally outside prisma/migrations/.
--
-- LIMS: Remove operational / transactional data; keep master/reference tables.
-- Resets identity sequences on truncated tables (RESTART IDENTITY).
--
-- WARNING: Destructive. Take a backup first (e.g. pg_dump).
--
-- Removed:
--   invoice_lines, invoice_headers, sample_checkin, workorder_headers,
--   machine_report_results, analysis_result_metrics, import_machine_reports,
--   cylinder_checkout
--
-- Preserved:
--   users, roles, modules, role_modules, companies, company_areas,
--   company_contacts, cylinders (rows), analysis_pricing, gas_component_master
--
-- Files on disk (uploads/tag_images, import files) are NOT removed by this script.
--
-- How to run (same psql session; both lines required):
--   SET lims.allow_clean_transaction_data = 'yes';
--   \i prisma/scripts/clean-transaction-data.sql
-- Or:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -c "SET lims.allow_clean_transaction_data = 'yes'" \
--     -f prisma/scripts/clean-transaction-data.sql
-- =============================================================================

DO $$
BEGIN
  IF COALESCE(current_setting('lims.allow_clean_transaction_data', true), '') <> 'yes' THEN
    RAISE EXCEPTION
      'Aborted: manual script only. In this session run: SET lims.allow_clean_transaction_data = ''yes''; then run this file again.';
  END IF;
END $$;

BEGIN;

TRUNCATE TABLE
  "invoice_lines",
  "invoice_headers",
  "sample_checkin",
  "workorder_headers",
  "machine_report_results",
  "analysis_result_metrics",
  "import_machine_reports",
  "cylinder_checkout"
RESTART IDENTITY;

UPDATE "cylinders"
SET "status" = 'Clean Cylinder',
    "updated_at" = NOW();

COMMIT;

-- Quick sanity check (run separately if desired):
-- SELECT 'sample_checkin' AS t, COUNT(*) FROM "sample_checkin"
-- UNION ALL SELECT 'invoice_headers', COUNT(*) FROM "invoice_headers"
-- UNION ALL SELECT 'users', COUNT(*) FROM "users"
-- UNION ALL SELECT 'companies', COUNT(*) FROM "companies";