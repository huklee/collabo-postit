# collabo-postit

A sticky-note board for a small group working at the same time. Create notes, type in them together,
change font size and colour, add bullets, vote, and undo your own actions. Korean (IME) input is handled.

No build step and no dependencies: a static page (`public/`), two serverless functions (`api/`) and Redis
over REST (Upstash). It runs on Vercel as-is, and locally with plain Node.

## Run locally

    echo 'BOARD_KEY=choose-a-key' > .env.local
    node server.js            # http://127.0.0.1:3000  (PORT and HOST can be set in .env.local)

`server.js` serves `public/` and runs the same `api/*.js` handlers Vercel does. Without Redis settings it
starts a small in-process Redis stand-in that saves to `data/redis.json`, so nothing else is needed.

## Deploy to Vercel

1. Create a Vercel project from this folder and connect an Upstash Redis database to it (Storage →
   Upstash for Redis). That sets `KV_REST_API_URL` and `KV_REST_API_TOKEN`; `UPSTASH_REDIS_REST_URL` /
   `UPSTASH_REDIS_REST_TOKEN` work too.
2. Add `BOARD_KEY`, the access key people type on the first screen. Without it every API call is refused.
3. Deploy: `vercel deploy --prod`. `vercel.json` sets no framework (static files plus `api/` functions).

All keys use the `cp:` prefix, so the board can share a database with other apps.

## How it works

- **Access key.** The first screen asks for the key and keeps it in the browser. Every API call carries it
  (`x-board-key`); the server compares hashes in constant time and waits 400 ms before answering a wrong key.
- **Sync by polling.** Browsers call `GET /api/state` every 0.5 s while the board is busy, every 2 s after
  20 s with no activity, and every 10 s in a background tab. Any change seen, or any click or key press,
  makes it busy again. Every change goes to `POST /api/op`.
- **Few Redis reads.** A poll first reads two version counters (`MGET`). The note list is read only when
  the board version changed, and the people list only when it changed or every 10 s. A warm function
  instance shares these reads among all browsers it serves for up to 0.4 s, so the number of Redis
  commands grows with the number of instances, not with the number of open tabs.
- **No lost writes.** Each note has a version. A Lua script writes a note only if its version is unchanged
  since it was read; otherwise the server re-reads, merges and retries.
- **Typing together.** Each edit is sent as one splice against the text it was based on (`public/merge.js`,
  shared by browser and server). The server shifts it past edits others made meanwhile, so edits in
  different places all survive and overlapping ones keep both.
- **Korean input.** The text box is never rewritten while the IME is composing a syllable; changes that
  arrive meanwhile are merged once it is committed.
- **Layout.** Position, size, colour and font size are last-write-wins; your own recent change wins over
  a poll for 2.5 s so notes don't jump back while you drag.

## Features

- New note: the "+ 새 포스트잇" button or double-click an empty spot. Drag the top bar to move.
- Size: a note grows and shrinks with its text until you resize it by hand (bottom-right corner). A
  hand-sized note keeps its size and scrolls right and down; double-click the corner to fit the text again.
- Per note: 10 colours, font size A−/A+ (10–64), delete (press twice when the note has text).
- Formatting (a small bar above the note while you type): bullets (or `- ` at the start of a line; Enter
  continues the list, Tab/Shift+Tab indents), **bold** (⌘B) and underline (⌘U). Bold and underline are
  stored as `**…**` / `__…__` in the text and shown formatted when the note is not being edited.
- Export: the top-bar button downloads the whole board as Markdown, in reading order, with each note's
  vote count and a ranking of voted notes. Underline is written as `<u>…</u>`.
- Voting: `+N` on each note, one vote per browser per note; press again to take it back.
- Phones: the top bar shrinks to one row of icon buttons and people become initials; a minimap at the
  bottom right shows the whole board and where you are; tap or drag it to move.
- People: your name and colour at the top right; notes others are editing get an outline with their name.
- Undo/redo (buttons, ⌘Z / ⇧⌘Z, Ctrl+Y): your own actions in this tab — create, delete, move, resize,
  colour, font size, text, bullets, votes. Text undo reverses only your edit and keeps what others typed.
  A deleted note comes back with its old id but without its votes.

## Redis keys

| Key | Type | Content |
|---|---|---|
| `cp:notes` | hash | id → note JSON (`x y w h z fontSize color manual text votes v`) |
| `cp:ver` | hash | id → `v`, checked by the compare-and-set script |
| `cp:rev` | int | board version; polls fetch notes only when it changed |
| `cp:users` | hash | browser id → `{ name, color, focus, ts }`; entries older than 30 s are dropped |
| `cp:prev` | int | people-list version |

Limits: 300 notes, 5,000 characters per note, a 4000×3000 board.
