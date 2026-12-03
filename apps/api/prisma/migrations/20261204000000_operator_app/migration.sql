-- BagCheck M4: operator app support.

-- GET /me/recent (spec section 5) lists a user's last 20 saves, newest first; this keeps it
-- an index scan at the section 8 volume target instead of a scan of every version.
CREATE INDEX "version_created_by_created_at_idx" ON "version" ("created_by", "created_at" DESC);
