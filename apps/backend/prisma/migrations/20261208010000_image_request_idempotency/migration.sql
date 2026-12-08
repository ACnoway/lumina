ALTER TABLE "image_generations"
  ADD COLUMN "requestKey" VARCHAR(128),
  ADD COLUMN "requestHash" VARCHAR(64);

CREATE UNIQUE INDEX "image_generations_userId_requestKey_key"
  ON "image_generations"("userId", "requestKey");
