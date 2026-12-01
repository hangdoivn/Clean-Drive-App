import { Trash2, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { formatBytes } from '../lib/format';

type Props = {
  bytes: bigint;
  email?: string;
  isWorking: boolean;
  onCancel: () => void;
  onConfirm: () => void;
};

export function EmptyTrashDialog({ bytes, email, isWorking, onCancel, onConfirm }: Props) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  return (
    <dialog
      ref={ref}
      className="confirm-dialog"
      aria-labelledby="empty-trash-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!isWorking) onCancel();
      }}
    >
      <button className="dialog-close" type="button" onClick={onCancel} disabled={isWorking} aria-label="Đóng">
        <X size={20} />
      </button>
      <span className="dialog-icon is-danger"><Trash2 size={22} /></span>
      <h2 id="empty-trash-title">Xoá vĩnh viễn {formatBytes(bytes)} trong thùng rác?</h2>
      <p>
        Mọi file trong thùng rác Google Drive{email ? <> của <strong>{email}</strong></> : null} sẽ bị xoá vĩnh viễn,
        kể cả file đã bỏ vào thùng rác từ trước. <strong>Không thể hoàn tác.</strong>
      </p>
      <div className="dialog-actions">
        <button type="button" className="secondary-action" disabled={isWorking} onClick={onCancel}>Huỷ</button>
        <button type="button" className="danger-action" disabled={isWorking} onClick={onConfirm}>
          <Trash2 size={15} /> {isWorking ? 'Đang xoá…' : 'Xoá vĩnh viễn'}
        </button>
      </div>
    </dialog>
  );
}
