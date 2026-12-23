// Mounts the app on a source of data. Each screen file exports mount(ctx) and registers its routes
// with kit.register(); a file that is not there yet is skipped so the shell always starts.
import * as kit from './kit.js';
import * as store from './store.js';
import * as data from './data.js';

export const SCREENS = ['board', 'dish', 'dishes', 'shop', 'kitchen', 'account'];
const THEME = { light: 'light', dark: 'dark', system: 'auto' };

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

export async function run(source) {
  const ctx = { kit, store, data, shell: kit.shell, hero: kit.shell.hero, sheet: kit.shell.sheet };

  // A screen that cannot load or mount leaves a quiet row in the sheet, so the pane is never blank.
  const failed = (name) => {
    const { h } = kit;
    ctx.shell.sheet.append(h('div.rows', h('div.row.flush', h('div.row-body', h('div.row-title', `The ${name} screen could not load`), h('div.row-sub', 'Reload the page to try again.')))));
  };

  let appearance = '';
  store.subscribe((state) => {
    const next = state.snapshot.me.settings.appearance;
    if (next === appearance) return;
    appearance = next;
    kit.setTheme(THEME[next] ?? 'auto');
  });
  const actions = {
    expired: { action: { label: 'Reload', onclick: () => location.reload() }, duration: 2 ** 31 - 1 },
    unsaved: { action: { label: 'Retry', onclick: () => store.retry() } },
  };
  store.onNotice(({ kind, message }) => kit.toast(message, actions[kind]));
  const loaded = store.start(source);

  for (const name of SCREENS) {
    const mod = await optional(name);
    if (!mod) { failed(name); continue; }
    try {
      await mod.mount?.(ctx);
    } catch (err) {
      console.error(`${name} failed to mount`, err);
      failed(name);
    }
  }

  // A route names things in the data, so it opens once the first answer is in.
  await loaded;
  kit.startRouting();
  document.documentElement.dataset.mounted = 'true';
}
