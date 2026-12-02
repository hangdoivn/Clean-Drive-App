import type { DriveFile } from '../types';
import { classifyFileKind } from './classify';
import { isProjectFolder } from './projects';

/**
 * RAW photos by project folder, and a plan to move the RAW of chosen folders to the trash.
 *
 * Google Drive only accepts a few writes per second, so trashing 100,000 RAW files one by
 * one would take hours. The plan therefore trashes a whole folder in one call when it holds
 * RAW directly and nothing but RAW below it (plus matching .xmp sidecars and OS junk files),
 * and only falls back to single files where RAW sits next to JPGs, videos or other work.
 */

const FOLDER_MIME = 'application/vnd.google-apps.folder';
const SIDECAR_EXTENSIONS = new Set(['xmp']);
const JUNK_NAMES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);

export type RawFolderStats = {
  id: string;
  /** RAW that can be moved to the trash. */
  rawBytes: bigint;
  rawCount: number;
  /** RAW that cannot: not owned by this account, no permission, or starred. */
  lockedBytes: bigint;
  lockedCount: number;
  /** Newest modifiedTime of any file in the folder (all kinds, not only RAW). */
  lastModified?: number;
  /** Child folders that hold RAW somewhere below them. */
  subfolderIds: string[];
};

export type RawTree = {
  byId: Map<string, DriveFile>;
  folders: Map<string, RawFolderStats>;
  /** Top-level folders (parent not in the index) that hold RAW. */
  rootIds: string[];
};

export type RawCleanupPlan = {
  /** What is sent to Drive: whole RAW-only folders plus single files. */
  items: DriveFile[];
  /** Everything that leaves the index if all items succeed. */
  removed: DriveFile[];
  /** removed file id -> id of the item whose trashing removes it. */
  rootOf: Map<string, string>;
  rawCount: number;
  rawBytes: bigint;
  removedBytes: bigint;
  folderCount: number;
  fileCount: number;
  lockedCount: number;
};

function bytesOf(file: DriveFile): bigint {
  return BigInt(file.quotaBytesUsed || file.size || '0');
}

function isFolder(file: DriveFile): boolean {
  return file.mimeType === FOLDER_MIME;
}

export function isRawFile(file: DriveFile): boolean {
  return !isFolder(file) && classifyFileKind(file) === 'photo-raw';
}

function extension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLocaleLowerCase('en') : '';
}

function stem(name: string): string {
  const dot = name.lastIndexOf('.');
  return (dot > 0 ? name.slice(0, dot) : name).toLocaleLowerCase('en');
}

/** Why a RAW file (or a folder) cannot be moved to the trash by this account, if it cannot. */
export function rawLockReason(file: DriveFile): string | undefined {
  if (file.ownedByMe === false) return 'Không thuộc sở hữu của tài khoản này';
  if (file.capabilities?.canTrash === false) return 'Không có quyền chuyển vào thùng rác';
  if (file.starred) return 'Đã gắn dấu sao';
  return undefined;
}

function isActiveProjectFolder(folder: DriveFile): boolean {
  return folder.appProperties?.hangdoiProject === '1' && folder.appProperties?.hangdoiStatus === 'active';
}

function* ancestors(file: DriveFile, byId: Map<string, DriveFile>): Generator<DriveFile> {
  const seen = new Set<string>([file.id]);
  let parentId = file.parents?.[0];
  for (let depth = 0; parentId && depth < 64; depth += 1) {
    if (seen.has(parentId)) return;
    seen.add(parentId);
    const parent = byId.get(parentId);
    if (!parent) return;
    yield parent;
    parentId = parent.parents?.[0];
  }
}

export function buildRawTree(files: DriveFile[]): RawTree {
  const byId = new Map(files.map((file) => [file.id, file]));
  const folders = new Map<string, RawFolderStats>();
  const statsOf = (id: string) => {
    let stats = folders.get(id);
    if (!stats) {
      stats = { id, rawBytes: 0n, rawCount: 0, lockedBytes: 0n, lockedCount: 0, subfolderIds: [] };
      folders.set(id, stats);
    }
    return stats;
  };

  for (const file of files) {
    if (isFolder(file)) continue;
    const raw = isRawFile(file);
    const chain = [...ancestors(file, byId)];
    // RAW in a project marked "Đang chạy" stays protected, as everywhere else in Clean.
    const locked = raw && (Boolean(rawLockReason(file)) || chain.some(isActiveProjectFolder));
    const modified = file.modifiedTime ? Date.parse(file.modifiedTime) : Number.NaN;
    const bytes = raw ? bytesOf(file) : 0n;
    for (const folder of chain) {
      const stats = statsOf(folder.id);
      if (!Number.isNaN(modified) && (stats.lastModified === undefined || modified > stats.lastModified)) {
        stats.lastModified = modified;
      }
      if (!raw) continue;
      if (locked) {
        stats.lockedBytes += bytes;
        stats.lockedCount += 1;
      } else {
        stats.rawBytes += bytes;
        stats.rawCount += 1;
      }
    }
  }

  const hasRaw = (id: string) => {
    const stats = folders.get(id);
    return Boolean(stats && stats.rawCount + stats.lockedCount > 0);
  };
  const rootIds: string[] = [];
  for (const file of files) {
    if (!isFolder(file) || !hasRaw(file.id)) continue;
    const parentId = file.parents?.[0];
    if (parentId && byId.has(parentId)) statsOf(parentId).subfolderIds.push(file.id);
    else rootIds.push(file.id);
  }
  return { byId, folders, rootIds };
}

export function planRawCleanup(files: DriveFile[], selectedFolderIds: Iterable<string>): RawCleanupPlan {
  const selected = new Set(selectedFolderIds);
  const byId = new Map(files.map((file) => [file.id, file]));
  const children = new Map<string, DriveFile[]>();
  for (const file of files) {
    const parentId = file.parents?.[0];
    if (!parentId) continue;
    const bucket = children.get(parentId) ?? [];
    bucket.push(file);
    children.set(parentId, bucket);
  }

  const scopeMemo = new Map<string, boolean>();
  /** Whether a folder is one of the chosen folders or lies inside one. */
  const folderInScope = (folderId: string | undefined): boolean => {
    if (!folderId) return false;
    const cached = scopeMemo.get(folderId);
    if (cached !== undefined) return cached;
    scopeMemo.set(folderId, false); // guards against cycles
    const folder = byId.get(folderId);
    const result = selected.has(folderId) || Boolean(folder && folderInScope(folder.parents?.[0]));
    scopeMemo.set(folderId, result);
    return result;
  };

  // RAW to clean, plus the .xmp sidecars that belong to them.
  const targets = new Set<string>();
  let lockedCount = 0;
  const rawStemsByFolder = new Map<string, Set<string>>();
  const activeMemo = new Map<string, boolean>();
  const inActiveProject = (folderId: string | undefined): boolean => {
    if (!folderId) return false;
    const cached = activeMemo.get(folderId);
    if (cached !== undefined) return cached;
    activeMemo.set(folderId, false);
    const folder = byId.get(folderId);
    const result = Boolean(folder && (isActiveProjectFolder(folder) || inActiveProject(folder.parents?.[0])));
    activeMemo.set(folderId, result);
    return result;
  };

  for (const file of files) {
    if (!isRawFile(file) || !folderInScope(file.parents?.[0])) continue;
    if (rawLockReason(file) || inActiveProject(file.parents?.[0])) {
      lockedCount += 1;
      continue;
    }
    targets.add(file.id);
    const folderId = file.parents![0];
    const stems = rawStemsByFolder.get(folderId) ?? new Set<string>();
    stems.add(stem(file.name));
    rawStemsByFolder.set(folderId, stems);
  }
  for (const file of files) {
    if (isFolder(file) || !SIDECAR_EXTENSIONS.has(extension(file.name)) || rawLockReason(file)) continue;
    const folderId = file.parents?.[0];
    if (folderId && rawStemsByFolder.get(folderId)?.has(stem(file.name))) targets.add(file.id);
  }

  const coveredMemo = new Map<string, boolean>();
  /** A folder that holds nothing but cleanable RAW (and its sidecars/junk) can go in one call. */
  const covered = (folder: DriveFile): boolean => {
    const cached = coveredMemo.get(folder.id);
    if (cached !== undefined) return cached;
    coveredMemo.set(folder.id, false);
    const kids = children.get(folder.id) ?? [];
    // A folder tagged as a project keeps its metadata and its place in the Projects tab, so it
    // is never trashed whole, and neither is any folder above it.
    const result = kids.length > 0
      && !isProjectFolder(folder)
      && folderInScope(folder.id)
      && !rawLockReason(folder)
      && kids.some((kid) => targets.has(kid.id) || isFolder(kid))
      && kids.every((kid) => isFolder(kid)
        ? covered(kid)
        : targets.has(kid.id) || (JUNK_NAMES.has(kid.name.toLocaleLowerCase('en')) && !rawLockReason(kid)));
    coveredMemo.set(folder.id, result);
    return result;
  };

  const items: DriveFile[] = [];
  const removed: DriveFile[] = [];
  const rootOf = new Map<string, string>();
  const collect = (node: DriveFile, rootId: string) => {
    removed.push(node);
    rootOf.set(node.id, rootId);
    for (const kid of children.get(node.id) ?? []) collect(kid, rootId);
  };

  // Only folders that hold RAW themselves (a "RAW" or "Day 1" folder) go whole. Folders that
  // merely group others, like the project folder, stay in place even when only RAW is inside.
  const holdsRaw = (folder: DriveFile) => (children.get(folder.id) ?? []).some((kid) => targets.has(kid.id));
  const wholeFolder = (folder: DriveFile) => covered(folder) && holdsRaw(folder);
  for (const file of files) {
    if (!isFolder(file) || !wholeFolder(file)) continue;
    let insideAnother = false;
    for (const ancestor of ancestors(file, byId)) {
      if (wholeFolder(ancestor)) {
        insideAnother = true;
        break;
      }
    }
    if (insideAnother) continue;
    items.push(file);
    collect(file, file.id);
  }
  const folderCount = items.length;
  for (const id of targets) {
    if (rootOf.has(id)) continue;
    const file = byId.get(id)!;
    items.push(file);
    removed.push(file);
    rootOf.set(id, id);
  }

  let rawCount = 0;
  let rawBytes = 0n;
  let removedBytes = 0n;
  for (const file of removed) {
    if (isFolder(file)) continue;
    removedBytes += bytesOf(file);
    if (isRawFile(file)) {
      rawCount += 1;
      rawBytes += bytesOf(file);
    }
  }

  return {
    items,
    removed,
    rootOf,
    rawCount,
    rawBytes,
    removedBytes,
    folderCount,
    fileCount: items.length - folderCount,
    lockedCount,
  };
}
