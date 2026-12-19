CREATE TABLE "image_projects" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "layout" JSONB NOT NULL DEFAULT '{"nodes":[],"viewport":null}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "image_projects_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "image_projects_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "image_projects_userId_createdAt_idx" ON "image_projects"("userId", "createdAt");

-- Existing tasks start unfiled. Removing a project must not delete tasks or touch worker leases.
ALTER TABLE "image_generations" ADD COLUMN "projectId" TEXT;
CREATE INDEX "image_generations_projectId_userId_createdAt_id_idx" ON "image_generations"("projectId", "userId", "createdAt", "id");
ALTER TABLE "image_generations" ADD CONSTRAINT "image_generations_projectId_fkey"
    FOREIGN KEY ("projectId") REFERENCES "image_projects"("id") ON DELETE SET NULL ON UPDATE CASCADE;
