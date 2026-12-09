-- Run with psql on an empty disposable PostgreSQL database.
\set ON_ERROR_STOP on
do $$
begin
    if not exists (select from pg_roles where rolname = 'anon') then create role anon; end if;
    if not exists (select from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
end
$$;
create schema auth;
create schema storage;
create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth, storage to anon, authenticated;
create table storage.buckets (id text primary key, name text, public boolean);
create table storage.objects (id uuid default gen_random_uuid(), bucket_id text, name text);
alter table storage.objects enable row level security;
grant select, insert, update, delete on storage.objects to anon, authenticated;
create table public.characters (id text primary key, char_name text, notes text);
create table public.cards (id uuid primary key default gen_random_uuid(), owner_id text, card_title text);
alter table public.characters enable row level security;
alter table public.cards enable row level security;
grant select, insert, update, delete on public.characters, public.cards to anon, authenticated;
create policy legacy_characters on public.characters for all using (true) with check (true);
create policy legacy_cards on public.cards for all using (true) with check (true);
create publication supabase_realtime;

\ir ../map-setup.sql

insert into public.characters values ('a', 'А', 'Лист А'), ('b', 'Б', 'Лист Б'), ('Pool', 'Пул', null);
insert into public.cards (owner_id, card_title) values ('a', 'Карточка А'), ('b', 'Карточка Б'), ('Pool', 'Шаблон');
insert into public.maps (id, name, is_current, data, gm_data) values
    ('map-a', 'Карта А', true, '{"fog":"0","image":{"url":"storage:maps/hidden.webp"}}', '{"secret":"GM A"}'),
    ('map-a-next', 'Другая карта А', false, '{}', '{}'),
    ('map-b', 'Карта Б', false, '{"image":{"url":"storage:maps/shared.webp"}}', '{"secret":"GM B"}');
insert into public.map_marks (id, map_id, kind, hidden)
values ('hidden', 'map-a', 'marker', true), ('b-visible', 'map-b', 'marker', false);
insert into storage.objects (bucket_id, name) values ('maps', 'hidden.webp'), ('maps', 'shared.webp');
insert into auth.users values ('10000000-0000-4000-8000-000000000001'),
    ('10000000-0000-4000-8000-000000000002'), ('10000000-0000-4000-8000-000000000003'),
    ('10000000-0000-4000-8000-000000000004');

\ir ../migrations/20261208000000_campaign_access.sql

insert into public.campaigns values ('00000000-0000-4000-8000-000000000002', 'Кампания Б');
insert into public.game_masters values ('10000000-0000-4000-8000-000000000001');
insert into public.campaign_members values
    ('00000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002'),
    ('00000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000003'),
    ('00000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000004');
update public.characters set player_user_id = '10000000-0000-4000-8000-000000000002' where id = 'a';
update public.characters set player_user_id = '10000000-0000-4000-8000-000000000003',
    campaign_id = '00000000-0000-4000-8000-000000000002' where id = 'b';
update public.maps set campaign_id = '00000000-0000-4000-8000-000000000002', is_current = true where id = 'map-b';

-- A later map write cannot accidentally expose a full image through the API while fog covers it.
update public.maps set data = jsonb_set(data, '{image}', '{"url":"storage:maps/hidden.webp"}')
where id = 'map-a';

set role anon;
do $$
begin
    if has_table_privilege(current_user, 'public.maps', 'select')
        or has_table_privilege(current_user, 'public.characters', 'update')
        or has_function_privilege(current_user, 'public.campaign_player_map(uuid)', 'execute')
        or exists (select from storage.objects) then
        raise exception 'Anonymous role retains game access';
    end if;
end
$$;

set role authenticated;
set request.jwt.claim.sub = '10000000-0000-4000-8000-000000000002';
do $$
declare n integer;
begin
    if (select array_agg(id) from public.characters) is distinct from array['a']
        or (select array_agg(owner_id) from public.cards) is distinct from array['a']
        or (select count(*) from public.campaigns) <> 1
        or exists (select from public.maps)
        or exists (select from public.campaign_player_map('00000000-0000-4000-8000-000000000002'))
        or not exists (select from public.campaign_player_map('00000000-0000-4000-8000-000000000001')
            where id = 'map-a' and not (data ? 'image'))
        or exists (select from public.map_marks)
        or exists (select from storage.objects)
        or exists (select from public.campaign_master_cards('00000000-0000-4000-8000-000000000001')) then
        raise exception 'Player A visibility is incorrect';
    end if;

    update public.characters set notes = 'Правка А' where id = 'a';
    get diagnostics n = row_count;
    if n <> 1 then raise exception 'Player cannot edit own sheet'; end if;
    update public.characters set notes = 'Нельзя изменить' where id = 'b';
    get diagnostics n = row_count;
    if n <> 0 then raise exception 'Player can edit another sheet'; end if;
    begin
        update public.characters set campaign_id = '00000000-0000-4000-8000-000000000002' where id = 'a';
        raise exception 'Player can move a sheet';
    exception when insufficient_privilege then null;
    end;
    begin
        perform public.campaign_set_current('00000000-0000-4000-8000-000000000001', 'map-a-next');
        raise exception 'Player can publish a map';
    exception when insufficient_privilege then null;
    end;
    begin
        perform public.map_get('unused', 'map-a');
        raise exception 'Legacy API can obtain full map';
    exception when insufficient_privilege then null;
    end;
    insert into public.map_marks (id, map_id, kind, data)
    values ('a-mark', 'map-a', 'label', '{"text":"текст","gm":true}')
    on conflict (id) do update set data = excluded.data;
    insert into public.map_marks (id, map_id, kind, data)
    values ('a-mark', 'map-a', 'label', '{"text":"правка","gm":true}')
    on conflict (id) do update set data = excluded.data;
    if not exists (select from public.map_marks where id = 'a-mark' and not (data ? 'gm')
        and player_user_id = auth.uid() and data->>'text' = 'правка') then
        raise exception 'Mark ownership not enforced';
    end if;
    begin
        insert into public.map_marks (id, map_id, kind) values ('rejected', 'map-b', 'label');
        raise exception 'Player can write marks in another campaign';
    exception when insufficient_privilege then null;
    end;
end
$$;

set request.jwt.claim.sub = '10000000-0000-4000-8000-000000000004';
do $$
declare n integer;
begin
    if exists (select from public.characters) or exists (select from public.cards)
        or (select array_agg(id) from public.map_marks) is distinct from array['a-mark'] then
        raise exception 'Campaign membership leaks another character or hides visible marks';
    end if;
    update public.map_marks set deleted = true where id = 'a-mark';
    get diagnostics n = row_count;
    if n <> 0 then raise exception 'Player can delete someone else''s mark'; end if;
end
$$;

set request.jwt.claim.sub = '10000000-0000-4000-8000-000000000003';
do $$
begin
    if (select array_agg(id) from public.characters) is distinct from array['b']
        or (select array_agg(id) from public.map_marks) is distinct from array['b-visible']
        or (select array_agg(name) from storage.objects) is distinct from array['shared.webp'] then
        raise exception 'Player B visibility is incorrect';
    end if;
end
$$;

set request.jwt.claim.sub = '10000000-0000-4000-8000-000000000001';
do $$
begin
    if (select count(*) from public.campaigns) <> 2
        or (select array_agg(owner_id order by owner_id) from public.campaign_master_cards('00000000-0000-4000-8000-000000000001'))
            is distinct from array['Pool', 'a']
        or (select array_agg(owner_id order by owner_id) from public.campaign_master_cards('00000000-0000-4000-8000-000000000002'))
            is distinct from array['Pool', 'b']
        or not exists (select from public.maps where gm_data->>'secret' = 'GM B')
        or (select count(*) from storage.objects) <> 2 then
        raise exception 'Master scope or shared library is incorrect';
    end if;
    perform public.campaign_set_current('00000000-0000-4000-8000-000000000001', 'map-a-next');
    if (select count(*) from public.maps where is_current) <> 2
        or exists (select from public.maps where id = 'map-a' and is_current) then
        raise exception 'Changing active map affected another campaign';
    end if;
end
$$;

reset role;
delete from public.campaign_members where user_id = '10000000-0000-4000-8000-000000000002';
set role authenticated;
set request.jwt.claim.sub = '10000000-0000-4000-8000-000000000002';
do $$
begin
    if exists (select from public.characters)
        or exists (select from public.cards)
        or exists (select from public.campaigns)
        or exists (select from public.campaign_player_map('00000000-0000-4000-8000-000000000001')) then
        raise exception 'Revoked membership retains access';
    end if;
end
$$;
