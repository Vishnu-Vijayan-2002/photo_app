/**
 * AeroShutter Real Image Information & EXIF Extractor
 * Reads real image dimensions and EXIF metadata from disk via NativeStorageModule.
 */

import { NativeModules } from 'react-native';
import { ExifData } from '../../types/camera';

const { NativeStorageModule } = NativeModules;

export interface ImageInfoResult {
  width: number;
  height: number;
  exif?: ExifData;
}

export async function readImageInfo(filePath: string): Promise<ImageInfoResult> {
  if (!NativeStorageModule || typeof NativeStorageModule.getImageInfo !== 'function') {
    throw new Error('NativeStorageModule.getImageInfo is unavailable');
  }

  const cleanPath = filePath.replace('file://', '');
  const result = await NativeStorageModule.getImageInfo(cleanPath);
  return {
    width: result?.width || 0,
    height: result?.height || 0,
    exif: result?.exif || undefined,
  };
}
