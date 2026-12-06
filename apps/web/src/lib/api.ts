/**
 * Typed client for the frozen API contract (@seyf/contracts). Bearer token from memory, no cookies.
 * Every response's x-seyf-audit-head is observed so the client can anchor the audit chain.
 * A 401 anywhere ends the session (keys and plaintext are wiped from memory).
 */
import {
  API_PREFIX,
  AUDIT_HEAD_HEADER,
  SANDBOX_CONSENT_HEADER,
  SANDBOX_CONSENT_VALUE,
  type SandboxResultResponse,
  type SandboxSubmitResponse,
  type AdminDeleteTransferResponse,
  type AdminOverviewResponse,
  type AppFile,
  type ApprovalsResponse,
  type ApproveRecoveryRequest,
  type CreateRecoveryRequest,
  type GuardianSetup,
  type PendingRecoveryItem,
  type RecoveryRequestStatus,
  type ReleasedSharesResponse,
  type SetGuardiansRequest,
  type ApiError as ApiErrorBody,
  type AuditHeadResponse,
  type AuditListResponse,
  type AuditAnchorsResponse,
  type TransparencyResponse,
  type AuditVerifyResponse,
  type ClientEventRequest,
  type CompleteTransferResponse,
  type CountResponse,
  type CreateStorageRequest,
  type CreateTransferRequest,
  type CreateTransferResponse,
  type DeleteManyRequest,
  type DownloadUrlResponse,
  type GuestLanding,
  type GuestOpenResponse,
  type CreateRequestLinkRequest,
  type RequestLanding,
  type RequestLinkItem,
  type RequestLinkListResponse,
  type RequestUploadRequest,
  type RequestVerifyResponse,
  type InboxResponse,
  type MeResponse,
  type MoveManyRequest,
  type MyKeysResponse,
  type OpenTransferResponse,
  type RegisterKeysRequest,
  type RejectTransferRequest,
  type RegisterKeysResponse,
  type RenameStorageRequest,
  type SentResponse,
  type StorageListResponse,
  type StorageOrder,
  type StorageOrderBy,
  type StorageSearchRequest,
  type StorageStatsResponse,
  type SubmitReceiptRequest,
  type TransferLanding,
  type TransferReceiptsResponse,
  type UploadTarget,
  type UploadUrlResponse,
  type UserKeyResponse,
  type UserSearchResponse,
  type WatermarkLookupResponse,
  type ArmCanaryRequest,
} from '@seyf/contracts';
import { accessToken } from './auth';
import { endSession } from './wipe';

export type ApiErrorCode = ApiErrorBody['error'] | 'NETWORK';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ApiErrorCode,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'ApiError';
  }
}

/* ---------------- audit head observation ---------------- */

type HeadObserver = (seq: number, hash: string) => void;
let headObserver: HeadObserver | null = null;
let highest: { seq: number; hash: string } | null = null;

export function setAuditHeadObserver(fn: HeadObserver | null): void {
  headObserver = fn;
  if (fn && highest) fn(highest.seq, highest.hash);
}

export function latestAuditHead(): { seq: number; hash: string } | null {
  return highest;
}

function observeHead(res: Response): void {
  const raw = res.headers.get(AUDIT_HEAD_HEADER);
  if (!raw) return;
  const i = raw.indexOf(':');
  if (i <= 0) return;
  const seq = Number(raw.slice(0, i));
  const hash = raw.slice(i + 1);
  if (!Number.isSafeInteger(seq) || seq < 0 || !/^[A-Za-z0-9+/]{43}=$/.test(hash)) return;
  if (!highest || seq > highest.seq) {
    highest = { seq, hash };
    headObserver?.(seq, hash);
  }
}

/* ---------------- core ---------------- */

interface RequestOptions {
  body?: BodyInit;
  contentType?: string;
  accept: string;
  signal?: AbortSignal;
  headers?: Record<string, string>;
}

async function request(method: string, path: string, init: RequestOptions): Promise<Response> {
  const token = accessToken();
  if (!token) {
    endSession('unauthorized');
    throw new ApiError(401, 'UNAUTHENTICATED');
  }
  const headers: Record<string, string> = { ...init.headers, Authorization: `Bearer ${token}`, Accept: init.accept };
  if (init.contentType) headers['Content-Type'] = init.contentType;

  let res: Response;
  try {
    res = await fetch(`${API_PREFIX}${path}`, {
      method,
      headers,
      body: init.body,
      signal: init.signal,
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
    });
  } catch (e) {
    if (init.signal?.aborted) throw e;
    throw new ApiError(0, 'NETWORK', 'The server could not be reached.');
  }
  observeHead(res);

  if (res.status === 401) {
    endSession('unauthorized');
    throw new ApiError(401, 'UNAUTHENTICATED');
  }
  if (!res.ok) {
    let code: ApiErrorCode = 'INTERNAL';
    let message: string | undefined;
    try {
      const j = (await res.json()) as Partial<ApiErrorBody>;
      if (typeof j.error === 'string') code = j.error;
      if (typeof j.message === 'string') message = j.message;
    } catch {
      /* non-JSON error body */
    }
    throw new ApiError(res.status, code, message);
  }
  return res;
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await request(method, path, {
    body: body === undefined ? undefined : JSON.stringify(body),
    contentType: body === undefined ? undefined : 'application/json',
    accept: 'application/json',
  });
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

const enc = encodeURIComponent;

export const api = {
  me: () => call<MeResponse>('GET', '/me'),

  registerKeys: (b: RegisterKeysRequest) => call<RegisterKeysResponse>('POST', '/keys', b),
  myKeys: () => call<MyKeysResponse>('GET', '/keys/me'),
  searchUsers: (q: string) => call<UserSearchResponse>('GET', `/users?search=${enc(q)}`),
  userKey: (userId: string) => call<UserKeyResponse>('GET', `/users/${enc(userId)}/key`),

  createTransfer: (b: CreateTransferRequest) => call<CreateTransferResponse>('POST', '/transfers', b),
  completeTransfer: (id: string) => call<CompleteTransferResponse>('POST', `/transfers/${enc(id)}/complete`),
  uploadUrl: (id: string) => call<UploadUrlResponse>('POST', `/transfers/${enc(id)}/upload-url`),
  inbox: () => call<InboxResponse>('GET', '/transfers/inbox'),
  sent: () => call<SentResponse>('GET', '/transfers/sent'),
  landing: (id: string) => call<TransferLanding>('GET', `/transfers/${enc(id)}`),
  open: (id: string) => call<OpenTransferResponse>('POST', `/transfers/${enc(id)}/open`),
  downloadUrl: (id: string) => call<DownloadUrlResponse>('POST', `/transfers/${enc(id)}/download-url`),
  deleteTransfer: (id: string) => call<void>('DELETE', `/transfers/${enc(id)}`),
  revoke: (id: string, userId: string) => call<void>('DELETE', `/transfers/${enc(id)}/recipients/${enc(userId)}`),
  createRequest: (b: CreateRequestLinkRequest) => call<RequestLinkItem>('POST', '/requests', b),
  requests: () => call<RequestLinkListResponse>('GET', '/requests'),
  revokeRequest: (id: string) => call<void>('DELETE', `/requests/${enc(id)}`),
  revokeGuest: (id: string, linkId: string) => call<void>('DELETE', `/transfers/${enc(id)}/guests/${enc(linkId)}`),
  reportEvent: (id: string, b: ClientEventRequest) => call<void>('POST', `/transfers/${enc(id)}/events`, b),
  submitReceipt: (id: string, b: SubmitReceiptRequest) => call<void>('POST', `/transfers/${enc(id)}/receipt`, b),
  // #68 leak canary: the server stores only the hash.
  /** #67: the recipient's explicit consent sends these decrypted bytes to the organisation's sandbox. */
  sandboxSubmit: async (id: string, bytes: Uint8Array, filename: string): Promise<SandboxSubmitResponse> => {
    const res = await request('POST', `/transfers/${enc(id)}/sandbox`, {
      body: bytes as Uint8Array<ArrayBuffer>,
      contentType: 'application/octet-stream',
      accept: 'application/json',
      headers: { [SANDBOX_CONSENT_HEADER]: SANDBOX_CONSENT_VALUE, 'X-Filename': encodeURIComponent(filename).slice(0, 600) },
    });
    return (await res.json()) as SandboxSubmitResponse;
  },
  sandboxResult: (id: string, submissionId: string) => call<SandboxResultResponse>('GET', `/transfers/${enc(id)}/sandbox/${enc(submissionId)}`),
  armCanary: (id: string, b: ArmCanaryRequest) => call<void>('POST', `/transfers/${enc(id)}/canary`, b),
  receipts: (id: string) => call<TransferReceiptsResponse>('GET', `/transfers/${enc(id)}/receipts`),

  approvals: () => call<ApprovalsResponse>('GET', '/approvals'),
  approve: (id: string) => call<void>('POST', `/approvals/${enc(id)}/approve`),
  reject: (id: string, b: RejectTransferRequest) => call<void>('POST', `/approvals/${enc(id)}/reject`, b),

  guardians: () => call<GuardianSetup>('GET', '/recovery/guardians'),
  setGuardians: (b: SetGuardiansRequest) => call<void>('PUT', '/recovery/guardians', b),
  removeGuardians: () => call<void>('DELETE', '/recovery/guardians'),
  createRecovery: (b: CreateRecoveryRequest) => call<RecoveryRequestStatus>('POST', '/recovery/requests', b),
  myRecovery: () => call<RecoveryRequestStatus>('GET', '/recovery/requests/mine'),
  cancelRecovery: (id: string) => call<void>('DELETE', `/recovery/requests/${enc(id)}`),
  recoveryShares: (id: string) => call<ReleasedSharesResponse>('GET', `/recovery/requests/${enc(id)}/shares`),
  pendingRecoveries: () => call<PendingRecoveryItem[]>('GET', '/recovery/requests/pending'),
  approveRecovery: (id: string, b: ApproveRecoveryRequest) => call<void>('POST', `/recovery/requests/${enc(id)}/approve`, b),
  refuseRecovery: (id: string) => call<void>('POST', `/recovery/requests/${enc(id)}/refuse`),

  auditList: (beforeSeq?: number, limit = 50) =>
    call<AuditListResponse>('GET', `/audit?limit=${limit}${beforeSeq !== undefined ? `&beforeSeq=${beforeSeq}` : ''}`),
  auditVerify: () => call<AuditVerifyResponse>('GET', '/audit/verify'),
  auditAnchors: () => call<AuditAnchorsResponse>('GET', '/audit/anchors'),
  transparency: (after: number) => call<TransparencyResponse>('GET', `/transparency?after=${after}&limit=1000`),
  auditAnchorNow: () => call<AuditAnchorsResponse>('POST', '/audit/anchors'),
  auditHead: (seq: number) => call<AuditHeadResponse>('GET', `/audit/head?seq=${seq}`),
  watermark: (code: string) => call<WatermarkLookupResponse>('GET', `/watermark/${enc(code)}`),

  adminOverview: () => call<AdminOverviewResponse>('GET', '/admin/overview'),
  adminDeleteTransfer: (id: string) => call<AdminDeleteTransferResponse>('DELETE', `/admin/transfers/${enc(id)}`),

  storageCreate: (b: CreateStorageRequest & { id: string }) => call<AppFile>('POST', '/storage', b),
  storageList: (q: StorageListQuery = {}) => call<StorageListResponse>('GET', `/storage${listQuery(q)}`),
  storageMetadata: (id: string) => call<AppFile>('GET', `/storage/${enc(id)}/metadata`),
  storageByNameHash: (nameHash: string, dirId: string | null) =>
    call<AppFile>('GET', `/storage/${enc(nameHash)}/name-hash${dirId ? `?dirId=${enc(dirId)}` : ''}`),
  storageRename: (id: string, b: RenameStorageRequest) => call<AppFile>('PUT', `/storage/${enc(id)}`, b),
  storageMoveMany: (b: MoveManyRequest) => call<CountResponse>('POST', '/storage/move-many', b),
  storageDelete: (id: string) => call<CountResponse>('DELETE', `/storage/${enc(id)}`),
  storageDeleteMany: (b: DeleteManyRequest) => call<CountResponse>('POST', '/storage/delete-many', b),
  storageStats: () => call<StorageStatsResponse>('POST', '/storage/stats'),
  storageSearch: (b: StorageSearchRequest) => call<AppFile[]>('POST', '/storage/search', b),
  storageUploadChunk: async (id: string, chunk: number, checksum: string, body: Uint8Array, signal?: AbortSignal) => {
    const res = await request('POST', `/storage/${enc(id)}?chunk=${chunk}&checksum=${enc(checksum)}`, {
      body: new Blob([body as Uint8Array<ArrayBuffer>]),
      contentType: 'application/octet-stream',
      accept: 'application/json',
      signal,
    });
    return (await res.json()) as AppFile;
  },
  storageDownloadChunk: async (id: string, chunk: number, signal?: AbortSignal) => {
    const res = await request('GET', `/storage/${enc(id)}?chunk=${chunk}`, { accept: 'application/octet-stream', signal });
    return new Uint8Array(await res.arrayBuffer());
  },
};

/* ---------------- guest links (no account, no token; crypto-spec section 10) ---------------- */

async function publicCall<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_PREFIX}${path}`, {
      method,
      headers: body === undefined ? { Accept: 'application/json' } : { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
    });
  } catch {
    throw new ApiError(0, 'NETWORK', 'The server could not be reached.');
  }
  if (!res.ok) {
    let code: ApiErrorCode = 'INTERNAL';
    let message: string | undefined;
    try {
      const j = (await res.json()) as Partial<ApiErrorBody>;
      if (typeof j.error === 'string') code = j.error;
      if (typeof j.message === 'string') message = j.message;
    } catch {
      /* non-JSON error body */
    }
    throw new ApiError(res.status, code, message);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export const guestApi = {
  landing: (linkId: string) => publicCall<GuestLanding>('GET', `/guest/${enc(linkId)}`),
  open: (linkId: string, proof: string) => publicCall<GuestOpenResponse>('POST', `/guest/${enc(linkId)}/open`, { proof }),
};

/** File-request links (crypto-spec section 14): public, no token. */
export const requestApi = {
  landing: (id: string) => publicCall<RequestLanding>('GET', `/request/${enc(id)}`),
  email: (id: string, email: string) => publicCall<void>('POST', `/request/${enc(id)}/email`, { email }),
  verify: (id: string, email: string, code: string) => publicCall<RequestVerifyResponse>('POST', `/request/${enc(id)}/verify`, { email, code }),
  upload: (id: string, b: RequestUploadRequest) => publicCall<CreateTransferResponse>('POST', `/request/${enc(id)}/uploads`, b),
  complete: (id: string, transferId: string, uploadToken: string) =>
    publicCall<CompleteTransferResponse>('POST', `/request/${enc(id)}/uploads/${enc(transferId)}/complete`, { uploadToken }),
};

export interface StorageListQuery {
  dirId?: string | null;
  order?: StorageOrder;
  orderBy?: StorageOrderBy;
  dirsOnly?: boolean;
}

function listQuery(q: StorageListQuery): string {
  const p = new URLSearchParams();
  if (q.dirId) p.set('dirId', q.dirId);
  if (q.order) p.set('order', q.order);
  if (q.orderBy) p.set('orderBy', q.orderBy);
  if (q.dirsOnly) p.set('dirsOnly', 'true');
  const s = p.toString();
  return s ? `?${s}` : '';
}

/* ---------------- object store (presigned URLs; no Authorization header, ever) ---------------- */

/** PUT the ciphertext with exactly the headers the API returned. XHR for upload progress. */
export function uploadObject(
  url: string,
  headers: Record<string, string>,
  body: Uint8Array,
  onProgress: (fraction: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === 'content-length') continue; // implied by the body; forbidden header
      xhr.setRequestHeader(k, v);
    }
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new ApiError(xhr.status, 'INTERNAL', `upload failed (${xhr.status})`)));
    xhr.onerror = () => reject(new ApiError(0, 'NETWORK', 'upload failed'));
    xhr.send(new Blob([body as Uint8Array<ArrayBuffer>]));
  });
}

export const UPLOAD_ATTEMPTS = 4;

/**
 * Upload with retries. After a failure the client asks the API for a fresh write-once URL; a 409
 * there means the object did land (only the response was lost), so the upload is done. Progress
 * restarts from zero on each attempt. Completion is still only what the API confirms at /complete.
 */
export async function uploadWithRetry(
  transferId: string,
  first: UploadTarget,
  body: Uint8Array,
  onProgress: (fraction: number) => void,
  deps: { put?: typeof uploadObject; fresh?: (id: string) => Promise<UploadUrlResponse>; wait?: (ms: number) => Promise<void> } = {},
): Promise<void> {
  const put = deps.put ?? uploadObject;
  const fresh = deps.fresh ?? api.uploadUrl;
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let target = first;
  for (let attempt = 1; ; attempt++) {
    try {
      onProgress(0);
      await put(target.url, target.headers, body, onProgress);
      return;
    } catch (e) {
      if (attempt >= UPLOAD_ATTEMPTS) throw e;
      await wait(1000 * 2 ** (attempt - 1));
      try {
        target = (await fresh(transferId)).upload;
      } catch (f) {
        if (f instanceof ApiError && f.status === 409) return; // already stored
        throw f;
      }
    }
  }
}

/** GET the ciphertext from a presigned URL, reporting progress. Bounded by maxBytes. */
export async function downloadObject(url: string, maxBytes: number, onProgress: (fraction: number) => void): Promise<Uint8Array> {
  let res: Response;
  try {
    res = await fetch(url, { method: 'GET', credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' });
  } catch {
    throw new ApiError(0, 'NETWORK', 'download failed');
  }
  if (!res.ok || !res.body) throw new ApiError(res.status, res.status === 403 ? 'GONE' : 'INTERNAL', `download failed (${res.status})`);
  const total = Number(res.headers.get('content-length') ?? 0);
  if (total > maxBytes) throw new ApiError(res.status, 'VALIDATION', 'object larger than declared');
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.length;
    if (received > maxBytes) {
      await reader.cancel();
      throw new ApiError(res.status, 'VALIDATION', 'object larger than declared');
    }
    chunks.push(value);
    if (total > 0) onProgress(received / total);
  }
  const out = new Uint8Array(received);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  onProgress(1);
  return out;
}
