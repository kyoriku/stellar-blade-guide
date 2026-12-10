import * as fs from 'node:fs';
import * as path from 'node:path';

// The specs that ask uvicorn for pages get the last build of client/dist, not live source. Each
// calls this first, so a build that is missing, older than the client's sources, or missing the
// navbar's classes fails them, rather than passing on what it was.

const CLIENT = path.resolve(__dirname, '..', '..', 'client');
const DIST = path.join(CLIENT, 'dist');
// A class only components/navbar/navSections.ts uses: in-place builds have dropped the navbar's
// classes (CLAUDE.md, the Tailwind caveat).
const NAVBAR_CLASS = 'max-h-\\[1000px\\]';
// The build's inputs beside src/ and public/.
const ROOT_INPUTS = ['index.html', 'package.json', 'package-lock.json', 'vite.config.ts', 'tsconfig.json', 'tsconfig.app.json', 'tsconfig.node.json'];

// The newest input, by modification time. public/assets/images is the gitignored masters tree.
function newestInput(): { file: string; mtime: number } {
  let newest = { file: '', mtime: 0 };
  const consider = (file: string) => {
    const { mtimeMs } = fs.statSync(file);
    if (mtimeMs > newest.mtime) newest = { file, mtime: mtimeMs };
  };
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (full !== path.join(CLIENT, 'public', 'assets', 'images')) walk(full);
      } else if (!entry.name.endsWith('.test.ts')) {
        consider(full);
      }
    }
  };
  for (const name of ROOT_INPUTS) {
    const file = path.join(CLIENT, name);
    if (fs.existsSync(file)) consider(file);
  }
  walk(path.join(CLIENT, 'src'));
  walk(path.join(CLIENT, 'public'));
  return newest;
}

/** Why client/dist can't be trusted, or null when it is a complete build of today's sources. */
export function buildProblem(): string | null {
  const index = path.join(DIST, 'index.html');
  if (!fs.existsSync(index)) return 'there is no build';
  if (!fs.readFileSync(index, 'utf-8').includes('<!--seo-->')) return 'its index.html has no <!--seo--> marker';
  const built = fs.statSync(index).mtimeMs;
  const newest = newestInput();
  if (newest.mtime > built) {
    return `${path.relative(CLIENT, newest.file)} changed after the build (${new Date(newest.mtime).toISOString()}, built ${new Date(built).toISOString()})`;
  }
  const sheets = fs.readdirSync(path.join(DIST, 'assets')).filter(name => /^index-.*\.css$/.test(name));
  if (sheets.length !== 1) return `it has ${sheets.length} entry stylesheets`;
  if (!fs.readFileSync(path.join(DIST, 'assets', sheets[0]), 'utf-8').includes(NAVBAR_CLASS)) {
    return `its stylesheet lacks the navbar's classes (${NAVBAR_CLASS})`;
  }
  return null;
}

/** Fails the caller when client/dist isn't a complete build of today's sources, saying what to run. */
export function expectCurrentBuild(): void {
  const problem = buildProblem();
  if (problem) {
    throw new Error(
      `client/dist is out of date: ${problem}. Build it with \`npm run build\` in client/, then check that ` +
      `\`grep -c -F '${NAVBAR_CLASS}' client/dist/assets/index-*.css\` prints 1 (build again if it prints 0).`,
    );
  }
}
