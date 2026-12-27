-- Keep the oldest catalog row when the same upload file name was added more than once.
DELETE FROM "report_templates" a
USING "report_templates" b
WHERE a."original_file_name" = b."original_file_name"
  AND a."id" > b."id";

CREATE UNIQUE INDEX "report_templates_original_file_name_key"
ON "report_templates"("original_file_name");