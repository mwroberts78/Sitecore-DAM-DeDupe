import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { isWebp } from './cluster.ts';
import type { Config } from './config.ts';
import { HASH_BITS } from './hash.ts';
import type { Store } from './store.ts';
import type { AssetFields, DuplicateGroup, FailedRecord } from './types.ts';

const TEMPLATE = new URL('./report-template.html', import.meta.url);

const csvCell = (value: unknown) =>
  `"${String(value ?? '').replaceAll('"', '""')}"`;

// Leading BOM so Excel reads non-ASCII file names correctly.
const toCsv = (rows: unknown[][]) =>
  `\uFEFF${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;

const dims = (a: { width: number | null; height: number | null }) =>
  a.width && a.height ? `${a.width}x${a.height}` : '';

const similarity = (distance: number) =>
  Math.round((1 - distance / HASH_BITS) * 100);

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

  type ReportAsset = ReturnType<typeof asset>;

  type ReviewDuplicate = ReportAsset & {
    distance: number;
    similarity: number;
    identical: boolean;
  };

  type SetAsideWebp = ReportAsset & {
    group: number;
    similarity: number | null;
    keeper: ReportAsset | null;
  };

  const reviewGroups: {
    group: number;
    primary: ReportAsset;
    setAsideCount: number;
    duplicates: ReviewDuplicate[];
  }[] = [];

  const setAside: SetAsideWebp[] = [];

  for (const [index, g] of groups.entries()) {
    const group = index + 1;

    // cluster.ts guarantees a WebP keeper only when every file in the group
    // is WebP: set them all aside, with no keeper.
    if (isWebp(g.primary)) {
      for (const a of [g.primary, ...g.matches.map((m) => m.asset)]) {
        setAside.push({ ...asset(a), group, similarity: null, keeper: null });
      }
      continue;
    }

    const keeper = asset(g.primary);
    const webp = g.matches.filter((m) => isWebp(m.asset));
    const others = g.matches.filter((m) => !isWebp(m.asset));

    for (const m of webp) {
      setAside.push({
        ...asset(m.asset),
        group,
        similarity: similarity(m.distance),
        keeper,
      });
    }

    // Groups with only WebP duplicates have nothing to merge, so they are
    // left off review page(their WebP files are still set aside).
    if (others.length) {
      reviewGroups.push({
        group,
        primary: keeper,
        setAsideCount: webp.length,
        duplicates: others.map(({ asset: a, distance }) => ({
          ...asset(a),
          distance,
          similarity: similarity(distance),
          identical: distance === 0 && sameFile(a, g.primary),
        })),
      });
    }
  }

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
      groups: reviewGroups.length,
      possibleDuplicates: reviewGroups.reduce(
        (n, g) => n + g.duplicates.length,
        0,
      ),
      webpSetAside: setAside.length,
    },
    groups: reviewGroups,
    setAside,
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

  writeFileSync(
    join(config.reportDir, 'webp-set-aside.csv'),
    toCsv([
      [
        'webp_id',
        'webp_file',
        'webp_dimensions',
        'webp_bytes',
        'similarity_to_keeper',
        'keeper_id',
        'keeper_file',
        'keeper_dimensions',
        'group',
        'webp_dam_url',
        'keeper_dam_url',
        'note',
      ],
      ...setAside.map((w) => [
        w.id,
        w.fileName,
        dims(w),
        w.fileSize,
        w.similarity == null ? '' : `${w.similarity}%`,
        w.keeper?.id,
        w.keeper?.fileName,
        w.keeper ? dims(w.keeper) : '',
        w.group,
        w.damUrl,
        w.keeper?.damUrl,
        w.keeper ? '' : 'Only matches other WebP files; no non-WebP keeper',
      ]),
    ]),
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
