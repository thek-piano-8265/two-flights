-- Tables for one elevator outage. Nothing here is reachable through the Data API:
-- row level security is on, there are no policies and no grants. The functions in
-- the next migration are the only door, and they decide who sees what.

create table public.buildings (
  id          uuid primary key default gen_random_uuid(),
  code        text not null unique,
  name        text not null check (char_length(name) between 1 and 60),
  floors      int  not null check (floors between 3 and 60),
  demo        boolean not null default false,
  opener_hash bytea not null,
  patience_s  int  not null default 180,      -- how long a turn waits before it can be passed on
  version     int  not null default 1,        -- goes up on every change; phones poll it
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null default now() + interval '3 days',
  closed_at   timestamptz
);

create table public.neighbours (
  id          uuid primary key default gen_random_uuid(),
  building_id uuid not null references public.buildings on delete cascade,
  key_hash    bytea not null,
  name        text not null check (char_length(name) between 1 and 24),
  floor       int  not null check (floor >= 1),
  max_flights int  not null check (max_flights between 1 and 10),
  hands       int  not null check (hands between 1 and 2),
  resting     boolean not null default false,
  trips       int  not null default 0,
  flights     int  not null default 0,
  unique (building_id, key_hash)
);

create table public.asks (
  id          uuid primary key default gen_random_uuid(),
  building_id uuid not null references public.buildings on delete cascade,
  key_hash    bytea not null,
  name        text not null check (char_length(name) between 1 and 24),
  floor       int  not null check (floor >= 2),
  door        text not null check (char_length(door) between 1 and 12),
  note        text not null default '' check (char_length(note) <= 80),
  cancelled   boolean not null default false,
  created_at  timestamptz not null default now()
);
create index asks_building_idx on public.asks (building_id);

create table public.legs (
  id           uuid primary key default gen_random_uuid(),
  building_id  uuid not null references public.buildings on delete cascade,
  neighbour_id uuid not null references public.neighbours on delete cascade,
  from_floor   int  not null,
  to_floor     int  not null check (to_floor > from_floor),
  flights      int  not null,
  status       text not null default 'planned'
               check (status in ('planned', 'climbing', 'done', 'passed', 'replaced')),
  ready_at     timestamptz,
  started_at   timestamptz,
  done_at      timestamptz
);
create index legs_building_idx on public.legs (building_id, status);
-- One live turn per person, enforced by the index and not by good intentions.
create unique index legs_one_live_turn on public.legs (neighbour_id) where status in ('planned', 'climbing');

create table public.bags (
  id           uuid primary key default gen_random_uuid(),
  building_id  uuid not null references public.buildings on delete cascade,
  ask_id       uuid not null references public.asks on delete cascade,
  label        text not null,
  at_floor     int  not null default 1,
  dest         int  not null,
  held_by      uuid references public.legs on delete set null,
  cancelled    boolean not null default false,
  delivered_at timestamptz,
  received_at  timestamptz,
  unique (building_id, label)
);
create index bags_ask_idx on public.bags (ask_id);
create index bags_held_idx on public.bags (held_by);

create table public.leg_items (
  leg_id     uuid not null references public.legs on delete cascade,
  bag_id     uuid not null references public.bags on delete cascade,
  from_floor int  not null,
  to_floor   int  not null check (to_floor > from_floor),
  primary key (leg_id, bag_id)
);
create index leg_items_bag_idx on public.leg_items (bag_id);

alter table public.buildings  enable row level security;
alter table public.neighbours enable row level security;
alter table public.asks       enable row level security;
alter table public.legs       enable row level security;
alter table public.bags       enable row level security;
alter table public.leg_items  enable row level security;
