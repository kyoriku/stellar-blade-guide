// Whether a mouse, pen or finger made a click. Enter or Space clicks with detail 0. A screen
// reader's activation clicks with detail 1, but Chromium's holds the left button down (buttons 1),
// which a real click has released, and Firefox's has no pointer type, as Firefox's Enter on a link
// has none. A click that isn't a PointerEvent (an older Safari's) counts by its detail.
export function pressedByPointer(e: { detail: number; buttons: number; nativeEvent: Event }): boolean {
  if (e.detail === 0 || (e.buttons & 1) !== 0) return false
  return (e.nativeEvent as Partial<PointerEvent>).pointerType !== ''
}
