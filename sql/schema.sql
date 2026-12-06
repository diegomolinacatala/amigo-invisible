-- Amigo invisible: rescue a secret-santa draw when someone never got their email.
--
-- Privacy model:
--   * The giver -> receiver pair is never stored. Each answer only flips two
--     unrelated flags: "this person has answered" and "this person is taken".
--   * Every answer rewrites ALL rows in a single statement, so row order and
--     transaction ids (xmin) can't be used to pair a giver with a receiver.
--   * Tables live in the private schema `amigo`, which the API doesn't expose.
--     The page can only call the three public ai_* functions, and only with the
--     game code that travels in the link.
--   * Whoever answers "no lo sé" picks a 4-digit PIN; once everybody has
--     answered, the free receivers are dealt among them and each one sees only
--     their own result.
--
-- Re-running this file drops and recreates everything (it resets the game).

drop function if exists public.ai_state(text);
drop function if exists public.ai_submit(text, text, text, text);
drop function if exists public.ai_reveal(text, text, text);
drop schema if exists amigo cascade;

create schema amigo;
revoke all on schema amigo from public, anon, authenticated;

create table amigo.config (
  id int primary key default 1 check (id = 1),
  code text not null check (length(code) >= 10)
);

create table amigo.people (
  name text primary key check (length(name) between 1 and 40),
  branch int not null,                              -- 0 = root, 1..n = family branch
  role text not null check (role in ('root', 'child', 'partner', 'kid')),
  ord int not null,
  responded boolean not null default false,
  is_unknown boolean not null default false,        -- answered "no lo sé"
  taken boolean not null default false,             -- somebody already gives to this person
  pin_salt text,
  pin_hash text,
  pin_fails int not null default 0,
  target text references amigo.people (name)        -- only for is_unknown, dealt at the end
);

alter table amigo.config enable row level security;
alter table amigo.people enable row level security;

create function amigo.code_ok(p_code text)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (select 1 from amigo.config where code = p_code);
$$;

create function amigo.pin_digest(p_salt text, p_pin text)
returns text
language sql
immutable
set search_path = ''
as $$
  select encode(sha256(convert_to(coalesce(p_salt, '') || coalesce(p_pin, ''), 'UTF8')), 'hex');
$$;

-- Deals the receivers nobody claimed among the people who answered "no lo sé",
-- never giving anyone themselves. Returns false if the numbers don't add up
-- (somebody marked the wrong person) or no valid deal exists.
create function amigo.deal_targets()
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_unknown text[];
  v_free text[];
  v_ok boolean := false;
  v_tries int := 0;
  i int;
begin
  select array_agg(name order by name) into v_unknown from amigo.people where is_unknown;
  if v_unknown is null then
    return true;
  end if;

  select array_agg(name) into v_free from amigo.people where not taken;
  if v_free is null or cardinality(v_free) <> cardinality(v_unknown) then
    return false;
  end if;

  while not v_ok and v_tries < 500 loop
    v_tries := v_tries + 1;
    select array_agg(x order by random()) into v_free from unnest(v_free) as x;
    v_ok := true;
    for i in 1 .. cardinality(v_unknown) loop
      if v_unknown[i] = v_free[i] then
        v_ok := false;
        exit;
      end if;
    end loop;
  end loop;

  if not v_ok then
    return false;
  end if;

  for i in 1 .. cardinality(v_unknown) loop
    update amigo.people set target = v_free[i] where name = v_unknown[i];
  end loop;
  return true;
end;
$$;

-- Who is in the tree and who has answered. Never says who is taken.
create function public.ai_state(p_code text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not amigo.code_ok(p_code) then
    return jsonb_build_object('ok', false);
  end if;

  return jsonb_build_object(
    'ok', true,
    'people', (
      select jsonb_agg(
        jsonb_build_object(
          'name', name,
          'branch', branch,
          'role', role,
          'responded', responded,
          'waiting', is_unknown
        )
        order by branch, ord
      )
      from amigo.people
    )
  );
end;
$$;

-- p_receiver = null means "no lo sé"; then p_pin (4 digits) is required.
create function public.ai_submit(p_code text, p_giver text, p_receiver text, p_pin text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_giver amigo.people;
  v_receiver amigo.people;
  v_salt text;
begin
  if not amigo.code_ok(p_code) then
    return jsonb_build_object('status', 'bad_code');
  end if;

  -- One answer at a time.
  perform 1 from amigo.people for update;

  select * into v_giver from amigo.people where name = p_giver;
  if not found then
    return jsonb_build_object('status', 'unknown_person');
  end if;
  if v_giver.responded then
    return jsonb_build_object('status', 'already');
  end if;

  if p_receiver is null then
    if p_pin is null or p_pin !~ '^[0-9]{4}$' then
      return jsonb_build_object('status', 'bad_pin');
    end if;
    v_salt := gen_random_uuid()::text;
    update amigo.people set
      responded  = responded  or name = p_giver,
      is_unknown = is_unknown or name = p_giver,
      pin_salt   = case when name = p_giver then v_salt else pin_salt end,
      pin_hash   = case when name = p_giver then amigo.pin_digest(v_salt, p_pin) else pin_hash end
    where true;
    return jsonb_build_object('status', 'ok');
  end if;

  if p_receiver = p_giver then
    return jsonb_build_object('status', 'self');
  end if;

  select * into v_receiver from amigo.people where name = p_receiver;
  if not found then
    return jsonb_build_object('status', 'unknown_person');
  end if;
  if v_receiver.taken then
    return jsonb_build_object('status', 'taken');
  end if;

  update amigo.people set
    responded = responded or name = p_giver,
    taken     = taken     or name = p_receiver
  where true;
  return jsonb_build_object('status', 'ok');
end;
$$;

-- For someone who answered "no lo sé": once everybody has answered, returns
-- who they give to. Locks after 8 wrong PINs.
create function public.ai_reveal(p_code text, p_name text, p_pin text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_person amigo.people;
  v_max_fails constant int := 8;
begin
  if not amigo.code_ok(p_code) then
    return jsonb_build_object('status', 'bad_code');
  end if;

  perform 1 from amigo.people for update;

  select * into v_person from amigo.people where name = p_name;
  if not found or not v_person.is_unknown then
    return jsonb_build_object('status', 'not_waiting');
  end if;
  if v_person.pin_fails >= v_max_fails then
    return jsonb_build_object('status', 'locked');
  end if;

  if v_person.pin_hash <> amigo.pin_digest(v_person.pin_salt, p_pin) then
    update amigo.people set pin_fails = pin_fails + 1 where name = p_name;
    return jsonb_build_object('status', 'bad_pin', 'left', v_max_fails - v_person.pin_fails - 1);
  end if;

  if v_person.pin_fails > 0 then
    update amigo.people set pin_fails = 0 where name = p_name;
  end if;

  if exists (select 1 from amigo.people where not responded) then
    return jsonb_build_object(
      'status', 'waiting',
      'missing', (select jsonb_agg(name order by branch, ord) from amigo.people where not responded)
    );
  end if;

  if v_person.target is null then
    if not amigo.deal_targets() then
      return jsonb_build_object('status', 'conflict');
    end if;
    select target into v_person.target from amigo.people where name = p_name;
  end if;

  return jsonb_build_object('status', 'ok', 'target', v_person.target);
end;
$$;

revoke all on all functions in schema amigo from public, anon, authenticated;
revoke all on function public.ai_state(text) from public, anon, authenticated;
revoke all on function public.ai_submit(text, text, text, text) from public, anon, authenticated;
revoke all on function public.ai_reveal(text, text, text) from public, anon, authenticated;
grant execute on function public.ai_state(text) to anon, authenticated;
grant execute on function public.ai_submit(text, text, text, text) to anon, authenticated;
grant execute on function public.ai_reveal(text, text, text) to anon, authenticated;
