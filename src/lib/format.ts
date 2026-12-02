const byteUnits = ['B', 'KB', 'MB', 'GB', 'TB'];

export function formatBytes(value: bigint | string | undefined): string {
  const bytes = typeof value === 'bigint' ? value : BigInt(value || '0');
  if (bytes === 0n) return '0 B';

  let scaled = Number(bytes);
  let unitIndex = 0;
  while (scaled >= 1000 && unitIndex < byteUnits.length - 1) {
    scaled /= 1000;
    unitIndex += 1;
  }

  const digits = scaled >= 100 || unitIndex === 0 ? 0 : scaled >= 10 ? 1 : 2;
  return `${scaled.toLocaleString('vi-VN', { maximumFractionDigits: digits })} ${byteUnits[unitIndex]}`;
}

export function formatDate(value?: string): string {
  if (!value) return 'Không rõ';
  return new Intl.DateTimeFormat('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(new Date(value));
}

export function daysAgo(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return date.toISOString();
}

/** Drive web URL for a file or folder; derived so the scan does not need to fetch webViewLink. */
export function driveLink(file: { id: string; mimeType: string; webViewLink?: string }): string {
  if (file.webViewLink) return file.webViewLink;
  const id = encodeURIComponent(file.id);
  return file.mimeType === 'application/vnd.google-apps.folder'
    ? `https://drive.google.com/drive/folders/${id}`
    : `https://drive.google.com/open?id=${id}`;
}

/** "3 ngày trước", "5 tháng trước", "1 năm 8 tháng trước". */
export function formatAge(timestamp: number, now = Date.now()): string {
  const days = Math.max(0, Math.floor((now - timestamp) / 86_400_000));
  if (days < 1) return 'hôm nay';
  if (days < 31) return `${days} ngày trước`;
  const months = Math.floor(days / 30.44);
  if (months < 12) return `${months} tháng trước`;
  const years = Math.floor(months / 12);
  const rest = months % 12;
  return rest ? `${years} năm ${rest} tháng trước` : `${years} năm trước`;
}
