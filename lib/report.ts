import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { Config } from './config.ts';
import { HASH_BITS } from './hash.ts';
import type { Store } from './store.ts';
import type { AssetFields, DuplicateGroup, FailedRecord } from './types.ts';

const TEMPLATE = new URL('./report-template.html', import.meta.url);

export function writeReport({
  store,
  groups,
  config,
}: {
  store: Store;
  groups: DuplicateGroup[];
  config: Config;
}) {
  const records = [...store.records.values()];
  const failed = records.filter(
    (r): r is FailedRecord => r.status === 'failed',
  );
  const thumbRel = relative(config.reportDir, store.thumbDir).replaceAll(
    '\\',
    '/',
  );

  const asset = (r: AssetFields) => ({
    id: r.id,
    title: r.title,
    fileName: r.fileName,
    width: r.width,
    height: r.height,
    fileSize: r.fileSize,
    createdOn: r.createdOn,
    damUrl: `${config.baseUrl}/en-us/asset/${r.id}`,
    thumb: `${thumbRel}/${r.id}.jpg`,
  });

  const sameFile = (a: AssetFields, b: AssetFields) =>
    a.fileSize != null &&
    a.fileSize === b.fileSize &&
    a.width === b.width &&
    a.height === b.height;

  const report = {
    generatedAt: new Date().toISOString(),
    scanComplete: store.state.enumerationComplete,
    threshold: config.threshold,
    hashBits: HASH_BITS,
    totals: {
      imagesHashed: records.filter((r) => r.status === 'hashed').length,
      blankSkipped: records.filter((r) => r.status === 'hashed' && r.blank)
        .length,
      noRendition: records.filter((r) => r.status === 'no-rendition').length,
      failed: failed.length,
      groups: groups.length,
      possibleDuplicates: groups.reduce((n, g) => n + g.matches.length, 0),
    },
    groups: groups.map((g, i) => ({
      group: i + 1,
      primary: asset(g.primary),
      duplicates: g.matches.map(({ asset: a, distance }) => ({
        ...asset(a),
        distance,
        similarity: Math.round((1 - distance / HASH_BITS) * 100),
        identical: distance === 0 && sameFile(a, g.primary),
      })),
    })),
    failed: failed.map((r) => ({
      id: r.id,
      fileName: r.fileName,
      error: r.error,
    })),
  };

  mkdirSync(config.reportDir, { recursive: true });
  writeFileSync(
    join(config.reportDir, 'duplicates.json'),
    JSON.stringify(report, null, 2),
  );

  // Escape '<' so file names can't break out of script tags
  const embedded = JSON.stringify(report).replaceAll('<', '\\u003c');
  const html = readFileSync(TEMPLATE, 'utf-8').replace(
    '__REPORT_DATA__',
    () => embedded,
  );
  writeFileSync(join(config.reportDir, 'index.html'), html);

  return report;
}
