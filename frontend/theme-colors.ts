// Build step for colour themes. The stylesheets hard-code ~1800 shades of one blue brand
// hue, so each brand-hued hex colour is rewritten to an oklch() driven by two variables:
// --theme-hue (degrees added to the hue) and --theme-sat (chroma multiplier). With the
// defaults (0 and 1) every colour is unchanged. Greys and status colours (green, amber,
// red, purple accents) lie outside the brand hue range and are left alone.
import { HEX_COLOR, brandColor } from './src/core/theme-color-math.ts';

const n = (value: number, digits: number) => String(Number(value.toFixed(digits)));

export function themedColor(hex: string): string | null {
  const color = brandColor(hex);
  if (!color) return null;
  return `oklch(${n(color.l, 4)} calc(${n(color.c, 4)} * var(--theme-sat,1)) calc(${n(color.h, 2)} + var(--theme-hue,0))${color.alpha < 1 ? ' / ' + n(color.alpha, 3) : ''})`;
}

export function themeDeclarationValue(value: string): string {
  return value.split(/(url\([^)]*\))/).map((part, index) => {
    if (index % 2) {
      // SVG artwork cannot read CSS variables; the runtime supplies a recoloured copy.
      const asset = /^url\(\s*['"]?\/assets\/ui\/([a-z0-9-]+)\.svg['"]?\s*\)$/.exec(part);
      return asset ? `var(--asset-${asset[1]}, ${part})` : part;
    }
    return part.replace(HEX_COLOR, hex => themedColor(hex) ?? hex);
  }).join('');
}

export function themeColors() {
  return {
    postcssPlugin: 'my-gateway-theme-colors',
    // Once, not Declaration: Vite's own Once hook replaces public asset URLs with build
    // placeholders, and this plugin must still see the original /assets/ui/ paths.
    Once(root: { walkDecls(callback: (declaration: { value: string }) => void): void }) {
      root.walkDecls(declaration => {
        if (declaration.value.includes('#') || declaration.value.includes('/assets/ui/')) declaration.value = themeDeclarationValue(declaration.value);
      });
    },
  };
}
themeColors.postcss = true;
