// The one Next.js API this package uses, declared here so @rusauth/next can be
// type-checked and built without installing Next.js itself. At runtime the
// app's own Next.js provides it. Works with Next 14 (sync) and 15+ (async).
declare module "next/headers" {
  export function headers():
    | Promise<{ get(name: string): string | null; forEach(fn: (value: string, name: string) => void): void }>
    | { get(name: string): string | null; forEach(fn: (value: string, name: string) => void): void };
}
