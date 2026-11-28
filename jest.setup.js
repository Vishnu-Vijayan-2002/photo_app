// Jest Setup configuration
/* eslint-env jest */

// Mock NativeModules
jest.mock('react-native/Libraries/EventEmitter/NativeEventEmitter');

// SQLite in-memory mock storage for unit tests
const mockDb = {
  sessions: [],
  photos: [],
  upload_queue: [],
  presets: [],
  app_settings: [],
};

jest.mock('@shopify/react-native-skia', () => ({
  Skia: {
    RuntimeEffect: {
      Make: jest.fn(() => ({})),
    },
    Surface: {
      MakeOffscreen: jest.fn(() => null),
    },
    Data: {
      fromBytes: jest.fn(() => ({})),
    },
    Image: {
      MakeImageFromEncoded: jest.fn(() => null),
    },
  },
  Canvas: 'Canvas',
  Rect: 'Rect',
  Shader: 'Shader',
  Image: 'Image',
}));

jest.mock('react-native', () => {
  const RN = jest.requireActual('react-native');
  const secureStorage = {};

  RN.Platform.OS = 'android';

  RN.NativeModules.UsbTetherModule = {
    getConnectedDevices: jest.fn().mockResolvedValue([]),
    requestPermission: jest.fn().mockResolvedValue(true),
    openSession: jest.fn().mockResolvedValue({
      manufacturer: 'Sony',
      model: 'ILCE-7M4',
      vendorExtensionId: 6,
      operations: [0x1001, 0x1002, 0x1003, 0x1008, 0x1009, 0x100E],
      events: [0x4002, 0x4003],
      properties: [0x5001],
    }),
    captureShutter: jest.fn().mockResolvedValue(true),
    getBatteryLevel: jest.fn().mockResolvedValue(85),
    closeSession: jest.fn().mockResolvedValue(true),
  };

  RN.NativeModules.EmbeddedFtpServerModule = {
    startServer: jest.fn().mockResolvedValue({ isRunning: true, ipAddress: '192.168.43.1', port: 2121 }),
    stopServer: jest.fn().mockResolvedValue(true),
    getStatus: jest.fn().mockResolvedValue({ isRunning: true, ipAddress: '192.168.43.1' }),
  };

  RN.NativeModules.NativeStorageModule = {
    setItem: jest.fn((k, v) => Promise.resolve(true)),
    getItem: jest.fn((k) => Promise.resolve(null)),
    removeItem: jest.fn((k) => Promise.resolve(true)),
    setSecureItem: jest.fn((k, v) => {
      secureStorage[k] = v;
      return Promise.resolve(true);
    }),
    getSecureItem: jest.fn((k) => Promise.resolve(secureStorage[k] ?? null)),
    removeSecureItem: jest.fn((k) => {
      delete secureStorage[k];
      return Promise.resolve(true);
    }),
    readFileBase64: jest.fn().mockResolvedValue('VGhpcyBpcyBhIHRlc3QgZmlsZQ=='),
    readFileChunk: jest.fn().mockResolvedValue('VGhpcyBpcyBhIHRlc3QgZmlsZQ=='),
    uploadToGoogleDrive: jest.fn().mockImplementation(async () => {
      return {
        statusCode: 200,
        response: JSON.stringify({ id: 'gfile_unit_test' }),
        isComplete: true,
      };
    }),
    writeFileBytes: jest.fn().mockResolvedValue(1024),
    copyExif: jest.fn().mockResolvedValue(true),
    extractEmbeddedJpeg: jest.fn((path) => Promise.resolve(path)),
    extractRawThumbnail: jest.fn((path) => Promise.resolve('file:///mock_thumb.jpg')),
    getImageInfo: jest.fn().mockResolvedValue({ width: 4000, height: 3000, exif: null }),
    getFileSize: jest.fn().mockResolvedValue(1024),
  };

  RN.NativeModules.NativeDatabaseModule = {
    resetForTests: jest.fn(async () => {
      mockDb.sessions = [];
      mockDb.photos = [];
      mockDb.upload_queue = [];
      mockDb.presets = [];
      mockDb.app_settings = [];
      return true;
    }),
    executeSql: jest.fn(async (query, params = []) => {
      const q = query.trim().toUpperCase();

      if (q.startsWith('DELETE FROM')) {
        if (q.includes('SESSIONS')) mockDb.sessions = [];
        if (q.includes('PHOTOS')) mockDb.photos = [];
        if (q.includes('UPLOAD_QUEUE')) mockDb.upload_queue = [];
        return { rows: [], rowsAffected: 1 };
      }

      // SESSIONS
      if (q.startsWith('INSERT INTO SESSIONS')) {
        const [id, name, desc, fId, fUrl, isActive, createdAt, updatedAt] = params;
        mockDb.sessions.push({
          id,
          name,
          description: desc,
          drive_folder_id: fId,
          drive_folder_url: fUrl,
          is_active: isActive,
          created_at: createdAt,
          updated_at: updatedAt,
        });
        return { rows: [], rowsAffected: 1 };
      }
      if (q.startsWith('SELECT * FROM SESSIONS WHERE ID =')) {
        const id = params[0];
        return { rows: mockDb.sessions.filter((s) => s.id === id), rowsAffected: 0 };
      }
      if (q.startsWith('SELECT * FROM SESSIONS WHERE IS_ACTIVE = 1')) {
        return { rows: mockDb.sessions.filter((s) => s.is_active === 1), rowsAffected: 0 };
      }
      if (q.startsWith('SELECT * FROM SESSIONS')) {
        return { rows: [...mockDb.sessions], rowsAffected: 0 };
      }
      if (q.startsWith('UPDATE SESSIONS SET IS_ACTIVE = 0')) {
        mockDb.sessions.forEach((s) => (s.is_active = 0));
        return { rows: [], rowsAffected: 1 };
      }
      if (q.startsWith('UPDATE SESSIONS SET IS_ACTIVE = 1')) {
        const id = params[0];
        mockDb.sessions.forEach((s) => {
          if (s.id === id) s.is_active = 1;
        });
        return { rows: [], rowsAffected: 1 };
      }

      // PHOTOS
      if (q.startsWith('INSERT INTO PHOTOS')) {
        const [
          id, sessionId, fileName, localPath, thumb, size, mime, isRaw, rawFmt,
          w, h, make, model, lens, fl, ap, ss, iso, capAt, now, gp, gpid
        ] = params;
        mockDb.photos.push({
          id,
          session_id: sessionId,
          file_name: fileName,
          local_path: localPath,
          thumbnail_path: thumb,
          file_size: size,
          mime_type: mime,
          is_raw: isRaw,
          raw_format: rawFmt,
          width: w,
          height: h,
          exif_make: make,
          exif_model: model,
          exif_lens: lens,
          exif_focal_length: fl,
          exif_aperture: ap,
          exif_shutter_speed: ss,
          exif_iso: iso,
          exif_captured_at: capAt,
          created_at: now,
          graded_path: gp,
          graded_preset_id: gpid,
        });
        return { rows: [], rowsAffected: 1 };
      }
      if (q.startsWith('SELECT * FROM PHOTOS WHERE SESSION_ID =')) {
        const sId = params[0];
        return { rows: mockDb.photos.filter((p) => p.session_id === sId), rowsAffected: 0 };
      }
      if (q.startsWith('SELECT * FROM PHOTOS')) {
        return { rows: [...mockDb.photos], rowsAffected: 0 };
      }

      // UPLOAD QUEUE
      if (q.startsWith('INSERT INTO UPLOAD_QUEUE')) {
        const [
          id, photoId, sessionId, fileName, localPath, size, mime, fId, status,
          pBytes, pPct, rCount, mRetries, cAt, uAt, lErr, gId
        ] = params;
        mockDb.upload_queue.push({
          id,
          photo_id: photoId,
          session_id: sessionId,
          file_name: fileName,
          local_path: localPath,
          file_size: size,
          mime_type: mime,
          drive_folder_id: fId,
          status: status || 'PENDING',
          bytes_uploaded: pBytes || 0,
          progress_percentage: pPct || 0,
          attempt_count: rCount || 0,
          retry_count: rCount || 0,
          max_retries: mRetries || 5,
          created_at: cAt,
          updated_at: uAt,
          last_error: lErr,
          drive_file_id: gId,
        });
        return { rows: [], rowsAffected: 1 };
      }
      if (q.startsWith('UPDATE UPLOAD_QUEUE SET PROGRESS_BYTES =') || q.includes('PROGRESS_BYTES = ?') || q.includes('BYTES_UPLOADED = ?')) {
        const [bytes, status, now, id] = params;
        const task = mockDb.upload_queue.find((t) => t.id === id);
        if (task) {
          task.progress_bytes = bytes;
          task.bytes_uploaded = bytes;
          task.progress_percentage = task.file_size > 0 ? Math.round((bytes / task.file_size) * 100) : 0;
          task.status = status;
          task.updated_at = now;
        }
        return { rows: [], rowsAffected: 1 };
      }
      if (q.startsWith('UPDATE UPLOAD_QUEUE SET STATUS =') && q.includes('DRIVE_FILE_ID = ?')) {
        const [status, gId, completedAt, updatedAt, id] = params;
        const task = mockDb.upload_queue.find((t) => t.id === id);
        if (task) {
          task.status = status;
          task.drive_file_id = gId;
          task.updated_at = updatedAt;
        }
        return { rows: [], rowsAffected: 1 };
      }
      if (q.startsWith('SELECT * FROM UPLOAD_QUEUE WHERE ID =')) {
        const id = params[0];
        return { rows: mockDb.upload_queue.filter((t) => t.id === id), rowsAffected: 0 };
      }
      if (q.startsWith('SELECT * FROM UPLOAD_QUEUE WHERE SESSION_ID =')) {
        const sId = params[0];
        return { rows: mockDb.upload_queue.filter((t) => t.session_id === sId), rowsAffected: 0 };
      }
      if (q.startsWith('SELECT * FROM UPLOAD_QUEUE')) {
        return { rows: [...mockDb.upload_queue], rowsAffected: 0 };
      }

      return { rows: [], rowsAffected: 0 };
    }),
  };

  return RN;
});

