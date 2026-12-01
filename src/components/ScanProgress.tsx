import { RefreshCw } from 'lucide-react';

type Props = {
  count: number;
  hasTrash: boolean;
};

/** Shown under the storage summary while the first full scan is still listing files. */
export function ScanProgress({ count, hasTrash }: Props) {
  return (
    <section className="scan-progress" aria-live="polite" aria-busy="true">
      <RefreshCw className="spin" size={20} aria-hidden="true" />
      <div>
        <h2>Đang đọc danh sách file trên Drive…</h2>
        <p>
          {count > 0 ? `Đã đọc ${count.toLocaleString('vi-VN')} file. ` : ''}
          Danh sách cần dọn hiện ra khi đọc xong; lần sau mở app sẽ nhanh hơn nhiều vì chỉ cần lấy phần thay đổi.
          {hasTrash ? ' Trong lúc chờ, bạn có thể dọn sạch thùng rác ở trên.' : ''}
        </p>
      </div>
      <div className="scan-progress__skeleton" aria-hidden="true"><i /><i /><i /><i /><i /></div>
    </section>
  );
}
