/** Optional browser persistence must never prevent a paid request from completing. */
export function readBrowserStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeBrowserStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Model preferences and task recovery are optional.
  }
}

export function removeBrowserStorage(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Storage may be blocked or unavailable.
  }
}
