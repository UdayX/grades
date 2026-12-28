import { defineConfig } from "vite";

export default defineConfig({
  // Relative, so the build runs from any mount point: a GitHub Pages project
  // site at /grades/, a domain root, or a file:// copy on a display machine.
  base: "./",
  server: { port: 5181 },
  build: { target: "es2022" },
});
