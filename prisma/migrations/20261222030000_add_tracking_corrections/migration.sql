ALTER TABLE "Escrow"
ADD COLUMN "trackingCorrectionCount" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "EscrowTrackingCorrection" (
    "id" TEXT NOT NULL,
    "escrowId" TEXT NOT NULL,
    "previousTrackingId" TEXT,
    "trackingId" TEXT NOT NULL,
    "previousCarrier" TEXT,
    "carrier" TEXT,
    "actorType" TEXT NOT NULL,
    "actorAddress" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EscrowTrackingCorrection_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "EscrowTrackingCorrection_escrowId_createdAt_idx"
ON "EscrowTrackingCorrection"("escrowId", "createdAt");

ALTER TABLE "EscrowTrackingCorrection"
ADD CONSTRAINT "EscrowTrackingCorrection_escrowId_fkey"
FOREIGN KEY ("escrowId") REFERENCES "Escrow"("id")
ON DELETE CASCADE ON UPDATE CASCADE;
