/// <reference types="vite/client" />
interface ImportMetaEnv {
  readonly VITE_OIDC_AUTHORITY?: string;
  readonly VITE_OIDC_CLIENT_ID?: string;
  readonly VITE_APP_ORIGIN?: string;
  readonly VITE_VIEWER_ORIGIN?: string;
  readonly VITE_WINDOWS_APP_URL?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
/** Compile-time constant: true only in `vite build --mode harness`. */
declare const __SEYF_HARNESS__: boolean;
