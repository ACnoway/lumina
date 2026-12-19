import type { CanvasLayout } from './canvas-geometry';

export type LayoutSaveState = 'saved' | 'saving' | 'error' | 'conflict';

// One writer per mounted project. While a write is in flight only the latest
// complete snapshot matters. Never replay a stale write over another tab.
export function layoutQueue(
  revision: number,
  save: (layout: CanvasLayout, revision: number) => Promise<{ revision: number }>,
  report: (state: LayoutSaveState) => void,
) {
  let pending: CanvasLayout | null = null;
  let sending = false;
  let stopped = false;
  let failed = false;

  async function flush() {
    if (sending || stopped || failed || !pending) return;
    sending = true;
    report('saving');
    while (pending && !stopped) {
      const current: CanvasLayout = pending;
      pending = null;
      try {
        const response = await save(current, revision);
        revision = response.revision;
      } catch (error) {
        pending ??= current;
        failed = true;
        if (!stopped) report((error as { status?: number } | null)?.status === 409 ? 'conflict' : 'error');
        break;
      }
    }
    sending = false;
    if (!failed && !stopped) report('saved');
  }

  return {
    change(next: CanvasLayout) {
      if (stopped) return;
      pending = next;
      return flush();
    },
    retry() {
      failed = false;
      return flush();
    },
    stop() { stopped = true; },
  };
}
