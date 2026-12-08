import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The draft's memory copy lives for the page load, so each test loads the module afresh.
async function fresh() {
  vi.resetModules()
  return import('./commentDraft')
}

// A tab's session storage, with every call recorded.
function sessionStore(seed: Record<string, string> = {}, { refuseWrites = false } = {}) {
  const items = new Map(Object.entries(seed))
  const store = {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (refuseWrites) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError')
      items.set(key, value)
    },
    removeItem: (key: string) => { items.delete(key) },
  }
  vi.stubGlobal('window', { sessionStorage: store, localStorage: null })
  return items
}

const PAGE = '/walkthroughs/main-story/eve-protocol'
const THREAD = 'walkthrough:42'
const T0 = 1_800_000_000_000
const draft = (body = 'Half a thought about the boss', reply: number | null = null) => ({ path: PAGE, thread: THREAD, reply, body })

describe('a comment draft kept through Sign in', () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('keeps the page, the thread, the comment replied to, the text and the time, under its key', async () => {
    const items = sessionStore()
    const { saveDraft, DRAFT_KEY } = await fresh()
    saveDraft(draft('Line one\nLine two', 7), T0)
    expect(JSON.parse(items.get(DRAFT_KEY)!)).toEqual({ v: 1, path: PAGE, thread: THREAD, reply: 7, body: 'Line one\nLine two', t: T0 })
    expect(DRAFT_KEY).toBe('sb_comment_draft')
  })

  it('gives it back once, on its own page and thread, and removes it as it does', async () => {
    const items = sessionStore()
    const { saveDraft, takeDraft, DRAFT_KEY } = await fresh()
    saveDraft(draft(), T0)
    expect(takeDraft(PAGE, THREAD, T0 + 1000)).toEqual({ reply: null, body: 'Half a thought about the boss' })
    expect(items.has(DRAFT_KEY)).toBe(false)
    expect(takeDraft(PAGE, THREAD, T0 + 2000)).toBeNull()
  })

  it("leaves another page's or thread's draft for it", async () => {
    const items = sessionStore()
    const { saveDraft, takeDraft, DRAFT_KEY } = await fresh()
    saveDraft(draft(), T0)
    expect(takeDraft(PAGE, 'walkthrough:43', T0)).toBeNull()
    expect(takeDraft('/levels/eidos-7', THREAD, T0)).toBeNull()
    expect(items.has(DRAFT_KEY)).toBe(true)
    expect(takeDraft(PAGE, THREAD, T0)).not.toBeNull()
  })

  it('lasts an hour, and one found older is removed, whichever page finds it', async () => {
    const items = sessionStore()
    const { saveDraft, takeDraft, DRAFT_KEY, DRAFT_MAX_AGE_MS } = await fresh()
    expect(DRAFT_MAX_AGE_MS).toBe(60 * 60 * 1000)
    saveDraft(draft(), T0)
    expect(takeDraft(PAGE, THREAD, T0 + DRAFT_MAX_AGE_MS)).not.toBeNull()
    saveDraft(draft(), T0)
    expect(takeDraft('/levels/eidos-7', 'level:1', T0 + DRAFT_MAX_AGE_MS + 1)).toBeNull()
    expect(items.has(DRAFT_KEY)).toBe(false)
    expect(takeDraft(PAGE, THREAD, T0 + DRAFT_MAX_AGE_MS + 1)).toBeNull()
  })

  it('keeps one draft: a newer one replaces it', async () => {
    sessionStore()
    const { saveDraft, takeDraft } = await fresh()
    saveDraft(draft('first'), T0)
    saveDraft({ ...draft('second', 9) }, T0 + 5)
    expect(takeDraft(PAGE, THREAD, T0 + 10)).toEqual({ reply: 9, body: 'second' })
  })

  it('saves nothing for an empty or blank box, and leaves a draft already kept', async () => {
    const items = sessionStore()
    const { saveDraft, takeDraft, DRAFT_KEY } = await fresh()
    saveDraft(draft('kept'), T0)
    saveDraft(draft(''), T0 + 1)
    saveDraft(draft(' \n\t '), T0 + 2)
    expect((JSON.parse(items.get(DRAFT_KEY)!) as { body: string }).body).toBe('kept')
    expect(takeDraft(PAGE, THREAD, T0 + 3)).toEqual({ reply: null, body: 'kept' })
  })

  it('comes back after a load, which a Google or Discord sign-in makes', async () => {
    sessionStore()
    const first = await fresh()
    first.saveDraft(draft(), T0)
    const second = await fresh()
    expect(second.takeDraft(PAGE, THREAD, T0 + 60_000)).toEqual({ reply: null, body: 'Half a thought about the boss' })
  })

  it('keeps it for the page load when storage refuses the write', async () => {
    const items = sessionStore({}, { refuseWrites: true })
    const { saveDraft, takeDraft, DRAFT_KEY } = await fresh()
    saveDraft(draft(), T0)
    expect(items.has(DRAFT_KEY)).toBe(false)
    expect(takeDraft(PAGE, THREAD, T0)).toEqual({ reply: null, body: 'Half a thought about the boss' })
    expect(takeDraft(PAGE, THREAD, T0)).toBeNull()
  })

  it('keeps it for the page load when the browser refuses storage, or has none', async () => {
    vi.stubGlobal('window', { get sessionStorage(): Storage { throw new DOMException('denied', 'SecurityError') } })
    const blocked = await fresh()
    blocked.saveDraft(draft(), T0)
    expect(blocked.takeDraft(PAGE, THREAD, T0)).not.toBeNull()
    vi.stubGlobal('window', { sessionStorage: null })
    const off = await fresh()
    off.saveDraft(draft(), T0)
    expect(off.takeDraft(PAGE, THREAD, T0)).not.toBeNull()
  })

  it("drops a stored value it can't trust", async () => {
    const bad = [
      'not json', 'null', '7', '{}',
      JSON.stringify({ v: 2, path: PAGE, thread: THREAD, reply: null, body: 'x', t: T0 }),
      JSON.stringify({ v: 1, path: PAGE, thread: THREAD, reply: null, body: '   ', t: T0 }),
      JSON.stringify({ v: 1, path: PAGE, thread: THREAD, reply: null, body: 'x'.repeat(2001), t: T0 }),
      JSON.stringify({ v: 1, path: PAGE, thread: THREAD, reply: 0, body: 'x', t: T0 }),
      JSON.stringify({ v: 1, path: PAGE, thread: THREAD, reply: '7', body: 'x', t: T0 }),
      JSON.stringify({ v: 1, path: PAGE, thread: THREAD, reply: null, body: 'x', t: 'now' }),
      JSON.stringify({ v: 1, thread: THREAD, reply: null, body: 'x', t: T0 }),
    ]
    for (const value of bad) {
      const items = sessionStore({ sb_comment_draft: value })
      const { takeDraft } = await fresh()
      expect(takeDraft(PAGE, THREAD, T0), value).toBeNull()
      expect(items.has('sb_comment_draft'), value).toBe(false)
    }
  })
})
