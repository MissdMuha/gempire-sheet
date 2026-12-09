begin;

alter table public.table_rolls add column is_private boolean not null default false;
alter table public.table_drafts add column is_private boolean not null default false;
update public.table_rolls r set is_private=true from public.game_masters m where r.user_id=m.user_id;
update public.table_drafts d set is_private=true from public.game_masters m where d.user_id=m.user_id;

create function gempire_private.set_dice_privacy() returns trigger
language plpgsql security definer set search_path='' as $$
begin
    new.is_private := exists(select from public.game_masters where user_id=new.user_id);
    return new;
end;
$$;
revoke all on function gempire_private.set_dice_privacy() from public,anon,authenticated;
-- A reroll replaces the id through ON CONFLICT. A face edit keeps its visibility.
create trigger roll_visibility before insert or update of id on public.table_rolls
    for each row execute function gempire_private.set_dice_privacy();
create trigger pool_visibility before insert or update on public.table_drafts
    for each row execute function gempire_private.set_dice_privacy();
alter policy "campaign reads rolls" on public.table_rolls
    using (gempire_private.can_join(campaign_id) and (not is_private or user_id=(select auth.uid())));
alter policy "campaign reads prepared dice" on public.table_drafts
    using (gempire_private.can_join(campaign_id) and (not is_private or user_id=(select auth.uid())));

create function public.table_reveal_roll(p_roll uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
    if not gempire_private.is_master() then raise insufficient_privilege; end if;
    update public.table_rolls set is_private=false where id=p_roll and user_id=auth.uid()
        and gempire_private.can_join(campaign_id);
    if not found then raise serialization_failure; end if;
end;
$$;

-- Replaying a move checks both its position and its trail while holding the row lock.
create function public.table_restore_move(p_campaign uuid,p_user uuid,p_expected integer[],p_target integer[])
returns void language plpgsql security definer set search_path='' as $$
declare token public.table_tokens; current_position integer[] := '{}';
begin
    if not gempire_private.can_join(p_campaign) or p_user is null
        or (p_user<>auth.uid() and not gempire_private.is_master()) then raise insufficient_privilege; end if;
    select * into token from public.table_tokens where campaign_id=p_campaign and user_id=p_user for update;
    if found then current_position:=array[token.x,token.y,token.from_x,token.from_y]; end if;
    if current_position is distinct from p_expected then raise serialization_failure; end if;
    if p_target='{}'::integer[] then
        if p_user<>auth.uid() or token.enemy or token.from_x is not null or token.image_key is not null
            or token.user_id is null then raise serialization_failure; end if;
        delete from public.table_tokens where campaign_id=p_campaign and user_id=p_user;
    else
        if cardinality(p_target) is distinct from 4 or array_ndims(p_target)<>1 or array_lower(p_target,1)<>1
            or p_target[1] is null or p_target[2] is null or p_target[1] not between 0 and 15 or p_target[2] not between 0 and 9
            or (p_target[3] is null)<>(p_target[4] is null)
            or p_target[3] not between 0 and 15 or p_target[4] not between 0 and 9 then raise invalid_parameter_value; end if;
        if token.user_id is null then
            if p_user<>auth.uid() then raise insufficient_privilege; end if;
            perform public.table_confirm_move(p_campaign,p_user,p_target[1],p_target[2],null,null);
        else
            update public.table_tokens set x=p_target[1],y=p_target[2],from_x=p_target[3],from_y=p_target[4]
                where campaign_id=p_campaign and user_id=p_user;
        end if;
    end if;
end;
$$;
revoke all on function public.table_reveal_roll(uuid),public.table_restore_move(uuid,uuid,integer[],integer[]) from public,anon,authenticated;
grant execute on function public.table_reveal_roll(uuid),public.table_restore_move(uuid,uuid,integer[],integer[]) to authenticated;
-- Snapshot comparison includes the portrait bytes as the artwork store prunes unused images.
create function public.table_edit_enemy(p_campaign uuid,p_user uuid,p_expected jsonb,p_target jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare t public.table_tokens; previous jsonb; fx integer; fy integer;
begin
    if not gempire_private.is_master() or not gempire_private.can_join(p_campaign) then raise insufficient_privilege; end if;
    perform pg_advisory_xact_lock(hashtextextended(p_campaign::text || ':field',0));
    select * into t from public.table_tokens where campaign_id=p_campaign and user_id=p_user for update;
    if found then
        if not t.enemy then raise invalid_parameter_value; end if;
        previous:=jsonb_build_object('name',t.actor,'icon',t.icon,'x',t.x,'y',t.y,'from_x',t.from_x,'from_y',t.from_y,
            'image',(select data from public.table_art where campaign_id=p_campaign and id=t.image_key));
    end if;
    if previous is distinct from p_expected then raise serialization_failure; end if;
    if p_target is null then
        perform gempire_private.table_board_edit(p_campaign,'delete',jsonb_build_object('id',p_user));
    else
        fx:=(p_target->>'from_x')::integer;
        fy:=(p_target->>'from_y')::integer;
        if (fx is null)<>(fy is null) or fx not between 0 and 15 or fy not between 0 and 9 then raise invalid_parameter_value; end if;
        perform gempire_private.table_board_edit(p_campaign,'enemy',p_target || jsonb_build_object('id',p_user,'create',previous is null));
        update public.table_tokens set from_x=fx,from_y=fy where campaign_id=p_campaign and user_id=p_user;
    end if;
end;
$$;
revoke all on function public.table_edit_enemy(uuid,uuid,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.table_edit_enemy(uuid,uuid,jsonb,jsonb) to authenticated;

notify pgrst,'reload schema';
commit;
