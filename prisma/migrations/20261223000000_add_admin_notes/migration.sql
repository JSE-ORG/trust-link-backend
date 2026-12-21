-- CreateTable
CREATE TABLE "AdminNote" (
    "id" TEXT NOT NULL,
    "escrowId" TEXT NOT NULL,
    "adminAddress" TEXT NOT NULL,
    "note" VARCHAR(2000) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdminNote_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AdminNote_escrowId_createdAt_idx" ON "AdminNote"("escrowId", "createdAt");
