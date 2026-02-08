-- Migration: Add enrichment tracking
-- Tracks when enrichment was attempted (success or failure)

ALTER TABLE leads ADD COLUMN IF NOT EXISTS enrichment_attempted_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS enrichment_source TEXT;

-- Index for finding unenriched leads (no email AND no attempt) or failed attempts
CREATE INDEX IF NOT EXISTS idx_leads_enrichment_attempted ON leads(enrichment_attempted_at);

-- Useful queries:
--
-- Leads that need enrichment (no email, never attempted):
--   SELECT * FROM leads WHERE email IS NULL AND enrichment_attempted_at IS NULL;
--
-- Failed enrichment attempts (no email but was attempted):
--   SELECT * FROM leads WHERE email IS NULL AND enrichment_attempted_at IS NOT NULL;
--
-- Delete failed enrichment attempts older than 30 days:
--   DELETE FROM leads WHERE email IS NULL AND enrichment_attempted_at < NOW() - INTERVAL '30 days';
--
-- Successful enrichments by source:
--   SELECT enrichment_source, COUNT(*) FROM leads WHERE email IS NOT NULL AND enrichment_source IS NOT NULL GROUP BY enrichment_source;
