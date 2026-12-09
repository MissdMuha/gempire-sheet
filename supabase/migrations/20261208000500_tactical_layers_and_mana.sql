begin;
alter table public.characters add column mana_dice smallint[] not null default '{}',
    add check (cardinality(mana_dice)<=30 and coalesce(array_ndims(mana_dice),1)=1 and
        0<=all(mana_dice) and 6>=all(mana_dice) and array_position(mana_dice,null) is null);

create function public.table_mana(p_sheet text,p_action text,p_index integer,p_level integer,p_expected smallint[])
returns smallint[] language plpgsql security definer set search_path='' as $$
declare dice smallint[]; i integer:=p_index+1;
begin
    if not (gempire_private.is_master() or gempire_private.owns_character(p_sheet)) then raise insufficient_privilege;end if;
    select mana_dice into dice from public.characters where id::text=p_sheet and lower(p_sheet)<>'pool' for update;
    if not found then raise insufficient_privilege;end if;
    if dice is distinct from p_expected then raise serialization_failure;end if;
    if p_action='init' and cardinality(dice)=0 and p_level between 0 and 27 then dice:=array_fill(6::smallint,array[3+p_level]);
    elsif p_action='grow' and cardinality(dice) between 1 and 29 and gempire_private.is_master() then dice:=dice||6::smallint;
    elsif p_action='spend' and dice[i]>1 then dice[i]:=dice[i]-1;
    elsif p_action='sacrifice' and dice[i]=1 then dice[i]:=0;
    elsif p_action='recover' and dice[i] between 1 and 5 then dice[i]:=dice[i]+1;
    elsif p_action='heal' and dice[i]=0 and gempire_private.is_master() then dice[i]:=6;
    else raise invalid_parameter_value;end if;
    update public.characters set mana_dice=dice where id::text=p_sheet;
    return dice;
end;
$$;

create function gempire_private.guard_mana_update() returns trigger language plpgsql set search_path='' as $$
begin
    if current_user in ('authenticated','anon') and new.mana_dice is distinct from old.mana_dice then raise insufficient_privilege;end if;
    return new;
end;
$$;
create trigger guard_mana_update before update of mana_dice on public.characters for each row execute function gempire_private.guard_mana_update();

alter table public.table_boards add column layers jsonb not null default '{"cells":{},"marks":[]}';
create function gempire_private.valid_layers(l jsonb) returns boolean language plpgsql immutable set search_path='' as $$
declare item record; m jsonb;
begin
    if jsonb_typeof(l) is distinct from 'object' or jsonb_typeof(l->'cells') is distinct from 'object' or
        jsonb_typeof(l->'marks') is distinct from 'array' or octet_length(l::text)>32768 or jsonb_array_length(l->'marks')>80 then return false;end if;
    for item in select * from jsonb_each(l->'cells') loop
        if item.key !~ '^(0|[1-9][0-9]{0,2})$' or item.key::int>=160 or
           coalesce(item.value->>'t','?') not in ('','forest','conifer','water','swamp','wetwood','mountains','hills','plains','plateau')
           or jsonb_typeof(item.value->'h') is distinct from 'number' or (item.value->>'h') !~ '^-?[0-9]{1,3}$' or abs((item.value->>'h')::int)>100 then return false;end if;
    end loop;
    for m in select value from jsonb_array_elements(l->'marks') loop
        if coalesce(m->>'kind','?') not in ('line','cone','circle','box') or jsonb_typeof(m->'a') is distinct from 'number' or jsonb_typeof(m->'b') is distinct from 'number'
           or m->>'a' !~ '^[0-9]{1,3}$' or m->>'b' !~ '^[0-9]{1,3}$' or greatest((m->>'a')::int,(m->>'b')::int)>=160 or m->'a'=m->'b' then return false; end if;
    end loop;
    return true;
end;
$$;
alter function public.table_board_edit(uuid,text,jsonb) set schema gempire_private;
revoke all on function gempire_private.table_board_edit(uuid,text,jsonb),gempire_private.valid_layers(jsonb) from public,anon,authenticated;
create function public.table_board_edit(p_campaign uuid,p_action text,p_data jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare empty_layers jsonb:='{"cells":{},"marks":[]}'; l jsonb;
begin
    if p_action in ('load','layers') then
        if not gempire_private.is_master() or not gempire_private.can_join(p_campaign) then raise insufficient_privilege;end if;
        perform pg_advisory_xact_lock(hashtextextended(p_campaign::text||':field',0));
        l:=coalesce(p_data->'layers',empty_layers);
        if not gempire_private.valid_layers(l) then raise invalid_parameter_value;end if;
        if p_action='layers' and coalesce((select layers from public.table_boards where campaign_id=p_campaign),empty_layers) is distinct from p_data->'expected' then raise serialization_failure;end if;
        if p_action='load' then perform gempire_private.table_board_edit(p_campaign,p_action,p_data);end if;
        insert into public.table_boards(campaign_id,name,layers) values(p_campaign,'Игровая сцена',l)
            on conflict(campaign_id) do update set layers=excluded.layers;
    else perform gempire_private.table_board_edit(p_campaign,p_action,p_data);end if;
end;
$$;
create or replace function public.table_board_snapshot(p_campaign uuid,p_field boolean) returns jsonb
language sql stable security invoker set search_path='' as $$
    select public.table_snapshot(p_campaign,p_field) || jsonb_build_object('sheets',coalesce((
        select jsonb_agg(jsonb_build_object('id',id::text,'owner',player_user_id,'name',char_name,'mana',mana_dice) order by id)
        from public.characters where campaign_id=p_campaign and lower(id::text)<>'pool'),'[]')) ||
        case when p_field then jsonb_build_object('board',(select jsonb_build_object('name',name,'background',background,'layers',layers)
            from public.table_boards where campaign_id=p_campaign)) else '{}'::jsonb end;
$$;
revoke all on function public.table_mana(text,text,integer,integer,smallint[]),public.table_board_edit(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.table_mana(text,text,integer,integer,smallint[]),public.table_board_edit(uuid,text,jsonb) to authenticated;
notify pgrst,'reload schema';
commit;
