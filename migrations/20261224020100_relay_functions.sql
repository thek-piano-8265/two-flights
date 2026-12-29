create schema if not exists private;

-- Helpers. /rest/rpc does not serve this schema.

create or replace function private.hash(p_key text) returns bytea language plpgsql immutable set search_path = '' as $$
begin
  if p_key is null or char_length(p_key) < 32 then raise exception 'bad_key' using errcode = 'P0001'; end if;
  return pg_catalog.sha256(convert_to(p_key, 'UTF8'));
end $$;

-- Locks the building row, so every change to one building happens one at a time.
create or replace function private.enter(p_code text) returns public.buildings language plpgsql set search_path = '' as $$
declare b public.buildings;
begin
  select * into b from public.buildings where code = upper(p_code) for update;
  if b.id is null then raise exception 'no_such_board' using errcode = 'P0001'; end if;
  if b.closed_at is not null or b.expires_at < now() then raise exception 'board_closed' using errcode = 'P0001'; end if;
  return b;
end $$;

-- A turn is ready when every bag on it is standing on the landing it is picked up from.
create or replace function private.touch(p_building uuid) returns void language sql set search_path = '' as $$
  update public.legs l set ready_at = now()
   where l.building_id = p_building and l.status = 'planned' and l.ready_at is null
     and not exists (
       select 1 from public.leg_items i join public.bags g on g.id = i.bag_id
        where i.leg_id = l.id and (g.held_by is not null or g.at_floor <> i.from_floor));
  update public.buildings set version = version + 1 where id = p_building;
$$;

-- A turn that has been called is a promise: it is either being climbed, or its bags are waiting
-- on the landing and a phone has buzzed. No better plan may take it back.
create or replace function private.called(l public.legs) returns boolean language sql immutable set search_path = '' as $$
  select l.status = 'climbing' or (l.status = 'planned' and l.ready_at is not null);
$$;

create or replace function private.scrap_plan(p_building uuid) returns void language sql set search_path = '' as $$
  update public.legs set status = 'replaced' where building_id = p_building and status = 'planned' and ready_at is null;
$$;

-- Has this person already carried a bag that is still on the stairs?
create or replace function private.has_gone(p_who uuid) returns boolean language sql stable set search_path = '' as $$
  select exists (select 1 from public.legs l join public.leg_items i on i.leg_id = l.id join public.bags g on g.id = i.bag_id
                  where l.neighbour_id = p_who and l.status = 'done' and g.delivered_at is null and not g.cancelled);
$$;

create or replace function private.new_code() returns text language sql volatile set search_path = '' as $$
  select string_agg(substr('ABCDEFGHJKMNPQRSTUVWXYZ23456789', 1 + get_byte(r.b, n) % 31, 1), '')
    from (select uuid_send(gen_random_uuid()) as b) r, generate_series(0, 5) n;
$$;

create or replace function private.add_ask(p_b public.buildings, p_hash bytea, p_name text, p_floor int, p_door text, p_bags int, p_note text)
returns uuid language plpgsql set search_path = '' as $$
declare v_ask uuid; v_label text; v_n int;
begin
  if p_floor not between 2 and p_b.floors then raise exception 'bad_floor' using errcode = 'P0001'; end if;
  if p_bags not between 1 and 4 then raise exception 'bad_bags' using errcode = 'P0001'; end if;
  if (select count(*) from public.bags where building_id = p_b.id and delivered_at is null and not cancelled) + p_bags > 12 then
    raise exception 'board_full' using errcode = 'P0001';
  end if;
  insert into public.asks (building_id, key_hash, name, floor, door, note)
  values (p_b.id, p_hash, trim(p_name), p_floor, trim(p_door), coalesce(trim(p_note), '')) returning id into v_ask;
  select count(*) into v_n from public.bags where building_id = p_b.id;
  for i in 1..p_bags loop
    v_label := chr(65 + (v_n % 26)) || case when v_n >= 26 then (v_n / 26 + 1)::text else '' end;
    insert into public.bags (building_id, ask_id, label, dest) values (p_b.id, v_ask, v_label, p_floor);
    v_n := v_n + 1;
  end loop;
  return v_ask;
end $$;

-- Names, doors and notes go. The counts stay.
create or replace function private.wipe(p_building uuid) returns void language sql set search_path = '' as $$
  update public.asks set name = '-', door = '-', note = '' where building_id = p_building;
  update public.neighbours set name = '-' where building_id = p_building;
  update public.buildings set closed_at = now(), version = version + 1 where id = p_building;
$$;

-- ---------------------------------------------------------------------------
-- Public API
-- ---------------------------------------------------------------------------

-- Boards nobody closed. Runs once a day from a scheduled job, and whenever a new board opens.
create function public.sweep() returns int language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_n int := 0;
begin
  for v_id in select id from public.buildings where closed_at is null and expires_at < now() limit 200 loop
    perform private.wipe(v_id);
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;

create function public.open_board(p_key text, p_name text, p_floors int) returns text
language plpgsql security definer set search_path = '' as $$
declare v_code text;
begin
  perform public.sweep();
  loop
    v_code := private.new_code();
    begin
      insert into public.buildings (code, name, floors, opener_hash) values (v_code, trim(p_name), p_floors, private.hash(p_key));
      return v_code;
    exception when unique_violation then null; end;
  end loop;
end $$;

create function public.join_board(p_code text, p_key text, p_name text, p_floor int, p_max_flights int, p_hands int) returns void
language plpgsql security definer set search_path = '' as $$
declare b public.buildings := private.enter(p_code); h bytea := private.hash(p_key);
begin
  if p_floor not between 1 and b.floors then raise exception 'bad_floor' using errcode = 'P0001'; end if;
  if exists (select 1 from public.legs l join public.neighbours n on n.id = l.neighbour_id
              where n.building_id = b.id and n.key_hash = h and l.status in ('planned', 'climbing')) then
    raise exception 'busy' using errcode = 'P0001';
  end if;
  if (select count(*) from public.neighbours where building_id = b.id) >= 80 then raise exception 'board_full' using errcode = 'P0001'; end if;
  insert into public.neighbours (building_id, key_hash, name, floor, max_flights, hands)
  values (b.id, h, trim(p_name), p_floor, p_max_flights, p_hands)
  on conflict (building_id, key_hash) do update
    set name = excluded.name, floor = excluded.floor, max_flights = excluded.max_flights, hands = excluded.hands, resting = false;
  perform private.touch(b.id);
end $$;

create function public.ask_for_help(p_code text, p_key text, p_name text, p_floor int, p_door text, p_bags int, p_note text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare b public.buildings := private.enter(p_code); v uuid;
begin
  v := private.add_ask(b, private.hash(p_key), p_name, p_floor, p_door, p_bags, p_note);
  perform private.touch(b.id);
  return v;
end $$;

-- The phones solve. This checks. Any phone may send a plan, so nothing in it is trusted:
-- a plan that breaks one rule is refused whole, and a legal plan that is no better than
-- the one on the wall is refused too.
create function public.propose_plan(p_code text, p_version int, p_legs jsonb) returns text
language plpgsql security definer set search_path = '' as $$
declare
  b public.buildings := private.enter(p_code);
  v_again boolean; v_worst int; v_total int; v_old_again boolean; v_old_worst int; v_old_total int; v_old_complete boolean;
  v_leg record; v_id uuid;
begin
  if b.version <> p_version then return 'stale'; end if;
  if jsonb_typeof(p_legs) <> 'array' or jsonb_array_length(p_legs) not between 1 and 80 then return 'malformed'; end if;

  create temp table p_leg on commit drop as
    select (x.v->>'carrier')::uuid as neighbour_id, (x.v->>'from')::int as f, (x.v->>'to')::int as t, x.n, x.v->'items' as items
      from jsonb_array_elements(p_legs) with ordinality as x(v, n);
  create temp table p_item on commit drop as
    select l.n, l.f as leg_f, l.t as leg_t, (i->>'bag')::uuid as bag_id, (i->>'from')::int as f, (i->>'to')::int as t
      from pg_temp.p_leg l, jsonb_array_elements(l.items) i;
  -- Where each open bag is, or will be once the turn that has been called for it is over.
  create temp table p_bag on commit drop as
    select g.id, g.dest, coalesce(h.to_floor, g.at_floor) as at_floor
      from public.bags g left join (
        select i.bag_id, i.to_floor from public.leg_items i join public.legs l on l.id = i.leg_id
         where l.building_id = b.id and private.called(l)) h on h.bag_id = g.id
     where g.building_id = b.id and g.delivered_at is null and not g.cancelled and coalesce(h.to_floor, g.at_floor) < g.dest;

  -- 1. Each carrier lives here, is not resting or already called, has one leg, and stays inside their own limit.
  if exists (select 1 from pg_temp.p_leg l left join public.neighbours n on n.id = l.neighbour_id and n.building_id = b.id
              where n.id is null or n.resting or l.f < 1 or l.t > b.floors or l.f >= l.t
                 or greatest(n.floor, l.t) - least(n.floor, l.f) > n.max_flights
                 or exists (select 1 from public.legs c where c.neighbour_id = n.id and private.called(c))) then return 'carrier'; end if;
  if (select count(*) <> count(distinct neighbour_id) from pg_temp.p_leg) then return 'carrier_twice'; end if;

  -- 2. Bags are open bags of this building, stay on their carrier's stretch, and are put down
  --    only at the end of a leg or at their own door.
  if exists (select 1 from pg_temp.p_item i left join pg_temp.p_bag g on g.id = i.bag_id
              where g.id is null or i.f < i.leg_f or i.t > i.leg_t or i.f >= i.t or (i.t <> i.leg_t and i.t <> g.dest)) then return 'item'; end if;
  if exists (select 1 from pg_temp.p_leg l where not exists (select 1 from pg_temp.p_item i where i.n = l.n)) then return 'empty_leg'; end if;

  -- 3. Nobody has more bags than hands on any flight.
  if exists (select 1 from pg_temp.p_leg l join public.neighbours n on n.id = l.neighbour_id
               cross join lateral generate_series(l.f, l.t - 1) g
              where (select count(*) from pg_temp.p_item i where i.n = l.n and i.f <= g and i.t > g) > n.hands) then return 'hands'; end if;

  -- 4. Every open bag crosses every flight between it and its door exactly once.
  if exists (select 1 from pg_temp.p_bag g cross join lateral generate_series(g.at_floor, g.dest - 1) s
              where (select count(*) from pg_temp.p_item i where i.bag_id = g.id and i.f <= s and i.t > s) <> 1)
  or exists (select 1 from pg_temp.p_item i join pg_temp.p_bag g on g.id = i.bag_id where i.f < g.at_floor or i.t > g.dest) then return 'gap'; end if;

  -- 5. It has to beat the plan on the wall, unless that one no longer gets every bag home. Better means:
  --    asks nobody twice, then an easier climb for the busiest person, then fewer flights in all.
  select bool_or(private.has_gone(n.id)), max(greatest(n.floor, l.t) - least(n.floor, l.f)), sum(greatest(n.floor, l.t) - least(n.floor, l.f))
    into v_again, v_worst, v_total from pg_temp.p_leg l join public.neighbours n on n.id = l.neighbour_id;
  select bool_or(private.has_gone(neighbour_id)), max(flights), sum(flights) into v_old_again, v_old_worst, v_old_total
    from public.legs where building_id = b.id and status = 'planned' and ready_at is null;
  v_old_complete := not exists (
    select 1 from pg_temp.p_bag g cross join lateral generate_series(g.at_floor, g.dest - 1) s
     where not exists (select 1 from public.leg_items i join public.legs l on l.id = i.leg_id
                        where i.bag_id = g.id and l.status = 'planned' and l.ready_at is null and i.from_floor <= s and i.to_floor > s));
  if v_old_complete and v_old_worst is not null and (v_again, v_worst, v_total) >= (v_old_again, v_old_worst, v_old_total) then return 'not_better'; end if;

  perform private.scrap_plan(b.id);
  for v_leg in select l.*, greatest(n.floor, l.t) - least(n.floor, l.f) as flights
                 from pg_temp.p_leg l join public.neighbours n on n.id = l.neighbour_id order by l.n loop
    insert into public.legs (building_id, neighbour_id, from_floor, to_floor, flights)
    values (b.id, v_leg.neighbour_id, v_leg.f, v_leg.t, v_leg.flights) returning id into v_id;
    insert into public.leg_items (leg_id, bag_id, from_floor, to_floor)
    select v_id, i.bag_id, i.f, i.t from pg_temp.p_item i where i.n = v_leg.n;
  end loop;
  perform private.touch(b.id);
  return 'ok';
end $$;

create function public.pick_up(p_code text, p_key text, p_leg uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare b public.buildings := private.enter(p_code); l public.legs;
begin
  select x.* into l from public.legs x join public.neighbours n on n.id = x.neighbour_id
   where x.id = p_leg and x.building_id = b.id and n.key_hash = private.hash(p_key);
  if l.id is null then raise exception 'not_your_turn' using errcode = 'P0001'; end if;
  if l.status in ('climbing', 'done') then return; end if;               -- the stairwell ate the first reply; tapping again is fine
  if l.status <> 'planned' or l.ready_at is null then raise exception 'not_ready' using errcode = 'P0001'; end if;
  update public.legs set status = 'climbing', started_at = now() where id = l.id;
  update public.bags g set held_by = l.id from public.leg_items i where i.leg_id = l.id and i.bag_id = g.id;
  perform private.touch(b.id);
end $$;

create function public.drop_off(p_code text, p_key text, p_leg uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare b public.buildings := private.enter(p_code); l public.legs;
begin
  select x.* into l from public.legs x join public.neighbours n on n.id = x.neighbour_id
   where x.id = p_leg and x.building_id = b.id and n.key_hash = private.hash(p_key);
  if l.id is null then raise exception 'not_your_turn' using errcode = 'P0001'; end if;
  if l.status = 'done' then return; end if;
  if l.status <> 'climbing' then raise exception 'not_ready' using errcode = 'P0001'; end if;
  update public.legs set status = 'done', done_at = now() where id = l.id;
  update public.neighbours set trips = trips + 1, flights = flights + l.flights where id = l.neighbour_id;
  update public.bags g set at_floor = i.to_floor, held_by = null,
         delivered_at = case when i.to_floor = g.dest then now() end
    from public.leg_items i where i.leg_id = l.id and i.bag_id = g.id;
  perform private.touch(b.id);
end $$;

-- Nobody came. Anyone on the board may pass the turn on, but only the server's clock says when.
create function public.pass_turn(p_code text, p_leg uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare b public.buildings := private.enter(p_code); v_who uuid;
begin
  update public.legs set status = 'passed'
   where id = p_leg and building_id = b.id and status = 'planned' and ready_at < now() - make_interval(secs => b.patience_s)
  returning neighbour_id into v_who;
  if v_who is null then return false; end if;
  update public.neighbours set resting = true where id = v_who;
  perform private.scrap_plan(b.id);
  perform private.touch(b.id);
  return true;
end $$;

create function public.set_resting(p_code text, p_key text, p_resting boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare b public.buildings := private.enter(p_code); v_who uuid;
begin
  update public.neighbours set resting = p_resting where building_id = b.id and key_hash = private.hash(p_key) returning id into v_who;
  if p_resting and exists (select 1 from public.legs where neighbour_id = v_who and status = 'planned') then
    update public.legs set status = 'replaced' where neighbour_id = v_who and status = 'planned';
    perform private.scrap_plan(b.id);
  end if;
  perform private.touch(b.id);
end $$;

create function public.got_it(p_code text, p_key text, p_bag uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare b public.buildings := private.enter(p_code);
begin
  update public.bags g set received_at = now() from public.asks a
   where g.id = p_bag and a.id = g.ask_id and a.building_id = b.id and a.key_hash = private.hash(p_key) and g.delivered_at is not null;
  perform private.touch(b.id);
end $$;

create function public.cancel_ask(p_code text, p_key text, p_ask uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare b public.buildings := private.enter(p_code);
begin
  if exists (select 1 from public.bags where ask_id = p_ask and (held_by is not null or at_floor > 1)) then
    raise exception 'already_moving' using errcode = 'P0001';
  end if;
  update public.asks set cancelled = true, name = '-', door = '-', note = ''
   where id = p_ask and building_id = b.id and key_hash = private.hash(p_key);
  if found then
    update public.bags set cancelled = true where ask_id = p_ask;
    update public.legs l set status = 'replaced' where l.building_id = b.id and l.status = 'planned'
       and exists (select 1 from public.leg_items i join public.bags g on g.id = i.bag_id where i.leg_id = l.id and g.ask_id = p_ask);
    perform private.scrap_plan(b.id);
  end if;
  perform private.touch(b.id);
end $$;

-- The elevator is back.
create function public.close_board(p_code text, p_key text) returns void
language plpgsql security definer set search_path = '' as $$
declare b public.buildings := private.enter(p_code);
begin
  if b.opener_hash <> private.hash(p_key) then raise exception 'not_the_opener' using errcode = 'P0001'; end if;
  perform private.wipe(b.id);
end $$;

-- Everything one phone may see. Doors and notes appear for two people only: whoever asked,
-- and the neighbour whose leg ends at that door.
create function public.get_board(p_code text, p_key text, p_since int default 0) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare b public.buildings; h bytea := private.hash(p_key); v_me uuid;
begin
  select * into b from public.buildings where code = upper(p_code);
  if b.id is null then raise exception 'no_such_board' using errcode = 'P0001'; end if;
  -- Past its date but not swept yet: treat it as gone already.
  if b.closed_at is null and b.expires_at < now() then
    return jsonb_build_object('version', b.version + 1, 'now', now(), 'code', b.code, 'name', b.name, 'floors', b.floors, 'demo', b.demo,
      'patience', b.patience_s, 'closed', true, 'opener', false, 'me', null, 'neighbours', '[]'::jsonb, 'bags', '[]'::jsonb, 'legs', '[]'::jsonb);
  end if;
  if b.version = p_since then return jsonb_build_object('version', b.version, 'now', now()); end if;
  select id into v_me from public.neighbours where building_id = b.id and key_hash = h;
  return jsonb_build_object(
    'version', b.version, 'now', now(), 'code', b.code, 'name', b.name, 'floors', b.floors, 'demo', b.demo,
    'patience', b.patience_s, 'closed', b.closed_at is not null, 'opener', b.opener_hash = h, 'me', v_me,
    'neighbours', coalesce((select jsonb_agg(jsonb_build_object('id', n.id, 'name', n.name, 'floor', n.floor, 'max', n.max_flights,
        'hands', n.hands, 'resting', n.resting, 'trips', n.trips, 'flights', n.flights) order by n.floor desc, n.name)
        from public.neighbours n where n.building_id = b.id), '[]'),
    'bags', coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'label', g.label, 'at', g.at_floor, 'dest', g.dest, 'leg', g.held_by,
        'delivered', g.delivered_at is not null, 'received', g.received_at is not null, 'mine', a.key_hash = h, 'ask', case when a.key_hash = h then a.id end,
        'who', case when s.ok then a.name end, 'door', case when s.ok then a.door end, 'note', case when s.ok then a.note end) order by g.label)
        from public.bags g join public.asks a on a.id = g.ask_id
        cross join lateral (select a.key_hash = h or exists (
            select 1 from public.leg_items i join public.legs l on l.id = i.leg_id
             where i.bag_id = g.id and i.to_floor = g.dest and l.neighbour_id = v_me and l.status in ('planned', 'climbing')) as ok) s
        where g.building_id = b.id and not g.cancelled), '[]'),
    'legs', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'who', l.neighbour_id, 'from', l.from_floor, 'to', l.to_floor, 'flights', l.flights,
        'status', l.status, 'ready', l.ready_at, 'items', (select jsonb_agg(jsonb_build_object('bag', i.bag_id, 'from', i.from_floor, 'to', i.to_floor) order by i.from_floor)
          from public.leg_items i where i.leg_id = l.id)) order by l.to_floor, l.from_floor)
        from public.legs l where l.building_id = b.id and l.status in ('planned', 'climbing', 'done')), '[]'));
end $$;

-- A building that is already mid-outage, so one visitor can watch a relay on their own.
-- The visitor's browser holds the keys of the pretend neighbours and taps for them.
create function public.open_demo(p_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_code text := public.open_board(p_key, '40 Harbor Street', 14);
  b public.buildings; v_keys jsonb := '[]'; v_key text; r record;
begin
  update public.buildings set demo = true, patience_s = 6, expires_at = now() + interval '3 hours' where code = v_code returning * into b;
  for r in select * from (values
      ('Dev', 2, 3, 2), ('Rosa', 3, 2, 2), ('Tomasz', 5, 3, 2), ('Lin', 6, 2, 1), ('Amara', 7, 3, 2), ('Jonah', 9, 3, 2),
      ('Mei', 11, 2, 2), ('Oskar', 12, 4, 1), ('Priya', 13, 3, 2)) as x(name, floor, max_flights, hands) loop
    v_key := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
    insert into public.neighbours (building_id, key_hash, name, floor, max_flights, hands)
    values (b.id, private.hash(v_key), r.name, r.floor, r.max_flights, r.hands);
    v_keys := v_keys || jsonb_build_object('key', v_key, 'name', r.name);
  end loop;
  v_key := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  perform private.add_ask(b, private.hash(v_key), 'Mrs. Alvarez', 14, '14C', 2, 'Milk and eggs. Please knock loudly.');
  perform private.touch(b.id);
  return jsonb_build_object('code', v_code, 'keys', v_keys);
end $$;

-- Deny by default, then open exactly the functions above to signed-out phones.
revoke execute on all functions in schema public from public, anon, authenticated;
revoke all on schema private from public;
grant execute on function
  public.open_board(text, text, int), public.open_demo(text), public.get_board(text, text, int),
  public.join_board(text, text, text, int, int, int), public.ask_for_help(text, text, text, int, text, int, text),
  public.propose_plan(text, int, jsonb), public.pick_up(text, text, uuid), public.drop_off(text, text, uuid),
  public.pass_turn(text, uuid), public.set_resting(text, text, boolean), public.got_it(text, text, uuid),
  public.cancel_ask(text, text, uuid), public.close_board(text, text), public.sweep()
to anon;
