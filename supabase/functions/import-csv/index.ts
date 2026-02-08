// Supabase Edge Function: Import CSV leads with field mapping
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { parse } from 'https://deno.land/std@0.168.0/csv/parse.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    );

    const formData = await req.formData();
    const csvFile = formData.get('file') as File;
    const mappingName = formData.get('mapping') as string;
    const sourceFile = formData.get('source_file') as string || csvFile?.name;

    if (!csvFile || !mappingName) {
      return new Response(
        JSON.stringify({ error: 'Missing required fields: file, mapping' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Get field mapping
    const { data: mapping, error: mappingError } = await supabase
      .from('csv_mappings')
      .select('*')
      .eq('name', mappingName)
      .single();

    if (mappingError || !mapping) {
      return new Response(
        JSON.stringify({ error: `Mapping not found: ${mappingName}` }),
        { status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Parse CSV
    const csvText = await csvFile.text();
    const records = parse(csvText, { skipFirstRow: true, columns: undefined });

    // Get header row to understand column positions
    const lines = csvText.split('\n');
    const headers = lines[0].split(',').map(h => h.trim().replace(/^"|"$/g, ''));

    // Map CSV rows to leads
    const fieldMappings = mapping.field_mappings as Record<string, string>;
    const leads = records.map((row: string[]) => {
      const lead: Record<string, any> = {
        source_file: sourceFile,
      };

      // Apply field mappings
      for (const [sourceField, targetField] of Object.entries(fieldMappings)) {
        const sourceIndex = headers.findIndex(h => h.toLowerCase() === sourceField.toLowerCase());
        if (sourceIndex !== -1 && row[sourceIndex]) {
          lead[targetField] = row[sourceIndex].trim();
        }
      }

      return lead;
    }).filter((lead: Record<string, any>) => lead.email || lead.linkedin_url || lead.company_name);

    // Upsert leads (dedupe by email)
    const { data: insertedLeads, error: insertError } = await supabase
      .from('leads')
      .upsert(leads, { onConflict: 'email', ignoreDuplicates: false })
      .select();

    if (insertError) {
      return new Response(
        JSON.stringify({ error: `Failed to insert leads: ${insertError.message}` }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    return new Response(
      JSON.stringify({
        success: true,
        imported: insertedLeads?.length || 0,
        source_file: sourceFile,
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (error) {
    return new Response(
      JSON.stringify({ error: error.message }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
