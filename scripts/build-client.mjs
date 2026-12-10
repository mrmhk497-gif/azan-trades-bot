// Client build for Netlify (`npm run build`).
//
// 1. esbuild bundles client/src/main.tsx -> public/assets/app.js
//    (theme.css is NOT imported by the bundle — Tailwind CLI compiles it
//    separately in step 2, and index.html links the compiled file).
// 2. Tailwind CSS v4 CLI compiles client/src/theme.css -> public/assets/app.css.
// 3. client/index.html is copied to public/index.html.
//
// Netlify runs this with `buildCommand: npm run build` and serves `public/`.

import { build } from "esbuild";
import { execSync } from "node:child_process";
import { cpSync, mkdirSync } from "node:fs";

mkdirSync("public/assets", { recursive: true });

await build({
  entryPoints: ["client/src/main.tsx"],
  bundle: true,
  minify: true,
  sourcemap: false,
  format: "esm",
  target: ["es2020"],
  outfile: "public/assets/app.js",
  jsx: "automatic",
  logLevel: "info",
});

execSync("npx @tailwindcss/cli -i ./client/src/theme.css -o ./public/assets/app.css --minify", {
  stdio: "inherit",
});

cpSync("client/index.html", "public/index.html");

console.log("Client build done: public/index.html + public/assets/app.js + public/assets/app.css");
