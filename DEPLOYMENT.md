# MindSpace Deployment Guide

Target free-tier production architecture:
- **Frontend:** Cloudflare Pages (static site)
- **Backend:** Render (Python Web Service, FastAPI + Uvicorn)
- **Database & Authentication:** Supabase (PostgreSQL + RLS + Supabase Auth)

> **Security rule:** Never commit real secrets, API keys, service-role keys, or test credentials to Git. Configure all secrets strictly in the hosting provider dashboards.

---

## 1. Repository Configuration vs. Manual Dashboard Actions

### Already Configured in Repository
- Frontend runtime API URL resolver & validator: `js/config.js` (loaded before `js/api.js` in `index.html`).
- Normalized root-relative static asset paths (`public/...`).
- Cloudflare Pages security headers: `_headers` (at repository root).
- Pinned production Python dependencies: `backend/requirements.txt` (dev tools separated in `backend/requirements-dev.txt`).
- Environment-based CORS (`CORS_ALLOWED_ORIGINS`) and production API docs toggle (`ENABLE_API_DOCS`).
- Complete Supabase PostgreSQL schema & RLS migration: `backend/supabase/migrations/20261224000000_initial_schema.sql`.

### Required Manual Actions
1. Create the Render Web Service and configure its environment variables.
2. Enter the final Render HTTPS URL into `PRODUCTION_API_URL` in `js/config.js` (and optionally narrow `connect-src` in `_headers` from `https://*.onrender.com` to your exact Render origin).
3. Create the Cloudflare Pages project pointing to the repository root.
4. Set `CORS_ALLOWED_ORIGINS` on Render to your exact Cloudflare Pages HTTPS origin.
5. Configure Supabase Auth **Site URL** and **Redirect URLs** in the Supabase Dashboard.
6. Seed 2–3 real demo sessions in `public.sessions` via the Supabase Dashboard if desired.

---

## 2. Backend Deployment (Render)

1. Connect the GitHub repository in Render → **New Web Service**.
2. Configure build and startup settings:
   - **Root Directory:** `backend`
   - **Runtime:** Python 3.10+
   - **Build Command:** `pip install -r requirements.txt`
   - **Start Command:** `uvicorn app.main:app --host 0.0.0.0 --port $PORT`
   - **Health Check Path:** `/health`
3. Configure **Environment Variables** (names only; supply real values in Render Dashboard):
   - `SUPABASE_URL` — your Supabase project HTTPS URL (`https://<project-ref>.supabase.co`)
   - `SUPABASE_PUBLISHABLE_KEY` — your Supabase publishable (anon) key
   - `CORS_ALLOWED_ORIGINS` — exact Cloudflare Pages HTTPS origin, comma-separated if multiple, no trailing slash, no wildcard `*` (e.g., `https://mindspace.pages.dev` or `https://mindspace.pages.dev,https://app.yourdomain.com`)
   - `ENABLE_API_DOCS` — set to `false` in production (disables `/docs`, `/redoc`, and `/openapi.json` while preserving `/health`)
   - `GEMINI_API_KEY` *(optional)* — omit to run safely with deterministic local reflections
   - `GEMINI_MODEL` *(optional)* — defaults to `gemini-3.5-flash-lite`; verify the model ID is enabled for your Gemini key if configuring `GEMINI_API_KEY`
   - `AI_TIMEOUT_SECONDS` *(optional)* — defaults to `10.0` (`1.0`–`30.0`)
   - `AI_RATE_LIMIT_PER_MINUTE` *(optional)* — defaults to `10` (`1`–`120`)
4. **Never configure on Render:** `TEST_ADMIN_SERVICE_ROLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `TEST_USER_*`.
5. Verify deployment: `GET https://<your-render-service>.onrender.com/health` returns `200 OK` with `{"status":"healthy","application":"MindSpace","version":"1.0.0"}`.

> **Free-tier note:** Render Free services spin down after 15 minutes of inactivity (~30–50s cold start). Ping `/health` 2 minutes before any live demo.

---

## 3. Frontend Deployment (Cloudflare Pages)

1. Once Render gives you your backend HTTPS URL, update `PRODUCTION_API_URL` in `js/config.js`:
   ```javascript
   const PRODUCTION_API_URL = 'https://<your-render-service>.onrender.com';
   ```
   *(Optional hardening: in `_headers`, replace `https://*.onrender.com` in `connect-src` with your exact Render HTTPS origin.)*
2. Connect the GitHub repository in Cloudflare Pages:
   - **Framework preset:** None
   - **Build command:** *(leave empty)*
   - **Build output directory:** `/` (repository root)
3. Deploy and note the final HTTPS URL (e.g., `https://<project>.pages.dev`).
4. Update `CORS_ALLOWED_ORIGINS` on Render to that exact HTTPS origin (no trailing slash) and redeploy/restart Render.

### CSP Notes (`_headers`)
- `script-src 'self'` blocks all inline scripts (all application JS is external).
- `style-src 'self' 'unsafe-inline' https://fonts.googleapis.com` is required because the vanilla JS frontend sets element `.style.*` properties and loads DM Sans + Lora from Google Fonts.
- `font-src 'self' https://fonts.gstatic.com` serves the Google Fonts font files.
- `img-src 'self' data: https:` serves local `public/` illustrations and validated HTTPS avatars/session images.

---

## 4. Supabase Configuration

1. **Migration:** Confirm `backend/supabase/migrations/20261224000000_initial_schema.sql` is applied and RLS is enabled on all 7 tables (`profiles`, `mood_entries`, `journal_entries`, `posts`, `post_likes`, `sessions`, `session_registrations`).
2. **Auth URLs (Supabase Dashboard → Authentication → URL Configuration):**
   - **Site URL:** `https://<your-cloudflare-pages-domain>`
   - **Redirect URLs:** add `https://<your-cloudflare-pages-domain>/**`
3. **Demo Sessions:** Because `public.sessions` is admin-managed under RLS, insert 2–3 real upcoming wellbeing sessions via the Supabase Dashboard before a live demo.

---

## 5. Post-Deploy Smoke Checklist
- [ ] `GET https://<render-url>/health` returns `200 OK`.
- [ ] `GET https://<render-url>/docs` returns `404` when `ENABLE_API_DOCS=false`.
- [ ] `https://<pages-url>/#/login` renders dark diamond lattice and white login card with zero console/network errors.
- [ ] Signup, email verification, login, profile onboarding, mood check-in + AI insights, private journal + AI reflection, community post/like, session registration, and logout all succeed end-to-end.
