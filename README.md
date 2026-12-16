# Sensoria

Marketing site for Sensoria — 1:1 sex & intimacy coaching with Claire.

## Status: working, waiting on copy

Live at https://www.sensoriacoaching.com. The contact form writes enquiries to
Supabase and emails Claire from `claire@sensoriacoaching.com` (domain verified in
Resend; `claire@` forwards via Namecheap). What remains is Claire's words.

Claire owns everything: this repo, the Vercel project, Supabase and Resend. Rob
is a collaborator. The repo is public so commits from either of them deploy on
Vercel's Hobby plan — keep secrets in Vercel environment variables, never here.

The Supabase project is on the free plan and pauses after about a week with no
activity. A daily Vercel cron (`/api/keepalive`, see `vercel.json`) runs one tiny
read to keep it awake. If it pauses anyway, the form still emails Claire the full
message (flagged as not saved) and logs "Supabase returned a non-JSON response";
restore the project from the Supabase dashboard.

The three concept options have been replaced by a real multi-page site. Copy,
pricing, and testimonials are still placeholders.

- `index.html` — homepage: hero, name meaning, about, process, fit, stories, FAQ, contact
- `pricing.html` — three coaching packages
- `courses.html` — placeholder page for self-paced courses
- `styles.css` — shared styles for all pages
- `script.js` — mobile nav, dropdown, FAQ accordion, intake form submit
- `api/intake.js` — serverless function behind the contact form
- `ops/` + `api/ops.js` — Claire's private dashboard at `/ops` (PIN login, see below)
- `supabase/migrations/` — schema for the Sensoria Supabase project
- `docs/env-vars.md` — required environment variables and the data flow
- `vercel.json` — clean URLs and security headers
- `tests/` — contract tests for the intake endpoint

Static site with one serverless function. Open `index.html` directly to work on
the pages; the contact form needs `vercel dev` and the env vars in
`docs/env-vars.md`.

Tests stub Supabase and Resend, so they need no credentials and no network:

```bash
node --test tests/*.test.mjs
```

## Ops dashboard (`/ops`)

www.sensoriacoaching.com/ops is Claire's private dashboard, built to match the
8 Lakes one: a PIN unlocks the device for 12 hours. It has an overview (counts,
messages waiting, next sessions), the enquiry inbox with status changes, a page
per client with notes and a timeline, and sessions with private notes.

The page holds no keys; everything goes through `api/ops.js` with the service
role key. Wrong PINs are counted in `ops_login_attempts`: 10 wrong in 15
minutes locks it for everyone until the window passes.

To switch it on (Claire, once):
1. Supabase → SQL Editor → run `supabase/migrations/0005_ops_login_attempts.sql`
2. Vercel → Settings → Environment Variables → add `OPS_PIN` (6 digits), then redeploy

Changing `OPS_PIN` signs every device out.

## Still to do before launch
- Remove the three `noindex` tags and open up `robots.txt`
- Write `llms.txt`, the sitemap and JSON-LD from the real copy
- Real bio, credentials, and photo for Claire
- Claire's own words for the "where the name comes from" section
- Real pricing for the three offerings
- Real answers for the four FAQ items (including scope of practice + confidentiality)
- Real testimonials (with permission)
- Course listings once they exist
