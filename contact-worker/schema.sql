-- FieldADE TestFlight sign-ups from embry.dev/fieldade/beta. Lives in the embry-downloads D1 database.
-- Apply once: npx wrangler d1 execute embry-downloads --remote --file=schema.sql  (from contact-worker/)
CREATE TABLE IF NOT EXISTS beta_signups (
  email   TEXT PRIMARY KEY,   -- lower-cased
  source  TEXT NOT NULL,      -- which form: 'fieldade-beta'
  created TEXT NOT NULL       -- UTC, YYYY-MM-DD HH:MM
);
