import { describe, expect, it } from 'vitest';
import { buildRawTree, planRawCleanup } from './raw-cleanup';
import type { DriveFile } from '../types';

const FOLDER = 'application/vnd.google-apps.folder';
const MB = 1_000_000;

function folder(id: string, parent?: string, extra: Partial<DriveFile> = {}): DriveFile {
  return { id, name: id, mimeType: FOLDER, parents: parent ? [parent] : undefined, ownedByMe: true, capabilities: { canTrash: true }, ...extra };
}

function file(id: string, name: string, parent: string, sizeMb: number, modified = '2024-03-01T00:00:00Z', extra: Partial<DriveFile> = {}): DriveFile {
  return {
    id, name, mimeType: 'application/octet-stream', parents: [parent], size: String(sizeMb * MB),
    quotaBytesUsed: String(sizeMb * MB), modifiedTime: modified, ownedByMe: true, capabilities: { canTrash: true }, ...extra,
  };
}

// Projects/
//   Wedding A/  RAW/ (2 ARW + xmp + .DS_Store)   Final/ (jpg)
//   Hotel B/    mixed: ARW next to JPG, one ARW not owned
//   New C/      RAW/ (1 CR3, edited recently)
const drive: DriveFile[] = [
  folder('projects'),
  folder('wedding', 'projects'),
  folder('wedding-raw', 'wedding'),
  file('w1', 'DSC001.ARW', 'wedding-raw', 50),
  file('w2', 'DSC002.ARW', 'wedding-raw', 50),
  file('w2x', 'DSC002.xmp', 'wedding-raw', 0.01),
  file('wjunk', '.DS_Store', 'wedding-raw', 0.001),
  folder('wedding-final', 'wedding'),
  file('wf1', 'final-001.jpg', 'wedding-final', 8, '2024-05-01T00:00:00Z'),
  folder('hotel', 'projects'),
  file('h1', 'IMG_1.CR3', 'hotel', 40, '2023-01-10T00:00:00Z'),
  file('h1j', 'IMG_1.JPG', 'hotel', 9, '2023-01-10T00:00:00Z'),
  file('h2', 'IMG_2.CR3', 'hotel', 40, '2023-01-10T00:00:00Z', { ownedByMe: false }),
  file('hx', 'notes.xmp', 'hotel', 0.01),
  folder('new', 'projects'),
  folder('new-raw', 'new'),
  file('n1', 'A.CR3', 'new-raw', 30, '2026-11-20T00:00:00Z'),
];

describe('buildRawTree', () => {
  it('rolls RAW and the latest change up to every folder', () => {
    const tree = buildRawTree(drive);
    expect(tree.rootIds).toEqual(['projects']);
    const projects = tree.folders.get('projects')!;
    expect(projects.rawCount).toBe(4);
    expect(projects.lockedCount).toBe(1);
    expect(projects.rawBytes).toBe(BigInt(170 * MB));
    expect(new Date(projects.lastModified!).toISOString()).toBe('2026-11-20T00:00:00.000Z');
    expect(projects.subfolderIds.sort()).toEqual(['hotel', 'new', 'wedding']);
    // Final JPGs count toward "last changed" but not toward RAW.
    expect(new Date(tree.folders.get('wedding')!.lastModified!).toISOString()).toBe('2024-05-01T00:00:00.000Z');
    expect(tree.folders.get('wedding')!.subfolderIds).toEqual(['wedding-raw']);
  });
});

describe('planRawCleanup', () => {
  it('trashes a RAW-only folder in one call and keeps the finals', () => {
    const plan = planRawCleanup(drive, ['wedding']);
    expect(plan.items.map((item) => item.id)).toEqual(['wedding-raw']);
    expect(plan.folderCount).toBe(1);
    expect(plan.rawCount).toBe(2);
    expect(plan.rawBytes).toBe(BigInt(100 * MB));
    expect(plan.removed.map((item) => item.id).sort()).toEqual(['w1', 'w2', 'w2x', 'wedding-raw', 'wjunk'].sort());
    expect(plan.removed.some((item) => item.id === 'wf1')).toBe(false);
  });

  it('falls back to single RAW files when they sit next to other files, skipping locked ones', () => {
    const plan = planRawCleanup(drive, ['hotel']);
    expect(plan.items.map((item) => item.id)).toEqual(['h1']);
    expect(plan.lockedCount).toBe(1);
    // An unrelated .xmp is not a sidecar of any RAW being removed.
    expect(plan.removed.map((item) => item.id)).toEqual(['h1']);
  });

  it('merges overlapping choices and never sends the same file twice', () => {
    const plan = planRawCleanup(drive, ['projects', 'wedding', 'wedding-raw']);
    const ids = plan.items.map((item) => item.id).sort();
    // The project folders themselves stay, even "new", which holds nothing but its RAW folder.
    expect(ids).toEqual(['h1', 'new-raw', 'wedding-raw']);
    expect(new Set(plan.removed.map((item) => item.id)).size).toBe(plan.removed.length);
    expect(plan.rawCount).toBe(4);
    for (const removed of plan.removed) expect(ids).toContain(plan.rootOf.get(removed.id));
  });

  it('does not trash a RAW folder it is not allowed to', () => {
    const locked = drive.map((item) => item.id === 'wedding-raw' ? { ...item, ownedByMe: false } : item);
    const plan = planRawCleanup(locked, ['wedding']);
    expect(plan.folderCount).toBe(0);
    expect(plan.items.map((item) => item.id).sort()).toEqual(['w1', 'w2', 'w2x']);
  });

  it('trashes RAW day folders separately instead of the folder that groups them', () => {
    const days: DriveFile[] = [
      folder('shoot'),
      folder('raw', 'shoot'),
      folder('day1', 'raw'),
      file('d1', 'A.NEF', 'day1', 25),
      folder('day2', 'raw'),
      file('d2', 'B.NEF', 'day2', 25),
    ];
    const plan = planRawCleanup(days, ['shoot']);
    expect(plan.items.map((item) => item.id).sort()).toEqual(['day1', 'day2']);
    expect(plan.rawCount).toBe(2);
  });

  it('keeps RAW of projects marked as running', () => {
    const running = drive.map((item) => item.id === 'wedding'
      ? { ...item, appProperties: { hangdoiProject: '1', hangdoiStatus: 'active' } }
      : item);
    expect(planRawCleanup(running, ['projects']).items.map((item) => item.id).sort()).toEqual(['h1', 'new-raw']);
    expect(buildRawTree(running).folders.get('wedding')).toMatchObject({ rawCount: 0, lockedCount: 2 });
  });

  it('never trashes a tagged project folder, even when it holds nothing but RAW', () => {
    const tagged = { hangdoiProject: '1', hangdoiStatus: 'delivered' };
    const flat: DriveFile[] = [
      folder('lib'),
      folder('shoot', 'lib', { appProperties: tagged }),
      file('s1', 'A.ARW', 'shoot', 40),
      file('s2', 'B.ARW', 'shoot', 40),
      // A RAW-only folder that has a tagged project inside it is not trashed whole either.
      folder('dump', 'lib'),
      file('d1', 'C.ARW', 'dump', 40),
      folder('nested-project', 'dump', { appProperties: tagged }),
      file('np1', 'D.ARW', 'nested-project', 40),
    ];
    const plan = planRawCleanup(flat, ['lib']);
    expect(plan.folderCount).toBe(0);
    expect(plan.items.map((item) => item.id).sort()).toEqual(['d1', 'np1', 's1', 's2']);
    expect(plan.removed.some((item) => item.mimeType === FOLDER)).toBe(false);
  });

  it('does nothing outside the chosen folders', () => {
    expect(planRawCleanup(drive, ['wedding-final']).items).toEqual([]);
    expect(planRawCleanup(drive, []).items).toEqual([]);
  });
});
