import { existsSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { findGroups } from './lib/cluster.ts';
import { config } from './lib/config.ts';
import { analyzeImage } from './lib/hash.ts';
import {
  fetchBuffer,
  fetchJson,
  getAccessToken,
  HttpError,
  isOutage,
} from './lib/http.ts';
import { writeReport } from './lib/report.ts';
import { Store } from './lib/store.ts';
import type { AssetFields, DamEntity, ScrollPage } from './lib/types.ts';

const IMAGE_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.gif',
  '.tif',
  '.tiff',
  '.bmp',
  '.svg',
]);
const RENDITION_PREFERENCE = ['thumbnail', 'bigthumbnail', 'preview'];
const MAX_ATTEMPTS = 3; // per asset across runs - ignored by --retry-failed
const OUTAGE_LIMIT = 10; // consecutive net/server fails before stopping
const MAX_SCROLL_RESTARTS = 3;

type Downloadable = AssetFields & { thumbUrl: string };
interface WorkItem {
  record: Downloadable;
  attempts: number;
}

const hasThumb = (r: AssetFields): r is Downloadable => r.thumbUrl !== null;
const messageOf = (err: unknown) =>
  err instanceof Error ? err.message : String(err);

// -- Startup
if (config.args.fresh && existsSync(config.dataDir)) {
  const backup = `${config.dataDir}-backup-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  renameSync(config.dataDir, backup);
  console.log(`Moved previous scan data to ${backup}/`);
}

const store = new Store(config.dataDir);

let stopping = false;
let fatalError: Error | null = null;
let consecutiveOutages = 0;
const progress = {
  hashed: [...store.records.values()].filter((r) => r.status === 'hashed')
    .length,
  failedThisRun: 0,
  nonImages: 0,
};

function requestStop(): void {
  if (stopping) process.exit(130); // second Ctrl+C: quit now (saved data is safe)
  stopping = true;
  console.log(
    '\nStopping: finishing in-flight downloads, then saving. Ctrl+C again to quit immediately.',
  );
}

process.on('SIGINT', requestStop);
process.on('SIGTERM', requestStop);

// -- DAM helpers
function firstScrollUrl(): string {
  const params = new URLSearchParams({
    query: "Definition.Name=='M.Asset'",
    members: 'Title,FileName,FileProperties,Renditions',
    take: String(config.pageSize),
  });
  return `${config.baseUrl}/api/entities/scroll?${params}`;
}

// API sometimes will return 'next' links on internal hosts; keep the base URL
const normalizeNextUrl = (href: string) =>
  `${config.baseUrl}${href.replace(/^https?:\/\/[^/]+/, '')}`;

function isImage(entity: DamEntity): string | boolean {
  const name = String(entity.properties?.FileName ?? '').toLowerCase();
  const dot = name.lastIndexOf('.');
  return dot !== -1 && IMAGE_EXTENSIONS.has(name.slice(dot));
}

function pickRendition(entity: DamEntity): string | null {
  const renditions = entity.renditions ?? entity.properties?.Renditions ?? {};
  for (const key of RENDITION_PREFERENCE) {
    const entry = renditions[key];
    const href = Array.isArray(entry) ? entry[0]?.href : entry?.href;
    if (href) return href;
  }
  return null;
}

function toNumber(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function baseFields(r: AssetFields): AssetFields {
  const { id, title, fileName, width, height, fileSize, createdOn, thumbUrl } =
    r;
  return { id, title, fileName, width, height, fileSize, createdOn, thumbUrl };
}

function toRecord(entity: DamEntity): AssetFields {
  const props = entity.properties ?? {};
  const file = props.FileProperties?.properties ?? {};
  const fileName = props.FileName ?? null;
  return {
    id: entity.id,
    title: props.Title || fileName || `Asset ${entity.id}`,
    fileName,
    width: toNumber(file.width),
    height: toNumber(file.height),
    fileSize: toNumber(file.filesize),
    createdOn: entity.created_on ?? null,
    thumbUrl: pickRendition(entity),
  };
}

async function downloadThumbnail(record: Downloadable): Promise<Buffer> {
  try {
    return await fetchBuffer(record.thumbUrl);
  } catch (err) {
    // Rendition links can go stale between runs; ask the DAM for a fresh one one time.
    if (!(err instanceof HttpError) || ![403, 404, 410].includes(err.status))
      throw err;
    const entity = await fetchJson<DamEntity>(
      `${config.baseUrl}/api/entities/${record.id}`,
    );
    const freshUrl = pickRendition(entity);
    if (!freshUrl || freshUrl === record.thumbUrl) throw err;
    record.thumbUrl = freshUrl;
    return fetchBuffer(freshUrl);
  }
}

// -- Work
function printProgress(): void {
  process.stdout.write(
    `\rImages hashed: ${progress.hashed} | failed this run: ${progress.failedThisRun} | non-image assets skipped: ${progress.nonImages}`,
  );
}

// Never throw for a bad asset: record failure and try again later.
async function processAsset({ record, attempts }: WorkItem): Promise<void> {
  try {
    const image = await downloadThumbnail(record);
    const { hash, blank } = await analyzeImage(
      image,
      store.thumbPath(record.id),
    );
    store.put({
      ...record,
      status: 'hashed',
      hash,
      blank,
      attempts: attempts + 1,
    });
    progress.hashed++;
    consecutiveOutages = 0;
  } catch (err) {
    store.put({
      ...record,
      status: 'failed',
      error: messageOf(err).slice(0, 300),
      attempts: attempts + 1,
    });
    progress.failedThisRun++;
    if (!isOutage(err)) {
      consecutiveOutages = 0;
    } else if (++consecutiveOutages >= OUTAGE_LIMIT && !fatalError) {
      fatalError = new Error(
        `${OUTAGE_LIMIT} downloads in a row failed with network/server errors; the DAM or your connection appears to be down.`,
      );
      stopping = true;
    }
  }
  printProgress();
}

async function runPool(
  items: WorkItem[],
  worker: (item: WorkItem) => Promise<void>,
): Promise<void> {
  let next = 0;
  const lane = async () => {
    while (!stopping && next < items.length) await worker(items[next++]);
  };
  await Promise.all(Array.from({ length: config.concurrency }, lane));
}

async function scan(): Promise<void> {
  const { state } = store;
  if (state.enumerationComplete) {
    console.log(
      'DAM listing already complete. Use --fresh to rescan from scratch.',
    );
    return;
  }

  const firstUrl = firstScrollUrl();
  let url: string | null = state.scrollUrl ?? firstUrl;
  let restarts = 0;
  if (state.scrollUrl)
    console.log(`Resuming: ${store.records.size} images already processed.`);

  while (url && !stopping) {
    let page: ScrollPage;
    try {
      page = await fetchJson<ScrollPage>(url);
    } catch (err) {
      const cursorRejected =
        err instanceof HttpError && err.status >= 400 && err.status < 500;
      if (
        !cursorRejected ||
        url === firstUrl ||
        restarts >= MAX_SCROLL_RESTARTS
      )
        throw err;
      // Scroll cursors expire - start a new listing; assets already processed
      // are skipped without downloading - this costs listing calls only.
      restarts++;
      console.log(
        `\nScroll cursor rejected (HTTP ${err.status}). Restarting listing (${restarts}/${MAX_SCROLL_RESTARTS}); processed assets are skipped.`,
      );
      url = firstUrl;
      continue;
    }

    const entities = page.items ?? [];
    const todo: WorkItem[] = [];
    for (const entity of entities) {
      if (!isImage(entity)) {
        progress.nonImages++;
        continue;
      }

      const existing = store.records.get(entity.id);
      if (
        existing &&
        (existing.status !== 'failed' || existing.attempts >= MAX_ATTEMPTS)
      )
        continue;

      const record = toRecord(entity);
      if (!hasThumb(record)) {
        store.put({ ...record, status: 'no-rendition', attempts: 0 });
        continue;
      }
      todo.push({ record, attempts: existing?.attempts ?? 0 });
    }

    await runPool(todo, processAsset);
    if (stopping) break; // keep cursor on this page so unfinished items are redone

    url =
      entities.length && page.next?.href
        ? normalizeNextUrl(page.next.href)
        : null;
    state.scrollUrl = url;
    state.enumerationComplete = !url;
    store.saveState();
    printProgress();
  }
}

async function retryFailed(): Promise<void> {
  const ignoreLimit = config.args['retry-failed'];
  const todo: WorkItem[] = [];
  for (const r of store.records.values()) {
    if (r.status !== 'failed' || (!ignoreLimit && r.attempts >= MAX_ATTEMPTS))
      continue;
    const record = baseFields(r);
    if (hasThumb(record)) todo.push({ record, attempts: r.attempts });
  }
  if (!todo.length || stopping) return;

  console.log(`\nRetrying ${todo.length} failed downloads...`);
  consecutiveOutages = 0;
  await runPool(todo, processAsset);
}

// Reread the DAM listing and update metadata (name, size, dimensions, rendition link) on records already have.
// Keeps hashes; no downloads.
async function refreshMetadata(): Promise<void> {
  let url: string | null = firstScrollUrl();
  let pages = 0;
  let updated = 0;

  while (url && !stopping) {
    const page: ScrollPage = await fetchJson<ScrollPage>(url);
    const entities = page.items ?? [];

    for (const entity of entities) {
      const existing = store.records.get(entity.id);
      if (!existing) continue;
      const fresh = toRecord(entity);
      const merged = {
        ...existing,
        ...fresh,
        thumbUrl: fresh.thumbUrl ?? existing.thumbUrl,
      };
      if (JSON.stringify(merged) !== JSON.stringify(existing)) {
        store.put(merged);
        updated++;
      }
    }

    pages++;
    process.stdout.write(
      `\rPages read: ${pages} | records updated: ${updated}  `,
    );
    url =
      entities.length && page.next?.href
        ? normalizeNextUrl(page.next.href)
        : null;
  }
}

// -- Main
async function main(): Promise<void> {
  let scanError: unknown = null;

  if (!config.args['report-only']) {
    try {
      console.log('Authenticating with Sitecore DAM...');
      await getAccessToken();
      if (config.args['refresh-metadata']) {
        console.log('Refreshing metadata from the DAM (no downloads)...');
        await refreshMetadata();
      } else {
        console.log('Listing assets and hashing images...');
        await scan();
        if (!stopping) await retryFailed();
      }
    } catch (err) {
      scanError = err;
    }
  }

  // Always write the report
  console.log('\nComparing images...');
  const groups = findGroups(store.records.values(), config.threshold);
  const report = writeReport({ store, groups, config });
  const t = report.totals;
  console.log(
    `${t.groups} duplicate groups (${t.possibleDuplicates} possible duplicates) acress ${t.imagesHashed} images.`,
  );
  if (t.failed)
    console.log(
      `${t.failed} images failed to download (listed at the bottom of the report).`,
    );
  console.log(`Review: ${join(config.reportDir, 'index.html')}`);

  const error = scanError ?? fatalError;
  if (error) {
    console.error(`\n${error instanceof Error ? error.stack : String(error)}`);
    console.error('Progress is saved. Run the same command again to resume.');
    process.exitCode = 1;
  } else if (!store.state.enumerationComplete) {
    console.log(
      'Scan not finished: this is a partial report. Run again to continue.',
    );
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
