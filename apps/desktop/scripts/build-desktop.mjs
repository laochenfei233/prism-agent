// Runs `tauri build` for the desktop installers. On Windows, makensis opens
// its inputs without the `\\?\` prefix, so the flattened runtime closure
// drives NSIS input paths into the MAX_PATH limit; the build stages runtime/
// through a short root-of-drive junction and a generated Tauri config overlay
// that maps the junction as the resources source, then removes both. Other
// platforms have no MAX_PATH and build straight through.
// See docs/compose/specs/desktop-packaging-robustness.md.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC_TAURI = join(ROOT, 'src-tauri');
const TARGET = join(SRC_TAURI, 'target');
// Fixed short name at the drive root; junction creation needs no elevation.
const JUNCTION = 'C:\\p-rt';
const OVERLAY = join(SRC_TAURI, 'tauri.bundle.conf.json');
// NSIS resource paths must stay clear of the 260-character MAX_PATH limit so
// a deeper dependency closure cannot break the installer build again.
const MAX_NSIS_PATH = 240;

const win32 = process.platform === 'win32';

function runTauri(args) {
  // The CLI ships as an .cmd shim, which child processes cannot exec directly
  // on Windows (same routing as bundle-runtime.mjs runPnpm).
  execFileSync('cmd.exe', ['/c', 'npx', '--yes', '@tauri-apps/cli@2.12.6', 'build', ...args], {
    stdio: 'inherit',
    cwd: ROOT,
  });
}

// Every generated installer.nsi must keep its File inputs below the limit.
function assertNsisPathBudget() {
  const offenders = [];
  const visit = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.name.endsWith('.nsi')) {
        for (const line of readFileSync(full, 'utf8').split('\n')) {
          if (!line.trimStart().startsWith('File ')) continue;
          const match = /"([^"]+)"/.exec(line);
          if (match && match[1].length > MAX_NSIS_PATH) offenders.push(`${full}: ${match[1].length} chars`);
        }
      }
    }
  };
  visit(TARGET);
  if (offenders.length > 0) {
    throw new Error(`NSIS input paths exceed ${MAX_NSIS_PATH} characters:\n${offenders.join('\n')}`);
  }
  console.log(`[build-desktop] NSIS input paths within ${MAX_NSIS_PATH} characters`);
}

try {
  if (win32) {
    // A leftover junction from a crashed run must not survive this one. A real
    // directory at the reserved path is not ours to delete and fails the
    // removal loudly instead.
    rmSync(JUNCTION, { force: true });
    rmSync(OVERLAY, { force: true });
    execFileSync('cmd.exe', ['/c', 'mklink', '/J', JUNCTION, join(ROOT, 'runtime')], { stdio: 'inherit' });
    if (!existsSync(join(JUNCTION, 'manifest.json'))) {
      throw new Error(`junction ${JUNCTION} does not resolve to ${join(ROOT, 'runtime')}`);
    }
    writeFileSync(OVERLAY, `${JSON.stringify({ bundle: { resources: { 'C:/p-rt': 'runtime' } } }, null, 2)}\n`);
    runTauri(['--config', 'src-tauri/tauri.bundle.conf.json', ...process.argv.slice(2)]);
    assertNsisPathBudget();
  } else {
    runTauri(process.argv.slice(2));
  }
} finally {
  if (win32) {
    rmSync(JUNCTION, { force: true });
    rmSync(OVERLAY, { force: true });
  }
}
