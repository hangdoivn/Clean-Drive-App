import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent, MouseEvent as ReactMouseEvent, ReactNode } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Cloud,
  Copy,
  Download,
  ExternalLink,
  Film,
  Folder,
  FolderKanban,
  FolderOpen,
  Image as ImageIcon,
  Layers,
  Loader2,
  Lock,
  LogOut,
  Play,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import {
  getSavedApiBase,
  getSavedPin,
  isJobActive,
  jobStatusLabel,
  parsePillarSlugFromPath,
  PillarApiClient,
  saveApiBase,
  savePin,
  slugifyProjectName,
} from './lib/pillar-api';
import type {
  DriveBrowseResult,
  DriveProjectInspect,
  DriveStatus,
  FeedbackRule,
  MediaItem,
  PillarDef,
  PillarJob,
  PillarPreset,
  PillarProject,
  ServiceHealth,
  ShootScan,
} from './lib/pillar-api';
import { requestAccessToken, WRITE_SCOPE } from './lib/google-auth';
import { PillarVideoWorkspace } from './PillarVideoWorkspace';
import './pillar-sorter.css';

type TabKey = 'shoots' | 'review' | 'ledger' | 'settings';
type MediaMode = 'photo' | 'video';

type ConfirmState = {
  title: string;
  description: string;
  confirmLabel: string;
  tone?: 'primary' | 'danger';
  onConfirm: () => void | Promise<void>;
};

const REVIEW_PAGE_SIZE = 60;
const LEDGER_PAGE_SIZE = 100;

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let val = bytes;
  let i = 0;
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024;
    i += 1;
  }
  return `${val.toFixed(i >= 2 ? 1 : 0)} ${units[i]}`;
}

function getDisplayTotal(project: PillarProject): number {
  const st = project.stats;
  if (!st) return 0;
  return st.display_total ?? Math.max(st.total_committed, st.drive_total ?? 0);
}

function getDisplayByPillar(project: PillarProject, pillarKey: string): number {
  const st = project.stats;
  if (!st) return 0;
  if (st.display_by_pillar && typeof st.display_by_pillar[pillarKey] === 'number') {
    return st.display_by_pillar[pillarKey];
  }
  return Math.max(st.by_pillar?.[pillarKey] ?? 0, st.drive_by_pillar?.[pillarKey] ?? 0);
}

function ModalDialog({
  open,
  onClose,
  className,
  labelledBy,
  children,
}: {
  open: boolean;
  onClose: () => void;
  className: string;
  labelledBy?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const pointerDownOutsideRef = useRef(false);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  if (!open) return null;

  return (
    <dialog
      ref={ref}
      className={className}
      aria-labelledby={labelledBy}
      {...({ closedby: 'any' } as Record<string, string>)}
      onClose={onClose}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onPointerDown={(e) => {
        pointerDownOutsideRef.current = e.target === ref.current;
      }}
      onClick={(e) => {
        if (pointerDownOutsideRef.current && e.target === ref.current) {
          onClose();
        }
        pointerDownOutsideRef.current = false;
      }}
    >
      {children}
    </dialog>
  );
}

function PhotoThumb({
  src,
  alt,
  onClick,
}: {
  src: string;
  alt: string;
  onClick: () => void;
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  return (
    <button
      type="button"
      className="review-card__thumb-btn"
      onClick={onClick}
      aria-label={`Phóng to ảnh ${alt}`}
    >
      {failed ? (
        <div className="review-card__fallback">
          <ImageIcon size={24} />
          <span>Không tải được ảnh xem trước</span>
        </div>
      ) : (
        <img
          src={src}
          alt={alt}
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
        />
      )}
    </button>
  );
}

export default function PillarSorterApp() {
  const [apiBase, setApiBase] = useState<string>(() => getSavedApiBase());
  const [pin, setPin] = useState<string>(() => getSavedPin());
  const [pinInput, setPinInput] = useState<string>('');
  const [pinLocked, setPinLocked] = useState<boolean>(false);
  const [pinError, setPinError] = useState<string>('');
  const [booting, setBooting] = useState<boolean>(true);
  const [browserDriveToken, setBrowserDriveToken] = useState<string>('');

  const api = useMemo(
    () => new PillarApiClient(apiBase, pin, undefined, browserDriveToken),
    [apiBase, pin, browserDriveToken],
  );

  const [health, setHealth] = useState<ServiceHealth | null>(null);
  const [offlineError, setOfflineError] = useState<string>('');
  const [driveStatus, setDriveStatus] = useState<DriveStatus | null>(null);
  const [presets, setPresets] = useState<PillarPreset[]>([]);
  const [projects, setProjects] = useState<PillarProject[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [mediaMode, setMediaMode] = useState<MediaMode>('photo');
  const [activeTab, setActiveTab] = useState<TabKey>('shoots');
  const [loadingProject, setLoadingProject] = useState<boolean>(false);

  // Selected project state
  const [shoots, setShoots] = useState<ShootScan[]>([]);
  const [jobs, setJobs] = useState<PillarJob[]>([]);
  const [rules, setRules] = useState<FeedbackRule[]>([]);

  // Darkroom review tab state (server-side filtered & paginated)
  const [reviewItems, setReviewItems] = useState<MediaItem[]>([]);
  const [reviewTotal, setReviewTotal] = useState<number>(0);
  const [reviewPage, setReviewPage] = useState<number>(0);
  const [reviewLoading, setReviewLoading] = useState<boolean>(false);
  const [reviewMode, setReviewMode] = useState<'needs_review' | 'all' | string>('needs_review');
  const [reviewShootFilter, setReviewShootFilter] = useState<string>('');
  const [selectedItemIds, setSelectedItemIds] = useState<string[]>([]);
  const lastClickedIdxRef = useRef<number | null>(null);

  // Ledger (Saved) tab state (server-side paginated)
  const [ledgerItems, setLedgerItems] = useState<MediaItem[]>([]);
  const [ledgerTotal, setLedgerTotal] = useState<number>(0);
  const [ledgerPage, setLedgerPage] = useState<number>(0);
  const [ledgerLoading, setLedgerLoading] = useState<boolean>(false);
  const [ledgerQuery, setLedgerQuery] = useState<string>('');
  const [ledgerPillarFilter, setLedgerPillarFilter] = useState<string>('');

  // UI feedback & modals
  const [busyMsg, setBusyMsg] = useState<string>('');
  const [banner, setBanner] = useState<{ tone: 'info' | 'error'; text: string } | null>(null);
  const [showAddProject, setShowAddProject] = useState(false);
  const [showDriveModal, setShowDriveModal] = useState(false);
  const [showSystemModal, setShowSystemModal] = useState(false);
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);

  // Lightbox state: either reviewing a photo from reviewItems OR viewing a contact sheet
  const [lightboxItemIndex, setLightboxItemIndex] = useState<number | null>(null);
  const [lightboxSheet, setLightboxSheet] = useState<{ title: string; subtitle: string; url: string } | null>(null);

  const activeProject = useMemo(
    () => projects.find((p) => p.id === selectedId) || null,
    [projects, selectedId],
  );

  // Update browser tab title cleanly
  useEffect(() => {
    const modeTitle = mediaMode === 'video' ? 'Kho Video' : 'Phân loại ảnh';
    document.title = activeProject
      ? `${activeProject.name} · ${modeTitle} — Hang Đôi Apps`
      : 'Phân loại ảnh & Video (Pillar) — Hang Đôi Apps';
  }, [activeProject, mediaMode]);

  // Keep browser URL synced with /pillar-sorter/:slug
  const syncUrlToProject = useCallback((project: PillarProject | null) => {
    if (typeof window === 'undefined') return;
    const target = project?.slug ? `/pillar-sorter/${encodeURIComponent(project.slug)}` : '/pillar-sorter';
    if (window.location.pathname !== target) {
      window.history.replaceState({}, '', target);
    }
  }, []);

  const selectProject = useCallback(
    (project: PillarProject | null) => {
      setSelectedId(project?.id || '');
      setReviewShootFilter('');
      setReviewMode('needs_review');
      setReviewPage(0);
      setLedgerPage(0);
      setSelectedItemIds([]);
      syncUrlToProject(project);
    },
    [syncUrlToProject],
  );

  const loadDriveInfo = useCallback(async () => {
    try {
      const ds = await api.driveStatus();
      setDriveStatus(ds);
    } catch {
      // Non-fatal
    }
  }, [api]);

  // Fetch paginated review items for active project
  const loadReviewItems = useCallback(
    async (
      projectId: string,
      opts?: { mode?: string; shoot?: string; page?: number },
    ) => {
      const mode = opts?.mode ?? reviewMode;
      const shoot = opts?.shoot ?? reviewShootFilter;
      const page = opts?.page ?? reviewPage;
      setReviewLoading(true);
      try {
        const res = await api.listItems({
          project_id: projectId,
          status: 'review',
          only_review: mode === 'needs_review',
          pillar_key: mode !== 'needs_review' && mode !== 'all' ? mode : undefined,
          shoot_name: shoot || undefined,
          limit: REVIEW_PAGE_SIZE,
          offset: page * REVIEW_PAGE_SIZE,
        });
        setReviewItems(res.items);
        setReviewTotal(res.total ?? res.items.length);
      } catch (err) {
        setBanner({
          tone: 'error',
          text: err instanceof Error ? err.message : 'Không tải được danh sách ảnh cần kiểm tra.',
        });
      } finally {
        setReviewLoading(false);
      }
    },
    [api, reviewMode, reviewShootFilter, reviewPage],
  );

  // Fetch paginated committed (ledger) items
  const loadLedgerItems = useCallback(
    async (
      projectId: string,
      opts?: { query?: string; pillar?: string; page?: number },
    ) => {
      const q = opts?.query ?? ledgerQuery;
      const pillar = opts?.pillar ?? ledgerPillarFilter;
      const page = opts?.page ?? ledgerPage;
      setLedgerLoading(true);
      try {
        const res = await api.listItems({
          project_id: projectId,
          status: 'committed',
          pillar_key: pillar || undefined,
          search: q.trim() || undefined,
          limit: LEDGER_PAGE_SIZE,
          offset: page * LEDGER_PAGE_SIZE,
        });
        setLedgerItems(res.items);
        setLedgerTotal(res.total ?? res.items.length);
      } catch (err) {
        setBanner({
          tone: 'error',
          text: err instanceof Error ? err.message : 'Không tải được danh sách ảnh đã lưu.',
        });
      } finally {
        setLedgerLoading(false);
      }
    },
    [api, ledgerQuery, ledgerPillarFilter, ledgerPage],
  );

  // Boot: check health, verify PIN, load Drive + presets + projects
  const loadCore = useCallback(async () => {
    setBooting(true);
    try {
      const h = await api.health();
      setHealth(h);
      setOfflineError('');
      if (h.pin_required) {
        try {
          await api.verifyPin();
          setPinLocked(false);
          setPinError('');
        } catch {
          setPinLocked(true);
          setBooting(false);
          return;
        }
      } else {
        setPinLocked(false);
      }
      const [pr, pj] = await Promise.all([api.presets(), api.listProjects()]);
      setPresets(pr.presets);
      setProjects(pj.projects);
      void loadDriveInfo();
      const urlSlug = parsePillarSlugFromPath(window.location.pathname);
      setSelectedId((prev) => {
        if (urlSlug) {
          const bySlug = pj.projects.find((p) => p.slug.toLowerCase() === urlSlug.toLowerCase());
          if (bySlug) return bySlug.id;
        }
        if (prev && pj.projects.some((p) => p.id === prev)) return prev;
        const first = pj.projects[0] || null;
        if (first && !urlSlug) syncUrlToProject(first);
        return first?.id || '';
      });
    } catch (err) {
      setHealth(null);
      setOfflineError(err instanceof Error ? err.message : 'Không kết nối được tới máy chủ.');
    } finally {
      setBooting(false);
    }
  }, [api, loadDriveInfo, syncUrlToProject]);

  useEffect(() => {
    void loadCore();
  }, [loadCore]);

  useEffect(() => {
    if (!pinLocked && health?.ok) {
      void loadDriveInfo();
    }
  }, [browserDriveToken, pinLocked, health?.ok, loadDriveInfo]);

  const handleUnlockPin = async (e: FormEvent) => {
    e.preventDefault();
    const candidate = pinInput.trim();
    if (!candidate) return;
    setPinError('');
    try {
      const testClient = new PillarApiClient(apiBase, candidate, undefined, browserDriveToken);
      await testClient.verifyPin();
      savePin(candidate);
      setPin(candidate);
      setPinLocked(false);
      setPinInput('');
    } catch {
      setPinError('Mật mã chưa đúng. Vui lòng kiểm tra lại hoặc hỏi Producer/quản lý mã mới nhất.');
    }
  };

  const handleLockPin = () => {
    savePin('');
    setPin('');
    setPinLocked(true);
    setShowSystemModal(false);
  };

  // Load selected project shoots, jobs, rules & refresh project stats
  const loadProjectData = useCallback(
    async (projectId: string, includeShoots = true, showSkeleton = false) => {
      if (!projectId) return;
      if (showSkeleton) {
        setLoadingProject(true);
        setShoots([]);
      }
      try {
        const [jb, rl, pj] = await Promise.all([
          api.listJobs(projectId),
          api.listFeedbackRules(projectId),
          api.listProjects(),
        ]);
        setJobs(jb.jobs);
        setRules(rl.rules);
        setProjects(pj.projects);
        if (includeShoots) {
          const sh = await api.scanShoots(projectId);
          setShoots(sh.shoots);
          // Re-fetch project list once after shoot scan so refreshed Drive counts show immediately
          const pjAfter = await api.listProjects();
          setProjects(pjAfter.projects);
        }
      } catch (err) {
        setBanner({
          tone: 'error',
          text: err instanceof Error ? err.message : 'Không tải được dữ liệu dự án.',
        });
      } finally {
        if (showSkeleton) setLoadingProject(false);
      }
    },
    [api],
  );

  // Trigger project load when switching project
  useEffect(() => {
    if (!selectedId || pinLocked) return;
    void loadProjectData(selectedId, true, true);
  }, [selectedId, pinLocked, loadProjectData]);

  // Load paginated Review items when on Review tab or filter/page changes
  useEffect(() => {
    if (!selectedId || pinLocked || activeTab !== 'review') return;
    void loadReviewItems(selectedId);
  }, [selectedId, pinLocked, activeTab, reviewMode, reviewShootFilter, reviewPage, loadReviewItems]);

  // Load paginated Ledger items when on Ledger tab or filter/page changes
  useEffect(() => {
    if (!selectedId || pinLocked || activeTab !== 'ledger') return;
    const t = window.setTimeout(() => {
      void loadLedgerItems(selectedId);
    }, 180);
    return () => window.clearTimeout(t);
  }, [selectedId, pinLocked, activeTab, ledgerQuery, ledgerPillarFilter, ledgerPage, loadLedgerItems]);

  // Auto-poll while any job is running
  const activeJobs = useMemo(() => jobs.filter((j) => isJobActive(j.status)), [jobs]);
  const reviewJobs = useMemo(() => jobs.filter((j) => j.status === 'review'), [jobs]);
  const hasActiveJob = activeJobs.length > 0;

  useEffect(() => {
    if (!hasActiveJob || !selectedId) return;
    const timer = window.setInterval(() => {
      void loadProjectData(selectedId, false, false);
      if (activeTab === 'review') void loadReviewItems(selectedId);
    }, 2500);
    return () => window.clearInterval(timer);
  }, [hasActiveJob, selectedId, activeTab, loadProjectData, loadReviewItems]);

  // Derived counts for active project
  const pendingReviewTotal = activeProject?.stats?.pending_review ?? 0;
  const needsReviewTotal = activeProject?.stats?.needs_review_count ?? pendingReviewTotal;
  const committedTotal = activeProject?.stats?.total_committed ?? 0;
  const reviewShootNames = useMemo(
    () => Array.from(new Set(reviewJobs.map((j) => j.shoot_name))),
    [reviewJobs],
  );
  const newUnqueuedShoots = useMemo(
    () => shoots.filter((s) => s.new_total > 0 && !isJobActive(s.latest_job?.status) && s.latest_job?.status !== 'review'),
    [shoots],
  );
  const totalNewImages = useMemo(
    () => newUnqueuedShoots.reduce((acc, s) => acc + s.new_total, 0),
    [newUnqueuedShoots],
  );

  // Contact sheets for the currently filtered shoot (or latest review/done job)
  const visibleSheets = useMemo(() => {
    const targetJob = reviewShootFilter
      ? jobs.find((j) => j.shoot_name === reviewShootFilter && j.sheets.length > 0)
      : reviewJobs.find((j) => j.sheets.length > 0) || jobs.find((j) => j.sheets.length > 0);
    if (!targetJob) return [];
    return targetJob.sheets.map((name, idx) => ({
      jobId: targetJob.id,
      shootName: targetJob.shoot_name,
      name,
      label: `Tờ ${idx + 1} (${targetJob.shoot_name})`,
    }));
  }, [jobs, reviewJobs, reviewShootFilter]);

  // ==================== Actions ====================

  const handleDiscover = async () => {
    setBusyMsg('Đang tìm dự án mới trên Google Drive…');
    setBanner(null);
    try {
      const res = await api.discoverProjects();
      setProjects(res.projects);
      if (!selectedId && res.projects[0]) selectProject(res.projects[0]);
      setBanner({
        tone: 'info',
        text: `Đã đồng bộ ${res.projects.length} dự án từ Google Drive.`,
      });
    } catch (err) {
      setBanner({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Không tìm thấy dự án trên Google Drive.',
      });
    } finally {
      setBusyMsg('');
    }
  };

  const executeRunShoot = async (shoot: ShootScan) => {
    if (!activeProject) return;
    setBusyMsg(`Đang bắt đầu phân loại đợt ${shoot.shoot_name}…`);
    setBanner(null);
    try {
      await api.runShoot(activeProject.id, shoot.shoot_name, shoot.shoot_ref);
      await loadProjectData(activeProject.id, false, false);
      setBanner({
        tone: 'info',
        text: `Đang phân loại đợt "${shoot.shoot_name}". Bạn có thể tiếp tục thao tác khác trong lúc hệ thống chạy.`,
      });
    } catch (err) {
      setBanner({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Không thể bắt đầu phân loại đợt chụp này.',
      });
    } finally {
      setBusyMsg('');
    }
  };

  const handleRunShoot = (shoot: ShootScan) => {
    if (!health?.gemini_configured) {
      setConfirmState({
        title: 'AI phân loại ảnh chưa được bật',
        description: `Hệ thống chưa có mã khóa AI nên sẽ chỉ tạo ảnh xem trước để bạn phân loại thủ công cho đợt "${shoot.shoot_name}". Bạn có muốn tiếp tục không?`,
        confirmLabel: 'Vẫn chạy để phân loại tay',
        tone: 'primary',
        onConfirm: () => executeRunShoot(shoot),
      });
      return;
    }
    void executeRunShoot(shoot);
  };

  const executeRunAllShoots = async () => {
    if (!activeProject) return;
    setBusyMsg(`Đang khởi chạy phân loại các đợt mới của ${activeProject.name}…`);
    setBanner(null);
    try {
      const res = await api.runAllShoots(activeProject.id);
      await loadProjectData(activeProject.id, false, false);
      setBanner({
        tone: 'info',
        text: res.triggered_jobs.length
          ? `Đã bắt đầu phân loại ${res.triggered_jobs.length} đợt chụp mới.`
          : 'Tất cả đợt chụp đều đã được xếp hoặc đang chờ kiểm tra.',
      });
    } catch (err) {
      setBanner({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Không thể bắt đầu phân loại đợt mới.',
      });
    } finally {
      setBusyMsg('');
    }
  };

  const handleRunAllShoots = () => {
    if (!health?.gemini_configured) {
      setConfirmState({
        title: 'AI phân loại ảnh chưa được bật',
        description: `Chưa có mã khóa AI cho hệ thống. Nếu tiếp tục chạy ${newUnqueuedShoots.length} đợt mới (${totalNewImages} ảnh), toàn bộ ảnh sẽ vào mục Kiểm tra để phân loại tay.`,
        confirmLabel: 'Vẫn chạy để phân loại tay',
        tone: 'primary',
        onConfirm: executeRunAllShoots,
      });
      return;
    }
    void executeRunAllShoots();
  };

  const handleRefreshProject = async () => {
    if (!activeProject) return;
    setBusyMsg('Đang cập nhật dữ liệu mới nhất từ Google Drive…');
    setBanner(null);
    try {
      await loadProjectData(activeProject.id, true, false);
      if (activeTab === 'review') await loadReviewItems(activeProject.id);
      if (activeTab === 'ledger') await loadLedgerItems(activeProject.id);
      setBanner({ tone: 'info', text: 'Đã cập nhật dữ liệu mới nhất từ Google Drive.' });
    } finally {
      setBusyMsg('');
    }
  };

  const handleCopyProjectLink = async () => {
    if (!activeProject) return;
    const url = `${window.location.origin}/pillar-sorter/${activeProject.slug}`;
    try {
      await navigator.clipboard.writeText(url);
      setBanner({ tone: 'info', text: `Đã sao chép liên kết dự án ${activeProject.name}.` });
    } catch {
      setBanner({ tone: 'info', text: `Liên kết dự án: ${url}` });
    }
  };

  const confirmCommitJob = (job: PillarJob) => {
    const unreviewedHint =
      job.borderline_count > 0
        ? ` Đợt này vẫn còn ảnh AI chưa chắc chắn. Bạn nên kiểm tra trước để tránh xếp nhầm nhóm.`
        : '';
    setConfirmState({
      title: `Lưu đợt "${job.shoot_name}" vào thư mục Pillar?`,
      description: `Hệ thống sẽ sao chép ${job.total_files} ảnh vào đúng thư mục nhóm Pillar trên Google Drive.${unreviewedHint} Toàn bộ ảnh gốc trong Source luôn được giữ nguyên.`,
      confirmLabel: 'Lưu vào thư mục Pillar',
      tone: 'primary',
      onConfirm: async () => {
        if (!activeProject) return;
        setBusyMsg(`Đang lưu đợt ${job.shoot_name} vào thư mục Pillar trên Drive…`);
        setBanner(null);
        try {
          await api.commitJob(job.id);
          setSelectedItemIds([]);
          await loadProjectData(activeProject.id, true, false);
          if (activeTab === 'review') await loadReviewItems(activeProject.id, { page: 0 });
          if (activeTab === 'ledger') await loadLedgerItems(activeProject.id, { page: 0 });
          setBanner({
            tone: 'info',
            text: `Đã lưu xong đợt "${job.shoot_name}" vào thư mục Pillar trên Google Drive.`,
          });
        } catch (err) {
          setBanner({
            tone: 'error',
            text: err instanceof Error ? err.message : 'Lưu ảnh vào thư mục Pillar thất bại.',
          });
        } finally {
          setBusyMsg('');
        }
      },
    });
  };

  const confirmCommitAllReviews = () => {
    if (!activeProject || reviewJobs.length === 0) return;
    setConfirmState({
      title: `Lưu toàn bộ ${reviewJobs.length} đợt (${pendingReviewTotal} ảnh) vào Drive?`,
      description:
        needsReviewTotal > 0
          ? `Hiện vẫn còn ${needsReviewTotal} ảnh chưa kiểm tra kỹ. Hệ thống sẽ sao chép toàn bộ ${pendingReviewTotal} ảnh theo nhóm Pillar đang chọn vào Google Drive (ảnh gốc được giữ nguyên).`
          : `Hệ thống sẽ sao chép ${pendingReviewTotal} ảnh đã kiểm tra vào đúng thư mục Pillar trên Google Drive (ảnh gốc được giữ nguyên).`,
      confirmLabel: `Lưu ${pendingReviewTotal} ảnh vào Drive`,
      tone: 'primary',
      onConfirm: async () => {
        setBusyMsg(`Đang lưu ${reviewJobs.length} đợt chụp vào thư mục Pillar trên Drive…`);
        setBanner(null);
        try {
          await api.commitAllReviews(activeProject.id);
          setSelectedItemIds([]);
          setReviewPage(0);
          await loadProjectData(activeProject.id, true, false);
          if (activeTab === 'review') await loadReviewItems(activeProject.id, { page: 0 });
          setBanner({
            tone: 'info',
            text: `Đã lưu toàn bộ ${reviewJobs.length} đợt vào thư mục Pillar trên Google Drive.`,
          });
        } catch (err) {
          setBanner({
            tone: 'error',
            text: err instanceof Error ? err.message : 'Không thể lưu toàn bộ đợt vào Drive.',
          });
        } finally {
          setBusyMsg('');
        }
      },
    });
  };

  const confirmDiscardJob = (job: PillarJob) => {
    setConfirmState({
      title: `Xóa bản nháp kiểm tra của đợt "${job.shoot_name}"?`,
      description:
        'Bản nháp phân loại tạm sẽ bị xóa khỏi hàng chờ kiểm tra để bạn chạy lại từ đầu (ví dụ sau khi bật AI Gemini). Ảnh gốc trên Google Drive hoàn toàn không bị ảnh hưởng.',
      confirmLabel: 'Xóa bản nháp',
      tone: 'danger',
      onConfirm: async () => {
        if (!activeProject) return;
        setBusyMsg(`Đang xóa bản nháp đợt ${job.shoot_name}…`);
        try {
          await api.discardJob(job.id);
          setSelectedItemIds([]);
          if (reviewShootFilter === job.shoot_name) setReviewShootFilter('');
          await loadProjectData(activeProject.id, true, false);
          if (activeTab === 'review') await loadReviewItems(activeProject.id, { shoot: '', page: 0 });
          setBanner({ tone: 'info', text: `Đã xóa bản nháp kiểm tra của đợt "${job.shoot_name}".` });
        } catch (err) {
          setBanner({
            tone: 'error',
            text: err instanceof Error ? err.message : 'Không xóa được bản nháp.',
          });
        } finally {
          setBusyMsg('');
        }
      },
    });
  };

  const handleCancelJob = async (jobId: string) => {
    try {
      await api.cancelJob(jobId);
      setBanner({ tone: 'info', text: 'Đã yêu cầu dừng xử lý đợt chụp.' });
    } catch (err) {
      setBanner({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Không thể dừng xử lý đợt chụp này.',
      });
    }
  };

  const handleOverrideItem = useCallback(
    async (item: MediaItem, newPillarKey: string, learnRuleText = '') => {
      if (!activeProject) return;
      if (item.pillar_key === newPillarKey && item.reviewed_by_human && !learnRuleText.trim()) return;
      try {
        const res = await api.overrideItem(item.id, newPillarKey, learnRuleText);
        setReviewItems((prev) => prev.map((x) => (x.id === item.id ? res.item : x)));
        setLedgerItems((prev) => prev.map((x) => (x.id === item.id ? res.item : x)));
        if (learnRuleText.trim()) {
          const rl = await api.listFeedbackRules(activeProject.id);
          setRules(rl.rules);
          setBanner({ tone: 'info', text: 'Đã đổi nhóm Pillar và ghi nhớ quy tắc mới cho AI.' });
        }
        // Update sidebar/tab counters cleanly in background
        void api.listProjects().then((pj) => setProjects(pj.projects));
      } catch (err) {
        setBanner({
          tone: 'error',
          text: err instanceof Error ? err.message : 'Không thể đổi nhóm Pillar cho ảnh này.',
        });
      }
    },
    [api, activeProject],
  );

  const handleBatchOverride = async (newPillarKey: string) => {
    if (!activeProject || selectedItemIds.length === 0) return;
    const count = selectedItemIds.length;
    const pillarName = activeProject.pillars.find((p) => p.key === newPillarKey)?.name || newPillarKey;
    setBusyMsg(`Đang chuyển ${count} ảnh sang nhóm "${pillarName}"…`);
    try {
      const res = await api.batchOverrideItems(selectedItemIds, newPillarKey);
      const updatedMap = new Map(res.items.map((x) => [x.id, x]));
      setReviewItems((prev) => prev.map((x) => updatedMap.get(x.id) || x));
      setSelectedItemIds([]);
      await loadProjectData(activeProject.id, false, false);
      if (reviewMode !== 'all') {
        await loadReviewItems(activeProject.id);
      }
      setBanner({
        tone: 'info',
        text: `Đã chuyển ${res.count} ảnh sang nhóm "${pillarName}".`,
      });
    } catch (err) {
      setBanner({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Không thể đổi nhóm hàng loạt.',
      });
    } finally {
      setBusyMsg('');
    }
  };

  // Multi-select toggle with Shift-click range support
  const toggleSelectItem = (idx: number, itemId: string, shiftKey: boolean) => {
    setSelectedItemIds((prev) => {
      const set = new Set(prev);
      if (shiftKey && lastClickedIdxRef.current !== null) {
        const start = Math.min(lastClickedIdxRef.current, idx);
        const end = Math.max(lastClickedIdxRef.current, idx);
        const shouldSelect = !set.has(itemId);
        for (let i = start; i <= end; i += 1) {
          const idAt = reviewItems[i]?.id;
          if (!idAt) continue;
          if (shouldSelect) set.add(idAt);
          else set.delete(idAt);
        }
      } else if (set.has(itemId)) {
        set.delete(itemId);
      } else {
        set.add(itemId);
      }
      return Array.from(set);
    });
    lastClickedIdxRef.current = idx;
  };

  const openShootInReview = (shootName: string) => {
    setReviewShootFilter(shootName);
    setReviewMode('all');
    setReviewPage(0);
    setSelectedItemIds([]);
    setActiveTab('review');
  };

  const confirmDeleteProject = () => {
    if (!activeProject) return;
    const proj = activeProject;
    setConfirmState({
      title: `Gỡ dự án "${proj.name}" khỏi ứng dụng?`,
      description:
        'Dự án và các quy tắc AI riêng sẽ được gỡ khỏi danh sách theo dõi. Mọi ảnh và thư mục trên Google Drive vẫn được giữ nguyên hoàn toàn.',
      confirmLabel: 'Gỡ dự án',
      tone: 'danger',
      onConfirm: async () => {
        setBusyMsg(`Đang gỡ dự án ${proj.name}…`);
        try {
          await api.deleteProject(proj.id);
          const next = projects.filter((p) => p.id !== proj.id);
          setProjects(next);
          selectProject(next[0] || null);
          setBanner({ tone: 'info', text: `Đã gỡ dự án "${proj.name}" khỏi danh sách.` });
        } catch (err) {
          setBanner({
            tone: 'error',
            text: err instanceof Error ? err.message : 'Không thể gỡ dự án.',
          });
        } finally {
          setBusyMsg('');
        }
      },
    });
  };

  // ==================== Render ====================

  const driveDisplayLabel = driveStatus?.connected
    ? driveStatus.email || 'Đã kết nối Drive'
    : 'Kết nối Drive';

  const currentReviewJobForFilter = reviewShootFilter
    ? reviewJobs.find((j) => j.shoot_name === reviewShootFilter) || null
    : null;

  const reviewTotalPages = Math.max(1, Math.ceil(reviewTotal / REVIEW_PAGE_SIZE));
  const ledgerTotalPages = Math.max(1, Math.ceil(ledgerTotal / LEDGER_PAGE_SIZE));

  return (
    <div className="pillar-shell">
      <header className="pillar-topbar">
        <div className="pillar-topbar__left">
          <a className="pillar-back-link" href="/" aria-label="Quay về Trang chủ Hang Đôi Apps">
            <ArrowLeft size={16} />
            <span>Trang chủ</span>
          </a>
          <span className="pillar-topbar__sep" aria-hidden="true" />
          <div className="pillar-brand">
            <span className="pillar-brand__mark" aria-hidden="true">
              <FolderKanban size={16} />
            </span>
            <span className="pillar-brand__name">Pillar Studio</span>
          </div>
        </div>

        {!booting && !pinLocked && health?.ok ? (
          <div className="pillar-topbar__right">
            {!health.gemini_configured ? (
              <button
                type="button"
                className="topbar-ai-warn"
                onClick={() => setShowSystemModal(true)}
                aria-label="AI phân loại chưa bật — bấm để kích hoạt"
              >
                <AlertTriangle size={14} aria-hidden="true" />
                <span>AI chưa bật</span>
              </button>
            ) : null}

            <button
              type="button"
              className="topbar-drive-pill"
              onClick={() => setShowDriveModal(true)}
              aria-label={driveStatus?.connected ? `Tài khoản Google Drive: ${driveStatus.email}` : 'Kết nối tài khoản Google Drive'}
              title={driveStatus?.connected ? `Google Drive: ${driveStatus.email}` : 'Kết nối tài khoản Google Drive'}
            >
              <span className={`topbar-dot ${driveStatus?.connected ? 'is-live' : ''}`} aria-hidden="true" />
              <span className="topbar-drive-pill__label">{driveDisplayLabel}</span>
              <span className="topbar-drive-pill__short" aria-hidden="true">Drive</span>
            </button>

            <button
              type="button"
              className="btn-outline btn-sm topbar-sys-btn"
              onClick={() => setShowSystemModal(true)}
              aria-label="Cài đặt AI và Hệ thống"
            >
              <Settings2 size={15} aria-hidden="true" />
              <span>Hệ thống</span>
            </button>
          </div>
        ) : null}
      </header>

      {busyMsg ? (
        <div className="pillar-busy-bar" role="status" aria-live="polite">
          <Loader2 size={15} className="spin" aria-hidden="true" />
          <span>{busyMsg}</span>
        </div>
      ) : null}

      {booting ? (
        <main className="pillar-center-card" aria-live="polite">
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <Loader2 size={22} className="spin" aria-hidden="true" />
            <div>
              <h1 style={{ marginBottom: 4 }}>Đang kết nối dữ liệu studio…</h1>
              <p>Vui lòng chờ trong giây lát.</p>
            </div>
          </div>
        </main>
      ) : !health?.ok ? (
        <main className="pillar-center-card">
          <h1>Tạm thời không kết nối được hệ thống</h1>
          <p>
            Vui lòng kiểm tra kết nối mạng và thử lại. Nếu tình trạng này vẫn tiếp diễn, hãy báo bộ phận kỹ thuật
            của Hang Đôi Studio.
          </p>
          {offlineError ? (
            <p className="pillar-field__hint" style={{ marginTop: 10 }}>
              Chi tiết: {offlineError}
            </p>
          ) : null}
          <div style={{ display: 'flex', gap: 10, marginTop: 20, flexWrap: 'wrap' }}>
            <button type="button" className="btn-primary" onClick={() => void loadCore()}>
              <RefreshCw size={15} /> Thử lại
            </button>
            <button type="button" className="btn-outline" onClick={() => setShowSystemModal(true)}>
              <Settings2 size={15} /> Cài đặt máy chủ
            </button>
          </div>
        </main>
      ) : pinLocked ? (
        <main className="pillar-center-card">
          <h1>Nhập mật mã nội bộ để tiếp tục</h1>
          <p>
            Dùng mật mã chung của Hang Đôi Studio. Nếu chưa có hoặc quên mật mã, vui lòng hỏi Producer hoặc quản lý.
          </p>
          <form onSubmit={handleUnlockPin} style={{ marginTop: 18 }}>
            <div className="pillar-field">
              <label htmlFor="pin-unlock">Mật mã nội bộ</label>
              <input
                id="pin-unlock"
                type="password"
                autoComplete="current-password"
                autoFocus
                placeholder="Nhập mật mã studio…"
                value={pinInput}
                onChange={(e) => setPinInput(e.target.value)}
              />
            </div>
            {pinError ? (
              <div className="notice-banner notice-banner--error" style={{ marginTop: 12 }} role="alert">
                <span>{pinError}</span>
              </div>
            ) : null}
            <div style={{ display: 'flex', gap: 10, marginTop: 18 }}>
              <button type="submit" className="btn-primary">
                <Lock size={15} /> Tiếp tục
              </button>
            </div>
          </form>
        </main>
      ) : (
        <div className="pillar-layout">
          {/* Sidebar */}
          <aside className="pillar-sidebar" aria-label="Danh sách dự án">
            <div className="pillar-sidebar__head">
              <h2>Dự án</h2>
              <span className="pillar-sidebar__count">{projects.length}</span>
            </div>

            <div className="pillar-sidebar__actions">
              <button
                type="button"
                className="btn-soft"
                onClick={() => setShowAddProject(true)}
                disabled={!!busyMsg}
              >
                <Plus size={15} /> Thêm dự án
              </button>
              <button
                type="button"
                className="btn-outline"
                onClick={() => void handleDiscover()}
                disabled={!!busyMsg}
              >
                <RefreshCw size={14} /> Tìm trên Drive
              </button>
            </div>

            {projects.length === 0 ? (
              <div className="pillar-empty" style={{ padding: '24px 10px' }}>
                <strong>Chưa có dự án nào</strong>
                <p>Bấm “Thêm dự án” để chọn thư mục từ Google Drive, hoặc “Tìm trên Drive” để tự động nhận diện.</p>
              </div>
            ) : (
              <div className="project-list">
                {projects.map((p) => {
                  const selected = p.id === selectedId;
                  const pending = p.stats?.pending_review || 0;
                  const totalSaved = getDisplayTotal(p);
                  return (
                    <button
                      type="button"
                      key={p.id}
                      className={`project-item ${selected ? 'is-selected' : ''}`}
                      onClick={() => selectProject(p)}
                      aria-current={selected ? 'page' : undefined}
                    >
                      <div className="project-item__top">
                        <span className="project-item__name">{p.name}</span>
                        {pending > 0 ? (
                          <span className="pillar-badge pillar-badge--amber">{pending} cần kiểm tra</span>
                        ) : (
                          <span className="pillar-badge pillar-badge--slate">{p.pillars.length} nhóm</span>
                        )}
                      </div>
                      <div className="project-item__meta">
                        <span>{totalSaved.toLocaleString('vi-VN')} ảnh</span>
                        {(p.video_stats?.total_indexed ?? 0) > 0 ? (
                          <span>{p.video_stats!.total_indexed.toLocaleString('vi-VN')} clip</span>
                        ) : null}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </aside>

          {/* Main Workspace */}
          <main className="pillar-main">
            {banner ? (
              <div
                className={`notice-banner notice-banner--${banner.tone}`}
                role={banner.tone === 'error' ? 'alert' : 'status'}
              >
                <span>{banner.text}</span>
                <button
                  type="button"
                  className="notice-banner__close"
                  onClick={() => setBanner(null)}
                  aria-label="Đóng thông báo"
                >
                  Đóng
                </button>
              </div>
            ) : null}

            {!health.gemini_configured ? (
              <div className="notice-banner notice-banner--warn" role="status">
                <div className="notice-banner__body">
                  <AlertTriangle size={18} aria-hidden="true" style={{ flexShrink: 0 }} />
                  <span>
                    <strong>AI phân loại ảnh đang tắt</strong> — hệ thống đã tạm dừng tự động chạy nền. Hãy gắn mã khóa
                    Gemini AI để tự động phân loại ảnh chính xác.
                  </span>
                </div>
                <div className="notice-banner__actions">
                  <button
                    type="button"
                    className="btn-outline btn-sm"
                    onClick={() => setShowSystemModal(true)}
                  >
                    <Sparkles size={14} /> Kích hoạt AI ngay
                  </button>
                </div>
              </div>
            ) : null}

            {!activeProject ? (
              <section className="pillar-card pillar-empty">
                <FolderKanban size={30} />
                <strong>Chọn một dự án ở cột bên trái để bắt đầu</strong>
                <p>Mỗi dự án có bộ nhóm Pillar và quy tắc phân loại AI riêng, giữ nguyên toàn bộ ảnh gốc trên Drive.</p>
                <div style={{ marginTop: 8 }}>
                  <button type="button" className="btn-primary" onClick={() => setShowAddProject(true)}>
                    <Plus size={15} /> Thêm dự án từ Google Drive
                  </button>
                </div>
              </section>
            ) : (
              <>
                {/* Project Header + Media Switcher (Ảnh | Video) */}
                <section className="project-header">
                  <div className="project-header__top">
                    <div className="project-header__title-wrap">
                      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                        <h1 className="project-header__title">{activeProject.name}</h1>
                        <div className="media-mode-switch" role="group" aria-label="Chọn loại tài nguyên Ảnh hoặc Video">
                          <button
                            type="button"
                            className={`media-mode-btn ${mediaMode === 'photo' ? 'is-active' : ''}`}
                            aria-pressed={mediaMode === 'photo'}
                            onClick={() => setMediaMode('photo')}
                          >
                            <ImageIcon size={14} aria-hidden="true" />
                            <span>Ảnh</span>
                          </button>
                          <button
                            type="button"
                            className={`media-mode-btn ${mediaMode === 'video' ? 'is-active' : ''}`}
                            aria-pressed={mediaMode === 'video'}
                            onClick={() => setMediaMode('video')}
                          >
                            <Film size={14} aria-hidden="true" />
                            <span>Video</span>
                            {(activeProject.video_stats?.total_indexed ?? 0) > 0 ? (
                              <span className="media-mode-count">{activeProject.video_stats!.total_indexed}</span>
                            ) : null}
                          </button>
                        </div>
                      </div>
                      <div className="project-header__meta">
                        <span>
                          {mediaMode === 'video'
                            ? 'Kho video nguồn trong Source · Giữ nguyên 4K gốc trên Drive'
                            : `Thư mục đích: ${activeProject.pillar_root_rel}`}
                        </span>
                        {activeProject.pillar_link && mediaMode === 'photo' ? (
                          <a
                            className="project-header__link"
                            href={activeProject.pillar_link}
                            target="_blank"
                            rel="noreferrer"
                          >
                            Mở trên Drive <ExternalLink size={13} />
                          </a>
                        ) : activeProject.source_link && mediaMode === 'video' ? (
                          <a
                            className="project-header__link"
                            href={activeProject.source_link}
                            target="_blank"
                            rel="noreferrer"
                          >
                            Mở Source trên Drive <ExternalLink size={13} />
                          </a>
                        ) : null}
                        <button
                          type="button"
                          className="btn-icon"
                          onClick={() => void handleCopyProjectLink()}
                          title="Sao chép liên kết dự án"
                          aria-label="Sao chép liên kết dự án"
                        >
                          <Copy size={14} />
                        </button>
                      </div>
                    </div>

                    {mediaMode === 'photo' ? (
                      <div className="project-header__actions">
                        {pendingReviewTotal > 0 && activeTab !== 'review' ? (
                          <>
                            <button
                              type="button"
                              className="btn-primary"
                              onClick={() => setActiveTab('review')}
                            >
                              <Layers size={15} /> Kiểm tra ảnh ({pendingReviewTotal})
                            </button>
                            {totalNewImages > 0 ? (
                              <button
                                type="button"
                                className="btn-outline"
                                onClick={handleRunAllShoots}
                                disabled={!!busyMsg || hasActiveJob}
                              >
                                <Play size={14} /> Phân loại đợt mới ({totalNewImages})
                              </button>
                            ) : null}
                          </>
                        ) : totalNewImages > 0 ? (
                          <button
                            type="button"
                            className="btn-primary"
                            onClick={handleRunAllShoots}
                            disabled={!!busyMsg || hasActiveJob}
                          >
                            <Play size={15} /> Phân loại đợt mới ({totalNewImages} ảnh)
                          </button>
                        ) : null}

                        <button
                          type="button"
                          className="btn-outline"
                          onClick={() => void handleRefreshProject()}
                          disabled={!!busyMsg}
                        >
                          <RefreshCw size={15} /> Cập nhật
                        </button>
                      </div>
                    ) : null}
                  </div>

                  {mediaMode === 'photo' ? (
                    <div className="pillar-metrics">
                      {activeProject.pillars.map((pl) => (
                        <div className="pillar-metric" key={pl.key}>
                          <span className="pillar-metric__label" title={pl.name}>
                            <span
                              className="pillar-metric__dot"
                              style={{ background: pl.color || '#1d4ed8' }}
                              aria-hidden="true"
                            />
                            {pl.name}
                          </span>
                          <span className="pillar-metric__value">
                            {getDisplayByPillar(activeProject, pl.key).toLocaleString('vi-VN')} ảnh
                          </span>
                        </div>
                      ))}
                      <button
                        type="button"
                        className={`pillar-metric ${pendingReviewTotal > 0 ? 'pillar-metric--review' : ''}`}
                        onClick={() => setActiveTab('review')}
                      >
                        <span className="pillar-metric__label">Chờ kiểm tra trước khi lưu</span>
                        <span className="pillar-metric__value">
                          {pendingReviewTotal.toLocaleString('vi-VN')} ảnh
                        </span>
                      </button>
                    </div>
                  ) : null}
                </section>

                {mediaMode === 'video' ? (
                  <PillarVideoWorkspace
                    project={activeProject}
                    api={api}
                    health={health}
                    busyMsg={busyMsg}
                    onSetBusy={setBusyMsg}
                    onBanner={setBanner}
                    onRequestConfirm={setConfirmState}
                    onProjectsRefresh={async () => {
                      const pj = await api.listProjects();
                      setProjects(pj.projects);
                    }}
                    onRulesChanged={async () => {
                      const rl = await api.listFeedbackRules(activeProject.id);
                      setRules(rl.rules);
                    }}
                    onOpenSettings={() => {
                      setMediaMode('photo');
                      setActiveTab('settings');
                    }}
                  />
                ) : (
                  <>

                {/* Active Processing Job Progress */}
                {activeJobs.map((job) => {
                  const hasTotal = job.total_files > 0;
                  const pct = hasTotal ? Math.min(100, Math.round((job.done_files / job.total_files) * 100)) : 0;
                  return (
                    <section className="job-banner" key={job.id} aria-live="polite">
                      <div className="job-banner__top">
                        <div className="job-banner__title">
                          <Loader2 size={16} className="spin" aria-hidden="true" />
                          <span>
                            Đợt {job.shoot_name} — {jobStatusLabel(job.status)}
                          </span>
                          {hasTotal ? (
                            <span className="pillar-badge pillar-badge--blue">
                              {job.done_files}/{job.total_files} ({pct}%)
                            </span>
                          ) : null}
                        </div>
                        <button
                          type="button"
                          className="btn-outline btn-sm"
                          onClick={() => void handleCancelJob(job.id)}
                        >
                          <Square size={13} /> Dừng xử lý
                        </button>
                      </div>
                      <div className="job-banner__stage">{job.stage_message}</div>
                      <div className="job-progress" role="progressbar" aria-valuenow={hasTotal ? pct : undefined} aria-valuemin={0} aria-valuemax={100}>
                        <div
                          className={`job-progress__bar ${hasTotal ? '' : 'is-indeterminate'}`}
                          style={hasTotal ? { width: `${pct}%` } : undefined}
                        />
                      </div>
                    </section>
                  );
                })}

                {/* Single Collapsed Review Summary Bar (replaces 20 stacked banners!) */}
                {reviewJobs.length > 0 && activeTab !== 'review' ? (
                  <section className="review-summary-bar" aria-live="polite">
                    <div className="review-summary-bar__text">
                      <strong>
                        Có {reviewJobs.length} đợt chụp ({pendingReviewTotal.toLocaleString('vi-VN')} ảnh) đang chờ kiểm tra
                      </strong>
                      <span>
                        Kiểm tra nhanh nhóm Pillar rồi bấm lưu — toàn bộ ảnh gốc trong Source luôn được giữ nguyên.
                      </span>
                    </div>
                    <div className="review-summary-bar__actions">
                      <button
                        type="button"
                        className="btn-outline btn-sm"
                        onClick={() => setActiveTab('review')}
                      >
                        Kiểm tra ngay
                      </button>
                      <button
                        type="button"
                        className="btn-soft btn-sm"
                        onClick={confirmCommitAllReviews}
                        disabled={!!busyMsg}
                      >
                        <CheckCircle2 size={14} /> Lưu tất cả vào Drive
                      </button>
                    </div>
                  </section>
                ) : null}

                {/* Accessible Tabs */}
                <div className="pillar-tabs" role="tablist" aria-label="Khu vực làm việc của dự án">
                  <button
                    type="button"
                    role="tab"
                    id="tab-shoots"
                    aria-selected={activeTab === 'shoots'}
                    aria-controls="panel-shoots"
                    className="pillar-tab"
                    onClick={() => setActiveTab('shoots')}
                  >
                    Đợt chụp
                    <span className="pillar-tab__count">{shoots.length}</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    id="tab-review"
                    aria-selected={activeTab === 'review'}
                    aria-controls="panel-review"
                    className="pillar-tab"
                    onClick={() => setActiveTab('review')}
                  >
                    Kiểm tra ảnh
                    <span className={`pillar-tab__count ${pendingReviewTotal > 0 ? 'pillar-tab__count--warn' : ''}`}>
                      {pendingReviewTotal}
                    </span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    id="tab-ledger"
                    aria-selected={activeTab === 'ledger'}
                    aria-controls="panel-ledger"
                    className="pillar-tab"
                    onClick={() => setActiveTab('ledger')}
                  >
                    Đã lưu
                    <span className="pillar-tab__count">{committedTotal}</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    id="tab-settings"
                    aria-selected={activeTab === 'settings'}
                    aria-controls="panel-settings"
                    className="pillar-tab"
                    onClick={() => setActiveTab('settings')}
                  >
                    Thiết lập dự án
                  </button>
                </div>

                {/* ==================== TAB 1: ĐỢT CHỤP ==================== */}
                {activeTab === 'shoots' ? (
                  <section
                    id="panel-shoots"
                    role="tabpanel"
                    aria-labelledby="tab-shoots"
                    className="pillar-card"
                  >
                    <div className="pillar-card__head">
                      <div>
                        <h2>Các đợt chụp trong thư mục Source</h2>
                        <p className="pillar-card__sub">
                          Sắp xếp theo ngày chụp mới nhất trước. Ưu tiên dùng ảnh JPG có sẵn; tự xuất từ file RAW nếu chưa có bản JPG.
                        </p>
                      </div>
                    </div>

                    {loadingProject ? (
                      <div className="ps-skeleton-list" aria-label="Đang tải danh sách đợt chụp">
                        <div className="ps-skeleton-row" />
                        <div className="ps-skeleton-row" />
                        <div className="ps-skeleton-row" />
                      </div>
                    ) : shoots.length === 0 ? (
                      <div className="pillar-empty">
                        <FolderOpen size={28} />
                        <strong>Chưa có đợt chụp nào trong thư mục Source</strong>
                        <p>Khi tải thư mục ngày chụp mới (JPG hoặc RAW) lên Google Drive, bấm “Cập nhật” để hệ thống nhận diện.</p>
                      </div>
                    ) : (
                      <div className="shoot-list">
                        {shoots.map((sh) => {
                          const lj = sh.latest_job;
                          const running = isJobActive(lj?.status);
                          const inReview = lj?.status === 'review';
                          return (
                            <article className="shoot-row" key={sh.shoot_ref}>
                              <div className="shoot-row__info">
                                <div className="shoot-row__title">
                                  <span>{sh.shoot_name}</span>
                                  {running ? (
                                    <span className="pillar-badge pillar-badge--blue">
                                      <Loader2 size={12} className="spin" /> {jobStatusLabel(lj!.status)}
                                    </span>
                                  ) : inReview ? (
                                    <span className="pillar-badge pillar-badge--amber">
                                      Cần kiểm tra ({lj!.total_files} ảnh)
                                    </span>
                                  ) : sh.new_total > 0 ? (
                                    <span className="pillar-badge pillar-badge--blue">
                                      {sh.new_total} ảnh mới
                                    </span>
                                  ) : (
                                    <span className="pillar-badge pillar-badge--green">Đã xếp xong</span>
                                  )}
                                </div>
                                <div className="shoot-row__meta">
                                  {sh.new_total > 0 ? (
                                    <>
                                      Chưa xếp: {sh.new_jpg_count} JPG sẵn
                                      {sh.new_raw_only_count > 0 ? ` · ${sh.new_raw_only_count} ảnh RAW chưa có JPG` : ''}
                                      {sh.already_processed > 0 ? ` · Đã có trên Drive: ${sh.already_processed}` : ''}
                                    </>
                                  ) : (
                                    <>{sh.already_processed} ảnh đã xếp vào thư mục Pillar trên Drive</>
                                  )}
                                </div>
                              </div>

                              <div className="shoot-row__actions">
                                {inReview && lj ? (
                                  <>
                                    <button
                                      type="button"
                                      className="btn-soft btn-sm"
                                      onClick={() => openShootInReview(sh.shoot_name)}
                                    >
                                      Kiểm tra ảnh
                                    </button>
                                    <button
                                      type="button"
                                      className="btn-outline btn-sm"
                                      onClick={() => confirmCommitJob(lj)}
                                      disabled={!!busyMsg}
                                    >
                                      <CheckCircle2 size={14} /> Lưu vào Drive
                                    </button>
                                    <button
                                      type="button"
                                      className="btn-icon"
                                      onClick={() => confirmDiscardJob(lj)}
                                      title="Xóa bản nháp kiểm tra để chạy lại"
                                      aria-label={`Xóa bản nháp đợt ${sh.shoot_name}`}
                                      disabled={!!busyMsg}
                                    >
                                      <Trash2 size={14} />
                                    </button>
                                  </>
                                ) : sh.new_total > 0 ? (
                                  <button
                                    type="button"
                                    className="btn-soft btn-sm"
                                    onClick={() => handleRunShoot(sh)}
                                    disabled={running || !!busyMsg}
                                  >
                                    <Play size={14} /> Phân loại đợt này
                                  </button>
                                ) : (
                                  <span className="pillar-badge pillar-badge--slate">Đã xong</span>
                                )}
                              </div>
                            </article>
                          );
                        })}
                      </div>
                    )}
                  </section>
                ) : null}

                {/* ==================== TAB 2: DARKROOM KIỂM TRA ẢNH ==================== */}
                {activeTab === 'review' ? (
                  <section
                    id="panel-review"
                    role="tabpanel"
                    aria-labelledby="tab-review"
                    className="darkroom-panel"
                  >
                    <div className="darkroom-toolbar">
                      <div className="darkroom-filters" role="group" aria-label="Bộ lọc ảnh kiểm tra">
                        <button
                          type="button"
                          className={`dr-pill ${reviewMode === 'needs_review' ? 'is-active' : ''}`}
                          onClick={() => {
                            setReviewMode('needs_review');
                            setReviewPage(0);
                            setSelectedItemIds([]);
                          }}
                        >
                          Cần kiểm tra ({needsReviewTotal})
                        </button>
                        <button
                          type="button"
                          className={`dr-pill ${reviewMode === 'all' ? 'is-active' : ''}`}
                          onClick={() => {
                            setReviewMode('all');
                            setReviewPage(0);
                            setSelectedItemIds([]);
                          }}
                        >
                          Tất cả chờ lưu ({pendingReviewTotal})
                        </button>
                        {activeProject.pillars.map((pl) => (
                          <button
                            type="button"
                            key={pl.key}
                            className={`dr-pill ${reviewMode === pl.key ? 'is-active' : ''}`}
                            onClick={() => {
                              setReviewMode(pl.key);
                              setReviewPage(0);
                              setSelectedItemIds([]);
                            }}
                          >
                            {pl.name}
                          </button>
                        ))}
                      </div>

                      <div className="darkroom-controls">
                        <label className="sr-only" htmlFor="review-shoot-select">
                          Lọc theo đợt chụp
                        </label>
                        <select
                          id="review-shoot-select"
                          className="dr-select"
                          value={reviewShootFilter}
                          onChange={(e) => {
                            setReviewShootFilter(e.target.value);
                            setReviewPage(0);
                            setSelectedItemIds([]);
                          }}
                        >
                          <option value="">Tất cả đợt chụp ({reviewShootNames.length})</option>
                          {reviewShootNames.map((name) => (
                            <option key={name} value={name}>
                              Đợt {name}
                            </option>
                          ))}
                        </select>

                        {visibleSheets.length > 0 ? (
                          <select
                            className="dr-select"
                            aria-label="Xem bảng ảnh tổng quan"
                            value=""
                            onChange={(e) => {
                              const idx = Number(e.target.value);
                              const chosen = visibleSheets[idx];
                              if (chosen) {
                                setLightboxSheet({
                                  title: `Bảng ảnh tổng quan — ${chosen.label}`,
                                  subtitle: `Đợt ${chosen.shootName}`,
                                  url: api.sheetUrl(chosen.jobId, chosen.name),
                                });
                              }
                            }}
                          >
                            <option value="">Xem bảng ảnh ({visibleSheets.length} tờ)…</option>
                            {visibleSheets.map((sh, i) => (
                              <option key={`${sh.jobId}-${sh.name}`} value={i}>
                                {sh.label}
                              </option>
                            ))}
                          </select>
                        ) : null}

                        {currentReviewJobForFilter ? (
                          <button
                            type="button"
                            className="dr-btn dr-btn--primary"
                            onClick={() => confirmCommitJob(currentReviewJobForFilter)}
                            disabled={!!busyMsg}
                          >
                            <CheckCircle2 size={14} /> Lưu đợt này vào Drive
                          </button>
                        ) : reviewJobs.length > 0 ? (
                          <button
                            type="button"
                            className="dr-btn dr-btn--primary"
                            onClick={confirmCommitAllReviews}
                            disabled={!!busyMsg}
                          >
                            <CheckCircle2 size={14} /> Lưu tất cả vào Drive
                          </button>
                        ) : null}
                      </div>
                    </div>

                    {/* Batch Selection Bar */}
                    {selectedItemIds.length > 0 ? (
                      <div className="darkroom-batch-bar" role="region" aria-label="Thao tác hàng loạt">
                        <div className="darkroom-batch-bar__left">
                          <span>Đã chọn {selectedItemIds.length} ảnh</span>
                          <button
                            type="button"
                            className="dr-btn"
                            onClick={() => setSelectedItemIds([])}
                          >
                            Bỏ chọn
                          </button>
                        </div>
                        <div className="darkroom-batch-bar__right">
                          <span style={{ fontSize: '0.8rem', color: '#cbd5e1' }}>Đổi hàng loạt sang:</span>
                          {activeProject.pillars.map((pl) => (
                            <button
                              type="button"
                              key={pl.key}
                              className="dr-btn dr-btn--primary"
                              onClick={() => void handleBatchOverride(pl.key)}
                              disabled={!!busyMsg}
                            >
                              {pl.name}
                            </button>
                          ))}
                        </div>
                      </div>
                    ) : null}

                    {/* Subbar: Range info + Select all on page + Keyboard hint */}
                    <div className="darkroom-subbar">
                      <div className="darkroom-subbar__left">
                        {reviewItems.length > 0 ? (
                          <>
                            <button
                              type="button"
                              className="dr-btn"
                              onClick={() => {
                                const pageIds = reviewItems.map((x) => x.id);
                                const allSelected = pageIds.every((id) => selectedItemIds.includes(id));
                                setSelectedItemIds(allSelected ? [] : pageIds);
                              }}
                            >
                              {reviewItems.every((x) => selectedItemIds.includes(x.id))
                                ? 'Bỏ chọn trang này'
                                : `Chọn cả ${reviewItems.length} ảnh trang này`}
                            </button>
                            <span>
                              Hiển thị {reviewPage * REVIEW_PAGE_SIZE + 1}–
                              {Math.min((reviewPage + 1) * REVIEW_PAGE_SIZE, reviewTotal)} trên tổng{' '}
                              {reviewTotal.toLocaleString('vi-VN')} ảnh
                            </span>
                          </>
                        ) : (
                          <span>Không có ảnh nào khớp bộ lọc hiện tại</span>
                        )}
                      </div>
                      <span>Mẹo: giữ Shift để chọn nhiều ảnh · bấm ảnh để mở soi lớn & dùng phím ← →, 1/2/3</span>
                    </div>

                    {reviewLoading ? (
                      <div className="pillar-empty">
                        <Loader2 size={26} className="spin" />
                        <strong>Đang tải ảnh kiểm tra…</strong>
                      </div>
                    ) : reviewItems.length === 0 ? (
                      <div className="pillar-empty">
                        <CheckCircle2 size={30} />
                        {reviewMode === 'needs_review' && pendingReviewTotal > 0 ? (
                          <>
                            <strong>Tuyệt vời — đã kiểm tra hết ảnh AI chưa chắc chắn!</strong>
                            <p>Bạn có thể xem toàn bộ ảnh chờ lưu hoặc bấm “Lưu tất cả vào Drive”.</p>
                            <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                              <button
                                type="button"
                                className="dr-btn"
                                onClick={() => {
                                  setReviewMode('all');
                                  setReviewPage(0);
                                }}
                              >
                                Xem toàn bộ {pendingReviewTotal} ảnh chờ lưu
                              </button>
                              {reviewJobs.length > 0 ? (
                                <button
                                  type="button"
                                  className="dr-btn dr-btn--primary"
                                  onClick={confirmCommitAllReviews}
                                >
                                  Lưu tất cả vào Drive
                                </button>
                              ) : null}
                            </div>
                          </>
                        ) : (
                          <>
                            <strong>Chưa có ảnh nào đang chờ kiểm tra</strong>
                            <p>Hãy chuyển sang mục “Đợt chụp” để chạy phân loại cho một đợt ảnh mới.</p>
                            <button
                              type="button"
                              className="dr-btn"
                              style={{ marginTop: 8 }}
                              onClick={() => setActiveTab('shoots')}
                            >
                              Về mục Đợt chụp
                            </button>
                          </>
                        )}
                      </div>
                    ) : (
                      <>
                        <div className="review-grid">
                          {reviewItems.map((it, idx) => {
                            const confPct = Math.round(it.confidence * 100);
                            const isLow = it.needs_review && !it.reviewed_by_human;
                            const isSelected = selectedItemIds.includes(it.id);
                            return (
                              <article
                                className={`review-card ${isSelected ? 'is-selected' : ''}`}
                                key={it.id}
                              >
                                <div className="review-card__thumb-wrap">
                                  <label
                                    className="review-card__check"
                                    onClick={(e: ReactMouseEvent<HTMLLabelElement>) => {
                                      e.stopPropagation();
                                    }}
                                  >
                                    <input
                                      type="checkbox"
                                      checked={isSelected}
                                      aria-label={`Chọn ảnh ${it.filename}`}
                                      onChange={() => {}}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        toggleSelectItem(idx, it.id, e.shiftKey);
                                      }}
                                    />
                                  </label>

                                  <PhotoThumb
                                    src={api.thumbUrl(it.job_id, it.id)}
                                    alt={`${it.filename} — Đợt ${it.shoot_name}`}
                                    onClick={() => setLightboxItemIndex(idx)}
                                  />

                                  <span
                                    className={`review-card__conf ${
                                      it.reviewed_by_human ? 'is-human' : isLow ? 'is-low' : ''
                                    }`}
                                  >
                                    {it.reviewed_by_human ? 'Đã chọn tay' : `${confPct}%`}
                                  </span>
                                </div>

                                <div className="review-card__body">
                                  <div className="review-card__name" title={it.filename}>
                                    {it.filename}
                                  </div>
                                  <div className="review-card__reason">
                                    Đợt {it.shoot_name} · {it.reason || 'Chờ xác nhận nhóm'}
                                  </div>
                                  <div className="pillar-switch-row" role="group" aria-label={`Chọn nhóm cho ${it.filename}`}>
                                    {activeProject.pillars.map((pl) => (
                                      <button
                                        type="button"
                                        key={pl.key}
                                        className={`pillar-switch-btn ${it.pillar_key === pl.key ? 'is-active' : ''}`}
                                        title={pl.name}
                                        onClick={() => void handleOverrideItem(it, pl.key)}
                                      >
                                        {pl.name}
                                      </button>
                                    ))}
                                  </div>
                                </div>
                              </article>
                            );
                          })}
                        </div>

                        {reviewTotalPages > 1 ? (
                          <div className="darkroom-pagination">
                            <span>
                              Trang {reviewPage + 1} / {reviewTotalPages} ({reviewTotal.toLocaleString('vi-VN')} ảnh)
                            </span>
                            <div className="darkroom-pagination__btns">
                              <button
                                type="button"
                                className="dr-btn"
                                disabled={reviewPage === 0}
                                onClick={() => {
                                  setReviewPage((p) => Math.max(0, p - 1));
                                  setSelectedItemIds([]);
                                  window.scrollTo({ top: 0, behavior: 'smooth' });
                                }}
                              >
                                <ChevronLeft size={15} /> Trang trước
                              </button>
                              <button
                                type="button"
                                className="dr-btn"
                                disabled={reviewPage + 1 >= reviewTotalPages}
                                onClick={() => {
                                  setReviewPage((p) => Math.min(reviewTotalPages - 1, p + 1));
                                  setSelectedItemIds([]);
                                  window.scrollTo({ top: 0, behavior: 'smooth' });
                                }}
                              >
                                Trang sau <ChevronRight size={15} />
                              </button>
                            </div>
                          </div>
                        ) : null}
                      </>
                    )}
                  </section>
                ) : null}

                {/* ==================== TAB 3: ĐÃ LƯU (LEDGER) ==================== */}
                {activeTab === 'ledger' ? (
                  <section
                    id="panel-ledger"
                    role="tabpanel"
                    aria-labelledby="tab-ledger"
                    className="pillar-card"
                  >
                    <div className="pillar-card__head">
                      <div>
                        <h2>Ảnh đã lưu vào thư mục Pillar</h2>
                        <p className="pillar-card__sub">
                          Đổi nhóm Pillar ở bảng dưới sẽ tự động di chuyển file ảnh sang đúng thư mục trên Google Drive.
                        </p>
                      </div>
                      <a
                        className="btn-outline btn-sm"
                        href={api.csvDownloadUrl(activeProject.id)}
                        download
                      >
                        <Download size={14} /> Tải file CSV
                      </a>
                    </div>

                    <div className="ledger-toolbar">
                      <div className="ledger-toolbar__filters">
                        <label htmlFor="ledger-search" className="sr-only">
                          Tìm kiếm ảnh đã lưu
                        </label>
                        <input
                          id="ledger-search"
                          type="search"
                          className="ps-input ps-input--sm"
                          style={{ maxWidth: 280 }}
                          placeholder="Tìm tên ảnh, đợt chụp hoặc lý do…"
                          value={ledgerQuery}
                          onChange={(e) => {
                            setLedgerQuery(e.target.value);
                            setLedgerPage(0);
                          }}
                        />
                        <label htmlFor="ledger-pillar-filter" className="sr-only">
                          Lọc theo nhóm Pillar
                        </label>
                        <select
                          id="ledger-pillar-filter"
                          className="ps-select ps-select--sm"
                          style={{ maxWidth: 210 }}
                          value={ledgerPillarFilter}
                          onChange={(e) => {
                            setLedgerPillarFilter(e.target.value);
                            setLedgerPage(0);
                          }}
                        >
                          <option value="">Tất cả nhóm Pillar</option>
                          {activeProject.pillars.map((pl) => (
                            <option key={pl.key} value={pl.key}>
                              {pl.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    {ledgerLoading ? (
                      <div className="pillar-empty">
                        <Loader2 size={24} className="spin" />
                        <strong>Đang tải danh sách ảnh đã lưu…</strong>
                      </div>
                    ) : ledgerItems.length === 0 ? (
                      <div className="pillar-empty">
                        <strong>Chưa có ảnh nào được lưu qua ứng dụng này</strong>
                        <p>
                          {pendingReviewTotal > 0
                            ? `Hiện có ${pendingReviewTotal.toLocaleString('vi-VN')} ảnh đang chờ kiểm tra trước khi lưu vào Drive.`
                            : 'Khi bạn hoàn tất kiểm tra và bấm lưu vào thư mục Pillar, lịch sử chi tiết sẽ hiển thị tại đây.'}
                        </p>
                        {pendingReviewTotal > 0 ? (
                          <button
                            type="button"
                            className="btn-primary btn-sm"
                            style={{ marginTop: 8 }}
                            onClick={() => setActiveTab('review')}
                          >
                            Sang mục Kiểm tra ảnh
                          </button>
                        ) : null}
                      </div>
                    ) : (
                      <>
                        <div className="ledger-table-wrap">
                          <table className="ledger-table">
                            <thead>
                              <tr>
                                <th>Tên ảnh</th>
                                <th>Đợt chụp</th>
                                <th>Định dạng</th>
                                <th>Nhóm Pillar</th>
                                <th>Mức chắc chắn</th>
                                <th>Lý do AI xếp</th>
                              </tr>
                            </thead>
                            <tbody>
                              {ledgerItems.map((it) => (
                                <tr key={it.id}>
                                  <td>
                                    <strong>{it.dest_name || it.filename}</strong>
                                  </td>
                                  <td>{it.shoot_name}</td>
                                  <td>
                                    <span className="pillar-badge pillar-badge--slate">
                                      {it.source_type === 'raw' ? 'Xuất từ RAW' : 'JPG sẵn'}
                                    </span>
                                  </td>
                                  <td>
                                    <select
                                      className="ledger-select"
                                      aria-label={`Đổi nhóm Pillar cho ${it.dest_name || it.filename}`}
                                      value={it.pillar_key}
                                      onChange={(e) => void handleOverrideItem(it, e.target.value)}
                                    >
                                      {activeProject.pillars.map((pl) => (
                                        <option key={pl.key} value={pl.key}>
                                          {pl.name}
                                        </option>
                                      ))}
                                    </select>
                                  </td>
                                  <td>{Math.round(it.confidence * 100)}%</td>
                                  <td>
                                    {it.reason}
                                    {it.reviewed_by_human ? ' (đã chỉnh tay)' : ''}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>

                        {ledgerTotalPages > 1 ? (
                          <div className="light-pagination">
                            <span>
                              Hiển thị {ledgerPage * LEDGER_PAGE_SIZE + 1}–
                              {Math.min((ledgerPage + 1) * LEDGER_PAGE_SIZE, ledgerTotal)} trên tổng{' '}
                              {ledgerTotal.toLocaleString('vi-VN')} ảnh
                            </span>
                            <div style={{ display: 'flex', gap: 8 }}>
                              <button
                                type="button"
                                className="btn-outline btn-sm"
                                disabled={ledgerPage === 0}
                                onClick={() => setLedgerPage((p) => Math.max(0, p - 1))}
                              >
                                <ChevronLeft size={14} /> Trang trước
                              </button>
                              <button
                                type="button"
                                className="btn-outline btn-sm"
                                disabled={ledgerPage + 1 >= ledgerTotalPages}
                                onClick={() => setLedgerPage((p) => Math.min(ledgerTotalPages - 1, p + 1))}
                              >
                                Trang sau <ChevronRight size={14} />
                              </button>
                            </div>
                          </div>
                        ) : null}
                      </>
                    )}
                  </section>
                ) : null}

                {/* ==================== TAB 4: THIẾT LẬP DỰ ÁN ==================== */}
                {activeTab === 'settings' ? (
                  <ProjectSettingsPanel
                    key={activeProject.id}
                    project={activeProject}
                    presets={presets}
                    rules={rules}
                    api={api}
                    onSaved={(updated) => {
                      setProjects((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
                      syncUrlToProject(updated);
                      setBanner({ tone: 'info', text: `Đã lưu thiết lập cho dự án "${updated.name}".` });
                    }}
                    onError={(msg) => setBanner({ tone: 'error', text: msg })}
                    onRequestConfirm={setConfirmState}
                    onRequestDelete={confirmDeleteProject}
                    onRulesChanged={setRules}
                  />
                ) : null}
                  </>
                )}
              </>
            )}
          </main>
        </div>
      )}

      {/* ==================== DIALOGS ==================== */}

      <AddProjectDialog
        open={showAddProject}
        onClose={() => setShowAddProject(false)}
        presets={presets}
        api={api}
        onCreated={(proj) => {
          setProjects((prev) => [...prev.filter((x) => x.id !== proj.id), proj]);
          selectProject(proj);
          setShowAddProject(false);
          setBanner({ tone: 'info', text: `Đã thêm dự án "${proj.name}" vào danh sách.` });
        }}
      />

      <DriveConnectDialog
        open={showDriveModal}
        onClose={() => setShowDriveModal(false)}
        api={api}
        driveStatus={driveStatus}
        hasBrowserToken={!!browserDriveToken}
        onConnectedToken={(tok) => setBrowserDriveToken(tok)}
        onStatusUpdated={(st) => setDriveStatus(st)}
      />

      <SystemSettingsDialog
        open={showSystemModal}
        onClose={() => setShowSystemModal(false)}
        api={api}
        apiBase={apiBase}
        health={health}
        onSavedApiBase={(url) => {
          saveApiBase(url);
          setApiBase(url);
          setShowSystemModal(false);
        }}
        onGeminiSaved={async () => {
          await loadCore();
          setShowSystemModal(false);
          setBanner({ tone: 'info', text: 'Đã kích hoạt AI phân loại ảnh (Gemini) thành công.' });
        }}
        onLockPin={handleLockPin}
      />

      <ConfirmDialog
        state={confirmState}
        onClose={() => setConfirmState(null)}
      />

      <DarkroomLightboxDialog
        open={lightboxItemIndex !== null || lightboxSheet !== null}
        items={reviewItems}
        itemIndex={lightboxItemIndex}
        sheet={lightboxSheet}
        pillars={activeProject?.pillars || []}
        api={api}
        onChangeIndex={(next) => setLightboxItemIndex(next)}
        onOverride={handleOverrideItem}
        onClose={() => {
          setLightboxItemIndex(null);
          setLightboxSheet(null);
        }}
      />
    </div>
  );
}

/* ==================== Project Settings Panel ==================== */

function ProjectSettingsPanel({
  project,
  presets,
  rules,
  api,
  onSaved,
  onError,
  onRequestConfirm,
  onRequestDelete,
  onRulesChanged,
}: {
  project: PillarProject;
  presets: PillarPreset[];
  rules: FeedbackRule[];
  api: PillarApiClient;
  onSaved: (p: PillarProject) => void;
  onError: (msg: string) => void;
  onRequestConfirm: (state: ConfirmState) => void;
  onRequestDelete: () => void;
  onRulesChanged: (r: FeedbackRule[]) => void;
}) {
  const [slug, setSlug] = useState(project.slug);
  const [presetId, setPresetId] = useState(project.preset_id);
  const [pillars, setPillars] = useState<PillarDef[]>(project.pillars);
  const [pillarRootRef, setPillarRootRef] = useState(project.pillar_root_ref);
  const [autoCommit, setAutoCommit] = useState(project.auto_commit);
  const [alsoAnhGoc, setAlsoAnhGoc] = useState(project.also_save_anh_goc);
  const [watchEnabled, setWatchEnabled] = useState(project.watch_enabled);
  const [thresholdPct, setThresholdPct] = useState(String(Math.round(project.confidence_threshold * 100)));
  const [saving, setSaving] = useState(false);

  const [newRule, setNewRule] = useState('');
  const [addingRule, setAddingRule] = useState(false);

  const applyPreset = (id: string) => {
    const found = presets.find((p) => p.id === id);
    if (!found || id === presetId) return;
    onRequestConfirm({
      title: `Đổi sang mẫu "${found.label}"?`,
      description:
        'Các tên nhóm Pillar và hướng dẫn nhận diện AI bạn đang chỉnh sửa trong dự án này sẽ được thay bằng mẫu mới. Nhớ bấm "Lưu thay đổi" để áp dụng.',
      confirmLabel: 'Áp dụng mẫu mới',
      tone: 'primary',
      onConfirm: () => {
        setPresetId(id);
        setPillars(found.pillars.map((x) => ({ ...x })));
      },
    });
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const pctNum = Number(thresholdPct);
      const clampedPct = Number.isFinite(pctNum) ? Math.min(99, Math.max(50, Math.round(pctNum))) : 85;
      setThresholdPct(String(clampedPct));
      const res = await api.updateProject(project.id, {
        slug: slugifyProjectName(slug || project.name),
        preset_id: presetId,
        pillars,
        pillar_root_ref: pillarRootRef.trim(),
        auto_commit: autoCommit,
        also_save_anh_goc: alsoAnhGoc,
        watch_enabled: watchEnabled,
        confidence_threshold: clampedPct / 100,
      });
      onSaved(res.project);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Không lưu được thiết lập dự án.');
    } finally {
      setSaving(false);
    }
  };

  const handleAddRule = async (e: FormEvent) => {
    e.preventDefault();
    if (!newRule.trim()) return;
    setAddingRule(true);
    try {
      const res = await api.addFeedbackRule(project.id, newRule.trim());
      onRulesChanged([res.rule, ...rules]);
      setNewRule('');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Không thêm được quy tắc hướng dẫn AI.');
    } finally {
      setAddingRule(false);
    }
  };

  const handleDeleteRule = async (ruleId: number) => {
    try {
      await api.deleteFeedbackRule(ruleId);
      onRulesChanged(rules.filter((x) => x.id !== ruleId));
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Không xóa được quy tắc này.');
    }
  };

  return (
    <div id="panel-settings" role="tabpanel" aria-labelledby="tab-settings" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <form className="pillar-card pillar-form-section" onSubmit={handleSave}>
        <div className="pillar-card__head" style={{ marginBottom: 0 }}>
          <div>
            <h2>Thiết lập phân loại cho {project.name}</h2>
            <p className="pillar-card__sub">Điều chỉnh nhóm Pillar, hướng dẫn nhận diện cho AI và cách tự động hóa.</p>
          </div>
        </div>

        {/* Section 1: Preset */}
        <div className="pillar-fieldset">
          <h3 className="pillar-fieldset__title">Mẫu chia Pillar</h3>
          <div className="preset-cards">
            {presets.map((pr) => (
              <label className={`preset-card ${presetId === pr.id ? 'is-selected' : ''}`} key={pr.id}>
                <span className="preset-card__top">
                  <input
                    type="radio"
                    name="proj-preset"
                    checked={presetId === pr.id}
                    onChange={() => applyPreset(pr.id)}
                  />
                  <strong>{pr.label}</strong>
                </span>
                <p>{pr.description}</p>
              </label>
            ))}
          </div>
        </div>

        {/* Section 2: Pillar details */}
        <div className="pillar-fieldset">
          <h3 className="pillar-fieldset__title">Chi tiết từng nhóm Pillar</h3>
          {pillars.map((pl, idx) => (
            <div className="pillar-def-editor" key={pl.key}>
              <div className="pillar-grid-2">
                <div className="pillar-field">
                  <label htmlFor={`pl-name-${pl.key}`}>Tên hiển thị</label>
                  <input
                    id={`pl-name-${pl.key}`}
                    type="text"
                    value={pl.name}
                    onChange={(e) => {
                      const next = [...pillars];
                      next[idx] = { ...pl, name: e.target.value };
                      setPillars(next);
                    }}
                  />
                </div>
                <div className="pillar-field">
                  <label htmlFor={`pl-folder-${pl.key}`}>Tên thư mục trên Google Drive</label>
                  <input
                    id={`pl-folder-${pl.key}`}
                    type="text"
                    value={pl.folder_name}
                    onChange={(e) => {
                      const next = [...pillars];
                      next[idx] = { ...pl, folder_name: e.target.value };
                      setPillars(next);
                    }}
                  />
                </div>
              </div>
              <div className="pillar-field">
                <label htmlFor={`pl-rules-${pl.key}`}>Hướng dẫn nhận diện cho AI</label>
                <textarea
                  id={`pl-rules-${pl.key}`}
                  value={pl.rules}
                  onChange={(e) => {
                    const next = [...pillars];
                    next[idx] = { ...pl, rules: e.target.value };
                    setPillars(next);
                  }}
                />
              </div>
            </div>
          ))}
        </div>

        {/* Section 3: Automation */}
        <div className="pillar-fieldset">
          <h3 className="pillar-fieldset__title">Tự động hóa</h3>

          <div className="pillar-field" style={{ maxWidth: 320 }}>
            <label htmlFor="set-thresh">Mức chắc chắn tối thiểu để AI tự xếp (%)</label>
            <input
              id="set-thresh"
              type="number"
              min={50}
              max={99}
              step={1}
              value={thresholdPct}
              onChange={(e) => setThresholdPct(e.target.value)}
            />
            <span className="pillar-field__hint">
              Ảnh có mức chắc chắn dưới {thresholdPct || 85}% sẽ được giữ lại ở mục “Kiểm tra ảnh” để bạn xem lại.
            </span>
          </div>

          <label className="pillar-checkbox-row">
            <input type="checkbox" checked={autoCommit} onChange={(e) => setAutoCommit(e.target.checked)} />
            <span>Tự động lưu thẳng vào thư mục Pillar khi AI chắc chắn (bỏ qua bước kiểm tra)</span>
          </label>
          <label className="pillar-checkbox-row">
            <input type="checkbox" checked={alsoAnhGoc} onChange={(e) => setAlsoAnhGoc(e.target.checked)} />
            <span>Khi xuất ảnh từ file RAW chưa có JPG, lưu thêm 1 bản song song vào thư mục “Ảnh gốc” của đợt chụp</span>
          </label>
          <label className="pillar-checkbox-row">
            <input type="checkbox" checked={watchEnabled} onChange={(e) => setWatchEnabled(e.target.checked)} />
            <span>Tự động phân loại khi có đợt chụp mới trên Google Drive (chỉ chạy khi đã bật AI)</span>
          </label>
        </div>

        {/* Section 4: Collapsible Technical Details */}
        <details className="tech-disclosure">
          <summary>
            <span>Cài đặt kỹ thuật (dành cho quản trị)</span>
            <ChevronDown size={16} aria-hidden="true" />
          </summary>
          <div className="tech-disclosure__body">
            <div className="pillar-grid-2">
              <div className="pillar-field">
                <label htmlFor="set-slug">Đường dẫn ngắn của dự án (Slug)</label>
                <input
                  id="set-slug"
                  type="text"
                  value={slug}
                  onChange={(e) => setSlug(e.target.value)}
                  placeholder="ten-du-an"
                />
                <span className="pillar-field__hint">
                  Địa chỉ truy cập: /pillar-sorter/{slugifyProjectName(slug || project.name)}
                </span>
              </div>
              <div className="pillar-field">
                <label htmlFor="set-pillar-root">Mã thư mục Pillar trên Google Drive</label>
                <input
                  id="set-pillar-root"
                  type="text"
                  value={pillarRootRef}
                  onChange={(e) => setPillarRootRef(e.target.value)}
                />
              </div>
            </div>
          </div>
        </details>

        <div className="form-footer-bar">
          <button type="button" className="btn-danger-outline" onClick={onRequestDelete}>
            <Trash2 size={15} /> Gỡ dự án khỏi danh sách
          </button>
          <button type="submit" className="btn-primary" disabled={saving}>
            {saving ? <Loader2 size={15} className="spin" /> : <Check size={15} />}
            <span>Lưu thay đổi</span>
          </button>
        </div>
      </form>

      {/* Section 5: Learned Feedback Rules */}
      <section className="pillar-card">
        <div className="pillar-card__head">
          <div>
            <h2>Ghi chú hướng dẫn thêm cho AI ({rules.length})</h2>
            <p className="pillar-card__sub">
              Những lưu ý thẩm mỹ riêng của {project.name} — AI sẽ tự áp dụng cho các đợt chụp về sau.
            </p>
          </div>
        </div>

        <form onSubmit={handleAddRule} style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <label htmlFor="new-fb-rule" className="sr-only">
            Thêm quy tắc hướng dẫn AI
          </label>
          <input
            id="new-fb-rule"
            type="text"
            className="ps-input"
            style={{ flex: 1, minWidth: 240 }}
            placeholder="VD: Ảnh đầu bếp thấy mặt đứng quầy luôn xếp vào Không gian…"
            value={newRule}
            onChange={(e) => setNewRule(e.target.value)}
          />
          <button type="submit" className="btn-outline" disabled={addingRule || !newRule.trim()}>
            <Plus size={15} /> Thêm hướng dẫn
          </button>
        </form>

        {rules.length > 0 ? (
          <div className="rule-list">
            {rules.map((r) => (
              <div className="rule-item" key={r.id}>
                <span>{r.rule_text}</span>
                <button
                  type="button"
                  className="btn-icon"
                  onClick={() => void handleDeleteRule(r.id)}
                  aria-label="Xóa hướng dẫn này"
                  title="Xóa hướng dẫn"
                >
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
          </div>
        ) : null}
      </section>
    </div>
  );
}

/* ==================== Add Project Dialog (Google Drive Picker) ==================== */

function AddProjectDialog({
  open,
  onClose,
  presets,
  api,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  presets: PillarPreset[];
  api: PillarApiClient;
  onCreated: (proj: PillarProject) => void;
}) {
  const [step, setStep] = useState<'browse' | 'confirm'>('browse');
  const [browseData, setBrowseData] = useState<DriveBrowseResult | null>(null);
  const [loadingBrowse, setLoadingBrowse] = useState(false);
  const [inspectingId, setInspectingId] = useState('');
  const [searchText, setSearchText] = useState('');

  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [rootRef, setRootRef] = useState('');
  const [sourceRef, setSourceRef] = useState('');
  const [sourceName, setSourceName] = useState('');
  const [pillarRootRef, setPillarRootRef] = useState('');
  const [pillarRootRel, setPillarRootRel] = useState('Source/Ảnh Pillar');
  const [presetId, setPresetId] = useState('fnb_2_pillar');
  const [autoCommit, setAutoCommit] = useState(false);
  const [alsoAnhGoc, setAlsoAnhGoc] = useState(false);
  const [err, setErr] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const loadFolder = useCallback(
    async (folderId = '') => {
      setLoadingBrowse(true);
      setErr('');
      try {
        const res = await api.browseDrive(folderId);
        setBrowseData(res);
      } catch (ex) {
        setErr(ex instanceof Error ? ex.message : 'Không đọc được danh sách thư mục trên Google Drive.');
      } finally {
        setLoadingBrowse(false);
      }
    },
    [api],
  );

  useEffect(() => {
    if (open) {
      setStep('browse');
      setSearchText('');
      setErr('');
      void loadFolder('');
    }
  }, [open, loadFolder]);

  const handlePickProjectFolder = async (folderId: string) => {
    setInspectingId(folderId);
    setErr('');
    try {
      const info: DriveProjectInspect = await api.inspectDriveProject(folderId);
      setName(info.name);
      setSlug(info.suggested_slug || slugifyProjectName(info.name));
      setRootRef(info.root_ref);
      setSourceRef(info.source_ref);
      setSourceName(info.source_name || 'Source');
      setPillarRootRef(info.pillar_root_ref);
      setPillarRootRel(info.pillar_root_rel || 'Source/Ảnh Pillar');
      setPresetId(info.suggested_preset || 'fnb_2_pillar');
      setStep('confirm');
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : 'Không đọc được cấu trúc thư mục dự án này.');
    } finally {
      setInspectingId('');
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !sourceRef.trim()) {
      setErr('Vui lòng nhập tên dự án và chọn thư mục chứa ảnh gốc.');
      return;
    }
    setSubmitting(true);
    setErr('');
    try {
      const chosen = presets.find((p) => p.id === presetId) || presets[0];
      const res = await api.createProject({
        name: name.trim(),
        slug: slugifyProjectName(slug || name),
        root_ref: rootRef.trim(),
        source_ref: sourceRef.trim(),
        pillar_root_ref: pillarRootRef.trim(),
        pillar_root_rel: pillarRootRel.trim() || 'Source/Ảnh Pillar',
        preset_id: chosen?.id || presetId,
        pillars: chosen?.pillars,
        default_pillar_key: chosen?.default_pillar_key || 'space',
        auto_commit: autoCommit,
        also_save_anh_goc: alsoAnhGoc,
        watch_enabled: true,
        confidence_threshold: 0.85,
      });
      onCreated(res.project);
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : 'Không thể thêm dự án.');
    } finally {
      setSubmitting(false);
    }
  };

  const filteredFolders = useMemo(() => {
    const folders = browseData?.folders || [];
    const q = searchText.trim().toLowerCase();
    return q ? folders.filter((f) => f.name.toLowerCase().includes(q)) : folders;
  }, [browseData, searchText]);

  return (
    <ModalDialog open={open} onClose={onClose} className="pillar-dialog" labelledBy="add-proj-title">
      <div className="pillar-dialog__head">
        <h2 id="add-proj-title">
          {step === 'browse' ? 'Thêm dự án từ Google Drive' : 'Xác nhận thông tin dự án'}
        </h2>
        <button type="button" className="pillar-dialog__close" onClick={onClose} aria-label="Đóng">
          <X size={18} />
        </button>
      </div>

      {err ? (
        <div className="notice-banner notice-banner--error" style={{ marginBottom: 14 }} role="alert">
          <span>{err}</span>
        </div>
      ) : null}

      {step === 'browse' ? (
        <div>
          <div className="drive-picker-bar">
            {browseData?.parent_ref ? (
              <button
                type="button"
                className="btn-outline btn-sm"
                onClick={() => void loadFolder(browseData.parent_ref)}
                disabled={loadingBrowse}
              >
                <ArrowLeft size={14} /> Quay lại thư mục trước
              </button>
            ) : null}
            <span className="pillar-badge pillar-badge--slate">
              <Folder size={13} /> {browseData?.folder_name || 'Projects'}
            </span>
            <label htmlFor="drive-folder-search" className="sr-only">
              Tìm tên thư mục dự án trên Google Drive
            </label>
            <input
              id="drive-folder-search"
              type="search"
              className="ps-input ps-input--sm"
              style={{ flex: 1, minWidth: 160 }}
              placeholder="Tìm tên dự án…"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
            />
            <button
              type="button"
              className="btn-outline btn-sm"
              onClick={() => setStep('confirm')}
            >
              Nhập thủ công
            </button>
          </div>

          <div className="drive-folder-list">
            {loadingBrowse ? (
              <div className="pillar-empty" style={{ padding: 28 }}>
                <Loader2 size={22} className="spin" />
                <span>Đang tải thư mục từ Google Drive…</span>
              </div>
            ) : filteredFolders.length === 0 ? (
              <div className="pillar-empty" style={{ padding: 28 }}>
                <Search size={22} />
                <span>Không tìm thấy thư mục nào khớp từ khóa.</span>
              </div>
            ) : (
              filteredFolders.map((f) => (
                <div className="drive-folder-row" key={f.id}>
                  <button
                    type="button"
                    className="drive-folder-row__name"
                    onClick={() => void loadFolder(f.id)}
                    title={`Mở thư mục ${f.name}`}
                  >
                    <Folder size={16} style={{ flexShrink: 0, color: '#57534e' }} />
                    <span>{f.name}</span>
                  </button>
                  <div className="drive-folder-row__actions">
                    <button
                      type="button"
                      className="btn-soft btn-sm"
                      disabled={inspectingId === f.id}
                      onClick={() => void handlePickProjectFolder(f.id)}
                    >
                      {inspectingId === f.id ? (
                        <>
                          <Loader2 size={13} className="spin" /> Đang kiểm tra…
                        </>
                      ) : (
                        'Chọn thư mục này'
                      )}
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="pillar-form-section">
          <div className="pillar-field">
            <label htmlFor="add-name">Tên dự án</label>
            <input
              id="add-name"
              type="text"
              placeholder="VD: Mabel Wine Bar"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (!slug || slug === slugifyProjectName(name)) {
                  setSlug(slugifyProjectName(e.target.value));
                }
              }}
            />
          </div>

          {sourceName ? (
            <div className="notice-banner notice-banner--info">
              <span>
                Thư mục nguồn: <strong>{sourceName}</strong> · Thư mục đích: <strong>{pillarRootRel}</strong>
              </span>
            </div>
          ) : null}

          <div className="pillar-field">
            <label htmlFor="add-preset">Mẫu chia Pillar</label>
            <select id="add-preset" value={presetId} onChange={(e) => setPresetId(e.target.value)}>
              {presets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label} — {p.description}
                </option>
              ))}
            </select>
          </div>

          <label className="pillar-checkbox-row">
            <input type="checkbox" checked={autoCommit} onChange={(e) => setAutoCommit(e.target.checked)} />
            <span>Tự động lưu vào thư mục Pillar khi AI chắc chắn (bỏ qua bước kiểm tra)</span>
          </label>

          <label className="pillar-checkbox-row">
            <input type="checkbox" checked={alsoAnhGoc} onChange={(e) => setAlsoAnhGoc(e.target.checked)} />
            <span>Lưu thêm 1 bản vào thư mục “Ảnh gốc” khi xuất ảnh từ file RAW</span>
          </label>

          <details className="tech-disclosure" open={!sourceRef}>
            <summary>
              <span>Thông tin kỹ thuật (đường dẫn ngắn & mã thư mục Drive)</span>
              <ChevronDown size={16} aria-hidden="true" />
            </summary>
            <div className="tech-disclosure__body">
              <div className="pillar-field">
                <label htmlFor="add-slug">Đường dẫn ngắn (Slug)</label>
                <input
                  id="add-slug"
                  type="text"
                  value={slug}
                  onChange={(e) => setSlug(e.target.value)}
                  placeholder="ten-du-an"
                />
              </div>
              <div className="pillar-field">
                <label htmlFor="add-src">Mã thư mục Source trên Google Drive</label>
                <input
                  id="add-src"
                  type="text"
                  placeholder="Dán mã thư mục Source trên Google Drive…"
                  value={sourceRef}
                  onChange={(e) => setSourceRef(e.target.value)}
                />
              </div>
            </div>
          </details>

          <div className="pillar-dialog__footer">
            <button type="button" className="btn-outline" onClick={() => setStep('browse')}>
              <ArrowLeft size={14} /> Chọn lại thư mục
            </button>
            <button type="submit" className="btn-primary" disabled={submitting}>
              {submitting ? <Loader2 size={15} className="spin" /> : <Plus size={15} />}
              <span>Thêm dự án</span>
            </button>
          </div>
        </form>
      )}
    </ModalDialog>
  );
}

/* ==================== Google Drive Account Dialog ==================== */

function DriveConnectDialog({
  open,
  onClose,
  api,
  driveStatus,
  hasBrowserToken,
  onConnectedToken,
  onStatusUpdated,
}: {
  open: boolean;
  onClose: () => void;
  api: PillarApiClient;
  driveStatus: DriveStatus | null;
  hasBrowserToken: boolean;
  onConnectedToken: (token: string) => void;
  onStatusUpdated: (st: DriveStatus) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'info' | 'error'; text: string } | null>(null);

  const handleBrowserOAuth = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const tok = await requestAccessToken(WRITE_SCOPE, undefined, 'interactive');
      onConnectedToken(tok);
      setMsg({ tone: 'info', text: 'Đã chuyển sang tài khoản Google Drive cá nhân của bạn.' });
    } catch (err) {
      setMsg({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Không thể đăng nhập tài khoản Google Drive.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleReconnect = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const st = await api.reconnectDrive();
      onStatusUpdated(st);
      setMsg({ tone: 'info', text: `Kết nối ổn định với tài khoản ${st.email}.` });
    } catch (err) {
      setMsg({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Không kiểm tra được kết nối Google Drive.',
      });
    } finally {
      setBusy(false);
    }
  };

  const usedText = driveStatus?.storage_used_bytes ? formatBytes(driveStatus.storage_used_bytes) : '—';
  const limitText = driveStatus?.storage_limit_bytes ? formatBytes(driveStatus.storage_limit_bytes) : '—';

  return (
    <ModalDialog open={open} onClose={onClose} className="pillar-dialog pillar-dialog--narrow" labelledBy="drive-title">
      <div className="pillar-dialog__head">
        <h2 id="drive-title">Tài khoản Google Drive</h2>
        <button type="button" className="pillar-dialog__close" onClick={onClose} aria-label="Đóng">
          <X size={18} />
        </button>
      </div>

      {msg ? (
        <div className={`notice-banner notice-banner--${msg.tone}`} style={{ marginBottom: 14 }} role="status">
          <span>{msg.text}</span>
        </div>
      ) : null}

      <div className="drive-status-card">
        <div className="drive-status-card__top">
          <strong>{driveStatus?.email || 'Chưa kết nối tài khoản'}</strong>
          <span className={`pillar-badge ${driveStatus?.connected ? 'pillar-badge--green' : 'pillar-badge--amber'}`}>
            {hasBrowserToken ? 'Tài khoản cá nhân' : 'Drive chung của Studio'}
          </span>
        </div>
        <div className="pillar-field__hint">
          Thư mục dự án gốc: <strong>{driveStatus?.root_folder_name || 'Projects'}</strong>
          <br />
          Dung lượng đã dùng: <strong>{usedText}</strong> / {limitText}
        </div>
        <div className="pillar-field__hint">
          Mọi tác vụ xuất ảnh RAW và lưu vào thư mục Pillar đều chạy trực tiếp trên Google Drive, không tốn dung lượng
          ổ cứng máy tính của bạn.
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 16 }}>
        <button type="button" className="btn-primary" disabled={busy} onClick={() => void handleBrowserOAuth()}>
          <Cloud size={15} /> Dùng tài khoản Google Drive khác
        </button>

        {hasBrowserToken ? (
          <button
            type="button"
            className="btn-outline"
            disabled={busy}
            onClick={() => {
              onConnectedToken('');
              setMsg({ tone: 'info', text: 'Đã quay về Drive chung của Studio.' });
            }}
          >
            Quay lại Drive chung của Studio
          </button>
        ) : null}

        <button type="button" className="btn-outline" disabled={busy} onClick={() => void handleReconnect()}>
          {busy ? <Loader2 size={15} className="spin" /> : <RefreshCw size={15} />}
          <span>Kiểm tra lại kết nối</span>
        </button>
      </div>
    </ModalDialog>
  );
}

/* ==================== System & AI Settings Dialog ==================== */

function SystemSettingsDialog({
  open,
  onClose,
  api,
  apiBase,
  health,
  onSavedApiBase,
  onGeminiSaved,
  onLockPin,
}: {
  open: boolean;
  onClose: () => void;
  api: PillarApiClient;
  apiBase: string;
  health: ServiceHealth | null;
  onSavedApiBase: (url: string) => void;
  onGeminiSaved: () => Promise<void>;
  onLockPin: () => void;
}) {
  const [urlVal, setUrlVal] = useState(apiBase);
  const [gemKey, setGemKey] = useState('');
  const [gemModel, setGemModel] = useState(health?.gemini_model || 'gemini-2.5-flash');
  const [savingGem, setSavingGem] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'info' | 'error'; text: string } | null>(null);

  useEffect(() => {
    setUrlVal(apiBase);
    if (health?.gemini_model) setGemModel(health.gemini_model);
    if (open) setMsg(null);
  }, [apiBase, health?.gemini_model, open]);

  const handleSaveGemini = async (e: FormEvent) => {
    e.preventDefault();
    if (gemKey.trim().length < 10) {
      setMsg({ tone: 'error', text: 'Vui lòng dán đầy đủ mã khóa Gemini API.' });
      return;
    }
    setSavingGem(true);
    setMsg(null);
    try {
      await api.setGeminiKey(gemKey.trim(), gemModel.trim() || undefined);
      setGemKey('');
      await onGeminiSaved();
    } catch (err) {
      setMsg({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Không lưu được mã khóa AI.',
      });
    } finally {
      setSavingGem(false);
    }
  };

  return (
    <ModalDialog open={open} onClose={onClose} className="pillar-dialog pillar-dialog--narrow" labelledBy="sys-title">
      <div className="pillar-dialog__head">
        <h2 id="sys-title">Cài đặt AI & Hệ thống</h2>
        <button type="button" className="pillar-dialog__close" onClick={onClose} aria-label="Đóng">
          <X size={18} />
        </button>
      </div>

      {msg ? (
        <div className={`notice-banner notice-banner--${msg.tone}`} style={{ marginBottom: 14 }} role="alert">
          <span>{msg.text}</span>
        </div>
      ) : null}

      <div className="pillar-form-section">
        {/* Primary: AI Activation */}
        {health?.ok ? (
          <form onSubmit={handleSaveGemini} className="pillar-fieldset">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <h3 className="pillar-fieldset__title">AI phân loại ảnh (Gemini)</h3>
              <span
                className={`pillar-badge ${
                  health.gemini_configured ? 'pillar-badge--green' : 'pillar-badge--amber'
                }`}
              >
                {health.gemini_configured ? 'Đang hoạt động' : 'Đang tắt'}
              </span>
            </div>
            <p className="pillar-fieldset__hint">
              {health.gemini_configured
                ? 'AI đang hoạt động và tự phân loại ảnh theo quy tắc từng dự án.'
                : 'Chưa có mã khóa AI. Gắn mã khóa Gemini để tự động phân loại ảnh thay vì xếp tay.'}
            </p>
            <div className="pillar-field">
              <label htmlFor="srv-gem-key">Mã khóa Gemini API</label>
              <input
                id="srv-gem-key"
                type="password"
                autoComplete="off"
                placeholder={health.gemini_configured ? 'Đã lưu — dán mã mới nếu muốn thay đổi' : 'Dán mã khóa AIza...'}
                value={gemKey}
                onChange={(e) => setGemKey(e.target.value)}
              />
            </div>
            <div>
              <button type="submit" className="btn-primary" disabled={savingGem || !gemKey.trim()}>
                {savingGem ? <Loader2 size={15} className="spin" /> : <Sparkles size={15} />}
                <span>Lưu mã khóa AI</span>
              </button>
            </div>
          </form>
        ) : null}

        {/* Session Lock */}
        {health?.pin_required ? (
          <div className="pillar-fieldset">
            <h3 className="pillar-fieldset__title">Phiên đăng nhập studio</h3>
            <p className="pillar-fieldset__hint">
              Khóa ứng dụng khi dùng trên máy tính chung của studio để người khác không chỉnh nhầm dự án.
            </p>
            <div>
              <button type="button" className="btn-outline btn-sm" onClick={onLockPin}>
                <LogOut size={14} /> Khóa màn hình ngay
              </button>
            </div>
          </div>
        ) : null}

        {/* Advanced Technical Settings (Collapsed by default) */}
        <details className="tech-disclosure" open={!health?.ok}>
          <summary>
            <span>Cài đặt nâng cao (dành cho kỹ thuật)</span>
            <ChevronDown size={16} aria-hidden="true" />
          </summary>
          <div className="tech-disclosure__body">
            <div className="pillar-field">
              <label htmlFor="srv-gem-model">Phiên bản mô hình AI</label>
              <input
                id="srv-gem-model"
                type="text"
                value={gemModel}
                onChange={(e) => setGemModel(e.target.value)}
              />
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                onSavedApiBase(urlVal);
              }}
              style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
            >
              <div className="pillar-field">
                <label htmlFor="srv-url">Địa chỉ máy chủ API</label>
                <input
                  id="srv-url"
                  type="url"
                  value={urlVal}
                  onChange={(e) => setUrlVal(e.target.value)}
                />
                <span className="pillar-field__hint">
                  Mặc định sử dụng máy chủ trực tuyến của Hang Đôi Studio. Chỉ đổi khi bộ phận kỹ thuật yêu cầu.
                </span>
              </div>
              <div>
                <button type="submit" className="btn-outline btn-sm">
                  Lưu địa chỉ máy chủ
                </button>
              </div>
            </form>
          </div>
        </details>
      </div>
    </ModalDialog>
  );
}

/* ==================== Confirm Dialog ==================== */

function ConfirmDialog({
  state,
  onClose,
}: {
  state: ConfirmState | null;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);

  const handleConfirm = async () => {
    if (!state) return;
    setBusy(true);
    try {
      await state.onConfirm();
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalDialog
      open={!!state}
      onClose={() => {
        if (!busy) onClose();
      }}
      className="pillar-dialog pillar-dialog--narrow"
      labelledBy="confirm-title"
    >
      {state ? (
        <>
          <div className="pillar-dialog__head">
            <h2 id="confirm-title">{state.title}</h2>
            <button
              type="button"
              className="pillar-dialog__close"
              onClick={onClose}
              disabled={busy}
              aria-label="Đóng"
            >
              <X size={18} />
            </button>
          </div>
          <p style={{ margin: 0, fontSize: '0.88rem', lineHeight: 1.55, color: 'var(--ps-muted)' }}>
            {state.description}
          </p>
          <div className="pillar-dialog__footer">
            <button type="button" className="btn-outline" onClick={onClose} disabled={busy}>
              Quay lại
            </button>
            <button
              type="button"
              className={state.tone === 'danger' ? 'btn-danger-solid' : 'btn-primary'}
              onClick={() => void handleConfirm()}
              disabled={busy}
            >
              {busy ? <Loader2 size={15} className="spin" /> : null}
              <span>{state.confirmLabel}</span>
            </button>
          </div>
        </>
      ) : null}
    </ModalDialog>
  );
}

/* ==================== Darkroom Lightbox (With Keyboard Shortcuts & Teach AI) ==================== */

function DarkroomLightboxDialog({
  open,
  items,
  itemIndex,
  sheet,
  pillars,
  api,
  onChangeIndex,
  onOverride,
  onClose,
}: {
  open: boolean;
  items: MediaItem[];
  itemIndex: number | null;
  sheet: { title: string; subtitle: string; url: string } | null;
  pillars: PillarDef[];
  api: PillarApiClient;
  onChangeIndex: (next: number) => void;
  onOverride: (item: MediaItem, newPillarKey: string, learnRuleText?: string) => Promise<void>;
  onClose: () => void;
}) {
  const [ruleNote, setRuleNote] = useState('');
  const [imgFailed, setImgFailed] = useState(false);

  const item = itemIndex !== null ? items[itemIndex] || null : null;
  const imgUrl = sheet ? sheet.url : item ? api.thumbUrl(item.job_id, item.id) : '';
  const hasPrev = itemIndex !== null && itemIndex > 0;
  const hasNext = itemIndex !== null && itemIndex < items.length - 1;

  useEffect(() => {
    setImgFailed(false);
    setRuleNote('');
  }, [imgUrl]);

  // Keyboard navigation & instant 1/2/3 Pillar shortcuts inside Lightbox
  useEffect(() => {
    if (!open || !item || itemIndex === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'ArrowLeft' && itemIndex > 0) {
        e.preventDefault();
        onChangeIndex(itemIndex - 1);
      } else if (e.key === 'ArrowRight' && itemIndex < items.length - 1) {
        e.preventDefault();
        onChangeIndex(itemIndex + 1);
      } else if (/^[1-9]$/.test(e.key)) {
        const pIdx = Number(e.key) - 1;
        const targetPillar = pillars[pIdx];
        if (targetPillar) {
          e.preventDefault();
          void onOverride(item, targetPillar.key, ruleNote);
          if (ruleNote.trim()) setRuleNote('');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, item, itemIndex, items.length, pillars, ruleNote, onChangeIndex, onOverride]);

  return (
    <ModalDialog open={open} onClose={onClose} className="pillar-lightbox" labelledBy="lb-title">
      <div className="pillar-lightbox__head">
        <div className="pillar-lightbox__title">
          <h2 id="lb-title">
            {sheet ? sheet.title : item ? item.filename : 'Xem ảnh'}
          </h2>
          <div className="pillar-lightbox__sub">
            {sheet
              ? sheet.subtitle
              : item && itemIndex !== null
                ? `Ảnh ${itemIndex + 1}/${items.length} · Đợt ${item.shoot_name} · Mức chắc chắn ${Math.round(
                    item.confidence * 100,
                  )}%${item.reason ? ` · ${item.reason}` : ''}`
                : ''}
          </div>
        </div>
        <button
          type="button"
          className="dr-btn"
          onClick={onClose}
          aria-label="Đóng khung xem ảnh"
        >
          <X size={16} /> Đóng
        </button>
      </div>

      <div className="pillar-lightbox__stage">
        {!sheet && itemIndex !== null ? (
          <button
            type="button"
            className="pillar-lightbox__nav pillar-lightbox__nav--prev"
            disabled={!hasPrev}
            onClick={() => hasPrev && onChangeIndex(itemIndex - 1)}
            aria-label="Ảnh trước"
          >
            <ChevronLeft size={22} />
          </button>
        ) : null}

        {imgFailed ? (
          <div className="review-card__fallback" style={{ padding: 48 }}>
            <ImageIcon size={32} />
            <span>Không tải được ảnh xem trước</span>
          </div>
        ) : (
          <img
            src={imgUrl}
            alt={sheet ? sheet.title : item?.filename || 'Ảnh xem trước'}
            onError={() => setImgFailed(true)}
          />
        )}

        {!sheet && itemIndex !== null ? (
          <button
            type="button"
            className="pillar-lightbox__nav pillar-lightbox__nav--next"
            disabled={!hasNext}
            onClick={() => hasNext && onChangeIndex(itemIndex + 1)}
            aria-label="Ảnh sau"
          >
            <ChevronRight size={22} />
          </button>
        ) : null}
      </div>

      {!sheet && item ? (
        <div className="pillar-lightbox__controls">
          <div className="pillar-lightbox__pillars">
            <div className="pillar-lightbox__pillar-btns" role="group" aria-label="Chọn nhóm Pillar nhanh">
              {pillars.map((pl, pIdx) => (
                <button
                  type="button"
                  key={pl.key}
                  className={`lb-pillar-btn ${item.pillar_key === pl.key ? 'is-active' : ''}`}
                  onClick={() => {
                    void onOverride(item, pl.key, ruleNote);
                    if (ruleNote.trim()) setRuleNote('');
                  }}
                >
                  <span className="lb-kbd">{pIdx + 1}</span>
                  <span>{pl.name}</span>
                </button>
              ))}
            </div>
            <span style={{ fontSize: '0.78rem', color: '#a1a1aa' }}>
              Phím tắt: ← / → chuyển ảnh · phím 1–{pillars.length} đổi nhóm
            </span>
          </div>

          <div className="pillar-lightbox__teach">
            <label htmlFor="lb-teach-input" className="sr-only">
              Ghi nhớ quy tắc cho AI khi đổi nhóm ảnh này
            </label>
            <input
              id="lb-teach-input"
              type="text"
              placeholder="Ghi chú dạy AI (tùy chọn, VD: Ly rượu đặt trên quầy bar vẫn tính là Menu) — sau đó bấm chọn nhóm bên trên…"
              value={ruleNote}
              onChange={(e) => setRuleNote(e.target.value)}
            />
          </div>
        </div>
      ) : null}
    </ModalDialog>
  );
}
