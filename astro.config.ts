import sitemap from '@astrojs/sitemap';
import { defineConfig } from 'astro/config';
import { site } from './src/site.config';

export default defineConfig({
  site: site.url,
  output: 'static',
  trailingSlash: 'never',
  // Every script and stylesheet is a separate file, so the content policy in
  // vercel.json can forbid inline code outright.
  build: { format: 'file', inlineStylesheets: 'never' },
  vite: { build: { assetsInlineLimit: 0 } },
  // Astro's HTML compression drops the space between a line of text and a
  // link that starts on the next source line ("Code on<a>GitHub</a>").
  compressHTML: false,
  devToolbar: { enabled: false },
  integrations: [sitemap()],
});
