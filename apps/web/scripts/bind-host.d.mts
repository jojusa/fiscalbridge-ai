// Type declarations for bind-host.mjs, so TypeScript tests can import it without `allowJs`.
export declare const DEFAULT_BIND_HOST: "127.0.0.1";
export declare const ALLOWED_BIND_HOSTS: readonly string[];
export type BindHostResult =
  | { readonly ok: true; readonly host: string; readonly allInterfaces: boolean }
  | { readonly ok: false; readonly message: string };
export declare function resolveBindHost(env: Readonly<Record<string, string | undefined>>): BindHostResult;
