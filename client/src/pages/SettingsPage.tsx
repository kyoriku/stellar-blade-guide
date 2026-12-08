import { useCallback, useId, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { User, KeyRound, Trash2, Save, Eye, EyeOff } from 'lucide-react'
import { useAuth } from '../hooks/useAuth'
import { API_BASE_URL, readError, errorMessage } from '../services/api'
import { isValidUsername, USERNAME_RULE } from '../utils/validateUsername'
import { focusInPlace } from '../utils/focus'
import { entryNow, landFrom } from '../utils/historyEntry'
import {
  CURRENT_PASSWORD_MAX_LENGTH,
  CURRENT_PASSWORD_TOO_LONG,
  NEW_PASSWORD_MAX_LENGTH,
  NEW_PASSWORD_TOO_LONG,
  passwordTooLong,
} from '../utils/validatePassword'
import SEO from '../components/SEO'
import seo from '../constants/seo.json'
import { ADMIN_COPY } from '../constants/adminCopy'
import BusyLabel from '../components/BusyLabel'

// Shown, and read out by the section's live region, once each request lands.
const PROFILE_SAVED = 'Profile updated successfully.'
const PASSWORD_CHANGED = 'Password changed. Signing you out…'

export default function SettingsPage() {
  const { user, authFetch, logout, refreshToken } = useAuth()
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  // ── Profile ────────────────────────────────────────────────────────────────
  // Note: this runs before the `if (!user)` guard below, so it must be null-safe.
  const [username, setUsername] = useState(user?.username ?? '')
  const [avatarUrl, setAvatarUrl] = useState('')
  const [profileLoading, setProfileLoading] = useState(false)
  const [avatarRemoving, setAvatarRemoving] = useState(false)
  const [profileError, setProfileError] = useState<string | null>(null)
  const [profileSuccess, setProfileSuccess] = useState(false)
  // Remove leaves with its row once the avatar has gone, so the Profile heading takes the focus it
  // held. React detaches the ref before removing the button, so focus can still be read off it.
  const profileHeadingRef = useRef<HTMLHeadingElement>(null)
  const removeRef = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return
    return () => {
      const heading = profileHeadingRef.current
      if (heading && document.activeElement === button) focusInPlace(heading)
    }
  }, [])
  const usernameId = useId()
  const avatarUrlId = useId()

  // ── Password ───────────────────────────────────────────────────────────────
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [showCurrentPassword, setShowCurrentPassword] = useState(false)
  const [showNewPassword, setShowNewPassword] = useState(false)
  const [passwordLoading, setPasswordLoading] = useState(false)
  const [passwordError, setPasswordError] = useState<string | null>(null)
  const [passwordSuccess, setPasswordSuccess] = useState(false)
  const currentPasswordId = useId()
  const newPasswordId = useId()

  // ── Logout all ─────────────────────────────────────────────────────────────
  const [logoutAllLoading, setLogoutAllLoading] = useState(false)
  const [logoutAllError, setLogoutAllError] = useState<string | null>(null)

  // ── Delete account ─────────────────────────────────────────────────────────
  const [deleteConfirm, setDeleteConfirm] = useState('')
  const deleteConfirmId = useId()
  const [deleteLoading, setDeleteLoading] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  // Guard goes here, AFTER every hook above — early-returning before the
  // useState calls would call hooks conditionally (Rules of Hooks violation).
  // Route is protected, so user is normally set; this is a defensive fallback.
  // Below this point TypeScript narrows `user` to non-null (it's a const, so the
  // narrowing carries into the handler closures and JSX).
  if (!user) return null
  const isAdmin = user.role === 'admin'

  // Profile dirty-check — shared by the Save button (disabled state) and the
  // save handler, so the button enables only when a save would actually change
  // something. An empty Avatar URL field means "no change" (use Remove to clear);
  // comparing it against the current avatar would otherwise wipe it on every save.
  const trimmedUsername = username.trim()
  const trimmedAvatarUrl = avatarUrl.trim()
  const usernameChanged = trimmedUsername !== user.username
  const avatarChanged = trimmedAvatarUrl !== '' && trimmedAvatarUrl !== (user.avatar_url ?? '')
  const hasProfileChanges = usernameChanged || avatarChanged
  // Mirror the server's username rule (see utils/validateUsername) so the button
  // reflects true validity. The save is one combined PATCH, so an invalid username
  // must block it even when only the avatar changed (else the request 422s and
  // nothing saves). The server stays the final authority (e.g. uniqueness).
  const usernameValid = isValidUsername(username)
  const canSaveProfile = hasProfileChanges && (!usernameChanged || usernameValid)

  // Every button here is busy rather than disabled while its request is out, so a
  // second press comes to its handler, which turns it away, as it does a press while
  // the button is refused.
  const handleRemoveAvatar = async () => {
    // A save is the same PATCH, so a Remove waits for it.
    if (avatarRemoving || profileLoading) return
    setProfileError(null)
    setProfileSuccess(false)
    setAvatarRemoving(true)
    try {
      const res = await authFetch(`${API_BASE_URL}/users/me`, {
        method: 'PATCH',
        body: JSON.stringify({ avatar_url: '' }),
      })
      if (!res.ok) {
        throw new Error(await readError(res, 'Failed to remove avatar'))
      }
      await refreshToken()
      setProfileSuccess(true)
      setTimeout(() => setProfileSuccess(false), 3000)
    } catch (err) {
      setProfileError(errorMessage(err, 'Failed to remove avatar'))
    } finally {
      setAvatarRemoving(false)
    }
  }

  const handleProfileSave = async (e: React.FormEvent) => {
    e.preventDefault()
    if (profileLoading || avatarRemoving || !canSaveProfile) return
    setProfileError(null)
    setProfileSuccess(false)
    setProfileLoading(true)
    try {
      const body: Record<string, string> = {}
      if (usernameChanged) body.username = trimmedUsername
      if (avatarChanged) body.avatar_url = trimmedAvatarUrl

      if (Object.keys(body).length === 0) {
        setProfileSuccess(true)
        return
      }

      const res = await authFetch(`${API_BASE_URL}/users/me`, {
        method: 'PATCH',
        body: JSON.stringify(body),
      })

      if (!res.ok) {
        throw new Error(await readError(res, 'Failed to update profile'))
      }

      await res.json()  // consume response but don't need the data
      await refreshToken()
      setAvatarUrl('')
      setProfileSuccess(true)
      setTimeout(() => setProfileSuccess(false), 3000)
    } catch (err) {
      setProfileError(errorMessage(err, 'Failed to update profile'))
    } finally {
      setProfileLoading(false)
    }
  }

  const handlePasswordChange = async (e: React.FormEvent) => {
    e.preventDefault()
    if (passwordLoading || !currentPassword || !newPassword) return
    setPasswordError(null)
    setPasswordSuccess(false)
    if (passwordTooLong(currentPassword, CURRENT_PASSWORD_MAX_LENGTH)) {
      setPasswordError(CURRENT_PASSWORD_TOO_LONG)
      return
    }
    if (passwordTooLong(newPassword, NEW_PASSWORD_MAX_LENGTH)) {
      setPasswordError(NEW_PASSWORD_TOO_LONG)
      return
    }
    // A reader who moves on meanwhile is signed out where they went.
    const entry = entryNow()
    setPasswordLoading(true)
    try {
      const res = await authFetch(`${API_BASE_URL}/auth/change-password`, {
        method: 'POST',
        body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }),
      })

      if (!res.ok) {
        throw new Error(await readError(res, 'Failed to change password'))
      }

      setPasswordSuccess(true)
      setCurrentPassword('')
      setNewPassword('')
      setTimeout(() => {
        // change-password revokes all sessions, so to sign in, in Settings' place.
        void logout()
        landFrom(entry, navigate, '/login')
      }, 2000)
    } catch (err) {
      setPasswordError(errorMessage(err, 'Failed to change password'))
    } finally {
      setPasswordLoading(false)
    }
  }

  const handleLogoutAll = async () => {
    if (logoutAllLoading) return
    setLogoutAllError(null)
    // A reader who moves on meanwhile is signed out where they went.
    const entry = entryNow()
    setLogoutAllLoading(true)
    try {
      const res = await authFetch(`${API_BASE_URL}/auth/logout-all`, { method: 'POST' })
      if (!res.ok) throw new Error(await readError(res, 'Failed to sign out of all devices'))
      void logout()
      landFrom(entry, navigate, '/login')
    } catch (err) {
      setLogoutAllError(errorMessage(err, 'Failed to sign out of all devices'))
    } finally {
      setLogoutAllLoading(false)
    }
  }

  const handleDeleteAccount = async () => {
    if (deleteLoading || deleteConfirm !== user.username) return
    setDeleteError(null)
    // A reader who moves on meanwhile stays where they went.
    const entry = entryNow()
    setDeleteLoading(true)
    try {
      const res = await authFetch(`${API_BASE_URL}/users/me`, { method: 'DELETE' })
      if (!res.ok) throw new Error(await readError(res, 'Failed to delete account'))
      // The account's comments are erased now, but this tab may still hold them as they
      // were, text and all, for minutes. Drop them so the next page asks again.
      queryClient.removeQueries({ queryKey: ['comments'] })
      // Leave Settings before signing out: once the user is gone, its protected route
      // redirects to /login, which raced a navigation made after the sign-out. Replacing
      // the entry also keeps Back from returning to it.
      landFrom(entry, navigate, '/')
      await logout()
    } catch (err) {
      setDeleteError(errorMessage(err, 'Failed to delete account'))
    } finally {
      setDeleteLoading(false)
    }
  }

  return (
    <div className="flex-1 bg-primary pt-12 px-4">
      <SEO
        title={seo.noindex['/settings'].title}
        description={seo.noindex['/settings'].description}
        noindex
      />

      <div className="max-w-2xl mx-auto space-y-6">
        <h1 className="text-2xl font-bold text-gray-100">Account Settings</h1>

        {/* ── Profile ─────────────────────────────────────────────────────── */}
        <section className="bg-secondary border border-gray-800 rounded-xl p-6">
          <div className="flex items-center gap-2 mb-6">
            <User className="w-5 h-5 text-cyan-400" />
            <h2 ref={profileHeadingRef} className="text-lg font-semibold text-gray-100">Profile</h2>
          </div>

          <form onSubmit={(e) => void handleProfileSave(e)} className="space-y-4">
            {profileError && (
              <div role="alert" className="px-4 py-3 rounded-lg bg-red-500/10 border border-red-500/20 text-red-400 text-sm">
                {profileError}
              </div>
            )}
            {profileSuccess && (
              <div className="px-4 py-3 rounded-lg bg-green-500/10 border border-green-500/20 text-green-400 text-sm">
                {PROFILE_SAVED}
              </div>
            )}

            <div>
              <label htmlFor={usernameId} className="block text-sm font-medium text-gray-300 mb-1.5">
                Username
              </label>
              <input
                id={usernameId}
                type="text"
                value={username}
                onChange={e => setUsername(e.target.value)}
                // Held while a save or a Remove is out, as the comment editor's box is:
                // a save clears or replaces what's here, so typing meanwhile would be lost.
                readOnly={profileLoading || avatarRemoving}
                className="w-full px-3.5 py-2.5 rounded-lg bg-primary border border-gray-700 text-white placeholder-gray-500 focus:outline-hidden focus:border-cyan-500 focus:ring-1 focus:ring-cyan-500/30 transition-colors text-sm"
                placeholder="yourname"
              />
              <p className={`mt-1.5 text-xs ${usernameChanged && !usernameValid ? 'text-red-400' : 'text-gray-400'}`}>
                {USERNAME_RULE}
              </p>
            </div>

            <div>
              <label htmlFor={avatarUrlId} className="block text-sm font-medium text-gray-300 mb-1.5">
                Avatar URL
              </label>
              <input
                id={avatarUrlId}
                type="url"
                value={avatarUrl}
                onChange={e => setAvatarUrl(e.target.value)}
                // Held while a save or a Remove is out, as the comment editor's box is:
                // a save clears or replaces what's here, so typing meanwhile would be lost.
                readOnly={profileLoading || avatarRemoving}
                className="w-full px-3.5 py-2.5 rounded-lg bg-primary border border-gray-700 text-white placeholder-gray-400 focus:outline-hidden focus:border-cyan-500 focus:ring-1 focus:ring-cyan-500/30 transition-colors text-sm"
                placeholder="https://example.com/avatar.png"
              />
            </div>

            {/* Avatar preview */}
            {user.avatar_url && (
              <div className="flex items-center gap-3">
                <img
                  src={user.avatar_url}
                  alt="Current avatar"
                  className="w-10 h-10 rounded-full object-cover border border-gray-700"
                />
                <span className="text-xs text-gray-400">Current avatar</span>
                <button
                  ref={removeRef}
                  type="button"
                  onClick={() => void handleRemoveAvatar()}
                  // Busy while its own request is out; refused, and dimmed, while a save is.
                  aria-busy={avatarRemoving}
                  aria-disabled={!avatarRemoving && profileLoading}
                  className="text-xs text-red-400 hover:text-red-300 transition-colors cursor-pointer aria-busy:cursor-progress aria-disabled:opacity-50 aria-disabled:cursor-not-allowed"
                >
                  <BusyLabel label="Remove" busy={avatarRemoving} />
                </button>
              </div>
            )}

            <div className="flex justify-end">
              <button
                type="submit"
                // Busy rather than disabled while it saves, so it keeps focus and doesn't
                // dim. Refused, and dimmed, while nothing would change or a Remove is out.
                aria-busy={profileLoading}
                aria-disabled={!profileLoading && (avatarRemoving || !canSaveProfile)}
                className="flex items-center px-4 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 aria-disabled:bg-cyan-500/50 aria-disabled:hover:bg-cyan-500/50 aria-disabled:cursor-not-allowed aria-busy:cursor-progress text-black font-semibold text-sm transition-all duration-200 cursor-pointer"
              >
                <BusyLabel label="Save changes" busy={profileLoading} icon={<Save className="w-4 h-4" />} />
              </button>
              {/* Save changes and Remove keep their names while busy, so their busy text,
                  and then the result, are read out from here. */}
              <span className="sr-only" aria-live="polite">
                {avatarRemoving ? 'Removing…' : profileLoading ? 'Saving…' : profileSuccess ? PROFILE_SAVED : ''}
              </span>
            </div>
          </form>
        </section>

        {/* ── Security ────────────────────────────────────────────────────── */}
        <section className="bg-secondary border border-gray-800 rounded-xl p-6">
          <div className="flex items-center gap-2 mb-6">
            <KeyRound className="w-5 h-5 text-cyan-400" />
            <h2 className="text-lg font-semibold text-gray-100">Security</h2>
          </div>

          {/* One account, one way in: a provider-only account has no password and is never
              offered one, so it gets a sentence instead of a form it could not use. `=== false`,
              not falsy: on a cache written before the field existed it is undefined, and
              unknown keeps showing the form, as it always did. */}
          {user.has_password === false ? (
            <div>
              <p className="text-sm font-medium text-gray-300">Password</p>
              <p className="text-xs text-gray-400 mt-0.5">
                This account signs in with Google or Discord and has no password.
              </p>
            </div>
          ) : (
            <form onSubmit={(e) => void handlePasswordChange(e)} className="space-y-4">
              {passwordError && (
                <div role="alert" className="px-4 py-3 rounded-lg bg-red-500/10 border border-red-500/20 text-red-400 text-sm">
                  {passwordError}
                </div>
              )}
              {passwordSuccess && (
                <div className="px-4 py-3 rounded-lg bg-green-500/10 border border-green-500/20 text-green-400 text-sm">
                  {PASSWORD_CHANGED}
                </div>
              )}

              <div>
                <label htmlFor={currentPasswordId} className="block text-sm font-medium text-gray-300 mb-1.5">
                  Current password
                </label>
                <div className="relative">
                  <input
                    id={currentPasswordId}
                    type={showCurrentPassword ? 'text' : 'password'}
                    value={currentPassword}
                    onChange={e => setCurrentPassword(e.target.value)}
                    // Held while the change is out: a success empties both fields.
                    readOnly={passwordLoading}
                    autoComplete="current-password"
                    required
                    className="w-full px-3.5 py-2.5 rounded-lg bg-primary border border-gray-700 text-white placeholder-gray-400 focus:outline-hidden focus:border-cyan-500 focus:ring-1 focus:ring-cyan-500/30 transition-colors text-sm pr-10"
                    placeholder="••••••••"
                  />
                  <button
                    type="button"
                    onClick={() => setShowCurrentPassword(p => !p)}
                    // The eye has no text, so the name is here; pressed while the password shows. The padding
                    // makes a 28px target, and the right margin takes it back so the eye stays put.
                    aria-label="Show current password"
                    aria-pressed={showCurrentPassword}
                    className="absolute right-3 top-1/2 -translate-y-1/2 p-1.5 -mr-1.5 text-gray-400 hover:text-gray-300 transition-colors cursor-pointer"
                  >
                    {showCurrentPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label htmlFor={newPasswordId} className="block text-sm font-medium text-gray-300 mb-1.5">
                  New password
                </label>
                <div className="relative">
                  <input
                    id={newPasswordId}
                    type={showNewPassword ? 'text' : 'password'}
                    value={newPassword}
                    onChange={e => setNewPassword(e.target.value)}
                    readOnly={passwordLoading}
                    autoComplete="new-password"
                    required
                    className="w-full px-3.5 py-2.5 rounded-lg bg-primary border border-gray-700 text-white placeholder-gray-400 focus:outline-hidden focus:border-cyan-500 focus:ring-1 focus:ring-cyan-500/30 transition-colors text-sm pr-10"
                    placeholder="••••••••"
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPassword(p => !p)}
                    // The eye has no text, so the name is here; pressed while the password shows. The padding
                    // makes a 28px target, and the right margin takes it back so the eye stays put.
                    aria-label="Show new password"
                    aria-pressed={showNewPassword}
                    className="absolute right-3 top-1/2 -translate-y-1/2 p-1.5 -mr-1.5 text-gray-400 hover:text-gray-300 transition-colors cursor-pointer"
                  >
                    {showNewPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                <p className="mt-1.5 text-xs text-gray-400">Minimum 8 characters.</p>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  // Busy rather than disabled while it saves, so it keeps focus and doesn't
                  // dim. Refused, and dimmed, while either field is empty.
                  aria-busy={passwordLoading}
                  aria-disabled={!passwordLoading && (!currentPassword || !newPassword)}
                  className="flex items-center px-4 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 aria-disabled:bg-cyan-500/50 aria-disabled:hover:bg-cyan-500/50 aria-disabled:cursor-not-allowed aria-busy:cursor-progress text-black font-semibold text-sm transition-all duration-200 cursor-pointer"
                >
                  <BusyLabel label="Update password" busy={passwordLoading} />
                </button>
                {/* The button keeps its name while busy, so its busy text, and then the
                    result, are read out from here. */}
                <span className="sr-only" aria-live="polite">{passwordLoading ? 'Updating…' : passwordSuccess ? PASSWORD_CHANGED : ''}</span>
              </div>
            </form>
          )}

          <div className="mt-6 pt-6 border-t border-gray-800">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-medium text-gray-300">Sign out of all devices</p>
                <p className="text-xs text-gray-400 mt-0.5">Revokes all active sessions everywhere.</p>
              </div>
              <button
                onClick={() => void handleLogoutAll()}
                // Busy rather than disabled while it signs out, so it keeps focus.
                aria-busy={logoutAllLoading}
                className="px-4 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 aria-busy:cursor-progress text-white text-sm font-semibold transition-all duration-200 cursor-pointer"
              >
                <BusyLabel label="Sign out" busy={logoutAllLoading} />
              </button>
              {/* The button keeps its name while busy, so the busy text is read out from here. */}
              <span className="sr-only" aria-live="polite">{logoutAllLoading ? 'Signing out…' : ''}</span>
            </div>
            {logoutAllError && (
              <p role="alert" className="mt-2 text-xs text-red-400">{logoutAllError}</p>
            )}
          </div>
        </section>

        {/* ── Danger Zone ──────────────────────────────────────────────────── */}
        <section className="bg-secondary border border-red-500/20 rounded-xl p-6">
          <div className={`flex items-center gap-2 ${isAdmin ? 'mb-4' : 'mb-2'}`}>
            <Trash2 className="w-5 h-5 text-red-400" />
            <h2 className="text-lg font-semibold text-gray-100">Danger Zone</h2>
          </div>

          {/* The server refuses to delete an admin account, from here or the admin
              page, so the site can't lose its only admin through the app; the form
              would only end in that refusal. */}
          {isAdmin ? (
            <p className="px-4 py-3 rounded-lg bg-gray-800/60 border border-gray-700 text-sm text-gray-300">
              {ADMIN_COPY.settingsRefusal}
            </p>
          ) : (
            <>
              <p className="text-gray-400 text-sm mb-6">
                Permanently delete your account, your progress, and your notifications, and erase the text of your comments. This cannot be undone.
              </p>

              {deleteError && (
                <div role="alert" className="px-4 py-3 rounded-lg bg-red-500/10 border border-red-500/20 text-red-400 text-sm mb-4">
                  {deleteError}
                </div>
              )}

              <div className="space-y-3">
                <div>
                  {/* wrap-anywhere: a username can run 50 characters with nowhere to break. */}
                  <label htmlFor={deleteConfirmId} className="block text-sm font-medium text-gray-300 mb-1.5 wrap-anywhere">
                    Type <span className="text-white font-mono">{user.username}</span> to confirm
                  </label>
                  <input
                    id={deleteConfirmId}
                    type="text"
                    value={deleteConfirm}
                    onChange={e => setDeleteConfirm(e.target.value)}
                    // Held while the delete is out, as the dialogs' typed words are.
                    readOnly={deleteLoading}
                    // The match is exact, so a phone must not capitalize, correct or fill it.
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    autoComplete="off"
                    // outline-hidden, not outline-none: forced colors still draws it.
                    className="w-full px-3.5 py-2.5 rounded-lg bg-primary border border-gray-700 text-white placeholder-gray-400 focus:outline-hidden focus:border-red-500 focus:ring-1 focus:ring-red-500/30 transition-colors text-sm"
                    placeholder={user.username}
                  />
                </div>

                {/* One box, so the live region doesn't count as the last row. */}
                <div>
                  <button
                    onClick={() => void handleDeleteAccount()}
                    // Busy rather than disabled while it deletes, so it keeps focus. Refused,
                    // and dimmed, until the username is typed exactly.
                    aria-busy={deleteLoading}
                    aria-disabled={!deleteLoading && deleteConfirm !== user.username}
                    className="flex items-center px-4 py-2 rounded-lg bg-red-500/10 hover:bg-red-500/20 border border-red-500/30 hover:border-red-500/50 aria-disabled:opacity-40 aria-disabled:cursor-not-allowed aria-disabled:hover:bg-red-500/10 aria-disabled:hover:border-red-500/30 aria-busy:cursor-progress text-red-400 font-semibold text-sm transition-all duration-200 cursor-pointer"
                  >
                    <BusyLabel label="Delete my account" busy={deleteLoading} icon={<Trash2 className="w-4 h-4" />} />
                  </button>
                  {/* The button keeps its name while busy, so the busy text is read out from here. */}
                  <span className="sr-only" aria-live="polite">{deleteLoading ? 'Deleting…' : ''}</span>
                </div>
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  )
}