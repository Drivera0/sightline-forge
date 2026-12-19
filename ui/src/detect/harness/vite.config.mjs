// Harness build only (see main.jsx). Output goes outside the repo: $DETECT_HARNESS_OUT or the system temp folder.
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";

const here = fileURLToPath(new URL(".", import.meta.url));
export default defineConfig({
  root: here,
  base: "./",
  publicDir: fileURLToPath(new URL("../../../public", import.meta.url)),
  plugins: [react()],
  build: { outDir: process.env.DETECT_HARNESS_OUT || join(tmpdir(), "sightline-detect-harness"), emptyOutDir: true, assetsInlineLimit: 0 },
});
