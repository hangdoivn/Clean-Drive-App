import { AlertTriangle, ChevronRight, ExternalLink, Folder, Lock, LockOpen, RotateCw, Trash2, Undo2, X } from 'lucide-react';
import { useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { driveLink, formatAge, formatBytes, formatDate } from '../lib/format';
import { BUCKETS, selectionTotals, type Bucket, type ProjectFolderStats, type ProjectTree } from '../lib/project-tree';

type Props = {
  tree: ProjectTree;
  selected: Set<string>;
  cleanupBlocked: boolean;
  blockedReason?: string;
  isCleaning: boolean;
  progress: number;
  progressTotal: number;
  lastTrash?: { fileCount: number; bytes: bigint };
  /** A cleanup the Google session interrupted. */
  resume?: { remaining: number; done: number };
  isRestoring: boolean;
  isSavingStatus: boolean;
  onToggle: (folderId: string) => void;
  onClear: () => void;
  onClean: () => void;
  onUndo: () => void;
  onDismissUndo: () => void;
  onSetLocked: (folderId: string, locked: boolean) => void;
  onResume: () => void;
  onStopResume: () => void;
};

type SortKey = 'size' | 'old';

const RECENT_DAYS = 30;
const label = (bucket: Bucket) => BUCKETS.find((item) => item.id === bucket)!.label;

/** RAW or footage but no final file anywhere below: worth a second look before cleaning. */
function missingFinal(stats: ProjectFolderStats): boolean {
  return stats.buckets.raw.count + stats.buckets.video.count > 0 && stats.buckets.final.count === 0;
}

function lastChange(stats: ProjectFolderStats, now: number): ReactNode {
  if (stats.lastModified === undefined) return 'Không rõ ngày sửa';
  const recent = now - stats.lastModified < RECENT_DAYS * 86_400_000;
  return (
    <>
      Sửa gần nhất {formatDate(new Date(stats.lastModified).toISOString())} ·{' '}
      <b className={recent ? 'is-recent' : ''}>{formatAge(stats.lastModified, now)}</b>
    </>
  );
}

/** "RAW 2,2 GB · Proxy & cache 1,5 GB · Final 120 file" for a row. */
function kindSummary(stats: ProjectFolderStats): string {
  const parts = BUCKETS
    .filter((bucket) => bucket.id !== 'final' && stats.buckets[bucket.id].bytes > 0n)
    .sort((a, b) => (stats.buckets[b.id].bytes > stats.buckets[a.id].bytes ? 1 : -1))
    .slice(0, 2)
    .map((bucket) => `${label(bucket.id)} ${formatBytes(stats.buckets[bucket.id].bytes)}`);
  if (stats.buckets.final.count > 0) parts.push(`Final ${stats.buckets.final.count.toLocaleString('vi-VN')} file`);
  return parts.join(' · ');
}

/**
 * Projects tab: walk folders, see what each holds and how long it has sat untouched, and tick the
 * folders to clean. A ticked folder goes to the trash with everything in it except Final.
 */
export function ProjectsPanel({
  tree,
  selected,
  cleanupBlocked,
  blockedReason,
  isCleaning,
  progress,
  progressTotal,
  lastTrash,
  resume,
  isRestoring,
  isSavingStatus,
  onToggle,
  onClear,
  onClean,
  onUndo,
  onDismissUndo,
  onSetLocked,
  onResume,
  onStopResume,
}: Props) {
  const [path, setPath] = useState<string[]>([]);
  const [sort, setSort] = useState<SortKey>('size');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const now = Date.now();

  // Drop path entries that no longer exist (after a cleanup or a sync).
  const validPath = path.filter((id) => tree.folders.has(id));
  const currentId = validPath.at(-1);
  const current = currentId ? tree.folders.get(currentId) : undefined;
  const nameOf = (id: string) => tree.byId.get(id)?.name ?? 'Folder';
  // Finals usually sit in a sibling folder ("04 Final"), so a "RAW" folder of a project with
  // finals must not be flagged: only warn when nothing on the way down has any final file.
  const finalAbove = validPath.slice(0, -1).some((id) => (tree.folders.get(id)?.buckets.final.count ?? 0) > 0);
  const finalHere = finalAbove || (current?.buckets.final.count ?? 0) > 0;

  const sorted = useMemo(() => {
    const order = sort === 'old'
      ? (a: ProjectFolderStats, b: ProjectFolderStats) => (a.lastModified ?? 0) - (b.lastModified ?? 0)
      : (a: ProjectFolderStats, b: ProjectFolderStats) => (b.removable.bytes > a.removable.bytes ? 1 : b.removable.bytes < a.removable.bytes ? -1 : 0);
    return (ids: string[]) => ids.map((id) => tree.folders.get(id)!).filter(Boolean).sort(order);
  }, [tree, sort]);
  const topIds = current ? current.subfolderIds : tree.rootIds;

  const ancestorSelected = (id: string): boolean => {
    let parentId = tree.byId.get(id)?.parents?.[0];
    for (let depth = 0; parentId && depth < 64; depth += 1) {
      if (selected.has(parentId)) return true;
      parentId = tree.byId.get(parentId)?.parents?.[0];
    }
    return false;
  };

  /** Open a folder shown anywhere in the tree: extend the path with the folders in between. */
  const open = (id: string) => {
    const chain: string[] = [];
    let cursor: string | undefined = id;
    for (let depth = 0; cursor && cursor !== currentId && depth < 64; depth += 1) {
      chain.unshift(cursor);
      cursor = tree.byId.get(cursor)?.parents?.[0];
    }
    setPath(cursor === currentId ? [...validPath, ...chain] : chain);
  };

  const toggleExpanded = (id: string) => setExpanded((currentSet) => {
    const next = new Set(currentSet);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

  const selection = useMemo(() => selectionTotals(tree, selected), [tree, selected]);

  const renderRows = (ids: string[], depth: number): ReactNode => sorted(ids).map((stats) => {
    const id = stats.id;
    const inherited = ancestorSelected(id);
    const checked = inherited || selected.has(id);
    const hasChildren = stats.subfolderIds.length > 0;
    const isOpen = expanded.has(id);
    const finalOnly = stats.removable.count === 0 && stats.buckets.final.count > 0;
    const disabled = inherited || stats.removable.count === 0 || cleanupBlocked || isCleaning;
    const why = stats.locked ? 'Dự án đang chạy' : finalOnly ? 'Final: luôn giữ' : stats.removable.count === 0 ? 'Không có gì dọn được' : undefined;
    return (
      <div role="listitem" key={id}>
        <div className={`tree-row${checked ? ' is-selected' : ''}`} style={{ '--depth': depth } as CSSProperties}>
          <button
            type="button"
            className={`tree-toggle${isOpen ? ' is-open' : ''}`}
            onClick={() => toggleExpanded(id)}
            disabled={!hasChildren}
            aria-expanded={hasChildren ? isOpen : undefined}
            aria-label={hasChildren ? `${isOpen ? 'Thu gọn' : 'Mở'} folder con của ${nameOf(id)}` : undefined}
            tabIndex={hasChildren ? 0 : -1}
          >
            {hasChildren ? <ChevronRight size={16} /> : null}
          </button>
          <input
            type="checkbox"
            checked={checked}
            disabled={disabled}
            onChange={() => onToggle(id)}
            aria-label={`Chọn folder ${nameOf(id)}`}
            title={why}
          />
          <button type="button" className="tree-name" onClick={() => open(id)} title={`Xem ${nameOf(id)}`}>
            <Folder size={17} aria-hidden="true" />
            <span>
              <strong>
                {nameOf(id)}
                {stats.locked ? <span className="status-chip"><Lock size={11} /> Đang chạy</span> : null}
                {!stats.locked && finalOnly ? <span className="status-chip is-final">Final: luôn giữ</span> : null}
              </strong>
              <small>{lastChange(stats, now)}</small>
            </span>
          </button>
          <div className="raw-row__size">
            <strong>{formatBytes(stats.totalBytes)}</strong>
            <small>{kindSummary(stats) || `${stats.fileCount.toLocaleString('vi-VN')} file`}</small>
            {depth === 0 && !finalHere && missingFinal(stats) ? <small className="is-locked">Chưa thấy Final</small> : null}
          </div>
        </div>
        {hasChildren && isOpen ? <div role="list">{renderRows(stats.subfolderIds, depth + 1)}</div> : null}
      </div>
    );
  });

  return (
    <section className="raw-panel" aria-labelledby="projects-title">
      <div className="raw-panel__head">
        <h2 id="projects-title">Dự án</h2>
        <p>
          Bấm <ChevronRight size={14} className="inline-icon" aria-label="mũi tên" /> để mở folder con, bấm tên để xem
          chi tiết. Tích những folder cần dọn: cả folder được chuyển vào thùng rác, trừ file Final luôn được giữ.
        </p>
      </div>

      <nav className="raw-crumbs" aria-label="Vị trí folder">
        <button type="button" onClick={() => setPath([])} aria-current={!currentId ? 'page' : undefined}>Drive</button>
        {validPath.map((id, index) => (
          <span key={id}>
            <ChevronRight size={14} aria-hidden="true" />
            <button
              type="button"
              onClick={() => setPath(validPath.slice(0, index + 1))}
              aria-current={index === validPath.length - 1 ? 'page' : undefined}
            >
              {nameOf(id)}
            </button>
          </span>
        ))}
      </nav>

      {current && currentId ? (
        <section className="project-card" aria-label={`Tóm tắt ${nameOf(currentId)}`}>
          <div className="project-card__head">
            <div>
              <h3>
                {nameOf(currentId)}
                {current.locked ? <span className="status-chip"><Lock size={12} /> Đang chạy</span> : null}
              </h3>
              <p>
                {lastChange(current, now)} · {formatBytes(current.totalBytes)} · {current.fileCount.toLocaleString('vi-VN')} file
              </p>
            </div>
            <div className="project-card__actions">
              <a className="ghost-action" href={driveLink(tree.byId.get(currentId)!)} target="_blank" rel="noreferrer">
                Mở trong Drive <ExternalLink size={14} />
              </a>
              {current.coreControlled ? (
                <span className="project-card__note">Trạng thái theo Hang Đôi OS</span>
              ) : current.locked && current.status !== 'active' ? (
                <span className="project-card__note">Folder cha đang khoá</span>
              ) : (
                <button
                  type="button"
                  className="ghost-action"
                  disabled={isSavingStatus || cleanupBlocked}
                  onClick={() => onSetLocked(currentId, current.status !== 'active')}
                  title={current.status === 'active'
                    ? 'Cho phép dọn file trong dự án này'
                    : 'Đang làm dự án này: khoá để không file nào bên trong bị dọn'}
                >
                  {current.status === 'active' ? <><LockOpen size={15} /> Mở khoá</> : <><Lock size={15} /> Khoá: đang chạy</>}
                </button>
              )}
            </div>
          </div>

          <ul className="bucket-list">
            {BUCKETS.filter((bucket) => current.buckets[bucket.id].count > 0).map((bucket) => (
              <li key={bucket.id}>
                <i className={`bucket-dot is-${bucket.id}`} aria-hidden="true" />
                <span>
                  <strong>{bucket.label}</strong>
                  <small>{bucket.hint}</small>
                </span>
                <b>{formatBytes(current.buckets[bucket.id].bytes)}</b>
                <small>{current.buckets[bucket.id].count.toLocaleString('vi-VN')} file</small>
              </li>
            ))}
          </ul>

          {!finalAbove && missingFinal(current) ? (
            <p className="inline-note">
              <AlertTriangle size={15} aria-hidden="true" />
              Chưa thấy file Final trong folder này. Kiểm tra đã giao ảnh, video cho khách chưa trước khi dọn.
            </p>
          ) : null}
        </section>
      ) : null}

      <div className="raw-toolbar">
        <p>{topIds.length ? `${topIds.length.toLocaleString('vi-VN')} folder${currentId ? ` trong ${nameOf(currentId)}` : ' trên Drive'}` : ''}</p>
        <div className="raw-sort" role="group" aria-label="Sắp xếp">
          <button type="button" aria-pressed={sort === 'size'} onClick={() => setSort('size')}>Dọn được nhiều nhất</button>
          <button type="button" aria-pressed={sort === 'old'} onClick={() => setSort('old')}>Lâu chưa sửa nhất</button>
        </div>
      </div>

      {cleanupBlocked && blockedReason ? <p className="inline-note" role="status">{blockedReason}</p> : null}

      {topIds.length === 0 ? (
        <div className="empty-state">
          <Folder size={28} />
          <strong>{currentId ? 'Không có folder con' : 'Chưa có folder nào trên Drive'}</strong>
          <span>{currentId ? 'Mọi file của folder này đã được tính ở phần tóm tắt phía trên.' : 'Đồng bộ Drive để xem dự án.'}</span>
        </div>
      ) : (
        <div className="raw-list folder-tree" role="list">{renderRows(topIds, 0)}</div>
      )}

      {isCleaning ? (
        <div className="cleanup-bar" role="status" aria-live="polite">
          <div className="cleanup-bar__info">
            <strong>Đang chuyển vào thùng rác… {progress.toLocaleString('vi-VN')}/{progressTotal.toLocaleString('vi-VN')}</strong>
            <div className="cleanup-bar__progress"><span style={{ width: `${progressTotal ? (progress / progressTotal) * 100 : 0}%` }} /></div>
          </div>
        </div>
      ) : resume ? (
        <div className="cleanup-bar is-paused" role="status" aria-live="polite">
          <div className="cleanup-bar__info">
            <strong>
              Phiên Google đã hết hạn giữa chừng. Đã chuyển {resume.done.toLocaleString('vi-VN')} file, còn {resume.remaining.toLocaleString('vi-VN')} mục.
            </strong>
            <span>Bấm Tiếp tục để đăng nhập lại và chuyển nốt; không cần chọn lại.</span>
          </div>
          <div className="cleanup-bar__actions">
            <button type="button" className="ghost-action" onClick={onStopResume}>Dừng tại đây</button>
            <button type="button" className="bar-primary-action" disabled={cleanupBlocked} onClick={onResume}>
              <RotateCw size={16} /> Tiếp tục chuyển
            </button>
          </div>
        </div>
      ) : selection.folders > 0 ? (
        <div className="cleanup-bar" role="region" aria-label="Folder đã chọn">
          <div className="cleanup-bar__info">
            <strong>
              Đã chọn {selection.folders.toLocaleString('vi-VN')} folder · {formatBytes(selection.bytes)} ({selection.count.toLocaleString('vi-VN')} file)
            </strong>
            <span>Cả folder được chuyển vào thùng rác; file Final bên trong được giữ.</span>
          </div>
          <div className="cleanup-bar__actions">
            <button type="button" className="ghost-action" onClick={onClear}>Bỏ chọn</button>
            <button type="button" className="bar-primary-action" disabled={cleanupBlocked || selection.count === 0} onClick={onClean}>
              <Trash2 size={16} /> Chuyển vào thùng rác
            </button>
          </div>
        </div>
      ) : lastTrash ? (
        <div className="cleanup-bar is-done" role="status" aria-live="polite">
          <div className="cleanup-bar__info">
            <strong>Đã chuyển {lastTrash.fileCount.toLocaleString('vi-VN')} file ({formatBytes(lastTrash.bytes)}) vào thùng rác.</strong>
            <span>Dọn sạch thùng rác ở tab Tổng quan để lấy lại dung lượng.</span>
          </div>
          <div className="cleanup-bar__actions">
            <button type="button" className="ghost-action" disabled={isRestoring} onClick={onUndo}>
              <Undo2 size={15} /> {isRestoring ? 'Đang khôi phục…' : 'Hoàn tác'}
            </button>
            <button type="button" className="icon-action" onClick={onDismissUndo} aria-label="Đóng thông báo">
              <X size={16} />
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
