import { describe, expect, it } from 'vitest';
import { classifyFiles } from './classify';
import { bucketOf, buildProjectTree, planFolderCleanup, selectionTotals } from './project-tree';
import { lockAppProperties } from './projects';
import { applyCoreProjectOverlay } from './hangdoi-core';
import type { DriveFile } from '../types';

const FOLDER = 'application/vnd.google-apps.folder';
const MB = 1_000_000;

function folder(id: string, parent?: string, extra: Partial<DriveFile> = {}): DriveFile {
  return { id, name: id, mimeType: FOLDER, parents: parent ? [parent] : undefined, ownedByMe: true, capabilities: { canTrash: true }, ...extra };
}

function file(id: string, name: string, parent: string, sizeMb: number, modified = '2024-03-01T00:00:00Z', extra: Partial<DriveFile> = {}): DriveFile {
  return {
    id, name, mimeType: extra.mimeType ?? 'application/octet-stream', parents: [parent], size: String(sizeMb * MB),
    quotaBytesUsed: String(sizeMb * MB), modifiedTime: modified, ownedByMe: true, capabilities: { canTrash: true }, ...extra,
  };
}

const classify = (files: DriveFile[]) => classifyFiles(files);

// Projects/
//   Wedding A/  RAW/ (2 ARW + xmp + .DS_Store)   Final/ (jpg)   Proxy/ (mov)
//   Hotel B/    mixed: ARW next to JPG, one ARW not owned, a footage clip
//   New C/      RAW/ (1 CR3, edited recently)
const drive = classify([
  folder('projects'),
  folder('wedding', 'projects'),
  folder('wedding-raw', 'wedding', { name: 'RAW' }),
  file('w1', 'DSC001.ARW', 'wedding-raw', 50),
  file('w2', 'DSC002.ARW', 'wedding-raw', 50),
  file('w2x', 'DSC002.xmp', 'wedding-raw', 0.01),
  file('wjunk', '.DS_Store', 'wedding-raw', 0.001),
  folder('wedding-final', 'wedding', { name: 'Final' }),
  file('wf1', 'final-001.jpg', 'wedding-final', 8, '2024-05-01T00:00:00Z', { mimeType: 'image/jpeg' }),
  folder('wedding-proxy', 'wedding', { name: 'Proxy' }),
  file('wp1', 'C0001_proxy.mov', 'wedding-proxy', 300, '2024-04-01T00:00:00Z', { mimeType: 'video/quicktime' }),
  folder('hotel', 'projects'),
  file('h1', 'IMG_1.CR3', 'hotel', 40, '2023-01-10T00:00:00Z'),
  file('h1j', 'IMG_1.JPG', 'hotel', 9, '2023-01-10T00:00:00Z', { mimeType: 'image/jpeg' }),
  file('h2', 'IMG_2.CR3', 'hotel', 40, '2023-01-10T00:00:00Z', { ownedByMe: false }),
  file('hx', 'notes.xmp', 'hotel', 0.01),
  folder('hotel-footage', 'hotel', { name: 'Footage' }),
  file('hv', 'C0007.MP4', 'hotel-footage', 2000, '2023-01-10T00:00:00Z', { mimeType: 'video/mp4' }),
  folder('new', 'projects'),
  folder('new-raw', 'new', { name: 'RAW' }),
  file('n1', 'A.CR3', 'new-raw', 30, '2026-11-20T00:00:00Z'),
]);

describe('bucketOf', () => {
  it('sorts production files by what they are for', () => {
    const byId = new Map(drive.map((item) => [item.id, bucketOf(item)]));
    expect(byId.get('w1')).toBe('raw');
    expect(byId.get('wf1')).toBe('final');
    expect(byId.get('wp1')).toBe('proxy');
    expect(byId.get('hv')).toBe('video');
    expect(byId.get('h1j')).toBe('other');
  });
});

describe('buildProjectTree', () => {
  it('rolls sizes per kind and the latest change up to every folder', () => {
    const tree = buildProjectTree(drive);
    expect(tree.rootIds).toEqual(['projects']);
    const projects = tree.folders.get('projects')!;
    expect(projects.buckets.raw.count).toBe(5);
    expect(projects.buckets.final.count).toBe(1);
    expect(projects.lockedCount).toBe(1);
    // Everything except the final JPG and the RAW owned by someone else.
    expect(projects.removable.count).toBe(projects.fileCount - 2);
    expect(new Date(projects.lastModified!).toISOString()).toBe('2026-11-20T00:00:00.000Z');
    expect(projects.subfolderIds.sort()).toEqual(['hotel', 'new', 'wedding']);
    expect(tree.folders.get('wedding')!.subfolderIds.sort()).toEqual(['wedding-final', 'wedding-proxy', 'wedding-raw']);
    expect(tree.folders.get('wedding-final')!.removable.count).toBe(0);
  });

  it('locks everything inside a project marked as running', () => {
    const running = classify(drive.map((item) => item.id === 'wedding'
      ? { ...item, appProperties: { hangdoiProject: '1', hangdoiStatus: 'active' } }
      : item));
    const wedding = buildProjectTree(running).folders.get('wedding')!;
    expect(wedding.locked).toBe(true);
    expect(wedding.status).toBe('active');
    expect(wedding.removable.count).toBe(0);
  });

  it('counts a folder ticked inside another only once', () => {
    const tree = buildProjectTree(drive);
    const both = selectionTotals(tree, ['projects', 'wedding']);
    expect(both.folders).toBe(1);
    expect(both.count).toBe(tree.folders.get('projects')!.removable.count);
  });
});

describe('planFolderCleanup', () => {
  it('trashes a ticked folder whole when nothing in it must stay', () => {
    const plan = planFolderCleanup(drive, ['wedding-raw']);
    expect(plan.items.map((item) => item.id)).toEqual(['wedding-raw']);
    expect(plan.folderItems).toBe(1);
    expect(plan.byBucket.raw.count).toBe(2);
    expect(plan.removed.map((item) => item.id).sort()).toEqual(['w1', 'w2', 'w2x', 'wedding-raw', 'wjunk'].sort());
  });

  it('keeps the Final folder of a ticked project and takes the rest folder by folder', () => {
    const plan = planFolderCleanup(drive, ['wedding']);
    expect(plan.items.map((item) => item.id).sort()).toEqual(['wedding-proxy', 'wedding-raw']);
    expect(plan.keptFinalCount).toBe(1);
    expect(plan.removed.some((item) => item.id === 'wf1' || item.id === 'wedding-final' || item.id === 'wedding')).toBe(false);
  });

  it('never trashes Final, even when only the Final folder is ticked', () => {
    const plan = planFolderCleanup(drive, ['wedding-final']);
    expect(plan.items).toEqual([]);
    expect(plan.keptFinalCount).toBe(1);
  });

  it('empties a folder file by file when it holds something it must keep', () => {
    const plan = planFolderCleanup(drive, ['hotel']);
    // The RAW owned by someone else stays, so "hotel" itself cannot go whole.
    expect(plan.items.map((item) => item.id).sort()).toEqual(['h1', 'h1j', 'hotel-footage', 'hx']);
    expect(plan.lockedCount).toBe(1);
    expect(plan.byBucket.video.bytes).toBe(BigInt(2000 * MB));
  });

  it('merges overlapping ticks and never sends the same file twice', () => {
    const plan = planFolderCleanup(drive, ['projects', 'wedding', 'wedding-raw']);
    const ids = plan.items.map((item) => item.id).sort();
    expect(ids).toEqual(['h1', 'h1j', 'hotel-footage', 'hx', 'new', 'wedding-proxy', 'wedding-raw']);
    expect(new Set(plan.removed.map((item) => item.id)).size).toBe(plan.removed.length);
    for (const removed of plan.removed) expect(ids).toContain(plan.rootOf.get(removed.id));
  });

  it('never trashes a tagged project folder whole, and keeps running projects', () => {
    const tagged = { hangdoiProject: '1', hangdoiStatus: 'delivered' };
    const flat = classify([
      folder('lib'),
      folder('shoot', 'lib', { appProperties: tagged }),
      file('s1', 'A.ARW', 'shoot', 40),
      file('s2', 'B.JPG', 'shoot', 4, '2024-03-01T00:00:00Z', { mimeType: 'image/jpeg' }),
      folder('running', 'lib', { appProperties: { hangdoiProject: '1', hangdoiStatus: 'active' } }),
      file('r1', 'C.ARW', 'running', 40),
    ]);
    const plan = planFolderCleanup(flat, ['lib']);
    expect(plan.folderItems).toBe(0);
    expect(plan.items.map((item) => item.id).sort()).toEqual(['s1', 's2']);
    expect(plan.lockedCount).toBe(1);
  });

  it('does nothing when no folder is ticked', () => {
    expect(planFolderCleanup(drive, []).items).toEqual([]);
  });
});

describe('locking a folder', () => {
  const withProps = (files: DriveFile[], id: string, props: Record<string, string | null>) => files.map((item) => {
    if (item.id !== id) return item;
    const merged: Record<string, string> = { ...(item.appProperties ?? {}) };
    for (const [key, value] of Object.entries(props)) {
      if (value === null) delete merged[key];
      else merged[key] = value;
    }
    return { ...item, appProperties: merged };
  });
  const raw: DriveFile[] = [
    folder('shoot'),
    folder('final', 'shoot', { name: 'Final' }),
    file('f1', 'DSC001.jpg', 'final', 8, '2024-05-01T00:00:00Z', { mimeType: 'image/jpeg' }),
  ];

  it('keeps Final files Final while a plain "Final" folder is locked and after it is unlocked', () => {
    const locked = withProps(raw, 'final', lockAppProperties(raw[1], true));
    expect(bucketOf(classify(locked).find((item) => item.id === 'f1')!)).toBe('final');
    expect(planFolderCleanup(classify(locked), ['shoot']).items).toEqual([]);

    const unlocked = withProps(locked, 'final', lockAppProperties(locked[1], false));
    expect(unlocked[1].appProperties).toEqual({});
    const files = classify(unlocked);
    expect(bucketOf(files.find((item) => item.id === 'f1')!)).toBe('final');
    expect(planFolderCleanup(files, ['shoot']).items).toEqual([]);
  });

  it('marks a real project delivered when unlocked, keeping its tag', () => {
    const project = folder('p', undefined, { appProperties: { hangdoiProject: '1', hangdoiStatus: 'active', hangdoiProjectName: 'Akimitsu' } });
    expect(lockAppProperties(project, false)).toEqual({ hangdoiStatus: 'delivered' });
  });

  it('flags folders whose status comes from Hang Đôi OS', () => {
    const linked = [folder('core', undefined, { appProperties: { hangdoiProject: '1', hangdoiProjectId: 'p-1', hangdoiStatus: 'active' } }), file('c1', 'A.ARW', 'core', 40)];
    const overlaid = applyCoreProjectOverlay(linked, [{ id: 'p-1', name: 'Core', status: 'delivered' } as never]);
    const tree = buildProjectTree(classify(overlaid));
    expect(tree.folders.get('core')).toMatchObject({ coreControlled: true, status: 'delivered', locked: false });
    expect(buildProjectTree(classify(linked)).folders.get('core')!.coreControlled).toBe(false);
  });
});
