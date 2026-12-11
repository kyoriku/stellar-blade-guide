// What a Vite command does about Sentry, decided from its environment alone; vite.config.ts acts on it.

export type SentryBuild =
  | { kind: 'off' }
  | { kind: 'report'; release?: string }

type Env = Readonly<Record<string, string | undefined>>

// vite.config.ts prints this for a reporting build with no release. Like every message here, it names
// variables, never their values.
export const NO_RELEASE_WARNING =
  'Sentry: RAILWAY_GIT_COMMIT_SHA is missing or not a 40-character commit SHA (Railway sets it only for deploys from GitHub), so this build reports with no release.'

const COMMIT_SHA = /^[0-9a-f]{40}$/
// What a project's Client Keys page shows; the SDK reads anything else as no DSN and logs it on every page.
const DSN = /^https:\/\/[0-9A-Za-z]+@[0-9a-z.-]+\/[0-9]+$/

// Railway passes a blank or unresolved variable as an empty string, which counts as unset here.
function read(env: Env, name: string): string | undefined {
  const value = env[name]
  return value === undefined || value === '' ? undefined : value
}

// Errors name variables, never their values.
export function sentryBuild(env: Env, command: 'build' | 'serve', mode: string): SentryBuild {
  if (command !== 'build') return { kind: 'off' }
  const dsn = read(env, 'VITE_SENTRY_DSN')
  if (mode !== 'production') {
    // Vite would still inline the DSN, and the SDK would label this build's events production.
    if (dsn) throw new Error(`VITE_SENTRY_DSN is set for a "${mode}" build; only production builds report to Sentry.`)
    return { kind: 'off' }
  }
  if (!dsn) return { kind: 'off' }
  if (!DSN.test(dsn)) throw new Error("VITE_SENTRY_DSN isn't a DSN (https://<key>@<host>/<project>); copy it from the project's Client Keys page.")
  // A release only labels events, so a deploy Railway gives no SHA (a manual redeploy) still ships.
  const sha = read(env, 'RAILWAY_GIT_COMMIT_SHA')
  const release = sha !== undefined && COMMIT_SHA.test(sha) ? sha : undefined
  return { kind: 'report', release }
}
