-- card1000 history schema (task 10)

CREATE TABLE IF NOT EXISTS players (
  id TEXT PRIMARY KEY,
  nickname TEXT,
  created_at INTEGER,
  last_seen_at INTEGER
);

CREATE TABLE IF NOT EXISTS games (
  id TEXT PRIMARY KEY,
  player_id TEXT,
  nickname TEXT,
  rules_json TEXT,
  status TEXT,
  started_at INTEGER,
  finished_at INTEGER,
  updated_at INTEGER,
  round_count INTEGER,
  final_scores_json TEXT,
  winner_nickname TEXT,
  client_version TEXT
);

CREATE TABLE IF NOT EXISTS game_rounds (
  game_id TEXT,
  round_number INTEGER,
  scores_json TEXT,
  marks_json TEXT,
  write_off_limit INTEGER DEFAULT 0,
  recorded_at INTEGER,
  PRIMARY KEY (game_id, round_number)
);

CREATE TABLE IF NOT EXISTS game_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  game_id TEXT,
  log_key TEXT,
  ts INTEGER,
  player_id TEXT,
  action TEXT,
  description TEXT,
  data_json TEXT,
  created_at INTEGER,
  UNIQUE (game_id, log_key)
);

CREATE INDEX IF NOT EXISTS idx_games_player_updated
  ON games (player_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_game_logs_game_ts
  ON game_logs (game_id, ts);
