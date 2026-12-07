// Whether a mouse, pen or finger made a click. Enter or Space clicks with detail 0. A screen
// reader's activation clicks with detail 1, but Chromium's holds the left button down (buttons 1),
// which a real click has released, and Firefox's has no pointer type, as Firefox's Enter on a link
// has none. A click that isn't a PointerEvent (an older Safari's) counts by its detail.
export function pressedByPointer(e: { detail: number; buttons: number; nativeEvent: Event }): boolean {
  if (e.detail === 0 || (e.buttons & 1) !== 0) return false
  return (e.nativeEvent as Partial<PointerEvent>).pointerType !== ''
}

// The mouse's Back and Forward side buttons (button 3 and 4), which go through history on release.
export function historyButton(e: { button: number }): boolean {
  return e.button === 3 || e.button === 4
}

// An open panel's mousedown listener: a history button's press keeps focus where it is, so the
// panel stays open with focus in it until the Back or Forward that follows closes it and gives
// focus back, as Escape does. Only the mousedown's default is prevented: in Firefox, preventing a
// pointerdown's marks the mouseup that follows prevented too, which cancels the Back it carries.
export function holdFocusForHistoryButton(e: MouseEvent): void {
  if (historyButton(e)) e.preventDefault()
}
