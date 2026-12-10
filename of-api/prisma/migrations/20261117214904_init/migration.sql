-- CreateEnum
CREATE TYPE "ThirdPartyStatus" AS ENUM ('PENDING', 'ENABLED', 'SUSPENDED', 'REVOKED');

-- CreateEnum
CREATE TYPE "ApplicationStatus" AS ENUM ('ACTIVE', 'DISABLED');

-- CreateEnum
CREATE TYPE "ConsentStatus" AS ENUM ('REQUESTED', 'ACTIVE', 'REJECTED', 'REVOKED', 'EXPIRED', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "ConsentChannel" AS ENUM ('MODULE_WEB', 'ENTITY_CHANNEL');

-- CreateEnum
CREATE TYPE "AccessOutcome" AS ENUM ('ALLOWED', 'DENIED');

-- CreateTable
CREATE TABLE "third_parties" (
    "id" UUID NOT NULL,
    "legal_name" TEXT NOT NULL,
    "tax_id" TEXT NOT NULL,
    "contact_email" TEXT NOT NULL,
    "status" "ThirdPartyStatus" NOT NULL DEFAULT 'PENDING',
    "status_reason" TEXT,
    "status_changed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "third_parties_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "third_party_status_changes" (
    "id" UUID NOT NULL,
    "third_party_id" UUID NOT NULL,
    "from_status" "ThirdPartyStatus",
    "to_status" "ThirdPartyStatus" NOT NULL,
    "reason" TEXT,
    "actor" TEXT NOT NULL,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "third_party_status_changes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "applications" (
    "id" UUID NOT NULL,
    "third_party_id" UUID NOT NULL,
    "client_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" "ApplicationStatus" NOT NULL DEFAULT 'ACTIVE',
    "redirect_uris" TEXT[],
    "grant_types" TEXT[],
    "scope" TEXT NOT NULL,
    "jwks" JSONB,
    "jwks_uri" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "applications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consents" (
    "id" UUID NOT NULL,
    "subject_id" TEXT NOT NULL,
    "third_party_id" UUID NOT NULL,
    "application_id" UUID,
    "purpose" TEXT NOT NULL,
    "purpose_description" TEXT NOT NULL,
    "data_categories" TEXT[],
    "valid_from" TIMESTAMPTZ(3),
    "valid_until" TIMESTAMPTZ(3) NOT NULL,
    "status" "ConsentStatus" NOT NULL DEFAULT 'REQUESTED',
    "status_changed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "authorization_details" JSONB NOT NULL,
    "grant_id" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "consents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consent_evidence" (
    "consent_id" UUID NOT NULL,
    "captured_at" TIMESTAMPTZ(3) NOT NULL,
    "channel" "ConsentChannel" NOT NULL,
    "terms_version" TEXT NOT NULL,
    "presented" JSONB NOT NULL,
    "session_reference" TEXT,
    "user_agent" TEXT,
    "ip_address" TEXT,

    CONSTRAINT "consent_evidence_pkey" PRIMARY KEY ("consent_id")
);

-- CreateTable
CREATE TABLE "consent_status_changes" (
    "id" UUID NOT NULL,
    "consent_id" UUID NOT NULL,
    "from_status" "ConsentStatus",
    "to_status" "ConsentStatus" NOT NULL,
    "reason" TEXT,
    "actor" TEXT NOT NULL,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "consent_status_changes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "access_log" (
    "sequence" BIGSERIAL NOT NULL,
    "id" UUID NOT NULL,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "event_type" TEXT NOT NULL,
    "outcome" "AccessOutcome" NOT NULL,
    "third_party_id" UUID,
    "client_id" TEXT,
    "consent_id" UUID,
    "subject_id" TEXT,
    "resource" TEXT,
    "data_categories" TEXT[],
    "reason" TEXT,
    "request_id" TEXT,
    "details" JSONB,
    "previous_hash" TEXT,
    "hash" TEXT,

    CONSTRAINT "access_log_pkey" PRIMARY KEY ("sequence")
);

-- CreateTable
CREATE TABLE "oidc_payloads" (
    "type" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "grant_id" TEXT,
    "user_code" TEXT,
    "uid" TEXT,
    "client_id" TEXT,
    "expires_at" TIMESTAMPTZ(3),
    "consumed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "oidc_payloads_pkey" PRIMARY KEY ("type","id")
);

-- CreateIndex
CREATE UNIQUE INDEX "third_parties_tax_id_key" ON "third_parties"("tax_id");

-- CreateIndex
CREATE INDEX "third_parties_status_idx" ON "third_parties"("status");

-- CreateIndex
CREATE INDEX "third_party_status_changes_third_party_id_occurred_at_idx" ON "third_party_status_changes"("third_party_id", "occurred_at");

-- CreateIndex
CREATE UNIQUE INDEX "applications_client_id_key" ON "applications"("client_id");

-- CreateIndex
CREATE INDEX "applications_third_party_id_idx" ON "applications"("third_party_id");

-- CreateIndex
CREATE UNIQUE INDEX "consents_grant_id_key" ON "consents"("grant_id");

-- CreateIndex
CREATE INDEX "consents_subject_id_status_idx" ON "consents"("subject_id", "status");

-- CreateIndex
CREATE INDEX "consents_third_party_id_status_idx" ON "consents"("third_party_id", "status");

-- CreateIndex
CREATE INDEX "consents_status_valid_until_idx" ON "consents"("status", "valid_until");

-- CreateIndex
CREATE INDEX "consent_status_changes_consent_id_occurred_at_idx" ON "consent_status_changes"("consent_id", "occurred_at");

-- CreateIndex
CREATE UNIQUE INDEX "access_log_id_key" ON "access_log"("id");

-- CreateIndex
CREATE UNIQUE INDEX "access_log_hash_key" ON "access_log"("hash");

-- CreateIndex
CREATE INDEX "access_log_consent_id_idx" ON "access_log"("consent_id");

-- CreateIndex
CREATE INDEX "access_log_third_party_id_occurred_at_idx" ON "access_log"("third_party_id", "occurred_at");

-- CreateIndex
CREATE INDEX "access_log_subject_id_occurred_at_idx" ON "access_log"("subject_id", "occurred_at");

-- CreateIndex
CREATE INDEX "oidc_payloads_grant_id_idx" ON "oidc_payloads"("grant_id");

-- CreateIndex
CREATE INDEX "oidc_payloads_uid_idx" ON "oidc_payloads"("uid");

-- CreateIndex
CREATE INDEX "oidc_payloads_user_code_idx" ON "oidc_payloads"("user_code");

-- CreateIndex
CREATE INDEX "oidc_payloads_client_id_idx" ON "oidc_payloads"("client_id");

-- CreateIndex
CREATE INDEX "oidc_payloads_expires_at_idx" ON "oidc_payloads"("expires_at");

-- AddForeignKey
ALTER TABLE "third_party_status_changes" ADD CONSTRAINT "third_party_status_changes_third_party_id_fkey" FOREIGN KEY ("third_party_id") REFERENCES "third_parties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "applications" ADD CONSTRAINT "applications_third_party_id_fkey" FOREIGN KEY ("third_party_id") REFERENCES "third_parties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consents" ADD CONSTRAINT "consents_third_party_id_fkey" FOREIGN KEY ("third_party_id") REFERENCES "third_parties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consents" ADD CONSTRAINT "consents_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "applications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consent_evidence" ADD CONSTRAINT "consent_evidence_consent_id_fkey" FOREIGN KEY ("consent_id") REFERENCES "consents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consent_status_changes" ADD CONSTRAINT "consent_status_changes_consent_id_fkey" FOREIGN KEY ("consent_id") REFERENCES "consents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Append-only audit tables: rows can be inserted, never updated, deleted or truncated.
CREATE FUNCTION reject_audit_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'append_only_violation: % is append-only (% rejected)', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$;

CREATE TRIGGER access_log_append_only BEFORE UPDATE OR DELETE ON "access_log"
  FOR EACH ROW EXECUTE FUNCTION reject_audit_mutation();
CREATE TRIGGER access_log_no_truncate BEFORE TRUNCATE ON "access_log"
  FOR EACH STATEMENT EXECUTE FUNCTION reject_audit_mutation();

CREATE TRIGGER third_party_status_changes_append_only BEFORE UPDATE OR DELETE ON "third_party_status_changes"
  FOR EACH ROW EXECUTE FUNCTION reject_audit_mutation();
CREATE TRIGGER third_party_status_changes_no_truncate BEFORE TRUNCATE ON "third_party_status_changes"
  FOR EACH STATEMENT EXECUTE FUNCTION reject_audit_mutation();

CREATE TRIGGER consent_status_changes_append_only BEFORE UPDATE OR DELETE ON "consent_status_changes"
  FOR EACH ROW EXECUTE FUNCTION reject_audit_mutation();
CREATE TRIGGER consent_status_changes_no_truncate BEFORE TRUNCATE ON "consent_status_changes"
  FOR EACH STATEMENT EXECUTE FUNCTION reject_audit_mutation();

CREATE TRIGGER consent_evidence_append_only BEFORE UPDATE OR DELETE ON "consent_evidence"
  FOR EACH ROW EXECUTE FUNCTION reject_audit_mutation();
CREATE TRIGGER consent_evidence_no_truncate BEFORE TRUNCATE ON "consent_evidence"
  FOR EACH STATEMENT EXECUTE FUNCTION reject_audit_mutation();
