// Updates the profile README's featured projects and writes the stats cards.
// Run by .github/workflows/update-profile.yml. Needs Node 20 or later.
//
// Environment:
//   GH_TOKEN        token for the GitHub API
//   PRIVATE_ACCESS  "true" when GH_TOKEN can read the owner's private repos
//   EXTRA_REPOS     optional "owner/repo,owner/repo" list counted in the stats
//                   only (for example client repos), never shown by name

import { readFile, writeFile, mkdir } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const config = JSON.parse(await readFile(new URL('scripts/profile.config.json', root), 'utf8'));
const USER = config.user;
const TOKEN = process.env.GH_TOKEN;
const PRIVATE_ACCESS = process.env.PRIVATE_ACCESS === 'true';
const EXTRA_REPOS = (process.env.EXTRA_REPOS || '').split(',').map((s) => s.trim()).filter(Boolean);
const API = 'https://api.github.com';

async function gh(path) {
  const res = await fetch(API + path, {
    headers: {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'profile-stats',
      ...(TOKEN && { Authorization: `Bearer ${TOKEN}` }),
    },
  });
  return res;
}

async function ghJson(path) {
  const res = await gh(path);
  if (!res.ok) throw new Error(`GitHub API ${res.status} for ${path}`);
  return res.json();
}

async function listOwnRepos() {
  const repos = [];
  for (let page = 1; ; page++) {
    const path = PRIVATE_ACCESS
      ? `/user/repos?affiliation=owner&visibility=all&per_page=100&page=${page}`
      : `/users/${USER}/repos?type=owner&per_page=100&page=${page}`;
    const batch = await ghJson(path);
    repos.push(...batch.filter((r) => r.owner.login.toLowerCase() === USER.toLowerCase()));
    if (batch.length < 100) return repos;
  }
}

// Counts the user's commits on a repo's default branch, using the page count
// of a one-commit-per-page listing. Empty repos answer 409.
async function countCommits(fullName, since) {
  const sinceQuery = since ? `&since=${since}` : '';
  const res = await gh(`/repos/${fullName}/commits?author=${USER}&per_page=1${sinceQuery}`);
  if (res.status === 409 || res.status === 404) return { count: 0, last: null };
  if (!res.ok) throw new Error(`GitHub API ${res.status} for commits of ${fullName}`);
  const items = await res.json();
  if (items.length === 0) return { count: 0, last: null };
  const lastPage = (res.headers.get('link') || '').match(/[?&]page=(\d+)>; rel="last"/);
  return { count: lastPage ? Number(lastPage[1]) : items.length, last: items[0].commit.author.date };
}

async function repoStats(fullName, yearStart) {
  const [all, year, languages] = await Promise.all([
    countCommits(fullName),
    countCommits(fullName, yearStart),
    gh(`/repos/${fullName}/languages`).then((r) => (r.ok ? r.json() : {})),
  ]);
  return { commits: all.count, commitsThisYear: year.count, last: all.last, languages };
}

// ---------- rendering ----------

const xml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);
const cell = (s) => String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ');
const number = (n) => n.toLocaleString('en-US');

const THEME = { bg: '#0d1117', border: '#30363d', text: '#c9d1d9', muted: '#8b949e', accent: '#3FB950' };
const FONT = "'JetBrains Mono','SFMono-Regular',Consolas,'Liberation Mono',monospace";
const LANGUAGE_COLORS = {
  JavaScript: '#f1e05a', TypeScript: '#3178c6', Python: '#3572A5', HTML: '#e34c26', CSS: '#663399',
  SCSS: '#c6538c', PHP: '#4F5D95', C: '#555555', Shell: '#89e051', 'Vim Script': '#199f4b',
  Dockerfile: '#384d54', PowerShell: '#012456', Java: '#b07219', Go: '#00ADD8', Other: '#8b949e',
};

function card(width, height, title, body) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${xml(title)}">
  <rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="6" fill="${THEME.bg}" stroke="${THEME.border}"/>
  <text x="20" y="32" font-family="${FONT}" font-size="14" font-weight="600" fill="${THEME.accent}">${xml(title)}</text>
${body}
</svg>
`;
}

function statsCard(s, updated) {
  const rows = [
    ['Commits this year', number(s.commitsThisYear)],
    ['Total commits', number(s.commits)],
    ['Repositories', `${number(s.repos)} (${number(s.publicRepos)} public)`],
    ['Last active', s.lastActive ? s.lastActive.slice(0, 10) : 'unknown'],
  ];
  const body = rows.map(([label, value], i) => {
    const y = 64 + i * 26;
    return `  <text x="20" y="${y}" font-family="${FONT}" font-size="13" fill="${THEME.muted}">${xml(label)}</text>
  <text x="380" y="${y}" font-family="${FONT}" font-size="13" font-weight="600" fill="${THEME.text}" text-anchor="end">${xml(value)}</text>`;
  }).join('\n');
  const footer = `  <text x="20" y="${64 + rows.length * 26 + 4}" font-family="${FONT}" font-size="10" fill="${THEME.muted}">updated ${xml(updated)}</text>`;
  return card(400, 190, `${USER}@github:~$ stats`, `${body}\n${footer}`);
}

function languagesCard(langs) {
  const barX = 20, barY = 50, barW = 360, barH = 10;
  let x = barX;
  const segments = langs.map((l) => {
    const w = Math.max((l.share / 100) * barW, 0);
    const seg = `  <rect x="${x.toFixed(2)}" y="${barY}" width="${w.toFixed(2)}" height="${barH}" fill="${l.color}"/>`;
    x += w;
    return seg;
  }).join('\n');
  const legend = langs.map((l, i) => {
    const col = i % 2, row = Math.floor(i / 2);
    const lx = 20 + col * 190, ly = 86 + row * 24;
    return `  <circle cx="${lx + 5}" cy="${ly - 4}" r="5" fill="${l.color}"/>
  <text x="${lx + 16}" y="${ly}" font-family="${FONT}" font-size="12" fill="${THEME.text}">${xml(l.name)} <tspan fill="${THEME.muted}">${l.share.toFixed(1)}%</tspan></text>`;
  }).join('\n');
  const clip = `  <clipPath id="bar"><rect x="${barX}" y="${barY}" width="${barW}" height="${barH}" rx="5"/></clipPath>
  <g clip-path="url(#bar)">
${segments}
  </g>`;
  return card(400, 190, 'top languages', `${clip}\n${legend}`);
}

function featuredTable(rows) {
  const lines = ['| Project | What it is |', '| --- | --- |'];
  for (const r of rows) {
    const name = r.url ? `[**${cell(r.name)}**](${r.url})` : `**${cell(r.name)}**${r.private ? ' 🔒' : ''}`;
    lines.push(`| ${name} | ${cell(r.description)} |`);
  }
  return lines.join('\n');
}

function replaceBetween(text, tag, content) {
  const re = new RegExp(`(<!-- ${tag}:START -->)[\\s\\S]*?(<!-- ${tag}:END -->)`);
  if (!re.test(text)) throw new Error(`README is missing the ${tag}:START / ${tag}:END markers`);
  return text.replace(re, (_, start, end) => `${start}\n${content}\n${end}`);
}

// ---------- main ----------

const yearStart = `${new Date().getUTCFullYear()}-01-01T00:00:00Z`;
const own = (await listOwnRepos()).filter((r) => !r.fork);

const stats = new Map();
for (const r of own) stats.set(r.full_name, await repoStats(r.full_name, yearStart));
const extra = [];
for (const name of EXTRA_REPOS) {
  try { extra.push(await repoStats(name, yearStart)); } catch (e) { console.warn(`Skipped an extra repo: ${e.message}`); }
}

const all = [...stats.values(), ...extra];
const totals = {
  commits: all.reduce((n, s) => n + s.commits, 0),
  commitsThisYear: all.reduce((n, s) => n + s.commitsThisYear, 0),
  repos: own.length,
  publicRepos: own.filter((r) => !r.private).length,
  lastActive: all.map((s) => s.last).filter(Boolean).sort().at(-1) || null,
};

const bytes = {};
for (const s of all) for (const [lang, n] of Object.entries(s.languages)) {
  if (!config.languages.ignore.includes(lang)) bytes[lang] = (bytes[lang] || 0) + n;
}
const totalBytes = Object.values(bytes).reduce((a, b) => a + b, 0) || 1;
const sorted = Object.entries(bytes).sort((a, b) => b[1] - a[1]);
const top = sorted.slice(0, config.languages.top);
const rest = sorted.slice(config.languages.top).reduce((n, [, b]) => n + b, 0);
if (rest > 0) top.push(['Other', rest]);
const langs = top.map(([name, b]) => ({ name, share: (b / totalBytes) * 100, color: LANGUAGE_COLORS[name] || LANGUAGE_COLORS.Other }));

const fixedNames = new Set(config.featured.fixed.map((f) => f.name.toLowerCase()));
const excluded = new Set(config.featured.exclude.map((n) => n.toLowerCase()));
const auto = own
  .filter((r) => !excluded.has(r.name.toLowerCase()) && !fixedNames.has(r.name.toLowerCase()) && !r.archived)
  .sort((a, b) => stats.get(b.full_name).commits - stats.get(a.full_name).commits)
  .slice(0, config.featured.autoCount)
  .map((r) => ({
    name: r.name,
    url: r.private ? null : r.html_url,
    private: r.private,
    description: config.descriptions[r.name] || r.description || `${r.language || 'Code'} project`,
  }));

const updated = new Date().toISOString().slice(0, 10);
await mkdir(new URL('assets/', root), { recursive: true });
await writeFile(new URL('assets/stats.svg', root), statsCard(totals, updated));
await writeFile(new URL('assets/languages.svg', root), languagesCard(langs));

const readmeUrl = new URL('README.md', root);
const readme = await readFile(readmeUrl, 'utf8');
await writeFile(readmeUrl, replaceBetween(readme, 'FEATURED', featuredTable([...config.featured.fixed, ...auto])));

console.log(`Repos: ${own.length} own (${totals.publicRepos} public), ${extra.length} extra. Private access: ${PRIVATE_ACCESS}.`);
console.log(`Featured auto rows: ${auto.map((a) => a.name).join(', ') || 'none'}`);
