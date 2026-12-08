// Market trends: a small summary (data/trends.json) built from the market archive on every run, for the Trends page.
// Reads only the archive months that cover the trend window, so the cost stays flat as the archive grows.
// Counting rules, so a reader can trust the direction of a line:
//  - US roles only; a role listed on several boards counts once (duplicate_of rows are skipped).
//  - Weekly "new roles" use same-store counting: only sources Cache Flow already collected before that week began.
//    A jump because a big employer was added is coverage, not market growth, and is left out.
//  - The archive's first week is a backfill of everything open at the time, so it is never a trend point.
//  - The current week is shown as partial and is never compared with full weeks.
//  - A closure means the posting came down (verified scans only); it is not evidence of a hire.
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { parseCsv, weekOf } from './archive.mjs';
import { buildSignals } from './signals.mjs';
import { BUILD_ID } from '../assets/shared/core.mjs';

const VERIFIED = new Set(['complete_scan', 'complete_pass', 'complete_search', '']);
const WEEKS = 12;                  // trend window (full weeks)
const MIN_BASE = 15;               // fewest roles in a comparison period before a change is reported
// "AI in the title": the role itself is about AI. "AI anywhere": title, category, skills or summary mention it.
export const AI_TITLE = /\b(ai|a\.i\.|artificial intelligence|gen ?ai|generative|llms?|large language|machine learning|ml|mlops|agentic|ai agents?|copilot|nlp|deep learning|computer vision)\b/i;
const AI_ANY = /\b(ai|a\.i\.|artificial intelligence|gen ?ai|generative|llms?|large language|machine learning|mlops|agentic|ai agents?|copilot|nlp|deep learning|computer vision|prompt engineering|rag)\b/i;
export const isAiTitle = p => AI_TITLE.test(p.title || '');
export const isAiAny = p => isAiTitle(p) || String(p.categories || '').split('|').includes('ai') || AI_ANY.test(`${p.skills || ''} ${p.summary || ''}`);

const median = a => { const v = a.filter(Number.isFinite).sort((x, y) => x - y); if (!v.length) return null; const m = v.length >> 1; return v.length % 2 ? v[m] : Math.round((v[m - 1] + v[m]) / 2); };
const pct = (a, b) => b ? Math.round((a - b) / b * 1000) / 10 : null;
const share = (a, b) => b ? Math.round(a / b * 1000) / 10 : null;
const addDays = (ymd, n) => { const d = new Date(ymd + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

async function readMonthly(dir, kind, months) {
  const files = await readdir(dir).catch(() => []), rows = [];
  for (const m of months) {
    const f = files.find(x => x === `${m}-${kind}.csv`) || files.find(x => x === `${m}-${kind}.csv.gz`);
    if (!f) continue;
    const buf = await readFile(join(dir, f));
    rows.push(...parseCsv((f.endsWith('.gz') ? gunzipSync(buf) : buf).toString('utf8')));
  }
  return rows;
}
const monthsBack = (nowIso, n) => { const out = [], d = new Date(nowIso); d.setUTCDate(1); for (let i = 0; i < n; i++) { out.unshift(d.toISOString().slice(0, 7)); d.setUTCMonth(d.getUTCMonth() - 1); } return out; };

export function buildTrends({ postings, closed, sources, openJobs = [], registry = null, nowIso }) {
  const firstCollected = new Map(sources.map(s => [s.source_id, s.first_collected]));
  const archiveStart = postings.reduce((m, p) => (p.first_seen && (!m || p.first_seen < m) ? p.first_seen : m), null);
  const backfillWeek = archiveStart ? weekOf(archiveStart) : null;
  const thisWeek = weekOf(nowIso);
  const seen = new Set();
  const keep = postings.filter(p => !p.duplicate_of && p.us !== 'false' && p.first_seen && !seen.has(p.uid) && seen.add(p.uid));
  // Fixed panel: every week in the window counts the same sources, the ones collected before the window's first full
  // week. Sources added later still show in "including new sources", never in the trend line.
  const weeksSeen = [...new Set(keep.map(p => weekOf(p.first_seen)))].filter(w => w && w !== backfillWeek && w !== thisWeek).sort().slice(-WEEKS);
  const panelStart = weeksSeen[0] || thisWeek;
  const sameStore = p => { const fc = firstCollected.get(p.source_id); return !!fc && weekOf(fc) < panelStart; };

  // weekly series (same-store), backfill week dropped, current week marked partial
  const weeks = new Map();
  const W = w => { if (!weeks.has(w)) weeks.set(w, { week: w, new_all: 0, new: 0, ai_title: 0, ai_any: 0, remote: 0, base_n: 0, mins: [], maxs: [], emps: new Set(), closed: 0, days: [] }); return weeks.get(w); };
  const bySector = new Map(), byCat = new Map(), byEmp = new Map();
  const bump = (map, key, w) => { if (!map.has(key)) map.set(key, new Map()); const m = map.get(key); m.set(w, (m.get(w) || 0) + 1); };
  for (const p of keep) {
    const w = weekOf(p.first_seen); if (!w || w === backfillWeek) continue;
    const x = W(w); x.new_all++;
    if (!sameStore(p)) continue;
    x.new++; x.emps.add(p.employer);
    if (isAiTitle(p)) x.ai_title++;
    if (isAiAny(p)) x.ai_any++;
    if (p.remote_us === 'true') x.remote++;
    if (p.pay_kind === 'base' && p.base_min) { x.base_n++; x.mins.push(+p.base_min); x.maxs.push(+(p.base_max || p.base_min)); }
    bump(bySector, p.sector || 'Unknown', w); bump(byEmp, p.employer, w);
    for (const c of (p.categories ? p.categories.split('|') : ['uncategorized'])) bump(byCat, c, w);
  }
  const byUid = new Map(keep.map(p => [p.uid, p]));
  for (const c of closed) {
    const p = byUid.get(c.uid); if (!p || !VERIFIED.has(c.basis || '')) continue;
    const w = weekOf(c.closed_at); if (!w || w === backfillWeek) continue;
    const x = W(w); x.closed++; if (c.days_open !== '') x.days.push(+c.days_open);
  }
  // collection runs per week: every run stamps its new postings with the run's time, so distinct stamps count runs.
  // A week with few runs (missed schedules) undercounts and pushes roles into the next week.
  const runsByWeek = new Map(); for (const p of keep) { const w = weekOf(p.first_seen); if (!runsByWeek.has(w)) runsByWeek.set(w, new Set()); runsByWeek.get(w).add(p.first_seen.slice(0, 16)); }
  const series = [...weeks.values()].sort((a, b) => a.week.localeCompare(b.week)).slice(-(WEEKS + 1)).map(x => ({
    week: x.week, partial: x.week === thisWeek, collection_runs: runsByWeek.get(x.week)?.size || 0, new_roles: x.new, new_incl_new_sources: x.new_all, employers_hiring: x.emps.size,
    ai_title: x.ai_title, ai_title_share: share(x.ai_title, x.new), ai_any: x.ai_any, ai_any_share: share(x.ai_any, x.new),
    remote_share: share(x.remote, x.new), with_base_pay: x.base_n, median_base_min: median(x.mins), median_base_max: median(x.maxs),
    closed_verified: x.closed, median_days_open: median(x.days) }));
  const full = series.filter(s => !s.partial);
  const typicalRuns = median(full.map(s => s.collection_runs)) || 0;
  for (const s of series) s.light_collection = !s.partial && typicalRuns > 0 && s.collection_runs < typicalRuns * 0.6;
  const last = full[full.length - 1] || null, prior = full.slice(-4, -1);
  const avg = (arr, f) => arr.length ? arr.reduce((a, s) => a + f(s), 0) / arr.length : null;
  const index = full.length ? full.map(s => ({ week: s.week, value: full[0].new_roles ? Math.round(s.new_roles / full[0].new_roles * 1000) / 10 : null })) : [];

  // movers: last full week against the average of up to 3 full weeks before it
  const movers = (map, label) => {
    if (!last || !prior.length) return [];
    return [...map.entries()].map(([k, m]) => {
      const now = m.get(last.week) || 0, base = prior.reduce((a, s) => a + (m.get(s.week) || 0), 0) / prior.length;
      return { [label]: k, last_week: now, prior_avg: Math.round(base * 10) / 10, change_pct: base >= MIN_BASE / prior.length || now >= MIN_BASE ? pct(now, base) : null,
        weekly: full.map(s => m.get(s.week) || 0) };
    }).filter(r => r.last_week + r.prior_avg > 0).sort((a, b) => b.last_week - a.last_week);
  };

  // last 30 days vs the 30 before, for pay, skills, AI by sector and top employers (all sources: who is hiring now)
  const nowMs = Date.parse(nowIso), d30 = nowMs - 30 * 864e5, d60 = nowMs - 60 * 864e5;
  const inRange = (p, a, b) => { const t = Date.parse(p.first_seen); return t >= a && t < b && weekOf(p.first_seen) !== backfillWeek; };
  const recent = keep.filter(p => inRange(p, d30, nowMs + 1)), before = keep.filter(p => inRange(p, d60, d30));
  const payBy = list => { const m = new Map(); for (const p of list) if (p.pay_kind === 'base' && p.base_min) for (const c of (p.categories ? p.categories.split('|') : [])) { if (!m.has(c)) m.set(c, { mins: [], maxs: [] }); m.get(c).mins.push(+p.base_min); m.get(c).maxs.push(+(p.base_max || p.base_min)); } return m; };
  const payNow = payBy(recent), payPrev = payBy(before);
  const pay = [...payNow.entries()].filter(([, v]) => v.mins.length >= 10).map(([c, v]) => { const pv = payPrev.get(c);
    return { category: c, roles_with_pay: v.mins.length, median_base_min: median(v.mins), median_base_max: median(v.maxs),
      prior_median_base_min: pv && pv.mins.length >= 10 ? median(pv.mins) : null, change_pct: pv && pv.mins.length >= 10 ? pct(median(v.mins), median(pv.mins)) : null }; })
    .sort((a, b) => b.median_base_min - a.median_base_min);
  const skillCount = list => { const m = new Map(); for (const p of list) for (const s of String(p.skills || '').split('|').filter(Boolean)) m.set(s, (m.get(s) || 0) + 1); return m; };
  const sNow = skillCount(recent), sPrev = skillCount(before);
  const skills = [...sNow.entries()].map(([k, n]) => ({ skill: k, last_30d: n, share: share(n, recent.length), prior_30d: sPrev.get(k) || 0,
    share_change_pts: before.length ? Math.round((n / recent.length - (sPrev.get(k) || 0) / before.length) * 1000) / 10 : null }))
    .filter(r => r.last_30d >= 10).sort((a, b) => b.last_30d - a.last_30d).slice(0, 30);
  const aiSector = new Map(); for (const p of recent) { const k = p.sector || 'Unknown'; if (!aiSector.has(k)) aiSector.set(k, { n: 0, ai: 0, aiT: 0 }); const x = aiSector.get(k); x.n++; if (isAiAny(p)) x.ai++; if (isAiTitle(p)) x.aiT++; }
  const aiPrevSector = new Map(); for (const p of before) { const k = p.sector || 'Unknown'; if (!aiPrevSector.has(k)) aiPrevSector.set(k, { n: 0, ai: 0 }); const x = aiPrevSector.get(k); x.n++; if (isAiAny(p)) x.ai++; }
  const ai_by_sector = [...aiSector.entries()].filter(([, x]) => x.n >= 30).map(([k, x]) => { const pv = aiPrevSector.get(k);
    return { sector: k, roles_30d: x.n, ai_any_share: share(x.ai, x.n), ai_title_share: share(x.aiT, x.n), prior_ai_any_share: pv && pv.n >= 30 ? share(pv.ai, pv.n) : null }; })
    .sort((a, b) => b.ai_any_share - a.ai_any_share);
  const empNow = new Map(); for (const p of recent) empNow.set(p.employer, (empNow.get(p.employer) || 0) + 1);
  const empPrev = new Map(); for (const p of before) empPrev.set(p.employer, (empPrev.get(p.employer) || 0) + 1);
  const sectorOf = new Map(); for (const e of registry?.employers || []) sectorOf.set(e.employer, e.sector);
  const employers = [...empNow.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([k, n]) => ({ employer: k, sector: sectorOf.get(k) || null, new_30d: n, prior_30d: empPrev.get(k) || 0 }));
  const aiTitles = new Map(); for (const p of recent) if (isAiTitle(p)) aiTitles.set(p.employer, (aiTitles.get(p.employer) || 0) + 1);
  const ai_employers = [...aiTitles.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([employer, n]) => ({ employer, sector: sectorOf.get(employer) || null, ai_titled_roles_30d: n }));

  // pace: the week in progress against the last full week at the same point (same sources), so "so far" is comparable
  let pace = null;
  if (last) {
    const startOf = w => Date.parse(w + 'T00:00:00Z'), elapsed = nowMs - startOf(thisWeek);
    let soFar = 0, samePoint = 0;
    for (const p of keep) { if (!sameStore(p)) continue; const w = weekOf(p.first_seen), t = Date.parse(p.first_seen);
      if (w === thisWeek) soFar++; else if (w === last.week && t - startOf(last.week) <= elapsed) samePoint++; }
    pace = { week: thisWeek, so_far: soFar, last_week_same_point: samePoint, change_pct: samePoint >= 50 ? pct(soFar, samePoint) : null, days_elapsed: Math.round(elapsed / 864e5 * 10) / 10 };
  }
  // AI pay premium: median stated base for roles that involve AI against those that don't (last 30 days)
  const payOf = list => { const mins = [], maxs = []; for (const p of list) if (p.pay_kind === 'base' && p.base_min) { mins.push(+p.base_min); maxs.push(+(p.base_max || p.base_min)); } return { n: mins.length, median_base_min: median(mins), median_base_max: median(maxs) }; };
  const aiPay = payOf(recent.filter(isAiAny)), otherPay = payOf(recent.filter(p => !isAiAny(p))), aiTitlePay = payOf(recent.filter(isAiTitle));
  const mid = x => x.median_base_min != null ? (x.median_base_min + x.median_base_max) / 2 : null;
  const ai_pay = aiPay.n >= 30 && otherPay.n >= 30 ? { ai: aiPay, ai_title: aiTitlePay.n >= 30 ? aiTitlePay : null, other: otherPay, premium_pct: pct(mid(aiPay), mid(otherPay)),
    title_premium_pct: aiTitlePay.n >= 30 ? pct(mid(aiTitlePay), mid(otherPay)) : null } : null;
  // AI share by job category (last 30 days)
  const aiCat = new Map(); for (const p of recent) for (const c of (p.categories ? p.categories.split('|') : [])) { if (!aiCat.has(c)) aiCat.set(c, { n: 0, ai: 0 }); const x = aiCat.get(c); x.n++; if (isAiAny(p)) x.ai++; }
  const ai_by_category = [...aiCat.entries()].filter(([, x]) => x.n >= 30).map(([category, x]) => ({ category, roles_30d: x.n, ai_any_share: share(x.ai, x.n) })).sort((a, b) => b.ai_any_share - a.ai_any_share);
  // concentration: how much of the hiring the biggest employers account for
  const sortedEmp = [...empNow.values()].sort((a, b) => b - a);
  const concentration = recent.length ? { roles_30d: recent.length, employers_30d: empNow.size, top10_share: share(sortedEmp.slice(0, 10).reduce((a, n) => a + n, 0), recent.length),
    top50_share: share(sortedEmp.slice(0, 50).reduce((a, n) => a + n, 0), recent.length) } : null;
  // remote: share of new roles that are remote in the US, last full week against the weeks before
  const remote = last ? { last_week: last.remote_share, prior_avg: prior.length ? Math.round(avg(prior, s => s.remote_share || 0) * 10) / 10 : null } : null;

  // employer scorecard: attributes of each big recent hirer (last 30 days, every source) plus open roles now
  const openByEmp = new Map(); for (const j of openJobs) if (j.status !== 'closed' && j.us !== false && !j.dup_of) openByEmp.set(j.employer, (openByEmp.get(j.employer) || 0) + 1);
  const empAgg = new Map();
  for (const p of recent) { if (!empAgg.has(p.employer)) empAgg.set(p.employer, { n: 0, ai: 0, aiT: 0, remote: 0, mins: [], maxs: [], cats: new Map() }); const x = empAgg.get(p.employer);
    x.n++; if (isAiAny(p)) x.ai++; if (isAiTitle(p)) x.aiT++; if (p.remote_us === 'true') x.remote++;
    if (p.pay_kind === 'base' && p.base_min) { x.mins.push(+p.base_min); x.maxs.push(+(p.base_max || p.base_min)); }
    for (const c of (p.categories ? p.categories.split('|') : [])) if (c !== 'other') x.cats.set(c, (x.cats.get(c) || 0) + 1); }
  const empMoves = new Map(movers(byEmp, 'employer').map(r => [r.employer, r]));
  const scorecard = [...empAgg.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 40).map(([k, x]) => { const mv = empMoves.get(k);
    return { employer: k, sector: sectorOf.get(k) || null, new_30d: x.n, open_now: openByEmp.get(k) || 0, ai_any_share: share(x.ai, x.n), ai_title_share: share(x.aiT, x.n), remote_share: share(x.remote, x.n),
      roles_with_pay: x.mins.length, median_base_min: x.mins.length >= 5 ? median(x.mins) : null, median_base_max: x.mins.length >= 5 ? median(x.maxs) : null,
      top_categories: [...x.cats.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([c, n]) => ({ category: c, n })),
      last_week: mv?.last_week ?? null, prior_avg: mv?.prior_avg ?? null, change_pct: mv?.change_pct ?? null }; });
  const employer_movers = [...empMoves.values()].filter(r => r.change_pct != null && (r.last_week >= 20 || r.prior_avg >= 20)).map(r => ({ employer: r.employer, sector: sectorOf.get(r.employer) || null, last_week: r.last_week, prior_avg: r.prior_avg, change_pct: r.change_pct }));
  const empUp = [...employer_movers].sort((a, b) => b.last_week - b.prior_avg - (a.last_week - a.prior_avg)).slice(0, 8);
  const empDown = [...employer_movers].sort((a, b) => a.last_week - a.prior_avg - (b.last_week - b.prior_avg)).filter(r => r.last_week < r.prior_avg).slice(0, 8);

  // open roles right now (the stock), from the current dataset
  const open = openJobs.filter(j => j.status !== 'closed' && j.us !== false && !j.dup_of);
  const stock = (key) => { const m = new Map(); for (const j of open) for (const k of key(j)) m.set(k, (m.get(k) || 0) + 1); return [...m.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => ({ key: k, open: n, share: share(n, open.length) })); };
  const empSector = j => [sectorOf.get(j.employer) || 'Unknown'];
  const openAi = open.filter(j => isAiTitle({ title: j.title })).length;

  // coverage: sources first collected per week (explains jumps in the all-sources line)
  const covByWeek = new Map(); for (const s of sources) { const w = weekOf(s.first_collected); if (w) covByWeek.set(w, (covByWeek.get(w) || 0) + 1); }

  return {
    schema: 1, build: BUILD_ID, generated_at: nowIso, archive_start: archiveStart, backfill_week: backfillWeek, panel_start: panelStart, panel_sources: sources.filter(s => weekOf(s.first_collected) < panelStart).length, full_weeks: full.length,
    method: 'US roles, each counted once across boards. Weekly new roles count one fixed set of sources, those collected before the first week shown, so added coverage is not read as growth. The archive’s first week is a backfill and the current week is partial; neither is compared. Closures are postings that came down on a verified scan, not hires.',
    headline: last ? {
      week: last.week, new_roles: last.new_roles, change_vs_prior_avg_pct: prior.length ? pct(last.new_roles, avg(prior, s => s.new_roles)) : null,
      ai_any_share: last.ai_any_share, ai_any_share_prior_avg: prior.length ? Math.round(avg(prior, s => s.ai_any_share || 0) * 10) / 10 : null,
      ai_title_share: last.ai_title_share, ai_title_share_prior_avg: prior.length ? Math.round(avg(prior, s => s.ai_title_share || 0) * 10) / 10 : null,
      remote_share: last.remote_share, median_base_min: last.median_base_min, median_base_max: last.median_base_max, employers_hiring: last.employers_hiring,
      closed_verified: last.closed_verified, median_days_open: last.median_days_open } : null,
    weekly: series, hiring_index: index,
    sectors: movers(bySector, 'sector'), categories: movers(byCat, 'category'),
    ai_by_sector, ai_by_category, ai_employers, ai_pay, pay_by_category: pay, skills, top_employers: employers, pace, concentration, remote, employer_scorecard: scorecard, employers_up: empUp, employers_down: empDown,
    open_now: { total: open.length, ai_titled: openAi, ai_titled_share: share(openAi, open.length), by_sector: stock(empSector).slice(0, 20),
      by_category: stock(j => (j.functions && j.functions.length ? j.functions : ['uncategorized'])).slice(0, 25), remote_share: share(open.filter(j => j.remote_us).length, open.length) },
    coverage: { sources_collecting: sources.length, added_by_week: [...covByWeek.entries()].sort().slice(-(WEEKS + 2)).map(([week, added]) => ({ week, added })) },
  };
}

export async function writeTrends({ dataDir, nowIso, openJobs, registry }) {
  const dir = join(dataDir, 'archive');
  const months = monthsBack(nowIso, Math.ceil(WEEKS * 7 / 30) + 2);
  const postings = await readMonthly(dir, 'postings', months), closed = await readMonthly(dir, 'closed', months);
  const sources = parseCsv(await readFile(join(dir, 'sources.csv'), 'utf8').catch(() => ''));
  const t = buildTrends({ postings, closed, sources, openJobs, registry, nowIso });
  await writeFile(join(dataDir, 'trends.json'), JSON.stringify(t));
  // signals are a separate file so a problem there never costs the trends page
  let signals = null;
  try { const sg = buildSignals({ postings, closed, openJobs, nowIso }); await writeFile(join(dataDir, 'signals.json'), JSON.stringify(sg)); signals = sg.coverage.dated_in_window; }
  catch (err) { console.error(`signals failed (trends still saved): ${err.message}`); }
  return { weeks: t.full_weeks, postings: postings.length, signals };
}

// `node collector/trends.mjs [dataDir]` rebuilds data/trends.json from the archive and the current dataset
if (import.meta.url === `file://${process.argv[1]}`) {
  const dataDir = process.argv[2] || 'data';
  const idx = JSON.parse(await readFile(join(dataDir, 'jobs.json'), 'utf8'));
  const jobs = idx.shards ? (await Promise.all(idx.shards.map(async f => JSON.parse(await readFile(join(dataDir, '..', f), 'utf8')).jobs))).flat() : idx.jobs || [];
  const registry = JSON.parse(await readFile(join(dataDir, 'sources.json'), 'utf8'));
  const r = await writeTrends({ dataDir, nowIso: process.env.NOW || idx.generated_at || new Date().toISOString(), openJobs: jobs, registry });
  console.log(`trends: ${r.weeks} full week(s) from ${r.postings} archived postings; signals from ${r.signals} dated roles`);
}
