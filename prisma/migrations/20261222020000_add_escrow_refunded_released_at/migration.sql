-- #1402: record when an escrow was refunded or released, instead of reports
-- falling back to updatedAt. Both columns are nullable and additive. The
-- application sets them in the same write that changes the state.

-- AlterTable
ALTER TABLE "Escrow" ADD COLUMN     "refundedAt" TIMESTAMP(3),
ADD COLUMN     "releasedAt" TIMESTAMP(3);

-- Backfill existing rows from the audit trail (#1402). The earliest matching
-- EscrowEvent is the transition itself. Rows without an event stay NULL.
UPDATE "Escrow" AS e
SET "refundedAt" = ev."occurredAt"
FROM (
    SELECT "escrowId", MIN("createdAt") AS "occurredAt"
    FROM "EscrowEvent"
    WHERE "toState" = 'REFUNDED'
    GROUP BY "escrowId"
) AS ev
WHERE e."id" = ev."escrowId"
  AND e."refundedAt" IS NULL;

UPDATE "Escrow" AS e
SET "releasedAt" = ev."occurredAt"
FROM (
    SELECT "escrowId", MIN("createdAt") AS "occurredAt"
    FROM "EscrowEvent"
    WHERE "toState" = 'RELEASED'
    GROUP BY "escrowId"
) AS ev
WHERE e."id" = ev."escrowId"
  AND e."releasedAt" IS NULL;
