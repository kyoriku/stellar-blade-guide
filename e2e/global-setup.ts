import { execSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { assertLocalTargets } from './helpers/guard';
import { createFixtures, holdThisRunsMark, makeToken, sweepFixtures } from './helpers/db';

export default async function globalSetup(): Promise<void> {
  assertLocalTargets();

  // The server-meta spec fetches raw HTML from :8000, which serves the BUILT
  // dist. Rebuild when the dist shell is missing or predates the head-marker
  // change; the server re-reads the shell per request in DEBUG, so no uvicorn
  // restart is needed after the build.
  const clientDir = path.join(__dirname, '..', 'client');
  const distIndex = path.join(clientDir, 'dist', 'index.html');
  if (!fs.existsSync(distIndex) || !fs.readFileSync(distIndex, 'utf-8').includes('<!--seo-->')) {
    console.log('[e2e] client dist is stale (no <!--seo--> marker) — running npm run build');
    execSync('npm run build', { cwd: clientDir, stdio: 'inherit' });
  }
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
