import { defaultCryptoAdapter, type CryptoAdapter } from './crypto-adapter';

export interface AppleAuthSignInOptions {
  useNonce?: boolean;
}

export interface AppleAuthCredential {
  identityToken: string;
  authorizationCode?: string;
  rawNonce?: string;
  fullName?: string;
  email?: string;
}

export interface AppleAuthAdapter {
  isAvailable(): Promise<boolean>;
  signIn(options?: AppleAuthSignInOptions): Promise<AppleAuthCredential>;
}

export interface ExpoAppleAuthLike {
  isAvailableAsync(): Promise<boolean>;
  signInAsync(options?: {
    requestedScopes?: number[];
    nonce?: string;
  }): Promise<{
    identityToken: string | null;
    authorizationCode?: string | null;
    fullName?: { givenName?: string | null; familyName?: string | null } | null;
    email?: string | null;
  }>;
  AppleAuthenticationScope?: {
    FULL_NAME: number;
    EMAIL: number;
  };
}

/**
 * Sign in with Apple adapter matching the M2 server nonce contract:
 * - Generates cryptographically random `rawNonce`
 * - Passes `sha256Hex(rawNonce)` to native `signInAsync({ nonce })`
 * - Returns `rawNonce` so the client sends `rawNonce` in `POST /v1/auth/apple`
 *   (when `useNonce === false`, omits nonce on both sides).
 */
export function createAppleAuthAdapter(
  override?: ExpoAppleAuthLike,
  crypto: CryptoAdapter = defaultCryptoAdapter
): AppleAuthAdapter {
  let cachedModule: ExpoAppleAuthLike | null = override ?? null;

  async function loadModule(): Promise<ExpoAppleAuthLike | null> {
    if (cachedModule) return cachedModule;
    try {
      const mod = (await import('expo-apple-authentication')) as unknown as ExpoAppleAuthLike;
      cachedModule = mod;
      return mod;
    } catch {
      return null;
    }
  }

  return {
    async isAvailable(): Promise<boolean> {
      const mod = await loadModule();
      if (!mod) return false;
      try {
        return await mod.isAvailableAsync();
      } catch {
        return false;
      }
    },
    async signIn(options: AppleAuthSignInOptions = {}): Promise<AppleAuthCredential> {
      const mod = await loadModule();
      if (!mod) {
        throw new Error('当前环境不支持 Apple 登录（请使用 iOS 真机或 SMS 短信登录）');
      }

      const available = await mod.isAvailableAsync();
      if (!available) {
        throw new Error('当前设备暂不支持 Apple 登录');
      }

      const useNonce = options.useNonce !== false;
      const rawNonce = useNonce ? crypto.randomUuid() : undefined;
      const hashedNonce = rawNonce ? crypto.sha256Hex(rawNonce) : undefined;

      const scopes = mod.AppleAuthenticationScope
        ? [mod.AppleAuthenticationScope.FULL_NAME, mod.AppleAuthenticationScope.EMAIL]
        : undefined;

      const credential = await mod.signInAsync({
        requestedScopes: scopes,
        ...(hashedNonce ? { nonce: hashedNonce } : {}),
      });

      if (!credential.identityToken) {
        throw new Error('Apple 登录未返回有效的 identityToken');
      }

      const nameParts = [
        credential.fullName?.familyName?.trim() ?? '',
        credential.fullName?.givenName?.trim() ?? '',
      ].filter(Boolean);

      return {
        identityToken: credential.identityToken,
        authorizationCode: credential.authorizationCode ?? undefined,
        rawNonce,
        fullName: nameParts.length > 0 ? nameParts.join('') : undefined,
        email: credential.email ?? undefined,
      };
    },
  };
}

export const defaultAppleAuthAdapter = createAppleAuthAdapter();
