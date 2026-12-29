/**
 * ESLint over all scripts in scripts.json as the browser sees them: one shared global scope, so they
 * are linted concatenated (otherwise every cross-file name would be "undefined").
 *
 * ESLint is not a dependency of the site. Install it once anywhere, then point NODE_PATH at it:
 *   npm i eslint globals            (in any folder, e.g. ../tools)
 *   NODE_PATH=../tools/node_modules node tests/lint.mjs      (Windows: set NODE_PATH=..\tools\node_modules)
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(path.join(process.env.NODE_PATH || process.cwd(), 'noop.js'));
let ESLint, browserGlobals;
try { ({ ESLint } = require('eslint')); } catch {
  console.error('ESLint not found: npm i eslint globals, then set NODE_PATH to that node_modules (see the comment at the top).');
  process.exit(2);
}
try { browserGlobals = require('globals').browser; } catch {
  // Minimal browser global fallback when only eslint is installed globally (CI installs both eslint + globals).
  browserGlobals = Object.fromEntries([
    'window', 'document', 'navigator', 'location', 'history', 'localStorage', 'sessionStorage', 'indexedDB',
    'IDBKeyRange', 'fetch', 'AbortController', 'AbortSignal', 'DOMException', 'File', 'FileReader', 'Blob',
    'FormData', 'URL', 'URLSearchParams', 'Image', 'ImageData', 'HTMLCanvasElement', 'CanvasRenderingContext2D',
    'MediaRecorder', 'MediaStream', 'AudioContext', 'webkitAudioContext', 'DeviceOrientationEvent', 'Event',
    'CustomEvent', 'HTMLElement', 'Element', 'Node', 'NodeList', 'MutationObserver', 'ResizeObserver',
    'IntersectionObserver', 'TextEncoder', 'TextDecoder', 'crypto', 'performance', 'console', 'setTimeout',
    'clearTimeout', 'setInterval', 'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame',
    'queueMicrotask', 'structuredClone', 'atob', 'btoa', 'matchMedia', 'getComputedStyle', 'alert', 'confirm',
    'prompt', 'scrollTo', 'innerWidth', 'innerHeight', 'devicePixelRatio', 'screen', 'CSS', 'Intl', 'self', 'caches'
  ].map(k => [k, 'readonly']));
}

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILES = JSON.parse(readFileSync(path.join(SRC, 'scripts.json'), 'utf8'));
const parts = FILES.map(f => ({ f, text: readFileSync(path.join(SRC, f), 'utf8') }));
const bundle = parts.map(p => p.text).join('\n');

const eslint = new ESLint({
  overrideConfigFile: true,
  overrideConfig: {
    languageOptions: {
      ecmaVersion: 2023, sourceType: 'script',
      // `globals@15` exposes Chrome's experimental `window.ai`, which our top-level `const ai` in js/ai.js shadows.
      globals: { ...browserGlobals, ai: 'off' }
    },
    rules: {
      'no-undef': 'error', 'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none', ignoreRestSiblings: true }],
      eqeqeq: 'error', 'no-var': 'error', 'prefer-const': 'error', 'no-redeclare': 'error', 'no-dupe-keys': 'error',
      'no-unreachable': 'error', 'no-self-assign': 'error', 'no-global-assign': 'error', 'no-implicit-globals': 'off'
    }
  }
});
const [result] = await eslint.lintText(bundle, { filePath: 'bundle.js' });

// Map bundle lines back to the source file and line.
const starts = []; let line = 1;
for (const p of parts) { starts.push({ f: p.f, from: line }); line += p.text.split('\n').length; }
const where = l => { const s = starts.filter(x => x.from <= l).at(-1); return `${s.f}:${l - s.from + 1}`; };

for (const m of result.messages) console.log(`${where(m.line)}  ${m.ruleId || 'parse'}  ${m.message}`);
console.log(result.messages.length ? `${result.messages.length} problem(s)` : 'ESLint: no problems');
process.exit(result.messages.length ? 1 : 0);
