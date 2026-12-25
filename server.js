'use strict';
process.removeAllListeners('warning'); // silencia o aviso "SQLite is experimental"
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { get, all, run, tx, setting, setSetting } = require('./db');
const C = require('./calc');
const D = require('./docs');
const { renderEspelho } = require('./espelho-pdf');

const PORT = Number(process.env.PORT || 8080);
const SESSION_DAYS = Number(process.env.SESSION_DAYS || 120);
const COOKIE_SECURE = process.env.COOKIE_SECURE !== 'false';
const TRUST_PROXY = process.env.TRUST_PROXY !== 'false';
const PUBLIC = path.join(__dirname, 'public');
const DEVICE_DAYS = 400; // limite de validade de cookie nos navegadores
const CF_TEAM = (process.env.CF_ACCESS_TEAM_DOMAIN || '').replace(/^https?:\/\//, '').replace(/\/+$/, '');
const CF_AUD = (process.env.CF_ACCESS_AUD || '').trim();
const ADMIN_EMAILS = (process.env.ADMIN_EMAILS || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
const LOCAL_NETS = (process.env.ADMIN_LOCAL_NETS || '').split(',').map((x) => x.trim()).filter(Boolean);
const PAIR_MINUTES = 10;
const KINDS = { entrada: 'Entrada', intervalo_inicio: 'Início do intervalo', intervalo_fim: 'Fim do intervalo', saida: 'Saída' };
const MARK_TYPES = ['folga', 'falta', 'atestado', 'ferias', 'abono', 'licenca'];

// ---------- senha ----------
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('base64')}$${h.toString('base64')}`;
}
function checkPassword(pw, stored) {
  const [alg, s, h] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const calc = crypto.scryptSync(pw, Buffer.from(s, 'base64'), 64, { N: 16384, r: 8, p: 1 });
  const exp = Buffer.from(h, 'base64');
  return exp.length === calc.length && crypto.timingSafeEqual(exp, calc);
}
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

// ---------- manutenção pela linha de comando ----------
// docker exec ponto node server.js --desbloquear
// docker exec ponto node server.js --redefinir-senha USUARIO NOVASENHA
if (require.main === module && process.argv[2] === '--desbloquear') {
  run('DELETE FROM lockouts'); console.log('Todos os bloqueios foram removidos.'); process.exit(0);
}
if (require.main === module && process.argv[2] === '--redefinir-senha') {
  const [, , , user, pw] = process.argv;
  if (!user || !pw || pw.length < 10) { console.log('Uso: --redefinir-senha USUARIO SENHA (mínimo 10 caracteres)'); process.exit(1); }
  const r = run("UPDATE users SET pass_hash=? WHERE username=? AND role='employer'", hashPassword(pw), user);
  console.log(r.changes ? 'Senha redefinida.' : 'Usuário de empregador não encontrado.'); process.exit(r.changes ? 0 : 1);
}

// ---------- primeiro acesso ----------
if (!get("SELECT id FROM users WHERE role='employer'")) {
  const user = process.env.ADMIN_USER || 'patrao';
  let pw = process.env.ADMIN_PASSWORD;
  if (!pw) { pw = crypto.randomBytes(9).toString('base64url'); console.log(`\n*** Usuário do empregador criado: ${user}  senha: ${pw}  (troque depois do primeiro login) ***\n`); }
  run('INSERT INTO users(username,name,pass_hash,role,created_at) VALUES(?,?,?,?,?)', user, process.env.ADMIN_NAME || 'Empregador', hashPassword(pw), 'employer', Date.now());
}

// ---------- utilidades HTTP ----------
function send(res, status, body, headers = {}) {
  const isObj = typeof body === 'object' && !Buffer.isBuffer(body);
  res.writeHead(status, {
    'Content-Type': isObj ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(isObj ? JSON.stringify(body) : body);
}
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const bad = (msg) => { throw new HttpError(400, msg); };

async function readJson(req, limit = 256 * 1024) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > limit) throw new HttpError(413, 'Corpo grande demais'); chunks.push(c); }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { bad('JSON inválido'); }
}
function clientIp(req) {
  if (TRUST_PROXY) return String(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress;
  return req.socket.remoteAddress;
}
function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('='); if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function audit(user, employeeId, action, detail, ip) {
  run('INSERT INTO audit(at,user_id,employee_id,action,detail,ip) VALUES(?,?,?,?,?,?)', Date.now(), user ? user.id : null, employeeId ?? null, action, detail ? JSON.stringify(detail) : null, ip || null);
}

// ---------- sessão ----------
function currentUser(req) {
  const ck = parseCookies(req);
  if (ck.dev) { // celular pareado de empregada
    const d = get('SELECT * FROM devices WHERE token_hash = ? AND revoked_at IS NULL', sha256(ck.dev));
    if (d) {
      const u = get("SELECT u.id, u.username, u.name, u.role, u.employee_id, u.active FROM users u JOIN employees e ON e.id = u.employee_id WHERE u.employee_id = ? AND u.role = 'employee' AND e.active = 1", d.employee_id);
      if (u && u.active) {
        if (!d.last_used_at || Date.now() - d.last_used_at > 3600000) run('UPDATE devices SET last_used_at = ? WHERE id = ?', Date.now(), d.id);
        u.device_id = d.id; return u;
      }
    }
  }
  if (ck.sid) { // sessão do empregador
    const s = get('SELECT * FROM sessions WHERE token_hash = ?', sha256(ck.sid));
    if (!s || s.expires_at < Date.now()) return null;
    const u = get("SELECT id, username, name, role, employee_id, active FROM users WHERE id = ? AND role = 'employer'", s.user_id);
    if (u && u.active) return u;
  }
  return null;
}
const devCookie = (tok, maxAge = DEVICE_DAYS * 86400) => `dev=${tok}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${COOKIE_SECURE ? '; Secure' : ''}`;
function requirePin(user, body, req) {
  const emp = get('SELECT require_pin FROM employees WHERE id = ?', user.employee_id);
  if (!emp || !emp.require_pin) return;
  const keys = [`dev:${user.device_id}`];
  checkLocks(keys);
  const d = get('SELECT pin_hash FROM devices WHERE id = ?', user.device_id);
  if (!checkPassword(String(body.pin ?? ''), d.pin_hash)) {
    const r = registerFail(keys);
    audit(user, user.employee_id, 'pin_errado', { device_id: user.device_id }, clientIp(req));
    throw new HttpError(403, r.until ? lockMessage(r.until) : `PIN incorreto. Restam ${r.left} tentativa(s) antes do bloqueio.`);
  }
  clearFails(keys);
}
// ---------- biometria (WebAuthn / passkey do próprio celular) ----------
// O desafio é o hash do conteúdo da ação (com um nonce de uso único). Assim a digital assina
// exatamente aquela batida, e funciona até offline: a assinatura é conferida quando chega.
function expectedOrigin(req) {
  if (process.env.PUBLIC_ORIGIN) return process.env.PUBLIC_ORIGIN.replace(/\/+$/, '');
  return `${COOKIE_SECURE ? 'https' : 'http'}://${req.headers['x-forwarded-host'] || req.headers.host}`;
}
const challengeOf = (purpose, fields) => crypto.createHash('sha256').update(`${purpose}|${fields.map((x) => String(x ?? '')).join('|')}`).digest('base64url');
function checkClientData(req, b64, type, purpose, fields) {
  let cd; try { cd = JSON.parse(Buffer.from(String(b64), 'base64url').toString('utf8')); } catch { bad('Dados da biometria inválidos'); }
  if (cd.type !== type) bad('Biometria: tipo inválido');
  if (cd.challenge !== challengeOf(purpose, fields)) bad('Biometria: assinatura não confere com a ação');
  if (cd.origin !== expectedOrigin(req)) bad(`Biometria: origem inesperada (${cd.origin})`);
  return cd;
}
function useNonce(n) {
  if (!n || String(n).length < 8) bad('Nonce ausente');
  try { run('INSERT INTO webauthn_nonces(nonce, used_at) VALUES(?,?)', String(n).slice(0, 100), Date.now()); } catch { throw new HttpError(409, 'Esta assinatura já foi usada'); }
}
function verifyBio(user, req, purpose, fields, a) {
  const keys = [`bio:${user.device_id}`]; // separado do PIN: errar o PIN não impede a digital
  checkLocks(keys);
  const d = get('SELECT * FROM devices WHERE id = ?', user.device_id);
  try {
    if (!d.cred_id || a.credId !== d.cred_id) bad('Digital não cadastrada neste celular');
    checkClientData(req, a.clientDataJSON, 'webauthn.get', purpose, fields);
    const auth = Buffer.from(String(a.authenticatorData), 'base64url');
    if (auth.length < 37) bad('Biometria: dados curtos');
    const rpId = new URL(expectedOrigin(req)).hostname;
    if (!auth.subarray(0, 32).equals(crypto.createHash('sha256').update(rpId).digest())) bad('Biometria: domínio não confere');
    if ((auth[32] & 0x05) !== 0x05) bad('Biometria: o celular não confirmou a digital');
    const count = auth.readUInt32BE(33);
    if (count && d.sign_count && count <= d.sign_count) bad('Biometria: contador inválido (possível cópia da chave)');
    const data = Buffer.concat([auth, crypto.createHash('sha256').update(Buffer.from(String(a.clientDataJSON), 'base64url')).digest()]);
    const key = crypto.createPublicKey({ key: Buffer.from(d.cred_pubkey, 'base64url'), format: 'der', type: 'spki' });
    if (!crypto.verify(d.cred_alg === -257 ? 'RSA-SHA256' : 'sha256', data, key, Buffer.from(String(a.signature), 'base64url'))) bad('Biometria: assinatura inválida');
    useNonce(`${purpose}:${fields[0]}`);
    if (count) run('UPDATE devices SET sign_count = ? WHERE id = ?', count, d.id);
  } catch (e) {
    if (e instanceof HttpError && e.status === 400) { registerFail(keys); audit(user, user.employee_id, 'biometria_recusada', { motivo: e.message }, clientIp(req)); }
    throw e;
  }
  clearFails(keys);
}
// Ação da empregada: digital (se mandou) ou PIN.
function authAction(user, body, req, purpose, fields) {
  if (body.bio && typeof body.bio === 'object') return verifyBio(user, req, purpose, fields.map((x) => String(x ?? '')), body.bio);
  return requirePin(user, body, req);
}

const PAIR_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const normCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
// ---------- bloqueio escalonado (gravado no banco, sobrevive a reinício) ----------
// A partir de N erros: 15 min, e cada novo erro dobra o tempo, até 24 h. Erros somem após 24 h sem tentativa.
function lockState(key) { return get('SELECT * FROM lockouts WHERE key = ?', key); }
function lockMessage(until) {
  const min = Math.ceil((until - Date.now()) / 60000);
  return `Bloqueado por excesso de tentativas. Tente de novo em ${min >= 120 ? `${Math.ceil(min / 60)} horas` : `${min} min`}.`;
}
function checkLocks(keys) {
  for (const k of keys) { const r = lockState(k); if (r && r.locked_until > Date.now()) throw new HttpError(429, lockMessage(r.locked_until)); }
}
function registerFail(keys, threshold = 5) {
  const now = Date.now();
  let worst = 0, left = threshold;
  for (const k of keys) {
    const r = lockState(k);
    const stale = r && r.updated_at < now - 86400000 && r.locked_until < now;
    const fails = (r && !stale ? r.fails : 0) + 1;
    const until = fails >= threshold ? now + Math.min(86400000, 15 * 60000 * 2 ** (fails - threshold)) : 0;
    run('INSERT INTO lockouts(key,fails,locked_until,updated_at) VALUES(?,?,?,?) ON CONFLICT(key) DO UPDATE SET fails=excluded.fails, locked_until=excluded.locked_until, updated_at=excluded.updated_at', k, fails, until, now);
    worst = Math.max(worst, until); left = Math.min(left, threshold - fails);
  }
  return { until: worst, left: Math.max(0, left) };
}
function clearFails(keys) { for (const k of keys) run('DELETE FROM lockouts WHERE key = ?', k); }

// ---------- acesso do empregador: rede local ou Cloudflare Access ----------
function ipv4ToInt(ip) { const p = String(ip).replace(/^::ffff:/, '').split('.').map(Number); return p.length === 4 && p.every((n) => n >= 0 && n <= 255) ? ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3] : null; }
function inCidr(ip, cidr) {
  const [net, bits = '32'] = cidr.split('/'); const a = ipv4ToInt(ip), b = ipv4ToInt(net);
  if (a === null || b === null) return false;
  const mask = Number(bits) === 0 ? 0 : (~0 << (32 - Number(bits))) >>> 0;
  return ((a & mask) >>> 0) === ((b & mask) >>> 0);
}
let certCache = { at: 0, keys: [] };
async function accessCerts(force) {
  if (!force && certCache.keys.length && Date.now() - certCache.at < 3600000) return certCache.keys;
  const r = await fetch(`https://${CF_TEAM}/cdn-cgi/access/certs`, { signal: AbortSignal.timeout(5000) });
  if (!r.ok) throw new Error(`certs ${r.status}`);
  const j = await r.json(); certCache = { at: Date.now(), keys: j.keys || [] };
  return certCache.keys;
}
const b64json = (s) => JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));
async function verifyAccessJwt(token) {
  const [h, p, sig] = String(token).split('.');
  if (!h || !p || !sig) throw new Error('jwt malformado');
  const header = b64json(h), payload = b64json(p);
  if (header.alg !== 'RS256') throw new Error('alg');
  let keys = await accessCerts(false);
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) { keys = await accessCerts(true); jwk = keys.find((k) => k.kid === header.kid); }
  if (!jwk) throw new Error('kid desconhecido');
  const ok = crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), crypto.createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(sig, 'base64url'));
  if (!ok) throw new Error('assinatura');
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  const now = Date.now() / 1000;
  if (!aud.includes(CF_AUD)) throw new Error('aud');
  if (!(payload.exp > now) || (payload.nbf && payload.nbf > now + 60)) throw new Error('expirado');
  if (payload.iss !== `https://${CF_TEAM}`) throw new Error('iss');
  if (ADMIN_EMAILS.length && !ADMIN_EMAILS.includes(String(payload.email || '').toLowerCase())) throw new Error('e-mail não autorizado');
  return payload;
}
async function adminContext(req) {
  if (LOCAL_NETS.length && !req.headers['cf-connecting-ip'] && LOCAL_NETS.some((c) => inCidr(req.socket.remoteAddress, c))) return { via: 'local' };
  if (CF_TEAM && CF_AUD) {
    const tok = req.headers['cf-access-jwt-assertion'] || parseCookies(req).CF_Authorization;
    if (!tok) return null;
    try { const p = await verifyAccessJwt(tok); return { via: 'access', email: p.email }; } catch (e) { console.warn('Access JWT recusado:', e.message); return null; }
  }
  if (!CF_TEAM && !LOCAL_NETS.length) return { via: 'aberto' }; // nada configurado: só para teste
  return null;
}
const ADMIN_DENIED = 'O acesso de empregador só funciona pelo endereço de administrador (com o login da Cloudflare) ou pela rede de casa.';

// ---------- domínio ----------
function empRow(id) {
  const e = get('SELECT * FROM employees WHERE id = ?', id);
  if (!e) throw new HttpError(404, 'Empregada não encontrada');
  e.schedule = JSON.parse(e.schedule);
  return e;
}
function publicEmp(e) {
  const devices = all('SELECT id, user_agent, ip, created_at, last_used_at, bio_at FROM devices WHERE employee_id = ? AND revoked_at IS NULL ORDER BY id DESC', e.id)
    .map((d) => { const l = lockState(`dev:${d.id}`); return { ...d, locked_until: l && l.locked_until > Date.now() ? l.locked_until : null, pin_fails: l ? l.fails : 0 }; });
  return { ...e, devices };
}

function holidaysForMonth(month) {
  const y = Number(month.slice(0, 4));
  const map = {};
  for (const h of C.nationalHolidays(y)) if (h.date.startsWith(month)) map[h.date] = h;
  const custom = all('SELECT * FROM holidays WHERE removed_at IS NULL AND ((date LIKE ?) OR (md LIKE ?)) ORDER BY id', `${month}-%`, `${month.slice(5)}-%`);
  for (const h of custom) {
    const date = h.date || `${y}-${h.md}`;
    if (h.treatment === 'ignorar') { delete map[date]; continue; }
    map[date] = { id: h.id, date, name: h.name, national: false, recurring: !h.date };
  }
  return map;
}
function marksForMonth(empId, month) {
  const map = {};
  for (const m of all('SELECT * FROM marks WHERE employee_id = ? AND removed_at IS NULL AND date LIKE ? ORDER BY id', empId, `${month}-%`)) map[m.date] = m;
  return map;
}
function punchesForMonth(empId, month, { includeVoided = false } = {}) {
  const rows = all(`SELECT p.*, u.name AS created_by_name FROM punches p LEFT JOIN users u ON u.id = p.created_by
                    WHERE p.employee_id = ? AND p.work_date LIKE ? ${includeVoided ? '' : 'AND p.voided_at IS NULL'} ORDER BY p.ts`, empId, `${month}-%`);
  return rows;
}
function holidaysWithDecisions(empId, month) {
  const map = holidaysForMonth(month);
  for (const r of all('SELECT date, decision FROM holiday_decisions WHERE employee_id = ? AND date LIKE ?', empId, `${month}-%`)) {
    if (map[r.date]) map[r.date] = { ...map[r.date], decision: r.decision };
  }
  return map;
}
function buildMonth(empId, month, { now = Date.now() } = {}) {
  if (!/^\d{4}-\d{2}$/.test(month)) bad('Mês inválido');
  const emp = empRow(empId);
  if (!emp.admission) { // sem admissão: conta a partir do cadastro ou da primeira marcação (ex.: importada), o que vier antes
    const first = get('SELECT MIN(work_date) AS d FROM punches WHERE employee_id = ? AND voided_at IS NULL', empId).d;
    const created = C.toLocal(emp.created_at).date;
    emp.admission = first && first < created ? first : created;
  }
  const rows = punchesForMonth(empId, month, { includeVoided: true });
  const valid = rows.filter((p) => !p.voided_at);
  const byDate = {};
  for (const p of valid) (byDate[p.work_date] ||= []).push(p);
  const prevMonthLast = get('SELECT ts FROM punches WHERE employee_id = ? AND voided_at IS NULL AND work_date < ? ORDER BY ts DESC LIMIT 1', empId, `${month}-01`);
  const today = C.todayLocal(now);
  const result = C.calcMonth({
    month, emp, punchesByDate: byDate, holidaysByDate: holidaysWithDecisions(empId, month), marksByDate: marksForMonth(empId, month),
    prevLastOutTs: prevMonthLast ? prevMonthLast.ts : null, negativePolicy: setting('negative_policy', 'desconsiderar'), until: today,
  });
  for (const d of result.days) d.punches = (d.punches || []).map(slimPunch);
  result.voided = rows.filter((p) => p.voided_at).map(slimPunch);
  result.employee = { id: emp.id, name: emp.name, full_name: emp.full_name, role_title: emp.role_title, schedule: emp.schedule, dsr_weekday: emp.dsr_weekday, min_interval: emp.min_interval, admission: emp.admission };
  result.employer = { name: setting('employer_name', ''), city: setting('city', '') };
  result.closures = all('SELECT id, version, hash, closed_at, reopened_at, reopen_reason, ack_status, ack_at, ack_comment FROM closures WHERE employee_id = ? AND month = ? ORDER BY version', empId, month);
  result.generated_at = now;
  return result;
}
function slimPunch(p) {
  const l = C.toLocal(p.ts);
  return { id: p.id, ts: p.ts, hm: l.hm, date: l.date, work_date: p.work_date, kind: p.kind, source: p.source, reason: p.reason || null, created_by_name: p.created_by_name || null, received_at: p.received_at, voided_at: p.voided_at || null, void_reason: p.void_reason || null };
}
function openClosure(empId, month) {
  return get('SELECT * FROM closures WHERE employee_id = ? AND month = ? AND reopened_at IS NULL ORDER BY version DESC LIMIT 1', empId, month);
}
function assertMonthOpen(empId, date) {
  if (openClosure(empId, date.slice(0, 7))) throw new HttpError(409, 'Este mês está fechado. Reabra o fechamento para alterar.');
}
// Em qual dia de trabalho cai uma batida: segue a jornada aberta (até 18h), senão o dia local da batida.
function workDateFor(empId, ts) {
  const last = get('SELECT * FROM punches WHERE employee_id = ? AND voided_at IS NULL AND ts <= ? ORDER BY ts DESC LIMIT 1', empId, ts);
  if (last && last.kind !== 'saida' && ts - last.ts < 18 * 3600000) return last.work_date;
  return C.toLocal(ts).date;
}
function nextKinds(empId, now = Date.now()) {
  const last = get('SELECT * FROM punches WHERE employee_id = ? AND voided_at IS NULL ORDER BY ts DESC LIMIT 1', empId);
  if (!last || last.kind === 'saida' || now - last.ts >= 18 * 3600000) return ['entrada'];
  if (last.kind === 'entrada' || last.kind === 'intervalo_fim') return ['intervalo_inicio', 'saida'];
  if (last.kind === 'intervalo_inicio') return ['intervalo_fim'];
  return ['entrada'];
}

function insertPunch({ empId, ts, kind, source, user, req, reason = null, clientId = null, requestId = null, replacesId = null, workDate = null }) {
  if (!KINDS[kind]) bad('Tipo de marcação inválido');
  const wd = workDate || workDateFor(empId, ts);
  assertMonthOpen(empId, wd);
  const r = run(`INSERT INTO punches(employee_id,work_date,ts,kind,source,client_id,received_at,created_by,reason,request_id,replaces_id,ip,user_agent)
                 VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`, empId, wd, ts, kind, source, clientId, Date.now(), user.id, reason, requestId, replacesId, clientIp(req), String(req.headers['user-agent'] || '').slice(0, 300));
  const id = Number(r.lastInsertRowid);
  audit(user, empId, 'marcacao', { id, kind, ts, work_date: wd, source, reason }, clientIp(req));
  return id;
}

// ---------- validação ----------
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const isHm = (s) => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
function txt(s, max = 500) { return String(s ?? '').trim().slice(0, max); }
function validSchedule(s) {
  if (!Array.isArray(s) || s.length !== 7) bad('Jornada semanal inválida');
  return s.map((v) => { const n = Math.round(Number(v)); if (!(n >= 0 && n <= 720)) bad('Jornada diária deve ficar entre 0 e 12h'); return n; });
}

// ---------- rotas ----------
const routes = [];
const route = (method, pattern, role, fn) => routes.push({ method, re: new RegExp(`^${pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`), role, fn });

route('POST', '/api/login', null, async (req, res, { body }) => {
  const ip = clientIp(req);
  const ctx = await adminContext(req);
  if (!ctx) throw new HttpError(403, ADMIN_DENIED);
  const username = txt(body.username, 60).toLowerCase();
  const keys = [`ip:${ip}`, `login:${username}`];
  checkLocks(keys);
  const u = get("SELECT * FROM users WHERE username = ? AND active = 1 AND role = 'employer'", username);
  if (!u || !checkPassword(String(body.password || ''), u.pass_hash)) {
    const r = registerFail(keys);
    audit(null, null, 'login_falhou', { username, via: ctx.via, email: ctx.email }, ip);
    throw new HttpError(401, r.until ? lockMessage(r.until) : 'Usuário ou senha incorretos');
  }
  clearFails(keys);
  const tok = crypto.randomBytes(32).toString('base64url');
  const exp = Date.now() + SESSION_DAYS * 86400000;
  run('INSERT INTO sessions(token_hash,user_id,created_at,expires_at,user_agent) VALUES(?,?,?,?,?)', sha256(tok), u.id, Date.now(), exp, String(req.headers['user-agent'] || '').slice(0, 300));
  run('DELETE FROM sessions WHERE expires_at < ?', Date.now());
  audit(u, null, 'login', { via: ctx.via, email: ctx.email }, ip);
  return [200, { ok: true }, { 'Set-Cookie': `sid=${tok}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}${COOKIE_SECURE ? '; Secure' : ''}` }];
});
route('POST', '/api/logout', 'employer', async (req, res, { user }) => {
  const tok = parseCookies(req).sid; if (tok) run('DELETE FROM sessions WHERE token_hash = ?', sha256(tok));
  return [200, { ok: true }, { 'Set-Cookie': `sid=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${COOKIE_SECURE ? '; Secure' : ''}` }];
});
route('GET', '/api/me', 'any', async (req, res, { user }) => {
  const out = { user, now: Date.now(), today: C.todayLocal(), tz: C.TZ, kinds: KINDS, employer_name: setting('employer_name', '') };
  if (user.role === 'employee') {
    const e = empRow(user.employee_id);
    const d = get('SELECT cred_id FROM devices WHERE id = ?', user.device_id);
    out.employee = { id: e.id, name: e.name, role_title: e.role_title, require_pin: e.require_pin, bio_cred_id: d.cred_id || null };
    out.next = nextKinds(user.employee_id);
    return [200, out, { 'Set-Cookie': devCookie(parseCookies(req).dev) }]; // renova a validade do pareamento
  }
  return out;
});
route('POST', '/api/me/password', 'employer', async (req, res, { user, body }) => {
  const u = get('SELECT * FROM users WHERE id = ?', user.id);
  if (!checkPassword(String(body.current || ''), u.pass_hash)) throw new HttpError(400, 'Senha atual incorreta');
  if (String(body.password || '').length < 10) bad('A nova senha precisa ter ao menos 10 caracteres');
  run('UPDATE users SET pass_hash = ? WHERE id = ?', hashPassword(String(body.password)), user.id);
  run('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?', user.id, sha256(parseCookies(req).sid || ''));
  audit(user, user.employee_id, 'troca_senha', null, clientIp(req));
  return { ok: true };
});

// ----- pareamento do celular -----
route('POST', '/api/pair', null, async (req, res, { body }) => {
  const ip = clientIp(req);
  const keys = [`pair-ip:${ip}`];
  checkLocks([...keys, 'pair:global']);
  const code = normCode(body.code);
  const pin = String(body.pin || '');
  if (!/^\d{4,6}$/.test(pin)) bad('O PIN precisa ter de 4 a 6 números');
  const pc = code.length === 8 && get('SELECT * FROM pair_codes WHERE code_hash = ? AND used_at IS NULL AND cancelled_at IS NULL AND expires_at > ?', sha256(code), Date.now());
  if (!pc) {
    const r = registerFail(keys); registerFail(['pair:global'], 30);
    audit(null, null, 'pareamento_falhou', null, ip);
    throw new HttpError(400, r.until ? lockMessage(r.until) : 'Código inválido ou vencido. Peça um novo ao empregador.');
  }
  clearFails(keys);
  const tok = crypto.randomBytes(32).toString('base64url');
  const devId = tx(() => {
    run("UPDATE devices SET revoked_at = ?, revoked_reason = 'substituído por novo pareamento' WHERE employee_id = ? AND revoked_at IS NULL", Date.now(), pc.employee_id);
    run('UPDATE pair_codes SET used_at = ? WHERE id = ?', Date.now(), pc.id);
    const r = run('INSERT INTO devices(employee_id,token_hash,pin_hash,user_agent,ip,created_at,created_by_code,last_used_at) VALUES(?,?,?,?,?,?,?,?)',
      pc.employee_id, sha256(tok), hashPassword(pin), String(req.headers['user-agent'] || '').slice(0, 300), ip, Date.now(), pc.id, Date.now());
    return Number(r.lastInsertRowid);
  });
  const u = get("SELECT id FROM users WHERE employee_id = ? AND role = 'employee'", pc.employee_id);
  audit(u, pc.employee_id, 'celular_pareado', { device_id: devId, user_agent: String(req.headers['user-agent'] || '').slice(0, 200) }, ip);
  return [200, { ok: true }, { 'Set-Cookie': devCookie(tok) }];
});
route('POST', '/api/my/pin', 'employee', async (req, res, { user, body }) => {
  requirePin(user, { pin: body.pin }, req);
  if (!/^\d{4,6}$/.test(String(body.new_pin || ''))) bad('O PIN precisa ter de 4 a 6 números');
  run('UPDATE devices SET pin_hash = ? WHERE id = ?', hashPassword(String(body.new_pin)), user.device_id);
  audit(user, user.employee_id, 'pin_trocado', { device_id: user.device_id }, clientIp(req));
  return { ok: true };
});
route('POST', '/api/my/biometric', 'employee', async (req, res, { user, body }) => {
  requirePin(user, body, req); // ativar a digital exige o PIN
  checkClientData(req, body.clientDataJSON, 'webauthn.create', 'reg', [body.nonce]);
  useNonce(`reg:${body.nonce}`);
  const alg = Number(body.alg);
  if (![-7, -257].includes(alg)) bad('Tipo de chave não suportado');
  try { crypto.createPublicKey({ key: Buffer.from(String(body.publicKey), 'base64url'), format: 'der', type: 'spki' }); } catch { bad('Chave pública inválida'); }
  if (!/^[A-Za-z0-9_-]{16,1400}$/.test(String(body.credId))) bad('Credencial inválida');
  run('UPDATE devices SET cred_id=?, cred_pubkey=?, cred_alg=?, sign_count=0, bio_at=? WHERE id=?', body.credId, body.publicKey, alg, Date.now(), user.device_id);
  audit(user, user.employee_id, 'biometria_ativada', { device_id: user.device_id }, clientIp(req));
  return { ok: true };
});
route('POST', '/api/my/biometric/remove', 'employee', async (req, res, { user, body }) => {
  requirePin(user, body, req);
  run('UPDATE devices SET cred_id=NULL, cred_pubkey=NULL, cred_alg=NULL, sign_count=NULL, bio_at=NULL WHERE id=?', user.device_id);
  audit(user, user.employee_id, 'biometria_desativada', { device_id: user.device_id }, clientIp(req));
  return { ok: true };
});
route('POST', '/api/employees/:id/pair', 'employer', async (req, res, { user, params }) => {
  const e = empRow(Number(params.id));
  if (!e.active) bad('Empregada inativa');
  let code = ''; for (let i = 0; i < 8; i++) code += PAIR_ALPHABET[crypto.randomInt(PAIR_ALPHABET.length)];
  const exp = Date.now() + PAIR_MINUTES * 60000;
  run('UPDATE pair_codes SET cancelled_at = ? WHERE employee_id = ? AND used_at IS NULL AND cancelled_at IS NULL', Date.now(), e.id);
  run('INSERT INTO pair_codes(employee_id,code_hash,created_by,created_at,expires_at) VALUES(?,?,?,?,?)', e.id, sha256(code), user.id, Date.now(), exp);
  audit(user, e.id, 'codigo_pareamento', { expires_at: exp }, clientIp(req));
  return { code: `${code.slice(0, 4)}-${code.slice(4)}`, expires_at: exp };
});
route('POST', '/api/devices/:id/revoke', 'employer', async (req, res, { user, params }) => {
  const d = get('SELECT * FROM devices WHERE id = ? AND revoked_at IS NULL', Number(params.id));
  if (!d) throw new HttpError(404, 'Aparelho não encontrado');
  run("UPDATE devices SET revoked_at = ?, revoked_reason = 'revogado pelo empregador' WHERE id = ?", Date.now(), d.id);
  audit(user, d.employee_id, 'celular_revogado', { device_id: d.id }, clientIp(req));
  return { ok: true };
});
route('POST', '/api/devices/:id/unlock', 'employer', async (req, res, { user, params }) => {
  const d = get('SELECT * FROM devices WHERE id = ?', Number(params.id));
  if (!d) throw new HttpError(404, 'Aparelho não encontrado');
  clearFails([`dev:${d.id}`, `bio:${d.id}`]);
  audit(user, d.employee_id, 'celular_desbloqueado', { device_id: d.id }, clientIp(req));
  return { ok: true };
});

// ----- empregada -----
route('POST', '/api/punch', 'employee', async (req, res, { user, body }) => {
  const empId = user.employee_id;
  const now = Date.now();
  let ts = now, source = 'app';
  const clientId = body.clientId ? txt(body.clientId, 80) : null;
  if (clientId) { const dup = get('SELECT id FROM punches WHERE client_id = ?', clientId); if (dup) return { ok: true, id: dup.id, duplicate: true }; }
  authAction(user, body, req, 'punch', [body.clientId, body.kind, body.clientTs]);
  if (body.offline) {
    const cts = Number(body.clientTs);
    if (!(cts > now - 7 * 86400000 && cts <= now + 2 * 60000)) bad('Horário da marcação offline fora do limite de 7 dias');
    ts = Math.min(cts, now); source = 'offline';
  }
  const kind = String(body.kind || '');
  if (!body.offline && !nextKinds(empId, now).includes(kind)) throw new HttpError(409, 'Esta marcação não é a próxima esperada. Atualize a tela.');
  const id = insertPunch({ empId, ts, kind, source, user, req, clientId });
  return { ok: true, id, ts, hm: C.toLocal(ts).hm, next: nextKinds(empId) };
});
route('GET', '/api/my/today', 'employee', async (req, res, { user }) => {
  const today = C.todayLocal();
  const open = get('SELECT work_date FROM punches WHERE employee_id = ? AND voided_at IS NULL ORDER BY ts DESC LIMIT 1', user.employee_id);
  const wd = open && open.work_date >= C.addDays(today, -1) ? open.work_date : today;
  const rows = all('SELECT * FROM punches WHERE employee_id = ? AND work_date = ? AND voided_at IS NULL ORDER BY ts', user.employee_id, wd).map(slimPunch);
  return { work_date: wd, punches: rows, next: nextKinds(user.employee_id) };
});
route('GET', '/api/my/month', 'employee', async (req, res, { user, query }) => {
  const m = buildMonth(user.employee_id, query.get('m') || C.todayLocal().slice(0, 7));
  delete m.values; // valores em R$ só aparecem para o empregador
  return m;
});
route('GET', '/api/my/requests', 'employee', async (req, res, { user }) => all('SELECT * FROM requests WHERE employee_id = ? ORDER BY id DESC LIMIT 50', user.employee_id));
route('POST', '/api/my/requests', 'employee', async (req, res, { user, body }) => {
  authAction(user, body, req, 'req', [body.nonce, body.action, body.work_date, body.hm, body.kind, body.punch_id, body.reason]);
  const action = body.action === 'void' ? 'void' : 'add';
  if (!isDate(body.work_date)) bad('Data inválida');
  const reason = txt(body.reason); if (reason.length < 3) bad('Explique o motivo do ajuste');
  let punchId = null;
  if (action === 'void') {
    const p = get('SELECT * FROM punches WHERE id = ? AND employee_id = ? AND voided_at IS NULL', Number(body.punch_id), user.employee_id);
    if (!p) bad('Marcação não encontrada'); punchId = p.id;
  } else {
    if (!isHm(body.hm) || !KINDS[body.kind]) bad('Informe o horário e o tipo');
  }
  if (body.work_date > C.todayLocal()) bad('Não é possível pedir ajuste para data futura');
  assertMonthOpen(user.employee_id, body.work_date);
  const r = run('INSERT INTO requests(employee_id,work_date,hm,kind,next_day,punch_id,action,reason,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
    user.employee_id, body.work_date, action === 'add' ? body.hm : null, action === 'add' ? body.kind : null, body.next_day ? 1 : 0, punchId, action, reason, user.id, Date.now());
  audit(user, user.employee_id, 'pedido_ajuste', { id: Number(r.lastInsertRowid), ...body }, clientIp(req));
  return { ok: true };
});
route('POST', '/api/my/ack', 'employee', async (req, res, { user, body }) => {
  authAction(user, body, req, 'ack', [body.nonce, body.closure_id, body.accept ? 1 : 0, body.comment]);
  const c = get('SELECT * FROM closures WHERE id = ? AND employee_id = ? AND reopened_at IS NULL', Number(body.closure_id), user.employee_id);
  if (!c) throw new HttpError(404, 'Fechamento não encontrado');
  if (c.ack_status) bad('Este espelho já foi respondido');
  const status = body.accept ? 'aceito' : 'contestado';
  const comment = txt(body.comment, 1000);
  if (!body.accept && comment.length < 3) bad('Explique o que está errado');
  run('UPDATE closures SET ack_status=?, ack_at=?, ack_comment=?, ack_ip=?, ack_user_agent=? WHERE id=?', status, Date.now(), comment, clientIp(req), String(req.headers['user-agent'] || '').slice(0, 300), c.id);
  audit(user, user.employee_id, `espelho_${status}`, { closure_id: c.id, hash: c.hash, comment }, clientIp(req));
  saveClosurePdf(c.id);
  return { ok: true };
});
route('GET', '/api/closures/:id', 'any', async (req, res, { user, params }) => {
  const c = get('SELECT * FROM closures WHERE id = ?', Number(params.id));
  if (!c || (user.role === 'employee' && c.employee_id !== user.employee_id)) throw new HttpError(404, 'Fechamento não encontrado');
  const snapshot = JSON.parse(c.snapshot);
  if (user.role === 'employee') delete snapshot.values;
  return { ...c, snapshot, ack_ip: user.role === 'employer' ? c.ack_ip : undefined };
});

// ----- empregador -----
route('GET', '/api/status', 'employer', async () => {
  const today = C.todayLocal();
  return all('SELECT * FROM employees WHERE active = 1 ORDER BY name').map((e) => {
    const last = get('SELECT * FROM punches WHERE employee_id = ? AND voided_at IS NULL ORDER BY ts DESC LIMIT 1', e.id);
    // mostra o dia de hoje ou, se ela ainda não bateu hoje, o de ontem (turno que passou da meia-noite ou o último expediente)
    const day = last && last.work_date >= C.addDays(today, -1) ? last.work_date : today;
    const todayRows = all('SELECT * FROM punches WHERE employee_id = ? AND work_date = ? AND voided_at IS NULL ORDER BY ts', e.id, day).map(slimPunch);
    return { id: e.id, name: e.name, role_title: e.role_title, last: last ? slimPunch(last) : null, today: todayRows, day, date: today, next: nextKinds(e.id) };
  });
});
route('GET', '/api/employees', 'employer', async () => all('SELECT * FROM employees ORDER BY active DESC, name').map((e) => publicEmp({ ...e, schedule: JSON.parse(e.schedule) })));
function moneyCents(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[^\d,.-]/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.'));
  if (!(n >= 0 && n < 1e6)) bad('Salário inválido');
  return Math.round(n * 100);
}
function empFields(body, cur = {}) {
  const name = txt(body.name ?? cur.name, 120); if (!name) bad('Informe o nome');
  return {
    name, role_title: txt(body.role_title ?? cur.role_title ?? '', 80),
    schedule: JSON.stringify(validSchedule(body.schedule ?? cur.schedule)),
    dsr_weekday: Math.min(6, Math.max(0, Number(body.dsr_weekday ?? cur.dsr_weekday ?? 0))),
    min_interval: Math.min(120, Math.max(0, Number(body.min_interval ?? cur.min_interval ?? 60))),
    max_interval: Math.min(480, Math.max(30, Number(body.max_interval ?? cur.max_interval ?? 120))),
    night_reduction: (body.night_reduction ?? cur.night_reduction ?? 1) ? 1 : 0,
    live_in: (body.live_in ?? cur.live_in ?? 0) ? 1 : 0,
    admission: isDate(body.admission) ? body.admission : (body.admission === '' ? null : cur.admission ?? null),
    active: (body.active ?? cur.active ?? 1) ? 1 : 0,
    require_pin: (body.require_pin ?? cur.require_pin ?? 1) ? 1 : 0,
    full_name: txt(body.full_name ?? cur.full_name ?? '', 160) || null,
    salary_cents: moneyCents(body.salary ?? (cur.salary_cents != null ? cur.salary_cents / 100 : null)),
    divisor: Math.min(240, Math.max(100, Math.round(Number(body.divisor ?? cur.divisor ?? 210)) || 210)),
    he_pct: Math.min(200, Math.max(50, Math.round(Number(body.he_pct ?? cur.he_pct ?? 50)) || 50)),
  };
}
route('POST', '/api/employees', 'employer', async (req, res, { user, body }) => {
  const f = empFields(body);
  const id = tx(() => {
    const r = run('INSERT INTO employees(name,role_title,schedule,dsr_weekday,min_interval,max_interval,night_reduction,live_in,admission,active,require_pin,full_name,salary_cents,divisor,he_pct,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      f.name, f.role_title, f.schedule, f.dsr_weekday, f.min_interval, f.max_interval, f.night_reduction, f.live_in, f.admission, f.active, f.require_pin, f.full_name, f.salary_cents, f.divisor, f.he_pct, Date.now());
    const eid = Number(r.lastInsertRowid);
    // a empregada não tem senha: entra só pelo celular pareado
    run('INSERT INTO users(username,name,pass_hash,role,employee_id,created_at) VALUES(?,?,?,?,?,?)', `empregada-${eid}`, f.name, `none$${crypto.randomBytes(16).toString('hex')}`, 'employee', eid, Date.now());
    return eid;
  });
  audit(user, id, 'empregada_criada', f, clientIp(req));
  return { ok: true, id };
});
route('PUT', '/api/employees/:id', 'employer', async (req, res, { user, body, params }) => {
  const cur = empRow(Number(params.id));
  const f = empFields(body, cur);
  run('UPDATE employees SET name=?,role_title=?,schedule=?,dsr_weekday=?,min_interval=?,max_interval=?,night_reduction=?,live_in=?,admission=?,active=?,require_pin=?,full_name=?,salary_cents=?,divisor=?,he_pct=? WHERE id=?',
    f.name, f.role_title, f.schedule, f.dsr_weekday, f.min_interval, f.max_interval, f.night_reduction, f.live_in, f.admission, f.active, f.require_pin, f.full_name, f.salary_cents, f.divisor, f.he_pct, cur.id);
  run("UPDATE users SET name=?, active=? WHERE employee_id=? AND role='employee'", f.name, f.active, cur.id);
  if (!f.active) run("UPDATE devices SET revoked_at=?, revoked_reason='empregada desativada' WHERE employee_id=? AND revoked_at IS NULL", Date.now(), cur.id);
  audit(user, cur.id, 'empregada_alterada', { antes: { ...cur }, depois: f }, clientIp(req));
  return { ok: true };
});
route('GET', '/api/month', 'employer', async (req, res, { query }) => buildMonth(Number(query.get('employee')), query.get('m') || C.todayLocal().slice(0, 7)));

route('POST', '/api/punches', 'employer', async (req, res, { user, body }) => {
  const empId = empRow(Number(body.employee_id)).id;
  if (!isDate(body.work_date) || !isHm(body.hm)) bad('Data ou horário inválido');
  const reason = txt(body.reason); if (reason.length < 3) bad('Informe o motivo do lançamento');
  const ts = C.fromLocal(body.next_day ? C.addDays(body.work_date, 1) : body.work_date, body.hm);
  if (ts > Date.now() + 60000) bad('Não é possível lançar marcação no futuro');
  const id = tx(() => {
    let replaces = null;
    if (body.replaces_id) {
      const old = get('SELECT * FROM punches WHERE id = ? AND employee_id = ? AND voided_at IS NULL', Number(body.replaces_id), empId);
      if (!old) bad('Marcação original não encontrada');
      assertMonthOpen(empId, old.work_date);
      run('UPDATE punches SET voided_at=?, voided_by=?, void_reason=? WHERE id=?', Date.now(), user.id, `Corrigida: ${reason}`, old.id);
      replaces = old.id;
    }
    return insertPunch({ empId, ts, kind: body.kind, source: 'ajuste', user, req, reason, replacesId: replaces, workDate: body.work_date });
  });
  return { ok: true, id };
});
route('POST', '/api/punches/:id/void', 'employer', async (req, res, { user, body, params }) => {
  const p = get('SELECT * FROM punches WHERE id = ? AND voided_at IS NULL', Number(params.id));
  if (!p) throw new HttpError(404, 'Marcação não encontrada');
  const reason = txt(body.reason); if (reason.length < 3) bad('Informe o motivo');
  assertMonthOpen(p.employee_id, p.work_date);
  run('UPDATE punches SET voided_at=?, voided_by=?, void_reason=? WHERE id=?', Date.now(), user.id, reason, p.id);
  audit(user, p.employee_id, 'marcacao_anulada', { id: p.id, reason }, clientIp(req));
  return { ok: true };
});

route('GET', '/api/requests', 'employer', async (req, res, { query }) => {
  const st = query.get('status') || 'pending';
  return all(`SELECT r.*, e.name AS employee_name, p.ts AS punch_ts, p.kind AS punch_kind FROM requests r JOIN employees e ON e.id = r.employee_id
              LEFT JOIN punches p ON p.id = r.punch_id WHERE (? = 'all' OR r.status = ?) ORDER BY r.id DESC LIMIT 200`, st, st)
    .map((r) => ({ ...r, punch_hm: r.punch_ts ? C.toLocal(r.punch_ts).hm : null }));
});
route('POST', '/api/requests/:id/decide', 'employer', async (req, res, { user, body, params }) => {
  const r = get("SELECT * FROM requests WHERE id = ? AND status = 'pending'", Number(params.id));
  if (!r) throw new HttpError(404, 'Pedido não encontrado ou já decidido');
  const note = txt(body.note);
  tx(() => {
    if (body.approve) {
      if (r.action === 'void') {
        const p = get('SELECT * FROM punches WHERE id = ? AND voided_at IS NULL', r.punch_id);
        if (p) { assertMonthOpen(p.employee_id, p.work_date); run('UPDATE punches SET voided_at=?, voided_by=?, void_reason=? WHERE id=?', Date.now(), user.id, `Pedido #${r.id}: ${r.reason}`, p.id); }
      } else {
        const ts = C.fromLocal(r.next_day ? C.addDays(r.work_date, 1) : r.work_date, r.hm);
        insertPunch({ empId: r.employee_id, ts, kind: r.kind, source: 'ajuste', user, req, reason: `Pedido #${r.id}: ${r.reason}`, requestId: r.id, workDate: r.work_date });
      }
    }
    run('UPDATE requests SET status=?, decided_by=?, decided_at=?, decision_note=? WHERE id=?', body.approve ? 'approved' : 'rejected', user.id, Date.now(), note, r.id);
  });
  audit(user, r.employee_id, body.approve ? 'pedido_aprovado' : 'pedido_recusado', { id: r.id, note }, clientIp(req));
  return { ok: true };
});

route('GET', '/api/holidays', 'employer', async (req, res, { query }) => {
  const y = Number(query.get('y') || C.todayLocal().slice(0, 4));
  const out = [];
  for (let m = 1; m <= 12; m++) out.push(...Object.values(holidaysForMonth(`${y}-${String(m).padStart(2, '0')}`)));
  const custom = all('SELECT * FROM holidays WHERE removed_at IS NULL ORDER BY COALESCE(date, md)');
  return { year: y, effective: out.sort((a, b) => a.date.localeCompare(b.date)), custom };
});
route('POST', '/api/holidays', 'employer', async (req, res, { user, body }) => {
  const name = txt(body.name, 120); if (!name) bad('Informe o nome do feriado');
  if (!isDate(body.date)) bad('Data inválida');
  const treatment = body.ignore ? 'ignorar' : 'feriado'; // pagar ou compensar se decide no espelho
  const r = run('INSERT INTO holidays(date,md,name,treatment,created_by,created_at) VALUES(?,?,?,?,?,?)',
    body.recurring ? null : body.date, body.recurring ? body.date.slice(5) : null, name, treatment, user.id, Date.now());
  audit(user, null, 'feriado_criado', { id: Number(r.lastInsertRowid), ...body }, clientIp(req));
  return { ok: true };
});
route('POST', '/api/holidays/:id/remove', 'employer', async (req, res, { user, params }) => {
  run('UPDATE holidays SET removed_at=? WHERE id=?', Date.now(), Number(params.id));
  audit(user, null, 'feriado_removido', { id: Number(params.id) }, clientIp(req));
  return { ok: true };
});

route('POST', '/api/marks', 'employer', async (req, res, { user, body }) => {
  const empId = empRow(Number(body.employee_id)).id;
  if (!MARK_TYPES.includes(body.type)) bad('Tipo inválido');
  if (!isDate(body.date)) bad('Data inválida');
  const until = isDate(body.until) ? body.until : body.date;
  if (until < body.date || C.daysBetween(body.date, until) > 62) bad('Período inválido (máximo 62 dias)');
  const note = txt(body.note, 300);
  // horas abonadas só num dia (atestado de meio período, consulta): vazio = dia todo
  let minutes = null;
  if (body.minutes != null && body.minutes !== '' && Number(body.minutes) > 0) {
    if (body.type === 'falta') bad('Falta não abona horas');
    if (until !== body.date) bad('Horas abonadas valem para um dia só; para um período, deixe as horas em branco');
    minutes = Math.round(Number(body.minutes));
    if (!(minutes > 0 && minutes < 1440)) bad('Horas abonadas inválidas');
  }
  tx(() => {
    for (let d = body.date; d <= until; d = C.addDays(d, 1)) assertMonthOpen(empId, d);
    for (let d = body.date; d <= until; d = C.addDays(d, 1)) {
      run('UPDATE marks SET removed_at=?, removed_by=? WHERE employee_id=? AND date=? AND removed_at IS NULL', Date.now(), user.id, empId, d);
      run('INSERT INTO marks(employee_id,date,type,note,minutes,created_by,created_at) VALUES(?,?,?,?,?,?,?)', empId, d, body.type, note, minutes, user.id, Date.now());
    }
  });
  audit(user, empId, 'ocorrencia_lancada', { type: body.type, from: body.date, until, note, minutes }, clientIp(req));
  return { ok: true };
});
// períodos (dias seguidos com o mesmo tipo e observação), para o cartão "Férias e afastamentos"
function markPeriods(rows) {
  const out = [];
  for (const m of rows) {
    const p = out[out.length - 1];
    if (p && p.type === m.type && p.note === (m.note || '') && !p.minutes && !m.minutes && C.addDays(p.until, 1) === m.date) { p.until = m.date; p.days++; continue; }
    out.push({ type: m.type, note: m.note || '', minutes: m.minutes || null, date: m.date, until: m.date, days: 1 });
  }
  return out;
}
route('GET', '/api/absences', 'employer', async (req, res, { query }) => {
  const empId = empRow(Number(query.get('employee'))).id;
  const from = isDate(query.get('from')) ? query.get('from') : C.addDays(C.todayLocal(), -60);
  return markPeriods(all("SELECT date, type, note, minutes FROM marks WHERE employee_id=? AND removed_at IS NULL AND date >= ? AND type <> 'falta' ORDER BY date LIMIT 400", empId, from));
});
route('POST', '/api/marks/remove-range', 'employer', async (req, res, { user, body }) => {
  const empId = empRow(Number(body.employee_id)).id;
  if (!isDate(body.date) || !isDate(body.until) || body.until < body.date || C.daysBetween(body.date, body.until) > 62) bad('Período inválido');
  tx(() => {
    for (let d = body.date; d <= body.until; d = C.addDays(d, 1)) assertMonthOpen(empId, d);
    run('UPDATE marks SET removed_at=?, removed_by=? WHERE employee_id=? AND type=? AND date BETWEEN ? AND ? AND removed_at IS NULL', Date.now(), user.id, empId, String(body.type), body.date, body.until);
  });
  audit(user, empId, 'ocorrencia_removida', { type: body.type, from: body.date, until: body.until }, clientIp(req));
  return { ok: true };
});
route('POST', '/api/marks/:id/remove', 'employer', async (req, res, { user, params }) => {
  const m = get('SELECT * FROM marks WHERE id=? AND removed_at IS NULL', Number(params.id));
  if (!m) throw new HttpError(404, 'Ocorrência não encontrada');
  assertMonthOpen(m.employee_id, m.date);
  run('UPDATE marks SET removed_at=?, removed_by=? WHERE id=?', Date.now(), user.id, m.id);
  audit(user, m.employee_id, 'ocorrencia_removida', { id: m.id, type: m.type, date: m.date }, clientIp(req));
  return { ok: true };
});

route('POST', '/api/holiday-decision', 'employer', async (req, res, { user, body }) => {
  const empId = empRow(Number(body.employee_id)).id;
  if (!isDate(body.date)) bad('Data inválida');
  if (!holidaysForMonth(body.date.slice(0, 7))[body.date]) bad('Essa data não é feriado');
  assertMonthOpen(empId, body.date);
  if (body.decision === null || body.decision === '') run('DELETE FROM holiday_decisions WHERE employee_id=? AND date=?', empId, body.date);
  else {
    if (!['dobro', 'compensado'].includes(body.decision)) bad('Escolha inválida');
    run('INSERT INTO holiday_decisions(employee_id,date,decision,decided_by,decided_at) VALUES(?,?,?,?,?) ON CONFLICT(employee_id,date) DO UPDATE SET decision=excluded.decision, decided_by=excluded.decided_by, decided_at=excluded.decided_at',
      empId, body.date, body.decision, user.id, Date.now());
  }
  audit(user, empId, 'feriado_decidido', { date: body.date, decision: body.decision || null }, clientIp(req));
  return { ok: true };
});
// PDF do espelho fechado na pasta da empregada (empregada/ano/mês, a mesma da aba Documentos).
// Refeito quando ela responde e quando o mês é reaberto (aí ganha "reaberto" no nome).
function saveClosurePdf(closureId) {
  try {
    const c = get('SELECT * FROM closures WHERE id = ?', closureId);
    if (!c) return null;
    const emp = empRow(c.employee_id);
    let dest = null;
    if (c.pdf_path) {
      dest = D.resolveDoc(c.pdf_path);
      if (!dest) return null; // apagado ou movido à mão: não recria
    }
    const base = `Espelho de ponto ${c.month} ${D.safeName(emp.name)}${c.version > 1 ? ` v${c.version}` : ''}`;
    if (!dest) dest = D.uniquePath(D.employeeDir(emp, c.month), base, 'pdf');
    if (c.reopened_at && !/ reaberto(?: \(\d+\))?\.pdf$/.test(dest)) {
      const moved = D.uniquePath(path.dirname(dest), `${base} reaberto`, 'pdf');
      if (fs.existsSync(dest)) fs.renameSync(dest, moved);
      dest = moved;
    }
    const buf = renderEspelho(JSON.parse(c.snapshot), c);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const tmp = `${dest}.tmp`;
    fs.writeFileSync(tmp, buf); fs.renameSync(tmp, dest);
    const r = D.rel(dest);
    if (r !== c.pdf_path) run('UPDATE closures SET pdf_path = ? WHERE id = ?', r, c.id);
    return r;
  } catch (e) { console.error('Falha ao salvar o PDF do espelho:', e.message); return null; }
}
route('POST', '/api/close', 'employer', async (req, res, { user, body }) => {
  const empId = empRow(Number(body.employee_id)).id;
  const month = String(body.month || '');
  if (openClosure(empId, month)) bad('Mês já fechado');
  if (month >= C.todayLocal().slice(0, 7) && !body.force) bad('O mês ainda não terminou');
  const pending = get("SELECT COUNT(*) AS n FROM requests WHERE employee_id=? AND status='pending' AND work_date LIKE ?", empId, `${month}-%`).n;
  if (pending) bad(`Há ${pending} pedido(s) de ajuste pendente(s) neste mês`);
  const snap = buildMonth(empId, month);
  if (snap.totals.holidaysPending) bad(`Há ${snap.totals.holidaysPending} feriado(s) trabalhado(s) sem a escolha entre "pago em dobro" e "compensado"`);
  delete snap.closures;
  const json = JSON.stringify(snap);
  const hash = sha256(json);
  const ver = (get('SELECT MAX(version) AS v FROM closures WHERE employee_id=? AND month=?', empId, month).v || 0) + 1;
  const r = run('INSERT INTO closures(employee_id,month,version,snapshot,hash,closed_by,closed_at) VALUES(?,?,?,?,?,?,?)', empId, month, ver, json, hash, user.id, Date.now());
  audit(user, empId, 'mes_fechado', { month, version: ver, hash }, clientIp(req));
  const pdf = saveClosurePdf(Number(r.lastInsertRowid));
  return { ok: true, id: Number(r.lastInsertRowid), hash, pdf };
});
route('POST', '/api/closures/:id/reopen', 'employer', async (req, res, { user, body, params }) => {
  const c = get('SELECT * FROM closures WHERE id=? AND reopened_at IS NULL', Number(params.id));
  if (!c) throw new HttpError(404, 'Fechamento não encontrado');
  const reason = txt(body.reason); if (reason.length < 3) bad('Informe o motivo da reabertura');
  run('UPDATE closures SET reopened_at=?, reopened_by=?, reopen_reason=? WHERE id=?', Date.now(), user.id, reason, c.id);
  audit(user, c.employee_id, 'mes_reaberto', { month: c.month, version: c.version, reason }, clientIp(req));
  saveClosurePdf(c.id);
  return { ok: true };
});
route('GET', '/api/my/closures', 'employee', async (req, res, { user }) =>
  all('SELECT id, month, version, hash, closed_at, ack_status, ack_at, ack_comment FROM closures WHERE employee_id=? AND reopened_at IS NULL ORDER BY month DESC', user.employee_id));

route('GET', '/api/audit', 'employer', async (req, res, { query }) => {
  const emp = query.get('employee');
  return all(`SELECT a.*, u.name AS user_name FROM audit a LEFT JOIN users u ON u.id=a.user_id ${emp ? 'WHERE a.employee_id = ?' : ''} ORDER BY a.id DESC LIMIT 300`, ...(emp ? [Number(emp)] : []));
});
route('GET', '/api/settings', 'employer', async () => ({ employer_name: setting('employer_name', ''), city: setting('city', ''), negative_policy: setting('negative_policy', 'desconsiderar') }));
route('PUT', '/api/settings', 'employer', async (req, res, { user, body }) => {
  if (body.employer_name !== undefined) setSetting('employer_name', txt(body.employer_name, 120));
  if (body.city !== undefined) setSetting('city', txt(body.city, 120));
  if (['desconsiderar', 'descontar'].includes(body.negative_policy)) setSetting('negative_policy', body.negative_policy);
  audit(user, null, 'configuracao', body, clientIp(req));
  return { ok: true };
});
// ---------- documentos ----------
function b64file(b64, maxMb = 20) {
  const buf = Buffer.from(String(b64 || ''), 'base64');
  if (!buf.length) bad('Arquivo vazio');
  if (buf.length > maxMb * 1024 * 1024) bad(`Arquivo maior que ${maxMb} MB`);
  return buf;
}
const activeEmps = () => all('SELECT id, name, full_name FROM employees WHERE active = 1 ORDER BY name');
function esocialGroups(file) {
  const parsed = D.parseEsocialPages(D.pdfPages(file));
  return { parsed, groups: D.groupEsocial(parsed) };
}
route('POST', '/api/docs/esocial/preview', 'employer', async (req, res, { body }) => {
  const buf = b64file(body.file_b64);
  if (!D.isPdf(buf)) bad('O recibo precisa ser o PDF gerado pelo eSocial');
  const id = D.saveTemp(buf, 'pdf');
  let r; try { r = esocialGroups(D.tempPath(id, 'pdf')); } catch (e) { bad(`Não consegui ler o PDF: ${e.message}`); }
  const emps = activeEmps();
  const items = r.groups.map((g, index) => {
    const m = D.matchEmployee(g.name, emps);
    return { index, name: g.name, month: g.month, kind: g.kind, pages: g.pages, employee_id: m ? m.id : null };
  });
  return { upload_id: id, items, employees: emps, pages: r.parsed.length,
    employer_pages: r.parsed.filter((p) => p.via === 'empregador').length,
    unknown_pages: r.parsed.filter((p) => !p.via || !p.name).map((p) => p.page) };
});
route('POST', '/api/docs/esocial/save', 'employer', async (req, res, { user, body }) => {
  const file = D.tempPath(body.upload_id, 'pdf');
  if (!file) bad('Envio expirado. Mande o PDF de novo.');
  const { groups } = esocialGroups(file);
  const saved = [];
  for (const it of Array.isArray(body.items) ? body.items : []) {
    const g = groups[Number(it.index)]; if (!g || !it.employee_id) continue;
    if (!g.month) bad(`Não achei a competência da via de ${g.name}`);
    const emp = empRow(Number(it.employee_id));
    const dest = D.uniquePath(D.employeeDir(emp, g.month), g.kind === '13' ? `eSocial recibo 13º ${g.month.slice(0, 4)} ${D.safeName(emp.name)}` : `eSocial recibo ${g.month} ${D.safeName(emp.name)}`, 'pdf');
    D.extractPages(file, g.pages, dest);
    saved.push(D.rel(dest));
    audit(user, emp.id, 'documento_salvo', { tipo: 'esocial', arquivo: D.rel(dest), paginas: g.pages }, clientIp(req));
  }
  fs.rmSync(file, { force: true });
  return { ok: true, saved };
});
const PIX_TYPES = { salario: 'salário', ferias: 'férias', '13-1': '13º 1ª parcela', '13-2': '13º 2ª parcela', rescisao: 'rescisão', adiantamento: 'adiantamento' };
route('POST', '/api/docs/upload', 'employer', async (req, res, { user, body }) => {
  const emp = empRow(Number(body.employee_id));
  const month = String(body.month || '');
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) bad('Competência inválida');
  const buf = b64file(body.file_b64);
  const ext = D.fileKind(buf);
  if (!ext) bad('Envie PDF, JPG, PNG ou HEIC');
  const label = body.kind === 'outro' ? D.safeName(txt(body.label, 60)) : PIX_TYPES[body.kind];
  if (!label) bad('Escolha o tipo do pagamento');
  const dest = D.uniquePath(D.employeeDir(emp, month), `Pix ${label} ${month} ${D.safeName(emp.name)}`, ext);
  fs.writeFileSync(dest, buf);
  audit(user, emp.id, 'documento_salvo', { tipo: 'pix', arquivo: D.rel(dest) }, clientIp(req));
  return { ok: true, saved: D.rel(dest) };
});
route('GET', '/api/docs/list', 'employer', async (req, res, { query }) => D.listDocs(empRow(Number(query.get('employee')))));
function sendDoc(res, f) {
  if (!f) throw new HttpError(404, 'Arquivo não encontrado');
  const name = path.basename(f);
  const type = { '.pdf': 'application/pdf', '.jpg': 'image/jpeg', '.png': 'image/png', '.heic': 'image/heic' }[path.extname(f).toLowerCase()] || 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store', 'Content-Disposition': `inline; filename="${name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(name)}` });
  fs.createReadStream(f).pipe(res);
  return null;
}
route('GET', '/api/docs/download', 'employer', async (req, res, { query }) => sendDoc(res, D.resolveDoc(query.get('path'))));
// Empregada: só a própria pasta (a da outra dá 404, como se não existisse).
route('GET', '/api/my/docs', 'employee', async (req, res, { user }) => D.listDocs(empRow(user.employee_id)));
route('GET', '/api/my/docs/download', 'employee', async (req, res, { user, query }) => {
  const emp = empRow(user.employee_id);
  const f = D.resolveDoc(query.get('path'), emp);
  if (f) audit(user, emp.id, 'documento_aberto', { arquivo: D.rel(f) }, clientIp(req));
  return sendDoc(res, f);
});

// ---------- importação temporária do Doméstica App ----------
function domesticaPreview(file, empId, month) {
  const emp = empRow(empId);
  const text = D.pdfPages(file).join('\n');
  const { days, problems } = D.parseDomestica(text, month);
  const today = C.todayLocal();
  const out = days.map((d) => {
    const n = get('SELECT COUNT(*) AS n FROM punches WHERE employee_id = ? AND work_date = ? AND voided_at IS NULL', empId, d.date).n;
    const skip = d.date > today ? 'data futura' : emp.admission && d.date < emp.admission ? `antes da admissão (${emp.admission.split('-').reverse().join('/')})` : n ? `já tem ${n} marcação(ões) no app novo` : d.punches.length % 2 ? 'número ímpar de batidas' : null;
    return { ...d, skip };
  });
  return { days: out, problems };
}
route('POST', '/api/import/domestica/preview', 'employer', async (req, res, { body }) => {
  const emp = empRow(Number(body.employee_id));
  const month = String(body.month || '');
  if (!/^\d{4}-\d{2}$/.test(month)) bad('Mês inválido');
  const buf = b64file(body.file_b64);
  if (!D.isPdf(buf)) bad('Envie o espelho em PDF');
  const id = D.saveTemp(buf, 'pdf');
  let r; try { r = domesticaPreview(D.tempPath(id, 'pdf'), emp.id, month); } catch (e) { bad(`Não consegui ler o PDF: ${e.message}`); }
  return { upload_id: id, ...r };
});
route('POST', '/api/import/domestica/save', 'employer', async (req, res, { user, body }) => {
  const emp = empRow(Number(body.employee_id));
  const month = String(body.month || '');
  const file = D.tempPath(body.upload_id, 'pdf');
  if (!file) bad('Envio expirado. Mande o PDF de novo.');
  const { days } = domesticaPreview(file, emp.id, month);
  let count = 0, nd = 0;
  tx(() => {
    for (const d of days) {
      if (d.skip) continue;
      for (const p of d.punches) {
        const ts = C.fromLocal(p.next_day ? C.addDays(d.date, 1) : d.date, p.hm);
        insertPunch({ empId: emp.id, ts, kind: p.kind, source: 'importado', user, req, reason: 'Importado do espelho do Doméstica App', workDate: d.date });
        count++;
      }
      nd++;
    }
  });
  fs.rmSync(file, { force: true });
  audit(user, emp.id, 'importacao_domestica', { month, dias: nd, marcacoes: count }, clientIp(req));
  return { ok: true, days: nd, punches: count };
});

route('GET', '/api/health', null, async () => ({ ok: true, time: Date.now() }));

// ---------- estáticos ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.json': 'application/json' };
function serveStatic(req, res, pathname) {
  let file = path.normalize(path.join(PUBLIC, pathname === '/' ? 'index.html' : pathname));
  if (!file.startsWith(PUBLIC)) return send(res, 404, 'Não encontrado');
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(PUBLIC, 'index.html');
  const ext = path.extname(file);
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': ext === '.html' || file.endsWith('sw.js') ? 'no-cache' : 'public, max-age=3600',
  });
  fs.createReadStream(file).pipe(res);
}

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

const server = http.createServer(async (req, res) => {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  const url = new URL(req.url, 'http://x');
  const pathname = url.pathname;
  try {
    if (!pathname.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Método não permitido');
      return serveStatic(req, res, pathname);
    }
    const r = routes.find((x) => x.method === req.method && x.re.test(pathname));
    if (!r) return send(res, 404, { error: 'Rota não encontrada' });
    // proteção CSRF: toda escrita precisa do cabeçalho enviado pelo app
    if (req.method !== 'GET' && req.headers['x-ponto'] !== '1') return send(res, 403, { error: 'Requisição recusada' });
    const user = currentUser(req);
    if (r.role && !user) return send(res, 401, { error: 'Faça login' });
    if (r.role && r.role !== 'any' && user.role !== r.role) return send(res, 403, { error: 'Sem permissão' });
    if (user && user.role === 'employer' && !(await adminContext(req))) return send(res, 403, { error: ADMIN_DENIED });
    const body = req.method === 'GET' ? {} : await readJson(req, /^\/api\/(docs|import)\//.test(pathname) ? 32 * 1024 * 1024 : 256 * 1024);
    const out = await r.fn(req, res, { user, body, query: url.searchParams, params: pathname.match(r.re).groups || {} });
    if (out === null) return; // a rota já respondeu (download)
    if (Array.isArray(out) && typeof out[0] === 'number') return send(res, out[0], out[1], out[2]);
    return send(res, 200, out);
  } catch (e) {
    if (e instanceof HttpError) return send(res, e.status, { error: e.message });
    console.error(e);
    return send(res, 500, { error: 'Erro interno' });
  }
});

// ---------- cópia diária do banco (consistente, para o Kopia levar) ----------
async function dailyBackup() {
  try {
    const { backup } = require('node:sqlite');
    const { db, DATA_DIR } = require('./db');
    const dir = path.join(DATA_DIR, 'backups');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `ponto-${C.todayLocal()}.db`);
    if (!fs.existsSync(file)) await backup(db, file);
    const keep = Number(process.env.BACKUP_KEEP || 60);
    const files = fs.readdirSync(dir).filter((f) => /^ponto-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
    for (const f of files.slice(0, Math.max(0, files.length - keep))) fs.unlinkSync(path.join(dir, f));
  } catch (e) { console.error('Falha no backup diário:', e.message); }
}

if (require.main === module) {
  dailyBackup(); setInterval(dailyBackup, 3600000);
  // meses fechados antes desta versão: gera o PDF uma vez
  for (const c of all('SELECT id FROM closures WHERE pdf_path IS NULL AND reopened_at IS NULL')) saveClosurePdf(c.id);
  server.listen(PORT, () => {
    console.log(`Ponto doméstico ouvindo na porta ${PORT} (fuso ${C.TZ})`);
    if (CF_TEAM && CF_AUD) console.log(`Empregador: exige Cloudflare Access (${CF_TEAM})${LOCAL_NETS.length ? ` ou rede local ${LOCAL_NETS.join(', ')}` : ''}`);
    else if (LOCAL_NETS.length) console.log(`Empregador: só pela rede local ${LOCAL_NETS.join(', ')}`);
    else console.warn('ATENÇÃO: CF_ACCESS_TEAM_DOMAIN/CF_ACCESS_AUD e ADMIN_LOCAL_NETS não configurados. O login do empregador fica aberto a qualquer rede. Use só para teste.');
  });
}
module.exports = { server, buildMonth, saveClosurePdf, verifyAccessJwt, inCidr, challengeOf };
