// Supabase Edge Function: Generate icebreakers for leads using OpenAI
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

async function generateIcebreaker(
  promptTemplate: string,
  lead: any,
  openaiApiKey: string
): Promise<string> {
  // Replace template variables
  const prompt = promptTemplate
    .replace(/{first_name}/g, lead.first_name || '')
    .replace(/{last_name}/g, lead.last_name || '')
    .replace(/{company_name}/g, lead.company_name || '')
    .replace(/{job_title}/g, lead.job_title || '')
    .replace(/{website}/g, lead.website || '')
    .replace(/{linkedin_url}/g, lead.linkedin_url || '');

  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${openaiApiKey}`,
    },
    body: JSON.stringify({
      model: 'gpt-4o-mini',
      messages: [
        {
          role: 'system',
          content: 'You are a helpful assistant that generates personalized email icebreakers. Keep responses concise (1-2 sentences max). Be natural and not salesy.',
        },
        {
          role: 'user',
          content: prompt,
        },
      ],
      max_tokens: 150,
      temperature: 0.7,
    }),
  });

  if (!response.ok) {
    throw new Error(`OpenAI API error: ${response.status}`);
  }

  const data = await response.json();
  return data.choices?.[0]?.message?.content?.trim() || '';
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

    const openaiApiKey = Deno.env.get('OPENAI_API_KEY');
    if (!openaiApiKey) {
      return new Response(
        JSON.stringify({ error: 'Missing OPENAI_API_KEY' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const icebreakerPrompt = Deno.env.get('ICEBREAKER_PROMPT');
    if (!icebreakerPrompt) {
      return new Response(
        JSON.stringify({ error: 'Missing ICEBREAKER_PROMPT environment variable' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const { limit = 50, test = false } = await req.json().catch(() => ({}));

    // If test mode, only get 3 leads and return results without saving
    const actualLimit = test ? 3 : limit;

    // Get leads ready for personalization
    const { data: leads, error: fetchError } = await supabase
      .from('leads')
      .select('*')
      .eq('email_verified', true)
      .is('icebreaker', null)
      .limit(actualLimit);

    if (fetchError) {
      return new Response(
        JSON.stringify({ error: fetchError.message }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    if (!leads || leads.length === 0) {
      return new Response(
        JSON.stringify({ success: true, personalized: 0, message: 'No leads to personalize' }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const results: Array<{ lead: any; icebreaker: string }> = [];
    let personalizedCount = 0;

    for (const lead of leads) {
      try {
        const icebreaker = await generateIcebreaker(
          icebreakerPrompt,
          lead,
          openaiApiKey
        );

        if (test) {
          // Test mode: collect results without saving
          results.push({
            lead: {
              first_name: lead.first_name,
              last_name: lead.last_name,
              company_name: lead.company_name,
              job_title: lead.job_title,
              email: lead.email,
            },
            icebreaker,
          });
        } else {
          // Normal mode: save to database
          await supabase
            .from('leads')
            .update({ icebreaker })
            .eq('id', lead.id);
        }

        personalizedCount++;

        // Rate limiting
        await new Promise(resolve => setTimeout(resolve, 200));
      } catch (error) {
        console.error(`Failed to personalize lead ${lead.id}:`, error);
      }
    }

    if (test) {
      return new Response(
        JSON.stringify({
          success: true,
          test: true,
          prompt_used: icebreakerPrompt,
          samples: results,
        }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    return new Response(
      JSON.stringify({
        success: true,
        processed: leads.length,
        personalized: personalizedCount,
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
