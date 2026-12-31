import type { AppEnv } from '../config/env';

export interface SmsSendResult {
  providerMessageId: string;
}

export interface SmsProvider {
  sendOtp(phoneE164: string, code: string): Promise<SmsSendResult>;
}

export class UnconfiguredSmsProvider implements SmsProvider {
  async sendOtp(): Promise<SmsSendResult> {
    throw new Error('SMS provider is not configured in this environment');
  }
}

export interface MockSmsDelivery {
  phoneE164: string;
  code: string;
  sentAt: Date;
}

export interface MockSmsProvider extends SmsProvider {
  readonly deliveries: MockSmsDelivery[];
  getLastCodeFor(phoneE164: string): string | undefined;
}

export function createMockSmsProvider(
  env: Pick<AppEnv, 'nodeEnv' | 'allowAuthMocks'>,
): MockSmsProvider {
  if (env.nodeEnv === 'production' || !env.allowAuthMocks) {
    throw new Error('Mock SMS provider is forbidden unless ALLOW_AUTH_MOCKS=true and NODE_ENV!=production');
  }
  const deliveries: MockSmsDelivery[] = [];
  let seq = 0;
  return {
    deliveries,
    async sendOtp(phoneE164, code) {
      seq += 1;
      deliveries.push({ phoneE164, code, sentAt: new Date() });
      return { providerMessageId: `mock-sms-${seq}` };
    },
    getLastCodeFor(phoneE164) {
      for (let i = deliveries.length - 1; i >= 0; i -= 1) {
        if (deliveries[i]?.phoneE164 === phoneE164) {
          return deliveries[i]?.code;
        }
      }
      return undefined;
    },
  };
}

export function createDefaultSmsProvider(env: AppEnv): SmsProvider {
  if (env.allowAuthMocks && env.nodeEnv !== 'production') {
    return createMockSmsProvider(env);
  }
  return new UnconfiguredSmsProvider();
}
