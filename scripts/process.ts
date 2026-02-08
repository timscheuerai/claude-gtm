#!/usr/bin/env npx ts-node

/**
 * Process leads through the enrichment, verification, personalization, and push pipeline
 *
 * Usage:
 *   npx ts-node scripts/process.ts
 *   npx ts-node scripts/process.ts --steps enrich,verify
 *   npx ts-node scripts/process.ts --test-icebreaker
 *
 * Options:
 *   --steps            Comma-separated steps: enrich,verify,personalize,push (default: all)
 *   --limit            Max leads to process per step (default: 50)
 *   --test-icebreaker  Test icebreaker prompt with 3 sample leads (doesn't save)
 */

import 'dotenv/config';

import {
  getSupabaseClient,
  getLeadsForEnrichment,
  getLeadsForVerification,
  getLeadsForPersonalization,
  getLeadsForInstantly,
  updateLead,
} from '../lib/supabase.js';
import { findEmail as prospeoFindEmail } from '../lib/prospeo.js';
import { verifyEmail, findEmail as icypeasFindEmail } from '../lib/icypeas.js';
import { generateIcebreaker, testIcebreakerPrompt } from '../lib/openai.js';
import { addLeadsToCampaign } from '../lib/instantly.js';

type Step = 'enrich' | 'verify' | 'personalize' | 'push';

function getIcebreakerPrompt(): string {
  const prompt = process.env.ICEBREAKER_PROMPT;
  if (!prompt) {
    throw new Error('Missing ICEBREAKER_PROMPT in .env file');
  }
  return prompt;
}

function getInstantlyCampaignId(): string {
  const id = process.env.INSTANTLY_CAMPAIGN_ID;
  if (!id) {
    throw new Error('Missing INSTANTLY_CAMPAIGN_ID in .env file');
  }
  return id;
}

function parseArgs(): {
  steps: Step[];
  limit: number;
  testIcebreaker: boolean;
} {
  const args = process.argv.slice(2);
  const result: Record<string, string> = {};
  let testIcebreaker = false;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--test-icebreaker') {
      testIcebreaker = true;
      continue;
    }
    if (args[i].startsWith('--')) {
      const key = args[i].replace('--', '');
      const value = args[i + 1];
      result[key] = value;
      i++;
    }
  }

  const allSteps: Step[] = ['enrich', 'verify', 'personalize', 'push'];
  const steps = result.steps
    ? (result.steps.split(',') as Step[])
    : allSteps;

  return {
    steps,
    limit: parseInt(result.limit || '50', 10),
    testIcebreaker,
  };
}

async function runEnrich(limit: number): Promise<number> {
  console.log('\n📧 ENRICH: Finding emails for leads without email (Prospeo → Icypeas waterfall)...');

  const leads = await getLeadsForEnrichment(limit);
  if (leads.length === 0) {
    console.log('  No leads need enrichment');
    return 0;
  }

  console.log(`  Found ${leads.length} leads to enrich`);
  let enriched = 0;
  let prospeoFound = 0;
  let icypeasFound = 0;

  for (const lead of leads) {
    const leadName = `${lead.first_name || ''} ${lead.last_name || ''}`.trim() || 'Unknown';
    let foundEmail: string | null = null;
    let source: string = '';

    // Step 1: Try Prospeo first
    try {
      const prospeoResult = await prospeoFindEmail({
        linkedin_url: lead.linkedin_url,
        first_name: lead.first_name,
        last_name: lead.last_name,
        company_name: lead.company_name,
        domain: lead.website,
      });

      if (prospeoResult.email) {
        foundEmail = prospeoResult.email;
        source = 'Prospeo';
        prospeoFound++;
      }
    } catch (error) {
      // Prospeo failed, will try Icypeas
    }

    // Step 2: If Prospeo didn't find email, try Icypeas
    if (!foundEmail) {
      try {
        const icypeasResult = await icypeasFindEmail({
          first_name: lead.first_name,
          last_name: lead.last_name,
          company_name: lead.company_name,
          domain: lead.website,
        });

        if (icypeasResult.email) {
          foundEmail = icypeasResult.email;
          source = 'Icypeas';
          icypeasFound++;
        }
      } catch (error) {
        // Icypeas also failed
      }
    }

    // Step 3: Update lead - always mark as attempted, add email if found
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
      console.log(`  ✓ ${leadName} → ${foundEmail} [${source}]`);
    } else {
      // Mark as attempted even if failed (so we don't retry)
      await updateLead(lead.id!, {
        enrichment_attempted_at: now,
      });
      console.log(`  ✗ ${leadName} - no email found (marked as attempted)`);
    }

    // Rate limiting
    await new Promise(resolve => setTimeout(resolve, 300));
  }

  console.log(`\n  Summary:`);
  console.log(`    Enriched: ${enriched}/${leads.length} leads`);
  console.log(`    Prospeo:  ${prospeoFound} found`);
  console.log(`    Icypeas:  ${icypeasFound} found`);
  return enriched;
}

async function runVerify(limit: number): Promise<number> {
  console.log('\n✅ VERIFY: Validating email addresses...');

  const leads = await getLeadsForVerification(limit);
  if (leads.length === 0) {
    console.log('  No leads need verification');
    return 0;
  }

  console.log(`  Found ${leads.length} leads to verify`);
  let verified = 0;

  for (const lead of leads) {
    try {
      const result = await verifyEmail(lead.email!);

      await updateLead(lead.id!, {
        email_verified: result.is_valid,
        verified_at: new Date().toISOString(),
      });

      if (result.is_valid) {
        verified++;
        const details = result.certainty ? ` (${result.certainty}${result.mxProvider ? `, ${result.mxProvider}` : ''})` : '';
        console.log(`  ✓ ${lead.email} - ${result.status}${details}`);
      } else {
        const errorInfo = result.error ? ` - ${result.error}` : '';
        console.log(`  ✗ ${lead.email} - ${result.status}${errorInfo}`);
      }
    } catch (error) {
      console.log(`  ✗ ${lead.email} - error: ${(error as Error).message}`);
    }

    // Rate limiting
    await new Promise(resolve => setTimeout(resolve, 300));
  }

  console.log(`  Verified ${verified}/${leads.length} leads`);
  return verified;
}

async function runPersonalize(limit: number, test: boolean): Promise<number> {
  console.log('\n🎯 PERSONALIZE: Generating icebreakers...');

  const icebreakerPrompt = getIcebreakerPrompt();

  const leads = await getLeadsForPersonalization(test ? 3 : limit);
  if (leads.length === 0) {
    console.log('  No leads need personalization');
    return 0;
  }

  console.log(`  Found ${leads.length} leads to personalize`);
  console.log(`  Using prompt: "${icebreakerPrompt.substring(0, 100)}..."`);

  if (test) {
    console.log('\n  🧪 TEST MODE - Results will NOT be saved:\n');

    const testResults = await testIcebreakerPrompt(
      icebreakerPrompt,
      leads.map(l => ({ ...l, id: l.id! })),
      3
    );

    for (const result of testResults) {
      console.log(`  ─────────────────────────────────────────`);
      console.log(`  Lead: ${result.lead.first_name} ${result.lead.last_name}`);
      console.log(`  Company: ${result.lead.company_name}`);
      console.log(`  Title: ${result.lead.job_title}`);
      console.log(`  Icebreaker: "${result.icebreaker}"`);
    }

    console.log(`\n  ─────────────────────────────────────────`);
    console.log(`  To run for real, remove --test-icebreaker flag`);
    return testResults.length;
  }

  let personalized = 0;

  for (const lead of leads) {
    try {
      const result = await generateIcebreaker(
        icebreakerPrompt,
        lead,
        lead.id!
      );

      await updateLead(lead.id!, { icebreaker: result.icebreaker });
      personalized++;
      console.log(`  ✓ ${lead.first_name} ${lead.last_name}: "${result.icebreaker.substring(0, 50)}..."`);
    } catch (error) {
      console.log(`  ✗ ${lead.first_name} ${lead.last_name} - error: ${(error as Error).message}`);
    }

    // Rate limiting
    await new Promise(resolve => setTimeout(resolve, 200));
  }

  console.log(`  Personalized ${personalized}/${leads.length} leads`);
  return personalized;
}

async function runPush(limit: number): Promise<number> {
  console.log('\n🚀 PUSH: Sending leads to Instantly...');

  const instantlyCampaignId = getInstantlyCampaignId();

  const leads = await getLeadsForInstantly(limit);
  if (leads.length === 0) {
    console.log('  No leads ready to push');
    return 0;
  }

  console.log(`  Found ${leads.length} leads to push to Instantly`);

  const instantlyLeads = leads.map(lead => ({
    email: lead.email!,
    first_name: lead.first_name,
    last_name: lead.last_name,
    company_name: lead.company_name,
    personalization: lead.icebreaker,
    website: lead.website,
  }));

  const results = await addLeadsToCampaign(
    instantlyCampaignId,
    instantlyLeads
  );

  let pushed = 0;
  for (let i = 0; i < results.length; i++) {
    const result = results[i];
    const lead = leads[i];

    if (result.status === 'success') {
      await updateLead(lead.id!, {
        sent_to_instantly: true,
        sent_to_instantly_at: new Date().toISOString(),
      });
      pushed++;
      console.log(`  ✓ ${lead.email}`);
    } else {
      console.log(`  ✗ ${lead.email} - ${result.error}`);
    }
  }

  console.log(`  Pushed ${pushed}/${leads.length} leads`);
  return pushed;
}

async function main() {
  const { steps, limit, testIcebreaker } = parseArgs();

  console.log(`\n🔄 Processing leads`);
  console.log(`   Steps: ${steps.join(' → ')}`);
  console.log(`   Limit: ${limit} leads per step`);

  if (testIcebreaker) {
    await runPersonalize(limit, true);
    return;
  }

  for (const step of steps) {
    switch (step) {
      case 'enrich':
        await runEnrich(limit);
        break;
      case 'verify':
        await runVerify(limit);
        break;
      case 'personalize':
        await runPersonalize(limit, false);
        break;
      case 'push':
        await runPush(limit);
        break;
    }
  }

  console.log('\n✨ Processing complete!');
}

main().catch(err => {
  console.error('Error:', err.message);
  process.exit(1);
});
