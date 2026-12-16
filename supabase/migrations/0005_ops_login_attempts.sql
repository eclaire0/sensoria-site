-- PIN attempts for the /ops dashboard.
--
-- The dashboard is unlocked by a short PIN, like the 8 Lakes one. A short PIN is
-- only safe if guessing is slow, and serverless functions share no memory, so
-- the count of wrong guesses lives here. After 10 wrong PINs in 15 minutes
-- api/ops.js refuses every PIN until the window passes. If this table is
-- missing the dashboard refuses to log anyone in at all.
--
-- Re-runnable: paste into the SQL editor and Run.

create table if not exists ops_login_attempts (
  id bigint generated always as identity primary key,
  ok boolean not null,
  ip text,
  attempted_at timestamptz not null default now()
);

create index if not exists ops_login_attempts_recent_idx
  on ops_login_attempts (attempted_at desc) where ok = false;

alter table ops_login_attempts enable row level security;

grant all privileges on ops_login_attempts to service_role;
grant usage, select on all sequences in schema public to service_role;
