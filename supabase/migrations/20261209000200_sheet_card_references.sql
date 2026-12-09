begin;

create table gempire_private.character_card_links (
    character_id text references public.characters(id) on delete cascade,
    card_id uuid references public.cards(id) on delete cascade,
    primary key (character_id, card_id)
);

alter table gempire_private.character_card_links enable row level security;

create function public.character_reference_cards(p_character text, p_title text default null)
returns setof public.cards
language sql stable security definer set search_path = '' as $$
    select card.*
    from gempire_private.character_card_links link
    join public.cards card on card.id = link.card_id
    where link.character_id = p_character
        and card.owner_id = 'pool'
        and (select gempire_private.is_master() or gempire_private.owns_character(p_character))
        and (p_title is null or lower(card.card_title) = lower(p_title));
$$;

revoke all on function public.character_reference_cards(text, text) from public, anon, authenticated;
grant execute on function public.character_reference_cards(text, text) to authenticated;

commit;
