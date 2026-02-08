// OpenAI API wrapper for icebreaker generation

import OpenAI from 'openai';

let openaiClient: OpenAI | null = null;

function getClient(): OpenAI {
  if (!openaiClient) {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) throw new Error('Missing OPENAI_API_KEY');
    openaiClient = new OpenAI({ apiKey });
  }
  return openaiClient;
}

export interface LeadContext {
  first_name?: string;
  last_name?: string;
  company_name?: string;
  job_title?: string;
  website?: string;
  linkedin_url?: string;
}

export interface IcebreakerResult {
  icebreaker: string;
  lead_id: string;
}

/**
 * Generate an icebreaker for a single lead
 * The prompt template can include variables: {first_name}, {last_name}, {company_name}, {job_title}, {website}
 */
export async function generateIcebreaker(
  promptTemplate: string,
  lead: LeadContext,
  leadId: string
): Promise<IcebreakerResult> {
  const client = getClient();

  // Replace template variables with lead data
  const prompt = promptTemplate
    .replace(/{first_name}/g, lead.first_name || '')
    .replace(/{last_name}/g, lead.last_name || '')
    .replace(/{company_name}/g, lead.company_name || '')
    .replace(/{job_title}/g, lead.job_title || '')
    .replace(/{website}/g, lead.website || '')
    .replace(/{linkedin_url}/g, lead.linkedin_url || '');

  const response = await client.chat.completions.create({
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
  });

  const icebreaker = response.choices[0]?.message?.content?.trim() || '';

  return {
    icebreaker,
    lead_id: leadId,
  };
}

/**
 * Generate icebreakers for multiple leads
 */
export async function generateIcebreakersBatch(
  promptTemplate: string,
  leads: Array<LeadContext & { id: string }>
): Promise<IcebreakerResult[]> {
  const results: IcebreakerResult[] = [];

  for (const lead of leads) {
    try {
      const result = await generateIcebreaker(promptTemplate, lead, lead.id);
      results.push(result);
      // Small delay to avoid rate limits
      await new Promise(resolve => setTimeout(resolve, 100));
    } catch (error) {
      console.error(`Failed to generate icebreaker for lead ${lead.id}:`, error);
      results.push({
        icebreaker: '',
        lead_id: lead.id,
      });
    }
  }

  return results;
}

/**
 * Test icebreaker prompt with sample leads and return results for review
 */
export async function testIcebreakerPrompt(
  promptTemplate: string,
  sampleLeads: Array<LeadContext & { id: string }>,
  count: number = 3
): Promise<Array<{ lead: LeadContext; icebreaker: string }>> {
  const leadsToTest = sampleLeads.slice(0, count);
  const results: Array<{ lead: LeadContext; icebreaker: string }> = [];

  for (const lead of leadsToTest) {
    const result = await generateIcebreaker(promptTemplate, lead, lead.id);
    results.push({
      lead,
      icebreaker: result.icebreaker,
    });
  }

  return results;
}
