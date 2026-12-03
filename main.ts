// main.ts — token launch radar entrypoint (Node 22+, no dependencies).
//
// Reads the sealed DefiLlama snapshot, builds the tokenless-protocol board
// ranked by implied launch value, and writes board.json, the dashboard's
// data.js, the dashboard and screenshots, and dossier.json (built with
// the vendored make.fun library) into the output directory.
//
// Layout (make.fun program/v1): the snapshot is read from /input (or
// --input <file|dir> / MAKEFUN_INPUT_DIR), output goes to /output (or
// --output <dir> / MAKEFUN_OUTPUT_DIR). Locally both fall back to
// ./input and ./out beside this file:
//   node main.ts --input input/snapshot.json --output out

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { buildRows, parseSnapshot, validateBoard, type Board } from "./lib/model.ts";
import { buildDossier } from "./vendor/makefun-board.ts";

const here = dirname(fileURLToPath(import.meta.url));

/** --name <value> (or --name=<value>) out of the arguments, else the fallback. */
function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

const inputArg = arg(
  "input",
  process.env.MAKEFUN_INPUT_DIR ?? (existsSync("/input/snapshot.json") ? "/input" : join(here, "input")),
);
const inputFile = inputArg.endsWith(".json") ? inputArg : join(inputArg, "snapshot.json");
if (!existsSync(inputFile)) {
  process.stderr.write(`token-radar: no snapshot at ${inputFile}: pass --input <snapshot.json|directory>\n`);
  process.exit(2);
}
const outputDir = arg(
  "output",
  process.env.MAKEFUN_OUTPUT_DIR ?? (existsSync("/output") ? "/output" : join(here, "out")),
);
const botDir = process.env.MAKEFUN_BOT_DIR ?? here;

function copyFiles(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from)) {
    if (name.startsWith(".")) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

function main(): void {
  const snapshot = parseSnapshot(readFileSync(inputFile, "utf8"));
  const { rows, scanned, tokenless, excludedWrappedOrStaked } = buildRows(snapshot);

  const board: Board = {
    generatedFrom: "input/snapshot.json (sealed DefiLlama protocol snapshot)",
    asOf: snapshot.as_of,
    scanned,
    tokenless,
    excludedWrappedOrStaked,
    totalImpliedValueUsd: rows.reduce((sum, r) => sum + r.impliedValueUsd, 0),
    rows,
  };

  const issues = validateBoard(board, snapshot);
  if (issues.length > 0) {
    process.stderr.write(`token-radar: board validation failed: ${issues.slice(0, 5).join("; ")}\n`);
    process.exit(1);
  }

  mkdirSync(outputDir, { recursive: true });
  writeFileSync(join(outputDir, "board.json"), `${JSON.stringify({ rows })}\n`);

  // Offline dashboard data: embed the board as JS so file:// rendering needs no fetch.
  writeFileSync(join(outputDir, "data.js"), `window.RADAR_DATA = ${JSON.stringify(board)};\n`);

  copyFiles(join(botDir, "dashboard"), join(outputDir, "dashboard"));
  const shots = copyFiles(join(botDir, "screenshots"), join(outputDir, "screenshots"));
  if (shots.length < 3) {
    process.stderr.write(`token-radar: screenshots/ holds ${shots.length} images: hand in 3 (board, detail, filtered)\n`);
    process.exit(1);
  }

  // The dossier is written last: the scorer rebuilds it from this output and compares bytes.
  writeFileSync(
    join(outputDir, "dossier.json"),
    buildDossier(outputDir, {
      text_max_bytes: 65_536,
      screenshots: { max: 4, max_bytes: 524_288 },
      dashboard: { max_files: 400, max_bytes: 4_194_304 },
    }),
  );

  // Deterministic action log (counts only, no clocks).
  console.log(
    `token-radar: scanned=${scanned} tokenless=${tokenless} excluded=${excludedWrappedOrStaked} board=${rows.length} top=${rows[0]?.slug ?? "none"}`,
  );
}

main();
