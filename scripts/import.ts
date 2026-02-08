#!/usr/bin/env npx ts-node

/**
 * Import CSV leads into Supabase
 *
 * Usage:
 *   npx ts-node scripts/import.ts --file leads.csv
 *   npx ts-node scripts/import.ts --file leads.csv --mapping "Apollo Export"
 *
 * Options:
 *   --file      Path to CSV file
 *   --mapping   (Optional) Name of CSV mapping - auto-detected if not provided
 */

import * as fs from 'fs';
import * as path from 'path';
import { parse } from 'csv-parse/sync';
import 'dotenv/config';

import {
  getSupabaseClient,
  getCsvMapping,
  getAllCsvMappings,
  Lead,
  CsvMapping,
} from '../lib/supabase.js';

function parseArgs(): { file: string; mapping?: string; verified?: boolean; enrichmentSource?: string } {
  const args = process.argv.slice(2);
  const result: Record<string, string> = {};

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith('--')) {
      const key = arg.replace('--', '');
      // Check if this is a flag (no value) or has a value
      const nextArg = args[i + 1];
      if (nextArg && !nextArg.startsWith('--')) {
        result[key] = nextArg;
        i++; // Skip the value
      } else {
        result[key] = 'true'; // Flag without value
      }
    }
  }

  if (!result.file) {
    console.error('Usage: npx ts-node scripts/import.ts --file <path> [--mapping <name>] [--verified] [--enrichment-source <source>]');
    process.exit(1);
  }

  return {
    file: result.file,
    mapping: result.mapping,
    verified: result.verified === 'true',
    enrichmentSource: result['enrichment-source'],
  };
}

// Built-in mappings for common export formats
const BUILTIN_MAPPINGS: CsvMapping[] = [
  {
    name: 'Prospeo Export',
    field_mappings: {
      'First name': 'first_name',
      'Last name': 'last_name',
      'Email': 'email',
      'Person LinkedIn URL': 'linkedin_url',
      'Company name': 'company_name',
      'Company website': 'website',
      'Job title': 'job_title',
    },
  },
];

function detectMapping(csvHeaders: string[], mappings: CsvMapping[]): CsvMapping | null {
  const normalizedHeaders = csvHeaders.map(h => h.toLowerCase().trim());

  // Include built-in mappings
  const allMappings = [...BUILTIN_MAPPINGS, ...mappings];

  let bestMatch: CsvMapping | null = null;
  let bestScore = 0;

  for (const mapping of allMappings) {
    const sourceFields = Object.keys(mapping.field_mappings);
    let matchCount = 0;

    for (const sourceField of sourceFields) {
      if (normalizedHeaders.includes(sourceField.toLowerCase())) {
        matchCount++;
      }
    }

    const score = matchCount / sourceFields.length;

    if (score > bestScore && score >= 0.5) {
      bestScore = score;
      bestMatch = mapping;
    }
  }

  return bestMatch;
}

async function getExistingIdentifiers(): Promise<{ emails: Set<string>; linkedinUrls: Set<string> }> {
  const client = getSupabaseClient();

  // Get all existing emails
  const { data: emailData } = await client
    .from('leads')
    .select('email')
    .not('email', 'is', null);

  // Get all existing LinkedIn URLs
  const { data: linkedinData } = await client
    .from('leads')
    .select('linkedin_url')
    .not('linkedin_url', 'is', null);

  const emails = new Set<string>(
    (emailData || [])
      .map(r => r.email?.toLowerCase().trim())
      .filter(Boolean)
  );

  const linkedinUrls = new Set<string>(
    (linkedinData || [])
      .map(r => r.linkedin_url?.toLowerCase().trim())
      .filter(Boolean)
  );

  return { emails, linkedinUrls };
}

async function insertLeadsWithDedupe(leads: Lead[]): Promise<number> {
  const client = getSupabaseClient();

  // Filter out leads that already exist (by email or linkedin_url)
  const { emails: existingEmails, linkedinUrls: existingLinkedinUrls } = await getExistingIdentifiers();

  const newLeads = leads.filter(lead => {
    const email = lead.email?.toLowerCase().trim();
    const linkedinUrl = lead.linkedin_url?.toLowerCase().trim();

    // Skip if email already exists
    if (email && existingEmails.has(email)) {
      return false;
    }

    // Skip if linkedin_url already exists
    if (linkedinUrl && existingLinkedinUrls.has(linkedinUrl)) {
      return false;
    }

    return true;
  });

  if (newLeads.length === 0) {
    return 0;
  }

  const { data, error } = await client
    .from('leads')
    .insert(newLeads)
    .select();

  if (error) throw new Error(`Failed to insert leads: ${error.message}`);
  return data?.length || 0;
}

async function main() {
  const { file, mapping, verified, enrichmentSource } = parseArgs();

  // Check file exists
  const filePath = path.resolve(file);
  if (!fs.existsSync(filePath)) {
    console.error(`File not found: ${filePath}`);
    process.exit(1);
  }

  // Read and parse CSV
  const csvContent = fs.readFileSync(filePath, 'utf-8');
  const records = parse(csvContent, {
    columns: true,
    skip_empty_lines: true,
    trim: true,
  });

  if (records.length === 0) {
    console.error('CSV file is empty');
    process.exit(1);
  }

  // Get CSV headers from first record
  const csvHeaders = Object.keys(records[0]);

  // Get or auto-detect mapping
  let csvMapping: CsvMapping | null = null;

  if (mapping) {
    // Explicit mapping provided
    csvMapping = await getCsvMapping(mapping);
    if (!csvMapping) {
      console.error(`CSV mapping not found: ${mapping}`);
      process.exit(1);
    }
    console.log(`Using mapping: ${mapping}`);
  } else {
    // Auto-detect mapping (includes built-in mappings)
    const dbMappings = await getAllCsvMappings();

    csvMapping = detectMapping(csvHeaders, dbMappings);

    if (!csvMapping) {
      console.error('Could not auto-detect CSV mapping.');
      console.log('\nYour CSV headers:', csvHeaders.join(', '));
      console.log('\nAvailable mappings:');
      for (const m of BUILTIN_MAPPINGS) {
        console.log(`  - ${m.name} (built-in): ${Object.keys(m.field_mappings).join(', ')}`);
      }
      for (const m of dbMappings) {
        console.log(`  - ${m.name}: ${Object.keys(m.field_mappings).join(', ')}`);
      }
      console.log('\nEither use --mapping <name> or create a matching mapping in Supabase.');
      process.exit(1);
    }

    console.log(`Auto-detected mapping: ${csvMapping.name}`);
  }

  console.log(`Importing ${file}...`);
  console.log(`Found ${records.length} rows in CSV`);
  if (verified) {
    console.log(`Setting email_verified = true for leads with email`);
  }
  if (enrichmentSource) {
    console.log(`Setting enrichment_source = "${enrichmentSource}"`);
  }

  // Map CSV rows to leads using field mappings
  const fieldMappings = csvMapping.field_mappings;
  const leads: Lead[] = [];

  for (const row of records) {
    const lead: Lead = {
      source_file: path.basename(filePath),
    };

    // Apply field mappings
    for (const [sourceField, targetField] of Object.entries(fieldMappings)) {
      // Find the source field (case-insensitive)
      const sourceKey = Object.keys(row).find(
        k => k.toLowerCase() === sourceField.toLowerCase()
      );

      if (sourceKey && row[sourceKey]) {
        (lead as any)[targetField] = row[sourceKey].trim();
      }
    }

    // Apply verified and enrichment source flags
    if (verified && lead.email) {
      lead.email_verified = true;
      lead.verified_at = new Date().toISOString();
    }
    if (enrichmentSource) {
      lead.enrichment_source = enrichmentSource;
      lead.enrichment_attempted_at = new Date().toISOString();
    }

    // Only include leads with email or enough info to enrich
    if (lead.email || lead.linkedin_url || (lead.first_name && lead.company_name)) {
      leads.push(lead);
    }
  }

  console.log(`Mapped ${leads.length} valid leads`);

  if (leads.length === 0) {
    console.log('No valid leads to import. Check your CSV and field mappings.');
    process.exit(0);
  }

  // Insert leads with deduplication
  const imported = await insertLeadsWithDedupe(leads);
  const skipped = leads.length - imported;

  console.log(`\nDone!`);
  console.log(`  Imported: ${imported} new leads`);
  if (skipped > 0) {
    console.log(`  Skipped: ${skipped} duplicates (email or LinkedIn URL already exists)`);
  }
}

main().catch(err => {
  console.error('Error:', err.message);
  process.exit(1);
});
