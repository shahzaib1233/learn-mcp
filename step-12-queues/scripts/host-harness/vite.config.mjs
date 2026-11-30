import { defineConfig } from "vite";

// Lets the test host read the built widgets in ../../dist.
export default defineConfig({ server: { fs: { allow: ["../.."] } } });
