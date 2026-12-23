// The household's data from the server.

const TIMEOUT_MS = 20000;
// A stream that drops is usually back at once; only a longer gap shows as offline.
const GRACE_MS = 3000;
const REOPEN_MS = 5000;

const failure = (kind, more) => Object.assign(new Error(kind), { kind, ...more });

async function ask(path, init) {
  let res;
  try {
    res = await fetch(path, { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS), ...init });
  } catch {
    throw failure('unreachable');
  }
  // A sign-in that ran out answers with a move to the sign-in page, or with a refusal.
  if (res.type === 'opaqueredirect' || res.status === 401 || res.status === 403) throw failure('expired');
  if ([400, 409, 413].includes(res.status)) {
    const { code, snapshot } = await res.json().catch(() => ({}));
    throw failure('refused', { code, snapshot });
  }
  if (!res.ok) throw failure('unreachable');
  return res;
}

// A page where JSON belongs is the sign-in's. An answer cut off half way is as good as none.
async function body(res) {
  if (!res.headers.get('Content-Type')?.includes('json')) throw failure('expired');
  return res.json().catch(() => { throw failure('unreachable'); });
}

export function apiSource() {
  return {
    async load() {
      return body(await ask('/api/state', { headers: { 'Nutrition-Time-Zone': Intl.DateTimeFormat().resolvedOptions().timeZone } }));
    },
    async send(command) {
      const res = await ask('/api/commands', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command) });
      return (await body(res)).snapshot;
    },
    async upload(file) {
      const res = await ask('/api/picture', { method: 'POST', headers: { 'Content-Type': file.type }, body: file });
      return (await body(res)).snapshot;
    },
    listen(revision, online) {
      let events;
      let lost = 0;
      let reopen = 0;
      const gone = () => { lost = 0; online(false); };
      const heard = (e) => {
        const n = Number(e.data);
        if (Number.isFinite(n)) return revision(n);
        try { revision(JSON.parse(e.data).revision); } catch { /* not a revision */ }
      };
      const open = () => {
        events = new EventSource('/api/events');
        events.onopen = () => {
          clearTimeout(lost);
          lost = 0;
          online(true);
        };
        events.onmessage = heard;
        events.addEventListener('revision', heard);
        events.onerror = () => {
          lost ||= setTimeout(gone, GRACE_MS);
          // Closed for good, as after a refusal: the browser will not try again by itself.
          if (events.readyState === EventSource.CLOSED) reopen = setTimeout(open, REOPEN_MS);
        };
      };
      open();
      return () => {
        clearTimeout(lost);
        clearTimeout(reopen);
        events.close();
      };
    },
  };
}
