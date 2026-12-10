import { defineConfig } from "astro/config";
import vercel from "@astrojs/vercel";
import { cacheVercel } from "@astrojs/vercel/cache";

import tailwindcss from "@tailwindcss/vite";

import alpinejs from "@astrojs/alpinejs";

export default defineConfig({
  output: "server",
  adapter: vercel({
    webAnalytics: {
      enabled: true,
    },
  }),
  cache: {
    provider: cacheVercel(),
  },
  prefetch: {
    defaultStrategy: "hover",
  },
  site: "https://knekro.vercel.app/",
  redirects: {
    "/rankings": "/ranking",
    "/rankings/[...slug]": "/ranking/[...slug]",
  },

  vite: {
    plugins: [tailwindcss()],
  },

  integrations: [alpinejs()],
});
