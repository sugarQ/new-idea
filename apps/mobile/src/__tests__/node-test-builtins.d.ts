declare module 'node:fs' {
  export interface DirentLike {
    readonly name: string;
    isDirectory(): boolean;
  }

  export function readdirSync(
    path: string,
    options: { withFileTypes: true }
  ): DirentLike[];

  export function readFileSync(path: string, encoding: 'utf8'): string;
}

declare module 'node:path' {
  export function join(...paths: string[]): string;
  export function relative(from: string, to: string): string;
}

declare module 'node:url' {
  export function fileURLToPath(url: string | URL): string;
}
