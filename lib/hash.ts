import sharp from 'sharp';

export const HASH_BITS = 128;
const THUMB_SIZE = 400; // long edge of saved thumbnails
const BLANK_STDEV = 4; // near-solid images (all solid color) are excluded

// Auto-rotate & put transparent images on white so logos compare consistently.
const prepare = (input: Buffer) =>
  sharp(input).rotate().flatten({ background: '#ffffff' });

type PixelReader = (x: number, y: number) => number;

async function greyGrid(
  input: Buffer,
  width: number,
  height: number,
): Promise<PixelReader> {
  const { data, info } = await prepare(input)
    .greyscale()
    .resize(width, height, { fit: 'fill' })
    .raw()
    .toBuffer({ resolveWithObject: true });

  return (x, y) => data[(y * width + x) * info.channels];
}

/**
 * Builds a 128-bit diff hash. Also saves a thumbnail for the review page.
 */
export async function analyzeImage(
  input: Buffer,
  thumbPath: string,
): Promise<{ hash: string; blank: boolean }> {
  const [wide, tall, stats] = await Promise.all([
    greyGrid(input, 9, 8),
    greyGrid(input, 8, 9),
    prepare(input).greyscale().stats(),
    prepare(input)
      .resize(THUMB_SIZE, THUMB_SIZE, {
        fit: 'inside',
        withoutEnlargement: true,
      })
      .jpeg({ quality: 80 })
      .toFile(thumbPath),
  ]);

  const bits: boolean[] = [];
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) bits.push(wide(x, y) > wide(x + 1, y));
  }

  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) bits.push(tall(x, y) > tall(x, y + 1));
  }

  return {
    hash: bitsToHex(bits),
    blank: stats.channels[0].stdev < BLANK_STDEV,
  };
}

function bitsToHex(bits: boolean[]): string {
  let hex = '';
  for (let i = 0; i < bits.length; i += 4) {
    const nibble =
      (Number(bits[i]) << 3) |
      (Number(bits[i + 1]) << 2) |
      (Number(bits[i + 2]) << 1) |
      Number(bits[i + 3]);
    hex += nibble.toString(16);
  }
  return hex;
}

export function hexToWords(hex: string): Uint32Array {
  const words = new Uint32Array(HASH_BITS / 32);
  for (let i = 0; i < words.length; i++) {
    words[i] = Number.parseInt(hex.slice(i * 8, i * 8 + 8), 16);
  }
  return words;
}

function popcount32(n: number): number {
  let v = n - ((n >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return Math.imul((v + (v >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}

export function hamming(a: Uint32Array, b: Uint32Array): number {
  let distance = 0;
  for (let i = 0; i < a.length; i++) distance += popcount32(a[i] ^ b[i]);
  return distance;
}
