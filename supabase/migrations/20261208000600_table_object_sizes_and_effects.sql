begin;
create or replace function gempire_private.valid_layers(l jsonb) returns boolean
language plpgsql immutable set search_path='' as $$
declare
    entry record;
    cell jsonb;
    mark jsonb;
begin
    if jsonb_typeof(l) is distinct from 'object'
        or jsonb_typeof(l->'cells') is distinct from 'object'
        or jsonb_typeof(l->'marks') is distinct from 'array'
        or octet_length(l::text)>65536 then return false; end if;
    if jsonb_array_length(l->'marks')>80 then return false; end if;

    for entry in select * from jsonb_each(l->'cells') loop
        cell:=entry.value;
        if entry.key !~ '^(0|[1-9][0-9]{0,2})$'
            or jsonb_typeof(cell) is distinct from 'object'
            or coalesce(cell->>'t','?') not in ('','forest','conifer','water','swamp','wetwood','mountains','hills','plains','plateau')
            or jsonb_typeof(cell->'h') is distinct from 'number' or cell->>'h' !~ '^-?[0-9]{1,3}$'
            then return false; end if;
        if entry.key::int>=160 or abs((cell->>'h')::int)>100 then return false; end if;
        if cell ? 'size' and (cell->>'t' in ('','water','hills') or
            cell->'size' not in ('0.5'::jsonb,'1.25'::jsonb,'2.5'::jsonb,'3.75'::jsonb,'5'::jsonb,'7.5'::jsonb,'10'::jsonb))
            then return false; end if;
    end loop;

    for mark in select value from jsonb_array_elements(l->'marks') loop
        if coalesce(mark->>'kind','?') not in ('line','cone','circle','box')
            or jsonb_typeof(mark->'a') is distinct from 'number' or mark->>'a' !~ '^[0-9]{1,3}$'
            or jsonb_typeof(mark->'b') is distinct from 'number' or mark->>'b' !~ '^[0-9]{1,3}$'
            then return false; end if;
        if greatest((mark->>'a')::int,(mark->>'b')::int)>=160
            or (mark->'a'=mark->'b' and mark->>'kind'<>'box') then return false; end if;
        if mark ? 'effect' and coalesce(mark->>'effect','?') not in ('plain','fire','frost','poison','smoke','lightning')
            then return false; end if;
        if mark ? 'color' and (jsonb_typeof(mark->'color')<>'string' or mark->>'color' !~ '^#[0-9A-Fa-f]{6}$')
            then return false; end if;
        if mark ? 'label' and (jsonb_typeof(mark->'label')<>'string' or length(mark->>'label')>48 or mark->>'label' ~ '[[:cntrl:]]')
            then return false; end if;
    end loop;
    return true;
end;
$$;
commit;
