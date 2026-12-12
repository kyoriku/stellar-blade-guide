import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Bell } from 'lucide-react'
import BusyLabel from './BusyLabel'
import PrefetchableLink from './PrefetchableLink'
import { commentsQuery } from '../hooks/useComments'
import { useNotifications } from '../hooks/useNotifications'
import { usePrefetch } from '../hooks/usePrefetch'
import { useToast } from '../context/ToastContext'
import { NOTIFICATIONS_ERROR_MESSAGE } from '../constants/errorCopy'
import { errorMessage } from '../services/api'
import { focusLeftNowhere } from '../utils/focus'
import { historyButton, holdFocusForHistoryButton } from '../utils/pointerPress'

function timeAgo(dateStr: string): string {
  const diff = Date.now() - new Date(dateStr).getTime()
  const mins = Math.floor(diff / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  const days = Math.floor(hrs / 24)
  if (days < 30) return `${days}d ago`
  return new Date(dateStr).toLocaleDateString()
}

interface NotificationBellProps {
  // Held by the Navbar, so opening the search closes the panel.
  open: boolean
  onOpenChange: (open: boolean) => void
}

export default function NotificationBell({ open, onOpenChange }: NotificationBellProps) {
  const { items, unreadCount, awaiting, loadFailed, markRead, markAllRead, markingAllRead } = useNotifications()
  const { prefetchComments } = usePrefetch()
  const queryClient = useQueryClient()
  const { showToast } = useToast()
  // A Mark all read that landed, which the panel's live region reads out. Cleared before the
  // panel paints whenever it opens or closes, so one that landed while it was shut is never read.
  const [markedAll, setMarkedAll] = useState(false)
  useLayoutEffect(() => { setMarkedAll(false) }, [open])
  const panelId = useId()
  const ref = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const headingRef = useRef<HTMLParagraphElement>(null)
  // The latest onOpenChange, for the listeners below: keyed on one made anew each render, the
  // popstate listener would be re-added as Back renders its page, before its turn, and miss it.
  const onOpenChangeRef = useRef(onOpenChange)
  useEffect(() => { onOpenChangeRef.current = onOpenChange })
  // Moves no focus: a notification link closes the panel too, on its way to the comment.
  const closePanel = useCallback(() => onOpenChangeRef.current(false), [])
  // Read synchronously, so a second press before the busy state renders sends nothing.
  const markingAll = useRef(false)
  const onMarkAllRead = () => {
    if (markingAll.current) return
    markingAll.current = true
    setMarkedAll(false)
    markAllRead(undefined, {
      onSuccess: () => setMarkedAll(true),
      // The panel has no place for an error, so a refusal is a toast.
      onError: err => showToast(errorMessage(err, 'Failed to mark notifications as read')),
      onSettled: () => { markingAll.current = false },
    })
  }
  // Mark all read leaves once nothing is unread. If it leaves with focus on it, focus
  // moves to the panel's heading rather than dropping to the page. React runs a ref's
  // cleanup before it removes the element, so focus can still be read off the button.
  // Stable, so the cleanup runs only when the button leaves.
  const markAllRef = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return
    return () => {
      if (document.activeElement === button) headingRef.current?.focus()
    }
  }, [])

  // Close on a mousedown anywhere outside the bell and its panel. The mouse's Back or Forward
  // button leaves it to the popstate that follows, with focus held where it is.
  useEffect(() => {
    if (!open) return
    const onClick = (e: MouseEvent) => {
      if (historyButton(e)) return holdFocusForHistoryButton(e)
      if (ref.current && !ref.current.contains(e.target as Node)) closePanel()
    }
    document.addEventListener('mousedown', onClick)
    return () => document.removeEventListener('mousedown', onClick)
  }, [open, closePanel])

  // Back, Forward and a typed fragment close it, as they do the account menu. Focus in the
  // panel goes back to the bell rather than staying on a control about to hide.
  useEffect(() => {
    if (!open) return
    const onPop = () => {
      const held = !!panelRef.current?.contains(document.activeElement)
      closePanel()
      if (held) buttonRef.current?.focus({ preventScroll: true })
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [open, closePanel])

  // Escape closes it from anywhere, so it also works after Safari's click on the bell, which
  // leaves focus on the page. Focus in the panel or nowhere goes back to the bell.
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing) return
      const back = focusLeftNowhere(panelRef.current)
      closePanel()
      if (back) buttonRef.current?.focus({ preventScroll: true })
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, closePanel])

  // Focus landing on something outside closes it, from the panel or from the page: Safari's click
  // on the bell, or a press on the panel's text, focuses nothing, and Tab then blurs nothing here.
  // Focus going nowhere (that press, the window losing focus) fires no focusin.
  useEffect(() => {
    if (!open) return
    const onFocusIn = (e: FocusEvent) => {
      if (e.target instanceof Node && !ref.current?.contains(e.target)) closePanel()
    }
    document.addEventListener('focusin', onFocusIn, true)
    return () => document.removeEventListener('focusin', onFocusIn, true)
  }, [open, closePanel])

  return (
    <div
      className="relative hidden lg:flex h-10 items-center"
      ref={ref}
    >
      <button
        ref={buttonRef}
        onClick={() => (open ? closePanel() : onOpenChange(true))}
        // Says whether the panel is open, as the drawer's button does.
        aria-expanded={open}
        aria-controls={panelId}
        className="relative flex items-center p-2 rounded-lg text-gray-300 hover:text-cyan-400 hover:bg-gray-800/50 transition-colors cursor-pointer"
        aria-label={`Notifications${unreadCount > 0 ? ` (${unreadCount} unread)` : ''}`}
      >
        <Bell className="w-5 h-5" />
        {unreadCount > 0 && (
          <span className="absolute -top-0.5 -right-0.5 min-w-[1.1rem] h-[1.1rem] px-1 flex items-center justify-center rounded-full bg-cyan-500 text-black text-[10px] font-semibold">
            {unreadCount > 9 ? '9+' : unreadCount}
          </span>
        )}
      </button>

      {/* Opening leaves visibility out of the transition, so Mark all read and the links can
          take focus in the frame the panel opens (a Tab straight after Enter); closing keeps
          it in, so the panel stays visible while it fades. The desktop nav menus do the same. */}
      <div ref={panelRef} id={panelId} className={`absolute right-0 top-full mt-2 w-80 bg-nav backdrop-blur-xl rounded-xl shadow-2xl border border-gray-700 z-50 overflow-hidden duration-200 ${open ? 'transition-[opacity,translate] opacity-100 visible translate-y-0 pointer-events-auto' : 'transition-all opacity-0 invisible translate-y-2 pointer-events-none'}`}>
        <div className="flex items-center justify-between px-4 py-3 border-b border-gray-700/50">
          {/* Focusable for Mark all read leaving with focus on it (markAllRef). */}
          <p ref={headingRef} tabIndex={-1} className="text-sm font-medium text-white">Notifications</p>
          {unreadCount > 0 && (
            <button
              ref={markAllRef}
              onClick={onMarkAllRead}
              // Busy while its request is out, and a second press sends nothing.
              aria-busy={markingAllRead}
              className="text-xs text-cyan-400 hover:text-cyan-300 transition-colors cursor-pointer aria-busy:cursor-progress"
            >
              <BusyLabel label="Mark all read" busy={markingAllRead} />
            </button>
          )}
          {/* The button keeps its name while busy, so the busy text is read out from here,
              and then the result, which outlasts the button. */}
          <span className="sr-only" aria-live="polite">{markingAllRead ? 'Marking all read…' : markedAll ? 'All marked read.' : ''}</span>
        </div>

        <div className="max-h-96 overflow-y-auto focus-inset">
          {awaiting ? (
            // Until the list is in, never "No notifications yet." Each box mirrors a row of two
            // lines, as most are, its bars shorter than their lines as in SearchResults:
            // 16 + 4 + 16 + 10 + 12 for 20 + 20 + 2 + 16.
            [1, 2, 3].map(i => (
              <div key={i} className="px-4 py-3 border-l-2 border-transparent animate-pulse">
                <div className="h-4 bg-gray-700 rounded" />
                <div className="h-4 w-1/2 mt-1 bg-gray-700 rounded" />
                <div className="h-3 w-12 mt-2.5 bg-gray-700/60 rounded" />
              </div>
            ))
          ) : loadFailed ? (
            <p className="px-4 py-6 text-sm text-gray-400 text-center">{NOTIFICATIONS_ERROR_MESSAGE}</p>
          ) : items.length === 0 ? (
            <p className="px-4 py-6 text-sm text-gray-400 text-center">No notifications yet.</p>
          ) : (
            items.map(n => (
              <PrefetchableLink
                key={n.id}
                to={n.url}
                // With the page, so it opens on the comment at once.
                onWarm={() => prefetchComments(n.content_type, n.content_id)}
                onClick={e => {
                  // Refetch the thread so the linked reply is present (cache may be stale).
                  const { queryKey } = commentsQuery(n.content_type, n.content_id)
                  void queryClient.invalidateQueries({ queryKey })
                  markRead(n.id)
                  // Focus leaves the fading panel at once, for the comment, which takes it as it lands.
                  if (e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) e.currentTarget.blur()
                  closePanel()
                }}
                className={`block px-4 py-3 text-sm rounded-none border-l-2 transition-[color,background-color] duration-150 ${n.is_read
                  ? 'border-transparent text-gray-400 hover:bg-gray-800/50 hover:border-gray-400'
                  : 'border-cyan-400 bg-cyan-500/5 text-gray-200 hover:bg-gray-800/50'
                  }`}
              >
                <span>
                  <span className="font-medium text-white">{n.actor_username ?? 'Someone'}</span>
                  {' replied to your comment on '}
                  <span className="text-cyan-400">{n.label}</span>
                </span>
                <div className="text-xs text-gray-500 mt-0.5">{timeAgo(n.created_at)}</div>
              </PrefetchableLink>
            ))
          )}
        </div>
      </div>
    </div>
  )
}
