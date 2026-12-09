\ir campaign_access.sql
reset role;
\ir ../migrations/20261209000500_map_pings.sql
set role authenticated;
set request.jwt.claim.sub = '10000000-0000-4000-8000-000000000001';
select public.map_send_ping('00000000-0000-4000-8000-000000000001','map-a-next',
    '20000000-0000-4000-8000-000000000001',10,20,'другое имя');

set request.jwt.claim.sub = '10000000-0000-4000-8000-000000000004';
do $$
declare
    c constant uuid := '00000000-0000-4000-8000-000000000001';
    client constant uuid := '20000000-0000-4000-8000-000000000002';
begin
    if not exists (select from public.map_recent_pings(c,'map-a-next',client)
        where gm and who='Мастер' and x=10 and y=20) then raise exception 'GM ping missing'; end if;
    perform public.map_send_ping(c,'map-a-next',client,30,40,'Лада');
    perform public.map_send_ping(c,'map-a-next',client,50,60,'Лада');
    if (select count(*) from public.map_recent_pings(c,'map-a-next',client)) <> 1 then
        raise exception 'Sender received its own echo'; end if;
    begin
        perform public.map_send_ping(c,'map-a',client,1,1,'Лада');
        raise exception 'Ping accepted on draft map';
    exception when insufficient_privilege then null;
    end;
end $$;

set request.jwt.claim.sub = '10000000-0000-4000-8000-000000000001';
do $$
begin
    if (select count(*) from public.map_recent_pings('00000000-0000-4000-8000-000000000001',
        'map-a-next','20000000-0000-4000-8000-000000000001') where not gm and who='Лада') <> 2 then
        raise exception 'Rapid player pings missing';
    end if;
end $$;
set request.jwt.claim.sub = '10000000-0000-4000-8000-000000000003';
do $$
declare c constant uuid := '00000000-0000-4000-8000-000000000001';
        client constant uuid := '20000000-0000-4000-8000-000000000003';
begin
    if exists (select from public.map_recent_pings(c,'map-a-next',client)) then
        raise exception 'Pings visible across campaigns';
    end if;
    begin
        perform public.map_send_ping(c,'map-a-next',client,1,1,'Чужой');
        raise exception 'Ping accepted across campaigns';
    exception when insufficient_privilege then null;
    end;
end $$;
reset role;
update gempire_private.map_pings set sent_at = now() - interval '1 minute';
set role authenticated;
set request.jwt.claim.sub = '10000000-0000-4000-8000-000000000004';
do $$
begin
    if exists(select from public.map_recent_pings('00000000-0000-4000-8000-000000000001','map-a-next',
        '20000000-0000-4000-8000-000000000002')) then raise exception 'Expired ping replayed'; end if;
    if has_function_privilege('anon','public.map_recent_pings(uuid,text,uuid)','execute')
        or has_function_privilege('anon','public.map_send_ping(uuid,text,uuid,double precision,double precision,text)','execute')
        or has_table_privilege('authenticated','gempire_private.map_pings','select') then
        raise exception 'Ping permissions incorrect'; end if;
end $$;
