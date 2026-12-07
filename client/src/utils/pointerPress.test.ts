import { describe, it, expect } from 'vitest'
import { pressedByPointer } from './pointerPress'

// A click as React hands it over: its detail and buttons, and the native event's pointer type,
// absent when the click isn't a PointerEvent.
const click = (detail: number, buttons: number, pointerType?: string) =>
  ({ detail, buttons, nativeEvent: (pointerType === undefined ? {} : { pointerType }) as Event })

describe('pressedByPointer', () => {
  it('counts a real mouse click, tap and pen press', () => {
    expect(pressedByPointer(click(1, 0, 'mouse'))).toBe(true)
    expect(pressedByPointer(click(1, 0, 'touch'))).toBe(true)
    expect(pressedByPointer(click(1, 0, 'pen'))).toBe(true)
    expect(pressedByPointer(click(2, 0, 'mouse')), 'a double click').toBe(true)
  })

  it("doesn't count Enter or Space", () => {
    expect(pressedByPointer(click(0, 0, ''))).toBe(false)
    expect(pressedByPointer(click(0, 0, 'mouse'))).toBe(false)
  })

  it("doesn't count Chromium's accessibility click, which holds the left button down", () => {
    expect(pressedByPointer(click(1, 1, 'mouse'))).toBe(false)
  })

  it("doesn't count Firefox's accessibility click, or its Enter on a link, which have no pointer type", () => {
    expect(pressedByPointer(click(1, 0, ''))).toBe(false)
  })

  it("counts a click that isn't a PointerEvent by its detail", () => {
    expect(pressedByPointer(click(1, 0))).toBe(true)
    expect(pressedByPointer(click(0, 0))).toBe(false)
  })

  it("counts WebKit main's accessibility click as a mouse's, the documented gap", () => {
    expect(pressedByPointer(click(1, 0, 'mouse'))).toBe(true)
  })
})
