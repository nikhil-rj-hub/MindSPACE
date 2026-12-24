-- =============================================================================
-- MindSpace — Initial database schema (Milestone 1, Task 2)
--
-- Target: Supabase (PostgreSQL 15+). Prepared locally; NOT yet applied to any
-- Supabase project. Contains no secrets and no seed/sample data.
--
-- Revision note (Task 3): aligned with the existing frontend (js/pages/*.js,
-- js/api.js). Added profiles.username/bio/tags, journal_entries.mood/tags/
-- entry_date, sessions.ends_at/organizer_name/image_url, authenticated-read
-- profiles, and past-session registration rejection.
--
-- Tables:
--   profiles, mood_entries, journal_entries, posts, post_likes,
--   sessions, session_registrations
--
-- Security model (summary):
--   * Row Level Security (RLS) is enabled on EVERY table.
--   * Ownership is always checked with auth.uid(). It is wrapped as
--     (select auth.uid()) so Postgres evaluates it once per statement.
--   * The `anon` role has no access at all; policies are granted only to
--     `authenticated`.
--   * The service-role key bypasses RLS. It must only ever live in a trusted
--     server environment variable and must never reach the browser.
--
-- Foreign-key deletion policy:
--   * Everything user-owned references auth.users ON DELETE CASCADE, so
--     deleting an account removes all of that user's personal data
--     (important for mental-health data / right-to-erasure).
--   * Likes and registrations also cascade from posts / sessions, so removing
--     a post or session cleans up its dependents.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- Shared helper: keep updated_at current on UPDATE.
-- search_path is pinned to '' so the function cannot be hijacked by a
-- malicious object in another schema.
-- -----------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- -----------------------------------------------------------------------------
-- Shared helper: validate a text[] of tags (used by profiles and journal).
--   * no NULL elements, each tag trimmed and 1-30 characters
--   * at most max_items tags
--   * no duplicates (case-insensitive: 'Calm' and 'calm' are the same tag)
-- IMMUTABLE so it can be used inside CHECK constraints. search_path pinned.
-- -----------------------------------------------------------------------------
create or replace function public.is_valid_tag_list(tags text[], max_items integer)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select tags is not null
     and coalesce(cardinality(tags), 0) <= max_items
     and not exists (
       select 1
       from unnest(tags) as t
       where t is null
          or t <> btrim(t)
          or char_length(t) not between 1 and 30
     )
     and coalesce(cardinality(tags), 0) = (
       select count(distinct lower(t)) from unnest(tags) as t
     );
$$;

-- =============================================================================
-- 1. profiles  (1:1 with auth.users)
-- =============================================================================
-- SECURITY NOTE: this table is READABLE BY EVERY AUTHENTICATED USER (so the feed
-- can show author names). It must therefore hold ONLY public display data.
-- Never add email, phone, settings or any private column here; put private data
-- in a separate owner-only table. (Email lives in auth.users, which is not
-- exposed through the public schema.)
create table public.profiles (
  id            uuid primary key references auth.users (id) on delete cascade,
  username      text not null,
  display_name  text not null,
  avatar_url    text,
  bio           text,
  tags          text[] not null default '{}',
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),

  -- 3-30 chars; letters, digits, '_' and '.' (frontend uses e.g. 'dr.ananya').
  -- Uniqueness is case-insensitive via profiles_username_lower_key below.
  constraint profiles_username_format
    check (username ~ '^[A-Za-z0-9_.]{3,30}$'),
  constraint profiles_display_name_length
    check (char_length(btrim(display_name)) between 1 and 100),
  -- https only, no whitespace, so values like javascript: / data: are rejected.
  constraint profiles_avatar_url_valid
    check (avatar_url is null
           or (char_length(avatar_url) <= 2048 and avatar_url ~ '^https://[^[:space:]]+$')),
  constraint profiles_bio_length
    check (bio is null or char_length(bio) <= 500),
  constraint profiles_tags_valid
    check (public.is_valid_tag_list(tags, 20))
);

comment on table public.profiles is
  'Public display profile (readable by authenticated users). One row per auth user; '
  'id equals auth.users.id. Must contain no private data.';

create trigger profiles_set_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

-- =============================================================================
-- 2. mood_entries  (private, per user)
-- =============================================================================
create table public.mood_entries (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users (id) on delete cascade,
  -- Eight canonical moods covering every frontend option (journal.js emoji
  -- picker and public/svg-icons): angry, sad, meh, content, calm, tired,
  -- happy, loved.
  mood         text not null,
  intensity    smallint,
  notes        text,
  recorded_at  timestamptz not null default now(),

  constraint mood_entries_mood_valid
    check (mood in ('angry', 'sad', 'meh', 'content', 'calm', 'tired', 'happy', 'loved')),
  constraint mood_entries_intensity_range
    check (intensity is null or intensity between 1 and 10),
  constraint mood_entries_notes_length
    check (notes is null or char_length(notes) <= 2000)
);

comment on table public.mood_entries is
  'Private mood check-ins. Only the owning user can access their rows.';

-- =============================================================================
-- 3. journal_entries  (private, per user)
-- =============================================================================
create table public.journal_entries (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users (id) on delete cascade,
  title       text,
  content     text not null,
  -- Same eight values as mood_entries.mood. NULL = no mood chosen.
  mood        text,
  tags        text[] not null default '{}',
  -- The user-selected date of the entry (the frontend date picker). Distinct
  -- from created_at, which is when the row was written. Clients should send it
  -- explicitly; the default uses the database (UTC) date.
  entry_date  date not null default current_date,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),

  constraint journal_entries_mood_valid
    check (mood is null or mood in ('angry', 'sad', 'meh', 'content', 'calm', 'tired', 'happy', 'loved')),
  constraint journal_entries_tags_valid
    check (public.is_valid_tag_list(tags, 20)),
  constraint journal_entries_title_length
    check (title is null or char_length(title) <= 200),
  constraint journal_entries_content_not_blank
    check (char_length(btrim(content)) > 0),
  constraint journal_entries_content_length
    check (char_length(content) <= 20000)
);

comment on table public.journal_entries is
  'Private journal. Only the owning user can access their rows.';

create trigger journal_entries_set_updated_at
  before update on public.journal_entries
  for each row execute function public.set_updated_at();

-- =============================================================================
-- 4. posts  (community feed)
-- =============================================================================
create table public.posts (
  id          uuid primary key default gen_random_uuid(),
  -- References profiles (which itself cascades from auth.users) so the feed can
  -- embed the author's public profile, and so a post always has an author name.
  user_id     uuid not null references public.profiles (id) on delete cascade,
  content     text not null,
  created_at  timestamptz not null default now(),
  -- NULL until the post is edited for the first time.
  updated_at  timestamptz,

  constraint posts_content_not_blank
    check (char_length(btrim(content)) > 0),
  constraint posts_content_length
    check (char_length(content) <= 5000)
);

comment on table public.posts is
  'Community posts. Readable by all authenticated users; writable only by the author.';

-- updated_at stays NULL on insert and is stamped only when a post is edited.
create trigger posts_set_updated_at
  before update on public.posts
  for each row execute function public.set_updated_at();

-- =============================================================================
-- 5. post_likes
-- =============================================================================
create table public.post_likes (
  id          uuid primary key default gen_random_uuid(),
  post_id     uuid not null references public.posts (id) on delete cascade,
  user_id     uuid not null references auth.users (id) on delete cascade,
  created_at  timestamptz not null default now(),

  -- One like per user per post.
  constraint post_likes_unique_user_post unique (post_id, user_id)
);

comment on table public.post_likes is
  'A like on a post. (post_id, user_id) is unique, so double-liking is impossible.';

-- =============================================================================
-- 6. sessions  (events / activities offered to the community)
-- =============================================================================
create table public.sessions (
  id           uuid primary key default gen_random_uuid(),
  title           text not null,
  description     text not null,
  category        text not null,
  starts_at       timestamptz not null,
  ends_at         timestamptz not null,
  -- Host shown as "HOSTED BY" in the UI (free text, not a user account).
  organizer_name  text not null,
  -- Free text: the frontend uses both places ("Room A-102") and "Zoom", so this
  -- is deliberately NOT validated as a URL.
  location        text,
  image_url       text,
  -- NULL means unlimited capacity.
  capacity        integer,
  created_at      timestamptz not null default now(),

  constraint sessions_title_length
    check (char_length(btrim(title)) between 1 and 200),
  constraint sessions_description_valid
    check (char_length(btrim(description)) > 0 and char_length(description) <= 5000),
  constraint sessions_category_not_blank
    check (char_length(btrim(category)) between 1 and 100),
  constraint sessions_ends_after_start
    check (ends_at > starts_at),
  constraint sessions_organizer_name_length
    check (char_length(btrim(organizer_name)) between 1 and 100),
  constraint sessions_location_valid
    check (location is null
           or (char_length(btrim(location)) > 0 and char_length(location) <= 2048)),
  -- https only, no whitespace (rejects javascript:, data:, relative paths).
  constraint sessions_image_url_valid
    check (image_url is null
           or (char_length(image_url) <= 2048 and image_url ~ '^https://[^[:space:]]+$')),
  constraint sessions_capacity_positive
    check (capacity is null or capacity > 0)
);

comment on table public.sessions is
  'Wellbeing sessions/activities. Read-only for users; created and managed by '
  'administrators via the dashboard or a trusted backend using the service role.';

-- =============================================================================
-- 7. session_registrations
-- =============================================================================
create table public.session_registrations (
  id             uuid primary key default gen_random_uuid(),
  session_id     uuid not null references public.sessions (id) on delete cascade,
  user_id        uuid not null references auth.users (id) on delete cascade,
  registered_at  timestamptz not null default now(),

  -- One registration per user per session.
  constraint session_registrations_unique_user_session unique (session_id, user_id)
);

comment on table public.session_registrations is
  'A user''s registration for a session. (session_id, user_id) is unique.';

-- Registration rules enforced at the database level:
--   1. A session that has already ENDED cannot be registered for. (Joining a
--      session that is in progress is still allowed.)
--   2. A session cannot exceed its capacity (NULL capacity = unlimited).
-- Users cannot see other users' registrations (RLS), so the capacity check must
-- run with elevated rights: SECURITY DEFINER, with a pinned empty search_path.
-- The session row is locked FOR UPDATE so two concurrent registrations for the
-- same session are serialised and cannot both take the last seat.
-- NOTE: the rules apply to every insert, including service-role/backfill ones.
create or replace function public.enforce_session_capacity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_capacity integer;
  v_ends_at  timestamptz;
  v_taken    integer;
begin
  select s.capacity, s.ends_at into v_capacity, v_ends_at
  from public.sessions s
  where s.id = new.session_id
  for update;

  -- Unknown session: let the foreign-key constraint report the error.
  if not found then
    return new;
  end if;

  if v_ends_at <= clock_timestamp() then
    raise exception 'Session has already ended' using errcode = 'P0001';
  end if;

  if v_capacity is not null then
    select count(*) into v_taken
    from public.session_registrations r
    where r.session_id = new.session_id;

    if v_taken >= v_capacity then
      raise exception 'Session is full' using errcode = 'P0001';
    end if;
  end if;

  return new;
end;
$$;

-- This function is a trigger only; nobody should be able to call it directly.
revoke all on function public.enforce_session_capacity() from public, anon, authenticated;

create trigger session_registrations_enforce_capacity
  before insert on public.session_registrations
  for each row execute function public.enforce_session_capacity();

-- =============================================================================
-- INDEXES
-- (Primary keys and UNIQUE constraints already create their own indexes.
--  post_likes(post_id, user_id) and session_registrations(session_id, user_id)
--  therefore already serve lookups by post_id / session_id.)
-- =============================================================================
create index mood_entries_user_recorded_idx
  on public.mood_entries (user_id, recorded_at desc);

-- Journal is listed/filtered (e.g. by month) by the user-selected entry date.
create index journal_entries_user_entry_date_idx
  on public.journal_entries (user_id, entry_date desc, created_at desc);

-- Case-insensitive unique usernames ('Ambuja' and 'ambuja' collide).
create unique index profiles_username_lower_key
  on public.profiles (lower(username));

create index posts_created_at_idx
  on public.posts (created_at desc);

create index posts_user_id_idx
  on public.posts (user_id);

create index post_likes_user_id_idx
  on public.post_likes (user_id);

create index sessions_starts_at_idx
  on public.sessions (starts_at);

create index sessions_category_starts_at_idx
  on public.sessions (category, starts_at);

create index session_registrations_user_id_idx
  on public.session_registrations (user_id);

-- =============================================================================
-- PRIVILEGES
-- Supabase grants broad default privileges to anon/authenticated on new public
-- tables. Tighten them: anon gets nothing; authenticated gets only what the
-- feature needs. RLS policies below then narrow access to specific rows.
-- =============================================================================
revoke all on public.profiles              from anon, authenticated;
revoke all on public.mood_entries          from anon, authenticated;
revoke all on public.journal_entries       from anon, authenticated;
revoke all on public.posts                 from anon, authenticated;
revoke all on public.post_likes            from anon, authenticated;
revoke all on public.sessions              from anon, authenticated;
revoke all on public.session_registrations from anon, authenticated;

grant select, insert, update         on public.profiles              to authenticated;
grant select, insert, update, delete on public.mood_entries          to authenticated;
grant select, insert, update, delete on public.journal_entries       to authenticated;
grant select, insert, update, delete on public.posts                 to authenticated;
grant select, insert, delete         on public.post_likes            to authenticated;
grant select                         on public.sessions              to authenticated;
grant select, insert, delete         on public.session_registrations to authenticated;

-- =============================================================================
-- ROW LEVEL SECURITY
-- =============================================================================
alter table public.profiles              enable row level security;
alter table public.mood_entries          enable row level security;
alter table public.journal_entries       enable row level security;
alter table public.posts                 enable row level security;
alter table public.post_likes            enable row level security;
alter table public.sessions              enable row level security;
alter table public.session_registrations enable row level security;

-- ---- profiles ---------------------------------------------------------------
-- Display data (username, display name, avatar, bio, tags) is readable by every
-- signed-in user so the feed can show authors. This is safe ONLY because the
-- table holds no private data (see the note on the table). Writes remain
-- owner-only. Anonymous users still get nothing.
-- No DELETE policy: a profile is removed only when the auth user is deleted
-- (ON DELETE CASCADE), never directly by the client.
create policy "profiles_select_authenticated"
  on public.profiles for select to authenticated
  using (true);

create policy "profiles_insert_own"
  on public.profiles for insert to authenticated
  with check (id = (select auth.uid()));

create policy "profiles_update_own"
  on public.profiles for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

-- ---- mood_entries -----------------------------------------------------------
-- Private health data: full CRUD, but only on rows the user owns.
-- WITH CHECK on insert/update prevents writing a row owned by someone else
-- or re-assigning an existing row to another user.
create policy "mood_entries_select_own"
  on public.mood_entries for select to authenticated
  using (user_id = (select auth.uid()));

create policy "mood_entries_insert_own"
  on public.mood_entries for insert to authenticated
  with check (user_id = (select auth.uid()));

create policy "mood_entries_update_own"
  on public.mood_entries for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

create policy "mood_entries_delete_own"
  on public.mood_entries for delete to authenticated
  using (user_id = (select auth.uid()));

-- ---- journal_entries --------------------------------------------------------
-- Private and sensitive: same owner-only model as mood_entries.
create policy "journal_entries_select_own"
  on public.journal_entries for select to authenticated
  using (user_id = (select auth.uid()));

create policy "journal_entries_insert_own"
  on public.journal_entries for insert to authenticated
  with check (user_id = (select auth.uid()));

create policy "journal_entries_update_own"
  on public.journal_entries for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

create policy "journal_entries_delete_own"
  on public.journal_entries for delete to authenticated
  using (user_id = (select auth.uid()));

-- ---- posts ------------------------------------------------------------------
-- Community content: any signed-in user can read every post, but only the
-- author can create (as themselves), edit or delete their own posts.
create policy "posts_select_authenticated"
  on public.posts for select to authenticated
  using (true);

create policy "posts_insert_own"
  on public.posts for insert to authenticated
  with check (user_id = (select auth.uid()));

create policy "posts_update_own"
  on public.posts for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

create policy "posts_delete_own"
  on public.posts for delete to authenticated
  using (user_id = (select auth.uid()));

-- ---- post_likes -------------------------------------------------------------
-- Likes are visible to all signed-in users (needed to show like counts).
-- A user can add or remove only their own like. There is no UPDATE policy
-- (and no UPDATE grant): a like is either present or not.
-- Duplicates are blocked by the unique (post_id, user_id) constraint.
create policy "post_likes_select_authenticated"
  on public.post_likes for select to authenticated
  using (true);

create policy "post_likes_insert_own"
  on public.post_likes for insert to authenticated
  with check (user_id = (select auth.uid()));

create policy "post_likes_delete_own"
  on public.post_likes for delete to authenticated
  using (user_id = (select auth.uid()));

-- ---- sessions ---------------------------------------------------------------
-- Readable by every signed-in user. No INSERT/UPDATE/DELETE policies exist, so
-- clients cannot change sessions; administrators use the Supabase dashboard or
-- a trusted backend with the service-role key (which bypasses RLS).
create policy "sessions_select_authenticated"
  on public.sessions for select to authenticated
  using (true);

-- ---- session_registrations --------------------------------------------------
-- A user sees, creates and cancels only their own registrations.
-- No UPDATE policy: to change anything, cancel and register again.
create policy "session_registrations_select_own"
  on public.session_registrations for select to authenticated
  using (user_id = (select auth.uid()));

create policy "session_registrations_insert_own"
  on public.session_registrations for insert to authenticated
  with check (user_id = (select auth.uid()));

create policy "session_registrations_delete_own"
  on public.session_registrations for delete to authenticated
  using (user_id = (select auth.uid()));

commit;
