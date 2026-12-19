ALTER TABLE "VendorTrackingSettings"
ADD COLUMN "notifyOnRelease" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "notifyOnRefund" BOOLEAN NOT NULL DEFAULT true;
