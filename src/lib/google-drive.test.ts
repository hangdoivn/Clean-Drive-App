import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DriveFile } from '../types';

const auth = vi.hoisted(() => ({
  requestAccessToken: vi.fn(async (..._args: unknown[]) => 'token-1'),
  forgetToken: vi.fn(),
}));

vi.mock('./google-auth', () => ({
  READ_SCOPE: 'read',
  WRITE_SCOPE: 'write',
  requestAccessToken: auth.requestAccessToken,
  forgetToken: auth.forgetToken,
}));

const files: DriveFile[] = Array.from({ length: 40 }, (_, index) => ({
  id: `f${index}`,
  name: `f${index}.ARW`,
  mimeType: 'image/x-sony-arw',
}));

function respond(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('moveFilesToTrash', () => {
  beforeEach(() => {
    vi.stubGlobal('window', globalThis);
    auth.requestAccessToken.mockClear();
    auth.forgetToken.mockClear();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('pauses when the Google session expires and hands back what is left', async () => {
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn(async () => {
      calls += 1;
      return calls <= 10 ? respond(200, { id: 'x', trashed: true }) : respond(401, { error: { message: 'Invalid Credentials' } });
    }));
    const { moveFilesToTrash } = await import('./google-drive');

    const result = await moveFilesToTrash(files, () => undefined);

    expect(result.succeeded).toHaveLength(10);
    expect(result.failed).toEqual([]);
    expect(result.succeeded.length + result.pending.length).toBe(files.length);
    expect(new Set([...result.succeeded, ...result.pending.map((file) => file.id)]).size).toBe(files.length);
    expect(auth.forgetToken).toHaveBeenCalledWith('token-1');
  });

  it('asks for a token that outlives the batch, capped at under an hour', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => respond(200, { id: 'x', trashed: true })));
    const { moveFilesToTrash } = await import('./google-drive');

    const small = await moveFilesToTrash(files, () => undefined);
    expect(small.pending).toEqual([]);
    const smallOptions = auth.requestAccessToken.mock.calls[0][3] as unknown as { minValidMs: number };
    expect(smallOptions.minValidMs).toBeGreaterThan(5 * 60_000);
    expect(smallOptions.minValidMs).toBeLessThan(6 * 60_000);

    const huge = Array.from({ length: 50_000 }, (_, index) => ({ ...files[0], id: `h${index}` }));
    vi.stubGlobal('fetch', vi.fn(async () => respond(401, { error: { message: 'stop' } })));
    await moveFilesToTrash(huge, () => undefined);
    const hugeOptions = auth.requestAccessToken.mock.calls[1][3] as unknown as { minValidMs: number };
    expect(hugeOptions.minValidMs).toBe(55 * 60_000);
  });
});
