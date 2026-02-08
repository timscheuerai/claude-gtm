import { createClient, SupabaseClient } from '@supabase/supabase-js';

export interface Lead {
  id?: string;
  email?: string;
  first_name?: string;
  last_name?: string;
  company_name?: string;
  job_title?: string;
  linkedin_url?: string;
  website?: string;
  email_verified?: boolean;
  verified_at?: string;
  enrichment_attempted_at?: string;
  enrichment_source?: string;
  icebreaker?: string;
  sent_to_instantly?: boolean;
  sent_to_instantly_at?: string;
  source_file?: string;
  created_at?: string;
}

export interface CsvMapping {
  id?: string;
  name: string;
  field_mappings: Record<string, string>;
  created_at?: string;
}

let supabase: SupabaseClient | null = null;

export function getSupabaseClient(): SupabaseClient {
  if (!supabase) {
    const url = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_KEY;

    if (!url || !key) {
      throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_KEY');
    }

    supabase = createClient(url, key);
  }
  return supabase;
}

// Lead operations
export async function insertLeads(leads: Lead[]): Promise<Lead[]> {
  const client = getSupabaseClient();
  const { data, error } = await client
    .from('leads')
    .insert(leads)
    .select();

  if (error) throw new Error(`Failed to insert leads: ${error.message}`);
  return data || [];
}

export async function getLeadsForEnrichment(limit = 50): Promise<Lead[]> {
  const client = getSupabaseClient();
  const { data, error } = await client
    .from('leads')
    .select('*')
    .is('email', null)
    .is('enrichment_attempted_at', null)  // Only get leads not yet attempted
    .limit(limit);

  if (error) throw new Error(`Failed to get leads for enrichment: ${error.message}`);
  return data || [];
}

export async function getLeadsForVerification(limit = 50): Promise<Lead[]> {
  const client = getSupabaseClient();
  const { data, error } = await client
    .from('leads')
    .select('*')
    .not('email', 'is', null)
    .eq('email_verified', false)
    .limit(limit);

  if (error) throw new Error(`Failed to get leads for verification: ${error.message}`);
  return data || [];
}

export async function getLeadsForPersonalization(limit = 50): Promise<Lead[]> {
  const client = getSupabaseClient();
  const { data, error } = await client
    .from('leads')
    .select('*')
    .eq('email_verified', true)
    .is('icebreaker', null)
    .limit(limit);

  if (error) throw new Error(`Failed to get leads for personalization: ${error.message}`);
  return data || [];
}

export async function getLeadsForInstantly(limit = 50): Promise<Lead[]> {
  const client = getSupabaseClient();
  const { data, error } = await client
    .from('leads')
    .select('*')
    .eq('email_verified', true)
    .not('icebreaker', 'is', null)
    .eq('sent_to_instantly', false)
    .limit(limit);

  if (error) throw new Error(`Failed to get leads for Instantly: ${error.message}`);
  return data || [];
}

export async function updateLead(id: string, updates: Partial<Lead>): Promise<void> {
  const client = getSupabaseClient();
  const { error } = await client
    .from('leads')
    .update(updates)
    .eq('id', id);

  if (error) throw new Error(`Failed to update lead ${id}: ${error.message}`);
}

export async function updateLeads(ids: string[], updates: Partial<Lead>): Promise<void> {
  const client = getSupabaseClient();
  const { error } = await client
    .from('leads')
    .update(updates)
    .in('id', ids);

  if (error) throw new Error(`Failed to update leads: ${error.message}`);
}

// CSV Mapping operations
export async function getCsvMapping(name: string): Promise<CsvMapping | null> {
  const client = getSupabaseClient();
  const { data, error } = await client
    .from('csv_mappings')
    .select('*')
    .eq('name', name)
    .single();

  if (error && error.code !== 'PGRST116') {
    throw new Error(`Failed to get CSV mapping: ${error.message}`);
  }
  return data;
}

export async function createCsvMapping(mapping: CsvMapping): Promise<CsvMapping> {
  const client = getSupabaseClient();
  const { data, error } = await client
    .from('csv_mappings')
    .insert(mapping)
    .select()
    .single();

  if (error) throw new Error(`Failed to create CSV mapping: ${error.message}`);
  return data;
}

export async function getAllCsvMappings(): Promise<CsvMapping[]> {
  const client = getSupabaseClient();
  const { data, error } = await client
    .from('csv_mappings')
    .select('*');

  if (error) throw new Error(`Failed to get CSV mappings: ${error.message}`);
  return data || [];
}

// ============================================
// Smart Verification Queries (for Trigger.dev)
// Only CSV-imported leads need verification
// Enriched leads are pre-verified by Prospeo/Icypeas
// ============================================

/**
 * Get leads that need verification (CSV-imported only)
 * Leads enriched by Prospeo/Icypeas are already verified
 */
export async function getLeadsForVerificationCsvOnly(limit = 50): Promise<Lead[]> {
  const client = getSupabaseClient();
  const { data, error } = await client
    .from('leads')
    .select('*')
    .not('email', 'is', null)
    .eq('email_verified', false)
    .is('enrichment_source', null)  // Only CSV-imported (no enrichment source)
    .limit(limit);

  if (error) throw new Error(`Failed to get leads for CSV verification: ${error.message}`);
  return data || [];
}

/**
 * Count leads that need enrichment
 */
export async function countLeadsNeedingEnrichment(): Promise<number> {
  const client = getSupabaseClient();
  const { count, error } = await client
    .from('leads')
    .select('*', { count: 'exact', head: true })
    .is('email', null)
    .is('enrichment_attempted_at', null);

  if (error) throw new Error(`Failed to count leads for enrichment: ${error.message}`);
  return count || 0;
}

/**
 * Count leads that need verification (CSV-imported only)
 */
export async function countLeadsNeedingVerification(): Promise<number> {
  const client = getSupabaseClient();
  const { count, error } = await client
    .from('leads')
    .select('*', { count: 'exact', head: true })
    .not('email', 'is', null)
    .eq('email_verified', false)
    .is('enrichment_source', null);

  if (error) throw new Error(`Failed to count leads for verification: ${error.message}`);
  return count || 0;
}

// ============================================
// Batch Update Operations (for Trigger.dev)
// ============================================

export interface EnrichmentBatchUpdate {
  id: string;
  email?: string;
  email_verified: boolean;
  verified_at?: string;
  enrichment_attempted_at: string;
  enrichment_source?: string;
}

export interface VerificationBatchUpdate {
  id: string;
  email_verified: boolean;
  verified_at: string;
}

/**
 * Batch update leads after enrichment
 * Handles both successful enrichments and failed attempts
 */
export async function updateLeadsEnrichmentBatch(
  results: EnrichmentBatchUpdate[]
): Promise<void> {
  const client = getSupabaseClient();

  // Process sequentially to avoid connection issues
  for (const result of results) {
    const updates: Partial<Lead> = {
      enrichment_attempted_at: result.enrichment_attempted_at,
    };

    if (result.email) {
      updates.email = result.email;
      updates.email_verified = result.email_verified;
      updates.verified_at = result.verified_at;
      updates.enrichment_source = result.enrichment_source;
    }

    try {
      const { error } = await client
        .from('leads')
        .update(updates)
        .eq('id', result.id);

      if (error) {
        console.error(`Failed to update lead ${result.id}: ${error.message}`);
      }
    } catch (err) {
      console.error(`Failed to update lead ${result.id}: ${err}`);
    }
  }
}

/**
 * Batch update leads after verification
 */
export async function updateLeadsVerificationBatch(
  results: VerificationBatchUpdate[]
): Promise<void> {
  const client = getSupabaseClient();

  // Process sequentially to avoid connection issues
  for (const result of results) {
    try {
      const { error } = await client
        .from('leads')
        .update({
          email_verified: result.email_verified,
          verified_at: result.verified_at,
        })
        .eq('id', result.id);

      if (error) {
        console.error(`Failed to update lead ${result.id}: ${error.message}`);
      }
    } catch (err) {
      console.error(`Failed to update lead ${result.id}: ${err}`);
    }
  }
}

/**
 * Get leads for enrichment with offset (for pagination)
 */
export async function getLeadsForEnrichmentBatch(
  limit: number,
  offset: number = 0
): Promise<Lead[]> {
  const client = getSupabaseClient();
  const { data, error } = await client
    .from('leads')
    .select('*')
    .is('email', null)
    .is('enrichment_attempted_at', null)
    .range(offset, offset + limit - 1);

  if (error) throw new Error(`Failed to get leads for enrichment: ${error.message}`);
  return data || [];
}
