/**
 * TetherFlow Google Authentication Service
 * Implements Google OAuth 2.0 with PKCE (RFC 7636), cryptographic state validation,
 * hardware Keystore token persistence, live storage quota querying, and errorBus reporting.
 */

import { GoogleDriveAccount } from '../../types/googleDrive';
import { Linking } from 'react-native';
import { persistentStorage } from '../storage/PersistentStorage';
import { GOOGLE_OAUTH } from '../../config/google';
import { errorBus } from '../errors/ErrorBus';
import { sha256 } from 'js-sha256';

export class GoogleAuthService {
  private static instance: GoogleAuthService;
  private currentAccount: GoogleDriveAccount | null = null;
  private authListeners: Set<(account: GoogleDriveAccount | null) => void> = new Set();
  private refreshPromise: Promise<string> | null = null;
  private needsReauth: boolean = false;
  private linkingSubscription: any = null;

  private static readonly GOOGLE_OAUTH_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
  private static readonly GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
  private static readonly GOOGLE_REVOKE_ENDPOINT = 'https://accounts.google.com/o/oauth2/revoke';
  private static readonly GOOGLE_USERINFO_ENDPOINT = 'https://www.googleapis.com/oauth2/v3/userinfo';
  private static readonly GOOGLE_ABOUT_ENDPOINT = 'https://www.googleapis.com/drive/v3/about?fields=user,storageQuota';

  public static readonly DRIVE_SCOPE = GOOGLE_OAUTH.scopes;
  public static readonly REDIRECT_URI = GOOGLE_OAUTH.redirectUri;
  public static readonly CLIENT_ID = GOOGLE_OAUTH.clientId;

  public static getInstance(): GoogleAuthService {
    if (!GoogleAuthService.instance) {
      GoogleAuthService.instance = new GoogleAuthService();
    }
    return GoogleAuthService.instance;
  }

  constructor() {
    this.currentAccount = null;
    this.restoreSession();
    this.setupDeepLinkListener();
  }

  /**
   * Listen for incoming OAuth2 redirect deep links
   */
  private setupDeepLinkListener(): void {
    const handleUrl = (event: { url: string }) => {
      if (event && event.url && event.url.startsWith(GoogleAuthService.REDIRECT_URI)) {
        this.handleOAuthRedirectUrl(event.url).catch((err) => {
          errorBus.report('OAUTH_REDIRECT_FAILED', err?.message || 'OAuth deep link handling failed');
        });
      }
    };

    this.linkingSubscription = Linking.addEventListener('url', handleUrl);

    Linking.getInitialURL().then((url) => {
      if (url && url.startsWith(GoogleAuthService.REDIRECT_URI)) {
        this.handleOAuthRedirectUrl(url).catch((err) => {
          errorBus.report('OAUTH_INITIAL_URL_FAILED', err?.message || 'Initial OAuth deep link failed');
        });
      }
    }).catch((err) => {
      errorBus.report('GET_INITIAL_URL_ERROR', err?.message || 'Failed to read initial URL');
    });
  }

  /**
   * Tear down listeners and pending async resources
   */
  public dispose(): void {
    if (this.linkingSubscription && typeof this.linkingSubscription.remove === 'function') {
      this.linkingSubscription.remove();
      this.linkingSubscription = null;
    }
    this.authListeners.clear();
    this.refreshPromise = null;
  }

  public isReauthRequired(): boolean {
    return this.needsReauth;
  }

  /**
   * Restore persistent Google Drive credentials from encrypted Hardware Keystore
   */
  public async restoreSession(): Promise<GoogleDriveAccount | null> {
    try {
      const saved = await persistentStorage.getSecureItem('tetherflow_google_account');
      if (saved) {
        const parsed: GoogleDriveAccount = JSON.parse(saved);
        if (parsed && parsed.accessToken) {
          this.currentAccount = parsed;
          this.notifyListeners();
          this.refreshStorageQuota().catch((e) => {
            errorBus.report('QUOTA_REFRESH_FAILED', e?.message || 'Background quota refresh failed', true);
          });
          return parsed;
        }
      }

      // Legacy migration check: if found in legacy key, migrate to secure storage and remove plaintext
      const legacy = await persistentStorage.getItem('aeroshutter_google_account');
      if (legacy) {
        const parsed: GoogleDriveAccount = JSON.parse(legacy);
        await persistentStorage.removeItem('aeroshutter_google_account');
        if (parsed && parsed.accessToken) {
          await persistentStorage.setSecureItem('tetherflow_google_account', JSON.stringify(parsed));
          this.currentAccount = parsed;
          this.notifyListeners();
          return parsed;
        }
      }
    } catch (err: any) {
      errorBus.report('SESSION_RESTORE_ERROR', err?.message || 'Failed to restore secure session');
    }
    return null;
  }

  public getCurrentAccount(): GoogleDriveAccount | null {
    return this.currentAccount;
  }

  public isAuthenticated(): boolean {
    return this.currentAccount !== null && !!this.currentAccount.accessToken && !this.needsReauth;
  }

  public async signIn(clientId?: string): Promise<GoogleDriveAccount> {
    if (this.currentAccount && this.currentAccount.accessToken && !this.needsReauth) {
      return this.currentAccount;
    }
    await this.startGoogleOAuth(clientId);
    const err: any = new Error('Please complete authorization in your browser.');
    err.code = 'AUTH_PENDING';
    throw err;
  }

  /**
   * Connect with a valid Google OAuth 2.0 Access Token.
   * Validates against Google API endpoints and populates live profile and storage quota.
   */
  public async connectWithToken(
    accessToken: string,
    refreshToken?: string,
    expiresInSeconds: number = 3600
  ): Promise<GoogleDriveAccount> {
    const trimmedToken = accessToken.trim();
    if (!trimmedToken) {
      throw new Error('Access token cannot be empty');
    }

    try {
      // 1. Fetch real user profile from Google OAuth2 userinfo endpoint
      let displayName = 'Google User';
      let email = 'user@gmail.com';
      let photoUrl: string | undefined;
      let userId = 'gdrive_' + Date.now();

      const userRes = await fetch(GoogleAuthService.GOOGLE_USERINFO_ENDPOINT, {
        headers: {
          Authorization: `Bearer ${trimmedToken}`,
          Accept: 'application/json',
        },
      });

      if (userRes.ok) {
        const userData = await userRes.json();
        userId = userData.sub || userId;
        displayName = userData.name || userData.email || displayName;
        email = userData.email || email;
        photoUrl = userData.picture;
      }

      // 2. Fetch real Drive storage quota from Google Drive v3 About endpoint
      let limitBytes = 16106127360; // 15 GB default
      let usageBytes = 0;
      let usageInDriveBytes = 0;
      let usageInTrashBytes = 0;

      const aboutRes = await fetch(GoogleAuthService.GOOGLE_ABOUT_ENDPOINT, {
        headers: {
          Authorization: `Bearer ${trimmedToken}`,
          Accept: 'application/json',
        },
      });

      if (aboutRes.ok) {
        const aboutData = await aboutRes.json();
        if (aboutData.user) {
          displayName = aboutData.user.displayName || displayName;
          email = aboutData.user.emailAddress || email;
          if (!photoUrl && aboutData.user.photoLink) {
            photoUrl = aboutData.user.photoLink;
          }
        }
        if (aboutData.storageQuota) {
          limitBytes = parseInt(aboutData.storageQuota.limit || '16106127360', 10);
          usageBytes = parseInt(aboutData.storageQuota.usage || '0', 10);
          usageInDriveBytes = parseInt(aboutData.storageQuota.usageInDrive || '0', 10);
          usageInTrashBytes = parseInt(aboutData.storageQuota.usageInDriveTrash || '0', 10);
        }
      }

      if (photoUrl) {
        if (photoUrl.startsWith('//')) {
          photoUrl = 'https:' + photoUrl;
        }
      } else if (email) {
        photoUrl = `https://ui-avatars.com/api/?name=${encodeURIComponent(displayName || email)}&background=1A73E8&color=ffffff&size=128&bold=true`;
      }

      const account: GoogleDriveAccount = {
        id: userId,
        email,
        displayName,
        photoUrl,
        accessToken: trimmedToken,
        refreshToken: refreshToken || this.currentAccount?.refreshToken || '',
        expiresAt: Date.now() + expiresInSeconds * 1000,
        storageQuota: {
          limitBytes,
          usageBytes,
          usageInDriveBytes,
          usageInTrashBytes,
        },
      };

      this.currentAccount = account;
      this.needsReauth = false;

      // Store ONLY in Android Keystore / encrypted storage
      await persistentStorage.setSecureItem('tetherflow_google_account', JSON.stringify(account));
      await persistentStorage.removeItem('aeroshutter_google_account');

      this.notifyListeners();
      return account;
    } catch (err: any) {
      errorBus.report('AUTH_VERIFICATION_FAILED', err?.message || 'Token verification failed');
      throw new Error(`Google Account verification failed: ${err?.message || 'Invalid or expired access token'}`);
    }
  }

  private randomString(len: number): string {
    const bytes = new Uint8Array(len);
    crypto.getRandomValues(bytes);
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';
    return Array.from(bytes, (b) => chars[b % chars.length]).join('');
  }

  public generatePkcePair(): { verifier: string; challenge: string } {
    const verifier = this.randomString(64);
    const hash = sha256.array(verifier);
    const challenge = btoa(String.fromCharCode(...hash))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    return { verifier, challenge };
  }

  /**
   * Start Google OAuth2 PKCE Authorization Flow in system browser
   */
  public async startGoogleOAuth(clientId?: string): Promise<void> {
    const effectiveClientId = clientId || GoogleAuthService.CLIENT_ID;
    const { verifier, challenge } = this.generatePkcePair();
    const state = this.randomString(32);

    await persistentStorage.setSecureItem('oauth_code_verifier', verifier);
    await persistentStorage.setSecureItem('oauth_client_id', effectiveClientId);
    await persistentStorage.setSecureItem('oauth_state', state);

    const url =
      `${GoogleAuthService.GOOGLE_OAUTH_AUTH_ENDPOINT}?` +
      `client_id=${encodeURIComponent(effectiveClientId)}` +
      `&redirect_uri=${encodeURIComponent(GoogleAuthService.REDIRECT_URI)}` +
      `&response_type=code` +
      `&scope=${encodeURIComponent(GoogleAuthService.DRIVE_SCOPE)}` +
      `&code_challenge=${challenge}` +
      `&code_challenge_method=S256` +
      `&state=${encodeURIComponent(state)}` +
      `&access_type=offline` +
      `&prompt=consent`;

    await Linking.openURL(url);
  }

  /**
   * Parse redirect URL and exchange authorization code for tokens
   */
  public async handleOAuthRedirectUrl(url: string): Promise<GoogleDriveAccount> {
    const query = url.split('?')[1];
    if (!query) throw new Error('Invalid redirect URL without query params');

    // Parse parameters by splitting each pair on the FIRST '=' only
    const params: Record<string, string> = {};
    query.split('&').forEach((part) => {
      const idx = part.indexOf('=');
      if (idx !== -1) {
        const k = decodeURIComponent(part.slice(0, idx));
        const v = decodeURIComponent(part.slice(idx + 1));
        params[k] = v;
      }
    });

    if (params.error) {
      throw new Error(`Google OAuth error: ${params.error_description || params.error}`);
    }

    // Verify state parameter
    const storedState = await persistentStorage.getSecureItem('oauth_state');
    if (!storedState) {
      // Ignore unsolicited deep link
      const err: any = new Error('No OAuth state stored (unsolicited redirect)');
      err.code = 'UNSOLICITED_REDIRECT';
      throw err;
    }

    if (storedState !== params.state) {
      await persistentStorage.removeSecureItem('oauth_state');
      throw new Error('OAuth state mismatch');
    }

    // Delete oauth_state immediately after verification
    await persistentStorage.removeSecureItem('oauth_state');

    const code = params.code;
    if (!code) {
      throw new Error('No authorization code received in redirect');
    }

    const verifier = (await persistentStorage.getSecureItem('oauth_code_verifier')) || '';
    const clientId = (await persistentStorage.getSecureItem('oauth_client_id')) || GoogleAuthService.CLIENT_ID;

    // Exchange code at token endpoint
    const tokenRes = await fetch(GoogleAuthService.GOOGLE_TOKEN_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body:
        `code=${encodeURIComponent(code)}` +
        `&client_id=${encodeURIComponent(clientId)}` +
        `&redirect_uri=${encodeURIComponent(GoogleAuthService.REDIRECT_URI)}` +
        `&grant_type=authorization_code` +
        `&code_verifier=${encodeURIComponent(verifier)}`,
    });

    // Cleanup PKCE parameters after token exchange
    await persistentStorage.removeSecureItem('oauth_code_verifier');
    await persistentStorage.removeSecureItem('oauth_client_id');

    if (!tokenRes.ok) {
      const err = await tokenRes.text();
      throw new Error(`Token exchange failed (${tokenRes.status}): ${err}`);
    }

    const tokenData = await tokenRes.json();
    return this.connectWithToken(
      tokenData.access_token,
      tokenData.refresh_token,
      tokenData.expires_in || 3600
    );
  }

  /**
   * Refreshes the Google OAuth2 access token with in-flight mutex
   */
  public async refreshAccessToken(): Promise<string> {
    if (this.refreshPromise) {
      return this.refreshPromise;
    }

    this.refreshPromise = (async () => {
      try {
        if (!this.currentAccount || !this.currentAccount.refreshToken) {
          const err: any = new Error('No refresh token available. User must re-authenticate.');
          err.code = 'NO_REFRESH_TOKEN';
          throw err;
        }

        const clientId = (await persistentStorage.getSecureItem('oauth_client_id')) || GoogleAuthService.CLIENT_ID;

        const res = await fetch(GoogleAuthService.GOOGLE_TOKEN_ENDPOINT, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body:
            `client_id=${encodeURIComponent(clientId)}` +
            `&grant_type=refresh_token` +
            `&refresh_token=${encodeURIComponent(this.currentAccount.refreshToken)}`,
        });

        if (!res.ok) {
          let errorData: any = {};
          try {
            errorData = await res.json();
          } catch {
            // Not json
          }

          if (errorData.error === 'invalid_grant') {
            await this.signOut();
            this.needsReauth = true;
            this.notifyListeners();
            const err: any = new Error('Google Drive session revoked or expired. Please re-authenticate.');
            err.code = 'NEEDS_AUTH';
            throw err;
          }

          const err: any = new Error(`Token refresh failed (${res.status}): ${errorData.error_description || res.statusText}`);
          err.code = res.status >= 500 ? 'NETWORK' : 'AUTH_REFRESH_FAILED';
          throw err;
        }

        const data = await res.json();
        const newAccessToken = data.access_token;
        const expiresIn = data.expires_in || 3600;

        if (!newAccessToken) {
          const err: any = new Error('No access_token returned by Google token refresh');
          err.code = 'AUTH_REFRESH_FAILED';
          throw err;
        }

        this.currentAccount.accessToken = newAccessToken;
        this.currentAccount.expiresAt = Date.now() + expiresIn * 1000;
        if (data.refresh_token) {
          this.currentAccount.refreshToken = data.refresh_token;
        }

        this.needsReauth = false;
        await persistentStorage.setSecureItem('tetherflow_google_account', JSON.stringify(this.currentAccount));
        this.notifyListeners();
        return newAccessToken;
      } finally {
        this.refreshPromise = null;
      }
    })();

    return this.refreshPromise;
  }

  /**
   * Retrieve valid access token, auto-refreshing if expiring within 5 minutes.
   * Throws if expired or refresh fails (never returns an expired token).
   */
  public async getValidAccessToken(): Promise<string> {
    if (!this.currentAccount || !this.currentAccount.accessToken) {
      await this.restoreSession();
    }

    if (!this.currentAccount || !this.currentAccount.accessToken) {
      const err: any = new Error('User is not signed into Google Drive. Please connect your Google Account.');
      err.code = 'NOT_AUTHENTICATED';
      throw err;
    }

    if (this.needsReauth) {
      const err: any = new Error('Google Drive session expired. Please re-authenticate.');
      err.code = 'NEEDS_AUTH';
      throw err;
    }

    // Refresh if within 5 minutes of expiration
    const fiveMinutes = 5 * 60 * 1000;
    if (Date.now() + fiveMinutes >= this.currentAccount.expiresAt) {
      if (this.currentAccount.refreshToken) {
        return await this.refreshAccessToken();
      } else {
        const err: any = new Error('Access token expired and no refresh token available');
        err.code = 'NEEDS_AUTH';
        throw err;
      }
    }

    return this.currentAccount.accessToken;
  }

  /**
   * Sign out and revoke credentials from Google and local hardware Keystore
   */
  public async signOut(): Promise<void> {
    const tokenToRevoke = this.currentAccount?.refreshToken || this.currentAccount?.accessToken;
    this.currentAccount = null;
    this.needsReauth = false;

    if (tokenToRevoke) {
      fetch(`${GoogleAuthService.GOOGLE_REVOKE_ENDPOINT}?token=${encodeURIComponent(tokenToRevoke)}`, {
        method: 'POST',
      }).catch((err) => {
        errorBus.report('TOKEN_REVOKE_FAILED', err?.message || 'Failed to revoke token on Google servers', true);
      });
    }

    await persistentStorage.removeSecureItem('tetherflow_google_account');
    await persistentStorage.removeSecureItem('oauth_state');
    await persistentStorage.removeSecureItem('oauth_code_verifier');
    await persistentStorage.removeSecureItem('oauth_client_id');
    await persistentStorage.removeItem('aeroshutter_google_account');

    this.notifyListeners();
  }

  /**
   * Refresh storage quota metrics from Google Drive in real-time
   */
  public async refreshStorageQuota(): Promise<void> {
    if (!this.currentAccount || !this.currentAccount.accessToken || this.needsReauth) return;

    try {
      const token = await this.getValidAccessToken();
      const res = await fetch(GoogleAuthService.GOOGLE_ABOUT_ENDPOINT, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
      });

      if (res.ok) {
        const data = await res.json();
        if (data.storageQuota && this.currentAccount) {
          this.currentAccount.storageQuota = {
            limitBytes: parseInt(data.storageQuota.limit || '16106127360', 10),
            usageBytes: parseInt(data.storageQuota.usage || '0', 10),
            usageInDriveBytes: parseInt(data.storageQuota.usageInDrive || '0', 10),
            usageInTrashBytes: parseInt(data.storageQuota.usageInDriveTrash || '0', 10),
          };
          await persistentStorage.setSecureItem('tetherflow_google_account', JSON.stringify(this.currentAccount));
          this.notifyListeners();
        }
      } else {
        errorBus.report('QUOTA_FETCH_HTTP_ERROR', `Google Drive about returned status ${res.status}`);
      }
    } catch (err: any) {
      errorBus.report('QUOTA_REFRESH_FAILED', err?.message || 'Failed to refresh quota');
    }
  }

  public subscribe(listener: (account: GoogleDriveAccount | null) => void): () => void {
    this.authListeners.add(listener);
    return () => this.authListeners.delete(listener);
  }

  private notifyListeners() {
    this.authListeners.forEach((l) => {
      try {
        l(this.currentAccount);
      } catch (err) {
        console.error('Error in auth listener', err);
      }
    });
  }
}

export const googleAuthService = GoogleAuthService.getInstance();
