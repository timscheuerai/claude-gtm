// Supabase Edge Function: Verify lead emails using Icypeas
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const ICYPEAS_BASE_URL = 'https://app.icypeas.com/api';

async function verifyEmailWithIcypeas(email: string, apiKey: string): Promise<boolean> {
  const response = await fetch(`${ICYPEAS_BASE_URL}/email-verification`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify({ email }),
  });

  if (!response.ok) return false;

  const data = await response.json();
  // Accept valid and catch-all emails
  return data.status === 'valid' || data.status === 'catch-all';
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

    const icypeasApiKey = Deno.env.get('ICYPEAS_API_KEY');
    if (!icypeasApiKey) {
      return new Response(
        JSON.stringify({ error: 'Missing ICYPEAS_API_KEY' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const { limit = 50 } = await req.json().catch(() => ({}));

    // Get leads with email but not verified
    const { data: leads, error: fetchError } = await supabase
      .from('leads')
      .select('*')
      .not('email', 'is', null)
      .eq('email_verified', false)
      .limit(limit);

    if (fetchError) {
      return new Response(
        JSON.stringify({ error: fetchError.message }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    if (!leads || leads.length === 0) {
      return new Response(
        JSON.stringify({ success: true, verified: 0, message: 'No leads to verify' }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    let verifiedCount = 0;

    for (const lead of leads) {
      try {
        const isValid = await verifyEmailWithIcypeas(lead.email, icypeasApiKey);

        await supabase
          .from('leads')
          .update({
            email_verified: isValid,
            verified_at: new Date().toISOString(),
          })
          .eq('id', lead.id);

        if (isValid) verifiedCount++;

        // Rate limiting
        await new Promise(resolve => setTimeout(resolve, 300));
      } catch (error) {
        console.error(`Failed to verify lead ${lead.id}:`, error);
      }
    }

    return new Response(
      JSON.stringify({
        success: true,
        processed: leads.length,
        verified: verifiedCount,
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
