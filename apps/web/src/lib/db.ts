/**
 * Per-user IndexedDB database ("seyf-user-<userId>"). Holds, on THIS device only:
 *  - keys     : the user's own secret and public keys as raw bytes (not encrypted at rest — the UI says so)
 *  - pin      : the own-key pin {userId, edPk, xPk}, written only at key generation and recovery
 *  - contacts : contact pins {userId, fp, firstSeen, verified, …}
 *  - keylog   : local log of trust decisions (first contacts, accepted key changes, verifications)
 *  - meta     : the highest audit head seen
 *  - sent     : names of files this user sent (the server never learns them), for the Sent list
 * The recovery code is never stored anywhere.
 */

export interface StoredKeys {
  userId: string;
  edPk: Uint8Array;
  edSk: Uint8Array;
  xPk: Uint8Array;
  xSk: Uint8Array;
  storedAt: string;
}

export interface OwnPin {
  userId: string;
  edPk: Uint8Array;
  xPk: Uint8Array;
  pinnedAt: string;
  source: 'generated' | 'recovered';
}

export interface ContactPin {
  userId: string;
  /** 32-byte fingerprint over (user id, ed_pk, x_pk) */
  fp: Uint8Array;
  fpText: string;
  /** Directory data at pin time. Not signed — shown as "directory says". */
  email: string;
  displayName: string;
  firstSeen: string;
  lastSeen: string;
  verified: boolean;
  verifiedAt: string | null;
}

export type KeyLogKind =
  | 'first-contact'
  | 'key-change-accepted'
  | 'key-change-blocked'
  | 'sender-key-changed'
  | 'marked-verified'
  | 'unmarked-verified';

export interface KeyLogEntry {
  id?: number;
  at: string;
  kind: KeyLogKind;
  userId: string;
  email: string;
  oldFp: string | null;
  newFp: string | null;
}

export interface AuditHeadMemo {
  seq: number;
  hash: string;
  seenAt: string;
}

export interface SentNote {
  transferId: string;
  name: string;
  size: number;
}

type StoreName = 'keys' | 'pin' | 'contacts' | 'keylog' | 'meta' | 'sent';

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('IndexedDB request failed'));
  });
}

/** Verified state of the key transparency log on this device (#27). */
export interface TransparencyCheckpoint {
  /** the server's log key, pinned on the first sync */
  publicKey: string;
  seq: number;
  hash: string;
  /** newest logged key-record hash per user; null after a reset */
  latest: Record<string, string | null>;
}

export class UserDb {
  private constructor(
    private readonly db: IDBDatabase,
    readonly userId: string,
  ) {}

  static open(userId: string): Promise<UserDb> {
    return new Promise((resolve, reject) => {
      const r = indexedDB.open(`seyf-user-${userId}`, 1);
      r.onupgradeneeded = () => {
        const db = r.result;
        db.createObjectStore('keys');
        db.createObjectStore('pin');
        db.createObjectStore('contacts', { keyPath: 'userId' });
        db.createObjectStore('keylog', { keyPath: 'id', autoIncrement: true });
        db.createObjectStore('meta');
        db.createObjectStore('sent', { keyPath: 'transferId' });
      };
      r.onsuccess = () => resolve(new UserDb(r.result, userId));
      r.onerror = () => reject(r.error ?? new Error('IndexedDB unavailable'));
      r.onblocked = () => reject(new Error('IndexedDB blocked by another tab'));
    });
  }

  private store(name: StoreName, mode: IDBTransactionMode): IDBObjectStore {
    return this.db.transaction(name, mode).objectStore(name);
  }

  private get<T>(name: StoreName, key: IDBValidKey): Promise<T | undefined> {
    return req(this.store(name, 'readonly').get(key) as IDBRequest<T | undefined>);
  }

  private async put(name: StoreName, value: unknown, key?: IDBValidKey): Promise<void> {
    await req(this.store(name, 'readwrite').put(value, key));
  }

  /* keys + pin */
  getKeys(): Promise<StoredKeys | undefined> {
    return this.get<StoredKeys>('keys', 'self');
  }
  getPin(): Promise<OwnPin | undefined> {
    return this.get<OwnPin>('pin', 'self');
  }
  /** Keys and own pin are written together, in one transaction. */
  saveKeysAndPin(keys: StoredKeys, pin: OwnPin): Promise<void> {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(['keys', 'pin'], 'readwrite');
      tx.objectStore('keys').put(keys, 'self');
      tx.objectStore('pin').put(pin, 'self');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('could not store keys'));
      tx.onabort = () => reject(tx.error ?? new Error('could not store keys'));
    });
  }

  /* contacts */
  getContact(userId: string): Promise<ContactPin | undefined> {
    return this.get<ContactPin>('contacts', userId);
  }
  putContact(c: ContactPin): Promise<void> {
    return this.put('contacts', c);
  }
  async listContacts(): Promise<ContactPin[]> {
    const all = await req(this.store('contacts', 'readonly').getAll() as IDBRequest<ContactPin[]>);
    return all.sort((a, b) => a.email.localeCompare(b.email));
  }

  /* key log */
  async log(entry: Omit<KeyLogEntry, 'id' | 'at'>): Promise<void> {
    await req(this.store('keylog', 'readwrite').add({ ...entry, at: new Date().toISOString() }));
  }
  async listLog(): Promise<KeyLogEntry[]> {
    const all = await req(this.store('keylog', 'readonly').getAll() as IDBRequest<KeyLogEntry[]>);
    return all.reverse();
  }

  /* audit head memo */
  getAuditHead(): Promise<AuditHeadMemo | undefined> {
    return this.get<AuditHeadMemo>('meta', 'auditHead');
  }
  setAuditHead(h: AuditHeadMemo): Promise<void> {
    return this.put('meta', h, 'auditHead');
  }

  /* key transparency checkpoint */
  getTransparency(): Promise<TransparencyCheckpoint | undefined> {
    return this.get<TransparencyCheckpoint>('meta', 'transparency');
  }
  setTransparency(c: TransparencyCheckpoint): Promise<void> {
    return this.put('meta', c, 'transparency');
  }

  /* sent notes */
  putSent(n: SentNote): Promise<void> {
    return this.put('sent', n);
  }
  async sentNotes(): Promise<Map<string, SentNote>> {
    const all = await req(this.store('sent', 'readonly').getAll() as IDBRequest<SentNote[]>);
    return new Map(all.map((n) => [n.transferId, n]));
  }

  close(): void {
    this.db.close();
  }
}
