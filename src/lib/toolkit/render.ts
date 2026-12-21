import { site } from '../site';
import { recordsNotice, templateHref, templateNotice, type CommitteeTemplate, type TemplateBlock } from './templates';

const blankLine = '______________________________';

function absolute(href: string): string {
  return new URL(href, site.url).href;
}

function introLines(template: CommitteeTemplate): { notices: string[]; details: [string, string][] } {
  const notices = template.records ? [templateNotice, recordsNotice] : [templateNotice];
  const details: [string, string][] = [
    ['Purpose', template.purpose],
    ['Use it', template.useWhen],
    ['Online version', absolute(templateHref(template.slug))],
    ...template.guidance.map((link): [string, string] => ['Related guidance', `${link.label} (${absolute(link.href)})`]),
  ];
  return { notices, details };
}

/** Plain text that opens in any editor. Windows line endings so Notepad keeps the layout. */
export function templateToText(template: CommitteeTemplate): string {
  const out: string[] = [];
  const { notices, details } = introLines(template);
  out.push(template.title.toUpperCase(), '='.repeat(template.title.length), '');
  for (const notice of notices) out.push(notice, '');
  for (const [label, value] of details) out.push(`${label}: ${value}`);
  out.push('');

  const block = (item: TemplateBlock) => {
    switch (item.kind) {
      case 'fields':
        for (const field of item.fields) {
          out.push(`${field.label}: ${blankLine}`);
          if (field.hint) out.push(`  (${field.hint})`);
          for (let line = 1; line < (field.lines ?? 1); line += 1) out.push(`  ${blankLine}`);
          out.push('');
        }
        break;
      case 'checklist':
        for (const entry of item.items) out.push(`[ ] ${entry}`);
        out.push('');
        break;
      case 'prompts':
        item.items.forEach((entry, index) => out.push(`${index + 1}. ${entry}`, `   Notes: ${blankLine}`));
        out.push('');
        break;
      case 'table':
        out.push(`${item.caption}:`);
        for (let row = 1; row <= item.rows; row += 1) {
          item.columns.forEach((column, index) => out.push(`${index === 0 ? `${String(row).padStart(2)}.` : '   '} ${column}: ${blankLine}`));
          out.push('');
        }
        break;
      case 'note':
        out.push(`Note: ${item.text}`, '');
        break;
    }
  };

  for (const section of template.sections) {
    out.push(section.heading.toUpperCase(), '-'.repeat(section.heading.length));
    if (section.intro) out.push(section.intro, '');
    section.blocks.forEach(block);
  }
  out.push(`From ${site.url}. Not an official form of Lacey Moose Lodge #1907 or Moose International.`, '');
  return out.join('\r\n');
}

/** Escape text for RTF. Non-ASCII characters become \uN? so the file itself stays ASCII. */
export function rtfEscape(text: string): string {
  let out = '';
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (char === '\\' || char === '{' || char === '}') out += `\\${char}`;
    else if (char === '\n') out += '\\line ';
    else if (code < 128) out += char;
    else if (code <= 0xffff) out += `\\u${code > 32767 ? code - 65536 : code}?`;
    else {
      const high = Math.floor((code - 0x10000) / 0x400) + 0xd800;
      const low = ((code - 0x10000) % 0x400) + 0xdc00;
      out += `\\u${high - 65536}?\\u${low - 65536}?`;
    }
  }
  return out;
}

const pageWidth = 10080;
const cellBorders = '\\clbrdrt\\brdrs\\brdrw10\\clbrdrl\\brdrs\\brdrw10\\clbrdrb\\brdrs\\brdrw10\\clbrdrr\\brdrs\\brdrw10';

function rtfRow(cells: string[], bold: boolean): string {
  const width = Math.floor(pageWidth / cells.length);
  const defs = cells.map((_, index) => `${cellBorders}\\cellx${width * (index + 1)}`).join('');
  const body = cells.map((cell) => `\\pard\\intbl${bold ? '\\b' : ''} ${rtfEscape(cell)}${bold ? '\\b0' : ''}\\cell`).join('');
  return `{\\trowd\\trgaph108\\trleft0${bold ? '\\trhdr' : '\\trrh500'}${defs}${body}\\row}`;
}

/** A Word-compatible RTF document. RTF needs no library and opens in Word, LibreOffice, Google Docs and WordPad. */
export function templateToRtf(template: CommitteeTemplate): string {
  const out: string[] = [];
  const para = (text: string, format = '') => out.push(`{\\pard\\sa120${format} ${rtfEscape(text)}\\par}`);
  const blank = () => out.push('{\\pard\\sa200\\brdrb\\brdrs\\brdrw10\\brsp20 \\par}');
  const { notices, details } = introLines(template);

  out.push('{\\rtf1\\ansi\\ansicpg1252\\deff0\\uc1');
  out.push('{\\fonttbl{\\f0\\fswiss Arial;}}');
  out.push('{\\colortbl;\\red0\\green0\\blue0;\\red85\\green85\\blue85;}');
  out.push(`{\\info{\\title ${rtfEscape(template.title)}}{\\author 1907.fyi}}`);
  out.push('\\paperw12240\\paperh15840\\margl1080\\margr1080\\margt1080\\margb1080\\f0\\fs22');
  para(template.title, '\\sa200\\b\\fs36');
  for (const notice of notices) para(notice, '\\i\\cf2\\fs20');
  for (const [label, value] of details) out.push(`{\\pard\\sa60\\fs20{\\b ${rtfEscape(label)}:} ${rtfEscape(value)}\\par}`);

  for (const section of template.sections) {
    para(section.heading, '\\sb300\\keepn\\b\\fs28');
    if (section.intro) para(section.intro);
    for (const item of section.blocks) {
      switch (item.kind) {
        case 'fields':
          for (const field of item.fields) {
            para(field.label, '\\sa40\\keepn\\b');
            if (field.hint) para(field.hint, '\\sa40\\keepn\\i\\cf2\\fs20');
            for (let line = 0; line < (field.lines ?? 1); line += 1) blank();
          }
          break;
        case 'checklist':
          for (const entry of item.items) para(`\u2610  ${entry}`, '\\fi-360\\li360\\sa80');
          break;
        case 'prompts':
          item.items.forEach((entry, index) => {
            para(`${index + 1}.  ${entry}`, '\\fi-360\\li360\\sa40\\keepn');
            out.push('{\\pard\\li360\\sa160\\brdrb\\brdrs\\brdrw10\\brsp20 \\par}');
          });
          break;
        case 'table':
          out.push(rtfRow(item.columns, true));
          for (let row = 0; row < item.rows; row += 1) out.push(rtfRow(item.columns.map(() => ''), false));
          out.push('{\\pard\\sa120 \\par}');
          break;
        case 'note':
          para(item.text, '\\i\\cf2\\fs20');
          break;
      }
    }
  }
  para(`From ${site.url}. Not an official form of Lacey Moose Lodge #1907 or Moose International.`, '\\sb300\\i\\cf2\\fs18');
  out.push('}');
  return out.join('\r\n');
}
