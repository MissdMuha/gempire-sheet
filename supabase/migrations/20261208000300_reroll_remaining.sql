begin;

-- A reroll uses the live free roll, including removals made since the client's last snapshot.
create function public.table_reroll_free(p_campaign uuid, p_roll uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare current_roll public.table_rolls; remaining integer[];
begin
    if not gempire_private.can_join(p_campaign) then raise insufficient_privilege; end if;
    perform pg_advisory_xact_lock(hashtextextended(p_campaign::text || auth.uid()::text || 'free', 0));
    select * into current_roll from public.table_rolls
        where campaign_id = p_campaign and user_id = auth.uid() and mode = 'free' and id = p_roll for update;
    if not found or exists(select from public.table_drafts where campaign_id=p_campaign and user_id=auth.uid() and mode='free')
        then raise exception 'Набор уже изменился' using errcode = '40001'; end if;
    select array(select current_roll.sides[i] from generate_subscripts(current_roll.sides,1) i
        where current_roll.faces[i] > 0 order by i) into remaining;
    if cardinality(remaining) = 0 then raise exception 'Все кубы убраны' using errcode = '22023'; end if;
    perform public.table_roll(p_campaign,remaining,null);
end;
$$;

revoke all on function public.table_reroll_free(uuid,uuid) from public,anon,authenticated;
grant execute on function public.table_reroll_free(uuid,uuid) to authenticated;
notify pgrst, 'reload schema';
commit;
