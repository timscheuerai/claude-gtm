-- Email Outreach System Schema

-- Leads table - unified lead storage
CREATE TABLE leads (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    -- Core fields (unified schema)
    email TEXT,
    first_name TEXT,
    last_name TEXT,
    company_name TEXT,
    job_title TEXT,
    linkedin_url TEXT,
    website TEXT,

    -- Processing status
    email_verified BOOLEAN DEFAULT FALSE,
    verified_at TIMESTAMP WITH TIME ZONE,
    icebreaker TEXT,

    -- Instantly tracking
    sent_to_instantly BOOLEAN DEFAULT FALSE,
    sent_to_instantly_at TIMESTAMP WITH TIME ZONE,

    -- Metadata
    source_file TEXT,
    campaign TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Campaigns table - stores campaign configs and icebreaker prompts
CREATE TABLE campaigns (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL UNIQUE,
    icebreaker_prompt TEXT NOT NULL,
    instantly_campaign_id TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- CSV Mappings table - reusable field mappings for different CSV sources
CREATE TABLE csv_mappings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL UNIQUE,
    field_mappings JSONB NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Indexes for common queries
CREATE INDEX idx_leads_campaign ON leads(campaign);
CREATE INDEX idx_leads_email ON leads(email);
CREATE INDEX idx_leads_email_verified ON leads(email_verified) WHERE email IS NOT NULL;
CREATE INDEX idx_leads_sent_to_instantly ON leads(sent_to_instantly);
CREATE INDEX idx_leads_sent_to_instantly_at ON leads(sent_to_instantly_at);
