import { sveltekit } from '@sveltejs/kit/vite';
import adapter from '@sveltejs/adapter-node';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';

export default defineConfig(({ command }) => ({
  // Docker fixes LOCAL_PUSH_TEST=false. Only the dev server and explicitly
  // opted-in direct Node builds contain local authentication/switcher code.
  define: { __LOCAL_AUTH__: command === 'serve' || process.env.LOCAL_PUSH_TEST === 'true' },
  plugins: [sveltekit({
    adapter: adapter(),
    preprocess: vitePreprocess(),
    // Hosted images derive HTTPS origin from Host and validate it against runtime
    // APP_ORIGIN in the server hook. Only the explicit localhost build pins HTTP.
    paths: { origin: command === 'build' && process.env.LOCAL_PUSH_TEST === 'true' ? 'http://localhost:3000' : undefined }
  })]
}));
