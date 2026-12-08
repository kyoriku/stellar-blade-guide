import { useId, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { Eye, EyeOff, KeyRound } from 'lucide-react'
import { useAuth } from '../hooks/useAuth'
import SEO from '../components/SEO'
import BusyLabel from '../components/BusyLabel'
import seo from '../constants/seo.json'
import { API_BASE_URL, readError, errorMessage } from '../services/api'
import { NEW_PASSWORD_MAX_LENGTH, NEW_PASSWORD_TOO_LONG, passwordTooLong } from '../utils/validatePassword'
import { focusIfLeftNowhere } from '../utils/focus'
import { entryNow, landFrom } from '../utils/historyEntry'
import { useSkippedLanding } from '../hooks/useSkippedLanding'

export default function ResetPasswordPage() {
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const { user, logout } = useAuth()
  const token = searchParams.get('token')

  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState(false)
  const successTextId = useId()
  // Reset while the reader was elsewhere: Back or Forward to this spent link goes on to sign in.
  useSkippedLanding(true)

  if (!token) {
    return (
      <div className="flex-1 bg-primary flex items-center justify-center px-4 py-12">
        <div className="text-center">
          <p className="text-red-400 mb-4">Invalid or missing reset token.</p>
          <Link to="/forgot-password" className="text-cyan-400 hover:text-cyan-300 transition-colors text-sm">
            Request a new reset link
          </Link>
        </div>
      </div>
    )
  }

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
    // A reader who moves on while it resets stays where they went.
    const entry = entryNow()
    setIsSubmitting(true)
    try {
      const res = await fetch(`${API_BASE_URL}/auth/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, new_password: password }),
      })
      if (!res.ok) {
        throw new Error(await readError(res, 'Failed to reset password'))
      }
      setSuccess(true)
      // The reset revoked every session, this browser's included, but the token
      // in memory stays valid for up to 15 minutes. Tear down now so the navbar
      // reads signed out at once and the next rotation cannot surface the
      // revocation minutes later as an unexplained "session expired".
      if (user) void logout()
      setTimeout(() => landFrom(entry, navigate, '/login'), 3000)
    } catch (err) {
      setError(errorMessage(err, 'Failed to reset password'))
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <div className="flex-1 bg-primary flex items-center justify-center px-4 py-12">
      <SEO
        title={seo.noindex['/reset-password'].title}
        description={seo.noindex['/reset-password'].description}
        noindex
      />

      <div className="w-full max-w-md">
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center w-14 h-14 rounded-full bg-cyan-400/10 border border-cyan-400/20 mb-4">
            <KeyRound className="w-6 h-6 text-cyan-400" />
          </div>
          <h1 className="text-3xl font-bold text-gray-100 mb-2">Set new password</h1>
          <p className="text-gray-400">Choose something strong</p>
        </div>

        <div className="bg-secondary border border-gray-800 rounded-xl p-6 shadow-xl">
          {success ? (
            <div className="text-center py-4">
              <div className="w-12 h-12 rounded-full bg-green-500/10 border border-green-500/20 flex items-center justify-center mx-auto mb-4">
                <svg className="w-6 h-6 text-green-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                </svg>
              </div>
              {/* Takes focus in place of the form, and reads out where it goes next. */}
              <h2 ref={focusIfLeftNowhere} tabIndex={-1} aria-describedby={successTextId} className="text-gray-100 font-semibold mb-2">Password updated</h2>
              <p id={successTextId} className="text-gray-400 text-sm">Redirecting you to login…</p>
            </div>
          ) : (
            <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
              {error && (
                <div role="alert" className="px-4 py-3 rounded-lg bg-red-500/10 border border-red-500/20 text-red-400 text-sm">
                  {error}
                </div>
              )}

              <div>
                <label htmlFor="password" className="block text-sm font-medium text-gray-300 mb-1.5">
                  New password
                </label>
                <div className="relative">
                  <input
                    id="password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    required
                    minLength={8}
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
                <p className="mt-1.5 text-xs text-gray-400">Minimum 8 characters.</p>
              </div>

              {/* One box, so the live region doesn't count as the form's last row. */}
              <div>
                <button
                  type="submit"
                  // Busy rather than disabled while it saves, so it keeps focus and doesn't dim.
                  aria-busy={isSubmitting}
                  className="w-full py-2.5 px-4 rounded-lg bg-cyan-500 hover:bg-cyan-400 aria-busy:cursor-progress text-black font-semibold text-sm transition-all duration-200 cursor-pointer"
                >
                  <BusyLabel label="Update password" busy={isSubmitting} />
                </button>
                {/* The button keeps its name while busy, so the busy text is read out from here. */}
                <span className="sr-only" aria-live="polite">{isSubmitting ? 'Updating…' : ''}</span>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  )
}