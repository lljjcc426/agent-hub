import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  // Shared settings live outside this package. Resolve their hooks and JSX to this renderer.
  resolve: { dedupe: ['react', 'react-dom', 'lucide-react'] },
  plugins: [react(), {
    name: 'appearance-init',
    transformIndexHtml() {
      const children = readFileSync(new URL('../../src/ui/theme-init.js', import.meta.url), 'utf8');
      return [{ tag: 'script', attrs: { 'data-appearance-scope': 'settings' }, children, injectTo: 'head-prepend' }];
    },
  }],
});
