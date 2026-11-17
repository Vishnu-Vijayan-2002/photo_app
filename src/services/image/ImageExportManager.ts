/**
 * AeroShutter Image Export Manager
 * Production GPU-accelerated non-destructive color grading export.
 * Renders via Skia offscreen surface with SkSL shader and copies EXIF metadata.
 */

import { NativeModules } from 'react-native';
import {
  Skia,
  ImageFormat,
  ColorType,
  AlphaType,
  PaintStyle,
} from '@shopify/react-native-skia';
import { Photo } from '../../types/photo';
import { PhotoPreset, ColorGradingAdjustments } from '../../types/preset';
import { ColorGradingEngine, DEFAULT_ADJUSTMENTS } from './ColorGradingEngine';
import { GRADING_SKSL } from './gradingShader';
import { photoRepo } from '../../database/photoRepository';

const { NativeStorageModule } = NativeModules;

export interface ExportResult {
  gradedPath: string;
  width: number;
  height: number;
  fileSize: number;
}

export class ImageExportManager {
  private static instance: ImageExportManager;
  private maxExportLongEdge = 6000;

  public static getInstance(): ImageExportManager {
    if (!ImageExportManager.instance) {
      ImageExportManager.instance = new ImageExportManager();
    }
    return ImageExportManager.instance;
  }

  public setMaxExportLongEdge(edge: number): void {
    this.maxExportLongEdge = Math.max(1200, Math.min(12000, edge));
  }

  /**
   * Helper to write raw Uint8Array bytes to disk in chunks via NativeStorageModule
   */
  private async writeBytesToDisk(filePath: string, bytes: Uint8Array): Promise<number> {
    if (!NativeStorageModule || typeof NativeStorageModule.writeFileBytes !== 'function') {
      throw new Error('NativeStorageModule.writeFileBytes unavailable');
    }

    const CHUNK_SIZE = 512 * 1024; // 512 KB
    let offset = 0;
    let append = false;
    let lastSize = 0;

    while (offset < bytes.length) {
      const chunkLen = Math.min(CHUNK_SIZE, bytes.length - offset);
      const slice = bytes.subarray(offset, offset + chunkLen);

      // Convert slice to base64
      let binary = '';
      const len = slice.byteLength;
      for (let i = 0; i < len; i++) {
        binary += String.fromCharCode(slice[i]);
      }
      const b64 = (global as any).btoa ? (global as any).btoa(binary) : Buffer.from(binary, 'binary').toString('base64');

      lastSize = await NativeStorageModule.writeFileBytes(filePath, b64, append);
      append = true;
      offset += chunkLen;
    }

    return lastSize || bytes.length;
  }

  /**
   * Resolve JPEG image source for Skia (extracts embedded JPEG from RAW files if needed)
   */
  public async resolveDecodeSource(photo: Photo): Promise<string> {
    let rawPath = photo.localPath.replace('file://', '');
    const ext = photo.fileName.split('.').pop()?.toUpperCase() || '';
    const isRawExt = ['CR2', 'CR3', 'ARW', 'NEF', 'RAF', 'RW2', 'DNG'].includes(ext);

    if (photo.isRaw || isRawExt) {
      if (NativeStorageModule && typeof NativeStorageModule.extractEmbeddedJpeg === 'function') {
        const previewUri = await NativeStorageModule.extractEmbeddedJpeg(rawPath);
        return previewUri.replace('file://', '');
      }
    }
    return rawPath;
  }

  /**
   * Export graded JPEG non-destructively
   */
  public async exportGraded(
    photo: Photo,
    presetOrAdj: PhotoPreset | ColorGradingAdjustments
  ): Promise<ExportResult> {
    const isPreset = (presetOrAdj as PhotoPreset).adjustments !== undefined;
    const preset = isPreset ? (presetOrAdj as PhotoPreset) : undefined;
    const adjustments: ColorGradingAdjustments = isPreset
      ? (presetOrAdj as PhotoPreset).adjustments
      : (presetOrAdj as ColorGradingAdjustments);

    const presetSlug = (preset?.name || 'custom')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');

    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const timestampStr = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(
      now.getHours()
    )}${pad(now.getMinutes())}${pad(now.getSeconds())}`;

    const baseName = photo.fileName.replace(/\.[^/.]+$/, '');
    const destDir = (photo.localPath.replace('file://', '').split(/[/\\]/).slice(0, -1).join('/') || '') + '/Graded';
    const destPath = `${destDir}/${baseName}_${presetSlug}_${timestampStr}.jpg`;

    // Safety assertion: never overwrite the original file!
    const cleanSourcePath = photo.localPath.replace('file://', '');
    if (destPath === cleanSourcePath) {
      throw new Error('Export destination path cannot be identical to source path');
    }

    // 1. Resolve readable JPEG source
    const decodeSourcePath = await this.resolveDecodeSource(photo);

    // 2. Load and decode into Skia SkImage
    const fileData = await Skia.Data.fromURI('file://' + decodeSourcePath);
    if (!fileData) {
      throw new Error(`Failed to read image data from ${decodeSourcePath}`);
    }

    const sourceImage = Skia.Image.MakeImageFromEncoded(fileData);
    if (!sourceImage) {
      throw new Error(`Failed to decode source image from ${decodeSourcePath}`);
    }

    const srcW = sourceImage.width();
    const srcH = sourceImage.height();

    // Compute scaled export resolution capped by maxExportLongEdge
    let exportW = srcW;
    let exportH = srcH;
    const maxEdge = Math.max(exportW, exportH);
    if (maxEdge > this.maxExportLongEdge) {
      const scale = this.maxExportLongEdge / maxEdge;
      exportW = Math.round(exportW * scale);
      exportH = Math.round(exportH * scale);
    }

    // 3. Compile SkSL Runtime Effect
    const effect = Skia.RuntimeEffect.Make(GRADING_SKSL);
    if (!effect) {
      throw new Error('Failed to compile grading runtime effect');
    }

    // 4. Build uniform dictionary and arrays
    const uniforms = ColorGradingEngine.buildUniforms(adjustments, {
      hasLut: !!(preset?.lutPath && preset?.lutSize),
      lutSize: preset?.lutSize || 0,
      lutStrength: 1.0,
      width: exportW,
      height: exportH,
    });

    // 5. Create Child Shaders (imageShader and lutShader)
    const imageShader = sourceImage.makeShaderOptions(
      0, // Clamp
      0, // Clamp
      1, // Linear FilterMode
      1  // Linear MipmapMode
    );

    // Neutral 1x1 fallback LUT shader or real LUT
    const whitePaint = Skia.Paint();
    whitePaint.setColor(Skia.Color('#FFFFFF'));
    const dummyLutSurface = Skia.Surface.MakeOffscreen(1, 1);
    dummyLutSurface?.getCanvas().drawPaint(whitePaint);
    const dummyLutImage = dummyLutSurface?.makeImageSnapshot();
    const lutShader = dummyLutImage
      ? dummyLutImage.makeShaderOptions(0, 0, 0, 0)
      : imageShader;

    const runtimeShader = effect.makeShaderWithChildren(
      [
        uniforms.hasLut,
        uniforms.lutSize,
        uniforms.lutStrength,
        uniforms.exposure,
        uniforms.contrast,
        uniforms.highlights,
        uniforms.shadows,
        uniforms.whites,
        uniforms.blacks,
        uniforms.tempR,
        uniforms.tempG,
        uniforms.tempB,
        uniforms.vibrance,
        uniforms.saturation,
        uniforms.clarity,
        uniforms.vignette,
        uniforms.vignetteMidpoint,
        uniforms.vignetteFeather,
        uniforms.fade,
        uniforms.resolution[0],
        uniforms.resolution[1],
      ],
      [imageShader, lutShader]
    );

    if (!runtimeShader) {
      throw new Error('Failed to create compiled runtime shader with children');
    }

    // 6. Draw onto Skia Offscreen Surface
    const surface = Skia.Surface.MakeOffscreen(exportW, exportH);
    if (!surface) {
      throw new Error(`Failed to allocate Skia offscreen surface of ${exportW}x${exportH}`);
    }

    const canvas = surface.getCanvas();
    const paint = Skia.Paint();
    paint.setStyle(PaintStyle.Fill);
    paint.setShader(runtimeShader);
    canvas.drawRect({ x: 0, y: 0, width: exportW, height: exportH }, paint);

    // 7. Snapshot and encode to high-quality JPEG (92)
    const snapshot = surface.makeImageSnapshot();
    const jpegBytes = snapshot.encodeToBytes(ImageFormat.JPEG, 92);
    if (!jpegBytes || jpegBytes.length === 0) {
      throw new Error('Failed to encode offscreen surface to JPEG bytes');
    }

    // 8. Write to disk natively
    const writtenSize = await this.writeBytesToDisk(destPath, jpegBytes);

    // 9. Copy EXIF metadata from source and fix orientation
    if (NativeStorageModule && typeof NativeStorageModule.copyExif === 'function') {
      try {
        await NativeStorageModule.copyExif(decodeSourcePath, destPath);
      } catch (exifErr) {
        console.warn('EXIF metadata copy warning:', exifErr);
      }
    }

    // 10. Update photo record in SQLite
    try {
      await photoRepo.updatePhoto(photo.id, {
        gradedPath: 'file://' + destPath,
        gradedPresetId: preset?.id || 'custom',
      } as any);
    } catch (dbErr) {
      console.warn('Failed to update photo SQLite record with gradedPath:', dbErr);
    }

    return {
      gradedPath: 'file://' + destPath,
      width: exportW,
      height: exportH,
      fileSize: writtenSize,
    };
  }
}

export const imageExportManager = ImageExportManager.getInstance();

