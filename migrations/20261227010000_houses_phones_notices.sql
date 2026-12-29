-- Version 2. A sticker that works on the day, phones that can be woken, and a relay that keeps
-- moving when every screen in the building is dark.

-- A building's permanent code. It holds a name and a number of floors, nothing about anyone who lives there.
create table public.houses (
  id         uuid primary key default gen_random_uuid(),
  code       text not null unique,
  name       text not null check (char_length(name) between 1 and 60),
  floors     int  not null check (floors between 3 and 60),
  once       uuid unique,
  created_at timestamptz not null default now()
);

alter table public.buildings
  add column house_id uuid references public.houses on delete set null,
  add column once     uuid unique,               -- the same tap sent twice opens one board
  add column alarm_at timestamptz;               -- when the queue will next look at this board
-- Two people scan the sticker in the same second: one board.
create unique index buildings_one_open_board on public.buildings (house_id) where closed_at is null;

-- Someone without a phone, put on the list by a neighbour who taps for them.
alter table public.neighbours add column no_phone boolean not null default false;

-- Where a phone can be reached while its screen is off. Written only when its owner allows it.
create table public.phones (
  building_id uuid not null references public.buildings on delete cascade,
  key_hash    bytea not null,
  endpoint    text not null check (char_length(endpoint) <= 1000),
  p256dh      text not null check (char_length(p256dh) between 80 and 100),
  auth        text not null check (char_length(auth) between 16 and 40),
  lang        text not null default 'en' check (lang in ('en', 'es', 'ko')),
  primary key (building_id, key_hash)
);
create index phones_endpoint_idx on public.phones (endpoint);

-- What has to be said, written in the same transaction as the thing that made it true.
-- A notice that was never sent is still here, so a lost ping loses nothing.
create table public.notices (
  id          bigint generated always as identity primary key,
  building_id uuid not null references public.buildings on delete cascade,
  key_hash    bytea not null,
  kind        text not null check (kind in ('turn', 'again', 'passed', 'home', 'test')),
  leg_id      uuid references public.legs on delete cascade,
  due_at      timestamptz not null default now(),
  sent_at     timestamptz,
  tries       int not null default 0
);
create index notices_waiting_idx on public.notices (building_id, due_at) where sent_at is null;
create index notices_leg_idx on public.notices (leg_id);

alter table public.houses  enable row level security;
alter table public.phones  enable row level security;
alter table public.notices enable row level security;
