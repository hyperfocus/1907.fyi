import { fileURLToPath } from 'node:url';
import type { ViteUserConfig } from 'vitest/config';

type AliasOptions = NonNullable<NonNullable<ViteUserConfig['resolve']>['alias']>;

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/**
 * The shared website modules live outside this package. Point their zod and firebase imports at this
 * package's copies, so the service and the shared modules use one Firestore SDK instance.
 */
export const sharedAliases: AliasOptions = [
  { find: /^astro\/zod$/, replacement: here('./node_modules/zod/index.js') },
  { find: /^zod$/, replacement: here('./node_modules/zod/index.js') },
  { find: /^firebase\/(.*)$/, replacement: `${here('./node_modules/firebase/')}$1` },
];
