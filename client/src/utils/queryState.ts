// isLoading leaves out a fetch held with no data yet (offline, or a retry in a hidden tab); with
// data, a held refetch shows what is cached. isPaused, not fetchStatus, which changes on every
// refetch and would re-render a tracked result more often.
export function awaitingData(q: { isLoading: boolean; isPending: boolean; isPaused: boolean }): boolean {
  return q.isLoading || (q.isPending && q.isPaused)
}
