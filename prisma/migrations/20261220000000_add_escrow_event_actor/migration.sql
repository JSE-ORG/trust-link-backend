-- Who caused the state change (#1460). Nullable: rows written before this
-- migration keep a NULL actor rather than being back-filled with a guess.
ALTER TABLE "EscrowEvent" ADD COLUMN "actorType" TEXT;
ALTER TABLE "EscrowEvent" ADD COLUMN "actorAddress" TEXT;
