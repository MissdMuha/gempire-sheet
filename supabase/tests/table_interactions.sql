-- Run on an empty disposable database. The access suite creates the campaigns and users.
\ir campaign_access.sql
reset role;
\ir ../migrations/20261208000100_game_table.sql
\ir ../migrations/20261208000200_table_interactions.sql
\ir ../migrations/20261208000300_reroll_remaining.sql
\ir ../migrations/20261208000400_prepared_scenes.sql
\ir ../migrations/20261208000500_tactical_layers_and_mana.sql
\ir ../migrations/20261208000600_table_object_sizes_and_effects.sql
\ir ../migrations/20261208000700_private_rolls_and_move_history.sql
\ir ../migrations/20261208000800_enemy_sheets_and_cones.sql
\ir ../migrations/20261209000000_initiative_rounds.sql
\ir ../migrations/20261209000100_npc_pool_and_actions.sql

set role authenticated;
set request.jwt.claim.sub = '10000000-0000-4000-8000-000000000004';
do $$
declare c uuid := '00000000-0000-4000-8000-000000000001';
    u uuid := auth.uid(); r public.table_rolls; face smallint;
begin
    perform public.table_prepare_pool(c,'initiative',null,array[4,6,8,12,20]);
    if jsonb_array_length(public.table_snapshot(c,false)->'drafts') <> 1 then raise exception 'Missing prepared pool'; end if;
    perform public.table_roll(c,array[4,6,8,12,20],'Воля');
    perform public.table_prepare_pool(c,'initiative',null,array[8]);
    if jsonb_array_length(public.table_snapshot(c,false)->'drafts') <> 0 then raise exception 'Restored an obsolete pool'; end if;
    select * into strict r from public.table_rolls where user_id=u and mode='initiative';
    face := r.faces[2];
    perform public.table_mark_initiative_die(r.id,2,true);
    perform public.table_mark_initiative_die(r.id,2,true);
    if (select faces[2] from public.table_rolls where id=r.id) <> -face then raise exception 'Lost spent face'; end if;
    perform public.table_mark_initiative_die(r.id,2,false);
    if (select faces from public.table_rolls where id=r.id) <> r.faces then raise exception 'Lost original roll'; end if;
    perform public.table_roll(c,array[6],null);
    perform public.table_remove_die((select id from public.table_rolls where mode='free'),1);
    if (select faces[1] from public.table_rolls where mode='free') <> 0 then raise exception 'Free die still active'; end if;
    begin
        perform public.table_reroll_free(c,(select id from public.table_rolls where mode='free'));
        raise exception 'Rerolled an empty pool';
    exception when invalid_parameter_value then null; end;
    perform public.table_roll(c,array[6,8,6,20],null);
    select * into strict r from public.table_rolls where mode='free' and user_id=u;
    perform public.table_remove_die(r.id,2);
    perform public.table_remove_die(r.id,3);
    perform public.table_reroll_free(c,r.id);
    if (select sides from public.table_rolls where mode='free' and user_id=u) is distinct from array[6,20]::smallint[]
        then raise exception 'Removed dice reappeared on reroll'; end if;
    begin
        perform public.table_reroll_free(c,r.id);
        raise exception 'Accepted outdated reroll';
    exception when serialization_failure then null; end;
    perform public.table_confirm_move(c,u,1,2,null,null);
    perform public.table_confirm_move(c,u,3,2,1,2);
    begin
        perform public.table_confirm_move(c,u,4,2,1,2);
        raise exception 'Accepted a stale origin';
    exception when serialization_failure then null; end;
    if not exists(select from public.table_tokens where user_id=u and x=3 and y=2 and from_x=1 and from_y=2)
        then raise exception 'Incorrect movement trail'; end if;
end;
$$;

set request.jwt.claim.sub = '10000000-0000-4000-8000-000000000003';
do $$
declare c uuid := '00000000-0000-4000-8000-000000000001'; snapshot jsonb;
begin
    snapshot := public.table_snapshot(c,true);
    if snapshot <> '{"rolls":[],"drafts":[],"tokens":[]}'::jsonb then raise exception 'Cross-campaign table was visible'; end if;
    begin
        perform public.table_prepare_pool(c,'free',null,array[6]);
        raise exception 'Cross-campaign draft was accepted';
    exception when insufficient_privilege then null; end;
    begin
        perform public.table_confirm_move(c,auth.uid(),0,0,null,null);
        raise exception 'Cross-campaign placement was accepted';
    exception when insufficient_privilege then null; end;
end;
$$;

set request.jwt.claim.sub='10000000-0000-4000-8000-000000000004';
do $$
declare c uuid:='00000000-0000-4000-8000-000000000001'; u uuid:=auth.uid();
begin
    perform public.table_board_edit(c,'portrait',jsonb_build_object('id',u,'image','data:image/png;base64,AAAA'));
    if not exists(select from public.table_tokens where user_id=u and image_key is not null) then raise exception 'Missing portrait'; end if;
    begin
        perform public.table_board_edit(c,'settings','{"name":"wrong"}');raise exception 'Player edited the scene';
    exception when insufficient_privilege then null;end;
end;
$$;
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000001';
do $$
declare c uuid:='00000000-0000-4000-8000-000000000001'; e uuid:=gen_random_uuid(); p uuid:='10000000-0000-4000-8000-000000000004';
    file jsonb:='{"format":"gempire-scene","version":1,"name":"Мост","enemies":[{"name":"Страж","icon":"blade","x":3,"y":2}],"players":[]}';
begin
    perform public.table_board_edit(c,'enemy',jsonb_build_object('create',true,'id',e,'name','Враг','icon','skull','x',7,'y',1));
    perform public.table_confirm_move(c,e,8,2,7,1);
    if not exists(select from public.table_tokens where user_id=e and enemy and x=8 and from_x=7) then raise exception 'Enemy movement lost'; end if;
    begin
        perform public.table_board_edit(c,'load',file);
        raise exception 'Scene overwrote occupied player cell';
    exception when unique_violation then null; end;
    if not exists(select from public.table_tokens where user_id=e) then raise exception 'Failed load was not atomic'; end if;
    file:=jsonb_set(file,'{players}',jsonb_build_array(jsonb_build_object('id',p,'x',8,'y',2)));
    perform public.table_board_edit(c,'load',file);
    if (public.table_board_snapshot(c,true)->'board'->>'name') <> 'Мост'
        or not exists(select from public.table_tokens where enemy and x=3 and y=2)
        or not exists(select from public.table_tokens where user_id=p and x=8 and image_key is not null)
        then raise exception 'Scene restore failed'; end if;
    select user_id into strict e from public.table_tokens where campaign_id=c and enemy;
    perform public.table_board_edit(c,'enemy',jsonb_build_object('create',false,'id',e,'name','Дозорный','icon','star','x',4,'y',2));
    perform public.table_board_edit(c,'delete',jsonb_build_object('id',e));
    if exists(select from public.table_tokens where user_id=e) then raise exception 'Enemy survived deletion'; end if;
end;
$$;
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000003';
do $$
begin
    if exists(select from public.table_art where campaign_id='00000000-0000-4000-8000-000000000001') then raise exception 'Foreign portrait visible'; end if;
end;
$$;

-- A sheet owns one pool across all views. Concurrent spending must not consume it twice.
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000003';
do $$
declare dice smallint[]; original smallint[]; c uuid:='00000000-0000-4000-8000-000000000002';
begin
    dice:=public.table_mana('b','init',0,1,'{}');
    if dice<>array[6,6,6,6]::smallint[] then raise exception 'Incorrect initial mana';end if;
    original:=dice;
    for i in 1..5 loop dice:=public.table_mana('b','spend',0,0,dice);end loop;
    begin perform public.table_mana('b','sacrifice',0,0,original);raise exception 'Stale mana spend accepted';
    exception when serialization_failure then null;end;
    dice:=public.table_mana('b','sacrifice',0,0,dice);
    if dice[1]<>0 then raise exception 'Could not sacrifice die';end if;
    begin perform public.table_mana('b','recover',0,0,dice);raise exception 'Recovered sacrificed die';
    exception when invalid_parameter_value then null;end;
    begin perform public.table_mana('b','heal',0,0,dice);raise exception 'Player healed sacrificed die';
    exception when invalid_parameter_value then null;end;
    begin update public.characters set mana_dice=original where id='b';raise exception 'Direct sheet update changed mana';
    exception when insufficient_privilege then null;end;
    if (public.table_board_snapshot(c,false)->'sheets'->0->'mana') is distinct from to_jsonb(dice) then raise exception 'Table and sheet out of sync';end if;
    begin perform public.table_mana('a','init',0,0,'{}');raise exception 'Player changed foreign sheet';
    exception when insufficient_privilege then null;end;
    begin perform public.table_board_edit(c,'layers','{}');raise exception 'Player drew on master layer';
    exception when insufficient_privilege then null;end;
end;
$$;

set request.jwt.claim.sub='10000000-0000-4000-8000-000000000001';
do $$
declare c uuid:='00000000-0000-4000-8000-000000000001'; dice smallint[];
    initial jsonb:='{"cells":{},"marks":[]}';
    drawing jsonb:='{"cells":{"128":{"t":"wetwood","h":-3}},"marks":[{"kind":"line","a":15,"b":159}]}';
begin
    dice:=public.table_mana('b','heal',0,0,array[0,6,6,6]::smallint[]);
    dice:=public.table_mana('b','grow',0,0,dice);
    if dice<>array[6,6,6,6,6]::smallint[] then raise exception 'Master could not restore mana';end if;
    perform public.table_board_edit(c,'layers',jsonb_build_object('expected',initial,'layers',drawing));
    if public.table_board_snapshot(c,true)->'board'->'layers' is distinct from drawing then raise exception 'Missing tactical layers';end if;
    begin perform public.table_board_edit(c,'layers',jsonb_build_object('expected',initial,'layers',initial));raise exception 'Stale tactical edit accepted';
    exception when serialization_failure then null;end;
    begin perform public.table_board_edit(c,'layers',jsonb_build_object('expected',drawing,'layers',jsonb_set(drawing,'{marks,0,b}','160')));raise exception 'Off-board line accepted';
    exception when invalid_parameter_value then null;end;
    perform public.table_board_edit(c,'load','{"format":"gempire-scene","version":1,"name":"Лагерь","enemies":[],"players":[]}');
    if public.table_board_snapshot(c,true)->'board'->'layers' is distinct from initial then raise exception 'Old scene inherited previous terrain';end if;
end;
$$;

-- Scene files and the live editor use the same optional object and annotation fields.
do $$
declare campaign uuid:='00000000-0000-4000-8000-000000000001';
    empty_layers jsonb:='{"cells":{},"marks":[]}';
    styled jsonb:='{"cells":{"7":{"t":"forest","h":0,"size":7.5}},"marks":[{"kind":"box","a":33,"b":33,"effect":"fire","color":"#c84426","label":"Горящий мост"}]}';
    bad jsonb;
begin
    perform public.table_board_edit(campaign,'layers',jsonb_build_object('expected',empty_layers,'layers',styled));
    if public.table_board_snapshot(campaign,true)->'board'->'layers' is distinct from styled then raise exception 'Lost area style or object size';end if;
    perform public.table_board_edit(campaign,'load',jsonb_build_object(
        'format','gempire-scene','version',1,'name','Брод','enemies','[]'::jsonb,'players','[]'::jsonb,'layers',styled));
    if public.table_board_snapshot(campaign,true)->'board'->'layers' is distinct from styled then raise exception 'Lost styles when loading scene';end if;
    for bad in select unnest(array[
        jsonb_set(styled,'{cells,7,size}','0'), jsonb_set(styled,'{cells,7,size}','"5"'),
        jsonb_set(styled,'{marks,0,color}','"invalid"'), jsonb_set(styled,'{marks,0,effect}','"unknown"'),
        jsonb_set(styled,'{marks,0,label}',to_jsonb(repeat('я',49))), jsonb_set(styled,'{marks,0,label}','null'),
        jsonb_set(styled,'{marks,0,kind}','"circle"')
    ]) loop
        begin
            perform public.table_board_edit(campaign,'layers',jsonb_build_object('expected',styled,'layers',bad));
            raise exception 'Accepted invalid area or size';
        exception when invalid_parameter_value then null;end;
    end loop;
end;
$$;

-- The same campaign membership sees different rows on both the tables and the live snapshot.
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000001';
select public.table_roll('00000000-0000-4000-8000-000000000001',array[6],null);
select public.table_roll('00000000-0000-4000-8000-000000000001',array[8],'Метод');
select public.table_prepare_pool('00000000-0000-4000-8000-000000000001','initiative',
    (select id from public.table_rolls where user_id=auth.uid() and mode='initiative'),array[12]);
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000004';
do $$
declare gm uuid:='10000000-0000-4000-8000-000000000001'; snap jsonb;
begin
    snap:=public.table_board_snapshot('00000000-0000-4000-8000-000000000001',true);
    if exists(select from public.table_rolls where user_id=gm) or exists(select from public.table_drafts where user_id=gm)
        or exists(select from jsonb_array_elements((snap->'rolls') || (snap->'drafts')) r where r->>'user_id'=gm::text)
        then raise exception 'Private GM dice were visible'; end if;
    begin perform public.table_reveal_roll(gen_random_uuid()); raise exception 'Player revealed a roll';
    exception when insufficient_privilege then null; end;
end;
$$;
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000001';
select public.table_reveal_roll((select id from public.table_rolls where user_id=auth.uid() and mode='free'));
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000004';
do $$ begin
    if (select count(*) from public.table_rolls where user_id='10000000-0000-4000-8000-000000000001' and mode='free')<>1
        then raise exception 'Revealed roll missing'; end if;
end; $$;
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000001';
select public.table_reroll_free('00000000-0000-4000-8000-000000000001',(select id from public.table_rolls where user_id=auth.uid() and mode='free'));
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000004';
do $$
declare c uuid:='00000000-0000-4000-8000-000000000001'; t public.table_tokens; pos integer[];
begin
    if exists(select from public.table_rolls where user_id='10000000-0000-4000-8000-000000000001') then raise exception 'Reroll inherited publication'; end if;
    select * into strict t from public.table_tokens where campaign_id=c and user_id=auth.uid();
    pos:=array[t.x,t.y,t.from_x,t.from_y];
    perform public.table_confirm_move(c,auth.uid(),14,9,t.x,t.y);
    perform public.table_restore_move(c,auth.uid(),array[14,9,t.x,t.y],pos);
    if not exists(select from public.table_tokens where user_id=auth.uid() and array[x,y,from_x,from_y]::integer[] is not distinct from pos)
        then raise exception 'Move history lost trail'; end if;
    begin perform public.table_restore_move(c,auth.uid(),array[14,9,t.x,t.y],pos); raise exception 'Stale undo succeeded';
    exception when serialization_failure then null; end;
    begin perform public.table_restore_move(c,'10000000-0000-4000-8000-000000000002',pos,pos); raise exception 'Undid another player movement';
    exception when insufficient_privilege then null; end;
end; $$;

do $$ begin
    begin perform public.table_edit_enemy('00000000-0000-4000-8000-000000000001',gen_random_uuid(),null,null);
        raise exception 'Player edited an enemy';
    exception when insufficient_privilege then null; end;
end; $$;
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000001';
do $$
declare c uuid:='00000000-0000-4000-8000-000000000001'; tid uuid:=gen_random_uuid();
    first jsonb:='{"name":"Страж","icon":"blade","x":15,"y":9,"from_x":null,"from_y":null,"image":null}';
    next jsonb:=first || '{"name":"Часовой","x":14,"from_x":15,"from_y":9}';
begin
    perform public.table_edit_enemy(c,tid,null,first);
    perform public.table_edit_enemy(c,tid,first,next);
    begin perform public.table_edit_enemy(c,tid,first,null);raise exception 'Stale enemy deletion';
    exception when serialization_failure then null;end;
    perform public.table_edit_enemy(c,tid,next,first);
    perform public.table_edit_enemy(c,tid,first,null);
    perform public.table_edit_enemy(c,tid,null,first);
    if not exists(select from public.table_tokens where enemy and actor='Страж' and user_id=tid and x=15 and from_x is null)
        then raise exception 'Enemy history changed identity or trail'; end if;
end; $$;

-- Private opponent sheet survives a round trip, remains separate from the public token, and uses CAS per section.
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000001';
do $$
declare
    c uuid:='00000000-0000-4000-8000-000000000001';
    foe uuid:='20000000-0000-4000-8000-000000000008';
    token jsonb:='{"name":"Дозорный","icon":"blade","x":12,"y":9,"from_x":null,"from_y":null,"image":null}';
    sheet jsonb:='{"hp_current":6,"hp_max":7,"armor":2,"stat_flesh":3,"notes":"Запасной ключ"}';
    pool jsonb:='{"sides":[6,8],"faces":[-4,8],"stance":"Метод"}'; expected_book jsonb;
    snapshot jsonb; scene jsonb;
begin
    perform public.table_enemy_piece(c,foe,null,token,'{}');
    perform public.table_enemy_write(c,foe,'sheet',null,sheet);
    perform public.table_enemy_write(c,foe,'initiative',null,pool);
    perform public.table_enemy_write(c,foe,'free',null,'{"sides":[20],"faces":[11]}');
    select s.book into strict expected_book from public.table_enemy_sheets s where s.enemy_id=foe;
    if expected_book->'sheet'<>sheet or expected_book->'initiative'<>pool then raise exception 'Lost enemy data'; end if;
    begin perform public.table_enemy_write(c,foe,'sheet',null,'{}');raise exception 'Overwrote concurrent edit';
    exception when serialization_failure then null;end;
    begin perform public.table_enemy_write(c,foe,'free',expected_book->'free','{"sides":[4],"faces":[5]}');raise exception 'Invalid face accepted';
    exception when check_violation then null;end;
    begin perform public.table_enemy_piece(c,foe,token,null,'{}');raise exception 'Deleted changed sheet';
    exception when serialization_failure then null;end;
    perform public.table_enemy_piece(c,foe,token,null,expected_book);
    if exists(select from public.table_enemy_sheets where enemy_id=foe) then raise exception 'Orphaned sheet'; end if;
    perform public.table_enemy_piece(c,foe,null,token,expected_book);
    snapshot:=public.table_gm_snapshot(c,true);
    if snapshot->'enemy_books'->foe::text is distinct from expected_book then raise exception 'Missing GM data after undo'; end if;
    if public.table_board_snapshot(c,true)::text like '%Запасной ключ%' then raise exception 'Private sheet in shared snapshot'; end if;
    scene:=jsonb_build_object('format','gempire-scene','version',1,'name','Тестовый брод','players','[]'::jsonb,
            'enemies',jsonb_build_array(token||jsonb_build_object('book',expected_book)),
            'layers','{"cells":{},"marks":[{"kind":"cone30","a":41,"b":45},{"kind":"cone90","a":41,"b":45},{"kind":"cone","a":41,"b":45}]}'::jsonb);
    perform public.table_load_encounter(c,scene);
    if not exists(select from public.table_enemy_sheets s where s.book=expected_book and s.enemy_id=foe) then raise exception 'Private scene load lost sheet';end if;
    begin perform public.table_load_encounter(c,jsonb_set(scene,'{enemies,0,book,free,faces}','[123]'));raise exception 'Invalid enemy scene loaded';
    exception when check_violation then null;end;
    if not exists(select from public.table_enemy_sheets s where s.book=expected_book) then raise exception 'Failed import changed board';end if;
end; $$;
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000004';
do $$
declare c uuid:='00000000-0000-4000-8000-000000000001'; foe uuid; snap jsonb;
begin
    select user_id into strict foe from public.table_tokens where campaign_id=c and enemy;
    snap:=public.table_board_snapshot(c,true);
    if exists(select from public.table_enemy_sheets) or snap?'enemy_books' or snap::text like '%Запасной ключ%'
        or exists(select from public.table_rolls where user_id=foe) or exists(select from public.table_drafts where user_id=foe) then raise exception 'Private enemy data visible';end if;
    begin perform public.table_gm_snapshot(c,true);raise exception 'Player got GM snapshot';exception when insufficient_privilege then null;end;
    begin perform public.table_enemy_write(c,foe,'sheet',null,'{}');raise exception 'Player changed enemy';exception when insufficient_privilege then null;end;
    begin perform public.table_load_encounter(c,'{}');raise exception 'Player loaded an encounter';exception when insufficient_privilege then null;end;
end; $$;

-- The round boundary counts new rolls only. Changing a face's spent flag is not another throw.
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000004';
select public.table_roll('00000000-0000-4000-8000-000000000001',array[6,8],'Воля');
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000001';
do $$
declare c uuid:='00000000-0000-4000-8000-000000000001'; foe uuid; pool jsonb; rolled jsonb; player_roll uuid; state jsonb;
begin
    select enemy_id,book->'initiative' into strict foe,pool from public.table_enemy_sheets where campaign_id=c;
    select id into strict player_roll from public.table_rolls where campaign_id=c and user_id='10000000-0000-4000-8000-000000000004' and mode='initiative';
    perform public.table_next_round(c,1);
    state:=public.table_gm_snapshot(c,true)->'round';
    if state->>'number'<>'2' or not ((state->'previous_rolls')?player_roll::text) or not ((state->'waiting_enemies')?foe::text) then raise exception 'Old rolls counted in new round';end if;
    begin perform public.table_next_round(c,1);raise exception 'Concurrent advance skipped a round';exception when serialization_failure then null;end;
    rolled:=jsonb_set(pool,'{faces}','[4,8]');
    perform public.table_enemy_write(c,foe,'initiative',pool,rolled);
    if not ((public.table_gm_snapshot(c,true)#>'{round,waiting_enemies}')?foe::text) then raise exception 'A mark counted as a new roll';end if;
    perform public.table_cast_enemy_initiative(c,foe,rolled,rolled);
    if ((public.table_gm_snapshot(c,true)#>'{round,waiting_enemies}')?foe::text) then raise exception 'Identical reroll was overlooked';end if;
end; $$;
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000004';
do $$ declare c uuid:='00000000-0000-4000-8000-000000000001'; begin
    if exists(select from public.table_initiative_rounds) or public.table_board_snapshot(c,true)?'round' then raise exception 'Player read private tracker';end if;
    begin perform public.table_next_round(c,2);raise exception 'Player advanced round';exception when insufficient_privilege then null;end;
    begin perform public.table_cast_enemy_initiative(c,gen_random_uuid(),'{}','{}');raise exception 'Player cast for an enemy';exception when insufficient_privilege then null;end;
    perform public.table_roll(c,array[6,8],'Метод');
end; $$;
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000001';
do $$ declare c uuid:='00000000-0000-4000-8000-000000000001'; player_roll uuid; begin
    select id into strict player_roll from public.table_rolls where campaign_id=c and user_id='10000000-0000-4000-8000-000000000004' and mode='initiative';
    if (public.table_gm_snapshot(c,true)#>'{round,previous_rolls}')?player_roll::text then raise exception 'Fresh player roll considered stale'; end if;
    perform public.table_load_encounter(c,'{"format":"gempire-scene","version":1,"name":"Новая сцена","players":[],"enemies":[]}');
    if exists(select from public.table_initiative_rounds where campaign_id=c) then raise exception 'New encounter inherited old round';end if;
end; $$;

-- A saved ally can be deployed in a later scene, preserving its private sheet and d6 pool.
do $$ declare c uuid:='00000000-0000-4000-8000-000000000001'; u uuid:=gen_random_uuid();
    piece jsonb:='{"name":"Проводник","side":"ally","icon":"star","image":null,"x":15,"y":9,"from_x":null,"from_y":null}';
    book jsonb:='{"sheet":{"notes":"Тайная тропа"},"initiative":{"stance":"Воля","sides":[6,6],"faces":[4,-6]}}';
    r public.table_rolls;
begin
    begin perform public.table_confirm_move(c,auth.uid(),10,8,null,null);raise exception 'Placed GM';exception when insufficient_privilege then null;end;
    perform public.table_enemy_piece(c,u,null,piece,book);
    perform public.table_set_actions(c,u,1,null,array[4,6],null,2);
    if (public.table_gm_snapshot(c,true)->'actions'->>u::text)::int is distinct from 2 then raise exception 'Lost action count';end if;
    begin perform public.table_set_actions(c,u,1,null,array[4,6],null,3);raise exception 'Stale count write';exception when serialization_failure then null;end;
    perform public.table_enemy_piece(c,u,piece,null,book);
    if exists(select from public.table_action_counts where user_id=u) then raise exception 'Undeployed actions';end if;
    perform public.table_load_encounter(c,'{"format":"gempire-scene","version":1,"name":"Брод","players":[],"enemies":[]}');
    perform public.table_place_npc(c,u,14,9);
    if not exists(select from public.table_enemy_sheets s where s.enemy_id=u and s.book#>>'{sheet,notes}'='Тайная тропа' and s.book#>'{initiative,faces}'='[]' and s.book#>'{initiative,sides}'='[6,6]') then raise exception 'Pool lost NPC sheet';end if;
    if not exists(select from public.table_tokens where user_id=u and side='ally') then raise exception 'Lost ally';end if;
    select * into strict r from public.table_rolls where campaign_id=c and mode='initiative' and user_id='10000000-0000-4000-8000-000000000004';
    perform public.table_set_actions(c,r.user_id,1,r.id,array(select abs(n) from unnest(r.faces) n),null,0);
    perform public.table_next_round(c,1);
    if exists(select from public.table_action_counts where campaign_id=c) then raise exception 'Old action count survived next round';end if;
end; $$;
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000004';
do $$ declare c uuid:='00000000-0000-4000-8000-000000000001';begin
    if exists(select from public.table_npc_library) or exists(select from public.table_action_counts) then raise exception 'Player read private pool';end if;
    begin perform public.table_place_npc(c,gen_random_uuid(),3,3);raise exception 'Player placed NPC';exception when insufficient_privilege then null;end;
    begin perform public.table_set_actions(c,auth.uid(),2,null,array[1],null,1);raise exception 'Player set GM actions';exception when insufficient_privilege then null;end;
end;$$;
