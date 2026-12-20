-- Add quantity, itemDescription, and proofUrls to Escrow
ALTER TABLE "Escrow" ADD COLUMN "quantity" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "Escrow" ADD COLUMN "itemDescription" TEXT;
ALTER TABLE "Escrow" ADD COLUMN "proofUrls" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
