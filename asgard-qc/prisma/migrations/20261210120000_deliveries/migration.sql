CREATE TABLE "Delivery" (
    "id" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "projectId" TEXT,
    "projectCode" TEXT,
    "supplier" TEXT,
    "poRef" TEXT,
    "docketDate" TIMESTAMP(3),
    "fileName" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "folderKey" TEXT,
    "overhead" BOOLEAN NOT NULL DEFAULT false,
    "resolution" TEXT,
    "resolutionNote" TEXT,
    "resolvedByName" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "importedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Delivery_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Delivery_sourceId_key" ON "Delivery"("sourceId");
CREATE INDEX "Delivery_poRef_idx" ON "Delivery"("poRef");
CREATE INDEX "Delivery_docketDate_idx" ON "Delivery"("docketDate");
ALTER TABLE "Delivery" ADD CONSTRAINT "Delivery_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "MisReport" (
    "id" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "projectCode" TEXT,
    "supplier" TEXT,
    "poRefs" TEXT[],
    "reportDate" TIMESTAMP(3),
    "fileName" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "folderKey" TEXT,
    "importedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MisReport_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "MisReport_sourceId_key" ON "MisReport"("sourceId");
