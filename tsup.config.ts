import { defineConfig } from "tsup";

export default defineConfig([
  // npm build: ESM + type declarations (sip.js bundled — self-contained)
  {
    entry: { index: "src/index.ts", widget: "src/widget.ts" },
    format: ["esm"],
    dts: true,
    sourcemap: true,
    clean: true,
    noExternal: ["sip.js"],
  },
  // CDN build: one minified <script> file exposing window.BolnaWebCall
  {
    entry: { "bolna-web-call.min": "src/global.ts" },
    format: ["iife"],
    minify: true,
    sourcemap: true,
    noExternal: ["sip.js"],
    outExtension: () => ({ js: ".js" }),
  },
  // CDN build of <bolna-widget>: loading the script registers the element
  {
    entry: { "bolna-widget.min": "src/widget.ts" },
    format: ["iife"],
    minify: true,
    sourcemap: true,
    noExternal: ["sip.js"],
    outExtension: () => ({ js: ".js" }),
  },
]);
