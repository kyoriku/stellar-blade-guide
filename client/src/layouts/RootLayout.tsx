import { useEffect, type ReactNode } from 'react'
import { useLocation } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import Navbar from '../components/Navbar'
import ScrollToTop from '../components/ScrollToTop'
import Footer from '../components/Footer'
import ErrorBoundary from '../components/ErrorBoundary'
import ReplaceRoute from '../components/ReplaceRoute'
import { useAuth } from '../hooks/useAuth'
import { useNotifications, NOTIFICATIONS_KEY } from '../hooks/useNotifications'
import { markCrashed, useScrollMemory } from '../hooks/useScrollMemory'
import { lowercasePagePath } from '../utils/lowercasePath'

const NOTIF_STALE_MS = 30 * 1000

// children: the page, which App picks (its routes, or the 404 page for an address whose path
// isn't printable text), so the layout stays mounted through every navigation.
function RootLayout({ children }: { children: ReactNode }) {
  const { isAuthenticated, accessToken } = useAuth()
  const { refetch } = useNotifications()
  const queryClient = useQueryClient()
  const location = useLocation()
  // A link inside the app to an address with capitals goes to its lowercase spelling first.
  const lowercase = lowercasePagePath(location.pathname)
  useScrollMemory()

  // Keep the bell fresh on route changes (pairs with refetchOnWindowFocus +
  // refetchOnMount in the hook), staleness-guarded so rapid nav within the window
  // doesn't stack requests. Reply notifications surface in the bell only — no toast.
  // Token-gated, not just identity-gated: refetch() bypasses the query's
  // `enabled`, and the optimistic identity survives transient refresh failures —
  // navigating during an outage must not fire tokenless requests.
  useEffect(() => {
    if (!isAuthenticated || !accessToken) return
    const last = queryClient.getQueryState(NOTIFICATIONS_KEY)?.dataUpdatedAt ?? 0
    if (Date.now() - last > NOTIF_STALE_MS) void refetch()
  }, [location.pathname, isAuthenticated, accessToken, refetch, queryClient])

  return (
    <div
      // svh, not dvh: dvh grows when the mobile bars collapse, which would scroll
      // a page sized between the two viewports and snap it back to the top.
      className="flex flex-col min-h-svh bg-primary print:min-h-0"
    >
      {/* Before the page: a link's scroll to the top must come before the page's jump. */}
      <ScrollToTop />
      <Navbar />
      {/* Spacer for the out-of-flow fixed navbar, plus the gap above the footer,
          carried here so no page repeats them. Pages fill with flex-1, so the
          layout never needs to know the footer's height. */}
      {/* Phones only: the footer is a fifth of a phone screen, so on a short page
          it crowds the content and pulls it well above centre. Filling the
          viewport puts it below the fold instead. Desktop keeps the ordinary
          behaviour, where a short page simply ends and shows its footer. The
          navbar spacer and the footer gap are both inside this border box, so
          100svh needs no arithmetic. */}
      {/* The page's landmark, with the navbar's navigation and the footer outside it. */}
      <main className="flex flex-1 flex-col max-lg:min-h-svh print:min-h-0 pt-(--nav-height) pb-16">
        {/* A page that crashes keeps the navbar and footer; the next navigation clears it. */}
        <ErrorBoundary resetKey={location} onCatch={() => markCrashed(location)}>
          {lowercase
            ? <ReplaceRoute to={{ pathname: lowercase, search: location.search, hash: location.hash }} state={location.state as unknown} />
            : children}
        </ErrorBoundary>
      </main>
      <Footer />
    </div>
  )
}

export default RootLayout
