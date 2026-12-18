import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

// dev: `npm run dev` proxies the API to the Django server (default :8787, override with API_PROXY)
const api = process.env.API_PROXY ?? 'http://127.0.0.1:8787';

export default defineConfig({
  plugins: [viteSingleFile()],
  assetsInclude: ['**/*.glb'],
  build: { target: 'es2022', assetsInlineLimit: 100000000 },
  server: { proxy: { '/api': api, '/media': api } },
});
