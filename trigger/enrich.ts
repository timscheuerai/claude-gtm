// Batch enrichment task for Trigger.dev
// Processes 50 leads at a time with Prospeo bulk API, falls back to Icypeas

import { task, logger } from "@trigger.dev/sdk";
import {
  bulkEnrichPersons,
  ProspeoBulkEnrichRequest,
} from "../lib/prospeo.js";
import {
  createBulkEmailSearch,
  pollBulkSearchResults,
  IcypeasBulkSearchLead,
} from "../lib/icypeas.js";
import {
  updateLeadsEnrichmentBatch,
  EnrichmentBatchUpdate,
} from "../lib/supabase.js";
import { BATCH_SIZE } from "./client.js";

export interface EnrichBatchPayload {
  leads: Array<{
    id: string;
    first_name?: string;
    last_name?: string;
    linkedin_url?: string;
    company_name?: string;
    website?: string;
  }>;
}

export interface EnrichBatchResult {
  processed: number;
  enriched: number;
  prospeoFound: number;
  icypeasFound: number;
  failed: number;
}

export const enrichBatchTask = task({
  id: "enrich-batch",
  retry: {
    maxAttempts: 3,
    minTimeoutInMs: 2000,
    maxTimeoutInMs: 30000,
    factor: 2,
  },
  queue: {
    name: "enrichment-queue",
    concurrencyLimit: 2,  // Keep low to avoid API rate limits
  },
  run: async (payload: EnrichBatchPayload): Promise<EnrichBatchResult> => {
    const { leads } = payload || {};
    const results: EnrichmentBatchUpdate[] = [];
    const now = new Date().toISOString();

    // Guard against undefined or empty leads
    if (!leads || leads.length === 0) {
      logger.warn("No leads provided to enrich batch");
      return { processed: 0, enriched: 0, prospeoFound: 0, icypeasFound: 0, failed: 0 };
    }

    let prospeoFound = 0;
    let icypeasFound = 0;

    logger.info(`Processing ${leads.length} leads for enrichment`);

    // ========== Step 1: Try Prospeo bulk enrichment ==========
    const prospeoRequests: ProspeoBulkEnrichRequest[] = leads.map(lead => ({
      identifier: lead.id,
      first_name: lead.first_name,
      last_name: lead.last_name,
      linkedin_url: lead.linkedin_url,
      company_name: lead.company_name,
      company_website: lead.website,
    }));

    let prospeoResults;
    try {
      prospeoResults = await bulkEnrichPersons(prospeoRequests, {
        only_verified_email: true,
      });
      logger.info(`Prospeo returned ${prospeoResults.length} results`);
    } catch (error) {
      logger.error("Prospeo bulk enrich failed", { error });
      prospeoResults = [];
    }

    // Track which leads Prospeo found
    const prospeoFoundIds = new Set<string>();

    for (const result of prospeoResults) {
      if (result.email && !result.error) {
        prospeoFoundIds.add(result.identifier);
        prospeoFound++;
        results.push({
          id: result.identifier,
          email: result.email,
          email_verified: true,  // Prospeo returns verified emails
          verified_at: now,
          enrichment_attempted_at: now,
          enrichment_source: 'Prospeo',
        });
      }
    }

    logger.info(`Prospeo found ${prospeoFound} emails`);

    // ========== Step 2: Try Icypeas for leads Prospeo didn't find ==========
    const leadsForIcypeas = leads.filter(l => !prospeoFoundIds.has(l.id));

    if (leadsForIcypeas.length > 0) {
      // Filter to leads with sufficient data for Icypeas
      const icypeasLeads: IcypeasBulkSearchLead[] = leadsForIcypeas
        .filter(l => l.first_name && l.last_name && (l.company_name || l.website))
        .map(l => ({
          identifier: l.id,
          first_name: l.first_name!,
          last_name: l.last_name!,
          domain: l.website || l.company_name!,
        }));

      if (icypeasLeads.length > 0) {
        logger.info(`Trying Icypeas for ${icypeasLeads.length} leads`);

        try {
          const { bulkSearchId, identifiers } = await createBulkEmailSearch(icypeasLeads);
          const icypeasResults = await pollBulkSearchResults(bulkSearchId, identifiers);

          for (const result of icypeasResults) {
            // Skip results with empty identifiers (can't match back to leads)
            if (!result.identifier) {
              logger.warn("Icypeas result missing identifier, skipping");
              continue;
            }
            if (result.email && result.is_valid && !result.error) {
              icypeasFound++;
              results.push({
                id: result.identifier,
                email: result.email,
                email_verified: true,  // Icypeas validates during search
                verified_at: now,
                enrichment_attempted_at: now,
                enrichment_source: 'Icypeas',
              });
            }
          }

          logger.info(`Icypeas found ${icypeasFound} emails`);
        } catch (error) {
          logger.error("Icypeas bulk search failed", { error });
        }
      }
    }

    // ========== Step 3: Mark remaining leads as attempted (failed) ==========
    const enrichedIds = new Set(results.map(r => r.id));

    for (const lead of leads) {
      if (!enrichedIds.has(lead.id)) {
        results.push({
          id: lead.id,
          email_verified: false,
          enrichment_attempted_at: now,
          // No email, no source - marks as failed attempt
        });
      }
    }

    // ========== Step 4: Batch update database ==========
    logger.info(`Updating ${results.length} leads in database`);
    await updateLeadsEnrichmentBatch(results);

    const summary: EnrichBatchResult = {
      processed: leads.length,
      enriched: prospeoFound + icypeasFound,
      prospeoFound,
      icypeasFound,
      failed: leads.length - (prospeoFound + icypeasFound),
    };

    logger.info("Batch complete", summary);

    return summary;
  },
});
