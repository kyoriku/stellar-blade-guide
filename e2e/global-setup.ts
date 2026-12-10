import { assertLocalTargets } from './helpers/guard';
import { createFixtures, holdThisRunsMark, makeToken, sweepFixtures } from './helpers/db';

export default async function globalSetup(): Promise<void> {
  assertLocalTargets();
  // No build here: the specs that read client/dist check it themselves (helpers/build.ts), so a
  // run never writes it.
  // The mark first, so no other run's sweep takes this run for one that stopped, then the
  // sweep, so a run that did stop can't leave its location on the Eidos 7 page under test.
  const token = makeToken();
  await holdThisRunsMark(token);
  for (const line of await sweepFixtures(token)) console.log(`[e2e] setup: ${line}`);
  const fx = await createFixtures(token);
  console.log(
    `[e2e] fixtures ready: token=${fx.token} collectible=${fx.collectibleId} ` +
    `walkthrough=/walkthroughs/e2e-fixture/${fx.walkthroughSlug} (level pre-existed: ${!fx.levelCreated})`
  );
}
