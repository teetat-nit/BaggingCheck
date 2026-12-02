-- BagCheck: local login + pluggable identity providers (ADR-009).
-- DDL below the "generated" markers comes from `prisma migrate diff`; order was changed so that
-- existing Entra object ids are copied to user_identity before app_user.entra_oid is dropped.

-- ---------------------------------------------------------------------------------------
-- 1. New types and tables (generated)
-- ---------------------------------------------------------------------------------------
CREATE TYPE "app_role" AS ENUM ('Operator', 'Supervisor', 'AreaAdmin', 'QaCs');

CREATE TABLE "user_identity" (
    "provider" VARCHAR(32) NOT NULL,
    "subject" VARCHAR(255) NOT NULL,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_identity_pkey" PRIMARY KEY ("provider","subject")
);

CREATE TABLE "local_credential" (
    "user_id" UUID NOT NULL,
    "username" VARCHAR(64) NOT NULL,
    "password_hash" VARCHAR(255) NOT NULL,
    "password_updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "failed_attempts" SMALLINT NOT NULL DEFAULT 0,
    "locked_until" TIMESTAMPTZ(6),
    "must_change_password" BOOLEAN NOT NULL DEFAULT true,
    "last_login_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "local_credential_pkey" PRIMARY KEY ("user_id")
);

CREATE TABLE "auth_session" (
    "id" UUID NOT NULL DEFAULT uuid_generate_v7(),
    "user_id" UUID NOT NULL,
    "provider" VARCHAR(32) NOT NULL DEFAULT 'local'::character varying,
    "refresh_hash" CHAR(64) NOT NULL,
    "previous_refresh_hash" CHAR(64),
    "rotated_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_used_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "revoke_reason" VARCHAR(20),

    CONSTRAINT "auth_session_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "user_app_role" (
    "user_id" UUID NOT NULL,
    "role" "app_role" NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_app_role_pkey" PRIMARY KEY ("user_id","role")
);

CREATE INDEX "user_identity_user_id_idx" ON "user_identity"("user_id");
CREATE UNIQUE INDEX "local_credential_username_key" ON "local_credential"("username");
CREATE INDEX "auth_session_user_id_idx" ON "auth_session"("user_id");
CREATE INDEX "auth_session_expires_at_idx" ON "auth_session"("expires_at");

ALTER TABLE "user_identity" ADD CONSTRAINT "user_identity_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "local_credential" ADD CONSTRAINT "local_credential_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "auth_session" ADD CONSTRAINT "auth_session_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "user_app_role" ADD CONSTRAINT "user_app_role_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------------------
-- 2. Expand/contract: keep any existing Entra links, then drop the provider-specific column
-- ---------------------------------------------------------------------------------------
INSERT INTO "user_identity" ("provider", "subject", "user_id", "created_at")
SELECT 'entra', lower("entra_oid"::text), "id", "created_at" FROM "app_user";

DROP INDEX "app_user_entra_oid_key";
ALTER TABLE "app_user" DROP COLUMN "entra_oid",
ADD COLUMN     "is_active" BOOLEAN NOT NULL DEFAULT true;

-- ---------------------------------------------------------------------------------------
-- 3. CHECK constraints (hand-written)
-- ---------------------------------------------------------------------------------------
ALTER TABLE user_identity
  ADD CONSTRAINT user_identity_provider_format CHECK (provider ~ '^[a-z][a-z0-9-]{1,31}$'),
  ADD CONSTRAINT user_identity_subject_not_blank CHECK (length(btrim(subject)) > 0);

ALTER TABLE local_credential
  -- Lower-case login ids only; stops look-alike duplicates such as "SB.Op" vs "sb.op".
  ADD CONSTRAINT local_credential_username_format CHECK (username ~ '^[a-z0-9][a-z0-9._-]{2,63}$'),
  ADD CONSTRAINT local_credential_hash_format CHECK (password_hash LIKE '$scrypt$%'),
  ADD CONSTRAINT local_credential_failed_attempts_range CHECK (failed_attempts BETWEEN 0 AND 1000);

ALTER TABLE auth_session
  ADD CONSTRAINT auth_session_provider_format CHECK (provider ~ '^[a-z][a-z0-9-]{1,31}$'),
  ADD CONSTRAINT auth_session_hash_format CHECK (refresh_hash ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT auth_session_expiry_after_creation CHECK (expires_at > created_at),
  ADD CONSTRAINT auth_session_revoke_reason CHECK (
    revoke_reason IS NULL OR revoke_reason IN ('logout', 'reuse', 'password_change', 'disabled', 'admin'));

-- ---------------------------------------------------------------------------------------
-- 4. Audit: global role grants are permissions (SEC-13). Credentials and sessions are NOT
--    audited by row trigger, so password hashes never land in audit_log.
-- ---------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION audit_row_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_entity_id uuid;
  v_before jsonb;
  v_after jsonb;
BEGIN
  IF TG_OP <> 'INSERT' THEN v_before := to_jsonb(OLD); END IF;
  IF TG_OP <> 'DELETE' THEN v_after := to_jsonb(NEW); END IF;

  IF TG_TABLE_NAME = 'user_area' THEN
    -- Audited under its Area so an Area admin sees one trail per Area.
    v_entity_id := coalesce(v_after ->> 'area_id', v_before ->> 'area_id')::uuid;
  ELSIF TG_TABLE_NAME = 'user_app_role' THEN
    v_entity_id := coalesce(v_after ->> 'user_id', v_before ->> 'user_id')::uuid;
  ELSE
    v_entity_id := coalesce(v_after ->> 'id', v_before ->> 'id')::uuid;
  END IF;

  INSERT INTO audit_log (actor_id, entity, entity_id, action, before, after)
  VALUES (app_current_user_id(), TG_TABLE_NAME, v_entity_id, lower(TG_OP), v_before, v_after);
  RETURN NULL;
END
$$;

CREATE TRIGGER user_app_role_audit AFTER INSERT OR UPDATE OR DELETE ON user_app_role
  FOR EACH ROW EXECUTE FUNCTION audit_row_change();

-- ---------------------------------------------------------------------------------------
-- 5. Least-privilege grants. Column-level, as in ADR-008: server-owned columns keep DB values.
-- ---------------------------------------------------------------------------------------
REVOKE ALL ON user_identity, local_credential, auth_session, user_app_role FROM PUBLIC;

-- app_user: the entra_oid column grants went with the column. Admins may disable users.
GRANT INSERT (id, display_name, email, last_seen_at) ON app_user TO bagcheck_api;
GRANT UPDATE (is_active) ON app_user TO bagcheck_api;

GRANT SELECT ON user_identity TO bagcheck_api;
GRANT INSERT (user_id, provider, subject) ON user_identity TO bagcheck_api;

GRANT SELECT ON local_credential TO bagcheck_api;
GRANT INSERT (user_id, username, password_hash, must_change_password) ON local_credential TO bagcheck_api;
GRANT UPDATE (password_hash, password_updated_at, failed_attempts, locked_until, must_change_password, last_login_at)
  ON local_credential TO bagcheck_api;

GRANT SELECT, DELETE ON auth_session TO bagcheck_api;
GRANT INSERT (id, user_id, provider, refresh_hash, expires_at) ON auth_session TO bagcheck_api;
GRANT UPDATE (refresh_hash, previous_refresh_hash, rotated_at, last_used_at, revoked_at, revoke_reason)
  ON auth_session TO bagcheck_api;

GRANT SELECT, DELETE ON user_app_role TO bagcheck_api;
GRANT INSERT (user_id, role) ON user_app_role TO bagcheck_api;

-- Reporting sees who has which identity/role, never credentials or sessions.
GRANT SELECT ON user_identity, user_app_role TO bagcheck_readonly;
