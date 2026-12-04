import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type Plugin } from 'vite';

const repoRoot = path.resolve(__dirname, '../..');
const dsSrc = path.resolve(__dirname, './vendor/freetalk-design-system/src');

function stripUnusedCustomFontsPlugin(): Plugin {
  return {
    name: 'freebase-admin-strip-unused-ds-fonts',
    enforce: 'pre',
    transform(code, id) {
      if (!id.includes('tokens.css')) {
        return null;
      }
      return {
        code: code.replace(/@font-face\s*\{[^}]*\.\.\/fonts\/[^}]*\}/g, ''),
        map: null,
      };
    },
  };
}

export default defineConfig(({ command, mode }) => {
  const rootEnv = loadEnv(mode, repoRoot, '');
  const resolvedFreebaseUrl =
    command === 'build'
      ? rootEnv.VITE_FREEBASE_URL || ''
      : rootEnv.VITE_FREEBASE_URL ||
        rootEnv.FREEBASE_PUBLIC_URL ||
        `http://localhost:${rootEnv.PORT || '3000'}`;

  return {
    base: '/system/studio/',
    plugins: [stripUnusedCustomFontsPlugin(), react()],
    define: {
      'import.meta.env.VITE_FREEBASE_URL': JSON.stringify(resolvedFreebaseUrl),
    },
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: {
        '@': path.resolve(__dirname, './src'),
        '@ds': dsSrc,
      },
    },
    server: {
      port: 5173,
      strictPort: false,
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks(id) {
            const normalized = id.replace(/\\/g, '/');
            if (!normalized.includes('/node_modules/')) {
              return undefined;
            }
            if (/\/node_modules\/(?:react|react-dom|scheduler)\//.test(normalized)) {
              return 'react';
            }
            if (
              /\/node_modules\/(?:@tanstack\/|zustand\/|use-sync-external-store\/)/.test(
                normalized,
              )
            ) {
              return 'tanstack';
            }
            if (/\/node_modules\/(?:@xyflow\/|@dagrejs\/|d3-[^/]+\/)/.test(normalized)) {
              return 'xyflow';
            }
            if (/\/node_modules\/lucide-react\//.test(normalized)) {
              return 'icons';
            }
            return undefined;
          },
        },
      },
    },
  };
});
