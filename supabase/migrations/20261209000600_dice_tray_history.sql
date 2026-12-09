begin;

create table gempire_private.dice_records (
    campaign_id uuid not null references public.campaigns on delete cascade,
    user_id uuid not null references auth.users on delete cascade,
    mode text not null,
    recent jsonb not null default '[]',
    last_public jsonb,
    primary key (campaign_id,user_id,mode)
);
revoke all on gempire_private.dice_records from public,anon,authenticated;

-- Install the trigger and seed existing rolls at the same cutover.
lock table public.table_rolls in share row exclusive mode;
insert into gempire_private.dice_records(campaign_id,user_id,mode,recent,last_public)
select r.campaign_id,r.user_id,r.mode,jsonb_build_array(to_jsonb(r)),
    case when not r.is_private and gm.user_id is not null then to_jsonb(r) end
from public.table_rolls r left join public.game_masters gm using(user_id);

create function gempire_private.remember_table_dice() returns trigger
language plpgsql security definer set search_path='' as $$
declare fresh boolean := tg_op='INSERT' or new.id is distinct from old.id;
    master boolean := exists(select from public.game_masters where user_id=new.user_id);
begin
    if fresh then
        insert into gempire_private.dice_records as t(campaign_id,user_id,mode,recent,last_public)
        values(new.campaign_id,new.user_id,new.mode,jsonb_build_array(to_jsonb(new)),
            case when master and not new.is_private then to_jsonb(new) end)
        on conflict(campaign_id,user_id,mode) do update set
            recent=excluded.recent || (t.recent - (case when master then 19 else 4 end)),
            last_public=coalesce(excluded.last_public,t.last_public);
    elsif master and not new.is_private then
        update gempire_private.dice_records set last_public=to_jsonb(new)
        where campaign_id=new.campaign_id and user_id=new.user_id and mode=new.mode;
    end if;
    return null;
end; $$;
revoke all on function gempire_private.remember_table_dice() from public,anon,authenticated;
create trigger remember_table_dice after insert or update on public.table_rolls
for each row execute function gempire_private.remember_table_dice();

create function public.table_clear_roll_history(p_campaign uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
    if not gempire_private.is_master() then raise insufficient_privilege; end if;
    update gempire_private.dice_records set recent='[]'
    where campaign_id=p_campaign and user_id=auth.uid();
end; $$;

create function gempire_private.dice_tray(p_campaign uuid) returns jsonb
language sql stable security definer set search_path='' as $$
    select jsonb_build_object(
        'recent_rolls',coalesce((select jsonb_object_agg(t.mode,t.recent) from gempire_private.dice_records t
            where t.campaign_id=p_campaign and t.user_id=auth.uid() and gempire_private.is_master()),'{}'),
        'player_history',coalesce((select jsonb_object_agg(h.user_id,h.modes) from (
            select t.user_id,jsonb_object_agg(t.mode,jsonb_path_query_array(t.recent,'$[*] ? (@.is_private == false)')) as modes from gempire_private.dice_records t
            where t.campaign_id=p_campaign and gempire_private.is_master()
                and not exists(select from public.game_masters m where m.user_id=t.user_id)
            group by t.user_id) h),'{}'),
        'shown_rolls',coalesce((select jsonb_agg(t.last_public order by t.user_id,t.mode) from gempire_private.dice_records t
            where t.campaign_id=p_campaign and t.user_id<>auth.uid() and t.last_public is not null
                and gempire_private.can_join(p_campaign)),'[]'));
$$;

alter function public.table_snapshot(uuid,boolean) rename to snapshot_before_dice_history;
alter function public.snapshot_before_dice_history(uuid,boolean) set schema gempire_private;
create function public.table_snapshot(p_campaign uuid,p_field boolean) returns jsonb
language sql stable security invoker set search_path='' as $$
    select gempire_private.snapshot_before_dice_history(p_campaign,p_field) || gempire_private.dice_tray(p_campaign);
$$;
revoke all on function public.table_clear_roll_history(uuid),public.table_snapshot(uuid,boolean),
    gempire_private.dice_tray(uuid) from public,anon,authenticated;
grant execute on function public.table_clear_roll_history(uuid),public.table_snapshot(uuid,boolean),
    gempire_private.dice_tray(uuid) to authenticated;
notify pgrst,'reload schema';
commit;
