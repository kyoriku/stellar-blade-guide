// Hard safety rail: every target this suite touches must be the local
// devcontainer stack. The database and Redis targets are HARDCODED on purpose —
// never read from env or any .env file (server/.env contains live PROD_*
// connection strings). Only the two dev servers' origins may move, and only to
// another localhost port (a private copy's servers): E2E_APP_ORIGIN and E2E_API_ORIGIN.

// Vite: the app, from live source.
export const APP_ORIGIN = process.env.E2E_APP_ORIGIN || 'http://localhost:3000';
// uvicorn: the API, and the built client in client/dist.
export const API_ORIGIN = process.env.E2E_API_ORIGIN || 'http://localhost:8000';
export const PG_URL = 'postgresql://postgres:postgres@postgres:5432/stellarblade';
export const REDIS_HOST = 'redis';
export const REDIS_PORT = 6379;

export function assertLocalTargets(): void {
  for (const [name, origin] of [['E2E_APP_ORIGIN', APP_ORIGIN], ['E2E_API_ORIGIN', API_ORIGIN]]) {
    if (!/^http:\/\/localhost:\d+$/.test(origin)) {
      throw new Error(`Refusing to run: ${name} is not http://localhost:<port>: ${origin}`);
    }
  }
  const pg = new URL(PG_URL);
  if (pg.hostname !== 'postgres' || pg.port !== '5432') {
    throw new Error(`Refusing to run: Postgres target is not the compose-internal service: ${pg.hostname}:${pg.port}`);
  }
  if (REDIS_HOST !== 'redis' || REDIS_PORT !== 6379) {
    throw new Error(`Refusing to run: Redis target is not the compose-internal service: ${REDIS_HOST}:${REDIS_PORT}`);
  }
  for (const key of ['DATABASE_URL', 'REDIS_URL']) {
    const val = process.env[key];
    if (val && /railway|rlwy|proxy|amazonaws|prod/i.test(val)) {
      throw new Error(`Refusing to run: ${key} in the environment looks remote. This suite is local-only.`);
    }
  }
}
