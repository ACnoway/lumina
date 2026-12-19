import type { CreateImageTaskDto } from '@lumina/shared';

const STORAGE_KEY = 'lumina_image_unconfirmed_requests';
type PendingRequest = { fingerprint: string; key: string };
let memory: PendingRequest[] = [];
let storageAvailable = true;

function readPending(): PendingRequest[] {
  if (!storageAvailable) return memory;
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (raw !== null) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        memory = parsed.filter((item): item is PendingRequest =>
          typeof item?.fingerprint === 'string' && typeof item?.key === 'string');
      }
    }
  } catch {
    // Retain the in-memory keys if browser storage is unavailable.
    storageAvailable = false;
  }
  return memory;
}

function writePending(items: PendingRequest[]): void {
  memory = items;
  if (!storageAvailable) return;
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  } catch {
    // A same-page retry can still use the in-memory copy.
    storageAvailable = false;
  }
}

function makeKey(): string {
  const bytes = new Uint8Array(16);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return `img_${Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('')}`;
}

// This local fingerprint only selects a retry key. The server verifies the
// complete request with SHA-256, so a collision cannot silently create a task.
async function fingerprintRequest(data: CreateImageTaskDto, reference?: File): Promise<string> {
  let first = 2166136261;
  let second = 0x9e3779b9;
  function update(bytes: Uint8Array) {
    for (const byte of bytes) {
      first = Math.imul(first ^ byte, 16777619);
      second = Math.imul(second ^ byte, 2246822519);
    }
  }
  update(new TextEncoder().encode(JSON.stringify({
    prompt: data.prompt,
    originalPrompt: data.originalPrompt || null,
    negativePrompt: data.negativePrompt || null,
    model: data.model,
    aspectRatio: data.aspectRatio || '1:1',
    imageCount: data.imageCount ?? 1,
    referenceMimeType: reference?.type || null,
    referenceSize: reference?.size ?? null,
    projectId: data.projectId || undefined,
  })));
  if (reference) update(new Uint8Array(await reference.arrayBuffer()));
  return `${(first >>> 0).toString(16)}-${(second >>> 0).toString(16)}`;
}

export async function imageRequestKey(data: CreateImageTaskDto, reference?: File): Promise<string> {
  const fingerprint = await fingerprintRequest(data, reference);
  const pending = readPending();
  const existing = pending.find((item) => item.fingerprint === fingerprint);
  if (existing) return existing.key;
  const key = makeKey();
  writePending([...pending, { fingerprint, key }]);
  return key;
}

export function pendingImageRequestKeys(): string[] {
  return readPending().map((item) => item.key);
}

export function imageRequestPersistenceAvailable(): boolean {
  return storageAvailable;
}

export function forgetImageRequestKey(key: string): void {
  writePending(readPending().filter((item) => item.key !== key));
}
