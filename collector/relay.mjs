// Relay: a GitHub-only backstop for GitHub's cron scheduler, which sometimes goes quiet for hours.
// One relay run is always alive. It sleeps until shortly after the next collection slot (at most ~5.5 hours, inside
// the 6-hour job limit), starts a collection if that slot hasn't been collected and none is running, then starts the
// next relay run and exits. A newer relay run cancels the older one (workflow concurrency), so there is only ever one.
// No outside services and no extra secrets: it uses the workflow's own GITHUB_TOKEN, which may dispatch workflows.
import { lastSlot, nextSlot } from './lib/slots.mjs';

export const AFTER_SLOT_MIN = 12;           // let the hourly cron try first (it fires at :17)
export const MAX_SLEEP_MS = 5.5 * 3600e3;   // the job limit is 6 hours
// When to wake next: shortly after the next slot, or after the longest allowed nap if that's sooner.
export function wakeAt(now) {
  const n = nextSlot(now);
  const target = n ? n.at.getTime() + AFTER_SLOT_MIN * 60e3 : now.getTime() + MAX_SLEEP_MS;
  return new Date(Math.min(target, now.getTime() + MAX_SLEEP_MS));
}
// Should a collection start now? Pure, for tests.
export function needsCollect({ now, lastCollected, runs = [] }) {
  const s = lastSlot(now);
  if (!s) return { go: false, why: 'before the first slot today' };
  if ((now - s.at) / 60e3 < AFTER_SLOT_MIN) return { go: false, why: `${s.hour}:00 ET slot just started; giving the schedule a chance` };
  if (lastCollected && lastCollected >= s.at) return { go: false, why: `${s.hour}:00 ET slot already collected` };
  const active = runs.find(r => ['queued', 'in_progress', 'waiting', 'pending', 'requested'].includes(r.status));
  if (active) return { go: false, why: `a collection is already running (${active.html_url})` };
  return { go: true, why: `${s.hour}:00 ET slot not collected and nothing running` };
}

async function main() {
  const env = process.env, repo = env.GITHUB_REPOSITORY, ref = env.GITHUB_REF_NAME || 'main';
  const api = (path, opt = {}) => fetch(`https://api.github.com/repos/${repo}${path}`, { ...opt, headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${env.GH_TOKEN}`, 'x-github-api-version': '2022-11-28', ...(opt.headers || {}) } });
  const check = async () => {
    let lastCollected = null, runs = [];
    try { const r = await api(`/contents/data/jobs.json?ref=${ref}`, { headers: { accept: 'application/vnd.github.raw' } }); lastCollected = new Date(JSON.parse(await r.text()).generated_at); } catch (e) { console.log('relay: could not read data/jobs.json:', e.message); }
    try { runs = (await (await api('/actions/workflows/collect.yml/runs?per_page=10')).json()).workflow_runs || []; } catch (e) { console.log('relay: could not list runs:', e.message); }
    const d = needsCollect({ now: new Date(), lastCollected, runs });
    console.log(`relay ${new Date().toISOString()}: ${d.go ? 'start collection' : 'no action'} - ${d.why}`);
    if (d.go) { const r = await api('/actions/workflows/collect.yml/dispatches', { method: 'POST', body: JSON.stringify({ ref, inputs: { send_digest: 'true' } }) }); console.log(`relay: collection dispatch HTTP ${r.status}`); }
  };
  await check();
  const until = wakeAt(new Date()), ms = until - Date.now();
  console.log(`relay: sleeping ${Math.round(ms / 60e3)} min, until ${until.toISOString()}`);
  await new Promise(r => setTimeout(r, Math.max(0, ms)));
  await check();
  const r = await api('/actions/workflows/relay.yml/dispatches', { method: 'POST', body: JSON.stringify({ ref }) });
  console.log(`relay: next relay dispatch HTTP ${r.status}`);
  if (r.status !== 204) process.exitCode = 1; // a broken chain shows as a failed run (and the hourly schedule restarts it)
}
if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => { console.log('relay error:', e.message); process.exitCode = 1; });
