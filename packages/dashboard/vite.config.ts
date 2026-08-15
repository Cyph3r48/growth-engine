import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The dev server proxies /api to the Fastify app so the dashboard is never a second
// place that knows how to talk to the database.
export default defineConfig({
  plugins: [react()],
  // preview.html is a design-QA harness: the real components, fixed data, no network.
  build: { rollupOptions: { input: { main: 'index.html', preview: 'preview.html' } } },
  server: {
    port: 5173,
    proxy: { '/api': `http://127.0.0.1:${process.env.API_PORT ?? 4000}` },
  },
});
