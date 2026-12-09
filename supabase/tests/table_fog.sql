\ir table_interactions.sql
reset role;
\ir ../migrations/20261209000400_tactical_fog.sql
set role authenticated;
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000001';
select public.table_board_edit('00000000-0000-4000-8000-000000000001','settings',
    '{"name":"Фон","background":"data:image/png;base64,AAAA"}');
select public.table_set_fog('00000000-0000-4000-8000-000000000001',null,md5('data:image/png;base64,AAAA'),false,
    array[158], 'data:image/png;base64,BBBB');
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000004';
do $$ declare c uuid:='00000000-0000-4000-8000-000000000001'; snap jsonb; k text;
begin
    snap:=public.table_board_snapshot(c,true);
    k:=snap#>>'{board,background}';
    if public.table_fog_image(c,k) is distinct from 'data:image/png;base64,BBBB' then raise exception 'Missing projected picture';end if;
    if exists(select from public.table_art where data='data:image/png;base64,AAAA') or exists(select from public.table_boards where campaign_id=c)
      or exists(select from jsonb_array_elements(snap->'tokens') t where (t->>'x')::int=14 and (t->>'y')::int=9)
      or exists(select from public.table_tokens where campaign_id=c and x=14 and y=9) then raise exception 'Hidden field exposed';end if;
    begin perform public.table_move_token(c,auth.uid(),14,9);raise exception 'Moved into fog';exception when insufficient_privilege then null;end;
    begin perform public.table_set_fog(c,null,null,false,'{}',null);raise exception 'Player changed fog';exception when insufficient_privilege then null;end;
end; $$;
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000001';
do $$ declare c uuid:='00000000-0000-4000-8000-000000000001'; snap jsonb; rev uuid;
begin
    snap:=public.table_gm_snapshot(c,true);
    if snap#>>'{board,background}' is distinct from md5('data:image/png;base64,AAAA') then raise exception 'Hidden GM background';end if;
    rev:=(snap#>>'{fog,revision}')::uuid;
    perform public.table_fog_scene(c,'settings','{"name":"Новый фон","background":"data:image/png;base64,CCCC"}',rev,'data:image/png;base64,DDDD');
    begin perform public.table_set_fog(c,rev,md5('data:image/png;base64,CCCC'),false,'{}',null);raise exception 'Stale mask accepted';exception when serialization_failure then null;end;
    rev:=(public.table_gm_snapshot(c,true)#>>'{fog,revision}')::uuid;
    perform public.table_set_fog(c,rev,md5('data:image/png;base64,CCCC'),true,array[158],null);
end; $$;
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000004';
do $$ declare s jsonb:=public.table_board_snapshot('00000000-0000-4000-8000-000000000001',true);
begin
    if s#>>'{board,name}'<>'Сцена скрыта' or s#>>'{board,background}' is not null or s->'tokens'<>'[]' or s->'rolls'='[]' then raise exception 'Invalid hidden view';end if;
end; $$;
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000001';
do $$ declare c uuid:='00000000-0000-4000-8000-000000000001'; rev uuid;
begin
    rev:=(public.table_gm_snapshot(c,true)#>>'{fog,revision}')::uuid;
    perform public.table_fog_scene(c,'load_hidden','{"format":"gempire-scene","version":1,"name":"Тайная сцена","players":[],"enemies":[]}',rev,null);
    if public.table_gm_snapshot(c,true)#>>'{board,name}' is distinct from 'Тайная сцена' then raise exception 'Hidden import failed';end if;
end;$$;
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000004';
do $$ begin
    if public.table_board_snapshot('00000000-0000-4000-8000-000000000001',true)#>>'{board,name}' is distinct from 'Сцена скрыта'
        then raise exception 'Private import visible';end if;
end;$$;
