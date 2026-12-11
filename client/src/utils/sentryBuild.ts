// What a Vite command does about Sentry, decided from its environment alone; vite.config.ts acts on it.

export type SentryBuild =
  | { kind: 'off' }
  | { kind: 'report'; release?: string }
  | { kind: 'upload'; release?: string; authToken: string; project: string }

type Env = Readonly<Record<string, string | undefined>>

// vite.config.ts prints this for a reporting build with no release. Like every message here, it names
// variables, never their values.
export const NO_RELEASE_WARNING =
  'Sentry: RAILWAY_GIT_COMMIT_SHA is missing or not a 40-character commit SHA (Railway sets it only for deploys from GitHub), so this build reports with no release; uploaded source maps still match by debug ID.'

const COMMIT_SHA = /^[0-9a-f]{40}$/
// What a project's Client Keys page shows; the SDK reads anything else as no DSN and logs it on every page.
const DSN = /^https:\/\/[0-9A-Za-z]+@[0-9a-z.-]+\/[0-9]+$/
// An organization token, per Sentry's Token and Credential Formats page: it carries the organization and
// the URL the upload needs, which a personal token (sntryu_) doesn't.
const ORG_TOKEN = /^sntrys_[A-Za-z0-9+/=]+_[A-Za-z0-9+/]{43}$/

// Railway passes a blank or unresolved variable as an empty string, which counts as unset here.
function read(env: Env, name: string): string | undefined {
  const value = env[name]
  return value === undefined || value === '' ? undefined : value
}

// Errors name variables, never their values.
export function sentryBuild(env: Env, command: 'build' | 'serve', mode: string): SentryBuild {
  if (command !== 'build') return { kind: 'off' }
  const dsn = read(env, 'VITE_SENTRY_DSN')
  const authToken = read(env, 'SENTRY_AUTH_TOKEN')
  if (mode !== 'production') {
    // Vite would still inline the DSN, and the SDK would label this build's events production.
    if (dsn || authToken) throw new Error(`VITE_SENTRY_DSN or SENTRY_AUTH_TOKEN is set for a "${mode}" build; only production builds report to Sentry.`)
    return { kind: 'off' }
  }
  if (!dsn) {
    if (authToken) throw new Error('SENTRY_AUTH_TOKEN is set without VITE_SENTRY_DSN, so source maps would upload for a build that reports nothing. To turn reporting off, remove both in one change.')
    return { kind: 'off' }
  }
  if (!DSN.test(dsn)) throw new Error("VITE_SENTRY_DSN isn't a DSN (https://<key>@<host>/<project>); copy it from the project's Client Keys page.")
  // A release only labels events, so a deploy Railway gives no SHA (a manual redeploy) still ships.
  const sha = read(env, 'RAILWAY_GIT_COMMIT_SHA')
  const release = sha !== undefined && COMMIT_SHA.test(sha) ? sha : undefined
  if (!authToken) return { kind: 'report', release }
  if (!ORG_TOKEN.test(authToken)) {
    throw new Error("SENTRY_AUTH_TOKEN isn't an organization token (sntrys_...); create one under Settings > Developer Settings > Organization Tokens.")
  }
  const project = read(env, 'SENTRY_PROJECT')
  if (!project) throw new Error('SENTRY_AUTH_TOKEN is set without SENTRY_PROJECT.')
  return { kind: 'upload', release, authToken, project }
}
