begin;

create table gempire_private.map_pings (
    id uuid primary key default gen_random_uuid(),
    campaign_id uuid not null references public.campaigns on delete cascade,
    map_id text not null references public.maps on delete cascade,
    client_id uuid not null,
    sent_at timestamptz not null default clock_timestamp(),
    x double precision not null check (x > '-Infinity' and x < 'Infinity'),
    y double precision not null check (y > '-Infinity' and y < 'Infinity'),
    who text not null,
    gm boolean not null
);
revoke all on gempire_private.map_pings from public, anon, authenticated;
create index map_pings_sent_at on gempire_private.map_pings(sent_at);

create function public.map_send_ping(p_campaign uuid, p_map text, p_client uuid,
    p_x double precision, p_y double precision, p_name text) returns void
language plpgsql security definer set search_path = '' as $$
declare
    master boolean := gempire_private.is_master();
begin
    if not gempire_private.can_join(p_campaign) or not exists (
        select from public.maps m where m.id = p_map and m.campaign_id = p_campaign and m.is_current
    ) then
        raise exception 'Карта недоступна' using errcode = '42501';
    end if;
    delete from gempire_private.map_pings where sent_at < statement_timestamp() - interval '8 seconds';
    insert into gempire_private.map_pings(campaign_id, map_id, client_id, x, y, who, gm)
    values (p_campaign, p_map, p_client, p_x, p_y,
        case when master then 'Мастер' else coalesce(nullif(left(trim(p_name), 80), ''), 'Игрок') end, master);
end;
$$;

create function public.map_recent_pings(p_campaign uuid, p_map text, p_client uuid)
returns table(id uuid, x double precision, y double precision, who text, gm boolean)
language sql stable security definer set search_path = '' as $$
    select p.id, p.x, p.y, p.who, p.gm
    from gempire_private.map_pings p join public.maps m on m.id = p.map_id and m.campaign_id = p.campaign_id
    where p.campaign_id = p_campaign and p.map_id = p_map and m.is_current
        and gempire_private.can_join(p_campaign) and p.client_id <> p_client
        and p.sent_at >= statement_timestamp() - interval '8 seconds'
    order by p.sent_at, p.id;
$$;
revoke all on function public.map_send_ping(uuid,text,uuid,double precision,double precision,text),
    public.map_recent_pings(uuid,text,uuid) from public, anon, authenticated;
grant execute on function public.map_send_ping(uuid,text,uuid,double precision,double precision,text),
    public.map_recent_pings(uuid,text,uuid) to authenticated;
notify pgrst, 'reload schema';
commit;
