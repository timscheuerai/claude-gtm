#!/usr/bin/env npx ts-node

/**
 * Watch data/ folder for new CSV files and auto-import them
 *
 * Usage:
 *   npx ts-node scripts/watch.ts
 *
 * How it works:
 *   1. Monitors data/ folder for new .csv files
 *   2. When a new file appears, waits 2 seconds for it to finish writing
 *   3. Auto-detects the CSV mapping and imports leads
 *   4. Moves processed files to data/processed/
 */

import * as fs from 'fs';
import * as path from 'path';
import { parse } from 'csv-parse/sync';
import 'dotenv/config';

import {
  getSupabaseClient,
  getAllCsvMappings,
  Lead,
  CsvMapping,
} from '../lib/supabase';

const DATA_DIR = path.join(__dirname, '..', 'data');
const PROCESSED_DIR = path.join(DATA_DIR, 'processed');

function detectMapping(csvHeaders: string[], mappings: CsvMapping[]): CsvMapping | null {
  const normalizedHeaders = csvHeaders.map(h => h.toLowerCase().trim());

  let bestMatch: CsvMapping | null = null;
  let bestScore = 0;

  for (const mapping of mappings) {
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

  const { data: emailData } = await client
    .from('leads')
    .select('email')
    .not('email', 'is', null);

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

  const { emails: existingEmails, linkedinUrls: existingLinkedinUrls } = await getExistingIdentifiers();

  const newLeads = leads.filter(lead => {
    const email = lead.email?.toLowerCase().trim();
    const linkedinUrl = lead.linkedin_url?.toLowerCase().trim();

    if (email && existingEmails.has(email)) return false;
    if (linkedinUrl && existingLinkedinUrls.has(linkedinUrl)) return false;

    return true;
  });

  if (newLeads.length === 0) return 0;

  const { data, error } = await client
    .from('leads')
    .insert(newLeads)
    .select();

  if (error) throw new Error(`Failed to insert leads: ${error.message}`);
  return data?.length || 0;
}

async function processFile(filePath: string): Promise<void> {
  const fileName = path.basename(filePath);
  console.log(`\n📄 Processing: ${fileName}`);

  try {
    // Read and parse CSV
    const csvContent = fs.readFileSync(filePath, 'utf-8');
    const records = parse(csvContent, {
      columns: true,
      skip_empty_lines: true,
      trim: true,
    });

    if (records.length === 0) {
      console.log(`  ⚠️  Empty file, skipping`);
      return;
    }

    // Get CSV headers and auto-detect mapping
    const csvHeaders = Object.keys(records[0]);
    const allMappings = await getAllCsvMappings();
    const csvMapping = detectMapping(csvHeaders, allMappings);

    if (!csvMapping) {
      console.log(`  ❌ Could not detect mapping for headers: ${csvHeaders.slice(0, 5).join(', ')}...`);
      console.log(`     Available mappings: ${allMappings.map(m => m.name).join(', ')}`);
      return;
    }

    console.log(`  📋 Detected mapping: ${csvMapping.name}`);
    console.log(`  📊 Found ${records.length} rows`);

    // Map CSV rows to leads
    const fieldMappings = csvMapping.field_mappings;
    const leads: Lead[] = [];

    for (const row of records) {
      const lead: Lead = {
        source_file: fileName,
      };

      for (const [sourceField, targetField] of Object.entries(fieldMappings)) {
        const sourceKey = Object.keys(row).find(
          k => k.toLowerCase() === sourceField.toLowerCase()
        );

        if (sourceKey && row[sourceKey]) {
          (lead as any)[targetField] = row[sourceKey].trim();
        }
      }

      if (lead.email || lead.linkedin_url || (lead.first_name && lead.company_name)) {
        leads.push(lead);
      }
    }

    // Insert with deduplication
    const imported = await insertLeadsWithDedupe(leads);
    const skipped = leads.length - imported;

    console.log(`  ✅ Imported: ${imported} new leads`);
    if (skipped > 0) {
      console.log(`  ⏭️  Skipped: ${skipped} duplicates`);
    }

    // Move to processed folder
    const processedPath = path.join(PROCESSED_DIR, `${Date.now()}_${fileName}`);
    fs.renameSync(filePath, processedPath);
    console.log(`  📁 Moved to: processed/${path.basename(processedPath)}`);

  } catch (error) {
    console.log(`  ❌ Error: ${(error as Error).message}`);
  }
}

async function processExistingFiles(): Promise<void> {
  const files = fs.readdirSync(DATA_DIR)
    .filter(f => f.endsWith('.csv'))
    .map(f => path.join(DATA_DIR, f));

  if (files.length > 0) {
    console.log(`Found ${files.length} existing CSV file(s) to process...`);
    for (const file of files) {
      await processFile(file);
    }
  }
}

async function main() {
  // Ensure directories exist
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(PROCESSED_DIR)) {
    fs.mkdirSync(PROCESSED_DIR, { recursive: true });
  }

  console.log(`\n👀 Watching data/ folder for CSV files...`);
  console.log(`   Drop CSV files into: ${DATA_DIR}`);
  console.log(`   Press Ctrl+C to stop\n`);

  // Process any existing files first
  await processExistingFiles();

  // Track files being written (to avoid processing incomplete files)
  const pendingFiles = new Map<string, NodeJS.Timeout>();

  // Watch for new files
  fs.watch(DATA_DIR, async (eventType, filename) => {
    if (!filename || !filename.endsWith('.csv')) return;

    const filePath = path.join(DATA_DIR, filename);

    // Clear any pending timeout for this file
    if (pendingFiles.has(filename)) {
      clearTimeout(pendingFiles.get(filename)!);
    }

    // Wait 2 seconds after last change before processing
    pendingFiles.set(filename, setTimeout(async () => {
      pendingFiles.delete(filename);

      if (!fs.existsSync(filePath)) return;

      await processFile(filePath);
    }, 2000));
  });

  // Keep process running
  process.on('SIGINT', () => {
    console.log('\n\n👋 Stopping watcher...');
    process.exit(0);
  });
}

main().catch(err => {
  console.error('Error:', err.message);
  process.exit(1);
});
