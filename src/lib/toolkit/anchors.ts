function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/** Heading id for a template section. Prefixed with the template slug so several templates can share a page. */
export function templateSectionId(templateSlug: string, heading: string): string {
  return `${templateSlug}--${slugify(heading)}`;
}
