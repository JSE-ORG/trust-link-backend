-- Add durable vendor webhook delivery records and event subscriptions.
ALTER TABLE "VendorTrackingSettings"
  ADD COLUMN "webhookEvents" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

CREATE TYPE "VendorWebhookDeliveryStatus" AS ENUM ('PENDING', 'SUCCEEDED', 'FAILED');

CREATE TABLE "VendorWebhookDelivery" (
  "id" TEXT NOT NULL,
  "vendorAddress" TEXT NOT NULL,
  "escrowId" TEXT,
  "eventType" TEXT NOT NULL,
  "payload" JSONB NOT NULL,
  "status" "VendorWebhookDeliveryStatus" NOT NULL DEFAULT 'PENDING',
  "attemptCount" INTEGER NOT NULL DEFAULT 0,
  "lastStatusCode" INTEGER,
  "lastError" TEXT,
  "nextAttemptAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "VendorWebhookDelivery_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "VendorWebhookDelivery"
  ADD CONSTRAINT "VendorWebhookDelivery_vendorAddress_fkey"
  FOREIGN KEY ("vendorAddress") REFERENCES "VendorProfile"("address")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "VendorWebhookDelivery"
  ADD CONSTRAINT "VendorWebhookDelivery_escrowId_fkey"
  FOREIGN KEY ("escrowId") REFERENCES "Escrow"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "VendorWebhookDelivery_vendorAddress_createdAt_idx"
  ON "VendorWebhookDelivery"("vendorAddress", "createdAt");
CREATE INDEX "VendorWebhookDelivery_status_nextAttemptAt_idx"
  ON "VendorWebhookDelivery"("status", "nextAttemptAt");
CREATE INDEX "VendorWebhookDelivery_escrowId_idx"
  ON "VendorWebhookDelivery"("escrowId");
