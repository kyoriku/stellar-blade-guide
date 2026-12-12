import { useState, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { useAuth } from './useAuth'
import { useToast } from '../context/ToastContext'
import { API_BASE_URL, apiError, errorMessage } from '../services/api'
import type { ProgressWriteResponse } from '../services/api'
import { STORAGE_COPY } from '../constants/storageCopy'
import { createGuestMemory, dropGuestIds, guestIds as readGuestIds, markGuest } from '../utils/guestProgress'
import { setTo } from '../utils/setTo'
import { awaitingData } from '../utils/queryState'

const PROGRESS_WRITE_KEY = ['progress', 'write']

// Module scope, not a ref: mutations outlive their hook instance (a click
// followed by navigation settles after the page's hook unmounted), and the
// ['progress'] cache this flag re-syncs is app-global — a per-instance ref
// would drop drift raised by a dying instance while a newer one settles last.
let driftPending = false

// Flush the deferred re-sync once no other write is in flight. A settling
// mutation still counts itself in isMutating during its own onSettled, so 1
// means "self only". Two writes settling in the same microtask wave can each
// still see the other as pending (both defer) — the zero-delay re-check runs
// after their dispatches land, when the count has truly reached 0.
function maybeFlushDrift(queryClient: ReturnType<typeof useQueryClient>) {
  if (!driftPending) return
  if (queryClient.isMutating({ mutationKey: PROGRESS_WRITE_KEY }) === 1) {
    driftPending = false
    void queryClient.invalidateQueries({ queryKey: ['progress'] })
  } else {
    setTimeout(() => {
      if (driftPending && queryClient.isMutating({ mutationKey: PROGRESS_WRITE_KEY }) === 0) {
        driftPending = false
        void queryClient.invalidateQueries({ queryKey: ['progress'] })
      }
    }, 0)
  }
}

// A guest's unsaved checkmarks, at module scope so they outlive the page that made them.
const guestMemory = createGuestMemory()

// What the sign-in sync sends: the guest view, unsaved checkmarks included.
export function localProgressIds(): number[] {
  return [...readGuestIds(guestMemory)]
}

// Removes ids from the guest copy. While signed in, that copy holds ids a failed
// sign-in sync left behind, or ids a signed-out tab ticked while a sync was out;
// the next sync would add either back.
export function dropFromLocalProgress(ids: number[]): void {
  dropGuestIds(guestMemory, ids)
}

// For a write outside this hook (the bulk route): re-sync now if no per-item write
// is pending, otherwise leave it to the last one to settle, so the refetch cannot
// overwrite an optimistic tick still in flight.
export function requestProgressResync(queryClient: QueryClient): void {
  driftPending = true
  if (queryClient.isMutating({ mutationKey: PROGRESS_WRITE_KEY }) === 0) {
    driftPending = false
    void queryClient.invalidateQueries({ queryKey: ['progress'] })
  }
}

export function useProgress() {
  const { isAuthenticated, isLoading: authLoading, accessToken, authFetch } = useAuth()
  const queryClient = useQueryClient()
  const { showToast } = useToast()

  // Guest state, a reducer since the check below sets it in render as well as on a click.
  const [guestIds, setGuestIds] = useReducer(setTo<Set<number>>, guestMemory, readGuestIds)
  // A sign-out under this page, here or in another tab, shows what the browser holds now,
  // not what it held when the page mounted.
  const [guestFor, setGuestFor] = useState(isAuthenticated)
  if (guestFor !== isAuthenticated) {
    setGuestFor(isAuthenticated)
    if (!isAuthenticated) setGuestIds(readGuestIds(guestMemory))
  }
  // What this page shows, which a guest click's intent comes from. Set after each commit,
  // never in render, so toggle keeps one identity.
  const shownGuestIds = useRef(guestIds)
  useLayoutEffect(() => {
    shownGuestIds.current = guestIds
  }, [guestIds])

  // Per-collectible in-flight tracking for authenticated toggles, so the UI can
  // disable a single checkbox while its write is pending without disabling the rest.
  const [pendingIds, setPendingIds] = useState<Set<number>>(() => new Set())

  // Authenticated state via TanStack Query
  const progressQuery = useQuery({
    queryKey: ['progress'],
    queryFn: async () => {
      const res = await authFetch(`${API_BASE_URL}/progress`)
      if (!res.ok) throw await apiError(res, "Couldn't load your saved progress.")
      const ids = (await res.json()) as number[]
      return ids
    },
    // Token presence, not just identity: with optimistic identity rendering,
    // `user` (→ isAuthenticated) survives transient refresh failures, but the
    // data layer must stay quiet until a real token exists — otherwise every
    // outage fires tokenless requests that 401 and toast "couldn't load".
    enabled: isAuthenticated && !authLoading && accessToken !== null,
    staleTime: 5 * 60 * 1000,       // 5 minutes before refetch
    gcTime: 60 * 60 * 1000,          // keep in cache for 1 hour
    // Override the global `false`: a long-backgrounded tab must re-sync before
    // the user can act on stale checkboxes (a discarded tab re-asserting its
    // old state is what corrupted progress under the POST toggle). Suppressed
    // while a write is in flight — a focus refetch started mid-write isn't
    // covered by onMutate's cancelQueries and could overwrite the optimistic
    // entry with pre-commit server state.
    refetchOnWindowFocus: () => queryClient.isMutating({ mutationKey: PROGRESS_WRITE_KEY }) === 0,
  })
  const { data: serverIds, isLoading: queryLoading, isError: loadFailed, error: loadErr } = progressQuery

  // Surface a load failure instead of silently showing zero progress.
  useEffect(() => {
    if (loadFailed) showToast(errorMessage(loadErr, "Couldn't load your saved progress."))
  }, [loadFailed, loadErr, showToast])

  const completedIds = useMemo(
    () => (isAuthenticated ? new Set(serverIds ?? []) : guestIds),
    [isAuthenticated, serverIds, guestIds]
  )

  const isLoading = authLoading || (isAuthenticated && queryLoading)
  // isLoading plus a fetch held with no progress yet (offline, or a retry in a hidden tab), so a
  // count waits rather than shows 0. isLoading alone feeds useLateContent, so a restore never
  // waits on a held fetch.
  const awaiting = authLoading || (isAuthenticated && awaitingData(progressQuery))

  // driftPending (module scope, above) is set when a write's no-op status or a
  // write error reveals the cache was stale. The re-sync invalidation is
  // deferred to mutation-quiescence so a refetch can never clobber an
  // optimistic update — onMutate's cancelQueries kills any in-flight refetch,
  // and the isInvalidated re-arm below re-schedules one that got cancelled.
  // Every settled PUT/DELETE already converges its own id (PUT ends present on
  // both sides, DELETE absent), so the refetch only exists to pick up *other*
  // ids that changed elsewhere (another device, a discarded tab).
  //
  // Authenticated writes: the client sends its intent as a verb (PUT = mark
  // found, DELETE = mark not found). The server never inverts based on its own
  // row state — re-asserting from a stale cache is a harmless no-op.
  const writeMutation = useMutation({
    mutationKey: PROGRESS_WRITE_KEY,
    mutationFn: async ({ collectibleId, desired }: { collectibleId: number; desired: boolean }) => {
      const res = await authFetch(`${API_BASE_URL}/progress/${collectibleId}`, {
        method: desired ? 'PUT' : 'DELETE',
      })
      if (!res.ok) throw await apiError(res, "Couldn't save your progress. Please try again.")
      return res.json() as Promise<ProgressWriteResponse>
    },
    onMutate: async ({ collectibleId, desired }) => {
      // Captured BEFORE the cancel: cancel-with-revert restores the pre-fetch
      // state (data intact, not invalidated), so a staleness/focus refetch
      // killed mid-flight would otherwise leave no trace — and the optimistic
      // setQueryData below re-stamps the data fresh, so it would never be
      // rescheduled. Any cancelled fetch must re-run at quiescence.
      const wasFetching = queryClient.isFetching({ queryKey: ['progress'] }) > 0
      await queryClient.cancelQueries({ queryKey: ['progress'] })
      const state = queryClient.getQueryState<number[]>(['progress'])
      // Re-arm the re-sync if this click just cancelled something unfinished:
      // any in-flight fetch (initial load, drift refetch, focus refetch), or a
      // query still marked invalidated from an earlier cancelled invalidation.
      if (wasFetching || !state?.data || state.isInvalidated) driftPending = true
      const previous = state?.data ?? []

      const next = desired
        ? (previous.includes(collectibleId) ? previous : [...previous, collectibleId])
        : previous.filter(id => id !== collectibleId)

      queryClient.setQueryData(['progress'], next)
      return { previous }
    },
    onSuccess: (data, { desired }) => {
      const noOp = desired ? data.status === 'already_complete' : data.status === 'not_found'
      if (noOp) driftPending = true
    },
    onError: (err, _vars, context) => {
      if (context?.previous) {
        queryClient.setQueryData(['progress'], context.previous)
      }
      // The rollback snapshot may itself be stale — re-sync at quiescence.
      driftPending = true
      showToast(errorMessage(err, "Couldn't save your progress. Please try again."))
    },
    // Config-level, NOT mutate-scoped: TanStack only fires mutate-scoped
    // callbacks for the latest mutate() call, so a second click while an
    // earlier write is in flight would strand the earlier id in pendingIds
    // (checkbox refused forever). Config-level callbacks run for every
    // mutation, even after the owning page unmounted.
    onSettled: (_data, _error, { collectibleId }) => {
      setPendingIds(prev => {
        const next = new Set(prev)
        next.delete(collectibleId)
        return next
      })
      maybeFlushDrift(queryClient)
    },
  })

  // Depend on `mutate`, never on the wrapper. useMutation returns a fresh object
  // every render (`return { ...result, mutate, ... }`), so `writeMutation` in the
  // dep list below defeated this useCallback entirely — toggle got a new identity
  // on every render, which is what stopped memo(CollectibleSection) ever bailing
  // out. `mutate` itself is useCallback'd on a useState-held observer, so it is
  // stable for the hook's life. Reading anything else off the wrapper here
  // (isPending, status) would silently reintroduce the problem.
  const { mutate: writeProgress } = writeMutation

  // Returns the click's intent for a signed-in user (true: mark found), for the
  // hand-clear tip, and nothing for a guest, whose click never reaches the server.
  const toggle = useCallback((collectibleId: number): boolean | undefined => {
    if (isAuthenticated) {
      // Intent is read from the query cache (not render state) at click time:
      // earlier optimistic writes have already landed there, so rapid clicks
      // across different items each compute against the freshest belief. Same-id
      // clicks are serialized by pendingIds: the box refuses a press while its save is out.
      const current = queryClient.getQueryData<number[]>(['progress']) ?? []
      const desired = !current.includes(collectibleId)
      setPendingIds(prev => new Set(prev).add(collectibleId))
      writeProgress({ collectibleId, desired })
      return desired
    } else {
      // Intent from what this instance shows, applied to what storage holds now: a
      // sign-in sync or another tab may have changed it since this instance read it,
      // and writing the old snapshot back would let the next sync re-add progress the
      // account has since cleared.
      const found = !shownGuestIds.current.has(collectibleId)
      const { ids, tell } = markGuest(guestMemory, collectibleId, found)
      setGuestIds(ids)
      // The tab's first change the browser won't store says how long checkmarks last.
      if (tell) showToast(STORAGE_COPY.checkmarks[tell])
    }
  }, [isAuthenticated, writeProgress, queryClient, showToast])

  // isCompleted and isToggling are deliberately NOT stabilised: their identity
  // changing is what repaints a checkbox and refuses it mid-write, and
  // e2e/specs/progress.spec.ts asserts both. isAuthenticated stays a real dep
  // for the same kind of reason — stabilising it away would let a just-logged-in
  // user's click fall into the guest localStorage branch above.
  const isCompleted = useCallback((id: number) => completedIds.has(id), [completedIds])
  const isToggling = useCallback((id: number) => pendingIds.has(id), [pendingIds])

  return {
    completedIds,
    isCompleted,
    isToggling,
    toggle,
    isLoading,
    awaiting,
  }
}