import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Cloud,
  FolderKanban,
  HardDrive,
  LayoutDashboard,
  RefreshCw,
  Settings2,
  UsersRound,
  X,
} from 'lucide-react';
import { lazy, Suspense, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { BrandMark } from './components/BrandMark';
import { CategoryNav } from './components/CategoryNav';
import { CleanupBar } from './components/CleanupBar';
import { DriveSyncState } from './components/DriveSyncState';
import { DriveConnectState } from './components/DriveConnectState';
import { DriveFastBoot } from './components/DriveFastBoot';
import { StorageSummary } from './components/StorageSummary';
import { ScanProgress } from './components/ScanProgress';
import { InstallHint } from './components/InstallHint';
import { ProjectsPanel } from './components/ProjectsPanel';
import { ProjectCleanupDialog } from './components/ProjectCleanupDialog';
import { bucketOf, buildProjectTree, planFolderCleanup, type CleanupPlan } from './lib/project-tree';
import { describeAuthError, forgetAllTokens, takeRedirectOutcome } from './lib/google-auth';
import { ConfirmDialog } from './components/ConfirmDialog';
import { FileTable } from './components/FileTable';
import {
  DEFAULT_CLEANUP_RULES,
  cleanupStatsByCategory,
  filterByCategory,
  isCleanupCandidate,
  storageByKind,
  totalBytes,
} from './lib/classify';
import { buildProjectStorage, CORE_SYNCED_PROP, lockAppProperties } from './lib/projects';
import { applyCoreProjectOverlay, loadCoreContext } from './lib/hangdoi-core';
import { appendActivityLog, loadActivityLog } from './lib/activity-log';
import { clearDriveIndex, loadLastDriveIndex, patchDriveIndex, saveDriveIndex } from './lib/drive-index';
import { classifyFilesAsync } from './lib/classify-worker';
import { clearFastDriveSummary, loadFastDriveSummary, saveFastDriveSummary } from './lib/fast-summary';
import { formatBytes } from './lib/format';
import {
  emptyTrash,
  type DriveAccount,
  type DriveSyncResult,
  listFilePermissions,
  moveFilesToTrash,
  removeFilePermission,
  restoreFilesFromTrash,
  syncGoogleDrive,
  updateProjectFolderMetadata,
} from './lib/google-drive';
import type {
  AccessAuditResult,
  ActivityLogEntry,
  CategoryId,
  CoreProject,
  CleanupRules,
  ClassifiedFile,
  DriveFile,
  DrivePermission,
  DriveSnapshot,
  StorageQuota,
} from './types';

const AccessPanel = lazy(() =>
  import('./components/AccessPanel').then((module) => ({ default: module.AccessPanel })),
);
const ActivityPanel = lazy(() =>
  import('./components/ActivityPanel').then((module) => ({ default: module.ActivityPanel })),
);
const SettingsDialog = lazy(() =>
  import('./components/SettingsDialog').then((module) => ({ default: module.SettingsDialog })),
);
const EmptyTrashDialog = lazy(() =>
  import('./components/EmptyTrashDialog').then((module) => ({ default: module.EmptyTrashDialog })),
);

function PanelLoading({ label }: { label: string }) {
  return <div className="panel-loading" aria-live="polite">{label}</div>;
}

// Read once when this module loads (after main.tsx finished a redirect sign-in, if any).
const initialRedirectOutcome = takeRedirectOutcome();

const RULES_STORAGE_KEY = 'hangdoi-clean-drive-rules-v1';
const DUPLICATE_KEEPERS_KEY = 'hangdoi-clean-drive-duplicate-keepers-v1';

const EMPTY_SNAPSHOT: DriveSnapshot = {
  files: [],
  quota: {},
  incompleteSearch: false,
};

function loadRules(): CleanupRules {
  try {
    const raw = window.localStorage.getItem(RULES_STORAGE_KEY);
    if (!raw) return DEFAULT_CLEANUP_RULES;
    const parsed = JSON.parse(raw) as Partial<CleanupRules>;
    return {
      largeFileBytes: Number(parsed.largeFileBytes) || DEFAULT_CLEANUP_RULES.largeFileBytes,
      oldFileDays: Number(parsed.oldFileDays) || DEFAULT_CLEANUP_RULES.oldFileDays,
    };
  } catch {
    return DEFAULT_CLEANUP_RULES;
  }
}

function loadDuplicateKeeperOverrides(): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(DUPLICATE_KEEPERS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
    );
  } catch {
    return {};
  }
}

function toBytes(value?: string): bigint {
  return BigInt(value || '0');
}

/** Quota after Google has permanently deleted everything in the trash. */
function emptiedQuota(quota: StorageQuota): StorageQuota {
  const trash = toBytes(quota.usageInDriveTrash);
  const minus = (value?: string) => {
    if (value === undefined) return undefined;
    const bytes = toBytes(value);
    return (bytes > trash ? bytes - trash : 0n).toString();
  };
  return { ...quota, usage: minus(quota.usage), usageInDrive: minus(quota.usageInDrive), usageInDriveTrash: '0' };
}

function describeSync(result: DriveSyncResult): string {
  const seconds = Math.max(1, Math.round(result.stats.durationMs / 1000)).toLocaleString('vi-VN');
  return result.mode === 'incremental'
    ? `Cập nhật ${result.changesApplied.toLocaleString('vi-VN')} thay đổi trong ${seconds} giây.`
    : `Quét xong ${result.snapshot.files.length.toLocaleString('vi-VN')} file trong ${seconds} giây.`;
}

/** Ask the browser not to evict the metadata cache (mobile browsers clear it under pressure). */
function requestPersistentStorage() {
  try {
    void navigator.storage?.persist?.().catch(() => undefined);
  } catch {
    // Not supported: the cache simply stays best-effort.
  }
}

function sumBytes(files: DriveFile[]): bigint {
  return files.reduce((sum, file) => sum + toBytes(file.quotaBytesUsed || file.size), 0n);
}

/** Trashed files keep counting against quota; mirror that locally until Google's numbers catch up. */
function withTrashDelta(snapshot: DriveSnapshot, delta: bigint): DriveSnapshot {
  if (delta === 0n) return snapshot;
  const trash = toBytes(snapshot.quota.usageInDriveTrash) + delta;
  return { ...snapshot, quota: { ...snapshot.quota, usageInDriveTrash: (trash > 0n ? trash : 0n).toString() } };
}

/** Cleanable files first (largest first), locked ones after, so the list opens on actionable rows. */
function byCleanableThenSize(a: ClassifiedFile, b: ClassifiedFile): number {
  const aCan = isCleanupCandidate(a);
  const bCan = isCleanupCandidate(b);
  if (aCan !== bCan) return aCan ? -1 : 1;
  return b.bytes > a.bytes ? 1 : b.bytes < a.bytes ? -1 : 0;
}

export function CleanDriveApp() {
  const [snapshot, setSnapshot] = useState<DriveSnapshot>(EMPTY_SNAPSHOT);
  const [mode, setMode] = useState<'overview' | 'projects' | 'sharing'>('overview');
  const [isSavingProject, setIsSavingProject] = useState(false);
  const [rules, setRules] = useState<CleanupRules>(loadRules);
  const [duplicateKeeperOverrides, setDuplicateKeeperOverrides] = useState<Record<string, string>>(loadDuplicateKeeperOverrides);
  const [isCached, setIsCached] = useState(false);
  const [autoReconnectState, setAutoReconnectState] = useState<'idle' | 'running' | 'connected' | 'failed'>('idle');
  const [bootState, setBootState] = useState<'restoring' | 'ready'>('restoring');
  const [syncSummary, setSyncSummary] = useState<string>();
  const [activeCategory, setActiveCategory] = useState<CategoryId>('overview');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [scanState, setScanState] = useState<'idle' | 'scanning' | 'error'>('idle');
  const [scanCount, setScanCount] = useState(0);
  const [message, setMessage] = useState<string>();
  const [showConfirm, setShowConfirm] = useState(false);
  const [isCleaning, setIsCleaning] = useState(false);
  const [cleanProgress, setCleanProgress] = useState(0);
  const [cleanFailedCount, setCleanFailedCount] = useState(0);
  const [notice, setNotice] = useState<string>();
  const [showEmptyTrash, setShowEmptyTrash] = useState(false);
  const [isEmptyingTrash, setIsEmptyingTrash] = useState(false);
  // Quota and account from the first API call of an initial scan, shown while files are still listed.
  const [scanAccount, setScanAccount] = useState<DriveAccount>();
  const scanAccountRef = useRef<DriveAccount | undefined>(undefined);
  const [lastTrashBatch, setLastTrashBatch] = useState<DriveFile[]>([]);
  // Projects tab: ticked folders, the plan waiting for confirmation, and the undo.
  const [projectSelected, setProjectSelected] = useState<Set<string>>(new Set());
  const [cleanupPlan, setCleanupPlan] = useState<CleanupPlan>();
  const [isCleaningProjects, setIsCleaningProjects] = useState(false);
  const [projectProgress, setProjectProgress] = useState({ done: 0, total: 0 });
  const [lastProjectBatch, setLastProjectBatch] = useState<{
    items: DriveFile[];
    removed: DriveFile[];
    rootOf: Map<string, string>;
    fileCount: number;
    bytes: bigint;
  }>();
  const [isRestoringProjects, setIsRestoringProjects] = useState(false);
  // A cleanup the Google session interrupted: what is left, ready for "Tiếp tục chuyển".
  const [projectResume, setProjectResume] = useState<{ plan: CleanupPlan; items: DriveFile[]; names: string[] }>();
  const [isRestoring, setIsRestoring] = useState(false);
  const [accessAudits, setAccessAudits] = useState<Record<string, AccessAuditResult>>({});
  const [isAuditingAccess, setIsAuditingAccess] = useState(false);
  const [auditProgress, setAuditProgress] = useState({ done: 0, total: 0 });
  const [isRemovingPermission, setIsRemovingPermission] = useState(false);
  // Project names/status from Hang Đôi OS, applied silently when that session exists.
  const [coreProjects, setCoreProjects] = useState<CoreProject[]>([]);
  const [activityLog, setActivityLog] = useState<ActivityLogEntry[]>(loadActivityLog);
  const [showSettings, setShowSettings] = useState(false);
  const [classifiedFiles, setClassifiedFiles] = useState<ClassifiedFile[]>([]);
  const [classificationPending, setClassificationPending] = useState(false);
  const [fastSummary, setFastSummary] = useState(loadFastDriveSummary);
  const mountedRef = useRef(true);
  const [pendingRedirect, setPendingRedirect] = useState(initialRedirectOutcome);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);


  useEffect(() => {
    let cancelled = false;
    const bootTimeout = window.setTimeout(() => {
      if (!cancelled) setBootState('ready');
    }, 1500);

    loadLastDriveIndex()
      .then((cached) => {
        if (cancelled) return;
        if (cached?.email) {
          setSnapshot(cached);
          setIsCached(true);
          setSyncSummary(cached.lastSyncedAt ? `Dữ liệu từ ${new Date(cached.lastSyncedAt).toLocaleString('vi-VN')}` : 'Dữ liệu từ lần đồng bộ trước');
          setMessage(undefined);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        window.clearTimeout(bootTimeout);
        if (!cancelled) setBootState('ready');
      });

    return () => {
      cancelled = true;
      window.clearTimeout(bootTimeout);
    };
  }, []);

  useEffect(() => {
    if (
      bootState !== 'ready'
      || !isCached
      || !snapshot.email
      || autoReconnectState !== 'idle'
      || scanState !== 'idle'
    ) return;

    // Only the pending timer is cancelled on re-render. Once the attempt starts, its own
    // 'running' state change re-runs this effect; tying the result to that cleanup used to
    // drop every outcome and leave the app stuck on "Đang tự kết nối lại".
    const timer = window.setTimeout(() => {
      setAutoReconnectState('running');
      setSyncSummary('Đang tự xác minh phiên Google…');
      setMessage(undefined);

      syncGoogleDrive(snapshot, () => undefined, 'silent')
        .then((result) => {
          if (!mountedRef.current) return;
          setSnapshot(result.snapshot);
          setIsCached(false);
          setAutoReconnectState('connected');
          setSyncSummary(
            result.mode === 'incremental'
              ? `Đã tự kết nối lại · ${result.changesApplied.toLocaleString('vi-VN')} thay đổi`
              : `Đã tự kết nối lại · ${result.snapshot.files.length.toLocaleString('vi-VN')} file`
          );
          setMessage(undefined);

          if (result.mode === 'incremental' && result.indexPatch) {
            patchDriveIndex(
              result.snapshot,
              result.indexPatch.upsertFiles,
              result.indexPatch.removedIds,
            ).catch(() => undefined);
          } else {
            saveDriveIndex(result.snapshot).catch(() => undefined);
          }
        })
        .catch(() => {
          if (!mountedRef.current) return;
          setAutoReconnectState('failed');
          setSyncSummary('Phiên Google cần xác nhận lại');
          setMessage('Phiên Google hiện tại không thể tự khôi phục. Bấm Kết nối lại Drive để xác nhận tài khoản.');
        });
    }, 120);

    return () => window.clearTimeout(timer);
  }, [bootState, isCached, snapshot, autoReconnectState, scanState]);

  useEffect(() => {
    if (bootState !== 'ready' || !snapshot.email) return;

    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (cancelled) return;
      loadCoreContext()
        .then(({ projects }) => {
          if (!cancelled) setCoreProjects(projects);
        })
        // No Hang Đôi OS session: folders simply keep their Drive names and tags.
        .catch(() => undefined);
    }, 450);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [bootState, snapshot.email]);

  const deferredSnapshotFiles = useDeferredValue(snapshot.files);
  const effectiveFiles = useMemo(
    () => applyCoreProjectOverlay(deferredSnapshotFiles, coreProjects),
    [deferredSnapshotFiles, coreProjects],
  );
  useEffect(() => {
    let cancelled = false;

    if (!effectiveFiles.length) {
      setClassifiedFiles([]);
      setClassificationPending(false);
      return () => { cancelled = true; };
    }

    setClassificationPending(true);
    classifyFilesAsync(effectiveFiles, rules, duplicateKeeperOverrides)
      .then((next) => {
        if (!cancelled) setClassifiedFiles(next);
      })
      .finally(() => {
        if (!cancelled) setClassificationPending(false);
      });

    return () => {
      cancelled = true;
    };
  }, [effectiveFiles, rules, duplicateKeeperOverrides]);
  // Tổng quan only handles what is truly per file: surplus duplicates, empty folders, and large
  // files that are not production material. RAW, footage, proxies, working files and finals are
  // decided per project in the Dự án tab, and so is "old".
  const overviewFiles = useMemo(() => classifiedFiles.map((file) => {
    const categories = file.categories.filter((category) => category === 'duplicate'
      || category === 'empty'
      || (category === 'large' && bucketOf(file) === 'other'));
    return categories.length === file.categories.length ? file : { ...file, categories };
  }), [classifiedFiles]);
  const categoryStats = useMemo(() => cleanupStatsByCategory(overviewFiles), [overviewFiles]);
  const visibleFiles = useMemo(
    () => filterByCategory(overviewFiles, activeCategory).sort(byCleanableThenSize),
    [overviewFiles, activeCategory],
  );
  const foldersById = useMemo(
    () => new Map(classifiedFiles.filter((file) => file.kind === 'folder').map((file) => [file.id, file])),
    [classifiedFiles],
  );
  /** "Projects › 2024 › Pullman" for a file row. */
  const locationOf = (file: DriveFile): string => {
    const names: string[] = [];
    let parentId = file.parents?.[0];
    for (let depth = 0; parentId && depth < 32; depth += 1) {
      const parent = foldersById.get(parentId);
      if (!parent) break;
      names.unshift(parent.name);
      parentId = parent.parents?.[0];
    }
    if (!names.length) return 'Drive của tôi';
    return (names.length > 3 ? '… › ' : '') + names.slice(-3).join(' › ');
  };

  const hasDriveData = Boolean(snapshot.email);
  // Classification yields one entry per file, so an empty result for a non-empty Drive means
  // "not classified yet" (deferred render or worker still running), never "nothing to clean".
  const isPreparingDerivedData = hasDriveData
    && snapshot.files.length > 0
    && classifiedFiles.length === 0;
  const isBootRestoring = bootState === 'restoring';
  const isInitialSync = scanState === 'scanning' && !hasDriveData;
  // Every write builds its next snapshot from the one it started with, so writes run one at a
  // time: while one is in flight, other cleanups, undos, project edits and syncs wait.
  const isMutating = isCleaning
    || isRestoring
    || isCleaningProjects
    || isRestoringProjects
    || isEmptyingTrash
    || isSavingProject;
  const cleanupBlocked = !hasDriveData
    || isBootRestoring
    || scanState === 'scanning'
    || snapshot.incompleteSearch
    || isCached
    || isMutating;
  const blockedReason = scanState === 'scanning'
    ? 'Đang đồng bộ Drive, thao tác dọn tạm khoá.'
    : isMutating
      ? 'Đang chuyển hoặc khôi phục file, chờ xong rồi hãy dọn tiếp.'
      : isCached
        ? 'Đang xem dữ liệu lưu trên máy. Bấm “Kết nối lại Drive” ở góc trên để dọn.'
        : snapshot.incompleteSearch
          ? 'Lần quét chưa đầy đủ nên thao tác dọn đang khoá. Hãy đồng bộ lại.'
          : undefined;
  const selectedFiles = overviewFiles.filter((file) => selectedIds.has(file.id) && isCleanupCandidate(file));
  const suggestionFiles = overviewFiles.filter(isCleanupCandidate);
  const potentialSavings = totalBytes(suggestionFiles);
  const mediaFootprint = useMemo(() => storageByKind(classifiedFiles).slice(0, 4), [classifiedFiles]);
  const projectStorage = useMemo(() => buildProjectStorage(effectiveFiles), [effectiveFiles]);
  // Built only while the Dự án tab is open: it walks every file's folder chain.
  const projectTree = useMemo(
    () => (mode === 'projects' ? buildProjectTree(classifiedFiles) : undefined),
    [mode, classifiedFiles],
  );
  const activeProjectBytes = projectStorage.projects
    .filter((entry) => entry.tagged && entry.status === 'active')
    .reduce((sum, entry) => sum + entry.bytes, 0n);
  const previewingScan = !hasDriveData && Boolean(scanAccount);
  const activeQuota = hasDriveData ? snapshot.quota : scanAccount?.quota ?? {};
  const trashUsage = toBytes(activeQuota.usageInDriveTrash);
  // Emptying the trash needs no file index, so it is offered while the first scan runs.
  const canEmptyTrash = (hasDriveData || previewingScan)
    && !isBootRestoring
    && (scanState !== 'scanning' || previewingScan)
    && autoReconnectState !== 'running'
    && !isMutating
    && trashUsage > 0n;

  useEffect(() => {
    if (!snapshot.email || classificationPending || classifiedFiles.length === 0) return;

    const summary = {
      email: snapshot.email,
      displayName: snapshot.displayName,
      lastSyncedAt: snapshot.lastSyncedAt,
      quota: snapshot.quota,
      fileCount: snapshot.files.length,
      recoverableBytes: potentialSavings.toString(),
      recoverableCount: suggestionFiles.length,
      activeProjectBytes: activeProjectBytes.toString(),
      activeProjectCount: projectStorage.projects.filter((entry) => entry.tagged && entry.status === 'active').length,
      assetFootprint: mediaFootprint.map((item) => ({
        kind: item.kind,
        bytes: item.bytes.toString(),
        count: item.count,
      })),
    };

    saveFastDriveSummary(summary);
    setFastSummary(summary);
  }, [
    snapshot.email,
    snapshot.displayName,
    snapshot.lastSyncedAt,
    snapshot.quota,
    snapshot.files.length,
    classificationPending,
    classifiedFiles.length,
    potentialSavings,
    suggestionFiles.length,
    activeProjectBytes,
    projectStorage.projects,
    mediaFootprint,
  ]);

  const recordActivity = (entry: Omit<ActivityLogEntry, 'id' | 'createdAt'>) => {
    setActivityLog(appendActivityLog(entry));
  };

  const updateRules = (nextRules: CleanupRules) => {
    setRules(nextRules);
    setSelectedIds(new Set());
    window.localStorage.setItem(RULES_STORAGE_KEY, JSON.stringify(nextRules));
  };

  const handleScan = async () => {
    if (isMutating) return;
    setAutoReconnectState('idle');
    setScanState('scanning');
    setScanCount(0);
    setMessage(undefined);
    setNotice(undefined);
    setSelectedIds(new Set());
    setCleanFailedCount(0);
    setLastTrashBatch([]);
    setAccessAudits({});
    const showAccountEarly = (account: DriveAccount) => {
      scanAccountRef.current = account;
      setScanAccount(account);
    };
    try {
      const result = await syncGoogleDrive(
        hasDriveData ? snapshot : undefined,
        setScanCount,
        'interactive',
        hasDriveData ? undefined : showAccountEarly,
      );
      // The trash may have been emptied while the list was loading; keep that quota.
      const nextSnapshot = scanAccountRef.current
        ? { ...result.snapshot, quota: scanAccountRef.current.quota }
        : result.snapshot;
      scanAccountRef.current = undefined;
      setScanAccount(undefined);
      setSnapshot(nextSnapshot);
      setIsCached(false);
      setAutoReconnectState('connected');
      setScanState('idle');
      setSyncSummary(
        result.mode === 'incremental'
          ? `Đồng bộ nhanh · ${result.changesApplied.toLocaleString('vi-VN')} thay đổi`
          : `Quét toàn bộ · ${result.snapshot.files.length.toLocaleString('vi-VN')} file · ${Math.max(1, Math.round(result.stats.durationMs / 1000))} giây`
      );
      recordActivity({
        type: 'sync',
        title: result.mode === 'incremental' ? 'Đồng bộ thay đổi Drive' : 'Quét toàn bộ Drive',
        detail: describeSync(result),
        count: result.mode === 'incremental' ? result.changesApplied : result.snapshot.files.length,
      });
      if (result.mode === 'incremental' && result.indexPatch) {
        patchDriveIndex(
          nextSnapshot,
          result.indexPatch.upsertFiles,
          result.indexPatch.removedIds,
        ).catch(() => undefined);
      } else {
        saveDriveIndex(nextSnapshot).then(requestPersistentStorage).catch(() => undefined);
      }

      if (result.snapshot.incompleteSearch) {
        setMessage('Google báo kết quả quét chưa đầy đủ. Clean đã khóa thao tác dọn; hãy quét lại trước khi thay đổi file.');
      }
    } catch (error) {
      scanAccountRef.current = undefined;
      setScanAccount(undefined);
      setScanState('error');
      setMessage(error instanceof Error ? error.message : 'Không thể kết nối Google Drive.');
    }
  };



  const handleFullReindex = async () => {
    if (scanState === 'scanning' || isMutating) return;
    setScanState('scanning');
    setScanCount(0);
    setMessage(undefined);
    setSelectedIds(new Set());
    setCleanFailedCount(0);
    setLastTrashBatch([]);
    setAccessAudits({});

    try {
      const result = await syncGoogleDrive(undefined, setScanCount);
      setSnapshot(result.snapshot);
      setIsCached(false);
      setScanState('idle');
      setSyncSummary(`Quét lại toàn bộ · ${result.snapshot.files.length.toLocaleString('vi-VN')} file`);
      recordActivity({
        type: 'sync',
        title: 'Quét lại toàn bộ Drive',
        detail: describeSync(result),
        count: result.snapshot.files.length,
      });
      await saveDriveIndex(result.snapshot);
      requestPersistentStorage();
      setShowSettings(false);
    } catch (error) {
      setScanState('error');
      setMessage(error instanceof Error ? error.message : 'Không quét lại được Google Drive.');
      throw error;
    }
  };

  const handleClearLocalCache = async () => {
    try {
      await clearDriveIndex();
      clearFastDriveSummary();
      setFastSummary(undefined);
      forgetAllTokens();
      setSyncSummary('Metadata cache trên thiết bị đã được xóa');
      setMessage('Đã xóa dữ liệu Drive lưu trên thiết bị này và đăng xuất Google khỏi Clean Drive trên máy này.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Không xoá được dữ liệu lưu trên máy.');
      throw error;
    }
  };

  const handleResetDuplicateKeepers = () => {
    window.localStorage.removeItem(DUPLICATE_KEEPERS_KEY);
    setDuplicateKeeperOverrides({});
    setSelectedIds(new Set());
    setMessage('Đã reset lựa chọn bản giữ duplicate về logic mặc định của Clean.');
  };

  const handleChooseDuplicateKeeper = (groupId: string, fileId: string) => {
    setDuplicateKeeperOverrides((current) => {
      const next = { ...current, [groupId]: fileId };
      window.localStorage.setItem(DUPLICATE_KEEPERS_KEY, JSON.stringify(next));
      return next;
    });
    setSelectedIds((current) => {
      const next = new Set(current);
      for (const file of classifiedFiles) {
        if (file.duplicateGroupId === groupId) next.delete(file.id);
      }
      return next;
    });
    setCleanFailedCount(0);
  };

  const handleToggle = (file: (typeof classifiedFiles)[number]) => {
    if (cleanupBlocked || !isCleanupCandidate(file)) return;
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(file.id)) next.delete(file.id);
      else next.add(file.id);
      return next;
    });
    setCleanFailedCount(0);
  };

  const handleToggleAll = (files: typeof classifiedFiles) => {
    if (cleanupBlocked) return;
    const safeFiles = files.filter(isCleanupCandidate);
    setSelectedIds((current) => {
      const next = new Set(current);
      const allSelected = safeFiles.length > 0 && safeFiles.every((file) => next.has(file.id));
      for (const file of safeFiles) {
        if (allSelected) next.delete(file.id);
        else next.add(file.id);
      }
      return next;
    });
    setCleanFailedCount(0);
  };

  const handleConfirmedClean = async () => {
    setShowConfirm(false);
    if (cleanupBlocked) {
      setMessage('Không thể dọn vì lần quét Drive chưa hoàn chỉnh.');
      return;
    }

    const safeSelection = selectedFiles.filter(isCleanupCandidate);
    if (!safeSelection.length) return;

    setIsCleaning(true);
    setCleanProgress(0);
    setCleanFailedCount(0);
    setLastTrashBatch([]);
    setNotice(undefined);

    try {
      const result = await moveFilesToTrash(safeSelection, setCleanProgress);
      const succeededIds = new Set(result.succeeded);
      const succeededFiles = safeSelection.filter((file) => succeededIds.has(file.id));
      const nextSnapshot = withTrashDelta({
        ...snapshot,
        files: snapshot.files.filter((file) => !succeededIds.has(file.id)),
      }, sumBytes(succeededFiles));
      setSnapshot(nextSnapshot);
      patchDriveIndex(nextSnapshot, [], result.succeeded).catch(() => undefined);
      setLastTrashBatch(succeededFiles);
      setCleanFailedCount(result.failed.length + result.pending.length);
      if (result.succeeded.length) {
        recordActivity({
          type: 'cleanup',
          title: 'Đã đưa file vào thùng rác',
          detail: result.failed.length
            ? `${result.failed.length} file lỗi và chưa bị thay đổi.`
            : 'Tất cả file đã chọn được xử lý thành công.',
          count: result.succeeded.length,
          bytes: sumBytes(succeededFiles).toString(),
        });
      }
      // What did not go stays selected, so one more click finishes the job.
      setSelectedIds(new Set([...result.failed.map((item) => item.id), ...result.pending.map((item) => item.id)]));
      if (result.pending.length) {
        setMessage(`Phiên Google đã hết hạn giữa chừng. Đã chuyển ${result.succeeded.length.toLocaleString('vi-VN')} file; ${result.pending.length.toLocaleString('vi-VN')} file còn lại vẫn đang được chọn, bấm “Chuyển vào thùng rác” để làm tiếp.`);
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Không thể hoàn tất thao tác dọn.');
    } finally {
      setIsCleaning(false);
    }
  };

  const handleUndo = async () => {
    if (!lastTrashBatch.length || isMutating) return;
    setIsRestoring(true);
    setMessage(undefined);


    try {
      const result = await restoreFilesFromTrash(lastTrashBatch, () => undefined);
      const restoredIds = new Set(result.succeeded);
      const restoredFiles = lastTrashBatch.filter((file) => restoredIds.has(file.id));
      const restoredUnique = restoredFiles.filter((file) => !snapshot.files.some((item) => item.id === file.id));
      const nextSnapshot = withTrashDelta({
        ...snapshot,
        files: [...snapshot.files, ...restoredUnique],
      }, -sumBytes(restoredFiles));
      setSnapshot(nextSnapshot);
      patchDriveIndex(nextSnapshot, restoredUnique, []).catch(() => undefined);
      setLastTrashBatch(lastTrashBatch.filter((file) => !restoredIds.has(file.id)));
      setCleanFailedCount(0);
      if (result.succeeded.length) {
        recordActivity({
          type: 'restore',
          title: 'Đã khôi phục file khỏi thùng rác',
          detail: result.failed.length ? `${result.failed.length} file chưa khôi phục được.` : 'Khôi phục thành công.',
          count: result.succeeded.length,
        });
      }
      if (result.pending.length) {
        setMessage(`Phiên Google đã hết hạn giữa chừng. Bấm Hoàn tác lần nữa để khôi phục nốt ${result.pending.length.toLocaleString('vi-VN')} file.`);
      } else if (result.failed.length) {
        setMessage(`${result.failed.length} file chưa khôi phục được. Clean giữ nút khôi phục để bạn thử lại.`);
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Không thể khôi phục file.');
    } finally {
      setIsRestoring(false);
    }
  };

  const handleConfirmedEmptyTrash = async () => {
    const trash = trashUsage;
    setIsEmptyingTrash(true);
    setMessage(undefined);
    setNotice(undefined);

    const startedDuringScan = previewingScan;

    try {
      await emptyTrash();
      if (!startedDuringScan) {
        const nextSnapshot: DriveSnapshot = { ...snapshot, quota: emptiedQuota(snapshot.quota) };
        setSnapshot(nextSnapshot);
        patchDriveIndex(nextSnapshot, [], []).catch(() => undefined);
      } else if (scanAccountRef.current) {
        // The scan is still listing files; it picks this quota up when it finishes.
        const next = { ...scanAccountRef.current, quota: emptiedQuota(scanAccountRef.current.quota) };
        scanAccountRef.current = next;
        setScanAccount(next);
      } else {
        // The scan finished while Google was emptying the trash.
        setSnapshot((current) => ({ ...current, quota: emptiedQuota(current.quota) }));
      }
      // Nothing left in the trash to restore from.
      setLastTrashBatch([]);
      setLastProjectBatch(undefined);
      recordActivity({
        type: 'cleanup',
        title: 'Đã dọn sạch thùng rác',
        detail: 'Xoá vĩnh viễn toàn bộ file trong thùng rác Google Drive.',
        bytes: trash.toString(),
      });
      setNotice(`Đã dọn sạch thùng rác, trả lại khoảng ${formatBytes(trash)}. Google Drive có thể mất vài phút để cập nhật con số dung lượng.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Không thể dọn sạch thùng rác.');
    } finally {
      setIsEmptyingTrash(false);
      setShowEmptyTrash(false);
    }
  };

  const toggleProjectFolder = (folderId: string) => {
    setProjectSelected((current) => {
      const next = new Set(current);
      if (next.has(folderId)) next.delete(folderId);
      else next.add(folderId);
      return next;
    });
  };

  const chosenProjectFolders = () => [...projectSelected]
    .map((id) => {
      const stats = projectTree?.folders.get(id);
      const folder = foldersById.get(id);
      return stats && folder ? { id, name: folder.name, lastModified: stats.lastModified } : undefined;
    })
    .filter((item): item is NonNullable<typeof item> => Boolean(item));

  /** Trash (part of) a plan; a later "Tiếp tục chuyển" run adds to the same undo batch. */
  const runProjectCleanup = async (plan: CleanupPlan, items: DriveFile[], names: string[], continuing: boolean) => {
    setIsCleaningProjects(true);
    setProjectProgress({ done: 0, total: items.length });
    setMessage(undefined);
    setNotice(undefined);
    setProjectResume(undefined);
    if (!continuing) setLastProjectBatch(undefined);

    try {
      const result = await moveFilesToTrash(items, (done) => setProjectProgress({ done, total: items.length }));
      const trashedRoots = new Set(result.succeeded);
      const removed = plan.removed.filter((file) => trashedRoots.has(plan.rootOf.get(file.id) ?? ''));
      const removedIds = new Set(removed.map((file) => file.id));
      const removedFiles = removed.filter((file) => file.mimeType !== 'application/vnd.google-apps.folder');
      const bytes = sumBytes(removedFiles);

      const nextSnapshot = withTrashDelta({
        ...snapshot,
        files: snapshot.files.filter((file) => !removedIds.has(file.id)),
      }, bytes);
      setSnapshot(nextSnapshot);
      patchDriveIndex(nextSnapshot, [], [...removedIds]).catch(() => undefined);
      setLastProjectBatch((previous) => {
        const base = continuing ? previous : undefined;
        return {
          items: [...(base?.items ?? []), ...items.filter((item) => trashedRoots.has(item.id))],
          removed: [...(base?.removed ?? []), ...removed],
          rootOf: plan.rootOf,
          fileCount: (base?.fileCount ?? 0) + removedFiles.length,
          bytes: (base?.bytes ?? 0n) + bytes,
        };
      });
      if (removedFiles.length) {
        recordActivity({
          type: 'cleanup',
          title: continuing ? 'Đã dọn tiếp folder của dự án' : 'Đã dọn folder của dự án',
          detail: names.slice(0, 5).join(', ') + (names.length > 5 ? ` và ${names.length - 5} folder khác` : ''),
          count: removedFiles.length,
          bytes: bytes.toString(),
        });
      }
      if (result.pending.length) {
        // Keep the plan and the ticks: one tap on "Tiếp tục chuyển" signs in again and finishes.
        setProjectResume({ plan, items: result.pending, names });
      } else {
        setProjectSelected(new Set());
      }
      if (result.failed.length) {
        setMessage(`${result.failed.length.toLocaleString('vi-VN')} mục chưa chuyển được vào thùng rác (${result.failed[0].message}). Bạn có thể chọn lại và thử lần nữa.`);
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Không thể chuyển file vào thùng rác.');
    } finally {
      setIsCleaningProjects(false);
    }
  };

  const handleConfirmedProjectCleanup = async () => {
    const plan = cleanupPlan;
    setCleanupPlan(undefined);
    if (!plan || cleanupBlocked || !plan.items.length) return;
    await runProjectCleanup(plan, plan.items, chosenProjectFolders().map((folder) => folder.name), false);
  };

  const handleResumeProjectCleanup = async () => {
    const resume = projectResume;
    if (!resume || isMutating) return;
    await runProjectCleanup(resume.plan, resume.items, resume.names, true);
  };

  const handleUndoProjectCleanup = async () => {
    const batch = lastProjectBatch;
    if (!batch || isMutating) return;
    setIsRestoringProjects(true);
    setMessage(undefined);
    try {
      const result = await restoreFilesFromTrash(batch.items, () => undefined);
      const restoredRoots = new Set(result.succeeded);
      const existing = new Set(snapshot.files.map((file) => file.id));
      const restored = batch.removed.filter((file) => restoredRoots.has(batch.rootOf.get(file.id) ?? '') && !existing.has(file.id));
      const restoredFiles = restored.filter((file) => file.mimeType !== 'application/vnd.google-apps.folder');
      const nextSnapshot = withTrashDelta({ ...snapshot, files: [...snapshot.files, ...restored] }, -sumBytes(restoredFiles));
      setSnapshot(nextSnapshot);
      patchDriveIndex(nextSnapshot, restored, []).catch(() => undefined);
      const remaining = batch.items.filter((item) => !restoredRoots.has(item.id));
      setLastProjectBatch(remaining.length ? { ...batch, items: remaining } : undefined);
      if (restoredFiles.length) {
        recordActivity({
          type: 'restore',
          title: 'Đã khôi phục file của dự án',
          detail: result.failed.length ? `${result.failed.length} mục chưa khôi phục được.` : 'Khôi phục đủ.',
          count: restoredFiles.length,
          bytes: sumBytes(restoredFiles).toString(),
        });
      }
      if (result.pending.length) {
        setMessage(`Phiên Google đã hết hạn giữa chừng. Bấm Hoàn tác lần nữa để khôi phục nốt ${result.pending.length.toLocaleString('vi-VN')} mục.`);
      } else if (result.failed.length) {
        setMessage(`${result.failed.length} mục chưa khôi phục được. Bấm Hoàn tác để thử lại.`);
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Không thể khôi phục file.');
    } finally {
      setIsRestoringProjects(false);
    }
  };

  /** "Khoá: đang chạy" protects every file below a folder until it is unlocked. */
  const handleSetProjectLock = (folderId: string, locked: boolean) => {
    // Use the stored folder, not the Core overlay, so local tags are read as they really are.
    const folder = snapshot.files.find((file) => file.id === folderId);
    if (!folder) return;
    if (foldersById.get(folderId)?.appProperties?.[CORE_SYNCED_PROP] === '1') {
      setMessage('Trạng thái dự án này lấy từ Hang Đôi OS. Hãy đổi trạng thái ở Hang Đôi OS.');
      return;
    }
    void saveFolderProperties(folderId, lockAppProperties(folder, locked), {
      title: locked ? 'Đã khoá dự án (đang chạy)' : 'Đã mở khoá dự án',
      detail: folder.name,
    }).catch(() => undefined);
  };

  const handleAuditAccess = async () => {
    // Top-level folders (like "Projects") plus folders marked as projects.
    const targets = projectStorage.projects;
    if (!hasDriveData || isCached || !targets.length || isAuditingAccess) return;

    setIsAuditingAccess(true);
    setAuditProgress({ done: 0, total: targets.length });
    setMessage(undefined);

    const next: Record<string, AccessAuditResult> = {};
    for (let index = 0; index < targets.length; index += 1) {
      const project = targets[index];
      try {
        const permissions = await listFilePermissions(project.folder.id);
        next[project.folder.id] = { folderId: project.folder.id, permissions };
      } catch (error) {
        next[project.folder.id] = {
          folderId: project.folder.id,
          permissions: [],
          error: error instanceof Error ? error.message : 'Không đọc được quyền chia sẻ của folder.',
        };
      }
      setAccessAudits({ ...next });
      setAuditProgress({ done: index + 1, total: targets.length });
    }

    setIsAuditingAccess(false);
  };

  const handleRevokePermission = async (folderId: string, permission: DrivePermission) => {
    if (!hasDriveData || isCached || permission.role === 'owner') return;
    setIsRemovingPermission(true);
    setMessage(undefined);
    try {
      await removeFilePermission(folderId, permission.id);
      recordActivity({
        type: 'permission',
        title: 'Đã gỡ quyền chia sẻ',
        detail: permission.emailAddress || permission.domain || permission.type,
        count: 1,
      });
      setAccessAudits((current) => {
        const audit = current[folderId];
        if (!audit) return current;
        return {
          ...current,
          [folderId]: {
            ...audit,
            permissions: audit.permissions.filter((item) => item.id !== permission.id),
          },
        };
      });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Không thể gỡ quyền truy cập.');
      throw error;
    } finally {
      setIsRemovingPermission(false);
    }
  };

  /** Writes folder appProperties (null deletes a key) and mirrors them in the local index. */
  const saveFolderProperties = async (
    folderId: string,
    appProperties: Record<string, string | null>,
    activity: { title: string; detail: string },
  ) => {
    if (isMutating) {
      setMessage('Đang chuyển hoặc khôi phục file, chờ xong rồi hãy lưu dự án.');
      throw new Error('Đang có thao tác khác với Google Drive.');
    }
    if (!hasDriveData || isCached) {
      setMessage('Hãy kết nối lại Google Drive trước khi khoá hay mở khoá dự án.');
      throw new Error(!hasDriveData ? 'Google Drive chưa được kết nối.' : 'Drive đang ở chế độ cache.');
    }
    setIsSavingProject(true);
    setMessage(undefined);
    try {
      await updateProjectFolderMetadata(folderId, appProperties);
      const updatedFolder = snapshot.files.find((file) => file.id === folderId);
      const merged: Record<string, string> = { ...(updatedFolder?.appProperties ?? {}) };
      for (const [key, value] of Object.entries(appProperties)) {
        if (value === null) delete merged[key];
        else merged[key] = value;
      }
      const nextFolder = updatedFolder ? { ...updatedFolder, appProperties: merged } : undefined;
      const nextSnapshot = {
        ...snapshot,
        files: snapshot.files.map((file) => file.id === folderId && nextFolder ? nextFolder : file),
      };
      setSnapshot(nextSnapshot);
      if (nextFolder) patchDriveIndex(nextSnapshot, [nextFolder], []).catch(() => undefined);
      recordActivity({ type: 'project', title: activity.title, detail: activity.detail, count: 1 });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Không lưu được trạng thái dự án.');
      throw error;
    } finally {
      setIsSavingProject(false);
    }
  };

  // Back from a Google redirect sign-in (installed app): start the first scan, or explain a refusal.
  // With cached data the auto-reconnect effect picks the new token up by itself.
  useEffect(() => {
    if (bootState !== 'ready' || !pendingRedirect) return;
    const outcome = pendingRedirect;
    setPendingRedirect(undefined);
    if (!outcome.ok) {
      if (!outcome.silent) setMessage(describeAuthError(outcome.error));
      return;
    }
    if (!snapshot.email && scanState === 'idle') void handleScan();
    // Runs once per redirect outcome; handleScan reads the latest state itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bootState, pendingRedirect]);

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="/clean-drive" aria-label="Clean Drive — trang chính">
          <BrandMark />
          <span>Clean Drive</span>
        </a>
        <div className="topbar__actions">
          <a className="hub-back-link" href="/">Apps</a>
          <button className="topbar-icon-button" type="button" onClick={() => setShowSettings(true)} aria-label="Cài đặt Clean Drive" title="Cài đặt">
            <Settings2 size={17} />
          </button>
          <span
            className={isBootRestoring
              ? 'data-badge is-restoring'
              : autoReconnectState === 'running' || scanState === 'scanning'
                ? 'data-badge is-syncing'
                : scanState === 'error'
                  ? 'data-badge is-error'
                  : !hasDriveData
                    ? 'data-badge is-disconnected'
                    : isCached
                      ? 'data-badge is-cached'
                      : 'data-badge is-live'}
            title={syncSummary}
          >
            <span />
            {isBootRestoring
              ? 'Đang khôi phục'
              : autoReconnectState === 'running'
                ? 'Đang xác minh Google'
                : scanState === 'scanning'
                  ? 'Đang đồng bộ Drive'
                : scanState === 'error'
                  ? 'Không thể đồng bộ'
                  : !hasDriveData
                    ? 'Chưa kết nối'
                    : isCached
                      ? 'Cần kết nối lại'
                      : 'Drive đã đồng bộ'}
          </span>
          <button className="connect-button" type="button" onClick={handleScan} disabled={isBootRestoring || autoReconnectState === 'running' || scanState === 'scanning' || isMutating}>
            {autoReconnectState === 'running' || scanState === 'scanning' ? <RefreshCw className="spin" size={17} /> : <Cloud size={17} />}
            {isBootRestoring
              ? 'Đang khôi phục'
              : autoReconnectState === 'running'
                ? 'Đang tự kết nối lại'
                : scanState === 'scanning'
                  ? `Đã đọc ${scanCount.toLocaleString('vi-VN')} file`
                : scanState === 'error'
                  ? 'Thử lại kết nối'
                  : !hasDriveData
                    ? 'Kết nối Google Drive'
                    : isCached
                      ? 'Kết nối lại Drive'
                      : 'Đồng bộ thay đổi'}
          </button>
          {hasDriveData ? (
            <div className="avatar" title={snapshot.email}>{snapshot.displayName?.charAt(0) || 'G'}</div>
          ) : null}
        </div>
      </header>

      <main id="top" className="workspace">
        <h1 className="sr-only">Clean Drive</h1>

        {hasDriveData ? (
        <nav className="clean-mode-tabs" aria-label="Khu vực Clean Drive">
          <button type="button" className={mode === 'overview' ? 'is-active' : ''} onClick={() => setMode('overview')}>
            <LayoutDashboard size={16} /> Tổng quan
          </button>
          <button type="button" className={mode === 'projects' ? 'is-active' : ''} onClick={() => setMode('projects')}>
            <FolderKanban size={16} /> Dự án
          </button>
          <button type="button" className={mode === 'sharing' ? 'is-active' : ''} onClick={() => setMode('sharing')}>
            <UsersRound size={16} /> Chia sẻ & Nhật ký
          </button>
        </nav>
        ) : null}

        {notice ? (
          <div className="notice-banner" role="status">
            <CheckCircle2 size={18} />
            <span>{notice}</span>
            <button type="button" onClick={() => setNotice(undefined)} aria-label="Đóng thông báo"><X size={16} /></button>
          </div>
        ) : null}

        <InstallHint />

        {message ? (
          <div className="message-banner" role="alert">
            <AlertCircle size={18} />
            <span>{message}</span>
            {scanState === 'error' || cleanupBlocked ? (
              <button type="button" onClick={handleScan}>
                {!hasDriveData ? 'Kết nối Google Drive' : isCached ? 'Kết nối lại' : scanState === 'error' ? 'Thử lại' : 'Đồng bộ'} <ArrowRight size={14} />
              </button>
            ) : null}
          </div>
        ) : null}

        {isBootRestoring && fastSummary ? (
          <DriveFastBoot summary={fastSummary} />
        ) : isInitialSync && scanAccount ? (
          <>
            <StorageSummary
              quota={scanAccount.quota}
              canEmptyTrash={canEmptyTrash}
              isEmptyingTrash={isEmptyingTrash}
              onEmptyTrash={() => setShowEmptyTrash(true)}
            />
            <ScanProgress count={scanCount} hasTrash={trashUsage > 0n} />
          </>
        ) : isBootRestoring || isInitialSync ? (
          <DriveSyncState mode={isBootRestoring ? 'restoring' : 'scanning'} count={scanCount} />
        ) : !hasDriveData ? (
          <DriveConnectState
            isConnecting={scanState === 'scanning'}
            error={scanState === 'error' ? message : undefined}
            onConnect={() => { void handleScan(); }}
          />
        ) : isPreparingDerivedData ? (
          <>
            <StorageSummary
              quota={snapshot.quota}
              canEmptyTrash={canEmptyTrash}
              isEmptyingTrash={isEmptyingTrash}
              onEmptyTrash={() => setShowEmptyTrash(true)}
            />
            <div className="derive-loading" aria-live="polite">
              <span className="derive-loading__spinner" />
              <div>
                <strong>Đang phân loại {snapshot.files.length.toLocaleString('vi-VN')} file…</strong>
                <span>Tìm bản trùng, file lớn và file lâu không mở.</span>
              </div>
            </div>
          </>
        ) : mode === 'overview' ? (
          <>
            <StorageSummary
              quota={snapshot.quota}
              canEmptyTrash={canEmptyTrash}
              isEmptyingTrash={isEmptyingTrash}
              onEmptyTrash={() => setShowEmptyTrash(true)}
            />

            <section className="cleanup-section" aria-labelledby="cleanup-title">
              <div className="cleanup-section__head">
                <h2 id="cleanup-title">
                  {categoryStats.overview.count > 0
                    ? <>Có thể giải phóng khoảng {formatBytes(categoryStats.overview.bytes)}</>
                    : 'Chưa có gì cần dọn'}
                </h2>
                <p>
                  Những thứ dọn theo từng file trên toàn Drive: bản trùng, file lớn không thuộc sản xuất (bản ghi màn hình,
                  file nén, file tải về) và folder rỗng. RAW, video gốc, proxy và file làm việc được dọn theo dự án ở
                  tab <button type="button" className="text-link" onClick={() => setMode('projects')}>Dự án</button>.
                </p>
              </div>

              <CategoryNav
                active={activeCategory}
                stats={categoryStats}
                onChange={(category) => setActiveCategory(category)}
              />

              {/* The bar below already shows this screen's own cleanup or undo in progress. */}
              {cleanupBlocked && blockedReason && !isCleaning && !isRestoring ? (
                <p className="inline-note" role="status">
                  <AlertCircle size={15} aria-hidden="true" />
                  {blockedReason}
                </p>
              ) : null}

              <FileTable
                files={visibleFiles}
                activeCategory={activeCategory}
                selectedIds={selectedIds}
                cleanupBlocked={cleanupBlocked}
                rules={rules}
                onRulesChange={updateRules}
                onToggle={handleToggle}
                onToggleAll={handleToggleAll}
                onChooseDuplicateKeeper={handleChooseDuplicateKeeper}
                locationOf={locationOf}
              />

              <CleanupBar
                selected={selectedFiles}
                isCleaning={isCleaning}
                progress={cleanProgress}
                failedCount={cleanFailedCount}
                cleanupBlocked={cleanupBlocked}
                undoFiles={lastTrashBatch}
                isRestoring={isRestoring}
                onClean={() => setShowConfirm(true)}
                onClear={() => setSelectedIds(new Set())}
                onUndo={handleUndo}
                onDismissUndo={() => setLastTrashBatch([])}
              />
            </section>

            <footer className="footer-note">
              <HardDrive size={15} aria-hidden="true" />
              Clean Drive chỉ đọc tên, dung lượng và ngày sửa của file, không tải nội dung về. Số dung lượng là ước tính và có thể cập nhật chậm vài phút.
            </footer>
          </>
        ) : mode === 'projects' ? (
          projectTree ? (
            <ProjectsPanel
              tree={projectTree}
              selected={projectSelected}
              cleanupBlocked={cleanupBlocked}
              blockedReason={isCleaningProjects || isRestoringProjects ? undefined : blockedReason}
              isCleaning={isCleaningProjects}
              progress={projectProgress.done}
              progressTotal={projectProgress.total}
              lastTrash={lastProjectBatch}
              resume={projectResume ? { remaining: projectResume.items.length, done: lastProjectBatch?.fileCount ?? 0 } : undefined}
              onResume={handleResumeProjectCleanup}
              onStopResume={() => {
                setProjectResume(undefined);
                setProjectSelected(new Set());
              }}
              isRestoring={isRestoringProjects}
              isSavingStatus={isSavingProject}
              onToggle={toggleProjectFolder}
              onClear={() => setProjectSelected(new Set())}
              onClean={() => setCleanupPlan(planFolderCleanup(classifiedFiles, projectSelected))}
              onUndo={handleUndoProjectCleanup}
              onDismissUndo={() => setLastProjectBatch(undefined)}
              onSetLocked={handleSetProjectLock}
            />
          ) : (
            <PanelLoading label="Đang gom file theo dự án…" />
          )
        ) : (
          <Suspense fallback={<PanelLoading label="Đang mở chia sẻ và nhật ký…" />}>
          <AccessPanel
            projects={projectStorage.projects}
            files={effectiveFiles}
            accountEmail={snapshot.email}
            audits={accessAudits}
            readOnly={isCached}
            isAuditing={isAuditingAccess}
            auditProgress={auditProgress}
            nonOwnedCount={snapshot.files.filter((file) => file.ownedByMe === false).length}
            isRemoving={isRemovingPermission}
            onAudit={handleAuditAccess}
            onRevoke={handleRevokePermission}
          />
          <ActivityPanel entries={activityLog} />
          </Suspense>
        )}
      </main>

      {showSettings ? (
        <Suspense fallback={null}>
        <SettingsDialog
          email={snapshot.email}
          lastSyncedAt={snapshot.lastSyncedAt}
          isCached={isCached}
          rules={rules}
          isSyncing={scanState === 'scanning'}
          onRulesChange={updateRules}
          onFullReindex={handleFullReindex}
          onClearCache={handleClearLocalCache}
          onResetDuplicateKeepers={handleResetDuplicateKeepers}
          onClose={() => setShowSettings(false)}
        />
        </Suspense>
      ) : null}

      {cleanupPlan ? (
        <ProjectCleanupDialog
          plan={cleanupPlan}
          folders={chosenProjectFolders()}
          onCancel={() => setCleanupPlan(undefined)}
          onConfirm={handleConfirmedProjectCleanup}
        />
      ) : null}

      {showEmptyTrash ? (
        <Suspense fallback={null}>
          <EmptyTrashDialog
            bytes={trashUsage}
            email={snapshot.email ?? scanAccount?.email}
            isWorking={isEmptyingTrash}
            onCancel={() => setShowEmptyTrash(false)}
            onConfirm={handleConfirmedEmptyTrash}
          />
        </Suspense>
      ) : null}

      {showConfirm ? (
        <ConfirmDialog
          files={selectedFiles}
          onCancel={() => setShowConfirm(false)}
          onConfirm={handleConfirmedClean}
        />
      ) : null}
    </div>
  );
}

export default CleanDriveApp;
