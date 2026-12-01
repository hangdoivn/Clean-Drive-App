import { AlertTriangle, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { formatBytes } from '../lib/format';
import type { ClassifiedFile } from '../types';

type ConfirmDialogProps = {
  files: ClassifiedFile[];
  onCancel: () => void;
  onConfirm: () => void;
};

export function ConfirmDialog({ files, onCancel, onConfirm }: ConfirmDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const bytes = files.reduce((sum, file) => sum + file.bytes, 0n);

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  return (
    <dialog ref={dialogRef} className="confirm-dialog" aria-labelledby="confirm-clean-title" onCancel={onCancel}>
      <button className="dialog-close" type="button" onClick={onCancel} aria-label="Đóng">
        <X size={20} />
      </button>
      <span className="dialog-icon"><AlertTriangle size={24} /></span>
      <h2 id="confirm-clean-title">Chuyển {files.length.toLocaleString('vi-VN')} file ({formatBytes(bytes)}) vào thùng rác?</h2>
      <p>
        File chưa bị xoá vĩnh viễn: bạn bấm Hoàn tác ngay sau đó, hoặc khôi phục từ thùng rác Google Drive trong 30 ngày.
        Dung lượng chỉ được trả lại khi thùng rác được dọn sạch.
      </p>
      <div className="dialog-actions">
        <button type="button" className="secondary-action" onClick={onCancel}>Xem lại</button>
        <button type="button" className="danger-action" onClick={onConfirm}>Chuyển vào thùng rác</button>
      </div>
    </dialog>
  );
}
