import { readSessionItem, removeSessionItem, writeSessionItem } from './storage'

// A comment half-written when the reader follows its form's Sign in or "create an account". The tab
// keeps it in session storage, for up to an hour, with a copy in memory for a browser that won't
// store it, so it's back in its box when they return signed in. It goes as soon as it's back.

export const DRAFT_KEY = 'sb_comment_draft'
export const DRAFT_MAX_AGE_MS = 60 * 60 * 1000
// The comment box's own limit.
const MAX_BODY = 2000

export interface CommentDraft {
  /** The page's path. */
  path: string
  /** The thread, as `${contentType}:${contentId}`. */
  thread: string
  /** The comment a reply was to, or null for the thread's own box. */
  reply: number | null
  body: string
}

interface StoredDraft extends CommentDraft {
  v: 1
  /** When it was saved. */
  t: number
}

// For the page load: what a refused write leaves, and the latest either way.
let held: StoredDraft | null = null

export function saveDraft(draft: CommentDraft, now: number): void {
  if (!draft.body.trim()) return
  held = { v: 1, path: draft.path, thread: draft.thread, reply: draft.reply, body: draft.body, t: now }
  writeSessionItem(DRAFT_KEY, JSON.stringify(held))
}

// A stored draft, or null for none or one this code didn't write.
function parse(value: string | null): StoredDraft | null {
  if (value === null) return null
  try {
    const d = JSON.parse(value) as Record<string, unknown> | null
    if (typeof d !== 'object' || d === null || d.v !== 1) return null
    const { path, thread, reply, body, t } = d
    if (typeof path !== 'string' || typeof thread !== 'string' || typeof body !== 'string') return null
    if (!body.trim() || body.length > MAX_BODY || typeof t !== 'number' || !Number.isFinite(t)) return null
    if (reply !== null && !(Number.isInteger(reply) && (reply as number) > 0)) return null
    return { v: 1, path, thread, reply: reply as number | null, body, t }
  } catch {
    return null
  }
}

function forget(): void {
  held = null
  removeSessionItem(DRAFT_KEY)
}

/**
 * The draft for this page's thread, once: taking it removes it. One saved more than an hour ago,
 * or one this code can't read, is removed and gives nothing; another page's is left for it.
 */
export function takeDraft(path: string, thread: string, now: number): { reply: number | null; body: string } | null {
  const stored = readSessionItem(DRAFT_KEY)
  const draft = held ?? parse(stored)
  if (!draft) {
    if (stored !== null) forget()
    return null
  }
  if (now - draft.t > DRAFT_MAX_AGE_MS) {
    forget()
    return null
  }
  if (draft.path !== path || draft.thread !== thread) return null
  forget()
  return { reply: draft.reply, body: draft.body }
}
