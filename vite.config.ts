import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { build, defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { viteSingleFile } from 'vite-plugin-singlefile';
import path from 'path';

function resolveChangelogVersion(): string {
  try {
    const raw = fs.readFileSync(path.resolve(__dirname, 'src/data/changelog.json'), 'utf8');
    const parsed = JSON.parse(raw) as Array<{ version?: string }>;
    const ver = parsed[0]?.version?.trim().replace(/^v/i, '');
    if (ver) return ver;
  } catch {
    // Fallback to package.json below
  }
  try {
    const pkg = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf8')
    ) as { version?: string };
    return pkg.version?.trim().replace(/^v/i, '') || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function serviceWorkerVersionPlugin(): Plugin {
  return {
    name: 'service-worker-version-stamp',
    apply: 'build',
    writeBundle(outputOptions) {
      const outDir = outputOptions.dir ?? path.resolve(__dirname, 'dist');
      const swPath = path.resolve(outDir, 'sw.js');
      if (!fs.existsSync(swPath)) return;

      const version = resolveChangelogVersion();
      const indexPath = path.resolve(outDir, 'index.html');
      const hash = fs.existsSync(indexPath)
        ? createHash('sha256').update(fs.readFileSync(indexPath)).digest('hex').slice(0, 8)
        : 'build';
      const cacheName = `innovation-4e-v${version}-${hash}`;
      const swSource = fs.readFileSync(swPath, 'utf8');
      const cacheNamePattern = /const CACHE_NAME = ['"][^'"]+['"];/;
      if (!cacheNamePattern.test(swSource)) {
        throw new Error(`Failed to find CACHE_NAME placeholder in ${swPath}`);
      }
      const updated = swSource.replace(
        cacheNamePattern,
        `const CACHE_NAME = '${cacheName}';`
      );
      fs.writeFileSync(swPath, updated, 'utf8');
    },
  };
}

function offlineHtmlExportPlugin(): Plugin {
  let cachedHtml: string | null = null;
  let cachedVersion = -1;
  let currentVersion = 0;
  let pendingBuild: { version: number; promise: Promise<string> } | null = null;

  const invalidateCache = (filePath?: string) => {
    if (filePath) {
      const norm = filePath.replace(/\\/g, '/');
      const isWatched =
        norm.includes('/src/') ||
        norm.endsWith('/index.html') ||
        norm.includes('/public/');
      if (!isWatched) return;
    }
    currentVersion += 1;
    cachedHtml = null;
    cachedVersion = -1;
  };

  const buildSingleFileHtml = async (): Promise<string> => {
    const result = await build({
      configFile: false,
      mode: 'production',
      root: __dirname,
      base: './',
      publicDir: false,
      logLevel: 'silent',
      plugins: [react(), tailwindcss(), viteSingleFile()],
      resolve: {
        alias: {
          '@': path.resolve(__dirname, '.'),
        },
      },
      build: {
        write: false,
        emptyOutDir: false,
        cssCodeSplit: false,
        assetsInlineLimit: 100_000_000,
        chunkSizeWarningLimit: 5000,
      },
    });

    const outputs = Array.isArray(result) ? result : [result];
    for (const out of outputs) {
      if ('output' in out) {
        const htmlAsset = out.output.find(
          (item) => item.type === 'asset' && item.fileName.endsWith('.html')
        );
        if (htmlAsset && htmlAsset.type === 'asset' && typeof htmlAsset.source === 'string') {
          return htmlAsset.source;
        }
      }
    }
    throw new Error('Failed to generate single-file offline HTML output.');
  };

  return {
    name: 'offline-html-export',
    configureServer(server) {
      server.watcher.on('change', invalidateCache);
      server.watcher.on('add', invalidateCache);
      server.watcher.on('unlink', invalidateCache);

      server.middlewares.use('/__offline_export.html', async (req, res) => {
        if ((req.method ?? 'GET').toUpperCase() !== 'GET') {
          res.statusCode = 405;
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.end('Method Not Allowed');
          return;
        }
        try {
          const forceFresh = Boolean(req.url?.includes('fresh=1'));
          if (forceFresh) {
            currentVersion += 1;
            cachedHtml = null;
            cachedVersion = -1;
          }
          while (!cachedHtml || cachedVersion !== currentVersion) {
            const targetVersion = currentVersion;
            if (!pendingBuild || pendingBuild.version !== targetVersion) {
              if (pendingBuild) {
                await pendingBuild.promise.catch(() => {});
                continue;
              }
              const versionAtStart = targetVersion;
              const promise = buildSingleFileHtml().finally(() => {
                if (pendingBuild?.promise === promise) {
                  pendingBuild = null;
                }
              });
              pendingBuild = { version: versionAtStart, promise };
            }
            const html = await pendingBuild.promise;
            if (currentVersion === pendingBuild.version) {
              cachedHtml = html;
              cachedVersion = pendingBuild.version;
            }
          }
          res.statusCode = 200;
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res.setHeader(
            'Content-Disposition',
            'attachment; filename="innovation-4th-edition-offline.html"'
          );
          res.end(cachedHtml);
        } catch (err) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.end(err instanceof Error ? err.message : 'Failed to build offline HTML.');
        }
      });
    },
  };
}

export default defineConfig(async ({ command }) => {
  const trainerPlugins: Plugin[] = [];
  if (command === 'serve') {
    const { trainerStudioPlugin } = await import('./viteTrainerPlugin');
    trainerPlugins.push(trainerStudioPlugin());
  }
  return {
    base: './',
    publicDir: 'public',
    plugins: [
      react(),
      tailwindcss(),
      viteSingleFile(),
      offlineHtmlExportPlugin(),
      serviceWorkerVersionPlugin(),
      ...trainerPlugins,
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    build: {
      outDir: 'dist',
      cssCodeSplit: false,
      assetsInlineLimit: 100_000_000,
      chunkSizeWarningLimit: 5000,
    },
  };
});
