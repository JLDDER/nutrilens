// Production build for NutriLens AI (Windows / macOS / Linux).
//
// Usage: open a terminal in this folder and run:   node build.mjs
// Requires Node.js 18+ (https://nodejs.org). Run it from PowerShell or Command Prompt.
// Tailwind: a standalone CLI in this folder (e.g. tailwindcss-windows-x64.exe, v3.4.17 from
// github.com/tailwindlabs/tailwindcss/releases/tag/v3.4.17) is used if present, otherwise npx.
//
// Source layout                      Output (upload everything inside dist/ to GitHub)
//   index.html   markup              dist/index.html   one file: minified CSS and scripts inlined
//   scripts.json ordered js/* list   dist/images/      key-guide screenshots
//   css/app.css  plain CSS           dist/icons/       favicon and home-screen icon
//   js/*.js      ordered scripts     dist/manifest.webmanifest  "Add to Home Screen" as an app
//   sw.js        PWA service worker  dist/sw.js                 offline shell cache (standard build only)
//   images/, icons/
//
// Steps:
//   1. The <style type="text/tailwindcss"> block in index.html is Tailwind's input, so the
//      component classes live in one place; only classes used in index.html and js/ are compiled.
//   2. Everything between <!-- TAILWIND:BEGIN and <!-- TAILWIND:END --> (Play CDN + that block)
//      is replaced by the compiled CSS.
//   3. <link rel="stylesheet" href="css/…"> and <script src="js/…"> are minified (unless SKIP_MINIFY=1)
//      and inlined in exact scripts.json order (omitting Claude-only scripts in standard builds),
//      stamped with a SHA-256 fingerprint of src/.
import { execSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

/** `node build.mjs --claude` builds the Claude artifact version into dist-claude/: Claude answers through the artifact
 *  runtime on the viewer's own account (window.NUTRILENS_PROVIDER = 'claude'); no key, no home-screen manifest or SW. */
const CLAUDE = process.argv.includes('--claude');
const MINIFY = !process.env.SKIP_MINIFY;
const OUT_DIR = CLAUDE ? 'dist-claude' : 'dist';
const TMP_IN = 'tailwind.in.css';
const TMP_OUT = 'tailwind.out.css';
const COPY_DIRS = ['images', 'icons'];
/** Files served next to index.html as they are (standard build only; never copied to dist-claude/). */
const COPY_FILES = ['manifest.webmanifest', 'sw.js'];
/** Scripts only executed in Claude artifact builds; stripped from the standard GitHub Pages bundle. */
const CLAUDE_ONLY_SCRIPTS = new Set(['js/i18n-claude.js', 'js/cloud.js']);
/** Prompt/data scripts whose template newlines are semantically meaningful and must never be collapsed. */
const PRESERVE_TEMPLATE_WS = new Set(['js/precise.js', 'js/ai.js', 'js/foods.js', 'js/i18n.js', 'js/i18n-claude.js', 'js/fat.js']);
/** A standalone Tailwind or esbuild binary in this folder takes precedence over npx. */
const standalone = fs.readdirSync('.').find(f => /^tailwindcss(-[\w-]+)?(\.exe)?$/i.test(f) && fs.statSync(f).isFile());
const standaloneEsbuild = fs.readdirSync('.').find(f => /^esbuild(-[\w-]+)?(\.exe)?$/i.test(f) && fs.statSync(f).isFile());
const fail = msg => { console.error(`\n✖ ${msg}\n`); process.exit(1); };
const read = file => {
  if (!fs.existsSync(file)) fail(`${file} not found — run build.mjs from the project folder. (找不到 ${file}，請在專案資料夾執行)`);
  return fs.readFileSync(file, 'utf8');
};
/** Replaces `pattern` and fails loudly if the match count is zero or differs from `expected`. */
const replaceRequired = (str, pattern, replacer, label, { expected } = {}) => {
  let count = 0;
  const out = str.replace(pattern, (...args) => {
    count++;
    return typeof replacer === 'function' ? replacer(...args) : replacer;
  });
  if (count === 0) fail(`Required build replacement failed (${label}): pattern not found. (找不到必備標記：${label})`);
  if (expected != null && count !== expected) {
    fail(`Required build replacement mismatch (${label}): expected ${expected}, replaced ${count}.`);
  }
  return out;
};
/** Deterministic SHA-256 over all source inputs so checks.test.mjs can verify minified root/index.html sync offline. */
const computeBuildSha = (scripts, minified) => {
  const h = crypto.createHash('sha256');
  h.update(`minify=${minified ? 1 : 0}\n`);
  for (const file of ['index.html', 'css/app.css', 'scripts.json', ...scripts]) {
    h.update(`\0${file}\0`);
    h.update(read(file));
  }
  return h.digest('hex');
};
/**
 * Safely collapses multi-line HTML indentation inside JS template-literal chunks (never touching JS code,
 * `${...}` expressions, comments, `<pre>`, or `<textarea>`). Assumes minified JS input from esbuild.
 */
function compactHtmlTemplates(code) {
  let out = '', i = 0;
  const n = code.length;
  const collapseChunk = chunk => (/<[a-z][a-z0-9-]*[\s>/]/i.test(chunk) && !/<(?:pre|textarea)\b/i.test(chunk)
    ? chunk.replace(/\r?\n[ \t]+/g, ' ').replace(/>\s+</g, '><')
    : chunk);
  // Stack holds 'expr' for `${...}` brace depth counters inside template literals.
  const tplBraces = [];
  let inTpl = false;
  while (i < n) {
    if (inTpl) {
      const start = i;
      while (i < n) {
        const ch = code[i];
        if (ch === '\\') { i += 2; continue; }
        if (ch === '`') {
          out += collapseChunk(code.slice(start, i)) + '`';
          i++; inTpl = false;
          break;
        }
        if (ch === '$' && code[i + 1] === '{') {
          out += collapseChunk(code.slice(start, i)) + '${';
          i += 2; inTpl = false;
          tplBraces.push(1);
          break;
        }
        i++;
      }
      if (i >= n && inTpl) out += collapseChunk(code.slice(start));
      continue;
    }
    const ch = code[i];
    if (ch === '\'' || ch === '"') {
      const q = ch, s = i++;
      while (i < n) {
        if (code[i] === '\\') { i += 2; continue; }
        if (code[i++] === q) break;
      }
      out += code.slice(s, i);
    } else if (ch === '`') {
      out += '`'; i++; inTpl = true;
    } else if (ch === '{' && tplBraces.length) {
      tplBraces[tplBraces.length - 1]++;
      out += '{'; i++;
    } else if (ch === '}' && tplBraces.length) {
      tplBraces[tplBraces.length - 1]--;
      out += '}'; i++;
      if (tplBraces[tplBraces.length - 1] === 0) {
        tplBraces.pop();
        inTpl = true;
      }
    } else {
      out += ch; i++;
    }
  }
  return out;
}

let html = read('index.html');
const scripts = JSON.parse(read('scripts.json'));
if (!Array.isArray(scripts) || scripts.length === 0) fail('scripts.json must be a non-empty array of js/* paths.');
const activeScripts = CLAUDE ? scripts : scripts.filter(f => !CLAUDE_ONLY_SCRIPTS.has(f));
const buildSha = computeBuildSha(scripts, MINIFY);

// 0. Content-Security-Policy (active in dist/index.html; omitted in dev for Tailwind Play CDN and in --claude for the artifact host)
const cspBlock = /[ \t]*<!-- CSP:BEGIN[\s\S]*?CSP:END -->\r?\n?/g;
const cspMatches = html.match(cspBlock);
if (!cspMatches) fail('CSP:BEGIN / CSP:END markers not found. (找不到 CSP 標記)');
const cspMeta = cspMatches[0].match(/^[ \t]*<meta\s+http-equiv="Content-Security-Policy"[^>]*>/m)?.[0]?.trim();
if (!cspMeta) fail('CSP <meta> tag not found inside CSP markers. (CSP 標記中找不到 meta 標籤)');
html = replaceRequired(html, cspBlock, () => (CLAUDE ? '' : `  ${cspMeta}\n`), 'CSP block', { expected: 1 });
html = replaceRequired(html, /<meta\s+charset="UTF-8"\s*\/?>/i,
  m => `${m}\n  <!-- nutrilens-build-sha256:${buildSha} -->`, 'build fingerprint stamp', { expected: 1 });

// 1–2. Tailwind
const block = /[ \t]*<!-- TAILWIND:BEGIN[\s\S]*?<!-- TAILWIND:END -->\r?\n?/g;
const twMatches = html.match(block);
if (!twMatches) fail('TAILWIND:BEGIN / TAILWIND:END markers not found. (找不到 TAILWIND 標記)');
// Anchored to the start of a line so a mention of the tag inside a comment is never matched.
const components = twMatches[0].match(/^[ \t]*<style type="text\/tailwindcss">([\s\S]*?)<\/style>/m)?.[1] ?? '';
if (/<[a-z!\/]/i.test(components)) fail('The text/tailwindcss style block contains HTML; check the TAILWIND markers. (樣式區塊中混入了 HTML)');

fs.writeFileSync(TMP_IN, `@tailwind base;\n@tailwind components;\n@tailwind utilities;\n${components}\n`);
let css;
try {
  if (!process.env.SKIP_TAILWIND) {
    const cli = standalone ? `"./${standalone}"` : 'npx --yes tailwindcss@3.4.17';
    console.log(`Compiling Tailwind with ${standalone || 'npx'} …`);
    execSync(`${cli} -c tailwind.config.js -i ${TMP_IN} -o ${TMP_OUT} --minify`, { stdio: 'inherit' });
  }
  css = fs.readFileSync(TMP_OUT, 'utf8');
} catch (e) {
  fail(`Tailwind build failed (see the messages above). (Tailwind 編譯失敗，請看上方的錯誤訊息)\n  Command: ${e.cmd || e.message}\n`
    + '  Tip: put tailwindcss-windows-x64.exe (v3.4.17) in this folder to build without npx.');
} finally {
  fs.rmSync(TMP_IN, { force: true });
  if (!process.env.SKIP_TAILWIND) fs.rmSync(TMP_OUT, { force: true });
}
if (/<\/style/i.test(css)) fail('Compiled Tailwind CSS contains "</style", which cannot be inlined.');
html = replaceRequired(html, block, () => `  <style>${css}</style>\n`, 'TAILWIND block', { expected: 1 });

// 3–5. Validate stylesheet & script order, minify once with esbuild (classic script mode preserves all globals), and inline
const cssLinkRe = /<link rel="stylesheet" href="(css\/[^"]+)"\s*\/?>/g;
const cssLinks = [...html.matchAll(cssLinkRe)].map(m => m[1]);
if (!cssLinks.includes('css/app.css')) fail('index.html is missing <link rel="stylesheet" href="css/app.css" />.');
const scriptTagRe = /<script src="(js\/[^"]+)"><\/script>/g;
const htmlScripts = [...html.matchAll(scriptTagRe)].map(m => m[1]);
if (JSON.stringify(htmlScripts) !== JSON.stringify(scripts)) {
  fail(`index.html <script src="js/..."> order does not match scripts.json.\n  index.html:   ${htmlScripts.join(', ')}\n  scripts.json: ${scripts.join(', ')}`);
}
// Validate raw sources first so any missing file or raw </script|</style error surfaces clearly
for (const file of cssLinks) {
  if (/<\/style/i.test(read(file))) fail(`${file} contains "</style", which cannot be inlined.`);
}
for (const file of scripts) {
  if (/<\/script/i.test(read(file))) fail(`${file} contains "</script", which cannot be inlined.`);
}

let tmpMin = null;
const cleanupTmpMin = () => { if (tmpMin) { fs.rmSync(tmpMin, { recursive: true, force: true }); tmpMin = null; } };
try {
  if (MINIFY) {
    tmpMin = fs.mkdtempSync(path.join(os.tmpdir(), 'nutrilens-min-'));
    const esCli = standaloneEsbuild ? `"./${standaloneEsbuild}"` : 'npx --yes esbuild@0.24.2';
    const inputs = [...cssLinks, ...activeScripts].map(f => `"${f}"`).join(' ');
    console.log(`Minifying CSS & ${activeScripts.length} scripts with ${standaloneEsbuild || 'esbuild'} …`);
    execSync(`${esCli} ${inputs} --minify --charset=utf8 --target=es2020 --outbase=. --outdir="${tmpMin}"`, { stdio: 'inherit' });
  }
  const readBuilt = file => fs.readFileSync(tmpMin ? path.join(tmpMin, file) : file, 'utf8');

  html = replaceRequired(html, cssLinkRe, (_, file) => {
    const styles = readBuilt(file);
    if (/<\/style/i.test(styles)) { cleanupTmpMin(); fail(`${file} contains "</style", which cannot be inlined.`); }
    return `<style>\n${styles}</style>`;
  }, 'local stylesheet <link href="css/...">', { expected: cssLinks.length });

  if (CLAUDE) {
    html = replaceRequired(html, /[ \t]*<link rel="manifest"[^>]*>\r?\n?/g, '', 'manifest <link> removal (--claude)', { expected: 1 });
    html = replaceRequired(html, /<\/head>/gi, () => "  <script>window.NUTRILENS_PROVIDER = 'claude';</script>\n</head>",
      'NUTRILENS_PROVIDER injection (--claude)', { expected: 1 });
  }

  if (MINIFY) {
    // Strip HTML comments (preserving the build SHA stamp), collapse indentation and multi-line class whitespace outside protected tags.
    const protectedRe = /(<(?:script|style|textarea|pre)\b[\s\S]*?<\/(?:script|style|textarea|pre)>|<!-- nutrilens-build-sha256:[0-9a-f]{64} -->)/gi;
    html = html.split(protectedRe).map((chunk, idx) => (idx % 2 === 1
      ? chunk
      : chunk.replace(/<!--[\s\S]*?-->/g, '')
        .replace(/class="([^"]*)"/g, (_, cls) => `class="${cls.replace(/\s+/g, ' ').trim()}"`)
        .replace(/^[ \t]+/gm, '')
        .replace(/\n{2,}/g, '\n'))).join('');
  }

  html = replaceRequired(html, scriptTagRe, (_, file) => {
    if (!CLAUDE && CLAUDE_ONLY_SCRIPTS.has(file)) return '';
    let code = readBuilt(file);
    if (MINIFY && !PRESERVE_TEMPLATE_WS.has(file)) {
      const compacted = compactHtmlTemplates(code);
      try { new vm.Script(compacted); code = compacted; } catch { /* keep uncompacted if any regex edge case arises */ }
    }
    if (/<\/script/i.test(code)) { cleanupTmpMin(); fail(`${file} contains "</script", which cannot be inlined.`); }
    return `<script>\n${code}</script>`;
  }, 'local scripts <script src="js/...">', { expected: scripts.length });
} catch (e) {
  cleanupTmpMin();
  if (e?.status || e?.cmd) fail(`Minification failed: ${e.message}`);
  throw e;
} finally {
  cleanupTmpMin();
}

if (/<!--\s*(?:TAILWIND|CSP):(?:BEGIN|END)\b/.test(html)) {
  fail('Unreplaced build markers remain in compiled HTML.');
}

fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.mkdirSync(OUT_DIR);
fs.writeFileSync(path.join(OUT_DIR, 'index.html'), html);
const copiedDirs = COPY_DIRS.filter(dir => fs.existsSync(dir));
for (const dir of copiedDirs) fs.cpSync(dir, path.join(OUT_DIR, dir), { recursive: true });
const copiedFiles = CLAUDE ? [] : COPY_FILES;
for (const file of copiedFiles) {
  if (!fs.existsSync(file)) fail(`Required file missing for standard build: ${file}`);
  fs.copyFileSync(file, path.join(OUT_DIR, file));
}

const kb = f => Math.round(fs.statSync(f).size / 1024);
const extras = [...copiedDirs.map(d => `${d}/`), ...copiedFiles];
console.log(`✔ Done -> ${OUT_DIR}/index.html (${kb(path.join(OUT_DIR, 'index.html'))} KB)${extras.length ? ` + ${extras.join(', ')}` : ''}`);
if (CLAUDE) {
  console.log('  Claude artifact build ready in dist-claude/index.html (no manifest, service worker, or CSP).');
} else {
  console.log('  Upload the CONTENTS of the dist folder to GitHub. (把 dist 資料夾「裡面」的檔案上傳到 GitHub)');
}
