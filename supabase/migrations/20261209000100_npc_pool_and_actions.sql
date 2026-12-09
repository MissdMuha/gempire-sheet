begin;

-- Master accounts operate pieces, but have no piece of their own.
delete from public.table_tokens t using public.game_masters m where not t.enemy and t.user_id=m.user_id;
create or replace function gempire_private.table_token_owner() returns trigger language plpgsql security definer set search_path='' as $$
begin
    if not new.enemy then
        if exists(select from public.game_masters where user_id=new.user_id) then raise insufficient_privilege; end if;
        new.owner_id:=new.user_id;
    end if;
    return new;
end; $$;
create function gempire_private.remove_master_piece() returns trigger language plpgsql security definer set search_path='' as $$
begin delete from public.table_tokens where not enemy and user_id=new.user_id;return new;end; $$;
create trigger gm_owns_no_piece after insert or update on public.game_masters for each row execute function gempire_private.remove_master_piece();

alter table public.table_tokens add column side text not null default 'enemy' check(side in ('ally','enemy'));
create table public.table_npc_library(
    campaign_id uuid not null references public.campaigns on delete cascade, id uuid not null,
    name text not null,side text not null check(side in ('ally','enemy')),icon text not null,
    image text,book jsonb not null default '{}', primary key(campaign_id,id)
);
alter table public.table_npc_library enable row level security;
revoke all on public.table_npc_library from public,anon,authenticated;
grant select on public.table_npc_library to authenticated;
create policy "masters read campaign NPCs" on public.table_npc_library for select to authenticated using(gempire_private.is_master() and gempire_private.can_join(campaign_id));

-- Keep the sheet, stance and dice formulas. Rolled faces belong to an encounter.
create function gempire_private.npc_base(book jsonb) returns jsonb language sql immutable set search_path='' as $$
    select coalesce(jsonb_object_agg(key,case when key in ('free','initiative') then value || '{"faces":[]}' else value end),'{}')
    from jsonb_each(book);
$$;
create function gempire_private.keep_npc(c uuid,u uuid) returns void language sql set search_path='' as $$
    insert into public.table_npc_library(campaign_id,id,name,side,icon,image,book)
    select c,t.user_id,t.actor,t.side,t.icon,a.data,gempire_private.npc_base(s.book)
    from public.table_tokens t left join public.table_art a on a.campaign_id=c and a.id=t.image_key
    left join public.table_enemy_sheets s on s.campaign_id=c and s.enemy_id=t.user_id
    where t.campaign_id=c and t.user_id=u and t.enemy
    on conflict(campaign_id,id) do update set name=excluded.name,side=excluded.side,icon=excluded.icon,image=excluded.image;
$$;
select gempire_private.keep_npc(campaign_id,user_id) from public.table_tokens where enemy;
create function gempire_private.keep_npc_sheet() returns trigger language plpgsql security definer set search_path='' as $$
begin
    update public.table_npc_library set book=gempire_private.npc_base(new.book) where campaign_id=new.campaign_id and id=new.enemy_id;
    return new;
end; $$;
create trigger npc_sheet_saved after insert or update on public.table_enemy_sheets for each row execute function gempire_private.keep_npc_sheet();

alter function public.table_enemy_piece(uuid,uuid,jsonb,jsonb,jsonb) set schema gempire_private;
revoke all on function gempire_private.table_enemy_piece(uuid,uuid,jsonb,jsonb,jsonb) from public,anon,authenticated;
create function public.table_enemy_piece(p_campaign uuid,p_user uuid,p_expected jsonb,p_target jsonb,p_book jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare oldside text;
begin
    if not gempire_private.is_master() or not gempire_private.can_join(p_campaign) then raise insufficient_privilege;end if;
    perform pg_advisory_xact_lock(hashtextextended(p_campaign::text || ':field',0));
    select side into oldside from public.table_tokens where campaign_id=p_campaign and user_id=p_user and enemy;
    if p_expected?'side' and oldside is distinct from p_expected->>'side' then raise serialization_failure;end if;
    perform gempire_private.table_enemy_piece(p_campaign,p_user,p_expected-'side',p_target-'side',p_book);
    if p_target is not null then
        update public.table_tokens set side=coalesce(p_target->>'side',oldside,'enemy') where campaign_id=p_campaign and user_id=p_user;
        perform gempire_private.keep_npc(p_campaign,p_user);
    end if;
end; $$;

create function public.table_place_npc(p_campaign uuid,p_user uuid,p_x integer,p_y integer) returns void
language plpgsql security definer set search_path='' as $$
declare npc public.table_npc_library;
begin
    if not gempire_private.is_master() or not gempire_private.can_join(p_campaign) then raise insufficient_privilege;end if;
    perform pg_advisory_xact_lock(hashtextextended(p_campaign::text || ':field',0));
    select * into strict npc from public.table_npc_library where campaign_id=p_campaign and id=p_user;
    perform public.table_enemy_piece(p_campaign,p_user,null,jsonb_build_object('name',npc.name,'side',npc.side,'icon',npc.icon,'image',npc.image,'x',p_x,'y',p_y),npc.book);
end; $$;

create or replace function public.table_board_edit(p_campaign uuid,p_action text,p_data jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare item jsonb; fresh uuid; dest uuid; faction text; used uuid[]:='{}';
begin
    if p_action='load' then
        if not gempire_private.is_master() or not gempire_private.can_join(p_campaign) then raise insufficient_privilege;end if;
        -- Older exported scenes may still contain a GM token.
        p_data:=jsonb_set(p_data,'{players}',coalesce((select jsonb_agg(p) from jsonb_array_elements(p_data->'players') p
            where p->>'id'<>'gm' and not exists(select from public.game_masters where user_id::text=p->>'id')),'[]'));
    end if;
    perform gempire_private.table_edit_with_layers(p_campaign,p_action,p_data);
    if p_action='enemy' then perform gempire_private.keep_npc(p_campaign,(p_data->>'id')::uuid);end if;
    if p_action<>'load' then return;end if;
    delete from public.table_initiative_rounds where campaign_id=p_campaign;
    for item in select value from jsonb_array_elements(p_data->'enemies') loop
        faction:=coalesce(item->>'side','enemy');
        select user_id into strict fresh from public.table_tokens where campaign_id=p_campaign and x=(item->>'x')::int and y=(item->>'y')::int and enemy;
        dest:=null;
        if item?'id' then
            dest:=(item->>'id')::uuid;
            if dest=any(used) then raise invalid_parameter_value;end if;
        else
            select id into dest from public.table_npc_library where campaign_id=p_campaign and name=item->>'name' and side=faction and icon=item->>'icon' and not id=any(used) order by id limit 1;
        end if;
        dest:=coalesce(dest,fresh);used:=array_append(used,dest);
        update public.table_tokens set user_id=dest,side=faction where campaign_id=p_campaign and user_id=fresh;
        perform gempire_private.keep_npc(p_campaign,dest);
    end loop;
end; $$;

create table public.table_action_counts(
    campaign_id uuid not null references public.campaigns on delete cascade,user_id uuid not null,
    amount integer not null check(amount between 0 and 30),primary key(campaign_id,user_id)
);
alter table public.table_action_counts enable row level security;
revoke all on public.table_action_counts from public,anon,authenticated;
grant select on public.table_action_counts to authenticated;
create policy "masters read action counts" on public.table_action_counts for select to authenticated using(gempire_private.is_master() and gempire_private.can_join(campaign_id));

create function public.table_set_actions(p_campaign uuid,p_user uuid,p_round integer,p_roll uuid,p_faces integer[],p_expected integer,p_value integer)
returns void language plpgsql security definer set search_path='' as $$
declare actual integer[]; n integer;
begin
    if not gempire_private.is_master() or not gempire_private.can_join(p_campaign) then raise insufficient_privilege;end if;
    perform pg_advisory_xact_lock(hashtextextended(p_campaign::text || ':field',0));
    if coalesce((select number from public.table_initiative_rounds where campaign_id=p_campaign),1) is distinct from p_round then raise serialization_failure;end if;
    if p_roll is not null then
        select array(select abs(f) from unnest(r.faces) f) into actual from public.table_rolls r where r.campaign_id=p_campaign and r.user_id=p_user and r.id=p_roll and r.mode='initiative'
            and not exists(select from public.table_initiative_rounds where campaign_id=p_campaign and started_at>r.rolled_at) for update;
    else
        select array(select abs(f::integer) from jsonb_array_elements_text(s.book#>'{initiative,faces}') f) into actual from public.table_enemy_sheets s
        where campaign_id=p_campaign and enemy_id=p_user and not exists(select from public.table_initiative_rounds where campaign_id=p_campaign and p_user=any(waiting_enemies)) for update;
    end if;
    select amount into n from public.table_action_counts where campaign_id=p_campaign and user_id=p_user;
    if actual is null or cardinality(actual)=0 or actual is distinct from p_faces or n is distinct from p_expected then raise serialization_failure;end if;
    if p_value is null then delete from public.table_action_counts where campaign_id=p_campaign and user_id=p_user;
    else insert into public.table_action_counts values(p_campaign,p_user,p_value) on conflict(campaign_id,user_id) do update set amount=excluded.amount;end if;
end; $$;
create function gempire_private.forget_actions() returns trigger language plpgsql security definer set search_path='' as $$
begin
    if tg_table_name='table_initiative_rounds' then delete from public.table_action_counts where campaign_id=coalesce(new.campaign_id,old.campaign_id);
    elsif tg_table_name='table_tokens' then delete from public.table_action_counts where campaign_id=old.campaign_id and user_id=old.user_id;
    else delete from public.table_action_counts where campaign_id=new.campaign_id and user_id=new.user_id;end if;
    return null;
end; $$;
create trigger reset_round_actions after insert or update of number or delete on public.table_initiative_rounds for each row execute function gempire_private.forget_actions();
create trigger reset_roll_actions after insert or update of id,rolled_at on public.table_rolls for each row when(new.mode='initiative') execute function gempire_private.forget_actions();
create trigger reset_piece_actions after delete on public.table_tokens for each row execute function gempire_private.forget_actions();
alter function public.table_cast_enemy_initiative(uuid,uuid,jsonb,jsonb) set schema gempire_private;
revoke all on function gempire_private.table_cast_enemy_initiative(uuid,uuid,jsonb,jsonb) from public,anon,authenticated;
create function public.table_cast_enemy_initiative(p_campaign uuid,p_user uuid,p_expected jsonb,p_value jsonb) returns void
language plpgsql security definer set search_path='' as $$
begin
    perform gempire_private.table_cast_enemy_initiative(p_campaign,p_user,p_expected,p_value);
    delete from public.table_action_counts where campaign_id=p_campaign and user_id=p_user;
end; $$;

create or replace function public.table_load_encounter(p_campaign uuid,p_data jsonb) returns void
language plpgsql security definer set search_path='' as $$
begin
    perform public.table_board_edit(p_campaign,'load',p_data);
    delete from public.table_action_counts where campaign_id=p_campaign;
    insert into public.table_enemy_sheets(campaign_id,enemy_id,book)
        select p_campaign,t.user_id,coalesce(e->'book',lib.book) from jsonb_array_elements(p_data->'enemies') e
        join public.table_tokens t on t.campaign_id=p_campaign and t.enemy and t.x=(e->>'x')::int and t.y=(e->>'y')::int
        join public.table_npc_library lib on lib.campaign_id=p_campaign and lib.id=t.user_id
        where e?'book' or lib.book<>'{}';
end; $$;

create policy "masters identify GM accounts" on public.game_masters for select to authenticated using(gempire_private.is_master());

create or replace function public.table_gm_snapshot(p_campaign uuid,p_field boolean) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
begin
    if not gempire_private.is_master() or not gempire_private.can_join(p_campaign) then raise insufficient_privilege;end if;
    return public.table_board_snapshot(p_campaign,p_field) || jsonb_build_object(
        'masters',array(select user_id from public.game_masters),
        'actions',coalesce((select jsonb_object_agg(user_id,amount) from public.table_action_counts where campaign_id=p_campaign),'{}'),
        'enemy_books',coalesce((select jsonb_object_agg(enemy_id,book) from public.table_enemy_sheets where campaign_id=p_campaign),'{}'),
        'round',(select jsonb_build_object('number',s.number,'waiting_enemies',s.waiting_enemies,'previous_rolls',
            array(select r.id from public.table_rolls r where r.campaign_id=p_campaign and r.mode='initiative' and r.rolled_at<s.started_at))
            from public.table_initiative_rounds s where s.campaign_id=p_campaign));
end; $$;

revoke all on function gempire_private.remove_master_piece(),gempire_private.npc_base(jsonb),gempire_private.keep_npc(uuid,uuid),gempire_private.keep_npc_sheet(),gempire_private.forget_actions() from public,anon,authenticated;
revoke all on function public.table_enemy_piece(uuid,uuid,jsonb,jsonb,jsonb),public.table_cast_enemy_initiative(uuid,uuid,jsonb,jsonb),public.table_place_npc(uuid,uuid,integer,integer),public.table_set_actions(uuid,uuid,integer,uuid,integer[],integer,integer) from public,anon,authenticated;
grant execute on function public.table_enemy_piece(uuid,uuid,jsonb,jsonb,jsonb),public.table_cast_enemy_initiative(uuid,uuid,jsonb,jsonb),public.table_place_npc(uuid,uuid,integer,integer),public.table_set_actions(uuid,uuid,integer,uuid,integer[],integer,integer) to authenticated;
notify pgrst,'reload schema';
commit;
