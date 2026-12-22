// Mounts the app. Each screen file exports mount(ctx) and registers its routes with kit.register();
// a file that is not there yet is skipped so the shell always starts.
import * as kit from './kit.js';

const optional = async (name) => {
  try {
    return await import(`./${name}.js`);
  } catch (err) {
    if (!/Failed to fetch|Importing a module script failed|Cannot find/.test(String(err?.message))) console.error(`${name} failed to load`, err);
    return null;
  }
};

const [store, data] = await Promise.all([optional('store'), optional('data')]);
const ctx = { kit, store, data, shell: kit.shell, hero: kit.shell.hero, sheet: kit.shell.sheet };

for (const name of ['board', 'dish', 'shop', 'kitchen', 'account']) {
  const mod = await optional(name);
  try {
    await mod?.mount?.(ctx);
  } catch (err) {
    console.error(`${name} failed to mount`, err);
  }
}

kit.startRouting();
