import { useCallback, useEffect, useId, useLayoutEffect, useReducer, useRef } from 'react'
import type { FocusEvent, KeyboardEvent, MouseEvent } from 'react'
import { setTo } from '../utils/setTo'
import { giveUpFocus, showsBelowNavbar } from '../utils/focus'
import { historyButton, holdFocusForHistoryButton, pressedByPointer } from '../utils/pointerPress'

// The WAI-ARIA menu button pattern, for any menu: the admin page's row menus and the
// navbar's account menu (whose items are mostly links). The consumer renders the
// elements and spreads the props:
//
//   <div {...rootProps}>                         the trigger and the panel, together
//     <button type="button" {...triggerProps} aria-label="…">…</button>
//     <div {...panelProps}>                      the whole panel, a header included
//       <div {...menuProps} aria-label="…">      role="menu", where focus moves
//         <button {...getItemProps(onSelect)}>…</button>
//         <Link to="/x" {...getItemProps()}>…</Link>
//
// The trigger opens the menu on its first item (Enter, Space or a click, which the
// browser fires for both keys) or, with the arrows, on the first (Down) or last
// (Up). In the menu the arrows move with wrap-around and Home and End jump to the
// ends. Escape closes and gives focus back to the trigger; Tab closes and lets focus
// move on; a press outside closes; Back, Forward and a typed fragment close and give
// focus in the menu back to the trigger; choosing an item closes, focuses the trigger
// and then runs the item's action, so an action that moves focus (a dialog) wins.
//
// The menu may unmount while closed, or stay mounted and hide: items are found in
// the DOM when needed, so links, conditional items and separators all just work.

const ITEM_SELECTOR = '[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]'

type FocusTarget = 'first' | 'last'

// How many frames an item that can't take focus yet is tried again: a panel fading in
// with a visibility transition (the account menu's) is still hidden in the frame it
// opens, since a transition sits at its start value then. Twelve frames is a fifth of
// a second at 60 Hz; the account menu's item takes focus in the second.
const FOCUS_RETRY_FRAMES = 12

function menuItems(menu: HTMLElement | null): HTMLElement[] {
  return menu ? Array.from(menu.querySelectorAll<HTMLElement>(ITEM_SELECTOR)) : []
}

// Whether the item took focus: a menu fading in with a visibility transition is
// still hidden in the frame it opens, and a hidden item can't take it.
function focusItem(menu: HTMLElement | null, target: FocusTarget | number): boolean {
  const items = menuItems(menu)
  const index = target === 'first' ? 0 : target === 'last' ? items.length - 1 : target
  const item = items.at(index)
  if (!item) return false
  item.focus()
  return document.activeElement === item
}

export interface MenuButtonOptions {
  // While true the trigger doesn't open the menu, and an open menu closes: a row
  // whose last action is still saving, say.
  disabled?: boolean
}

export function useMenuButton({ disabled = false }: MenuButtonOptions = {}) {
  // A reducer, so the close below always applies (utils/setTo.ts).
  const [open, setOpen] = useReducer(setTo<boolean>, false)
  // Adjusted during render rather than in an effect, so a disabled menu never paints open.
  if (disabled && open) setOpen(false)
  const menuId = useId()
  const rootRef = useRef<HTMLElement | null>(null)
  const triggerRef = useRef<HTMLElement | null>(null)
  const menuRef = useRef<HTMLElement | null>(null)
  // Which item takes focus once the menu has rendered open.
  const pendingFocus = useRef<FocusTarget | null>(null)
  // Set by a Tab in the menu, so the focus change it causes closes the menu even when
  // it lands on the trigger (Shift+Tab).
  const tabbing = useRef(false)

  // Callback refs, so any element type can take them.
  const setRoot = useCallback((el: HTMLElement | null) => { rootRef.current = el }, [])
  const setTrigger = useCallback((el: HTMLElement | null) => { triggerRef.current = el }, [])
  const setMenu = useCallback((el: HTMLElement | null) => { menuRef.current = el }, [])

  // ring: an item was picked by a key or a screen reader, which browsers count as a mouse's press.
  const close = useCallback((restoreFocus = false, ring = false) => {
    setOpen(false)
    pendingFocus.current = null
    tabbing.current = false
    // Focus still in the menu (a close from outside it, such as a page change) would
    // sit on an item that is about to hide and then fall to <body>: it goes back to
    // the trigger as well.
    const active = document.activeElement
    if (restoreFocus || (active && menuRef.current?.contains(active))) {
      triggerRef.current?.focus(ring ? { focusVisible: true } : undefined)
    }
  }, [])

  const openOn = (target: FocusTarget) => {
    pendingFocus.current = target
    tabbing.current = false
    setOpen(true)
  }

  useLayoutEffect(() => {
    if (!open) return
    const target = pendingFocus.current
    pendingFocus.current = null
    if (!target || focusItem(menuRef.current, target)) return
    // Each frame until a fade-in has made the items visible, while the menu stays open.
    let tries = 0
    let frame = 0
    const retry = () => {
      if (focusItem(menuRef.current, target) || ++tries >= FOCUS_RETRY_FRAMES) return
      frame = requestAnimationFrame(retry)
    }
    frame = requestAnimationFrame(retry)
    return () => cancelAnimationFrame(frame)
  }, [open])

  // A press anywhere outside closes the menu without taking focus anywhere: it goes
  // where the press puts it. Capture, so nothing on the page can stop it first. The mouse's
  // Back or Forward button leaves it to the popstate that follows, with focus held where it is.
  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: PointerEvent) => {
      const node = e.target instanceof Node ? e.target : null
      if (historyButton(e) || (node && [rootRef, triggerRef, menuRef].some(ref => ref.current?.contains(node)))) return
      setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('mousedown', holdFocusForHistoryButton, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('mousedown', holdFocusForHistoryButton, true)
    }
  }, [open])

  // Back, Forward and a typed fragment close it, in the same task, after the page they land on
  // commits. Focus in it goes back to the trigger, which gives it up two frames on, once the browser
  // has put back the entry's offset, if that leaves the trigger out of sight.
  useEffect(() => {
    if (!open) return
    const onPop = () => {
      const held = !!menuRef.current?.contains(document.activeElement)
      close()
      const trigger = triggerRef.current
      if (!held || !trigger) return
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (document.activeElement === trigger && !showsBelowNavbar(trigger)) giveUpFocus(trigger)
      }))
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [open, close])

  const onRootBlur = (e: FocusEvent<HTMLElement>) => {
    if (!open) return
    const next = e.relatedTarget instanceof Node ? e.relatedTarget : null
    // Between items, or from the trigger into the menu.
    if (next && menuRef.current?.contains(next)) return
    if (tabbing.current) {
      tabbing.current = false
      setOpen(false)
      return
    }
    // A press on the trigger moves focus to it in most browsers; its click decides.
    if (next && (rootRef.current?.contains(next) || triggerRef.current?.contains(next))) return
    // Focus moved on to something else. With nowhere to go (the window lost focus, or a
    // press landed on nothing focusable), the outside-press handler decides instead.
    if (next) setOpen(false)
  }

  const onTriggerClick = () => {
    if (open) close(true)
    else if (!disabled) openOn('first')
  }

  const onTriggerKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (disabled) return
      const target: FocusTarget = e.key === 'ArrowDown' ? 'first' : 'last'
      if (open) focusItem(menuRef.current, target)
      else openOn(target)
    } else if (e.key === 'Escape' && open) {
      e.preventDefault()
      close()
    }
  }

  const onMenuKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    // A menu that stays mounted keeps its items focusable while it fades out; keys
    // reaching one then belong to no open menu.
    if (!open) return
    tabbing.current = e.key === 'Tab'
    const items = menuItems(menuRef.current)
    if (items.length === 0) return
    const current = items.indexOf(document.activeElement as HTMLElement)
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault()
        focusItem(menuRef.current, (current + 1) % items.length)
        break
      case 'ArrowUp':
        e.preventDefault()
        focusItem(menuRef.current, current <= 0 ? items.length - 1 : current - 1)
        break
      case 'Home':
        e.preventDefault()
        focusItem(menuRef.current, 'first')
        break
      case 'End':
        e.preventDefault()
        focusItem(menuRef.current, 'last')
        break
      case 'Escape':
        e.preventDefault()
        close(true)
        break
      case ' ':
      case 'Enter': {
        // A button activates itself on both keys and a link on Enter; this covers a
        // link's Space and any other element given the role.
        const item = e.target instanceof Element ? e.target.closest<HTMLElement>(ITEM_SELECTOR) : null
        if (!item || item instanceof HTMLButtonElement) return
        if (e.key === 'Enter' && item instanceof HTMLAnchorElement && item.href) return
        e.preventDefault()
        item.click()
        break
      }
    }
  }

  return {
    open,
    // Closes from outside the menu (a route change, say). Focus still inside the menu
    // goes back to the trigger either way; true sends it there from anywhere.
    close,
    triggerRef,
    rootProps: { ref: setRoot, onBlur: onRootBlur },
    triggerProps: {
      ref: setTrigger,
      'aria-haspopup': 'menu' as const,
      'aria-expanded': open,
      // Only while the menu exists: a closed one may not be in the DOM.
      'aria-controls': open ? menuId : undefined,
      onClick: onTriggerClick,
      onKeyDown: onTriggerKeyDown,
    },
    menuProps: { ref: setMenu, id: menuId, role: 'menu' as const, onKeyDown: onMenuKeyDown },
    // A press in the panel keeps focus where it is. On a header, the menu's padding
    // or a separator it would otherwise land on <body>, leaving the menu open with
    // no keys working. A press on an item still clicks it, and middle and Ctrl
    // clicks on a link still open it in a new tab. The cost: no text in the panel
    // can be selected with the mouse, a header's included.
    panelProps: { onMouseDown: (e: MouseEvent<HTMLElement>) => e.preventDefault() },
    // keepOpen: an item whose action shows its progress in the item itself (the account
    // menu's Sign out) leaves the menu open; it goes when its owner does, or on a close.
    getItemProps: (onSelect?: (e: MouseEvent<HTMLElement>) => void, { keepOpen = false }: { keepOpen?: boolean } = {}) => ({
      role: 'menuitem' as const,
      // Out of the tab order: the arrows move between items.
      tabIndex: -1,
      onClick: (e: MouseEvent<HTMLElement>) => {
        // An item that keeps the menu open takes focus, as a press would have given it
        // but for panelProps' mousedown handler, so the keys carry on from it.
        if (keepOpen) e.currentTarget.focus()
        else close(true, !pressedByPointer(e))
        onSelect?.(e)
      },
    }),
  }
}
