// Market signals: how what employers ask for is changing, reconstructed from each posting's own publish date.
// Writes data/signals.json for the Signals view on the Trends page.
//
// Why this can look back further than the archive: most job boards report when a posting was first published, so
// a role Cache Flow first saw on Dec 1 may say it went up in September. Grouping every archived posting by that date
// gives a 16-week view on day one.
// What it can and cannot say:
//  - It only sees postings that were still up when Cache Flow first collected them. Roles filled quickly before then
//    are missing, so older weeks hold fewer roles. Raw weekly counts are therefore NOT a hiring trend, and are never
//    shown as one.
//  - The missing roles are not a random sample: entry-level and non-AI roles close faster, so older weeks are left
//    holding more of the hard-to-fill roles. To correct for that, every posting is weighted by how unlikely it was to
//    still be open when Cache Flow first saw it. Those odds come from closures Cache Flow has actually observed,
//    by the role's age and type (AI or not, level). This is a standard survival (life-table) reweighting; it is an
//    estimate, labelled as one, and the uncorrected figures are kept alongside so the size of the correction is visible.
//  - Only trustworthy publish dates are used: "updated" timestamps and "posted 30+ days ago" text are left out.
import { isAiAny, isAiTitle } from './trends.mjs';
import { weekOf } from './archive.mjs';
import { BUILD_ID } from '../assets/shared/core.mjs';

export const SIGNAL_WEEKS = 16;
const EDGE = 4;                         // early and recent periods compared: the first and last 4 weeks
const TOP_SKILLS = 60;
const MIN_CAT = 120;
// Two cohorts that cut across job categories: every security job category, and roles that ask for hands-on security
// research skills (the technical SMEs most exposed to AI doing the finding).
const SEC_CATS = new Set(['seceng', 'secops', 'threat', 'grc']);
const SME_SKILLS = new Set(['Vulnerability research', 'Malware analysis & reverse engineering', 'Threat intelligence', 'Security research', 'Threat hunting', 'Detection engineering', 'Red team / penetration testing', 'Threat actor tracking', 'Digital forensics', 'Incident response']);
export const COHORTS = { _sec: 'All security roles', _sme: 'Hands-on security research skills' };                    // fewest dated roles in the window for a job category to get its own view
// publish-date kinds that mean "first posted"; everything else is left out
const GOOD_KIND = new Set(['first_published', 'published', 'posted_date', 'created', 'posted_ts', 'released', 'json_ld_date_posted', 'start_date']);
// boards whose archived date is always a first-publish date (used for postings that have since closed)
const GOOD_ATS = new Set(['greenhouse', 'ashby', 'lever', 'amazon', 'oracle_hcm', 'phenom', 'eightfold', 'smartrecruiters', 'workable']);

const median = a => { const v = a.filter(Number.isFinite).sort((x, y) => x - y); if (!v.length) return null; const m = v.length >> 1; return v.length % 2 ? v[m] : Math.round((v[m - 1] + v[m]) / 2); };
const addDays = (ymd, n) => { const d = new Date(ymd + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

// words that describe level or filler, not the work, so they never form a "new title language" phrase
const STOP = new Set(('a an and the of for to in on at with by or & - – — , / | ii iii iv i 1 2 3 senior sr staff principal lead junior jr associate head ' +
  'director manager mgr vp vice president chief intern new grad remote hybrid us usa united states team global field north america americas ' +
  'east west central nyc york san francisco seattle austin washington dc ca ny tx').split(' '));
const words = title => String(title || '').toLowerCase().replace(/\(.*?\)/g, ' ').replace(/[^a-z0-9+#&.\s-]/g, ' ').split(/[\s-]+/).map(w => w.replace(/^\.+|\.+$/g, '')).filter(Boolean);
function phrasesOf(title) {
  const w = words(title), out = new Set();
  for (let i = 0; i < w.length; i++) {
    if (!STOP.has(w[i]) && w[i].length > 2 && !/^\d+$/.test(w[i])) out.add(w[i]);
    if (i + 1 < w.length && !STOP.has(w[i]) && !STOP.has(w[i + 1])) out.add(`${w[i]} ${w[i + 1]}`);
  }
  return out;
}

const DAY = 864e5, WK = 7 * DAY, MAX_AGE = 20, MAX_W = 8;
const segOf = p => `${isAiAny(p) ? 'ai' : 'no'}|${+p.seniority === 1 ? 'entry' : +p.seniority >= 4 ? 'lead' : 'mid'}`;
// weekly close rates by age (weeks since published) for each role type, from closures actually observed
export function survivalModel(postings, closed, nowIso) {
  const closedAt = new Map(closed.map(c => [c.uid, Date.parse(c.closed_at)])), now = Date.parse(nowIso), seen = new Set();
  const cell = new Map(), C = k => { if (!cell.has(k)) cell.set(k, { e: 0, c: 0 }); return cell.get(k); };
  for (const p of postings) {
    if (!p.uid || seen.has(p.uid) || !p.posted_at || p.duplicate_of || p.us === 'false') continue; seen.add(p.uid);
    const pub = Date.parse(p.posted_at), fs = Date.parse(p.first_seen); if (!(pub <= fs)) continue;
    const end = Math.min(closedAt.get(p.uid) ?? now, now), segs = [segOf(p), segOf(p).split('|')[0], 'all'];
    for (let t = fs; t < end; t += DAY) { const a = Math.min(MAX_AGE, Math.floor((t - pub) / WK)), d = Math.min(1, (end - t) / DAY); for (const sg of segs) C(`${sg}#${a}`).e += d; }
    if (closedAt.has(p.uid) && closedAt.get(p.uid) <= now) { const a = Math.min(MAX_AGE, Math.floor((end - pub) / WK)); for (const sg of segs) C(`${sg}#${a}`).c++; }
  }
  // weekly hazard per age, falling back to the broader type, then to all roles, when a cell has under 40 role-weeks
  const hz = (seg, a) => { for (const sg of [seg, seg.split('|')[0], 'all']) { const x = cell.get(`${sg}#${a}`); if (x && x.e >= 280) return Math.min(0.9, x.c / x.e * 7); } return 0; };
  const surv = new Map();
  return (p, ageWeeks) => { const seg = segOf(p), k = `${seg}#${ageWeeks}`; if (surv.has(k)) return surv.get(k);
    let S = 1; for (let a = 0; a < Math.min(ageWeeks, MAX_AGE * 2); a++) S *= 1 - hz(seg, Math.min(a, MAX_AGE)); surv.set(k, S); return S; };
}

export function buildSignals({ postings, closed = [], openJobs = [], nowIso }) {
  const S = closed.length ? survivalModel(postings, closed, nowIso) : null;
  const kindOf = new Map(openJobs.map(j => [j.uid, j.posted_kind]));
  const lastFull = addDays(weekOf(nowIso), -7);
  const weeks = Array.from({ length: SIGNAL_WEEKS }, (_, i) => addDays(lastFull, -7 * (SIGNAL_WEEKS - 1 - i)));
  const wIdx = new Map(weeks.map((w, i) => [w, i]));
  const seen = new Set(), rows = [], kinds = {};
  let considered = 0;
  for (const p of postings) {
    if (p.duplicate_of || p.us === 'false' || !p.uid || seen.has(p.uid)) continue;
    seen.add(p.uid); considered++;
    const kind = kindOf.get(p.uid), dated = p.posted_at && (kind ? GOOD_KIND.has(kind) : GOOD_ATS.has(p.ats));
    if (!dated) continue;
    const i = wIdx.get(weekOf(p.posted_at)); if (i == null) continue;
    kinds[kind || `${p.ats} (closed)`] = (kinds[kind || `${p.ats} (closed)`] || 0) + 1;
    const age = Math.max(0, Math.floor((Date.parse(p.first_seen) - Date.parse(p.posted_at)) / WK));
    rows.push({ p, i, w: S ? Math.min(MAX_W, 1 / Math.max(S(p, age), 1 / MAX_W)) : 1 });
  }

  // Some boards only list recent postings (or Cache Flow only started collecting them recently), which would make
  // their roles look like a sudden recent surge. Only boards with dated roles in the window's first weeks count.
  const deep = new Set(rows.filter(r => r.i < EDGE).map(r => r.p.source_id));
  const shallow = new Set(rows.filter(r => !deep.has(r.p.source_id)).map(r => r.p.source_id));
  rows.splice(0, rows.length, ...rows.filter(r => deep.has(r.p.source_id)));

  // the skills to track: the most common across the whole window
  const skCount = new Map();
  for (const { p } of rows) for (const s of String(p.skills || '').split('|')) if (s) skCount.set(s, (skCount.get(s) || 0) + 1);
  const skills = [...skCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, TOP_SKILLS).map(([s]) => s), skIdx = new Map(skills.map((s, i) => [s, i]));

  const blank = () => ({ wn: Array(SIGNAL_WEEKS).fill(0), wai: Array(SIGNAL_WEEKS).fill(0), wait: Array(SIGNAL_WEEKS).fill(0), wentry: Array(SIGNAL_WEEKS).fill(0), wsenior: Array(SIGNAL_WEEKS).fill(0), wremote: Array(SIGNAL_WEEKS).fill(0), n: Array(SIGNAL_WEEKS).fill(0), ai: Array(SIGNAL_WEEKS).fill(0), ait: Array(SIGNAL_WEEKS).fill(0), entry: Array(SIGNAL_WEEKS).fill(0), senior: Array(SIGNAL_WEEKS).fill(0),
    remote: Array(SIGNAL_WEEKS).fill(0), sk: Array.from({ length: SIGNAL_WEEKS }, () => Array(skills.length).fill(0)), mins: Array.from({ length: SIGNAL_WEEKS }, () => []), maxs: Array.from({ length: SIGNAL_WEEKS }, () => []), ph: [new Map(), new Map()], phEmp: new Map() });
  const groups = new Map([['all', blank()]]);
  const G = k => { if (!groups.has(k)) groups.set(k, blank()); return groups.get(k); };
  for (const { p, i, w } of rows) {
    const cats = String(p.categories || '').split('|').filter(c => c && c !== 'other');
    const ai = isAiAny(p), ait = isAiTitle(p), sen = +p.seniority || 0, ph = (i < EDGE || i >= SIGNAL_WEEKS - EDGE) ? phrasesOf(p.title) : null;
    const sk = String(p.skills || '').split('|');
    const extra = [cats.some(c => SEC_CATS.has(c)) && '_sec', sk.some(x => SME_SKILLS.has(x)) && '_sme'].filter(Boolean);
    for (const g of [G('all'), ...cats.map(G), ...extra.map(G)]) {
      g.n[i]++; if (ai) g.ai[i]++; if (ait) g.ait[i]++; if (sen === 1) g.entry[i]++; if (sen >= 4) g.senior[i]++; if (p.remote_us === 'true') g.remote[i]++;
      g.wn[i] += w; if (ai) g.wai[i] += w; if (ait) g.wait[i] += w; if (sen === 1) g.wentry[i] += w; if (sen >= 4) g.wsenior[i] += w; if (p.remote_us === 'true') g.wremote[i] += w;
      for (const s of String(p.skills || '').split('|')) { const k = skIdx.get(s); if (k != null) g.sk[i][k] += w; }
      if (p.pay_kind === 'base' && +p.base_min) { g.mins[i].push(+p.base_min); g.maxs[i].push(+(p.base_max || p.base_min)); }
      if (ph) { const m = g.ph[i < EDGE ? 0 : 1]; for (const x of ph) { m.set(x, (m.get(x) || 0) + w); if (i >= EDGE) { if (!g.phEmp.has(x)) g.phEmp.set(x, new Set()); g.phEmp.get(x).add(p.employer); } } }
    }
  }

  const cats = {};
  for (const [k, g] of groups) {
    const total = g.n.reduce((a, b) => a + b, 0); if (k !== 'all' && total < (k.startsWith('_') ? 60 : MIN_CAT)) continue;
    const nE = g.wn.slice(0, EDGE).reduce((a, b) => a + b, 0), nR = g.wn.slice(-EDGE).reduce((a, b) => a + b, 0);
    // title language that is new or growing: rate per 1,000 roles in the recent 4 weeks against the first 4
    const minRecent = k === 'all' ? 25 : 6;
    const minEmp = k === 'all' ? 8 : 3;   // a phrase one employer uses a lot is that employer's habit, not a market signal
    const phrases = nE && nR ? [...g.ph[1].entries()].filter(([x, c]) => c >= minRecent && (g.phEmp.get(x)?.size || 0) >= minEmp).map(([phrase, c]) => {
      const e = g.ph[0].get(phrase) || 0; return { phrase, early: Math.round(e), recent: Math.round(c), early_per_k: Math.round(e / nE * 10000) / 10, recent_per_k: Math.round(c / nR * 10000) / 10, employers: g.phEmp.get(phrase).size };
    }).map(r => ({ ...r, change_per_k: Math.round((r.recent_per_k - r.early_per_k) * 10) / 10 })).filter(r => r.change_per_k > 0).sort((a, b) => b.change_per_k - a.change_per_k).slice(0, 15) : [];
    const r1 = a => a.map(v => Math.round(v * 10) / 10);
    cats[k] = { total, n: g.n, est: r1(g.wn), ai: r1(g.wai), ai_title: r1(g.wait), entry: r1(g.wentry), senior: r1(g.wsenior), remote: r1(g.wremote), skills: g.sk.map(r1),
      raw: { ai: g.ai, ai_title: g.ait, entry: g.entry, senior: g.senior },
      pay_n: g.mins.map(a => a.length), base_min: g.mins.map(a => a.length >= 8 ? median(a) : null), base_max: g.maxs.map(a => a.length >= 8 ? median(a) : null), phrases };
  }
  return {
    schema: 1, build: BUILD_ID, generated_at: nowIso, weeks, edge_weeks: EDGE, skills, cohorts: COHORTS,
    coverage: { postings_considered: considered, dated_in_window: rows.length, by_date_kind: kinds, closures_used: closed.length, reweighted: !!S, boards_used: deep.size, boards_left_out: shallow.size },
    method: `Each role is placed in the week its employer first published it, using the publish date the job board reports. ` +
      `Postings with only an "updated" date or a vague "posted 30+ days ago" are left out. Weekly counts fall off in older weeks because roles that ` +
      `closed before Cache Flow began collecting are missing. Because entry-level and non-AI roles close faster, the roles left from older weeks ` +
      `lean toward hard-to-fill ones, so each role is weighted by how unlikely it was to still be open when first collected, using closure rates ` +
      `Cache Flow has observed for roles of the same age and type. Shares and estimated volumes use those weights; uncorrected figures are kept for comparison. ` +
      `Early and recent compare the first ${EDGE} and last ${EDGE} weeks of the ${SIGNAL_WEEKS}-week window.`,
    cats,
  };
}
