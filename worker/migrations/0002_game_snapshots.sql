-- Full game state snapshots for exact resume after a disconnect (task 11)

CREATE TABLE IF NOT EXISTS game_snapshots (
  game_id TEXT PRIMARY KEY,
  player_id TEXT,
  saved_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  save_json TEXT NOT NULL,
  client_version TEXT
);

CREATE INDEX IF NOT EXISTS idx_game_snapshots_player_updated
  ON game_snapshots (player_id, updated_at DESC);
