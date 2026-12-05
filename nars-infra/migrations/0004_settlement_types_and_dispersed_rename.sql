-- Settlement model alignment (INSTRUCTIONS.md):
-- 1) Rename legacy auto-computed area layer "scattered" -> "dispersed".
-- 2) Keep changes idempotent and non-destructive (data-preserving UPDATE only).
--
-- NOTE: "All municipal area must be split to settlements" is enforced by
-- application validation (settlement coverage over commune boundary), similar
-- to district coverage over urban areas. No destructive schema changes.

BEGIN;

UPDATE areas
SET layer = 'dispersed'
WHERE layer = 'scattered';

-- Normalize stored JSON payload layer/type hints when present.
UPDATE areas
SET data = jsonb_set(
    jsonb_set(data::jsonb, '{layer}', '"dispersed"'::jsonb, true),
    '{type}',
    '"areas"'::jsonb,
    true
)::text
WHERE layer = 'dispersed'
  AND data IS NOT NULL
  AND data <> ''
  AND (data::jsonb ->> 'layer') = 'scattered';

COMMIT;

-- Optional guardrail: document allowed area layer values (non-breaking CHECK
-- is intentionally NOT added here to avoid failing on legacy/unknown rows in
-- existing deployments; application-layer validation is authoritative).
