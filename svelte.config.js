import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';

/** @type {import("@sveltejs/vite-plugin-svelte").SvelteConfig} */
export default {
  // Strip TypeScript (and other lang="ts" niceties) from .svelte files before
  // the Svelte compiler runs — required for our components and for compiling
  // Svelte libraries (e.g. @xyflow/svelte) that ship raw lang="ts" source.
  preprocess: vitePreprocess(),
};
