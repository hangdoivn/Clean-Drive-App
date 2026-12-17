import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronRight,
  Cloud,
  Copy,
  Download,
  ExternalLink,
  Folder,
  FolderKanban,
  FolderPlus,
  FolderSearch,
  Image as ImageIcon,
  Layers,
  Play,
  RefreshCw,
  Server,
  Settings,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { requestAccessToken, WRITE_SCOPE } from './lib/google-auth';
import {
  DriveBrowseResult,
  DriveStatus,
  FeedbackRule,
  getSavedApiBase,
  getSavedPin,
  isJobActive,
  jobStatusLabel,
  MediaItem,
  parsePillarSlugFromPath,
  PillarApiClient,
  PillarDef,
  PillarJob,
  PillarPreset,
  PillarProject,
  saveApiBase,
  savePin,
  ServiceHealth,
  ShootScan,
  slugifyProjectName,
} from './lib/pillar-api';
import './pillar-sorter.css';

type WorkspaceTab = 'shoots' | 'review' | 'ledger' | 'settings';

/** Progressive enhancement light-dismiss for Safari where dialog[closedby="any"] is unsupported. */
function useLightDismissDialog(
  ref: React.RefObject<HTMLDialogElement | null>,
  open: boolean,
  onClose: () => void,
) {
  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      dlg.showModal();
    } else if (!open && dlg.open) {
      dlg.close();
    }
  }, [open, ref]);

  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    const handleClose = () => {
      dlg.returnValue = '';
      onClose();
    };
    dlg.addEventListener('close', handleClose);

    // Fallback click-outside when native closedBy is missing
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      let pressedOutside = false;
      const isOutside = (e: PointerEvent) => {
        const r = dlg.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      const onDown = (e: PointerEvent) => {
        pressedOutside = isOutside(e);
      };
      const onUp = (e: PointerEvent) => {
        if (pressedOutside && isOutside(e)) dlg.close();
      };
      dlg.addEventListener('pointerdown', onDown);
      dlg.addEventListener('pointerup', onUp);
      return () => {
        dlg.removeEventListener('close', handleClose);
        dlg.removeEventListener('pointerdown', onDown);
        dlg.removeEventListener('pointerup', onUp);
      };
    }

    return () => {
      dlg.removeEventListener('close', handleClose);
    };
  }, [onClose, ref]);
}

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export default function PillarSorterApp() {
  const [apiBase, setApiBase] = useState<string>(() => getSavedApiBase());
  const [pin, setPin] = useState<string>(() => getSavedPin());
  const [browserDriveToken, setBrowserDriveToken] = useState<string>('');
  const [pinLocked, setPinLocked] = useState<boolean>(false);
  const [pinInput, setPinInput] = useState<string>('');
  const [pinError, setPinError] = useState<string>('');
  const api = useMemo(
    () => new PillarApiClient(apiBase, pin, undefined, browserDriveToken),
    [apiBase, pin, browserDriveToken],
  );

  const [health, setHealth] = useState<ServiceHealth | null>(null);
  const [driveStatus, setDriveStatus] = useState<DriveStatus | null>(null);
  const [connError, setConnError] = useState<string>('');
  const [presets, setPresets] = useState<PillarPreset[]>([]);
  const [projects, setProjects] = useState<PillarProject[]>([]);
  const [selectedSlug, setSelectedSlug] = useState<string>(() => parsePillarSlugFromPath(window.location.pathname));
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('shoots');

  const [shoots, setShoots] = useState<ShootScan[]>([]);
  const [jobs, setJobs] = useState<PillarJob[]>([]);
  const [items, setItems] = useState<MediaItem[]>([]);
  const [feedbackRules, setFeedbackRules] = useState<FeedbackRule[]>([]);

  const [busyMsg, setBusyMsg] = useState<string>('');
  const [banner, setBanner] = useState<{ kind: 'info' | 'error' | 'ok'; text: string } | null>(null);

  // Filters
  const [reviewFilter, setReviewFilter] = useState<string>('borderline');
  const [ledgerSearch, setLedgerSearch] = useState<string>('');
  const [ledgerPillarFilter, setLedgerPillarFilter] = useState<string>('all');

  // Modals
  const [addOpen, setAddOpen] = useState(false);
  const [driveOpen, setDriveOpen] = useState(false);
  const [serverOpen, setServerOpen] = useState(false);
  const [lightbox, setLightbox] = useState<{ title: string; subtitle: string; src: string } | null>(null);

  const selectedProject = useMemo(() => {
    if (!projects.length) return null;
    if (selectedSlug) {
      const bySlug = projects.find(
        (p) => p.slug?.toLowerCase() === selectedSlug.toLowerCase() || p.id === selectedSlug,
      );
      if (bySlug) return bySlug;
    }
    return projects[0];
  }, [projects, selectedSlug]);

  const selectProjectBySlug = useCallback((proj: PillarProject, pushHistory = true) => {
    const slug = proj.slug || proj.id;
    setSelectedSlug(slug);
    const nextPath = `/pillar-sorter/${encodeURIComponent(slug)}`;
    if (pushHistory && window.location.pathname !== nextPath) {
      window.history.pushState({ slug }, '', nextPath);
    }
  }, []);

  useEffect(() => {
    const onPop = () => {
      setSelectedSlug(parsePillarSlugFromPath(window.location.pathname));
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const activeJobs = useMemo(() => jobs.filter((j) => isJobActive(j.status)), [jobs]);
  const reviewJobs = useMemo(() => jobs.filter((j) => j.status === 'review'), [jobs]);

  useEffect(() => {
    document.title = selectedProject
      ? `${selectedProject.name} · Pillar Sorter — Hang Đôi Apps`
      : 'Pillar Sorter — Hang Đôi Apps';
  }, [selectedProject]);

  const loadBootstrap = useCallback(async () => {
    setConnError('');
    setPinError('');
    try {
      const h = await api.health();
      setHealth(h);
      if (h.pin_required) {
        try {
          await api.verifyPin();
          setPinLocked(false);
        } catch {
          setPinLocked(true);
          return;
        }
      } else {
        setPinLocked(false);
      }
      const [pr, pj, drv] = await Promise.all([
        api.presets(),
        api.listProjects(),
        api.driveStatus().catch(() => null),
      ]);
      setPresets(pr.presets);
      setProjects(pj.projects);
      setDriveStatus(drv);
      if (pj.projects.length > 0) {
        const urlSlug = parsePillarSlugFromPath(window.location.pathname);
        const matched = urlSlug
          ? pj.projects.find((p) => p.slug?.toLowerCase() === urlSlug.toLowerCase() || p.id === urlSlug)
          : null;
        const chosen = matched || pj.projects[0];
        setSelectedSlug(chosen.slug || chosen.id);
        if (!urlSlug && chosen.slug) {
          window.history.replaceState({ slug: chosen.slug }, '', `/pillar-sorter/${encodeURIComponent(chosen.slug)}`);
        }
      }
    } catch (err) {
      setHealth(null);
      setConnError(err instanceof Error ? err.message : 'Không kết nối được máy chủ Cloud Pillar Sorter.');
    }
  }, [api]);

  async function handleUnlockPin(e: React.FormEvent) {
    e.preventDefault();
    const candidate = pinInput.trim();
    if (!candidate) {
      setPinError('Vui lòng nhập mã PIN studio.');
      return;
    }
    setPinError('');
    try {
      const testApi = new PillarApiClient(apiBase, candidate);
      await testApi.verifyPin();
      savePin(candidate);
      setPin(candidate);
      setPinInput('');
      setPinLocked(false);
    } catch {
      setPinError('Mã PIN chưa đúng. Hãy dùng mã PIN nội bộ của Hang Đôi Studio (chung với Tether Cloud).');
    }
  }

  useEffect(() => {
    void loadBootstrap();
  }, [loadBootstrap]);

  const loadProjectData = useCallback(
    async (projectId: string, withShootScan = true) => {
      if (!projectId) return;
      try {
        const [jobsRes, itemsRes, rulesRes] = await Promise.all([
          api.listJobs(projectId),
          api.listItems({ project_id: projectId, limit: 1500 }),
          api.listFeedbackRules(projectId),
        ]);
        setJobs(jobsRes.jobs);
        setItems(itemsRes.items);
        setFeedbackRules(rulesRes.rules);
        if (withShootScan) {
          const shRes = await api.scanShoots(projectId);
          setShoots(shRes.shoots);
        }
      } catch (err) {
        setBanner({ kind: 'error', text: err instanceof Error ? err.message : 'Không tải được dữ liệu dự án.' });
      }
    },
    [api],
  );

  useEffect(() => {
    if (selectedProject) {
      void loadProjectData(selectedProject.id, true);
    } else {
      setShoots([]);
      setJobs([]);
      setItems([]);
      setFeedbackRules([]);
    }
  }, [selectedProject?.id, loadProjectData]);

  // Auto-poll while any job is running
  useEffect(() => {
    if (!selectedProject || activeJobs.length === 0) return;
    const timer = window.setInterval(async () => {
      try {
        const [jobsRes, pjRes] = await Promise.all([api.listJobs(selectedProject.id), api.listProjects()]);
        setJobs(jobsRes.jobs);
        setProjects(pjRes.projects);
        const stillActive = jobsRes.jobs.some((j) => isJobActive(j.status));
        if (!stillActive) {
          await loadProjectData(selectedProject.id, true);
        }
      } catch {
        // ignore transient polling error
      }
    }, 2500);
    return () => window.clearInterval(timer);
  }, [activeJobs.length, api, loadProjectData, selectedProject]);

  async function handleDiscoverProjects() {
    setBusyMsg('Đang tự động quét các dự án từ Google Drive Projects/...');
    setBanner(null);
    try {
      const res = await api.discoverProjects();
      setProjects(res.projects);
      if (res.projects.length > 0 && !selectedProject) {
        selectProjectBySlug(res.projects[0]);
      }
      setBanner({ kind: 'ok', text: `Đã đồng bộ ${res.projects.length} dự án từ Google Drive.` });
    } catch (err) {
      setBanner({ kind: 'error', text: err instanceof Error ? err.message : 'Quét dự án thất bại.' });
    } finally {
      setBusyMsg('');
    }
  }

  async function handleRunAllCloud() {
    if (!selectedProject) return;
    setBusyMsg(`Đang kích hoạt chạy Cloud toàn bộ đợt mới của ${selectedProject.name}...`);
    setBanner(null);
    try {
      const { triggered_jobs } = await api.runAllShoots(selectedProject.slug || selectedProject.id);
      await loadProjectData(selectedProject.id, true);
      setBanner({
        kind: 'ok',
        text:
          triggered_jobs.length > 0
            ? `Đã kích hoạt chạy Cloud cho ${triggered_jobs.length} đợt chụp mới của ${selectedProject.name}.`
            : `Tất cả đợt chụp trong ${selectedProject.name} đều đã xử lý xong.`,
      });
    } catch (err) {
      setBanner({ kind: 'error', text: err instanceof Error ? err.message : 'Không chạy được Cloud job.' });
    } finally {
      setBusyMsg('');
    }
  }

  async function handleConnectBrowserGoogleDrive() {
    setBanner(null);
    try {
      const token = await requestAccessToken(WRITE_SCOPE);
      setBrowserDriveToken(token);
      const nextApi = new PillarApiClient(apiBase, pin, undefined, token);
      const st = await nextApi.driveStatus();
      setDriveStatus(st);
      setBanner({
        kind: 'ok',
        text: `Đã kết nối Google Drive trực tiếp (${st.email || st.display_name}) — bạn có thể duyệt & chọn dự án ngay.`,
      });
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Không kết nối được Google Drive.',
      });
    }
  }

  async function handleCopySlugLink(slug: string) {
    const fullUrl = `${window.location.origin}/pillar-sorter/${encodeURIComponent(slug)}`;
    try {
      await navigator.clipboard.writeText(fullUrl);
      setBanner({ kind: 'ok', text: `Đã copy đường dẫn dự án: ${fullUrl}` });
    } catch {
      setBanner({ kind: 'info', text: fullUrl });
    }
  }

  async function handleRunShoot(shoot: ShootScan) {
    if (!selectedProject) return;
    setBanner(null);
    try {
      const { job } = await api.runShoot(selectedProject.id, shoot.shoot_name, shoot.shoot_ref);
      setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)]);
      setBanner({ kind: 'info', text: `Đã bắt đầu xử lý đợt ${shoot.shoot_name} (${shoot.new_total} ảnh mới).` });
    } catch (err) {
      setBanner({ kind: 'error', text: err instanceof Error ? err.message : 'Không chạy được đợt chụp.' });
    }
  }

  async function handleScanWatchedNow() {
    setBusyMsg('Đang quét folder mới trên tất cả dự án bật theo dõi...');
    setBanner(null);
    try {
      const { triggered_jobs } = await api.scanWatchedNow();
      if (selectedProject) await loadProjectData(selectedProject.id, true);
      setBanner({
        kind: 'ok',
        text:
          triggered_jobs.length > 0
            ? `Phát hiện và kích hoạt tự động ${triggered_jobs.length} đợt chụp mới.`
            : 'Không có folder ảnh mới nào chưa xử lý.',
      });
    } catch (err) {
      setBanner({ kind: 'error', text: err instanceof Error ? err.message : 'Quét tự động thất bại.' });
    } finally {
      setBusyMsg('');
    }
  }

  async function handleCommitJob(jobId: string) {
    if (!selectedProject) return;
    setBusyMsg('Đang copy / lưu toàn bộ ảnh đã duyệt vào thư mục Pillar...');
    setBanner(null);
    try {
      await api.commitJob(jobId);
      const [pjRes] = await Promise.all([api.listProjects(), loadProjectData(selectedProject.id, true)]);
      setProjects(pjRes.projects);
      setBanner({ kind: 'ok', text: 'Đã lưu xong ảnh vào thư mục Pillar và cập nhật phan-loai-pillar.csv.' });
    } catch (err) {
      setBanner({ kind: 'error', text: err instanceof Error ? err.message : 'Lỗi khi lưu ảnh vào Pillar.' });
    } finally {
      setBusyMsg('');
    }
  }

  async function handleCancelJob(jobId: string) {
    try {
      await api.cancelJob(jobId);
      setBanner({ kind: 'info', text: 'Đã gửi lệnh hủy job.' });
    } catch (err) {
      setBanner({ kind: 'error', text: err instanceof Error ? err.message : 'Không hủy được job.' });
    }
  }

  async function handleOverrideItem(item: MediaItem, newKey: string) {
    if (!selectedProject || item.pillar_key === newKey) return;
    try {
      const { item: updated } = await api.overrideItem(item.id, newKey);
      setItems((prev) => prev.map((it) => (it.id === updated.id ? updated : it)));
      if (item.status === 'committed') {
        const pjRes = await api.listProjects();
        setProjects(pjRes.projects);
        setBanner({ kind: 'ok', text: `Đã di chuyển ${item.filename} sang pillar mới và cập nhật CSV.` });
      }
    } catch (err) {
      setBanner({ kind: 'error', text: err instanceof Error ? err.message : 'Không đổi được pillar.' });
    }
  }

  const reviewItems = useMemo(() => {
    const base = items.filter((it) => it.status === 'review' || it.status === 'classified' || it.status === 'committed');
    if (reviewFilter === 'borderline') {
      return base.filter((it) => it.needs_review || it.status === 'review');
    }
    if (reviewFilter === 'all') return base;
    return base.filter((it) => it.pillar_key === reviewFilter);
  }, [items, reviewFilter]);

  const ledgerItems = useMemo(() => {
    const q = ledgerSearch.trim().toLowerCase();
    return items.filter((it) => {
      if (it.status !== 'committed') return false;
      if (ledgerPillarFilter !== 'all' && it.pillar_key !== ledgerPillarFilter) return false;
      if (q && !it.filename.toLowerCase().includes(q) && !it.shoot_name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [items, ledgerPillarFilter, ledgerSearch]);

  const pillarByKey = useMemo(() => {
    const map: Record<string, PillarDef> = {};
    for (const p of selectedProject?.pillars || []) map[p.key] = p;
    return map;
  }, [selectedProject]);

  return (
    <div className="pillar-shell">
      <header className="topbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <a className="brand" href="/">
            <span className="brand-mark">
              <FolderKanban size={18} />
            </span>
            <span>Pillar Sorter</span>
          </a>
          <a className="btn-outline" href="/" style={{ minHeight: 34, padding: '0 10px', fontSize: '0.78rem' }}>
            <ArrowLeft size={14} /> Hub
          </a>
        </div>

        <div className="topbar__actions">
          <div className={health?.ok ? 'data-badge is-live' : 'data-badge'} role="status">
            <span aria-hidden="true" />
            {health?.ok
              ? `Cloud VPS · ${driveStatus?.email || (health.drive_mode === 'google' ? 'Google Drive' : 'Local')} · ${
                  health.gemini_configured ? health.gemini_model : 'Chưa gắn Gemini Key'
                }`
              : 'Chưa kết nối Cloud'}
          </div>
          <button
            type="button"
            className="btn-soft"
            onClick={() => setDriveOpen(true)}
            disabled={!health?.ok || pinLocked}
          >
            <Cloud size={15} /> Google Drive
          </button>
          <button
            type="button"
            className="btn-outline"
            onClick={() => void handleScanWatchedNow()}
            disabled={!health?.ok || pinLocked || Boolean(busyMsg)}
          >
            <RefreshCw size={15} /> Quét folder mới
          </button>
          <button type="button" className="btn-outline" onClick={() => setServerOpen(true)}>
            <Server size={15} /> AI &amp; Server
          </button>
        </div>
      </header>

      {banner ? (
        <div style={{ maxWidth: 1480, margin: '14px auto 0', padding: '0 24px' }}>
          <div
            className="message-banner"
            role="status"
            aria-live="polite"
            style={
              banner.kind === 'ok'
                ? { color: '#0b7a53', borderColor: '#a7e8cc', background: '#ecfdf5', margin: 0 }
                : banner.kind === 'info'
                  ? { color: '#173fa8', borderColor: '#bfd2fb', background: '#eff4ff', margin: 0 }
                  : { margin: 0 }
            }
          >
            <span>{banner.text}</span>
            <button type="button" onClick={() => setBanner(null)} aria-label="Đóng thông báo">
              <X size={16} />
            </button>
          </div>
        </div>
      ) : null}

      {!health?.ok ? (
        <main className="offline-card">
          <p className="eyebrow">Mất kết nối máy chủ Pillar Sorter</p>
          <h1 style={{ margin: 0, fontSize: '1.35rem' }}>Không kết nối được tới {apiBase}</h1>
          <p style={{ margin: 0, color: 'var(--muted)', lineHeight: 1.5 }}>
            {connError || 'Kiểm tra kết nối mạng hoặc thử tải lại. Không cần chạy server trên máy cá nhân khi dùng máy chủ VPS.'}
          </p>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button type="button" className="btn-primary" onClick={() => void loadBootstrap()}>
              <RefreshCw size={15} /> Thử kết nối lại
            </button>
            <button type="button" className="btn-outline" onClick={() => setServerOpen(true)}>
              <Server size={15} /> Đổi URL máy chủ
            </button>
          </div>
        </main>
      ) : pinLocked ? (
        <main className="offline-card">
          <p className="eyebrow">Xác thực nội bộ · Hang Đôi Studio</p>
          <h1 style={{ margin: 0, fontSize: '1.35rem' }}>Nhập mã PIN để mở Pillar Sorter</h1>
          <p style={{ margin: 0, color: 'var(--muted)', lineHeight: 1.5 }}>
            Dùng chung mã PIN truy cập với Tether Cloud (`tether.hangdoistudio.vn`). Kết nối hiện tại:{' '}
            <code>{apiBase}</code>
          </p>
          <form className="pillar-form" onSubmit={handleUnlockPin} noValidate>
            <div className="pillar-field">
              <label htmlFor="pin-unlock">Mã PIN studio</label>
              <input
                id="pin-unlock"
                type="password"
                inputMode="numeric"
                autoComplete="current-password"
                autoFocus
                required
                value={pinInput}
                aria-invalid={Boolean(pinError)}
                aria-describedby={pinError ? 'pin-unlock-err' : undefined}
                onChange={(e) => {
                  setPinInput(e.target.value);
                  if (pinError) setPinError('');
                }}
                placeholder="Nhập mã PIN..."
              />
              {pinError ? (
                <span id="pin-unlock-err" className="pillar-field__error" role="alert">
                  {pinError}
                </span>
              ) : null}
            </div>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <button type="submit" className="btn-primary">
                <Check size={15} /> Mở khóa
              </button>
              <button type="button" className="btn-outline" onClick={() => setServerOpen(true)}>
                <Server size={15} /> Đổi máy chủ
              </button>
            </div>
          </form>
        </main>
      ) : (
        <main className="pillar-layout">
          {/* Left Project Sidebar */}
          <aside className="pillar-sidebar" aria-label="Danh sách dự án">
            <div className="pillar-sidebar__head">
              <h2>Dự án ({projects.length})</h2>
              <span className="pillar-badge pillar-badge--slate">Auto-Pillar</span>
            </div>

            <div className="pillar-sidebar__actions">
              <button
                type="button"
                className="btn-soft"
                onClick={() => void handleDiscoverProjects()}
                disabled={Boolean(busyMsg)}
              >
                <FolderSearch size={15} /> Tự quét
              </button>
              <button type="button" className="btn-primary" onClick={() => setAddOpen(true)}>
                <FolderPlus size={15} /> Chọn Drive
              </button>
            </div>

            {projects.length === 0 ? (
              <div className="empty-state" style={{ padding: '24px 10px' }}>
                <FolderSearch size={28} />
                <strong>Chưa có dự án nào</strong>
                <span>Bấm &ldquo;Chọn Drive&rdquo; để duyệt Google Drive hoặc &ldquo;Tự quét&rdquo;.</span>
              </div>
            ) : (
              <ul className="pillar-project-list">
                {projects.map((p) => {
                  const active = selectedProject?.id === p.id;
                  const pending = p.stats?.pending_review || 0;
                  const total = p.stats?.total_committed || 0;
                  return (
                    <li key={p.id}>
                      <button
                        type="button"
                        className={active ? 'pillar-project-btn is-active' : 'pillar-project-btn'}
                        onClick={() => selectProjectBySlug(p)}
                      >
                        <div className="pillar-project-btn__top">
                          <strong>{p.name}</strong>
                          {pending > 0 ? (
                            <span className="pillar-badge pillar-badge--amber">{pending} chờ duyệt</span>
                          ) : (
                            <span className="pillar-badge pillar-badge--slate">{p.pillars.length} pillar</span>
                          )}
                        </div>
                        <small>
                          /{p.slug || p.id} · {total} ảnh
                        </small>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </aside>

          {/* Main Project Workspace */}
          <section className="pillar-main">
            {!selectedProject ? (
              <div className="pillar-card">
                <div className="empty-state">
                  <Sparkles size={32} />
                  <strong>Chọn hoặc tự động tìm dự án bên trái</strong>
                  <span>Mỗi dự án có thể cấu hình riêng danh sách Pillar, quy tắc phân loại và chế độ auto-commit.</span>
                </div>
              </div>
            ) : (
              <>
                <div className="pillar-hero">
                  <div>
                    <p className="eyebrow">
                      <Cloud size={13} /> Cloud Runner · {selectedProject.pillar_root_rel}
                    </p>
                    <h1>{selectedProject.name}</h1>
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 6 }}>
                      <span className="slug-bar">
                        /pillar-sorter/{selectedProject.slug || selectedProject.id}
                        <button
                          type="button"
                          onClick={() => void handleCopySlugLink(selectedProject.slug || selectedProject.id)}
                          aria-label="Copy link dự án"
                          style={{ border: 0, background: 'transparent', padding: 0, display: 'inline-flex', color: 'inherit' }}
                        >
                          <Copy size={13} />
                        </button>
                      </span>
                      {selectedProject.pillar_link?.startsWith('https://') ? (
                        <a
                          className="btn-outline"
                          style={{ minHeight: 30, padding: '0 10px', fontSize: '0.76rem' }}
                          href={selectedProject.pillar_link}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Mở thư mục Pillar <ExternalLink size={12} />
                        </a>
                      ) : null}
                    </div>
                  </div>
                  <div className="pillar-hero__actions">
                    <button
                      type="button"
                      className="btn-primary"
                      onClick={() => void handleRunAllCloud()}
                      disabled={Boolean(busyMsg) || shoots.every((s) => s.new_total === 0)}
                    >
                      <Play size={14} /> Chạy Cloud tất cả đợt mới
                    </button>
                    <button
                      type="button"
                      className="btn-outline"
                      onClick={() => void loadProjectData(selectedProject.id, true)}
                      disabled={Boolean(busyMsg)}
                    >
                      <RefreshCw size={15} /> Làm mới
                    </button>
                    <a
                      className="btn-outline"
                      href={api.csvDownloadUrl(selectedProject.slug || selectedProject.id)}
                      download={`phan-loai-pillar-${selectedProject.slug || selectedProject.id}.csv`}
                    >
                      <Download size={15} /> CSV
                    </a>
                  </div>
                </div>

                {/* Per-pillar summary cards */}
                <div className="pillar-stats-row">
                  {selectedProject.pillars.map((pl) => (
                    <div className="pillar-stat-card" key={pl.key}>
                      <span>
                        <i className="pillar-dot" style={{ background: pl.color }} />
                        {pl.folder_name}
                      </span>
                      <strong>{selectedProject.stats?.by_pillar?.[pl.key] || 0} ảnh</strong>
                    </div>
                  ))}
                  <div className="pillar-stat-card">
                    <span>Chờ duyệt giáp ranh</span>
                    <strong style={{ color: (selectedProject.stats?.pending_review || 0) > 0 ? '#b45309' : undefined }}>
                      {selectedProject.stats?.pending_review || 0} ảnh
                    </strong>
                  </div>
                </div>

                {/* Live active job progress banners */}
                {activeJobs.map((j) => {
                  const pct = j.total_files > 0 ? Math.min(100, Math.round((j.done_files / j.total_files) * 100)) : 12;
                  return (
                    <div className="pillar-job-banner" key={j.id} role="status" aria-live="polite">
                      <div className="pillar-job-banner__top">
                        <div>
                          <strong>
                            Đợt {j.shoot_name} · {jobStatusLabel(j.status)}
                          </strong>
                          <div style={{ fontSize: '0.82rem', color: 'var(--muted)', marginTop: 2 }}>
                            {j.stage_message}
                          </div>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                          <span className="pillar-badge pillar-badge--blue">
                            {j.done_files}/{j.total_files || '?'} ({pct}%)
                          </span>
                          <button type="button" className="btn-danger-outline" onClick={() => void handleCancelJob(j.id)}>
                            <Square size={13} /> Hủy
                          </button>
                        </div>
                      </div>
                      <div className="pillar-progress-track">
                        <div className="pillar-progress-fill" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}

                {/* Pending review CTA banner */}
                {reviewJobs.map((j) => (
                  <div
                    className="pillar-job-banner"
                    key={j.id}
                    style={{ borderColor: '#f6b979', background: '#fffaf3' }}
                  >
                    <div className="pillar-job-banner__top">
                      <div>
                        <strong>
                          Đợt {j.shoot_name} đã phân loại xong — {j.borderline_count} ảnh giáp ranh cần duyệt
                        </strong>
                        <div style={{ fontSize: '0.82rem', color: '#7c2d12', marginTop: 2 }}>{j.stage_message}</div>
                      </div>
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="btn-outline"
                          onClick={() => {
                            setReviewFilter('borderline');
                            setActiveTab('review');
                          }}
                        >
                          <ImageIcon size={15} /> Soi ảnh giáp ranh
                        </button>
                        <button
                          type="button"
                          className="btn-primary"
                          onClick={() => void handleCommitJob(j.id)}
                          disabled={Boolean(busyMsg)}
                        >
                          <CheckCircle2 size={15} /> Duyệt &amp; Copy vào Pillar
                        </button>
                      </div>
                    </div>
                  </div>
                ))}

                {/* Tabs */}
                <nav className="pillar-tabs" aria-label="Phân khu dự án">
                  <button
                    type="button"
                    className={activeTab === 'shoots' ? 'pillar-tab is-active' : 'pillar-tab'}
                    onClick={() => setActiveTab('shoots')}
                  >
                    <FolderKanban size={15} /> Đợt chụp ({shoots.length})
                  </button>
                  <button
                    type="button"
                    className={activeTab === 'review' ? 'pillar-tab is-active' : 'pillar-tab'}
                    onClick={() => setActiveTab('review')}
                  >
                    <Sparkles size={15} /> Duyệt &amp; Đổi Pillar ({items.length})
                  </button>
                  <button
                    type="button"
                    className={activeTab === 'ledger' ? 'pillar-tab is-active' : 'pillar-tab'}
                    onClick={() => setActiveTab('ledger')}
                  >
                    <Layers size={15} /> Lịch sử &amp; CSV ({selectedProject.stats?.total_committed || 0})
                  </button>
                  <button
                    type="button"
                    className={activeTab === 'settings' ? 'pillar-tab is-active' : 'pillar-tab'}
                    onClick={() => setActiveTab('settings')}
                  >
                    <Settings size={15} /> Cấu hình Pillar
                  </button>
                </nav>

                {/* Tab 1: Shoots */}
                {activeTab === 'shoots' ? (
                  <div className="pillar-card">
                    <div className="pillar-card__head">
                      <h2>Danh sách folder chụp trong Source</h2>
                      <span style={{ color: 'var(--muted)', fontSize: '0.8rem' }}>
                        Tự động ưu tiên JPG có sẵn · Chỉ xuất RAW khi chưa có JPG
                      </span>
                    </div>

                    {shoots.length === 0 ? (
                      <div className="empty-state">
                        <FolderSearch size={28} />
                        <strong>Chưa thấy folder ảnh nào trong Source</strong>
                        <span>Khi có folder ngày chụp mới (JPG hoặc RAW), bấm Làm mới hoặc bật Auto-Watch.</span>
                      </div>
                    ) : (
                      <div className="shoot-list">
                        {shoots.map((sh) => {
                          const running = isJobActive(sh.latest_job?.status);
                          const waitingReview = sh.latest_job?.status === 'review';
                          return (
                            <article className="shoot-row" key={sh.shoot_ref}>
                              <div className="shoot-row__info">
                                <div className="shoot-row__title">
                                  <strong>{sh.shoot_name}</strong>
                                  {sh.new_total > 0 ? (
                                    <span className="pillar-badge pillar-badge--blue">{sh.new_total} ảnh mới</span>
                                  ) : (
                                    <span className="pillar-badge pillar-badge--green">Đã đủ</span>
                                  )}
                                  {sh.latest_job ? (
                                    <span
                                      className={
                                        sh.latest_job.status === 'done'
                                          ? 'pillar-badge pillar-badge--green'
                                          : sh.latest_job.status === 'review'
                                            ? 'pillar-badge pillar-badge--amber'
                                            : sh.latest_job.status === 'error'
                                              ? 'pillar-badge pillar-badge--red'
                                              : 'pillar-badge pillar-badge--slate'
                                      }
                                    >
                                      {jobStatusLabel(sh.latest_job.status)}
                                    </span>
                                  ) : null}
                                </div>
                                <div className="shoot-row__meta">
                                  Mới: <b>{sh.new_jpg_count}</b> JPG sẵn · <b>{sh.new_raw_only_count}</b> RAW cần xuất ·
                                  Đã xử lý trước đó: <b>{sh.already_processed}</b>
                                </div>
                              </div>

                              <div className="shoot-row__actions">
                                {waitingReview && sh.latest_job ? (
                                  <button
                                    type="button"
                                    className="btn-primary"
                                    onClick={() => void handleCommitJob(sh.latest_job!.id)}
                                  >
                                    <Check size={15} /> Duyệt &amp; Copy
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    className="btn-primary"
                                    disabled={running || sh.new_total === 0}
                                    onClick={() => void handleRunShoot(sh)}
                                  >
                                    <Play size={14} /> {running ? 'Đang chạy...' : 'Chạy đợt này'}
                                  </button>
                                )}
                              </div>
                            </article>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ) : null}

                {/* Tab 2: Review & 1-Click Override */}
                {activeTab === 'review' ? (
                  <div className="pillar-card">
                    <div className="review-toolbar">
                      <div className="filter-pills" role="group" aria-label="Lọc ảnh theo trạng thái hoặc Pillar">
                        <button
                          type="button"
                          className={reviewFilter === 'borderline' ? 'filter-pill is-active' : 'filter-pill'}
                          onClick={() => setReviewFilter('borderline')}
                        >
                          Giáp ranh ({items.filter((i) => i.needs_review || i.status === 'review').length})
                        </button>
                        <button
                          type="button"
                          className={reviewFilter === 'all' ? 'filter-pill is-active' : 'filter-pill'}
                          onClick={() => setReviewFilter('all')}
                        >
                          Tất cả ({items.length})
                        </button>
                        {selectedProject.pillars.map((pl) => (
                          <button
                            type="button"
                            key={pl.key}
                            className={reviewFilter === pl.key ? 'filter-pill is-active' : 'filter-pill'}
                            onClick={() => setReviewFilter(pl.key)}
                          >
                            <i className="pillar-dot" style={{ background: pl.color }} />
                            {pl.name} ({items.filter((i) => i.pillar_key === pl.key).length})
                          </button>
                        ))}
                      </div>

                      {/* Quick contact-sheet viewer chips for latest job */}
                      {jobs[0]?.sheets?.length ? (
                        <div className="filter-pills">
                          {jobs[0].sheets.slice(0, 6).map((sh) => (
                            <button
                              type="button"
                              key={sh}
                              className="btn-outline"
                              style={{ minHeight: 34, padding: '0 10px', fontSize: '0.76rem' }}
                              onClick={() =>
                                setLightbox({
                                  title: `Contact Sheet · ${sh}`,
                                  subtitle: `Đợt ${jobs[0].shoot_name}`,
                                  src: api.sheetUrl(jobs[0].id, sh),
                                })
                              }
                            >
                              <ImageIcon size={13} /> {sh}
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>

                    {reviewItems.length === 0 ? (
                      <div className="empty-state">
                        <CheckCircle2 size={28} />
                        <strong>Không có ảnh nào trong bộ lọc này</strong>
                        <span>Chạy một đợt chụp mới hoặc chuyển sang bộ lọc &ldquo;Tất cả&rdquo;.</span>
                      </div>
                    ) : (
                      <div className="review-grid">
                        {reviewItems.map((it) => (
                          <article
                            className={it.needs_review ? 'review-card is-borderline' : 'review-card'}
                            key={it.id}
                          >
                            <button
                              type="button"
                              className="review-card__thumb"
                              onClick={() =>
                                setLightbox({
                                  title: it.filename,
                                  subtitle: `${it.shoot_name} · ${it.reason} (${Math.round(it.confidence * 100)}%)`,
                                  src: api.thumbUrl(it.job_id, it.id),
                                })
                              }
                              aria-label={`Phóng to ảnh ${it.filename}`}
                            >
                              <img
                                src={api.thumbUrl(it.job_id, it.id)}
                                alt={it.filename}
                                loading="lazy"
                                decoding="async"
                              />
                              <span className="review-card__conf">{Math.round(it.confidence * 100)}%</span>
                            </button>

                            <div className="review-card__body">
                              <div className="review-card__name" title={it.filename}>
                                {it.filename}
                              </div>
                              <div className="review-card__reason">
                                {it.shoot_name} · {it.reason}
                              </div>
                              <div className="pillar-switch-row" role="group" aria-label={`Chọn pillar cho ${it.filename}`}>
                                {selectedProject.pillars.map((pl) => {
                                  const selected = it.pillar_key === pl.key;
                                  return (
                                    <button
                                      type="button"
                                      key={pl.key}
                                      className={selected ? 'pillar-switch-btn is-selected' : 'pillar-switch-btn'}
                                      style={selected ? { background: pl.color } : undefined}
                                      aria-pressed={selected}
                                      onClick={() => void handleOverrideItem(it, pl.key)}
                                    >
                                      {pl.name}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          </article>
                        ))}
                      </div>
                    )}
                  </div>
                ) : null}

                {/* Tab 3: Ledger & CSV */}
                {activeTab === 'ledger' ? (
                  <div className="pillar-card">
                    <div className="pillar-card__head">
                      <h2>Sổ nhật ký phân loại (phan-loai-pillar.csv)</h2>
                      <search>
                        <form
                          style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}
                          onSubmit={(e) => e.preventDefault()}
                        >
                          <label htmlFor="ledger-q" className="sr-only">
                            Tìm theo tên file hoặc ngày chụp
                          </label>
                          <input
                            id="ledger-q"
                            type="search"
                            value={ledgerSearch}
                            onChange={(e) => setLedgerSearch(e.target.value)}
                            placeholder="Tìm tên file, đợt chụp..."
                            autoCorrect="off"
                            spellCheck={false}
                            style={{
                              minHeight: 38,
                              padding: '0 12px',
                              border: '1px solid #d5dce7',
                              borderRadius: 10,
                            }}
                          />
                          <select
                            aria-label="Lọc theo Pillar"
                            value={ledgerPillarFilter}
                            onChange={(e) => setLedgerPillarFilter(e.target.value)}
                            style={{
                              minHeight: 38,
                              padding: '0 10px',
                              border: '1px solid #d5dce7',
                              borderRadius: 10,
                              background: '#fff',
                            }}
                          >
                            <option value="all">Tất cả Pillar</option>
                            {selectedProject.pillars.map((pl) => (
                              <option value={pl.key} key={pl.key}>
                                {pl.folder_name}
                              </option>
                            ))}
                          </select>
                        </form>
                      </search>
                    </div>

                    <div className="ledger-table-wrap">
                      <table className="ledger-table">
                        <thead>
                          <tr>
                            <th>File đích</th>
                            <th>Đợt chụp</th>
                            <th>Nguồn</th>
                            <th>Pillar</th>
                            <th>Độ tin cậy</th>
                            <th>Ghi chú AI</th>
                          </tr>
                        </thead>
                        <tbody>
                          {ledgerItems.length === 0 ? (
                            <tr>
                              <td colSpan={6} style={{ textAlign: 'center', color: 'var(--muted)', padding: 28 }}>
                                Chưa có ảnh nào được lưu vào Pillar.
                              </td>
                            </tr>
                          ) : (
                            ledgerItems.slice(0, 250).map((it) => {
                              const p = pillarByKey[it.pillar_key];
                              return (
                                <tr key={it.id}>
                                  <td>
                                    <strong>{it.dest_name || it.filename}</strong>
                                    <div style={{ fontSize: '0.72rem', color: 'var(--muted)' }}>
                                      {formatBytes(it.size_bytes)}
                                    </div>
                                  </td>
                                  <td>{it.shoot_name}</td>
                                  <td>
                                    <span className="pillar-badge pillar-badge--slate">
                                      {it.source_type.toUpperCase()}
                                    </span>
                                  </td>
                                  <td>
                                    <span
                                      className="pillar-badge"
                                      style={{
                                        color: '#fff',
                                        background: p?.color || '#2556d8',
                                      }}
                                    >
                                      {p?.folder_name || it.pillar_key}
                                    </span>
                                  </td>
                                  <td style={{ fontVariantNumeric: 'tabular-nums' }}>
                                    {Math.round(it.confidence * 100)}%
                                    {it.reviewed_by_human ? ' (đã duyệt tay)' : ''}
                                  </td>
                                  <td style={{ color: 'var(--muted)' }}>{it.reason}</td>
                                </tr>
                              );
                            })
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : null}

                {/* Tab 4: Settings & Learned Feedback Rules */}
                {activeTab === 'settings' ? (
                  <ProjectSettingsPanel
                    project={selectedProject}
                    presets={presets}
                    feedbackRules={feedbackRules}
                    api={api}
                    onSaved={(updated) => {
                      setProjects((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
                      selectProjectBySlug(updated);
                      setBanner({ kind: 'ok', text: `Đã lưu cấu hình dự án ${updated.name} (/${updated.slug}).` });
                    }}
                    onRulesChanged={() => void loadProjectData(selectedProject.id, false)}
                    onDeleted={async () => {
                      await api.deleteProject(selectedProject.id);
                      const next = projects.filter((p) => p.id !== selectedProject.id);
                      setProjects(next);
                      if (next[0]) selectProjectBySlug(next[0]);
                      else setSelectedSlug('');
                      setBanner({ kind: 'info', text: `Đã xóa dự án ${selectedProject.name} khỏi danh sách theo dõi.` });
                    }}
                  />
                ) : null}
              </>
            )}
          </section>
        </main>
      )}

      {/* Modal 1: Pick Project from Google Drive -> Slug */}
      <AddProjectDialog
        open={addOpen}
        presets={presets}
        api={api}
        driveEmail={driveStatus?.email || ''}
        onClose={() => setAddOpen(false)}
        onCreated={(proj) => {
          setProjects((prev) => [...prev.filter((x) => x.id !== proj.id), proj]);
          selectProjectBySlug(proj);
          setAddOpen(false);
          setBanner({ kind: 'ok', text: `Đã kết nối dự án ${proj.name} tại /pillar-sorter/${proj.slug}.` });
        }}
      />

      {/* Modal 1b: Google Drive Connection & Account Switcher */}
      <DriveConnectDialog
        open={driveOpen}
        status={driveStatus}
        isUsingBrowserOAuth={Boolean(browserDriveToken)}
        onClose={() => setDriveOpen(false)}
        onRefreshCloud={async () => {
          const st = await api.reconnectDrive();
          setDriveStatus(st);
          setBanner({ kind: 'ok', text: `Đã làm mới kết nối Cloud Drive (${st.email}).` });
        }}
        onConnectPersonal={async () => {
          await handleConnectBrowserGoogleDrive();
          setDriveOpen(false);
        }}
        onUseStudioCloud={async () => {
          setBrowserDriveToken('');
          const cloudApi = new PillarApiClient(apiBase, pin);
          const st = await cloudApi.driveStatus();
          setDriveStatus(st);
          setBanner({ kind: 'info', text: `Đã chuyển về Studio Cloud Drive (${st.email}).` });
          setDriveOpen(false);
        }}
      />

      {/* Modal 2: Backend Server & Gemini Key Settings */}
      <ServerConfigDialog
        open={serverOpen}
        currentUrl={apiBase}
        geminiConfigured={Boolean(health?.gemini_configured)}
        geminiModel={health?.gemini_model || 'gemini-2.5-flash'}
        canConfigureGemini={Boolean(health?.ok && !pinLocked)}
        api={api}
        onClose={() => setServerOpen(false)}
        onSave={(nextUrl) => {
          const clean = saveApiBase(nextUrl);
          setApiBase(clean);
          setServerOpen(false);
        }}
        onGeminiSaved={() => {
          void loadBootstrap();
          setBanner({ kind: 'ok', text: 'Đã lưu Gemini API Key trên máy chủ — AI Vision phân loại đã sẵn sàng.' });
        }}
      />

      {/* Modal 3: Lightbox */}
      <LightboxDialog item={lightbox} onClose={() => setLightbox(null)} />
    </div>
  );
}

function ProjectSettingsPanel({
  project,
  presets,
  feedbackRules,
  api,
  onSaved,
  onRulesChanged,
  onDeleted,
}: {
  project: PillarProject;
  presets: PillarPreset[];
  feedbackRules: FeedbackRule[];
  api: PillarApiClient;
  onSaved: (p: PillarProject) => void;
  onRulesChanged: () => void;
  onDeleted: () => Promise<void>;
}) {
  const [presetId, setPresetId] = useState(project.preset_id);
  const [slug, setSlug] = useState(project.slug || '');
  const [pillars, setPillars] = useState<PillarDef[]>(project.pillars);
  const [pillarRootRef, setPillarRootRef] = useState(project.pillar_root_ref);
  const [autoCommit, setAutoCommit] = useState(project.auto_commit);
  const [alsoAnhGoc, setAlsoAnhGoc] = useState(project.also_save_anh_goc);
  const [watchEnabled, setWatchEnabled] = useState(project.watch_enabled);
  const [threshold, setThreshold] = useState(String(project.confidence_threshold));
  const [saving, setSaving] = useState(false);

  const [newRule, setNewRule] = useState('');
  const [addingRule, setAddingRule] = useState(false);

  useEffect(() => {
    setPresetId(project.preset_id);
    setSlug(project.slug || '');
    setPillars(project.pillars);
    setPillarRootRef(project.pillar_root_ref);
    setAutoCommit(project.auto_commit);
    setAlsoAnhGoc(project.also_save_anh_goc);
    setWatchEnabled(project.watch_enabled);
    setThreshold(String(project.confidence_threshold));
  }, [project]);

  function applyPreset(id: string) {
    setPresetId(id);
    const found = presets.find((p) => p.id === id);
    if (found) setPillars(found.pillars.map((x) => ({ ...x })));
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const { project: updated } = await api.updateProject(project.id, {
        slug: slugifyProjectName(slug || project.name),
        preset_id: presetId,
        pillars,
        pillar_root_ref: pillarRootRef.trim(),
        auto_commit: autoCommit,
        also_save_anh_goc: alsoAnhGoc,
        watch_enabled: watchEnabled,
        confidence_threshold: Math.max(0.5, Math.min(0.99, Number(threshold) || 0.85)),
      });
      onSaved(updated);
    } finally {
      setSaving(false);
    }
  }

  async function handleAddRule(e: React.FormEvent) {
    e.preventDefault();
    if (!newRule.trim()) return;
    setAddingRule(true);
    try {
      await api.addFeedbackRule(project.id, newRule.trim());
      setNewRule('');
      onRulesChanged();
    } finally {
      setAddingRule(false);
    }
  }

  return (
    <div style={{ display: 'grid', gap: 18 }}>
      <form className="pillar-card pillar-form" onSubmit={handleSave} aria-labelledby="cfg-heading">
        <div className="pillar-card__head">
          <h2 id="cfg-heading">Cấu hình Pillar &amp; Tự động hóa</h2>
          <button type="submit" className="btn-primary" disabled={saving}>
            <Check size={15} /> {saving ? 'Đang lưu...' : 'Lưu thay đổi'}
          </button>
        </div>

        <fieldset className="pillar-fieldset">
          <legend>Bộ quy tắc Pillar (Preset)</legend>
          <div className="pillar-radio-list">
            {presets.map((pr) => (
              <label className="pillar-radio-option" key={pr.id}>
                <input
                  type="radio"
                  name="settings_preset"
                  value={pr.id}
                  checked={presetId === pr.id}
                  onChange={() => applyPreset(pr.id)}
                />
                <span>
                  <strong style={{ display: 'block', fontSize: '0.88rem' }}>{pr.label}</strong>
                  <small style={{ color: 'var(--muted)', fontSize: '0.78rem' }}>{pr.description}</small>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset className="pillar-fieldset">
          <legend>Chi tiết từng Pillar (tên folder &amp; hướng dẫn AI)</legend>
          {pillars.map((pl, idx) => (
            <div className="pillar-def-editor" key={pl.key}>
              <div className="pillar-def-editor__grid">
                <div className="pillar-field">
                  <label htmlFor={`pl-name-${pl.key}`}>Tên hiển thị</label>
                  <input
                    id={`pl-name-${pl.key}`}
                    type="text"
                    required
                    value={pl.name}
                    onChange={(e) =>
                      setPillars((prev) => prev.map((x, i) => (i === idx ? { ...x, name: e.target.value } : x)))
                    }
                  />
                </div>
                <div className="pillar-field">
                  <label htmlFor={`pl-dir-${pl.key}`}>Tên thư mục đích</label>
                  <input
                    id={`pl-dir-${pl.key}`}
                    type="text"
                    required
                    value={pl.folder_name}
                    onChange={(e) =>
                      setPillars((prev) =>
                        prev.map((x, i) => (i === idx ? { ...x, folder_name: e.target.value } : x)),
                      )
                    }
                  />
                </div>
              </div>
              <div className="pillar-field">
                <label htmlFor={`pl-rules-${pl.key}`}>Quy tắc nhận diện cho AI</label>
                <textarea
                  id={`pl-rules-${pl.key}`}
                  value={pl.rules}
                  onChange={(e) =>
                    setPillars((prev) => prev.map((x, i) => (i === idx ? { ...x, rules: e.target.value } : x)))
                  }
                />
              </div>
            </div>
          ))}
        </fieldset>

        <fieldset className="pillar-fieldset">
          <legend>Slug đường dẫn &amp; Hành vi tự động trên Cloud</legend>
          <div className="pillar-field">
            <label htmlFor="cfg-slug">Đường dẫn riêng (Slug)</label>
            <div className="slug-input-group">
              <span className="slug-input-group__prefix">/pillar-sorter/</span>
              <input
                id="cfg-slug"
                type="text"
                autoCorrect="off"
                spellCheck={false}
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
              />
            </div>
          </div>
          <div className="pillar-field">
            <label htmlFor="cfg-pillar-root">Google Drive Folder ID (hoặc path) của thư mục Pillar</label>
            <input
              id="cfg-pillar-root"
              type="text"
              value={pillarRootRef}
              onChange={(e) => setPillarRootRef(e.target.value)}
              autoCorrect="off"
              spellCheck={false}
            />
          </div>
          <div className="pillar-field">
            <label htmlFor="cfg-threshold">Ngưỡng tin cậy tự động (0.50 – 0.99)</label>
            <input
              id="cfg-threshold"
              type="text"
              inputMode="decimal"
              value={threshold}
              onChange={(e) => setThreshold(e.target.value)}
              aria-describedby="cfg-threshold-hint"
            />
            <span id="cfg-threshold-hint" className="pillar-field__hint">
              Ảnh có điểm tin cậy thấp hơn ngưỡng này sẽ được gắn cờ giáp ranh để bạn duyệt nhanh.
            </span>
          </div>

          <div className="pillar-check-row">
            <input
              id="cfg-auto-commit"
              type="checkbox"
              checked={autoCommit}
              onChange={(e) => setAutoCommit(e.target.checked)}
            />
            <label htmlFor="cfg-auto-commit">
              Tự động copy thẳng vào Pillar không cần dừng duyệt giáp ranh (Auto-commit)
            </label>
          </div>
          <div className="pillar-check-row">
            <input
              id="cfg-anh-goc"
              type="checkbox"
              checked={alsoAnhGoc}
              onChange={(e) => setAlsoAnhGoc(e.target.checked)}
            />
            <label htmlFor="cfg-anh-goc">
              Khi xuất JPG từ RAW-only, lưu thêm 1 bản song song vào &lt;đợt chụp&gt;/Ảnh gốc
            </label>
          </div>
          <div className="pillar-check-row">
            <input
              id="cfg-watch"
              type="checkbox"
              checked={watchEnabled}
              onChange={(e) => setWatchEnabled(e.target.checked)}
            />
            <label htmlFor="cfg-watch">Tự động theo dõi và xử lý mỗi khi có folder chụp mới</label>
          </div>
        </fieldset>

        <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
          <button type="button" className="btn-danger-outline" onClick={() => void onDeleted()}>
            <Trash2 size={15} /> Gỡ dự án khỏi app (không xóa file gốc)
          </button>
          <button type="submit" className="btn-primary" disabled={saving}>
            <Check size={15} /> Lưu thay đổi
          </button>
        </div>
      </form>

      {/* Learned rules from Art Director */}
      <form className="pillar-card pillar-form" onSubmit={handleAddRule} aria-labelledby="fb-heading">
        <h2 id="fb-heading" style={{ margin: 0, fontSize: '1rem' }}>
          Quy tắc đã học riêng cho {project.name} ({feedbackRules.length})
        </h2>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <label htmlFor="new-fb-rule" className="sr-only">
            Thêm quy tắc bổ sung cho AI
          </label>
          <input
            id="new-fb-rule"
            type="text"
            value={newRule}
            onChange={(e) => setNewRule(e.target.value)}
            placeholder="VD: Ảnh đầu bếp thấy mặt đứng quầy luôn xếp vào Không gian..."
            style={{
              flex: '1 1 280px',
              minHeight: 42,
              padding: '0 12px',
              border: '1px solid #c9d3e2',
              borderRadius: 10,
            }}
          />
          <button type="submit" className="btn-soft" disabled={addingRule || !newRule.trim()}>
            <Sparkles size={15} /> Thêm quy tắc
          </button>
        </div>
        {feedbackRules.length > 0 ? (
          <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'grid', gap: 8 }}>
            {feedbackRules.map((r) => (
              <li
                key={r.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  padding: '9px 12px',
                  border: '1px solid var(--line)',
                  borderRadius: 10,
                  background: '#fafbfd',
                  fontSize: '0.84rem',
                }}
              >
                <span>{r.rule_text}</span>
                <button
                  type="button"
                  className="btn-outline"
                  style={{ minHeight: 32, padding: '0 8px' }}
                  aria-label="Xóa quy tắc"
                  onClick={async () => {
                    await api.deleteFeedbackRule(r.id);
                    onRulesChanged();
                  }}
                >
                  <Trash2 size={13} />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </form>
    </div>
  );
}

function AddProjectDialog({
  open,
  presets,
  api,
  driveEmail,
  onClose,
  onCreated,
}: {
  open: boolean;
  presets: PillarPreset[];
  api: PillarApiClient;
  driveEmail: string;
  onClose: () => void;
  onCreated: (proj: PillarProject) => void;
}) {
  const dlgRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useLightDismissDialog(dlgRef, open, onClose);

  const [step, setStep] = useState<'browse' | 'confirm'>('browse');
  const [browseData, setBrowseData] = useState<DriveBrowseResult | null>(null);
  const [browseSearch, setBrowseSearch] = useState('');
  const [browsing, setBrowsing] = useState(false);
  const [inspecting, setInspecting] = useState(false);

  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [rootRef, setRootRef] = useState('');
  const [sourceRef, setSourceRef] = useState('');
  const [pillarRootRef, setPillarRootRef] = useState('');
  const [pillarRootRel, setPillarRootRel] = useState('Source/Ảnh Pillar');
  const [presetId, setPresetId] = useState('fnb_2_pillar');
  const [autoCommit, setAutoCommit] = useState(false);
  const [alsoAnhGoc, setAlsoAnhGoc] = useState(false);
  const [errors, setErrors] = useState<{ name?: string; sourceRef?: string; form?: string }>({});
  const [submitting, setSubmitting] = useState(false);

  const nameRef = useRef<HTMLInputElement>(null);
  const srcRef = useRef<HTMLInputElement>(null);

  const loadFolder = useCallback(
    async (folderId = '') => {
      setBrowsing(true);
      setErrors({});
      try {
        const res = await api.browseDrive(folderId);
        setBrowseData(res);
      } catch (err) {
        setErrors({ form: err instanceof Error ? err.message : 'Không tải được thư mục Google Drive.' });
      } finally {
        setBrowsing(false);
      }
    },
    [api],
  );

  useEffect(() => {
    if (open) {
      setStep('browse');
      setBrowseSearch('');
      setErrors({});
      void loadFolder('');
    }
  }, [open, loadFolder]);

  async function handlePickDriveFolder(folderId: string) {
    setInspecting(true);
    setErrors({});
    try {
      const info = await api.inspectDriveProject(folderId);
      setName(info.name);
      setSlug(info.suggested_slug || slugifyProjectName(info.name));
      setRootRef(info.root_ref);
      setSourceRef(info.source_ref);
      setPillarRootRef(info.pillar_root_ref);
      setPillarRootRel(info.pillar_root_rel);
      setPresetId(info.suggested_preset);
      setStep('confirm');
    } catch (err) {
      setErrors({ form: err instanceof Error ? err.message : 'Không đọc được cấu trúc dự án này.' });
    } finally {
      setInspecting(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const nextErr: { name?: string; sourceRef?: string } = {};
    if (!name.trim()) nextErr.name = 'Vui lòng nhập tên dự án.';
    if (!sourceRef.trim()) nextErr.sourceRef = 'Vui lòng chọn thư mục Source trên Google Drive.';
    if (nextErr.name || nextErr.sourceRef) {
      setErrors(nextErr);
      if (nextErr.name) nameRef.current?.focus();
      else srcRef.current?.focus();
      return;
    }

    setSubmitting(true);
    setErrors({});
    try {
      const preset = presets.find((p) => p.id === presetId);
      const { project } = await api.createProject({
        name: name.trim(),
        slug: slugifyProjectName(slug || name),
        root_ref: rootRef.trim() || undefined,
        source_ref: sourceRef.trim(),
        pillar_root_ref: pillarRootRef.trim() || undefined,
        pillar_root_rel: pillarRootRel.trim() || 'Source/Ảnh Pillar',
        preset_id: presetId,
        default_pillar_key: preset?.default_pillar_key || 'space',
        auto_commit: autoCommit,
        also_save_anh_goc: alsoAnhGoc,
        watch_enabled: true,
        confidence_threshold: 0.85,
      });
      onCreated(project);
    } catch (err) {
      setErrors({ form: err instanceof Error ? err.message : 'Tạo dự án thất bại.' });
    } finally {
      setSubmitting(false);
    }
  }

  const visibleFolders = useMemo(() => {
    const q = browseSearch.trim().toLowerCase();
    const list = browseData?.folders || [];
    if (!q) return list;
    return list.filter((f) => f.name.toLowerCase().includes(q));
  }, [browseData, browseSearch]);

  return (
    <dialog
      ref={dlgRef}
      className="pillar-dialog"
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div className="pillar-dialog__head">
        <div>
          <h1 id={titleId}>
            {step === 'browse' ? 'Chọn Project từ Google Drive' : 'Xác nhận Slug & Pillar'}
          </h1>
          {driveEmail ? (
            <div style={{ fontSize: '0.76rem', color: 'var(--muted)', marginTop: 2 }}>
              Đang duyệt: {driveEmail} · {browseData?.folder_name || 'Projects'}
            </div>
          ) : null}
        </div>
        <button type="button" className="btn-outline" style={{ minHeight: 34, padding: '0 8px' }} onClick={onClose} aria-label="Đóng">
          <X size={16} />
        </button>
      </div>

      {step === 'browse' ? (
        <div className="pillar-dialog__body">
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            {browseData?.parent_ref ? (
              <button
                type="button"
                className="btn-outline"
                style={{ minHeight: 38, padding: '0 10px' }}
                onClick={() => void loadFolder(browseData.parent_ref)}
              >
                <ArrowLeft size={14} /> Lên 1 cấp
              </button>
            ) : null}
            <input
              type="search"
              autoFocus
              value={browseSearch}
              onChange={(e) => setBrowseSearch(e.target.value)}
              placeholder="Tìm tên dự án trong Google Drive..."
              autoCorrect="off"
              spellCheck={false}
              style={{
                flex: '1 1 220px',
                minHeight: 40,
                padding: '0 12px',
                border: '1px solid #c9d3e2',
                borderRadius: 10,
              }}
            />
            <button type="button" className="btn-outline" onClick={() => setStep('confirm')}>
              Nhập tay
            </button>
          </div>

          {errors.form ? (
            <div className="pillar-field__error" role="alert">
              {errors.form}
            </div>
          ) : null}

          <div className="drive-picker-list" aria-busy={browsing || inspecting}>
            {browsing ? (
              <div style={{ padding: 20, textAlign: 'center', color: 'var(--muted)', fontSize: '0.84rem' }}>
                Đang tải danh sách thư mục từ Google Drive...
              </div>
            ) : visibleFolders.length === 0 ? (
              <div style={{ padding: 20, textAlign: 'center', color: 'var(--muted)', fontSize: '0.84rem' }}>
                Không thấy thư mục con nào phù hợp.
              </div>
            ) : (
              visibleFolders.map((f) => (
                <div className="drive-picker-row" key={f.id}>
                  <button
                    type="button"
                    className="drive-picker-row__name"
                    onClick={() => void loadFolder(f.id)}
                    title="Mở thư mục con"
                  >
                    <Folder size={16} color="#2556d8" />
                    <span>{f.name}</span>
                    <ChevronRight size={14} color="#98a2b3" />
                  </button>
                  <button
                    type="button"
                    className="btn-soft"
                    style={{ minHeight: 34, padding: '0 11px', fontSize: '0.78rem' }}
                    disabled={inspecting}
                    onClick={() => void handlePickDriveFolder(f.id)}
                  >
                    {inspecting ? 'Đang đọc...' : 'Chọn dự án'}
                  </button>
                </div>
              ))
            )}
          </div>

          <div className="pillar-dialog__foot">
            <button type="button" className="btn-outline" onClick={onClose}>
              Đóng
            </button>
          </div>
        </div>
      ) : (
        <form className="pillar-dialog__body pillar-form" onSubmit={handleSubmit} noValidate>
          <div className="pillar-field">
            <label htmlFor="add-proj-name">
              Tên dự án <span aria-hidden="true">*</span>
            </label>
            <input
              ref={nameRef}
              id="add-proj-name"
              name="name"
              type="text"
              required
              autoFocus
              value={name}
              aria-invalid={Boolean(errors.name)}
              onChange={(e) => {
                const v = e.target.value;
                setName(v);
                setSlug(slugifyProjectName(v));
                if (errors.name) setErrors((prev) => ({ ...prev, name: undefined }));
              }}
              placeholder="VD: Nanatsu, Tempura Akimitsu..."
            />
            {errors.name ? (
              <span className="pillar-field__error" role="alert">
                {errors.name}
              </span>
            ) : null}
          </div>

          <div className="pillar-field">
            <label htmlFor="add-proj-slug">Đường dẫn Slug trên app.hangdoistudio.vn</label>
            <div className="slug-input-group">
              <span className="slug-input-group__prefix">/pillar-sorter/</span>
              <input
                id="add-proj-slug"
                name="slug"
                type="text"
                autoCorrect="off"
                spellCheck={false}
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
                placeholder="tempura-akimitsu"
              />
            </div>
          </div>

          <div className="pillar-field">
            <label htmlFor="add-proj-src">
              Google Drive Source Folder ID <span aria-hidden="true">*</span>
            </label>
            <input
              ref={srcRef}
              id="add-proj-src"
              name="source_ref"
              type="text"
              required
              autoCorrect="off"
              spellCheck={false}
              value={sourceRef}
              aria-invalid={Boolean(errors.sourceRef)}
              onChange={(e) => setSourceRef(e.target.value)}
            />
            <span className="pillar-field__hint">
              Thư mục Pillar dự kiến: <b>{pillarRootRel}</b>
            </span>
          </div>

          <fieldset className="pillar-fieldset">
            <legend>Chọn bộ Pillar mặc định</legend>
            <div className="pillar-radio-list">
              {presets.map((pr) => (
                <label className="pillar-radio-option" key={pr.id}>
                  <input
                    type="radio"
                    name="add_preset"
                    value={pr.id}
                    checked={presetId === pr.id}
                    onChange={() => setPresetId(pr.id)}
                  />
                  <span>
                    <strong style={{ display: 'block', fontSize: '0.86rem' }}>{pr.label}</strong>
                    <small style={{ color: 'var(--muted)', fontSize: '0.76rem' }}>{pr.description}</small>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          <div>
            <div className="pillar-check-row">
              <input id="add-auto" type="checkbox" checked={autoCommit} onChange={(e) => setAutoCommit(e.target.checked)} />
              <label htmlFor="add-auto">Chạy Cloud tự động copy vào Pillar (không dừng duyệt ảnh giáp ranh)</label>
            </div>
            <div className="pillar-check-row">
              <input id="add-ag" type="checkbox" checked={alsoAnhGoc} onChange={(e) => setAlsoAnhGoc(e.target.checked)} />
              <label htmlFor="add-ag">Lưu thêm bản Ảnh gốc khi xuất từ RAW-only</label>
            </div>
          </div>

          {errors.form ? (
            <div className="pillar-field__error" role="alert">
              {errors.form}
            </div>
          ) : null}

          <div className="pillar-dialog__foot">
            <button type="button" className="btn-outline" onClick={() => setStep('browse')}>
              <ArrowLeft size={14} /> Chọn lại từ Drive
            </button>
            <button type="submit" className="btn-primary" disabled={submitting}>
              <FolderPlus size={15} /> {submitting ? 'Đang lưu...' : 'Tạo & Mở dự án'}
            </button>
          </div>
        </form>
      )}
    </dialog>
  );
}

function DriveConnectDialog({
  open,
  status,
  isUsingBrowserOAuth,
  onClose,
  onRefreshCloud,
  onConnectPersonal,
  onUseStudioCloud,
}: {
  open: boolean;
  status: DriveStatus | null;
  isUsingBrowserOAuth: boolean;
  onClose: () => void;
  onRefreshCloud: () => Promise<void>;
  onConnectPersonal: () => Promise<void>;
  onUseStudioCloud: () => Promise<void>;
}) {
  const dlgRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useLightDismissDialog(dlgRef, open, onClose);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const usedGb = status?.storage_used_bytes ? (status.storage_used_bytes / 1e9).toFixed(1) : '0';
  const limitGb = status?.storage_limit_bytes ? (status.storage_limit_bytes / 1e9).toFixed(0) : '—';

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setErr('');
    try {
      await fn();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Thao tác thất bại.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={dlgRef}
      className="pillar-dialog"
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div className="pillar-dialog__head">
        <h1 id={titleId}>Kết nối Google Drive (Cloud)</h1>
        <button type="button" className="btn-outline" style={{ minHeight: 34, padding: '0 8px' }} onClick={onClose} aria-label="Đóng">
          <X size={16} />
        </button>
      </div>
      <div className="pillar-dialog__body">
        <div className="drive-status-card">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <strong>{status?.email || 'Chưa có thông tin tài khoản'}</strong>
            <span className={status?.connected ? 'pillar-badge pillar-badge--green' : 'pillar-badge pillar-badge--red'}>
              {status?.connected ? (isUsingBrowserOAuth ? 'OAuth trình duyệt' : 'Cloud VPS 24/7') : 'Mất kết nối'}
            </span>
          </div>
          <div style={{ fontSize: '0.82rem', color: 'var(--muted)' }}>
            Thư mục gốc: <b>{status?.root_folder_name || 'Projects'}</b> · Dung lượng Drive: <b>{usedGb} GB</b> /{' '}
            {limitGb} GB
          </div>
          <div style={{ fontSize: '0.78rem', color: 'var(--muted)', lineHeight: 1.45 }}>
            Mọi tác vụ xuất RAW, ghép Contact Sheet và copy Pillar chạy hoàn toàn trên <b>Cloud VPS</b> — không cần mở
            máy cá nhân hay tốn ổ cứng local.
          </div>
        </div>

        {err ? (
          <div className="pillar-field__error" role="alert">
            {err}
          </div>
        ) : null}

        <div style={{ display: 'grid', gap: 8 }}>
          <button
            type="button"
            className="btn-primary"
            disabled={busy}
            onClick={() => void run(onConnectPersonal)}
          >
            <Cloud size={15} /> Tự kết nối / Đổi tài khoản Google Drive (OAuth)
          </button>
          {isUsingBrowserOAuth ? (
            <button type="button" className="btn-soft" disabled={busy} onClick={() => void run(onUseStudioCloud)}>
              <RefreshCw size={15} /> Quay về Studio Cloud Drive mặc định (24/7)
            </button>
          ) : (
            <button type="button" className="btn-outline" disabled={busy} onClick={() => void run(onRefreshCloud)}>
              <RefreshCw size={15} /> Kiểm tra &amp; làm mới kết nối Cloud Drive
            </button>
          )}
        </div>
      </div>
    </dialog>
  );
}

function ServerConfigDialog({
  open,
  currentUrl,
  geminiConfigured,
  geminiModel,
  canConfigureGemini,
  api,
  onClose,
  onSave,
  onGeminiSaved,
}: {
  open: boolean;
  currentUrl: string;
  geminiConfigured: boolean;
  geminiModel: string;
  canConfigureGemini: boolean;
  api: PillarApiClient;
  onClose: () => void;
  onSave: (url: string) => void;
  onGeminiSaved: () => void;
}) {
  const dlgRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useLightDismissDialog(dlgRef, open, onClose);
  const [url, setUrl] = useState(currentUrl);
  const [geminiKey, setGeminiKey] = useState('');
  const [model, setModel] = useState(geminiModel);
  const [savingKey, setSavingKey] = useState(false);
  const [keyError, setKeyError] = useState('');

  useEffect(() => {
    setUrl(currentUrl);
    setModel(geminiModel);
    setGeminiKey('');
    setKeyError('');
  }, [currentUrl, geminiModel, open]);

  async function handleSaveGemini(e: React.FormEvent) {
    e.preventDefault();
    if (!geminiKey.trim()) return;
    setSavingKey(true);
    setKeyError('');
    try {
      await api.setGeminiKey(geminiKey.trim(), model.trim() || undefined);
      setGeminiKey('');
      onGeminiSaved();
      onClose();
    } catch (err) {
      setKeyError(err instanceof Error ? err.message : 'Không lưu được Gemini API key.');
    } finally {
      setSavingKey(false);
    }
  }

  return (
    <dialog
      ref={dlgRef}
      className="pillar-dialog"
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div className="pillar-dialog__head">
        <h1 id={titleId}>Máy chủ &amp; AI Vision</h1>
        <button type="button" className="btn-outline" style={{ minHeight: 34, padding: '0 8px' }} onClick={onClose} aria-label="Đóng">
          <X size={16} />
        </button>
      </div>
      <div className="pillar-dialog__body">
        <form
          className="pillar-form"
          onSubmit={(e) => {
            e.preventDefault();
            onSave(url);
          }}
        >
          <div className="pillar-field">
            <label htmlFor="srv-url">API Base URL</label>
            <input
              id="srv-url"
              type="url"
              required
              autoFocus
              autoCorrect="off"
              spellCheck={false}
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://tether.hangdoistudio.vn/pillar-api"
            />
            <span className="pillar-field__hint">
              Production: <code>https://tether.hangdoistudio.vn/pillar-api</code> · Local Mac:{' '}
              <code>http://127.0.0.1:8789</code>
            </span>
          </div>
          <div className="pillar-dialog__foot">
            <button type="submit" className="btn-primary">
              <Check size={15} /> Lưu URL máy chủ
            </button>
          </div>
        </form>

        {canConfigureGemini ? (
          <form className="pillar-fieldset pillar-form" onSubmit={handleSaveGemini}>
            <legend>
              Gemini Vision API ({geminiConfigured ? 'Đã cấu hình' : 'Chưa gắn key — đang ở chế độ duyệt tay'})
            </legend>
            <div className="pillar-field">
              <label htmlFor="srv-gem-key">GEMINI_API_KEY (lưu bảo mật trong .env trên VPS)</label>
              <input
                id="srv-gem-key"
                type="password"
                autoComplete="off"
                value={geminiKey}
                onChange={(e) => setGeminiKey(e.target.value)}
                placeholder={geminiConfigured ? 'Nhập key mới để thay đổi...' : 'AIza...'}
              />
            </div>
            <div className="pillar-field">
              <label htmlFor="srv-gem-model">Model Vision</label>
              <input
                id="srv-gem-model"
                type="text"
                autoCorrect="off"
                spellCheck={false}
                value={model}
                onChange={(e) => setModel(e.target.value)}
              />
            </div>
            {keyError ? (
              <span className="pillar-field__error" role="alert">
                {keyError}
              </span>
            ) : null}
            <div className="pillar-dialog__foot">
              <button type="submit" className="btn-soft" disabled={savingKey || !geminiKey.trim()}>
                <Sparkles size={15} /> {savingKey ? 'Đang lưu...' : 'Lưu Gemini Key'}
              </button>
            </div>
          </form>
        ) : null}
      </div>
    </dialog>
  );
}

function LightboxDialog({
  item,
  onClose,
}: {
  item: { title: string; subtitle: string; src: string } | null;
  onClose: () => void;
}) {
  const dlgRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useLightDismissDialog(dlgRef, Boolean(item), onClose);

  return (
    <dialog
      ref={dlgRef}
      className="pillar-dialog pillar-dialog--wide"
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div className="pillar-dialog__head">
        <div>
          <h1 id={titleId}>{item?.title || 'Xem ảnh'}</h1>
          {item?.subtitle ? (
            <div style={{ fontSize: '0.8rem', color: 'var(--muted)', marginTop: 2 }}>{item.subtitle}</div>
          ) : null}
        </div>
        <button type="button" className="btn-outline" style={{ minHeight: 34, padding: '0 8px' }} onClick={onClose} aria-label="Đóng">
          <X size={16} />
        </button>
      </div>
      <div className="pillar-dialog__body">
        {item ? <img className="lightbox-img" src={item.src} alt={item.title} /> : null}
      </div>
    </dialog>
  );
}
