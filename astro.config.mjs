import { defineConfig, fontProviders } from "astro/config";
import vercel from "@astrojs/vercel";
import { cacheVercel } from "@astrojs/vercel/cache";

import tailwindcss from "@tailwindcss/vite";

import alpinejs from "@astrojs/alpinejs";

const LATIN_UNICODE_RANGE = [
  "U+0000-00FF",
  "U+0131",
  "U+0152-0153",
  "U+02BB-02BC",
  "U+02C6",
  "U+02DA",
  "U+02DC",
  "U+0304",
  "U+0308",
  "U+0329",
  "U+2000-206F",
  "U+20AC",
  "U+2122",
  "U+2191",
  "U+2193",
  "U+2212",
  "U+2215",
  "U+FEFF",
  "U+FFFD",
];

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
  fonts: [
    {
      provider: fontProviders.local(),
      name: "Space Grotesk",
      cssVariable: "--font-display",
      fallbacks: ["sans-serif"],
      optimizedFallbacks: true,
      options: {
        variants: [
          {
            weight: "300 700",
            style: "normal",
            display: "swap",
            src: [
              "./src/assets/fonts/Space-Grotesk-latin-normal-300-700.woff2",
            ],
            unicodeRange: LATIN_UNICODE_RANGE,
          },
        ],
      },
    },
    {
      provider: fontProviders.local(),
      name: "Inter",
      cssVariable: "--font-body",
      fallbacks: ["system-ui", "sans-serif"],
      optimizedFallbacks: true,
      options: {
        variants: [
          {
            weight: "100 900",
            style: "normal",
            display: "swap",
            src: ["./src/assets/fonts/Inter-latin-normal-100-900.woff2"],
            unicodeRange: LATIN_UNICODE_RANGE,
          },
          {
            weight: "100 900",
            style: "italic",
            display: "swap",
            src: ["./src/assets/fonts/Inter-latin-italic-100-900.woff2"],
            unicodeRange: LATIN_UNICODE_RANGE,
          },
        ],
      },
    },
  ],

  vite: {
    plugins: [tailwindcss()],
  },

  integrations: [alpinejs({ entrypoint: "/src/lib/alpine/entrypoint.ts" })],
});
