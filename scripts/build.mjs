// Build the DSH client bundle from the React (JSX) source.
//
// DSH resolves `react` as a platform seed word through factory(require), so it
// must stay external — bundling a second React copy breaks the runtime.
//
// The esbuild CLI is invoked via spawnSync(stdio:'inherit'): the JS API spawns
// with piped stdio, which is blocked in the harness sandbox.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..');
const out = path.join(root, 'client.js');
const srcDir = path.join(root, 'src-react');

const PLUGIN_ID = '@local/mst-tira-checkin-usage';

const BANNER = `window.__ModuleLoader__.load({\n  id: '${PLUGIN_ID}',\n  factory(require) {\n    var module = { exports: {} };\n    var exports = module.exports;\n`;
const FOOTER = '\n    return module.exports;\n  },\n});';

/** Locate the native esbuild binary, including a sibling checkout's copy. */
function esbuildBin() {
  const searchRoots = [root, path.join(root, '..', 'mst-workbench')];
  for (const searchRoot of searchRoots) {
    const scope = path.join(searchRoot, 'node_modules', '@esbuild');
    if (!fs.existsSync(scope)) continue;
    for (const dir of fs.readdirSync(scope)) {
      const exe = path.join(scope, dir, process.platform === 'win32' ? 'esbuild.exe' : 'bin/esbuild');
      if (fs.existsSync(exe)) return exe;
    }
    const bin = path.join(searchRoot, 'node_modules', '.bin', process.platform === 'win32' ? 'esbuild.cmd' : 'esbuild');
    if (fs.existsSync(bin)) return bin;
  }
  return path.join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'esbuild.cmd' : 'esbuild');
}

function buildOnce() {
  const result = spawnSync(
    esbuildBin(),
    [
      path.join(srcDir, 'index.tsx'),
      '--bundle',
      '--format=cjs',
      '--platform=browser',
      '--target=es2020',
      '--external:react',
      '--jsx=transform',
      `--banner:js=${BANNER}`,
      `--footer:js=${FOOTER}`,
      `--outfile=${out}`,
      '--log-level=warning',
    ],
    { stdio: 'inherit' },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
  console.log(`Built client.js (${fs.statSync(out).size} bytes) ${new Date().toLocaleTimeString()}`);
}

buildOnce();

if (process.argv.includes('--watch') || process.argv.includes('--dev')) {
  console.log('Watching src-react/ for changes...');
  let timer;
  fs.watch(srcDir, { recursive: true }, () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      try {
        buildOnce();
      } catch (error) {
        console.error('Build failed:', error.message);
      }
    }, 120);
  });
}
