// Mounts the app. Each screen file exports mount(ctx) and registers its routes with kit.register();
// a file that is not there yet is skipped so the shell always starts.
import * as kit from './kit.js';

const optional = async (name) => {
  try {
    return await import(`./${name}.js`);
  } catch (err) {
    // Only a screen file that is not there is skipped; a fault inside one that is there is reported.
    const present = await fetch(new URL(`./${name}.js`, import.meta.url), { method: 'HEAD' }).then((r) => r.ok, () => false);
    if (present) console.error(`${name} failed to load`, err);
    return null;
  }
};

const [store, data] = await Promise.all([optional('store'), optional('data')]);
const ctx = { kit, store, data, shell: kit.shell, hero: kit.shell.hero, sheet: kit.shell.sheet };

// A screen that cannot load or mount leaves a quiet row in the sheet, so the pane is never blank.
const failed = (name) => {
  const { h } = kit;
  ctx.shell.sheet.append(h('div.rows', h('div.row.flush', h('div.row-body', h('div.row-title', `The ${name} screen could not load`), h('div.row-sub', 'Reload the page to try again.')))));
};

for (const name of ['board', 'dish', 'shop', 'kitchen', 'account']) {
  const mod = await optional(name);
  if (!mod) { failed(name); continue; }
  try {
    await mod.mount?.(ctx);
  } catch (err) {
    console.error(`${name} failed to mount`, err);
    failed(name);
  }
}

kit.startRouting();
document.documentElement.dataset.mounted = 'true';
