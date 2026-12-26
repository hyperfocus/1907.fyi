import { expect, type Page } from '@playwright/test';

export type ContrastFailure = {
  text: string;
  ratio: number;
  color: string;
  background: string;
};

export async function collectContrastFailures(page: Page, rootSelector: string, minimum = 4.5): Promise<ContrastFailure[]> {
  return page.evaluate(
    ({ rootSelector, minimum }) => {
      const parse = (value: string) => {
        const match = value.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([0-9.]+))?\)/);
        if (!match) return null;
        return { r: Number(match[1]), g: Number(match[2]), b: Number(match[3]), a: match[4] === undefined ? 1 : Number(match[4]) };
      };
      const channel = (value: number) => {
        const next = value / 255;
        return next <= 0.03928 ? next / 12.92 : ((next + 0.055) / 1.055) ** 2.4;
      };
      const luminance = ({ r, g, b }: { r: number; g: number; b: number }) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
      const ratio = (foreground: { r: number; g: number; b: number }, background: { r: number; g: number; b: number }) => {
        const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
        return (lighter + 0.05) / (darker + 0.05);
      };
      const blend = (
        foreground: { r: number; g: number; b: number },
        background: { r: number; g: number; b: number },
        alpha: number,
      ) => ({
        r: foreground.r * alpha + background.r * (1 - alpha),
        g: foreground.g * alpha + background.g * (1 - alpha),
        b: foreground.b * alpha + background.b * (1 - alpha),
      });
      const ancestorOpacity = (element: Element) => {
        let opacity = 1;
        let node: Element | null = element;
        while (node && node !== document.documentElement) {
          opacity *= Number(getComputedStyle(node).opacity || '1');
          node = node.parentElement;
        }
        return opacity;
      };
      const backgroundOf = (element: Element) => {
        let node: Element | null = element;
        while (node && node !== document.documentElement) {
          const parsed = parse(getComputedStyle(node).backgroundColor);
          if (parsed && parsed.a > 0.9) return parsed;
          node = node.parentElement;
        }
        return parse(getComputedStyle(document.body).backgroundColor) ?? { r: 255, g: 255, b: 255, a: 1 };
      };
      const svgBackgroundOf = (text: SVGTextElement) => {
        const group = text.closest('g.node, g.cluster, g.edgeLabel, g.label');
        const shape = group?.querySelector('rect, polygon, circle, ellipse, path');
        if (shape) {
          const fill = getComputedStyle(shape).fill;
          const parsed = parse(fill.startsWith('rgb') ? fill : '');
          if (parsed && parsed.a > 0.9) return parsed;
          const attr = shape.getAttribute('fill');
          if (attr?.startsWith('#')) {
            const hex = attr.slice(1);
            const full = hex.length === 3 ? hex.split('').map((part) => part + part).join('') : hex;
            return {
              r: parseInt(full.slice(0, 2), 16),
              g: parseInt(full.slice(2, 4), 16),
              b: parseInt(full.slice(4, 6), 16),
              a: 1,
            };
          }
        }
        return backgroundOf(text);
      };
      const hasDirectText = (element: Element) =>
        [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && Boolean(node.textContent?.trim()));

      const root = document.querySelector(rootSelector);
      if (!root) return [{ text: `missing ${rootSelector}`, ratio: 0, color: '', background: '' }];

      const failures: ContrastFailure[] = [];
      const candidates = [...root.querySelectorAll<HTMLElement | SVGTextElement>('a, p, li, span, h2, h3, h4, text, tspan')];
      for (const element of candidates) {
        if (!hasDirectText(element) && element.tagName.toLowerCase() !== 'text' && element.tagName.toLowerCase() !== 'tspan') continue;
        if (element.closest('[hidden], [aria-hidden="true"]')) continue;
        const style = getComputedStyle(element);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) continue;
        const box = element.getBoundingClientRect();
        if (box.width < 1 || box.height < 1) continue;

        const isSvg = element instanceof SVGElement;
        const colorValue = isSvg ? style.fill || style.color : style.color;
        const foreground = parse(colorValue.startsWith('rgb') ? colorValue : '');
        const background = isSvg && element instanceof SVGTextElement ? svgBackgroundOf(element) : backgroundOf(element);
        if (!foreground || !background) continue;
        const effective = blend(foreground, background, ancestorOpacity(element) * foreground.a);
        const contrast = ratio(effective, background);
        if (contrast + 1e-6 < minimum) {
          failures.push({
            text: (element.textContent ?? '').trim().slice(0, 80),
            ratio: Number(contrast.toFixed(2)),
            color: colorValue,
            background: `rgb(${Math.round(background.r)}, ${Math.round(background.g)}, ${Math.round(background.b)})`,
          });
        }
      }
      return failures;
    },
    { rootSelector, minimum },
  );
}

export async function expectTextContrast(page: Page, rootSelector: string, label: string, minimum = 4.5) {
  const failures = await collectContrastFailures(page, rootSelector, minimum);
  expect(failures, `${label}: ${JSON.stringify(failures)}`).toEqual([]);
}
