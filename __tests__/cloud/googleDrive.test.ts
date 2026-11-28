import { googleDriveService } from '../../src/services/cloud/GoogleDriveService';
import { googleAuthService } from '../../src/services/cloud/GoogleAuthService';
import { resumableUploader } from '../../src/services/cloud/ResumableUploader';
import { UploadTask } from '../../src/types/upload';

describe('Google Drive Cloud Integration', () => {
  beforeAll(async () => {
    // Mock global fetch for Google API endpoints during unit testing
    (global as any).fetch = jest.fn(async (url: string, init?: any) => {
      const urlStr = String(url);
      if (urlStr.includes('oauth2/v3/userinfo')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            sub: 'gdrive_user_test_123',
            name: 'Test Photographer',
            email: 'photographer@gmail.com',
            picture: 'https://lh3.googleusercontent.com/test',
          }),
        };
      }
      if (urlStr.includes('drive/v3/about')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            user: {
              displayName: 'Test Photographer',
              emailAddress: 'photographer@gmail.com',
            },
            storageQuota: {
              limit: '107374182400', // 100 GB
              usage: '21474836480',  // 20 GB
              usageInDrive: '15000000000',
              usageInDriveTrash: '1000000000',
            },
          }),
        };
      }
      if (urlStr.includes('files?uploadType=resumable')) {
        return {
          ok: true,
          status: 200,
          headers: {
            get: (h: string) => (h.toLowerCase() === 'location' ? 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=test_session_123' : null),
          },
          text: async (): Promise<string> => '',
        };
      }
      if (urlStr.includes('drive/v3/files?q=')) {
        if (urlStr.includes(encodeURIComponent('Fashion Lookbook')) || urlStr.includes('Fashion')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ files: [] }),
            text: async (): Promise<string> => '',
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            files: [
              {
                id: 'folder_unit_test_123',
                name: 'TetherFlow',
                mimeType: 'application/vnd.google-apps.folder',
                webViewLink: 'https://drive.google.com/drive/folders/folder_unit_test_123',
              },
            ],
          }),
          text: async (): Promise<string> => '',
        };
      }
      if (urlStr.includes('drive/v3/files')) {
        let name = 'TetherFlow';
        if (init && init.body) {
          try {
            const parsed = JSON.parse(init.body);
            if (parsed.name) name = parsed.name;
          } catch {}
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: 'folder_session_test_999',
            name,
            mimeType: 'application/vnd.google-apps.folder',
            webViewLink: `https://drive.google.com/drive/folders/folder_session_test_999`,
          }),
          text: async (): Promise<string> => '',
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ id: 'gfile_default_123' }),
        text: async (): Promise<string> => '',
      };
    });

    // Establish authentic authenticated session
    await googleAuthService.connectWithToken('ya29.a0AfH6SM_test_token_live');
  });

  afterAll(async () => {
    googleDriveService.dispose();
  });

  test('should authenticate user and return valid access token', async () => {
    const account = googleAuthService.getCurrentAccount();
    expect(account).toBeDefined();
    expect(account?.email).toBe('photographer@gmail.com');
    expect(account?.displayName).toBe('Test Photographer');

    const token = await googleAuthService.getValidAccessToken();
    expect(token).toBeDefined();
    expect(token.length).toBeGreaterThan(10);
  });

  test('should create and retrieve session folders', async () => {
    const root = await googleDriveService.getOrCreateRootFolder();
    expect(root.name).toMatch(/TetherFlow|AeroShutter/);

    const sessionFolder = await googleDriveService.createSessionFolder('Fashion Lookbook');
    expect(sessionFolder.name).toContain('Fashion Lookbook');
    expect(sessionFolder.webViewLink).toBeDefined();
  });

  test('should execute resumable chunked upload with progress events', async () => {
    const dummyTask: UploadTask = {
      id: 'task_unit_test_001',
      photoId: 'photo_001',
      sessionId: 'sess_001',
      fileName: 'DSC_0001.JPG',
      localPath: '/storage/DSC_0001.JPG',
      fileSize: 2 * 1024 * 1024,
      mimeType: 'image/jpeg',
      driveFolderId: 'folder_001',
      status: 'PENDING',
      progressBytes: 0,
      progressPercentage: 0,
      retryCount: 0,
      maxRetries: 5,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    const sessionUri = await resumableUploader.initiateSession(dummyTask);
    expect(sessionUri).toContain('resumable');

    let lastProgress = 0;
    const result = await resumableUploader.upload(dummyTask, (progress) => {
      expect(progress.percentage).toBeGreaterThanOrEqual(lastProgress);
      lastProgress = progress.percentage;
    });

    expect(result).toBeDefined();
    expect(result.driveFileId).toBeDefined();
  });
});
