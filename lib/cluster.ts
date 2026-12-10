import { hamming, hexToWords } from './hash.ts';
import type { AssetRecord, DuplicateGroup, HashedRecord } from './types.ts';

type Candidate = HashedRecord & { words: Uint32Array; area: number };

export const isWebp = (r: { fileName: string | null }) =>
  /\.webp$/i.test(r.fileName ?? '');

// WebP never becomes the keeper: it sorts after every other format. Within
// each, highest resolution first, then largest file, then lowest (oldest) ID.
// Because every non-WebP image gets its turn as a seed first, a group led by
// a WebP can only contain other WebP files. The report sets such groups
// aside entirely (no keeper), and WebP files are never merged or deleted.
const byQuality = (a: Candidate, b: Candidate) =>
  Number(isWebp(a)) - Number(isWebp(b)) ||
  b.area - a.area ||
  (b.fileSize ?? 0) - (a.fileSize ?? 0) ||
  a.id - b.id;

type Match = { asset: Candidate; distance: number };
/**
 * Safety net for WebP rule. WebP should be sorted last so this would change
 * nothing, but if a WebP ever leads a group that also has other formats, the best
 * non-WebP file becomes the keeper and every distance is re-measured against it.
 * Members no longer within the threshold of the new keeper are left out of the group.
 * Returns null if nothing matches.
 */
function withNonWebpKeeper(
  primary: Candidate,
  matches: Match[],
  threshold: number,
): DuplicateGroup | null {
  if (!isWebp(primary)) return { primary, matches };

  const members = [primary, ...matches.map((m) => m.asset)];
  const keeper = members.filter((m) => !isWebp(m)).sort(byQuality)[0];
  if (!keeper) return { primary, matches }; // all WebP: report sets it aside

  const remeasured = members
    .filter((m) => m !== keeper)
    .map((m) => ({ asset: m, distance: hamming(keeper.words, m.words) }))
    .filter((m) => m.distance <= threshold)
    .sort((a, b) => a.distance - b.distance);

  return remeasured.length ? { primary: keeper, matches: remeasured } : null;
}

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
    const matches: Match[] = [];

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
      const group = withNonWebpKeeper(primary, matches, threshold);
      if (group) groups.push(group);
    }
  }

  return groups.sort(
    (a, b) =>
      b.matches.length - a.matches.length ||
      a.matches[0].distance - b.matches[0].distance,
  );
}
