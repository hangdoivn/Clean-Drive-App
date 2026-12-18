import { describe, expect, it, vi } from 'vitest';
import {
  friendlyHttpError,
  isJobActive,
  isVideoJobActive,
  jobStatusLabel,
  normalizeApiBase,
  parsePillarSlugFromPath,
  PillarApiClient,
  qualityFlagLabel,
  resolveDefaultApiBase,
  shotSizeLabel,
  slugifyProjectName,
  videoJobStatusLabel,
} from './pillar-api';

describe('pillar-api helpers', () => {
  it('normalizes API base URLs and picks prod vs local defaults', () => {
    expect(normalizeApiBase('http://127.0.0.1:8789///')).toBe('http://127.0.0.1:8789');
    expect(normalizeApiBase('  https://tether.hangdoistudio.vn/pillar-api/  ')).toBe(
      'https://tether.hangdoistudio.vn/pillar-api',
    );
    expect(resolveDefaultApiBase('localhost')).toBe('http://127.0.0.1:8789');
    expect(resolveDefaultApiBase('app.hangdoistudio.vn')).toBe('https://tether.hangdoistudio.vn/pillar-api');
  });

  it('classifies active vs terminal job statuses', () => {
    expect(isJobActive('queued')).toBe(true);
    expect(isJobActive('scanning')).toBe(true);
    expect(isJobActive('exporting')).toBe(true);
    expect(isJobActive('classifying')).toBe(true);
    expect(isJobActive('committing')).toBe(true);
    expect(isJobActive('review')).toBe(false);
    expect(isJobActive('done')).toBe(false);
    expect(isJobActive('error')).toBe(false);
    expect(jobStatusLabel('review')).toBe('Cần kiểm tra lại');
    expect(friendlyHttpError(401)).toContain('hết hạn');
    expect(friendlyHttpError(502)).toContain('Hệ thống đang bận');
    expect(friendlyHttpError(400, 'Lỗi riêng')).toBe('Lỗi riêng');
  });

  it('builds artifact and CSV URLs safely and handles API error detail', async () => {
    const mockFetch = vi.fn<typeof fetch>();
    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true, service: 'pillar-sorter', drive_mode: 'local' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const api = new PillarApiClient('http://127.0.0.1:8789/', '1234', mockFetch);
    const h = await api.health();
    expect(h.ok).toBe(true);
    expect(api.thumbUrl('job 1', 'item/2')).toBe('http://127.0.0.1:8789/api/artifacts/job%201/thumb/item%2F2?pin=1234');
    expect(api.sheetUrl('j1', 'sheet_01.jpg')).toBe('http://127.0.0.1:8789/api/artifacts/j1/sheet/sheet_01.jpg?pin=1234');
    expect(api.csvDownloadUrl('proj1')).toBe('http://127.0.0.1:8789/api/projects/proj1/ledger.csv?pin=1234');

    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ detail: 'Không tìm thấy dự án' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    await expect(api.scanShoots('missing')).rejects.toThrow('Không tìm thấy dự án');
  });

  it('never invokes fetch with PillarApiClient as `this` (prevents browser Illegal invocation)', async () => {
    let seenThis: unknown = 'unset';
    const strictBrowserFetch = function (this: unknown) {
      seenThis = this;
      if (this && this !== globalThis) {
        throw new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation");
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    } as unknown as typeof fetch;

    const api = new PillarApiClient('https://tether.hangdoistudio.vn/pillar-api', '', strictBrowserFetch);
    const res = await api.health();
    expect(res.ok).toBe(true);
    expect(seenThis).toBeUndefined();
  });

  it('generates Vietnamese-safe slugs and parses /pillar-sorter/:slug routes', () => {
    expect(slugifyProjectName('Tempura Akimitsu')).toBe('tempura-akimitsu');
    expect(slugifyProjectName('Nhà Hàng Phở Đêm')).toBe('nha-hang-pho-dem');
    expect(parsePillarSlugFromPath('/pillar-sorter/tempura-akimitsu')).toBe('tempura-akimitsu');
    expect(parsePillarSlugFromPath('/pillar-sorter/nanatsu/')).toBe('nanatsu');
    expect(parsePillarSlugFromPath('/pillar-sorter')).toBe('');
  });

  it('builds video frame & shot-log URLs and maps Vietnamese video metadata labels', () => {
    expect(isVideoJobActive('extracting')).toBe(true);
    expect(isVideoJobActive('done')).toBe(false);
    expect(videoJobStatusLabel('extracting')).toBe('Đang trích khung hình');
    expect(shotSizeLabel('close_up')).toBe('Cận cảnh');
    expect(qualityFlagLabel('scene_change')).toBe('Đổi cảnh giữa clip');

    const api = new PillarApiClient('https://tether.hangdoistudio.vn/pillar-api', '9999');
    expect(api.videoFrameUrl('vj1', 'vid_1', 'strip.jpg')).toBe(
      'https://tether.hangdoistudio.vn/pillar-api/api/video/artifacts/vj1/vid_1/strip.jpg?pin=9999',
    );
    expect(api.videoShotLogCsvUrl('proj1')).toBe(
      'https://tether.hangdoistudio.vn/pillar-api/api/projects/proj1/video-shot-log.csv?pin=9999',
    );
  });
});
