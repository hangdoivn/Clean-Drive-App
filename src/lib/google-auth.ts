import { isStandalone } from './pwa';

/**
 * Google access tokens for Clean Drive, without a backend.
 *
 * Browser tab: Google Identity Services popup, as before. Read-only (metadata) tokens are
 *   kept in localStorage until they expire (max 1 hour), so closing and reopening the
 *   browser within that hour needs no new sign-in.
 * Installed app (home screen): popups do not work there, so the OAuth redirect flow is used
 *   (response_type=token). On launch it first tries prompt=none, which returns a fresh token
 *   without any screen as long as the Google session in the app is alive.
 *
 * Tokens that can modify Drive (full drive scope) are never written to localStorage; they
 * live in memory and sessionStorage only (sessionStorage survives the redirect round trip).
 * The redirect flow needs https://<host>/clean-drive registered as an authorized redirect
 * URI on the OAuth client in Google Cloud Console.
 */

export const READ_SCOPE = 'https://www.googleapis.com/auth/drive.metadata.readonly';
export const WRITE_SCOPE = 'https://www.googleapis.com/auth/drive';

const DEFAULT_GOOGLE_CLIENT_ID = '896234921104-0804kgr66honmum9b4n88ujs8njknc51.apps.googleusercontent.com';
const AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const PERSISTED_KEY = 'hangdoi-clean-drive-token-v1';
const SESSION_KEY = 'hangdoi-clean-drive-session-token-v1';
const PENDING_REDIRECT_KEY = 'hangdoi-clean-drive-oauth-pending';
const SILENT_TRIED_KEY = 'hangdoi-clean-drive-silent-tried';
const EXPIRY_MARGIN_MS = 60_000;

export type StoredToken = { token: string; expiresAt: number; scopes: string[] };

type TokenResponse = {
  access_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
};

type TokenClient = {
  requestAccessToken: (config?: { prompt?: string }) => void;
};

declare global {
  interface Window {
    google?: {
      accounts: {
        oauth2: {
          initTokenClient: (config: {
            client_id: string;
            scope: string;
            login_hint?: string;
            include_granted_scopes?: boolean;
            callback: (response: TokenResponse) => void;
            error_callback?: (error: { type?: string; message?: string }) => void;
          }) => TokenClient;
        };
      };
    };
  }
}

function getClientId(): string {
  return (import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined) || DEFAULT_GOOGLE_CLIENT_ID;
}

function storage(kind: 'local' | 'session'): Storage | undefined {
  try {
    return kind === 'local' ? window.localStorage : window.sessionStorage;
  } catch {
    return undefined;
  }
}

/** A full-drive token also satisfies metadata reads. */
export function tokenCovers(token: StoredToken, scope: string, now = Date.now(), minValidMs = EXPIRY_MARGIN_MS): boolean {
  if (token.expiresAt <= now + Math.max(EXPIRY_MARGIN_MS, minValidMs)) return false;
  return token.scopes.includes(scope) || (scope === READ_SCOPE && token.scopes.includes(WRITE_SCOPE));
}

export function isReadOnlyToken(token: StoredToken): boolean {
  return !token.scopes.includes(WRITE_SCOPE);
}

function readTokens(store: Storage | undefined, key: string): StoredToken[] {
  try {
    const parsed = JSON.parse(store?.getItem(key) ?? '[]') as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is StoredToken =>
      typeof item?.token === 'string' && typeof item?.expiresAt === 'number' && Array.isArray(item?.scopes));
  } catch {
    return [];
  }
}

let tokens: StoredToken[] | undefined;

function liveTokens(): StoredToken[] {
  if (!tokens) {
    const all = [...readTokens(storage('session'), SESSION_KEY), ...readTokens(storage('local'), PERSISTED_KEY)];
    tokens = all.filter((token, index) => all.findIndex((other) => other.token === token.token) === index);
  }
  const now = Date.now();
  tokens = tokens.filter((token) => token.expiresAt > now);
  return tokens;
}

function persist() {
  const live = liveTokens();
  try {
    storage('local')?.setItem(PERSISTED_KEY, JSON.stringify(live.filter(isReadOnlyToken)));
    storage('session')?.setItem(SESSION_KEY, JSON.stringify(live));
  } catch {
    // Storage full or blocked: tokens stay in memory for this page.
  }
}

export function rememberToken(token: StoredToken) {
  tokens = [token, ...liveTokens().filter((item) => item.token !== token.token)];
  persist();
}

export function findToken(scope: string, minValidMs = EXPIRY_MARGIN_MS): StoredToken | undefined {
  const now = Date.now();
  return liveTokens().find((token) => tokenCovers(token, scope, now, minValidMs));
}

/** Drop a token Google rejected (revoked or expired early) so the next call asks for a new one. */
export function forgetToken(value: string) {
  tokens = liveTokens().filter((token) => token.token !== value);
  persist();
}

/** Sign this device out of Clean Drive (Google's own session is untouched). */
export function forgetAllTokens() {
  tokens = [];
  try {
    storage('local')?.removeItem(PERSISTED_KEY);
    storage('session')?.removeItem(SESSION_KEY);
    storage('session')?.removeItem(SILENT_TRIED_KEY);
  } catch {
    // Nothing stored.
  }
}

// ---------------------------------------------------------------------------
// Redirect flow (installed app)

type PendingRedirect = { state: string; silent: boolean };

export type RedirectOutcome =
  | { ok: true; token: StoredToken }
  | { ok: false; error: string; silent: boolean };

export function redirectUri(): string {
  return `${window.location.origin}/clean-drive`;
}

export function buildAuthUrl(options: {
  clientId: string;
  redirectUri: string;
  scopes: string[];
  state: string;
  loginHint?: string;
  silent: boolean;
}): string {
  const params = new URLSearchParams({
    client_id: options.clientId,
    redirect_uri: options.redirectUri,
    response_type: 'token',
    scope: options.scopes.join(' '),
    include_granted_scopes: 'true',
    state: options.state,
  });
  if (options.loginHint) params.set('login_hint', options.loginHint);
  if (options.silent) params.set('prompt', 'none');
  return `${AUTH_ENDPOINT}?${params.toString()}`;
}

/** Reads Google's answer from the URL after a redirect sign-in. Pure, for testing. */
export function parseRedirect(
  hash: string,
  search: string,
  pending: PendingRedirect | undefined,
  now = Date.now(),
): RedirectOutcome | undefined {
  const fromHash = new URLSearchParams(hash.replace(/^#/, ''));
  const fromQuery = new URLSearchParams(search.replace(/^\?/, ''));
  const answer = fromHash.has('state') ? fromHash : fromQuery.has('state') ? fromQuery : undefined;
  if (!answer || !(answer.has('access_token') || answer.has('error'))) return undefined;
  if (!pending || answer.get('state') !== pending.state) return { ok: false, error: 'state_mismatch', silent: false };
  if (answer.has('error')) return { ok: false, error: answer.get('error') || 'unknown', silent: pending.silent };
  const expiresIn = Math.max(60, Number(answer.get('expires_in')) || 3600);
  return {
    ok: true,
    token: {
      token: answer.get('access_token')!,
      expiresAt: now + expiresIn * 1000,
      scopes: (answer.get('scope') || '').split(' ').filter(Boolean),
    },
  };
}

let redirectOutcome: RedirectOutcome | undefined;

/** Call once at startup, before rendering: stores the token and strips it from the URL. */
export function completeRedirectSignIn() {
  let pending: PendingRedirect | undefined;
  try {
    pending = JSON.parse(storage('session')?.getItem(PENDING_REDIRECT_KEY) ?? 'null') ?? undefined;
  } catch {
    pending = undefined;
  }
  const outcome = parseRedirect(window.location.hash, window.location.search, pending);
  if (!outcome) return;

  storage('session')?.removeItem(PENDING_REDIRECT_KEY);
  window.history.replaceState(window.history.state, '', window.location.pathname);
  if (outcome.ok) {
    rememberToken(outcome.token);
    storage('session')?.removeItem(SILENT_TRIED_KEY);
  }
  redirectOutcome = outcome;
}

/** The result of a redirect sign-in that just completed, once. */
export function takeRedirectOutcome(): RedirectOutcome | undefined {
  const outcome = redirectOutcome;
  redirectOutcome = undefined;
  return outcome;
}

export function describeAuthError(error: string): string {
  switch (error) {
    case 'access_denied':
      return 'Bạn chưa cấp quyền truy cập Google Drive cho Clean Drive.';
    case 'state_mismatch':
      return 'Phiên đăng nhập Google không khớp. Hãy bấm Kết nối lại.';
    case 'login_required':
    case 'interaction_required':
    case 'consent_required':
    case 'account_selection_required':
      return 'Phiên Google cần xác nhận lại. Bấm Kết nối lại Drive.';
    default:
      return `Google từ chối đăng nhập (${error}). Hãy thử kết nối lại.`;
  }
}

function startRedirect(loginHint: string | undefined, silent: boolean): Promise<string> {
  const state = typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
  storage('session')?.setItem(PENDING_REDIRECT_KEY, JSON.stringify({ state, silent } satisfies PendingRedirect));
  // One consent for reading and cleaning: a later write redirect would lose what was selected.
  window.location.assign(buildAuthUrl({
    clientId: getClientId(),
    redirectUri: redirectUri(),
    scopes: [READ_SCOPE, WRITE_SCOPE],
    state,
    loginHint,
    silent,
  }));
  // The page is navigating to Google; nothing resolves here.
  return new Promise(() => undefined);
}

// ---------------------------------------------------------------------------
// Popup flow (browser tab)

async function waitForGoogleIdentity(): Promise<NonNullable<Window['google']>> {
  const started = Date.now();
  while (!window.google?.accounts?.oauth2) {
    if (Date.now() - started > 8000) throw new Error('Không tải được Google Identity Services.');
    await new Promise((resolve) => window.setTimeout(resolve, 100));
  }
  return window.google;
}

function popupToken(scope: string, loginHint: string | undefined, silent: boolean): Promise<string> {
  return waitForGoogleIdentity().then((google) => new Promise<string>((resolve, reject) => {
    const timeoutId = window.setTimeout(() => {
      reject(new Error(silent
        ? 'Không thể khôi phục phiên Google tự động.'
        : 'Phiên cấp quyền đã hết thời gian. Hãy thử kết nối lại.'));
    }, silent ? 10_000 : 120_000);

    const client = google.accounts.oauth2.initTokenClient({
      client_id: getClientId(),
      scope,
      ...(loginHint ? { login_hint: loginHint } : {}),
      // Keep read tokens read-only so they are safe to remember across browser restarts.
      include_granted_scopes: scope !== READ_SCOPE,
      callback: (response) => {
        window.clearTimeout(timeoutId);
        if (response.error || !response.access_token) {
          reject(new Error(response.error_description || describeAuthError(response.error || 'unknown')));
          return;
        }
        const expiresIn = Math.max(60, response.expires_in ?? 3600);
        rememberToken({
          token: response.access_token,
          expiresAt: Date.now() + expiresIn * 1000,
          scopes: (response.scope || scope).split(' ').filter(Boolean),
        });
        resolve(response.access_token);
      },
      error_callback: (error) => {
        window.clearTimeout(timeoutId);
        reject(new Error(error.type === 'popup_failed_to_open'
          ? 'Trình duyệt đã chặn cửa sổ đăng nhập Google. Hãy bấm lại nút Kết nối.'
          : error.type === 'popup_closed'
            ? 'Cửa sổ đăng nhập Google đã bị đóng.'
            : error.message || 'Không mở được đăng nhập Google.'));
      },
    });
    client.requestAccessToken({ prompt: silent ? 'none' : '' });
  }));
}

export async function requestAccessToken(
  scope: string,
  loginHint?: string,
  mode: 'interactive' | 'silent' = 'interactive',
  /** Ask for a new token unless the cached one stays valid this long (e.g. for a long batch). */
  options: { minValidMs?: number } = {},
): Promise<string> {
  // In the installed app a fresh token means leaving the page, so there any usable token is
  // used and a batch that outlives it pauses instead (see setTrashState).
  const existing = findToken(scope, isStandalone() ? undefined : options.minValidMs);
  if (existing) return existing.token;

  if (isStandalone()) {
    if (mode === 'silent') {
      // One automatic attempt per app session, so a failed prompt=none can never loop.
      if (storage('session')?.getItem(SILENT_TRIED_KEY)) throw new Error(describeAuthError('login_required'));
      storage('session')?.setItem(SILENT_TRIED_KEY, '1');
    }
    return startRedirect(loginHint, mode === 'silent');
  }
  return popupToken(scope, loginHint, mode === 'silent');
}
