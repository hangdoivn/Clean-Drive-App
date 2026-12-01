import {
  Check,
  ExternalLink,
  LockKeyhole,
  Search,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { formatBytes, formatDate } from '../lib/format';
import type { CategoryId, ClassifiedFile, CleanupRules, FileKind } from '../types';
import { FileIcon } from './FileIcon';

type FileTableProps = {
  files: ClassifiedFile[];
  activeCategory: CategoryId;
  selectedIds: Set<string>;
  cleanupBlocked?: boolean;
  rules: CleanupRules;
  onRulesChange: (rules: CleanupRules) => void;
  onToggle: (file: ClassifiedFile) => void;
  onToggleAll: (files: ClassifiedFile[]) => void;
  onChooseDuplicateKeeper: (groupId: string, fileId: string) => void;
};

const LARGE_OPTIONS = [
  { value: 250_000_000, label: '250 MB' },
  { value: 500_000_000, label: '500 MB' },
  { value: 1_000_000_000, label: '1 GB' },
  { value: 2_000_000_000, label: '2 GB' },
  { value: 5_000_000_000, label: '5 GB' },
];

const OLD_OPTIONS = [
  { value: 180, label: '6 tháng' },
  { value: 365, label: '1 năm' },
  { value: 730, label: '2 năm' },
  { value: 1095, label: '3 năm' },
];

const kindLabels: Record<FileKind, string> = {
  video: 'Video',
  'photo-raw': 'Photo RAW',
  image: 'Hình ảnh',
  design: 'Design',
  'editing-project': 'Project edit',
  archive: 'Archive',
  document: 'Tài liệu',
  folder: 'Folder',
  other: 'Khác',
};

function reasonLabel(file: ClassifiedFile, oldFileDays: number): string {
  if (file.categories.includes('duplicate')) {
    return file.duplicateRole === 'keep'
      ? `Bản giữ lại · ${file.duplicateCount} bản giống nhau`
      : `Có thể dọn · ${file.duplicateCount} bản giống nhau`;
  }
  if (file.categories.includes('large')) return 'File dung lượng lớn';
  if (file.categories.includes('old')) {
    const years = oldFileDays / 365;
    return years >= 1
      ? `Không hoạt động hơn ${Number.isInteger(years) ? years : years.toFixed(1)} năm`
      : 'Không hoạt động hơn 6 tháng';
  }
  if (file.categories.includes('empty')) return 'Không có file bên trong';
  return 'Đề xuất xem lại';
}

function categoryDescription(category: CategoryId, rules: CleanupRules): string {
  const large = LARGE_OPTIONS.find((option) => option.value === rules.largeFileBytes)?.label ?? formatBytes(BigInt(rules.largeFileBytes));
  const old = OLD_OPTIONS.find((option) => option.value === rules.oldFileDays)?.label ?? `${rules.oldFileDays} ngày`;
  switch (category) {
    case 'duplicate':
      return 'File giống hệt nhau về nội dung. Mỗi nhóm giữ lại 1 bản; bấm “Giữ bản này” để đổi bản được giữ.';
    case 'large':
      return `File từ ${large} trở lên, lớn nhất ở trên.`;
    case 'old':
      return `File không ai mở hay sửa trong ${old} trở lên.`;
    case 'empty':
      return 'Folder không chứa file hay folder con nào.';
    default:
      return 'Mọi file nên xem lại, file dọn được và lớn nhất ở trên. File có ổ khoá được bảo vệ nên không chọn được.';
  }
}

function disabledReason(file: ClassifiedFile, cleanupBlocked?: boolean): string | undefined {
  if (cleanupBlocked) return 'Drive chưa ở trạng thái cho phép thay đổi';
  if (file.protectedReason) return file.protectedReason;
  if (file.duplicateRole === 'keep') return 'Clean giữ lại ít nhất 1 bản trong nhóm trùng lặp';
  return undefined;
}

function sumBytes(files: ClassifiedFile[]): bigint {
  return files.reduce((sum, file) => sum + file.bytes, 0n);
}

export function FileTable({
  files,
  activeCategory,
  selectedIds,
  cleanupBlocked,
  rules,
  onRulesChange,
  onToggle,
  onToggleAll,
  onChooseDuplicateKeeper,
}: FileTableProps) {
  const [query, setQuery] = useState('');
  const [renderLimit, setRenderLimit] = useState(120);
  const visibleFiles = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase('vi');
    if (!normalized) return files;
    return files.filter((file) => file.name.toLocaleLowerCase('vi').includes(normalized));
  }, [files, query]);

  useEffect(() => {
    setRenderLimit(120);
  }, [query, activeCategory, files]);

  const renderedFiles = visibleFiles.slice(0, renderLimit);
  const selectableFiles = visibleFiles.filter((file) => !disabledReason(file, cleanupBlocked));
  const allSelected = selectableFiles.length > 0 && selectableFiles.every((file) => selectedIds.has(file.id));

  const duplicateGroups = useMemo(() => {
    if (activeCategory !== 'duplicate') return [];
    const groups = new Map<string, ClassifiedFile[]>();
    for (const file of visibleFiles) {
      if (!file.duplicateGroupId) continue;
      const bucket = groups.get(file.duplicateGroupId) ?? [];
      bucket.push(file);
      groups.set(file.duplicateGroupId, bucket);
    }
    return [...groups.entries()]
      .map(([groupId, groupFiles]) => ({
        groupId,
        files: groupFiles.sort((a, b) => {
          if (a.duplicateRole !== b.duplicateRole) return a.duplicateRole === 'keep' ? -1 : 1;
          return b.bytes > a.bytes ? 1 : b.bytes < a.bytes ? -1 : 0;
        }),
      }))
      .sort((a, b) => {
        const aSavings = sumBytes(a.files.filter((file) => file.duplicateRole === 'remove' && !file.protectedReason));
        const bSavings = sumBytes(b.files.filter((file) => file.duplicateRole === 'remove' && !file.protectedReason));
        return bSavings > aSavings ? 1 : bSavings < aSavings ? -1 : 0;
      });
  }, [activeCategory, visibleFiles]);

  const renderedDuplicateGroups = duplicateGroups.slice(0, Math.max(20, Math.floor(renderLimit / 4)));

  const showLargeRule = activeCategory === 'overview' || activeCategory === 'large';
  const showOldRule = activeCategory === 'overview' || activeCategory === 'old';

  return (
    <section className="files-card" aria-labelledby="files-title">
      <div className="files-card__header">
        <p id="files-title" className="files-card__lead">{categoryDescription(activeCategory, rules)}</p>

        <div className="files-toolbar">
          {showLargeRule || showOldRule ? (
            <div className="table-rules" aria-label="Ngưỡng gợi ý dọn">
              <SlidersHorizontal size={15} aria-hidden="true" />
              {showLargeRule ? (
                <label>
                  <span>File lớn từ</span>
                  <select
                    value={rules.largeFileBytes}
                    onChange={(event) => onRulesChange({ ...rules, largeFileBytes: Number(event.target.value) })}
                  >
                    {LARGE_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>{option.label}</option>
                    ))}
                  </select>
                </label>
              ) : null}
              {showOldRule ? (
                <label>
                  <span>Không mở từ</span>
                  <select
                    value={rules.oldFileDays}
                    onChange={(event) => onRulesChange({ ...rules, oldFileDays: Number(event.target.value) })}
                  >
                    {OLD_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>{option.label}</option>
                    ))}
                  </select>
                </label>
              ) : null}
            </div>
          ) : null}

          <label className="search-box">
            <Search size={17} aria-hidden="true" />
            <span className="sr-only">Tìm theo tên file</span>
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Tìm theo tên" />
          </label>

          {selectableFiles.length > 0 ? (
            <button type="button" className="ghost-action select-all-action" onClick={() => onToggleAll(selectableFiles)}>
              {allSelected
                ? 'Bỏ chọn tất cả'
                : `${activeCategory === 'duplicate' ? 'Chọn tất cả bản dư' : 'Chọn tất cả'} (${selectableFiles.length.toLocaleString('vi-VN')})`}
            </button>
          ) : null}
        </div>
      </div>

      {activeCategory === 'duplicate' ? (
        <div className="duplicate-groups">
          {duplicateGroups.length === 0 ? (
            <div className="empty-state">
              <ShieldCheck size={30} />
              <strong>Không tìm thấy nhóm trùng phù hợp</strong>
              <span>Exact duplicate chỉ được xác định khi Google Drive trả cùng checksum và kích thước.</span>
            </div>
          ) : renderedDuplicateGroups.map((group) => {
            const removable = group.files.filter((file) => !disabledReason(file, cleanupBlocked));
            const cleanupable = group.files.filter((file) =>
              file.duplicateRole === 'remove' && !file.protectedReason
            );
            const savings = sumBytes(cleanupable);
            const allGroupSelected = removable.length > 0 && removable.every((file) => selectedIds.has(file.id));

            return (
              <article className="duplicate-group" key={group.groupId}>
                <div className="duplicate-group__head">
                  <div>
                    <strong>{group.files.length} bản giống nhau</strong>
                    <span>Có thể thu hồi tối đa {formatBytes(savings)}</span>
                  </div>
                  {removable.length > 0 ? (
                    <button type="button" onClick={() => onToggleAll(removable)}>
                      {allGroupSelected ? 'Bỏ chọn bản dư' : 'Chọn bản dư'}
                    </button>
                  ) : null}
                </div>

                <div className="duplicate-group__rows">
                  {group.files.map((file) => {
                    const disabled = disabledReason(file, cleanupBlocked);
                    const keeper = file.duplicateRole === 'keep';
                    return (
                      <div className={`duplicate-row${keeper ? ' is-keeper' : ''}${file.protectedReason ? ' is-protected' : ''}`} key={file.id}>
                        <div className="duplicate-row__check">
                          <input
                            type="checkbox"
                            checked={selectedIds.has(file.id)}
                            disabled={Boolean(disabled)}
                            onChange={() => onToggle(file)}
                            aria-label={`Chọn ${file.name}`}
                          />
                        </div>

                        <div className="duplicate-row__file">
                          <FileIcon mimeType={file.mimeType} />
                          <div>
                            <strong>{file.name}</strong>
                            <span>
                              {file.project?.name || kindLabels[file.kind]}
                              {file.webViewLink ? (
                                <> · <a href={file.webViewLink} target="_blank" rel="noreferrer">Mở Drive <ExternalLink size={10} /></a></>
                              ) : null}
                            </span>
                          </div>
                        </div>

                        <div className="duplicate-row__meta">
                          <span>{formatDate(file.viewedByMeTime || file.modifiedTime)}</span>
                          <strong>{formatBytes(file.bytes)}</strong>
                        </div>

                        <div className="duplicate-row__role">
                          {keeper ? (
                            <span className="keeper-badge"><Check size={13} /> Giữ lại</span>
                          ) : file.protectedReason ? (
                            <span className="protection-label" title={file.protectedReason}><LockKeyhole size={13} /> Được bảo vệ</span>
                          ) : (
                            <button
                              type="button"
                              className="choose-keeper"
                              onClick={() => onChooseDuplicateKeeper(group.groupId, file.id)}
                            >
                              Giữ bản này
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </article>
            );
          })}
          {duplicateGroups.length > renderedDuplicateGroups.length ? (
            <button className="file-load-more" type="button" onClick={() => setRenderLimit((value) => value + 120)}>
              Hiển thị thêm · còn {(duplicateGroups.length - renderedDuplicateGroups.length).toLocaleString('vi-VN')} nhóm
            </button>
          ) : null}
        </div>
      ) : (
        <div className="file-table" role="table" aria-label="Danh sách file đề xuất">
          <div className="file-table__row file-table__head" role="row">
            <div role="columnheader" className="check-cell">
              <input
                type="checkbox"
                checked={allSelected}
                disabled={selectableFiles.length === 0}
                onChange={() => onToggleAll(selectableFiles)}
                aria-label="Chọn tất cả file có thể dọn"
              />
            </div>
            <div role="columnheader">Tên file</div>
            <div role="columnheader">Lý do</div>
            <div role="columnheader">Lần hoạt động cuối</div>
            <div role="columnheader" className="align-right">Dung lượng</div>
          </div>

          {visibleFiles.length === 0 ? (
            <div className="empty-state">
              <ShieldCheck size={30} />
              <strong>Không tìm thấy file phù hợp</strong>
              <span>Thử đổi nhóm, ngưỡng hoặc từ khóa tìm kiếm.</span>
            </div>
          ) : renderedFiles.map((file) => {
            const disabled = disabledReason(file, cleanupBlocked);
            return (
              <div className={`file-table__row${disabled ? ' is-protected' : ''}`} role="row" key={file.id}>
                <div role="cell" className="check-cell">
                  <input
                    type="checkbox"
                    checked={selectedIds.has(file.id)}
                    disabled={Boolean(disabled)}
                    onChange={() => onToggle(file)}
                    aria-label={`Chọn ${file.name}`}
                  />
                </div>
                <div role="cell" className="file-name-cell">
                  <FileIcon mimeType={file.mimeType} />
                  <span>
                    <strong>{file.name}</strong>
                    <span className="file-meta-line">
                      <small className="file-kind-chip">{kindLabels[file.kind]}</small>
                      {file.webViewLink ? (
                        <a href={file.webViewLink} target="_blank" rel="noreferrer">
                          Mở Drive <ExternalLink size={11} />
                        </a>
                      ) : null}
                    </span>
                  </span>
                </div>
                <div role="cell" className="reason-cell">
                  {disabled ? (
                    <span className="protection-label" title={disabled}>
                      <LockKeyhole size={14} /> {file.duplicateRole === 'keep' ? 'Giữ lại' : 'Được bảo vệ'}
                    </span>
                  ) : reasonLabel(file, rules.oldFileDays)}
                </div>
                <div role="cell" className="date-cell">{formatDate(file.viewedByMeTime || file.modifiedTime)}</div>
                <div role="cell" className="size-cell align-right">{formatBytes(file.bytes)}</div>
              </div>
            );
          })}
          {visibleFiles.length > renderedFiles.length ? (
            <button className="file-load-more" type="button" onClick={() => setRenderLimit((value) => value + 120)}>
              Hiển thị thêm 120 file · còn {(visibleFiles.length - renderedFiles.length).toLocaleString('vi-VN')}
            </button>
          ) : null}
        </div>
      )}
    </section>
  );
}
