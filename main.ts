// Token Radar, radar-2 (Node 22, standard library only).
//
// The program reads the sealed snapshot from /input/snapshot.json (or --input <file|dir>),
// scores every rankable pre-token protocol with the model in lib/model.ts, writes the ranked
// board to /output/board.json, and copies this repository's dashboard/ and screenshots/ to
// /output. Last, it writes /output/dossier.json with the vendored make.fun library.
//
// The dashboard is a static page, no framework and no network: dashboard/index.html,
// dashboard/app.css and dashboard/app.js read /output/data.js, which this program writes from
// the same board. The board covers the whole watchlist and every rankable pre-token protocol
// below the floor; the live-token protocols are set aside with their market caps.
//
// Outside the grader's container, MAKEFUN_OUTPUT_DIR stands in for /output:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../snapshot.json
//
// The pipeline, in order. (1) Read and validate the snapshot: parseSnapshot refuses anything
// that is not the shape the model scores, so a bad input fails here with an error instead of
// producing a bad board. (2) Score and rank: buildRadar runs the model over every rankable
// pre-token protocol and returns the board plus the dashboard's compact dataset. (3) Gate:
// boardIssue checks the board against the competition's rules (full watchlist coverage, ranks
// 1..N, non-increasing implied values, farm steps within their length limits) and the run
// stops if the board would be refused. (4) Write: board.json and data.js go to /output,
// then dashboard/ and screenshots/ are copied verbatim. (5) Dossier: buildDossier rebuilds
// the dossier from the finished /output and the program writes it last, so the dossier
// always describes exactly what was handed in.
//
// Determinism is a hard requirement, not a nicety: the grader runs this program twice and
// the two runs must produce byte-identical outputs. That is why the model is a pure function
// of the snapshot (no randomness, no wall clock, no network), why ties are broken by slug,
// and why the dossier is rebuilt from the output directory rather than from memory. If you
// change the model, the board changes; if you change the dashboard, only the dashboard copy
// changes; either way, the same input still gives the same bytes.
//
// Sandbox constraints: the program runs with no network, a read-only /input, a writable
// /output, one CPU and 1024 MB of memory, and must finish within 120 seconds. It uses only
// the Node 22 standard library, so there is nothing to install and nothing to fetch. The
// only input is the snapshot; the only outputs are board.json, data.js, dashboard/,
// screenshots/ and dossier.json.

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));

/** The scorer's own caps: the text cap shapes the bytes, the rest refuse. */
const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

/**
 * --name <value> out of the arguments, or the fallback. Both spellings are accepted:
 * --input <path> and --input=<path>. The input defaults to the sealed /input directory
 * the grader mounts, and the output defaults to /output (or MAKEFUN_OUTPUT_DIR outside
 * the container); a snapshot file may also be named directly when it ends in .json.
 */
function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

const inputArg = arg('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`token radar: no snapshot at ${inputFile}: pass --input <snapshot.json|directory> or mount the sealed /input\n`);
  process.exit(2);
}
const out = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const { board, radar } = buildRadar(snapshot);
const issue = boardIssue(board, snapshot);
if (issue !== null) {
  process.stderr.write(`token radar: the model wrote a board the gate refuses: ${issue}\n`);
  process.exit(1);
}

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(out, 'data.js'), dataScript(radar));

/**
 * Copy one directory's regular files into `to`, skipping names that start with a dot.
 * Only regular files are copied (no subdirectories, no symlinks), and the names of the
 * files copied are returned so the run can report what went into /output. A missing
 * source directory copies nothing instead of failing: the screenshot check below is
 * what enforces that screenshots/ holds its three images.
 */
function copyFiles(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from)) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

const dashFiles = copyFiles(join(here, 'dashboard'), join(out, 'dashboard'));
const shots = copyFiles(join(here, 'screenshots'), join(out, 'screenshots'));
if (shots.length < 3) {
  process.stderr.write(`token radar: screenshots/ holds ${shots.length} image${shots.length === 1 ? '' : 's'}: hand in 3, the board, a detail view and a filtered view\n`);
  process.exit(1);
}
for (const name of shots) {
  if (!IMAGE_NAME.test(name)) {
    process.stderr.write(`token radar: screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters\n`);
    process.exit(1);
  }
}

// The dossier is written last: the scorer rebuilds it from this /output and compares bytes.
// Writing it after everything else is what guarantees it describes the finished output
// directory, not a half-built one: board.json, data.js, dashboard/ and screenshots/ are
// all in place before buildDossier reads them, so the dossier and the files it describes
// can never drift apart within a run.
writeFileSync(join(out, 'dossier.json'), buildDossier(out, { text_max_bytes: TEXT_MAX_BYTES, screenshots: SCREENSHOT_CAPS, dashboard: { max_files: 400, max_bytes: 4_194_304 } }));

process.stdout.write(
  `token radar: ${snapshot.protocols.length} protocols, ${snapshot.watchlist.length} on the watchlist, ${board.length} rows scored (${radar.early_size} early, ${radar.live_size} live set aside)\n` +
    `token radar: wrote ${join(out, 'board.json')}, ${join(out, 'data.js')}, ${join(out, 'dashboard')} (${dashFiles.length} files), ${join(out, 'screenshots')} (${shots.length} images) and ${join(out, 'dossier.json')}\n`,
);
