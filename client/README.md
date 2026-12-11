# Stellar Blade Guide - client

The React single-page app for [Stellar Blade Guide](../README.md). See the root README for the project overview, backend, and dev-container setup.

## Stack

- **React 19** + **TypeScript**
- **Vite** (dev server + build)
- **Tailwind CSS v4** via `@tailwindcss/vite`
- **React Router v7** for routing
- **TanStack Query** for server state (content reads, search, progress and stats, comments, notifications, the admin page's accounts)
- `yet-another-react-lightbox` for the full-size image viewer, `lucide-react` for icons
- **Sentry** (`@sentry/react`) reports errors from production builds that have a DSN; `@sentry/vite-plugin` uploads their source maps from a build that holds the token
- **Vitest** for unit tests

## Running

From the repo root, `npm run dev` starts the backend and this client together. To run only the client, from this directory (or `npm run client` from the root):

```bash
npm run dev          # Vite on http://localhost:3000
```

The dev server proxies `/api` to the backend on `:8000` (see `vite.config.ts`), so the FastAPI server must be running for content to load. `VITE_API_BASE_URL` overrides the API base URL (defaults to `/api`). `VITE_SENTRY_DSN` turns on error reporting, in production builds only: nothing sets it in dev, tests or CI, and with it unset the Sentry SDK isn't in the bundle.

## Scripts

| Command | Description |
|---|---|
| `npm run dev` | Vite dev server on `:3000` (HMR) |
| `npm run build` | Type-check (`tsc -b`) then build to `dist/` |
| `npm run preview` | Preview the production build locally |
| `npm run lint` | ESLint (type-checked flat config) |
| `npm test` | Vitest unit tests, one run |
| `npm run test:watch` | Vitest in watch mode |

## Structure

```
src/
  main.tsx           entry: provider stack (ErrorBoundary > QueryClientProvider > Toast > Auth)
  sentry.ts          error reporting, which main.tsx imports first; only a production build with
                     a DSN includes it, and utils/sentryScrub.ts decides what each report holds
  App.tsx            all routes (BrowserRouter), inside RootLayout; an address whose path
                     isn't printable text gets the 404 page there instead
  index.css          Tailwind import, the navbar height and jump offset (scroll-anchor),
                     brand colours, scrollbars, 16px form text on touch screens, print styles
  pages/             route components: the home page, five thin index pages over the shared
                     CategoryIndexPage, the walkthrough category lists, three scroll-spy
                     detail pages (walkthrough, level, collectible type), a Blood Rain news
                     page, plus auth/account (including Progress), the admin page, legal,
                     and error pages
  components/        reusable UI: the shared index page and cards, image gallery and
                     lightbox, table of contents, SEO and structured data, search,
                     comments, notifications, the Manage progress card, navbar, skeletons,
                     modals, and admin/ (the admin page's rows, row menu and address)
  hooks/             one data-domain hook per resource (collectibles, walkthroughs, progress,
                     user stats, comments, notifications, search, the admin page's
                     accounts) plus useAuth (with authFetch) and useAuthContext,
                     useBulkProgress, useHandClearTip, usePageLightbox (the image lightbox
                     on level, type and walkthrough pages), usePrefetch, useFloatingControl,
                     useMenuButton (the menu button pattern, for any menu), useHashJump
                     (the jump to an address's hash on the three detail pages, once per
                     navigation, with the focus it hands to the heading it lands on),
                     useOpeningHash (the hash a detail page opened with, which places the
                     gallery it loads first), useScrollMemory (each history entry's scroll
                     place, kept in the tab's session storage and restored where the browser
                     can't, with usePageReady and useLateContent for pages that load), and
                     the useActiveSection scroll-spy
  context/           AuthContext (session + token lifecycle), ToastContext
  layouts/           RootLayout (scroll reset + navbar + the page App hands it + footer),
                     mounted through every navigation; a page that crashes shows the
                     error page between the navbar and footer until the next navigation
  services/          api.ts: typed fetch wrappers for content and search + most TypeScript
                     interfaces (comment, notification, and auth types live in their hooks)
  constants/         navigation structure, section names, type intros, cycle labels, error
                     sentences, Manage progress, admin page and hidden-card reveal copy, the
                     desktop layout's media query, and seo.json (the site's static head text
                     and images, also read by the server) with typed views over it (category
                     images, level, type, and walkthrough SEO)
  utils/             image URL/srcset helpers (image.ts), image cache, slug
                     generation and dedup, TOC builders, description parser,
                     text layout, username and password validation, role ranks
                     (whose comments a viewer may delete), breadcrumbs, auth
                     helpers (refresh lock, return path, OAuth errors), site
                     storage reads and writes that never throw, the typed
                     confirmation's match, each history entry's remembered
                     filters, the ids the detail pages render and what a
                     link to one lands on, a page path's lowercase spelling,
                     whether an address's path is printable text, whether a
                     search pick is the address already open, and the pure
                     logic behind a signed-out reader's checkmarks, the
                     Progress page, its Manage progress card, the tip that
                     points to it, and the admin page
public/              robots.txt, ads.txt, static sitemap.xml, favicons;
                     assets/images/ is gitignored local source imagery (production serves
                     from Cloudflare R2 at img.stellarbladeguide.com)
```

Route shape: `/walkthroughs/:type` (a category's list), `/walkthroughs/:type/:slug`, `/levels/:levelName`, and `/collectibles|upgrades|cosmetics/:typeName`. The three collectible categories share one detail page (`CollectibleTypeDetailPage`), and `useActiveSection` drives the scroll-spy table of contents on all three detail pages.

Every page path is lowercase, while the query and hash keep their spelling: `main.tsx` gives an address typed or shared with capitals its lowercase path before the router reads it (`utils/lowercasePath.ts`), `RootLayout` does the same for a link inside the app, and in production the server's 301 comes first.

An address whose path isn't printable text, such as one holding an encoded line break, is the 404 page (the query and hash aren't checked): `App.tsx` shows it inside the layout in place of the router's routes (`utils/textPath.ts`, the twin of the server's `is_text_segment`, decoding the path as the server does), since the router matches no route at all for an LF, CR, LS or PS outside a parameter. In production the server's path guard sends the same page first, with a 404 status.

## Data fetching

`services/api.ts` wraps `fetch` with typed helpers for the content reads and search, and holds most of the API's TypeScript interfaces (the comment, notification, and auth types live in their hooks), maintained by hand to mirror the server's Pydantic schemas. Most signed-in requests go through `authFetch` (`hooks/useAuth.ts`), which attaches the access token (refreshing first when none is held) and, on a 401, refreshes it and retries once. A failed response is read once, by `apiError` (`services/api.ts`), which tells the API's own error answers from Cloudflare's: only the API's own drives a status branch, a Cloudflare challenge gets one sentence telling the reader to reload, and a body that isn't JSON never shows the parser's text. One hook module per domain wraps TanStack Query. Content queries default to a 30-minute `staleTime` (1-hour `gcTime`); user data (progress, comments, notifications) uses shorter windows, and the admin page's account list is asked for again every time, kept only while the page stays open.

## Images

Content images are served from Cloudflare R2 (`img.stellarbladeguide.com`) as pre-generated WebP files, five sizes each: a responsive `srcSet` ladder (`GALLERY_WIDTHS = [640, 960, 1200, 1600]` in `utils/image.ts`) with `sizes` strings derived from the real rendered layout widths at each breakpoint, plus the full-size WebP the lightbox opens. The home hero's ladder adds 1,920 and 2,560 px. Variants use a filename suffix (`{name}-w960.webp`). `predictRenderedWidth()` predicts which ladder variant the browser will request, and `utils/imageCache.ts` keeps a set of already-loaded URLs so `ImageGallery` can skip skeleton states for images the prefetcher already warmed. A level, type, or walkthrough page loads one gallery eagerly, its first image at `fetchpriority="high"`: the first from the section, level, or card named by the hash the page opened with (`utils/pageAnchors.ts`), the first from the top when the hash names nothing there, or the last on the page for a comment's hash or `#comments`, since the thread follows it. A link within the open page doesn't move it, and every other gallery loads lazily. Avatars are not on R2: an avatar set in Settings is re-hosted on Cloudinary, and an account created through Google or Discord starts with the provider's picture, if it has one. The server-side pipeline that produces and uploads the variants is documented in `../server/scripts/images/PIPELINE.md`.

## Prefetching

`usePrefetch` fires on hover from cards, nav menus, search results, type badges, Progress page rows, and next/previous links; on touch in the mobile nav; and on hover, touch, and focus from links inside collectible and walkthrough text and from the notification bell's links (`PrefetchableLink`). It warms the TanStack Query cache using the same query keys as the real hooks. For a level, type, or walkthrough page it then warms the images of the first three collectibles (or of the walkthrough's first three sections with images) through a detached `<img>` carrying the gallery's own `srcset` and `sizes`, so the browser picks a candidate the same way it will for the gallery; each finished download is recorded in `utils/imageCache.ts`. A link with an anchor, such as a search result, warms what it lands on instead, found through the id builders the pages render with (`utils/pageAnchors.ts`, over the slug and dedup logic in `utils/slugify.ts`): three cards from the section, level, or card it names on a level or type page, and three sections with images from the section it names on a walkthrough. An anchor that names nothing warms the page's top, since a link from another page then opens it there. A notification's link to a comment also warms the comment's thread (`commentsQuery` in `hooks/useComments.ts`), so the page opens on the comment at once; the thread follows the page's last card, so the link warms the last three cards, or a walkthrough's last three sections with images and the list behind its previous and next links.

A search result also warms once the keyboard has rested on it for 150 ms, by the bar's arrow keys or by Tab, as a hovered one does, so held keys warm only the result they stop on.

Hovering a "View all" link on the home page, or hovering or touching one in the mobile nav, warms the card images of the index page it opens, which are all that page loads.

## SEO and structured data

There is no react-helmet; the app relies on React 19's native metadata hoisting. `components/SEO.tsx` returns `<title>`, meta / Open Graph / Twitter tags, and a canonical link that React lifts into `<head>`; `components/StructuredData.tsx` injects JSON-LD (WebSite on the homepage, BreadcrumbList, WebPage / Article / CollectionPage, and ItemList on index, walkthrough category, level, and type pages). In production, FastAPI serves the app and splices per-route head tags into the built React shell at its `<!--seo-->` marker (`../server/app/seo_head.py`), from the same `constants/seo.json` the pages import and, for walkthroughs, from the database row through the API's own cache key, so link previews and non-JS crawlers get each page's own title, description, and preview card without SSR. `main.tsx` removes those `data-seo="server"` tags before mount, so React owns the head in the browser. JSON-LD is rendered in the browser only, so only crawlers that execute JavaScript see it. `public/robots.txt` and the static `public/sitemap.xml` complete the picture.

## Progress and auth state

Guests' completed collectible IDs live in `localStorage` (`sb_progress`). When the browser won't store a change, the tab keeps it in memory until the tab is closed or reloaded or the reader leaves the site, and pages show it over what's stored (`utils/guestProgress.ts`); the tab's first such change says so in a toast. On sign-in the client sends the IDs the guest sees, changes the browser wouldn't store included, to be merged into the account (`POST /api/progress/sync`, additive only) and, once the server accepts them, drops the IDs it sent from the key and the tab's memory; from then on progress is API-backed. Checkmarks send intents (`PUT` to set, `DELETE` to clear), never a toggle: each one updates the cache optimistically and rolls back on failure, and a no-op answer triggers a re-sync. The access token is held in memory only, never persisted; the app refreshes it through the HttpOnly refresh cookie on load when a session hint is set, every 14 minutes, when a returning tab's token is missing or more than 10 minutes old, and from `authFetch` when a request finds no token or gets a 401. The OAuth callback page uses the token in the URL only as a success signal, never stores it, and authenticates off the cookie instead.

## Admin page

`/admin` is for admin accounts only. `ProtectedRoute`'s `adminOnly` shows the spinner while the session restores, sends a signed-out visitor to sign in (and back afterwards), and gives anyone else signed in the same 404 page an unknown path gets; the server checks the role on every request regardless. Only admins see the Admin link, in the account menu and in the drawer, where their four buttons sit in a 2×2 grid.

The page lists every account, newest first, 50 to a page, with a search that matches any part of a username or a whole email address. Previous and Next under the list move a page at a time, and the page is in the address (`?page=2`), so a reload, Back and Forward come back to it; one past the last becomes the last. The search is never in the address, which would put a typed email address in URLs and request logs: each history entry keeps it in its own state once it settles, so a reload, Back and Forward bring it back too, and a new search starts on its first page. Addresses arrive masked (`k***@g***.com`); Reveal asks the server for one address at a time (each reveal is logged there), and it stays on screen until Hide, leaving the page or signing out, since it lives only in the page's state. Each row's "…" menu (`components/admin/RowActionsMenu.tsx`) changes the role between user and moderator or reactivates an account at once, while Deactivate asks first and Delete asks for the username to be typed. Admin accounts, the caller's own included, get no actions.

- **Data:** `hooks/useAdminUsers.ts` holds the API's types. The list is debounced 300 ms and sent as a POST when there is a search, so a typed address never goes in a URL. It is asked for again every time (`staleTime` 0, `cache: 'no-store'`), and the pages seen are kept only while the page stays open, so Back and Forward between them show the one seen at once: they go as the page closes, and at every sign-out with the other per-user queries. Every call has a deadline, and a 403 refreshes the session once, so a role lost since sign-in ends at the 404.
- **Layout:** the list is divs with table roles, so it reads as a table at every width. From `lg` a subgrid lines the columns up under a header row; below it each row stacks and the header row stays for screen readers only. Reveal is an eye icon before the address at every width, and a spinner takes its place while the address loads. A long address breaks after the `@` or before a dot (`emailBreakParts` in `utils/adminUsers.ts`), and inside a word only when one piece is longer than a line.
- **Menus:** `hooks/useMenuButton.ts` is the WAI-ARIA menu button pattern (the arrows, Home and End, Escape, Tab, a press outside), shared by these row menus and the navbar's account menu.
- **Dialogs:** `ConfirmModal` has two optional props for this page: `confirmText`, a typed confirmation (an exact match after NFC normalization and trimming, `utils/confirmText.ts`), and `icon`. The comment delete dialog uses neither.
- **Settings:** an admin account sees "Admin accounts can't be deleted." in place of the delete form, since the server refuses it.

## Tailwind v4 caveat

Tailwind v4 generates CSS from the current file inventory, so an in-place build over a dirty tree (deleted-but-unstaged files, case-only renames) can silently drop classes; the navbar is the usual casualty. Builds from a clean checkout are always correct, and so are Docker builds, which is how deploys are built. If a local build looks unstyled, rebuild from a clean tree before debugging anything else.

## Verification

`npm test` runs over 250 Vitest unit tests, colocated with the modules they cover (`src/**/*.test.ts`); they test pure logic only, with no jsdom or component tests. CI runs `npm run lint` (a type-checked ESLint config), `npm test`, and `npm run build` (`tsc -b` in strict mode, then the production build) on every pull request and every push to main. Behaviour that depends on timing, the network, or the real servers is left to the Playwright suite in `../e2e/` (over 200 tests, `npm run e2e` from the repo root), which drives the real FastAPI and Vite dev servers in the dev container before merging and is not part of CI.
