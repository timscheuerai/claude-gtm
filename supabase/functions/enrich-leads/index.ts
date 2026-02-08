// Supabase Edge Function: Enrich leads without email using Prospeo → Icypeas waterfall
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const PROSPEO_BASE_URL = 'https://api.prospeo.io';
const ICYPEAS_BASE_URL = 'https://app.icypeas.com/api';

// Polling config for Icypeas
const MAX_POLL_ATTEMPTS = 30;
const POLL_INTERVAL_MS = 2000;

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function findEmailWithProspeo(lead: any, apiKey: string): Promise<string | null> {
  const endpoint = lead.linkedin_url ? '/linkedin-email-finder' : '/email-finder';

  const body = lead.linkedin_url
    ? { url: lead.linkedin_url }
    : {
        first_name: lead.first_name,
        last_name: lead.last_name,
        company: lead.website || lead.company_name,
      };

  const response = await fetch(`${PROSPEO_BASE_URL}${endpoint}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-KEY': apiKey,
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) return null;

  const data = await response.json();
  return data.email || null;
}

async function findEmailWithIcypeas(lead: any, apiKey: string): Promise<string | null> {
  // Need first_name, last_name, and company/domain
  if (!lead.first_name || !lead.last_name || (!lead.company_name && !lead.website)) {
    return null;
  }

  // Step 1: Submit finder request (email-search endpoint)
  const submitResponse = await fetch(`${ICYPEAS_BASE_URL}/email-search`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': apiKey,
    },
    body: JSON.stringify({
      firstname: lead.first_name,
      lastname: lead.last_name,
      domainOrCompany: lead.website || lead.company_name,
    }),
  });

  if (!submitResponse.ok) return null;

  const submitData = await submitResponse.json();
  if (!submitData.success || !submitData.item?._id) return null;

  const searchId = submitData.item._id;

  // Step 2: Poll for results
  for (let attempt = 0; attempt < MAX_POLL_ATTEMPTS; attempt++) {
    const pollResponse = await fetch(`${ICYPEAS_BASE_URL}/bulk-single-searchs/read`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': apiKey,
      },
      body: JSON.stringify({ id: searchId }),
    });

    if (!pollResponse.ok) return null;

    const pollData = await pollResponse.json();

    // Email finder uses 'items' array, not 'item'
    const item = pollData.items?.[0] || pollData.item;
    const status = item?.status;

    if (status === 'DEBITED' || status === 'FOUND') {
      // Email is in results.emails for email finder
      const emailData = item?.results?.emails?.[0] || item?.emails?.[0];
      return emailData?.email || null;
    }

    if (status === 'NOT_FOUND') {
      return null;
    }

    // Still processing
    await sleep(POLL_INTERVAL_MS);
  }

  return null;
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    );

    const prospeoApiKey = Deno.env.get('PROSPEO_API_KEY');
    const icypeasApiKey = Deno.env.get('ICYPEAS_API_KEY');

    if (!prospeoApiKey && !icypeasApiKey) {
      return new Response(
        JSON.stringify({ error: 'Missing PROSPEO_API_KEY and ICYPEAS_API_KEY' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const { limit = 50 } = await req.json().catch(() => ({}));

    // Get leads without email that haven't been attempted yet
    const { data: leads, error: fetchError } = await supabase
      .from('leads')
      .select('*')
      .is('email', null)
      .is('enrichment_attempted_at', null)
      .limit(limit);

    if (fetchError) {
      return new Response(
        JSON.stringify({ error: fetchError.message }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    if (!leads || leads.length === 0) {
      return new Response(
        JSON.stringify({ success: true, enriched: 0, message: 'No leads to enrich' }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    let enrichedCount = 0;
    let prospeoCount = 0;
    let icypeasCount = 0;

    for (const lead of leads) {
      let foundEmail: string | null = null;
      let source = '';

      // Step 1: Try Prospeo first
      if (prospeoApiKey) {
        try {
          foundEmail = await findEmailWithProspeo(lead, prospeoApiKey);
          if (foundEmail) {
            source = 'prospeo';
            prospeoCount++;
          }
        } catch (error) {
          console.error(`Prospeo error for lead ${lead.id}:`, error);
        }
      }

      // Step 2: If Prospeo didn't find email, try Icypeas
      if (!foundEmail && icypeasApiKey) {
        try {
          foundEmail = await findEmailWithIcypeas(lead, icypeasApiKey);
          if (foundEmail) {
            source = 'icypeas';
            icypeasCount++;
          }
        } catch (error) {
          console.error(`Icypeas error for lead ${lead.id}:`, error);
        }
      }

      // Step 3: Update lead - always mark as attempted
      const now = new Date().toISOString();
      if (foundEmail) {
        await supabase
          .from('leads')
          .update({
            email: foundEmail,
            email_verified: true,
            verified_at: now,
            enrichment_attempted_at: now,
            enrichment_source: source,
          })
          .eq('id', lead.id);
        enrichedCount++;
      } else {
        // Mark as attempted even if failed
        await supabase
          .from('leads')
          .update({
            enrichment_attempted_at: now,
          })
          .eq('id', lead.id);
      }

      // Rate limiting
      await new Promise(resolve => setTimeout(resolve, 300));
    }

    return new Response(
      JSON.stringify({
        success: true,
        processed: leads.length,
        enriched: enrichedCount,
        sources: {
          prospeo: prospeoCount,
          icypeas: icypeasCount,
        },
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
