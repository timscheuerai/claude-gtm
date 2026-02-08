-- Migration: Remove campaigns (simplify to single lead pool)

-- Drop campaign-related items
DROP INDEX IF EXISTS idx_leads_campaign;
ALTER TABLE leads DROP COLUMN IF EXISTS campaign;
DROP TABLE IF EXISTS campaigns;
