import type { RootOptions } from 'react-dom/client'
import {
  BrowserClient,
  dedupeIntegration,
  defaultStackParser,
  eventFiltersIntegration,
  globalHandlersIntegration,
  httpContextIntegration,
  linkedErrorsIntegration,
  makeFetchTransport,
  reactErrorHandler,
  setCurrentClient,
} from '@sentry/react'
import { allowUrlsFor, DENY_URLS, isSiteError, scrubBreadcrumb, scrubEvent } from './utils/sentryScrub'

const dsn = import.meta.env.VITE_SENTRY_DSN

// Vite inlines both, so without a DSN this is false and the build drops start() and the SDK with it.
export const SENTRY_ON = import.meta.env.PROD && !!dsn

// What React's production build prints for a caught error; once these hooks are set, React prints nothing itself.
const logError = (error: unknown) => console.error(error)

function start(dsn: string): RootOptions | undefined {
  try {
    const origin = window.location.origin
    const client = new BrowserClient({
      dsn,
      environment: 'production',
      transport: makeFetchTransport,
      stackParser: defaultStackParser,
      // Built by hand rather than with Sentry.init, so these five are all there is: nothing wraps fetch,
      // history, timers, listeners or the console, and nothing sends a session or a trace.
      integrations: [
        eventFiltersIntegration(),
        globalHandlersIntegration(),
        linkedErrorsIntegration(),
        dedupeIntegration(),
        httpContextIntegration(),
      ],
      dataCollection: {
        userInfo: false,
        cookies: false,
        httpHeaders: { request: { allow: ['user-agent'] }, response: false },
        httpBodies: [],
        urlQueryParams: false,
        stackFrameVariables: false,
        frameContextLines: 0,
      },
      // Counts of dropped events would be a second kind of request.
      sendClientReports: false,
      maxValueLength: 500,
      allowUrls: allowUrlsFor(origin),
      denyUrls: DENY_URLS,
      beforeSend: (event) => (isSiteError(event, origin) ? scrubEvent(event, origin) : null),
      // Nothing above records breadcrumbs; this keeps any a later integration records from leaving unscrubbed.
      beforeBreadcrumb: (crumb) => scrubBreadcrumb(crumb, origin),
    })
    setCurrentClient(client)
    client.init()

    const unhandled = reactErrorHandler()
    return {
      onCaughtError: reactErrorHandler(logError),
      onRecoverableError: reactErrorHandler(logError),
      // React's default sends these to window.onerror, which the global handler would report a second time.
      onUncaughtError: (error, errorInfo) => {
        unhandled(error, errorInfo)
        logError(error)
      },
    }
  } catch (error) {
    // Reporting must never keep the site from mounting: if the SDK can't start, the app runs as a build with no DSN does.
    logError(error)
    return undefined
  }
}

export const rootOptions: RootOptions | undefined = SENTRY_ON && dsn ? start(dsn) : undefined
