// Where a sign-in lands afterwards. Every writer stores the current pathname
// (the navbar's Sign in, the route guard), or the pathname and #comments (a
// comment form's Sign in), and the navbar renders on the auth pages too, so the
// stored path can be one of them: signed in and looking at "Create account", or
// /reset-password with its token gone from the URL. Those go home instead,
// whatever follows the path. The match mirrors the router's own
// (case-insensitive, trailing slashes ignored), on the path as the landing
// renders it, because that is what decides whether a spelling renders an auth
// page at all.
//
// Nothing here checks for another site: only the app writes these values, and
// the sign-in pages land with the router's replace, which can't leave this
// origin. Keep them on replace, never push, a link, or window.location.
const AUTH_PAGE = /^\/(login|register|forgot-password|reset-password|oauth\/callback)\/*$/i

// The path part as the landing renders it: navigate collapses runs of slashes,
// and the router matches each segment decoded (the whole path as written when
// one doesn't decode).
function landingPath(from: string): string {
  const path = from.split(/[?#]/, 1)[0].replace(/[\\/]{2,}/g, '/')
  try {
    return path
      .split('/')
      .map(segment => decodeURIComponent(segment).replace(/\//g, '%2F'))
      .join('/')
  } catch {
    return path
  }
}

export function returnPath(from: string | null | undefined): string {
  if (!from || AUTH_PAGE.test(landingPath(from))) return '/'
  return from
}
