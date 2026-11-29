// React Router's key for the history entry the browser is on: once a navigation starts, the
// new page's, before the router has rendered it. Contents and Back to top rewrite the address
// but keep the entry's state, so they leave it alone.
export function browserEntryKey(): string {
  const key = (window.history.state as { key?: unknown } | null)?.key
  return typeof key === 'string' ? key : 'default'
}

// Rewrites the address and keeps the entry's state. Never throws: past its history-call limit
// (Safari's is 100 calls in 10 s) a browser refuses the call, and the address stays as it was.
export function replaceAddress(url: string): void {
  try {
    window.history.replaceState(window.history.state, '', url)
  } catch {
    // Refused: the scroll that came with it stands.
  }
}
