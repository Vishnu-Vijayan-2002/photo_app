/**
 * AeroShutter SkSL GPU Color Grading Runtime Shader
 * Single source of truth for both live viewport preview and full-res export.
 */

import { Skia, SkRuntimeEffect } from '@shopify/react-native-skia';

export const GRADING_SKSL = `
uniform shader image;
uniform shader lut;

uniform float hasLut;        // 0.0 = no LUT, 1.0 = sample LUT strip
uniform float lutSize;       // N (e.g. 17.0, 33.0, 65.0)
uniform float lutStrength;   // 0.0 to 1.0

uniform float exposure;      // EV: -2.0 to +2.0
uniform float contrast;      // -1.0 to +1.0
uniform float highlights;    // -1.0 to +1.0
uniform float shadows;       // -1.0 to +1.0
uniform float whites;        // -1.0 to +1.0
uniform float blacks;        // -1.0 to +1.0

uniform float tempR;         // Kelvin R multiplier
uniform float tempG;         // Kelvin G multiplier
uniform float tempB;         // Kelvin B multiplier

uniform float vibrance;      // -1.0 to +1.0
uniform float saturation;    // -1.0 to +1.0
uniform float clarity;       // -1.0 to +1.0

uniform float vignette;      // 0.0 to 1.0
uniform float vignetteMidpoint; // 0.0 to 1.0
uniform float vignetteFeather;  // 0.0 to 1.0
uniform float fade;          // 0.0 to 1.0 (matte black lift)

uniform vec2 resolution;     // width, height in pixels

half4 main(vec2 coord) {
    vec4 color = image.eval(coord);
    if (color.a <= 0.0) {
        return color;
    }

    vec3 rgb = color.rgb;

    // 1. Exposure (EV, pow(2, ev) applied in linear light)
    if (exposure != 0.0) {
        vec3 linear = pow(max(rgb, vec3(0.0)), vec3(2.2));
        linear *= pow(2.0, exposure);
        rgb = pow(max(linear, vec3(0.0)), vec3(1.0 / 2.2));
    }

    // 2. White Balance (Kelvin-style temperature and tint RGB multipliers)
    rgb *= vec3(tempR, tempG, tempB);
    rgb = clamp(rgb, 0.0, 1.0);

    // 3. Contrast (S-curve around 0.5)
    if (contrast != 0.0) {
        float c = contrast * 0.5;
        rgb = clamp((rgb - 0.5) * (1.0 + c) + 0.5, 0.0, 1.0);
    }

    // 4. Tone Adjustments: Highlights, Shadows, Whites, Blacks
    float luma = dot(rgb, vec3(0.2126, 0.7152, 0.0722));

    if (highlights != 0.0) {
        float hlWeight = smoothstep(0.5, 1.0, luma);
        rgb += vec3(highlights * 0.25 * hlWeight * (1.0 - rgb));
    }

    if (shadows != 0.0) {
        float shWeight = 1.0 - smoothstep(0.0, 0.5, luma);
        rgb += vec3(shadows * 0.25 * shWeight * rgb);
    }

    if (whites != 0.0) {
        float wWeight = smoothstep(0.7, 1.0, luma);
        rgb += vec3(whites * 0.2 * wWeight * (1.0 - rgb));
    }

    if (blacks != 0.0) {
        float bWeight = 1.0 - smoothstep(0.0, 0.3, luma);
        rgb += vec3(blacks * 0.2 * bWeight * rgb);
    }
    rgb = clamp(rgb, 0.0, 1.0);

    // 5. Clarity (Midtone micro-contrast)
    if (clarity != 0.0) {
        float midtone = 1.0 - abs(luma - 0.5) * 2.0;
        midtone = max(0.0, midtone);
        rgb = clamp(rgb + (rgb - 0.5) * (clarity * 0.35 * midtone), 0.0, 1.0);
    }

    // 6. Vibrance & Saturation (Rec.709 luma mix)
    float lumaRec = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
    if (saturation != 0.0) {
        rgb = mix(vec3(lumaRec), rgb, max(0.0, 1.0 + saturation));
    }

    if (vibrance != 0.0) {
        float maxVal = max(rgb.r, max(rgb.g, rgb.b));
        float minVal = min(rgb.r, min(rgb.g, rgb.b));
        float currentSat = (maxVal > 0.001) ? (maxVal - minVal) / maxVal : 0.0;
        float vibAmount = vibrance * (1.0 - currentSat);
        rgb = mix(vec3(lumaRec), rgb, max(0.0, 1.0 + vibAmount));
    }
    rgb = clamp(rgb, 0.0, 1.0);

    // 7. 3D LUT Sampling (Trilinear interpolation across 2D strip)
    if (hasLut > 0.5 && lutSize > 1.0) {
        float n = lutSize;
        float blueIdx = rgb.b * (n - 1.0);
        float z0 = floor(blueIdx);
        float z1 = min(z0 + 1.0, n - 1.0);
        float fz = blueIdx - z0;

        vec2 uv0 = vec2(
            (z0 * n + rgb.r * (n - 1.0) + 0.5),
            (rgb.g * (n - 1.0) + 0.5)
        );
        vec2 uv1 = vec2(
            (z1 * n + rgb.r * (n - 1.0) + 0.5),
            (rgb.g * (n - 1.0) + 0.5)
        );

        vec4 lutColor0 = lut.eval(uv0);
        vec4 lutColor1 = lut.eval(uv1);
        vec3 lutRgb = mix(lutColor0.rgb, lutColor1.rgb, fz);

        rgb = mix(rgb, lutRgb, clamp(lutStrength, 0.0, 1.0));
    }

    // 8. Matte Fade (lift of the black point)
    if (fade > 0.0) {
        rgb = rgb * (1.0 - fade * 0.25) + vec3(fade * 0.25);
    }

    // 9. Vignette (radial falloff with amount, midpoint and feather)
    if (vignette > 0.0 && resolution.x > 0.0 && resolution.y > 0.0) {
        vec2 uv = coord / resolution;
        float dist = distance(uv, vec2(0.5, 0.5)) * 1.4142;
        float vig = smoothstep(vignetteMidpoint, vignetteMidpoint + max(0.05, vignetteFeather), dist);
        rgb *= mix(1.0, 1.0 - vignette * 0.85, vig);
    }

    return half4(clamp(rgb, 0.0, 1.0), color.a);
}
`;

let cachedGradingEffect: SkRuntimeEffect | null = null;

export function getGradingRuntimeEffect(): SkRuntimeEffect {
  if (!cachedGradingEffect) {
    const effect = Skia.RuntimeEffect.Make(GRADING_SKSL);
    if (!effect) {
      throw new Error('Failed to compile Skia SkSL grading shader');
    }
    cachedGradingEffect = effect;
  }
  return cachedGradingEffect;
}

