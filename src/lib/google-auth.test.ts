import { describe, expect, it } from 'vitest';
import { buildAuthUrl, isReadOnlyToken, parseRedirect, READ_SCOPE, tokenCovers, WRITE_SCOPE } from './google-auth';

const NOW = Date.UTC(2026, 11, 1, 12);

describe('tokens', () => {
  it('lets a full-drive token serve metadata reads but not the other way round', () => {
    const read = { token: 'r', expiresAt: NOW + 3_600_000, scopes: [READ_SCOPE] };
    const write = { token: 'w', expiresAt: NOW + 3_600_000, scopes: [READ_SCOPE, WRITE_SCOPE] };
    expect(tokenCovers(read, READ_SCOPE, NOW)).toBe(true);
    expect(tokenCovers(read, WRITE_SCOPE, NOW)).toBe(false);
    expect(tokenCovers(write, READ_SCOPE, NOW)).toBe(true);
    expect(tokenCovers(write, WRITE_SCOPE, NOW)).toBe(true);
  });

  it('treats a token about to expire as unusable', () => {
    expect(tokenCovers({ token: 'r', expiresAt: NOW + 30_000, scopes: [READ_SCOPE] }, READ_SCOPE, NOW)).toBe(false);
  });

  it('only calls a token read-only when it cannot modify Drive', () => {
    expect(isReadOnlyToken({ token: 'r', expiresAt: NOW, scopes: [READ_SCOPE] })).toBe(true);
    expect(isReadOnlyToken({ token: 'w', expiresAt: NOW, scopes: [READ_SCOPE, WRITE_SCOPE] })).toBe(false);
  });
});

describe('redirect sign-in', () => {
  it('builds a token request that can run silently for a known account', () => {
    const url = new URL(buildAuthUrl({
      clientId: 'client',
      redirectUri: 'https://app.hangdoistudio.vn/clean-drive',
      scopes: [READ_SCOPE, WRITE_SCOPE],
      state: 'abc',
      loginHint: 'me@example.com',
      silent: true,
    }));
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('response_type')).toBe('token');
    expect(url.searchParams.get('prompt')).toBe('none');
    expect(url.searchParams.get('login_hint')).toBe('me@example.com');
    expect(url.searchParams.get('scope')).toBe(`${READ_SCOPE} ${WRITE_SCOPE}`);
    expect(url.searchParams.get('include_granted_scopes')).toBe('true');
  });

  it('accepts a token only when the state matches the pending request', () => {
    const hash = `#state=abc&access_token=tok&expires_in=3599&scope=${encodeURIComponent(`${READ_SCOPE} ${WRITE_SCOPE}`)}`;
    const ok = parseRedirect(hash, '', { state: 'abc', silent: true }, NOW);
    expect(ok).toEqual({
      ok: true,
      token: { token: 'tok', expiresAt: NOW + 3_599_000, scopes: [READ_SCOPE, WRITE_SCOPE] },
    });
    expect(parseRedirect(hash, '', { state: 'other', silent: false }, NOW)).toEqual({
      ok: false, error: 'state_mismatch', silent: false,
    });
    expect(parseRedirect(hash, '', undefined, NOW)).toMatchObject({ ok: false, error: 'state_mismatch' });
  });

  it('reports Google errors from the fragment or the query string', () => {
    expect(parseRedirect('#state=abc&error=login_required', '', { state: 'abc', silent: true }, NOW))
      .toEqual({ ok: false, error: 'login_required', silent: true });
    expect(parseRedirect('', '?state=abc&error=access_denied', { state: 'abc', silent: false }, NOW))
      .toEqual({ ok: false, error: 'access_denied', silent: false });
  });

  it('ignores ordinary URLs', () => {
    expect(parseRedirect('', '?source=app', { state: 'abc', silent: false }, NOW)).toBeUndefined();
    expect(parseRedirect('#top', '', undefined, NOW)).toBeUndefined();
  });
});
