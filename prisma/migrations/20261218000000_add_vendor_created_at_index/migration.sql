-- Issue #1329: index for vendor list sort ORDER BY createdAt DESC
CREATE INDEX IF NOT EXISTS "Escrow_vendorAddress_createdAt_idx"
ON "Escrow"("vendorAddress", "createdAt");
