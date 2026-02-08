#!/usr/bin/env node
/**
 * Enrich leads with missing emails using Prospeo → Icypeas waterfall
 *
 * Usage:
 *   node --loader ts-node/esm scripts/enrich.ts
 *   node --loader ts-node/esm scripts/enrich.ts --limit 100
 */

import 'dotenv/config';
import { getLeadsForEnrichment, updateLead } from '../lib/supabase.js';
import { findEmail as prospeoFindEmail } from '../lib/prospeo.js';
import { findEmail as icypeasFindEmail } from '../lib/icypeas.js';

function parseArgs(): { limit: number } {
  const args = process.argv.slice(2);
  let limit = 50;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--limit' && args[i + 1]) {
      limit = parseInt(args[i + 1], 10);
      i++;
    }
  }

  return { limit };
}

async function main() {
  const { limit } = parseArgs();

  console.log(`\n📧 ENRICH: Waterfall enrichment (Prospeo → Icypeas)`);
  console.log(`   Limit: ${limit} leads\n`);

  const leads = await getLeadsForEnrichment(limit);
  if (leads.length === 0) {
    console.log('No leads need enrichment (all have emails or already attempted)');
    return;
  }

  console.log(`Found ${leads.length} leads to enrich\n`);

  let enriched = 0;
  let prospeoFound = 0;
  let icypeasFound = 0;
  let failed = 0;

  for (let i = 0; i < leads.length; i++) {
    const lead = leads[i];
    const leadName = `${lead.first_name || ''} ${lead.last_name || ''}`.trim() || 'Unknown';
    const progress = `[${i + 1}/${leads.length}]`;

    let foundEmail: string | null = null;
    let source = '';

    // Step 1: Try Prospeo
    try {
      const result = await prospeoFindEmail({
        linkedin_url: lead.linkedin_url,
        first_name: lead.first_name,
        last_name: lead.last_name,
        company_name: lead.company_name,
        domain: lead.website,
      });
      if (result.email) {
        foundEmail = result.email;
        source = 'Prospeo';
        prospeoFound++;
      }
    } catch (e) {
      // Prospeo failed, try Icypeas
    }

    // Step 2: Try Icypeas if Prospeo didn't find
    if (!foundEmail) {
      try {
        const result = await icypeasFindEmail({
          first_name: lead.first_name,
          last_name: lead.last_name,
          company_name: lead.company_name,
          domain: lead.website,
        });
        if (result.email) {
          foundEmail = result.email;
          source = 'Icypeas';
          icypeasFound++;
        }
      } catch (e) {
        // Icypeas also failed
      }
    }

    // Step 3: Update lead
    const now = new Date().toISOString();
    if (foundEmail) {
      await updateLead(lead.id!, {
        email: foundEmail,
        email_verified: true,
        verified_at: now,
        enrichment_attempted_at: now,
        enrichment_source: source,
      });
      enriched++;
      console.log(`${progress} ✓ ${leadName} → ${foundEmail} [${source}]`);
    } else {
      await updateLead(lead.id!, {
        enrichment_attempted_at: now,
      });
      failed++;
      console.log(`${progress} ✗ ${leadName} - no email found`);
    }

    // Rate limiting
    await new Promise(resolve => setTimeout(resolve, 300));

    // Progress update every 25 leads
    if ((i + 1) % 25 === 0) {
      console.log(`\n   --- Progress: ${enriched} enriched, ${failed} failed ---\n`);
    }
  }

  console.log(`\n${'='.repeat(50)}`);
  console.log(`SUMMARY`);
  console.log(`${'='.repeat(50)}`);
  console.log(`Total processed: ${leads.length}`);
  console.log(`Enriched:        ${enriched} (${((enriched / leads.length) * 100).toFixed(1)}%)`);
  console.log(`  - Prospeo:     ${prospeoFound}`);
  console.log(`  - Icypeas:     ${icypeasFound}`);
  console.log(`Failed:          ${failed}`);
  console.log(`${'='.repeat(50)}\n`);
}

main().catch(err => {
  console.error('Error:', err.message);
  process.exit(1);
});
