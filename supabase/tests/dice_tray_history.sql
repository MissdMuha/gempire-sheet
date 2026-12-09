\ir table_fog.sql
reset role;
\ir ../migrations/20261209000600_dice_tray_history.sql
set role authenticated;
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000001';
do $$
declare c uuid:='00000000-0000-4000-8000-000000000001'; r public.table_rolls; snap jsonb;
begin
    for i in 1..21 loop perform public.table_roll(c,array[6,8],null); end loop;
    select * into strict r from public.table_rolls where campaign_id=c and user_id=auth.uid() and mode='free';
    perform public.table_remove_die(r.id,1);
    snap:=public.table_gm_snapshot(c,false);
    if jsonb_array_length(snap#>'{recent_rolls,free}')<>20 or snap#>'{recent_rolls,free,0,faces}'<>to_jsonb(r.faces)
        then raise exception 'Incorrect master history'; end if;
    perform public.table_reveal_roll(r.id);
    perform public.table_reroll_free(c,r.id);
    perform public.table_roll(c,array[6],'Метод');
    perform public.table_clear_roll_history(c);
    snap:=public.table_gm_snapshot(c,true);
    if snap#>'{recent_rolls,free}'<>'[]' or snap#>'{recent_rolls,initiative}'<>'[]' or
        not exists(select from jsonb_array_elements(snap->'rolls') v where v->>'user_id'=auth.uid()::text and v->>'mode'='free'
            and v->>'id'<>r.id::text and v->>'is_private'='true') then raise exception 'Clearing changed live tray'; end if;
end; $$;
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000004';
do $$
declare snap jsonb:=public.table_board_snapshot('00000000-0000-4000-8000-000000000001',false);
begin
    if snap->'player_history' is distinct from '{}'::jsonb or snap->'recent_rolls' is distinct from '{}'::jsonb or not exists(select from jsonb_array_elements(snap->'shown_rolls') v
        where v->>'is_private'='false' and v->>'mode'='free' and v->'sides'='[6,8]' and v->'faces'->>0='0') or
        exists(select from jsonb_array_elements((snap->'rolls') || (snap->'shown_rolls')) v
            where v->>'user_id'='10000000-0000-4000-8000-000000000001' and v->>'is_private'='true')
        then raise exception 'Incorrect player projection'; end if;
    begin perform public.table_clear_roll_history('00000000-0000-4000-8000-000000000001');
        raise exception 'Player cleared master history'; exception when insufficient_privilege then null; end;
end; $$;
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000003';
do $$ begin
    if public.table_board_snapshot('00000000-0000-4000-8000-000000000001',false)->'shown_rolls'<>'[]' then
        raise exception 'Other campaign received published dice'; end if;
end; $$;

set request.jwt.claim.sub='10000000-0000-4000-8000-000000000004';
select public.table_roll('00000000-0000-4000-8000-000000000001',array[4,6],null);
select public.table_roll('00000000-0000-4000-8000-000000000001',array[20],null);
set request.jwt.claim.sub='10000000-0000-4000-8000-000000000001';
do $$ declare snap jsonb:=public.table_gm_snapshot('00000000-0000-4000-8000-000000000001',false);
begin
    if snap#>'{player_history,10000000-0000-4000-8000-000000000004,free,1,sides}' is distinct from '[4,6]'::jsonb then
        raise exception 'Past player toss unavailable to GM'; end if;
end; $$;
