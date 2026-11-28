import { cameraManager } from '../../src/services/camera/CameraManager';
import { dbManager } from '../../src/database/database';
import { sessionRepo } from '../../src/database/sessionRepository';

describe('AeroShutter Camera Tethering & Mode Manager', () => {
  beforeEach(async () => {
    await dbManager.resetForTests();
  });

  afterEach(async () => {
    await cameraManager.disconnect();
  });

  test('should default to USB_OTG hardware tethering mode', () => {
    const info = cameraManager.getCameraInfo();
    expect(info.mode).toBe('USB_OTG');
    expect(cameraManager.getConnectionMode()).toBe('USB_OTG');
  });

  test('should gate MOCK_SIMULATOR behind __DEV__ and fallback to USB_OTG in release', async () => {
    const originalDev = (global as any).__DEV__;
    try {
      // Simulate production / release build
      (global as any).__DEV__ = false;

      await cameraManager.setConnectionMode('MOCK_SIMULATOR');
      expect(cameraManager.getConnectionMode()).toBe('USB_OTG');

      const connected = await cameraManager.connect();
      expect(connected).toBe(false); // No physical USB camera connected in mock test environment
    } finally {
      (global as any).__DEV__ = originalDev;
    }
  });

  test('should handle photo ingestion into active SQLite session', async () => {
    const session = await sessionRepo.createSession({ name: 'Studio Test Session' });
    expect(session.id).toBeDefined();

    const photo = await cameraManager.handleIncomingPhoto({
      fileName: 'DSC_0001.JPG',
      localPath: '/storage/photos/DSC_0001.JPG',
      fileSize: 12 * 1024 * 1024,
      mimeType: 'image/jpeg',
      isRaw: false,
      rawFormat: 'JPEG',
      width: 6000,
      height: 4000,
    });

    expect(photo).toBeDefined();
    expect(photo.sessionId).toBe(session.id);
    expect(photo.fileName).toBe('DSC_0001.JPG');
  });
});
