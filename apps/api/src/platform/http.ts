/** Minimal structural types for the Express request/response (no @types/express in this workspace). */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Principal } from '../identity/principal.js';

export interface HttpRequest extends IncomingMessage {
  body?: unknown;
  params: Record<string, string>;
  query: Record<string, unknown>;
  ip?: string;
  route?: { path?: string };
  principal?: Principal;
}

export interface HttpResponse extends ServerResponse {
  status(code: number): HttpResponse;
  json(body: unknown): HttpResponse;
}

export type Next = (err?: unknown) => void;
