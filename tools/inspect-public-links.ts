// Read-only. Prints an asset's file properties, the names of every relation of the asset
// and the public links exactly as the DAM returns them.
// Usage: node --use-system-ca toos/inspect-public-links.ts <assetId> [<assetId> ...]
import { config } from '../lib/config.ts';
import { fetchJson, HttpError } from '../lib/http.ts';

const RELATION = 'AssetToPublicLink';

interface Link {
  href?: string;
}

interface RelationResponse {
  children?: Link[];
  child?: Link | null;
}

interface Entity {
  id: number;
  properties?: Record<string, unknown>;
  relations?: Record<string, unknown>;
}

// The API sometimes returns links on an internal host; keep the base URL
const onOurHost = (href: string) =>
  `${config.baseUrl}${href.replace(/^https?:\/\\[^/]+/, '')}`;

const ids = process.argv.slice(2);
if (!ids.length || ids.some((id) => !/^\d+$/.test(id))) {
  console.error(
    'Usage: node --use-system-ca toos/inspect-public-links.ts <assetId> [<assetId> ...]',
  );
  process.exit(1);
}

for (const id of ids) {
  const asset = await fetchJson<Entity>(`${config.baseUrl}/api/entities/${id}`);

  console.log(
    `\n=== Asset ${id}: ${String(asset.properties?.FileName ?? '(no file name)')}`,
  );
  console.log(
    'FileProperties:',
    JSON.stringify(asset.properties?.FileProperties ?? null, null, 2),
  );
  console.log('Relations on this asset:');
  console.log(
    `  ${Object.keys(asset.relations ?? {})
      .sort()
      .join('\n  ')}`,
  );

  let relation: RelationResponse;
  try {
    relation = await fetchJson<RelationResponse>(
      `${config.baseUrl}/api/entities/${id}/relations/${RELATION}`,
    );
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) {
      console.log(
        `\nNo relation named ${RELATION} on this asset; check the list above.`,
      );
      continue;
    }
    throw err;
  }

  console.log(`\n${RELATION} (raw):`);
  console.log(JSON.stringify(relation, null, 2));

  const links = [
    ...(relation.children ?? []),
    ...(relation.child ? [relation.child] : []),
  ];
  if (!links.length) console.log('No public links on this asset.');

  for (const link of links) {
    if (!link.href) continue;
    const entity = await fetchJson<Entity>(onOurHost(link.href));
    console.log(`\n--- Public link entity ${entity.id} (raw):`);
    console.log(JSON.stringify(entity, null, 2));
  }
}
