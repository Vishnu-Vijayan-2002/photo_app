/**
 * AeroShutter Auto Grade Pipeline
 * Serialized background grading queue that automatically applies default presets on capture.
 */

import { Photo } from '../../types/photo';
import { presetManager } from '../preset/PresetManager';
import { imageExportManager } from './ImageExportManager';
import { photoRepo } from '../../database/photoRepository';

export class AutoGradePipeline {
  private static instance: AutoGradePipeline;
  private queue: Array<{
    photo: Photo;
    resolve: (p: Photo) => void;
    reject: (err: any) => void;
  }> = [];
  private isProcessing = false;

  public static getInstance(): AutoGradePipeline {
    if (!AutoGradePipeline.instance) {
      AutoGradePipeline.instance = new AutoGradePipeline();
    }
    return AutoGradePipeline.instance;
  }

  /**
   * Enqueues incoming photo for auto-grading in a serialized queue
   */
  public async applyAutoPreset(photo: Photo): Promise<Photo> {
    const autoPresetId = presetManager.getAutoApplyPresetId();
    if (!autoPresetId) {
      return photo;
    }

    const preset = presetManager.getPresetById(autoPresetId);
    if (!preset) {
      return photo;
    }

    return new Promise<Photo>((resolve, reject) => {
      this.queue.push({ photo, resolve, reject });
      this.processQueue();
    });
  }

  private async processQueue(): Promise<void> {
    if (this.isProcessing || this.queue.length === 0) {
      return;
    }

    this.isProcessing = true;
    const item = this.queue.shift()!;

    try {
      const autoPresetId = presetManager.getAutoApplyPresetId();
      if (!autoPresetId) {
        item.resolve(item.photo);
        this.isProcessing = false;
        this.processQueue();
        return;
      }

      const preset = presetManager.getPresetById(autoPresetId);
      if (!preset) {
        item.resolve(item.photo);
        this.isProcessing = false;
        this.processQueue();
        return;
      }

      // Render graded JPEG
      const result = await imageExportManager.exportGraded(item.photo, preset);
      const updatedPhoto: Photo = {
        ...item.photo,
        gradedPath: result.gradedPath,
        gradedPresetId: preset.id,
      };

      await photoRepo.updatePhoto(item.photo.id, {
        gradedPath: result.gradedPath,
        gradedPresetId: preset.id,
      });

      item.resolve(updatedPhoto);
    } catch (err) {
      console.error('AutoGradePipeline error processing photo:', err);
      // Fallback: resolve with un-graded photo so upload/gallery workflow continues
      item.resolve(item.photo);
    } finally {
      this.isProcessing = false;
      this.processQueue();
    }
  }
}

export const autoGradePipeline = AutoGradePipeline.getInstance();

