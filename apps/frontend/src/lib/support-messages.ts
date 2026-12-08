import type { SupportMessageDto } from "@lumina/shared";

export function appendSupportMessage(current: SupportMessageDto[], message: SupportMessageDto) {
  if (current.some((item) => item.id === message.id)) return current;
  return [...current, message].sort(
    (left, right) => new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime(),
  );
}

// A snapshot may have been taken before a live event arrived. Preserve those
// events while ignoring messages from any previously selected conversation.
export function mergeSupportMessages(
  snapshot: SupportMessageDto[],
  current: SupportMessageDto[],
  conversationId?: string,
) {
  return current
    .filter((message) => !conversationId || message.conversationId === conversationId)
    .reduce(appendSupportMessage, snapshot);
}

export function createSupportRequestGuard() {
  let generation = 0;
  return {
    start: () => ++generation,
    invalidate: () => { generation++; },
    isCurrent: (request: number) => request === generation,
  };
}
