import * as fs from 'fs';
import * as path from 'path';
import { readRunFixtures, releaseThisRunsMark, teardownFixtures } from './helpers/db';

const FIXTURE_FILE = path.join(__dirname, '.fixtures.json');

export default async function globalTeardown(): Promise<void> {
  // The mark goes last, once this run's own rows are gone, however the teardown ends.
  try {
    if (!fs.existsSync(FIXTURE_FILE)) {
      console.log('[e2e] teardown: no fixture file (setup failed before writing it) — nothing to clean');
      return;
    }
    const fx = readRunFixtures();
    const report = await teardownFixtures(fx);
    fs.unlinkSync(FIXTURE_FILE);
    for (const line of report) console.log(`[e2e] teardown: ${line}`);
  } finally {
    await releaseThisRunsMark();
  }
}
