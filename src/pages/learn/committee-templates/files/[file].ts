import type { APIRoute, GetStaticPaths } from 'astro';
import { templateToRtf, templateToText } from '../../../../lib/toolkit/render';
import { committeeTemplates, type CommitteeTemplate, type TemplateFormat } from '../../../../lib/toolkit/templates';

export const getStaticPaths = (() =>
  committeeTemplates.flatMap((template) =>
    (['rtf', 'txt'] as const).map((format) => ({
      params: { file: `${template.slug}.${format}` },
      props: { template, format },
    })),
  )) satisfies GetStaticPaths;

const contentTypes: Record<TemplateFormat, string> = {
  rtf: 'application/rtf',
  txt: 'text/plain; charset=utf-8',
};

export const GET: APIRoute = ({ props }) => {
  const { template, format } = props as { template: CommitteeTemplate; format: TemplateFormat };
  const body = format === 'rtf' ? templateToRtf(template) : templateToText(template);
  return new Response(body, { headers: { 'Content-Type': contentTypes[format] } });
};
