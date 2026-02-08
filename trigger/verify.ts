// Batch verification task for Trigger.dev
// Only for CSV-imported leads (enrichment_source IS NULL)
// Enriched leads are already verified by Prospeo/Icypeas

import { task, logger } from "@trigger.dev/sdk";
import {
  createBulkVerification,
  pollBulkSearchResults,
  IcypeasBulkVerifyEmail,
} from "../lib/icypeas.js";
import {
  updateLeadsVerificationBatch,
  VerificationBatchUpdate,
  getLeadsForVerificationCsvOnly,
} from "../lib/supabase.js";

export interface VerifyBatchPayload {
  limit?: number;  // How many leads to fetch and verify
}

export interface VerifyBatchResult {
  processed: number;
  verified: number;
  invalid: number;
  risky: number;
}

export const verifyBatchTask = task({
  id: "verify-batch",
  retry: {
    maxAttempts: 3,
    minTimeoutInMs: 2000,
    maxTimeoutInMs: 30000,
    factor: 2,
  },
  queue: {
    name: "verification-queue",
    concurrencyLimit: 2,  // Keep low to avoid Icypeas rate limits
  },
  run: async (payload: VerifyBatchPayload): Promise<VerifyBatchResult> => {
    const { limit = 50 } = payload || {};
    const now = new Date().toISOString();

    // Fetch leads needing verification from Supabase
    const dbLeads = await getLeadsForVerificationCsvOnly(limit);

    // Filter to only leads with id and email
    const leads = dbLeads
      .filter(l => l.id && l.email)
      .map(l => ({ id: l.id!, email: l.email! }));

    if (leads.length === 0) {
      logger.info("No leads found needing verification");
      return { processed: 0, verified: 0, invalid: 0, risky: 0 };
    }

    logger.info(`Verifying ${leads.length} CSV-imported emails`);

    // Build verification requests
    const verifyRequests: IcypeasBulkVerifyEmail[] = leads.map(l => ({
      identifier: l.id,
      email: l.email,
    }));

    let verified = 0;
    let invalid = 0;
    let risky = 0;
    const updates: VerificationBatchUpdate[] = [];

    try {
      // Create bulk verification job
      const { bulkSearchId, identifiers } = await createBulkVerification(verifyRequests);
      logger.info(`Created bulk verification job: ${bulkSearchId}`);

      // Poll for results (pass identifiers for index-based mapping)
      const results = await pollBulkSearchResults(bulkSearchId, identifiers);
      logger.info(`Received ${results.length} verification results`);

      // Debug: log first result to see structure
      if (results.length > 0) {
        logger.info(`Sample result: ${JSON.stringify(results[0])}`);
      }

      // Map results to database updates
      for (const result of results) {
        // Skip results with empty identifiers
        if (!result.identifier) {
          logger.warn("Verification result missing identifier, skipping");
          continue;
        }

        const isValid = result.status === 'valid' || result.status === 'risky';

        if (result.status === 'valid') verified++;
        else if (result.status === 'risky') risky++;
        else invalid++;

        updates.push({
          id: result.identifier,
          email_verified: isValid,
          verified_at: now,
        });
      }
    } catch (error) {
      logger.error("Bulk verification failed", { error });

      // Mark all as unverified on error
      for (const lead of leads) {
        invalid++;
        updates.push({
          id: lead.id,
          email_verified: false,
          verified_at: now,
        });
      }
    }

    // Batch update database
    if (updates.length > 0) {
      logger.info(`Updating ${updates.length} leads in database`);
      await updateLeadsVerificationBatch(updates);
    }

    const summary: VerifyBatchResult = {
      processed: leads.length,
      verified,
      invalid,
      risky,
    };

    logger.info("Verification batch complete", summary);

    return summary;
  },
});
