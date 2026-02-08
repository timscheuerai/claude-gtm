# Borex Email Outreach System

High-scale email outreach system: CSV → Supabase → Enrich/Verify → Instantly

## Tech Stack
- **Database**: Supabase (PostgreSQL)
- **Background Jobs**: Trigger.dev (batch processing)
- **Email Sending**: Instantly
- **Email Enrichment**: Prospeo (bulk API), Icypeas (fallback)
- **Email Validation**: Icypeas (bulk API)
- **AI Personalization**: OpenAI (gpt-4o-mini)

## Quick Start

```bash
# 1. Install dependencies
npm install

# 2. Copy env and fill in your API keys
cp .env.example .env

# 3. Run database migrations in Supabase SQL editor
# (paste contents of supabase/migrations/001_initial_schema.sql)
# Then run 002_remove_campaigns.sql
# Then run 003_add_enrichment_tracking.sql

# 4. Create a CSV mapping in Supabase
# Example: INSERT INTO csv_mappings (name, field_mappings) VALUES (
#   'Apollo Export',
#   '{"Email": "email", "First Name": "first_name", "Last Name": "last_name", "Company": "company_name", "Title": "job_title", "Website": "website", "LinkedIn URL": "linkedin_url"}'
# );

# 5. Import leads
node --loader ts-node/esm scripts/import.ts --file leads.csv --mapping "Apollo Export"

# 6. Start Trigger.dev dev server
npm run trigger:dev

# 7. Run enrichment + verification pipeline
# Via Trigger.dev dashboard or CLI (see below)
```

## Pipeline Architecture

The pipeline uses **Trigger.dev** for high-throughput batch processing:

| Phase | What it does | Batch Size | Concurrency |
|-------|--------------|------------|-------------|
| **Enrich** | Find email via Prospeo bulk API, Icypeas fallback | 50 leads | 5 batches |
| **Verify** | Validate CSV-imported emails only | 50 leads | 5 batches |
| **Personalize** | Generate icebreaker with OpenAI | CLI script | Sequential |
| **Push** | Send to Instantly campaign | 100 leads | Sequential |

### Smart Verification Logic

Enriched leads are **pre-verified** by the enrichment APIs:
- `enrichment_source = "Prospeo"` → `email_verified = true` (already verified)
- `enrichment_source = "Icypeas"` → `email_verified = true` (already verified)
- `enrichment_source IS NULL` → needs verification (CSV-imported)

## Trigger.dev Commands

```bash
# Start dev server
npm run trigger:dev

# Deploy to production
npm run trigger:deploy

# Run full pipeline (enrich + verify)
npx trigger.dev run pipeline-orchestrator --payload '{"mode":"both"}'

# Run enrichment only
npx trigger.dev run pipeline-orchestrator --payload '{"mode":"enrich"}'

# Run verification only (CSV-imported leads)
npx trigger.dev run pipeline-orchestrator --payload '{"mode":"verify"}'

# Test with limited leads
npx trigger.dev run pipeline-orchestrator --payload '{"mode":"both","maxLeads":250}'

# View runs
npx trigger.dev runs list
```

## CLI Commands (Legacy)

```bash
# Import CSV
node --loader ts-node/esm scripts/import.ts --file <path> --mapping <name>

# Test icebreaker with 3 sample leads
node --loader ts-node/esm scripts/process.ts --test-icebreaker

# Run personalize + push (after Trigger.dev enrichment)
node --loader ts-node/esm scripts/process.ts --steps personalize,push
```

## Database Schema

### leads
| Field | Type | Description |
|-------|------|-------------|
| email | TEXT | Lead email |
| first_name | TEXT | First name |
| last_name | TEXT | Last name |
| company_name | TEXT | Company |
| job_title | TEXT | Job title |
| linkedin_url | TEXT | LinkedIn profile URL |
| website | TEXT | Company website |
| email_verified | BOOLEAN | Email validation status |
| verified_at | TIMESTAMP | When email was verified |
| enrichment_attempted_at | TIMESTAMP | When enrichment was attempted |
| enrichment_source | TEXT | "Prospeo" or "Icypeas" (null = CSV-imported) |
| icebreaker | TEXT | AI-generated icebreaker |
| sent_to_instantly | BOOLEAN | Pushed to Instantly |
| sent_to_instantly_at | TIMESTAMP | When pushed |
| source_file | TEXT | Original CSV filename |

### csv_mappings
| Field | Type | Description |
|-------|------|-------------|
| name | TEXT | Mapping name (unique) |
| field_mappings | JSONB | Source→target field map |

## Project Structure

```
/
├── trigger/
│   ├── client.ts           # Trigger.dev config
│   ├── enrich.ts           # Batch enrichment task (50 leads)
│   ├── verify.ts           # Batch verification task (CSV only)
│   └── orchestrator.ts     # Main pipeline orchestrator
├── supabase/
│   ├── migrations/
│   │   ├── 001_initial_schema.sql
│   │   ├── 002_remove_campaigns.sql
│   │   └── 003_add_enrichment_tracking.sql
│   └── functions/          # Edge Functions (optional)
├── scripts/
│   ├── import.ts           # CSV import
│   └── process.ts          # Personalize + push (legacy)
├── lib/
│   ├── supabase.ts         # DB client + queries
│   ├── prospeo.ts          # Email enrichment (single + bulk)
│   ├── icypeas.ts          # Email validation (single + bulk)
│   ├── openai.ts           # Icebreaker generation
│   └── instantly.ts        # Email sending
├── .env                    # API keys (don't commit)
└── CLAUDE.md               # This file
```

## Environment Variables

```bash
# Supabase
SUPABASE_URL=your-supabase-url
SUPABASE_SERVICE_KEY=your-service-key

# Trigger.dev
TRIGGER_SECRET_KEY=tr_dev_xxxxx

# Enrichment APIs
PROSPEO_API_KEY=your-prospeo-key
ICYPEAS_API_KEY=your-icypeas-key

# AI
OPENAI_API_KEY=your-openai-key

# Email Sending
INSTANTLY_API_KEY=your-instantly-key
INSTANTLY_CAMPAIGN_ID=your-instantly-campaign-id

# Icebreaker Prompt
ICEBREAKER_PROMPT="Your prompt template here"
```

## Icebreaker Prompt Variables

Set `ICEBREAKER_PROMPT` in your `.env` file using these variables:
- `{first_name}`
- `{last_name}`
- `{company_name}`
- `{job_title}`
- `{website}`
- `{linkedin_url}`

Example:
```
ICEBREAKER_PROMPT="Write a 1-sentence personalized icebreaker for {first_name} who works as {job_title} at {company_name}. Be specific and natural, not salesy."
```

## Re-outreach (Every 3 Months)

To re-engage leads who didn't respond:

```sql
-- In Supabase SQL editor: reset leads sent >90 days ago
UPDATE leads
SET sent_to_instantly = false, icebreaker = null
WHERE sent_to_instantly_at < NOW() - INTERVAL '90 days';
```

Then run personalize + push:
```bash
node --loader ts-node/esm scripts/process.ts --steps personalize,push
```

## Performance

| Phase | Before (Sequential) | After (Trigger.dev) |
|-------|---------------------|---------------------|
| Enrichment (220k) | ~92 hours | ~45 min |
| Verification | 24 hours | CSV-imported only |
| **Total** | 5-6 days | ~1 hour |

## Notes

- Trigger.dev handles bulk enrichment/verification with 5 concurrent batches
- Prospeo bulk API processes 50 leads per request (pre-verified)
- Icypeas is fallback for leads Prospeo can't find
- CSV-imported leads with emails need separate verification
- Deduplication by email or LinkedIn URL on import
- `--test-icebreaker` previews icebreakers before committing
