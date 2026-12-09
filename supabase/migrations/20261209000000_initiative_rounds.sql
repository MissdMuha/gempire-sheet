begin;

create table public.table_initiative_rounds(
    campaign_id uuid primary key references public.campaigns on delete cascade,
    number integer not null,
    started_at timestamptz not null,
    waiting_enemies uuid[] not null
);
alter table public.table_initiative_rounds enable row level security;
revoke all on public.table_initiative_rounds from public,anon,authenticated;
grant select on public.table_initiative_rounds to authenticated;
create policy "masters read round status" on public.table_initiative_rounds for select to authenticated
    using (gempire_private.is_master() and gempire_private.can_join(campaign_id));

create function public.table_next_round(p_campaign uuid,p_expected integer) returns void
language plpgsql security definer set search_path='' as $$
declare n integer;
begin
    if not gempire_private.is_master() or not gempire_private.can_join(p_campaign) then raise insufficient_privilege; end if;
    perform pg_advisory_xact_lock(hashtextextended(p_campaign::text || ':field',0));
    select number into n from public.table_initiative_rounds where campaign_id=p_campaign;
    if coalesce(n,1) is distinct from p_expected then raise serialization_failure;end if;
    insert into public.table_initiative_rounds values(p_campaign,p_expected+1,clock_timestamp(),
        array(select enemy_id from public.table_enemy_sheets where campaign_id=p_campaign and jsonb_array_length(book->'initiative'->'faces')>0))
        on conflict(campaign_id) do update set number=excluded.number,started_at=excluded.started_at,waiting_enemies=excluded.waiting_enemies;
end;
$$;

-- A reroll can produce exactly the same faces. Only an explicit throw ends the wait.
create function public.table_cast_enemy_initiative(p_campaign uuid,p_user uuid,p_expected jsonb,p_value jsonb) returns void
language plpgsql security definer set search_path='' as $$
begin
    if not gempire_private.is_master() or not gempire_private.can_join(p_campaign) then raise insufficient_privilege; end if;
    perform pg_advisory_xact_lock(hashtextextended(p_campaign::text || ':field',0));
    if p_expected is null or (p_expected-'faces') is distinct from (p_value-'faces') or
        jsonb_typeof(p_value->'faces') is distinct from 'array' then raise invalid_parameter_value; end if;
    if jsonb_array_length(p_value->'faces')=0 or exists(select from jsonb_array_elements(p_value->'faces') f where f::text !~ '^[1-9][0-9]?$')
        then raise invalid_parameter_value; end if;
    perform public.table_enemy_write(p_campaign,p_user,'initiative',p_expected,p_value);
    update public.table_initiative_rounds set waiting_enemies=array_remove(waiting_enemies,p_user)
        where campaign_id=p_campaign and p_user=any(waiting_enemies);
end;
$$;

create or replace function public.table_gm_snapshot(p_campaign uuid,p_field boolean) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
begin
    if not gempire_private.is_master() or not gempire_private.can_join(p_campaign) then raise insufficient_privilege; end if;
    return public.table_board_snapshot(p_campaign,p_field) || jsonb_build_object(
        'enemy_books',coalesce((select jsonb_object_agg(enemy_id,book) from public.table_enemy_sheets where campaign_id=p_campaign),'{}'),
        'round',(select jsonb_build_object('number',s.number,'waiting_enemies',s.waiting_enemies,'previous_rolls',
            array(select r.id from public.table_rolls r where r.campaign_id=p_campaign and r.mode='initiative' and r.rolled_at<s.started_at))
            from public.table_initiative_rounds s where s.campaign_id=p_campaign));
end;
$$;

-- Loading a prepared encounter starts its own tracker in the same transaction.
alter function public.table_board_edit(uuid,text,jsonb) rename to table_edit_with_layers;
alter function public.table_edit_with_layers(uuid,text,jsonb) set schema gempire_private;
revoke all on function gempire_private.table_edit_with_layers(uuid,text,jsonb) from public,anon,authenticated;
create function public.table_board_edit(p_campaign uuid,p_action text,p_data jsonb) returns void
language plpgsql security definer set search_path='' as $$
begin
    perform gempire_private.table_edit_with_layers(p_campaign,p_action,p_data);
    if p_action='load' then delete from public.table_initiative_rounds where campaign_id=p_campaign; end if;
end;
$$;
revoke all on function public.table_next_round(uuid,integer),public.table_cast_enemy_initiative(uuid,uuid,jsonb,jsonb),
    public.table_board_edit(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.table_next_round(uuid,integer),public.table_cast_enemy_initiative(uuid,uuid,jsonb,jsonb),
    public.table_board_edit(uuid,text,jsonb) to authenticated;
notify pgrst,'reload schema';
commit;
