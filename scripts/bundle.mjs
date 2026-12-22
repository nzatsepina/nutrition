// Writes the prototype as one self-contained HTML file: node scripts/bundle.mjs [out.html]
// CSS and fonts are inlined; the ES modules are joined into one module script, each wrapped in its own scope.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const proto = resolve(root, 'prototype');
const read = (p) => readFileSync(resolve(proto, p), 'utf8');
const out = resolve(process.argv[2] || resolve(root, 'dist/nutrition-prototype.html'));

let html = read('index.html');

// Styles, in the order index.html lists them.
const cssFiles = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)"[^>]*>/g)];
for (const [tag, href] of cssFiles) {
  const css = read(href).replace(/url\("\.\.\/(fonts\/[^"]+)"\)/g, (_, f) => `url("data:font/woff2;base64,${readFileSync(resolve(proto, f)).toString('base64')}")`);
  html = html.replace(tag, () => '');
  html = html.replace('</head>', () => `<style>\n${css}</style>\n</head>`);
}

// Scripts: read each module, find its imports, order them so a module comes after what it imports.
const names = ['data', 'store', 'kit', 'board', 'dish', 'shop', 'kitchen', 'account', 'main'];
const importRe = /^import\s+([\s\S]*?)\s+from\s+'\.\/(\w+)\.js';?\s*$/gm;
const sources = Object.fromEntries(names.map((n) => [n, read(`js/${n}.js`)]));
const deps = (n) => [...sources[n].matchAll(importRe)].map((m) => m[2]);
const order = [];
const visit = (n) => { if (order.includes(n)) return; order.push(n); /* placeholder against cycles */ deps(n).forEach(visit); order.splice(order.indexOf(n), 1); order.push(n); };
names.forEach(visit);

function wrap(name) {
  let src = sources[name];
  const exported = [];
  src = src.replace(importRe, (_, what, from) => {
    const star = what.match(/^\*\s+as\s+(\w+)$/);
    if (star) return `const ${star[1]} = __m.${from};`;
    return `const ${what.replace(/(\w+)\s+as\s+(\w+)/g, '$1: $2')} = __m.${from};`;
  });
  src = src.replace(/^export\s+(?:async\s+)?(?:const|let|function|class)\s+(\w+)/gm, (m, id) => { exported.push(id); return m.replace(/^export\s+/, ''); });
  if (/^export\s/m.test(src)) throw new Error(`${name}.js: unsupported export form`);
  if (name === 'main') {
    // The screens are already in __m, so the dynamic import and its "is the file there" probe go.
    const optional = /const optional = async[\s\S]*?\n\};\n/;
    if (!optional.test(src)) throw new Error('main.js: loader not found');
    src = src.replace(optional, () => 'const optional = async (name) => __m[name] ?? null;\n');
  }
  return `__m.${name} = await (async () => {\n${src}\nreturn { ${exported.join(', ')} };\n})();`;
}

const script = `const __m = {};\n${order.map(wrap).join('\n')}`.replace(/<\/script/gi, '<\\/script');
html = html.replace(/<script type="module" src="js\/main.js"><\/script>/, () => `<script type="module">\n${script}\n</script>`);

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, html);
console.log(`${out} ${(Buffer.byteLength(html) / 1024).toFixed(0)} KiB`);
