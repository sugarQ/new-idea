import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { AppEnv } from '../config/env';
import { sha256Hex, timingSafeEqualStr } from '../lib/crypto';
import { AppError } from '../lib/errors';

const APPLE_ISSUER = 'https://appleid.apple.com';

export interface VerifiedAppleIdentity {
  sub: string;
  email?: string;
}

export interface AppleAuthVerifier {
  verifyIdentityToken(identityToken: string, nonce?: string): Promise<VerifiedAppleIdentity>;
}

export function createAppleJwksVerifier(
  env: Pick<AppEnv, 'appleBundleId' | 'appleJwksUrl'>,
): AppleAuthVerifier {
  const jwks = createRemoteJWKSet(new URL(env.appleJwksUrl));
  return {
    async verifyIdentityToken(identityToken, nonce) {
      let payload;
      try {
        const verified = await jwtVerify(identityToken, jwks, {
          issuer: APPLE_ISSUER,
          audience: env.appleBundleId,
          algorithms: ['RS256'],
          requiredClaims: ['exp', 'sub'],
          clockTolerance: 5,
        });
        payload = verified.payload;
      } catch {
        throw new AppError(401, 'INVALID_APPLE_TOKEN', 'Invalid or expired Apple identity token');
      }

      if (typeof payload.sub !== 'string' || payload.sub.trim().length === 0 || payload.sub.length > 128) {
        throw new AppError(401, 'INVALID_APPLE_TOKEN', 'Apple identity token missing valid subject');
      }

      if (payload.nonce !== undefined && typeof payload.nonce !== 'string') {
        throw new AppError(401, 'INVALID_APPLE_TOKEN', 'Apple identity token contains invalid nonce');
      }

      // Contract: client passes request.nonce = sha256Hex(rawNonce) to Apple Sign-In and submits rawNonce here.
      if (nonce !== undefined) {
        if (nonce.length === 0 || typeof payload.nonce !== 'string' || payload.nonce.length === 0) {
          throw new AppError(401, 'INVALID_APPLE_TOKEN', 'Apple identity token missing expected nonce');
        }
        const hashedNonce = sha256Hex(nonce);
        if (!timingSafeEqualStr(hashedNonce, payload.nonce.toLowerCase())) {
          throw new AppError(401, 'INVALID_APPLE_TOKEN', 'Apple identity token nonce mismatch');
        }
      } else if (payload.nonce !== undefined) {
        throw new AppError(401, 'INVALID_APPLE_TOKEN', 'Missing nonce for Apple identity token');
      }

      return {
        sub: payload.sub,
        email: typeof payload.email === 'string' ? payload.email : undefined,
      };
    },
  };
}

export function createMockAppleAuthVerifier(
  env: Pick<AppEnv, 'nodeEnv' | 'allowAuthMocks'>,
): AppleAuthVerifier {
  if (env.nodeEnv === 'production' || !env.allowAuthMocks) {
    throw new Error('Mock Apple verifier is forbidden unless ALLOW_AUTH_MOCKS=true and NODE_ENV!=production');
  }

  return {
    async verifyIdentityToken(identityToken) {
      // Deterministic mock format: "mock-apple:<sub_id>" (rejects anything else so invalid token paths fail 401)
      if (!identityToken.startsWith('mock-apple:')) {
        throw new AppError(401, 'INVALID_APPLE_TOKEN', 'Invalid mock Apple identity token');
      }
      const sub = identityToken.slice('mock-apple:'.length).trim();
      if (sub.length === 0 || sub.length > 128) {
        throw new AppError(401, 'INVALID_APPLE_TOKEN', 'Invalid mock Apple subject');
      }
      return { sub };
    },
  };
}

export function createDefaultAppleAuthVerifier(env: AppEnv): AppleAuthVerifier {
  if (env.allowAuthMocks && env.nodeEnv !== 'production') {
    return createMockAppleAuthVerifier(env);
  }
  return createAppleJwksVerifier(env);
}
