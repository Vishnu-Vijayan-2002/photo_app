/**
 * AeroShutter Camera Manager
 * Master orchestration service for camera connectivity and incoming photo ingestion.
 */

import { CameraInfo, ConnectionMode, ConnectionStatus, ExifData } from '../../types/camera';
import { Photo } from '../../types/photo';
import { NativeModules } from 'react-native';
import { mockCameraService } from './MockCameraService';
import { ftpServerService } from './FtpServerService';
import { usbTetherService } from './UsbTetherService';
import { localWatcherService } from './LocalWatcherService';
import { photoRepo } from '../../database/photoRepository';
import { sessionRepo } from '../../database/sessionRepository';
import { photoStorageManager } from '../storage/PhotoStorageManager';
import { autoGradePipeline } from '../image/AutoGradePipeline';
import { presetManager } from '../preset/PresetManager';
import { uploadQueueManager } from '../queue/UploadQueueManager';
import { errorBus } from '../errors/ErrorBus';
import { readImageInfo } from '../image/ImageInfo';

export type PhotoIngestedListener = (photo: Photo) => void;
export type CameraStatusListener = (info: CameraInfo) => void;

export class CameraManager {
  private static instance: CameraManager;
  private currentMode: ConnectionMode = 'USB_OTG';
  private cameraInfo: CameraInfo;
  private photoListeners: Set<PhotoIngestedListener> = new Set();
  private statusListeners: Set<CameraStatusListener> = new Set();

  public static getInstance(): CameraManager {
    if (!CameraManager.instance) {
      CameraManager.instance = new CameraManager();
    }
    return CameraManager.instance;
  }

  constructor() {
    this.cameraInfo = {
      id: 'cam_usb',
      name: 'No Camera Connected',
      brand: 'Generic',
      model: 'Connect camera via USB-C OTG cable or Wi-Fi',
      mode: 'USB_OTG',
      status: 'DISCONNECTED',
      firmwareVersion: 'Direct Tether',
    };
    this.setupListeners();
    // Check if a real camera is already connected via USB
    this.scanAndConnectUsb().catch(() => {});
  }

  private setupListeners() {
    if (__DEV__) {
      // Mock Camera Ingestion (dev only)
      mockCameraService.setPhotoCallback(async (shot) => {
        await this.handleIncomingPhoto({
          fileName: shot.fileName,
          localPath: shot.localPath,
          thumbnailPath: shot.thumbnailPath,
          fileSize: shot.fileSize,
          mimeType: shot.mimeType,
          isRaw: shot.isRaw,
          rawFormat: shot.rawFormat,
          exif: shot.exif,
          width: shot.width,
          height: shot.height,
        });
      });
    }

    // FTP Server Ingestion
    ftpServerService.setOnPhotoReceived(async (meta) => {
      const { isRaw, format } = photoStorageManager.getRawFormat(meta.fileName);
      let thumbnail = '';
      try {
        if (NativeModules.NativeStorageModule?.extractRawThumbnail && meta.localPath) {
          thumbnail = await NativeModules.NativeStorageModule.extractRawThumbnail(meta.localPath);
        }
      } catch {}
      if (!thumbnail) {
        thumbnail = photoStorageManager.generatePlaceholderThumbnail(meta.fileName, isRaw, format);
      }

      let width = 0;
      let height = 0;
      let exif: ExifData | undefined = undefined;
      try {
        const info = await readImageInfo(meta.localPath);
        width = info.width;
        height = info.height;
        exif = info.exif;
      } catch (err: any) {
        errorBus.report('EXIF_READ_FAILED', err?.message || 'Failed to read image info and EXIF');
      }

      await this.handleIncomingPhoto({
        fileName: meta.fileName,
        localPath: meta.localPath,
        thumbnailPath: thumbnail,
        fileSize: meta.fileSize,
        mimeType: photoStorageManager.getMimeType(meta.fileName),
        isRaw,
        rawFormat: format,
        exif,
        width,
        height,
      });
    });

    // USB Tether Ingestion
    usbTetherService.setOnPhotoReceived(async (meta) => {
      const { isRaw, format } = photoStorageManager.getRawFormat(meta.fileName);
      let thumbnail = '';
      try {
        if (NativeModules.NativeStorageModule?.extractRawThumbnail && meta.localPath) {
          thumbnail = await NativeModules.NativeStorageModule.extractRawThumbnail(meta.localPath);
        }
      } catch {}
      if (!thumbnail) {
        thumbnail = photoStorageManager.generatePlaceholderThumbnail(meta.fileName, isRaw, format);
      }

      let width = meta.width || 0;
      let height = meta.height || 0;
      let exif: ExifData | undefined = undefined;

      if (!width || !height) {
        try {
          const info = await readImageInfo(meta.localPath);
          width = info.width;
          height = info.height;
          exif = info.exif;
        } catch (err: any) {
          errorBus.report('EXIF_READ_FAILED', err?.message || 'Failed to read image info and EXIF metadata');
          width = 0;
          height = 0;
        }
      }

      await this.handleIncomingPhoto({
        fileName: meta.fileName,
        localPath: meta.localPath,
        thumbnailPath: thumbnail,
        fileSize: meta.fileSize,
        mimeType: photoStorageManager.getMimeType(meta.fileName),
        isRaw,
        rawFormat: format,
        exif,
        width,
        height,
      });
    });

    usbTetherService.setOnDisconnect(() => {
      if (this.currentMode === 'USB_OTG') {
        this.updateStatus('DISCONNECTED');
      }
    });

    // Local Watcher Ingestion
    localWatcherService.setOnPhotoReceived(async (meta) => {
      const { isRaw, format } = photoStorageManager.getRawFormat(meta.fileName);
      const thumbnail = photoStorageManager.generatePlaceholderThumbnail(meta.fileName, isRaw, format);
      let width = 0;
      let height = 0;
      let exif: ExifData | undefined = undefined;
      try {
        const info = await readImageInfo(meta.localPath);
        width = info.width;
        height = info.height;
        exif = info.exif;
      } catch (err: any) {
        errorBus.report('EXIF_READ_FAILED', err?.message || 'Failed to read image info and EXIF');
      }

      await this.handleIncomingPhoto({
        fileName: meta.fileName,
        localPath: meta.localPath,
        thumbnailPath: thumbnail,
        fileSize: meta.fileSize,
        mimeType: photoStorageManager.getMimeType(meta.fileName),
        isRaw,
        rawFormat: format,
        exif,
        width,
        height,
      });
    });
  }

  public async setConnectionMode(mode: ConnectionMode): Promise<void> {
    if (!__DEV__ && mode === 'MOCK_SIMULATOR') {
      mode = 'USB_OTG';
    }
    // Disconnect current mode
    await this.disconnect();
    this.currentMode = mode;

    switch (mode) {
      case 'MOCK_SIMULATOR':
        if (__DEV__) {
          this.cameraInfo = mockCameraService.getCameraInfo();
        } else {
          return this.setConnectionMode('USB_OTG');
        }
        break;
      case 'FTP_WIFI':
        const ftpConfig = ftpServerService.getConfig();
        this.cameraInfo = {
          id: 'cam_ftp_001',
          name: 'Wi-Fi Camera (FTP Client)',
          brand: 'Generic',
          model: 'FTP Remote Client',
          mode: 'FTP_WIFI',
          status: ftpConfig.isRunning ? 'LISTENING' : 'DISCONNECTED',
          ipAddress: ftpConfig.activeIp,
          port: ftpConfig.port,
        };
        break;
      case 'USB_OTG':
        this.cameraInfo = {
          id: 'cam_usb',
          name: 'No Camera Connected',
          brand: 'Generic',
          model: 'Connect camera via USB-C OTG cable or Wi-Fi',
          mode: 'USB_OTG',
          status: 'DISCONNECTED',
          batteryLevel: undefined,
          firmwareVersion: 'Direct Tether',
        };
        this.scanAndConnectUsb().catch(() => {});
        break;
      case 'HOT_FOLDER':
        this.cameraInfo = {
          id: 'cam_folder_001',
          name: 'Storage Hot-Folder',
          brand: 'Generic',
          model: 'Directory Watcher',
          mode: 'HOT_FOLDER',
          status: localWatcherService.isActive() ? 'LISTENING' : 'DISCONNECTED',
        };
        break;
    }

    this.notifyStatusListeners();
  }

  public async scanAndConnectUsb(): Promise<boolean> {
    const devices = await usbTetherService.scanForCameras();
    if (devices.length > 0) {
      const dev = devices[0];
      const granted = await usbTetherService.requestUsbPermission(dev.deviceId);
      if (granted) {
        try {
          const ptpInfo = await usbTetherService.startPtpSession(dev.deviceId);
          const battery = await usbTetherService.getBatteryLevel();
          const brand = (ptpInfo?.manufacturer as any) || (dev.brand as any) || 'Generic';
          const model = ptpInfo?.model || dev.productName || `${brand} Camera`;
          this.cameraInfo = {
            id: `cam_usb_${dev.deviceId}`,
            name: model,
            brand,
            model,
            mode: 'USB_OTG',
            status: 'CONNECTED',
            batteryLevel: battery !== null ? battery : undefined,
            firmwareVersion: 'PTP USB Host',
          };
          this.notifyStatusListeners();
          return true;
        } catch (sessionErr: any) {
          errorBus.report('PTP_OPEN_FAILED', sessionErr?.message || 'Failed opening PTP session');
          this.cameraInfo = {
            id: `cam_usb_${dev.deviceId}`,
            name: dev.productName || 'USB Camera',
            brand: (dev.brand as any) || 'Generic',
            model: 'Session Failed',
            mode: 'USB_OTG',
            status: 'ERROR',
            batteryLevel: undefined,
            firmwareVersion: 'Direct USB',
          };
          this.notifyStatusListeners();
          return false;
        }
      } else {
        this.cameraInfo = {
          id: `cam_usb_${dev.deviceId}`,
          name: dev.productName || 'USB Camera',
          brand: (dev.brand as any) || 'Generic',
          model: 'Permission Required',
          mode: 'USB_OTG',
          status: 'DISCONNECTED',
          batteryLevel: undefined,
          firmwareVersion: 'Direct USB',
        };
        this.notifyStatusListeners();
        return false;
      }
    } else {
      this.cameraInfo = {
        id: 'cam_usb',
        name: 'No Camera Connected',
        brand: 'Generic',
        model: 'Connect camera via USB-C OTG cable or Wi-Fi',
        mode: 'USB_OTG',
        status: 'DISCONNECTED',
        batteryLevel: undefined,
        firmwareVersion: 'Direct Tether',
      };
      this.notifyStatusListeners();
      return false;
    }
  }

  public async connect(): Promise<boolean> {
    this.updateStatus('CONNECTING');

    switch (this.currentMode) {
      case 'MOCK_SIMULATOR':
        if (__DEV__) {
          await mockCameraService.connect();
          this.cameraInfo = mockCameraService.getCameraInfo();
          this.notifyStatusListeners();
          return true;
        } else {
          return false;
        }
      case 'FTP_WIFI':
        await ftpServerService.startServer();
        this.cameraInfo.status = 'LISTENING';
        this.cameraInfo.ipAddress = ftpServerService.getConfig().activeIp;
        this.cameraInfo.port = ftpServerService.getConfig().port;
        this.notifyStatusListeners();
        return true;
      case 'USB_OTG':
        return await this.scanAndConnectUsb();
      case 'HOT_FOLDER':
        await localWatcherService.startWatching();
        this.cameraInfo.status = 'LISTENING';
        this.notifyStatusListeners();
        return true;
    }
  }

  public async disconnect(): Promise<void> {
    switch (this.currentMode) {
      case 'USB_OTG':
        await usbTetherService.disconnect();
        break;
      case 'FTP_WIFI':
        await ftpServerService.stopServer();
        break;
      case 'HOT_FOLDER':
        await localWatcherService.stopWatching();
        break;
    }

    this.updateStatus('DISCONNECTED');
  }

  public async triggerRemoteShutter(): Promise<void> {
    if (__DEV__ && this.currentMode === 'MOCK_SIMULATOR') {
      mockCameraService.captureShot();
    } else if (this.currentMode === 'USB_OTG') {
      await usbTetherService.triggerShutter();
    }
  }

  public async handleIncomingPhoto(photoData: Omit<Photo, 'id' | 'sessionId' | 'createdAt'>): Promise<Photo> {
    let activeSession = await sessionRepo.getActiveSession();
    if (!activeSession) {
      activeSession = await sessionRepo.createSession({
        name: 'Default Session ' + new Date().toLocaleDateString(),
        description: 'Auto-created session',
      });
    }

    const savedPhoto = await photoRepo.insertPhoto({
      ...photoData,
      sessionId: activeSession.id,
    });

    // Step 6: Serialized auto-apply default preset pipeline
    let finalPhoto = savedPhoto;
    try {
      finalPhoto = await autoGradePipeline.applyAutoPreset(savedPhoto);
    } catch (autoErr) {
      console.warn('AutoGradePipeline warning:', autoErr);
    }

    // Step 7: Real workflow mode policy execution
    const workflow = presetManager.getWorkflowMode();
    if (workflow === 'DIRECT_TO_CLOUD') {
      uploadQueueManager.enqueuePhoto(finalPhoto).catch((e) => console.warn('Direct upload enqueue error:', e));
    } else if (workflow === 'EDIT_THEN_UPLOAD') {
      if (finalPhoto.gradedPath) {
        uploadQueueManager.enqueuePresetPhoto(finalPhoto).catch((e) => console.warn('Graded upload enqueue error:', e));
      }
    }
    // MANUAL mode: enqueues nothing automatically (user manual upload or editor confirmation)

    // Notify listeners
    this.photoListeners.forEach((listener) => {
      try {
        listener(finalPhoto);
      } catch (e) {
        console.error('Error notifying photo listener', e);
      }
    });

    return finalPhoto;
  }

  public getCameraInfo(): CameraInfo {
    return { ...this.cameraInfo };
  }

  public getConnectionMode(): ConnectionMode {
    return this.currentMode;
  }

  public subscribeToPhotos(listener: PhotoIngestedListener): () => void {
    this.photoListeners.add(listener);
    return () => this.photoListeners.delete(listener);
  }

  public subscribeToStatus(listener: CameraStatusListener): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  private updateStatus(status: ConnectionStatus) {
    this.cameraInfo.status = status;
    this.notifyStatusListeners();
  }

  private notifyStatusListeners() {
    this.statusListeners.forEach((listener) => {
      try {
        listener(this.getCameraInfo());
      } catch (e) {
        console.error('Error notifying status listener', e);
      }
    });
  }
}

export const cameraManager = CameraManager.getInstance();

