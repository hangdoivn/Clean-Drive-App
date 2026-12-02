import type { ClassifiedFile, DriveFile, ProjectStatus } from '../types';
import { CORE_SYNCED_PROP, isProjectFolder, readProjectStatus } from './projects';

/**
 * Drive seen the way a production studio works: folder by folder (project, shoot), with each
 * project's files split into what they are for. Two jobs:
 *
 * - buildProjectTree: roll sizes per kind and the last change up to every folder.
 * - planFolderCleanup: what to send to the trash when the user ticks folders. A ticked folder
 *   goes to the trash with everything in it, except Final files (and files this account may not
 *   or should not touch), which always stay.
 *
 * Google Drive only accepts a few writes per second, so trashing 100,000 files one by one would
 * take hours. A folder with nothing to keep below it is trashed in one call; only folders that
 * hold something to keep are opened up and emptied piece by piece.
 */

const FOLDER_MIME = 'application/vnd.google-apps.folder';

export type Bucket = 'raw' | 'video' | 'proxy' | 'working' | 'final' | 'other';

export const BUCKETS: { id: Bucket; label: string; hint: string }[] = [
  { id: 'raw', label: 'RAW', hint: 'Ảnh gốc .ARW, .CR3, .NEF…' },
  { id: 'video', label: 'Video gốc', hint: 'Footage máy quay trong folder RAW, Footage, Camera…' },
  { id: 'proxy', label: 'Proxy & cache', hint: 'Proxy, cache, render tạm: tạo lại được' },
  { id: 'working', label: 'File làm việc', hint: 'Photoshop, Premiere, After Effects, DaVinci…' },
  { id: 'final', label: 'Final', hint: 'Ảnh, video đã giao: luôn giữ' },
  { id: 'other', label: 'Khác', hint: 'Ảnh JPG, tài liệu và file khác' },
];

/** What a file is for in a production, from its type and the folder path it sits in. */
export function bucketOf(file: Pick<ClassifiedFile, 'kind' | 'productionRole'>): Bucket {
  if (file.kind === 'folder') return 'other';
  if (file.kind === 'photo-raw') return 'raw';
  if (file.productionRole === 'final') return 'final';
  if (file.productionRole === 'temporary') return 'proxy';
  if (file.kind === 'video' && file.productionRole === 'source') return 'video';
  if (file.productionRole === 'working') return 'working';
  return 'other';
}

export type BucketTotals = Record<Bucket, { bytes: bigint; count: number }>;

export type ProjectFolderStats = {
  id: string;
  totalBytes: bigint;
  fileCount: number;
  /** Every file below the folder, by kind. */
  buckets: BucketTotals;
  /** What ticking this folder would move to the trash: everything but Final and locked files. */
  removable: { bytes: bigint; count: number };
  /** Non-final files that stay because of ownership, permission, a star or a running project. */
  lockedCount: number;
  /** Newest modifiedTime of any file below the folder. */
  lastModified?: number;
  /** Child folders that hold files somewhere below them. */
  subfolderIds: string[];
  /** The folder's own tag, if it is marked as a project. */
  status?: ProjectStatus;
  /** The folder or one above it is marked "Đang chạy". */
  locked: boolean;
  /** Its status comes from Hang Đôi OS, so it cannot be locked or unlocked here. */
  coreControlled: boolean;
};

export type ProjectTree = {
  byId: Map<string, ClassifiedFile>;
  folders: Map<string, ProjectFolderStats>;
  /** Top-level folders (parent not in the index) that hold files. */
  rootIds: string[];
};

export type CleanupPlan = {
  /** What is sent to Drive: whole folders plus single files. */
  items: DriveFile[];
  /** Everything that leaves the index if all items succeed. */
  removed: DriveFile[];
  /** removed id -> id of the item whose trashing removes it. */
  rootOf: Map<string, string>;
  byBucket: BucketTotals;
  fileCount: number;
  removedBytes: bigint;
  /** Items that are whole folders / single files. */
  folderItems: number;
  fileItems: number;
  lockedCount: number;
  /** Final files inside the ticked folders, kept in place. */
  keptFinalCount: number;
};

export function emptyTotals(): BucketTotals {
  return {
    raw: { bytes: 0n, count: 0 },
    video: { bytes: 0n, count: 0 },
    proxy: { bytes: 0n, count: 0 },
    working: { bytes: 0n, count: 0 },
    final: { bytes: 0n, count: 0 },
    other: { bytes: 0n, count: 0 },
  };
}

function bytesOf(file: DriveFile): bigint {
  return BigInt(file.quotaBytesUsed || file.size || '0');
}

function isFolder(file: DriveFile): boolean {
  return file.mimeType === FOLDER_MIME;
}

/** Why this account cannot move a file (or folder) to the trash, if it cannot. */
export function lockReason(file: DriveFile): string | undefined {
  if (file.ownedByMe === false) return 'Không thuộc sở hữu của tài khoản này';
  if (file.capabilities?.canTrash === false) return 'Không có quyền chuyển vào thùng rác';
  if (file.starred) return 'Đã gắn dấu sao';
  return undefined;
}

function isActiveProjectFolder(folder: DriveFile): boolean {
  return isProjectFolder(folder) && readProjectStatus(folder) === 'active';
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

export function buildProjectTree(files: ClassifiedFile[]): ProjectTree {
  const byId = new Map(files.map((file) => [file.id, file]));
  const folders = new Map<string, ProjectFolderStats>();
  const chains = new Map<string, ProjectFolderStats[]>();

  const statsOf = (folder: DriveFile) => {
    let stats = folders.get(folder.id);
    if (!stats) {
      const status = isProjectFolder(folder) ? readProjectStatus(folder) : undefined;
      stats = {
        id: folder.id,
        totalBytes: 0n,
        fileCount: 0,
        buckets: emptyTotals(),
        removable: { bytes: 0n, count: 0 },
        lockedCount: 0,
        subfolderIds: [],
        status,
        locked: false,
        coreControlled: folder.appProperties?.[CORE_SYNCED_PROP] === '1',
      };
      folders.set(folder.id, stats);
    }
    return stats;
  };

  /** The folder and every folder above it, computed once per folder. */
  const chainOf = (folderId: string | undefined): ProjectFolderStats[] => {
    if (!folderId) return [];
    const cached = chains.get(folderId);
    if (cached) return cached;
    const folder = byId.get(folderId);
    if (!folder) return [];
    chains.set(folderId, []); // guards against cycles
    const parentChain = chainOf(folder.parents?.[0]);
    const own = statsOf(folder);
    own.locked = isActiveProjectFolder(folder) || parentChain.some((stats) => stats.locked);
    const chain = [own, ...parentChain];
    chains.set(folderId, chain);
    return chain;
  };

  for (const file of files) {
    if (isFolder(file)) {
      chainOf(file.id);
      continue;
    }
    const chain = chainOf(file.parents?.[0]);
    if (!chain.length) continue;
    const bucket = bucketOf(file);
    const bytes = bytesOf(file);
    const keep = bucket === 'final';
    const locked = !keep && (Boolean(lockReason(file)) || chain[0].locked);
    const modified = file.modifiedTime ? Date.parse(file.modifiedTime) : Number.NaN;
    for (const stats of chain) {
      stats.totalBytes += bytes;
      stats.fileCount += 1;
      stats.buckets[bucket].bytes += bytes;
      stats.buckets[bucket].count += 1;
      if (!keep && !locked) {
        stats.removable.bytes += bytes;
        stats.removable.count += 1;
      }
      if (locked) stats.lockedCount += 1;
      if (!Number.isNaN(modified) && (stats.lastModified === undefined || modified > stats.lastModified)) {
        stats.lastModified = modified;
      }
    }
  }

  const rootIds: string[] = [];
  for (const stats of folders.values()) {
    if (stats.fileCount === 0) continue;
    const parentId = byId.get(stats.id)?.parents?.[0];
    const parent = parentId ? folders.get(parentId) : undefined;
    if (parent) parent.subfolderIds.push(stats.id);
    else rootIds.push(stats.id);
  }
  return { byId, folders, rootIds };
}

/** What the ticked folders would move to the trash, counting a folder ticked inside another once. */
export function selectionTotals(tree: ProjectTree, selected: Iterable<string>): { folders: number; bytes: bigint; count: number } {
  const chosen = new Set(selected);
  let folders = 0;
  let bytes = 0n;
  let count = 0;
  for (const id of chosen) {
    const stats = tree.folders.get(id);
    const file = tree.byId.get(id);
    if (!stats || !file) continue;
    let nested = false;
    for (const ancestor of ancestors(file, tree.byId)) {
      if (chosen.has(ancestor.id)) {
        nested = true;
        break;
      }
    }
    if (nested) continue;
    folders += 1;
    bytes += stats.removable.bytes;
    count += stats.removable.count;
  }
  return { folders, bytes, count };
}

export function planFolderCleanup(files: ClassifiedFile[], selectedFolderIds: Iterable<string>): CleanupPlan {
  const selected = new Set(selectedFolderIds);
  const byId = new Map(files.map((file) => [file.id, file]));
  const children = new Map<string, ClassifiedFile[]>();
  for (const file of files) {
    const parentId = file.parents?.[0];
    if (!parentId) continue;
    const bucket = children.get(parentId) ?? [];
    bucket.push(file);
    children.set(parentId, bucket);
  }

  const memo = <T>() => new Map<string, T>();
  const scopeMemo = memo<boolean>();
  /** The folder is one of the ticked folders or lies inside one. */
  const inScope = (folderId: string | undefined): boolean => {
    if (!folderId) return false;
    const cached = scopeMemo.get(folderId);
    if (cached !== undefined) return cached;
    scopeMemo.set(folderId, false);
    const folder = byId.get(folderId);
    const result = selected.has(folderId) || Boolean(folder && inScope(folder.parents?.[0]));
    scopeMemo.set(folderId, result);
    return result;
  };
  const activeMemo = memo<boolean>();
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

  // Everything inside the ticked folders goes, except Final and files that must not be touched.
  const targets = new Set<string>();
  let lockedCount = 0;
  let keptFinalCount = 0;
  for (const file of files) {
    if (isFolder(file) || !inScope(file.parents?.[0])) continue;
    if (bucketOf(file) === 'final') {
      keptFinalCount += 1;
      continue;
    }
    if (lockReason(file) || inActiveProject(file.parents?.[0])) {
      lockedCount += 1;
      continue;
    }
    targets.add(file.id);
  }

  const coveredMemo = memo<boolean>();
  /** Nothing to keep below the folder: it can go in one call. */
  const covered = (folder: DriveFile): boolean => {
    const cached = coveredMemo.get(folder.id);
    if (cached !== undefined) return cached;
    coveredMemo.set(folder.id, false);
    const kids = children.get(folder.id) ?? [];
    // A folder tagged as a project keeps its metadata and its place in the app, so it is never
    // trashed whole, and neither is any folder above it: it is emptied instead.
    const result = kids.length > 0
      && !isProjectFolder(folder)
      && inScope(folder.id)
      && !lockReason(folder)
      && !inActiveProject(folder.id)
      && kids.every((kid) => isFolder(kid) ? covered(kid) : targets.has(kid.id));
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

  // Highest folders with nothing to keep go whole; files elsewhere go one by one.
  for (const file of files) {
    if (!isFolder(file) || !covered(file)) continue;
    const parentId = file.parents?.[0];
    const parent = parentId ? byId.get(parentId) : undefined;
    if (parent && covered(parent)) continue;
    items.push(file);
    collect(file, file.id);
  }
  const folderItems = items.length;
  for (const id of targets) {
    if (rootOf.has(id)) continue;
    const file = byId.get(id)!;
    items.push(file);
    removed.push(file);
    rootOf.set(id, id);
  }

  const byBucket = emptyTotals();
  let fileCount = 0;
  let removedBytes = 0n;
  for (const file of removed) {
    if (isFolder(file)) continue;
    const classified = byId.get(file.id);
    const bucket = classified ? bucketOf(classified) : 'other';
    const bytes = bytesOf(file);
    byBucket[bucket].bytes += bytes;
    byBucket[bucket].count += 1;
    fileCount += 1;
    removedBytes += bytes;
  }

  return {
    items,
    removed,
    rootOf,
    byBucket,
    fileCount,
    removedBytes,
    folderItems,
    fileItems: items.length - folderItems,
    lockedCount,
    keptFinalCount,
  };
}
