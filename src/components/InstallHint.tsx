import { Download, EllipsisVertical, Share, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  canPromptInstall,
  installPlatform,
  isStandalone,
  promptInstall,
  subscribeInstallPrompt,
} from '../lib/pwa';

const DISMISSED_KEY = 'hangdoi-clean-drive-install-hint-dismissed';

function wasDismissed(): boolean {
  try {
    return window.localStorage.getItem(DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

/** Phone-only nudge to add Clean Drive to the home screen; hidden once installed or dismissed. */
export function InstallHint() {
  const [dismissed, setDismissed] = useState(wasDismissed);
  const [canPrompt, setCanPrompt] = useState(canPromptInstall);
  const platform = installPlatform();

  useEffect(() => subscribeInstallPrompt(() => setCanPrompt(canPromptInstall())), []);

  if (dismissed || isStandalone() || (platform === 'other' && !canPrompt)) return null;

  const dismiss = () => {
    setDismissed(true);
    try {
      window.localStorage.setItem(DISMISSED_KEY, '1');
    } catch {
      // Only hidden for this visit.
    }
  };

  return (
    <aside className="install-hint" aria-label="Cài Clean Drive lên điện thoại">
      <img src="/icons/icon-192.png" alt="" width={40} height={40} />
      <div>
        <strong>Cài Clean Drive lên màn hình chính</strong>
        {canPrompt ? (
          <span>Mở như một app, nhanh hơn và ít phải đăng nhập lại.</span>
        ) : platform === 'ios' ? (
          <span>
            Bấm <Share size={14} aria-label="Chia sẻ" /> Chia sẻ, chọn “Thêm vào MH chính”.
            Mở như một app, nhanh hơn và ít phải đăng nhập lại.
          </span>
        ) : (
          <span>
            Mở menu <EllipsisVertical size={14} aria-label="menu" /> của trình duyệt, chọn “Cài đặt ứng dụng”
            hoặc “Thêm vào màn hình chính”.
          </span>
        )}
      </div>
      {canPrompt ? (
        <button type="button" className="bar-primary-action" onClick={() => { void promptInstall(); }}>
          <Download size={15} /> Cài app
        </button>
      ) : null}
      <button type="button" className="icon-action" onClick={dismiss} aria-label="Ẩn gợi ý cài app">
        <X size={16} />
      </button>
    </aside>
  );
}
