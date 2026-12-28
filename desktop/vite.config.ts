import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
import { defineConfig } from "vitest/config";
export default defineConfig({
  plugins: [react(), tailwind()],
  server: { port: 1420, strictPort: true },
  test: { environment: "jsdom" },
});
