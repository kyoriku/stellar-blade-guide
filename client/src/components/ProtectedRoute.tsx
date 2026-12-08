import { useLocation } from 'react-router-dom'
import { useAuth } from '../hooks/useAuth'
import { usePageReady } from '../hooks/useScrollMemory'
import ErrorPage from '../pages/ErrorPage'
import ReplaceRoute from './ReplaceRoute'
import { skippedLanding } from '../utils/historyEntry'

export default function ProtectedRoute({
  children,
  renderWhileRestoring = false,
  adminOnly = false,
}: {
  children: React.ReactNode
  // Opt-in for pages whose loading chrome is fully static (no user data in
  // the shell): render it during the auth-restore round-trip instead of the
  // one-viewport spinner, so the page doesn't jump from a short spinner page
  // (footer visible) to full height. The guard still redirects once auth
  // resolves. Default stays the spinner — pages like Settings read `user` at
  // mount and must not render before the session is confirmed.
  renderWhileRestoring?: boolean
  // The admin page: anyone signed in without the admin role sees the same 404 page
  // an unknown path gets. That hides nothing (the server's head for /admin, the API's
  // 401 and 403, and the bundle all show the page exists); the server checks the role
  // on every request, and this only decides what renders.
  adminOnly?: boolean
}) {
  const { user, isLoading } = useAuth()
  const location = useLocation()
  usePageReady(!isLoading || (renderWhileRestoring && !adminOnly))

  if (isLoading) {
    if (renderWhileRestoring && !adminOnly) return <>{children}</>
    return (
      <div className="bg-primary flex flex-1 items-center justify-center">
        <div className="w-6 h-6 border-2 border-cyan-400 border-t-transparent rounded-full animate-spin" />
      </div>
    )
  }

  if (!user) {
    // Settings signed out or deleted the account while the reader was elsewhere: back on its
    // entry, the page goes on to where it would have landed.
    const landing = skippedLanding({ key: location.key, path: location.pathname })
    if (landing) return <ReplaceRoute to={landing.to} state={landing.state} />
    return <ReplaceRoute to="/login" state={{ from: location.pathname }} />
  }

  if (adminOnly && user.role !== 'admin') return <ErrorPage />

  return <>{children}</>
}
