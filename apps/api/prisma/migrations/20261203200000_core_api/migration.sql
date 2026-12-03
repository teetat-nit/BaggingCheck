-- BagCheck M3: core API support.

-- Presign rate limit (spec section 5: 30 per user per minute) counts a user's recent photo
-- rows; this keeps that count an index range scan as photo volume grows.
CREATE INDEX "photo_uploaded_by_created_at_idx" ON "photo" ("uploaded_by", "created_at");
