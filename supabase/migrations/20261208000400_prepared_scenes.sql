begin;

-- Players and enemies share a single occupancy constraint. Player deletion still cascades through owner_id.
alter table public.table_tokens add column enemy boolean not null default false,
    add column owner_id uuid references auth.users on delete cascade,
    add column icon text, add column image_key text;
update public.table_tokens set owner_id=user_id;
alter table public.table_tokens drop constraint table_tokens_user_id_fkey,
    add check ((enemy and owner_id is null and icon is not null and icon in ('beast','skull','flame','blade','star'))
            or (not enemy and owner_id is not null and owner_id=user_id and icon is null)),
    add check (not enemy or length(trim(actor)) between 1 and 64);
alter table public.table_tokens drop constraint table_tokens_campaign_id_x_y_key,
    add constraint table_cell_occupancy unique (campaign_id,x,y) deferrable initially immediate;

create function gempire_private.table_token_owner() returns trigger language plpgsql set search_path='' as $$
begin
    if not new.enemy then new.owner_id := new.user_id; end if;
    return new;
end;
$$;
create trigger table_token_owner before insert on public.table_tokens for each row execute function gempire_private.table_token_owner();
revoke all on function gempire_private.table_token_owner() from public,anon,authenticated;

create table public.table_art (
    campaign_id uuid not null references public.campaigns on delete cascade,
    id text not null, data text not null, primary key(campaign_id,id)
);
create table public.table_boards (
    campaign_id uuid primary key references public.campaigns on delete cascade,
    name text not null check(length(trim(name)) between 1 and 64), background text,
    foreign key(campaign_id,background) references public.table_art
);
alter table public.table_tokens add foreign key(campaign_id,image_key) references public.table_art;
alter table public.table_art enable row level security;
alter table public.table_boards enable row level security;
revoke all on public.table_art,public.table_boards from public,anon,authenticated;
grant select on public.table_art,public.table_boards to authenticated;
create policy "campaign reads artwork" on public.table_art for select to authenticated using(gempire_private.can_join(campaign_id));
create policy "campaign reads scene" on public.table_boards for select to authenticated using(gempire_private.can_join(campaign_id));

create function gempire_private.store_table_art(c uuid, picture text, max_size integer) returns text
language plpgsql set search_path='' as $$
declare key text;
begin
    if picture is null then return null; end if;
    if octet_length(picture)>max_size or picture !~ '^data:image/(webp|png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$' then
        raise exception 'Некорректное изображение' using errcode='22023';
    end if;
    key := md5(picture);
    insert into public.table_art values(c,key,picture) on conflict do nothing;
    return key;
end;
$$;
revoke all on function gempire_private.store_table_art(uuid,text,integer) from public,anon,authenticated;

create function public.table_board_snapshot(p_campaign uuid,p_field boolean) returns jsonb
language sql stable security invoker set search_path='' as $$
    select public.table_snapshot(p_campaign,p_field) || case when p_field then jsonb_build_object('board',
        (select jsonb_build_object('name',name,'background',background) from public.table_boards where campaign_id=p_campaign))
        else '{}'::jsonb end;
$$;

create function public.table_board_edit(p_campaign uuid,p_action text,p_data jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare tid uuid; item jsonb; seen uuid[] := '{}'; title text; art_key text; dest_x integer; dest_y integer;
begin
    if not gempire_private.can_join(p_campaign) or (p_action <> 'portrait' and not gempire_private.is_master()) then
        raise insufficient_privilege;
    end if;
    if p_data is null or jsonb_typeof(p_data)<>'object' or octet_length(p_data::text)>12582912 then raise invalid_parameter_value; end if;
    perform pg_advisory_xact_lock(hashtextextended(p_campaign::text || ':field',0));
    if p_action in ('portrait','delete','enemy') then tid := (p_data->>'id')::uuid; end if;
    title := trim(p_data->>'name');
    if p_action in ('settings','enemy','load') and (title is null or length(title) not between 1 and 64) then raise invalid_parameter_value; end if;

    if p_action='portrait' then
        if tid is distinct from auth.uid() and not gempire_private.is_master() then raise insufficient_privilege; end if;
        art_key := gempire_private.store_table_art(p_campaign,p_data->>'image',65536);
        update public.table_tokens set image_key=art_key where campaign_id=p_campaign and user_id=tid and not enemy;
        if not found then raise invalid_parameter_value; end if;
    elsif p_action='enemy' then
        art_key := gempire_private.store_table_art(p_campaign,p_data->>'image',65536);
        dest_x := (p_data->>'x')::integer; dest_y := (p_data->>'y')::integer;
        if (p_data->>'create')::boolean then
            if exists(select from auth.users where id=tid) then raise invalid_parameter_value; end if;
            insert into public.table_tokens(campaign_id,user_id,actor,x,y,enemy,icon,image_key)
                values(p_campaign,tid,title,dest_x,dest_y,true,p_data->>'icon',art_key);
        else
            update public.table_tokens set actor=title,x=dest_x,y=dest_y,icon=p_data->>'icon',image_key=art_key,
                from_x=case when (x,y)<>(dest_x,dest_y) then x else from_x end,
                from_y=case when (x,y)<>(dest_x,dest_y) then y else from_y end
                where campaign_id=p_campaign and user_id=tid and enemy;
            if not found then raise invalid_parameter_value; end if;
        end if;
    elsif p_action='delete' then
        delete from public.table_tokens where campaign_id=p_campaign and user_id=tid and enemy;
        if not found then raise invalid_parameter_value; end if;
    elsif p_action in ('load','settings') then
        if p_action='load' then
            if (p_data->>'format') is distinct from 'gempire-scene' or (p_data->>'version') is distinct from '1'
               or jsonb_typeof(p_data->'enemies') is distinct from 'array' or jsonb_typeof(p_data->'players') is distinct from 'array'
               or jsonb_array_length(p_data->'enemies') + jsonb_array_length(p_data->'players') > 160 then raise invalid_parameter_value; end if;
            set constraints public.table_cell_occupancy deferred;
            delete from public.table_tokens where campaign_id=p_campaign and enemy;
            for item in select value from jsonb_array_elements(p_data->'players') loop
                tid := (item->>'id')::uuid;
                if tid=any(seen) then raise invalid_parameter_value; end if;
                seen:=array_append(seen,tid);
                update public.table_tokens set x=(item->>'x')::integer,y=(item->>'y')::integer,from_x=null,from_y=null
                    where campaign_id=p_campaign and user_id=tid and not enemy;
                if not found then raise invalid_parameter_value; end if;
            end loop;
            for item in select value from jsonb_array_elements(p_data->'enemies') loop
                insert into public.table_tokens(campaign_id,user_id,actor,x,y,enemy,icon,image_key)
                    values(p_campaign,gen_random_uuid(),trim(item->>'name'),(item->>'x')::integer,(item->>'y')::integer,true,item->>'icon',
                        gempire_private.store_table_art(p_campaign,item->>'image',65536));
            end loop;
            set constraints public.table_cell_occupancy immediate;
        end if;
        insert into public.table_boards(campaign_id,name,background) values(p_campaign,title,
            gempire_private.store_table_art(p_campaign,p_data->>'background',1400000))
            on conflict(campaign_id) do update set name=excluded.name, background=excluded.background;
    else raise invalid_parameter_value;
    end if;
    delete from public.table_art a where a.campaign_id=p_campaign
        and not exists(select from public.table_tokens t where t.campaign_id=p_campaign and t.image_key=a.id)
        and not exists(select from public.table_boards b where b.campaign_id=p_campaign and b.background=a.id);
end;
$$;
revoke all on function public.table_board_edit(uuid,text,jsonb),public.table_board_snapshot(uuid,boolean) from public,anon,authenticated;
grant execute on function public.table_board_edit(uuid,text,jsonb),public.table_board_snapshot(uuid,boolean) to authenticated;
notify pgrst,'reload schema';
commit;
