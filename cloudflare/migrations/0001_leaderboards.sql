-- Starcrest v20.2: Persistent Global Leaderboards & Career Stats (STARCREST-168)

CREATE TABLE IF NOT EXISTS player_profiles (
  player_id TEXT PRIMARY KEY,
  secret_hash TEXT NOT NULL,
  callsign TEXT NOT NULL,
  matches_played INTEGER NOT NULL DEFAULT 0,
  wins INTEGER NOT NULL DEFAULT 0,
  kills INTEGER NOT NULL DEFAULT 0,
  deaths INTEGER NOT NULL DEFAULT 0,
  caps INTEGER NOT NULL DEFAULT 0,
  flag_returns INTEGER NOT NULL DEFAULT 0,
  blue_plates INTEGER NOT NULL DEFAULT 0,
  midair_hits INTEGER NOT NULL DEFAULT 0,
  gen_kills INTEGER NOT NULL DEFAULT 0,
  top_speed_ms REAL NOT NULL DEFAULT 0,
  total_score INTEGER NOT NULL DEFAULT 0,
  last_stats_at INTEGER NOT NULL DEFAULT 0,
  last_tt_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_profiles_blue_plates ON player_profiles (blue_plates DESC, kills DESC, updated_at ASC);
CREATE INDEX IF NOT EXISTS idx_profiles_caps ON player_profiles (caps DESC, wins DESC, updated_at ASC);
CREATE INDEX IF NOT EXISTS idx_profiles_kills ON player_profiles (kills DESC, wins DESC, updated_at ASC);
CREATE INDEX IF NOT EXISTS idx_profiles_wins ON player_profiles (wins DESC, kills DESC, updated_at ASC);
CREATE INDEX IF NOT EXISTS idx_profiles_top_speed ON player_profiles (top_speed_ms DESC, blue_plates DESC, updated_at ASC);

CREATE TABLE IF NOT EXISTS time_trial_runs (
  map_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  callsign TEXT NOT NULL,
  elapsed_sec REAL NOT NULL,
  medal TEXT NOT NULL,
  peak_speed_ms REAL NOT NULL,
  avg_speed_ms REAL NOT NULL,
  split_times_json TEXT NOT NULL,
  ghost_json TEXT NOT NULL,
  achieved_at INTEGER NOT NULL,
  PRIMARY KEY (map_id, player_id)
);

CREATE INDEX IF NOT EXISTS idx_tt_map_rank ON time_trial_runs (map_id, elapsed_sec ASC, achieved_at ASC);

CREATE TABLE IF NOT EXISTS submitted_matches (
  match_id TEXT PRIMARY KEY,
  player_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_submitted_matches_created ON submitted_matches (created_at ASC);
