import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useAuth } from './useAuth'
import { API_BASE_URL, ApiError, apiError } from '../services/api'
import { awaitingData } from '../utils/queryState'

export interface NotificationItem {
  id: number
  type: string
  actor_username: string | null // null if the actor's account was deleted
  label: string
  url: string
  content_type: string
  content_id: number
  is_read: boolean
  created_at: string
}

interface NotificationList {
  items: NotificationItem[]
  unread_count: number
}

export const NOTIFICATIONS_KEY = ['notifications'] as const

/**
 * Notifications for the signed-in user. Delivery is event-driven (no polling
 * loop): React Query refetches on tab focus (refetchOnWindowFocus) and on mount,
 * and RootLayout triggers a refetch on route change — all gated by `staleTime`
 * so rapid focus/navigation within the window collapses to a single request.
 */
export function useNotifications() {
  const { isAuthenticated, isLoading: authLoading, accessToken, authFetch } = useAuth()
  const queryClient = useQueryClient()

  const query = useQuery<NotificationList>({
    queryKey: NOTIFICATIONS_KEY,
    queryFn: async () => {
      const res = await authFetch(`${API_BASE_URL}/notifications`)
      if (!res.ok) throw new ApiError(res.status, 'Failed to load notifications')
      return res.json() as Promise<NotificationList>
    },
    // Wait for the mount refresh like useProgress does — isAuthenticated alone
    // is true from the cached display user, so firing earlier sends a tokenless
    // request that 401s whenever the session turns out to be dead. Token
    // presence matters too: the optimistic identity survives transient refresh
    // failures, and the data layer must stay quiet until a real token exists.
    enabled: isAuthenticated && !authLoading && accessToken !== null,
    refetchOnWindowFocus: true, // override the global `false` for this query only
    staleTime: 30 * 1000,       // dedupe the stacked mount/focus/nav triggers
  })

  const markRead = useMutation({
    mutationFn: async (id: number) => {
      await authFetch(`${API_BASE_URL}/notifications/${id}/read`, { method: 'PATCH' })
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_KEY }),
  })

  const markAllRead = useMutation({
    mutationFn: async () => {
      const res = await authFetch(`${API_BASE_URL}/notifications/read-all`, { method: 'POST' })
      if (!res.ok) throw await apiError(res, 'Failed to mark notifications as read')
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_KEY }),
  })

  return {
    items: query.data?.items ?? [],
    unreadCount: query.data?.unread_count ?? 0,
    // Getters: TanStack re-renders a caller only for the flags it reads, so RootLayout, which
    // only refetches, doesn't render when a fetch is held or fails. Before the mount refresh
    // lands, the list isn't asked for yet.
    get awaiting() { return authLoading || awaitingData(query) },
    get loadFailed() { return query.isLoadingError },
    refetch: query.refetch,
    markRead: markRead.mutate,
    markAllRead: markAllRead.mutate,
    markingAllRead: markAllRead.isPending,
  }
}
