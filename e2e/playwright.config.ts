import { defineConfig } from '@playwright/test';
import * as path from 'path';
import { API_ORIGIN, APP_ORIGIN, assertLocalTargets } from './helpers/guard';

// Before anything is started or asked: the origins may come from the environment.
assertLocalTargets();

// Browsers use Playwright's default cache (~/.cache/ms-playwright) — the same
// location `npx playwright install` writes to, and what CI caching expects.

// e2e/ sits at the repo root — resolve rather than hardcode the checkout path.
const REPO = path.resolve(__dirname, '..');

// The longest file by far: queued first, it runs beside the rest instead of finishing last.
const FIRST = /\/scroll-memory\.spec\.ts$/;
// Files that read what every other file changes, so they run by themselves after the rest:
// admin-users counts and pages through every account, and fixture-sweep plants stopped runs'
// places on the Eidos 7 page. A new spec that reads every account, Eidos 7's places or all of
// Redis joins them.
const ALONE = /\/(admin-users|fixture-sweep)\.spec\.ts$/;

export default defineConfig({
  testDir: './specs',
  // Each file stays whole in one worker, in its own order and with its module state. Every
  // worker has its own test addresses, account names and fixture walkthrough.
  workers: 4,
  fullyParallel: false,
  retries: 0, // a failing test is a finding, never retried into passing
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  globalSetup: './global-setup',
  globalTeardown: './global-teardown',
  use: {
    baseURL: APP_ORIGIN, // Vite dev server (live source; uvicorn serves the last build of client/dist)
    trace: 'retain-on-failure',
  },
  // `alone` is the others' teardown, not a dependency: Playwright skips a project whose
  // dependency had a failure, but runs a teardown whatever happened before it. A run of
  // chosen files in first or rest pulls in all of alone unless it passes --no-deps.
  projects: [
    { name: 'first', testMatch: FIRST, teardown: 'alone' },
    { name: 'rest', testIgnore: [FIRST, ALONE], teardown: 'alone' },
    { name: 'alone', testMatch: ALONE, workers: 1 },
  ],
  webServer: [
    {
      command: `uv run uvicorn app.main:app --host 127.0.0.1 --port ${new URL(API_ORIGIN).port}`,
      cwd: `${REPO}/server`,
      url: `${API_ORIGIN}/api/health`,
      reuseExistingServer: true,
      timeout: 60_000,
    },
    {
      command: 'npm run dev',
      cwd: `${REPO}/client`,
      url: APP_ORIGIN,
      reuseExistingServer: true,
      timeout: 120_000,
    },
  ],
});
