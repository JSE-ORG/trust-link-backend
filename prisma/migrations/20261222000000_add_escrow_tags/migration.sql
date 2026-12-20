-- Escrow.tags (added to schema.prisma by #1503) never had a migration, so a
-- database built from migrations had no tags column. Prisma cannot build a GIN
-- index over (vendorAddress, tags) without btree_gin, so the index covers tags
-- only; vendor scoping already uses the (vendorAddress, state) and
-- (vendorAddress, createdAt) btree indexes.

-- AlterTable
ALTER TABLE "Escrow" ADD COLUMN     "tags" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateIndex
CREATE INDEX "Escrow_tags_gin_idx" ON "Escrow" USING GIN ("tags");

