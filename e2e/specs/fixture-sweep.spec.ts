import { test, expect } from '@playwright/test';
import {
  holdRunMark, insertRunRows, makeToken, pgPool, readFixtures, redisClient, scanKeys, seededCounts, sweepFixtures,
  type Fixtures,
} from '../helpers/db';

// Each run planted here is fixture-shaped, as a run stopped before its teardown leaves its rows,
// and is gone by the end of its test: the sweep removes it, or removePlanted does.

const HOUR = 60 * 60 * 1000;

let fx: Fixtures;
test.beforeAll(() => {
  fx = readFixtures();
});

interface Planted {
  token: string;
  userId: number;
  walkthroughId: number;
  walkthroughSlug: string;
}

// A run that started at `startedAt`: its location, collectible and walkthrough, an account with
// a session, a comment on the walkthrough, and a cached search and walkthrough page.
async function plantRun(startedAt: number): Promise<Planted> {
  const token = makeToken(startedAt);
  const pool = pgPool();
  const redis = redisClient();
  try {
    const rows = await insertRunRows(pool, fx.levelId, token, 1);
    const [walkthrough] = rows.walkthroughs;
    const userId: number = (await pool.query(
      `INSERT INTO users (email, username, role, is_active) VALUES ($1, $2, 'user', true) RETURNING id`,
      [`e2e-${token}-planted@sbg-e2e-suite.dev`, `e2e_${token}_planted`],
    )).rows[0].id;
    await pool.query(
      `INSERT INTO comments (user_id, content_type, content_id, body, is_approved, is_deleted)
       VALUES ($1, 'walkthrough', $2, $3, true, false)`,
      [userId, walkthrough.id, `E2E ${token} comment`],
    );
    await redis.set(`refresh:${userId}:${'a'.repeat(64)}`, '{"v":1,"start":0}', 'EX', 600);
    await redis.set(`refresh:${userId}:family:${'b'.repeat(32)}`, '1', 'EX', 600);
    await redis.set(`search:vq${token}:20:v3`, '{}', 'EX', 600);
    await redis.set(`walkthrough:${walkthrough.type}:${walkthrough.slug}`, '{}', 'EX', 600);
    return { token, userId, walkthroughId: walkthrough.id, walkthroughSlug: walkthrough.slug };
  } finally {
    await pool.end();
    redis.disconnect();
  }
}

// A session left by an account that no longer exists, as a user deleted by SQL left one.
async function plantOrphanSession(): Promise<string> {
  const pool = pgPool();
  const redis = redisClient();
  try {
    const id = Number((await pool.query('SELECT COALESCE(MAX(id), 0) + 1000000 AS id FROM users')).rows[0].id);
    const key = `refresh:${id}:${'c'.repeat(64)}`;
    await redis.set(key, '{"v":1,"start":0}', 'EX', 600);
    return key;
  } finally {
    await pool.end();
    redis.disconnect();
  }
}

const ALL = { users: 1, walkthroughs: 1, locations: 1, collectibles: 1, comments: 1, sessions: 2, cached: 2 };
const NONE = { users: 0, walkthroughs: 0, locations: 0, collectibles: 0, comments: 0, sessions: 0, cached: 0 };

// What of a planted run is still there.
async function leftOf(run: Planted): Promise<typeof ALL> {
  const pool = pgPool();
  const redis = redisClient();
  const count = async (sql: string, value: unknown) => Number((await pool.query(sql, [value])).rows[0].count);
  try {
    return {
      users: await count('SELECT count(*) FROM users WHERE id = $1', run.userId),
      walkthroughs: await count('SELECT count(*) FROM walkthroughs WHERE slug = $1', run.walkthroughSlug),
      locations: await count('SELECT count(*) FROM locations WHERE name = $1', `E2E Fixture ${run.token}`),
      collectibles: await count('SELECT count(*) FROM collectibles WHERE title = $1', `E2E ${run.token} collectible`),
      comments: await count(`SELECT count(*) FROM comments WHERE content_type = 'walkthrough' AND content_id = $1`, run.walkthroughId),
      sessions: (await scanKeys(redis, `refresh:${run.userId}:*`)).length,
      cached: (await scanKeys(redis, `*${run.token}*`)).length,
    };
  } finally {
    await pool.end();
    redis.disconnect();
  }
}

// Takes a planted run away without the sweep, whatever a failed test left of it.
async function removePlanted(run: Planted): Promise<void> {
  const pool = pgPool();
  const redis = redisClient();
  try {
    const keys = [...await scanKeys(redis, `refresh:${run.userId}:*`), ...await scanKeys(redis, `*${run.token}*`)];
    if (keys.length) await redis.del(...keys);
    await pool.query(`DELETE FROM comments WHERE content_type = 'walkthrough' AND content_id = $1`, [run.walkthroughId]);
    await pool.query('DELETE FROM users WHERE id = $1', [run.userId]);
    await pool.query('DELETE FROM collectibles WHERE title = $1', [`E2E ${run.token} collectible`]);
    await pool.query('DELETE FROM locations WHERE name = $1', [`E2E Fixture ${run.token}`]);
    await pool.query('DELETE FROM walkthroughs WHERE slug = $1', [run.walkthroughSlug]);
  } finally {
    await pool.end();
    redis.disconnect();
  }
}

async function keyExists(key: string): Promise<boolean> {
  const redis = redisClient();
  try {
    return (await redis.exists(key)) === 1;
  } finally {
    redis.disconnect();
  }
}

// Whether a run's mark still shows: Postgres drops a closed connection's row just after.
async function holdsMark(token: string): Promise<boolean> {
  const pool = pgPool();
  try {
    const rows = await pool.query('SELECT 1 FROM pg_stat_activity WHERE application_name = $1', [`e2e-run ${token}`]);
    return rows.rows.length > 0;
  } finally {
    await pool.end();
  }
}

test.describe('the fixture sweep', () => {
  test('a run stopped before its teardown is removed, and the sweep says what went', async () => {
    const run = await plantRun(Date.now() - 2 * HOUR);
    const orphan = await plantOrphanSession();
    try {
      expect(await leftOf(run)).toEqual(ALL);
      const report = await sweepFixtures(fx.token);
      expect(report).toContain(
        `removed run ${run.token}, which stopped before its teardown (started 120 minutes ago): ` +
        '1 user, 1 walkthrough, 1 location, 1 collectible, 1 comment and 2 refresh keys',
      );
      expect(report).toContainEqual(expect.stringMatching(/^deleted \d+ cached search or walkthrough keys? of runs no longer going$/));
      expect(report).toContainEqual(expect.stringMatching(/^deleted \d+ refresh keys? of deleted accounts$/));
      expect(await leftOf(run)).toEqual(NONE);
      expect(await keyExists(orphan)).toBe(false);
    } finally {
      await removePlanted(run);
      const redis = redisClient();
      await redis.del(orphan);
      redis.disconnect();
    }
  });

  test('a run that holds its mark is left alone, and removed once its mark closes', async () => {
    const run = await plantRun(Date.now() - 2 * HOUR);
    const mark = await holdRunMark(run.token);
    let closed = false;
    try {
      expect(await sweepFixtures(fx.token)).toContain(
        `left run ${run.token} alone: it holds its mark, so it is still running (1 user, 1 walkthrough, 1 location, 1 collectible)`,
      );
      expect(await leftOf(run)).toEqual(ALL);
      await mark.end();
      closed = true;
      await expect.poll(() => holdsMark(run.token)).toBe(false);
      expect(await sweepFixtures(fx.token)).toContainEqual(expect.stringMatching(`^removed run ${run.token}, which stopped`));
      expect(await leftOf(run)).toEqual(NONE);
    } finally {
      if (!closed) await mark.end();
      await removePlanted(run);
    }
  });

  test('a run with no mark is left alone for its first hour, and so are keys that name no run', async () => {
    const run = await plantRun(Date.now() - 10 * 60 * 1000);
    const orphan = await plantOrphanSession();
    try {
      const report = await sweepFixtures(fx.token);
      expect(report).toContain(
        `left run ${run.token} alone: it has no mark and started 10 minutes ago, so it may still be running ` +
        '(1 user, 1 walkthrough, 1 location, 1 collectible)',
      );
      expect(report).toContainEqual(expect.stringMatching(/^left \d+ refresh keys? of deleted accounts, since another run is going$/));
      expect(await leftOf(run)).toEqual(ALL);
      expect(await keyExists(orphan)).toBe(true);
    } finally {
      await removePlanted(run);
      const redis = redisClient();
      await redis.del(orphan);
      redis.disconnect();
    }
  });

  test("the fixture walkthrough's category list names it", async ({ request }) => {
    const res = await request.get(`/api/walkthroughs/${fx.walkthroughType}`);
    expect(res.status()).toBe(200);
    expect((await res.json() as { slug: string }[]).map(w => w.slug)).toContain(fx.walkthroughSlug);
  });

  test("the seeded counts leave every run's fixture rows out", async () => {
    const pool = pgPool();
    try {
      const before = await seededCounts(pool);
      const run = await plantRun(Date.now() - 2 * HOUR);
      try {
        expect(await seededCounts(pool)).toEqual(before);
      } finally {
        await removePlanted(run);
      }
    } finally {
      await pool.end();
    }
  });
});
