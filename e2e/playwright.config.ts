import { defineConfig } from '@playwright/test';
import * as path from 'path';
import { API_ORIGIN, APP_ORIGIN, assertLocalTargets } from './helpers/guard';

// Before anything is started or asked: the origins may come from the environment.
assertLocalTargets();

// Browsers use Playwright's default cache (~/.cache/ms-playwright) — the same
// location `npx playwright install` writes to, and what CI caching expects.

// e2e/ sits at the repo root — resolve rather than hardcode the checkout path.
const REPO = path.resolve(__dirname, '..');

export default defineConfig({
  testDir: './specs',
  workers: 1,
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
