import { describe, expect, it } from 'vitest'
import { showIfDialogClosed, showIfGone } from './unseenResult'

// Frames run by hand: each `next()` runs what the last frame queued.
function frames() {
  let queue: (() => void)[] = []
  const frame = (run: () => void) => { queue.push(run) }
  const next = () => { const run = queue; queue = []; run.forEach(f => f()) }
  return { frame, next }
}

const dialog = (open: boolean, isConnected = true) => ({ open, isConnected }) as HTMLDialogElement
const element = (isConnected: boolean) => ({ isConnected }) as Element

describe('a result that lands just before Back', () => {
  it('shows nothing while its dialog stays open, and waits two frames to decide', () => {
    const { frame, next } = frames()
    let el: HTMLDialogElement | null = dialog(true)
    let shown = 0
    showIfDialogClosed(() => el, () => { shown++ }, frame)
    next()
    expect(shown).toBe(0)
    next()
    expect(shown).toBe(0)

    showIfDialogClosed(() => el, () => { shown++ }, frame)
    next()
    el = dialog(false)
    expect(shown).toBe(0)
    next()
    expect(shown).toBe(1)
  })

  it('shows itself once its dialog has closed, left the page, or gone', () => {
    for (const el of [dialog(false), dialog(true, false), null]) {
      const { frame, next } = frames()
      let shown = 0
      showIfDialogClosed(() => el, () => { shown++ }, frame)
      next()
      next()
      expect(shown).toBe(1)
    }
  })

  it('shows itself once what shows it has left the page, and only then', () => {
    for (const [el, times] of [[element(true), 0], [element(false), 1], [null, 1]] as const) {
      const { frame, next } = frames()
      let shown = 0
      showIfGone(() => el, () => { shown++ }, frame)
      next()
      next()
      expect(shown).toBe(times)
    }
  })
})
