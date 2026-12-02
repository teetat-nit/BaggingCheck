-- BagCheck M1: domain invariants, least-privilege grants and Row-Level Security.
-- Spec section 1 (invariants), section 4 (DB roles, RLS), section 7 (SEC-03).
--
-- Prerequisite: roles bagcheck_migrator / bagcheck_api / bagcheck_readonly exist
-- (created once per cluster by scripts/db-bootstrap.ts). This migration runs as
-- bagcheck_migrator, which owns every object below. The owner is NOT subject to RLS
-- (no FORCE ROW LEVEL SECURITY), so migrations and the seed script work; the runtime
-- role bagcheck_api is never the owner, so RLS always applies to it.

-- ---------------------------------------------------------------------------------------
-- 1. CHECK constraints (Prisma cannot model these; it also ignores them when diffing)
-- ---------------------------------------------------------------------------------------
ALTER TABLE area
  ADD CONSTRAINT area_code_format CHECK (code ~ '^[A-Z0-9]{2,10}$'),
  ADD CONSTRAINT area_photo_limits CHECK (min_photos >= 0 AND max_photos >= min_photos AND max_photos <= 50),
  ADD CONSTRAINT area_rules_version_positive CHECK (rules_version >= 1);

ALTER TABLE evidence_record
  -- Invariant 1: lot_no is stored normalised (trimmed, upper-case).
  ADD CONSTRAINT evidence_record_lot_no_normalized CHECK (lot_no = upper(btrim(lot_no)) AND length(lot_no) > 0),
  ADD CONSTRAINT evidence_record_current_version_non_negative CHECK (current_version_no >= 0);

ALTER TABLE version
  ADD CONSTRAINT version_no_positive CHECK (version_no >= 1),
  ADD CONSTRAINT version_photo_count_range CHECK (photo_count >= 0 AND photo_count <= 50);

ALTER TABLE photo
  ADD CONSTRAINT photo_content_type_allowed CHECK (content_type IN ('image/jpeg', 'image/webp')),
  ADD CONSTRAINT photo_bytes_range CHECK (bytes > 0 AND bytes <= 2097152),
  ADD CONSTRAINT photo_sha256_base64 CHECK (sha256 ~ '^[A-Za-z0-9+/]{43}=$'),
  ADD CONSTRAINT photo_confirmed_at_matches_status CHECK ((status = 'confirmed') = (confirmed_at IS NOT NULL));

ALTER TABLE version_photo
  ADD CONSTRAINT version_photo_position_non_negative CHECK (position >= 0);

ALTER TABLE audit_log
  ADD CONSTRAINT audit_log_action_allowed CHECK (action IN ('insert', 'update', 'delete'));

-- ---------------------------------------------------------------------------------------
-- 2. Session context. The API sets both with set_config(..., is_local => true) at the start
--    of every transaction (equivalent to SET LOCAL), so values never leak between requests
--    that share a pooled connection. Missing settings fail closed (no user = no Areas).
-- ---------------------------------------------------------------------------------------
CREATE FUNCTION app_current_user_id() RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT nullif(current_setting('app.user_id', true), '')::uuid
$$;

CREATE FUNCTION app_all_areas() RETURNS boolean
LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT coalesce(current_setting('app.all_areas', true), '') = 'true'
$$;

-- Read: any assigned role in the Area, or QA/CS (all Areas, read-only).
CREATE FUNCTION app_can_read_area(p_area_id uuid) RETURNS boolean
LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT app_all_areas()
      OR EXISTS (SELECT 1 FROM user_area ua
                 WHERE ua.user_id = app_current_user_id() AND ua.area_id = p_area_id)
$$;

-- Write evidence: Operator assigned to that Area only. all_areas never grants writes.
CREATE FUNCTION app_can_write_area(p_area_id uuid) RETURNS boolean
LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT EXISTS (SELECT 1 FROM user_area ua
                 WHERE ua.user_id = app_current_user_id()
                   AND ua.area_id = p_area_id
                   AND ua.role = 'operator')
$$;

-- ---------------------------------------------------------------------------------------
-- 3. Append-only tables (invariant 2). Grants already deny UPDATE/DELETE to the API role;
--    these triggers also stop the owner and any future role from rewriting history.
-- ---------------------------------------------------------------------------------------
CREATE FUNCTION forbid_modification() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'table "%" is append-only; % is not allowed', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'integrity_constraint_violation';
END
$$;

CREATE TRIGGER version_append_only BEFORE UPDATE OR DELETE ON version
  FOR EACH ROW EXECUTE FUNCTION forbid_modification();
CREATE TRIGGER version_no_truncate BEFORE TRUNCATE ON version
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_modification();

CREATE TRIGGER version_photo_append_only BEFORE UPDATE OR DELETE ON version_photo
  FOR EACH ROW EXECUTE FUNCTION forbid_modification();
CREATE TRIGGER version_photo_no_truncate BEFORE TRUNCATE ON version_photo
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_modification();

CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION forbid_modification();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_modification();

-- Photo: the only allowed change is pending -> confirmed; confirmed photos are immutable and
-- undeletable. Pending photos may be deleted (24 h cleanup, via purge_stale_pending_photos).
CREATE FUNCTION photo_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'confirmed' THEN
      RAISE EXCEPTION 'confirmed photos are append-only' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status <> 'pending' OR NEW.status <> 'confirmed' THEN
    RAISE EXCEPTION 'photo status may only change pending -> confirmed'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF (NEW.id, NEW.record_id, NEW.s3_key, NEW.sha256, NEW.bytes, NEW.content_type, NEW.width,
      NEW.height, NEW.taken_at, NEW.uploaded_by, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.record_id, OLD.s3_key, OLD.sha256, OLD.bytes, OLD.content_type, OLD.width,
      OLD.height, OLD.taken_at, OLD.uploaded_by, OLD.created_at) THEN
    RAISE EXCEPTION 'only photo.status may change' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  NEW.confirmed_at := now();
  RETURN NEW;
END
$$;

CREATE TRIGGER photo_guard BEFORE UPDATE OR DELETE ON photo
  FOR EACH ROW EXECUTE FUNCTION photo_guard();

-- ---------------------------------------------------------------------------------------
-- 4. evidence_record: Area fixed at creation (invariant 1); version counter only advances
--    by exactly one and only to a version that exists (invariants 2 and 3).
--    SECURITY DEFINER so the lookups are not narrowed by the caller's RLS view.
-- ---------------------------------------------------------------------------------------
CREATE FUNCTION evidence_record_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.current_version_no <> 0 THEN
      RAISE EXCEPTION 'a new evidence_record starts at version 0' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM area a WHERE a.id = NEW.area_id AND a.status = 'active') THEN
      RAISE EXCEPTION 'AREA_RETIRED: area % is not active', NEW.area_id USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'evidence_record rows cannot be deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  IF (NEW.id, NEW.lot_no, NEW.area_id, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.lot_no, OLD.area_id, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'lot_no and area_id are fixed when the record is created'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.current_version_no <> OLD.current_version_no + 1 THEN
    RAISE EXCEPTION 'current_version_no must advance by exactly 1 (% -> %)',
      OLD.current_version_no, NEW.current_version_no USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM version v
                 WHERE v.record_id = NEW.id AND v.version_no = NEW.current_version_no) THEN
    RAISE EXCEPTION 'version % must be inserted before advancing the record', NEW.current_version_no
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER evidence_record_guard BEFORE INSERT OR UPDATE OR DELETE ON evidence_record
  FOR EACH ROW EXECUTE FUNCTION evidence_record_guard();

-- A new version must be exactly current + 1 (invariant 3), and it records the Area rules
-- version in force right now (invariant 6) — taken from the DB, never from the caller.
CREATE FUNCTION version_before_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_current int;
  v_rules int;
BEGIN
  SELECT r.current_version_no, a.rules_version INTO v_current, v_rules
  FROM evidence_record r JOIN area a ON a.id = r.area_id
  WHERE r.id = NEW.record_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'evidence_record % not found', NEW.record_id USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF NEW.version_no <> v_current + 1 THEN
    RAISE EXCEPTION 'VERSION_CONFLICT: expected version %, got %', v_current + 1, NEW.version_no
      USING ERRCODE = 'serialization_failure';
  END IF;
  NEW.area_rules_version := v_rules;
  NEW.created_at := now();
  RETURN NEW;
END
$$;

CREATE TRIGGER version_before_insert BEFORE INSERT ON version
  FOR EACH ROW EXECUTE FUNCTION version_before_insert();
CREATE TRIGGER evidence_record_no_truncate BEFORE TRUNCATE ON evidence_record
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_modification();

-- ---------------------------------------------------------------------------------------
-- 5. Area master (invariants 5 and 6): code locked after first use; delete only when unused
--    (retire otherwise); any rule change bumps rules_version so later saves record which
--    rules they were checked against, and earlier versions are never re-evaluated.
-- ---------------------------------------------------------------------------------------
CREATE FUNCTION area_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF EXISTS (SELECT 1 FROM evidence_record r WHERE r.area_id = OLD.id) THEN
      RAISE EXCEPTION 'area % is in use; retire it instead of deleting', OLD.code
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN OLD;
  END IF;

  IF NEW.id <> OLD.id THEN
    RAISE EXCEPTION 'area id is immutable' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.code <> OLD.code AND EXISTS (SELECT 1 FROM evidence_record r WHERE r.area_id = OLD.id) THEN
    RAISE EXCEPTION 'area code % is locked after first use', OLD.code
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  IF (NEW.min_photos, NEW.max_photos, NEW.reason_required_on_update)
     IS DISTINCT FROM (OLD.min_photos, OLD.max_photos, OLD.reason_required_on_update) THEN
    NEW.rules_version := OLD.rules_version + 1;
  ELSE
    NEW.rules_version := OLD.rules_version;
  END IF;
  NEW.created_at := OLD.created_at;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;

CREATE TRIGGER area_guard BEFORE UPDATE OR DELETE ON area
  FOR EACH ROW EXECUTE FUNCTION area_guard();

-- ---------------------------------------------------------------------------------------
-- 6. Audit log on master data and permissions (SEC-13). Written only by these triggers:
--    the API role has no INSERT on audit_log, so the trail cannot be forged from the app.
-- ---------------------------------------------------------------------------------------
CREATE FUNCTION audit_row_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_entity_id uuid;
  v_before jsonb;
  v_after jsonb;
BEGIN
  IF TG_OP <> 'INSERT' THEN v_before := to_jsonb(OLD); END IF;
  IF TG_OP <> 'DELETE' THEN v_after := to_jsonb(NEW); END IF;

  -- user_area is audited under its Area so an Area admin sees one trail per Area.
  IF TG_TABLE_NAME = 'user_area' THEN
    v_entity_id := coalesce(v_after ->> 'area_id', v_before ->> 'area_id')::uuid;
  ELSE
    v_entity_id := coalesce(v_after ->> 'id', v_before ->> 'id')::uuid;
  END IF;

  INSERT INTO audit_log (actor_id, entity, entity_id, action, before, after)
  VALUES (app_current_user_id(), TG_TABLE_NAME, v_entity_id, lower(TG_OP), v_before, v_after);
  RETURN NULL;
END
$$;

CREATE TRIGGER area_audit AFTER INSERT OR UPDATE OR DELETE ON area
  FOR EACH ROW EXECUTE FUNCTION audit_row_change();
CREATE TRIGGER user_area_audit AFTER INSERT OR UPDATE OR DELETE ON user_area
  FOR EACH ROW EXECUTE FUNCTION audit_row_change();

-- ---------------------------------------------------------------------------------------
-- 7. Pending-photo cleanup (section 5). The API role has no DELETE on photo (test 5), so the
--    daily job calls this narrow function instead. It can only remove pending, unreferenced
--    photos older than 24 h, whatever ids it is given.
-- ---------------------------------------------------------------------------------------
CREATE FUNCTION purge_stale_pending_photos(p_ids uuid[]) RETURNS SETOF uuid
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  DELETE FROM photo p
  WHERE p.id = ANY (p_ids)
    AND p.status = 'pending'
    AND p.created_at < now() - interval '24 hours'
    AND NOT EXISTS (SELECT 1 FROM version_photo vp WHERE vp.photo_id = p.id)
  RETURNING p.id
$$;

REVOKE ALL ON FUNCTION purge_stale_pending_photos(uuid[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION evidence_record_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION version_before_insert() FROM PUBLIC;
REVOKE ALL ON FUNCTION area_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION audit_row_change() FROM PUBLIC;

-- ---------------------------------------------------------------------------------------
-- 8. Least-privilege grants (spec section 4). Deny by default: every new table in a later
--    migration must add its own explicit GRANTs.
-- ---------------------------------------------------------------------------------------
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO bagcheck_api, bagcheck_readonly;

-- bagcheck_api: no DDL, no UPDATE/DELETE on version tables or audit_log.
-- INSERT is column-level: server-owned columns (timestamps, rules_version, current_version_no,
-- photo.status/confirmed_at) always take their DB default, so the app cannot backdate a row
-- or insert a photo directly as 'confirmed' without the S3 checksum check.
GRANT SELECT ON area TO bagcheck_api;
GRANT INSERT (id, code, name_th, name_en, status, min_photos, max_photos, reason_required_on_update)
  ON area TO bagcheck_api;
GRANT UPDATE (code, name_th, name_en, status, min_photos, max_photos, reason_required_on_update)
  ON area TO bagcheck_api;

GRANT SELECT ON app_user TO bagcheck_api;
GRANT INSERT (id, entra_oid, display_name, email, last_seen_at) ON app_user TO bagcheck_api;
GRANT UPDATE (display_name, email, last_seen_at) ON app_user TO bagcheck_api;

GRANT SELECT, DELETE ON user_area TO bagcheck_api;
GRANT INSERT (user_id, area_id, role) ON user_area TO bagcheck_api;

GRANT SELECT ON evidence_record TO bagcheck_api;
GRANT INSERT (id, lot_no, area_id, created_by) ON evidence_record TO bagcheck_api;
GRANT UPDATE (current_version_no) ON evidence_record TO bagcheck_api;

GRANT SELECT ON version TO bagcheck_api;
GRANT INSERT (id, record_id, version_no, photo_count, reason, area_rules_version, created_by)
  ON version TO bagcheck_api;
GRANT SELECT, INSERT ON version_photo TO bagcheck_api;

GRANT SELECT ON photo TO bagcheck_api;
GRANT INSERT (id, record_id, s3_key, sha256, bytes, content_type, width, height, taken_at, uploaded_by)
  ON photo TO bagcheck_api;
GRANT UPDATE (status) ON photo TO bagcheck_api;

GRANT SELECT ON audit_log TO bagcheck_api;

GRANT SELECT, INSERT, DELETE ON idempotency_key TO bagcheck_api;

GRANT EXECUTE ON FUNCTION purge_stale_pending_photos(uuid[]) TO bagcheck_api;

-- bagcheck_readonly: SELECT only, for reporting and the later Fabric feed. No idempotency data.
GRANT SELECT ON area, app_user, user_area, evidence_record, version, photo, version_photo, audit_log
  TO bagcheck_readonly;

-- ---------------------------------------------------------------------------------------
-- 9. Row-Level Security by Area (SEC-03). Defence in depth: the API guards check the Area
--    first; these policies make a missed check return nothing instead of another Area's data.
--    Roles without a policy (anyone except the owner) see no rows at all.
-- ---------------------------------------------------------------------------------------
ALTER TABLE evidence_record ENABLE ROW LEVEL SECURITY;
ALTER TABLE version ENABLE ROW LEVEL SECURITY;
ALTER TABLE photo ENABLE ROW LEVEL SECURITY;
ALTER TABLE version_photo ENABLE ROW LEVEL SECURITY;

-- evidence_record
CREATE POLICY evidence_record_api_select ON evidence_record FOR SELECT TO bagcheck_api
  USING (app_can_read_area(area_id));
CREATE POLICY evidence_record_api_insert ON evidence_record FOR INSERT TO bagcheck_api
  WITH CHECK (app_can_write_area(area_id) AND created_by = app_current_user_id());
CREATE POLICY evidence_record_api_update ON evidence_record FOR UPDATE TO bagcheck_api
  USING (app_can_write_area(area_id))
  WITH CHECK (app_can_write_area(area_id));

-- version
CREATE POLICY version_api_select ON version FOR SELECT TO bagcheck_api
  USING (EXISTS (SELECT 1 FROM evidence_record r
                 WHERE r.id = version.record_id AND app_can_read_area(r.area_id)));
CREATE POLICY version_api_insert ON version FOR INSERT TO bagcheck_api
  WITH CHECK (created_by = app_current_user_id()
              AND EXISTS (SELECT 1 FROM evidence_record r
                          WHERE r.id = version.record_id AND app_can_write_area(r.area_id)));

-- photo
CREATE POLICY photo_api_select ON photo FOR SELECT TO bagcheck_api
  USING (EXISTS (SELECT 1 FROM evidence_record r
                 WHERE r.id = photo.record_id AND app_can_read_area(r.area_id)));
CREATE POLICY photo_api_insert ON photo FOR INSERT TO bagcheck_api
  WITH CHECK (uploaded_by = app_current_user_id()
              AND EXISTS (SELECT 1 FROM evidence_record r
                          WHERE r.id = photo.record_id AND app_can_write_area(r.area_id)));
-- Only the uploader can confirm their own pending photo.
CREATE POLICY photo_api_update ON photo FOR UPDATE TO bagcheck_api
  USING (uploaded_by = app_current_user_id()
         AND EXISTS (SELECT 1 FROM evidence_record r
                     WHERE r.id = photo.record_id AND app_can_write_area(r.area_id)))
  WITH CHECK (uploaded_by = app_current_user_id());

-- version_photo
CREATE POLICY version_photo_api_select ON version_photo FOR SELECT TO bagcheck_api
  USING (EXISTS (SELECT 1 FROM version v JOIN evidence_record r ON r.id = v.record_id
                 WHERE v.id = version_photo.version_id AND app_can_read_area(r.area_id)));
CREATE POLICY version_photo_api_insert ON version_photo FOR INSERT TO bagcheck_api
  WITH CHECK (EXISTS (SELECT 1 FROM version v JOIN evidence_record r ON r.id = v.record_id
                      WHERE v.id = version_photo.version_id AND app_can_write_area(r.area_id)));

-- Read-only reporting role sees everything, but can change nothing (grants are SELECT only).
CREATE POLICY evidence_record_readonly ON evidence_record FOR SELECT TO bagcheck_readonly USING (true);
CREATE POLICY version_readonly ON version FOR SELECT TO bagcheck_readonly USING (true);
CREATE POLICY photo_readonly ON photo FOR SELECT TO bagcheck_readonly USING (true);
CREATE POLICY version_photo_readonly ON version_photo FOR SELECT TO bagcheck_readonly USING (true);
