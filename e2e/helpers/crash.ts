import type { ConsoleMessage } from '@playwright/test';

// React's development build prints this for every crash an error boundary catches (react-dom's
// defaultOnCaughtError). Playwright's text starts with its "%o" format string, so the words are matched inside it.
export const CAUGHT_CRASH_LINE = 'The above error occurred in';

/** Whether a console message is React's line for a crash an error boundary caught. */
export function isCaughtCrashLine(message: ConsoleMessage): boolean {
  return message.type() === 'error' && message.text().includes(CAUGHT_CRASH_LINE);
}
