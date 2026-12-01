import { formatBytes } from '../lib/format';
import type { CategoryStats } from '../lib/classify';
import type { CategoryId } from '../types';

type CategoryNavProps = {
  active: CategoryId;
  stats: CategoryStats;
  onChange: (category: CategoryId) => void;
};

const items: { id: CategoryId; label: string }[] = [
  { id: 'overview', label: 'Tất cả' },
  { id: 'duplicate', label: 'Bản trùng' },
  { id: 'large', label: 'File lớn' },
  { id: 'old', label: 'Lâu không mở' },
  { id: 'empty', label: 'Folder rỗng' },
];

export function CategoryNav({ active, stats, onChange }: CategoryNavProps) {
  return (
    <div className="category-tabs" role="group" aria-label="Nhóm cần dọn">
      {items.map((item) => {
        const { count, bytes } = stats[item.id];
        const isActive = active === item.id;
        return (
          <button
            key={item.id}
            type="button"
            className={isActive ? 'category-tab is-active' : 'category-tab'}
            aria-pressed={isActive}
            onClick={() => onChange(item.id)}
          >
            <span className="category-tab__label">{item.label}</span>
            <strong>{item.id === 'empty' ? `${count.toLocaleString('vi-VN')} folder` : formatBytes(bytes)}</strong>
            <small>{item.id === 'empty' ? 'không chứa gì' : `${count.toLocaleString('vi-VN')} file`}</small>
          </button>
        );
      })}
    </div>
  );
}
