import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  Film,
  FolderInput,
  Image as ImageIcon,
  Layers,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import {
  isVideoJobActive,
  PillarApiClient,
  qualityFlagLabel,
  shotSizeLabel,
  videoJobStatusLabel,
} from './lib/pillar-api';
import type {
  PillarDef,
  PillarProject,
  ServiceHealth,
  VideoItem,
  VideoJob,
  VideoShootScan,
} from './lib/pillar-api';

export type VideoConfirmRequest = {
  title: string;
  description: string;
  confirmLabel: string;
  tone?: 'primary' | 'danger';
  onConfirm: () => void | Promise<void>;
};

const VIDEO_PAGE_SIZE = 48;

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

function formatDuration(sec: number): string {
  if (!sec || sec <= 0) return '—';
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function orientationLabel(ori: string): string {
  if (ori === 'vertical') return '9:16';
  if (ori === 'horizontal') return '16:9';
  return '1:1';
}

function HoverScrubVideoThumb({
  item,
  api,
  onOpen,
}: {
  item: VideoItem;
  api: PillarApiClient;
  onOpen: () => void;
}) {
  const maxFrames = Math.max(1, Math.min(4, item.frame_count || 1));
  const [frameIdx, setFrameIdx] = useState(0);
  const [failed, setFailed] = useState(false);

  const frameName = (['f0.jpg', 'f1.jpg', 'f2.jpg', 'f3.jpg'] as const)[Math.min(frameIdx, maxFrames - 1)];
  const src = api.videoFrameUrl(item.job_id, item.id, frameName);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  const handleMouseMove = (e: ReactMouseEvent<HTMLButtonElement>) => {
    if (maxFrames <= 1) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = Math.max(0, Math.min(0.999, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const nextIdx = Math.floor(relX * maxFrames);
    if (nextIdx !== frameIdx) setFrameIdx(nextIdx);
  };

  return (
    <button
      type="button"
      className="review-card__thumb-btn"
      onClick={onOpen}
      onMouseMove={handleMouseMove}
      onMouseLeave={() => setFrameIdx(0)}
      aria-label={`Xem chi tiết clip ${item.filename}`}
    >
      {failed ? (
        <div className="review-card__fallback">
          <Film size={24} />
          <span>Không có ảnh xem trước</span>
        </div>
      ) : (
        <img
          src={src}
          alt={`${item.filename} — ${item.summary_vi || item.shoot_name}`}
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
        />
      )}

      {maxFrames > 1 ? (
        <div className="video-scrub-bars" aria-hidden="true">
          {Array.from({ length: maxFrames }).map((_, i) => (
            <span key={i} className={`video-scrub-bars__seg ${i === frameIdx ? 'is-active' : ''}`} />
          ))}
        </div>
      ) : null}
    </button>
  );
}

export function PillarVideoWorkspace({
  project,
  api,
  health,
  busyMsg,
  onSetBusy,
  onBanner,
  onRequestConfirm,
  onProjectsRefresh,
  onRulesChanged,
  onOpenSettings,
}: {
  project: PillarProject;
  api: PillarApiClient;
  health: ServiceHealth | null;
  busyMsg: string;
  onSetBusy: (msg: string) => void;
  onBanner: (b: { tone: 'info' | 'error'; text: string } | null) => void;
  onRequestConfirm: (state: VideoConfirmRequest) => void;
  onProjectsRefresh: () => Promise<void>;
  onRulesChanged: () => Promise<void>;
  onOpenSettings: () => void;
}) {
  const totalIndexed = project.video_stats?.total_indexed ?? 0;
  const needsReviewTotal = project.video_stats?.needs_review ?? 0;
  const movedTotal = project.video_stats?.moved_count ?? 0;

  const [subTab, setSubTab] = useState<'library' | 'shoots'>(() => (totalIndexed > 0 ? 'library' : 'shoots'));
  const [shoots, setShoots] = useState<VideoShootScan[]>([]);
  const [jobs, setJobs] = useState<VideoJob[]>([]);
  const [loadingShoots, setLoadingShoots] = useState(false);

  // Darkroom library state
  const [items, setItems] = useState<VideoItem[]>([]);
  const [itemsTotal, setItemsTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [loadingItems, setLoadingItems] = useState(false);

  // Filters
  const [pillarFilter, setPillarFilter] = useState<string>('all'); // 'all' | 'needs_review' | pillar_key
  const [shootFilter, setShootFilter] = useState<string>('');
  const [oriFilter, setOriFilter] = useState<string>('');
  const [shotSizeFilter, setShotSizeFilter] = useState<string>('');
  const [searchText, setSearchText] = useState<string>('');

  // Multi-select clip cart
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const lastIdxRef = useRef<number | null>(null);

  // Lightbox
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);

  const activeJobs = useMemo(() => jobs.filter((j) => isVideoJobActive(j.status)), [jobs]);
  const hasActiveJob = activeJobs.length > 0;

  const loadShootsAndJobs = useCallback(
    async (scanDrive = true, showSkeleton = false) => {
      if (showSkeleton) setLoadingShoots(true);
      try {
        const jb = await api.listVideoJobs(project.id);
        setJobs(jb.jobs);
        if (scanDrive) {
          const sh = await api.scanVideoShoots(project.id);
          setShoots(sh.shoots);
        }
      } catch (err) {
        onBanner({
          tone: 'error',
          text: err instanceof Error ? err.message : 'Không quét được danh sách đợt quay video.',
        });
      } finally {
        if (showSkeleton) setLoadingShoots(false);
      }
    },
    [api, project.id, onBanner],
  );

  const loadItems = useCallback(
    async (overridePage?: number) => {
      const targetPage = overridePage ?? page;
      setLoadingItems(true);
      try {
        const res = await api.listVideoItems({
          project_id: project.id,
          status: 'indexed',
          only_review: pillarFilter === 'needs_review',
          pillar_key: pillarFilter !== 'all' && pillarFilter !== 'needs_review' ? pillarFilter : undefined,
          shoot_name: shootFilter || undefined,
          orientation: oriFilter || undefined,
          shot_size: shotSizeFilter || undefined,
          search: searchText.trim() || undefined,
          limit: VIDEO_PAGE_SIZE,
          offset: targetPage * VIDEO_PAGE_SIZE,
        });
        setItems(res.items);
        setItemsTotal(res.total);
      } catch (err) {
        onBanner({
          tone: 'error',
          text: err instanceof Error ? err.message : 'Không tải được kho video.',
        });
      } finally {
        setLoadingItems(false);
      }
    },
    [api, project.id, page, pillarFilter, shootFilter, oriFilter, shotSizeFilter, searchText, onBanner],
  );

  // Reset when switching project
  useEffect(() => {
    setSubTab((project.video_stats?.total_indexed ?? 0) > 0 ? 'library' : 'shoots');
    setPillarFilter('all');
    setShootFilter('');
    setOriFilter('');
    setShotSizeFilter('');
    setSearchText('');
    setPage(0);
    setSelectedIds([]);
    setLightboxIdx(null);
    void loadShootsAndJobs(true, true);
  }, [project.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Fetch filtered/paginated library items
  useEffect(() => {
    if (subTab !== 'library') return;
    const t = window.setTimeout(() => {
      void loadItems();
    }, 180);
    return () => window.clearTimeout(t);
  }, [subTab, loadItems]);

  // Poll while a video job is running
  useEffect(() => {
    if (!hasActiveJob) return;
    const timer = window.setInterval(() => {
      void loadShootsAndJobs(false, false);
      void onProjectsRefresh();
      if (subTab === 'library') void loadItems();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [hasActiveJob, loadShootsAndJobs, onProjectsRefresh, subTab, loadItems]);

  // ==================== Actions ====================

  const executeRunVideoShoot = async (shoot: VideoShootScan, extractAllFilmstrip: boolean) => {
    onSetBusy(
      extractAllFilmstrip
        ? `Đang quét đợt ${shoot.shoot_name} (trích 4 khung hình toàn bộ clip)…`
        : `Đang bắt đầu quét nhanh video đợt ${shoot.shoot_name}…`,
    );
    onBanner(null);
    try {
      await api.runVideoShoot(project.id, shoot.shoot_name, shoot.shoot_ref, extractAllFilmstrip);
      await loadShootsAndJobs(false, false);
      onBanner({
        tone: 'info',
        text: `Đang lập chỉ mục video đợt "${shoot.shoot_name}". Tiến độ tự động cập nhật bên trên.`,
      });
    } catch (err) {
      onBanner({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Không thể bắt đầu quét video cho đợt này.',
      });
    } finally {
      onSetBusy('');
    }
  };

  const handleRunVideoShoot = (shoot: VideoShootScan, extractAllFilmstrip: boolean) => {
    if (!health?.gemini_configured) {
      onRequestConfirm({
        title: 'AI phân loại đang tắt',
        description: `Hệ thống chưa có mã khóa Gemini AI. Nếu tiếp tục quét đợt "${shoot.shoot_name}", hệ thống vẫn trích khung hình, đọc thông số Sony XML và đưa clip vào Kho Video để bạn tìm & gán Pillar thủ công.`,
        confirmLabel: 'Tiếp tục quét video',
        tone: 'primary',
        onConfirm: () => executeRunVideoShoot(shoot, extractAllFilmstrip),
      });
      return;
    }
    void executeRunVideoShoot(shoot, extractAllFilmstrip);
  };

  const handleCancelJob = async (jobId: string) => {
    try {
      await api.cancelVideoJob(jobId);
      onBanner({ tone: 'info', text: 'Đã yêu cầu dừng lượt quét video.' });
    } catch (err) {
      onBanner({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Không dừng được lượt quét video.',
      });
    }
  };

  const confirmDiscardJob = (job: VideoJob) => {
    onRequestConfirm({
      title: `Xóa chỉ mục video của đợt "${job.shoot_name}"?`,
      description:
        'Chỉ mục tìm kiếm và ảnh xem trước của lượt quét này sẽ bị xóa để bạn quét lại từ đầu (ví dụ sau khi bật AI Gemini). Toàn bộ file video 4K gốc trên Google Drive được giữ nguyên.',
      confirmLabel: 'Xóa chỉ mục để quét lại',
      tone: 'danger',
      onConfirm: async () => {
        onSetBusy(`Đang xóa chỉ mục đợt ${job.shoot_name}…`);
        try {
          await api.discardVideoJob(job.id);
          await loadShootsAndJobs(true, false);
          await onProjectsRefresh();
          if (subTab === 'library') await loadItems(0);
          onBanner({ tone: 'info', text: `Đã xóa chỉ mục đợt "${job.shoot_name}".` });
        } catch (err) {
          onBanner({
            tone: 'error',
            text: err instanceof Error ? err.message : 'Không xóa được chỉ mục video.',
          });
        } finally {
          onSetBusy('');
        }
      },
    });
  };

  const confirmMoveShoot = (shoot: VideoShootScan) => {
    onRequestConfirm({
      title: `Chia thư mục gốc cho đợt "${shoot.shoot_name}" (0 GB dung lượng thêm)?`,
      description: `Hệ thống sẽ di chuyển ${shoot.indexed_clips} clip đã phân loại (đi kèm toàn bộ file .XML chống rung của Sony) vào thư mục "Video Pillar/<Nhóm Pillar>" trên Google Drive. Thao tác này tốn 0 byte dung lượng Drive và đọc trực tiếp được trong CapCut/Premiere trên Mac. Chỉ nên dùng trước khi kéo clip vào timeline cũ.`,
      confirmLabel: 'Di chuyển vào Video Pillar',
      tone: 'primary',
      onConfirm: async () => {
        onSetBusy(`Đang di chuyển clip & XML đợt ${shoot.shoot_name} vào Video Pillar…`);
        try {
          const res = await api.moveVideoShootToPillar(project.id, shoot.shoot_name);
          await loadShootsAndJobs(true, false);
          await onProjectsRefresh();
          if (subTab === 'library') await loadItems();
          onBanner({
            tone: 'info',
            text: `Đã di chuyển ${res.moved} clip${res.moved_xml > 0 ? ` cùng ${res.moved_xml} file XML` : ''} vào thư mục Video Pillar (0 byte dung lượng thêm).`,
          });
        } catch (err) {
          onBanner({
            tone: 'error',
            text: err instanceof Error ? err.message : 'Không thể di chuyển clip vào Video Pillar.',
          });
        } finally {
          onSetBusy('');
        }
      },
    });
  };

  const handleOverride = useCallback(
    async (item: VideoItem, newPillarKey: string, learnRuleText = '') => {
      if (item.pillar_key === newPillarKey && item.reviewed_by_human && !learnRuleText.trim()) return;
      try {
        const res = await api.overrideVideoItem(item.id, newPillarKey, learnRuleText);
        setItems((prev) => prev.map((x) => (x.id === item.id ? res.item : x)));
        void onProjectsRefresh();
        if (learnRuleText.trim()) {
          await onRulesChanged();
          onBanner({ tone: 'info', text: 'Đã đổi nhóm Pillar cho clip và ghi nhớ quy tắc cho AI.' });
        }
      } catch (err) {
        onBanner({
          tone: 'error',
          text: err instanceof Error ? err.message : 'Không đổi được nhóm Pillar cho clip.',
        });
      }
    },
    [api, onProjectsRefresh, onRulesChanged, onBanner],
  );

  const handleBatchOverride = async (newPillarKey: string) => {
    if (selectedIds.length === 0) return;
    const pName = project.pillars.find((p) => p.key === newPillarKey)?.name || newPillarKey;
    onSetBusy(`Đang chuyển ${selectedIds.length} clip sang nhóm "${pName}"…`);
    try {
      const res = await api.batchOverrideVideoItems(selectedIds, newPillarKey);
      const map = new Map(res.items.map((x) => [x.id, x]));
      setItems((prev) => prev.map((x) => map.get(x.id) || x));
      setSelectedIds([]);
      await onProjectsRefresh();
      onBanner({ tone: 'info', text: `Đã chuyển ${res.count} clip sang nhóm "${pName}".` });
    } catch (err) {
      onBanner({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Không đổi được nhóm hàng loạt.',
      });
    } finally {
      onSetBusy('');
    }
  };

  const handleCopySelectedBin = async () => {
    const picked = items.filter((it) => selectedIds.includes(it.id));
    if (picked.length === 0) return;
    const lines = picked.map((it) => {
      const pName = project.pillars.find((p) => p.key === it.pillar_key)?.name || it.pillar_key;
      return `- ${it.filename} [${pName} · ${formatDuration(it.duration_sec)} · ${orientationLabel(it.orientation)}] — ${it.summary_vi} | ${it.drive_link || ''}`;
    });
    const text = `Danh sách chọn clip (${project.name} — ${picked.length} clip):\n` + lines.join('\n');
    try {
      await navigator.clipboard.writeText(text);
      onBanner({
        tone: 'info',
        text: `Đã sao chép danh sách ${picked.length} clip kèm link Google Drive gốc.`,
      });
    } catch {
      onBanner({ tone: 'error', text: 'Trình duyệt không cho phép sao chép tự động.' });
    }
  };

  const handleExtractFilmstrip = useCallback(
    async (item: VideoItem) => {
      onSetBusy(`Đang trích 4 khung hình (HTTP Range) cho ${item.filename}…`);
      try {
        const res = await api.extractVideoFilmstrip(item.id);
        setItems((prev) => prev.map((x) => (x.id === item.id ? res.item : x)));
        onBanner({ tone: 'info', text: `Đã trích xong 4 khung hình cho clip ${item.filename}.` });
      } catch (err) {
        onBanner({
          tone: 'error',
          text: err instanceof Error ? err.message : 'Không trích được 4 khung hình cho clip này.',
        });
      } finally {
        onSetBusy('');
      }
    },
    [api, onSetBusy, onBanner],
  );

  const toggleSelect = (idx: number, itemId: string, shiftKey: boolean) => {
    setSelectedIds((prev) => {
      const set = new Set(prev);
      if (shiftKey && lastIdxRef.current !== null) {
        const start = Math.min(lastIdxRef.current, idx);
        const end = Math.max(lastIdxRef.current, idx);
        const shouldAdd = !set.has(itemId);
        for (let i = start; i <= end; i += 1) {
          const idAt = items[i]?.id;
          if (!idAt) continue;
          if (shouldAdd) set.add(idAt);
          else set.delete(idAt);
        }
      } else if (set.has(itemId)) {
        set.delete(itemId);
      } else {
        set.add(itemId);
      }
      return Array.from(set);
    });
    lastIdxRef.current = idx;
  };

  const shootNames = useMemo(() => shoots.map((s) => s.shoot_name), [shoots]);
  const totalPages = Math.max(1, Math.ceil(itemsTotal / VIDEO_PAGE_SIZE));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Video Metrics Strip */}
      <section className="pillar-card" style={{ padding: '16px 20px' }}>
        <div className="pillar-metrics" style={{ paddingTop: 0, borderTop: 0 }}>
          {project.pillars.map((pl) => (
            <button
              type="button"
              className="pillar-metric"
              key={pl.key}
              onClick={() => {
                setPillarFilter(pl.key);
                setPage(0);
                setSubTab('library');
              }}
            >
              <span className="pillar-metric__label" title={pl.name}>
                <span className="pillar-metric__dot" style={{ background: pl.color || '#1d4ed8' }} aria-hidden="true" />
                {pl.name}
              </span>
              <span className="pillar-metric__value">
                {(project.video_stats?.by_pillar?.[pl.key] ?? 0).toLocaleString('vi-VN')} clip
              </span>
            </button>
          ))}
          <button
            type="button"
            className={`pillar-metric ${needsReviewTotal > 0 ? 'pillar-metric--review' : ''}`}
            onClick={() => {
              setPillarFilter('needs_review');
              setPage(0);
              setSubTab('library');
            }}
          >
            <span className="pillar-metric__label">Clip cần kiểm tra</span>
            <span className="pillar-metric__value">{needsReviewTotal.toLocaleString('vi-VN')} clip</span>
          </button>
          <div className="pillar-metric">
            <span className="pillar-metric__label">Đã chia vào thư mục Drive</span>
            <span className="pillar-metric__value">{movedTotal.toLocaleString('vi-VN')} clip</span>
          </div>
        </div>
      </section>

      {/* Active Video Jobs */}
      {activeJobs.map((job) => {
        const hasTotal = job.total_files > 0;
        const pct = hasTotal ? Math.min(100, Math.round((job.done_files / job.total_files) * 100)) : 0;
        return (
          <section className="job-banner" key={job.id} aria-live="polite">
            <div className="job-banner__top">
              <div className="job-banner__title">
                <Loader2 size={16} className="spin" aria-hidden="true" />
                <span>
                  Video đợt {job.shoot_name} — {videoJobStatusLabel(job.status)}
                </span>
                {hasTotal ? (
                  <span className="pillar-badge pillar-badge--blue">
                    {job.done_files}/{job.total_files} ({pct}%)
                  </span>
                ) : null}
              </div>
              <button type="button" className="btn-outline btn-sm" onClick={() => void handleCancelJob(job.id)}>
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

      {/* Video Sub-tabs */}
      <div className="pillar-tabs" role="tablist" aria-label="Khu vực làm việc Video">
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'library'}
          className="pillar-tab"
          onClick={() => setSubTab('library')}
        >
          Kho Video tìm kiếm
          <span className="pillar-tab__count">{totalIndexed}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'shoots'}
          className="pillar-tab"
          onClick={() => setSubTab('shoots')}
        >
          Đợt quay trên Drive
          <span className="pillar-tab__count">{shoots.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={false}
          className="pillar-tab"
          onClick={onOpenSettings}
        >
          Thiết lập AI & Pillar
        </button>
      </div>

      {/* ==================== VIDEO TAB 1: ĐỢT QUAY ==================== */}
      {subTab === 'shoots' ? (
        <section className="pillar-card">
          <div className="pillar-card__head">
            <div>
              <h2>Các đợt quay video trong thư mục Source</h2>
              <p className="pillar-card__sub">
                Giữ nguyên 100% file 4K gốc trên Drive (không nhân bản tốn dung lượng). Quét nhanh dùng ảnh xem trước
                Drive và tự trích 4 khung hình cho clip dài &gt;12 giây hoặc clip DJI.
              </p>
            </div>
            <button
              type="button"
              className="btn-outline btn-sm"
              onClick={() => void loadShootsAndJobs(true, true)}
              disabled={loadingShoots || !!busyMsg}
            >
              <RefreshCw size={14} /> Quét lại đợt quay
            </button>
          </div>

          {loadingShoots ? (
            <div className="ps-skeleton-list" aria-label="Đang đọc danh sách đợt quay">
              <div className="ps-skeleton-row" />
              <div className="ps-skeleton-row" />
              <div className="ps-skeleton-row" />
            </div>
          ) : shoots.length === 0 ? (
            <div className="pillar-empty">
              <Film size={28} />
              <strong>Chưa tìm thấy clip video nào trong thư mục Source</strong>
              <p>Hệ thống tự nhận diện file .MP4, .MOV, .MXF trong các thư mục ngày quay và bỏ qua thư mục Bài Đăng / Draft.</p>
            </div>
          ) : (
            <div className="shoot-list">
              {shoots.map((sh) => {
                const lj = sh.latest_job;
                const running = isVideoJobActive(lj?.status);
                return (
                  <article className="shoot-row" key={sh.shoot_ref}>
                    <div className="shoot-row__info">
                      <div className="shoot-row__title">
                        <span>{sh.shoot_name}</span>
                        {running ? (
                          <span className="pillar-badge pillar-badge--blue">
                            <Loader2 size={12} className="spin" /> {videoJobStatusLabel(lj!.status)}
                          </span>
                        ) : sh.new_clips > 0 ? (
                          <span className="pillar-badge pillar-badge--blue">{sh.new_clips} clip chưa quét</span>
                        ) : (
                          <span className="pillar-badge pillar-badge--green">Đã lập chỉ mục đủ</span>
                        )}
                        {sh.xml_sidecar_count > 0 ? (
                          <span className="pillar-badge pillar-badge--slate">{sh.xml_sidecar_count} XML Sony</span>
                        ) : null}
                      </div>
                      <div className="shoot-row__meta">
                        Tổng {sh.total_clips} clip ({formatBytes(sh.total_bytes)}) · Đã lập chỉ mục: {sh.indexed_clips}
                      </div>
                    </div>

                    <div className="shoot-row__actions">
                      {sh.indexed_clips > 0 ? (
                        <>
                          <button
                            type="button"
                            className="btn-soft btn-sm"
                            onClick={() => {
                              setShootFilter(sh.shoot_name);
                              setPillarFilter('all');
                              setPage(0);
                              setSubTab('library');
                            }}
                          >
                            <Layers size={14} /> Xem kho clip
                          </button>
                          <button
                            type="button"
                            className="btn-outline btn-sm"
                            onClick={() => confirmMoveShoot(sh)}
                            disabled={!!busyMsg || running}
                            title="Di chuyển file gốc + XML vào Video Pillar (0 GB dung lượng thêm)"
                          >
                            <FolderInput size={14} /> Chia thư mục (0 GB)
                          </button>
                        </>
                      ) : null}

                      {sh.new_clips > 0 ? (
                        <>
                          <button
                            type="button"
                            className="btn-primary btn-sm"
                            onClick={() => handleRunVideoShoot(sh, false)}
                            disabled={running || !!busyMsg}
                          >
                            <Play size={14} /> Quét nhanh
                          </button>
                          {health?.ffmpeg_available ? (
                            <button
                              type="button"
                              className="btn-outline btn-sm"
                              onClick={() => handleRunVideoShoot(sh, true)}
                              disabled={running || !!busyMsg}
                              title="Trích 4 khung hình cho toàn bộ clip trong đợt (chậm hơn nhưng lướt được 4 khung mọi clip)"
                            >
                              4 khung hình
                            </button>
                          ) : null}
                        </>
                      ) : null}

                      {lj && !running ? (
                        <button
                          type="button"
                          className="btn-icon"
                          onClick={() => confirmDiscardJob(lj)}
                          title="Xóa chỉ mục đợt này để quét lại"
                          aria-label={`Xóa chỉ mục đợt ${sh.shoot_name}`}
                          disabled={!!busyMsg}
                        >
                          <Trash2 size={14} />
                        </button>
                      ) : null}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      ) : (
        /* ==================== VIDEO TAB 2: DARKROOM KHO VIDEO ==================== */
        <section className="darkroom-panel">
          <div className="darkroom-toolbar">
            <div className="darkroom-filters" role="group" aria-label="Lọc video theo nhóm Pillar">
              <button
                type="button"
                className={`dr-pill ${pillarFilter === 'all' ? 'is-active' : ''}`}
                onClick={() => {
                  setPillarFilter('all');
                  setPage(0);
                  setSelectedIds([]);
                }}
              >
                Tất cả ({totalIndexed})
              </button>
              <button
                type="button"
                className={`dr-pill ${pillarFilter === 'needs_review' ? 'is-active' : ''}`}
                onClick={() => {
                  setPillarFilter('needs_review');
                  setPage(0);
                  setSelectedIds([]);
                }}
              >
                Cần kiểm tra ({needsReviewTotal})
              </button>
              {project.pillars.map((pl) => (
                <button
                  type="button"
                  key={pl.key}
                  className={`dr-pill ${pillarFilter === pl.key ? 'is-active' : ''}`}
                  onClick={() => {
                    setPillarFilter(pl.key);
                    setPage(0);
                    setSelectedIds([]);
                  }}
                >
                  {pl.name} ({project.video_stats?.by_pillar?.[pl.key] ?? 0})
                </button>
              ))}
            </div>

            <div className="darkroom-controls">
              <a className="dr-btn" href={api.videoShotLogCsvUrl(project.id)} download>
                <Download size={14} /> Tải Shot Log (CSV)
              </a>
            </div>
          </div>

          {/* Search & Technical Filter Row */}
          <div className="video-search-row">
            <div className="video-search-box">
              <Search size={15} aria-hidden="true" />
              <label htmlFor="video-semantic-search" className="sr-only">
                Tìm kiếm clip theo nội dung tiếng Việt
              </label>
              <input
                id="video-semantic-search"
                type="search"
                placeholder="Tìm clip bằng tiếng Việt (VD: rót rượu, tempura, cận tay, quầy bar)…"
                value={searchText}
                onChange={(e) => {
                  setSearchText(e.target.value);
                  setPage(0);
                }}
              />
            </div>

            <select
              className="dr-select"
              aria-label="Lọc theo đợt quay"
              value={shootFilter}
              onChange={(e) => {
                setShootFilter(e.target.value);
                setPage(0);
                setSelectedIds([]);
              }}
            >
              <option value="">Tất cả đợt quay</option>
              {shootNames.map((nm) => (
                <option key={nm} value={nm}>
                  Đợt {nm}
                </option>
              ))}
            </select>

            <select
              className="dr-select"
              aria-label="Lọc theo tỷ lệ khung hình"
              value={oriFilter}
              onChange={(e) => {
                setOriFilter(e.target.value);
                setPage(0);
                setSelectedIds([]);
              }}
            >
              <option value="">Mọi tỷ lệ</option>
              <option value="vertical">Dọc 9:16 (Reels/TikTok)</option>
              <option value="horizontal">Ngang 16:9</option>
              <option value="square">Vuông 1:1</option>
            </select>

            <select
              className="dr-select"
              aria-label="Lọc theo cỡ cảnh"
              value={shotSizeFilter}
              onChange={(e) => {
                setShotSizeFilter(e.target.value);
                setPage(0);
                setSelectedIds([]);
              }}
            >
              <option value="">Mọi cỡ cảnh</option>
              <option value="close_up">Cận cảnh</option>
              <option value="medium">Trung cảnh</option>
              <option value="wide">Toàn cảnh</option>
              <option value="flycam">Flycam</option>
            </select>
          </div>

          {/* Sticky Batch / Clip Cart Bar */}
          {selectedIds.length > 0 ? (
            <div className="darkroom-batch-bar" role="region" aria-label="Giỏ chọn clip">
              <div className="darkroom-batch-bar__left">
                <span>Đã chọn {selectedIds.length} clip</span>
                <button type="button" className="dr-btn" onClick={() => setSelectedIds([])}>
                  Bỏ chọn
                </button>
                <button type="button" className="dr-btn" onClick={() => void handleCopySelectedBin()}>
                  <Copy size={14} /> Chép danh sách & link Drive
                </button>
              </div>
              <div className="darkroom-batch-bar__right">
                <span style={{ fontSize: '0.8rem', color: '#cbd5e1' }}>Đổi hàng loạt:</span>
                {project.pillars.map((pl) => (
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

          <div className="darkroom-subbar">
            <div className="darkroom-subbar__left">
              {items.length > 0 ? (
                <>
                  <button
                    type="button"
                    className="dr-btn"
                    onClick={() => {
                      const ids = items.map((x) => x.id);
                      const allSel = ids.every((id) => selectedIds.includes(id));
                      setSelectedIds(allSel ? [] : ids);
                    }}
                  >
                    {items.every((x) => selectedIds.includes(x.id))
                      ? 'Bỏ chọn trang này'
                      : `Chọn cả ${items.length} clip trang này`}
                  </button>
                  <span>
                    Hiển thị {page * VIDEO_PAGE_SIZE + 1}–{Math.min((page + 1) * VIDEO_PAGE_SIZE, itemsTotal)} trên tổng{' '}
                    {itemsTotal.toLocaleString('vi-VN')} clip
                  </span>
                </>
              ) : (
                <span>Không có clip nào khớp bộ lọc hiện tại</span>
              )}
            </div>
            <span>Rê chuột ngang trên clip có 4 khung để xem lướt · Bấm vào clip để soi lớn & mở file 4K gốc</span>
          </div>

          {loadingItems ? (
            <div className="pillar-empty">
              <Loader2 size={26} className="spin" />
              <strong>Đang tải kho video…</strong>
            </div>
          ) : items.length === 0 ? (
            <div className="pillar-empty">
              <Film size={30} />
              {totalIndexed === 0 ? (
                <>
                  <strong>Chưa lập chỉ mục video nào cho {project.name}</strong>
                  <p>Hãy sang mục “Đợt quay trên Drive” để quét đợt quay đầu tiên — file 4K gốc luôn giữ nguyên an toàn.</p>
                  <button type="button" className="dr-btn dr-btn--primary" style={{ marginTop: 8 }} onClick={() => setSubTab('shoots')}>
                    Sang mục Đợt quay trên Drive
                  </button>
                </>
              ) : (
                <>
                  <strong>Không tìm thấy clip khớp bộ lọc</strong>
                  <p>Thử bỏ bớt bộ lọc tỷ lệ / cỡ cảnh hoặc xóa từ khóa tìm kiếm.</p>
                </>
              )}
            </div>
          ) : (
            <>
              <div className="review-grid">
                {items.map((it, idx) => {
                  const isSel = selectedIds.includes(it.id);
                  const confPct = Math.round(it.confidence * 100);
                  const isLow = it.needs_review && !it.reviewed_by_human;
                  const qLabel = qualityFlagLabel(it.quality_flag);
                  const shotLabel = shotSizeLabel(it.shot_size);
                  const isLog = (it.color_profile || '').toLowerCase().includes('log');

                  return (
                    <article className={`review-card ${isSel ? 'is-selected' : ''}`} key={it.id}>
                      <div className="review-card__thumb-wrap">
                        <label
                          className="review-card__check"
                          onClick={(e: ReactMouseEvent<HTMLLabelElement>) => e.stopPropagation()}
                        >
                          <input
                            type="checkbox"
                            checked={isSel}
                            aria-label={`Chọn clip ${it.filename}`}
                            onChange={() => {}}
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleSelect(idx, it.id, e.shiftKey);
                            }}
                          />
                        </label>

                        <HoverScrubVideoThumb item={it} api={api} onOpen={() => setLightboxIdx(idx)} />

                        <span
                          className={`review-card__conf ${
                            it.reviewed_by_human ? 'is-human' : isLow ? 'is-low' : ''
                          }`}
                        >
                          {it.reviewed_by_human ? 'Đã chọn tay' : `${confPct}%`}
                        </span>

                        <div className="video-card__badges-bottom">
                          <span className="video-chip">
                            {formatDuration(it.duration_sec)} · {orientationLabel(it.orientation)}
                            {it.fps >= 48 ? ` · ${Math.round(it.fps)}p` : ''}
                          </span>
                          {it.frame_count >= 2 ? (
                            <span className="video-chip video-chip--accent">{it.frame_count} khung</span>
                          ) : null}
                          {isLog ? <span className="video-chip">S-Log3</span> : null}
                        </div>
                      </div>

                      <div className="review-card__body">
                        <div className="video-card__head">
                          <span className="review-card__name" title={it.filename}>
                            {it.filename}
                          </span>
                          {it.drive_link ? (
                            <a
                              className="video-drive-link"
                              href={it.drive_link}
                              target="_blank"
                              rel="noreferrer"
                              title="Mở video gốc trên Google Drive"
                              aria-label={`Mở ${it.filename} trên Google Drive`}
                            >
                              <ExternalLink size={13} />
                            </a>
                          ) : null}
                        </div>

                        <div className="video-card__tags">
                          <span>Đợt {it.shoot_name}</span>
                          {shotLabel ? <span className="video-tag">{shotLabel}</span> : null}
                          {qLabel ? (
                            <span className="video-tag video-tag--warn">
                              <AlertTriangle size={11} /> {qLabel}
                            </span>
                          ) : null}
                          {it.output_mode === 'moved' ? (
                            <span className="video-tag video-tag--ok">
                              <CheckCircle2 size={11} /> Đã vào Pillar
                            </span>
                          ) : null}
                        </div>

                        <div className="review-card__reason" title={it.summary_vi}>
                          {it.summary_vi || it.reason || 'Chưa có mô tả'}
                        </div>

                        <div className="pillar-switch-row" role="group" aria-label={`Đổi nhóm cho ${it.filename}`}>
                          {project.pillars.map((pl) => (
                            <button
                              type="button"
                              key={pl.key}
                              className={`pillar-switch-btn ${it.pillar_key === pl.key ? 'is-active' : ''}`}
                              title={pl.name}
                              onClick={() => void handleOverride(it, pl.key)}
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

              {totalPages > 1 ? (
                <div className="darkroom-pagination">
                  <span>
                    Trang {page + 1} / {totalPages} ({itemsTotal.toLocaleString('vi-VN')} clip)
                  </span>
                  <div className="darkroom-pagination__btns">
                    <button
                      type="button"
                      className="dr-btn"
                      disabled={page === 0}
                      onClick={() => {
                        setPage((p) => Math.max(0, p - 1));
                        setSelectedIds([]);
                        window.scrollTo({ top: 0, behavior: 'smooth' });
                      }}
                    >
                      <ChevronLeft size={15} /> Trang trước
                    </button>
                    <button
                      type="button"
                      className="dr-btn"
                      disabled={page + 1 >= totalPages}
                      onClick={() => {
                        setPage((p) => Math.min(totalPages - 1, p + 1));
                        setSelectedIds([]);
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
      )}

      {/* Darkroom Video Lightbox */}
      <VideoLightboxDialog
        open={lightboxIdx !== null}
        items={items}
        index={lightboxIdx}
        pillars={project.pillars}
        api={api}
        ffmpegAvailable={!!health?.ffmpeg_available}
        busy={!!busyMsg}
        onChangeIndex={setLightboxIdx}
        onOverride={handleOverride}
        onExtractFilmstrip={handleExtractFilmstrip}
        onClose={() => setLightboxIdx(null)}
      />
    </div>
  );
}

/* ==================== Darkroom Video Lightbox ==================== */

function VideoLightboxDialog({
  open,
  items,
  index,
  pillars,
  api,
  ffmpegAvailable,
  busy,
  onChangeIndex,
  onOverride,
  onExtractFilmstrip,
  onClose,
}: {
  open: boolean;
  items: VideoItem[];
  index: number | null;
  pillars: PillarDef[];
  api: PillarApiClient;
  ffmpegAvailable: boolean;
  busy: boolean;
  onChangeIndex: (idx: number) => void;
  onOverride: (item: VideoItem, newPillarKey: string, learnRuleText?: string) => Promise<void>;
  onExtractFilmstrip: (item: VideoItem) => Promise<void>;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const pointerDownOutsideRef = useRef(false);
  const [viewMode, setViewMode] = useState<'strip' | 'f0' | 'f1' | 'f2' | 'f3'>('strip');
  const [ruleNote, setRuleNote] = useState('');
  const [imgFailed, setImgFailed] = useState(false);

  const item = index !== null ? items[index] || null : null;
  const maxFrames = Math.max(1, Math.min(4, item?.frame_count || 1));

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    if (!item) return;
    setViewMode(item.frame_count >= 2 ? 'strip' : 'f0');
    setImgFailed(false);
    setRuleNote('');
  }, [item?.id, item?.frame_count]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keyboard shortcuts
  useEffect(() => {
    if (!open || !item || index === null) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'ArrowLeft' && index > 0) {
        e.preventDefault();
        onChangeIndex(index - 1);
      } else if (e.key === 'ArrowRight' && index < items.length - 1) {
        e.preventDefault();
        onChangeIndex(index + 1);
      } else if (/^[1-9]$/.test(e.key)) {
        const target = pillars[Number(e.key) - 1];
        if (target) {
          e.preventDefault();
          void onOverride(item, target.key, ruleNote);
          if (ruleNote.trim()) setRuleNote('');
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, item, index, items.length, pillars, ruleNote, onChangeIndex, onOverride]);

  if (!open || !item || index === null) return null;

  const artifactName = viewMode === 'strip' ? 'strip.jpg' : (`${viewMode}.jpg` as 'f0.jpg' | 'f1.jpg' | 'f2.jpg' | 'f3.jpg');
  const imgUrl = api.videoFrameUrl(item.job_id, item.id, artifactName);
  const techParts = [
    formatDuration(item.duration_sec),
    orientationLabel(item.orientation),
    item.width && item.height ? `${item.width}×${item.height}` : '',
    item.fps ? `${Math.round(item.fps)}fps` : '',
    item.color_profile || '',
    item.camera_model || '',
    item.lens_model || '',
    item.size_bytes ? formatBytes(item.size_bytes) : '',
  ].filter(Boolean);

  return (
    <dialog
      ref={ref}
      className="pillar-lightbox"
      aria-labelledby="vlb-title"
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
        if (pointerDownOutsideRef.current && e.target === ref.current) onClose();
        pointerDownOutsideRef.current = false;
      }}
    >
      <div className="pillar-lightbox__head">
        <div className="pillar-lightbox__title">
          <h2 id="vlb-title">{item.filename}</h2>
          <div className="pillar-lightbox__sub">
            Clip {index + 1}/{items.length} · Đợt {item.shoot_name} · {techParts.join(' · ')}
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
          {item.drive_link ? (
            <a className="dr-btn dr-btn--primary" href={item.drive_link} target="_blank" rel="noreferrer">
              <ExternalLink size={14} /> Mở video gốc trên Drive
            </a>
          ) : null}
          <button type="button" className="dr-btn" onClick={onClose} aria-label="Đóng khung xem video">
            <X size={16} /> Đóng
          </button>
        </div>
      </div>

      {/* Frame Switcher / On-demand 4-frame extraction */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {maxFrames >= 2 ? (
            <>
              <button
                type="button"
                className={`dr-pill ${viewMode === 'strip' ? 'is-active' : ''}`}
                onClick={() => {
                  setViewMode('strip');
                  setImgFailed(false);
                }}
              >
                Tổng quan 4 khung
              </button>
              {Array.from({ length: maxFrames }).map((_, i) => {
                const key = `f${i}` as 'f0' | 'f1' | 'f2' | 'f3';
                return (
                  <button
                    type="button"
                    key={key}
                    className={`dr-pill ${viewMode === key ? 'is-active' : ''}`}
                    onClick={() => {
                      setViewMode(key);
                      setImgFailed(false);
                    }}
                  >
                    Khung {i + 1}
                  </button>
                );
              })}
            </>
          ) : ffmpegAvailable ? (
            <button
              type="button"
              className="dr-btn"
              disabled={busy}
              onClick={() => void onExtractFilmstrip(item)}
            >
              <Sparkles size={14} /> Trích thêm 4 khung hình (HTTP Range)
            </button>
          ) : null}
        </div>
        {item.summary_vi ? (
          <span style={{ fontSize: '0.82rem', color: '#d4d4d8' }}>{item.summary_vi}</span>
        ) : null}
      </div>

      <div className="pillar-lightbox__stage">
        <button
          type="button"
          className="pillar-lightbox__nav pillar-lightbox__nav--prev"
          disabled={index === 0}
          onClick={() => index > 0 && onChangeIndex(index - 1)}
          aria-label="Clip trước"
        >
          <ChevronLeft size={22} />
        </button>

        {imgFailed ? (
          <div className="review-card__fallback" style={{ padding: 48 }}>
            <ImageIcon size={32} />
            <span>Không tải được khung hình xem trước</span>
          </div>
        ) : (
          <img src={imgUrl} alt={item.filename} onError={() => setImgFailed(true)} />
        )}

        <button
          type="button"
          className="pillar-lightbox__nav pillar-lightbox__nav--next"
          disabled={index + 1 >= items.length}
          onClick={() => index + 1 < items.length && onChangeIndex(index + 1)}
          aria-label="Clip sau"
        >
          <ChevronRight size={22} />
        </button>
      </div>

      <div className="pillar-lightbox__controls">
        <div className="pillar-lightbox__pillars">
          <div className="pillar-lightbox__pillar-btns" role="group" aria-label="Đổi nhóm Pillar nhanh">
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
            Phím tắt: ← / → chuyển clip · phím 1–{pillars.length} đổi nhóm
          </span>
        </div>

        <div className="pillar-lightbox__teach">
          <label htmlFor="vlb-teach-input" className="sr-only">
            Ghi chú dạy AI khi đổi nhóm clip này
          </label>
          <input
            id="vlb-teach-input"
            type="text"
            placeholder="Ghi chú dạy AI (tùy chọn, VD: Clip lia từ món ăn lên bàn khách xếp vào Moment) — sau đó bấm chọn nhóm bên trên…"
            value={ruleNote}
            onChange={(e) => setRuleNote(e.target.value)}
          />
        </div>
      </div>
    </dialog>
  );
}
