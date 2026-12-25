'use strict';
const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'ponto.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS employees (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  role_title TEXT DEFAULT '',
  schedule TEXT NOT NULL DEFAULT '[0,480,480,480,480,480,0]', -- minutos previstos, índice 0 = domingo
  dsr_weekday INTEGER NOT NULL DEFAULT 0,
  min_interval INTEGER NOT NULL DEFAULT 60,
  max_interval INTEGER NOT NULL DEFAULT 120,
  night_reduction INTEGER NOT NULL DEFAULT 1,
  live_in INTEGER NOT NULL DEFAULT 0,
  admission TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  pass_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('employer','employee')),
  employee_id INTEGER REFERENCES employees(id),
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  user_agent TEXT
);
-- Marcações nunca são apagadas: correções anulam (voided_*) e criam outra marcação.
CREATE TABLE IF NOT EXISTS punches (
  id INTEGER PRIMARY KEY,
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  work_date TEXT NOT NULL,
  ts INTEGER NOT NULL,
  kind TEXT NOT NULL,
  source TEXT NOT NULL,             -- app | offline | ajuste
  client_id TEXT UNIQUE,
  received_at INTEGER NOT NULL,
  created_by INTEGER NOT NULL REFERENCES users(id),
  reason TEXT,
  request_id INTEGER,
  replaces_id INTEGER,
  ip TEXT, user_agent TEXT,
  voided_at INTEGER, voided_by INTEGER, void_reason TEXT
);
CREATE INDEX IF NOT EXISTS punches_emp_date ON punches(employee_id, work_date);
CREATE TABLE IF NOT EXISTS requests (
  id INTEGER PRIMARY KEY,
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  work_date TEXT NOT NULL,
  hm TEXT,
  kind TEXT,
  next_day INTEGER NOT NULL DEFAULT 0,
  punch_id INTEGER,                -- quando pede para anular/corrigir uma batida
  action TEXT NOT NULL DEFAULT 'add', -- add | void
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_by INTEGER NOT NULL, created_at INTEGER NOT NULL,
  decided_by INTEGER, decided_at INTEGER, decision_note TEXT
);
CREATE TABLE IF NOT EXISTS holidays (
  id INTEGER PRIMARY KEY,
  date TEXT,                        -- YYYY-MM-DD (único) ou NULL quando recorrente
  md TEXT,                          -- MM-DD quando recorrente
  name TEXT NOT NULL,
  treatment TEXT NOT NULL DEFAULT 'dobro', -- dobro | banco | ignorar
  created_by INTEGER, created_at INTEGER NOT NULL,
  removed_at INTEGER
);
CREATE TABLE IF NOT EXISTS marks (
  id INTEGER PRIMARY KEY,
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  date TEXT NOT NULL,
  type TEXT NOT NULL,               -- folga | falta | atestado | ferias | abono | licenca
  note TEXT,
  created_by INTEGER, created_at INTEGER NOT NULL,
  removed_at INTEGER, removed_by INTEGER
);
CREATE TABLE IF NOT EXISTS closures (
  id INTEGER PRIMARY KEY,
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  month TEXT NOT NULL,
  version INTEGER NOT NULL,
  snapshot TEXT NOT NULL,
  hash TEXT NOT NULL,
  closed_by INTEGER, closed_at INTEGER NOT NULL,
  reopened_at INTEGER, reopened_by INTEGER, reopen_reason TEXT,
  ack_status TEXT,                  -- aceito | contestado
  ack_at INTEGER, ack_comment TEXT, ack_ip TEXT, ack_user_agent TEXT
);
-- Celular pareado: a chave fica só no aparelho (aqui só o hash). PIN escolhido pela empregada.
CREATE TABLE IF NOT EXISTS devices (
  id INTEGER PRIMARY KEY,
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  token_hash TEXT NOT NULL UNIQUE,
  pin_hash TEXT NOT NULL,
  user_agent TEXT, ip TEXT,
  created_at INTEGER NOT NULL, created_by_code INTEGER,
  last_used_at INTEGER,
  revoked_at INTEGER, revoked_reason TEXT
);
CREATE TABLE IF NOT EXISTS pair_codes (
  id INTEGER PRIMARY KEY,
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  code_hash TEXT NOT NULL,
  created_by INTEGER, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
  used_at INTEGER, cancelled_at INTEGER
);
CREATE TABLE IF NOT EXISTS lockouts (
  key TEXT PRIMARY KEY,
  fails INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  user_id INTEGER,
  employee_id INTEGER,
  action TEXT NOT NULL,
  detail TEXT,
  ip TEXT
);
`);

// migrações simples
const empCols = db.prepare('PRAGMA table_info(employees)').all().map((c) => c.name);
const devCols = db.prepare('PRAGMA table_info(devices)').all().map((c) => c.name);
for (const [c, t] of [['cred_id', 'TEXT'], ['cred_pubkey', 'TEXT'], ['cred_alg', 'INTEGER'], ['sign_count', 'INTEGER'], ['bio_at', 'INTEGER']]) if (!devCols.includes(c)) db.exec(`ALTER TABLE devices ADD COLUMN ${c} ${t}`);
db.exec('CREATE TABLE IF NOT EXISTS webauthn_nonces (nonce TEXT PRIMARY KEY, used_at INTEGER NOT NULL)');
for (const [c, t] of [['salary_cents', 'INTEGER'], ['divisor', 'INTEGER NOT NULL DEFAULT 210'], ['he_pct', 'INTEGER NOT NULL DEFAULT 50'], ['full_name', 'TEXT']]) if (!empCols.includes(c)) db.exec(`ALTER TABLE employees ADD COLUMN ${c} ${t}`);
db.exec(`CREATE TABLE IF NOT EXISTS holiday_decisions (
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  date TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('dobro','compensado')),
  decided_by INTEGER, decided_at INTEGER NOT NULL,
  PRIMARY KEY (employee_id, date)
)`);
const cloCols = db.prepare('PRAGMA table_info(closures)').all().map((c) => c.name);
const markCols = db.prepare('PRAGMA table_info(marks)').all().map((c) => c.name);
if (!markCols.includes('minutes')) db.exec('ALTER TABLE marks ADD COLUMN minutes INTEGER');
if (!cloCols.includes('pdf_path')) db.exec('ALTER TABLE closures ADD COLUMN pdf_path TEXT');
if (!empCols.includes('require_pin')) db.exec('ALTER TABLE employees ADD COLUMN require_pin INTEGER NOT NULL DEFAULT 1');

function get(sql, ...p) { return db.prepare(sql).get(...p); }
function all(sql, ...p) { return db.prepare(sql).all(...p); }
function run(sql, ...p) { return db.prepare(sql).run(...p); }
function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}
function setting(key, def) { const r = get('SELECT value FROM settings WHERE key = ?', key); return r ? r.value : def; }
function setSetting(key, value) { run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, String(value)); }

module.exports = { db, get, all, run, tx, setting, setSetting, DATA_DIR };
