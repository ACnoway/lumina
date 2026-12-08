CREATE TABLE "object_storage_migration_state" (
    "id" INTEGER NOT NULL,
    "migrating" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "object_storage_migration_state_pkey" PRIMARY KEY ("id")
);

INSERT INTO "object_storage_migration_state" ("id", "migrating") VALUES (1, false);

CREATE TABLE "object_storage_writes" (
    "id" TEXT NOT NULL,
    "objectKey" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "object_storage_writes_pkey" PRIMARY KEY ("id")
);
