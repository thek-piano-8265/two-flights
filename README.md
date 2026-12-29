# Two Flights

**When the elevator is out, a building passes groceries up the stairs, a couple of flights each. Your phone wakes when it's your turn.**

[Live app](https://two-flights.amplify.app) · [Demo video](https://youtu.be/MAmGskmEwqE)

A neighbour who can't do the stairs asks for their bags. Everyone else says which floor they live on and what they can manage. Two Flights finds the relay that asks least of the busiest person, buzzes each phone in turn, and works it out again when somebody doesn't come.

**To see it alone, in under a minute:** press **Run a live relay** on the front page. That opens a real board with nine pretend neighbours, and your browser taps for them. Make one of them miss a turn. Send in an unfair plan and read why the database refused it. In that demo building one person alone would climb 13 flights, and nobody in the relay climbs more than 2.

The neighbours in the demo, the screenshots and the video are made up. No building has used this yet.

## From the lobby to the list

The building keeps one sticker by the elevator. It works for every outage.

| What a neighbour does | Taps |
|---|---:|
| Scan the sticker, tap your floor, tap "I can carry, up to 2 flights" | 2 |
| Let the phone buzz: "Buzz me when it's my turn", then the browser's "Allow" | 2 more |
| Next outage, same phone | your floor is remembered, so one fewer |

Nothing to install, no account, no typing. If nobody has opened a board yet, the first person has one more tap: "It's out. Open the board".

| If somebody | then |
|---|---|
| says no to alerts, or can't get them | the page can keep the screen on and chime instead; if they don't, whoever puts the bags down is told to knock on that door |
| has no phone | a neighbour signs them up on theirs, to carry or to ask, and that phone says when to knock |
| loses signal in the stairwell | the tap is kept on the phone and sent when there is signal; the last board stays readable |
| doesn't come | after three minutes the turn is passed on and the rest is worked out again from the landing where the bags are standing |
| was already carrying when the turn was passed on | the turn comes back to them |
| reads large print, uses a screen reader, or reads Spanish or Korean | there is a larger-text button, the turn is announced, and the residents' screens, sticker and alerts are in English, Spanish and Korean. The front page and the demo's controls are English only |
| has an iPhone | alerts need the page on the Home Screen, so it says so and shows the other two ways |

## Phones solve, Postgres checks, and a function wakes who's next

```mermaid
flowchart LR
  subgraph phones [Phones on the board]
    S[solver.ts<br/>works out the relay]
    N[Service worker<br/>buzzes a locked phone]
  end
  subgraph amplify [AWS Amplify Gen 3, free Basic plan]
    H[Static hosting]
    F[propose_plan<br/>checks every rule]
    T[(Nine private tables<br/>and the outbox)]
  end
  subgraph aws [Always-free AWS services]
    B[Lambda: bell<br/>may only queue a code]
    Q[SQS<br/>now, or in n seconds]
    W[Lambda: wake<br/>same solver.ts]
    E[EventBridge Scheduler<br/>once a day]
  end
  H --> S
  S -- "a plan" --> F
  F -- "ok, or the rule it broke" --> S
  F --> T
  S -- "look at ABC234" --> B --> Q --> W
  W -- "a plan, checked the same way" --> F
  W -- "look again in 180 s" --> Q
  E --> W
  W -- "web push" --> N
```

**A lit phone needs no server.** Each browser solves the relay and sends the answer to one Postgres function. Checking a relay is much easier than finding one, so the function can afford to trust nobody. Under a lock on the building it refuses a plan if:

1. it was worked out from an older version of the board;
2. a carrier doesn't live there, is resting, has already been called, appears twice, or would climb more than they said;
3. a bag is put down anywhere except the end of a leg or its own door;
4. somebody has more bags than hands on any flight;
5. a bag misses a flight, or crosses one twice;
6. it is no better than the plan already up. Better means nobody is asked twice, then an easier climb for the busiest person, then fewer flights in all.

A turn that has been called is a promise. A better plan can change what comes after it, but can't take it back.

What a trip costs is the span of stairs a person touches: `max(home, to) - min(home, from)`. Walking down is not counted.

**A dark phone can't compute, so something has to do it for them.** After a tap, the phone rings the bell with the board's six letters. The bell can put them in a queue and nothing else. The worker reads the queue, passes on a turn nobody answered, runs the same `solver.ts`, sends its plan through the same `propose_plan`, and pushes to whoever is next. Then it queues a message for the moment the next thing is due.

Why these three services and not a timer:

- **A schedule that looks every minute would keep the database awake** about 720 hours a month. The free plan has 100. With a delayed SQS message nothing runs until something is due.
- **SQS delays to the second.** EventBridge Scheduler promises the minute, which is a long time to stand on a landing. It gets the one job that suits it, the daily clean-up. That also keeps the free backend from being paused after seven unused days.
- **A lost ring loses nothing.** The function that changes a turn writes the alert in the same transaction. If a ring or a push fails, the alert is still in the table, and the worker's next look or any open page sends for it.

## Who can see what

The nine tables have row level security, no policies and no grants, so the Data API can't read or write them. Twenty functions are the only way in, and four more are for the worker alone. Your door, name and note go to you and to the neighbour whose leg ends at your door. Alerts say where the bags are and never whose, because anyone can read a lock screen. There are no accounts: a phone is a random key, and the database keeps only its SHA-256 hash. Names, doors, notes and push addresses are wiped when the board closes, or by the daily clean-up if nobody closes it.

## Why not just ask in the group chat?

Often you should. This is a virtual-building test: `npm run bench` makes 3,000 random buildings for each setting and gets the same bags upstairs four ways, with the same people answering in the same order. **Nobody was measured. The people and how often they answer are made up**, and the numbers are only as good as the assumptions under the table.

| 3,000 virtual buildings, 6 to 20 floors, 40% answer | Busiest person climbs | Bags never get up |
|---|---:|---:|
| Carry it all yourself | 9.5 flights | 0% |
| Group chat, first to answer takes it all | 11.6 | 0.1% |
| Group chat, passed on in the order people answer | 3.8 | 53.1% |
| **Two Flights** | **2.4** | **42.8%** |

Climbs are averaged over the 1,407 buildings where all four got the bags up. Next to passing by hand, the app was lighter on the busiest person in 86% of those and never heavier. If people also knock on doors when they're stuck, the last two rows fail 19.4% and 16.8% of the time.

**Where it loses**

- If somebody will carry everything to the top, that beats this. It gets the bags up almost every time. It also puts that person past the limit they'd have given in 99% of these buildings.
- If half of the people who would answer a chat won't scan a sticker, bags are stranded in 83% of buildings, against 55% by hand.
- With knocking, it strands slightly more in low buildings (11.7% against 10.2%), and about the same when the first person called never comes (33.3% against 33.1%).
- It takes more people: 5.2 on average, against 4.6 by hand.

All six settings are in [bench/RESULTS.md](bench/RESULTS.md).

**Assumptions.** The door is in the upper half of the building and there are one to three bags. Two neighbours on each floor see the message. Their limits are one to four flights and one or two hands, drawn evenly. By hand, each person in turn takes what they can hold as far as they can. A knock reaches two doors a floor, they say yes as often as people answer the chat, whoever opens does two flights with two bags, and nobody knocks more than 12 times. Time isn't modelled.

## What the tests cover

| | |
|---|---|
| `npm test` | 12 tests. The solver against brute force on 1,500 small random buildings; a sleeping database that answers `503` for a while; signal lost and found |
| `npm run test:db` | 24 tests against a real local Postgres. Fifty phones sending plans at once; the same tap sent again and again; twenty people scanning one sticker; every table refused to a direct read or write; and the worker, from a missed turn to the next phone's alert |
| `npm run bench` | The table above. Same seed, same numbers. `npm run bench -- 99` for another seed |

Also run by hand on a local stack: a real push through Google's push service to a locked, sleeping Android phone (an emulator) arrived 3 to 9 seconds after the turn changed, in seven tries on a busy PC, and axe-core found no violations on 37 screens in three languages. Alerts have not been tried on an iPhone.

## Run it

You need Node 22, Docker and the AWS CLI with the `amplifygen3` command. You don't need an AWS account.

```sh
npm ci
aws amplifygen3 local run     # Postgres, Data API and the dev server
npm test && npm run test:db
```

To have alerts as well, run a stand-in for SQS and the two functions. This writes a pair of push keys to `.env.local`, which git ignores.

```sh
docker run -d --rm --name tf-queue -p 127.0.0.1:18124:9324 softwaremill/elasticmq-native
npm run local:wake
```

## Put it online

The app comes first and works without the rest. Everything below fits the free plans: Amplify Basic, and Lambda, SQS and EventBridge Scheduler inside their always-free monthly amounts. `sam deploy` also keeps a small zip of the functions in S3.

```sh
aws amplifygen3 create && aws amplifygen3 deploy --env production
```

Then the alerts, with the [SAM CLI](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/install-sam-cli.html):

```sh
aws amplifygen3 backend info --env production --output json   # BackendUrl and BranchArn
npx web-push generate-vapid-keys                              # keep the private one private
npm run build:functions
sam deploy --guided --template-file functions/template.yaml   # asks for those four and the app's address
aws amplifygen3 var set VITE_BELL_URL <BellUrl from sam> --env production
aws amplifygen3 var set VITE_VAPID_PUBLIC <the public key> --env production
aws amplifygen3 deploy --env production
```

Do this for one environment only. An idle SQS trigger polls all month, which I put at roughly 650,000 of the million free requests, so a second copy would go over. If you leave the functions out, set the repository variables `AMPLIFY_BACKEND_URL` and `AMPLIFY_BACKEND_PUBLISHABLE_KEY` instead, copy `ci/daily-sweep.yml` into `.github/workflows/`, and it does the daily clean-up. Both are public values.

## Where things are

| | |
|---|---|
| `src/lib/solver.ts` | The relay solver, with no dependencies. Phones, worker and benchmark all use this file |
| `migrations/` | Tables and functions. `propose_plan` and `relay_tick` are the two to read |
| `functions/` | The bell, the worker and their SAM template |
| `public/sw.js` | Alerts on a locked phone, and taps made without signal |
| `src/lib/words.ts` | Every sentence a resident meets, in three languages. A missing one is a build error |
| `bench/` | The virtual buildings |
| `docs/agent-toolkit.md` | How the AWS Agent Toolkit's Amplify skill was used |

## Limits

- It has only been tested, never used in a real outage.
- Anyone with the six-letter code can join the board. It suits a building where people more or less know each other.
- Groceries, parcels and pharmacy bags only. Never use it to carry a person, and call emergency services if someone is in danger.
- An alert can be late or dropped by the phone's own battery saver. Knocking is still the fallback.
- The solver stops searching after a fixed number of steps. In very busy buildings it can return a good relay that it hasn't proved is the best.

MIT licence.
