// Writes the development preview as one self-contained HTML file, which needs no server:
// node scripts/bundle.mjs [out.html]
// CSS and fonts are inlined; the ES modules are joined into one module script, each wrapped in its own scope.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const app = resolve(root, 'app');
const read = (p) => readFileSync(resolve(app, p), 'utf8');
const out = resolve(process.argv[2] || resolve(root, 'dist/nutrition.html'));

let html = read('index.html');

// Styles, in the order index.html lists them.
const cssFiles = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)"[^>]*>/g)];
for (const [tag, href] of cssFiles) {
  const css = read(href).replace(/url\("\.\.\/(fonts\/[^"]+)"\)/g, (_, f) => `url("data:font/woff2;base64,${readFileSync(resolve(app, f)).toString('base64')}")`);
  html = html.replace(tag, () => '');
  html = html.replace('</head>', () => `<style>\n${css}</style>\n</head>`);
}

// Scripts: from the preview's entry, find each module's imports and order them so that a module comes
// after what it imports. The screens are imported by name at run time, so they are listed here.
const importRe = /^import\s+([\s\S]*?)\s+from\s+'(\.[^']+\.js)';?\s*$/gm;
const entry = 'preview/main.js';
const boot = 'app/js/boot.js';
const sources = {};
const source = (path) => (sources[path] ??= readFileSync(resolve(root, path), 'utf8'));
const pathOf = (from, spec) => posix.join(posix.dirname(from), spec);
const list = source(boot).match(/^export const SCREENS = \[([^\]]*)\];/m);
if (!list) throw new Error('boot.js: the list of screens was not found');
const screens = [...list[1].matchAll(/'(\w+)'/g)].map((m) => `app/js/${m[1]}.js`);
const order = [];
const seen = new Set();
const visit = (path) => {
  if (seen.has(path)) return;
  seen.add(path);
  for (const [, , spec] of source(path).matchAll(importRe)) visit(pathOf(path, spec));
  if (path === boot) screens.forEach(visit);
  order.push(path);
};
visit(entry);

function wrap(path) {
  let src = source(path);
  const exported = [];
  src = src.replace(importRe, (_, what, spec) => {
    const from = `__m['${pathOf(path, spec)}']`;
    const star = what.match(/^\*\s+as\s+(\w+)$/);
    if (star) return `const ${star[1]} = ${from};`;
    return `const ${what.replace(/(\w+)\s+as\s+(\w+)/g, '$1: $2')} = ${from};`;
  });
  src = src.replace(/^export\s+(?:async\s+)?(?:const|let|function|class)\s+(\w+)/gm, (m, id) => { exported.push(id); return m.replace(/^export\s+/, ''); });
  if (/^export\s/m.test(src)) throw new Error(`${path}: unsupported export form`);
  if (path === boot) {
    // The screens are already in __m, so the dynamic import and its "is the file there" probe go.
    const optional = /const optional = async[\s\S]*?\n\};\n/;
    if (!optional.test(src)) throw new Error('boot.js: loader not found');
    src = src.replace(optional, () => 'const optional = async (name) => __m[`app/js/${name}.js`] ?? null;\n');
  }
  return `__m['${path}'] = await (async () => {\n${src}\nreturn { ${exported.join(', ')} };\n})();`;
}

const script = `const __m = {};\n${order.map(wrap).join('\n')}`.replace(/<\/script/gi, '<\\/script');
html = html.replace(/<script type="module" src="js\/main.js"><\/script>/, () => `<script type="module">\n${script}\n</script>`);

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, html);
console.log(`${out} ${(Buffer.byteLength(html) / 1024).toFixed(0)} KiB`);
