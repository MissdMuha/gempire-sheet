begin;

create table gempire_private.table_fog (
    campaign_id uuid primary key references public.campaigns on delete cascade,
    hidden boolean not null, cells integer[] not null, revision uuid not null,
    source text, image text
);
revoke all on gempire_private.table_fog from public, anon, authenticated;

create function gempire_private.fog_active(c uuid) returns boolean
language sql stable security definer set search_path='' as $$
    select exists (select from gempire_private.table_fog f where f.campaign_id=c and (f.hidden or cardinality(f.cells)>0));
$$;
create function gempire_private.visible_portrait(c uuid, k text) returns boolean
language sql stable security definer set search_path='' as $$
    select exists(select from public.table_tokens t join gempire_private.table_fog f using(campaign_id)
        where t.campaign_id=c and t.image_key=k and not f.hidden and not (t.y*16+t.x=any(f.cells)))
        and not exists(select from public.table_boards b where b.campaign_id=c and b.background=k);
$$;
create policy fog_boards on public.table_boards as restrictive for select to authenticated
    using(gempire_private.is_master() or not gempire_private.fog_active(campaign_id));
create policy fog_tokens on public.table_tokens as restrictive for select to authenticated
    using(gempire_private.is_master() or not gempire_private.fog_active(campaign_id));
create policy fog_art on public.table_art as restrictive for select to authenticated
    using(gempire_private.is_master() or not gempire_private.fog_active(campaign_id) or gempire_private.visible_portrait(campaign_id,id));

create function public.table_set_fog(p_campaign uuid,p_expected uuid,p_source text,p_hidden boolean,p_cells integer[],p_image text)
returns void language plpgsql security definer set search_path='' as $$
begin
    if not gempire_private.is_master() then raise insufficient_privilege; end if;
    perform pg_advisory_xact_lock(hashtextextended(p_campaign::text||':field',0));
    if p_expected is distinct from (select revision from gempire_private.table_fog where campaign_id=p_campaign)
       or p_source is distinct from (select background from public.table_boards where campaign_id=p_campaign) then raise serialization_failure; end if;
    if p_hidden is null or p_cells is null or cardinality(p_cells)>160 or coalesce(array_ndims(p_cells),1)<>1
       or exists(select from unnest(p_cells) i where i is null or i not between 0 and 159)
       or cardinality(p_cells)<>(select count(distinct i) from unnest(p_cells) i)
       or (p_image is not null and (length(p_image)>1400000 or p_image !~ '^data:image/(webp|png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$'))
       or (p_image is not null) <> (p_source is not null and not p_hidden and cardinality(p_cells) between 1 and 159)
       then raise invalid_parameter_value; end if;
    insert into gempire_private.table_fog values(p_campaign,p_hidden,p_cells,gen_random_uuid(),p_source,p_image)
    on conflict(campaign_id) do update set hidden=excluded.hidden,cells=excluded.cells,revision=excluded.revision,source=excluded.source,image=excluded.image;
end; $$;

-- Keep the old snapshot's dice, sheet and RLS behaviour, then append only the permitted field.
alter function public.table_board_snapshot(uuid,boolean) rename to snapshot_before_fog;
alter function public.snapshot_before_fog(uuid,boolean) set schema gempire_private;
create function gempire_private.field_projection(c uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare f gempire_private.table_fog; b public.table_boards; info jsonb; ground jsonb; marks jsonb; pieces jsonb;
begin
    if not gempire_private.can_join(c) then raise insufficient_privilege; end if;
    select * into f from gempire_private.table_fog where campaign_id=c;
    if not found then return '{}'::jsonb; end if;
    info:=jsonb_build_object('fog',jsonb_build_object('hidden',f.hidden,'cells',f.cells,'revision',f.revision));
    if gempire_private.is_master() or (not f.hidden and cardinality(f.cells)=0) then return info; end if;
    select * into b from public.table_boards where campaign_id=c;
    select coalesce(jsonb_object_agg(key,value),'{}') into ground from jsonb_each(b.layers->'cells')
        where not f.hidden and not (key::integer=any(f.cells));
    select coalesce(jsonb_agg(value order by n),'[]') into marks from jsonb_array_elements(b.layers->'marks') with ordinality m(value,n)
        where not f.hidden and not ((value->>'a')::integer=any(f.cells) or (value->>'b')::integer=any(f.cells));
    select coalesce(jsonb_agg(to_jsonb(t) || case when t.from_y*16+t.from_x=any(f.cells)
            then '{"from_x":null,"from_y":null}'::jsonb else '{}'::jsonb end order by t.user_id),'[]') into pieces
        from public.table_tokens t where t.campaign_id=c and not f.hidden and not (t.y*16+t.x=any(f.cells));
    return info || jsonb_build_object('tokens',pieces,'board',jsonb_build_object(
        'name',case when f.hidden then 'Сцена скрыта' else b.name end,
        'background',case when not f.hidden and f.image is not null and f.source=b.background then 'fog:'||f.revision::text end,
        'layers',jsonb_build_object('cells',ground,'marks',marks)));
end; $$;
create function public.table_board_snapshot(p_campaign uuid,p_field boolean) returns jsonb
language sql stable security invoker set search_path='' as $$
    select gempire_private.snapshot_before_fog(p_campaign,p_field) ||
        case when p_field then gempire_private.field_projection(p_campaign) else '{}'::jsonb end;
$$;
create function public.table_fog_image(p_campaign uuid,p_key text) returns text
language sql stable security definer set search_path='' as $$
    select f.image from gempire_private.table_fog f join public.table_boards b using(campaign_id)
        where f.campaign_id=p_campaign and gempire_private.can_join(p_campaign) and not f.hidden
        and f.source=b.background and 'fog:'||f.revision::text=p_key;
$$;
-- Scene changes under a mask publish the newly cropped picture in the same transaction.
create function public.table_fog_scene(p_campaign uuid,p_action text,p_data jsonb,p_expected uuid,p_image text)
returns void language plpgsql security definer set search_path='' as $$
declare f gempire_private.table_fog;
begin
    if not gempire_private.is_master() then raise insufficient_privilege; end if;
    perform pg_advisory_xact_lock(hashtextextended(p_campaign::text||':field',0));
    select * into f from gempire_private.table_fog where campaign_id=p_campaign;
    if f.revision is distinct from p_expected or (f.revision is null and p_action<>'load_hidden') then raise serialization_failure; end if;
    if p_action='load_hidden' then
        perform public.table_load_encounter(p_campaign,p_data);
        f.hidden:=true; f.cells:='{}';
    elsif p_action='load' then perform public.table_load_encounter(p_campaign,p_data);
    elsif p_action='settings' then perform public.table_board_edit(p_campaign,p_action,p_data);
    else raise invalid_parameter_value; end if;
    perform public.table_set_fog(p_campaign,p_expected,(select background from public.table_boards where campaign_id=p_campaign),f.hidden,f.cells,p_image);
end; $$;

create function gempire_private.check_fog_move() returns trigger
language plpgsql security definer set search_path='' as $$
declare f gempire_private.table_fog;
begin
    if auth.uid() is not null and not gempire_private.is_master() then
        select * into f from gempire_private.table_fog where campaign_id=coalesce(new.campaign_id,old.campaign_id);
        if f.hidden or (tg_op<>'INSERT' and old.y*16+old.x=any(f.cells))
            or (tg_op<>'DELETE' and new.y*16+new.x=any(f.cells)) then raise insufficient_privilege; end if;
    end if;
    if tg_op='DELETE' then return old; else return new; end if;
end; $$;
create trigger respect_fog before insert or update of x,y or delete on public.table_tokens
    for each row execute function gempire_private.check_fog_move();

revoke all on function gempire_private.check_fog_move() from public,anon,authenticated;
revoke all on function gempire_private.fog_active(uuid),gempire_private.visible_portrait(uuid,text),gempire_private.field_projection(uuid),
    public.table_set_fog(uuid,uuid,text,boolean,integer[],text),public.table_fog_scene(uuid,text,jsonb,uuid,text),public.table_fog_image(uuid,text),public.table_board_snapshot(uuid,boolean) from public,anon;
grant execute on function gempire_private.fog_active(uuid),gempire_private.visible_portrait(uuid,text),gempire_private.field_projection(uuid),
    public.table_set_fog(uuid,uuid,text,boolean,integer[],text),public.table_fog_scene(uuid,text,jsonb,uuid,text),public.table_fog_image(uuid,text),public.table_board_snapshot(uuid,boolean) to authenticated;
notify pgrst,'reload schema';
commit;
