export type PublicModule = Record<string, unknown>;

export async function loadSharedTypes(): Promise<PublicModule> {
  return (await import('@forgestride/shared-types')) as unknown as PublicModule;
}

export async function loadScienceEngine(): Promise<PublicModule> {
  return (await import('@forgestride/science-engine')) as unknown as PublicModule;
}

export function requirePublicFn<TFn extends (...args: never[]) => unknown>(
  mod: PublicModule,
  packageName: string,
  exportName: string
): TFn {
  const candidate = mod[exportName];
  if (typeof candidate !== 'function') {
    throw new Error(
      `Missing public function export "${exportName}" from "${packageName}" (got ${typeof candidate}). Pending M1/M3 implementation.`
    );
  }
  return candidate as TFn;
}

export function requirePublicValue<TVal>(
  mod: PublicModule,
  packageName: string,
  exportName: string
): TVal {
  if (!(exportName in mod) || mod[exportName] === undefined) {
    throw new Error(
      `Missing public export "${exportName}" from "${packageName}". Pending M1/M3 implementation.`
    );
  }
  return mod[exportName] as TVal;
}

export function requireSafeParseSchema(
  mod: PublicModule,
  packageName: string,
  exportName: string
): { safeParse(input: unknown): { success: boolean; data?: unknown; error?: unknown } } {
  const candidate = mod[exportName] as
    | { safeParse?: (input: unknown) => { success: boolean; data?: unknown; error?: unknown } }
    | undefined;
  if (!candidate || typeof candidate.safeParse !== 'function') {
    throw new Error(
      `Missing public Zod schema export "${exportName}" from "${packageName}". Pending M1 implementation.`
    );
  }
  return candidate as {
    safeParse(input: unknown): { success: boolean; data?: unknown; error?: unknown };
  };
}
