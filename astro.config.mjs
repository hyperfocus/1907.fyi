import sitemap from '@astrojs/sitemap';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'astro/config';

export default defineConfig({
  site: 'https://1907.fyi',
  trailingSlash: 'always',
  integrations: [
    sitemap({
      filter: (page) => !page.includes('/offline') && !page.includes('.ics'),
    }),
  ],
  vite: {
    plugins: [tailwindcss()],
  },
  build: {
    format: 'directory',
  },
});
