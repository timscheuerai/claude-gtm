// Trigger.dev client configuration
// Docs: https://trigger.dev/docs

import { configure } from "@trigger.dev/sdk";

// Configure Trigger.dev client
configure({
  secretKey: process.env.TRIGGER_SECRET_KEY,
});

// Batch processing constants
export const BATCH_SIZE = 50;  // Leads per batch (Prospeo bulk API limit is 50)
export const CONCURRENT_BATCHES = 2;  // Keep low to avoid API rate limits
export const MAX_LEADS_PER_WAVE = BATCH_SIZE * CONCURRENT_BATCHES;  // 100 leads per wave
