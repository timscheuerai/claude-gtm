// Supabase Edge Function: Push verified leads to Instantly campaign
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const INSTANTLY_BASE_URL = 'https://api.instantly.ai/api/v1';

async function pushLeadsToInstantly(
  campaignId: string,
  leads: any[],
  apiKey: string
): Promise<{ success: boolean; error?: string }> {
  const response = await fetch(`${INSTANTLY_BASE_URL}/lead/add`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      api_key: apiKey,
      campaign_id: campaignId,
      skip_if_in_workspace: true,
      leads: leads.map(lead => ({
        email: lead.email,
        first_name: lead.first_name,
        last_name: lead.last_name,
        company_name: lead.company_name,
        personalization: lead.icebreaker,
        website: lead.website,
      })),
    }),
  });

  if (!response.ok) {
    const text = await response.text();
    return { success: false, error: text };
  }

  return { success: true };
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

    const instantlyApiKey = Deno.env.get('INSTANTLY_API_KEY');
    if (!instantlyApiKey) {
      return new Response(
        JSON.stringify({ error: 'Missing INSTANTLY_API_KEY' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const instantlyCampaignId = Deno.env.get('INSTANTLY_CAMPAIGN_ID');
    if (!instantlyCampaignId) {
      return new Response(
        JSON.stringify({ error: 'Missing INSTANTLY_CAMPAIGN_ID environment variable' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const { limit = 50 } = await req.json().catch(() => ({}));

    // Get leads ready to push
    const { data: leads, error: fetchError } = await supabase
      .from('leads')
      .select('*')
      .eq('email_verified', true)
      .not('icebreaker', 'is', null)
      .eq('sent_to_instantly', false)
      .limit(limit);

    if (fetchError) {
      return new Response(
        JSON.stringify({ error: fetchError.message }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    if (!leads || leads.length === 0) {
      return new Response(
        JSON.stringify({ success: true, pushed: 0, message: 'No leads to push' }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Push to Instantly in batches of 100
    const batchSize = 100;
    let pushedCount = 0;

    for (let i = 0; i < leads.length; i += batchSize) {
      const batch = leads.slice(i, i + batchSize);

      const result = await pushLeadsToInstantly(
        instantlyCampaignId,
        batch,
        instantlyApiKey
      );

      if (result.success) {
        // Update leads as sent
        const ids = batch.map(l => l.id);
        await supabase
          .from('leads')
          .update({
            sent_to_instantly: true,
            sent_to_instantly_at: new Date().toISOString(),
          })
          .in('id', ids);

        pushedCount += batch.length;
      } else {
        console.error(`Failed to push batch: ${result.error}`);
      }

      // Rate limiting between batches
      if (i + batchSize < leads.length) {
        await new Promise(resolve => setTimeout(resolve, 500));
      }
    }

    return new Response(
      JSON.stringify({
        success: true,
        processed: leads.length,
        pushed: pushedCount,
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
