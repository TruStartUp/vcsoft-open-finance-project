-- The chain writer assigns contiguous sequence numbers under an advisory lock.
ALTER TABLE "access_log" ALTER COLUMN "sequence" DROP DEFAULT;
DROP SEQUENCE IF EXISTS "access_log_sequence_seq";

ALTER TABLE "access_log" ALTER COLUMN "hash" SET NOT NULL;
ALTER TABLE "access_log" ADD CONSTRAINT "access_log_sequence_positive" CHECK ("sequence" > 0);
ALTER TABLE "access_log" ADD CONSTRAINT "access_log_chain_genesis" CHECK (("sequence" = 1) = ("previous_hash" IS NULL));

CREATE INDEX "access_log_event_type_occurred_at_idx" ON "access_log"("event_type", "occurred_at");

-- One consent decision per authorization session.
CREATE UNIQUE INDEX "consent_evidence_session_reference_key" ON "consent_evidence"("session_reference");

CREATE INDEX "consents_third_party_id_created_at_idx" ON "consents"("third_party_id", "created_at");
