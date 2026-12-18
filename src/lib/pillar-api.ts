export type PillarDef = {
  key: string;
  name: string;
  folder_name: string;
  color: string;
  rules: string;
};

export type PillarPreset = {
  id: string;
  label: string;
  description: string;
  pillars: PillarDef[];
  default_pillar_key: string;
};

export type ProjectStats = {
  total_committed: number;
  pending_review: number;
  needs_review_count?: number;
  by_pillar: Record<string, number>;
  drive_by_pillar?: Record<string, number>;
  drive_total?: number;
  display_by_pillar?: Record<string, number>;
  display_total?: number;
};

export type ProjectVideoStats = {
  total_indexed: number;
  needs_review: number;
  moved_count: number;
  proxy_count: number;
  by_pillar: Record<string, number>;
};

export type PillarProject = {
  id: string;
  slug: string;
  name: string;
  root_ref: string;
  source_ref: string;
  pillar_root_ref: string;
  pillar_root_rel: string;
  preset_id: string;
  pillars: PillarDef[];
  default_pillar_key: string;
  auto_commit: boolean;
  also_save_anh_goc: boolean;
  watch_enabled: boolean;
  confidence_threshold: number;
  created_at: string;
  updated_at: string;
  stats?: ProjectStats;
  video_stats?: ProjectVideoStats;
  pillar_link?: string;
  source_link?: string;
};

export type DriveStatus = {
  connected: boolean;
  mode: 'google' | 'browser_oauth' | 'local' | string;
  email: string;
  display_name: string;
  root_folder_ref: string;
  root_folder_name: string;
  storage_used_bytes: number;
  storage_limit_bytes: number;
};

export type DriveFolderItem = {
  id: string;
  name: string;
  has_source: boolean;
  has_pillar: boolean;
  web_link: string;
};

export type DriveBrowseResult = {
  folder_ref: string;
  folder_name: string;
  parent_ref: string;
  folders: DriveFolderItem[];
};

export type DriveProjectInspect = {
  name: string;
  suggested_slug: string;
  root_ref: string;
  source_ref: string;
  source_name: string;
  pillar_root_ref: string;
  pillar_root_rel: string;
  suggested_preset: string;
  existing_pillar_folders: string[];
};

export type PillarJobStatus =
  | 'queued'
  | 'scanning'
  | 'exporting'
  | 'classifying'
  | 'review'
  | 'committing'
  | 'done'
  | 'error'
  | 'cancelled';

export type PillarJob = {
  id: string;
  project_id: string;
  shoot_name: string;
  shoot_ref: string;
  status: PillarJobStatus;
  stage_message: string;
  total_files: number;
  done_files: number;
  exported_raws: number;
  copied_jpgs: number;
  borderline_count: number;
  error_count: number;
  error_message: string;
  sheets: string[];
  started_at: string;
  finished_at: string | null;
};

export type ShootScan = {
  shoot_name: string;
  shoot_ref: string;
  new_jpg_count: number;
  new_raw_only_count: number;
  new_total: number;
  already_processed: number;
  total_media_found: number;
  latest_job: PillarJob | null;
};

export type MediaItem = {
  id: string;
  project_id: string;
  job_id: string;
  shoot_name: string;
  source_ref: string;
  source_rel: string;
  filename: string;
  stem: string;
  source_type: 'jpg' | 'raw';
  size_bytes: number;
  sheet_index: number;
  sheet_cell: number;
  thumb_path: string;
  ai_pillar_key: string;
  pillar_key: string;
  confidence: number;
  reason: string;
  needs_review: boolean;
  reviewed_by_human: boolean;
  dest_ref: string;
  dest_name: string;
  status: 'discovered' | 'exported' | 'classified' | 'review' | 'committed' | 'skipped_existing' | 'error';
  error_message: string;
  created_at: string;
  updated_at: string;
};

export type FeedbackRule = {
  id: number;
  project_id: string;
  rule_text: string;
  from_pillar_key: string;
  to_pillar_key: string;
  example_filename: string;
  created_at: string;
};

export type ServiceHealth = {
  ok: boolean;
  service: string;
  drive_mode: 'local' | 'google' | string;
  classifier_engine: 'gemini' | 'heuristic' | string;
  gemini_configured: boolean;
  gemini_model: string;
  watch_enabled: boolean;
  pin_required?: boolean;
  ffmpeg_available?: boolean;
  free_gb: number;
};

export type VideoJobStatus =
  | 'queued'
  | 'scanning'
  | 'extracting'
  | 'classifying'
  | 'done'
  | 'error'
  | 'cancelled';

export type VideoJob = {
  id: string;
  project_id: string;
  shoot_name: string;
  shoot_ref: string;
  status: VideoJobStatus;
  stage_message: string;
  total_files: number;
  done_files: number;
  tier2_files: number;
  borderline_count: number;
  error_count: number;
  error_message: string;
  sheets: string[];
  started_at: string;
  finished_at: string | null;
};

export type VideoShootScan = {
  shoot_name: string;
  shoot_ref: string;
  total_clips: number;
  new_clips: number;
  indexed_clips: number;
  xml_sidecar_count: number;
  total_bytes: number;
  latest_job: VideoJob | null;
};

export type VideoItem = {
  id: string;
  project_id: string;
  job_id: string;
  shoot_name: string;
  source_ref: string;
  source_rel: string;
  filename: string;
  stem: string;
  parent_ref: string;
  xml_sidecar_ref: string;
  xml_sidecar_name: string;
  size_bytes: number;
  width: number;
  height: number;
  orientation: 'vertical' | 'horizontal' | 'square' | string;
  duration_sec: number;
  fps: number;
  codec: string;
  camera_model: string;
  lens_model: string;
  color_profile: string;
  frame_count: number;
  extraction_tier: number;
  ai_pillar_key: string;
  pillar_key: string;
  confidence: number;
  shot_size: 'close_up' | 'medium' | 'wide' | 'flycam' | string;
  camera_motion: 'static' | 'pan' | 'push_in' | 'orbit' | 'handheld' | 'shaky' | string;
  quality_flag: 'good' | 'short' | 'blurry_shaky' | 'scene_change' | string;
  summary_vi: string;
  reason: string;
  needs_review: boolean;
  reviewed_by_human: boolean;
  output_mode: 'catalog' | 'proxy' | 'moved' | string;
  dest_ref: string;
  dest_name: string;
  proxy_ref: string;
  status: string;
  error_message: string;
  drive_link?: string;
  created_at: string;
  updated_at: string;
};

const STORAGE_KEY = 'hangdoi.pillar_sorter.api_base';
const PIN_STORAGE_KEY = 'hangdoi.pillar_sorter.pin';
const PROD_API_BASE = 'https://tether.hangdoistudio.vn/pillar-api';
const LOCAL_API_BASE = 'http://127.0.0.1:8789';

export function resolveDefaultApiBase(hostname?: string): string {
  const envUrl = (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_PILLAR_API_URL;
  if (envUrl && envUrl.trim()) return envUrl.trim().replace(/\/+$/, '');
  const host =
    hostname ?? (typeof window !== 'undefined' && window.location ? window.location.hostname : '127.0.0.1');
  if (host === 'localhost' || host === '127.0.0.1') return LOCAL_API_BASE;
  return PROD_API_BASE;
}

export function normalizeApiBase(raw: string): string {
  return (raw || '').trim().replace(/\/+$/, '') || resolveDefaultApiBase();
}

export function getSavedApiBase(): string {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved && saved.trim()) return normalizeApiBase(saved);
  } catch {
    // ignore storage errors
  }
  return resolveDefaultApiBase();
}

export function saveApiBase(url: string): string {
  const clean = normalizeApiBase(url);
  try {
    window.localStorage.setItem(STORAGE_KEY, clean);
  } catch {
    // ignore
  }
  return clean;
}

export function getSavedPin(): string {
  try {
    return window.localStorage.getItem(PIN_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function savePin(pin: string): void {
  try {
    if (pin.trim()) window.localStorage.setItem(PIN_STORAGE_KEY, pin.trim());
    else window.localStorage.removeItem(PIN_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function slugifyProjectName(text: string): string {
  const clean = (text || '')
    .normalize('NFC')
    .trim()
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return clean || 'project';
}

export function parsePillarSlugFromPath(pathname: string): string {
  const clean = (pathname || '').replace(/\/+$/, '');
  const prefix = '/pillar-sorter/';
  if (!clean.startsWith(prefix)) return '';
  const seg = clean.slice(prefix.length).split('/')[0] || '';
  return decodeURIComponent(seg).trim();
}

export function isJobActive(status: PillarJobStatus | undefined): boolean {
  return (
    status === 'queued' ||
    status === 'scanning' ||
    status === 'exporting' ||
    status === 'classifying' ||
    status === 'committing'
  );
}

export function jobStatusLabel(status: PillarJobStatus): string {
  switch (status) {
    case 'queued':
      return 'Đang chờ lượt';
    case 'scanning':
      return 'Đang quét ảnh';
    case 'exporting':
      return 'Đang xuất ảnh RAW';
    case 'classifying':
      return 'AI đang phân loại';
    case 'review':
      return 'Cần kiểm tra lại';
    case 'committing':
      return 'Đang lưu vào Drive';
    case 'done':
      return 'Đã lưu xong';
    case 'error':
      return 'Gặp lỗi';
    case 'cancelled':
      return 'Đã dừng';
    default:
      return status;
  }
}

export function isVideoJobActive(status: VideoJobStatus | undefined): boolean {
  return status === 'queued' || status === 'scanning' || status === 'extracting' || status === 'classifying';
}

export function videoJobStatusLabel(status: VideoJobStatus): string {
  switch (status) {
    case 'queued':
      return 'Đang chờ lượt';
    case 'scanning':
      return 'Đang đọc danh sách clip';
    case 'extracting':
      return 'Đang trích khung hình';
    case 'classifying':
      return 'AI đang phân loại video';
    case 'done':
      return 'Đã lập chỉ mục';
    case 'error':
      return 'Gặp lỗi';
    case 'cancelled':
      return 'Đã dừng';
    default:
      return status;
  }
}

export function shotSizeLabel(size: string): string {
  switch (size) {
    case 'close_up':
      return 'Cận cảnh';
    case 'medium':
      return 'Trung cảnh';
    case 'wide':
      return 'Toàn cảnh';
    case 'flycam':
      return 'Flycam';
    default:
      return size || '';
  }
}

export function qualityFlagLabel(flag: string): string {
  switch (flag) {
    case 'short':
      return 'Ngắn (<2s)';
    case 'blurry_shaky':
      return 'Mờ / Rung';
    case 'scene_change':
      return 'Đổi cảnh giữa clip';
    default:
      return '';
  }
}

export function friendlyHttpError(status: number, rawDetail?: string): string {
  const detail = (rawDetail || '').trim();
  if (detail && !/^HTTP \d+$/i.test(detail)) {
    return detail;
  }
  if (status === 401) return 'Phiên đăng nhập đã hết hạn hoặc mật mã nội bộ chưa đúng. Vui lòng nhập lại.';
  if (status === 403) return 'Bạn chưa có quyền thực hiện thao tác này.';
  if (status === 404) return 'Không tìm thấy dữ liệu yêu cầu.';
  if (status === 409) return 'Đợt chụp này đang xử lý hoặc đang chờ kiểm tra.';
  if (status >= 500) return 'Hệ thống đang bận hoặc tạm gián đoạn. Vui lòng thử lại sau ít phút.';
  return `Thao tác không thành công (mã ${status}). Vui lòng thử lại.`;
}

export class PillarApiClient {
  readonly baseUrl: string;
  readonly pin: string;
  readonly driveAccessToken: string;
  private readonly fetchImpl: typeof fetch;

  constructor(baseUrl: string, pin = '', fetchImpl?: typeof fetch, driveAccessToken = '') {
    this.baseUrl = normalizeApiBase(baseUrl);
    this.pin = (pin || '').trim();
    this.driveAccessToken = (driveAccessToken || '').trim();
    this.fetchImpl = fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...((init?.headers as Record<string, string>) || {}),
    };
    if (this.pin) headers['X-Pillar-Pin'] = this.pin;
    if (this.driveAccessToken) headers['X-Drive-Access-Token'] = this.driveAccessToken;
    const doFetch = this.fetchImpl;
    const res = await doFetch(`${this.baseUrl}${path}`, {
      ...init,
      headers,
    });
    if (!res.ok) {
      let detail = '';
      try {
        const data = (await res.json()) as { detail?: string };
        if (data?.detail) detail = data.detail;
      } catch {
        // ignore parse error
      }
      const err = new Error(friendlyHttpError(res.status, detail)) as Error & { status?: number };
      err.status = res.status;
      throw err;
    }
    return (await res.json()) as T;
  }

  health(): Promise<ServiceHealth> {
    return this.request<ServiceHealth>('/healthz');
  }

  driveStatus(): Promise<DriveStatus> {
    return this.request<DriveStatus>('/api/drive/status');
  }

  reconnectDrive(): Promise<DriveStatus> {
    return this.request<DriveStatus>('/api/drive/reconnect', { method: 'POST' });
  }

  browseDrive(folderId = ''): Promise<DriveBrowseResult> {
    const qs = folderId ? `?folder_id=${encodeURIComponent(folderId)}` : '';
    return this.request<DriveBrowseResult>(`/api/drive/browse${qs}`);
  }

  inspectDriveProject(folderId: string): Promise<DriveProjectInspect> {
    return this.request<DriveProjectInspect>(
      `/api/drive/inspect-project?folder_id=${encodeURIComponent(folderId)}`,
    );
  }

  verifyPin(): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>('/api/auth/verify', { method: 'POST' });
  }

  setGeminiKey(apiKey: string, model?: string): Promise<{ ok: boolean; gemini_configured: boolean; gemini_model: string }> {
    return this.request<{ ok: boolean; gemini_configured: boolean; gemini_model: string }>('/api/config/gemini', {
      method: 'POST',
      body: JSON.stringify({ api_key: apiKey, model }),
    });
  }

  presets(): Promise<{ presets: PillarPreset[] }> {
    return this.request<{ presets: PillarPreset[] }>('/api/presets');
  }

  listProjects(): Promise<{ projects: PillarProject[] }> {
    return this.request<{ projects: PillarProject[] }>('/api/projects');
  }

  discoverProjects(): Promise<{ projects: PillarProject[] }> {
    return this.request<{ projects: PillarProject[] }>('/api/projects/discover', { method: 'POST' });
  }

  createProject(payload: {
    name: string;
    slug?: string;
    root_ref?: string;
    source_ref: string;
    pillar_root_ref?: string;
    pillar_root_rel?: string;
    preset_id: string;
    pillars?: PillarDef[];
    default_pillar_key: string;
    auto_commit: boolean;
    also_save_anh_goc: boolean;
    watch_enabled: boolean;
    confidence_threshold: number;
  }): Promise<{ project: PillarProject }> {
    return this.request<{ project: PillarProject }>('/api/projects', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  updateProject(projectId: string, patch: Partial<PillarProject>): Promise<{ project: PillarProject }> {
    return this.request<{ project: PillarProject }>(`/api/projects/${encodeURIComponent(projectId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  }

  deleteProject(projectId: string): Promise<{ deleted: boolean }> {
    return this.request<{ deleted: boolean }>(`/api/projects/${encodeURIComponent(projectId)}`, {
      method: 'DELETE',
    });
  }

  scanShoots(projectId: string): Promise<{ shoots: ShootScan[] }> {
    return this.request<{ shoots: ShootScan[] }>(`/api/projects/${encodeURIComponent(projectId)}/shoots`);
  }

  runShoot(projectId: string, shootName: string, shootRef: string): Promise<{ job: PillarJob }> {
    return this.request<{ job: PillarJob }>(`/api/projects/${encodeURIComponent(projectId)}/run-shoot`, {
      method: 'POST',
      body: JSON.stringify({ shoot_name: shootName, shoot_ref: shootRef }),
    });
  }

  runAllShoots(projectIdOrSlug: string): Promise<{ triggered_jobs: PillarJob[] }> {
    return this.request<{ triggered_jobs: PillarJob[] }>(
      `/api/projects/${encodeURIComponent(projectIdOrSlug)}/run-all`,
      { method: 'POST' },
    );
  }

  commitAllReviews(projectIdOrSlug: string): Promise<{ committed_jobs: PillarJob[] }> {
    return this.request<{ committed_jobs: PillarJob[] }>(
      `/api/projects/${encodeURIComponent(projectIdOrSlug)}/commit-all-reviews`,
      { method: 'POST' },
    );
  }

  syncProjectCounts(projectIdOrSlug: string): Promise<{ drive_counts: Record<string, number>; project: PillarProject | null }> {
    return this.request<{ drive_counts: Record<string, number>; project: PillarProject | null }>(
      `/api/projects/${encodeURIComponent(projectIdOrSlug)}/sync-counts`,
      { method: 'POST' },
    );
  }

  scanWatchedNow(): Promise<{ triggered_jobs: PillarJob[]; skipped_reason?: string }> {
    return this.request<{ triggered_jobs: PillarJob[]; skipped_reason?: string }>('/api/watch/scan-now', {
      method: 'POST',
    });
  }

  listJobs(projectId: string): Promise<{ jobs: PillarJob[] }> {
    return this.request<{ jobs: PillarJob[] }>(`/api/jobs?project_id=${encodeURIComponent(projectId)}`);
  }

  commitJob(jobId: string): Promise<{ job: PillarJob }> {
    return this.request<{ job: PillarJob }>(`/api/jobs/${encodeURIComponent(jobId)}/commit`, {
      method: 'POST',
    });
  }

  cancelJob(jobId: string): Promise<{ cancelled: boolean }> {
    return this.request<{ cancelled: boolean }>(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, {
      method: 'POST',
    });
  }

  discardJob(jobId: string): Promise<{ deleted: boolean }> {
    return this.request<{ deleted: boolean }>(`/api/jobs/${encodeURIComponent(jobId)}`, {
      method: 'DELETE',
    });
  }

  listItems(params: {
    project_id?: string;
    job_id?: string;
    status?: string;
    pillar_key?: string;
    shoot_name?: string;
    only_review?: boolean;
    search?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ items: MediaItem[]; total?: number; limit?: number; offset?: number }> {
    const qs = new URLSearchParams();
    if (params.project_id) qs.set('project_id', params.project_id);
    if (params.job_id) qs.set('job_id', params.job_id);
    if (params.status) qs.set('status', params.status);
    if (params.pillar_key) qs.set('pillar_key', params.pillar_key);
    if (params.shoot_name) qs.set('shoot_name', params.shoot_name);
    if (params.only_review) qs.set('only_review', 'true');
    if (params.search) qs.set('search', params.search);
    if (params.limit) qs.set('limit', String(params.limit));
    if (typeof params.offset === 'number' && params.offset > 0) qs.set('offset', String(params.offset));
    return this.request<{ items: MediaItem[]; total?: number; limit?: number; offset?: number }>(
      `/api/items?${qs.toString()}`,
    );
  }

  overrideItem(itemId: string, pillarKey: string, learnRuleText = ''): Promise<{ item: MediaItem }> {
    return this.request<{ item: MediaItem }>(`/api/items/${encodeURIComponent(itemId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ pillar_key: pillarKey, learn_rule_text: learnRuleText }),
    });
  }

  batchOverrideItems(
    itemIds: string[],
    pillarKey: string,
    learnRuleText = '',
  ): Promise<{ items: MediaItem[]; count: number }> {
    return this.request<{ items: MediaItem[]; count: number }>('/api/items/batch-override', {
      method: 'POST',
      body: JSON.stringify({ item_ids: itemIds, pillar_key: pillarKey, learn_rule_text: learnRuleText }),
    });
  }

  listFeedbackRules(projectId: string): Promise<{ rules: FeedbackRule[] }> {
    return this.request<{ rules: FeedbackRule[] }>(
      `/api/projects/${encodeURIComponent(projectId)}/feedback-rules`,
    );
  }

  addFeedbackRule(
    projectId: string,
    ruleText: string,
    fromKey = '',
    toKey = '',
  ): Promise<{ rule: FeedbackRule }> {
    return this.request<{ rule: FeedbackRule }>(
      `/api/projects/${encodeURIComponent(projectId)}/feedback-rules`,
      {
        method: 'POST',
        body: JSON.stringify({ rule_text: ruleText, from_pillar_key: fromKey, to_pillar_key: toKey }),
      },
    );
  }

  deleteFeedbackRule(ruleId: number): Promise<{ deleted: boolean }> {
    return this.request<{ deleted: boolean }>(`/api/feedback-rules/${ruleId}`, { method: 'DELETE' });
  }

  private pinQuery(): string {
    return this.pin ? `?pin=${encodeURIComponent(this.pin)}` : '';
  }

  thumbUrl(jobId: string, itemId: string): string {
    return `${this.baseUrl}/api/artifacts/${encodeURIComponent(jobId)}/thumb/${encodeURIComponent(itemId)}${this.pinQuery()}`;
  }

  sheetUrl(jobId: string, sheetName: string): string {
    return `${this.baseUrl}/api/artifacts/${encodeURIComponent(jobId)}/sheet/${encodeURIComponent(sheetName)}${this.pinQuery()}`;
  }

  csvDownloadUrl(projectId: string): string {
    return `${this.baseUrl}/api/projects/${encodeURIComponent(projectId)}/ledger.csv${this.pinQuery()}`;
  }

  // ------------------------------ Video Pillar APIs ------------------------------

  scanVideoShoots(projectId: string): Promise<{ shoots: VideoShootScan[] }> {
    return this.request<{ shoots: VideoShootScan[] }>(
      `/api/projects/${encodeURIComponent(projectId)}/video-shoots`,
    );
  }

  runVideoShoot(
    projectId: string,
    shootName: string,
    shootRef: string,
    extractFilmstripAll = false,
  ): Promise<{ job: VideoJob }> {
    return this.request<{ job: VideoJob }>(
      `/api/projects/${encodeURIComponent(projectId)}/video/run-shoot`,
      {
        method: 'POST',
        body: JSON.stringify({
          shoot_name: shootName,
          shoot_ref: shootRef,
          extract_filmstrip_all: extractFilmstripAll,
        }),
      },
    );
  }

  listVideoJobs(projectId: string): Promise<{ jobs: VideoJob[] }> {
    return this.request<{ jobs: VideoJob[] }>(`/api/video/jobs?project_id=${encodeURIComponent(projectId)}`);
  }

  cancelVideoJob(jobId: string): Promise<{ cancelled: boolean }> {
    return this.request<{ cancelled: boolean }>(`/api/video/jobs/${encodeURIComponent(jobId)}/cancel`, {
      method: 'POST',
    });
  }

  discardVideoJob(jobId: string): Promise<{ deleted: boolean }> {
    return this.request<{ deleted: boolean }>(`/api/video/jobs/${encodeURIComponent(jobId)}`, {
      method: 'DELETE',
    });
  }

  listVideoItems(params: {
    project_id?: string;
    job_id?: string;
    status?: string;
    pillar_key?: string;
    shoot_name?: string;
    orientation?: string;
    shot_size?: string;
    quality_flag?: string;
    only_review?: boolean;
    search?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ items: VideoItem[]; total: number; limit: number; offset: number }> {
    const qs = new URLSearchParams();
    if (params.project_id) qs.set('project_id', params.project_id);
    if (params.job_id) qs.set('job_id', params.job_id);
    if (params.status) qs.set('status', params.status);
    if (params.pillar_key) qs.set('pillar_key', params.pillar_key);
    if (params.shoot_name) qs.set('shoot_name', params.shoot_name);
    if (params.orientation) qs.set('orientation', params.orientation);
    if (params.shot_size) qs.set('shot_size', params.shot_size);
    if (params.quality_flag) qs.set('quality_flag', params.quality_flag);
    if (params.only_review) qs.set('only_review', 'true');
    if (params.search) qs.set('search', params.search);
    if (params.limit) qs.set('limit', String(params.limit));
    if (typeof params.offset === 'number' && params.offset > 0) qs.set('offset', String(params.offset));
    return this.request<{ items: VideoItem[]; total: number; limit: number; offset: number }>(
      `/api/video/items?${qs.toString()}`,
    );
  }

  overrideVideoItem(itemId: string, pillarKey: string, learnRuleText = ''): Promise<{ item: VideoItem }> {
    return this.request<{ item: VideoItem }>(`/api/video/items/${encodeURIComponent(itemId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ pillar_key: pillarKey, learn_rule_text: learnRuleText }),
    });
  }

  batchOverrideVideoItems(
    itemIds: string[],
    pillarKey: string,
    learnRuleText = '',
  ): Promise<{ items: VideoItem[]; count: number }> {
    return this.request<{ items: VideoItem[]; count: number }>('/api/video/items/batch-override', {
      method: 'POST',
      body: JSON.stringify({ item_ids: itemIds, pillar_key: pillarKey, learn_rule_text: learnRuleText }),
    });
  }

  extractVideoFilmstrip(itemId: string): Promise<{ item: VideoItem }> {
    return this.request<{ item: VideoItem }>(
      `/api/video/items/${encodeURIComponent(itemId)}/extract-filmstrip`,
      { method: 'POST' },
    );
  }

  moveVideoShootToPillar(
    projectId: string,
    shootName: string,
  ): Promise<{ moved: number; moved_xml: number; errors: number; video_pillar_link: string }> {
    return this.request<{ moved: number; moved_xml: number; errors: number; video_pillar_link: string }>(
      `/api/projects/${encodeURIComponent(projectId)}/video/move-shoot`,
      {
        method: 'POST',
        body: JSON.stringify({ shoot_name: shootName }),
      },
    );
  }

  videoFrameUrl(jobId: string, itemId: string, filename: 'f0.jpg' | 'f1.jpg' | 'f2.jpg' | 'f3.jpg' | 'strip.jpg' = 'f0.jpg'): string {
    return `${this.baseUrl}/api/video/artifacts/${encodeURIComponent(jobId)}/${encodeURIComponent(itemId)}/${filename}${this.pinQuery()}`;
  }

  videoShotLogCsvUrl(projectId: string): string {
    return `${this.baseUrl}/api/projects/${encodeURIComponent(projectId)}/video-shot-log.csv${this.pinQuery()}`;
  }
}
