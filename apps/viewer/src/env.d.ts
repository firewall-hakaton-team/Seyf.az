/// <reference types="vite/client" />
interface ImportMetaEnv {
  /** The only parent origin allowed to hand this frame a port. */
  readonly VITE_APP_ORIGIN?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare module 'pdfjs-dist/build/pdf.worker.mjs' {
  export const WorkerMessageHandler: unknown;
}
