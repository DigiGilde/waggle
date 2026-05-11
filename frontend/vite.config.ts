import type { Plugin } from 'vite';
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import path from 'node:path';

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
function fontTuningPlugin(): Plugin {
  return {
    name: 'waggle-font-tuning',
    enforce: 'post',
    generateBundle(_options, bundle) {
      // Rewrite font-display: swap (NLDD's default) to optional in the final
      // CSS assets. CSS @import resolution runs before user transform hooks
      // reach NLDD's settings.css, so we mutate the emitted bundle instead.
      for (const chunk of Object.values(bundle)) {
        if (chunk.type === 'asset' && chunk.fileName.endsWith('.css')) {
          const src = typeof chunk.source === 'string' ? chunk.source : chunk.source.toString();
          if (src.includes('font-display:swap') || src.includes('font-display: swap')) {
            chunk.source = src.replace(/font-display:\s*swap/g, 'font-display:optional');
          }
        }
      }
    },
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        // Inject `<link rel=preload>` for every RijksSansVF-Regular asset so the
        // browser fetches the font in parallel with the CSS-stylesheet, instead
        // of waiting for CSS to parse the @font-face URL.
        const bundle = ctx.bundle;
        if (!bundle) return html;
        const links: string[] = [];
        for (const chunk of Object.values(bundle)) {
          if (chunk.type === 'asset' && /RijksSansVF-Regular[-.][\w]+\.ttf$/.test(chunk.fileName)) {
            links.push(
              `<link rel="preload" href="/${chunk.fileName}" as="font" type="font/ttf" crossorigin>`,
            );
          }
        }
        if (!links.length) return html;
        return html.replace('</head>', `    ${links.join('\n    ')}\n  </head>`);
      },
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
          isCustomElement: (tag) => tag.startsWith('nldd-'),
        },
      },
    }),
    fontTuningPlugin(),
  ],
  resolve: {
    alias: { '@': path.resolve(__dirname, 'src') },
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
