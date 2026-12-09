-- Rehearse on a copy of the existing database before applying to production.
begin;

create schema if not exists gempire_private;
revoke all on schema gempire_private from public;
grant usage on schema gempire_private to authenticated;

create table public.campaigns (
    id uuid primary key default gen_random_uuid(),
    name text not null check (length(trim(name)) > 0)
);
create table public.campaign_members (
    campaign_id uuid not null references public.campaigns on delete cascade,
    user_id uuid not null references auth.users on delete cascade,
    primary key (campaign_id, user_id)
);
create table public.game_masters (
    user_id uuid primary key references auth.users on delete cascade
);

-- Keep all existing characters and maps together until the owner assigns them.
insert into public.campaigns (id, name)
values ('00000000-0000-4000-8000-000000000001', 'Исходная кампания');

alter table public.characters add column campaign_id uuid references public.campaigns;
alter table public.characters add column player_user_id uuid references auth.users on delete set null;
update public.characters set campaign_id = '00000000-0000-4000-8000-000000000001'
where lower(id::text) <> 'pool';
alter table public.maps add column campaign_id uuid references public.campaigns;
update public.maps set campaign_id = '00000000-0000-4000-8000-000000000001';
alter table public.maps alter column campaign_id set not null;
alter table public.map_marks add column player_user_id uuid references auth.users on delete set null;

-- Older databases can contain more than one current map.
with ranked as (
    select id, row_number() over (partition by campaign_id order by updated_at desc, id) as rank
    from public.maps where is_current
)
update public.maps set is_current = false from ranked where maps.id = ranked.id and ranked.rank > 1;
create unique index maps_one_current_per_campaign on public.maps (campaign_id) where is_current;
create index maps_campaign_idx on public.maps (campaign_id);
create index characters_campaign_player_idx on public.characters (campaign_id, player_user_id);
create index campaign_members_user_idx on public.campaign_members (user_id);

alter table public.campaigns enable row level security;
alter table public.campaign_members enable row level security;
alter table public.game_masters enable row level security;
alter table public.characters enable row level security;
alter table public.cards enable row level security;
alter table public.maps enable row level security;
alter table public.map_marks enable row level security;

-- These tables used permissive policies. Replace all earlier rules for them atomically.
do $$
declare policy record;
begin
    for policy in select tablename, policyname from pg_catalog.pg_policies
        where schemaname = 'public' and tablename in ('characters', 'cards', 'maps', 'map_marks')
    loop
        execute format('drop policy %I on public.%I', policy.policyname, policy.tablename);
    end loop;
end $$;

revoke all on public.campaigns, public.campaign_members, public.game_masters,
    public.characters, public.cards, public.maps, public.map_marks from public, anon, authenticated;
grant select on public.campaigns, public.campaign_members, public.game_masters to authenticated;
grant select, update on public.characters to authenticated;
grant select, insert, update, delete on public.cards, public.maps, public.map_marks to authenticated;

create function gempire_private.is_master() returns boolean
language sql stable security definer set search_path = '' as $$
    select exists (select 1 from public.game_masters where user_id = (select auth.uid()));
$$;
create function gempire_private.can_join(campaign uuid) returns boolean
language sql stable security definer set search_path = '' as $$
    select gempire_private.is_master() or exists (
        select 1 from public.campaign_members where campaign_id = campaign and user_id = (select auth.uid())
    );
$$;
create function gempire_private.owns_character(character_id text) returns boolean
language sql stable security definer set search_path = '' as $$
    select exists (select 1 from public.characters c
        where c.id::text = character_id and lower(c.id::text) <> 'pool'
        and c.player_user_id = (select auth.uid()) and gempire_private.can_join(c.campaign_id));
$$;
create function gempire_private.can_play_map(map text) returns boolean
language sql stable security definer set search_path = '' as $$
    select exists (select 1 from public.maps m
        where m.id = map and m.is_current and gempire_private.can_join(m.campaign_id));
$$;
revoke all on all functions in schema gempire_private from public;
grant execute on all functions in schema gempire_private to authenticated;

create policy "read own master role" on public.game_masters
    for select to authenticated using (user_id = (select auth.uid()));
create policy "read own memberships" on public.campaign_members
    for select to authenticated using (user_id = (select auth.uid()));
create policy "list permitted campaigns" on public.campaigns
    for select to authenticated using (gempire_private.can_join(id));

create policy "master manages sheets" on public.characters
    for all to authenticated using ((select gempire_private.is_master())) with check ((select gempire_private.is_master()));
create policy "player reads own sheets" on public.characters for select to authenticated
    using (gempire_private.owns_character(id::text));
create policy "player updates own sheets" on public.characters for update to authenticated
    using (gempire_private.owns_character(id::text))
    with check (player_user_id = (select auth.uid()) and gempire_private.can_join(campaign_id));

create function gempire_private.protect_character_scope() returns trigger
language plpgsql set search_path = '' as $$
begin
    if auth.uid() is not null and not gempire_private.is_master() and (
        new.id is distinct from old.id or new.campaign_id is distinct from old.campaign_id
        or new.player_user_id is distinct from old.player_user_id
    ) then
        raise exception 'Нельзя менять владельца или кампанию листа' using errcode = '42501';
    end if;
    return new;
end;
$$;
create trigger gempire_character_scope before update on public.characters
    for each row execute function gempire_private.protect_character_scope();

create policy "master manages card library" on public.cards
    for all to authenticated using ((select gempire_private.is_master())) with check ((select gempire_private.is_master()));
create policy "player reads assigned cards" on public.cards
    for select to authenticated using (gempire_private.owns_character(owner_id::text));

create policy "master accesses full maps" on public.maps
    for all to authenticated using ((select gempire_private.is_master())) with check ((select gempire_private.is_master()));

create function public.campaign_master_cards(p_campaign uuid) returns setof public.cards
language sql stable security invoker set search_path = '' as $$
    select k.* from public.cards k where gempire_private.is_master() and (
        lower(k.owner_id::text) = 'pool' or exists (
            select 1 from public.characters c where c.id::text = k.owner_id::text and c.campaign_id = p_campaign
        )
    );
$$;
revoke all on function public.campaign_master_cards(uuid) from public, anon, authenticated;
grant execute on function public.campaign_master_cards(uuid) to authenticated;

-- Players receive the projection only, through a dedicated function.
create function public.campaign_player_map(p_campaign uuid)
returns table (id text, name text, is_current boolean, updated_at timestamptz, created_at timestamptz, data jsonb)
language sql stable security definer set search_path = '' as $$
    select m.id, m.name, m.is_current, m.updated_at, m.created_at,
        case when m.data->>'fog' ~ '[012]' then m.data - 'image' else m.data end
    from public.maps m where m.campaign_id = p_campaign and m.is_current
        and gempire_private.can_join(p_campaign);
$$;
revoke all on function public.campaign_player_map(uuid) from public, anon, authenticated;
grant execute on function public.campaign_player_map(uuid) to authenticated;

create function public.campaign_set_current(p_campaign uuid, p_map text) returns void
language plpgsql set search_path = '' as $$
begin
    if not gempire_private.is_master() then
        raise exception 'Нужен доступ мастера' using errcode = '42501';
    end if;
    -- Serialize switches even when the campaign has no current map yet.
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_campaign::text, 0));
    if not exists (select 1 from public.maps where id = p_map and campaign_id = p_campaign) then
        raise exception 'Карта не найдена в кампании' using errcode = 'P0002';
    end if;
    update public.maps set is_current = false, updated_at = now()
    where campaign_id = p_campaign and is_current and id <> p_map;
    update public.maps set is_current = true, updated_at = now()
    where campaign_id = p_campaign and id = p_map;
end;
$$;
revoke all on function public.campaign_set_current(uuid, text) from public, anon, authenticated;
grant execute on function public.campaign_set_current(uuid, text) to authenticated;

create policy "master manages all marks" on public.map_marks
    for all to authenticated using ((select gempire_private.is_master())) with check ((select gempire_private.is_master()));
create policy "player reads visible marks" on public.map_marks for select to authenticated
    using (not hidden and (not deleted or player_user_id = (select auth.uid()))
        and gempire_private.can_play_map(map_id));
create policy "player adds own marks" on public.map_marks for insert to authenticated
    with check (not hidden and player_user_id = (select auth.uid()) and gempire_private.can_play_map(map_id));
create policy "player updates own marks" on public.map_marks for update to authenticated
    using (not hidden and player_user_id = (select auth.uid()) and gempire_private.can_play_map(map_id))
    with check (not hidden and player_user_id = (select auth.uid()) and gempire_private.can_play_map(map_id));

create function gempire_private.protect_mark_scope() returns trigger
language plpgsql set search_path = '' as $$
begin
    if auth.uid() is null or gempire_private.is_master() then return new; end if;
    if tg_op = 'INSERT' then
        new.player_user_id := auth.uid();
    elsif new.id is distinct from old.id or new.map_id is distinct from old.map_id
        or new.player_user_id is distinct from old.player_user_id or new.author is distinct from old.author then
        raise exception 'Нельзя переназначить пометку' using errcode = '42501';
    end if;
    new.data := new.data - 'gm';
    return new;
end;
$$;
create trigger gempire_mark_scope before insert or update on public.map_marks
    for each row execute function gempire_private.protect_mark_scope();

-- Never deliver full maps or deleted records to arbitrary realtime subscribers.
do $$
declare relation text;
begin
    for relation in select tablename from pg_catalog.pg_publication_tables
        where pubname = 'supabase_realtime' and schemaname = 'public'
        and tablename in ('maps', 'map_marks', 'characters', 'cards')
    loop
        execute format('alter publication supabase_realtime drop table public.%I', relation);
    end loop;
end $$;

-- Existing images become private. Strip references to full images from player
-- projections while the map contains fog. Browser-side masking alone exposes the original.
update public.maps set data = data - 'image'
where data->>'fog' ~ '[012]' and data ? 'image';
update storage.buckets set public = false where id = 'maps';
drop policy if exists "maps bucket: read" on storage.objects;
drop policy if exists "maps bucket: upload" on storage.objects;
create function gempire_private.can_read_image(path text) returns boolean
language sql stable security definer set search_path = '' as $$
    select gempire_private.is_master() or exists (
        select 1 from public.maps m
        where m.is_current and gempire_private.can_join(m.campaign_id)
        and coalesce(m.data->>'fog', '') !~ '[012]'
        and (m.data->'image'->>'url' = 'storage:maps/' || path
            or split_part(m.data->'image'->>'url', '/storage/v1/object/public/maps/', 2) = path)
    );
$$;
revoke all on function gempire_private.can_read_image(text) from public;
grant execute on function gempire_private.can_read_image(text) to authenticated;
create policy "map image select" on storage.objects for select to authenticated
    using (bucket_id = 'maps' and gempire_private.can_read_image(name));
create policy "master uploads map image" on storage.objects for insert to authenticated
    with check (bucket_id = 'maps' and (select gempire_private.is_master()));
create policy "restrict map image select" on storage.objects as restrictive for select to authenticated
    using (bucket_id <> 'maps' or gempire_private.can_read_image(name));
create policy "restrict map image upload" on storage.objects as restrictive for insert to authenticated
    with check (bucket_id <> 'maps' or (select gempire_private.is_master()));
create policy "restrict map image update" on storage.objects as restrictive for update to authenticated
    using (bucket_id <> 'maps' or (select gempire_private.is_master()))
    with check (bucket_id <> 'maps' or (select gempire_private.is_master()));
create policy "restrict map image removal" on storage.objects as restrictive for delete to authenticated
    using (bucket_id <> 'maps' or (select gempire_private.is_master()));
create policy "deny unauthenticated map objects" on storage.objects as restrictive for all to anon
    using (bucket_id <> 'maps') with check (bucket_id <> 'maps');

-- Old shared keys cannot bypass campaign access. The browser's master can
-- still use the map reference functions after signing in.
create or replace function public.map_auth(p_key text) returns text
language plpgsql stable security definer set search_path = '' as $$
begin
    if gempire_private.is_master() then return 'мастер'; end if;
    raise exception 'Нужен доступ мастера' using errcode = '42501';
end;
$$;
revoke all on function public.map_auth(text) from public, anon, authenticated;

notify pgrst, 'reload schema';
commit;
