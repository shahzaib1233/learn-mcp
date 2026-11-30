import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// Tests for the React widgets. They run in jsdom (a pretend browser) and not in the Workers runtime:
// a widget runs in the chat client's iframe, not in the Worker. The Worker side is tested by `vitest.config.ts`.
export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    include: ["test/widgets/**/*.spec.{ts,tsx}"],
    css: false,
  },
});
