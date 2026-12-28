-- WASEEM Coconut Pure Oil: safe shared app data table
-- This adds ONE new table and does not modify or delete existing records/tables.
create table if not exists public.waseem_app_data (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  records jsonb not null default '{"loads":[],"bottles":[],"shops":[],"sales":[],"payments":[],"bottlePayments":[]}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.waseem_app_data enable row level security;

drop policy if exists "waseem_app_data_select_own" on public.waseem_app_data;
create policy "waseem_app_data_select_own"
on public.waseem_app_data for select
to authenticated
using (auth.uid() = owner_id);

drop policy if exists "waseem_app_data_insert_own" on public.waseem_app_data;
create policy "waseem_app_data_insert_own"
on public.waseem_app_data for insert
to authenticated
with check (auth.uid() = owner_id);

drop policy if exists "waseem_app_data_update_own" on public.waseem_app_data;
create policy "waseem_app_data_update_own"
on public.waseem_app_data for update
to authenticated
using (auth.uid() = owner_id)
with check (auth.uid() = owner_id);
