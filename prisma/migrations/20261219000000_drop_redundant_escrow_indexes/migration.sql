-- Issue #1330: drop redundant indexes covered by others

-- Drop index on (vendorAddress, itemRef) covered by @@unique([vendorAddress, itemRef])
DROP INDEX IF EXISTS "Escrow_vendorAddress_itemRef_idx";

-- Drop index on vendorAddress covered by leading column of (vendorAddress, state)
DROP INDEX IF EXISTS "Escrow_vendorAddress_idx";
