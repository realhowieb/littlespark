-- LittleSpark Studio: what signed-in (HS Finest) accounts keep.
-- Lives in the HS Finest accounts project (hsf-sales-prospector). Safe to run again.
--
-- Only the LittleSpark server touches these, with the project's secret (service role) key.
-- Row level security is on with no policies, so the public anon/publishable key can't read
-- or write anything here.

-- 1. Bookshelf stories and coloring books ------------------------------------
-- kind 'book': one bedtime story (item_id = the story's id)
-- kind 'coloring': one coloring book per child (item_id = 'cb:<child name>')
-- Pictures inside `data` are links to /api/me/img/<sha256>.<ext>, kept in the
-- private storage bucket below, so rows stay small.
create table if not exists public.littlespark_items (
  user_id     uuid not null references auth.users (id) on delete cascade,
  kind        text not null,
  item_id     text not null,
  title       text,
  data        jsonb not null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (user_id, kind, item_id),
  constraint littlespark_items_kind check (kind in ('book', 'coloring')),
  constraint littlespark_items_item_id_len check (char_length(item_id) between 1 and 80),
  constraint littlespark_items_size check (pg_column_size(data) <= 2000000)
);

create index if not exists littlespark_items_user_kind_idx
  on public.littlespark_items (user_id, kind, updated_at desc);

-- 2. Pictures made per account per day (UTC) ----------------------------------
create table if not exists public.littlespark_usage (
  user_id  uuid not null references auth.users (id) on delete cascade,
  day      date not null default (now() at time zone 'utc')::date,
  images   integer not null default 0,
  primary key (user_id, day)
);

-- Counts one picture if the account is under its daily limit.
-- Returns the new count for today, or -1 when the limit is already reached.
create or replace function public.littlespark_take_image(p_user uuid, p_limit integer)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  n integer;
begin
  insert into public.littlespark_usage as u (user_id, day, images)
  values (p_user, (now() at time zone 'utc')::date, 1)
  on conflict (user_id, day) do update
    set images = u.images + 1
    where u.images < p_limit
  returning images into n;
  return coalesce(n, -1);
end;
$$;

-- 3. Row level security: server only ------------------------------------------
alter table public.littlespark_items enable row level security;
alter table public.littlespark_usage enable row level security;

revoke all on public.littlespark_items from anon, authenticated;
revoke all on public.littlespark_usage from anon, authenticated;
revoke all on function public.littlespark_take_image(uuid, integer) from public, anon, authenticated;
grant execute on function public.littlespark_take_image(uuid, integer) to service_role;

-- 4. Private picture bucket -----------------------------------------------------
-- Objects: <user id>/<sha256>.<png|jpg|webp>. Not public; the server streams them.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('littlespark', 'littlespark', false, 10485760, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;
