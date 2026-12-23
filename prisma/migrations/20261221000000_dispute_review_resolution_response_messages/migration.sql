-- AlterTable
ALTER TABLE "Dispute" ADD COLUMN     "messagesNotifiedAt" TIMESTAMP(3),
ADD COLUMN     "openedBy" TEXT,
ADD COLUMN     "openedByRole" TEXT,
ADD COLUMN     "resolution" TEXT,
ADD COLUMN     "resolutionNote" VARCHAR(2000),
ADD COLUMN     "resolvedBy" TEXT,
ADD COLUMN     "respondedAt" TIMESTAMP(3),
ADD COLUMN     "respondedBy" TEXT,
ADD COLUMN     "respondedByRole" TEXT,
ADD COLUMN     "responseDescription" VARCHAR(2000),
ADD COLUMN     "responseEvidenceUrls" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "reviewStartedAt" TIMESTAMP(3),
ADD COLUMN     "reviewedBy" TEXT;

-- CreateTable
CREATE TABLE "DisputeMessage" (
    "id" TEXT NOT NULL,
    "disputeId" TEXT NOT NULL,
    "authorAddress" TEXT NOT NULL,
    "authorRole" TEXT NOT NULL,
    "body" VARCHAR(2000) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DisputeMessage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DisputeMessage_disputeId_createdAt_idx" ON "DisputeMessage"("disputeId", "createdAt");

-- AddForeignKey
ALTER TABLE "DisputeMessage" ADD CONSTRAINT "DisputeMessage_disputeId_fkey" FOREIGN KEY ("disputeId") REFERENCES "Dispute"("id") ON DELETE CASCADE ON UPDATE CASCADE;

