-- DropIndex
DROP INDEX "report_templates_storage_kind_stored_file_name_key";

-- AlterTable
ALTER TABLE "report_templates" DROP COLUMN "storage_kind";

-- CreateIndex
CREATE UNIQUE INDEX "report_templates_stored_file_name_key" ON "report_templates"("stored_file_name");
