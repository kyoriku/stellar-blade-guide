import type { Page } from '@playwright/test';

// Stands in for the reader's default font size: the root's font size, set on <html> as the parser
// adds it, before the page's first layout. The navbar is 4rem and a border, so it follows.
export async function defaultFontSize(page: Page, px: number) {
  await page.addInitScript((px) => {
    const set = () => {
      if (!document.documentElement) return false;
      document.documentElement.style.fontSize = `${px}px`;
      return true;
    };
    if (!set()) new MutationObserver((_, observer) => { if (set()) observer.disconnect(); })
      .observe(document, { childList: true });
  }, px);
}

// Where the fixed navbar ends, from the window's top edge.
export const navbarBottom = (page: Page) =>
  page.evaluate(() => document.querySelector('nav')!.getBoundingClientRect().bottom);

// The root's font size in px: one rem.
export const rem = (page: Page) =>
  page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize));
