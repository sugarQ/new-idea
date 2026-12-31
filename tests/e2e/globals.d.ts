declare const process: {
  readonly env: Record<string, string | undefined>;
  cwd(): string;
};

declare module 'node:fs' {
  export interface Dirent {
    readonly name: string;
    isDirectory(): boolean;
    isFile(): boolean;
  }
  export function existsSync(path: string): boolean;
  export function readFileSync(path: string, encoding: 'utf8'): string;
  export function readdirSync(path: string, options: { withFileTypes: true }): Dirent[];
}

declare module 'node:path' {
  export const sep: string;
  export function join(...paths: string[]): string;
  export function relative(from: string, to: string): string;
}

declare module 'node:crypto' {
  export interface Hash {
    update(data: string | Uint8Array): Hash;
    digest(encoding: 'hex'): string;
  }
  export function createHash(algorithm: 'sha256'): Hash;
}

declare module 'node:child_process' {
  export interface ExecFileSyncOptionsWithStringEncoding {
    cwd?: string;
    encoding: 'utf8';
    timeout?: number;
    maxBuffer?: number;
  }
  export function execFileSync(
    file: string,
    args: ReadonlyArray<string>,
    options: ExecFileSyncOptionsWithStringEncoding
  ): string;
}

declare module 'node:url' {
  export function fileURLToPath(url: string | URL): string;
}
