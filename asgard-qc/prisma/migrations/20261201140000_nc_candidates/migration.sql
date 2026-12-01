CREATE TABLE "NcCandidate" (
    "id" TEXT NOT NULL,
    "projectId" TEXT,
    "meeting" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "noteDate" TIMESTAMP(3),
    "text" TEXT NOT NULL,
    "projectCode" TEXT,
    "suggestedCategory" TEXT,
    "suggestedDepartment" TEXT,
    "componentRef" TEXT,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "ncrId" TEXT,
    "decidedByName" TEXT,
    "decidedAt" TIMESTAMP(3),
    "dismissReason" TEXT,
    "hash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "NcCandidate_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "NcCandidate_hash_key" ON "NcCandidate"("hash");
CREATE INDEX "NcCandidate_status_noteDate_idx" ON "NcCandidate"("status", "noteDate");
ALTER TABLE "NcCandidate" ADD CONSTRAINT "NcCandidate_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;
