CREATE TABLE "SignoffCheck" (
    "id" TEXT NOT NULL,
    "projectFileId" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "pages" INTEGER NOT NULL,
    "gaps" JSONB NOT NULL,
    "rows" JSONB NOT NULL,
    "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewOutcome" TEXT,
    "reviewNote" TEXT,
    "reviewedByName" TEXT,
    "reviewedAt" TIMESTAMP(3),
    CONSTRAINT "SignoffCheck_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "SignoffCheck_projectFileId_key" ON "SignoffCheck"("projectFileId");
CREATE INDEX "SignoffCheck_status_reviewOutcome_idx" ON "SignoffCheck"("status", "reviewOutcome");
ALTER TABLE "SignoffCheck" ADD CONSTRAINT "SignoffCheck_projectFileId_fkey" FOREIGN KEY ("projectFileId") REFERENCES "ProjectFile"("id") ON DELETE CASCADE ON UPDATE CASCADE;
