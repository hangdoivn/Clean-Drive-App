import type { DriveFile } from '../types';

/**
 * Parallel full listing of a Drive.
 *
 * files.list can only be paged sequentially, so one big query costs one round trip per
 * ~1000 files. Every query here is ordered by createdTime and restricted to a half-open
 * createdTime range [from, to). Because of the ordering, the first page of a range holds
 * exactly its oldest files, so "everything after the last file on that page" is all that
 * is left. That remainder can be cut into smaller ranges and read by several workers at
 * once without re-reading anything:
 *
 * 1. Probe the whole Drive. A small Drive is done after this single request.
 * 2. Whenever a worker would sit idle, the next range that still has pages splits its
 *    unread remainder into equal time slices and hands them out (work stealing). Busy
 *    pools never split, so no request is spent on ranges nobody is waiting for.
 *
 * Safety nets: files are de-duplicated by id (a few files sharing a boundary second are
 * read twice), and a page that comes back unsorted (Drive ignores orderBy on accounts with
 * ~1M files) is never used to split; that range is simply paged to the end.
 */

export type CreatedRange = {
  /** Inclusive lower bound, epoch ms. Undefined = open. */
  from?: number;
  /** Exclusive upper bound, epoch ms. Undefined = open. */
  to?: number;
};

export type ScanPage = {
  files?: DriveFile[];
  nextPageToken?: string;
  incompleteSearch?: boolean;
};

/** Must return files ordered by createdTime ascending (orderBy=createdTime). */
export type FetchPage = (query: string, pageToken?: string) => Promise<ScanPage>;

export type PartitionedScanResult = {
  files: DriveFile[];
  incompleteSearch: boolean;
  requests: number;
};

type Task = CreatedRange & { depth: number };

const DAY = 24 * 60 * 60 * 1000;
const MAX_DEPTH = 24;
const MIN_SPLIT_SPAN = 2 * 60 * 60 * 1000;

function driveTime(ms: number): string {
  // Drive search reads RFC 3339 without a zone suffix as UTC; second precision is enough.
  return new Date(ms).toISOString().slice(0, 19);
}

function floorToSecond(ms: number): number {
  return Math.floor(ms / 1000) * 1000;
}

export function rangeQuery(range: CreatedRange): string {
  const parts = ['trashed=false'];
  if (range.from !== undefined) parts.push(`createdTime >= '${driveTime(range.from)}'`);
  if (range.to !== undefined) parts.push(`createdTime < '${driveTime(range.to)}'`);
  return parts.join(' and ');
}

/** Newest created time on the page if the page is sorted ascending, otherwise undefined. */
function sortedPageEnd(files: DriveFile[]): number | undefined {
  let previous = Number.NEGATIVE_INFINITY;
  for (const file of files) {
    const created = file.createdTime ? Date.parse(file.createdTime) : Number.NaN;
    if (Number.isNaN(created) || created < previous) return undefined;
    previous = created;
  }
  return files.length ? previous : undefined;
}

/** Equal time slices of [from, to), newest first, contiguous and non-overlapping. */
export function splitRange(from: number, to: number, ways: number, depth: number): Task[] {
  const span = to - from;
  const parts: Task[] = [];
  for (let index = ways - 1; index >= 0; index -= 1) {
    parts.push({
      from: index === 0 ? from : floorToSecond(from + (span * index) / ways),
      to: index === ways - 1 ? to : floorToSecond(from + (span * (index + 1)) / ways),
      depth,
    });
  }
  return parts;
}

export async function scanByCreatedTime(
  fetchPage: FetchPage,
  options: { concurrency?: number; now?: number; onProgress?: (itemsFound: number) => void } = {},
): Promise<PartitionedScanResult> {
  const concurrency = Math.max(1, options.concurrency ?? 6);
  const now = options.now ?? Date.now();
  const seen = new Map<string, DriveFile>();
  let incompleteSearch = false;
  let requests = 0;

  const take = (page: ScanPage) => {
    requests += 1;
    for (const file of page.files ?? []) seen.set(file.id, file);
    incompleteSearch ||= Boolean(page.incompleteSearch);
    options.onProgress?.(seen.size);
  };
  const result = () => ({ files: [...seen.values()], incompleteSearch, requests });

  const queue: Task[] = [];
  let active = 0;

  /** Pages one range; when workers are idle, hands the unread remainder of a sorted page to them. */
  const runTask = async (task: Task, firstPage?: ScanPage) => {
    const query = rangeQuery(task);
    let page = firstPage;
    let pageToken: string | undefined;
    do {
      if (!page) {
        page = await fetchPage(query, pageToken);
        take(page);
      }
      pageToken = page.nextPageToken;
      const idle = concurrency - active - queue.length;
      if (pageToken && idle > 0 && task.depth < MAX_DEPTH) {
        const lastCreated = sortedPageEnd(page.files ?? []);
        const remainderFrom = lastCreated === undefined ? undefined : floorToSecond(lastCreated);
        // An open-ended range is bounded at "just after now"; anything newer gets its own range.
        const upper = task.to ?? now + 2 * DAY;
        if (
          remainderFrom !== undefined
          && (task.from === undefined || remainderFrom > task.from)
          && upper - remainderFrom >= MIN_SPLIT_SPAN
        ) {
          const ways = Math.min(6, idle + 1);
          const parts = splitRange(remainderFrom, upper, ways, task.depth + 1);
          if (task.to === undefined) parts.push({ from: upper, depth: task.depth + 1 });
          queue.unshift(...parts);
          return;
        }
      }
      page = undefined;
    } while (pageToken);
  };

  const probe = await fetchPage(rangeQuery({}));
  take(probe);
  if (!probe.nextPageToken) return result();

  await new Promise<void>((resolve, reject) => {
    let failed = false;
    const settle = (work: Promise<void>) => {
      active += 1;
      work.then(
        () => {
          active -= 1;
          if (!queue.length && active === 0) resolve();
          else pump();
        },
        (error) => {
          failed = true;
          reject(error);
        },
      );
    };
    const pump = () => {
      if (failed) return;
      while (active < concurrency && queue.length) settle(runTask(queue.shift()!));
    };
    // The probe is the first page of the whole-Drive range; continue from it.
    settle(runTask({ depth: 0 }, probe));
  });

  return result();
}
