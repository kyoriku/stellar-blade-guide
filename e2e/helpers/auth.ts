import type { Page } from '@playwright/test';

// Each test gets a unique client IP, which keeps the Redis-backed limits ON while
// giving every test a private bucket (register is 5/min, delete-me 5/min — a
// shared IP would 429). The server keys on CF-Connecting-IP, else the
// connection's client address (get_client_ip). The tests send X-Forwarded-For,
// which the app never reads: uvicorn turns it into the client address.
//
// CF-Connecting-IP can't be used here: extra headers go with every request a page
// makes, and Cloudflare answers a client-sent one with a 403 (Error 1000), which
// would break the page's images on img.stellarbladeguide.com.
//
// This rests on three dev-server facts. If every test suddenly 429s on register,
// check them first:
//   - uvicorn's proxy headers are on and trust 127.0.0.1 (its default; the dev
//     container leaves FORWARDED_ALLOW_IPS unset);
//   - uvicorn is reached from 127.0.0.1 (both start commands bind IPv4);
//   - Vite's /api proxy doesn't set xfwd, which would append its own entry.
export const TEST_IP_HEADER = 'x-forwarded-for';
// The worker process's own number, never reused in a run: workers side by side, and a worker
// and the one that replaced it after a failure, get their own addresses and account names.
const workerIndex = Number(process.env.TEST_WORKER_INDEX ?? 0);
let ipSeq = 0;
// Decorrelate back-to-back suite runs: the rate-limit windows are Redis-backed
// and survive the process, so a fixed sequence reuses the same IPs when the
// suite runs twice within a minute (register is 5/min -> setup 429s). Shift
// the third octet by wall-clock second so each run gets a fresh block.
const runOffset = Math.floor(Date.now() / 1000) % 250;
export function nextTestIp(): string {
  ipSeq += 1;
  return `10.${77 + (workerIndex % 150)}.${(runOffset + Math.floor(ipSeq / 200)) % 250}.${(ipSeq % 200) + 1}`;
}

export interface TestUser {
  email: string;
  username: string;
  password: string;
}

// What every username makeUser gives starts with: the run's token, then the worker's number.
export function accountPrefix(token: string): string {
  return `e2e_${token}_w${workerIndex}_`;
}

export function makeUser(token: string, name: string): TestUser {
  return {
    // Not a special-use TLD: the server's email_validator rejects .test/.invalid
    // even with check_deliverability=False. No mail is ever sent on register.
    email: `e2e-${token}-w${workerIndex}-${name}@sbg-e2e-suite.dev`,
    username: `${accountPrefix(token)}${name}`,
    password: 'e2e-Password-123',
  };
}

/** Register via the API. Note: also sets the refresh cookie on the page's context. */
export async function apiRegister(page: Page, user: TestUser, ip: string): Promise<void> {
  const res = await page.request.post('/api/auth/register', {
    data: user,
    headers: { [TEST_IP_HEADER]: ip },
  });
  if (res.status() !== 201) {
    throw new Error(`register failed: ${res.status()} ${await res.text()}`);
  }
}

/** Delete the user via the API (login → Bearer → DELETE /users/me). Progress rows cascade. */
export async function apiDeleteUser(page: Page, user: TestUser, ip: string): Promise<boolean> {
  const login = await page.request.post('/api/auth/login', {
    data: { email: user.email, password: user.password },
    headers: { [TEST_IP_HEADER]: ip },
  });
  if (login.status() !== 200) return false;
  const { access_token } = (await login.json()) as { access_token: string };
  const del = await page.request.delete('/api/users/me', {
    headers: { Authorization: `Bearer ${access_token}`, [TEST_IP_HEADER]: ip },
  });
  return del.status() === 204;
}
