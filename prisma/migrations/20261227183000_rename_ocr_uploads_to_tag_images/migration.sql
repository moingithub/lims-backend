-- Rewrite stored tag-image URLs after renaming uploads/ocr to uploads/tag_images.
UPDATE "sample_checkin"
SET "scanned_tag_image" = REPLACE("scanned_tag_image", '/uploads/ocr/', '/uploads/tag_images/')
WHERE "scanned_tag_image" LIKE '%/uploads/ocr/%';

UPDATE "sample_checkin"
SET "scanned_tag_image" = REPLACE("scanned_tag_image", '\uploads\ocr\', '\uploads\tag_images\')
WHERE "scanned_tag_image" LIKE '%\uploads\ocr\%';
