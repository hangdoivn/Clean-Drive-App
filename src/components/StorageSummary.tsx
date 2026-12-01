import { Trash2 } from 'lucide-react';
import { formatBytes } from '../lib/format';
import type { StorageQuota } from '../types';

type Props = {
  quota: StorageQuota;
  canEmptyTrash: boolean;
  isEmptyingTrash: boolean;
  onEmptyTrash: () => void;
};

function toBytes(value?: string): bigint {
  return BigInt(value || '0');
}

export function StorageSummary({ quota, canEmptyTrash, isEmptyingTrash, onEmptyTrash }: Props) {
  const limit = quota.limit ? toBytes(quota.limit) : undefined;
  const usage = toBytes(quota.usage || quota.usageInDrive);
  const usageInDrive = toBytes(quota.usageInDrive);
  const trash = toBytes(quota.usageInDriveTrash);
  const driveFiles = usageInDrive > trash ? usageInDrive - trash : 0n;
  const outsideDrive = usage > usageInDrive ? usage - usageInDrive : 0n;
  const free = limit && limit > usage ? limit - usage : 0n;
  const percent = limit && limit > 0n ? Math.min(100, Number((usage * 100n) / limit)) : undefined;
  const scale = limit && limit > 0n ? limit : usage;
  const share = (bytes: bigint) => (scale > 0n ? Math.min(100, Number((bytes * 10_000n) / scale) / 100) : 0);
  const tone = percent === undefined ? '' : percent >= 90 ? ' is-critical' : percent >= 75 ? ' is-warning' : '';

  return (
    <section className={`storage-summary${tone}`} aria-labelledby="storage-summary-title">
      <div className="storage-summary__head">
        <h2 id="storage-summary-title">
          {formatBytes(usage)}
          <span>{limit ? ` / ${formatBytes(limit)} đã dùng` : ' đã dùng · quota do tổ chức quản lý'}</span>
        </h2>
        {percent !== undefined ? <strong className="storage-summary__percent">{percent}%</strong> : null}
      </div>

      <div
        className="storage-bar"
        role="img"
        aria-label={`File trên Drive ${formatBytes(driveFiles)}, thùng rác ${formatBytes(trash)}, Gmail và Google Photos ${formatBytes(outsideDrive)}${limit ? `, còn trống ${formatBytes(free)}` : ''}`}
      >
        <span className="is-files" style={{ width: `${share(driveFiles)}%` }} />
        <span className="is-trash" style={{ width: `${share(trash)}%` }} />
        <span className="is-other" style={{ width: `${share(outsideDrive)}%` }} />
      </div>

      <ul className="storage-summary__legend">
        <li><i className="is-files" />File trên Drive <b>{formatBytes(driveFiles)}</b></li>
        <li><i className="is-trash" />Thùng rác <b>{formatBytes(trash)}</b></li>
        <li><i className="is-other" />Gmail &amp; Google Photos <b>{formatBytes(outsideDrive)}</b></li>
        {limit ? <li><i className="is-free" />Còn trống <b>{formatBytes(free)}</b></li> : null}
      </ul>

      {trash > 0n ? (
        <div className="trash-row">
          <Trash2 size={18} aria-hidden="true" />
          <p>
            <strong>Thùng rác đang giữ {formatBytes(trash)}.</strong>{' '}
            Dung lượng này chỉ được trả lại khi thùng rác được dọn sạch. Google tự xoá file sau 30 ngày.
          </p>
          <button
            type="button"
            className="danger-outline-action"
            disabled={!canEmptyTrash || isEmptyingTrash}
            onClick={onEmptyTrash}
          >
            {isEmptyingTrash ? 'Đang dọn…' : 'Dọn sạch thùng rác'}
          </button>
        </div>
      ) : null}
    </section>
  );
}
