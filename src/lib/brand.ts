/** Coastal New Jersey palette. Hex values here are the ones global.css must use. */

export const palette = {
  deepNavy: '#16324F',
  harbor: '#245177',
  river: '#3D7EA6',
  pine: '#3F6B57',
  coastalSand: '#F8F6F1',
  warmSand: '#F1ECE3',
  charcoal: '#1F2933',
  slate: '#3E4C59',
  amber: '#C6922B',
  amberInk: '#87611B',
  white: '#FFFFFF',
  footer: '#102536',
  pineOnDark: '#92AA9C',
  riverOnDark: '#91B4C8',
  mist: '#D5D0C6',
  border: '#8A8175',
  borderDark: '#9A9488',
  surfaceDark: '#2A3642',
  plum: '#5C3D6E',
  plumOnDark: '#D2B6E4',
  copperSoft: '#F8F1DE',
} as const;

export const mission =
  '1907.fyi exists to inform, educate, and connect the members of Lacey Moose Lodge #1907 through reliable information, educational resources, and practical tools that encourage participation and strengthen our lodge community.';

function channel(hex: string, shift: number): number {
  const value = parseInt(hex.slice(shift, shift + 2), 16) / 255;
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

export function contrastRatio(foreground: string, background: string): number {
  const luminance = (hex: string) =>
    0.2126 * channel(hex, 1) + 0.7152 * channel(hex, 3) + 0.0722 * channel(hex, 5);
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

/** Pairs used for text. Each must reach WCAG AA for normal text (4.5:1). */
export const textContrasts: Array<[string, string]> = [
  [palette.charcoal, palette.coastalSand],
  [palette.slate, palette.coastalSand],
  [palette.charcoal, palette.warmSand],
  [palette.slate, palette.warmSand],
  [palette.deepNavy, palette.coastalSand],
  [palette.harbor, palette.coastalSand],
  [palette.pine, palette.coastalSand],
  [palette.amberInk, palette.coastalSand],
  [palette.amberInk, palette.warmSand],
  [palette.amberInk, palette.white],
  [palette.charcoal, palette.copperSoft],
  [palette.coastalSand, palette.deepNavy],
  [palette.white, palette.deepNavy],
  [palette.mist, palette.deepNavy],
  [palette.coastalSand, palette.footer],
  [palette.mist, palette.footer],
  [palette.footer, palette.coastalSand],
  [palette.white, palette.harbor],
  [palette.coastalSand, palette.harbor],
  [palette.white, palette.pine],
  [palette.coastalSand, palette.charcoal],
  [palette.mist, palette.charcoal],
  [palette.amber, palette.charcoal],
  [palette.amber, palette.deepNavy],
  [palette.pineOnDark, palette.charcoal],
  [palette.pineOnDark, palette.deepNavy],
  [palette.riverOnDark, palette.charcoal],
  [palette.riverOnDark, palette.deepNavy],
  [palette.charcoal, palette.riverOnDark],
];

/** Borders, marks, and focus rings. WCAG AA for non-text UI is 3:1. */
export const uiContrasts: Array<[string, string]> = [
  [palette.border, palette.coastalSand],
  [palette.border, palette.white],
  [palette.borderDark, palette.charcoal],
  [palette.borderDark, palette.surfaceDark],
  [palette.plum, palette.coastalSand],
  [palette.plumOnDark, palette.charcoal],
  [palette.deepNavy, palette.coastalSand],
  [palette.coastalSand, palette.charcoal],
  [palette.pine, palette.coastalSand],
  [palette.harbor, palette.coastalSand],
];
