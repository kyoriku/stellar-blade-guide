import { describe, expect, it } from 'vitest'
import { NO_RELEASE_WARNING, sentryBuild } from './sentryBuild'

const DSN = 'https://publickey0@o0.ingest.us.invalid/0'
const SHA = '0123456789abcdef0123456789abcdef01234567'

describe('sentryBuild', () => {
  it('is off for the dev server and Vitest, whatever is set', () => {
    const env = { VITE_SENTRY_DSN: DSN, RAILWAY_GIT_COMMIT_SHA: SHA }
    expect(sentryBuild(env, 'serve', 'development')).toEqual({ kind: 'off' })
    expect(sentryBuild(env, 'serve', 'test')).toEqual({ kind: 'off' })
  })

  it('is off for a build with nothing set, an empty value counting as unset', () => {
    expect(sentryBuild({}, 'build', 'production')).toEqual({ kind: 'off' })
    expect(sentryBuild({ VITE_SENTRY_DSN: '' }, 'build', 'production')).toEqual({ kind: 'off' })
  })

  it('ignores a commit SHA without a DSN, CI\'s GITHUB_SHA included', () => {
    expect(sentryBuild({ GITHUB_SHA: SHA }, 'build', 'production')).toEqual({ kind: 'off' })
    expect(sentryBuild({ RAILWAY_GIT_COMMIT_SHA: SHA }, 'build', 'production')).toEqual({ kind: 'off' })
  })

  it('reports under the commit SHA when the DSN is set', () => {
    expect(sentryBuild({ VITE_SENTRY_DSN: DSN, RAILWAY_GIT_COMMIT_SHA: SHA }, 'build', 'production'))
      .toEqual({ kind: 'report', release: SHA })
  })

  it.each([
    ['missing', {}],
    ['empty', { RAILWAY_GIT_COMMIT_SHA: '' }],
    ['short', { RAILWAY_GIT_COMMIT_SHA: SHA.slice(0, 12) }],
    ['uppercase', { RAILWAY_GIT_COMMIT_SHA: SHA.toUpperCase() }],
    ['too long', { RAILWAY_GIT_COMMIT_SHA: SHA + '8' }],
    ["only CI's GITHUB_SHA", { GITHUB_SHA: SHA }],
  ] as const)('reports with no release when the commit SHA is %s', (_name, sha) => {
    expect(sentryBuild({ VITE_SENTRY_DSN: DSN, ...sha }, 'build', 'production')).toEqual({ kind: 'report', release: undefined })
  })

  it('names the variable in its no-release warning, and no value', () => {
    expect(NO_RELEASE_WARNING).toContain('RAILWAY_GIT_COMMIT_SHA')
    expect(NO_RELEASE_WARNING).not.toMatch(/[0-9a-f]{12}|https:|sntry/)
  })

  it.each([
    ['quoted', `"${DSN}"`],
    ['followed by a line break', `${DSN}\n`],
    ['on plain http', DSN.replace('https', 'http')],
    ['without a project', DSN.slice(0, -2)],
    ['without a key', 'https://o0.ingest.us.invalid/0'],
  ])('refuses a DSN %s, never printing it', (_name, dsn) => {
    const build = () => sentryBuild({ VITE_SENTRY_DSN: dsn, RAILWAY_GIT_COMMIT_SHA: SHA }, 'build', 'production')
    expect(build).toThrow(/VITE_SENTRY_DSN/)
    expect(build).not.toThrow(/publickey0|ingest/)
  })

  it('refuses a DSN in a build that is not production', () => {
    expect(() => sentryBuild({ VITE_SENTRY_DSN: DSN, RAILWAY_GIT_COMMIT_SHA: SHA }, 'build', 'staging')).toThrow(/"staging"/)
    expect(sentryBuild({}, 'build', 'staging')).toEqual({ kind: 'off' })
  })
})
