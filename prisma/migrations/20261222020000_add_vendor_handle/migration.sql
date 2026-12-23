-- Vendor public handles (#1425). Both columns are nullable, so existing
-- profiles keep working without a backfill. The unique index allows many NULLs,
-- so only vendors who choose a handle are constrained.

-- AlterTable
ALTER TABLE "VendorProfile" ADD COLUMN     "handle" TEXT,
ADD COLUMN     "handleChangedAt" TIMESTAMP(3);

-- CreateIndex
CREATE UNIQUE INDEX "VendorProfile_handle_key" ON "VendorProfile"("handle");
