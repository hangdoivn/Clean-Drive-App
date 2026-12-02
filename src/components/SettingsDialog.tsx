import { Database, HardDrive, RefreshCw, RotateCcw, Settings2, ShieldCheck, Trash2, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import type { CleanupRules } from '../types';

type Props = {
  email?: string;
  lastSyncedAt?: string;
  isCached: boolean;
  rules: CleanupRules;
  isSyncing: boolean;
  onRulesChange: (rules: CleanupRules) => void;
  onFullReindex: () => Promise<void>;
  onClearCache: () => Promise<void>;
  onResetDuplicateKeepers: () => void;
  onClose: () => void;
};

const LARGE_OPTIONS = [
  { value: 250_000_000, label: '250 MB' },
  { value: 500_000_000, label: '500 MB' },
  { value: 1_000_000_000, label: '1 GB' },
  { value: 2_000_000_000, label: '2 GB' },
  { value: 5_000_000_000, label: '5 GB' },
];

export function SettingsDialog({
  email,
  lastSyncedAt,
  isCached,
  rules,
  isSyncing,
  onRulesChange,
  onFullReindex,
  onClearCache,
  onResetDuplicateKeepers,
  onClose,
}: Props) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    ref.current?.showModal();
    return () => ref.current?.close();
  }, []);

  return (
    <dialog ref={ref} className="settings-dialog" onCancel={onClose}>
      <button className="dialog-close" type="button" onClick={onClose} aria-label="Đóng">
        <X size={20} />
      </button>

      <div className="settings-dialog__head">
        <span><Settings2 size={20} /></span>
        <div>
          <h2>Cài đặt</h2>
          <p>Chỉ áp dụng trên máy này. Các quy tắc an toàn bên dưới luôn bật.</p>
        </div>
      </div>

      <div className="settings-section">
        <div className="settings-section__head">
          <Database size={16} />
          <div>
            <strong>Tài khoản Google Drive</strong>
            <span>{email || 'Chưa kết nối Google Drive'}</span>
          </div>
        </div>
        <div className="settings-status-grid">
          <div>
            <span>Trạng thái</span>
            <strong>{isCached ? 'Đang xem dữ liệu lưu trên máy' : email ? 'Đã đồng bộ' : 'Chưa kết nối'}</strong>
          </div>
          <div>
            <span>Lần đồng bộ gần nhất</span>
            <strong>{lastSyncedAt ? new Date(lastSyncedAt).toLocaleString('vi-VN') : '—'}</strong>
          </div>
        </div>
        <div className="settings-actions">
          <button type="button" disabled={isSyncing} onClick={() => { void onFullReindex().catch(() => undefined); }}>
            <RefreshCw className={isSyncing ? 'spin' : ''} size={15} />
            {isSyncing ? 'Đang quét lại…' : 'Quét lại toàn bộ Drive'}
          </button>
          <button type="button" disabled={isSyncing} onClick={() => { void onClearCache().catch(() => undefined); }}>
            <Trash2 size={15} /> Xoá dữ liệu lưu trên máy và đăng xuất
          </button>
        </div>
      </div>

      <div className="settings-section">
        <div className="settings-section__head">
          <HardDrive size={16} />
          <div>
            <strong>Gợi ý ở tab Tổng quan</strong>
            <span>Chỉ đổi danh sách gợi ý, không tự xoá gì.</span>
          </div>
        </div>
        <div className="settings-rule-grid">
          <label>
            <span>File lớn khác từ</span>
            <select
              value={rules.largeFileBytes}
              onChange={(event) => onRulesChange({ ...rules, largeFileBytes: Number(event.target.value) })}
            >
              {LARGE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </label>
        </div>
        <button type="button" className="settings-reset-link" onClick={onResetDuplicateKeepers}>
          <RotateCcw size={14} /> Để app tự chọn lại bản giữ trong các nhóm bản trùng
        </button>
      </div>

      <div className="settings-section settings-safety">
        <div className="settings-section__head">
          <ShieldCheck size={16} />
          <div>
            <strong>Quy tắc an toàn luôn bật</strong>
            <span>Không tắt được.</span>
          </div>
        </div>
        <div className="settings-safety-list">
          <span><ShieldCheck size={14} /> Dự án đã khoá (đang chạy) không bị dọn file nào</span>
          <span><ShieldCheck size={14} /> Final luôn được giữ</span>
          <span><ShieldCheck size={14} /> RAW, video gốc, file làm việc chỉ dọn khi bạn chọn dự án</span>
          <span><ShieldCheck size={14} /> Bản trùng luôn giữ lại ít nhất 1 bản</span>
          <span><ShieldCheck size={14} /> Mọi thao tác chỉ chuyển vào thùng rác, cần xác nhận và có Hoàn tác</span>
        </div>
      </div>
    </dialog>
  );
}
