import { useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { Eye, EyeOff, UserPlus } from 'lucide-react'
import { useAuth } from '../hooks/useAuth'
import { API_BASE_URL, errorMessage } from '../services/api'
import { returnPath } from '../utils/returnPath'
import { entryNow, landFrom } from '../utils/historyEntry'
import { useSkippedLanding } from '../hooks/useSkippedLanding'
import { removeItem, storageProblem, writeItem } from '../utils/storage'
import { NEW_PASSWORD_MAX_LENGTH, NEW_PASSWORD_TOO_LONG, passwordTooLong } from '../utils/validatePassword'
import SEO from '../components/SEO'
import BusyLabel from '../components/BusyLabel'
import StorageNotice from '../components/StorageNotice'
import seo from '../constants/seo.json'

export default function RegisterPage() {
  const { register, user } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()

  const [email, setEmail] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [isSubmitting, setIsSubmitting] = useState(false)

  // Read once, at first render: without site storage a sign-in can't last (the next
  // reload or tab focus ends it), so the card says so in place of its controls.
  const [storageIssue] = useState(() => storageProblem())

  // Same return path as the login page: the comment prompt and the login page's
  // footer say where the visitor was, so the new account lands back there.
  const from = returnPath((location.state as { from?: string })?.from)
  // Signed in while the reader was elsewhere: Back or Forward to this page goes on to its landing.
  useSkippedLanding(!!user)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    // The button is busy rather than disabled, so a second press, or Enter in a field,
    // comes here while the first is out.
    if (isSubmitting) return
    setError(null)
    if (passwordTooLong(password, NEW_PASSWORD_MAX_LENGTH)) {
      setError(NEW_PASSWORD_TOO_LONG)
      return
    }
    // A reader who moves on while it signs them in stays where they went.
    const entry = entryNow()
    setIsSubmitting(true)
    try {
      await register(email, username, password)
      landFrom(entry, navigate, from)
    } catch (err) {
      setError(errorMessage(err, 'Registration failed'))
    } finally {
      setIsSubmitting(false)
    }
  }

  // The provider flow leaves the SPA, so the return path rides in localStorage,
  // written on every press so a value left by an abandoned press elsewhere can
  // never steer this one; a press that can't write it clears the old one instead.
  const handleOAuthLogin = (provider: 'google' | 'discord') => {
    if (!writeItem('oauth_redirect', from)) removeItem('oauth_redirect')
    window.location.href = `${API_BASE_URL}/auth/${provider}`
  }

  return (
    <div className="flex-1 bg-primary flex items-center justify-center px-4 py-12">
      <SEO
        title={seo.noindex['/register'].title}
        description={seo.noindex['/register'].description}
        noindex
      />

      <div className="w-full max-w-md">
        {/* Header */}
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center w-14 h-14 rounded-full bg-cyan-400/10 border border-cyan-400/20 mb-4">
            <UserPlus className="w-6 h-6 text-cyan-400" />
          </div>
          <h1 className="text-3xl font-bold text-gray-100 mb-2">Create account</h1>
          <p className="text-gray-400">Join the community</p>
        </div>

        {/* Card */}
        <div className="bg-secondary border border-gray-800 rounded-xl p-6 shadow-xl">
          {storageIssue ? (
            <StorageNotice problem={storageIssue} page="register" />
          ) : (
            <>
              {/* OAuth buttons */}
              <div className="space-y-3 mb-6">
                <button
                  onClick={() => handleOAuthLogin('google')}
                  className="flex items-center justify-center gap-3 w-full py-2.5 px-4 rounded-lg border border-gray-700 bg-primary hover:bg-gray-800/60 hover:border-gray-600 transition-all duration-200 text-gray-300 hover:text-white text-sm font-medium cursor-pointer"
                >
                  <svg className="w-4 h-4" viewBox="0 0 24 24">
                    <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                    <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                    <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
                    <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
                  </svg>
                  Continue with Google
                </button>

                <button
                  onClick={() => handleOAuthLogin('discord')}
                  className="flex items-center justify-center gap-3 w-full py-2.5 px-4 rounded-lg border border-gray-700 bg-primary hover:bg-gray-800/60 hover:border-gray-600 transition-all duration-200 text-gray-300 hover:text-white text-sm font-medium cursor-pointer"
                >
                  <svg className="w-4 h-4" viewBox="0 0 24 24" fill="#5865F2">
                    <path d="M20.317 4.492c-1.53-.69-3.17-1.2-4.885-1.49a.075.075 0 0 0-.079.036c-.21.369-.444.85-.608 1.23a18.566 18.566 0 0 0-5.487 0 12.36 12.36 0 0 0-.617-1.23A.077.077 0 0 0 8.562 3c-1.714.29-3.354.8-4.885 1.491a.07.07 0 0 0-.032.027C.533 9.093-.32 13.555.099 17.961a.08.08 0 0 0 .031.055 20.03 20.03 0 0 0 5.993 2.98.078.078 0 0 0 .084-.026c.462-.62.874-1.275 1.226-1.963.021-.04.001-.088-.041-.104a13.201 13.201 0 0 1-1.872-.878.075.075 0 0 1-.008-.125c.126-.093.252-.19.372-.287a.075.075 0 0 1 .078-.01c3.927 1.764 8.18 1.764 12.061 0a.075.075 0 0 1 .079.009c.12.098.245.195.372.288a.075.075 0 0 1-.006.125c-.598.344-1.22.635-1.873.877a.075.075 0 0 0-.041.105c.36.687.772 1.341 1.225 1.962a.077.077 0 0 0 .084.028 19.963 19.963 0 0 0 6.002-2.981.076.076 0 0 0 .032-.054c.5-5.094-.838-9.52-3.549-13.442a.06.06 0 0 0-.031-.028z" />
                  </svg>
                  Continue with Discord
                </button>
              </div>

              {/* Divider */}
              <div className="relative mb-6">
                <div className="absolute inset-0 flex items-center">
                  <div className="w-full border-t border-gray-700" />
                </div>
                <div className="relative flex justify-center text-xs">
                  <span className="px-3 bg-secondary text-gray-400">or continue with email</span>
                </div>
              </div>

              {/* Form */}
              <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
                {error && (
                  <div role="alert" className="px-4 py-3 rounded-lg bg-red-500/10 border border-red-500/20 text-red-400 text-sm">
                    {error}
                  </div>
                )}

                <div>
                  <label htmlFor="email" className="block text-sm font-medium text-gray-300 mb-1.5">
                    Email
                  </label>
                  <input
                    id="email"
                    type="email"
                    autoComplete="username"
                    required
                    value={email}
                    onChange={e => setEmail(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-lg bg-primary border border-gray-700 text-white placeholder-gray-500 focus:outline-hidden focus:border-cyan-500 focus:ring-1 focus:ring-cyan-500/30 transition-colors text-sm"
                    placeholder="you@example.com"
                  />
                </div>

                <div>
                  <label htmlFor="username" className="block text-sm font-medium text-gray-300 mb-1.5">
                    Username
                  </label>
                  <input
                    id="username"
                    type="text"
                    autoComplete="off"
                    required
                    value={username}
                    onChange={e => setUsername(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-lg bg-primary border border-gray-700 text-white placeholder-gray-500 focus:outline-hidden focus:border-cyan-500 focus:ring-1 focus:ring-cyan-500/30 transition-colors text-sm"
                    placeholder="yourname"
                  />
                  <p className="mt-1.5 text-xs text-gray-500">
                    Letters, numbers, hyphens and underscores only. 3–50 characters.
                  </p>
                </div>

                <div>
                  <label htmlFor="password" className="block text-sm font-medium text-gray-300 mb-1.5">
                    Password
                  </label>
                  <div className="relative">
                    <input
                      id="password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      required
                      value={password}
                      onChange={e => setPassword(e.target.value)}
                      className="w-full px-3.5 py-2.5 rounded-lg bg-primary border border-gray-700 text-white placeholder-gray-500 focus:outline-hidden focus:border-cyan-500 focus:ring-1 focus:ring-cyan-500/30 transition-colors text-sm pr-10"
                      placeholder="••••••••"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(p => !p)}
                      // The eye has no text, so the name is here; pressed while the password shows. The padding
                      // makes a 28px target, and the right margin takes it back so the eye stays put.
                      aria-label="Show password"
                      aria-pressed={showPassword}
                      className="absolute right-3 top-1/2 -translate-y-1/2 p-1.5 -mr-1.5 text-gray-500 hover:text-gray-300 transition-colors cursor-pointer"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                  <p className="mt-1.5 text-xs text-gray-500">Minimum 8 characters.</p>
                </div>

                {/* One box, so the live region doesn't count as the form's last row. */}
                <div>
                  <button
                    type="submit"
                    // Busy rather than disabled while it signs up, so it keeps focus and doesn't dim.
                    aria-busy={isSubmitting}
                    className="w-full py-2.5 px-4 rounded-lg bg-cyan-500 hover:bg-cyan-400 aria-busy:cursor-progress text-black font-semibold text-sm transition-all duration-200 mt-2 cursor-pointer"
                  >
                    <BusyLabel label="Create account" busy={isSubmitting} />
                  </button>
                  {/* The button keeps its name while busy, so the busy text is read out from here. */}
                  <span className="sr-only" aria-live="polite">{isSubmitting ? 'Creating account…' : ''}</span>
                </div>
              </form>
            </>
          )}
        </div>

        {/* Footer, hidden with the controls: the other page shows the same notice. */}
        {!storageIssue && (
          <p className="text-center text-gray-400 text-sm mt-6">
            Already have an account?{' '}
            <Link to="/login" state={{ from }} className="text-cyan-400 hover:text-cyan-300 transition-colors font-medium">
              Sign in
            </Link>
          </p>
        )}
      </div>
    </div>
  )
}