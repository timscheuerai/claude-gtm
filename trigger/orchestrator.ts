// Main orchestrator task for Trigger.dev
// Coordinates batch enrichment and verification across all leads

import { task, logger, runs } from "@trigger.dev/sdk";
import { enrichBatchTask, EnrichBatchResult } from "./enrich.js";
import { verifyBatchTask, VerifyBatchResult } from "./verify.js";
import {
  getLeadsForEnrichmentBatch,
  countLeadsNeedingEnrichment,
  countLeadsNeedingVerification,
} from "../lib/supabase.js";
import { BATCH_SIZE, CONCURRENT_BATCHES, MAX_LEADS_PER_WAVE } from "./client.js";

export interface OrchestratorPayload {
  mode: 'enrich' | 'verify' | 'both';
  maxLeads?: number;  // Optional limit for testing
}

export interface OrchestratorResult {
  enrichment?: {
    totalProcessed: number;
    totalEnriched: number;
    prospeoFound: number;
    icypeasFound: number;
    failed: number;
    batchesRun: number;
  };
  verification?: {
    totalProcessed: number;
    totalVerified: number;
    totalInvalid: number;
    totalRisky: number;
    batchesRun: number;
  };
}

export const orchestratorTask = task({
  id: "pipeline-orchestrator",
  retry: {
    maxAttempts: 1,  // Orchestrator shouldn't retry - batches handle their own retries
  },
  run: async (payload: OrchestratorPayload): Promise<OrchestratorResult> => {
    const { mode, maxLeads } = payload;
    const result: OrchestratorResult = {};

    // ========== ENRICHMENT PHASE ==========
    if (mode === 'enrich' || mode === 'both') {
      logger.info("Starting enrichment phase");

      const totalToEnrich = await countLeadsNeedingEnrichment();
      const leadsToProcess = maxLeads
        ? Math.min(totalToEnrich, maxLeads)
        : totalToEnrich;

      logger.info(`Found ${totalToEnrich} leads needing enrichment, processing ${leadsToProcess}`);

      let totalProcessed = 0;
      let totalEnriched = 0;
      let prospeoFound = 0;
      let icypeasFound = 0;
      let failed = 0;
      let batchesRun = 0;

      // Process in waves of CONCURRENT_BATCHES * BATCH_SIZE (250 leads)
      while (totalProcessed < leadsToProcess) {
        const waveSize = Math.min(
          MAX_LEADS_PER_WAVE,
          leadsToProcess - totalProcessed
        );

        // Fetch leads for this wave (always from offset 0 since processed leads are marked)
        const leads = await getLeadsForEnrichmentBatch(waveSize, 0);

        if (leads.length === 0) {
          logger.info("No more leads to enrich");
          break;
        }

        // Chunk into batches of BATCH_SIZE
        const batches: typeof leads[] = [];
        for (let i = 0; i < leads.length; i += BATCH_SIZE) {
          batches.push(leads.slice(i, i + BATCH_SIZE));
        }

        logger.info(`Triggering ${batches.length} enrichment batches (${leads.length} leads)`);

        // Trigger all batches concurrently and wait for results
        const batchRuns = await enrichBatchTask.batchTriggerAndWait(
          batches.map(batch => ({
            payload: {
              leads: batch.map(l => ({
                id: l.id!,
                first_name: l.first_name,
                last_name: l.last_name,
                linkedin_url: l.linkedin_url,
                company_name: l.company_name,
                website: l.website,
              })),
            },
          }))
        );

        // Aggregate results
        for (const run of batchRuns.runs) {
          if (run.ok) {
            const r = run.output as EnrichBatchResult;
            totalProcessed += r.processed;
            totalEnriched += r.enriched;
            prospeoFound += r.prospeoFound;
            icypeasFound += r.icypeasFound;
            failed += r.failed;
            batchesRun++;
          } else {
            logger.error("Enrichment batch failed", { error: run.error });
            // Count failed batch as processed but failed
            const batchSize = batches[batchesRun]?.length || BATCH_SIZE;
            failed += batchSize;
            totalProcessed += batchSize;
            batchesRun++;
          }
        }

        logger.info(`Enrichment progress: ${totalProcessed}/${leadsToProcess} (${totalEnriched} found)`);
      }

      result.enrichment = {
        totalProcessed,
        totalEnriched,
        prospeoFound,
        icypeasFound,
        failed,
        batchesRun,
      };

      logger.info("Enrichment phase complete", result.enrichment);
    }

    // ========== VERIFICATION PHASE ==========
    if (mode === 'verify' || mode === 'both') {
      logger.info("Starting verification phase (CSV-imported leads only)");

      const totalToVerify = await countLeadsNeedingVerification();
      const leadsToProcess = maxLeads
        ? Math.min(totalToVerify, maxLeads)
        : totalToVerify;

      logger.info(`Found ${totalToVerify} CSV-imported leads needing verification, processing ${leadsToProcess}`);

      let totalProcessed = 0;
      let totalVerified = 0;
      let totalInvalid = 0;
      let totalRisky = 0;
      let batchesRun = 0;

      // Each verify task fetches its own leads from Supabase
      // Trigger batches sequentially until we've processed enough
      while (totalProcessed < leadsToProcess) {
        const remaining = leadsToProcess - totalProcessed;
        const batchLimit = Math.min(BATCH_SIZE, remaining);

        logger.info(`Triggering verification batch ${batchesRun + 1} (limit: ${batchLimit})`);

        // Trigger single verify task - it fetches leads internally
        const run = await verifyBatchTask.triggerAndWait({
          limit: batchLimit,
        });

        if (run.ok) {
          const r = run.output as VerifyBatchResult;
          totalProcessed += r.processed;
          totalVerified += r.verified;
          totalInvalid += r.invalid;
          totalRisky += r.risky;
          batchesRun++;

          // If we got fewer leads than requested, we're done
          if (r.processed < batchLimit || r.processed === 0) {
            logger.info("No more leads to verify");
            break;
          }
        } else {
          logger.error("Verification batch failed", { error: run.error });
          batchesRun++;
          // Don't increment totalProcessed on failure - will retry those leads
        }

        logger.info(`Verification progress: ${totalProcessed}/${leadsToProcess} (${totalVerified} valid)`);
      }

      result.verification = {
        totalProcessed,
        totalVerified,
        totalInvalid,
        totalRisky,
        batchesRun,
      };

      logger.info("Verification phase complete", result.verification);
    }

    logger.info("Pipeline orchestrator complete", result);

    return result;
  },
});
