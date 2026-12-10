import { hamming, hexToWords } from './hash.ts';
import type { AssetRecord, DuplicateGroup, HashedRecord } from './types.ts';

type Candidate = HashedRecord & { words: Uint32Array; area: number };

// Highest resolution first, then largest file, then lowest (oldest) ID.
const byQuality = (a: Candidate, b: Candidate) =>
  b.area - a.area || (b.fileSize ?? 0) - (a.fileSize ?? 0) || a.id - b.id;

/**
 * Star clustering: walk images from best to worst quality. Each unclaimed image
 * becomes a group's first item (the suggested keeper) and claims every remaining image
 * within the `threshold` of bits of it. Each match is compared directly to the keeper
 * so groups can't chain into unrelated images
 */
export function findGroups(
  records: Iterable<AssetRecord>,
  threshold: number,
): DuplicateGroup[] {
  const items: Candidate[] = [];
  for (const r of records) {
    if (r.status !== 'hashed' || r.blank) continue;

    items.push({
      ...r,
      words: hexToWords(r.hash),
      area: (r.width ?? 0) * (r.height ?? 0),
    });
  }
  items.sort(byQuality);

  const claimed = new Uint8Array(items.length);
  const groups: DuplicateGroup[] = [];

  for (let i = 0; i < items.length; i++) {
    if (claimed[i]) continue;
    const primary = items[i];
    const matches: DuplicateGroup['matches'] = [];

    for (let j = i + 1; j < items.length; j++) {
      if (claimed[j]) continue;
      const distance = hamming(primary.words, items[j].words);
      if (distance <= threshold) {
        claimed[j] = 1;
        matches.push({ asset: items[j], distance });
      }
    }

    if (matches.length) {
      claimed[i] = 1;
      matches.sort((a, b) => a.distance - b.distance);
      groups.push({ primary, matches });
    }
  }

  return groups.sort(
    (a, b) =>
      b.matches.length - a.matches.length ||
      a.matches[0].distance - b.matches[0].distance,
  );
}
