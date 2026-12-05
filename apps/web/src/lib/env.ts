/** Build-time constants (docs/BUILD-CONVENTIONS.md). */
export const ENV = {
  OIDC_AUTHORITY: import.meta.env.VITE_OIDC_AUTHORITY ?? 'https://auth.seyf.localhost/realms/seyf',
  OIDC_CLIENT_ID: import.meta.env.VITE_OIDC_CLIENT_ID ?? 'seyf-web',
  APP_ORIGIN: import.meta.env.VITE_APP_ORIGIN ?? 'https://seyf.localhost',
  VIEWER_ORIGIN: import.meta.env.VITE_VIEWER_ORIGIN ?? 'https://view.seyf.localhost',
} as const;
