import { defineConfig } from "vite";

export default defineConfig({
  build: {
    rollupOptions: {
      input: "src/main.ts",
      output: {
        entryFileNames: "main.js",
        format: "cjs",
      },
    },
    outDir: ".vite/build",
    emptyOutDir: false,
    sourcemap: true,
  },
});
