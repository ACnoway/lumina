ALTER TABLE "chat_messages"
  ADD COLUMN "inputTokens" INTEGER,
  ADD COLUMN "outputTokens" INTEGER,
  ADD COLUMN "usageEstimated" BOOLEAN;
