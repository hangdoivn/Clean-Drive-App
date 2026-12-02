import {
  AlertCircle,
  Aperture,
  ArrowRight,
  CheckCircle2,
  Cloud,
  HardDrive,
  RefreshCw,
  FolderKanban,
  WandSparkles,
  ShieldAlert,
  Clock3,
  Settings2,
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
import { RawProjectsPanel } from './components/RawProjectsPanel';
import { RawCleanupDialog } from './components/RawCleanupDialog';
import { buildRawTree, isRawFile, planRawCleanup, type RawCleanupPlan } from './lib/raw-cleanup';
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
import { buildProjectStorage, collectDescendantIds, projectAppProperties } from './lib/projects';
import { applyCoreProjectOverlay, loadCoreContext } from './lib/hangdoi-core';
import { appendActivityLog, loadActivityLog } from './lib/activity-log';
import { buildArchiveSummaries, getRetentionPolicy, isArchiveSafeCandidate } from './lib/production';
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
  CoreSession,
  CleanupRules,
  ClassifiedFile,
  DriveFile,
  DrivePermission,
  DriveSnapshot,
  ProjectMetadataInput,
  StorageQuota,
  ProjectStorageEntry,
} from './types';

const ProjectStoragePanel = lazy(() =>
  import('./components/ProjectStoragePanel').then((module) => ({ default: module.ProjectStoragePanel })),
);
const CoreIntegrationPanel = lazy(() =>
  import('./components/CoreIntegrationPanel').then((module) => ({ default: module.CoreIntegrationPanel })),
);
const AccessPanel = lazy(() =>
  import('./components/AccessPanel').then((module) => ({ default: module.AccessPanel })),
);
const ActivityPanel = lazy(() =>
  import('./components/ActivityPanel').then((module) => ({ default: module.ActivityPanel })),
);
const ArchiveReviewPanel = lazy(() =>
  import('./components/ArchiveReviewPanel').then((module) => ({ default: module.ArchiveReviewPanel })),
);
const SettingsDialog = lazy(() =>
  import('./components/SettingsDialog').then((module) => ({ default: module.SettingsDialog })),
);
const ProjectTrashDialog = lazy(() =>
  import('./components/ProjectTrashDialog').then((module) => ({ default: module.ProjectTrashDialog })),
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
  const calls = `${result.stats.requests.toLocaleString('vi-VN')} lượt gọi Drive`;
  return result.mode === 'incremental'
    ? `${result.changesApplied.toLocaleString('vi-VN')} thay đổi được áp dụng trong ${seconds} giây (${calls}).`
    : `${result.snapshot.files.length.toLocaleString('vi-VN')} file được index trong ${seconds} giây (${calls}).`;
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
  const [mode, setMode] = useState<'cleanup' | 'raw' | 'projects' | 'access' | 'activity'>('cleanup');
  const [isSavingProject, setIsSavingProject] = useState(false);
  const [projectFilterId, setProjectFilterId] = useState<string>();
  const [folderFilterId, setFolderFilterId] = useState<string>();
  const [pendingProjectTrash, setPendingProjectTrash] = useState<ProjectStorageEntry>();
  const [lastProjectTrash, setLastProjectTrash] = useState<{ project: ProjectStorageEntry; files: DriveFile[] }>();
  const [isTrashingProject, setIsTrashingProject] = useState(false);
  const [isRestoringProject, setIsRestoringProject] = useState(false);
  const [archiveProjectId, setArchiveProjectId] = useState<string>();
  const [archiveSafeOnly, setArchiveSafeOnly] = useState(false);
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
  // RAW by project: chosen folders, the plan waiting for confirmation, and what can be undone.
  const [rawSelected, setRawSelected] = useState<Set<string>>(new Set());
  const [rawPlan, setRawPlan] = useState<RawCleanupPlan>();
  const [isCleaningRaw, setIsCleaningRaw] = useState(false);
  const [rawProgress, setRawProgress] = useState({ done: 0, total: 0 });
  const [lastRawTrash, setLastRawTrash] = useState<{
    items: DriveFile[];
    removed: DriveFile[];
    rootOf: Map<string, string>;
    rawCount: number;
    rawBytes: bigint;
  }>();
  const [isRestoringRaw, setIsRestoringRaw] = useState(false);
  const [isRestoring, setIsRestoring] = useState(false);
  const [accessAudits, setAccessAudits] = useState<Record<string, AccessAuditResult>>({});
  const [isAuditingAccess, setIsAuditingAccess] = useState(false);
  const [auditProgress, setAuditProgress] = useState({ done: 0, total: 0 });
  const [isRemovingPermission, setIsRemovingPermission] = useState(false);
  const [coreSession, setCoreSession] = useState<CoreSession>();
  const [coreProjects, setCoreProjects] = useState<CoreProject[]>([]);
  const [coreState, setCoreState] = useState<'idle' | 'loading' | 'connected' | 'error'>('idle');
  const [coreError, setCoreError] = useState<string>();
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
      setCoreState('loading');
      loadCoreContext()
        .then(({ session, projects }) => {
          if (cancelled) return;
          setCoreSession(session);
          setCoreProjects(projects);
          setCoreState('connected');
          setCoreError(undefined);
        })
        .catch((error) => {
          if (cancelled) return;
          setCoreState('error');
          setCoreError(error instanceof Error ? error.message : 'Không kết nối được Project Core.');
        });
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
  const folderFilterIds = useMemo(
    () => folderFilterId ? collectDescendantIds(effectiveFiles, folderFilterId) : undefined,
    [effectiveFiles, folderFilterId],
  );
  // Files in the current scope (whole Drive, one project/folder, or a project's archive-safe files).
  const scopedFiles = useMemo(() => {
    const scoped = projectFilterId
      ? classifiedFiles.filter((file) => file.project?.folderId === projectFilterId)
      : folderFilterIds
        ? classifiedFiles.filter((file) => folderFilterIds.has(file.id))
        : classifiedFiles;
    return archiveSafeOnly
      ? scoped.filter((file) => isArchiveSafeCandidate(file, getRetentionPolicy(file.project?.retentionPolicyId)))
      : scoped;
  }, [classifiedFiles, projectFilterId, folderFilterIds, archiveSafeOnly]);
  const categoryStats = useMemo(() => cleanupStatsByCategory(scopedFiles), [scopedFiles]);
  const visibleFiles = useMemo(
    () => filterByCategory(scopedFiles, activeCategory).sort(byCleanableThenSize),
    [scopedFiles, activeCategory],
  );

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
    || isCleaningRaw
    || isRestoringRaw
    || isTrashingProject
    || isRestoringProject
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
  const selectedFiles = classifiedFiles.filter((file) => selectedIds.has(file.id) && isCleanupCandidate(file));
  const suggestionFiles = classifiedFiles.filter(isCleanupCandidate);
  const potentialSavings = totalBytes(suggestionFiles);
  const mediaFootprint = useMemo(() => storageByKind(classifiedFiles).slice(0, 4), [classifiedFiles]);
  const projectStorage = useMemo(() => buildProjectStorage(effectiveFiles), [effectiveFiles]);
  // Built only while the RAW tab is open: it walks every file's folder chain.
  const rawTree = useMemo(
    () => (mode === 'raw' ? buildRawTree(deferredSnapshotFiles) : undefined),
    [mode, deferredSnapshotFiles],
  );
  const projectCleanup = useMemo(() => {
    const grouped = new Map<string, { count: number; bytes: bigint }>();
    for (const file of classifiedFiles) {
      if (!file.project || !isCleanupCandidate(file)) continue;
      const current = grouped.get(file.project.folderId) ?? { count: 0, bytes: 0n };
      current.count += 1;
      current.bytes += file.bytes;
      grouped.set(file.project.folderId, current);
    }
    return grouped;
  }, [classifiedFiles]);
  const unownedByProject = useMemo(() => {
    const counts = new Map<string, number>();
    for (const file of classifiedFiles) {
      if (!file.project || file.ownedByMe !== false) continue;
      counts.set(file.project.folderId, (counts.get(file.project.folderId) ?? 0) + 1);
    }
    return counts;
  }, [classifiedFiles]);
  const scopeEntry = projectFilterId || folderFilterId
    ? projectStorage.projects.find((entry) => entry.folder.id === (projectFilterId ?? folderFilterId))
    : undefined;
  const archiveByProject = useMemo(() => buildArchiveSummaries(
    classifiedFiles,
    projectStorage.projects
      .filter((entry) => entry.tagged && entry.status !== 'active')
      .map((entry) => ({ folderId: entry.folder.id, retentionPolicyId: entry.retentionPolicyId })),
  ), [projectStorage.projects, classifiedFiles]);
  const archiveProject = archiveProjectId
    ? projectStorage.projects.find((entry) => entry.folder.id === archiveProjectId)
    : undefined;
  const archiveSummary = archiveProjectId ? archiveByProject.get(archiveProjectId) : undefined;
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
      setSyncSummary(`Full re-index · ${result.snapshot.files.length.toLocaleString('vi-VN')} file`);
      recordActivity({
        type: 'sync',
        title: 'Full re-index Google Drive',
        detail: describeSync(result),
        count: result.snapshot.files.length,
      });
      await saveDriveIndex(result.snapshot);
      requestPersistentStorage();
      setShowSettings(false);
    } catch (error) {
      setScanState('error');
      setMessage(error instanceof Error ? error.message : 'Không thể full re-index Google Drive.');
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
      setMessage(error instanceof Error ? error.message : 'Không thể xóa metadata cache.');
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
    setLastProjectTrash(undefined);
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
      setCleanFailedCount(result.failed.length);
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
      setSelectedIds(new Set(result.failed.map((item) => item.id)));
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
      if (result.failed.length) {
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
      setLastProjectTrash(undefined);
      setLastRawTrash(undefined);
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

  const toggleRawFolder = (folderId: string) => {
    setRawSelected((current) => {
      const next = new Set(current);
      if (next.has(folderId)) next.delete(folderId);
      else next.add(folderId);
      return next;
    });
  };

  const rawChosenFolders = () => [...rawSelected]
    .map((id) => {
      const stats = rawTree?.folders.get(id);
      const folder = snapshot.files.find((item) => item.id === id);
      return stats && folder
        ? { id, name: folder.name, rawBytes: stats.rawBytes, lastModified: stats.lastModified }
        : undefined;
    })
    .filter((item): item is NonNullable<typeof item> => Boolean(item));

  const handleConfirmedRawCleanup = async () => {
    const plan = rawPlan;
    setRawPlan(undefined);
    if (!plan || cleanupBlocked || !plan.items.length) return;
    const chosenNames = rawChosenFolders().map((folder) => folder.name);

    setIsCleaningRaw(true);
    setRawProgress({ done: 0, total: plan.items.length });
    setMessage(undefined);
    setNotice(undefined);
    setLastRawTrash(undefined);

    try {
      const result = await moveFilesToTrash(plan.items, (done) => setRawProgress({ done, total: plan.items.length }));
      const trashedRoots = new Set(result.succeeded);
      const removed = plan.removed.filter((file) => trashedRoots.has(plan.rootOf.get(file.id) ?? ''));
      const removedIds = new Set(removed.map((file) => file.id));
      const removedFiles = removed.filter((file) => file.mimeType !== 'application/vnd.google-apps.folder');
      const rawRemoved = removedFiles.filter(isRawFile);
      const rawBytes = sumBytes(rawRemoved);

      const nextSnapshot = withTrashDelta({
        ...snapshot,
        files: snapshot.files.filter((file) => !removedIds.has(file.id)),
      }, sumBytes(removedFiles));
      setSnapshot(nextSnapshot);
      patchDriveIndex(nextSnapshot, [], [...removedIds]).catch(() => undefined);
      setLastRawTrash({
        items: plan.items.filter((item) => trashedRoots.has(item.id)),
        removed,
        rootOf: plan.rootOf,
        rawCount: rawRemoved.length,
        rawBytes,
      });
      setRawSelected(new Set());
      if (rawRemoved.length) {
        recordActivity({
          type: 'cleanup',
          title: 'Đã chuyển RAW của dự án cũ vào thùng rác',
          detail: chosenNames.slice(0, 5).join(', ') + (chosenNames.length > 5 ? ` và ${chosenNames.length - 5} folder khác` : ''),
          count: rawRemoved.length,
          bytes: rawBytes.toString(),
        });
      }
      if (result.failed.length) {
        setMessage(`${result.failed.length.toLocaleString('vi-VN')} mục chưa chuyển được vào thùng rác (${result.failed[0].message}). Bạn có thể chọn lại và thử lần nữa.`);
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Không thể chuyển RAW vào thùng rác.');
    } finally {
      setIsCleaningRaw(false);
    }
  };

  const handleUndoRaw = async () => {
    const batch = lastRawTrash;
    if (!batch || isMutating) return;
    setIsRestoringRaw(true);
    setMessage(undefined);
    try {
      const result = await restoreFilesFromTrash(batch.items, () => undefined);
      const restoredRoots = new Set(result.succeeded);
      const existing = new Set(snapshot.files.map((file) => file.id));
      const restored = batch.removed.filter((file) => restoredRoots.has(batch.rootOf.get(file.id) ?? '') && !existing.has(file.id));
      const nextSnapshot = withTrashDelta(
        { ...snapshot, files: [...snapshot.files, ...restored] },
        -sumBytes(restored.filter((file) => file.mimeType !== 'application/vnd.google-apps.folder')),
      );
      setSnapshot(nextSnapshot);
      patchDriveIndex(nextSnapshot, restored, []).catch(() => undefined);
      const remaining = batch.items.filter((item) => !restoredRoots.has(item.id));
      setLastRawTrash(remaining.length ? { ...batch, items: remaining } : undefined);
      if (result.succeeded.length) {
        recordActivity({
          type: 'restore',
          title: 'Đã khôi phục RAW khỏi thùng rác',
          detail: result.failed.length ? `${result.failed.length} mục chưa khôi phục được.` : 'Khôi phục thành công.',
          count: restored.length,
        });
      }
      if (result.failed.length) setMessage(`${result.failed.length} mục chưa khôi phục được. Bấm Hoàn tác để thử lại.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Không thể khôi phục RAW.');
    } finally {
      setIsRestoringRaw(false);
    }
  };

  const clearScope = () => {
    setProjectFilterId(undefined);
    setFolderFilterId(undefined);
    setArchiveSafeOnly(false);
    setSelectedIds(new Set());
  };

  /** Jump from the Projects tab to that project's (or folder's) files on the cleanup screen. */
  const openEntryFiles = (entry: ProjectStorageEntry, archiveSafe = false) => {
    if (entry.tagged) {
      setProjectFilterId(entry.folder.id);
      setFolderFilterId(undefined);
    } else {
      setFolderFilterId(entry.folder.id);
      setProjectFilterId(undefined);
    }
    setArchiveSafeOnly(archiveSafe);
    setActiveCategory('overview');
    setSelectedIds(new Set());
    setMode('cleanup');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleRequestProjectTrash = (entry: ProjectStorageEntry) => {
    if (
      cleanupBlocked
      || !entry.tagged
      || !entry.status
      || entry.status === 'active'
      || entry.folder.ownedByMe === false
      || entry.folder.capabilities?.canTrash === false
    ) return;
    setPendingProjectTrash(entry);
  };

  const handleConfirmedProjectTrash = async () => {
    const project = pendingProjectTrash;
    if (!project || cleanupBlocked || project.status === 'active') return;

    const descendantIds = collectDescendantIds(snapshot.files, project.folder.id);
    const backupFiles = snapshot.files.filter((file) => descendantIds.has(file.id));
    const unownedCount = backupFiles.filter((file) => file.ownedByMe === false).length;
    if (unownedCount > 0) {
      setMessage('Project có file không thuộc sở hữu tài khoản hiện tại. Clean đã khóa thao tác nguyên project; hãy review theo file.');
      return;
    }

    const rootFolder = snapshot.files.find((file) => file.id === project.folder.id) ?? project.folder;
    setIsTrashingProject(true);
    setMessage(undefined);
    setNotice(undefined);
    setLastTrashBatch([]);

    try {
      const result = await moveFilesToTrash([rootFolder], () => undefined);
      if (!result.succeeded.includes(rootFolder.id)) {
        throw new Error(result.failed[0]?.message || 'Không thể đưa folder project vào thùng rác.');
      }

      const nextSnapshot = withTrashDelta({
        ...snapshot,
        files: snapshot.files.filter((file) => !descendantIds.has(file.id)),
      }, project.bytes);
      setSnapshot(nextSnapshot);
      patchDriveIndex(nextSnapshot, [], [...descendantIds]).catch(() => undefined);
      setLastProjectTrash({ project, files: backupFiles });
      setPendingProjectTrash(undefined);
      if (projectFilterId === project.folder.id || folderFilterId === project.folder.id) clearScope();
      recordActivity({
        type: 'cleanup',
        title: 'Đã đưa toàn bộ project vào thùng rác',
        detail: project.name,
        count: project.fileCount,
        bytes: project.bytes.toString(),
      });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Không thể dọn toàn bộ project.');
    } finally {
      setIsTrashingProject(false);
    }
  };

  const handleUndoProjectTrash = async () => {
    if (!lastProjectTrash || isMutating) return;

    const { project, files } = lastProjectTrash;
    const rootFolder = files.find((file) => file.id === project.folder.id) ?? project.folder;
    setIsRestoringProject(true);
    setMessage(undefined);
    setNotice(undefined);

    try {
      const result = await restoreFilesFromTrash([rootFolder], () => undefined);
      if (!result.succeeded.includes(rootFolder.id)) {
        throw new Error(result.failed[0]?.message || 'Không thể khôi phục folder project.');
      }

      const existing = new Set(snapshot.files.map((file) => file.id));
      const restoredFiles = files.filter((file) => !existing.has(file.id));
      const nextSnapshot = withTrashDelta({ ...snapshot, files: [...snapshot.files, ...restoredFiles] }, -project.bytes);
      setSnapshot(nextSnapshot);
      patchDriveIndex(nextSnapshot, restoredFiles, []).catch(() => undefined);
      setLastProjectTrash(undefined);
      recordActivity({
        type: 'restore',
        title: 'Đã khôi phục toàn bộ project',
        detail: project.name,
        count: project.fileCount,
        bytes: project.bytes.toString(),
      });
      setNotice(`Đã khôi phục project “${project.name}” khỏi thùng rác.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Không thể khôi phục project.');
    } finally {
      setIsRestoringProject(false);
    }
  };


  const handleRefreshCore = async () => {
    setCoreState('loading');
    setCoreError(undefined);
    try {
      const context = await loadCoreContext();
      setCoreSession(context.session);
      setCoreProjects(context.projects);
      setCoreState('connected');
    } catch (error) {
      setCoreState('error');
      setCoreError(error instanceof Error ? error.message : 'Không kết nối được Project Core.');
    }
  };

  const handleAuditAccess = async () => {
    const tagged = projectStorage.projects.filter((entry) => entry.tagged);
    if (!hasDriveData || isCached || !tagged.length || isAuditingAccess) return;

    setIsAuditingAccess(true);
    setAuditProgress({ done: 0, total: tagged.length });
    setMessage(undefined);

    const next: Record<string, AccessAuditResult> = {};
    for (let index = 0; index < tagged.length; index += 1) {
      const project = tagged[index];
      try {
        const permissions = await listFilePermissions(project.folder.id);
        next[project.folder.id] = { folderId: project.folder.id, permissions };
      } catch (error) {
        next[project.folder.id] = {
          folderId: project.folder.id,
          permissions: [],
          error: error instanceof Error ? error.message : 'Không thể đọc quyền project.',
        };
      }
      setAccessAudits({ ...next });
      setAuditProgress({ done: index + 1, total: tagged.length });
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
        title: 'Đã gỡ quyền truy cập project',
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

  const handleReviewArchiveSafe = (folderId: string) => {
    const entry = projectStorage.projects.find((item) => item.folder.id === folderId);
    if (!entry) return;
    setArchiveProjectId(undefined);
    openEntryFiles(entry, true);
  };

  const handleSaveProject = async (folderId: string, metadata: ProjectMetadataInput) => {
    const appProperties = projectAppProperties(metadata);
    if (isMutating) {
      setMessage('Đang chuyển hoặc khôi phục file, chờ xong rồi hãy lưu dự án.');
      throw new Error('Đang có thao tác khác với Google Drive.');
    }
    if (!hasDriveData || isCached) {
      setMessage('Hãy kết nối và đồng bộ Google Drive trước khi thay đổi metadata project.');
      throw new Error(!hasDriveData ? 'Google Drive chưa được kết nối.' : 'Drive đang ở chế độ cache.');
    }
    setIsSavingProject(true);
    setMessage(undefined);
    try {
      await updateProjectFolderMetadata(folderId, appProperties);
      const updatedFolder = snapshot.files.find((file) => file.id === folderId);
      const nextFolder = updatedFolder
        ? { ...updatedFolder, appProperties: { ...(updatedFolder.appProperties ?? {}), ...appProperties } }
        : undefined;
      const nextSnapshot = {
        ...snapshot,
        files: snapshot.files.map((file) => file.id === folderId && nextFolder ? nextFolder : file),
      };
      setSnapshot(nextSnapshot);
      if (nextFolder) patchDriveIndex(nextSnapshot, [nextFolder], []).catch(() => undefined);
      recordActivity({
        type: 'project',
        title: 'Đã cập nhật metadata project',
        detail: `${metadata.name} · ${metadata.client || 'Không ghi khách hàng'} · ${metadata.status}`,
        count: 1,
      });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Không thể lưu metadata project.');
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
          <button type="button" className={mode === 'cleanup' ? 'is-active' : ''} onClick={() => setMode('cleanup')}>
            <WandSparkles size={16} /> Dọn dẹp
          </button>
          <button type="button" className={mode === 'raw' ? 'is-active' : ''} onClick={() => setMode('raw')}>
            <Aperture size={16} /> RAW theo dự án
          </button>
          <button type="button" className={mode === 'projects' ? 'is-active' : ''} onClick={() => setMode('projects')}>
            <FolderKanban size={16} /> Dự án
            {projectStorage.projects.filter((entry) => entry.tagged).length > 0 ? (
              <b>{projectStorage.projects.filter((entry) => entry.tagged).length}</b>
            ) : null}
          </button>
          <button type="button" className={mode === 'access' ? 'is-active' : ''} onClick={() => setMode('access')}>
            <ShieldAlert size={16} /> Quyền truy cập
          </button>
          <button type="button" className={mode === 'activity' ? 'is-active' : ''} onClick={() => setMode('activity')}>
            <Clock3 size={16} /> Nhật ký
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
        ) : mode === 'cleanup' ? (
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
                  Clean chỉ gợi ý, bạn chọn file nào sẽ chuyển vào thùng rác. File gắn sao, mới sửa trong 30 ngày,
                  file gốc / final và dự án đang chạy luôn được khoá.
                </p>
              </div>

              {scopeEntry ? (
                <div className="scope-banner">
                  <FolderKanban size={16} aria-hidden="true" />
                  <span>
                    {archiveSafeOnly ? 'File an toàn để dọn sau bàn giao trong ' : 'Chỉ hiện file trong '}
                    <strong>{scopeEntry.name}</strong>
                    {scopeEntry.client ? ` · ${scopeEntry.client}` : ''}
                  </span>
                  <button type="button" onClick={clearScope}>Xem toàn bộ Drive</button>
                </div>
              ) : null}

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
        ) : mode === 'raw' ? (
          rawTree ? (
            <RawProjectsPanel
              tree={rawTree}
              selected={rawSelected}
              cleanupBlocked={cleanupBlocked}
              blockedReason={isCleaningRaw || isRestoringRaw ? undefined : blockedReason}
              isCleaning={isCleaningRaw}
              progress={rawProgress.done}
              progressTotal={rawProgress.total}
              lastTrash={lastRawTrash}
              isRestoring={isRestoringRaw}
              onToggle={toggleRawFolder}
              onClear={() => setRawSelected(new Set())}
              onClean={() => setRawPlan(planRawCleanup(snapshot.files, rawSelected))}
              onUndo={handleUndoRaw}
              onDismissUndo={() => setLastRawTrash(undefined)}
            />
          ) : (
            <PanelLoading label="Đang tính dung lượng RAW theo folder…" />
          )
        ) : mode === 'projects' ? (
          <Suspense fallback={<PanelLoading label="Đang mở dữ liệu dự án…" />}>
            <>
            <CoreIntegrationPanel
              state={coreState}
              email={coreSession?.user.email}
              projectCount={coreProjects.length}
              linkedCount={projectStorage.projects.filter((entry) => Boolean(entry.coreProjectId)).length}
              error={coreError}
              onRefresh={handleRefreshCore}
            />
            {archiveProject && archiveSummary ? (
              <ArchiveReviewPanel
                project={archiveProject}
                summary={archiveSummary}
                onClose={() => setArchiveProjectId(undefined)}
                onReviewSafe={handleReviewArchiveSafe}
              />
            ) : null}
            <ProjectStoragePanel
              entries={projectStorage.projects}
              unclassifiedBytes={projectStorage.unclassifiedBytes}
              unclassifiedCount={projectStorage.unclassifiedCount}
              cleanupByProject={projectCleanup}
              archiveByProject={archiveByProject}
              coreProjects={coreProjects}
              coreConnected={coreState === 'connected'}
              isSaving={isSavingProject}
              cleanupBlocked={cleanupBlocked}
              unownedByProject={unownedByProject}
              lastTrash={lastProjectTrash ? {
                name: lastProjectTrash.project.name,
                bytes: lastProjectTrash.project.bytes,
                count: lastProjectTrash.project.fileCount,
              } : undefined}
              isRestoring={isRestoringProject}
              onSave={handleSaveProject}
              onOpenArchive={setArchiveProjectId}
              onOpenFiles={(entry) => openEntryFiles(entry)}
              onTrashProject={handleRequestProjectTrash}
              onUndoTrash={handleUndoProjectTrash}
            />
            </>
          </Suspense>
        ) : mode === 'access' ? (
          <Suspense fallback={<PanelLoading label="Đang mở quyền truy cập…" />}>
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
          </Suspense>
        ) : (
          <Suspense fallback={<PanelLoading label="Đang mở nhật ký…" />}>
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

      {pendingProjectTrash ? (
        <Suspense fallback={null}>
          <ProjectTrashDialog
            project={pendingProjectTrash}
            descendantCount={collectDescendantIds(snapshot.files, pendingProjectTrash.folder.id).size}
            unownedCount={snapshot.files.filter((file) =>
              collectDescendantIds(snapshot.files, pendingProjectTrash.folder.id).has(file.id)
              && file.ownedByMe === false
            ).length}
            isWorking={isTrashingProject}
            onCancel={() => setPendingProjectTrash(undefined)}
            onConfirm={handleConfirmedProjectTrash}
          />
        </Suspense>
      ) : null}

      {rawPlan ? (
        <RawCleanupDialog
          plan={rawPlan}
          folders={rawChosenFolders()}
          onCancel={() => setRawPlan(undefined)}
          onConfirm={handleConfirmedRawCleanup}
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
