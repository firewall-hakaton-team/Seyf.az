import { createContext, useContext } from 'react';
import type { MeResponse } from '@seyf/contracts';
import type { IdentityKeys } from '@seyf/crypto';
import type { Session } from './auth';
import type { UserDb } from './db';
import type { ThemePref } from './theme';

export type AnchorState =
  | { status: 'checking' }
  | { status: 'first' }
  | { status: 'ok'; seq: number }
  | { status: 'changed'; seq: number; detail: string }
  | { status: 'error' };

export interface AppCtx {
  session: Session;
  me: MeResponse;
  db: UserDb;
  keys: IdentityKeys;
  ownFp: string;
  isAuditor: boolean;
  isAdmin: boolean;
  isApprover: boolean;
  anchor: AnchorState;
  theme: ThemePref;
  setTheme: (t: ThemePref) => void;
}

export const Ctx = createContext<AppCtx | null>(null);

export function useApp(): AppCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error('useApp outside the app shell');
  return c;
}
