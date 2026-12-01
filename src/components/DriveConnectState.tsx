import { Cloud, LockKeyhole, ShieldCheck } from 'lucide-react';

type Props = {
  isConnecting: boolean;
  error?: string;
  onConnect: () => void;
};

export function DriveConnectState({ isConnecting, error, onConnect }: Props) {
  return (
    <section className="drive-connect-state">
      <span className="drive-connect-state__icon"><Cloud size={28} /></span>
      <h2>Kết nối Google Drive để bắt đầu dọn.</h2>
      <p>
        Clean Drive tìm file trùng, file lớn và file lâu không mở, rồi để bạn chọn file nào chuyển vào thùng rác.
      </p>

      {error ? <div className="drive-connect-state__error">{error}</div> : null}

      <button type="button" className="connect-button drive-connect-state__button" onClick={onConnect} disabled={isConnecting}>
        <Cloud size={17} />
        {isConnecting ? 'Đang kết nối…' : 'Kết nối Google Drive'}
      </button>

      <div className="drive-connect-state__trust">
        <span><ShieldCheck size={15} /> Chỉ đọc tên, dung lượng, ngày sửa; không tải nội dung file</span>
        <span><LockKeyhole size={15} /> Không tự xoá gì: mọi thao tác cần bạn xác nhận</span>
      </div>
    </section>
  );
}
