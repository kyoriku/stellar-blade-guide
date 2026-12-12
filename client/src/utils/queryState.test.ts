import { describe, expect, it } from 'vitest'
import { awaitingData } from './queryState'

type Status = 'pending' | 'success' | 'error'
type FetchStatus = 'fetching' | 'paused' | 'idle'

// The three flags as TanStack derives them from a result's two states.
const result = (status: Status, fetchStatus: FetchStatus) => ({
  isLoading: status === 'pending' && fetchStatus === 'fetching',
  isPending: status === 'pending',
  isPaused: fetchStatus === 'paused',
})

describe('awaitingData', () => {
  it.each<[string, Status, FetchStatus, boolean]>([
    ['loading on its first fetch', 'pending', 'fetching', true],
    ['paused with no data: offline, or a retry held in a hidden tab', 'pending', 'paused', true],
    ['paused with data: the cached content shows', 'success', 'paused', false],
    ['disabled with no data: the page answers without asking', 'pending', 'idle', false],
    ['loaded', 'success', 'idle', false],
    ['failed with no data', 'error', 'idle', false],
    ['failed with data, refetching', 'error', 'fetching', false],
  ])('%s', (_name, status, fetchStatus, expected) => {
    expect(awaitingData(result(status, fetchStatus))).toBe(expected)
  })
})
