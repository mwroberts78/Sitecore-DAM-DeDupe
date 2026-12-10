import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { AssetRecord, ScanState } from './types.ts';

/**@abstract
 * Crash safe scan state.
 * - assets.ndjson: one JSON line per processed asset, append-only. If asset appears
 *   twice - retried - last line wins.
 * - state.json: scroll.cursor, replaced.
 * - thumbs/<id>.jpg: thumbnails used in review page.
 */
export class Store {
  readonly thumbDir: string;
  readonly records: Map<number, AssetRecord>;
  state: ScanState;
  readonly #statePath: string;
  readonly #recordsPath: string;

  constructor(dir: string) {
    this.thumbDir = join(dir, 'thumbs');
    this.#statePath = join(dir, 'state.json');
    this.#recordsPath = join(dir, 'assets.ndjson');
    mkdirSync(this.thumbDir, { recursive: true });

    this.state = existsSync(this.#statePath)
      ? (JSON.parse(readFileSync(this.#statePath, 'utf-8')) as ScanState)
      : { scrollUrl: null, enumerationComplete: false };
    this.records = this.#loadRecords();
  }

  #loadRecords(): Map<number, AssetRecord> {
    const records = new Map<number, AssetRecord>();
    if (!existsSync(this.#recordsPath)) return records;

    const text = readFileSync(this.#recordsPath, 'utf-8');
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const record = JSON.parse(line) as AssetRecord;
        records.set(record.id, record);
      } catch {
        // Catches half written lines from crash; simply redo that asset
      }
    }
    // make sure next append starts on newline
    if (text.length && !text.endsWith('\n'))
      appendFileSync(this.#recordsPath, '\n');
    return records;
  }

  put(record: AssetRecord): void {
    appendFileSync(this.#recordsPath, `${JSON.stringify(record)}\n`);
    this.records.set(record.id, record);
  }

  saveState(): void {
    const tmp = `${this.#statePath}.tmp`;
    const body: ScanState = {
      ...this.state,
      updatedAt: new Date().toISOString(),
    };
    writeFileSync(tmp, JSON.stringify(body, null, 2));

    // Windows: antivirus/indexer has a tendency to lock new files
    for (let attempt = 1; ; attempt++) {
      try {
        renameSync(tmp, this.#statePath);
        return;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (attempt >= 5 || (code !== 'EPERM' && code !== 'EBUSY')) throw err;
        Atomics.wait(
          new Int32Array(new SharedArrayBuffer(4)),
          0,
          0,
          100 * attempt,
        );
      }
    }
  }

  thumbPath(id: number): string {
    return join(this.thumbDir, `${id}.jpg`);
  }
}
