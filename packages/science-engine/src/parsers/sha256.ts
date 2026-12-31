/**
 * Pure-TS FIPS 180-4 SHA-256 and RFC 3629 UTF-8 encode/decode helpers.
 * Zero Node, DOM, React Native, TextEncoder/TextDecoder, or Buffer dependencies.
 */

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** Encodes a JS UTF-16 string to strict RFC 3629 UTF-8 bytes (lone surrogates -> U+FFFD). */
export function utf8Encode(input: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code <= 0x7f) {
      out.push(code);
    } else if (code <= 0x7ff) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < input.length ? input.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        const cp = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        out.push(
          0xf0 | (cp >> 18),
          0x80 | ((cp >> 12) & 0x3f),
          0x80 | ((cp >> 6) & 0x3f),
          0x80 | (cp & 0x3f)
        );
        i += 1;
      } else {
        out.push(0xef, 0xbf, 0xbd);
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      out.push(0xef, 0xbf, 0xbd);
    } else {
      out.push(
        0xe0 | (code >> 12),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f)
      );
    }
  }
  return Uint8Array.from(out);
}

/** Decodes strict RFC 3629 UTF-8 bytes to a JS string (invalid sequences -> U+FFFD). */
export function utf8Decode(bytes: Uint8Array): string {
  const len = bytes.length;
  let out = '';
  let i = 0;

  while (i < len) {
    const b0 = bytes[i]!;
    if (b0 <= 0x7f) {
      out += String.fromCharCode(b0);
      i += 1;
      continue;
    }

    if (b0 >= 0xc2 && b0 <= 0xdf) {
      if (i + 1 < len) {
        const b1 = bytes[i + 1]!;
        if ((b1 & 0xc0) === 0x80) {
          out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
          i += 2;
          continue;
        }
      }
      out += '\uFFFD';
      i += 1;
      continue;
    }

    if (b0 >= 0xe0 && b0 <= 0xef) {
      if (i + 2 < len) {
        const b1 = bytes[i + 1]!;
        const b2 = bytes[i + 2]!;
        const validSecond =
          b0 === 0xe0
            ? b1 >= 0xa0 && b1 <= 0xbf
            : b0 === 0xed
              ? b1 >= 0x80 && b1 <= 0x9f
              : (b1 & 0xc0) === 0x80;
        if (validSecond && (b2 & 0xc0) === 0x80) {
          const cp = ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f);
          out += String.fromCharCode(cp);
          i += 3;
          continue;
        }
      }
      out += '\uFFFD';
      i += 1;
      continue;
    }

    if (b0 >= 0xf0 && b0 <= 0xf4) {
      if (i + 3 < len) {
        const b1 = bytes[i + 1]!;
        const b2 = bytes[i + 2]!;
        const b3 = bytes[i + 3]!;
        const validSecond =
          b0 === 0xf0
            ? b1 >= 0x90 && b1 <= 0xbf
            : b0 === 0xf4
              ? b1 >= 0x80 && b1 <= 0x8f
              : (b1 & 0xc0) === 0x80;
        if (validSecond && (b2 & 0xc0) === 0x80 && (b3 & 0xc0) === 0x80) {
          const cp =
            ((b0 & 0x07) << 18) |
            ((b1 & 0x3f) << 12) |
            ((b2 & 0x3f) << 6) |
            (b3 & 0x3f);
          out += String.fromCodePoint(cp);
          i += 4;
          continue;
        }
      }
      out += '\uFFFD';
      i += 1;
      continue;
    }

    out += '\uFFFD';
    i += 1;
  }

  return out;
}

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

function compressBlock(
  state: Uint32Array,
  w: Uint32Array,
  block: Uint8Array,
  offset: number
): void {
  for (let i = 0; i < 16; i++) {
    const j = offset + i * 4;
    w[i] =
      ((block[j]! << 24) |
        (block[j + 1]! << 16) |
        (block[j + 2]! << 8) |
        block[j + 3]!) >>>
      0;
  }

  for (let i = 16; i < 64; i++) {
    const wi15 = w[i - 15]!;
    const wi2 = w[i - 2]!;
    const s0 = (rotr(wi15, 7) ^ rotr(wi15, 18) ^ (wi15 >>> 3)) >>> 0;
    const s1 = (rotr(wi2, 17) ^ rotr(wi2, 19) ^ (wi2 >>> 10)) >>> 0;
    w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
  }

  let a = state[0]!;
  let b = state[1]!;
  let c = state[2]!;
  let d = state[3]!;
  let e = state[4]!;
  let f = state[5]!;
  let g = state[6]!;
  let h = state[7]!;

  for (let i = 0; i < 64; i++) {
    const s1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
    const ch = ((e & f) ^ (~e & g)) >>> 0;
    const temp1 = (h + s1 + ch + K[i]! + w[i]!) >>> 0;
    const s0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
    const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
    const temp2 = (s0 + maj) >>> 0;

    h = g;
    g = f;
    f = e;
    e = (d + temp1) >>> 0;
    d = c;
    c = b;
    b = a;
    a = (temp1 + temp2) >>> 0;
  }

  state[0] = (state[0]! + a) >>> 0;
  state[1] = (state[1]! + b) >>> 0;
  state[2] = (state[2]! + c) >>> 0;
  state[3] = (state[3]! + d) >>> 0;
  state[4] = (state[4]! + e) >>> 0;
  state[5] = (state[5]! + f) >>> 0;
  state[6] = (state[6]! + g) >>> 0;
  state[7] = (state[7]! + h) >>> 0;
}

/** Computes raw 32-byte FIPS 180-4 SHA-256 digest without mutating input. */
export function sha256(input: Uint8Array | string): Uint8Array {
  const bytes = typeof input === 'string' ? utf8Encode(input) : input;
  const totalLen = bytes.length;

  const state = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);

  const fullBlocksEnd = totalLen - (totalLen % 64);
  for (let offset = 0; offset < fullBlocksEnd; offset += 64) {
    compressBlock(state, w, bytes, offset);
  }

  const tailLen = totalLen - fullBlocksEnd;
  const paddedLen = tailLen + 9 <= 64 ? 64 : 128;
  const tail = new Uint8Array(paddedLen);
  for (let i = 0; i < tailLen; i++) {
    tail[i] = bytes[fullBlocksEnd + i]!;
  }
  tail[tailLen] = 0x80;

  // Avoid JS bit-shift mod-32 bug when extracting upper 32 bits of bit length.
  const bitLen = totalLen * 8;
  const highBits = Math.floor(bitLen / 0x100000000) >>> 0;
  const lowBits = bitLen >>> 0;
  const lenPos = paddedLen - 8;
  tail[lenPos] = (highBits >>> 24) & 0xff;
  tail[lenPos + 1] = (highBits >>> 16) & 0xff;
  tail[lenPos + 2] = (highBits >>> 8) & 0xff;
  tail[lenPos + 3] = highBits & 0xff;
  tail[lenPos + 4] = (lowBits >>> 24) & 0xff;
  tail[lenPos + 5] = (lowBits >>> 16) & 0xff;
  tail[lenPos + 6] = (lowBits >>> 8) & 0xff;
  tail[lenPos + 7] = lowBits & 0xff;

  for (let offset = 0; offset < paddedLen; offset += 64) {
    compressBlock(state, w, tail, offset);
  }

  const digest = new Uint8Array(32);
  for (let i = 0; i < 8; i++) {
    const word = state[i]!;
    const out = i * 4;
    digest[out] = (word >>> 24) & 0xff;
    digest[out + 1] = (word >>> 16) & 0xff;
    digest[out + 2] = (word >>> 8) & 0xff;
    digest[out + 3] = word & 0xff;
  }
  return digest;
}

/** Computes lowercase 64-character hexadecimal SHA-256 digest. */
export function sha256Hex(input: Uint8Array | string): string {
  const digest = sha256(input);
  let hex = '';
  for (let i = 0; i < digest.length; i++) {
    hex += digest[i]!.toString(16).padStart(2, '0');
  }
  return hex;
}
