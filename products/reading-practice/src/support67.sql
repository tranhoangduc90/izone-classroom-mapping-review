CREATE TABLE IF NOT EXISTS k67_support_progress (
 scope text PRIMARY KEY CHECK(length(scope)=64), state jsonb,
 updated_at timestamptz NOT NULL DEFAULT now()
);
