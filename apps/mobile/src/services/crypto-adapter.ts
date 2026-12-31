import { sha256Hex as pureSha256Hex } from '@forgestride/science-engine';

export interface CryptoAdapter {
  randomUuid(): string;
  sha256Hex(input: Uint8Array | string): string;
}

export interface ExpoCryptoLike {
  randomUUID(): string;
  getRandomBytes(byteCount: number): Uint8Array;
}

function bytesToUuidV4(bytes: Uint8Array): string {
  const b = new Uint8Array(16);
  for (let i = 0; i < 16; i += 1) {
    b[i] = bytes[i] ?? 0;
  }
  // RFC 4122 version 4 & variant 10xx
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x40;
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80;

  const hex = Array.from(b, (v) => v.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function getGlobalCrypto(): {
  randomUUID?: () => string;
  getRandomValues?: <T extends ArrayBufferView>(array: T) => T;
} | null {
  const g = globalThis as {
    crypto?: {
      randomUUID?: () => string;
      getRandomValues?: <T extends ArrayBufferView>(array: T) => T;
    };
  };
  return g.crypto ?? null;
}

/**
 * Pure CSPRNG-backed CryptoAdapter reusing `@forgestride/science-engine` `sha256Hex`.
 * Never falls back to `Math.random()`.
 */
export function createCryptoAdapter(expoCrypto?: ExpoCryptoLike): CryptoAdapter {
  let lazyExpoCrypto: ExpoCryptoLike | null | undefined = expoCrypto;

  function resolveExpoCrypto(): ExpoCryptoLike | null {
    if (lazyExpoCrypto !== undefined) return lazyExpoCrypto;
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const loaded = require('expo-crypto') as ExpoCryptoLike;
      lazyExpoCrypto = loaded;
      return loaded;
    } catch {
      lazyExpoCrypto = null;
      return null;
    }
  }

  return {
    randomUuid(): string {
      const webCrypto = getGlobalCrypto();
      if (webCrypto && typeof webCrypto.randomUUID === 'function') {
        return webCrypto.randomUUID();
      }
      if (webCrypto && typeof webCrypto.getRandomValues === 'function') {
        const bytes = new Uint8Array(16);
        webCrypto.getRandomValues(bytes);
        return bytesToUuidV4(bytes);
      }
      const nativeCrypto = resolveExpoCrypto();
      if (nativeCrypto && typeof nativeCrypto.randomUUID === 'function') {
        return nativeCrypto.randomUUID();
      }
      if (nativeCrypto && typeof nativeCrypto.getRandomBytes === 'function') {
        return bytesToUuidV4(nativeCrypto.getRandomBytes(16));
      }
      throw new Error('No cryptographically secure UUID generator available in runtime');
    },
    sha256Hex(input: Uint8Array | string): string {
      return pureSha256Hex(input);
    },
  };
}

export const defaultCryptoAdapter = createCryptoAdapter();
