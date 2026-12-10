// Writes assets/badge-version.svg, the version badge shown at the top of README.md.
// The badge is a plain file in this repo, so the README loads nothing from other sites.
// Run after changing VERSION: node collector/badge.mjs
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { VERSION } from '../assets/shared/core.mjs';

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
// Width of 11px Verdana text, close enough for a label; textLength makes the text fit exactly.
const textWidth = s => Math.round([...s].reduce((w, c) => w + (/[.\s]/.test(c) ? 3.9 : /[il1]/.test(c) ? 4.6 : /[mw]/.test(c) ? 10.4 : 7), 0));

export function badgeSvg(label, value, color = '#2F6FDE') {
  const lw = textWidth(label) + 12, vw = textWidth(value) + 12, w = lw + vw;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="20" role="img" aria-label="${esc(label)}: ${esc(value)}">
<title>${esc(label)}: ${esc(value)}</title>
<clipPath id="r"><rect width="${w}" height="20" rx="3"/></clipPath>
<g clip-path="url(#r)"><rect width="${lw}" height="20" fill="#555"/><rect x="${lw}" width="${vw}" height="20" fill="${color}"/></g>
<g fill="#fff" font-family="Verdana,DejaVu Sans,Geneva,sans-serif" font-size="11" text-anchor="middle">
<text x="${lw / 2}" y="14" textLength="${lw - 12}">${esc(label)}</text>
<text x="${lw + vw / 2}" y="14" textLength="${vw - 12}">${esc(value)}</text>
</g>
</svg>
`;
}

export const versionBadge = () => badgeSvg('version', `v${VERSION}`);

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'badge-version.svg');
  await writeFile(out, versionBadge());
  console.log(`wrote ${out} for v${VERSION}`);
}
