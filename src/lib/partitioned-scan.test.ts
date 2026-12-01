import { describe, expect, it } from 'vitest';
import { rangeQuery, scanByCreatedTime, splitRange, type FetchPage } from './partitioned-scan';
import type { DriveFile } from '../types';

const NOW = Date.UTC(2026, 11, 1);

function makeDrive(count: number): DriveFile[] {
  // Skewed like a real Drive: most files in the last two years, a few very old ones.
  return Array.from({ length: count }, (_, index) => {
    const recent = index % 10 !== 0;
    const created = recent
      ? NOW - (index % 700) * 24 * 3600 * 1000 - index * 1000
      : Date.UTC(2003, 0, 1) + index * 3600 * 1000;
    return { id: `f${index}`, name: `f${index}`, mimeType: 'image/jpeg', createdTime: new Date(created).toISOString() };
  });
}

/** Minimal files.list stand-in: honours the createdTime bounds in q, orderBy=createdTime, pages by offset. */
function fakeDrive(files: DriveFile[], pageSize: number, { ignoreOrder = false } = {}) {
  const ordered = ignoreOrder
    ? [...files].sort((a, b) => a.id.localeCompare(b.id))
    : [...files].sort((a, b) => Date.parse(a.createdTime!) - Date.parse(b.createdTime!) || a.id.localeCompare(b.id));
  let inFlight = 0;
  let maxInFlight = 0;
  const fetchPage: FetchPage = async (query, pageToken) => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 1));
    const from = /createdTime >= '([^']+)'/.exec(query)?.[1];
    const to = /createdTime < '([^']+)'/.exec(query)?.[1];
    const matching = ordered.filter((file) => {
      const created = Date.parse(file.createdTime!);
      return (!from || created >= Date.parse(`${from}Z`)) && (!to || created < Date.parse(`${to}Z`));
    });
    const offset = Number(pageToken ?? 0);
    const next = offset + pageSize;
    inFlight -= 1;
    return {
      files: matching.slice(offset, next),
      nextPageToken: next < matching.length ? String(next) : undefined,
    };
  };
  return { fetchPage, maxInFlight: () => maxInFlight };
}

describe('scanByCreatedTime', () => {
  it('builds disjoint createdTime filters in Drive search syntax', () => {
    expect(rangeQuery({ from: Date.UTC(2020, 0, 1), to: Date.UTC(2021, 0, 1) }))
      .toBe("trashed=false and createdTime >= '2020-01-01T00:00:00' and createdTime < '2021-01-01T00:00:00'");
    expect(rangeQuery({})).toBe('trashed=false');
  });

  it('returns every file exactly once while paging ranges in parallel', async () => {
    const files = makeDrive(5000);
    const drive = fakeDrive(files, 100);
    const progress: number[] = [];
    const result = await scanByCreatedTime(drive.fetchPage, { now: NOW, onProgress: (count) => progress.push(count) });

    expect(result.files).toHaveLength(files.length);
    expect(new Set(result.files.map((file) => file.id)).size).toBe(files.length);
    expect(drive.maxInFlight()).toBeGreaterThan(3);
    expect(drive.maxInFlight()).toBeLessThanOrEqual(6);
    // Splits never re-read data: only near-empty ranges add requests beyond the 50 data pages.
    expect(result.requests).toBeLessThan(files.length / 100 + 40);
    expect(progress.at(-1)).toBe(files.length);
  });

  it('finishes a small Drive with the single probe request', async () => {
    const files = makeDrive(40);
    const drive = fakeDrive(files, 1000);
    const result = await scanByCreatedTime(drive.fetchPage, { now: NOW });
    expect(result.files).toHaveLength(40);
    expect(result.requests).toBe(1);
  });

  it('bounds the work when thousands of files were uploaded within the same hour', async () => {
    const burst = Date.UTC(2026, 5, 10, 9);
    const files: DriveFile[] = Array.from({ length: 3000 }, (_, index) => ({
      id: `burst${index}`,
      name: `DSC${index}.ARW`,
      mimeType: 'image/x-sony-arw',
      createdTime: new Date(burst + index * 900).toISOString(),
    }));
    const drive = fakeDrive(files, 100);
    const result = await scanByCreatedTime(drive.fetchPage, { now: NOW });
    expect(new Set(result.files.map((file) => file.id)).size).toBe(3000);
    expect(result.requests).toBeLessThan(30 + 40);
  });

  it('still returns every file when Drive ignores the requested order', async () => {
    const files = makeDrive(2000);
    const drive = fakeDrive(files, 100, { ignoreOrder: true });
    const result = await scanByCreatedTime(drive.fetchPage, { now: NOW });
    expect(new Set(result.files.map((file) => file.id)).size).toBe(files.length);
    expect(result.requests).toBe(20);
  });

  it('splits a range into contiguous slices without gaps or overlaps', () => {
    const from = Date.UTC(2019, 3, 1, 8, 30);
    const to = Date.UTC(2026, 0, 1);
    const parts = splitRange(from, to, 5, 1).sort((a, b) => a.from! - b.from!);
    expect(parts).toHaveLength(5);
    expect(parts[0].from).toBe(from);
    expect(parts.at(-1)!.to).toBe(to);
    for (let index = 1; index < parts.length; index += 1) expect(parts[index].from).toBe(parts[index - 1].to);
  });

  it('reports an incomplete search from any range and stops on errors', async () => {
    const incomplete = await scanByCreatedTime(async (query, pageToken) => ({
      files: query === 'trashed=false' && !pageToken
        ? [{ id: 'old', name: 'old', mimeType: 'text/plain', createdTime: '2019-02-01T00:00:00.000Z' }]
        : [],
      nextPageToken: query === 'trashed=false' && !pageToken ? 'more' : undefined,
      incompleteSearch: query.includes('createdTime >='),
    }), { now: NOW });
    expect(incomplete.incompleteSearch).toBe(true);

    await expect(scanByCreatedTime(async () => {
      throw new Error('quota');
    }, { now: NOW })).rejects.toThrow('quota');
  });
});
