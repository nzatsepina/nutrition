// The household's data from the server.

const TIMEOUT_MS = 20000;
// A stream that drops is usually back at once; only a longer gap shows as offline.
const GRACE_MS = 3000;
const REOPEN_MS = 5000;
// The server sends a beat every 25 seconds, so a minute of silence means the stream is dead.
const QUIET_MS = 60000;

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
  // The server was reached and could not cope.
  if (res.status >= 500) throw failure('failed');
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
    async upload(file, person) {
      const res = await ask('/api/picture', { method: 'POST', headers: { 'Content-Type': file.type, 'For-Person': person }, body: file });
      return (await body(res)).snapshot;
    },
    listen(revision, online) {
      let events;
      let lost = 0;
      let reopen = 0;
      let quiet = 0;
      const gone = () => { lost = 0; online(false); };
      const alive = () => {
        clearTimeout(quiet);
        quiet = setTimeout(() => { open(); revision(); }, QUIET_MS);
      };
      const heard = (e) => {
        alive();
        let data;
        try { data = JSON.parse(e.data); } catch { return; }
        if (Number.isFinite(data?.revision)) revision(data.revision, data.epoch);
      };
      const open = () => {
        clearTimeout(reopen);
        events?.close();
        events = new EventSource('/api/events');
        alive();
        events.onopen = () => {
          clearTimeout(lost);
          lost = 0;
          alive();
          online(true);
        };
        events.onmessage = heard;
        events.addEventListener('beat', alive);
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
        clearTimeout(quiet);
        events.close();
      };
    },
  };
}
