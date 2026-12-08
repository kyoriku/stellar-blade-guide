// A result that lands just before Back can render inside Back's own task, and the dialog or the
// page it would show in is gone before any frame paints it. Two frames on, when what shows it is no
// longer there, the result comes as a toast instead. One glimpsed for a frame may come as both.

type Frame = (run: () => void) => unknown

const afterTwoFrames = (run: () => void, frame: Frame) => frame(() => frame(run))

/** Calls `show` two frames on unless `dialog()` is still open in the page. */
export function showIfDialogClosed(dialog: () => HTMLDialogElement | null, show: () => void, frame: Frame = requestAnimationFrame): void {
  afterTwoFrames(() => {
    const el = dialog()
    if (!el?.isConnected || !el.open) show()
  }, frame)
}

/** Calls `show` two frames on unless `element()` is still in the page. */
export function showIfGone(element: () => Element | null, show: () => void, frame: Frame = requestAnimationFrame): void {
  afterTwoFrames(() => {
    if (!element()?.isConnected) show()
  }, frame)
}
