// Build script: bundles every extension entry point with esbuild and copies static files to dist/.
//   node scripts/build.mjs           one-off build
//   node scripts/build.mjs --watch   rebuild on change (then click "reload" in brave://extensions)
import * as esbuild from 'esbuild';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const watch = process.argv.includes('--watch');

// Each entry is a separate bundle. Content scripts can't be ES modules in MV3, so they are IIFE
// (one self-contained function). The service worker is declared "type": "module" in the manifest.
const entries = [
  { in: 'src/background/index.ts', out: 'background', format: 'esm' },
  { in: 'src/content/index.ts', out: 'content', format: 'iife' },
  { in: 'src/ui/popup/popup.ts', out: 'popup', format: 'iife' },
  { in: 'src/ui/options/options.ts', out: 'options', format: 'iife' },
  { in: 'src/offscreen/offscreen.ts', out: 'offscreen', format: 'iife' },
];

// Non-TS files that are copied as-is: [source, destination inside dist/].
const staticCopies = [
  ['static', '.'],
  ['src/ui/popup/popup.html', 'popup.html'],
  ['src/ui/popup/popup.css', 'popup.css'],
  ['src/ui/options/options.html', 'options.html'],
  ['src/ui/options/options.css', 'options.css'],
  ['src/ui/shared/common.css', 'common.css'],
  ['src/offscreen/offscreen.html', 'offscreen.html'],
];

async function copyStatic() {
  for (const [src, dst] of staticCopies) {
    await cp(join(root, src), join(dist, dst), { recursive: true });
  }
  // Stamp the manifest version from package.json so there is a single source of truth.
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  const manifestPath = join(dist, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  manifest.version = pkg.version;
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2));
}

/**
 * esbuild plugin: zod's `z.locales` re-exports error messages in ~40 languages (~370 kB per
 * bundle). We never use z.locales; English (zod's default) is imported separately and stays.
 */
const dropZodLocales = {
  name: 'drop-zod-locales',
  setup(build) {
    build.onResolve({ filter: /locales[\\/]index\.js$/ }, (args) =>
      /[\\/]zod[\\/]/.test(args.importer) ? { path: 'zod-locales', namespace: 'stub' } : undefined,
    );
    build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
      contents: 'export {}',
      loader: 'js',
    }));
  },
};

/** esbuild plugin: re-copy static files after every (re)build and report errors. */
const staticPlugin = {
  name: 'static-copy',
  setup(build) {
    build.onEnd(async (result) => {
      await copyStatic();
      const when = new Date().toLocaleTimeString();
      if (result.errors.length) console.error(`[${when}] build failed`);
      else if (watch) console.info(`[${when}] rebuilt`);
    });
  },
};

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });

const contexts = await Promise.all(
  entries.map((e, i) =>
    esbuild.context({
      entryPoints: [join(root, e.in)],
      outfile: join(dist, `${e.out}.js`),
      bundle: true,
      format: e.format,
      target: 'chrome120',
      sourcemap: true, // readable stack traces in DevTools
      minify: false, // keep output readable; size doesn't matter for a local extension
      logLevel: 'warning',
      plugins: i === 0 ? [dropZodLocales, staticPlugin] : [dropZodLocales],
      define: { __DEV__: JSON.stringify(watch) },
    }),
  ),
);

if (watch) {
  await Promise.all(contexts.map((c) => c.watch()));
  console.info('Watching for changes… (Ctrl+C to stop)');
} else {
  try {
    await Promise.all(contexts.map((c) => c.rebuild()));
    console.info('Built to dist/');
  } catch {
    process.exitCode = 1;
  } finally {
    await Promise.all(contexts.map((c) => c.dispose()));
  }
}
