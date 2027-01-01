-- The ranked ladder: who plays, the bots they play, and the games between them.
--
-- A player is the sha256 of a random key their browser made and keeps; the key
-- itself never reaches this database. Nothing else about a person is stored: no
-- email, no IP, no account.

CREATE TABLE players (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  tag INTEGER NOT NULL,
  rating REAL NOT NULL,
  games INTEGER NOT NULL DEFAULT 0,
  wins INTEGER NOT NULL DEFAULT 0,
  created_day TEXT NOT NULL,
  UNIQUE (name, tag)
);

-- One row per (model version, deck) the ladder has dealt. A new model release
-- is a new bot, so its rating starts fresh rather than inheriting a number
-- earned by different weights.
CREATE TABLE bots (
  id TEXT PRIMARY KEY,
  model TEXT NOT NULL,
  deck TEXT NOT NULL,
  rating REAL NOT NULL,
  games INTEGER NOT NULL DEFAULT 0,
  wins INTEGER NOT NULL DEFAULT 0
);

-- `seq` orders the rating updates, so the nightly job can replay them without
-- the games it rejected. `seed`, `actions` and the decks are nulled once the
-- game is published: the public dataset is then the only copy of the trace.
CREATE TABLE matches (
  id TEXT PRIMARY KEY,
  seq INTEGER NOT NULL UNIQUE,
  player_id TEXT REFERENCES players (id) ON DELETE SET NULL,
  bot_id TEXT NOT NULL REFERENCES bots (id),
  build TEXT NOT NULL,
  seed TEXT,
  human_deck TEXT,
  bot_deck TEXT,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  status TEXT NOT NULL,
  ending TEXT,
  winner TEXT,
  starting_player TEXT,
  actions TEXT,
  rules TEXT,
  verdict TEXT,
  published INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX matches_player_status ON matches (player_id, status);
CREATE INDEX matches_status ON matches (status, published);
