import type { Breadcrumb, ErrorEvent, Exception, StackFrame } from '@sentry/react'

// What may leave the browser in an error report. Every pattern is a literal: a RegExp built at
// module level would survive tree-shaking and keep this module in a build with no DSN.

// An absolute address's query or fragment. The run stops at the next scheme, so a run of
// schemes is read once rather than once per scheme.
const URL_TAIL = /(https?:\/\/(?:(?!https?:\/\/)[^\s"'<>?#])*)[?#][^\s"'<>]*/gi
// A parameter that holds a secret or a search. The delimiter must come straight before the
// name, so status_code= and faq= stay as they are.
const SECRET_PARAM = /([?&#;\s"'(]|^)([\w.-]*token|code|state|q|oauth_error|provider|password|secret)=[^&#\s"'<>]*/gi
// A bare JWT, such as the access token after "Bearer", whole or cut short after its payload
// starts; it starts only where a word starts.
const JWT = /(?<![\w-])eyJ[\w-]+\.[\w-]+(?:\.[\w-]*)?/g
// The server's EMAIL_SHAPE (app/core/logging.py): a local part that starts after a delimiter,
// an at sign (plain, %40 or a look-alike) and an optional domain.
const EMAIL = /(?<![^\s@/=?:;,<>()[\]"\\＠﹫])(?:[^\s@/=?:;,<>()[\]"\\＠﹫%]|%(?!40))+(?:@|%40|＠|﹫)(?:[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*)?/gu
const API_URL = /^(https?:\/\/[^/?#]+)?(\/api\/[^?#]*)/i
// An admin call's id is another person's account number.
const ROW_ID = /\/\d+(?=\/|$)/g
const REGEX_SPECIAL = /[.*+?^${}()|[\]\\/]/g

/** Frames from the site's own bundle, on whichever host served the page. */
export function allowUrlsFor(origin: string): RegExp[] {
  return [new RegExp('^' + origin.replace(REGEX_SPECIAL, '\\$&') + '/assets/')]
}

/** Frames from browser extensions. */
export const DENY_URLS = [/^(?:chrome|moz|ms-browser|safari|safari-web)-extension:\/\//]

/**
 * Whether an error came from the site's own code. allowUrls passes an event none of whose frames
 * names a file (code run from the console, a script an extension injects), so this drops an
 * event with frames but none in the bundle, and keeps one with no frames at all (a rejection
 * with a string reason).
 */
export function isSiteError(event: ErrorEvent, origin: string): boolean {
  const frames = event.exception?.values?.flatMap((value) => value.stacktrace?.frames ?? []) ?? []
  return frames.length === 0 || frames.some((frame) => frame.filename?.startsWith(`${origin}/assets/`) === true)
}

/** The address without its query or fragment. */
export function stripUrl(url: string): string {
  const end = url.search(/[?#]/)
  return end === -1 ? url : url.slice(0, end)
}

/** Text with every address tail, secret parameter, JWT and email address masked. */
export function scrubText(text: string): string {
  return text
    .replace(URL_TAIL, '$1')
    .replace(SECRET_PARAM, '$1$2=[Filtered]')
    .replace(JWT, '[jwt]')
    .replace(EMAIL, '[email]')
}

/** The path of a call to this site's API, its query dropped and its ids generic; null for anything else. */
export function apiPath(url: string, origin: string): string | null {
  const match = API_URL.exec(url)
  if (!match) return null
  const [, host, path] = match
  if (host !== undefined && host.toLowerCase() !== origin.toLowerCase()) return null
  return path.replace(ROW_ID, '/:id')
}

/** Only a call to this site's API survives, as its method, path and status. */
export function scrubBreadcrumb(crumb: Breadcrumb, origin: string): Breadcrumb | null {
  if (crumb.category !== 'fetch' && crumb.category !== 'xhr') return null
  const data: Record<string, unknown> = crumb.data ?? {}
  const path = typeof data.url === 'string' ? apiPath(data.url, origin) : null
  if (path === null) return null
  return {
    category: crumb.category,
    type: crumb.type,
    level: crumb.level,
    timestamp: crumb.timestamp,
    data: {
      method: typeof data.method === 'string' ? data.method : undefined,
      url: path,
      status_code: typeof data.status_code === 'number' ? data.status_code : undefined,
    },
  }
}

function scrubFrame(frame: StackFrame): StackFrame {
  return {
    filename: frame.filename === undefined ? undefined : scrubText(stripUrl(frame.filename)),
    abs_path: frame.abs_path === undefined ? undefined : scrubText(stripUrl(frame.abs_path)),
    function: frame.function,
    lineno: frame.lineno,
    colno: frame.colno,
    in_app: frame.in_app,
    debug_id: frame.debug_id,
  }
}

function scrubException(exception: Exception): Exception {
  return {
    type: exception.type,
    value: exception.value === undefined ? undefined : scrubText(exception.value),
    mechanism: exception.mechanism && { ...exception.mechanism, data: undefined },
    stacktrace: exception.stacktrace && { frames: exception.stacktrace.frames?.map(scrubFrame) },
  }
}

/**
 * A new event holding only the fields below, so anything not listed (user, extra, tags, the
 * Referer, a field a later SDK adds) never leaves the browser.
 */
export function scrubEvent(event: ErrorEvent, origin: string): ErrorEvent {
  const userAgent = event.request?.headers?.['User-Agent']
  return {
    type: undefined,
    event_id: event.event_id,
    timestamp: event.timestamp,
    level: event.level,
    platform: event.platform,
    release: event.release,
    environment: event.environment,
    sdk: event.sdk,
    fingerprint: event.fingerprint,
    debug_meta: event.debug_meta,
    sdkProcessingMetadata: event.sdkProcessingMetadata,
    contexts: event.contexts?.trace ? { trace: event.contexts.trace } : undefined,
    request: event.request && {
      url: event.request.url === undefined ? undefined : scrubText(stripUrl(event.request.url)),
      headers: userAgent === undefined ? undefined : { 'User-Agent': userAgent },
    },
    message: event.message === undefined ? undefined : scrubText(event.message),
    logentry: event.logentry && {
      message: event.logentry.message === undefined ? undefined : scrubText(event.logentry.message),
    },
    exception: event.exception && { values: event.exception.values?.map(scrubException) },
    breadcrumbs: event.breadcrumbs?.flatMap((crumb) => scrubBreadcrumb(crumb, origin) ?? []),
  }
}
