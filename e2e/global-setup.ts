import type { FullConfig } from '@playwright/test';
import { assertLocalTargets } from './helpers/guard';
import { createFixtures, holdThisRunsMark, makeToken, sweepFixtures } from './helpers/db';

export default async function globalSetup(config: FullConfig): Promise<void> {
  assertLocalTargets();
  // No build here: the specs that read client/dist check it themselves (helpers/build.ts), so a
  // run never writes it.
  // The mark first, so no other run's sweep takes this run for one that stopped, then the
  // sweep, so a run that did stop can't leave its location on the Eidos 7 page under test.
  const token = makeToken();
  await holdThisRunsMark(token);
  for (const line of await sweepFixtures(token)) console.log(`[e2e] setup: ${line}`);
  // A walkthrough for each parallel index: config.workers already holds a --workers override.
  const fx = await createFixtures(token, config.workers);
  console.log(
    `[e2e] fixtures ready: token=${fx.token} collectible=${fx.collectibleId} ` +
    `walkthroughs=${fx.walkthroughs.map(w => w.path).join(' ')} (level pre-existed: ${!fx.levelCreated})`
  );
}
