// Read-only. Lists sample of public links, the asset it belongs to,
// and whether that asset is in a duplicate group in the latest report.
// Usage: node --use-system-ca tools/sample-public-links.ts [count]
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../lib/config.ts';
import { fetchJson } from '../lib/http.ts';

interface Link {
  href?: string;
}

interface Entity {
  id: number;
  properties?: Record<string, unknown>;
}

interface QueryPage {
  items?: Entity[];
  total_items?: number;
}

interface RelationResponse {
  parent?: Link | null;
  parents?: Link[];
}

interface ReportAsset {
  id: number;
}

interface Report {
  groups: { group: number; primary: ReportAsset; duplicates: ReportAsset[] }[];
}

const count = Number(process.argv[2] ?? 25);

// Map asset ID => 'group N (keeper|duplicate)' from the latest report, if there is one.
const groupOf = new Map<number, string>();
const reportPath = join(config.reportDir, 'duplicates.json');
if (existsSync(reportPath)) {
  const report = JSON.parse(readFileSync(reportPath, 'utf-8')) as Report;
  for (const g of report.groups) {
    groupOf.set(g.primary.id, `group ${g.group} (keeper)`);
    for (const d of g.duplicates)
      groupOf.set(d.id, `group ${g.group} (duplicate)`);
  }
}

const params = new URLSearchParams({
  query: "Definition.Name=='M.PublicLink'",
  take: String(count),
});

const page = await fetchJson<QueryPage>(
  `${config.baseUrl}/api/entities/query?${params}`,
);
console.log(`Public links in the DAM: ${page.total_items ?? 'unknown'}`);
console.log(`Showing ${page.items?.length ?? 0}:\n`);

for (const link of page.items ?? []) {
  const relation = await fetchJson<RelationResponse>(
    `${config.baseUrl}/api/entities/${link.id}/relations/AssetToPublicLink`,
  );

  const parentHref = relation.parent?.href ?? relation.parents?.[0]?.href;
  const assetId = Number(parentHref?.match(/\/entities\/(\d+)/)?.[1]);
  const where = Number.isFinite(assetId)
    ? (groupOf.get(assetId) ?? 'not in a duplicate group')
    : 'no parent asset found';

  console.log(
    `link ${link.id} -> asset ${Number.isFinite(assetId) ? assetId : '?'}  [${where}]  rendition: ${String(link.properties?.Resource ?? '?')}`,
  );
}
