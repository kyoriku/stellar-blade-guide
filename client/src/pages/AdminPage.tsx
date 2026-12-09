import { useCallback, useEffect, useId, useLayoutEffect, useReducer, useRef, useState } from 'react'
import type { MouseEvent } from 'react'
import { Link, NavigationType, useLocation, useNavigate, useNavigationType } from 'react-router-dom'
import { ChevronLeft, ChevronRight, Search, Users, UserX, X } from 'lucide-react'
import SEO from '../components/SEO'
import ConfirmModal from '../components/ConfirmModal'
import BusyLabel from '../components/BusyLabel'
import AdminUserRow from '../components/admin/AdminUserRow'
import { useAuth } from '../hooks/useAuth'
import { useAdminUsers } from '../hooks/useAdminUsers'
import type { AdminUser } from '../hooks/useAdminUsers'
import { noteJump, usePageReady } from '../hooks/useScrollMemory'
import { useToast } from '../context/ToastContext'
import { ApiError } from '../services/api'
import { ADMIN_COPY } from '../constants/adminCopy'
import seo from '../constants/seo.json'
import { adminErrorMessage, listStatus } from '../utils/adminUsers'
import type { RowAction } from '../utils/adminUsers'
import { adminSearchFor, parseAdminPage, readAdminSearch, rememberAdminSearch } from '../utils/adminView'
import { replaceRoute } from '../utils/historyEntry'
import { setTo } from '../utils/setTo'
import { focusBelowNavbar, focusLeftNowhere, giveUpFocus, showsBelowNavbar, startTabHere } from '../utils/focus'
import { showIfDialogClosed } from '../utils/unseenResult'

type DialogKind = 'delete' | 'deactivate'

interface DialogState {
  kind: DialogKind
  user: AdminUser
}

// What a dialog's success shows once the dialog has closed: while the modal is
// open, a toast would sit under its backdrop and the page's live region is inert.
interface AfterClose {
  toast?: string
  announce?: string
}

// The same object back when there is nothing to remove, so React has nothing to render.
function withoutKey<K, V>(map: ReadonlyMap<K, V>, key: K): ReadonlyMap<K, V> {
  if (!map.has(key)) return map
  const next = new Map(map)
  next.delete(key)
  return next
}

function withItem<T>(set: ReadonlySet<T>, item: T): ReadonlySet<T> {
  return set.has(item) ? set : new Set(set).add(item)
}

function withoutItem<T>(set: ReadonlySet<T>, item: T): ReadonlySet<T> {
  if (!set.has(item)) return set
  const next = new Set(set)
  next.delete(item)
  return next
}

// A row's "…" button (RowActionsMenu) and the row itself, found by account id: the
// row may have re-rendered since the dialog opened.
const triggerFor = (id: number) => document.querySelector<HTMLElement>(`[data-admin-actions="${id}"]`)
const rowFor = (id: number) => document.querySelector<HTMLElement>(`[data-admin-row="${id}"]`)

const SEARCH_DEBOUNCE_MS = 300

// The entry's own state (React Router's usr), which the page's rewrites of its address keep.
function entryState(): unknown {
  const state: unknown = window.history.state
  return state !== null && typeof state === 'object' && 'usr' in state ? state.usr : undefined
}

// Previous and Next: a 28px tap area, with a radius of its own, so the ring and the hover
// background share it. On the first and last page each is greyed text, out of reach.
const PAGER_LINK = 'inline-flex items-center gap-1 h-7 px-2 -mx-2 rounded text-cyan-400 hover:text-cyan-300 hover:bg-gray-800/60 transition-colors'
const PAGER_OFF = 'inline-flex items-center gap-1 h-7 px-2 -mx-2 text-gray-600 forced-colors:text-[GrayText]'

// /admin, for admins only (ProtectedRoute's adminOnly; the server checks every
// request). Every account, newest first, a page at a time, searchable; addresses stay
// masked until revealed one at a time, and a revealed one stays until Hide, leaving the
// page or signing out, since it lives only in this component's state.
export default function AdminPage() {
  const { user: me } = useAuth()
  const { showToast } = useToast()
  const location = useLocation()
  const navigationType = useNavigationType()
  const navigate = useNavigate()
  // The page the address names.
  const requested = parseAdminPage(location.search)
  // The search box, and the search the list answers: the box 300 ms after the last keystroke,
  // trimmed, so "kyo" and "kyo " are one search. Both start from the one the entry kept.
  const [search, setSearch] = useReducer(setTo<string>, location, l => readAdminSearch(l.state, l.pathname))
  const [term, setTerm] = useReducer(setTo<string>, location, l => readAdminSearch(l.state, l.pathname))
  // Back and Forward bring back the search their entry kept; any other navigation keeps the one
  // shown, which the entry then keeps. In render, so the list asks for the right search at once.
  const [navFor, setNavFor] = useState(location)
  if (location !== navFor) {
    setNavFor(location)
    if (navigationType === NavigationType.Pop) {
      const kept = readAdminSearch(location.state, location.pathname)
      if (kept !== term) {
        setTerm(kept)
        setSearch(kept)
      }
    }
  }
  // The address a search settled at, which shows that search's first page until the address
  // follows it there.
  const [searchedAt, setSearchedAt] = useState<typeof location | null>(null)
  const listPage = searchedAt === location ? 1 : requested
  const { list, setRole, setActive, deleteUser, revealEmail } = useAdminUsers(term, listPage)
  // What shows answers the search and the page asked for, not ones before them.
  const fresh = list.data !== undefined && !list.isPlaceholderData
  usePageReady(fresh)

  // The page's own rewrites of its address keep the entry's state, and a refused one leaves
  // the address as it was.
  const here = useRef(location)
  useLayoutEffect(() => { here.current = location })
  const rewriteAddress = useCallback((query: string) => {
    const { pathname, hash } = here.current
    replaceRoute(navigate, { pathname, search: query, hash }, { state: entryState() }, 'stay')
  }, [navigate])

  // The entry keeps the search shown, once per settled search and in each entry the page moves
  // to. The router's copy of the entry's state goes stale here: never pass location.state on.
  useEffect(() => {
    rememberAdminSearch(window.history, location, window.location.pathname, term)
  }, [location, term])

  // A search that settles starts on its first page, and so does clearing one.
  useEffect(() => {
    const id = setTimeout(() => {
      const next = search.trim()
      if (next === term) return
      setTerm(next)
      setSearchedAt(here.current)
    }, SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(id)
  }, [search, term])

  // The address names the page shown: the first with no query, and the last for one past it.
  const shownPage = fresh && list.data ? list.data.page : null
  useEffect(() => {
    if (shownPage === null) return
    const query = adminSearchFor(shownPage)
    if (location.search !== query) rewriteAddress(query)
  }, [shownPage, location.search, rewriteAddress])

  // Another page of the list, by Previous or Next, opens at its top, as another page of the
  // site does; Back and Forward leave the place to the browser and the scroll memory, and a
  // replace keeps it.
  const pageBefore = useRef(requested)
  useLayoutEffect(() => {
    const before = pageBefore.current
    pageBefore.current = requested
    if (before === requested || navigationType !== NavigationType.Push) return
    window.scrollTo(0, 0)
    noteJump()
  }, [location, requested, navigationType])

  // Pressed Previous or Next gives the Users heading focus once that page shows, unless the
  // reader moved focus on meanwhile: the link pressed may have gone with the page before.
  const pagerRef = useRef<HTMLElement>(null)
  const pagerTarget = useRef<number | null>(null)
  const followPager = (e: MouseEvent, page: number) => {
    if (e.button !== 0 || e.metaKey || e.altKey || e.ctrlKey || e.shiftKey || e.defaultPrevented) return
    pagerTarget.current = page
  }
  useLayoutEffect(() => {
    const target = pagerTarget.current
    if (target === null) return
    if (navigationType === NavigationType.Pop || requested !== target) {
      pagerTarget.current = null
      return
    }
    if (!fresh) return
    pagerTarget.current = null
    if (focusLeftNowhere() || pagerRef.current?.contains(document.activeElement)) {
      headingRef.current?.focus({ preventScroll: true })
    }
  }, [fresh, location, navigationType, requested])

  const [revealed, setRevealed] = useState<ReadonlyMap<number, string>>(() => new Map())
  const [revealing, setRevealing] = useState<ReadonlySet<number>>(() => new Set())
  // The accounts with an action running.
  const [busy, setBusy] = useState<ReadonlySet<number>>(() => new Set())
  const [dialog, setDialog] = useState<DialogState | null>(null)
  const [dialogError, setDialogError] = useState<string | null>(null)
  // The polite live region: a reveal's address, a role change's or a status change's
  // progress and result, and a failed retry.
  const [announcement, setAnnouncementText] = useState('')
  // The account whose revealed address the live region holds, if it holds one: the
  // address leaves the page when its reveal ends (Hide, or a delete), and so leaves
  // the live region then too.
  const announcedAddressOf = useRef<number | null>(null)
  const setAnnouncement = useCallback((text: string, addressOf: number | null = null) => {
    announcedAddressOf.current = addressOf
    setAnnouncementText(text)
  }, [])
  const liveRef = useRef<HTMLSpanElement>(null)
  // Results the page hasn't shown for two frames yet; its unmount shows them as toasts.
  const unseenResults = useRef<{ text: string; rendered: boolean }[]>([])
  // A change's result: read out on the page, or a toast once the page has gone, Back having
  // left it while the change was out or before the result rendered.
  const announceResult = useCallback((text: string) => {
    if (!liveRef.current) {
      showToast(text, { variant: 'info' })
      return
    }
    unseenResults.current.push({ text, rendered: false })
    setAnnouncement(text)
  }, [setAnnouncement, showToast])
  useLayoutEffect(() => {
    const now = unseenResults.current.filter(r => !r.rendered)
    if (!now.length) return
    for (const r of now) r.rendered = true
    requestAnimationFrame(() => requestAnimationFrame(() => {
      unseenResults.current = unseenResults.current.filter(r => !now.includes(r))
    }))
  })
  // The load error a retry is answering. TanStack puts a failed query with no data
  // back to pending the moment it refetches, which would take the error box away,
  // and the focused Try again with it; the box stays until the retry lands instead.
  const [retryingAfter, setRetryingAfter] = useState<Error | null>(null)
  const retrying = useRef(false)
  const tryAgainRef = useRef<HTMLButtonElement>(null)

  const headingRef = useRef<HTMLHeadingElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  // Read synchronously, so a second press before the re-render is refused.
  const busyIds = useRef(new Set<number>())
  const revealingIds = useRef(new Set<number>())
  // The dialog open now, read when its action settles: the browser may have closed it.
  const openDialogRef = useRef<DialogState | null>(null)
  // Back to another page takes the dialog with the page before its own close runs: an action
  // still out then lands as it does after a close the browser forced, and a delete that landed
  // just before, whose toast waited for the close, shows it now.
  useEffect(() => () => {
    openDialogRef.current = null
    const pending = afterClose.current
    afterClose.current = null
    if (pending?.toast) showToast(pending.toast, { variant: 'info' })
    if (pending?.announce) showToast(pending.announce, { variant: 'info' })
    for (const { text } of unseenResults.current) showToast(text, { variant: 'info' })
    unseenResults.current = []
  }, [showToast])
  // The open dialog itself, read when an action fails. The browser closes it at once, a task or a
  // frame before its close event clears openDialogRef.
  const dialogElRef = useRef<HTMLDialogElement>(null)
  // The dialog opened last, read once it has closed, to move focus.
  const lastDialogRef = useRef<DialogState | null>(null)
  // The account that dialog deleted, if it did.
  const deletedId = useRef<number | null>(null)
  // Whether the browser closed that dialog (Back, Forward, a typed fragment, its close watcher):
  // the entry Back lands on can leave the row's button, or the heading, out of sight.
  const closedByBrowser = useRef(false)
  const afterClose = useRef<AfterClose | null>(null)

  const headingId = useId()
  const searchId = useId()

  const markBusy = useCallback((id: number, on: boolean) => {
    if (on) busyIds.current.add(id)
    else busyIds.current.delete(id)
    setBusy(prev => (on ? withItem(prev, id) : withoutItem(prev, id)))
  }, [])

  // After a delete, focus goes to the Users heading, but only when the delete left it
  // nowhere, or in the row it takes away: anyone who moved on meanwhile keeps their
  // place. preventScroll: the heading can be a long way up the list. After a dialog the
  // browser closed, it takes focus only while it shows: out of sight, focus stays on the
  // page and the next Tab starts where the reader is.
  const focusHeadingIfLost = useCallback((id: number) => {
    const heading = headingRef.current
    if (!heading || !focusLeftNowhere(rowFor(id))) return
    if (!closedByBrowser.current || showsBelowNavbar(heading)) heading.focus({ preventScroll: true })
    else {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
      startTabHere()
    }
  }, [])

  const onReveal = useCallback((id: number) => {
    if (revealingIds.current.has(id)) return
    revealingIds.current.add(id)
    setRevealing(prev => withItem(prev, id))
    // The eye shows a spinner while the address loads, and this reads it out. It also
    // replaces an address read out before, so the same address is read out again.
    setAnnouncement(ADMIN_COPY.revealing)
    void revealEmail(id)
      .then(email => {
        setRevealed(prev => new Map(prev).set(id, email))
        // Focus stays on the button, and only its name changes, so the address is
        // read out here.
        setAnnouncement(email, id)
      })
      .catch((err: unknown) => {
        setAnnouncement('')
        showToast(adminErrorMessage(err, 'reveal'))
      })
      .finally(() => {
        revealingIds.current.delete(id)
        setRevealing(prev => withoutItem(prev, id))
      })
  }, [revealEmail, setAnnouncement, showToast])

  // Hide, and a delete: the address leaves the row, and the live region if it is there.
  const onHide = useCallback((id: number) => {
    setRevealed(prev => withoutKey(prev, id))
    if (announcedAddressOf.current === id) setAnnouncement('')
  }, [setAnnouncement])

  // A role change and a reactivation run at once: the row's button shows busy, and
  // the live region reads "Saving…" and then the result. A failure is a toast.
  const runNow = useCallback(async (target: AdminUser, action: 'promote' | 'demote' | 'reactivate') => {
    if (busyIds.current.has(target.id)) return
    markBusy(target.id, true)
    setAnnouncement(ADMIN_COPY.saving)
    try {
      if (action === 'reactivate') {
        const row = await setActive(target.id, true)
        announceResult(ADMIN_COPY.activeAgain(row.username))
      } else {
        const row = await setRole(target.id, action === 'promote' ? 'moderator' : 'user')
        announceResult(row.role === 'moderator' ? ADMIN_COPY.nowModerator(row.username) : ADMIN_COPY.noLongerModerator(row.username))
      }
    } catch (err) {
      setAnnouncement('')
      showToast(adminErrorMessage(err, action === 'reactivate' ? 'status' : 'role'))
    } finally {
      markBusy(target.id, false)
    }
  }, [announceResult, markBusy, setActive, setAnnouncement, setRole, showToast])

  const openDialog = useCallback((kind: DialogKind, target: AdminUser) => {
    if (busyIds.current.has(target.id)) return
    const next = { kind, user: target }
    openDialogRef.current = next
    lastDialogRef.current = next
    deletedId.current = null
    closedByBrowser.current = false
    afterClose.current = null
    setDialogError(null)
    setDialog(next)
  }, [])

  const onAction = useCallback((action: RowAction, target: AdminUser) => {
    if (action === 'deactivate' || action === 'delete') openDialog(action, target)
    else void runNow(target, action)
  }, [openDialog, runNow])

  const closeDialog = useCallback(() => {
    openDialogRef.current = null
    setDialogError(null)
    setDialog(null)
  }, [])

  // The browser closed the dialog on its own: its action, if one is out, carries on,
  // the row's button shows it, and the live region reads it out.
  const onForcedClose = useCallback(() => {
    closedByBrowser.current = true
    const open = openDialogRef.current
    closeDialog()
    if (open && busyIds.current.has(open.user.id)) {
      setAnnouncement(open.kind === 'delete' ? ADMIN_COPY.deleting : ADMIN_COPY.deactivating)
    }
  }, [closeDialog, setAnnouncement])

  const confirmDialog = useCallback(async () => {
    const snapshot = openDialogRef.current
    if (!snapshot || busyIds.current.has(snapshot.user.id)) return
    const { kind, user: target } = snapshot
    const stillOpen = () => openDialogRef.current === snapshot
    markBusy(target.id, true)
    setDialogError(null)
    try {
      if (kind === 'delete') {
        await deleteUser(target.id)
        onHide(target.id)
        const toast = ADMIN_COPY.deleted(target.username)
        if (stillOpen()) {
          deletedId.current = target.id
          afterClose.current = { toast }
          closeDialog()
        } else {
          // The browser closed the dialog mid-delete; the result still shows.
          showToast(toast, { variant: 'info' })
          focusHeadingIfLost(target.id)
        }
      } else {
        const row = await setActive(target.id, false)
        const announce = ADMIN_COPY.isDeactivated(row.username)
        if (stillOpen()) {
          afterClose.current = { announce }
          closeDialog()
        } else {
          announceResult(announce)
        }
      }
    } catch (err) {
      const text = adminErrorMessage(err, kind === 'delete' ? 'delete' : 'status')
      // An open dialog keeps its own error; one the browser closed mid-action cannot, and nor can
      // one Back closes before any frame paints it.
      if (stillOpen() && dialogElRef.current?.open) {
        setDialogError(text)
        showIfDialogClosed(() => dialogElRef.current, () => showToast(text))
      } else {
        setAnnouncement('')
        showToast(text)
      }
    } finally {
      markBusy(target.id, false)
    }
  }, [announceResult, closeDialog, deleteUser, focusHeadingIfLost, markBusy, onHide, setActive, setAnnouncement, showToast])

  // Focus follows the outcome: the Users heading after a delete, otherwise the "…"
  // button that opened the dialog, or the heading if that row has gone meanwhile. Back,
  // Forward or a typed fragment can leave the button off screen or behind the navbar, where
  // it would take the reader's next Space: focus stays on the page then, even where the
  // dialog's close gave it, and the next Tab starts where the reader is. Partly behind the
  // bar, it comes out from under it first. ring: Cancel, ✕ or the confirm was pressed by a key
  // or a screen reader, which browsers count as a mouse's press.
  const onDialogClosed = useCallback((ring: boolean) => {
    const last = lastDialogRef.current
    if (!last) return
    const trigger = triggerFor(last.user.id)
    if (deletedId.current === last.user.id || !trigger) focusHeadingIfLost(last.user.id)
    else if (showsBelowNavbar(trigger)) focusBelowNavbar(trigger, ring ? { focusVisible: true } : undefined)
    else if (focusLeftNowhere(trigger)) giveUpFocus(trigger)
  }, [focusHeadingIfLost])

  useEffect(() => {
    if (dialog || !afterClose.current) return
    const { toast, announce } = afterClose.current
    afterClose.current = null
    if (toast) showToast(toast, { variant: 'info' })
    if (announce) announceResult(announce)
  }, [announceResult, dialog, showToast])

  // Try again: the button shows the retry, and keeps focus, and the live region reads
  // "Loading accounts…". A retry that fails with the same words leaves the alert
  // unchanged, so the live region says them again (one with new words is read out by
  // the alert itself). One that loads the list takes the box away, and focus goes to
  // the Users heading, as after a delete.
  const retryList = async () => {
    // Only a page load passes a challenge.
    if (list.error instanceof ApiError && list.error.challenged) {
      window.location.reload()
      return
    }
    // A second press mid-retry would copy the error TanStack holds while pending,
    // null, and take the box away with the focused button in it.
    if (retrying.current) return
    retrying.current = true
    const shown = adminErrorMessage(list.error, 'load')
    setRetryingAfter(list.error)
    setAnnouncement(ADMIN_COPY.loading)
    const result = await list.refetch()
    retrying.current = false
    setRetryingAfter(null)
    if (result.isError) {
      const message = adminErrorMessage(result.error, 'load')
      setAnnouncement(message === shown ? message : '')
      return
    }
    setAnnouncement('')
    // Read before the re-render takes the box away: anyone who moved on meanwhile
    // keeps their place.
    if (focusLeftNowhere(tryAgainRef.current)) headingRef.current?.focus({ preventScroll: true })
  }

  const data = list.data
  const users = data?.users
  const loadError = list.isError ? list.error : retryingAfter
  // Over the list for another search, the status says searching; over another page of
  // this one, loading.
  const searching = search.trim() !== term || (list.isPlaceholderData && data?.term !== term)
  const loaded = data !== undefined && !(list.isPlaceholderData && data.term === term)
  const status = listStatus({ loaded, searching, term, count: data?.total ?? 0 })
  const pageCount = data ? Math.max(1, Math.ceil(data.total / data.page_size)) : 1
  const pagerPage = Math.min(shownPage ?? listPage, pageCount)
  const [confirmBefore, confirmAfter] = ADMIN_COPY.deleteConfirmAround

  return (
    <div className="flex-1 bg-primary pt-12 px-4">
      {/* The tab title is the menu label; the h1 carries the fuller name, as on
          Settings and Progress. */}
      <SEO title={seo.noindex['/admin'].title} description={seo.noindex['/admin'].description} noindex />

      <div className="max-w-4xl mx-auto space-y-6">
        <h1 className="text-2xl font-bold text-gray-100">{ADMIN_COPY.pageHeading}</h1>

        {/* Settings' card, padded as the legal pages are: 16px on phones gives the
            rows more width. */}
        <section className="bg-secondary border border-gray-800 rounded-xl p-4 md:p-6">
          <div className="flex items-center gap-2 mb-2">
            <Users className="w-5 h-5 text-cyan-400" />
            {/* Focus lands here after a delete takes away the row that had it. */}
            <h2 ref={headingRef} id={headingId} tabIndex={-1} className="text-lg font-semibold text-gray-100">
              {ADMIN_COPY.usersHeading}
            </h2>
          </div>
          <p className="text-sm text-gray-400 mb-6">{ADMIN_COPY.description}</p>

          <label htmlFor={searchId} className="sr-only">{ADMIN_COPY.searchLabel}</label>
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 pointer-events-none" />
            <input
              id={searchId}
              ref={searchRef}
              type="text"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder={ADMIN_COPY.searchPlaceholder}
              // Usernames and addresses: nothing to capitalize, correct or fill in.
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              autoComplete="off"
              enterKeyHint="search"
              // outline-hidden, not outline-none: forced colors still draws it. Touch
              // screens get 16px from index.css, so iOS doesn't zoom. Room on the right
              // for Clear search only while it shows, so the placeholder gets it on phones.
              className={`w-full pl-9 ${search ? 'pr-9' : 'pr-3'} py-2.5 rounded-lg bg-primary border border-gray-700 text-white placeholder-gray-400 focus:outline-hidden focus:border-cyan-500 focus:ring-1 focus:ring-cyan-500/30 transition-colors text-sm`}
            />
            {search && (
              <button
                type="button"
                onClick={() => {
                  setSearch('')
                  searchRef.current?.focus()
                }}
                aria-label={ADMIN_COPY.clearSearch}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded text-gray-500 hover:text-gray-300 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          {loadError ? (
            <div role="alert" className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 rounded-lg bg-red-500/10 border border-red-500/20 text-red-400 text-sm">
              {adminErrorMessage(loadError, 'load')}
              <button
                ref={tryAgainRef}
                type="button"
                onClick={() => void retryList()}
                // Busy rather than disabled while it runs, so it keeps focus.
                aria-busy={retryingAfter !== null}
                className="text-cyan-400 underline decoration-cyan-400/50 underline-offset-2 hover:decoration-cyan-400 cursor-pointer aria-busy:no-underline aria-busy:cursor-progress"
              >
                <BusyLabel label={ADMIN_COPY.tryAgain} busy={retryingAfter !== null} />
              </button>
            </div>
          ) : (
            <>
              {/* Polite, so a search's count is read out when it lands. */}
              <p aria-live="polite" className="mt-3 mb-2 text-xs text-gray-400">{status}</p>

              {users && users.length > 0 && (
                // Divs with table roles, so rows can stack below lg and keep their
                // headers. From lg a subgrid lines the four columns up under the header.
                <div role="table" aria-labelledby={headingId} className="lg:grid lg:grid-cols-[minmax(0,1fr)_auto_auto_auto] lg:gap-x-6">
                  {/* Read out at every width; shown only from lg. */}
                  <div role="row" className="max-lg:sr-only lg:col-span-full lg:grid lg:grid-cols-subgrid lg:pb-2 text-xs font-medium text-gray-400">
                    <div role="columnheader">{ADMIN_COPY.columnAccount}</div>
                    <div role="columnheader">{ADMIN_COPY.columnStatus}</div>
                    <div role="columnheader">{ADMIN_COPY.columnJoined}</div>
                    <div role="columnheader"><span className="sr-only">{ADMIN_COPY.columnActions}</span></div>
                  </div>
                  {users.map(u => (
                    <AdminUserRow
                      key={u.id}
                      user={u}
                      self={u.id === me?.id}
                      email={revealed.get(u.id)}
                      revealing={revealing.has(u.id)}
                      busy={busy.has(u.id)}
                      onReveal={onReveal}
                      onHide={onHide}
                      onAction={onAction}
                    />
                  ))}
                </div>
              )}

              {pageCount > 1 && (
                <nav ref={pagerRef} aria-label={ADMIN_COPY.pages} className="mt-4 flex items-center justify-between gap-3 text-sm">
                  {pagerPage > 1 ? (
                    <Link
                      to={{ pathname: location.pathname, search: adminSearchFor(pagerPage - 1) }}
                      onClick={e => followPager(e, pagerPage - 1)}
                      className={PAGER_LINK}
                    >
                      <ChevronLeft className="w-4 h-4" aria-hidden="true" />
                      {ADMIN_COPY.previous}
                    </Link>
                  ) : (
                    // Not a link on the first page, so nothing reads it out or tabs to it.
                    <span aria-hidden="true" className={PAGER_OFF}>
                      <ChevronLeft className="w-4 h-4" />
                      {ADMIN_COPY.previous}
                    </span>
                  )}
                  <span className="text-gray-400">
                    {ADMIN_COPY.pageOf(pagerPage.toLocaleString(), pageCount.toLocaleString())}
                  </span>
                  {pagerPage < pageCount ? (
                    <Link
                      to={{ pathname: location.pathname, search: adminSearchFor(pagerPage + 1) }}
                      onClick={e => followPager(e, pagerPage + 1)}
                      className={PAGER_LINK}
                    >
                      {ADMIN_COPY.next}
                      <ChevronRight className="w-4 h-4" aria-hidden="true" />
                    </Link>
                  ) : (
                    <span aria-hidden="true" className={PAGER_OFF}>
                      {ADMIN_COPY.next}
                      <ChevronRight className="w-4 h-4" />
                    </span>
                  )}
                </nav>
              )}
            </>
          )}
        </section>
      </div>

      {/* Outside the dialog, so it is live again the moment the dialog closes. */}
      <span ref={liveRef} className="sr-only" aria-live="polite">{announcement}</span>

      {dialog && (dialog.kind === 'delete' ? (
        <ConfirmModal
          key={`delete-${dialog.user.id}`}
          title={ADMIN_COPY.deleteTitle}
          message={ADMIN_COPY.deleteBody(dialog.user.username)}
          confirmLabel={ADMIN_COPY.delete}
          busyLabel={ADMIN_COPY.deleting}
          confirmText={{
            expected: dialog.user.username,
            label: <>{confirmBefore}<span className="text-white font-mono">{dialog.user.username}</span>{confirmAfter}</>,
          }}
          onConfirm={() => void confirmDialog()}
          onCancel={closeDialog}
          onForcedClose={onForcedClose}
          onClosed={onDialogClosed}
          dialogRef={dialogElRef}
          isLoading={busy.has(dialog.user.id)}
          error={dialogError}
        />
      ) : (
        <ConfirmModal
          key={`deactivate-${dialog.user.id}`}
          title={ADMIN_COPY.deactivateTitle}
          message={ADMIN_COPY.deactivateBody(dialog.user.username)}
          confirmLabel={ADMIN_COPY.deactivate}
          busyLabel={ADMIN_COPY.deactivating}
          icon={UserX}
          onConfirm={() => void confirmDialog()}
          onCancel={closeDialog}
          onForcedClose={onForcedClose}
          onClosed={onDialogClosed}
          dialogRef={dialogElRef}
          isLoading={busy.has(dialog.user.id)}
          error={dialogError}
        />
      ))}
    </div>
  )
}
