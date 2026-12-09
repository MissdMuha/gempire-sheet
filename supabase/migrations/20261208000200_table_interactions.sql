begin;

-- Positive initiative faces are available, negative faces retain a spent die's value.
create function public.table_mark_initiative_die(p_roll uuid, p_position integer, p_used boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
    update public.table_rolls set faces[p_position] = abs(faces[p_position]) * case when p_used then -1 else 1 end
    where id = p_roll and mode = 'initiative' and p_used is not null
        and gempire_private.can_join(campaign_id) and (user_id = auth.uid() or gempire_private.is_master())
        and p_position between 1 and cardinality(faces) and faces[p_position] <> 0;
    if not found then raise exception 'Бросок изменился или недоступен' using errcode = '42501'; end if;
end;
$$;

create or replace function public.table_remove_die(p_roll uuid, p_position integer) returns void
language plpgsql security definer set search_path = '' as $$
begin
    update public.table_rolls set faces[p_position] =
        case when mode = 'initiative' then -abs(faces[p_position]) else 0 end
    where id = p_roll and gempire_private.can_join(campaign_id)
        and (user_id = auth.uid() or gempire_private.is_master()) and p_position between 1 and cardinality(faces);
    if not found then raise exception 'Бросок изменился или недоступен' using errcode = '42501'; end if;
end;
$$;

alter table public.table_tokens add column from_x smallint, add column from_y smallint;

create function public.table_confirm_move(p_campaign uuid, p_user uuid, p_x integer, p_y integer, p_from_x integer, p_from_y integer)
returns void language plpgsql security definer set search_path = '' as $$
begin
    if not gempire_private.can_join(p_campaign) or p_user is null
        or (p_user <> auth.uid() and not gempire_private.is_master()) then raise insufficient_privilege; end if;
    if p_from_x is null and p_from_y is null and p_user = auth.uid() then
        insert into public.table_tokens(campaign_id,user_id,actor,x,y)
        values(p_campaign,p_user,gempire_private.table_actor(p_campaign),p_x,p_y)
        on conflict (campaign_id,user_id) do nothing;
    else
        update public.table_tokens set from_x = x, from_y = y, x = p_x, y = p_y
        where campaign_id = p_campaign and user_id = p_user and x = p_from_x and y = p_from_y;
    end if;
    if not found then raise exception 'Исходная клетка изменилась' using errcode = '40001'; end if;
end;
$$;

-- Older table clients also leave a trail when they commit a move.
create or replace function public.table_move_token(p_campaign uuid, p_user uuid, p_x integer, p_y integer)
returns void language plpgsql security definer set search_path = '' as $$
declare old_x integer; old_y integer;
begin
    select x,y into old_x,old_y from public.table_tokens where campaign_id = p_campaign and user_id = p_user;
    perform public.table_confirm_move(p_campaign,p_user,p_x,p_y,old_x,old_y);
end;
$$;

revoke all on function public.table_confirm_move(uuid,uuid,integer,integer,integer,integer),
    public.table_mark_initiative_die(uuid,integer,boolean) from public, anon, authenticated;
grant execute on function public.table_confirm_move(uuid,uuid,integer,integer,integer,integer),
    public.table_mark_initiative_die(uuid,integer,boolean) to authenticated;

-- A prepared pool is shared separately so a player can edit it before committing a roll.
create table public.table_drafts (
    campaign_id uuid not null references public.campaigns on delete cascade,
    user_id uuid not null references auth.users on delete cascade,
    mode text not null check (mode in ('free','initiative')),
    actor text not null,
    base_roll uuid,
    sides smallint[] not null,
    primary key(campaign_id,user_id,mode)
);
alter table public.table_drafts enable row level security;
revoke all on public.table_drafts from public, anon, authenticated;
grant select on public.table_drafts to authenticated;
create policy "campaign reads prepared dice" on public.table_drafts for select to authenticated
    using (gempire_private.can_join(campaign_id));

create function public.table_prepare_pool(p_campaign uuid, p_mode text, p_base uuid, p_sides integer[])
returns void language plpgsql security definer set search_path = '' as $$
begin
    if not gempire_private.can_join(p_campaign) then raise insufficient_privilege; end if;
    if p_mode is null or p_mode not in ('free','initiative') or p_sides is null
        or cardinality(p_sides) > 30 or coalesce(array_ndims(p_sides),1) <> 1
        or exists(select from unnest(p_sides) s where s is null or s not in (4,6,8,12,20))
        then raise exception 'Проверьте набор кубов' using errcode = '22023'; end if;
    -- Serialize preparation with a new roll, including the very first roll.
    perform pg_advisory_xact_lock(hashtextextended(p_campaign::text || auth.uid()::text || p_mode, 0));
    if (select id from public.table_rolls where campaign_id=p_campaign and user_id=auth.uid() and mode=p_mode)
        is distinct from p_base then return; end if;
    insert into public.table_drafts(campaign_id,user_id,mode,actor,base_roll,sides)
        values(p_campaign,auth.uid(),p_mode,gempire_private.table_actor(p_campaign),p_base,p_sides)
        on conflict(campaign_id,user_id,mode) do update set sides=excluded.sides, base_roll=excluded.base_roll, actor=excluded.actor;
end;
$$;
create function gempire_private.clear_prepared_pool() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    perform pg_advisory_xact_lock(hashtextextended(new.campaign_id::text || new.user_id::text || new.mode, 0));
    delete from public.table_drafts where campaign_id=new.campaign_id and user_id=new.user_id and mode=new.mode;
    return new;
end;
$$;
create trigger clear_prepared_pool before insert on public.table_rolls
    for each row execute function gempire_private.clear_prepared_pool();

-- Read the shared tray in one request and fetch the field only when it is open.
create function public.table_snapshot(p_campaign uuid, p_field boolean)
returns jsonb language sql stable security invoker set search_path = '' as $$
    select jsonb_build_object(
        'rolls', coalesce((select jsonb_agg(to_jsonb(r) order by r.rolled_at desc) from public.table_rolls r where r.campaign_id=p_campaign),'[]'),
        'drafts',coalesce((select jsonb_agg(to_jsonb(d) order by d.user_id,d.mode) from public.table_drafts d where d.campaign_id=p_campaign),'[]'),
        'tokens',case when p_field then coalesce((select jsonb_agg(to_jsonb(t) order by t.user_id) from public.table_tokens t where t.campaign_id=p_campaign),'[]') end);
$$;
revoke all on function gempire_private.clear_prepared_pool() from public, anon, authenticated;
revoke all on function public.table_snapshot(uuid,boolean), public.table_prepare_pool(uuid,text,uuid,integer[]) from public,anon,authenticated;
grant execute on function public.table_snapshot(uuid,boolean), public.table_prepare_pool(uuid,text,uuid,integer[]) to authenticated;

notify pgrst, 'reload schema';
commit;
