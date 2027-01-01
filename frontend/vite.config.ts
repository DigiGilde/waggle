import path from 'node:path';

import type { Plugin } from 'vite';
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

import { dutchEmojiPlugin } from './dutchEmojiPlugin.ts';
import { emojiNamesPlugin } from './emojiNamesPlugin.ts';

/**
 * Eliminate FOUT on RijksSansVF + IBM Plex Mono.
 *
 * NLDD ships @font-face with `font-display: swap`, which means the browser
 * paints with the system fallback first and swaps to the design font once it
 * loads. Different metrics between fallback and RijksSans cause a visible
 * jump on every cold paint. Two changes here:
 *   1. Rewrite NLDD's `swap` to `optional`: if the font isn't ready in
 *      ~100ms, the browser stays on the fallback for the rest of the
 *      document's lifetime - never swaps mid-paint.
 *   2. Inject `<link rel="preload">` for RijksSansVF-Regular into the
 *      built index.html. The browser starts fetching the font in parallel
 *      with CSS parsing, so it's usually ready before paint and `optional`
 *      lets it be applied. Variable-font, so a single file covers all
 *      regular weights.
 */
/**
 * Font handling for the NLDD stylesheet, applied to the emitted bundle.
 *
 * CSS @import resolution runs before user transform hooks reach NLDD's
 * settings.css, so both jobs below mutate the generated output rather than the
 * source.
 *
 * 1. Drop RijksSans entirely. Per NOTICES.md in the design system, the font is
 *    "uitsluitend bestemd voor gebruik in publicaties van de Rijksoverheid" or
 *    for work commissioned by it; anything else needs written permission from
 *    the Rijksvoorlichtingsdienst. Waggle is outside that. Removing the
 *    @font-face rules stops the browser requesting it, and dropping the assets
 *    stops us redistributing the files in the container image. tokens.css
 *    separately points --primitives-font-family-body at system-ui.
 * 2. JetBrains Mono is SIL OFL and stays; its font-display goes from NLDD's
 *    swap to optional so a slow font never reflows the page.
 */
function fontTuningPlugin(): Plugin {
  const RIJKS_ASSET = /RijksSans[\w-]*\.(woff2?|ttf|otf)$/i;
  // Matches an @font-face block whose family is RijksSans, minified or not.
  const RIJKS_FACE = /@font-face\s*\{[^}]*?RijksSans[^}]*?\}/gi;

  return {
    name: 'waggle-font-tuning',
    enforce: 'post',
    generateBundle(_options, bundle) {
      let removedFaces = 0;
      let removedAssets = 0;
      const leakedFaces: string[] = [];

      for (const [fileName, chunk] of Object.entries(bundle)) {
        if (chunk.type !== 'asset') continue;

        if (RIJKS_ASSET.test(fileName)) {
          delete bundle[fileName];
          removedAssets += 1;
          continue;
        }

        if (!fileName.endsWith('.css')) continue;
        const src = typeof chunk.source === 'string' ? chunk.source : chunk.source.toString();
        const stripped = src.replace(RIJKS_FACE, () => {
          removedFaces += 1;
          return '';
        });
        // Check the stripped output, not the counter: a reshaped @font-face
        // leaves the rule in place while removedFaces stays 0.
        if (/@font-face\s*\{[^}]*?RijksSans/i.test(stripped)) leakedFaces.push(fileName);
        chunk.source = stripped.replace(/font-display:\s*swap/g, 'font-display:optional');
      }

      if (leakedFaces.length > 0) {
        this.error(
          `fontTuningPlugin: a RijksSans @font-face survived the strip in [${leakedFaces.join(', ')}]. ` +
            'The licence does not allow redistributing it.',
        );
      }

      // Not fatal: upstream may legitimately stop bundling the font. Worth
      // knowing, because the strip above then no longer protects anything.
      if (removedFaces === 0) {
        this.warn(
          'fontTuningPlugin: no RijksSans @font-face found. Either the design system stopped ' +
            'shipping it, or the rule shape changed - check dist CSS before releasing.',
        );
      }
      if (removedAssets > 0 && removedFaces === 0) {
        this.error('fontTuningPlugin: dropped RijksSans assets but left @font-face rules pointing at them.');
      }
    },
  };
}

export default defineConfig({
  plugins: [
    vue({
      template: {
        compilerOptions: {
          // Treat <nldd-*> as native custom elements (Lit web-components from
          // @nldd/design-system). Without this, Vue tries to resolve them as Vue
          // components and may swallow attribute bindings.
          // `waggle-text-editor` is our own subclass of nldd-rich-text-editor; Vue
          // warns on every mount if it is not declared a custom element too.
          isCustomElement: (tag) => tag.startsWith('nldd-') || tag === 'waggle-text-editor',
        },
      },
    }),
    fontTuningPlugin(),
    dutchEmojiPlugin(),
    emojiNamesPlugin(),
  ],
  resolve: {
    alias: { '@': path.resolve(import.meta.dirname, 'src') },
  },
  server: {
    port: 5173,
    // Proxy /api/* to the backend dev-server during `npm run dev`.
    // Avoids CORS issues and matches the production layout where the backend
    // serves the frontend bundle and handles /api under the same origin.
    proxy: {
      '/api': {
        target: 'http://localhost:8000',
        changeOrigin: true,
      },
    },
  },
});
