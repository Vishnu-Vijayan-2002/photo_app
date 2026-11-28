/**
 * AeroShutter Preset Manager Service
 * Curated built-in presets, custom user preset persistence in SQLite, and workflow mode state.
 */

import { PhotoPreset, ColorGradingAdjustments, TransferChoice } from '../../types/preset';
import { DEFAULT_ADJUSTMENTS } from '../image/ColorGradingEngine';
import { presetRepo } from '../../database/presetRepository';

export type WorkflowMode = 'MANUAL' | 'DIRECT_TO_CLOUD' | 'EDIT_THEN_UPLOAD';

export const BUILT_IN_PRESETS: PhotoPreset[] = [
  {
    id: 'preset_none',
    name: 'Original (No Grade)',
    category: 'Film',
    description: 'Raw camera output without color grading alterations',
    isBuiltIn: true,
    adjustments: { ...DEFAULT_ADJUSTMENTS },
    previewThumbnailColor: '#606266',
    sortOrder: 0,
    createdAt: 0,
    updatedAt: 0,
  },
  {
    id: 'preset_portra_400',
    name: 'Portra 400 Film',
    category: 'Portrait',
    description: 'Kodak Portra classic: warm flattering skin tones, gentle contrast, soft highlights',
    isBuiltIn: true,
    adjustments: {
      exposure: 5,
      contrast: 8,
      highlights: -15,
      shadows: 18,
      whites: 5,
      blacks: 12,
      temperature: 14,
      tint: -4,
      vibrance: 12,
      saturation: -6,
      clarity: 4,
      vignette: 12,
      fade: 10,
    },
    previewThumbnailColor: '#F56C6C',
    sortOrder: 1,
    createdAt: 0,
    updatedAt: 0,
  },
  {
    id: 'preset_cinematic_teal_orange',
    name: 'Cinematic Warm',
    category: 'Cinematic',
    description: 'Blockbuster movie look with warm golden highlights and cool cyan shadows',
    isBuiltIn: true,
    adjustments: {
      exposure: 0,
      contrast: 22,
      highlights: 12,
      shadows: -14,
      whites: 8,
      blacks: -10,
      temperature: 20,
      tint: 8,
      vibrance: 25,
      saturation: 8,
      clarity: 15,
      vignette: 25,
      fade: 5,
    },
    previewThumbnailColor: '#E6A23C',
    sortOrder: 2,
    createdAt: 0,
    updatedAt: 0,
  },
  {
    id: 'preset_moody_mono',
    name: 'Moody Monochrome',
    category: 'Monochrome',
    description: 'Punchy street photography black & white with rich deep blacks and crisp whites',
    isBuiltIn: true,
    adjustments: {
      exposure: 4,
      contrast: 35,
      highlights: -10,
      shadows: -18,
      whites: 15,
      blacks: -20,
      temperature: 0,
      tint: 0,
      vibrance: -100,
      saturation: -100,
      clarity: 25,
      vignette: 30,
      fade: 8,
    },
    previewThumbnailColor: '#303133',
    sortOrder: 3,
    createdAt: 0,
    updatedAt: 0,
  },
  {
    id: 'preset_nordic_crisp',
    name: 'Nordic Clean',
    category: 'Commercial',
    description: 'Ultra-clean commercial look: pure whites, neutral skin tones, crisp micro-contrast',
    isBuiltIn: true,
    adjustments: {
      exposure: 8,
      contrast: 10,
      highlights: -8,
      shadows: 12,
      whites: 12,
      blacks: -5,
      temperature: -8,
      tint: 2,
      vibrance: 15,
      saturation: -4,
      clarity: 10,
      vignette: 0,
      fade: 0,
    },
    previewThumbnailColor: '#409EFF',
    sortOrder: 4,
    createdAt: 0,
    updatedAt: 0,
  },
  {
    id: 'preset_golden_hour',
    name: 'Golden Hour Glow',
    category: 'Landscape',
    description: 'Sun-drenched golden warmth with boosted dynamic range and luminous highlights',
    isBuiltIn: true,
    adjustments: {
      exposure: 6,
      contrast: 14,
      highlights: -20,
      shadows: 25,
      whites: 10,
      blacks: 5,
      temperature: 32,
      tint: 6,
      vibrance: 22,
      saturation: 8,
      clarity: 8,
      vignette: 18,
      fade: 6,
    },
    previewThumbnailColor: '#FFBA00',
    sortOrder: 5,
    createdAt: 0,
    updatedAt: 0,
  },
  {
    id: 'preset_vintage_70s',
    name: 'Vintage 70s Matte',
    category: 'Film',
    description: 'Retro nostalgic film look with lifted matte blacks and warm amber greens',
    isBuiltIn: true,
    adjustments: {
      exposure: -2,
      contrast: -8,
      highlights: -25,
      shadows: 22,
      whites: -10,
      blacks: 28,
      temperature: 18,
      tint: -10,
      vibrance: -8,
      saturation: -12,
      clarity: -6,
      vignette: 28,
      fade: 32,
    },
    previewThumbnailColor: '#909399',
    sortOrder: 6,
    createdAt: 0,
    updatedAt: 0,
  },
];

export class PresetManager {
  private static instance: PresetManager;
  private allPresets: PhotoPreset[] = [...BUILT_IN_PRESETS];
  private defaultTransferChoice: TransferChoice = 'GRADED_PRESET';
  private autoApplyPresetId: string | null = null;
  private workflowMode: WorkflowMode = 'MANUAL';
  private listeners: Set<() => void> = new Set();
  private initialized = false;

  private constructor() {
    this.init().catch((err) => {
      console.warn('PresetManager init warning:', err);
    });
  }

  public static getInstance(): PresetManager {
    if (!PresetManager.instance) {
      PresetManager.instance = new PresetManager();
    }
    return PresetManager.instance;
  }

  public async init(): Promise<void> {
    if (this.initialized) return;

    try {
      // 1. Seed built-in presets idempotently into SQLite
      for (const p of BUILT_IN_PRESETS) {
        const existing = await presetRepo.getPreset(p.id);
        if (!existing) {
          await presetRepo.createPreset(p);
        }
      }

      // 2. Load all presets from SQLite
      this.allPresets = await presetRepo.listPresets();

      // 3. Load persisted settings
      const savedAutoPreset = await presetRepo.getSetting('auto_apply_preset_id');
      if (savedAutoPreset !== null) {
        this.autoApplyPresetId = savedAutoPreset === '' ? null : savedAutoPreset;
      }

      const savedWorkflow = await presetRepo.getSetting('workflow_mode');
      if (
        savedWorkflow === 'MANUAL' ||
        savedWorkflow === 'DIRECT_TO_CLOUD' ||
        savedWorkflow === 'EDIT_THEN_UPLOAD'
      ) {
        this.workflowMode = savedWorkflow;
      }

      this.initialized = true;
      this.notify();
    } catch (e) {
      console.warn('PresetManager failed to initialize from DB, fallback to built-ins', e);
    }
  }

  public getAllPresets(): PhotoPreset[] {
    return this.allPresets;
  }

  public getPresetById(id: string): PhotoPreset | undefined {
    return this.allPresets.find((p) => p.id === id);
  }

  public async saveCustomPreset(
    name: string,
    adjustments: ColorGradingAdjustments,
    description = '',
    lutPath?: string,
    lutSize?: number
  ): Promise<PhotoPreset> {
    const newPreset: PhotoPreset = {
      id: 'custom_preset_' + Date.now(),
      name,
      category: 'Custom',
      description: description || 'Custom user grade',
      isBuiltIn: false,
      adjustments: { ...adjustments },
      lutPath,
      lutSize,
      previewThumbnailColor: adjustments.temperature > 0 ? '#E6A23C' : '#409EFF',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    await presetRepo.createPreset(newPreset);
    this.allPresets = await presetRepo.listPresets();
    this.notify();
    return newPreset;
  }

  public async updatePreset(
    id: string,
    updates: Partial<Omit<PhotoPreset, 'id' | 'isBuiltIn' | 'createdAt'>>
  ): Promise<boolean> {
    const success = await presetRepo.updatePreset(id, updates);
    if (success) {
      this.allPresets = await presetRepo.listPresets();
      this.notify();
    }
    return success;
  }

  public async addImportedPreset(preset: PhotoPreset): Promise<void> {
    await presetRepo.createPreset(preset);
    this.allPresets = await presetRepo.listPresets();
    this.notify();
  }

  public async deleteCustomPreset(id: string): Promise<boolean> {
    const success = await presetRepo.deletePreset(id);
    if (success) {
      if (this.autoApplyPresetId === id) {
        await this.setAutoApplyPresetId(null);
      }
      this.allPresets = await presetRepo.listPresets();
      this.notify();
    }
    return success;
  }

  public setDefaultTransferChoice(choice: TransferChoice): void {
    this.defaultTransferChoice = choice;
  }

  public getDefaultTransferChoice(): TransferChoice {
    return this.defaultTransferChoice;
  }

  public async setAutoApplyPresetId(presetId: string | null): Promise<void> {
    this.autoApplyPresetId = presetId;
    await presetRepo.setSetting('auto_apply_preset_id', presetId || '');
    this.notify();
  }

  public getAutoApplyPresetId(): string | null {
    return this.autoApplyPresetId;
  }

  public async setWorkflowMode(mode: WorkflowMode): Promise<void> {
    this.workflowMode = mode;
    await presetRepo.setSetting('workflow_mode', mode);
    this.notify();
  }

  public getWorkflowMode(): WorkflowMode {
    return this.workflowMode;
  }

  public async applyAutoPreset(photo: any): Promise<any> {
    const { autoGradePipeline } = require('../image/AutoGradePipeline');
    return autoGradePipeline.applyAutoPreset(photo);
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    this.listeners.forEach((l) => {
      try {
        l();
      } catch (err) {
        console.error('Error notifying preset listener', err);
      }
    });
  }
}

export const presetManager = PresetManager.getInstance();
