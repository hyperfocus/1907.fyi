// Bundles the service, including the website modules it shares (src/lib/events, calendar helpers and
// the election filter), into dist/. npm packages stay external and install from this package, so the
// shared modules use this service's firebase and zod at runtime. dist/local.js is the emulator-only
// MCP Inspector harness; the container runs dist/index.js.
import { build } from 'esbuild';

await build({
  entryPoints: { index: 'src/index.ts', local: 'scripts/local.ts' },
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: true,
  packages: 'external',
  // tsconfig.json maps zod and firebase paths for type checking only. Applied here, those paths would
  // bundle a CommonJS copy of the SDKs instead of importing the installed packages.
  tsconfigRaw: {},
  // The website imports zod through Astro's re-export; the service uses zod directly.
  alias: { 'astro/zod': 'zod' },
  logLevel: 'info',
});
