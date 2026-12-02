import type { DriveFile, DrivePermission, DriveSnapshot, StorageQuota } from '../types';
import { applyDriveChangesToMap } from './drive-changes';
import { scanByCreatedTime, type ScanPage } from './partitioned-scan';
import { forgetToken, READ_SCOPE, requestAccessToken, WRITE_SCOPE } from './google-auth';

const API_ROOT = 'https://www.googleapis.com/drive/v3';

export { requestAccessToken } from './google-auth';

class DriveApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly reason?: string,
  ) {
    super(message);
  }
}

function isUnauthorized(error: unknown): boolean {
  return error instanceof DriveApiError && error.status === 401;
}

/** Runs a Drive call; if Google rejects the token (revoked/expired early), forgets it and retries once. */
async function withToken<T>(
  scope: string,
  run: (token: string) => Promise<T>,
  loginHint?: string,
  mode: 'interactive' | 'silent' = 'interactive',
): Promise<T> {
  const token = await requestAccessToken(scope, loginHint, mode);
  try {
    return await run(token);
  } catch (error) {
    if (!isUnauthorized(error)) throw error;
    forgetToken(token);
    return run(await requestAccessToken(scope, loginHint, mode));
  }
}

async function driveFetch<T>(path: string, token: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_ROOT}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  });

  if (!response.ok) {
    const detail = (await response.json().catch(() => null)) as {
      error?: { message?: string; errors?: { reason?: string }[] };
    } | null;
    throw new DriveApiError(
      detail?.error?.message || `Google Drive trả về lỗi ${response.status}.`,
      response.status,
      detail?.error?.errors?.[0]?.reason,
    );
  }

  return response.status === 204 ? (undefined as T) : ((await response.json()) as T);
}

const FILE_FIELDS = [
  'id', 'name', 'mimeType', 'size', 'quotaBytesUsed', 'md5Checksum',
  'createdTime', 'modifiedTime', 'viewedByMeTime', 'parents', 'ownedByMe',
  'starred', 'trashed', 'capabilities/canTrash', 'appProperties',
  'owners(displayName,emailAddress)',
].join(',');
// webViewLink is derived from the id instead (see driveLink) to keep each page smaller.

type DriveAbout = {
  storageQuota?: StorageQuota;
  user?: { displayName?: string; emailAddress?: string };
};

export type DriveAccount = {
  quota: StorageQuota;
  email?: string;
  displayName?: string;
};

export type DriveSyncResult = {
  snapshot: DriveSnapshot;
  mode: 'full' | 'incremental';
  changesApplied: number;
  /** Drive API calls made and wall time, so slow syncs can be measured on real devices. */
  stats: { requests: number; durationMs: number };
  indexPatch?: {
    upsertFiles: DriveFile[];
    removedIds: string[];
  };
};

async function getAbout(token: string): Promise<DriveAbout> {
  const aboutFields = 'storageQuota(limit,usage,usageInDrive,usageInDriveTrash),user(displayName,emailAddress)';
  return driveFetch<DriveAbout>(`/about?fields=${encodeURIComponent(aboutFields)}`, token);
}

async function getStartPageToken(token: string): Promise<string> {
  const response = await driveFetch<{ startPageToken: string }>(
    '/changes/startPageToken?supportsAllDrives=true',
    token,
  );
  return response.startPageToken;
}

async function fullScan(
  token: string,
  about: DriveAbout,
  onProgress: (itemsFound: number) => void,
): Promise<DriveSyncResult> {
  const started = Date.now();
  // Taken before listing so the next incremental sync replays anything changed mid-scan.
  const startToken = await getStartPageToken(token);

  const result = await scanByCreatedTime((query, pageToken) => {
    const params = new URLSearchParams({
      q: query,
      // Required by the scanner: a sorted page tells it which part of a range is still unread.
      orderBy: 'createdTime',
      spaces: 'drive',
      corpora: 'user',
      pageSize: '1000',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
      fields: `nextPageToken,incompleteSearch,files(${FILE_FIELDS})`,
    });
    if (pageToken) params.set('pageToken', pageToken);
    return withBackoff(() => driveFetch<ScanPage>(`/files?${params.toString()}`, token));
  }, { onProgress });

  return {
    mode: 'full',
    changesApplied: result.files.length,
    stats: { requests: result.requests + 2, durationMs: Date.now() - started },
    snapshot: {
      files: result.files,
      quota: about.storageQuota ?? {},
      displayName: about.user?.displayName,
      email: about.user?.emailAddress,
      incompleteSearch: result.incompleteSearch,
      changePageToken: startToken,
      lastSyncedAt: new Date().toISOString(),
    },
  };
}

async function incrementalSync(
  token: string,
  about: DriveAbout,
  cached: DriveSnapshot,
  onProgress: (itemsFound: number) => void,
): Promise<DriveSyncResult> {
  const started = Date.now();
  let requests = 1;
  const filesById = new Map(cached.files.map((file) => [file.id, file]));
  let pageToken = cached.changePageToken!;
  let newStartPageToken = pageToken;
  let applied = 0;
  const indexPatch = new Map<string, DriveFile | null>();

  do {
    const params = new URLSearchParams({
      pageToken,
      pageSize: '1000',
      spaces: 'drive',
      includeRemoved: 'true',
      restrictToMyDrive: 'false',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
      fields: `nextPageToken,newStartPageToken,changes(fileId,removed,file(${FILE_FIELDS}))`,
    });

    const page = await driveFetch<{
      nextPageToken?: string;
      newStartPageToken?: string;
      changes?: { fileId?: string; removed?: boolean; file?: DriveFile }[];
    }>(`/changes?${params.toString()}`, token);
    requests += 1;

    for (const change of page.changes ?? []) {
      const id = change.fileId || change.file?.id;
      if (!id) continue;
      if (change.removed || change.file?.trashed) indexPatch.set(id, null);
      else if (change.file) indexPatch.set(id, change.file);
    }

    applied += applyDriveChangesToMap(filesById, page.changes ?? []);

    onProgress(applied);
    if (page.newStartPageToken) newStartPageToken = page.newStartPageToken;
    pageToken = page.nextPageToken ?? '';
    if (pageToken) await new Promise((resolve) => window.setTimeout(resolve, 0));
  } while (pageToken);

  return {
    mode: 'incremental',
    changesApplied: applied,
    stats: { requests, durationMs: Date.now() - started },
    indexPatch: {
      upsertFiles: [...indexPatch.values()].filter((file): file is DriveFile => Boolean(file)),
      removedIds: [...indexPatch.entries()]
        .filter(([, file]) => file === null)
        .map(([id]) => id),
    },
    snapshot: {
      files: [...filesById.values()],
      quota: about.storageQuota ?? {},
      displayName: about.user?.displayName,
      email: about.user?.emailAddress,
      incompleteSearch: false,
      changePageToken: newStartPageToken,
      lastSyncedAt: new Date().toISOString(),
    },
  };
}

export async function syncGoogleDrive(
  cached: DriveSnapshot | undefined,
  onProgress: (itemsFound: number) => void,
  authMode: 'interactive' | 'silent' = 'interactive',
  /** Called as soon as quota and account are known, long before the file listing finishes. */
  onAccount?: (account: DriveAccount) => void,
): Promise<DriveSyncResult> {
  let token = '';
  const about = await withToken(READ_SCOPE, (value) => {
    token = value;
    return getAbout(value);
  }, cached?.email, authMode);
  const email = about.user?.emailAddress;
  onAccount?.({ quota: about.storageQuota ?? {}, email, displayName: about.user?.displayName });

  if (cached?.changePageToken && cached.email && email === cached.email) {
    try {
      return await incrementalSync(token, about, cached, onProgress);
    } catch (error) {
      if (!(error instanceof DriveApiError) || ![400, 404, 410].includes(error.status)) throw error;
    }
  }

  return fullScan(token, about, onProgress);
}

export async function scanGoogleDrive(onProgress: (itemsFound: number) => void): Promise<DriveSnapshot> {
  return (await syncGoogleDrive(undefined, onProgress)).snapshot;
}

async function withBackoff<T>(operation: () => Promise<T>, maxAttempts = 4): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (error instanceof DriveApiError) {
        const rateLimited = error.status === 429 || (
          error.status === 403 && ['rateLimitExceeded', 'userRateLimitExceeded'].includes(error.reason ?? '')
        );
        if (!rateLimited && error.status < 500) throw error;
      }
      if (attempt === maxAttempts - 1) break;
      const delay = 500 * 2 ** attempt + Math.random() * 250;
      await new Promise((resolve) => window.setTimeout(resolve, delay));
    }
  }
  throw lastError;
}

/** Drive allows only a few writes per second per user; a small pool plus backoff stays under it. */
const TRASH_CONCURRENCY = 4;
/** Rough pace of the pool above, used to ask for a token that outlives the batch. */
const ESTIMATED_WRITES_PER_SECOND = 4;
/** Google access tokens live one hour; never ask for more than that. */
const MAX_TOKEN_VALIDITY_MS = 55 * 60_000;

export type TrashBatchResult = {
  succeeded: string[];
  failed: { id: string; message: string }[];
  /** Not done because the Google session expired mid-batch: run these again after signing in. */
  pending: DriveFile[];
};

async function setTrashState(
  files: DriveFile[],
  trashed: boolean,
  onProgress: (completed: number) => void,
): Promise<TrashBatchResult> {
  // Asked for while the user's click still allows a sign-in popup, so a batch that fits in the
  // hour never runs into an expired token.
  const expectedMs = (files.length / ESTIMATED_WRITES_PER_SECOND) * 1000 + 5 * 60_000;
  const token = await requestAccessToken(WRITE_SCOPE, undefined, 'interactive', {
    minValidMs: Math.min(expectedMs, MAX_TOKEN_VALIDITY_MS),
  });
  const succeeded: string[] = [];
  const failed: { id: string; message: string }[] = [];
  const pending: DriveFile[] = [];
  let next = 0;
  let expired = false;

  const worker = async () => {
    while (!expired && next < files.length) {
      const file = files[next];
      next += 1;
      try {
        await withBackoff(() => driveFetch(`/files/${encodeURIComponent(file.id)}?fields=id,trashed&supportsAllDrives=true`, token, {
          method: 'PATCH',
          body: JSON.stringify({ trashed }),
        }), 6);
        succeeded.push(file.id);
      } catch (error) {
        if (isUnauthorized(error)) {
          // The session ran out: stop here and hand the rest back instead of failing every file.
          expired = true;
          pending.push(file);
          continue;
        }
        failed.push({ id: file.id, message: error instanceof Error ? error.message : 'Lỗi không xác định' });
      }
      onProgress(succeeded.length + failed.length);
    }
  };

  await Promise.all(Array.from({ length: Math.min(TRASH_CONCURRENCY, files.length) }, worker));
  if (expired) {
    forgetToken(token);
    pending.push(...files.slice(next));
  }
  return { succeeded, failed, pending };
}

export function moveFilesToTrash(
  files: DriveFile[],
  onProgress: (completed: number) => void,
) {
  return setTrashState(files, true, onProgress);
}

export function restoreFilesFromTrash(
  files: DriveFile[],
  onProgress: (completed: number) => void,
) {
  return setTrashState(files, false, onProgress);
}

/**
 * Permanently deletes every file in the signed-in user's Drive trash
 * (files.emptyTrash). Irreversible: callers must confirm with the user first.
 */
export async function emptyTrash(): Promise<void> {
  await withToken(WRITE_SCOPE, (token) => withBackoff(() => driveFetch<void>('/files/trash', token, { method: 'DELETE' })));
}

export async function updateProjectFolderMetadata(
  folderId: string,
  /** A null value deletes that key. */
  appProperties: Record<string, string | null>,
): Promise<void> {
  await withToken(WRITE_SCOPE, (token) => withBackoff(() => driveFetch(
    `/files/${encodeURIComponent(folderId)}?fields=id,appProperties`,
    token,
    { method: 'PATCH', body: JSON.stringify({ appProperties }) },
  )));
}


export function listFilePermissions(fileId: string): Promise<DrivePermission[]> {
  return withToken(READ_SCOPE, (token) => listPermissionsWith(fileId, token));
}

async function listPermissionsWith(fileId: string, token: string): Promise<DrivePermission[]> {
  const permissions: DrivePermission[] = [];
  let pageToken: string | undefined;

  do {
    const params = new URLSearchParams({
      pageSize: '100',
      supportsAllDrives: 'true',
      fields: 'nextPageToken,permissions(id,type,role,emailAddress,domain,displayName,allowFileDiscovery,deleted,expirationTime,pendingOwner,permissionDetails(inherited,inheritedFrom,permissionType,role))',
    });
    if (pageToken) params.set('pageToken', pageToken);

    const page = await driveFetch<{
      nextPageToken?: string;
      permissions?: DrivePermission[];
    }>(`/files/${encodeURIComponent(fileId)}/permissions?${params.toString()}`, token);

    permissions.push(...(page.permissions ?? []));
    pageToken = page.nextPageToken;
  } while (pageToken);

  return permissions;
}

export async function removeFilePermission(fileId: string, permissionId: string): Promise<void> {
  await withToken(WRITE_SCOPE, (token) => withBackoff(() => driveFetch<void>(
    `/files/${encodeURIComponent(fileId)}/permissions/${encodeURIComponent(permissionId)}?supportsAllDrives=true`,
    token,
    { method: 'DELETE' },
  )));
}
