-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

create or replace function private.patience(b public.buildings) returns interval language sql immutable set search_path = '' as $$
  select make_interval(secs => b.patience_s);
$$;

-- Only phones that asked to be reached get a notice.
create or replace function private.tell(p_building uuid, p_hash bytea, p_kind text, p_leg uuid, p_due timestamptz) returns void language sql set search_path = '' as $$
  insert into public.notices (building_id, key_hash, kind, leg_id, due_at)
  select p_building, p_hash, p_kind, p_leg, p_due
   where exists (select 1 from public.phones where building_id = p_building and key_hash = p_hash);
$$;

-- A turn is ready when every bag on it is standing on the landing it is picked up from.
-- The person is told now, and once more when half their time is gone.
create or replace function private.touch(p_building uuid) returns void language plpgsql set search_path = '' as $$
declare r record;
begin
  for r in
    update public.legs l set ready_at = now()
      from public.neighbours n, public.buildings b
     where n.id = l.neighbour_id and b.id = l.building_id
       and l.building_id = p_building and l.status = 'planned' and l.ready_at is null
       and not exists (
         select 1 from public.leg_items i join public.bags g on g.id = i.bag_id
          where i.leg_id = l.id and (g.held_by is not null or g.at_floor <> i.from_floor))
    returning l.id, n.key_hash, b.demo, private.patience(b) as patience
  loop
    perform private.tell(p_building, r.key_hash, 'turn', r.id, now());
    if not r.demo then perform private.tell(p_building, r.key_hash, 'again', r.id, now() + r.patience / 2); end if;
  end loop;
  update public.buildings set version = version + 1 where id = p_building;
end $$;

create or replace function private.wipe(p_building uuid) returns void language sql set search_path = '' as $$
  update public.asks set name = '-', door = '-', note = '' where building_id = p_building;
  update public.neighbours set name = '-' where building_id = p_building;
  delete from public.notices where building_id = p_building;
  delete from public.phones where building_id = p_building;
  update public.buildings set closed_at = now(), alarm_at = null, version = version + 1 where id = p_building;
$$;

-- Nobody came: free the turn, let that person rest, and clear the plan that depended on them.
create or replace function private.pass(b public.buildings, p_leg uuid) returns boolean language plpgsql set search_path = '' as $$
declare v_who uuid; v_hash bytea;
begin
  update public.legs set status = 'passed'
   where id = p_leg and building_id = b.id and status = 'planned' and ready_at < now() - private.patience(b)
  returning neighbour_id into v_who;
  if v_who is null then return false; end if;
  update public.neighbours set resting = true where id = v_who returning key_hash into v_hash;
  perform private.tell(b.id, v_hash, 'passed', p_leg, now());
  perform private.scrap_plan(b.id);
  return true;
end $$;

create or replace function public.pass_turn(p_code text, p_leg uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare b public.buildings := private.enter(p_code);
begin
  if not private.pass(b, p_leg) then return false; end if;
  perform private.touch(b.id);
  return true;
end $$;

-- A tap made in a stairwell with no signal can arrive after the turn was passed on. If the bags have not
-- moved since, the bags are in that person's hands and the board was wrong, so the turn goes back to them.
create or replace function public.pick_up(p_code text, p_key text, p_leg uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare b public.buildings := private.enter(p_code); l public.legs;
begin
  select x.* into l from public.legs x join public.neighbours n on n.id = x.neighbour_id
   where x.id = p_leg and x.building_id = b.id and n.key_hash = private.hash(p_key);
  if l.id is null then raise exception 'not_your_turn' using errcode = 'P0001'; end if;
  if l.status in ('climbing', 'done') then return; end if;               -- the stairwell ate the first reply; tapping again is fine
  if l.status = 'passed' and not exists (
       select 1 from public.leg_items i join public.bags g on g.id = i.bag_id
        where i.leg_id = l.id and (g.held_by is not null or g.at_floor <> i.from_floor or g.cancelled)) then
    update public.legs o set status = 'replaced' where o.building_id = b.id and o.status = 'planned'
       and (o.neighbour_id = l.neighbour_id or exists (select 1 from public.leg_items i join public.leg_items m on m.bag_id = i.bag_id
                                                        where i.leg_id = o.id and m.leg_id = l.id));
    perform private.scrap_plan(b.id);
    update public.neighbours set resting = false where id = l.neighbour_id;
  elsif l.status <> 'planned' or l.ready_at is null then raise exception 'not_ready' using errcode = 'P0001'; end if;
  update public.legs set status = 'climbing', started_at = now() where id = l.id;
  update public.bags g set held_by = l.id from public.leg_items i where i.leg_id = l.id and i.bag_id = g.id;
  perform private.touch(b.id);
end $$;

create or replace function public.drop_off(p_code text, p_key text, p_leg uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare b public.buildings := private.enter(p_code); l public.legs; v_hash bytea;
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
  -- Tell whoever asked, once everything they asked for is at the door.
  for v_hash in select a.key_hash from public.asks a where a.building_id = b.id and not a.cancelled
     and exists (select 1 from public.leg_items i join public.bags g on g.id = i.bag_id where i.leg_id = l.id and g.ask_id = a.id and g.delivered_at is not null)
     and not exists (select 1 from public.bags g where g.ask_id = a.id and not g.cancelled and g.delivered_at is null) loop
    perform private.tell(b.id, v_hash, 'home', null, now());
  end loop;
  perform private.touch(b.id);
end $$;

-- ---------------------------------------------------------------------------
-- The sticker
-- ---------------------------------------------------------------------------

create function public.add_house(p_name text, p_floors int, p_once uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare v_code text;
begin
  select code into v_code from public.houses where once = p_once;
  if v_code is not null then return v_code; end if;
  loop
    v_code := private.new_code();
    begin
      insert into public.houses (code, name, floors, once) values (v_code, trim(p_name), p_floors, p_once);
      return v_code;
    exception when unique_violation then
      select code into v_code from public.houses where once = p_once;
      if v_code is not null then return v_code; end if;
    end;
  end loop;
end $$;

create function public.get_house(p_code text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare h public.houses;
begin
  select * into h from public.houses where code = upper(p_code);
  if h.id is null then raise exception 'no_such_house' using errcode = 'P0001'; end if;
  return jsonb_build_object('code', h.code, 'name', h.name, 'floors', h.floors,
    'board', (select code from public.buildings where house_id = h.id and closed_at is null and expires_at > now()));
end $$;

-- "The elevator is out." The first tap opens the board, every later one lands on the same board.
create function public.open_house_board(p_house text, p_key text) returns text
language plpgsql security definer set search_path = '' as $$
declare h public.houses; v_id uuid; v_code text;
begin
  select * into h from public.houses where code = upper(p_house) for update;
  if h.id is null then raise exception 'no_such_house' using errcode = 'P0001'; end if;
  for v_id in select id from public.buildings where house_id = h.id and closed_at is null and expires_at <= now() loop
    perform private.wipe(v_id);
  end loop;
  select code into v_code from public.buildings where house_id = h.id and closed_at is null;
  if v_code is not null then return v_code; end if;
  v_code := public.open_board(p_key, h.name, h.floors);
  update public.buildings set house_id = h.id where code = v_code;
  return v_code;
end $$;

drop function public.open_board(text, text, int);
create function public.open_board(p_key text, p_name text, p_floors int, p_once uuid default null) returns text
language plpgsql security definer set search_path = '' as $$
declare v_code text;
begin
  perform public.sweep();
  select code into v_code from public.buildings where once = p_once and opener_hash = private.hash(p_key);
  if v_code is not null then return v_code; end if;
  loop
    v_code := private.new_code();
    begin
      insert into public.buildings (code, name, floors, opener_hash, once) values (v_code, trim(p_name), p_floors, private.hash(p_key), p_once);
      return v_code;
    exception when unique_violation then
      select code into v_code from public.buildings where once = p_once and opener_hash = private.hash(p_key);
      if v_code is not null then return v_code; end if;
    end;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Joining and asking, also for somebody else
-- ---------------------------------------------------------------------------

drop function public.join_board(text, text, text, int, int, int);
create function public.join_board(p_code text, p_key text, p_name text, p_floor int, p_max_flights int, p_hands int, p_no_phone boolean default false) returns void
language plpgsql security definer set search_path = '' as $$
declare b public.buildings := private.enter(p_code); h bytea := private.hash(p_key);
begin
  if p_floor not between 1 and b.floors then raise exception 'bad_floor' using errcode = 'P0001'; end if;
  if exists (select 1 from public.legs l join public.neighbours n on n.id = l.neighbour_id
              where n.building_id = b.id and n.key_hash = h and l.status in ('planned', 'climbing')) then
    raise exception 'busy' using errcode = 'P0001';
  end if;
  if (select count(*) from public.neighbours where building_id = b.id and key_hash <> h) >= 80 then raise exception 'board_full' using errcode = 'P0001'; end if;
  insert into public.neighbours (building_id, key_hash, name, floor, max_flights, hands, no_phone)
  values (b.id, h, trim(p_name), p_floor, p_max_flights, p_hands, p_no_phone)
  on conflict (building_id, key_hash) do update
    set name = excluded.name, floor = excluded.floor, max_flights = excluded.max_flights, hands = excluded.hands, no_phone = excluded.no_phone, resting = false;
  perform private.touch(b.id);
end $$;

drop function if exists private.add_ask(public.buildings, bytea, text, int, text, int, text);
create or replace function private.add_ask(p_b public.buildings, p_hash bytea, p_name text, p_floor int, p_door text, p_bags int, p_note text, p_id uuid default gen_random_uuid())
returns uuid language plpgsql set search_path = '' as $$
declare v_ask uuid; v_label text; v_n int;
begin
  if p_floor not between 2 and p_b.floors then raise exception 'bad_floor' using errcode = 'P0001'; end if;
  if p_bags not between 1 and 4 then raise exception 'bad_bags' using errcode = 'P0001'; end if;
  if (select count(*) from public.bags where building_id = p_b.id and delivered_at is null and not cancelled) + p_bags > 12 then
    raise exception 'board_full' using errcode = 'P0001';
  end if;
  insert into public.asks (id, building_id, key_hash, name, floor, door, note)
  values (p_id, p_b.id, p_hash, trim(p_name), p_floor, trim(p_door), coalesce(trim(p_note), '')) returning id into v_ask;
  select count(*) into v_n from public.bags where building_id = p_b.id;
  for i in 1..p_bags loop
    v_label := chr(65 + (v_n % 26)) || case when v_n >= 26 then (v_n / 26 + 1)::text else '' end;
    insert into public.bags (building_id, ask_id, label, dest) values (p_b.id, v_ask, v_label, p_floor);
    v_n := v_n + 1;
  end loop;
  return v_ask;
end $$;

drop function public.ask_for_help(text, text, text, int, text, int, text);
create function public.ask_for_help(p_code text, p_key text, p_name text, p_floor int, p_door text, p_bags int, p_note text, p_once uuid default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare b public.buildings := private.enter(p_code); h bytea := private.hash(p_key); v uuid;
begin
  -- The same ask sent twice from a bad connection is one ask.
  select id into v from public.asks where id = p_once and building_id = b.id and key_hash = h;
  if v is not null then return v; end if;
  v := private.add_ask(b, h, p_name, p_floor, p_door, p_bags, p_note, coalesce(p_once, gen_random_uuid()));
  perform private.touch(b.id);
  return v;
end $$;

-- ---------------------------------------------------------------------------
-- Phones
-- ---------------------------------------------------------------------------

-- The worker posts to this address, so it has to belong to a browser's push service and to nobody else.
create function public.save_phone(p_code text, p_key text, p_endpoint text, p_p256dh text, p_auth text, p_lang text) returns void
language plpgsql security definer set search_path = '' as $$
declare b public.buildings := private.enter(p_code); h bytea := private.hash(p_key); r record;
begin
  if p_endpoint !~ '^https://([a-z0-9-]+\.)*(fcm\.googleapis\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com)/[!-~]+$' then
    raise exception 'bad_phone' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.neighbours where building_id = b.id and key_hash = h)
     and not exists (select 1 from public.asks where building_id = b.id and key_hash = h and not cancelled) then
    raise exception 'bad_phone' using errcode = 'P0001';
  end if;
  insert into public.phones values (b.id, h, p_endpoint, p_p256dh, p_auth, case when p_lang in ('es', 'ko') then p_lang else 'en' end)
  on conflict (building_id, key_hash) do update set endpoint = excluded.endpoint, p256dh = excluded.p256dh, auth = excluded.auth, lang = excluded.lang;
  -- Allowed it while already being called: the page has said it once, the phone still gets the second call.
  for r in select l.id, l.ready_at from public.legs l join public.neighbours n on n.id = l.neighbour_id
            where n.building_id = b.id and n.key_hash = h and l.status = 'planned' and l.ready_at is not null
              and not exists (select 1 from public.notices x where x.leg_id = l.id and x.key_hash = h) loop
    perform private.tell(b.id, h, 'again', r.id, r.ready_at + private.patience(b) / 2);
  end loop;
  update public.buildings set version = version + 1 where id = b.id;
end $$;

create function public.drop_phone(p_code text, p_key text) returns void
language plpgsql security definer set search_path = '' as $$
declare b public.buildings := private.enter(p_code);
begin
  delete from public.phones where building_id = b.id and key_hash = private.hash(p_key);
  delete from public.notices where building_id = b.id and key_hash = private.hash(p_key) and sent_at is null;
  update public.buildings set version = version + 1 where id = b.id;
end $$;

-- "Lock your phone now." Lets anyone feel what being called is like.
create function public.try_buzz(p_code text, p_key text, p_wait_s int default 8) returns boolean
language plpgsql security definer set search_path = '' as $$
declare b public.buildings := private.enter(p_code); h bytea := private.hash(p_key);
begin
  if exists (select 1 from public.notices where building_id = b.id and key_hash = h and kind = 'test' and due_at > now() - interval '20 seconds') then return false; end if;
  perform private.tell(b.id, h, 'test', null, now() + make_interval(secs => least(greatest(p_wait_s, 0), 30)));
  return exists (select 1 from public.phones where building_id = b.id and key_hash = h);
end $$;

-- ---------------------------------------------------------------------------
-- What one phone sees
-- ---------------------------------------------------------------------------

-- Doors and notes go to whoever asked, and to the neighbour whose leg ends at that door.
create or replace function private.board_json(b public.buildings, h bytea, p_mine uuid[]) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'version', b.version, 'now', now(), 'code', b.code, 'name', b.name, 'floors', b.floors, 'demo', b.demo,
    'patience', b.patience_s, 'closed', b.closed_at is not null, 'opener', coalesce(b.opener_hash = h, false),
    'house', (select code from public.houses where id = b.house_id),
    'me', (select id from public.neighbours where building_id = b.id and key_hash = h), 'mine', to_jsonb(p_mine),
    'neighbours', coalesce((select jsonb_agg(jsonb_build_object('id', n.id, 'name', n.name, 'floor', n.floor, 'max', n.max_flights,
        'hands', n.hands, 'resting', n.resting, 'trips', n.trips, 'flights', n.flights, 'noPhone', n.no_phone,
        'buzz', not n.no_phone and exists (select 1 from public.phones p where p.building_id = b.id and p.key_hash = n.key_hash)) order by n.floor desc, n.name)
        from public.neighbours n where n.building_id = b.id), '[]'),
    'bags', coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'label', g.label, 'at', g.at_floor, 'dest', g.dest, 'leg', g.held_by,
        'delivered', g.delivered_at is not null, 'received', g.received_at is not null, 'mine', coalesce(a.key_hash = h, false), 'ask', case when a.key_hash = h then a.id end,
        'who', case when s.ok then a.name end, 'door', case when s.ok then a.door end, 'note', case when s.ok then a.note end) order by g.label)
        from public.bags g join public.asks a on a.id = g.ask_id
        cross join lateral (select coalesce(a.key_hash = h, false) or exists (
            select 1 from public.leg_items i join public.legs l on l.id = i.leg_id
             where i.bag_id = g.id and i.to_floor = g.dest and l.neighbour_id = any (p_mine) and l.status in ('planned', 'climbing')) as ok) s
        where g.building_id = b.id and not g.cancelled), '[]'),
    'legs', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'who', l.neighbour_id, 'from', l.from_floor, 'to', l.to_floor, 'flights', l.flights,
        'status', l.status, 'ready', l.ready_at, 'items', (select jsonb_agg(jsonb_build_object('bag', i.bag_id, 'from', i.from_floor, 'to', i.to_floor) order by i.from_floor)
          from public.leg_items i where i.leg_id = l.id)) order by l.to_floor, l.from_floor)
        from public.legs l where l.building_id = b.id and l.status in ('planned', 'climbing', 'done')), '[]'));
$$;

-- Something should have been said by now and has not been. Any open page that sees this rings the bell again.
create or replace function private.owed(b public.buildings) returns boolean language sql stable set search_path = '' as $$
  select not b.demo and b.closed_at is null and (
    exists (select 1 from public.notices where building_id = b.id and sent_at is null and tries < 4 and due_at < now() - interval '4 seconds')
    or exists (select 1 from public.legs where building_id = b.id and status = 'planned' and ready_at < now() - private.patience(b) - interval '4 seconds'));
$$;

drop function public.get_board(text, text, int);
create function public.get_board(p_code text, p_key text, p_since int default 0, p_others text[] default '{}') returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare b public.buildings; h bytea := private.hash(p_key); v_mine uuid[]; v_owed jsonb;
begin
  select * into b from public.buildings where code = upper(p_code);
  if b.id is null then raise exception 'no_such_board' using errcode = 'P0001'; end if;
  -- Past its date but not swept yet: treat it as gone already.
  if b.closed_at is null and b.expires_at < now() then
    return jsonb_build_object('version', b.version + 1, 'now', now(), 'code', b.code, 'name', b.name, 'floors', b.floors, 'demo', b.demo,
      'patience', b.patience_s, 'closed', true, 'opener', false, 'house', null, 'me', null, 'mine', '[]'::jsonb, 'neighbours', '[]'::jsonb, 'bags', '[]'::jsonb, 'legs', '[]'::jsonb);
  end if;
  v_owed := case when private.owed(b) then '{"owed": true}'::jsonb else '{}'::jsonb end;
  if b.version = p_since then return jsonb_build_object('version', b.version, 'now', now()) || v_owed; end if;
  select array_agg((select id from public.neighbours where building_id = b.id and key_hash = private.hash(o.k)) order by o.n) into v_mine
    from unnest(array_prepend(p_key, p_others[1:8])) with ordinality o (k, n);
  return private.board_json(b, h, v_mine) || v_owed;
end $$;

-- ---------------------------------------------------------------------------
-- The worker's door. Only a request signed with AWS credentials gets here.
-- ---------------------------------------------------------------------------

-- One look at one building: pass on turns nobody answered, hand over what has to be said (each notice
-- goes to exactly one caller), and say when to look again. The plan itself is still up to propose_plan.
create function public.relay_tick(p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare b public.buildings; r record; v_passed int := 0; v_notices jsonb; v_next timestamptz;
begin
  select * into b from public.buildings where code = upper(p_code) for update;
  if b.id is null or b.closed_at is not null or b.expires_at < now() then return jsonb_build_object('over', true); end if;
  if not b.demo then
    for r in select id from public.legs where building_id = b.id and status = 'planned' and ready_at < now() - private.patience(b) loop
      if private.pass(b, r.id) then v_passed := v_passed + 1; end if;
    end loop;
    if v_passed > 0 then perform private.touch(b.id); select * into b from public.buildings where id = b.id; end if;
  end if;

  with due as (
    select n.id from public.notices n where n.building_id = b.id and n.sent_at is null and n.tries < 4 and n.due_at <= now()
     order by n.id limit 60 for update
  ), took as (
    update public.notices n set sent_at = now(), tries = n.tries + 1 from due where n.id = due.id returning n.*
  )
  select jsonb_agg(jsonb_build_object('id', t.id, 'kind', t.kind, 'leg', t.leg_id, 'lang', p.lang,
           'to', jsonb_build_object('endpoint', p.endpoint, 'keys', jsonb_build_object('p256dh', p.p256dh, 'auth', p.auth)),
           'home', w.floor, 'for', case when w.no_phone then w.name end, 'from', l.from_floor, 'up', l.to_floor, 'flights', l.flights,
           'bags', (select jsonb_agg(g.label order by g.label) from public.leg_items i join public.bags g on g.id = i.bag_id where i.leg_id = l.id)) order by t.id)
    into v_notices
    from took t join public.phones p on p.building_id = b.id and p.key_hash = t.key_hash
    left join public.legs l on l.id = t.leg_id left join public.neighbours w on w.id = l.neighbour_id
   where t.kind in ('home', 'test', 'passed') or l.status = 'planned';          -- they may have come down by themselves

  select least(
    (select min(due_at) from public.notices where building_id = b.id and sent_at is null and tries < 4),
    (select min(ready_at) + private.patience(b) from public.legs where building_id = b.id and status = 'planned' and ready_at is not null and not b.demo)) into v_next;
  return jsonb_build_object('passed', v_passed, 'notices', coalesce(v_notices, '[]'), 'board', private.board_json(b, null, '{}'),
    -- Null when an alarm that is early enough is already in the queue, so repeated taps do not breed repeated alarms.
    'arm', case when v_next is not null and (b.alarm_at is null or b.alarm_at <= now() or b.alarm_at > v_next + interval '2 seconds')
                then greatest(1, ceil(extract(epoch from v_next - now())) + 1)::int end);
end $$;

create function public.relay_armed(p_code text, p_in_s int) returns void
language sql security definer set search_path = '' as $$
  update public.buildings set alarm_at = now() + make_interval(secs => p_in_s) where code = upper(p_code);
$$;

-- The push service was down: these go out with the next look.
create function public.relay_unsent(p_ids bigint[]) returns void
language sql security definer set search_path = '' as $$
  update public.notices set sent_at = null, due_at = now() + interval '5 seconds' where id = any (p_ids);
$$;

-- The push service says this phone is gone.
create function public.relay_forget(p_endpoint text) returns void
language sql security definer set search_path = '' as $$
  with gone as (delete from public.phones where endpoint = p_endpoint returning building_id)
  update public.buildings set version = version + 1 where id in (select building_id from gone);
$$;

revoke execute on all functions in schema public from public, anon, authenticated;
revoke all on schema private from public;
grant execute on function
  public.open_board(text, text, int, uuid), public.open_demo(text), public.get_board(text, text, int, text[]),
  public.join_board(text, text, text, int, int, int, boolean), public.ask_for_help(text, text, text, int, text, int, text, uuid),
  public.propose_plan(text, int, jsonb), public.pick_up(text, text, uuid), public.drop_off(text, text, uuid),
  public.pass_turn(text, uuid), public.set_resting(text, text, boolean), public.got_it(text, text, uuid),
  public.cancel_ask(text, text, uuid), public.close_board(text, text), public.sweep(),
  public.add_house(text, int, uuid), public.get_house(text), public.open_house_board(text, text),
  public.save_phone(text, text, text, text, text, text), public.drop_phone(text, text), public.try_buzz(text, text, int)
to anon;
grant execute on function
  public.relay_tick(text), public.relay_armed(text, int), public.relay_unsent(bigint[]), public.relay_forget(text),
  public.propose_plan(text, int, jsonb), public.sweep()
to service_role;
