// Read-only. Counts public links on the files in duplicate groups, so you
// can pick test groups that have links. Results are saved to data/public-links.ndjson;
// a rerun (or resumed run) skips files already checked.
// Usage:
//      node --use-system-ca tools/link-census.ts --group 1 [-- 545 ...]
//      node --use-system-ca tools/link-census.ts --all
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../lib/config.ts';
import { fetchJson } from '../lib/http.ts';

interface Link {
  href?: string;
}

interface RelationResponse {
  children?: Link[];
}

interface ReportAsset {
  id: number;
  fileName: string | null;
}

interface Report {
  groups: { group: number; primary: ReportAsset; duplicates: ReportAsset[] }[];
}

interface SavedLinks {
  id: number;
  links: number[];
  checkedAt: string;
}

const SAVE_PATH = join(config.dataDir, 'public-links.ndjson');
const entityId = (href?: string) =>
  Number(href?.match(/\/entities\/(\d+)/)?.[1]);

const report = JSON.parse(
  readFileSync(join(config.reportDir, 'duplicates.json'), 'utf-8'),
) as Report;

const groupNumbers = (config.args.group ?? []).map(Number);
const wanted = config.args.all
  ? report.groups
  : report.groups.filter((g) => groupNumbers.includes(g.group));

if (!wanted.length) {
  console.error(
    'Usage: link-census.ts --group <n> [--group <n> ...]  or  --all',
  );
  process.exit(1);
}

// Results from earlier runs.
const known = new Map<number, number[]>();
if (existsSync(SAVE_PATH)) {
  for (const line of readFileSync(SAVE_PATH, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const saved = JSON.parse(line) as SavedLinks;
      known.set(saved.id, saved.links);
    } catch {
      // half-written lines from interrupted runs are checked again
    }
  }
}

const idsOf = (g: Report['groups'][number]) => [
  g.primary.id,
  ...g.duplicates.map((d) => d.id),
];
const todo = [...new Set(wanted.flatMap(idsOf))].filter((id) => !known.has(id));
console.log(
  `${wanted.length} groups; ${todo.length} files to check (${known.size} checked in earlier runs).`,
);

let stopping = false;
process.on('SIGINT', () => {
  stopping = true;
  console.log('\nStopping after current requests. Run again to continue.');
});

let next = 0;
let done = 0;
let failures = 0;

async function lane(): Promise<void> {
  while (!stopping && next < todo.length) {
    const id = todo[next++];
    try {
      const relation = await fetchJson<RelationResponse>(
        `${config.baseUrl}/api/entities/${id}/relations/AssetToPublicLink`,
      );
      const links = (relation.children ?? [])
        .map((c) => entityId(c.href))
        .filter(Number.isFinite);
      known.set(id, links);
      const saved: SavedLinks = {
        id,
        links,
        checkedAt: new Date().toISOString(),
      };
      appendFileSync(SAVE_PATH, `${JSON.stringify(saved)}\n`);
    } catch (err) {
      failures++;
      console.error(
        `\n  ${id}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    done++;
    if (done % 25 === 0 || done === todo.length) {
      process.stdout.write(`\rChecked ${done}/${todo.length}`);
    }
  }
}

await Promise.all(Array.from({ length: config.concurrency }, lane));

// -- Summary

const rows = wanted.map((g) => {
  const ids = idsOf(g);
  const linkCount = (id: number) => known.get(id)?.length ?? 0;
  return {
    group: g.group,
    files: ids.length,
    filesWithLinks: ids.filter((id) => linkCount(id) > 0).length,
    links: ids.reduce((n, id) => n + linkCount(id), 0),
    keeperLinks: linkCount(g.primary.id),
    unchecked: ids.filter((id) => !known.has(id)).length,
    keeper: g.primary,
    examples: g.duplicates
      .filter((d) => linkCount(d.id) > 0)
      .slice(0, 5)
      .map((d) => d.id),
  };
});

const withLinks = rows
  .filter((r) => r.links > 0)
  .sort((a, b) => b.links - a.links);
console.log(
  `\n\n${withLinks.length} of ${rows.length} groups have public links` +
    (failures
      ? ` (${failures} files could not be checked; run again to retry)`
      : '') +
    '.\n',
);
console.log('group   files  files w/ links  links  keeper links  keeper');
for (const r of config.args.all ? withLinks.slice(0, 30) : rows) {
  console.log(
    `${String(r.group).padStart(5)}  ${String(r.files).padStart(6)}  ${String(r.filesWithLinks).padStart(14)}` +
      `  ${String(r.links).padStart(5)}  ${String(r.keeperLinks).padStart(12)}  #${r.keeper.id} ${r.keeper.fileName ?? ''}` +
      (r.unchecked ? `  (${r.unchecked} unchecked)` : '') +
      (r.examples.length
        ? `\n         duplicates with links: ${r.examples.join(', ')}`
        : ''),
  );
}
