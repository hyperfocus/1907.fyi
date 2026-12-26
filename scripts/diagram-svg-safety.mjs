/** Validate generated diagram SVGs before they are inlined on public pages. */

const FORBIDDEN_TAGS = /<\/?(?:script|foreignObject|iframe|object|embed|link|meta|base|form|input|textarea|button)\b/i;
const EVENT_HANDLER = /\son[a-z]+\s*=/i;
const DANGEROUS_URL = /(?:javascript:|data:text\/html|vbscript:)/i;
const EXTERNAL_REF = /\b(?:href|xlink:href|src)\s*=\s*["']\s*(?:https?:|\/\/)/i;
const CSS_IMPORT = /@import\b/i;

export function assertSafeDiagramSvg(svg, label) {
  const trimmed = svg.trim();
  if (!trimmed.startsWith('<svg') || !trimmed.endsWith('</svg>')) {
    throw new Error(`${label}: generated markup is not a complete SVG document.`);
  }
  if (FORBIDDEN_TAGS.test(trimmed)) {
    throw new Error(`${label}: SVG contains a forbidden element.`);
  }
  if (EVENT_HANDLER.test(trimmed)) {
    throw new Error(`${label}: SVG contains an event handler.`);
  }
  if (DANGEROUS_URL.test(trimmed) || EXTERNAL_REF.test(trimmed) || CSS_IMPORT.test(trimmed)) {
    throw new Error(`${label}: SVG contains an external or executable reference.`);
  }
  if (/<style[\s>]/i.test(trimmed) && /url\s*\(\s*['"]?(?:https?:|\/\/)/i.test(trimmed)) {
    throw new Error(`${label}: SVG stylesheet loads an external resource.`);
  }
}

export function uniquifySvgIds(svg, prefix) {
  return svg
    .replace(/\bid="([^"]+)"/g, (_, id) => `id="${prefix}-${id}"`)
    .replace(/url\(#([^)]+)\)/g, (_, id) => `url(#${prefix}-${id})`)
    .replace(/\bhref="#([^"]+)"/g, (_, id) => `href="#${prefix}-${id}"`);
}
