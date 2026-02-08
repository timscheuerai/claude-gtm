// Icypeas API wrapper for email verification
// Docs: https://api-doc.icypeas.com/

const ICYPEAS_BASE_URL = 'https://app.icypeas.com/api';

// Polling config
const MAX_POLL_ATTEMPTS = 30;
const POLL_INTERVAL_MS = 2000;

export interface IcypeasVerificationResponse {
  email: string;
  status: 'valid' | 'invalid' | 'risky' | 'unknown';
  is_valid: boolean;
  certainty?: string;
  mxProvider?: string;
  error?: string;
}

function getApiKey(): string {
  const key = process.env.ICYPEAS_API_KEY;
  if (!key) throw new Error('Missing ICYPEAS_API_KEY');
  return key;
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Submit an email verification request
 * Returns the search ID to poll for results
 */
async function submitVerification(email: string): Promise<string> {
  const apiKey = getApiKey();

  const response = await fetch(`${ICYPEAS_BASE_URL}/email-verification`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': apiKey,
    },
    body: JSON.stringify({ email }),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Icypeas submit error: ${response.status} - ${text}`);
  }

  const data = await response.json();

  if (!data.success || !data.item?._id) {
    throw new Error(`Icypeas submit failed: ${JSON.stringify(data)}`);
  }

  return data.item._id;
}

/**
 * Poll for verification results
 * Returns the result when status is DEBITED/FOUND
 */
async function pollForResults(searchId: string): Promise<any> {
  const apiKey = getApiKey();

  for (let attempt = 0; attempt < MAX_POLL_ATTEMPTS; attempt++) {
    const response = await fetch(`${ICYPEAS_BASE_URL}/bulk-single-searchs/read`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': apiKey,
      },
      body: JSON.stringify({ id: searchId }),
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Icypeas poll error: ${response.status} - ${text}`);
    }

    const data = await response.json();

    // Check status - can be in item.status or top-level status
    const status = data.item?.status || data.status;

    // DEBITED or FOUND means complete
    if (status === 'DEBITED' || status === 'FOUND') {
      return data.item || data;
    }

    // Still processing
    if (status === 'NONE' || status === 'SCHEDULED' || status === 'IN_PROGRESS') {
      await sleep(POLL_INTERVAL_MS);
      continue;
    }

    // NOT_FOUND means email doesn't exist
    if (status === 'NOT_FOUND') {
      return { status: 'NOT_FOUND', emails: [] };
    }

    throw new Error(`Icypeas unexpected status: ${status}`);
  }

  throw new Error('Icypeas verification timed out');
}

/**
 * Parse the verification result
 *
 * API Response format:
 * {
 *   "emails": [{ "email": "...", "certainty": "ultra_sure", "mxRecords": ["google.com"], "mxProvider": "google" }],
 *   "status": "FOUND",
 *   "success": true
 * }
 */
function parseVerificationResult(email: string, result: any): IcypeasVerificationResponse {
  const status = result.status;
  const emailData = result.emails?.[0];

  // Email not found or invalid
  if (status === 'NOT_FOUND' || !emailData) {
    return {
      email,
      status: 'invalid',
      is_valid: false,
    };
  }

  // Email found - check certainty
  const certainty = emailData.certainty?.toLowerCase() || '';
  const mxProvider = emailData.mxProvider;

  // Map certainty to our status
  // ultra_sure, sure = valid
  // likely, possible = risky
  // others = check mxRecords
  let verificationStatus: 'valid' | 'invalid' | 'risky' | 'unknown' = 'unknown';
  let is_valid = false;

  if (certainty === 'ultra_sure' || certainty === 'sure' || certainty === 'verified') {
    verificationStatus = 'valid';
    is_valid = true;
  } else if (certainty === 'likely' || certainty === 'possible' || certainty === 'catch_all' || certainty === 'accept_all') {
    verificationStatus = 'risky';
    is_valid = true; // Still usable but risky
  } else if (certainty === 'invalid' || certainty === 'undeliverable') {
    verificationStatus = 'invalid';
    is_valid = false;
  } else if (emailData.mxRecords && emailData.mxRecords.length > 0) {
    // Has MX records, probably valid
    verificationStatus = 'valid';
    is_valid = true;
  }

  return {
    email,
    status: verificationStatus,
    is_valid,
    certainty: emailData.certainty,
    mxProvider,
  };
}

/**
 * Verify an email address using Icypeas
 * Flow: submit → poll → parse result
 */
export async function verifyEmail(email: string): Promise<IcypeasVerificationResponse> {
  try {
    // Step 1: Submit verification request
    const searchId = await submitVerification(email);

    // Step 2: Poll for results
    const result = await pollForResults(searchId);

    // Step 3: Parse and return result
    return parseVerificationResult(email, result);

  } catch (error) {
    return {
      email,
      status: 'unknown',
      is_valid: false,
      error: error instanceof Error ? error.message : 'Unknown error',
    };
  }
}

/**
 * Verify multiple emails sequentially
 */
export async function verifyEmailBatch(emails: string[]): Promise<IcypeasVerificationResponse[]> {
  const results: IcypeasVerificationResponse[] = [];

  for (const email of emails) {
    const result = await verifyEmail(email);
    results.push(result);

    // Small delay between submissions
    await sleep(500);
  }

  return results;
}

// ============================================
// Email Finder (for enrichment)
// ============================================

export interface IcypeasEmailFinderRequest {
  first_name?: string;
  last_name?: string;
  company_name?: string;
  domain?: string;
  linkedin_url?: string;
}

export interface IcypeasEmailFinderResponse {
  email?: string;
  confidence?: string;
  error?: string;
}

/**
 * Submit an email finder request
 */
async function submitEmailFinder(params: IcypeasEmailFinderRequest): Promise<string> {
  const apiKey = getApiKey();

  // Icypeas email search endpoint (for finding emails)
  const response = await fetch(`${ICYPEAS_BASE_URL}/email-search`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': apiKey,
    },
    body: JSON.stringify({
      firstname: params.first_name,
      lastname: params.last_name,
      domainOrCompany: params.domain || params.company_name,
    }),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Icypeas email finder error: ${response.status} - ${text}`);
  }

  const data = await response.json();

  if (!data.success || !data.item?._id) {
    throw new Error(`Icypeas email finder failed: ${JSON.stringify(data)}`);
  }

  return data.item._id;
}

/**
 * Poll for email finder results
 * Different response structure than verification
 */
async function pollForEmailFinderResults(searchId: string): Promise<any> {
  const apiKey = getApiKey();

  for (let attempt = 0; attempt < MAX_POLL_ATTEMPTS; attempt++) {
    const response = await fetch(`${ICYPEAS_BASE_URL}/bulk-single-searchs/read`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': apiKey,
      },
      body: JSON.stringify({ id: searchId }),
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Icypeas poll error: ${response.status} - ${text}`);
    }

    const data = await response.json();

    // Email finder uses 'items' array, not 'item'
    const item = data.items?.[0] || data.item;
    const status = item?.status;

    // DEBITED, FOUND, or NOT_FOUND means complete
    if (status === 'DEBITED' || status === 'FOUND') {
      return item.results || item;
    }

    if (status === 'NOT_FOUND') {
      return { emails: [] };
    }

    // Still processing (NONE, SCHEDULED, IN_PROGRESS)
    await sleep(POLL_INTERVAL_MS);
  }

  throw new Error('Icypeas email finder timed out');
}

/**
 * Find email using Icypeas
 * Flow: submit → poll → parse result
 */
export async function findEmail(params: IcypeasEmailFinderRequest): Promise<IcypeasEmailFinderResponse> {
  try {
    // Need at least name + company/domain
    if (!params.first_name || !params.last_name || (!params.company_name && !params.domain)) {
      return { error: 'Missing required fields (first_name, last_name, company/domain)' };
    }

    // Step 1: Submit finder request
    const searchId = await submitEmailFinder(params);

    // Step 2: Poll for results (using email finder specific polling)
    const result = await pollForEmailFinderResults(searchId);

    // Step 3: Parse result - emails array from results
    const emailData = result.emails?.[0];

    if (!emailData?.email) {
      return { error: 'No email found' };
    }

    return {
      email: emailData.email,
      confidence: emailData.certainty,
    };

  } catch (error) {
    return {
      error: error instanceof Error ? error.message : 'Unknown error',
    };
  }
}

// ============================================
// Bulk Search API
// Docs: https://api-doc.icypeas.com/find-emails/bulk-search/
// ============================================

export interface IcypeasBulkSearchLead {
  identifier: string;
  first_name: string;
  last_name: string;
  domain: string;
}

export interface IcypeasBulkVerifyEmail {
  identifier: string;
  email: string;
}

export interface IcypeasBulkResult {
  identifier: string;
  email?: string;
  status: 'valid' | 'invalid' | 'risky' | 'unknown';
  is_valid: boolean;
  certainty?: string;
  mxProvider?: string;
  error?: string;
}

/**
 * Create a bulk email search job
 * Returns bulkSearchId and identifiers array for result mapping
 * (Icypeas returns results in insertion order, so we track identifiers ourselves)
 */
export async function createBulkEmailSearch(
  leads: IcypeasBulkSearchLead[]
): Promise<{ bulkSearchId: string; identifiers: string[] }> {
  const apiKey = getApiKey();

  if (leads.length === 0) {
    throw new Error('No leads provided for bulk search');
  }

  // Build data array: each row is [firstname, lastname, domain]
  // Use custom.externalIds to track our identifiers
  const data = leads.map(lead => [
    lead.first_name,
    lead.last_name,
    lead.domain,
  ]);

  const identifiers = leads.map(lead => lead.identifier);

  const body = {
    task: 'email-search',
    name: `bulk-search-${Date.now()}`,
    data,
  };

  const response = await fetch(`${ICYPEAS_BASE_URL}/bulk-search`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': apiKey,
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Icypeas bulk search error: ${response.status} - ${text}`);
  }

  const result = await response.json();

  // API returns 'file' as the bulk search ID
  const bulkSearchId = result.bulkSearchId || result.file;

  if (!result.success || !bulkSearchId) {
    throw new Error(`Icypeas bulk search failed: ${JSON.stringify(result)}`);
  }

  // Return identifiers for mapping results back (Icypeas returns in insertion order)
  return { bulkSearchId, identifiers };
}

/**
 * Create a bulk email verification job
 * Returns bulkSearchId and identifiers array for result mapping
 */
export async function createBulkVerification(
  emails: IcypeasBulkVerifyEmail[]
): Promise<{ bulkSearchId: string; identifiers: string[] }> {
  const apiKey = getApiKey();

  if (emails.length === 0) {
    throw new Error('No emails provided for bulk verification');
  }

  // Build data array for email verification
  // Each row is [email] - same format that worked locally
  const data = emails.map(item => [item.email]);
  const identifiers = emails.map(item => item.identifier);

  const body = {
    task: 'email-verification',
    name: `bulk-verify-${Date.now()}`,
    data,
  };

  const response = await fetch(`${ICYPEAS_BASE_URL}/bulk-search`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': apiKey,
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Icypeas bulk verification error: ${response.status} - ${text}`);
  }

  const result = await response.json();

  // API returns 'file' as the bulk search ID
  const bulkSearchId = result.bulkSearchId || result.file;

  if (!result.success || !bulkSearchId) {
    throw new Error(`Icypeas bulk verification failed: ${JSON.stringify(result)}`);
  }

  // Return identifiers for mapping results back (Icypeas returns in insertion order)
  return { bulkSearchId, identifiers };
}

/**
 * Poll for bulk search/verification results
 * Uses paginated endpoint: /bulk-single-searchs/read with mode: "bulk"
 * Returns array of results when complete
 * 
 * @param bulkSearchId - The bulk search file ID
 * @param identifiers - Array of our lead IDs in the same order as submitted
 *                      (Icypeas returns results in insertion order)
 */
export async function pollBulkSearchResults(
  bulkSearchId: string,
  identifiers: string[],
  maxAttempts = 90  // 3 minutes with 2s intervals
): Promise<IcypeasBulkResult[]> {
  const apiKey = getApiKey();
  let lastItemCount = 0;
  let stableCountAttempts = 0;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    // Use the correct endpoint with mode: "bulk" and file parameter
    const response = await fetch(`${ICYPEAS_BASE_URL}/bulk-single-searchs/read`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': apiKey,
      },
      body: JSON.stringify({
        mode: 'bulk',
        file: bulkSearchId,
        limit: 100,  // Max allowed per request
      }),
    });

    // Handle rate limiting (429) with exponential backoff
    if (response.status === 429) {
      const backoffMs = Math.min(5000 * Math.pow(2, Math.floor(attempt / 5)), 60000);
      console.log(`Rate limited, waiting ${backoffMs}ms before retry...`);
      await sleep(backoffMs);
      continue;
    }

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Icypeas bulk poll error: ${response.status} - ${text}`);
    }

    const data = await response.json();
    const items = data.items || [];

    // Count items with completed statuses
    const completedItems = items.filter((item: any) => 
      item.status === 'DEBITED' || 
      item.status === 'FOUND' || 
      item.status === 'NOT_FOUND'
    );

    // If we have completed items and the count is stable for 3 attempts, we're done
    if (completedItems.length > 0) {
      if (completedItems.length === lastItemCount) {
        stableCountAttempts++;
        // After 3 stable reads (~6 seconds), assume complete
        if (stableCountAttempts >= 3) {
          const allItems = await fetchAllBulkResults(apiKey, bulkSearchId);
          return parseBulkResults(allItems, identifiers);
        }
      } else {
        stableCountAttempts = 0;
        lastItemCount = completedItems.length;
      }
    }

    // Also check if all items in the batch have a non-NONE status
    const processingItems = items.filter((item: any) => 
      item.status === 'NONE' || item.status === 'SCHEDULED' || item.status === 'IN_PROGRESS'
    );
    
    // If we have items and none are still processing, we're done
    if (items.length > 0 && processingItems.length === 0) {
      const allItems = await fetchAllBulkResults(apiKey, bulkSearchId);
      return parseBulkResults(allItems, identifiers);
    }

    await sleep(POLL_INTERVAL_MS);
  }

  // On timeout, return whatever results we have (graceful degradation)
  try {
    const allItems = await fetchAllBulkResults(apiKey, bulkSearchId);
    if (allItems.length > 0) {
      return parseBulkResults(allItems, identifiers);
    }
  } catch {
    // Ignore fetch errors on timeout
  }

  throw new Error('Icypeas bulk search timed out');
}

/**
 * Fetch all paginated results from a completed bulk search
 */
async function fetchAllBulkResults(apiKey: string, bulkSearchId: string): Promise<any[]> {
  const allItems: any[] = [];
  let hasMore = true;
  let isFirstPage = true;

  while (hasMore) {
    const body: any = {
      mode: 'bulk',
      file: bulkSearchId,
      limit: 100,
    };

    // Use 'next: true' for subsequent pages
    if (!isFirstPage) {
      body.next = true;
    }

    const response = await fetch(`${ICYPEAS_BASE_URL}/bulk-single-searchs/read`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': apiKey,
      },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      break;
    }

    const data = await response.json();
    const items = data.items || [];

    // Debug: log raw response on first page
    if (isFirstPage && items.length > 0) {
      console.log('[Icypeas Debug] Raw API response first item:', JSON.stringify(items[0], null, 2));
    }

    if (items.length === 0) {
      hasMore = false;
    } else {
      allItems.push(...items);
      isFirstPage = false;
      
      // If we got fewer than limit, we're done
      if (items.length < 100) {
        hasMore = false;
      }
    }
  }

  return allItems;
}

/**
 * Parse bulk search results into standardized format
 * Uses identifiers array for mapping since Icypeas returns results in insertion order
 */
function parseBulkResults(items: any[], identifiers: string[]): IcypeasBulkResult[] {
  // Log first item to debug response structure
  if (items.length > 0) {
    console.log('Sample Icypeas response item:', JSON.stringify(items[0], null, 2));
  }

  return items.map((item, index) => {
    // Use index-based mapping since Icypeas returns results in insertion order
    const identifier = identifiers[index] || item.externalId || item.custom?.externalId || item.identifier || '';

    // For verification, check multiple possible response formats:
    // 1. item.results.emails[0] - email search format
    // 2. item.emails[0] - alternate format
    // 3. item.results directly - verification format
    // 4. item itself might have the verification data
    const emailData = item.results?.emails?.[0] || item.emails?.[0] || item.results || item;

    // Get email from the item - for verification, we already know the email
    const email = emailData?.email || item.email || item.data?.[0];

    // Get certainty/status from various possible locations
    const certainty = (
      emailData?.certainty ||
      item.certainty ||
      item.results?.certainty ||
      item.status ||
      ''
    ).toString().toLowerCase();

    // Map certainty to status
    let status: 'valid' | 'invalid' | 'risky' | 'unknown' = 'unknown';
    let is_valid = false;

    if (certainty === 'ultra_sure' || certainty === 'sure' || certainty === 'verified' || certainty === 'valid') {
      status = 'valid';
      is_valid = true;
    } else if (certainty === 'likely' || certainty === 'possible' || certainty === 'catch_all' || certainty === 'accept_all') {
      status = 'risky';
      is_valid = true;  // Still usable but risky
    } else if (certainty === 'invalid' || certainty === 'undeliverable' || certainty === 'not_found') {
      status = 'invalid';
      is_valid = false;
    } else if (emailData?.mxRecords?.length > 0 || item.mxRecords?.length > 0) {
      // Has MX records, probably valid
      status = 'valid';
      is_valid = true;
    }

    return {
      identifier,
      email: emailData.email,
      status,
      is_valid,
      certainty: emailData.certainty,
      mxProvider: emailData.mxProvider,
    };
  });
}
