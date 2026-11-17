/**
 * AeroShutter Color Grading Engine
 * Real-time GPU uniforms building, .CUBE 3D LUT parser, safe XMP parser, and preset validation.
 */

import { ColorGradingAdjustments, PhotoPreset } from '../../types/preset';

export const DEFAULT_ADJUSTMENTS: ColorGradingAdjustments = {
  exposure: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  whites: 0,
  blacks: 0,
  temperature: 0,
  tint: 0,
  vibrance: 0,
  saturation: 0,
  clarity: 0,
  vignette: 0,
  fade: 0,
};

export class LutParseError extends Error {
  constructor(
    message: string,
    public readonly code:
      | 'SIZE_EXCEEDED'
      | 'INVALID_DIMENSION'
      | 'INVALID_ROW_COUNT'
      | 'NAN_VALUE'
      | 'OUT_OF_DOMAIN'
      | 'UNSUPPORTED_FORMAT'
  ) {
    super(message);
    this.name = 'LutParseError';
  }
}

export interface UniformBuildOptions {
  hasLut?: boolean;
  lutSize?: number;
  lutStrength?: number;
  width?: number;
  height?: number;
}

export class ColorGradingEngine {
  /**
   * Clamp helper for adjustments
   */
  public static clamp(val: number, min: number, max: number): number {
    return Math.max(min, Math.min(max, val));
  }

  /**
   * Builds uniform object for Skia <Shader uniforms={...} />
   */
  public static buildUniforms(
    adj: ColorGradingAdjustments,
    options?: UniformBuildOptions
  ): Record<string, any> {
    const exp = this.clamp(adj.exposure, -100, 100);
    const con = this.clamp(adj.contrast, -100, 100);
    const hl = this.clamp(adj.highlights, -100, 100);
    const sh = this.clamp(adj.shadows, -100, 100);
    const wh = this.clamp(adj.whites, -100, 100);
    const bl = this.clamp(adj.blacks, -100, 100);
    const temp = this.clamp(adj.temperature, -100, 100);
    const tint = this.clamp(adj.tint, -100, 100);
    const vib = this.clamp(adj.vibrance, -100, 100);
    const sat = this.clamp(adj.saturation, -100, 100);
    const clar = this.clamp(adj.clarity, -100, 100);
    const vig = this.clamp(adj.vignette, 0, 100);
    const fd = this.clamp(adj.fade, 0, 100);

    // Kelvin Temperature & Tint RGB multipliers
    const tempShiftR = (temp / 100.0) * 0.2;
    const tempShiftG = (temp / 100.0) * 0.05;
    const tempShiftB = -(temp / 100.0) * 0.2;

    const tintShiftR = (tint / 100.0) * 0.08;
    const tintShiftG = -(tint / 100.0) * 0.15;
    const tintShiftB = (tint / 100.0) * 0.08;

    const tempR = Math.max(0.1, 1.0 + tempShiftR + tintShiftR);
    const tempG = Math.max(0.1, 1.0 + tempShiftG + tintShiftG);
    const tempB = Math.max(0.1, 1.0 + tempShiftB + tintShiftB);

    const w = options?.width || 1600;
    const h = options?.height || 1066;

    return {
      hasLut: options?.hasLut ? 1.0 : 0.0,
      lutSize: options?.lutSize || 0.0,
      lutStrength: options?.lutStrength !== undefined ? options.lutStrength : 1.0,
      exposure: (exp / 100.0) * 2.0, // EV: -2.0 to +2.0
      contrast: con / 100.0,
      highlights: hl / 100.0,
      shadows: sh / 100.0,
      whites: wh / 100.0,
      blacks: bl / 100.0,
      tempR,
      tempG,
      tempB,
      vibrance: vib / 100.0,
      saturation: sat / 100.0,
      clarity: clar / 100.0,
      vignette: vig / 100.0,
      vignetteMidpoint: 0.45,
      vignetteFeather: 0.5,
      fade: fd / 100.0,
      resolution: [w, h],
    };
  }

  /**
   * Neutral uniforms for the "Hold Before/After" comparison view
   */
  public static buildNeutralUniforms(width = 1600, height = 1066): Record<string, any> {
    return {
      hasLut: 0.0,
      lutSize: 0.0,
      lutStrength: 0.0,
      exposure: 0.0,
      contrast: 0.0,
      highlights: 0.0,
      shadows: 0.0,
      whites: 0.0,
      blacks: 0.0,
      tempR: 1.0,
      tempG: 1.0,
      tempB: 1.0,
      vibrance: 0.0,
      saturation: 0.0,
      clarity: 0.0,
      vignette: 0.0,
      vignetteMidpoint: 0.45,
      vignetteFeather: 0.5,
      fade: 0.0,
      resolution: [width, height],
    };
  }

  /**
   * Builds uniform array as Float32Array for native / Skia offscreen pipeline
   */
  public static buildUniformsArray(
    adj: ColorGradingAdjustments,
    options?: UniformBuildOptions
  ): Float32Array {
    const u = this.buildUniforms(adj, options);
    return new Float32Array([
      u.hasLut,
      u.lutSize,
      u.lutStrength,
      u.exposure,
      u.contrast,
      u.highlights,
      u.shadows,
      u.whites,
      u.blacks,
      u.tempR,
      u.tempG,
      u.tempB,
      u.vibrance,
      u.saturation,
      u.clarity,
      u.vignette,
      u.vignetteMidpoint,
      u.vignetteFeather,
      u.fade,
      u.resolution[0],
      u.resolution[1],
    ]);
  }

  /**
   * Real .CUBE 3D LUT parsing conforming to Adobe Cube LUT Specification.
   * Capped at 5 MB and size <= 65.
   * Returns parsed PhotoPreset, raw RGBA8 strip bytes (size*size x size x 4), and size N.
   */
  public static parseCubeLut(
    cubeContent: string,
    lutName = 'Imported 3D LUT'
  ): {
    preset: PhotoPreset;
    rgbaData: Uint8Array;
    lutSize: number;
  } {
    if (cubeContent.length > 5 * 1024 * 1024) {
      throw new LutParseError('LUT file exceeds maximum allowed size of 5 MB', 'SIZE_EXCEEDED');
    }

    const lines = cubeContent.split(/\r?\n/);
    let title = lutName;
    let lutSize: number | null = null;
    let domainMin = [0.0, 0.0, 0.0];
    let domainMax = [1.0, 1.0, 1.0];

    const dataRows: number[][] = [];

    for (let i = 0; i < lines.length; i++) {
      const rawLine = lines[i].trim();
      if (!rawLine || rawLine.startsWith('#')) {
        continue;
      }

      if (rawLine.toUpperCase().startsWith('TITLE')) {
        const titleMatch = rawLine.match(/TITLE\s+["']?([^"'\r\n]+)["']?/i);
        if (titleMatch && titleMatch[1]) {
          title = titleMatch[1].trim();
        }
        continue;
      }

      if (rawLine.toUpperCase().startsWith('LUT_3D_SIZE')) {
        const parts = rawLine.split(/\s+/);
        if (parts.length >= 2) {
          lutSize = parseInt(parts[1], 10);
        }
        continue;
      }

      if (rawLine.toUpperCase().startsWith('LUT_1D_SIZE')) {
        throw new LutParseError('1D LUTs are not supported; use 3D Cube LUTs', 'UNSUPPORTED_FORMAT');
      }

      if (rawLine.toUpperCase().startsWith('DOMAIN_MIN')) {
        const parts = rawLine.split(/\s+/).slice(1).map(Number);
        if (parts.length >= 3 && !parts.some(isNaN)) {
          domainMin = parts.slice(0, 3);
        }
        continue;
      }

      if (rawLine.toUpperCase().startsWith('DOMAIN_MAX')) {
        const parts = rawLine.split(/\s+/).slice(1).map(Number);
        if (parts.length >= 3 && !parts.some(isNaN)) {
          domainMax = parts.slice(0, 3);
        }
        continue;
      }

      // Numerical data row
      const tokens = rawLine.split(/\s+/);
      if (tokens.length >= 3) {
        const r = parseFloat(tokens[0]);
        const g = parseFloat(tokens[1]);
        const b = parseFloat(tokens[2]);

        if (isNaN(r) || isNaN(g) || isNaN(b)) {
          throw new LutParseError(`Invalid numerical value on line ${i + 1}`, 'NAN_VALUE');
        }

        if (
          r < domainMin[0] - 0.05 || r > domainMax[0] + 0.05 ||
          g < domainMin[1] - 0.05 || g > domainMax[1] + 0.05 ||
          b < domainMin[2] - 0.05 || b > domainMax[2] + 0.05
        ) {
          throw new LutParseError(`Color values outside DOMAIN on line ${i + 1}`, 'OUT_OF_DOMAIN');
        }

        dataRows.push([r, g, b]);
      }
    }

    if (!lutSize) {
      throw new LutParseError('Missing LUT_3D_SIZE header in CUBE file', 'INVALID_DIMENSION');
    }

    if (lutSize < 2 || lutSize > 65) {
      throw new LutParseError(`LUT_3D_SIZE ${lutSize} must be between 2 and 65`, 'INVALID_DIMENSION');
    }

    const expectedRows = lutSize * lutSize * lutSize;
    if (dataRows.length !== expectedRows) {
      throw new LutParseError(
        `Expected ${expectedRows} data rows for size ${lutSize}, but found ${dataRows.length}`,
        'INVALID_ROW_COUNT'
      );
    }

    // Convert size^3 rows into (size*size) x size RGBA8 strip image
    // In .cube files, red varies fastest, then green, then blue
    const stripWidth = lutSize * lutSize;
    const stripHeight = lutSize;
    const rgbaData = new Uint8Array(stripWidth * stripHeight * 4);

    const spanR = domainMax[0] - domainMin[0] || 1.0;
    const spanG = domainMax[1] - domainMin[1] || 1.0;
    const spanB = domainMax[2] - domainMin[2] || 1.0;

    let rowIdx = 0;
    for (let b = 0; b < lutSize; b++) {
      for (let g = 0; g < lutSize; g++) {
        for (let r = 0; r < lutSize; r++) {
          const [rawR, rawG, rawB] = dataRows[rowIdx++];
          const normR = Math.max(0, Math.min(1, (rawR - domainMin[0]) / spanR));
          const normG = Math.max(0, Math.min(1, (rawG - domainMin[1]) / spanG));
          const normB = Math.max(0, Math.min(1, (rawB - domainMin[2]) / spanB));

          const x = b * lutSize + r;
          const y = g;
          const pixelOffset = (y * stripWidth + x) * 4;

          rgbaData[pixelOffset] = Math.round(normR * 255);
          rgbaData[pixelOffset + 1] = Math.round(normG * 255);
          rgbaData[pixelOffset + 2] = Math.round(normB * 255);
          rgbaData[pixelOffset + 3] = 255;
        }
      }
    }

    const preset: PhotoPreset = {
      id: 'preset_lut_' + Date.now(),
      name: title,
      category: 'Custom',
      description: `3D LUT (.CUBE) size ${lutSize}x${lutSize}x${lutSize}`,
      isBuiltIn: false,
      adjustments: { ...DEFAULT_ADJUSTMENTS },
      lutSize,
      previewThumbnailColor: '#67C23A',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    return { preset, rgbaData, lutSize };
  }

  /**
   * Safe Lightroom .XMP XML Preset Parser
   * Capped at 1 MB, uses safe regex parsing without XML entity expansion (XXE-safe).
   */
  public static parseXmpPreset(xmpString: string, presetName = 'Imported XMP Preset'): PhotoPreset {
    if (xmpString.length > 1024 * 1024) {
      throw new Error('XMP file exceeds maximum size of 1 MB');
    }

    const adj: ColorGradingAdjustments = { ...DEFAULT_ADJUSTMENTS };

    const getParam = (attrName: string): number | null => {
      const regex1 = new RegExp(`crs:${attrName}="([^"]+)"`, 'i');
      const match1 = xmpString.match(regex1);
      if (match1 && match1[1]) {
        const val = parseFloat(match1[1]);
        return isNaN(val) ? null : val;
      }

      const regex2 = new RegExp(`<crs:${attrName}>([^<]+)</crs:${attrName}>`, 'i');
      const match2 = xmpString.match(regex2);
      if (match2 && match2[1]) {
        const val = parseFloat(match2[1]);
        return isNaN(val) ? null : val;
      }

      return null;
    };

    const exp = getParam('Exposure2012') ?? getParam('Exposure');
    if (exp !== null) adj.exposure = Math.round(this.clamp(exp * 25, -100, 100));

    const con = getParam('Contrast2012') ?? getParam('Contrast');
    if (con !== null) adj.contrast = Math.round(this.clamp(con, -100, 100));

    const hl = getParam('Highlights2012') ?? getParam('Highlights');
    if (hl !== null) adj.highlights = Math.round(this.clamp(hl, -100, 100));

    const sh = getParam('Shadows2012') ?? getParam('Shadows');
    if (sh !== null) adj.shadows = Math.round(this.clamp(sh, -100, 100));

    const wh = getParam('Whites2012') ?? getParam('Whites');
    if (wh !== null) adj.whites = Math.round(this.clamp(wh, -100, 100));

    const bl = getParam('Blacks2012') ?? getParam('Blacks');
    if (bl !== null) adj.blacks = Math.round(this.clamp(bl, -100, 100));

    const temp = getParam('Temperature');
    if (temp !== null) {
      adj.temperature = Math.round(this.clamp((temp - 5500) / 45, -100, 100));
    }

    const tint = getParam('Tint');
    if (tint !== null) adj.tint = Math.round(this.clamp(tint, -100, 100));

    const vib = getParam('Vibrance');
    if (vib !== null) adj.vibrance = Math.round(this.clamp(vib, -100, 100));

    const sat = getParam('Saturation');
    if (sat !== null) adj.saturation = Math.round(this.clamp(sat, -100, 100));

    const clar = getParam('Clarity2012') ?? getParam('Clarity');
    if (clar !== null) adj.clarity = Math.round(this.clamp(clar, -100, 100));

    const vig = getParam('PostCropVignetteAmount');
    if (vig !== null) adj.vignette = Math.round(this.clamp(Math.abs(vig), 0, 100));

    return {
      id: 'preset_xmp_' + Date.now(),
      name: presetName,
      category: 'Custom',
      description: 'Imported from Adobe Lightroom .xmp profile',
      isBuiltIn: false,
      adjustments: adj,
      previewThumbnailColor: adj.temperature > 10 ? '#E6A23C' : '#409EFF',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
  }

  /**
   * Validates imported preset JSON against strict schema
   */
  public static validatePresetJson(data: any): void {
    if (!data || typeof data !== 'object') {
      throw new Error('Preset JSON must be an object');
    }
    if (typeof data.name !== 'string' || data.name.trim().length === 0 || data.name.length > 80) {
      throw new Error('Preset name must be a string between 1 and 80 characters');
    }
    if (data.adjustments && typeof data.adjustments === 'object') {
      const allowedKeys = [
        'exposure',
        'contrast',
        'highlights',
        'shadows',
        'whites',
        'blacks',
        'temperature',
        'tint',
        'vibrance',
        'saturation',
        'clarity',
        'vignette',
        'fade',
      ];
      for (const k of Object.keys(data.adjustments)) {
        if (!allowedKeys.includes(k)) {
          throw new Error(`Unknown adjustment parameter: ${k}`);
        }
        const val = data.adjustments[k];
        if (typeof val !== 'number' || isNaN(val)) {
          throw new Error(`Adjustment value for ${k} must be a number`);
        }
        if (val < -100 || val > 100) {
          throw new Error(`Adjustment value for ${k} must be between -100 and 100`);
        }
      }
    }
  }

  /**
   * Export preset as JSON string
   */
  public static exportToJson(preset: PhotoPreset): string {
    return JSON.stringify(preset, null, 2);
  }

  /**
   * Import preset from JSON string
   */
  public static importFromJson(jsonString: string): PhotoPreset {
    const data = JSON.parse(jsonString);
    this.validatePresetJson(data);

    return {
      id: 'preset_' + Date.now(),
      name: data.name,
      category: 'Custom',
      description: data.description || 'Custom photographer preset',
      isBuiltIn: false,
      adjustments: { ...DEFAULT_ADJUSTMENTS, ...(data.adjustments || {}) },
      previewThumbnailColor: data.previewThumbnailColor || '#00D1FF',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
  }

  /**
   * Export adjustments to standard Adobe Lightroom / Camera Raw XMP Sidecar XML
   */
  public static exportToXmp(adj: ColorGradingAdjustments, presetName: string): string {
    return `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
    xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"
    crs:PresetName="${presetName}"
    crs:ProcessVersion="15.4"
    crs:Exposure2012="${(adj.exposure / 20).toFixed(2)}"
    crs:Contrast2012="${adj.contrast}"
    crs:Highlights2012="${adj.highlights}"
    crs:Shadows2012="${adj.shadows}"
    crs:Whites2012="${adj.whites}"
    crs:Blacks2012="${adj.blacks}"
    crs:Temperature="${adj.temperature}"
    crs:Tint="${adj.tint}"
    crs:Saturation="${adj.saturation}"
    crs:Vibrance="${adj.vibrance}"
    crs:Clarity2012="${adj.clarity}">
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
  }

  /**
   * Export adjustments as standard 3D LUT (.CUBE) color transform file
   */
  public static exportToCubeLut(adj: ColorGradingAdjustments, title = 'TetherFlow_Grade'): string {
    const size = 17;
    let cube = `TITLE "${title}"\n`;
    cube += `LUT_3D_SIZE ${size}\n`;
    cube += `DOMAIN_MIN 0.0 0.0 0.0\n`;
    cube += `DOMAIN_MAX 1.0 1.0 1.0\n\n`;

    const expFactor = 1 + (adj.exposure / 100) * 0.5;
    const sat = Math.max(0, 1 + adj.saturation / 100);

    for (let b = 0; b < size; b++) {
      for (let g = 0; g < size; g++) {
        for (let r = 0; r < size; r++) {
          let red = r / (size - 1);
          let green = g / (size - 1);
          let blue = b / (size - 1);

          red = Math.min(1.0, Math.max(0.0, red * expFactor));
          green = Math.min(1.0, Math.max(0.0, green * expFactor));
          blue = Math.min(1.0, Math.max(0.0, blue * expFactor));

          const gray = 0.299 * red + 0.587 * green + 0.114 * blue;
          red = Math.min(1.0, Math.max(0.0, gray + sat * (red - gray)));
          green = Math.min(1.0, Math.max(0.0, gray + sat * (green - gray)));
          blue = Math.min(1.0, Math.max(0.0, gray + sat * (blue - gray)));

          cube += `${red.toFixed(6)} ${green.toFixed(6)} ${blue.toFixed(6)}\n`;
        }
      }
    }
    return cube;
  }
}
