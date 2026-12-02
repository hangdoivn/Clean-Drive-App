import { Trash2, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { formatAge, formatBytes, formatDate } from '../lib/format';
import type { RawCleanupPlan } from '../lib/raw-cleanup';

type ChosenFolder = { id: string; name: string; rawBytes: bigint; lastModified?: number };

type Props = {
  plan: RawCleanupPlan;
  folders: ChosenFolder[];
  onCancel: () => void;
  onConfirm: () => void;
};

const SHOWN_FOLDERS = 6;
/** Single-file trash calls Drive sustains comfortably with the pool in google-drive.ts. */
const FILES_PER_SECOND = 4;

export function RawCleanupDialog({ plan, folders, onCancel, onConfirm }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const now = Date.now();

  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  const minutes = Math.ceil(plan.items.length / FILES_PER_SECOND / 60);
  const nothing = plan.items.length === 0;

  return (
    <dialog ref={ref} className="confirm-dialog raw-dialog" aria-labelledby="raw-dialog-title" onCancel={onCancel}>
      <button className="dialog-close" type="button" onClick={onCancel} aria-label="Đóng"><X size={20} /></button>
      <span className="dialog-icon"><Trash2 size={22} /></span>
      <h2 id="raw-dialog-title">
        {nothing
          ? 'Không có file RAW nào dọn được'
          : `Chuyển ${plan.rawCount.toLocaleString('vi-VN')} file RAW (${formatBytes(plan.rawBytes)}) vào thùng rác?`}
      </h2>

      <ul className="raw-dialog__folders">
        {folders.slice(0, SHOWN_FOLDERS).map((folder) => (
          <li key={folder.id}>
            <strong>{folder.name}</strong>
            <span>
              {formatBytes(folder.rawBytes)} RAW
              {folder.lastModified
                ? ` · sửa gần nhất ${formatDate(new Date(folder.lastModified).toISOString())} (${formatAge(folder.lastModified, now)})`
                : ''}
            </span>
          </li>
        ))}
        {folders.length > SHOWN_FOLDERS ? <li className="is-more">và {folders.length - SHOWN_FOLDERS} folder khác</li> : null}
      </ul>

      <p>
        Chỉ file RAW và file .xmp đi kèm; JPG, video và các file khác giữ nguyên.
        {plan.folderCount > 0 ? ` ${plan.folderCount.toLocaleString('vi-VN')} folder chỉ chứa RAW được chuyển nguyên folder.` : ''}
        {plan.fileCount > 0 ? ` ${plan.fileCount.toLocaleString('vi-VN')} file RAW nằm lẫn với file khác được chuyển từng file` : ''}
        {plan.fileCount > 0 && minutes > 1 ? ` (khoảng ${minutes} phút, cứ để app mở).` : plan.fileCount > 0 ? '.' : ''}
      </p>
      {plan.lockedCount > 0 ? (
        <p className="raw-dialog__locked">
          {plan.lockedCount.toLocaleString('vi-VN')} file RAW không dọn được (thuộc dự án đang chạy, không thuộc sở hữu tài khoản này, không có quyền, hoặc gắn dấu sao) sẽ được giữ nguyên.
        </p>
      ) : null}
      <p>Có thể bấm Hoàn tác ngay sau đó, hoặc khôi phục từ thùng rác Google Drive trong 30 ngày. Dung lượng chỉ được trả lại khi thùng rác được dọn sạch.</p>

      <div className="dialog-actions">
        <button type="button" className="secondary-action" onClick={onCancel}>Xem lại</button>
        <button type="button" className="danger-action" disabled={nothing} onClick={onConfirm}>
          <Trash2 size={15} /> Chuyển RAW vào thùng rác
        </button>
      </div>
    </dialog>
  );
}
