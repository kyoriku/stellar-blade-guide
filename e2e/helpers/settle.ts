import { expect, type Page } from '@playwright/test';

// An answer that lands just before Back renders the page it goes to. Installed at document start,
// so its popstate listener runs before React Router's. `holdNext` holds the next fetch matching a
// method and a path. Then either:
// - `answerOnBack` arms the answer, which the next popstate settles: whatever follows from it
//   without a task of its own (a 5xx, whose body the client never reads, or a 204) lands inside
//   Back's own task, and React renders it there, before the router's listener;
// - `answerHoldingRenders` answers now and holds the next task's work until Back's popstate has
//   run: zero-delay timers (TanStack's store updates, which render a mutation's result) and React's
//   scheduled renders (a MessageChannel message each). So Back comes between the answer and the
//   render of it.
// Every frame logs the text of any open dialog, so a spec can tell whether an error ever painted
// there.

type W = Record<string, unknown>;

export async function settleInBack(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    const real = window.fetch.bind(window);
    w.e2eHold = null;
    w.e2eHeld = null;
    w.e2eAnswer = null;
    w.e2eRead = false;
    w.e2eHoldRenders = false;
    w.e2eHeldRenders = [] as (() => void)[];
    w.e2eHeldTimers = new Map<number, () => void>();
    w.e2eDialogFrames = [] as string[];
    window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
      const hold = w.e2eHold as { method: string; path: string } | null;
      if (hold && method === hold.method && new URL(url, location.href).pathname === hold.path) {
        w.e2eHold = null;
        return new Promise<Response>(resolve => { w.e2eHeld = resolve; });
      }
      return real(input, init);
    };
    const realPost = MessagePort.prototype.postMessage;
    MessagePort.prototype.postMessage = function (this: MessagePort, ...args: unknown[]) {
      if (w.e2eHoldRenders) {
        (w.e2eHeldRenders as (() => void)[]).push(() => (realPost as (...a: unknown[]) => void).apply(this, args));
        return;
      }
      return (realPost as (...a: unknown[]) => void).apply(this, args);
    } as typeof MessagePort.prototype.postMessage;
    const realSetTimeout = window.setTimeout.bind(window);
    const realClearTimeout = window.clearTimeout.bind(window);
    const heldTimers = w.e2eHeldTimers as Map<number, () => void>;
    let nextHeld = -1;
    window.setTimeout = ((handler: TimerHandler, delay?: number, ...args: unknown[]) => {
      if (w.e2eHoldRenders && !delay && typeof handler === 'function') {
        const id = nextHeld--;
        heldTimers.set(id, () => (handler as (...a: unknown[]) => void)(...args));
        return id;
      }
      return realSetTimeout(handler, delay, ...args);
    }) as typeof window.setTimeout;
    window.clearTimeout = ((id?: number) => {
      if (id !== undefined && heldTimers.delete(id)) return;
      realClearTimeout(id);
    }) as typeof window.clearTimeout;
    window.addEventListener('popstate', () => {
      if (w.e2eHoldRenders) {
        // Once every popstate listener has run.
        realSetTimeout(() => {
          w.e2eHoldRenders = false;
          const timers = [...heldTimers.values()];
          heldTimers.clear();
          timers.forEach(run => run());
          (w.e2eHeldRenders as (() => void)[]).splice(0).forEach(post => post());
        }, 0);
      }
      const held = w.e2eHeld as ((r: Response) => void) | null;
      const answer = w.e2eAnswer as { status: number; body: string | null } | null;
      if (!held || !answer) return;
      w.e2eHeld = null;
      w.e2eAnswer = null;
      held(new Response(answer.body, { status: answer.status, headers: { 'content-type': 'application/json' } }));
    });
    const frame = () => {
      const dialog = document.querySelector('dialog[open]');
      if (dialog) (w.e2eDialogFrames as string[]).push(dialog.textContent ?? '');
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
}

/** Holds the next fetch with this method and path until it is answered here. */
export const holdNext = (page: Page, method: string, path: string) => page.evaluate(([m, p]) => {
  (window as unknown as W).e2eHold = { method: m, path: p };
}, [method, path] as const);

/** Whether a fetch is held now. */
export const isHeld = (page: Page) => page.evaluate(() => !!(window as unknown as W).e2eHeld);

/** The answer the next popstate gives the held fetch. */
export const answerOnBack = (page: Page, status: number, body: unknown = null) => page.evaluate(([s, b]) => {
  (window as unknown as W).e2eAnswer = { status: s, body: b };
}, [status, body === null ? null : JSON.stringify(body)] as const);

/**
 * Answers the held fetch now, with the next task's work held until Back's popstate has run, and
 * resolves once the page has read the answer's body: the client's own steps after that need no task.
 */
export async function answerHoldingRenders(page: Page, status: number, body: unknown = null): Promise<void> {
  await page.evaluate(([s, b]) => {
    const w = window as unknown as W;
    const held = w.e2eHeld as ((r: Response) => void) | null;
    if (!held) throw new Error('no fetch held');
    w.e2eHeld = null;
    w.e2eHoldRenders = true;
    w.e2eRead = b === null;
    const response = new Response(b, { status: s, headers: { 'content-type': 'application/json' } });
    const read = response.json.bind(response);
    response.json = () => read().then((value: unknown) => { w.e2eRead = true; return value; });
    held(response);
  }, [status, body === null ? null : JSON.stringify(body)] as const);
  // Polled from here: the page's own timers are held.
  await expect.poll(() => page.evaluate(() => (window as unknown as W).e2eRead)).toBe(true);
}

/** How many frames painted an open dialog holding `text`. */
export const dialogFramesWith = (page: Page, text: string) => page.evaluate((t) =>
  ((window as unknown as W).e2eDialogFrames as string[]).filter(f => f.includes(t)).length, text);
