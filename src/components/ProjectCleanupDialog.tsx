import { Trash2, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { formatAge, formatBytes, formatDate } from '../lib/format';
import { BUCKETS, type CleanupPlan } from '../lib/project-tree';

type ChosenFolder = { id: string; name: string; lastModified?: number };

type Props = {
  plan: CleanupPlan;
  folders: ChosenFolder[];
  onCancel: () => void;
  onConfirm: () => void;
};

const SHOWN_FOLDERS = 6;
/** Single-file trash calls Drive sustains comfortably with the pool in google-drive.ts. */
const FILES_PER_SECOND = 4;

export function ProjectCleanupDialog({ plan, folders, onCancel, onConfirm }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const now = Date.now();

  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  const minutes = Math.ceil(plan.items.length / FILES_PER_SECOND / 60);
  const nothing = plan.items.length === 0;
  const kinds = BUCKETS.filter((bucket) => plan.byBucket[bucket.id].count > 0);

  return (
    <dialog ref={ref} className="confirm-dialog raw-dialog" aria-labelledby="project-dialog-title" onCancel={onCancel}>
      <button className="dialog-close" type="button" onClick={onCancel} aria-label="Đóng"><X size={20} /></button>
      <span className="dialog-icon"><Trash2 size={22} /></span>
      <h2 id="project-dialog-title">
        {nothing
          ? 'Không có file nào dọn được'
          : `Chuyển ${plan.fileCount.toLocaleString('vi-VN')} file (${formatBytes(plan.removedBytes)}) vào thùng rác?`}
      </h2>

      <ul className="raw-dialog__folders">
        {folders.slice(0, SHOWN_FOLDERS).map((folder) => (
          <li key={folder.id}>
            <strong>{folder.name}</strong>
            <span>
              {folder.lastModified
                ? `Sửa gần nhất ${formatDate(new Date(folder.lastModified).toISOString())} (${formatAge(folder.lastModified, now)})`
                : 'Không rõ ngày sửa'}
            </span>
          </li>
        ))}
        {folders.length > SHOWN_FOLDERS ? <li className="is-more">và {folders.length - SHOWN_FOLDERS} folder khác</li> : null}
      </ul>

      {kinds.length ? (
        <ul className="raw-dialog__kinds">
          {kinds.map((bucket) => (
            <li key={bucket.id}>
              <i className={`bucket-dot is-${bucket.id}`} aria-hidden="true" />
              {bucket.label}
              <b>{formatBytes(plan.byBucket[bucket.id].bytes)}</b>
              <small>{plan.byBucket[bucket.id].count.toLocaleString('vi-VN')} file</small>
            </li>
          ))}
        </ul>
      ) : null}

      <p>
        {plan.keptFinalCount > 0
          ? `${plan.keptFinalCount.toLocaleString('vi-VN')} file Final trong các folder này được giữ nguyên.`
          : 'Không có file Final nào trong các folder này.'}
        {plan.folderItems > 0 ? ` ${plan.folderItems.toLocaleString('vi-VN')} folder được chuyển nguyên folder.` : ''}
        {plan.fileItems > 0 ? ` ${plan.fileItems.toLocaleString('vi-VN')} file nằm cạnh file cần giữ được chuyển từng file` : ''}
        {plan.fileItems > 0 && minutes > 1 ? ` (khoảng ${minutes} phút, cứ để app mở).` : plan.fileItems > 0 ? '.' : ''}
      </p>
      {plan.lockedCount > 0 ? (
        <p className="raw-dialog__locked">
          {plan.lockedCount.toLocaleString('vi-VN')} file không dọn được (thuộc dự án đang chạy, không thuộc sở hữu tài khoản này, không có quyền, hoặc gắn dấu sao) sẽ được giữ nguyên.
        </p>
      ) : null}
      <p>Có thể bấm Hoàn tác ngay sau đó, hoặc khôi phục từ thùng rác Google Drive trong 30 ngày. Dung lượng chỉ được trả lại khi thùng rác được dọn sạch.</p>

      <div className="dialog-actions">
        <button type="button" className="secondary-action" onClick={onCancel}>Xem lại</button>
        <button type="button" className="danger-action" disabled={nothing} onClick={onConfirm}>
          <Trash2 size={15} /> Chuyển vào thùng rác
        </button>
      </div>
    </dialog>
  );
}
