begin;
create or replace function gempire_private.valid_layers(l jsonb) returns boolean
language plpgsql immutable set search_path='' as $$
declare
    entry record;
    cell jsonb;
    mark jsonb;
begin
    if jsonb_typeof(l) is distinct from 'object'
        or jsonb_typeof(l->'cells') is distinct from 'object'
        or jsonb_typeof(l->'marks') is distinct from 'array'
        or octet_length(l::text)>65536 then return false; end if;
    if jsonb_array_length(l->'marks')>80 then return false; end if;

    for entry in select * from jsonb_each(l->'cells') loop
        cell:=entry.value;
        if entry.key !~ '^(0|[1-9][0-9]{0,2})$'
            or jsonb_typeof(cell) is distinct from 'object'
            or coalesce(cell->>'t','?') not in ('','forest','conifer','water','swamp','wetwood','mountains','hills','plains','plateau')
            or jsonb_typeof(cell->'h') is distinct from 'number' or cell->>'h' !~ '^-?[0-9]{1,3}$'
            then return false; end if;
        if entry.key::int>=160 or abs((cell->>'h')::int)>100 then return false; end if;
        if cell ? 'size' and (cell->>'t' in ('','water','hills') or
            cell->'size' not in ('0.5'::jsonb,'1.25'::jsonb,'2.5'::jsonb,'3.75'::jsonb,'5'::jsonb,'7.5'::jsonb,'10'::jsonb))
            then return false; end if;
    end loop;

    for mark in select value from jsonb_array_elements(l->'marks') loop
        if coalesce(mark->>'kind','?') not in ('line','cone30','cone','cone90','circle','box')
            or jsonb_typeof(mark->'a') is distinct from 'number' or mark->>'a' !~ '^[0-9]{1,3}$'
            or jsonb_typeof(mark->'b') is distinct from 'number' or mark->>'b' !~ '^[0-9]{1,3}$'
            then return false; end if;
        if greatest((mark->>'a')::int,(mark->>'b')::int)>=160
            or (mark->'a'=mark->'b' and mark->>'kind'<>'box') then return false; end if;
        if mark ? 'effect' and coalesce(mark->>'effect','?') not in ('plain','fire','frost','poison','smoke','lightning')
            then return false; end if;
        if mark ? 'color' and (jsonb_typeof(mark->'color')<>'string' or mark->>'color' !~ '^#[0-9A-Fa-f]{6}$')
            then return false; end if;
        if mark ? 'label' and (jsonb_typeof(mark->'label')<>'string' or length(mark->>'label')>48 or mark->>'label' ~ '[[:cntrl:]]')
            then return false; end if;
    end loop;
    return true;
end;
$$;

create function gempire_private.valid_enemy_book(book jsonb) returns boolean
language plpgsql immutable set search_path='' as $$
declare section record; field record; die record; face jsonb;
begin
    if jsonb_typeof(book) is distinct from 'object' or octet_length(book::text)>65536 then return false; end if;
    for section in select * from jsonb_each(book) loop
        if jsonb_typeof(section.value)<>'object' then return false; end if;
        if section.key='sheet' then
            for field in select * from jsonb_each(section.value) loop
                if field.key in ('notes','abilities') then
                    if jsonb_typeof(field.value)<>'string' or length(field.value#>>'{}')>4000 then return false; end if;
                elsif field.key in ('stat_flesh','stat_method','stat_will','hp_current','hp_max','armor','willpower_current','willpower_max') then
                    if jsonb_typeof(field.value)<>'number' or field.value::text !~ '^-?[0-9]{1,4}$' then return false; end if;
                    if field.key like 'stat_%' and field.value::int not between 1 and 5 then return false; end if;
                    if field.key<>'hp_current' and field.value::int<0 then return false; end if;
                else return false; end if;
            end loop;
        elsif section.key in ('free','initiative') then
            if section.value-array['sides','faces','stance']<>'{}' or jsonb_typeof(section.value->'sides') is distinct from 'array'
                or jsonb_typeof(section.value->'faces') is distinct from 'array' then return false; end if;
            if jsonb_array_length(section.value->'sides')>30
                or jsonb_array_length(section.value->'faces') not in (0,jsonb_array_length(section.value->'sides')) then return false; end if;
            if section.key='initiative' and coalesce(section.value->>'stance','') not in ('Плоть','Метод','Воля')
                or section.key='free' and section.value?'stance' then return false; end if;
            for die in select * from jsonb_array_elements(section.value->'sides') with ordinality loop
                if die.value not in ('4','6','8','12','20') then return false; end if;
                face:=section.value->'faces'->(die.ordinality::int-1);
                if face is not null then
                    if jsonb_typeof(face)<>'number' or face::text !~ '^-?[0-9]{1,2}$' then return false; end if;
                    if abs(face::int) not between 1 and die.value::int or (section.key='free' and face::int<0) then return false; end if;
                end if;
            end loop;
        else return false; end if;
    end loop;
    return true;
end;
$$;
revoke all on function gempire_private.valid_enemy_book(jsonb) from public,anon,authenticated;

create table public.table_enemy_sheets(
    campaign_id uuid not null, enemy_id uuid not null, book jsonb not null check(gempire_private.valid_enemy_book(book)),
    primary key(campaign_id,enemy_id),
    foreign key(campaign_id,enemy_id) references public.table_tokens(campaign_id,user_id) on delete cascade
);
alter table public.table_enemy_sheets enable row level security;
revoke all on public.table_enemy_sheets from public,anon,authenticated;
grant select on public.table_enemy_sheets to authenticated;
create policy "masters read enemy sheets" on public.table_enemy_sheets for select to authenticated
using (gempire_private.is_master() and gempire_private.can_join(campaign_id));

create function public.table_gm_snapshot(p_campaign uuid,p_field boolean) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
begin
    if not gempire_private.is_master() or not gempire_private.can_join(p_campaign) then raise insufficient_privilege; end if;
    return public.table_board_snapshot(p_campaign,p_field) || jsonb_build_object('enemy_books',coalesce((
        select jsonb_object_agg(enemy_id,book) from public.table_enemy_sheets where campaign_id=p_campaign),'{}'));
end;
$$;

create function public.table_enemy_write(p_campaign uuid,p_user uuid,p_section text,p_expected jsonb,p_value jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare book_data jsonb;
begin
    if not gempire_private.is_master() or not gempire_private.can_join(p_campaign) then raise insufficient_privilege; end if;
    if p_section is null or p_section not in ('sheet','free','initiative') or p_value is null then raise invalid_parameter_value; end if;
    perform 1 from public.table_tokens where campaign_id=p_campaign and user_id=p_user and enemy for update;
    if not found then raise serialization_failure; end if;
    select book into book_data from public.table_enemy_sheets where campaign_id=p_campaign and enemy_id=p_user;
    book_data:=coalesce(book_data,'{}');
    if book_data->p_section is distinct from p_expected then raise serialization_failure; end if;
    insert into public.table_enemy_sheets values(p_campaign,p_user,book_data || jsonb_build_object(p_section,p_value))
        on conflict(campaign_id,enemy_id) do update set book=excluded.book;
end;
$$;

-- A deletion and its undo preserve the master's sheet along with the original token identity.
create function public.table_enemy_piece(p_campaign uuid,p_user uuid,p_expected jsonb,p_target jsonb,p_book jsonb) returns void
language plpgsql security definer set search_path='' as $$
begin
    if not gempire_private.is_master() or not gempire_private.can_join(p_campaign) then raise insufficient_privilege; end if;
    perform pg_advisory_xact_lock(hashtextextended(p_campaign::text || ':field',0));
    perform 1 from public.table_tokens where campaign_id=p_campaign and user_id=p_user for update;
    if p_target is null and coalesce((select book from public.table_enemy_sheets where campaign_id=p_campaign and enemy_id=p_user),'{}')
        is distinct from p_book then raise serialization_failure; end if;
    perform public.table_edit_enemy(p_campaign,p_user,p_expected,p_target);
    if p_expected is null and p_book<>'{}' then
        insert into public.table_enemy_sheets values(p_campaign,p_user,p_book);
    end if;
end;
$$;

-- Imported enemies receive fresh IDs; their unique occupied cell identifies the corresponding sheet.
create function public.table_load_encounter(p_campaign uuid,p_data jsonb) returns void
language plpgsql security definer set search_path='' as $$
begin
    if not gempire_private.is_master() or not gempire_private.can_join(p_campaign) then raise insufficient_privilege; end if;
    perform public.table_board_edit(p_campaign,'load',p_data);
    insert into public.table_enemy_sheets(campaign_id,enemy_id,book)
        select p_campaign,t.user_id,e->'book' from jsonb_array_elements(p_data->'enemies') e
        join public.table_tokens t on t.campaign_id=p_campaign and t.enemy and t.x=(e->>'x')::int and t.y=(e->>'y')::int
        where e?'book';
end;
$$;

revoke all on function public.table_gm_snapshot(uuid,boolean),public.table_enemy_write(uuid,uuid,text,jsonb,jsonb),
    public.table_enemy_piece(uuid,uuid,jsonb,jsonb,jsonb),public.table_load_encounter(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.table_gm_snapshot(uuid,boolean),public.table_enemy_write(uuid,uuid,text,jsonb,jsonb),
    public.table_enemy_piece(uuid,uuid,jsonb,jsonb,jsonb),public.table_load_encounter(uuid,jsonb) to authenticated;
notify pgrst,'reload schema';
commit;
