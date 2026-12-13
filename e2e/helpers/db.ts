import * as fs from 'fs';
import * as path from 'path';
import { Client, Pool, type PoolClient } from 'pg';
import Redis from 'ioredis';
import { PG_URL, REDIS_HOST, REDIS_PORT } from './guard';

const FIXTURE_FILE = path.join(__dirname, '..', '.fixtures.json');

// A section of the fixture walkthrough: a word only its text holds, and the id the
// section has on the page, which is where search links that word.
export interface FixtureSection {
  word: string;
  anchor: string;
}

// One worker's fixture walkthrough, alone in its own category, so its comment thread, its page
// and its category's list are that worker's and no other walkthrough is its Previous or Next.
export interface FixtureWalkthrough {
  id: number;
  slug: string;
  title: string;
  type: string;
  path: string;
  titledSection: FixtureSection;
  untitledSection: FixtureSection;
}

// What global setup writes: the rows every worker shares, and a walkthrough per parallel index.
export interface RunFixtures {
  token: string;
  levelCreated: boolean;
  levelId: number;
  locationId: number;
  collectibleId: number;
  collectibleTitle: string;
  walkthroughs: FixtureWalkthrough[];
  baseline: { collectibles: number; walkthroughs: number };
}

// The fixtures as one worker sees them: the shared rows and its own walkthrough.
export interface Fixtures {
  token: string;
  levelCreated: boolean;
  levelId: number;
  locationId: number;
  collectibleId: number;
  collectibleTitle: string;
  walkthroughId: number;
  walkthroughSlug: string;
  walkthroughTitle: string;
  walkthroughType: string;
  walkthroughPath: string;
  titledSection: FixtureSection;
  untitledSection: FixtureSection;
  baseline: { collectibles: number; walkthroughs: number };
}

// A run's token: zqx and the time it started, in base-36 milliseconds. Every fixture row and
// key a run makes carries it (makeUser names its accounts by it too).
export function makeToken(startedAt = Date.now()): string {
  return `zqx${startedAt.toString(36)}`;
}

const TOKEN = 'zqx[0-9a-z]+';
// A fixture walkthrough's slug ends in its worker's number; an older run's has none.
const WORKER_SUFFIX = '(?:-[0-9]+)?';

// When a run started, read from its token; null for one that doesn't read as a time.
export function tokenStart(token: string): number | null {
  const ms = parseInt(token.slice(3), 36);
  return new RegExp(`^${TOKEN}$`).test(token) && Number.isSafeInteger(ms) ? ms : null;
}

// A run's mark: a Postgres connection named for its token, held from before its fixtures
// exist until its own cleanup is done. A run killed in between loses it with its process,
// which is how another run's sweep knows it stopped. Postgres keeps 63 bytes of the name;
// holdRunMark reads it back, so a name cut short never stands for a run.
const MARK = 'e2e-run ';
const MARK_PATTERN = `^e2e-run (${TOKEN})$`;
// A run without a mark (a tree from before marks) is left alone this long after it started.
export const UNMARKED_GRACE_MS = 60 * 60 * 1000;

export async function holdRunMark(token: string): Promise<Client> {
  const name = MARK + token;
  const client = new Client({ connectionString: PG_URL, application_name: name });
  await client.connect();
  const held: string = (await client.query(`SELECT current_setting('application_name') AS name`)).rows[0].name;
  if (held !== name) {
    await client.end();
    throw new Error(`The run mark reads back as "${held}", not "${name}"`);
  }
  return client;
}

// This run's own mark, held by global setup and let go by global teardown (one process).
let thisRunsMark: Client | null = null;

export async function holdThisRunsMark(token: string): Promise<void> {
  thisRunsMark = await holdRunMark(token);
}

export async function releaseThisRunsMark(): Promise<void> {
  const mark = thisRunsMark;
  thisRunsMark = null;
  await mark?.end();
}

export function pgPool(): Pool {
  return new Pool({ connectionString: PG_URL, max: 2 });
}

export function redisClient(): Redis {
  return new Redis({ host: REDIS_HOST, port: REDIS_PORT, lazyConnect: false });
}

// The Redis key of a search response, as search_cache_key (server/app/core/cache.py)
// builds it for the client's limit of 20. `q` is the query as the server normalizes
// it: for the text specs type, trimmed and lowercased.
export function searchKey(q: string): string {
  return `search:${q}:20:v3`;
}

// Every cached search whose query holds the run token, at any limit or key version.
async function delSearchKeys(redis: Redis, token: string): Promise<number> {
  let cursor = '0';
  let deleted = 0;
  do {
    const [next, keys] = await redis.scan(cursor, 'MATCH', `search:*${token}*`, 'COUNT', 200);
    cursor = next;
    if (keys.length) deleted += await redis.del(...keys);
  } while (cursor !== '0');
  return deleted;
}

// Every key matching a pattern.
export async function scanKeys(redis: Redis, pattern: string): Promise<string[]> {
  const keys = new Set<string>();
  let cursor = '0';
  do {
    const [next, found] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 500);
    cursor = next;
    for (const key of found) keys.add(key);
  } while (cursor !== '0');
  return [...keys];
}

// The cached pages that list fixture rows: Eidos 7's, the walkthrough lists (every fixture
// category's included, which would otherwise name an earlier run's walkthrough for 30 days),
// and the walkthroughs' own pages.
async function invalidateContentKeys(redis: Redis, walkthroughs: FixtureWalkthrough[] = []): Promise<void> {
  await redis.del(
    'collectibles:level:eidos-7',
    'walkthroughs:all',
    ...await scanKeys(redis, 'walkthroughs:type:e2e-fixture*'),
    ...walkthroughs.map(w => `walkthrough:${w.type}:${w.slug}`),
  );
}

// An account's refresh tokens and session families. A user deleted by SQL keeps them unless
// they go first, as Settings' deletion revokes them first.
async function delRefreshKeys(redis: Redis, userIds: number[]): Promise<number> {
  let deleted = 0;
  for (const id of userIds) {
    const keys = await scanKeys(redis, `refresh:${id}:*`);
    if (keys.length) deleted += await redis.del(...keys);
  }
  return deleted;
}

// Collectibles and walkthroughs as seeded, leaving out every run's fixture rows, so a run
// that makes or removes its fixtures meanwhile can't move the count.
export async function seededCounts(pool: Pool): Promise<{ collectibles: number; walkthroughs: number }> {
  const row = (await pool.query(
    `SELECT (SELECT count(*) FROM collectibles WHERE title !~ $1) AS collectibles,
            (SELECT count(*) FROM walkthroughs WHERE slug !~ $2) AS walkthroughs`,
    [`^E2E ${TOKEN} collectible$`, `^e2e-${TOKEN}${WORKER_SUFFIX}$`],
  )).rows[0];
  return { collectibles: Number(row.collectibles), walkthroughs: Number(row.walkthroughs) };
}

// The fixture's description carries a wikilink, so the structured-data spec can
// check that JSON-LD gets the text a reader sees, not the markup.
export const FIXTURE_DESCRIPTION = 'End-to-end fixture item by the [[levels/eidos-7|Eidos 7 page]].';
// The fixture walkthrough's titled section. Its title is the same every run; the run's
// slug, in the section's link, tells this run's apart.
export const FIXTURE_SECTION_TITLE = "E2E Fixture's Section";
export const FIXTURE_DESCRIPTION_TEXT = 'End-to-end fixture item by the Eidos 7 page.';

// `workers`: how many walkthroughs to make, one for each parallel index the run can use.
export async function createFixtures(token: string, workers: number): Promise<RunFixtures> {
  const pool = pgPool();
  const redis = redisClient();
  try {
    // Fail with a clear message if seed_db.py has never run (no tables).
    try {
      await pool.query('SELECT 1 FROM levels LIMIT 1');
    } catch {
      throw new Error(
        'Postgres has no app tables. Run once: cd server && uv run python scripts/db/seed_db.py'
      );
    }

    const baseline = await seededCounts(pool);

    // Collectible must live under a level the client's hardcoded constants accept.
    // All inserts use explicit MAX(id)+1: the seed scripts insert explicit ids
    // without resetting sequences (walkthroughs_id_seq sits at 1 vs MAX(id) 306
    // locally), so relying on serial defaults collides on the primary key.
    // Safe here: one setup, before any worker starts, and no other writer.
    let levelCreated = false;
    let levelId: number;
    const existing = await pool.query(`SELECT id FROM levels WHERE name = 'Eidos 7'`);
    if (existing.rows.length) {
      levelId = existing.rows[0].id;
    } else {
      const ins = await pool.query(
        `INSERT INTO levels (id, name, display_order)
         VALUES ((SELECT COALESCE(MAX(id), 0) + 1 FROM levels), 'Eidos 7', 999) RETURNING id`
      );
      levelId = ins.rows[0].id;
      levelCreated = true;
    }

    const { locationId, collectibleId, collectibleTitle, walkthroughs } = await insertRunRows(pool, levelId, token, workers);

    await invalidateContentKeys(redis, walkthroughs);

    const run: RunFixtures = {
      token, levelCreated, levelId, locationId, collectibleId, collectibleTitle, walkthroughs, baseline,
    };
    fs.writeFileSync(FIXTURE_FILE, JSON.stringify(run, null, 2));
    return run;
  } finally {
    await pool.end();
    redis.disconnect();
  }
}

// A run's rows: its location under the level, the collectible in it, and `workers` walkthroughs.
export async function insertRunRows(pool: Pool, levelId: number, token: string, workers: number) {
    const loc = await pool.query(
      `INSERT INTO locations (id, level_id, name, display_order)
       VALUES ((SELECT COALESCE(MAX(id), 0) + 1 FROM locations), $1, $2, 999) RETURNING id`,
      [levelId, `E2E Fixture ${token}`]
    );
    const locationId = loc.rows[0].id;

    const collectibleTitle = `E2E ${token} collectible`;
    const col = await pool.query(
      `INSERT INTO collectibles (id, location_id, title, description, display_order)
       VALUES ((SELECT COALESCE(MAX(id), 0) + 1 FROM collectibles), $1, $2, $3::jsonb, 1) RETURNING id`,
      [locationId, collectibleTitle, JSON.stringify({ type: 'text', content: FIXTURE_DESCRIPTION })]
    );
    const collectibleId = col.rows[0].id;

    if (workers > 26) throw new Error(`Fixture walkthroughs go up to 26 workers, not ${workers}`);
    const walkthroughs: FixtureWalkthrough[] = [];
    for (let n = 0; n < workers; n++) {
      // mission_type must not end in 's' (the walkthrough route de-pluralizes the URL segment).
      const type = `e2e-fixture-${n}`;
      const slug = `e2e-${token}-${n}`;
      // A titled section and an untitled one, so search can be seen linking a word in a
      // walkthrough's text to the section holding it: a titled section's id is its title's
      // slug, an untitled one's section-{order}. Each word starts with letters (a word
      // starting with digits can parse as a number: "3e5..." splits in two), then a letter
      // for the worker and the run token's last three characters, so its first five
      // characters are this walkthrough's alone. It still holds the run token, which
      // cleanup and the residue check look for.
      const letter = String.fromCharCode(97 + n);
      const titledSection: FixtureSection = { word: `vq${letter}${token.slice(-3)}${token}`, anchor: 'e2e-fixtures-section' };
      const untitledSection: FixtureSection = { word: `vu${letter}${token.slice(-3)}${token}`, anchor: 'section-2' };
      const content = [
        { order: 1, section_title: FIXTURE_SECTION_TITLE, text: `E2E fixture step by ${titledSection.word}.` },
        { order: 2, text: `E2E fixture step by ${untitledSection.word}.` },
      ];
      const title = `E2E ${token} walkthrough ${n}`;
      const wt = await pool.query(
        `INSERT INTO walkthroughs (id, slug, title, mission_type, display_order, content)
         VALUES ((SELECT COALESCE(MAX(id), 0) + 1 FROM walkthroughs), $1, $2, $3, 999, $4::jsonb) RETURNING id`,
        [slug, title, type, JSON.stringify(content)]
      );
      walkthroughs.push({
        id: wt.rows[0].id, slug, title, type, path: `/walkthroughs/${type}/${slug}`, titledSection, untitledSection,
      });
    }
    return { locationId, collectibleId, collectibleTitle, walkthroughs };
}

// Everything global setup wrote, every worker's walkthrough included.
export function readRunFixtures(): RunFixtures {
  return JSON.parse(fs.readFileSync(FIXTURE_FILE, 'utf-8')) as RunFixtures;
}

// The fixtures as this worker sees them. Playwright keeps a parallel index below the worker
// count and gives it again to a worker that replaces a failed one, so the walkthrough is this
// worker's alone for the whole run.
export function readFixtures(): Fixtures {
  const { walkthroughs, ...shared } = readRunFixtures();
  const index = process.env.TEST_PARALLEL_INDEX;
  const own = walkthroughs[Number(index)];
  if (!own) {
    throw new Error(`No fixture walkthrough for parallel index ${index ?? '(none: not in a worker)'}: ` +
      `global setup made ${walkthroughs.length}`);
  }
  return {
    ...shared,
    walkthroughId: own.id, walkthroughSlug: own.slug, walkthroughTitle: own.title, walkthroughType: own.type,
    walkthroughPath: own.path, titledSection: own.titledSection, untitledSection: own.untitledSection,
  };
}

// A comment by `username` on the fixture walkthrough, with a live reply by the same
// user, so deleting the parent leaves it as "[deleted]" instead of removing it.
// Comments are never seeded, so their sequence is in step and the ids are its own.
export async function createCommentThread(fx: Fixtures, username: string): Promise<{ parentId: number; replyId: number }> {
  const pool = pgPool();
  try {
    const insert = `INSERT INTO comments (user_id, content_type, content_id, parent_id, body, is_approved, is_deleted)
      VALUES ((SELECT id FROM users WHERE username = $1), 'walkthrough', $2, $3, $4, true, false) RETURNING id`;
    const parent = await pool.query(insert, [username, fx.walkthroughId, null, `E2E ${fx.token} comment`]);
    const parentId: number = parent.rows[0].id;
    const reply = await pool.query(insert, [username, fx.walkthroughId, parentId, `E2E ${fx.token} reply`]);
    return { parentId, replyId: reply.rows[0].id };
  } finally {
    await pool.end();
  }
}

// One comment by `username` on the fixture walkthrough, with its own posted and
// last-changed times (ISO strings); `parentId` makes it a reply.
export async function insertComment(
  fx: Fixtures,
  c: { username: string; body: string; parentId?: number; postedAt: string; changedAt: string },
): Promise<number> {
  const pool = pgPool();
  try {
    const row = await pool.query(
      `INSERT INTO comments (user_id, content_type, content_id, parent_id, body, is_approved, is_deleted, created_at, updated_at)
       VALUES ((SELECT id FROM users WHERE username = $1), 'walkthrough', $2, $3, $4, true, false, $5, $6) RETURNING id`,
      [c.username, fx.walkthroughId, c.parentId ?? null, c.body, c.postedAt, c.changedAt],
    );
    return row.rows[0].id;
  } finally {
    await pool.end();
  }
}

// An unread reply notification for `recipient` about comment `commentId` on the fixture
// walkthrough, as a reply by someone else would make. It goes with the comment.
export async function insertReplyNotification(fx: Fixtures, recipient: string, commentId: number): Promise<number> {
  const pool = pgPool();
  try {
    const row = await pool.query(
      `INSERT INTO notifications (user_id, actor_id, type, comment_id, content_type, content_id, is_read)
       VALUES ((SELECT id FROM users WHERE username = $1), NULL, 'comment_reply', $2, 'walkthrough', $3, false) RETURNING id`,
      [suiteAccount(recipient), commentId, fx.walkthroughId],
    );
    return row.rows[0].id;
  } finally {
    await pool.end();
  }
}

export interface CommentRow {
  userId: number | null;
  isDeleted: boolean;
  body: string;
  updatedAt: string; // as Postgres prints it, to the microsecond
}

// The stored state of each comment, by id.
export async function commentRows(ids: number[]): Promise<Map<number, CommentRow>> {
  const pool = pgPool();
  try {
    const rows = await pool.query(
      `SELECT id, user_id, is_deleted, body, updated_at::text AS updated_at FROM comments WHERE id = ANY($1)`,
      [ids],
    );
    type Row = { id: number; user_id: number | null; is_deleted: boolean; body: string; updated_at: string };
    return new Map(rows.rows.map((r: Row) => [r.id, { userId: r.user_id, isDeleted: r.is_deleted, body: r.body, updatedAt: r.updated_at }]));
  } finally {
    await pool.end();
  }
}

// Only this run's own accounts (makeUser names every one e2e_<run token>_...): the dev
// database also holds real accounts, an admin's among them, which these helpers must
// never touch, and an e2e_ name alone is one anyone can register.
function suiteAccount(username: string): string {
  if (!username.startsWith(`e2e_${readFixtures().token}_`)) {
    throw new Error(`Refusing to change an account this run did not make: ${username}`);
  }
  return username;
}

// An account's role, set as the real admin's was: no route can make or unmake an
// admin. Any text goes, as in SQL (the column has no constraint), for a role typed by
// hand. False when the account is gone.
export async function setUserRole(username: string, role: string): Promise<boolean> {
  const pool = pgPool();
  try {
    const res = await pool.query(`UPDATE users SET role = $2 WHERE username = $1`, [suiteAccount(username), role]);
    return res.rowCount === 1;
  } finally {
    await pool.end();
  }
}

// An account's avatar link, set behind the app's back, for a page that needs one to
// show (Settings' Remove). False when the account is gone.
export async function setUserAvatar(username: string, url: string | null): Promise<boolean> {
  const pool = pgPool();
  try {
    const res = await pool.query(`UPDATE users SET avatar_url = $2 WHERE username = $1`, [suiteAccount(username), url]);
    return res.rowCount === 1;
  } finally {
    await pool.end();
  }
}

// Deactivates or reactivates an account behind the app's back: its sessions are left
// as they were. False when the account is gone.
export async function setUserActive(username: string, active: boolean): Promise<boolean> {
  const pool = pgPool();
  try {
    const res = await pool.query(`UPDATE users SET is_active = $2 WHERE username = $1`, [suiteAccount(username), active]);
    return res.rowCount === 1;
  } finally {
    await pool.end();
  }
}

// Accounts written straight into the table, for a list longer than a page: `count` of them,
// named e2e_<run token>_<prefix><n>, with no password and no session, joined a second apart
// from an hour ago, so the accounts a test registers afterwards come first. Their ids, oldest
// first; teardown sweeps any a test leaves.
export async function insertAccounts(prefix: string, count: number): Promise<number[]> {
  const name = suiteAccount(`e2e_${readFixtures().token}_${prefix}`);
  const pool = pgPool();
  try {
    const res = await pool.query(
      `INSERT INTO users (email, username, password_hash, role, is_active, created_at, updated_at)
       SELECT replace($1, '_', '-') || n || '@sbg-e2e-suite.dev', $1 || n, NULL, 'user', true,
              now() - interval '1 hour' + n * interval '1 second', now() - interval '1 hour' + n * interval '1 second'
       FROM generate_series(1, $2::int) AS n ORDER BY n RETURNING id`,
      [name, count],
    );
    return (res.rows as { id: number }[]).map(r => r.id);
  } finally {
    await pool.end();
  }
}

// Takes away the accounts insertAccounts wrote, any already deleted aside.
export async function deleteAccounts(ids: number[]): Promise<void> {
  const pool = pgPool();
  try {
    await pool.query(`DELETE FROM users WHERE id = ANY($1) AND username LIKE $2`, [ids, `e2e\\_${readFixtures().token}\\_%`]);
  } finally {
    await pool.end();
  }
}

export interface UserRow {
  id: number;
  email: string;
  role: string;
  isActive: boolean;
}

// One account as stored, or null once it is gone.
export async function userRow(username: string): Promise<UserRow | null> {
  const pool = pgPool();
  try {
    const rows = await pool.query(`SELECT id, email, role, is_active FROM users WHERE username = $1`, [username]);
    if (!rows.rows.length) return null;
    const r = rows.rows[0] as { id: number; email: string; role: string; is_active: boolean };
    return { id: r.id, email: r.email, role: r.role, isActive: r.is_active };
  } finally {
    await pool.end();
  }
}

// A deleted account leaves its erased comments behind, linked to no account, so they
// go by what they are on.
export async function deleteFixtureComments(fx: Fixtures): Promise<void> {
  const pool = pgPool();
  try {
    await pool.query(`DELETE FROM comments WHERE content_type = 'walkthrough' AND content_id = $1`, [fx.walkthroughId]);
  } finally {
    await pool.end();
  }
}

// What a run left: its rows by id, found by the token in their names.
interface RunRows {
  users: number[];
  locations: number[];
  collectibles: number[];
  walkthroughs: number[];
}

// Each run's fixture rows in the database, by token.
async function fixtureRuns(pool: Pool): Promise<Map<string, RunRows>> {
  const runs = new Map<string, RunRows>();
  const add = (token: string, kind: keyof RunRows, id: number) => {
    if (!runs.has(token)) runs.set(token, { users: [], locations: [], collectibles: [], walkthroughs: [] });
    runs.get(token)![kind].push(id);
  };
  // Each kind: its table, the column naming it, and the name's pattern around the token.
  const sources: [keyof RunRows, string, string][] = [
    ['users', 'username', `^e2e_(${TOKEN})_`],
    ['locations', 'name', `^E2E Fixture (${TOKEN})$`],
    ['collectibles', 'title', `^E2E (${TOKEN}) collectible$`],
    ['walkthroughs', 'slug', `^e2e-(${TOKEN})${WORKER_SUFFIX}$`],
  ];
  for (const [table, column, pattern] of sources) {
    const rows = await pool.query(`SELECT id, substring(${column} from $1) AS token FROM ${table} WHERE ${column} ~ $1`, [pattern]);
    for (const r of rows.rows as { id: number; token: string }[]) add(r.token, table, r.id);
  }
  return runs;
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function minutes(ms: number): string {
  return plural(Math.round(ms / 60_000), 'minute');
}

function rowsText(rows: RunRows): string {
  return [
    plural(rows.users.length, 'user'), plural(rows.walkthroughs.length, 'walkthrough'),
    plural(rows.locations.length, 'location'), plural(rows.collectibles.length, 'collectible'),
  ].join(', ');
}

// A stopped run's rows, in one transaction, after its accounts' refresh keys. Its comments and
// their notifications go with its walkthrough; its accounts take their progress and links.
async function removeRun(pool: Pool, redis: Redis, rows: RunRows): Promise<string> {
  const sessions = await delRefreshKeys(redis, rows.users);
  const client: PoolClient = await pool.connect();
  let comments = 0;
  try {
    await client.query('BEGIN');
    comments = (await client.query(
      `DELETE FROM comments WHERE content_type = 'walkthrough' AND content_id = ANY($1)`, [rows.walkthroughs],
    )).rowCount ?? 0;
    await client.query(`DELETE FROM users WHERE id = ANY($1)`, [rows.users]);
    await client.query(`DELETE FROM collectibles WHERE id = ANY($1)`, [rows.collectibles]);
    await client.query(`DELETE FROM locations WHERE id = ANY($1)`, [rows.locations]);
    await client.query(`DELETE FROM walkthroughs WHERE id = ANY($1)`, [rows.walkthroughs]);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
  return `${rowsText(rows)}, ${plural(comments, 'comment')} and ${plural(sessions, 'refresh key')}`;
}

// Finds what other runs left in the dev database and Redis, and reports each run by its token:
// one holding its mark is still running and left alone, as is one with no mark in its first
// hour (a tree from before marks); any other stopped before its teardown, and its rows and
// keys are removed. `own` is the calling run, never touched. Keys tied to no run (an e2e
// account's refresh keys whose account is gone) go only while no other run is running.
export async function sweepFixtures(own: string | null): Promise<string[]> {
  const pool = pgPool();
  const redis = redisClient();
  const report: string[] = [];
  try {
    const marked = new Set((await pool.query(
      `SELECT substring(application_name from $1) AS token FROM pg_stat_activity WHERE application_name ~ $1`,
      [MARK_PATTERN],
    )).rows.map((r: { token: string }) => r.token));
    if (own) marked.delete(own);
    const running = new Set(marked);
    let removed = 0;
    for (const [token, rows] of await fixtureRuns(pool)) {
      if (token === own) continue;
      const start = tokenStart(token);
      const age = start === null ? null : Date.now() - start;
      if (marked.has(token)) {
        report.push(`left run ${token} alone: it holds its mark, so it is still running (${rowsText(rows)})`);
      } else if (age === null || age < UNMARKED_GRACE_MS) {
        running.add(token);
        report.push(`left run ${token} alone: it has no mark and started ${age === null ? 'at an unknown time' : `${minutes(age)} ago`}, ` +
          `so it may still be running (${rowsText(rows)})`);
      } else {
        report.push(`removed run ${token}, which stopped before its teardown (started ${minutes(age)} ago): ${await removeRun(pool, redis, rows)}`);
        removed += 1;
      }
    }

    // Cached searches and walkthrough pages hold their run's token: those of no run still going.
    const keep = [...running, ...(own ? [own] : [])];
    const keys = (await scanKeys(redis, 'search:*zqx*')).concat(
      await scanKeys(redis, 'walkthrough:e2e-fixture*:*'), await scanKeys(redis, 'walkthrough:miss:e2e-fixture*:*'));
    const stale = keys.filter(key => !keep.some(token => key.includes(token)));
    if (stale.length) report.push(`deleted ${plural(await redis.del(...stale), 'cached search or walkthrough key')} of runs no longer going`);
    if (removed) await invalidateContentKeys(redis);

    // Refresh keys of accounts gone: none belongs to a run still going, but they name no run.
    const refresh = await scanKeys(redis, 'refresh:*');
    const ids = [...new Set(refresh.map(key => Number(key.split(':')[1])).filter(Number.isSafeInteger))];
    const live = new Set((await pool.query(`SELECT id FROM users WHERE id = ANY($1)`, [ids])).rows.map((r: { id: number }) => r.id));
    const orphans = refresh.filter(key => !live.has(Number(key.split(':')[1])));
    if (orphans.length && running.size) {
      report.push(`left ${plural(orphans.length, 'refresh key')} of deleted accounts, since another run is going`);
    } else if (orphans.length) {
      report.push(`deleted ${plural(await redis.del(...orphans), 'refresh key')} of deleted accounts`);
    }
    // A comment on a walkthrough that is gone can't be told from a real one: named, never removed.
    const lost = Number((await pool.query(
      `SELECT count(*) FROM comments c WHERE content_type = 'walkthrough'
         AND NOT EXISTS (SELECT 1 FROM walkthroughs w WHERE w.id = c.content_id)`,
    )).rows[0].count);
    if (lost) report.push(`found ${plural(lost, 'comment')} on walkthroughs that no longer exist; left as they are`);
    return report;
  } finally {
    await pool.end();
    redis.disconnect();
  }
}

export async function teardownFixtures(fx: RunFixtures): Promise<string[]> {
  const pool = pgPool();
  const redis = redisClient();
  const report: string[] = [];
  const walkthroughIds = fx.walkthroughs.map(w => w.id);
  try {
    // Leftover users (afterEach normally deletes them via the API), their refresh keys first;
    // the delete cascades user_progress.
    const leftover = (await pool.query(`SELECT id FROM users WHERE username LIKE $1`, [`e2e\\_${fx.token}\\_%`])).rows
      .map((r: { id: number }) => r.id);
    const sessions = await delRefreshKeys(redis, leftover);
    const users = await pool.query(`DELETE FROM users WHERE id = ANY($1)`, [leftover]);
    if (users.rowCount) report.push(`deleted ${users.rowCount} leftover fixture user(s) via SQL, and ${sessions} refresh key(s)`);

    const comments = await pool.query(
      `DELETE FROM comments WHERE content_type = 'walkthrough' AND content_id = ANY($1)`, [walkthroughIds]
    );
    if (comments.rowCount) report.push(`deleted ${comments.rowCount} leftover fixture comment(s) via SQL`);

    await pool.query(`DELETE FROM collectibles WHERE id = $1`, [fx.collectibleId]);
    await pool.query(`DELETE FROM locations WHERE id = $1`, [fx.locationId]);
    await pool.query(`DELETE FROM walkthroughs WHERE id = ANY($1)`, [walkthroughIds]);
    if (fx.levelCreated) await pool.query(`DELETE FROM levels WHERE id = $1`, [fx.levelId]);

    await invalidateContentKeys(redis, fx.walkthroughs);
    const searchDeleted = await delSearchKeys(redis, fx.token);
    if (searchDeleted) report.push(`deleted ${searchDeleted} cached search key(s)`);

    // Residue proof: nothing carrying the run token survives, seeded counts intact.
    const residue = await pool.query(
      `SELECT
         (SELECT count(*) FROM collectibles WHERE title LIKE '%' || $1 || '%') +
         (SELECT count(*) FROM locations    WHERE name  LIKE '%' || $1 || '%') +
         (SELECT count(*) FROM walkthroughs WHERE title LIKE '%' || $1 || '%' OR content::text LIKE '%' || $1 || '%') +
         (SELECT count(*) FROM users        WHERE username LIKE '%' || $1 || '%') +
         (SELECT count(*) FROM comments     WHERE content_type = 'walkthrough' AND content_id = ANY($2)) AS n`,
      [fx.token, walkthroughIds]
    );
    if (Number(residue.rows[0].n) !== 0) {
      throw new Error(`Fixture residue remains after teardown: ${residue.rows[0].n} row(s)`);
    }
    const after = await seededCounts(pool);
    if (after.collectibles !== fx.baseline.collectibles || after.walkthroughs !== fx.baseline.walkthroughs) {
      throw new Error(
        `Seeded content count drifted: collectibles ${fx.baseline.collectibles}→${after.collectibles}, ` +
        `walkthroughs ${fx.baseline.walkthroughs}→${after.walkthroughs}`
      );
    }
    report.push('residue check clean: 0 fixture rows remain, seeded counts unchanged');
    // Then every other run's: a run stopped before its teardown is removed, a running one named.
    report.push(...await sweepFixtures(fx.token));
    return report;
  } finally {
    await pool.end();
    redis.disconnect();
  }
}
