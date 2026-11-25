/**
 * Minimal PNG reader and writer. Canvas can't write 16-bit greyscale, which
 * is what game engines want for heightmaps, and reading through a canvas
 * would drop 16-bit files to 8 bits.
 */

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

let crcTable: Uint32Array | null = null;

function crc32(bytes: Uint8Array) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function pipe(
  bytes: Uint8Array,
  stream: CompressionStream | DecompressionStream,
) {
  const source = new Blob([bytes as BlobPart]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(source).arrayBuffer());
}

function chunk(type: string, data: Uint8Array) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** PNG colour types: 0 = grey, 2 = RGB, 6 = RGBA. */
export type ColourType = 0 | 2 | 6;

/**
 * Encode a PNG. `data` holds the samples row by row with no padding;
 * 16-bit samples are big-endian.
 */
export async function encodePng(
  data: Uint8Array,
  width: number,
  height: number,
  bitDepth: 8 | 16,
  colourType: ColourType,
): Promise<Blob> {
  const channels = colourType === 0 ? 1 : colourType === 2 ? 3 : 4;
  const stride = width * channels * (bitDepth / 8);
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    // Each row starts with a filter byte; 0 means unfiltered.
    raw.set(data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header[8] = bitDepth;
  header[9] = colourType;
  const compressed = await pipe(raw, new CompressionStream("deflate"));
  return new Blob(
    [
      new Uint8Array(SIGNATURE),
      chunk("IHDR", header),
      chunk("IDAT", compressed),
      chunk("IEND", new Uint8Array(0)),
    ] as BlobPart[],
    { type: "image/png" },
  );
}

export interface GreyImage {
  width: number;
  height: number;
  /** Brightness of each pixel in [0, 1]. */
  values: Float32Array;
  bitDepth: number;
}

/**
 * Decode a PNG to greyscale at full bit depth. Returns null for variants
 * this doesn't handle (interlaced, palette, under 8 bits per sample).
 */
export async function decodePngGrey(
  bytes: Uint8Array,
): Promise<GreyImage | null> {
  for (let i = 0; i < 8; i++) if (bytes[i] !== SIGNATURE[i]) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colourType = 0;
  const parts: Uint8Array[] = [];
  let total = 0;

  for (let pos = 8; pos + 12 <= bytes.length; ) {
    const length = view.getUint32(pos);
    const type = String.fromCharCode(
      bytes[pos + 4],
      bytes[pos + 5],
      bytes[pos + 6],
      bytes[pos + 7],
    );
    const start = pos + 8;
    if (start + length > bytes.length) return null;
    if (type === "IHDR") {
      width = view.getUint32(start);
      height = view.getUint32(start + 4);
      bitDepth = bytes[start + 8];
      colourType = bytes[start + 9];
      if (bytes[start + 12] !== 0) return null;
    } else if (type === "IDAT") {
      parts.push(bytes.subarray(start, start + length));
      total += length;
    } else if (type === "IEND") {
      break;
    }
    pos = start + length + 4;
  }

  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colourType];
  if (!channels || (bitDepth !== 8 && bitDepth !== 16)) return null;
  if (!width || !height || width * height > 8192 * 8192) return null;

  const joined = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  const raw = await pipe(joined, new DecompressionStream("deflate"));
  const sampleBytes = bitDepth / 8;
  const bpp = channels * sampleBytes;
  const stride = width * bpp;
  if (raw.length < (stride + 1) * height) return null;

  // Undo the per-row prediction filters in place.
  const prev = new Uint8Array(stride);
  const values = new Float32Array(width * height);
  const max = bitDepth === 16 ? 65535 : 255;
  const colour = colourType === 2 || colourType === 6;
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? row[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      let predicted = 0;
      if (filter === 1) predicted = a;
      else if (filter === 2) predicted = b;
      else if (filter === 3) predicted = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        predicted = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      row[i] = (row[i] + predicted) & 0xff;
    }
    prev.set(row);
    const sample = (i: number) =>
      sampleBytes === 2 ? (row[i] << 8) | row[i + 1] : row[i];
    for (let x = 0; x < width; x++) {
      const i = x * bpp;
      const v = colour
        ? (sample(i) + sample(i + sampleBytes) + sample(i + sampleBytes * 2)) /
          3
        : sample(i);
      values[y * width + x] = v / max;
    }
  }
  return { width, height, values, bitDepth };
}
