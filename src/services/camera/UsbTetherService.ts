/**
 * AeroShutter USB Tether Service
 * Bridges to native Android USB Host API / PTP subsystem for direct cable tethering.
 */

import { NativeModules, NativeEventEmitter, Platform } from 'react-native';
import { UsbDeviceInfo } from '../../types/camera';
import { errorBus } from '../errors/ErrorBus';

const { UsbTetherModule } = NativeModules;

export interface PtpCameraInfo {
  manufacturer: string;
  model: string;
  vendorExtensionId: number;
  operations: number[];
  events: number[];
  properties: number[];
}

export interface UsbPhotoMetadata {
  fileName: string;
  localPath: string;
  fileSize: number;
  width?: number;
  height?: number;
}

export class UsbTetherService {
  private static instance: UsbTetherService;
  private connectedDevice: UsbDeviceInfo | null = null;
  private cameraInfo: PtpCameraInfo | null = null;
  private eventEmitter?: NativeEventEmitter;
  private onPhotoCallback?: (photoMeta: UsbPhotoMetadata) => void;
  private onDisconnectCallback?: () => void;
  private onErrorCallback?: (error: { code: string; message: string }) => void;

  public static getInstance(): UsbTetherService {
    if (!UsbTetherService.instance) {
      UsbTetherService.instance = new UsbTetherService();
    }
    return UsbTetherService.instance;
  }

  constructor() {
    try {
      if (UsbTetherModule) {
        this.eventEmitter = new NativeEventEmitter(UsbTetherModule);

        this.eventEmitter.addListener('USB_PHOTO_CAPTURED', (event: UsbPhotoMetadata) => {
          if (this.onPhotoCallback) {
            this.onPhotoCallback(event);
          }
        });

        this.eventEmitter.addListener('USB_DEVICE_ATTACHED', (device: UsbDeviceInfo) => {
          this.connectedDevice = device;
        });

        this.eventEmitter.addListener('USB_DEVICE_DETACHED', () => {
          this.connectedDevice = null;
          this.cameraInfo = null;
          if (this.onDisconnectCallback) {
            this.onDisconnectCallback();
          }
        });

        this.eventEmitter.addListener('USB_DISCONNECTED', () => {
          this.connectedDevice = null;
          this.cameraInfo = null;
          errorBus.report('USB_DISCONNECTED', 'USB camera disconnected or cable unplugged', true);
          if (this.onDisconnectCallback) {
            this.onDisconnectCallback();
          }
        });

        this.eventEmitter.addListener('USB_ERROR', (event: { code: string; message: string }) => {
          errorBus.report(event.code || 'USB_ERROR', event.message || 'USB camera communication error', true);
          if (this.onErrorCallback) {
            this.onErrorCallback(event);
          }
        });
      }
    } catch (e: any) {
      errorBus.report('USB_INIT_FAILED', e?.message || 'Could not initialize native USB event emitter');
    }
  }

  public setOnPhotoReceived(cb: (photoMeta: UsbPhotoMetadata) => void): void {
    this.onPhotoCallback = cb;
  }

  public setOnDisconnect(cb: () => void): void {
    this.onDisconnectCallback = cb;
  }

  public setOnError(cb: (error: { code: string; message: string }) => void): void {
    this.onErrorCallback = cb;
  }

  public async scanForCameras(): Promise<UsbDeviceInfo[]> {
    if (Platform.OS === 'android' && UsbTetherModule) {
      try {
        return await UsbTetherModule.getConnectedDevices();
      } catch (err: any) {
        errorBus.report('USB_SCAN_ERROR', err?.message || 'Error querying USB devices');
      }
    }
    return [];
  }

  public async requestUsbPermission(deviceId: number): Promise<boolean> {
    if (Platform.OS === 'android' && UsbTetherModule) {
      try {
        return await UsbTetherModule.requestPermission(deviceId);
      } catch (err: any) {
        errorBus.report('USB_PERMISSION_ERROR', err?.message || 'USB permission request error');
      }
    }
    return false;
  }

  public async startPtpSession(deviceId: number): Promise<PtpCameraInfo | null> {
    if (Platform.OS === 'android' && UsbTetherModule) {
      try {
        const info: PtpCameraInfo = await UsbTetherModule.openSession(deviceId);
        this.cameraInfo = info;
        return info;
      } catch (err: any) {
        errorBus.report(err?.code || 'PTP_SESSION_ERROR', err?.message || 'PTP session open error');
        throw err;
      }
    }
    return null;
  }

  public async getBatteryLevel(): Promise<number | null> {
    if (Platform.OS === 'android' && UsbTetherModule && UsbTetherModule.getBatteryLevel) {
      try {
        return await UsbTetherModule.getBatteryLevel();
      } catch (err: any) {
        errorBus.report('BATTERY_READ_ERROR', err?.message || 'Battery reading error', true);
      }
    }
    return null;
  }

  public async triggerShutter(): Promise<boolean> {
    if (Platform.OS === 'android' && UsbTetherModule) {
      try {
        return await UsbTetherModule.captureShutter();
      } catch (err: any) {
        errorBus.report(err?.code || 'SHUTTER_ERROR', err?.message || 'Remote shutter release error');
        throw err;
      }
    }
    return false;
  }

  public getConnectedDevice(): UsbDeviceInfo | null {
    return this.connectedDevice;
  }

  public getCameraInfo(): PtpCameraInfo | null {
    return this.cameraInfo;
  }

  public async disconnect(): Promise<void> {
    if (Platform.OS === 'android' && UsbTetherModule && UsbTetherModule.closeSession) {
      try {
        await UsbTetherModule.closeSession();
      } catch (err: any) {
        errorBus.report('CLOSE_SESSION_ERROR', err?.message || 'Error closing USB PTP session', true);
      }
    }
    this.connectedDevice = null;
    this.cameraInfo = null;
  }
}

export const usbTetherService = UsbTetherService.getInstance();
