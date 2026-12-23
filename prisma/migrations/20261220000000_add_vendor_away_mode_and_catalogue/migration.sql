-- Add away mode fields to VendorProfile for issue #1428
ALTER TABLE "VendorProfile" ADD COLUMN "awayUntil" TIMESTAMP(3);
ALTER TABLE "VendorProfile" ADD COLUMN "awayMessage" TEXT;

-- Create CatalogueItem table for issue #1429
CREATE TABLE "CatalogueItem" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "vendorAddress" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "sku" TEXT NOT NULL,
  "price" DECIMAL(18,8) NOT NULL,
  "currency" TEXT NOT NULL,
  "description" TEXT,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "CatalogueItem_vendorAddress_fkey" FOREIGN KEY ("vendorAddress") REFERENCES "VendorProfile" ("address") ON DELETE CASCADE ON UPDATE CASCADE
);

-- Create indices for CatalogueItem
CREATE UNIQUE INDEX "CatalogueItem_vendorAddress_sku_key" ON "CatalogueItem"("vendorAddress", "sku");
CREATE INDEX "CatalogueItem_vendorAddress_active_idx" ON "CatalogueItem"("vendorAddress", "active");
