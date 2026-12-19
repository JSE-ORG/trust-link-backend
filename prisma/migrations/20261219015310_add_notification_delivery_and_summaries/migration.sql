-- Add delivery/bounce tracking to notifications and vendor email bounce flag
ALTER TABLE "Notification"
ADD COLUMN "deliveredAt" TIMESTAMP(3),
ADD COLUMN "bouncedAt" TIMESTAMP(3);

CREATE INDEX "Notification_providerMessageId_idx" ON "Notification"("providerMessageId");

ALTER TABLE "VendorProfile"
ADD COLUMN "emailBouncing" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "emailBouncedAt" TIMESTAMP(3);

ALTER TABLE "VendorTrackingSettings"
ADD COLUMN "weeklySummary" BOOLEAN NOT NULL DEFAULT false;

-- Prevent duplicate scheduled job runs across instances
CREATE TABLE "ScheduledJobRun" (
  "id" TEXT NOT NULL,
  "jobName" TEXT NOT NULL,
  "periodKey" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ScheduledJobRun_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ScheduledJobRun_jobName_periodKey_key" ON "ScheduledJobRun"("jobName", "periodKey");
CREATE INDEX "ScheduledJobRun_createdAt_idx" ON "ScheduledJobRun"("createdAt");
