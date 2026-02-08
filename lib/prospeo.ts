// Prospeo API wrapper for email enrichment
// Docs: https://prospeo.io/api

const PROSPEO_BASE_URL = 'https://api.prospeo.io';

export interface ProspeoEmailFinderRequest {
  first_name?: string;
  last_name?: string;
  company_name?: string;
  domain?: string;
  linkedin_url?: string;
}

export interface ProspeoEmailFinderResponse {
  email?: string;
  confidence?: number;
  first_name?: string;
  last_name?: string;
  error?: string;
}

function getApiKey(): string {
  const key = process.env.PROSPEO_API_KEY;
  if (!key) throw new Error('Missing PROSPEO_API_KEY');
  return key;
}

export async function findEmail(params: ProspeoEmailFinderRequest): Promise<ProspeoEmailFinderResponse> {
  const apiKey = getApiKey();

  // Use LinkedIn email finder if URL provided, otherwise use domain email finder
  const endpoint = params.linkedin_url
    ? '/linkedin-email-finder'
    : '/email-finder';

  const body = params.linkedin_url
    ? { url: params.linkedin_url }
    : {
        first_name: params.first_name,
        last_name: params.last_name,
        company: params.domain || params.company_name,
      };

  const response = await fetch(`${PROSPEO_BASE_URL}${endpoint}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-KEY': apiKey,
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Prospeo API error: ${response.status} - ${text}`);
  }

  const data = await response.json();

  if (data.error === true || (typeof data.error === 'string' && data.error)) {
    return { error: data.error };
  }

  // Prospeo returns email in response.email.email for LinkedIn finder
  // or response.email for domain finder
  const emailData = data.response?.email || data.email;
  const email = typeof emailData === 'object' ? emailData.email : emailData;

  return {
    email: email || undefined,
    confidence: emailData?.email_status || data.confidence,
    first_name: data.response?.first_name || data.first_name,
    last_name: data.response?.last_name || data.last_name,
  };
}

export async function findEmailBatch(requests: ProspeoEmailFinderRequest[]): Promise<ProspeoEmailFinderResponse[]> {
  // Process sequentially to respect rate limits
  const results: ProspeoEmailFinderResponse[] = [];

  for (const req of requests) {
    try {
      const result = await findEmail(req);
      results.push(result);
      // Small delay to avoid rate limits
      await new Promise(resolve => setTimeout(resolve, 200));
    } catch (error) {
      results.push({ error: error instanceof Error ? error.message : 'Unknown error' });
    }
  }

  return results;
}

// ============================================
// Bulk Enrich Person API (up to 50 per request)
// Docs: https://prospeo.io/api-docs/bulk-enrich-person
// ============================================

export interface ProspeoBulkEnrichRequest {
  identifier: string;  // Lead ID for correlating results
  first_name?: string;
  last_name?: string;
  full_name?: string;
  linkedin_url?: string;
  email?: string;
  company_name?: string;
  company_website?: string;
}

export interface ProspeoBulkEnrichResponse {
  identifier: string;
  email?: string;
  email_status?: 'verified' | 'catch_all' | 'unknown';
  first_name?: string;
  last_name?: string;
  job_title?: string;
  linkedin_url?: string;
  company_name?: string;
  company_website?: string;
  error?: string;
}

interface ProspeoBulkApiResponse {
  error: boolean;
  error_code?: string;
  total_cost: number;
  message?: string;
  matched?: Array<{
    identifier: string;
    person: {
      email?: { email: string; status: string };
      first_name?: string;
      last_name?: string;
      current_job_title?: string;
      linkedin_url?: string;
    };
    company?: {
      name?: string;
      website?: string;
    };
  }>;
  not_matched?: string[];
  invalid_datapoints?: string[];
}

export interface BulkEnrichOptions {
  only_verified_email?: boolean;
  enrich_mobile?: boolean;
}

/**
 * Bulk enrich up to 50 persons in a single API call
 * Returns pre-verified emails when found
 */
export async function bulkEnrichPersons(
  requests: ProspeoBulkEnrichRequest[],
  options: BulkEnrichOptions = {}
): Promise<ProspeoBulkEnrichResponse[]> {
  const apiKey = getApiKey();

  if (requests.length === 0) {
    return [];
  }

  if (requests.length > 50) {
    throw new Error('Prospeo bulk API supports max 50 persons per request');
  }

  // Build data array for bulk API (API expects 'data' not 'datapoints')
  const data = requests.map(req => {
    const datapoint: Record<string, string> = {
      identifier: req.identifier,
    };

    if (req.linkedin_url) {
      datapoint.linkedin_url = req.linkedin_url;
    }
    if (req.first_name) {
      datapoint.first_name = req.first_name;
    }
    if (req.last_name) {
      datapoint.last_name = req.last_name;
    }
    if (req.full_name) {
      datapoint.full_name = req.full_name;
    }
    if (req.company_name) {
      datapoint.company_name = req.company_name;
    }
    if (req.company_website) {
      datapoint.company_website = req.company_website;
    }

    return datapoint;
  });

  const body = {
    data,
    only_verified_email: options.only_verified_email ?? true,  // Default to verified only
    enrich_mobile: options.enrich_mobile ?? false,
  };

  const response = await fetch(`${PROSPEO_BASE_URL}/bulk-enrich-person`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-KEY': apiKey,
    },
    body: JSON.stringify(body),
  });

  // Handle non-ok responses
  if (!response.ok) {
    const text = await response.text();
    
    // NO_MATCH is a valid response - means no leads matched, not an error
    // Return all leads as "not matched" instead of throwing
    try {
      const errorData = JSON.parse(text);
      if (errorData.error_code === 'NO_MATCH') {
        return requests.map(req => ({
          identifier: req.identifier,
          error: 'Not matched - no email found',
        }));
      }
    } catch {
      // Not JSON, throw original error
    }
    
    throw new Error(`Prospeo bulk API error: ${response.status} - ${text}`);
  }

  const responseData: ProspeoBulkApiResponse = await response.json();

  if (responseData.error) {
    // Also handle NO_MATCH in the response body
    if (responseData.error_code === 'NO_MATCH') {
      return requests.map(req => ({
        identifier: req.identifier,
        error: 'Not matched - no email found',
      }));
    }
    throw new Error(`Prospeo bulk API failed: ${responseData.message || 'Unknown error'}`);
  }

  // Build results map by identifier
  const resultsMap = new Map<string, ProspeoBulkEnrichResponse>();

  // Process matched results
  if (responseData.matched) {
    for (const match of responseData.matched) {
      const emailData = match.person?.email;
      resultsMap.set(match.identifier, {
        identifier: match.identifier,
        email: emailData?.email,
        email_status: emailData?.status as 'verified' | 'catch_all' | 'unknown',
        first_name: match.person?.first_name,
        last_name: match.person?.last_name,
        job_title: match.person?.current_job_title,
        linkedin_url: match.person?.linkedin_url,
        company_name: match.company?.name,
        company_website: match.company?.website,
      });
    }
  }

  // Process not_matched
  if (responseData.not_matched) {
    for (const identifier of responseData.not_matched) {
      resultsMap.set(identifier, {
        identifier,
        error: 'Not matched - insufficient data to find person',
      });
    }
  }

  // Process invalid_datapoints
  if (responseData.invalid_datapoints) {
    for (const identifier of responseData.invalid_datapoints) {
      resultsMap.set(identifier, {
        identifier,
        error: 'Invalid datapoint - data format error',
      });
    }
  }

  // Return results in original order
  return requests.map(req =>
    resultsMap.get(req.identifier) || {
      identifier: req.identifier,
      error: 'No result returned',
    }
  );
}
