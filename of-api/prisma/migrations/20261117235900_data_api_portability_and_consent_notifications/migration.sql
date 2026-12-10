-- CreateEnum
CREATE TYPE "PortabilityRequestStatus" AS ENUM ('INFORMATION_DELIVERED', 'REJECTED');

-- CreateEnum
CREATE TYPE "NotificationStatus" AS ENUM ('PENDING', 'DELIVERED', 'FAILED');

-- AlterTable
ALTER TABLE "applications" ADD COLUMN     "notification_uri" TEXT;

-- CreateTable
CREATE TABLE "portability_requests" (
    "id" UUID NOT NULL,
    "consent_id" UUID NOT NULL,
    "third_party_id" UUID NOT NULL,
    "subject_id" TEXT NOT NULL,
    "consumer_loan_id" TEXT NOT NULL,
    "status" "PortabilityRequestStatus" NOT NULL,
    "reason" TEXT,
    "exchange_profile" TEXT NOT NULL,
    "request_id" TEXT,
    "requested_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "portability_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consent_notifications" (
    "id" UUID NOT NULL,
    "consent_id" UUID NOT NULL,
    "status_change_id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "consent_status" "ConsentStatus" NOT NULL,
    "reason" TEXT,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL,
    "status" "NotificationStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL,
    "locked_until" TIMESTAMPTZ(3),
    "last_attempt_at" TIMESTAMPTZ(3),
    "last_response_status" INTEGER,
    "last_error" TEXT,
    "delivered_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "consent_notifications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "portability_requests_consent_id_idx" ON "portability_requests"("consent_id");

-- CreateIndex
CREATE INDEX "portability_requests_third_party_id_requested_at_idx" ON "portability_requests"("third_party_id", "requested_at");

-- CreateIndex
CREATE INDEX "portability_requests_subject_id_requested_at_idx" ON "portability_requests"("subject_id", "requested_at");

-- CreateIndex
CREATE UNIQUE INDEX "consent_notifications_status_change_id_key" ON "consent_notifications"("status_change_id");

-- CreateIndex
CREATE INDEX "consent_notifications_status_next_attempt_at_idx" ON "consent_notifications"("status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "consent_notifications_consent_id_idx" ON "consent_notifications"("consent_id");

-- AddForeignKey
ALTER TABLE "portability_requests" ADD CONSTRAINT "portability_requests_consent_id_fkey" FOREIGN KEY ("consent_id") REFERENCES "consents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "portability_requests" ADD CONSTRAINT "portability_requests_third_party_id_fkey" FOREIGN KEY ("third_party_id") REFERENCES "third_parties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consent_notifications" ADD CONSTRAINT "consent_notifications_consent_id_fkey" FOREIGN KEY ("consent_id") REFERENCES "consents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consent_notifications" ADD CONSTRAINT "consent_notifications_status_change_id_fkey" FOREIGN KEY ("status_change_id") REFERENCES "consent_status_changes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consent_notifications" ADD CONSTRAINT "consent_notifications_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "applications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
