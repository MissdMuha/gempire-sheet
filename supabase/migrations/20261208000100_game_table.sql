begin;

-- One current roll of each kind per participant. Ordinary rolls preserve initiative.
create table public.table_rolls (
    id uuid primary key default gen_random_uuid(),
    campaign_id uuid not null references public.campaigns on delete cascade,
    user_id uuid not null references auth.users on delete cascade,
    actor text not null,
    mode text not null check (mode in ('free', 'initiative')),
    stance text,
    sides smallint[] not null,
    faces smallint[] not null,
    rolled_at timestamptz not null default now(),
    unique (campaign_id, user_id, mode)
);

create table public.table_tokens (
    campaign_id uuid not null references public.campaigns on delete cascade,
    user_id uuid not null references auth.users on delete cascade,
    actor text not null,
    x smallint not null check (x between 0 and 15),
    y smallint not null check (y between 0 and 9),
    primary key (campaign_id, user_id),
    unique (campaign_id, x, y)
);
alter table public.table_rolls enable row level security;
alter table public.table_tokens enable row level security;
revoke all on public.table_rolls, public.table_tokens from public, anon, authenticated;
grant select on public.table_rolls, public.table_tokens to authenticated;
create policy "campaign reads rolls" on public.table_rolls for select to authenticated
    using (gempire_private.can_join(campaign_id));
create policy "campaign reads tokens" on public.table_tokens for select to authenticated
    using (gempire_private.can_join(campaign_id));

create function gempire_private.table_actor(c uuid) returns text
language sql stable security definer set search_path = '' as $$
    select case when gempire_private.is_master() then 'Мастер' else coalesce(
        (select left(nullif(trim(char_name), ''), 40) from public.characters
         where campaign_id = c and player_user_id = auth.uid() order by id limit 1),
        'Игрок ' || left(auth.uid()::text, 4)) end;
$$;
revoke all on function gempire_private.table_actor(uuid) from public, anon, authenticated;

create function public.table_roll(p_campaign uuid, p_sides integer[], p_stance text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare kind text := case when p_stance is null then 'free' else 'initiative' end;
begin
    if not gempire_private.can_join(p_campaign) then raise insufficient_privilege; end if;
    if coalesce(cardinality(p_sides), 0) not between 1 and 30
        or array_ndims(p_sides) <> 1 or exists (
            select from unnest(p_sides) s where s is null or s not in (4,6,8,12,20)
        ) or (p_stance is not null and p_stance not in ('Плоть','Метод','Воля')) then
        raise exception 'Проверьте кубы и стойку' using errcode = '22023';
    end if;
    insert into public.table_rolls (campaign_id,user_id,actor,mode,stance,sides,faces)
    values (p_campaign,auth.uid(),gempire_private.table_actor(p_campaign),kind,p_stance,
        array(select s::smallint from unnest(p_sides) s),
        array(select (1 + floor(random() * s))::smallint from unnest(p_sides) s))
    on conflict (campaign_id,user_id,mode) do update set id = excluded.id, actor = excluded.actor,
        stance = excluded.stance, sides = excluded.sides, faces = excluded.faces, rolled_at = excluded.rolled_at;
end;
$$;

create function public.table_remove_die(p_roll uuid, p_position integer) returns void
language plpgsql security definer set search_path = '' as $$
begin
    update public.table_rolls set faces[p_position] = 0 where id = p_roll
        and gempire_private.can_join(campaign_id)
        and (user_id = auth.uid() or gempire_private.is_master())
        and p_position between 1 and cardinality(faces);
    if not found then raise exception 'Бросок изменился или недоступен' using errcode = '42501'; end if;
end;
$$;

create function public.table_move_token(p_campaign uuid, p_user uuid, p_x integer, p_y integer)
returns void language plpgsql security definer set search_path = '' as $$
begin
    if not gempire_private.can_join(p_campaign) then raise insufficient_privilege; end if;
    if p_user = auth.uid() then
        insert into public.table_tokens (campaign_id,user_id,actor,x,y)
        values (p_campaign,p_user,gempire_private.table_actor(p_campaign),p_x,p_y)
        on conflict (campaign_id,user_id) do update set x = excluded.x, y = excluded.y, actor = excluded.actor;
    elsif gempire_private.is_master() then
        update public.table_tokens set x = p_x, y = p_y where campaign_id = p_campaign and user_id = p_user;
    else raise insufficient_privilege;
    end if;
end;
$$;
revoke all on function public.table_roll(uuid,integer[],text), public.table_remove_die(uuid,integer),
    public.table_move_token(uuid,uuid,integer,integer) from public, anon, authenticated;
grant execute on function public.table_roll(uuid,integer[],text), public.table_remove_die(uuid,integer),
    public.table_move_token(uuid,uuid,integer,integer) to authenticated;
notify pgrst, 'reload schema';
commit;
