-- LIMITLESS persistent accounts and rankings.
-- The server runs this schema automatically at startup when DATABASE_URL is configured.
CREATE TABLE IF NOT EXISTS limitless_accounts (
  id VARCHAR(36) PRIMARY KEY,
  username VARCHAR(20) NOT NULL UNIQUE,
  display_name VARCHAR(24) NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS limitless_sessions (
  token_hash CHAR(64) PRIMARY KEY,
  account_id VARCHAR(36) NOT NULL,
  expires_at TIMESTAMP NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX sessions_expiry_idx (expires_at),
  CONSTRAINT sessions_account_fk FOREIGN KEY (account_id) REFERENCES limitless_accounts(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS limitless_rounds (
  id VARCHAR(36) PRIMARY KEY,
  room_code VARCHAR(8) NOT NULL,
  started_at TIMESTAMP NOT NULL,
  ended_at TIMESTAMP NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS limitless_round_scores (
  round_id VARCHAR(36) NOT NULL,
  account_id VARCHAR(36) NOT NULL,
  score INT NOT NULL,
  placement INT NOT NULL,
  won BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (round_id, account_id),
  INDEX scores_score_idx (score),
  CONSTRAINT scores_round_fk FOREIGN KEY (round_id) REFERENCES limitless_rounds(id) ON DELETE CASCADE,
  CONSTRAINT scores_account_fk FOREIGN KEY (account_id) REFERENCES limitless_accounts(id) ON DELETE CASCADE
) ENGINE=InnoDB;
