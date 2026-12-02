import { ChevronRight, Folder, Trash2, Undo2, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { formatAge, formatBytes, formatDate } from '../lib/format';
import type { RawFolderStats, RawTree } from '../lib/raw-cleanup';

type Props = {
  tree: RawTree;
  selected: Set<string>;
  cleanupBlocked: boolean;
  blockedReason?: string;
  isCleaning: boolean;
  progress: number;
  progressTotal: number;
  lastTrash?: { rawCount: number; rawBytes: bigint };
  isRestoring: boolean;
  onToggle: (folderId: string) => void;
  onClear: () => void;
  onClean: () => void;
  onUndo: () => void;
  onDismissUndo: () => void;
};

type SortKey = 'raw' | 'old';

const RECENT_DAYS = 30;

function bySort(sort: SortKey) {
  return (a: RawFolderStats, b: RawFolderStats) => {
    if (sort === 'old') return (a.lastModified ?? 0) - (b.lastModified ?? 0);
    return b.rawBytes > a.rawBytes ? 1 : b.rawBytes < a.rawBytes ? -1 : 0;
  };
}

/** Browse folders level by level and pick old projects whose RAW can go to the trash. */
export function RawProjectsPanel({
  tree,
  selected,
  cleanupBlocked,
  blockedReason,
  isCleaning,
  progress,
  progressTotal,
  lastTrash,
  isRestoring,
  onToggle,
  onClear,
  onClean,
  onUndo,
  onDismissUndo,
}: Props) {
  const [path, setPath] = useState<string[]>([]);
  const [sort, setSort] = useState<SortKey>('raw');
  const now = Date.now();

  // Drop path entries that no longer exist (e.g. after a cleanup or a sync).
  const validPath = path.filter((id) => tree.folders.has(id));
  const currentId = validPath.at(-1);
  const current = currentId ? tree.folders.get(currentId) : undefined;
  const childIds = current ? current.subfolderIds : tree.rootIds;
  const rows = useMemo(
    () => childIds.map((id) => tree.folders.get(id)!).filter(Boolean).sort(bySort(sort)),
    [childIds, tree, sort],
  );

  const ancestorSelected = (id: string): boolean => {
    let parentId = tree.byId.get(id)?.parents?.[0];
    for (let depth = 0; parentId && depth < 64; depth += 1) {
      if (selected.has(parentId)) return true;
      parentId = tree.byId.get(parentId)?.parents?.[0];
    }
    return false;
  };

  const selection = useMemo(() => {
    let rawCount = 0;
    let rawBytes = 0n;
    let folders = 0;
    for (const id of selected) {
      const stats = tree.folders.get(id);
      if (!stats || ancestorSelected(id)) continue;
      folders += 1;
      rawCount += stats.rawCount;
      rawBytes += stats.rawBytes;
    }
    return { folders, rawCount, rawBytes };
  }, [selected, tree]); // ancestorSelected only reads selected and tree

  const nameOf = (id: string) => tree.byId.get(id)?.name ?? 'Folder';
  const totalRaw = current ?? tree.rootIds.reduce<RawFolderStats | undefined>((sum, id) => {
    const stats = tree.folders.get(id)!;
    if (!sum) return { ...stats, subfolderIds: [] };
    return {
      ...sum,
      rawBytes: sum.rawBytes + stats.rawBytes,
      rawCount: sum.rawCount + stats.rawCount,
      lockedCount: sum.lockedCount + stats.lockedCount,
      lastModified: Math.max(sum.lastModified ?? 0, stats.lastModified ?? 0) || undefined,
    };
  }, undefined);

  return (
    <section className="raw-panel" aria-labelledby="raw-panel-title">
      <div className="raw-panel__head">
        <h2 id="raw-panel-title">RAW theo dự án</h2>
        <p>
          Bấm vào folder để đi xuống từng cấp, xem dự án nào còn giữ RAW và đã bao lâu không sửa. Chọn dự án rồi chuyển
          RAW vào thùng rác: chỉ file RAW (.ARW, .CR3, .NEF…) và file .xmp đi kèm; JPG, video và file khác giữ nguyên.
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

      <div className="raw-toolbar">
        <p>
          {totalRaw && totalRaw.rawCount + totalRaw.lockedCount > 0 ? (
            <>
              <strong>{formatBytes(totalRaw.rawBytes)} RAW</strong> · {totalRaw.rawCount.toLocaleString('vi-VN')} file
              {currentId ? ` trong ${nameOf(currentId)}` : ' trên Drive'}
            </>
          ) : 'Không có file RAW ở đây.'}
        </p>
        <div className="raw-sort" role="group" aria-label="Sắp xếp">
          <button type="button" aria-pressed={sort === 'raw'} onClick={() => setSort('raw')}>Nhiều RAW nhất</button>
          <button type="button" aria-pressed={sort === 'old'} onClick={() => setSort('old')}>Lâu chưa sửa nhất</button>
        </div>
      </div>

      {cleanupBlocked && blockedReason ? <p className="inline-note" role="status">{blockedReason}</p> : null}

      {rows.length === 0 ? (
        <div className="empty-state">
          <Folder size={28} />
          <strong>{currentId ? 'Không còn folder con nào chứa RAW' : 'Không tìm thấy file RAW trên Drive'}</strong>
          <span>File RAW được nhận theo đuôi .ARW, .CR3, .CR2, .NEF, .RAF, .DNG, .ORF, .RW2…</span>
        </div>
      ) : (
        <div className="raw-list" role="list">
          {rows.map((stats) => {
            const id = stats.id;
            const inherited = ancestorSelected(id);
            const checked = inherited || selected.has(id);
            const canDrill = stats.subfolderIds.length > 0;
            const recent = stats.lastModified !== undefined && now - stats.lastModified < RECENT_DAYS * 86_400_000;
            return (
              <div className={`raw-row${checked ? ' is-selected' : ''}`} role="listitem" key={id}>
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={inherited || stats.rawCount === 0 || cleanupBlocked || isCleaning}
                  onChange={() => onToggle(id)}
                  aria-label={`Chọn RAW của ${nameOf(id)}`}
                />
                <button
                  type="button"
                  className="raw-row__main"
                  onClick={() => canDrill && setPath([...validPath, id])}
                  disabled={!canDrill}
                  aria-label={canDrill ? `Mở ${nameOf(id)}` : nameOf(id)}
                >
                  <Folder size={18} aria-hidden="true" />
                  <span>
                    <strong>{nameOf(id)}</strong>
                    <small>
                      {stats.lastModified
                        ? <>Sửa gần nhất {formatDate(new Date(stats.lastModified).toISOString())} · <b className={recent ? 'is-recent' : ''}>{formatAge(stats.lastModified, now)}</b></>
                        : 'Không rõ ngày sửa'}
                    </small>
                  </span>
                  {canDrill ? <ChevronRight size={16} className="raw-row__chevron" aria-hidden="true" /> : null}
                </button>
                <div className="raw-row__size">
                  <strong>{formatBytes(stats.rawBytes)}</strong>
                  <small>{stats.rawCount.toLocaleString('vi-VN')} file RAW</small>
                  {stats.lockedCount > 0 ? (
                    <small className="is-locked" title="Thuộc dự án đang chạy, không thuộc sở hữu của tài khoản này, không có quyền, hoặc đã gắn dấu sao">
                      + {stats.lockedCount.toLocaleString('vi-VN')} file không dọn được
                    </small>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {isCleaning ? (
        <div className="cleanup-bar" role="status" aria-live="polite">
          <div className="cleanup-bar__info">
            <strong>Đang chuyển RAW vào thùng rác… {progress.toLocaleString('vi-VN')}/{progressTotal.toLocaleString('vi-VN')}</strong>
            <div className="cleanup-bar__progress"><span style={{ width: `${progressTotal ? (progress / progressTotal) * 100 : 0}%` }} /></div>
          </div>
        </div>
      ) : selection.folders > 0 ? (
        <div className="cleanup-bar" role="region" aria-label="Dự án đã chọn">
          <div className="cleanup-bar__info">
            <strong>
              Đã chọn {selection.folders.toLocaleString('vi-VN')} folder · {formatBytes(selection.rawBytes)} RAW
            </strong>
            <span>{selection.rawCount.toLocaleString('vi-VN')} file RAW sẽ được chuyển vào thùng rác.</span>
          </div>
          <div className="cleanup-bar__actions">
            <button type="button" className="ghost-action" onClick={onClear}>Bỏ chọn</button>
            <button type="button" className="bar-primary-action" disabled={cleanupBlocked} onClick={onClean}>
              <Trash2 size={16} /> Chuyển RAW vào thùng rác
            </button>
          </div>
        </div>
      ) : lastTrash ? (
        <div className="cleanup-bar is-done" role="status" aria-live="polite">
          <div className="cleanup-bar__info">
            <strong>
              Đã chuyển {lastTrash.rawCount.toLocaleString('vi-VN')} file RAW ({formatBytes(lastTrash.rawBytes)}) vào thùng rác.
            </strong>
            <span>Dọn sạch thùng rác ở tab Dọn dẹp để lấy lại dung lượng.</span>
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
