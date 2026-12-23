import type { ProjectData, SourceClass } from './schema.js';

const TAG = 'site-layout-v1';

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function utf8(value: string): Uint8Array {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(++i);
      if (!(next >= 0xdc00 && next <= 0xdfff)) throw new Error('站点布局包含未配对的 UTF-16 代理项');
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      throw new Error('站点布局包含未配对的 UTF-16 代理项');
    }
  }
  return new TextEncoder().encode(value);
}

function frame(output: number[], value: string): void {
  const bytes = utf8(value);
  const length = bytes.length;
  output.push((length >>> 24) & 0xff, (length >>> 16) & 0xff, (length >>> 8) & 0xff, length & 0xff);
  for (const byte of bytes) output.push(byte);
}

function addInt(output: number[], value: number): void {
  output.push((value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff);
}

function sha256(data: Uint8Array): Uint8Array {
  const constants = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  const paddedLength = ((data.length + 9 + 63) >>> 6) << 6;
  const padded = new Uint8Array(paddedLength);
  padded.set(data);
  padded[data.length] = 0x80;
  const bitLength = data.length * 8;
  padded[padded.length - 4] = (bitLength >>> 24) & 0xff;
  padded[padded.length - 3] = (bitLength >>> 16) & 0xff;
  padded[padded.length - 2] = (bitLength >>> 8) & 0xff;
  padded[padded.length - 1] = bitLength & 0xff;
  let a = 0x6a09e667, b = 0xbb67ae85, c = 0x3c6ef372, d = 0xa54ff53a;
  let e = 0x510e527f, f = 0x9b05688c, g = 0x1f83d9ab, h = 0x5be0cd19;
  const words = new Uint32Array(64);
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i++) {
      const p = offset + i * 4;
      words[i] = ((padded[p] << 24) | (padded[p + 1] << 16) | (padded[p + 2] << 8) | padded[p + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const x = words[i - 15], y = words[i - 2];
      const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
      const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
      words[i] = (words[i - 16] + s0 + words[i - 7] + s1) >>> 0;
    }
    let aa = a, bb = b, cc = c, dd = d, ee = e, ff = f, gg = g, hh = h;
    for (let i = 0; i < 64; i++) {
      const s1 = ((ee >>> 6) | (ee << 26)) ^ ((ee >>> 11) | (ee << 21)) ^ ((ee >>> 25) | (ee << 7));
      const ch = (ee & ff) ^ (~ee & gg);
      const t1 = (hh + s1 + ch + constants[i] + words[i]) >>> 0;
      const s0 = ((aa >>> 2) | (aa << 30)) ^ ((aa >>> 13) | (aa << 19)) ^ ((aa >>> 22) | (aa << 10));
      const maj = (aa & bb) ^ (aa & cc) ^ (bb & cc);
      const t2 = (s0 + maj) >>> 0;
      hh = gg; gg = ff; ff = ee; ee = (dd + t1) >>> 0;
      dd = cc; cc = bb; bb = aa; aa = (t1 + t2) >>> 0;
    }
    a = (a + aa) >>> 0; b = (b + bb) >>> 0; c = (c + cc) >>> 0; d = (d + dd) >>> 0;
    e = (e + ee) >>> 0; f = (f + ff) >>> 0; g = (g + gg) >>> 0; h = (h + hh) >>> 0;
  }
  return new Uint8Array([
    a >>> 24, a >>> 16, a >>> 8, a, b >>> 24, b >>> 16, b >>> 8, b,
    c >>> 24, c >>> 16, c >>> 8, c, d >>> 24, d >>> 16, d >>> 8, d,
    e >>> 24, e >>> 16, e >>> 8, e, f >>> 24, f >>> 16, f >>> 8, f,
    g >>> 24, g >>> 16, g >>> 8, g, h >>> 24, h >>> 16, h >>> 8, h,
  ].map(value => value & 0xff));
}

export interface SiteRange {
  classId: string;
  key: string;
  base: number;
  count: number;
}

export interface SiteLayout {
  readonly totalSites: number;
  readonly layoutTag: number;
  readonly ranges: readonly SiteRange[];
  siteId(classId: string, key: string, ordinal: number): number;
  siteToken(classId: string, key: string, ordinal: number): bigint;
}

function sortedSources(sources: readonly SourceClass[]): SourceClass[] {
  return [...sources].sort((a, b) => compareText(a.id, b.id));
}

export function buildSiteLayout(project: ProjectData): SiteLayout {
  const ranges: SiteRange[] = [];
  const lookup = new Map<string, Map<string, SiteRange>>();
  const canonical: number[] = [];
  frame(canonical, TAG);
  let totalSites = 0;
  for (const source of sortedSources(project.sources)) {
    const entries = [...source.entries].sort((a, b) => compareText(a.key, b.key));
    const byKey = new Map<string, SiteRange>();
    lookup.set(source.id, byKey);
    frame(canonical, source.id);
    for (const entry of entries) {
      const count = entry.occurrences.length;
      const range = { classId: source.id, key: entry.key, base: totalSites, count };
      ranges.push(range);
      byKey.set(entry.key, range);
      frame(canonical, entry.key);
      addInt(canonical, count);
      totalSites += count;
    }
  }
  if (totalSites > 0x7fffffff) throw new Error('站点数量超过 Java int 范围');
  const digest = sha256(new Uint8Array(canonical));
  // MessagePack v2 stores the tag as a signed int32. The packed site token
  // still compares the same 32 bits in Java.
  const layoutTag = ((digest[0] << 24) | (digest[1] << 16) | (digest[2] << 8) | digest[3]) | 0;
  const siteId = (classId: string, key: string, ordinal: number): number => {
    const range = lookup.get(classId)?.get(key);
    if (!range || !Number.isInteger(ordinal) || ordinal < 0 || ordinal >= range.count)
      throw new Error(`未知或越界站点: ${classId}/${key}#${ordinal}`);
    return range.base + ordinal;
  };
  return {
    totalSites,
    layoutTag,
    ranges,
    siteId,
    siteToken: (classId, key, ordinal) => (BigInt(layoutTag) << 32n) | BigInt(siteId(classId, key, ordinal)),
  };
}

export function layoutTagHex(layoutTag: number): string {
  return (layoutTag >>> 0).toString(16).padStart(8, '0');
}
