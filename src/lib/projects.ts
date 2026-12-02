import type { DriveFile, ProjectMetadataInput, ProjectStatus, ProjectStorageEntry, RetentionPolicyId } from '../types';

export const PROJECT_PROP = 'hangdoiProject';
export const PROJECT_NAME_PROP = 'hangdoiProjectName';
export const PROJECT_CLIENT_PROP = 'hangdoiClient';
export const PROJECT_STATUS_PROP = 'hangdoiStatus';
export const PROJECT_ID_PROP = 'hangdoiProjectId';
export const RETENTION_POLICY_PROP = 'hangdoiRetentionPolicy';
/** Set when a plain folder was tagged only to lock it ("Khoá: đang chạy"); unlocking removes the tag. */
export const LOCK_ONLY_PROP = 'hangdoiLockOnly';
/** In-memory only: the folder's status comes from Hang Đôi OS (see applyCoreProjectOverlay). */
export const CORE_SYNCED_PROP = 'hangdoiCoreSynced';

export function isLockOnlyFolder(file: DriveFile): boolean {
  return file.appProperties?.[LOCK_ONLY_PROP] === '1';
}

/**
 * appProperties that lock or unlock a folder. Locking a plain folder tags it lock-only; unlocking
 * such a folder deletes the tag again (null removes a key in Drive), so the folder goes back to
 * exactly how it was. A real project keeps its tag and is marked delivered when unlocked.
 */
export function lockAppProperties(folder: DriveFile, locked: boolean): Record<string, string | null> {
  if (locked) {
    return isProjectFolder(folder)
      ? { [PROJECT_STATUS_PROP]: 'active' }
      : { [PROJECT_PROP]: '1', [PROJECT_STATUS_PROP]: 'active', [LOCK_ONLY_PROP]: '1' };
  }
  if (isLockOnlyFolder(folder)) {
    return { [PROJECT_PROP]: null, [PROJECT_STATUS_PROP]: null, [LOCK_ONLY_PROP]: null };
  }
  return { [PROJECT_STATUS_PROP]: 'delivered' };
}

const FOLDER_MIME = 'application/vnd.google-apps.folder';

function bytesOf(file: DriveFile): bigint {
  return BigInt(file.quotaBytesUsed || file.size || '0');
}

export function readProjectStatus(file: DriveFile): ProjectStatus | undefined {
  const value = file.appProperties?.[PROJECT_STATUS_PROP];
  return value === 'active' || value === 'delivered' || value === 'archive' ? value : undefined;
}

export function readRetentionPolicyId(file: DriveFile): RetentionPolicyId | undefined {
  const value = file.appProperties?.[RETENTION_POLICY_PROP];
  return value === 'hospitality' || value === 'fnb-retainer' || value === 'event' || value === 'internal'
    ? value
    : undefined;
}

export function isProjectFolder(file: DriveFile): boolean {
  return file.mimeType === FOLDER_MIME && file.appProperties?.[PROJECT_PROP] === '1';
}

export function projectMetadataFromFolder(file: DriveFile) {
  return {
    tagged: isProjectFolder(file),
    name: file.appProperties?.[PROJECT_NAME_PROP] || file.name,
    client: file.appProperties?.[PROJECT_CLIENT_PROP],
    status: readProjectStatus(file),
    coreProjectId: file.appProperties?.[PROJECT_ID_PROP],
    retentionPolicyId: readRetentionPolicyId(file),
  };
}


function nearestProjectFolder(
  file: DriveFile,
  byId: Map<string, DriveFile>,
  memo: Map<string, DriveFile | undefined>,
  visiting = new Set<string>(),
): DriveFile | undefined {
  if (memo.has(file.id)) return memo.get(file.id);
  if (visiting.has(file.id)) return undefined;
  visiting.add(file.id);

  if (isProjectFolder(file)) {
    memo.set(file.id, file);
    visiting.delete(file.id);
    return file;
  }

  const parentId = file.parents?.[0];
  const parent = parentId ? byId.get(parentId) : undefined;
  const project = parent ? nearestProjectFolder(parent, byId, memo, visiting) : undefined;
  memo.set(file.id, project);
  visiting.delete(file.id);
  return project;
}

function topKnownFolder(
  file: DriveFile,
  byId: Map<string, DriveFile>,
  memo: Map<string, DriveFile | undefined>,
  visiting = new Set<string>(),
): DriveFile | undefined {
  if (memo.has(file.id)) return memo.get(file.id);
  if (visiting.has(file.id)) return undefined;
  visiting.add(file.id);

  const parentId = file.parents?.[0];
  if (!parentId || !byId.has(parentId)) {
    const top = file.mimeType === FOLDER_MIME ? file : undefined;
    memo.set(file.id, top);
    visiting.delete(file.id);
    return top;
  }

  const parent = byId.get(parentId);
  if (!parent) {
    memo.set(file.id, undefined);
    visiting.delete(file.id);
    return undefined;
  }

  const parentTop = topKnownFolder(parent, byId, memo, visiting);
  const top = parentTop ?? (parent.mimeType === FOLDER_MIME ? parent : undefined);
  memo.set(file.id, top);
  visiting.delete(file.id);
  return top;
}

export function buildProjectStorage(files: DriveFile[]): {
  projects: ProjectStorageEntry[];
  unclassifiedBytes: bigint;
  unclassifiedCount: number;
} {
  const byId = new Map(files.map((file) => [file.id, file]));
  const aggregates = new Map<string, { bytes: bigint; fileCount: number; folderCount: number }>();
  const topFolderMemo = new Map<string, DriveFile | undefined>();
  const projectFolderMemo = new Map<string, DriveFile | undefined>();
  let unclassifiedBytes = 0n;
  let unclassifiedCount = 0;

  for (const file of files) {
    const projectRoot = nearestProjectFolder(file, byId, projectFolderMemo);
    const top = projectRoot ?? topKnownFolder(file, byId, topFolderMemo);
    if (!top) {
      if (file.mimeType !== FOLDER_MIME) {
        unclassifiedBytes += bytesOf(file);
        unclassifiedCount += 1;
      }
      continue;
    }

    const current = aggregates.get(top.id) ?? { bytes: 0n, fileCount: 0, folderCount: 0 };
    if (file.mimeType === FOLDER_MIME) current.folderCount += 1;
    else {
      current.bytes += bytesOf(file);
      current.fileCount += 1;
    }
    aggregates.set(top.id, current);
  }

  const entries: ProjectStorageEntry[] = [];
  for (const [folderId, aggregate] of aggregates.entries()) {
    const folder = byId.get(folderId);
    if (!folder) continue;
    const meta = projectMetadataFromFolder(folder);
    entries.push({
      folder,
      bytes: aggregate.bytes,
      fileCount: aggregate.fileCount,
      folderCount: aggregate.folderCount,
      tagged: meta.tagged,
      name: meta.name,
      client: meta.client,
      status: meta.status,
      coreProjectId: meta.coreProjectId,
      retentionPolicyId: meta.retentionPolicyId,
    });
  }

  entries.sort((a, b) => {
    if (a.tagged !== b.tagged) return a.tagged ? -1 : 1;
    return b.bytes > a.bytes ? 1 : b.bytes < a.bytes ? -1 : 0;
  });

  return { projects: entries, unclassifiedBytes, unclassifiedCount };
}

export function collectDescendantIds(files: DriveFile[], rootId: string): Set<string> {
  const children = new Map<string, string[]>();
  for (const file of files) {
    for (const parentId of file.parents ?? []) {
      const bucket = children.get(parentId) ?? [];
      bucket.push(file.id);
      children.set(parentId, bucket);
    }
  }

  const ids = new Set<string>([rootId]);
  const queue = [rootId];
  while (queue.length) {
    const current = queue.shift()!;
    for (const childId of children.get(current) ?? []) {
      if (ids.has(childId)) continue;
      ids.add(childId);
      queue.push(childId);
    }
  }
  return ids;
}

export function findProjectContext(file: DriveFile, byId: Map<string, DriveFile>) {
  let current: DriveFile | undefined = file;
  const visited = new Set<string>();

  while (current && !visited.has(current.id)) {
    visited.add(current.id);
    if (isProjectFolder(current)) {
      return {
        folderId: current.id,
        name: current.appProperties?.[PROJECT_NAME_PROP] || current.name,
        client: current.appProperties?.[PROJECT_CLIENT_PROP],
        status: readProjectStatus(current) ?? 'active',
        coreProjectId: current.appProperties?.[PROJECT_ID_PROP],
        retentionPolicyId: readRetentionPolicyId(current),
      };
    }
    const parentId: string | undefined = current.parents?.[0];
    current = parentId ? byId.get(parentId) : undefined;
  }

  return undefined;
}

export function projectAppProperties(input: ProjectMetadataInput): Record<string, string> {
  const properties: Record<string, string> = {
    [PROJECT_PROP]: '1',
    [PROJECT_NAME_PROP]: input.name.trim(),
    [PROJECT_CLIENT_PROP]: input.client.trim(),
    [PROJECT_STATUS_PROP]: input.status,
  };
  if (input.coreProjectId?.trim()) properties[PROJECT_ID_PROP] = input.coreProjectId.trim();
  if (input.retentionPolicyId) properties[RETENTION_POLICY_PROP] = input.retentionPolicyId;
  return properties;
}
