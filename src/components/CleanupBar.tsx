import { Trash2, Undo2, X } from 'lucide-react';
import { formatBytes } from '../lib/format';
import type { ClassifiedFile, DriveFile } from '../types';

type Props = {
  selected: ClassifiedFile[];
  isCleaning: boolean;
  progress: number;
  failedCount: number;
  cleanupBlocked: boolean;
  undoFiles: DriveFile[];
  isRestoring: boolean;
  onClean: () => void;
  onClear: () => void;
  onUndo: () => void;
  onDismissUndo: () => void;
};

function bytesOf(files: DriveFile[]): bigint {
  return files.reduce((sum, file) => sum + BigInt(file.quotaBytesUsed || file.size || '0'), 0n);
}

/** Sticky bar at the bottom of the cleanup list: the single place where files are trashed or restored. */
export function CleanupBar({
  selected,
  isCleaning,
  progress,
  failedCount,
  cleanupBlocked,
  undoFiles,
  isRestoring,
  onClean,
  onClear,
  onUndo,
  onDismissUndo,
}: Props) {
  if (!selected.length && !isCleaning && !undoFiles.length) return null;

  if (isCleaning) {
    const percent = selected.length ? (progress / selected.length) * 100 : 0;
    return (
      <div className="cleanup-bar" role="status" aria-live="polite">
        <div className="cleanup-bar__info">
          <strong>Đang chuyển {progress}/{selected.length} file vào thùng rác…</strong>
          <div className="cleanup-bar__progress"><span style={{ width: `${percent}%` }} /></div>
        </div>
      </div>
    );
  }

  if (selected.length) {
    return (
      <div className="cleanup-bar" role="region" aria-label="File đã chọn">
        <div className="cleanup-bar__info">
          <strong>Đã chọn {selected.length.toLocaleString('vi-VN')} file · {formatBytes(bytesOf(selected))}</strong>
          <span>
            {failedCount > 0
              ? `${failedCount} file chưa chuyển được, vẫn đang được chọn để thử lại.`
              : 'Có thể khôi phục từ thùng rác trong 30 ngày.'}
          </span>
        </div>
        <div className="cleanup-bar__actions">
          {undoFiles.length ? (
            <button type="button" className="ghost-action" disabled={isRestoring} onClick={onUndo}>
              <Undo2 size={15} /> {isRestoring ? 'Đang khôi phục…' : 'Hoàn tác lần trước'}
            </button>
          ) : null}
          <button type="button" className="ghost-action" onClick={onClear}>Bỏ chọn</button>
          <button type="button" className="bar-primary-action" disabled={cleanupBlocked || isRestoring} onClick={onClean}>
            <Trash2 size={16} /> Chuyển vào thùng rác
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="cleanup-bar is-done" role="status" aria-live="polite">
      <div className="cleanup-bar__info">
        <strong>Đã chuyển {undoFiles.length.toLocaleString('vi-VN')} file ({formatBytes(bytesOf(undoFiles))}) vào thùng rác.</strong>
        <span>Dọn sạch thùng rác ở phía trên để lấy lại dung lượng.</span>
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
  );
}
