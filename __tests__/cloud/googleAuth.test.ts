import { googleAuthService } from '../../src/services/cloud/GoogleAuthService';
import { persistentStorage } from '../../src/services/storage/PersistentStorage';
import { sha256 } from 'js-sha256';

describe('Google OAuth2 Authentication & PKCE Security Flow', () => {
  beforeEach(async () => {
    await googleAuthService.signOut();
    await persistentStorage.removeSecureItem('oauth_state');
    await persistentStorage.removeSecureItem('oauth_code_verifier');
    await persistentStorage.removeSecureItem('oauth_client_id');
  });

  afterAll(() => {
    googleAuthService.dispose();
  });

  test('4. PKCE challenge equals base64url(sha256(verifier))', () => {
    const { verifier, challenge } = googleAuthService.generatePkcePair();
    expect(verifier).toBeDefined();
    expect(verifier.length).toBe(64);

    const hash = sha256.array(verifier);
    const expectedChallenge = Buffer.from(hash)
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');

    expect(challenge).toBe(expectedChallenge);
  });

  test('1. Wrong state is rejected with OAuth state mismatch', async () => {
    await persistentStorage.setSecureItem('oauth_state', 'expected_state_12345');
    await persistentStorage.setSecureItem('oauth_code_verifier', 'verifier_abc');

    const redirectUrl = 'com.aeroshutter://oauth2redirect?code=auth_code_xyz&state=wrong_state_99999';

    await expect(googleAuthService.handleOAuthRedirectUrl(redirectUrl)).rejects.toThrow(
      'OAuth state mismatch'
    );

    // Stored state must be deleted
    const remainingState = await persistentStorage.getSecureItem('oauth_state');
    expect(remainingState).toBeNull();
  });

  test('2. Unsolicited deep link with no stored state is ignored/rejected', async () => {
    // No state saved in storage
    const unsolicitedUrl = 'com.aeroshutter://oauth2redirect?code=unsolicited_code&state=some_random_state';

    await expect(googleAuthService.handleOAuthRedirectUrl(unsolicitedUrl)).rejects.toThrow(
      'No OAuth state stored (unsolicited redirect)'
    );
  });

  test('3. Bare access_token in URL is rejected', async () => {
    await persistentStorage.setSecureItem('oauth_state', 'valid_state');
    const bareTokenUrl = 'com.aeroshutter://oauth2redirect?access_token=ya29.bare_token_attack&state=valid_state';

    await expect(googleAuthService.handleOAuthRedirectUrl(bareTokenUrl)).rejects.toThrow(
      'No authorization code received in redirect'
    );
  });

  test('5. Parallel getValidAccessToken calls trigger exactly one token refresh request', async () => {
    // Set up account with expired token
    const testAccount = {
      id: 'user_123',
      email: 'test@gmail.com',
      displayName: 'Test User',
      accessToken: 'expired_token',
      refreshToken: 'valid_refresh_token',
      expiresAt: Date.now() - 10000, // Expired 10 seconds ago
    };
    await persistentStorage.setSecureItem('tetherflow_google_account', JSON.stringify(testAccount));
    await googleAuthService.restoreSession();

    let refreshCallCount = 0;
    (global as any).fetch = jest.fn(async (url: string) => {
      if (String(url).includes('oauth2.googleapis.com/token')) {
        refreshCallCount++;
        // Small delay to simulate async network flight
        await new Promise((r) => setTimeout(r, 20));
        return {
          ok: true,
          status: 200,
          json: async () => ({
            access_token: 'new_refreshed_access_token_123',
            expires_in: 3600,
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    });

    // Fire 3 parallel token requests
    const results = await Promise.all([
      googleAuthService.getValidAccessToken(),
      googleAuthService.getValidAccessToken(),
      googleAuthService.getValidAccessToken(),
    ]);

    expect(results).toEqual([
      'new_refreshed_access_token_123',
      'new_refreshed_access_token_123',
      'new_refreshed_access_token_123',
    ]);
    expect(refreshCallCount).toBe(1);
  });

  test('6. invalid_grant triggers sign-out and sets needsReauth; network error preserves session', async () => {
    const testAccount = {
      id: 'user_123',
      email: 'test@gmail.com',
      displayName: 'Test User',
      accessToken: 'old_token',
      refreshToken: 'revoked_refresh_token',
      expiresAt: Date.now() - 10000,
    };
    await persistentStorage.setSecureItem('tetherflow_google_account', JSON.stringify(testAccount));
    await googleAuthService.restoreSession();

    // 6a: Test network error (e.g. 503) preserves session
    (global as any).fetch = jest.fn(async () => {
      return {
        ok: false,
        status: 503,
        statusText: 'Service Unavailable',
        text: async () => 'Service Unavailable',
        json: async () => ({ error: 'service_unavailable' }),
      };
    });

    await expect(googleAuthService.getValidAccessToken()).rejects.toThrow();
    expect(googleAuthService.isAuthenticated()).toBe(true);
    expect(googleAuthService.isReauthRequired()).toBe(false);

    // 6b: Test invalid_grant triggers sign-out and sets needsReauth
    (global as any).fetch = jest.fn(async () => {
      return {
        ok: false,
        status: 400,
        statusText: 'Bad Request',
        text: async () => JSON.stringify({ error: 'invalid_grant' }),
        json: async () => ({ error: 'invalid_grant' }),
      };
    });

    await expect(googleAuthService.getValidAccessToken()).rejects.toThrow(
      'Google Drive session revoked or expired. Please re-authenticate.'
    );

    expect(googleAuthService.isAuthenticated()).toBe(false);
    expect(googleAuthService.isReauthRequired()).toBe(true);
  });
});
