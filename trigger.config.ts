import { defineConfig } from "@trigger.dev/sdk";
import "dotenv/config";  // Load .env for local dev

export default defineConfig({
  project: "proj_iruxrjtsgadajsixcdmp",
  runtime: "node",
  logLevel: "info",
  maxDuration: 300,  // 5 minutes max per task (required in v4)
  retries: {
    enabledInDev: true,
    default: {
      maxAttempts: 3,
      minTimeoutInMs: 1000,
      maxTimeoutInMs: 10000,
      factor: 2,
    },
  },
  dirs: ["./trigger"],  // Where your tasks live
});
