# Image Pipeline (Cloudflare R2)

How site images get from a game capture to the browser, and how to work with the
pipeline without breaking anything. Written to be self-sufficient: assume no other
context.

## Why R2 and how caching works

Images are served as pre-generated static WebP files from Cloudflare R2 behind
`https://img.stellarbladeguide.com/`. There are no dynamic transforms: every size
the client can request exists as its own file, uploaded once with
`Cache-Control: public, max-age=31536000, immutable`.

`immutable` means browsers and the Cloudflare edge may cache a URL for up to a
year without ever revalidating. That is what makes the site cheap and fast, and it
has one hard consequence: **a URL's bytes can never change**. If an image needs to
be replaced, it gets a new filename (see "Replacing an image" below). Overwriting
an existing key would leave stale bytes cached at edges and in browsers for up to
a year with no way to purge browser caches.

## URL scheme

R2 object keys are deterministic from local file paths:

- Collectibles: `stellar-blade/collectibles/<level>/<location>/<file>`
- Walkthroughs: `stellar-blade/walkthroughs/<type>/<mission>/<file>`
- One-off site assets (heroes, og banner): `stellar-blade/site/<name>`

Path segments are the local path lowercased, with underscores and spaces turned
into hyphens. The file name also turns `&` into `and`, but folder names keep it,
so keep `&` out of folder names (see `derive_key` in `generate_variants.py`,
mirrored in `update_r2_urls.py`). Apostrophes are kept too, so keep them out of
folder names as well.

A collectible's images live in its own entry's folder: the entry's `level` and
`location`, with apostrophes dropped and spaces as underscores. Lyle's General
Store's images are in `Xion/Lyles_General_Store/`, keyed
`xion/lyles-general-store/`. An image shared by entries in two locations is
kept once, under the location most of those entries belong to.

Per source image, the staged/uploaded files are:

- `{key}.webp` : full size (the URL stored in seed data and the DB; also the
  lightbox image)
- `{key}-w640.webp`, `{key}-w960.webp`, `{key}-w1200.webp`, `{key}-w1600.webp` :
  srcSet width variants. Images narrower than a variant width get a full-size
  copy under that name so no srcSet candidate 404s.
- The home hero additionally has `-w1920` and `-w2560`.
- `stellar-blade/site/og-banner.webp` is a finished 1200x630 social card
  used only as the default og:image.

No version numbers appear anywhere in paths. Client code builds variant URLs by
inserting `-w{N}` before `.webp` (`client/src/utils/image.ts`).

## Scripts, in pipeline order

All run from `server/` with `uv run python scripts/images/<script>.py`.

The masters tree (`client/public/assets/images/<Level>/<Location>/`) is the
publication manifest: captures are curated BEFORE they enter it, and every
image present there is published by the pipeline. A stray file dropped into
the masters tree fails the manifest check (step 1 below), which stops the
workflow until something references it or the prune gate deletes it. Step 1
still stages it, so running `upload_r2.py` by hand after that failure would
publish it. There is no intermediate compression step; variants are encoded
directly from the masters at native resolution (3840x2160 for every
capture). As of the 2026-07-15 timestamp rename, the library is uniformly
PS5-timestamp-named (`Stellar Blade_<YYYYMMDDHHMMSS>.jpg`); the two DLC
promo images are the documented exclusions (promo art at 1000x563, not
captures).

1. `generate_variants.py` : reads every image in the masters tree plus
   `Site/`, writes all WebP files into `r2-staging/` at the repo root, laid
   out exactly as the final R2 keys (full size at native resolution plus the
   width variants). WebP quality 80, method 6, parallel encode. Idempotent:
   skips outputs that already exist. Asserts the staged file count matches
   the expected count and runs the manifest check, which must come back
   clean (any flag is fatal, exit 1): every master is referenced by seed
   data or client constants, every reference resolves to a master, and no
   two masters derive the same R2 key. Authored `/assets/images/...` paths
   count as valid references while a batch is mid-workflow (pre-swap).
   `r2-staging/` is disposable: it is fully regenerable by this script, so
   it can be deleted at any time to reclaim disk.
2. `upload_r2.py` : uploads `r2-staging/` to the `stellar-blade-guide-images`
   bucket with correct Content-Type and Cache-Control headers, skipping keys
   already in the bucket. Dry run first, then a typed `yes`; with nothing new to
   upload it doesn't ask, and declining exits 3, which stops `dev_workflow`.
   A separate `--overwrite` flag exists for sanctioned replace-in-place
   refreshes only (see "Replacing an image" for why this is never the
   default): it bypasses the skip, states the replacement count in the dry
   run, and requires typing `overwrite` instead of `yes`. After uploading, it
   purges exactly the replaced URLs at the edge, so it needs `CLOUDFLARE_*` in
   server/.env; if that purge fails, or the run stops before reporting it, run
   it again with `--overwrite`.
3. `update_r2_urls.py` : rewrites staged local `/assets/images/...` paths in
   seed JSON to R2 URLs by direct derivation, guarded on the staged file
   existing in `r2-staging/`. Dry run first, then a typed `yes`, as for the
   upload: with nothing to swap it doesn't ask, and declining exits 3. R2 URLs
   are a pure function of the local path, so no mapping is involved.
4. The seeders, `scripts/db/seed_collectibles.py` and
   `scripts/db/seed_walkthroughs.py`, store whatever URLs the seed JSON holds
   and invalidate the Redis response cache.

## Adding new content

1. Curate the keepers into the right masters folder under
   `client/public/assets/images/<Level>/<Location>/` (or `Walkthroughs/...`).
   For a collectible, that's its entry's own level and location (see "URL
   scheme"). Remember: presence in the masters tree IS the publication decision.
2. Write the seed JSON entries referencing the local staged paths:
   `"url": "/assets/images/<Level>/<Location>/<file>.jpg"`. Copy-paste
   authoring is fine: an absolute host path (macOS `/Users/...` or the
   devcontainer's `/workspaces/...`) containing
   `client/public/assets/images/` is accepted by every reader (seeders,
   manifest check, URL swap, missing-images report) and normalized to the
   canonical form; the authored file itself is canonicalized when
   `update_r2_urls.py` rewrites it to the R2 URL. Contract lives in
   `scripts/images/paths.py`.
3. `uv run python scripts/images/generate_variants.py` (only new files encode;
   existing staging is skipped)
4. `uv run python scripts/images/upload_r2.py` (dry run shows only the new
   objects; type `yes` to upload)
5. `uv run python scripts/images/update_r2_urls.py collectibles` (or
   `walkthroughs`; type `yes` to apply): the staged-path pass turns the local
   paths into R2 URLs, derived from the path itself. Any path whose staged
   file is missing is reported and left untouched, which catches typos and
   skipped pipeline steps.
6. Run the seeder.
7. Commit the seed-data repo.

`uv run python scripts/dev_workflow.py collectibles` (or `walkthroughs`) runs
steps 3 to 6 in order; step 7 stays yours. Every confirmation takes `yes` (the prune gate below
asks for `prune`), and declining one stops the workflow before the next step.

Staged-path rewrites are one-way: the kebab-cased R2 URL cannot be turned back
into the original local path mechanically (case and underscores are lost).
Rollback for new content is reverting the seed JSON commit. If a
reverse-to-local tool is ever needed, local paths are recoverable from the
masters tree or the seed-data git history; no mapping is required, and no
such mode is being built.

## Replacing an image (rename, never overwrite)

Because every URL is cached as immutable for a year, never re-upload different
bytes under an existing key when the CONTENT changes. Since the 2026-07-15
timestamp rename this rule is satisfied by convention: a replacement is a new
capture, and a new capture always arrives under a new timestamp name, so
replacement-by-recapture auto-versions by construction. Instead:

1. Curate the replacement capture into the masters folder under its own
   timestamp name.
2. Point the seed JSON entry at the new capture (local path, any accepted
   form) and run the workflow. The old image is now unreferenced, so the
   prune gate below surfaces it in the same run.

Never bring a pruned key back with different bytes: the edge may still hold
the old ones for up to a year, and nothing would purge them. That can only
happen to a fixed-name file (`Site/`, the two DLC promo images), so give the
new image a new name instead.

The one in-place exception is `upload_r2.py --overwrite`, for quality-only
refreshes. Once the upload finishes it purges exactly the URLs it replaced,
and that is the only time anything purges an image. Browsers that cached the
old bytes keep them until their own cache expires, which is why a content
change must still rename.

## Removing images: the prune gate (two stages, never silent)

The manifest check treats an unreferenced master as fatal. When
`generate_variants.py` runs interactively (as it does inside `dev_workflow`),
that fatal stop becomes a gate instead: the unreferenced set is listed in
full (master path, derived key, and the 10 artifacts per image: 5 staged
files + 5 bucket objects), and typing `prune` deletes the master and staged
files, ledgers the bucket keys in `prune-pending.json` (gitignored
artifact), re-runs the check, and lets the workflow proceed. Declining, EOF,
or a non-interactive run keeps the fatal stop: one bad seed edit can never
destroy source files without a human reading the list.

Bucket objects are deliberately NOT deleted in that moment. Prod's database
still references the old URLs until `prod_seed.py` runs, so deleting them
would 404 live images (the immutable edge cache is unreliable protection).
The second stage runs after prod is reseeded:

    uv run python scripts/images/prune_bucket.py

It refuses to run (fatal, not a warning) if any ledgered key has become
referenced again, lists the first ten pending objects and counts the rest,
requires the same typed `prune`, deletes in chunks with post-verification
(bucket count re-derived, zero residual), then clears the ledger. At the end
of a run that completes, `dev_workflow` prints this command if the ledger is
non-empty (a declined or failed step stops the run before that), and
`prod_seed.py` offers to invoke it after a successful seed + purge.

Each run with something to prune writes `server/logs/prune/prune-<id>.log`
(gitignored): every line it prints, and every key it deletes as it deletes it,
plus an error's traceback or an interruption. Once the ledger is cleared, that
log is the only record of what went. When `prod_seed.py` starts it, the id is
the seed's run id, so the two logs pair up; by hand, it's the time.

## Seeding prod

Prod's Postgres and Redis have had no public address since Railway's TCP
proxies were removed on 2026-10-21. `prod_seed.py` reaches them through two SSH
tunnels you open by hand on the Mac with the Railway CLI, and server/.env points
at them (the devcontainer reaches the Mac's 127.0.0.1 as host.docker.internal):

    PROD_DATABASE_URL=postgresql://postgres:<postgres password>@host.docker.internal:15432/railway
    PROD_REDIS_URL=redis://default:<redis password>@host.docker.internal:16379

Keep the `postgresql://` scheme and the `default` user name, and never add
`sslmode=`: the asyncpg driver rejects it. Through the tunnel Postgres doesn't
check the password, so a stale one in server/.env goes unnoticed. Redis checks
its password.

Write any `@`, `/`, `?`, `#` or `%` in a password as `%40`, `%2F`, `%3F`, `%23`
or `%25`. SQLAlchemy ends the Postgres password at the first `@`, so a second
one puts the rest of the password in the host, redis-py ends the Redis host at
the first `/`, `?` or `#`, and both read `%` and two hex digits as one
character. The connection check stops on a URL whose host either would
misread, before anything connects. It can't see a `%` slip, which changes only
the password: Redis then refuses the password, which stops the check too, and
Postgres through the tunnel never checks it.

While the Postgres tunnel is open, anything on the Mac, every container
included, can log in to prod Postgres as `postgres` without a password. Open the
tunnels only for the run, and don't run a Claude Code task while they're open.

1. Open one Mac tab for each tunnel:

       railway connect Postgres --tunnel-only -P 15432 --environment production 2>/dev/null
       railway connect Redis --tunnel-only -P 16379 --environment production 2>/dev/null

   `2>/dev/null` keeps the passwords the CLI prints off the screen. Never pipe
   its output (through grep, say): Ctrl+C would kill the reader first, the CLI's
   last write would fail, and its ssh would be left holding the port.
2. On the Mac, `lsof -nP -iTCP:15432 -iTCP:16379 -sTCP:LISTEN` should list two
   `ssh` listeners.
3. Before every prod seed, even one that only changes walkthroughs (it reseeds
   collectibles from disk too), run
   `uv run python scripts/db/diff_collectibles.py --prod` in the devcontainer
   from server/ (a local, untracked script). Its Ids and Locations lines must
   both read `none · none`: the seed deletes every collectible only the database
   has, and that cascades to users' progress. A new entry is the one exception:
   the Ids line counts it under `JSON only` and the diff lists its id after
   `a seed would add N rows:` without failing, which is fine when those are
   exactly your new ids and the Ids line's `DB only` reads `none`.
4. In the devcontainer, from server/: `uv run python scripts/prod_seed.py`.
   `--purge-all` purges every API URL instead of only the changed ones;
   `--no-fallback` is no longer needed and does nothing. Its header names any
   earlier run still owed a purge. Before the typed confirmation it
   sends each a real query (`SELECT 1`, an authenticated `PING`). A closed
   tunnel is retried for 30 s, while a refused password or a URL its driver
   would misread stops it at once; either way nothing runs, and it prints both
   commands above. After the confirmation, both seeders' `--check` stop the
   run before anything is written if a walkthrough is still marked `[VERIFY]`
   or holds text deeper than search indexes, an image path is still local, an
   entry or walkthrough has no id, two entries or two walkthroughs share an id,
   or two walkthroughs a slug (each one is printed with its file), a
   walkthrough's `mission_type` and `slug` make an address no page opens as
   written (a plain dev seed seeds it with a warning), or a link
   (`[[<path>#<anchor>|...]]`) anywhere in the seed files starts with a slash
   or names a level page, type page, or walkthrough, or a section or card on
   one, that the site doesn't render. Each such link is printed with its file,
   its entry or walkthrough, and the closest page or id when there is one, then
   `✗ N links land on nothing (listed above)`: fix them, commit, and run it
   again.
5. When it ends, it reminds you to close both tunnels: Ctrl+C in each tab. You
   can close them as soon as it prints `Prod seed complete`, because the
   bucket-prune offer after that doesn't use them, unless you'll run the diff
   again to confirm the seed (the runbook's step 9). Never close a tab or
   window with a tunnel running: the CLI dies without stopping its ssh, which
   keeps the port and the open door.
6. Run the `lsof` line again. No output means both are closed. If an `ssh` is
   still listed, `kill <pid>`.

To check the tunnels without seeding, run it and answer anything but
`seed prod`.

A run that stops partway never half-applies a content type. Each seeder writes
in one transaction, so it committed all of its changes or none, and a reader
never sees a half-written state. Collectibles commit before walkthroughs, so a
run that stops before the walkthroughs commit leaves the new collectibles
beside the old walkthroughs until the next run. What a seeder commits is
recorded in `scripts/cache/purge-manifest.json` (the purge ledger) before its
COMMIT, each purge covers every run the ledger still owes, and only a purge
`prod_seed.py` started clears it. Every failure stops the run and prints what
failed, what is still owed, and what to run next:

- a seeder failed: fix the cause, then run it again. To purge what an earlier
  step already committed before that, run it with `--purge-only`.
- the last cache clear or the purge failed: `uv run python scripts/prod_seed.py
  --purge-only`. It checks the tunnels, asks for the same confirmation, clears
  Redis and purges what's owed, without seeding.

A dropped tunnel ends the step within about 30 s, and prod rolls back an
abandoned transaction by itself (`idle_in_transaction_session_timeout` 30 s,
`transaction_timeout` 2 min). Ctrl+C stops the running step at once and logs
where it landed, and so does closing the terminal or a kill. Ctrl+D at a prompt
counts as no. An error of `prod_seed.py`'s own is logged at ERROR as
`[CRASHED]`, with its traceback, and a flag typo as a `Not run` warning. Every
log ends with `Exit N` unless the run was killed outright or stopped on a
missing `PROD_*` or `CLOUDFLARE_*` variable (it names them at ERROR), so
`grep -L "Exit " logs/seed/*.log` lists those runs. A second run while one is
going stops at once and leaves the tunnels to it. Run prod seeds from the main
checkout: the ledger lives in it.

The other scripts that read `PROD_DATABASE_URL` or `PROD_REDIS_URL`
(`diff_collectibles.py --prod`, `cache_stats.py --prod`,
`search_eval.py --timing --prod`, `purge_api_cache.py --singular-walkthroughs`,
the `--prod` migrations) need the same tunnels open. All but the migrations
first check that what they read answers (`check_connections.py`, 10 s rather
than 30). If it doesn't, they stop with nothing done and exit 2. When the URL
goes through a tunnel, they print the `railway connect` line to run. A refused
password or a URL its driver would misread also exits 2, saying the setup
needs fixing. They show URLs as the header does: scheme, host, port and
database, never the user name, password or query.

## What a prod seed purges

`prod_seed.py` purges only the seeded API surface: the cached GET URLs under
the five API prefixes that this run, or an earlier run still owed a purge,
changed, unless it widens (below). They are derived live by
`scripts/cache/purge_api_cache.py` (FastAPI route table x DB slugs x client
navigation constants, batched per the purge API's limits, every response
verified; `--dry-run` lists without purging, and an unknown flag stops it with
nothing purged, so a mistyped `--dry-run` can't purge for real).
Images are never purged by a seed: their URLs are immutable and content
changes always rename, so the ~14k-object image cache stays warm across seeds.

There is no fallback. A purge that fails stops the run, keeps the ledger and
names the next command. A partial purge is harmless: the ledger keeps every
record, so the next purge repeats every URL still owed. Anything the ledger
can't vouch for widens to the full API surface, plus every walkthrough URL it
recorded (the surface comes from the current DB, so it can't name a renamed
or deleted page's old URL), and never to the zone. `prod_seed.py --purge-all`
purges every API URL that way by request; use it if the scoped derivation is
ever in doubt.

One documented exception: on 2026-07-12 every object (originals and variants)
was deliberately re-encoded from the 4K masters and overwritten in place via
`upload_r2.py --overwrite`, followed by a zone-wide edge purge. That was safe
ONLY because the change was quality-only: a browser holding a stale cached
copy keeps showing the identical correct image until natural cache turnover.
Any change to what an image DEPICTS must still rename. The same refresh
retired the 1080p compression step (`compress_images.py` deleted; the
`*_1080p` trees removed) so the pipeline sources directly from masters.
Today `--overwrite` purges exactly the URLs it replaced, so a refresh like
that no longer needs a zone-wide purge.
