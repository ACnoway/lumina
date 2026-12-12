/**
 * Complete login with a document navigation so the server middleware sees the
 * newly saved auth cookie and the router cannot reuse an anonymous prefetch.
 */
export function navigateAfterLogin(search = window.location.search): void {
  const requestedPath = new URLSearchParams(search).get('from');
  let destination = '/';

  if (requestedPath) {
    try {
      const target = new URL(requestedPath, window.location.origin);
      if (target.origin === window.location.origin) {
        destination = `${target.pathname}${target.search}${target.hash}`;
      }
    } catch {
      // Ignore malformed return URLs and continue to the homepage.
    }
  }

  window.location.replace(destination);
}
