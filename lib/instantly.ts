// Instantly API wrapper for pushing leads to campaigns
// Docs: https://developer.instantly.ai/

const INSTANTLY_BASE_URL = 'https://api.instantly.ai/api/v1';

export interface InstantlyLead {
  email: string;
  first_name?: string;
  last_name?: string;
  company_name?: string;
  personalization?: string;
  website?: string;
  custom_variables?: Record<string, string>;
}

export interface InstantlyAddLeadResponse {
  status: string;
  lead_id?: string;
  error?: string;
}

function getApiKey(): string {
  const key = process.env.INSTANTLY_API_KEY;
  if (!key) throw new Error('Missing INSTANTLY_API_KEY');
  return key;
}

/**
 * Add a single lead to an Instantly campaign
 */
export async function addLeadToCampaign(
  campaignId: string,
  lead: InstantlyLead
): Promise<InstantlyAddLeadResponse> {
  const apiKey = getApiKey();

  const response = await fetch(`${INSTANTLY_BASE_URL}/lead/add`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      api_key: apiKey,
      campaign_id: campaignId,
      skip_if_in_workspace: true,
      leads: [
        {
          email: lead.email,
          first_name: lead.first_name,
          last_name: lead.last_name,
          company_name: lead.company_name,
          personalization: lead.personalization,
          website: lead.website,
          ...lead.custom_variables,
        },
      ],
    }),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Instantly API error: ${response.status} - ${text}`);
  }

  const data = await response.json();

  return {
    status: data.status || 'success',
    lead_id: data.leads?.[0]?.id,
  };
}

/**
 * Add multiple leads to an Instantly campaign
 */
export async function addLeadsToCampaign(
  campaignId: string,
  leads: InstantlyLead[]
): Promise<InstantlyAddLeadResponse[]> {
  const apiKey = getApiKey();

  // Instantly supports batch of up to 100 leads
  const batchSize = 100;
  const results: InstantlyAddLeadResponse[] = [];

  for (let i = 0; i < leads.length; i += batchSize) {
    const batch = leads.slice(i, i + batchSize);

    const response = await fetch(`${INSTANTLY_BASE_URL}/lead/add`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        api_key: apiKey,
        campaign_id: campaignId,
        skip_if_in_workspace: true,
        leads: batch.map(lead => ({
          email: lead.email,
          first_name: lead.first_name,
          last_name: lead.last_name,
          company_name: lead.company_name,
          personalization: lead.personalization,
          website: lead.website,
          ...lead.custom_variables,
        })),
      }),
    });

    if (!response.ok) {
      const text = await response.text();
      // Log error but continue with other batches
      console.error(`Instantly batch error: ${response.status} - ${text}`);
      for (const lead of batch) {
        results.push({ status: 'error', error: text });
      }
      continue;
    }

    const data = await response.json();

    for (let j = 0; j < batch.length; j++) {
      results.push({
        status: 'success',
        lead_id: data.leads?.[j]?.id,
      });
    }

    // Small delay between batches
    if (i + batchSize < leads.length) {
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  }

  return results;
}

/**
 * List campaigns in the workspace
 */
export async function listCampaigns(): Promise<Array<{ id: string; name: string }>> {
  const apiKey = getApiKey();

  const response = await fetch(`${INSTANTLY_BASE_URL}/campaign/list?api_key=${apiKey}`, {
    method: 'GET',
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Instantly API error: ${response.status} - ${text}`);
  }

  const data = await response.json();

  return data.map((c: { id: string; name: string }) => ({
    id: c.id,
    name: c.name,
  }));
}
