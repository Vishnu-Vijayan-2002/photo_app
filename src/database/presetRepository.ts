/**
 * AeroShutter Preset Repository
 * CRUD operations for custom and built-in photo presets backed by SQLite.
 */

import { dbManager } from './database';
import { PhotoPreset, ColorGradingAdjustments, PresetCategory } from '../types/preset';
import { DEFAULT_ADJUSTMENTS } from '../services/image/ColorGradingEngine';

export interface PresetRow {
  id: string;
  name: string;
  category: string;
  description: string;
  adjustments_json: string;
  lut_path: string | null;
  lut_size: number | null;
  is_builtin: number;
  sort_order: number;
  created_at: number;
  updated_at: number;
}

export class PresetRepository {
  private static instance: PresetRepository;

  public static getInstance(): PresetRepository {
    if (!PresetRepository.instance) {
      PresetRepository.instance = new PresetRepository();
    }
    return PresetRepository.instance;
  }

  private mapRowToPreset(row: PresetRow): PhotoPreset {
    let adj: ColorGradingAdjustments = { ...DEFAULT_ADJUSTMENTS };
    try {
      if (row.adjustments_json) {
        adj = { ...DEFAULT_ADJUSTMENTS, ...JSON.parse(row.adjustments_json) };
      }
    } catch (e) {
      console.warn('Failed to parse adjustments_json for preset ' + row.id, e);
    }

    return {
      id: row.id,
      name: row.name,
      category: (row.category as PresetCategory) || 'Custom',
      description: row.description || '',
      isBuiltIn: row.is_builtin === 1,
      adjustments: adj,
      lutPath: row.lut_path || undefined,
      lutSize: row.lut_size || undefined,
      sortOrder: row.sort_order,
      previewThumbnailColor: adj.temperature > 0 ? '#E6A23C' : '#409EFF',
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  public async listPresets(): Promise<PhotoPreset[]> {
    await dbManager.initialize();
    const driver = dbManager.getDriver();
    const query = `
      SELECT id, name, category, description, adjustments_json, lut_path, lut_size, is_builtin, sort_order, created_at, updated_at
      FROM presets
      ORDER BY is_builtin DESC, sort_order ASC, created_at ASC;
    `;
    const res = await driver.executeSql(query);
    return (res.rows as PresetRow[]).map((r) => this.mapRowToPreset(r));
  }

  public async getPreset(id: string): Promise<PhotoPreset | null> {
    await dbManager.initialize();
    const driver = dbManager.getDriver();
    const query = `
      SELECT id, name, category, description, adjustments_json, lut_path, lut_size, is_builtin, sort_order, created_at, updated_at
      FROM presets
      WHERE id = ? LIMIT 1;
    `;
    const res = await driver.executeSql(query, [id]);
    if (res.rows.length === 0) return null;
    return this.mapRowToPreset(res.rows[0] as PresetRow);
  }

  public async createPreset(preset: PhotoPreset): Promise<PhotoPreset> {
    await dbManager.initialize();
    const driver = dbManager.getDriver();
    const now = Date.now();
    const query = `
      INSERT OR REPLACE INTO presets (
        id, name, category, description, adjustments_json, lut_path, lut_size, is_builtin, sort_order, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
    `;
    const params = [
      preset.id,
      preset.name,
      preset.category,
      preset.description || '',
      JSON.stringify(preset.adjustments || DEFAULT_ADJUSTMENTS),
      preset.lutPath || null,
      preset.lutSize || null,
      preset.isBuiltIn ? 1 : 0,
      preset.sortOrder ?? 0,
      preset.createdAt || now,
      preset.updatedAt || now,
    ];
    await driver.executeSql(query, params);
    return preset;
  }

  public async updatePreset(
    id: string,
    updates: Partial<Omit<PhotoPreset, 'id' | 'isBuiltIn' | 'createdAt'>>
  ): Promise<boolean> {
    await dbManager.initialize();
    const driver = dbManager.getDriver();
    const existing = await this.getPreset(id);
    if (!existing) return false;

    const name = updates.name !== undefined ? updates.name : existing.name;
    const category = updates.category !== undefined ? updates.category : existing.category;
    const description = updates.description !== undefined ? updates.description : existing.description;
    const adjustments = updates.adjustments !== undefined ? updates.adjustments : existing.adjustments;
    const lutPath = updates.lutPath !== undefined ? updates.lutPath : existing.lutPath;
    const lutSize = updates.lutSize !== undefined ? updates.lutSize : existing.lutSize;
    const sortOrder = updates.sortOrder !== undefined ? updates.sortOrder : existing.sortOrder;
    const now = Date.now();

    const query = `
      UPDATE presets SET
        name = ?,
        category = ?,
        description = ?,
        adjustments_json = ?,
        lut_path = ?,
        lut_size = ?,
        sort_order = ?,
        updated_at = ?
      WHERE id = ?;
    `;
    const params = [
      name,
      category,
      description,
      JSON.stringify(adjustments),
      lutPath || null,
      lutSize || null,
      sortOrder ?? 0,
      now,
      id,
    ];
    const res = await driver.executeSql(query, params);
    return res.rowsAffected > 0;
  }

  public async deletePreset(id: string): Promise<boolean> {
    await dbManager.initialize();
    const driver = dbManager.getDriver();
    const existing = await this.getPreset(id);
    if (!existing) return false;
    if (existing.isBuiltIn) {
      throw new Error('Built-in presets cannot be deleted.');
    }
    const query = `DELETE FROM presets WHERE id = ? AND is_builtin = 0;`;
    const res = await driver.executeSql(query, [id]);
    return res.rowsAffected > 0;
  }

  public async duplicatePreset(id: string, newName?: string): Promise<PhotoPreset | null> {
    const existing = await this.getPreset(id);
    if (!existing) return null;

    const duplicated: PhotoPreset = {
      ...existing,
      id: 'custom_preset_' + Date.now(),
      name: newName || `${existing.name} (Copy)`,
      category: 'Custom',
      isBuiltIn: false,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    return await this.createPreset(duplicated);
  }

  // App Settings persistence
  public async getSetting(key: string): Promise<string | null> {
    await dbManager.initialize();
    const driver = dbManager.getDriver();
    const res = await driver.executeSql('SELECT value FROM app_settings WHERE key = ? LIMIT 1;', [key]);
    if (res.rows.length === 0) return null;
    return res.rows[0].value;
  }

  public async setSetting(key: string, value: string): Promise<void> {
    await dbManager.initialize();
    const driver = dbManager.getDriver();
    await driver.executeSql('INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?);', [key, value]);
  }
}

export const presetRepo = PresetRepository.getInstance();

