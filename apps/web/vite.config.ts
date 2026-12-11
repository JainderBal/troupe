import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// The web app reads no secret. The API tells it how people sign in (GET /api/v1/meta), and
// VITE_API_URL, if set in apps/web/.env.local, says where the API is. Port 5173 is the origin the
// API allows by default (WEB_ORIGIN).
export default defineConfig({
  plugins: [react()],
  server: { port: 5173, strictPort: true },
  preview: { port: 5173, strictPort: true },
  test: { include: ['src/**/*.test.{ts,tsx}'] },
});
