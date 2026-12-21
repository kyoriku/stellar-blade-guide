import { useId, useLayoutEffect, type RefObject } from 'react'
import { NavigationType, useLocation, useNavigationType, type Location } from 'react-router-dom'
import { readSessionItem, writeSessionItem } from '../utils/storage'
import { hashTarget } from '../utils/hashTarget'
import { browserEntryKey } from '../utils/historyEntry'
import { isCommentId } from '../utils/pageAnchors'
import { focusLeftNowhere, showsBelowNavbar, startTabHere } from '../utils/focus'
import { bandTop } from '../utils/navbar'
import {
  cancelsRestore, endsGuard, entryKey, guardAction, placeFor, readPlaces, storedPlaces, withPlace,
  SCROLL_KEY, type Anchor, type InputLike, type Place, type Places,
} from '../utils/scrollMemory'

// Keeps each history entry's place in the tab's session storage, and in memory for the page load
// (all there is when storage is refused), and goes back to it when the browser can't: a page
// rebuilt (a reload, a Back from another site, a restored tab) or one whose content left memory.
// Saving makes no history call. The place counts only while the page is visible, its content is on
// screen, no scroll lock is on, no restore is under way and nothing has crashed; it is written when
// scrolling pauses, at once at the top, on a link click, after the app's own jumps, on Back or
// Forward, when the next navigation commits, and when the page is hidden or left. The state lives
// at module scope, out of React, beside the one RootLayout that runs it.

// How long scrolling must pause before the place is written.
const SAVE_PAUSE_MS = 300
// After a Back or Forward (and the first load, React Router's initial POP), the browser's own
// restore can land in steps (Firefox's same-document restore does), so nothing counts until it
// has settled or the reader scrolls.
const QUIET_MS = 300
// The elements a place can name: every jump target carries scroll-anchor, and comments their id.
const ANCHORS = '.scroll-anchor[id], [id^="comment-"]'
// How long a restore follows the page's growth toward a place it can't reach yet.
const FOLLOW_MS = 5000
// How long the guard stays after a load's restore: two frames, then this, after load and landing.
const GUARD_TAIL_MS = 300
// How late a scroll begun before a landing can reach the page (a busy main thread holds it).
const LATE_INPUT_MS = 1000
// How long after a Back or Forward Chromium's landing on the hash is waited for.
const FRAGMENT_WAIT_MS = 300
/** A signed-in reader's progress can wrap the found line: the restore waits this long for it. */
export const PROGRESS_WAIT_MS = 1500
/** A comment thread, or the walkthrough's Previous and Next, below the content: waited for this long. */
export const LATE_WAIT_MS = 5000

interface Entry {
  // null: a typed #fragment before its next load, without the Navigation API. It keeps no place.
  key: string | null
  path: string
  location: Location
}

type At = { y: number; a: Anchor | null }

// A restore under way, for the navigation it belongs to.
interface Restore {
  location: Location
  at: At
  // When the navigation began, on events' clock: input before it is the gesture that went Back.
  start: number
  firstLoad: boolean
  readyAt: number | null
  observer: ResizeObserver | null
  timer: number | undefined
}

// After a load's restore: puts the place back if the browser's late restore moves it.
interface Guard {
  location: Location
  y: number
  // The saved offset when the landing went by the element instead: the browser's own restore.
  raw: number | null
  start: number
  timer: number | undefined
}

// The last landing: a scroll begun before it but reaching the page after it takes the page back.
interface Landing {
  location: Location
  at: number
  from: number
  start: number
}

// Content that settles after the page is ready (the found line, a thread): a restore whose place
// reaches it waits for it, up to its own limit.
interface Late {
  top: () => number
  settled: boolean
  waitMs: number
}

// The entry whose page is on screen: during a navigation still rendering, the browser is
// already on the next one, so places are never filed under the browser's entry.
let onScreen: Entry | null = null
// The reader's place on it, from the last scroll that counted; null until one has.
let place: At | null = null
let dirty = false
let timer: number | undefined
let quietUntil = 0
// A Back or Forward whose page wasn't ready in its own commit: quiet until it is, and settled.
let waitsForReady = false
let crashedFor: Location | null = null
// Each mounted page's word on whether its content is on screen (usePageReady).
const claims = new Map<string, boolean>()
const late = new Map<string, Late>()
// Every place saved this page load, whatever storage did with it.
let memory: Places = {}
let restore: Restore | null = null
let guard: Guard | null = null
let landing: Landing | null = null
// The reader cancelled a restore before the content was in: note their place once it is.
let noteWhenSettled = false
// After a restore gave up: the place stays as saved until the reader moves.
let silentUntilInput = false
// Where a touch began, so a tap's drift isn't taken for a drag.
let touchFrom: { x: number; y: number } | null = null
// When the reader last gave input that can scroll, on events' clock.
let scrolledAt = -Infinity
// The Navigation API's word that the navigation now under way is a Back or Forward, and whether
// this document has had one: only its first can land on the hash in Chromium.
let traversing = false
let traversedBefore = false
// The correction of Chromium's landing on the hash still to come; anything else ends it.
let fragmentFix: object | null = null
// A move of ours left the next Tab's start where the page was: a control it took focus off, or
// Chromium's landing on the hash. Placed where the reader is once the moves are done.
let tabFar = false
// A return to a saved place, until its first Tab or a press: the browser starts that Tab at the
// page's top, or the hash's target, wherever the place is.
let tabFromPlace: Location | null = null
// The last Back or Forward's start.
let popAt = 0
// The comment the address names, while it hasn't landed (a link's, or a visit's with no saved
// place): the top isn't the reader's place till then, so a return from there lands on it.
let awaiting: Location | null = null
// Each navigation's word on whether it goes back to a saved place, decided at its first commit.
const restoring = new WeakMap<Location, boolean>()

// It sits outside the page's error boundary, so nothing here may throw: a throw would send every
// navigation to the root error page.
function safely(fn: () => void): void {
  try {
    fn()
  } catch {
    // Dropped: the place is simply not kept.
  }
}

function isReady(): boolean {
  for (const ready of claims.values()) if (!ready) return false
  return true
}

// The menu drawer, the dialogs and the image viewer hide the body's overflow.
function locked(): boolean {
  return getComputedStyle(document.body).overflowY === 'hidden'
}

const maxScroll = () => document.documentElement.scrollHeight - window.innerHeight

// What a key acts on where it is, out of sight: Space or Enter presses or toggles it, an arrow changes
// it. A text field isn't one, since typing brings it back into view.
const PRESSABLE = 'a[href], button, summary, select, input[type="checkbox"], input[type="radio"], [role="button"], [role="link"], [role^="menuitem"]'

// The scroll memory's own moves (a restore landing, the guard putting the place back, Chrome's landing
// on the hash put right): a control that has focus and that the move carries out of sight gives it up,
// so the reader's next key can't act on what they can't see. What the move leaves where it was keeps
// it: the navbar's controls, and an overlay's, such as the image viewer's toolbar over the navbar.
function moveTo(y: number): void {
  const focused = document.activeElement
  const control = focused instanceof HTMLElement && focused.matches(PRESSABLE) ? focused : null
  const before = control?.getBoundingClientRect().top
  window.scrollTo(0, y)
  if (!control || before === undefined || document.activeElement !== control) return
  if (Math.abs(control.getBoundingClientRect().top - before) > 1 && !showsBelowNavbar(control)) {
    control.blur()
    tabFar = true
  }
}

// The first Tab after a return to a saved place starts where the reader is, unless the page's top
// shows, where the browser starts it already.
function tabFromHere(e: KeyboardEvent): void {
  const from = tabFromPlace
  tabFromPlace = null
  if (from !== onScreen?.location || e.ctrlKey || e.altKey || e.metaKey || e.isComposing || !focusLeftNowhere()) return
  const h1 = document.querySelector<HTMLElement>('main h1')
  if (h1 && showsBelowNavbar(h1)) return
  startTabHere()
}

// Once the moves are done, the next Tab starts where the reader is, while focus is still on nothing.
function settleTab(): void {
  if (!tabFar || restore) return
  tabFar = false
  if (focusLeftNowhere()) startTabHere()
}

// Now, on input events' clock (a page clock that tests fake leaves this alone).
const eventNow = () => new Event('').timeStamp

// Where the hash's own landing puts the page, which Firefox makes again at load.
function fragmentY(): number | null {
  const id = onScreen ? hashTarget(onScreen.location.hash) : null
  const el = id ? document.getElementById(id) : null
  if (!el) return null
  const padding = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0
  return el.getBoundingClientRect().top + window.scrollY - padding - (parseFloat(getComputedStyle(el).scrollMarginTop) || 0)
}

function counts(): boolean {
  return onScreen !== null && onScreen.key !== null && document.visibilityState === 'visible' && crashedFor !== onScreen.location
    && !waitsForReady && isReady() && performance.now() >= quietUntil
    && restore === null && guard === null && !silentUntilInput
}

// The anchor nearest the top of the screen, below the navbar, where the scroll-spy's band starts.
function anchorHere(): Anchor | null {
  const band = bandTop()
  let found: Anchor | null = null
  let nearest = Infinity
  for (const el of document.querySelectorAll<HTMLElement>(ANCHORS)) {
    const { top, bottom, height } = el.getBoundingClientRect()
    if (height === 0 || bottom <= band || top >= window.innerHeight) continue
    const distance = Math.abs(top - band)
    if (distance < nearest) {
      found = { id: el.id, dy: Math.round(top) }
      nearest = distance
    }
  }
  return found
}

function entryFor(location: Location): Entry {
  const navigation = (window as { navigation?: { currentEntry?: { key?: string } | null } }).navigation
  const key = entryKey(location.key, window.history.state, navigation?.currentEntry?.key ?? null)
  return { key, path: location.pathname, location }
}

// The entry the browser is on: already the next one while a navigation renders, before arrive.
function browserEntry(): string | null {
  const navigation = (window as { navigation?: { currentEntry?: { key?: string } | null } }).navigation
  return entryKey(browserEntryKey(), window.history.state, navigation?.currentEntry?.key ?? null)
}

function stored(): Places {
  return readPlaces(readSessionItem(SCROLL_KEY))
}

function store(entry: Entry, at: At): void {
  if (entry.key === null) return
  const record: Place = { p: entry.path, y: at.y, t: Date.now() }
  if (at.a) record.a = at.a
  memory = withPlace(memory, entry.key, record)
  // A write storage refuses is dropped: the reader's setting stands, and memory carries on.
  writeSessionItem(SCROLL_KEY, storedPlaces(withPlace(stored(), entry.key, record)))
}

// The place saved for an entry: this page load's, else storage's.
function savedAt(entry: Entry): At | null {
  if (entry.key === null) return null
  const saved = placeFor(memory, entry.key, entry.path) ?? placeFor(stored(), entry.key, entry.path)
  return saved ? { y: saved.y, a: saved.a ?? null } : null
}

function forget(key: string | null): void {
  if (key === null) return
  const drop = (places: Places) => Object.fromEntries(Object.entries(places).filter(([k]) => k !== key))
  memory = drop(memory)
  const kept = stored()
  if (Object.hasOwn(kept, key)) writeSessionItem(SCROLL_KEY, storedPlaces(drop(kept)))
}

// Writes the place not yet written. `fresh` says the page on screen is still the entry's, so the
// anchor can be read from it; never at a navigation's commit, when the next page is in.
function flush(fresh: boolean): void {
  window.clearTimeout(timer)
  timer = undefined
  if (!onScreen || !place || !dirty) return
  if (fresh && place.y > 0 && !place.a && !locked() && window.scrollY === place.y) place.a = anchorHere()
  dirty = false
  store(onScreen, place)
}

// `despiteLock`: an overlay's own close moved the page under its scroll lock, which is where its
// reader will be.
function noteScroll(despiteLock = false): void {
  if (!counts() || (!despiteLock && locked())) return
  // Pulled past the top, iOS reports a negative offset: that is the top.
  const y = Math.max(0, window.scrollY)
  if (y === 0 && onScreen && awaiting === onScreen.location) {
    // The link's top, or a pull to refresh, before the comment lands: the entry keeps no place.
    window.clearTimeout(timer)
    place = null
    dirty = false
    forget(onScreen.key)
    return
  }
  place = { y, a: null }
  dirty = true
  // At the top at once, so a pull to refresh comes back to the top.
  if (place.y === 0) {
    flush(false)
    return
  }
  window.clearTimeout(timer)
  timer = window.setTimeout(() => safely(() => flush(true)), SAVE_PAUSE_MS)
}

// A link the reader follows: its place now, before the router or the browser acts.
function noteClick(e: MouseEvent): void {
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
  const link = e.target instanceof Element ? e.target.closest('a[href]') : null
  if (!(link instanceof HTMLAnchorElement) || link.hasAttribute('download')) return
  if ((link.target && link.target !== '_self') || link.getAttribute('href') === '#') return
  flush(true)
}

// The saved place on the page as it is now: its element at its distance from the top, else its offset.
function targetY(at: At): number {
  const el = at.a ? document.getElementById(at.a.id) : null
  const y = el && at.a && el.getClientRects().length > 0 ? window.scrollY + el.getBoundingClientRect().top - at.a.dy : at.y
  return Math.max(0, Math.round(y))
}

function endRestore(): void {
  if (!restore) return
  restore.observer?.disconnect()
  window.clearTimeout(restore.timer)
  restore = null
}

function stopGuard(): void {
  if (!guard) return
  window.clearTimeout(guard.timer)
  guard = null
}

function whenLoaded(fn: () => void): void {
  if (document.readyState === 'complete') fn()
  else window.addEventListener('load', fn, { once: true })
}

// Chromium holds a reloaded or rebuilt page's offset until the page can reach it, and applies it to
// whatever page shows by then, one the reader opened during the load included. So a first load the
// app restores turns the browser's restore off while the load is out. It comes back one task after
// load, since Chromium checks the mode when it applies the offset, not when it saves it. An entry
// opened during the load copies the mode, so it is the app's to restore on its next Back or Forward,
// and its mode goes back a task after that, since WebKit reads it after popstate, where the commit runs.
function holdBrowserRestore(): void {
  if (document.readyState === 'complete') return
  window.history.scrollRestoration = 'manual'
  window.addEventListener('load', () => window.setTimeout(() => safely(() => {
    window.history.scrollRestoration = 'auto'
  }), 0), { once: true })
}

function armGuard(r: Restore, y: number): void {
  const raw = Math.abs(r.at.y - y) > 1 ? r.at.y : null
  const armed: Guard = { location: r.location, y, raw, start: r.start, timer: undefined }
  guard = armed
  whenLoaded(() => requestAnimationFrame(() => requestAnimationFrame(() => {
    if (guard !== armed) return
    armed.timer = window.setTimeout(() => safely(() => {
      if (guard !== armed) return
      checkGuard()
      stopGuard()
    }), GUARD_TAIL_MS)
  })))
}

function checkGuard(): void {
  if (!guard) return
  const browsers = [guard.raw, fragmentY()].filter((v): v is number => v !== null)
  const action = guardAction(window.scrollY, guard.y, maxScroll(), browsers)
  if (action === 'reapply') {
    moveTo(guard.y)
    settleTab()
  } else if (action === 'stop') stopGuard()
}

// Late content still to come that the place reaches, or that may bring its element: one not on the
// page yet (a comment, at another width) may come with any late content.
function lateFor(at: At): Late[] {
  const reach = at.y + window.innerHeight
  const missing = at.a !== null && !document.getElementById(at.a.id)
  return [...late.values()].filter(item => !item.settled && (missing || item.top() <= reach))
}

// Waits for the page's content, then for late content the place reaches, then lands, following
// the page's growth while the place is out of reach, for a while.
function tryLand(): void {
  const r = restore
  // Never once the browser has moved on: the next page's effects run before arrive ends it.
  if (!r || onScreen?.location !== r.location || browserEntry() !== onScreen.key || crashedFor === r.location || !isReady()) return
  const now = performance.now()
  r.readyAt ??= now
  window.clearTimeout(r.timer)
  let wait = Infinity
  for (const item of lateFor(r.at)) {
    const left = r.readyAt + item.waitMs - now
    if (left > 0) wait = Math.min(wait, left)
  }
  if (wait !== Infinity) {
    r.timer = window.setTimeout(() => safely(tryLand), wait)
    return
  }
  const y = targetY(r.at)
  const from = window.scrollY
  moveTo(y)
  if (Math.abs(window.scrollY - y) <= 1) {
    endRestore()
    landing = { location: r.location, at: eventNow(), from, start: r.start }
    // The place as landed is saved, as after any jump of the app's.
    place = { y: Math.max(0, window.scrollY), a: null }
    dirty = true
    flush(true)
    if (r.firstLoad) armGuard(r, window.scrollY)
    settleTab()
    return
  }
  if (now - r.readyAt >= FOLLOW_MS) {
    // Out of reach for good: the saved place stays until the reader moves.
    endRestore()
    place = null
    dirty = false
    silentUntilInput = true
    settleTab()
    return
  }
  if (!r.observer) {
    r.observer = new ResizeObserver(() => safely(tryLand))
    r.observer.observe(document.body)
  }
  r.timer = window.setTimeout(() => safely(tryLand), r.readyAt + FOLLOW_MS - now)
}

// The navigation's commit, after the page's own effects: the leaving entry's last place is
// written, the entry now on screen has none until a scroll counts, and a page the browser can't
// restore gets its saved place back once its content is on screen.
function arrive(location: Location, type: NavigationType): void {
  if (onScreen?.location === location) return
  const leaving = onScreen
  // A replace on the page already open (a search pick of the page itself) keeps the reader where
  // they are, under the entry's new key: the place that counted, else the one saved.
  const kept = type === NavigationType.Replace && leaving?.path === location.pathname ? place ?? savedAt(leaving) : null
  flush(false)
  stopGuard()
  endRestore()
  landing = null
  fragmentFix = null
  tabFar = false
  silentUntilInput = false
  const traversal = type === NavigationType.Pop && traversing
  traversing = false
  onScreen = entryFor(location)
  place = null
  dirty = false
  if (kept && leaving && leaving.key !== onScreen.key) {
    // The replaced entry is gone, and its place with it.
    forget(leaving.key)
    place = kept
    dirty = true
    flush(false)
  }
  quietUntil = type === NavigationType.Pop ? performance.now() + QUIET_MS : 0
  waitsForReady = type === NavigationType.Pop && !isReady()
  // A first load (a reload, a rebuilt Back or Forward, a restored tab), a Back or Forward whose
  // content left memory, one whose place waits for late content (a thread fetched again), or one to
  // an entry opened during a load. Any other Back or Forward is the browser's to restore.
  const firstLoad = leaving === null
  // An entry opened during a load the app restores (holdBrowserRestore): its place, else its top.
  const leftOff = type === NavigationType.Pop && !firstLoad && window.history.scrollRestoration === 'manual'
  if (leftOff) window.setTimeout(() => safely(() => {
    if (document.readyState === 'complete') window.history.scrollRestoration = 'auto'
  }), 0)
  const saved = restoredFor(location, type) ? savedAt(onScreen) : leftOff ? savedAt(onScreen) ?? { y: 0, a: null } : null
  tabFromPlace = saved ? location : null
  const target = hashTarget(location.hash)
  awaiting = !saved && target !== null && isCommentId(target) && !document.getElementById(target) ? location : null
  if (saved && firstLoad) holdBrowserRestore()
  if (saved && (firstLoad || leftOff || !isReady() || lateFor(saved).length > 0)) {
    restore = { location, at: saved, start: firstLoad ? 0 : popAt, firstLoad, readyAt: null, observer: null, timer: undefined }
    tryLand()
  }
  // Chromium's landing on the hash is put right at once, even while a restore waits for late content.
  if (saved && traversal && !traversedBefore && hashTarget(location.hash) !== null) correctFragment(location, saved, popAt)
  if (traversal) traversedBefore = true
}

// Chromium's case: the first Back or Forward within a document after its load lands a #hash entry
// on its anchor, not on the entry's place, which Firefox and WebKit restore. Put right at the first
// frame, or on the first scroll that lands on the anchor within FRAGMENT_WAIT_MS; never once the
// reader has scrolled or the app has jumped, and never where the place is the anchor's landing. A
// link to the hash already in the address isn't a Back or Forward: the Navigation API tells them
// apart, and a browser without it restores the place itself.
function correctFragment(location: Location, at: At, start: number): void {
  const fix = {}
  fragmentFix = fix
  // True once settled: put right, given up, or moved on.
  const settle = (): boolean => {
    if (fragmentFix !== fix || onScreen?.location !== location || scrolledAt >= start) return true
    const landing = fragmentY()
    if (landing === null || Math.abs(window.scrollY - Math.min(landing, maxScroll())) > 1) return false
    const y = targetY(at)
    if (Math.abs(window.scrollY - y) > 1) {
      moveTo(y)
      tabFar = true
    }
    fragmentFix = null
    // A restore still waiting for late content places it when it lands.
    settleTab()
    return true
  }
  requestAnimationFrame(() => safely(() => {
    if (settle()) return
    const until = performance.now() + FRAGMENT_WAIT_MS
    const onScrolled = () => safely(() => {
      if (performance.now() > until || settle()) window.removeEventListener('scroll', onScrolled)
    })
    window.addEventListener('scroll', onScrolled, { passive: true })
    window.setTimeout(() => window.removeEventListener('scroll', onScrolled), FRAGMENT_WAIT_MS)
  }))
}

function readyChanged(): void {
  if (restore) tryLand()
  if (!waitsForReady || !isReady()) return
  waitsForReady = false
  quietUntil = performance.now() + QUIET_MS
  if (noteWhenSettled) noteOnceSettled()
}

// After the reader cancelled a restore: where they are once the content is in is their place,
// though they may not scroll again.
function noteOnceSettled(): void {
  noteWhenSettled = false
  const at = onScreen?.location
  window.setTimeout(() => safely(() => {
    if (onScreen?.location === at) noteScroll()
  }), Math.max(0, quietUntil - performance.now()) + 20)
}

function onScroll(): void {
  // Only input says a scroll is the reader's: before a restore lands, the browser's own restore
  // clamped to the skeleton, and scroll anchoring as the content arrives, move the page too.
  if (guard) checkGuard()
  noteScroll()
}

function onInput(e: Event): void {
  const target = e.target instanceof Element ? e.target : null
  let moved: number | undefined
  // No TouchEvent class where touch is off (desktop Safari), so its touches are read directly.
  const touch = (e as TouchEvent).touches?.[0]
  if (touch) {
    if (e.type === 'touchstart') touchFrom = { x: touch.clientX, y: touch.clientY }
    else if (touchFrom) moved = Math.hypot(touch.clientX - touchFrom.x, touch.clientY - touchFrom.y)
  }
  const input: InputLike = {
    type: e.type,
    timeStamp: e.timeStamp,
    deltaX: (e as WheelEvent).deltaX,
    deltaY: (e as WheelEvent).deltaY,
    key: (e as KeyboardEvent).key,
    repeat: (e as KeyboardEvent).repeat,
    altKey: (e as KeyboardEvent).altKey,
    metaKey: (e as KeyboardEvent).metaKey,
    button: (e as PointerEvent).button,
    clientX: (e as PointerEvent).clientX,
    moved,
    editable: !!target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])'),
    control: !!target?.closest('button, summary, [role="button"]'),
  }
  const scrollbarX = document.documentElement.clientWidth
  // The reader's own scroll counts at once, never the gesture that went Back.
  if (cancelsRestore(input, popAt, scrollbarX)) quietUntil = 0
  if (restore && cancelsRestore(input, restore.start, scrollbarX)) {
    endRestore()
    if (isReady() && !waitsForReady) noteOnceSettled()
    else noteWhenSettled = true
  }
  // A scroll the reader began before the landing, held up by a busy page: theirs wins. Not a wheel's:
  // its scroll reaches the page from where the landing put it.
  const last = landing
  if (last && last.location === onScreen?.location && input.type !== 'wheel' && input.timeStamp < last.at
    && eventNow() - last.at < LATE_INPUT_MS
    && cancelsRestore(input, last.start, scrollbarX)) {
    landing = null
    stopGuard()
    window.scrollTo(0, last.from)
  }
  if (guard && endsGuard(input, guard.start)) stopGuard()
  if (silentUntilInput && endsGuard(input, 0)) silentUntilInput = false
  if (cancelsRestore(input, -Infinity, scrollbarX)) scrolledAt = input.timeStamp
  if (e.type === 'pointerdown') tabFromPlace = null
  else if (e.type === 'keydown' && input.key === 'Tab') tabFromHere(e as KeyboardEvent)
}

/**
 * Whether this navigation goes back to its entry's saved place: a Back or Forward, a reload, or a
 * rebuilt or restored tab whose entry holds a place, other than the top of a page with no hash.
 * Then the hash's own landing (useHashJump) steps aside, as do a comment's centring and highlight
 * (CommentSection). Decided at the navigation's first commit.
 */
export function restoredFor(location: Location, type: NavigationType): boolean {
  let decided = restoring.get(location)
  if (decided === undefined) {
    decided = false
    try {
      const at = type === NavigationType.Pop ? savedAt(entryFor(location)) : null
      decided = at !== null && (at.y > 0 || location.hash !== '')
    } catch {
      // Never throws: undecided means no restore.
    }
    restoring.set(location, decided)
  }
  return decided
}

/**
 * After the app's own jump (a Contents entry, Back to top, a hash landing): the reader's choice ends
 * any restore still to come, and its place is written as it lands. A comment's landing passes its
 * navigation, and its place counts even where its scroll doesn't (in the quiet after a first load or
 * a Back, or when the page was already there), if the comment is still on screen a frame later;
 * until then the top isn't the reader's place.
 */
export function noteJump(landedFor?: Location): void {
  endRestore()
  stopGuard()
  landing = null
  fragmentFix = null
  // A comment hasn't landed till its frame shows it: the browser's own restore after a Back or
  // Forward can undo the landing first.
  awaiting = landedFor ?? null
  // The jump's scroll event comes first in the next frame.
  requestAnimationFrame(() => safely(() => {
    if (landedFor && onScreen?.location === landedFor && document.visibilityState === 'visible'
      && crashedFor !== landedFor && isReady() && !locked() && shows(landedFor)) {
      place = { y: Math.max(0, window.scrollY), a: null }
      dirty = true
      awaiting = null
    }
    if (dirty) flush(true)
  }))
}

// Whether what the address names is on screen, below the navbar.
function shows(location: Location): boolean {
  const id = hashTarget(location.hash)
  const el = id ? document.getElementById(id) : null
  if (!el) return false
  const { top, bottom } = el.getBoundingClientRect()
  return bottom > bandTop() && top < window.innerHeight
}

/**
 * Where the page is now is the reader's place, though no scroll counted: the image viewer moves the
 * page as it closes (its focus return scrolls a thumbnail into view) while its scroll lock is still
 * on. Counts only where a scroll would, that lock aside.
 */
export function notePlace(): void {
  safely(() => noteScroll(true))
}

/** From the page's error boundary: nothing counts until the next navigation. */
export function markCrashed(location: Location): void {
  crashedFor = location
}

/**
 * A page with a loading state says whether its content is on screen; a page that never calls
 * this counts as ready from its first commit. Nothing counts, and no restore lands, while any
 * mounted page says no.
 */
export function usePageReady(ready: boolean): void {
  const id = useId()
  useLayoutEffect(() => {
    claims.set(id, ready)
    safely(readyChanged)
  }, [id, ready])
  useLayoutEffect(() => () => {
    claims.delete(id)
    // Checked once the commit is done: StrictMode's re-run puts the claim straight back.
    queueMicrotask(() => safely(readyChanged))
  }, [id])
}

/**
 * Content that settles after the page is ready: a restore whose place reaches it (`ref`'s top,
 * the top of the page without one) waits until it settles, at most `waitMs` after the page was ready.
 */
export function useLateContent(ref: RefObject<Element | null> | null, settled: boolean, waitMs: number): void {
  const id = useId()
  useLayoutEffect(() => {
    late.set(id, {
      top: () => {
        const el = ref?.current
        return el ? el.getBoundingClientRect().top + window.scrollY : 0
      },
      settled,
      waitMs,
    })
    if (settled && restore) safely(tryLand)
  }, [id, ref, settled, waitMs])
  useLayoutEffect(() => () => {
    late.delete(id)
    queueMicrotask(() => safely(() => {
      if (restore) tryLand()
    }))
  }, [id])
}

/** RootLayout's: runs after the page's effects, as a parent's do. */
export function useScrollMemory(): void {
  const location = useLocation()
  const navigationType = useNavigationType()

  useLayoutEffect(() => safely(() => arrive(location, navigationType)), [location, navigationType])

  useLayoutEffect(() => {
    const scrolled = () => safely(onScroll)
    const pressed = (e: Event) => safely(() => onInput(e))
    const onClick = (e: MouseEvent) => safely(() => noteClick(e))
    // Back or Forward, before React Router commits the next page: the leaving page is still in,
    // and the browser hasn't restored the next entry's offset yet. Capture runs before the router's
    // own listener on the window.
    const onPop = (e: PopStateEvent) => safely(() => {
      popAt = e.timeStamp
      flush(true)
    })
    const onLeave = () => safely(() => flush(true))
    // Fires before popstate, with the navigation's type.
    const navigation = (window as { navigation?: EventTarget }).navigation
    const onNavigate = (e: Event) => safely(() => {
      traversing = (e as Event & { navigationType?: string }).navigationType === 'traverse'
    })
    const onVisibility = () => safely(() => {
      if (document.visibilityState !== 'hidden') return
      stopGuard()
      flush(true)
    })
    const inputs = ['wheel', 'touchmove', 'touchstart', 'keydown', 'pointerdown'] as const
    window.addEventListener('scroll', scrolled, { passive: true })
    for (const type of inputs) window.addEventListener(type, pressed, { capture: true, passive: true })
    document.addEventListener('click', onClick, true)
    window.addEventListener('popstate', onPop, true)
    navigation?.addEventListener('navigate', onNavigate)
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', onLeave)
    return () => {
      window.removeEventListener('scroll', scrolled)
      for (const type of inputs) window.removeEventListener(type, pressed, { capture: true })
      document.removeEventListener('click', onClick, true)
      window.removeEventListener('popstate', onPop, true)
      navigation?.removeEventListener('navigate', onNavigate)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', onLeave)
      // Unmounted (the root error page, or StrictMode's re-run in dev): the next mount starts anew.
      flush(false)
      endRestore()
      stopGuard()
      onScreen = null
    }
  }, [])
}
