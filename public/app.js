'use strict';
// Ponto Doméstico: interface (sem framework, sem build).

// ---------- utilidades ----------
const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
const raw = (s) => new Raw(s);
function html(strings, ...vals) {
  let out = '';
  strings.forEach((s, i) => {
    out += s;
    if (i < vals.length) {
      const v = vals[i];
      if (v instanceof Raw) out += v.s;
      else if (Array.isArray(v)) out += v.map((x) => (x instanceof Raw ? x.s : esc(x))).join('');
      else if (v === false || v === null || v === undefined) out += '';
      else out += esc(v);
    }
  });
  return raw(out);
}
const fmtMin = (m) => { if (m == null) return ''; const s = m < 0 ? '-' : ''; m = Math.abs(Math.round(m)); return `${s}${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
const parseHm = (s) => { const m = /^(\d{1,2}):?(\d{2})$/.exec(String(s).trim()); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
const WD = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
const WD3 = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const monthLabel = (m) => `${MONTHS[Number(m.slice(5)) - 1]} de ${m.slice(0, 4)}`;
const ddmm = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
const ddmmyyyy = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
const MARKS = { folga: 'Folga', falta: 'Falta', atestado: 'Atestado', ferias: 'Férias', abono: 'Abono', licenca: 'Licença' };
const KIND_SHORT = { entrada: 'Entrada', intervalo_inicio: 'Saída p/ intervalo', intervalo_fim: 'Volta do intervalo', saida: 'Saída' };
const BTN_LABEL = { entrada: 'Registrar entrada', intervalo_inicio: 'Sair para o intervalo', intervalo_fim: 'Voltar do intervalo', saida: 'Encerrar o dia' };
const STATUS = { pending: 'Pendente', approved: 'Aprovado', rejected: 'Recusado' };
const shiftMonth = (m, n) => { const [y, mo] = m.split('-').map(Number); const d = new Date(Date.UTC(y, mo - 1 + n, 1)); return d.toISOString().slice(0, 7); };
const fmtDateTime = (ts) => new Date(ts).toLocaleString('pt-BR', { timeZone: S.tz, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const fmtHm = (ts) => new Date(ts).toLocaleTimeString('pt-BR', { timeZone: S.tz, hour: '2-digit', minute: '2-digit' });

function toast(msg, err = false) {
  const t = $('#toast'); t.textContent = msg; t.className = err ? 'show err' : 'show';
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.className = ''; }, 3500);
}

async function api(method, url, body) {
  const r = await fetch(url, {
    method, credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-Ponto': '1' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try { data = await r.json(); } catch { /* sem corpo */ }
  if (r.status === 401 && url !== '/api/login') { S.user = null; render(); throw new Error('Sessão expirada'); }
  if (!r.ok) { const e = new Error((data && data.error) || `Erro ${r.status}`); e.status = r.status; throw e; }
  return data;
}

// ---------- estado ----------
const S = { user: null, tab: null, clockOffset: 0, tz: 'America/Fortaleza', month: null, empId: null, me: null };
const QKEY = 'ponto_fila_offline';
const queue = () => JSON.parse(localStorage.getItem(QKEY) || '[]');
const setQueue = (q) => localStorage.setItem(QKEY, JSON.stringify(q));
const serverNow = () => Date.now() + S.clockOffset;

async function boot() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  try {
    const me = await api('GET', '/api/me');
    S.me = me; S.user = me.user; S.tz = me.tz; S.clockOffset = me.now - Date.now();
    S.month = me.today.slice(0, 7);
  } catch (e) {
    S.bootError = /administrador/.test(e.message) ? e.message : null;
    if (!navigator.onLine || /Failed to fetch|NetworkError/i.test(e.message)) {
      const cached = JSON.parse(localStorage.getItem('ponto_me') || 'null');
      if (cached) { S.me = cached; S.user = cached.user; S.tz = cached.tz; S.month = new Date().toISOString().slice(0, 7); S.offline = true; }
    }
  }
  if (S.me) localStorage.setItem('ponto_me', JSON.stringify(S.me));
  render();
  flushQueue();
}
window.addEventListener('online', () => { flushQueue(); });

// ---------- render principal ----------
function render() {
  const app = $('#app');
  if (!S.user) { app.innerHTML = loginView().s; return; }
  const tabs = S.user.role === 'employer'
    ? [['hoje', 'Hoje'], ['espelho', 'Espelho'], ['pedidos', 'Pedidos'], ['feriados', 'Feriados'], ['equipe', 'Empregadas'], ['docs', 'Documentos'], ['historico', 'Histórico'], ['conta', 'Conta']]
    : [['ponto', 'Ponto'], ['espelho', 'Meu espelho'], ['ajustes', 'Ajustes'], ['docs', 'Documentos'], ['conta', 'Conta']];
  if (!S.tab || !tabs.some((t) => t[0] === S.tab)) S.tab = tabs[0][0];
  app.innerHTML = html`
    <header class="top">
      <div class="brand">Ponto Doméstico<small>${S.user.name}</small></div>
      ${S.user.role === 'employer' ? html`<button class="link" data-action="logout">Sair</button>` : ''}
    </header>
    <nav class="tabs">${tabs.map(([k, l]) => html`<button data-tab="${k}" class="${S.tab === k ? 'on' : ''}">${l}<span class="badge" id="badge-${k}"></span></button>`)}</nav>
    <main id="view"><p class="loading">Carregando…</p></main>`.s;
  loadTab();
}
async function loadTab() {
  const v = $('#view');
  try {
    const fn = VIEWS[S.tab];
    v.innerHTML = (await fn()).s;
    if (S.tab === 'ponto') startClock();
  } catch (e) { v.innerHTML = html`<p class="error">${e.message}</p>`.s; }
  if (S.user && S.user.role === 'employer') refreshBadge();
}
async function refreshBadge() {
  try { const r = await api('GET', '/api/requests?status=pending'); const b = $('#badge-pedidos'); if (b) b.textContent = r.length ? r.length : ''; } catch { /* ignora */ }
}

// ---------- login ----------
function loginView() {
  const pinInput = (name, label) => html`<label>${label}<input name="${name}" type="password" inputmode="numeric" pattern="[0-9]{4,6}" minlength="4" maxlength="6" autocomplete="off" required></label>`;
  return html`
  <div class="login">
    <h1>Ponto Doméstico</h1>
    ${S.bootError ? html`<p class="warn">${S.bootError}</p>` : ''}
    <form data-form="pair" class="card">
      <h3>Ativar este celular</h3>
      <p class="muted small">Peça o código ao empregador. Ele vale 10 minutos e só pode ser usado uma vez.</p>
      <label>Código<input name="code" autocapitalize="characters" autocomplete="off" placeholder="XXXX-XXXX" required></label>
      ${pinInput('pin', 'Crie um PIN de 4 a 6 números (só você vai saber)')}
      ${pinInput('pin2', 'Repita o PIN')}
      <button class="primary big" type="submit">Ativar</button>
    </form>
    <details class="card"><summary>Sou o empregador</summary>
      <form data-form="login">
        <label>Usuário<input name="username" autocomplete="username" autocapitalize="none" required></label>
        <label>Senha<input name="password" type="password" autocomplete="current-password" required></label>
        <button class="primary big" type="submit">Entrar</button>
      </form>
    </details>
  </div>`;
}
// ---------- biometria (WebAuthn) ----------
const b64u = (buf) => { let b = ''; for (const x of new Uint8Array(buf)) b += String.fromCharCode(x); return btoa(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const fromB64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
const bioOn = () => !!(S.me && S.me.employee && S.me.employee.bio_cred_id);
async function bioAvailable() {
  try { return !!(window.PublicKeyCredential && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()); } catch { return false; }
}
async function challengeFor(purpose, fields) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${purpose}|${fields.map((x) => String(x ?? '')).join('|')}`)));
}
async function bioSign(purpose, fields) {
  const cred = await navigator.credentials.get({ publicKey: {
    challenge: await challengeFor(purpose, fields),
    allowCredentials: [{ type: 'public-key', id: fromB64u(S.me.employee.bio_cred_id) }],
    userVerification: 'required', timeout: 60000,
  } });
  const r = cred.response;
  return { credId: b64u(cred.rawId), authenticatorData: b64u(r.authenticatorData), clientDataJSON: b64u(r.clientDataJSON), signature: b64u(r.signature) };
}
// assina com a digital quando ela está ativa e o PIN ficou em branco
async function signIfBio(body, purpose, fields) {
  if (body.pin || !bioOn()) return body;
  try { body.bio = await bioSign(purpose, fields); } catch { throw new Error('Digital não confirmada. Tente de novo ou digite o PIN.'); }
  return body;
}
async function enableBio(pin) {
  const nonce = newId();
  const e = S.me.employee;
  const cred = await navigator.credentials.create({ publicKey: {
    challenge: await challengeFor('reg', [nonce]),
    rp: { name: 'Ponto Doméstico' },
    user: { id: new TextEncoder().encode(`emp-${e.id}-${nonce.slice(0, 8)}`), name: e.name, displayName: e.name },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' },
    attestation: 'none', timeout: 60000,
  } });
  const r = cred.response;
  const pub = r.getPublicKey ? r.getPublicKey() : null;
  if (!pub) throw new Error('Este navegador não permite usar a digital aqui. Atualize o Chrome.');
  await api('POST', '/api/my/biometric', { pin, nonce, credId: b64u(cred.rawId), publicKey: b64u(pub), alg: r.getPublicKeyAlgorithm(), clientDataJSON: b64u(r.clientDataJSON) });
}

const needPin = () => S.user && S.user.role === 'employee' && S.me && S.me.employee && S.me.employee.require_pin;
const pinField = () => {
  if (!needPin()) return '';
  if (bioOn()) return html`<details class="pin-alt"><summary>Usar o PIN em vez da digital</summary><label>Seu PIN<input name="pin" type="password" inputmode="numeric" maxlength="6" autocomplete="off"></label></details>`;
  return html`<label>Seu PIN<input name="pin" type="password" inputmode="numeric" maxlength="6" autocomplete="off" required></label>`;
};

// ---------- empregada: ponto ----------
let clockTimer = null;
function startClock() {
  clearInterval(clockTimer);
  const tick = () => {
    const el = $('#clock'); if (!el) { clearInterval(clockTimer); return; }
    const d = new Date(serverNow());
    el.textContent = d.toLocaleTimeString('pt-BR', { timeZone: S.tz });
    $('#clock-date').textContent = d.toLocaleDateString('pt-BR', { timeZone: S.tz, weekday: 'long', day: 'numeric', month: 'long' });
  };
  tick(); clockTimer = setInterval(tick, 1000);
}
async function viewPonto() {
  let today = null;
  try { today = await api('GET', '/api/my/today'); } catch (e) { if (!/fetch|Network/i.test(e.message)) throw e; }
  const q = queue();
  let next = today ? today.next : (S.me.next || ['entrada']);
  if (q.length) next = guessNextFromQueue(q, next);
  S.next = next;
  const punches = today ? today.punches : [];
  return html`
  <section class="punch">
    <div id="clock" class="clock">--:--:--</div>
    <div id="clock-date" class="clock-date"></div>
    ${!today ? html`<p class="warn">Sem conexão com o servidor. A marcação fica guardada no celular e é enviada depois.</p>` : ''}
    <div class="punch-buttons">
      ${next.map((k) => html`<button class="primary huge ${k === 'saida' ? 'danger' : ''}" data-action="punch" data-kind="${k}">${BTN_LABEL[k]}</button>`)}
    </div>
    <div id="confirm"></div>
    ${q.length ? html`<p class="warn">${q.length} marcação(ões) aguardando envio. <button class="link" data-action="flush">Tentar agora</button></p>` : ''}
    <div class="card">
      <h3>Marcações de ${today ? ddmmyyyy(today.work_date) : 'hoje'}</h3>
      ${punches.length || q.length ? html`<ul class="plist">
        ${punches.map((p) => html`<li><b>${p.hm}</b> ${KIND_SHORT[p.kind]} ${p.source !== 'app' ? html`<span class="tag">${p.source === 'offline' ? 'offline' : 'ajuste'}</span>` : ''}</li>`)}
        ${q.map((p) => html`<li class="pending"><b>${fmtHm(p.clientTs)}</b> ${KIND_SHORT[p.kind]} <span class="tag">não enviada</span></li>`)}
      </ul>` : html`<p class="muted">Nenhuma marcação ainda.</p>`}
    </div>
  </section>`;
}
function guessNextFromQueue(q, fallback) {
  const last = q[q.length - 1].kind;
  return { entrada: ['intervalo_inicio', 'saida'], intervalo_inicio: ['intervalo_fim'], intervalo_fim: ['intervalo_inicio', 'saida'], saida: ['entrada'] }[last] || fallback;
}
function askPunch(kind) {
  const at = fmtHm(serverNow());
  $('#confirm').innerHTML = html`<form class="card confirm" data-form="punch" data-kind="${kind}">
    <p>Confirmar <b>${KIND_SHORT[kind].toLowerCase()}</b> às <b>${at}</b>?</p>
    ${pinField()}
    <div class="row"><button class="primary" type="submit">${needPin() && bioOn() ? 'Confirmar com a digital' : 'Confirmar'}</button><button type="button" data-action="punch-cancel">Cancelar</button></div>
  </form>`.s;
  const pin = $('#confirm input[name=pin]'); if (pin && !bioOn()) pin.focus();
}
// Sem rede, ou servidor fora do ar (502-504 e 52x do Cloudflare durante atualização/reinício).
const isOffline = (e) => /fetch|Network|Load failed/i.test(e.message) || (e.status >= 502 && e.status <= 504) || (e.status >= 520 && e.status <= 530);
async function doPunch(kind, pin) {
  const item = { clientId: newId(), kind, clientTs: Math.round(serverNow()), pin: pin || undefined };
  if (needPin()) {
    try { await signIfBio(item, 'punch', [item.clientId, kind, item.clientTs]); } catch (e) { toast(e.message, true); return; }
  }
  try {
    const r = await api('POST', '/api/punch', { kind, clientId: item.clientId, clientTs: item.clientTs, pin: item.pin, bio: item.bio });
    $('#confirm').innerHTML = '';
    toast(`${KIND_SHORT[kind]} registrada às ${r.hm}`);
  } catch (e) {
    if (isOffline(e)) {
      setQueue([...queue(), item]);
      toast('Sem conexão: marcação guardada no celular, será enviada depois');
    } else { toast(e.message, true); return; } // PIN errado: mantém o formulário aberto
  }
  loadTab();
}
async function flushQueue() {
  const q = queue(); if (!q.length || !S.user || S.user.role !== 'employee') return;
  const rest = [];
  for (const p of q) {
    try { await api('POST', '/api/punch', { kind: p.kind, clientId: p.clientId, clientTs: p.clientTs, offline: true, pin: p.pin, bio: p.bio }); }
    catch (e) { if (isOffline(e)) rest.push(p); else toast(`Marcação offline recusada: ${e.message}`, true); }
  }
  setQueue(rest);
  if (rest.length < q.length) { toast('Marcações offline enviadas'); if (S.tab === 'ponto') loadTab(); }
}

// ---------- espelho (compartilhado) ----------
const HOL_DEC = { dobro: 'pago em dobro', compensado: 'compensado' };
const money = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
function holidayChoice(d, editable) {
  if (!editable || !d.holiday || !(d.worked > 0)) return '';
  const opt = (k, l) => html`<button class="chip ${d.holiday.decision === k ? 'on' : ''}" data-action="hol-dec" data-date="${d.date}" data-dec="${k}">${l}</button>`;
  return html`<span class="holdec">${opt('dobro', 'Pago em dobro')}${opt('compensado', 'Compensado')}</span>`;
}
function dayLabel(d) {
  const bits = [];
  if (d.holiday) bits.push(`Feriado: ${d.holiday.name}${d.holiday.decision ? ` (${HOL_DEC[d.holiday.decision]})` : ''}`);
  if (d.mark) bits.push(MARKS[d.mark.type] + (d.mark.minutes ? ` (${fmtMin(d.mark.minutes)} abonadas)` : '') + (d.mark.note ? `: ${d.mark.note}` : ''));
  return bits.join(' · ');
}
function punchCell(p, editable) {
  if (!p) return html`<td class="t">--:--</td>`;
  const mark = p.source === 'ajuste' ? '*' : p.source === 'offline' ? '°' : p.source === 'importado' ? 'ⁱ' : '';
  const dayShift = p.date !== p.work_date ? '+1' : '';
  return html`<td class="t ${p.source}">${editable ? html`<button class="cell" data-action="edit-punch" data-id="${p.id}">${p.hm}${dayShift}${mark}</button>` : html`${p.hm}${dayShift}${mark}`}</td>`;
}
function espelhoTable(M, { editable = false } = {}) {
  const maxPairs = Math.max(2, ...M.days.map((d) => Math.ceil((d.punches || []).length / 2)));
  const head = [];
  for (let i = 0; i < maxPairs; i++) head.push(i === 0 ? 'Entrada' : i === 1 ? 'Volta' : 'Entrada', i === 0 && maxPairs > 1 ? 'Saída int.' : 'Saída');
  const t = M.totals;
  return html`
  <div class="table-wrap"><table class="espelho">
    <thead><tr><th>Dia</th>${head.map((h) => html`<th>${h}</th>`)}<th>Trab.</th><th>Prev.</th><th>Saldo</th><th>100%</th><th>Not.</th></tr></thead>
    <tbody>${M.days.map((d) => {
      const ps = d.punches || [];
      const cells = []; for (let i = 0; i < maxPairs * 2; i++) cells.push(punchCell(ps[i], editable));
      const lbl = dayLabel(d);
      const cls = [d.future ? 'future' : '', d.inProgress ? 'today' : '', d.holiday ? 'hol' : '', d.mark ? 'mk' : '', d.isDsr || d.weekday === 6 ? 'we' : '', d.alerts && d.alerts.length ? 'al' : ''].join(' ');
      return html`<tr class="${cls}">
        <td class="d">${editable ? html`<button class="cell" data-action="day" data-date="${d.date}">${d.date.slice(8)} ${WD3[d.weekday]}</button>` : html`${d.date.slice(8)} ${WD3[d.weekday]}`}</td>
        ${cells}
        ${d.inProgress ? html`<td colspan="3" class="muted">em andamento</td>` : html`<td>${d.future ? '' : fmtMin(d.worked)}</td><td>${d.future ? '' : fmtMin(d.expected)}</td>
        <td class="${d.saldo > 0 ? 'pos' : d.saldo < 0 ? 'neg' : ''}">${d.future ? '' : fmtMin(d.saldo)}</td>`}
        <td>${d.he100 ? fmtMin(d.he100) : ''}</td><td>${d.night ? fmtMin(d.night + d.nightBonus) : ''}</td>
      </tr>${lbl || (d.alerts && d.alerts.length) ? html`<tr class="note ${cls}"><td></td><td colspan="${maxPairs * 2 + 5}">${lbl ? html`<span class="lbl">${lbl}</span>` : ''}${holidayChoice(d, editable)}${(d.alerts || []).map((a) => html`<span class="alert">⚠ ${a}</span>`)}</td></tr>` : ''}`;
    })}</tbody>
  </table></div>
  <div class="totals card">
    <h3>Resumo de ${monthLabel(M.month)}</h3>
    <dl>
      <dt>Horas trabalhadas</dt><dd>${fmtMin(t.worked)}</dd>
      <dt>Horas previstas</dt><dd>${fmtMin(t.expected)}</dd>
      <dt>Saldo do banco no mês</dt><dd class="${t.saldo >= 0 ? 'pos' : 'neg'}">${fmtMin(t.saldo)}</dd>
      <dt><b>Horas extras a 50%</b></dt><dd><b>${fmtMin(t.he50)}</b></dd>
      <dt><b>Horas a 100% (repouso e feriado)</b></dt><dd><b>${fmtMin(t.he100)}</b></dd>
      <dt>Horas noturnas (reduzidas, adicional 20%)</dt><dd>${fmtMin(t.nightReduced)}</dd>
      <dt>Intervalo não concedido (indenizar a 50%)</dt><dd>${fmtMin(t.suppressed)}</dd>
      ${t.negativeBalance < 0 ? html`<dt>Saldo negativo</dt><dd>${fmtMin(t.negativeBalance)} ${t.negativePolicy === 'descontar' ? '(descontado)' : '(desconsiderado)'}</dd>` : ''}
      ${t.abonado ? html`<dt>Horas abonadas (atestado, férias, afastamento)</dt><dd>${fmtMin(t.abonado)}</dd>` : ''}
      <dt>Faltas</dt><dd>${t.faltas}</dd>
      ${t.holidaysPending ? html`<dt class="neg">Feriados trabalhados sem decisão</dt><dd class="neg">${t.holidaysPending}</dd>` : ''}
    </dl>
    ${t.holidaysPending ? html`<p class="warn small">Escolha "pago em dobro" ou "compensado" em cada feriado trabalhado. Enquanto isso, as horas desses dias ficam fora dos totais e o mês não pode ser fechado.</p>` : ''}
    <p class="muted small">* lançada por ajuste · ° registrada sem internet · ⁱ importada do Doméstica App · +1 após a meia-noite. Saldo = trabalhado − previsto, compensado dentro do mês.</p>
  </div>
  ${M.values ? valuesBox(M.values) : ''}
  ${M.voided && M.voided.length ? html`<details class="card"><summary>Marcações anuladas (${M.voided.length})</summary><ul class="plist small">
    ${M.voided.map((p) => html`<li>${ddmm(p.work_date)} ${p.hm} ${KIND_SHORT[p.kind]}: ${p.void_reason}</li>`)}</ul></details>` : ''}`;
}
function valuesBox(v) {
  return html`<div class="totals card values">
    <h3>Valores do mês</h3>
    <dl>
      <dt>Salário · divisor ${v.divisor}</dt><dd>${money(v.salary)}</dd>
      <dt>Salário-hora</dt><dd>${money(v.hourly)}</dd>
      <dt>Horas extras (${v.pct}%)</dt><dd>${money(v.he50)}</dd>
      <dt>Reflexo no DSR (÷ ${v.workdays} dias úteis × ${v.rest} domingos e feriados)</dt><dd>${money(v.dsr)}</dd>
      <dt>Repouso e feriado trabalhados (dobro)</dt><dd>${money(v.he100)}</dd>
      ${v.night ? html`<dt>Adicional noturno (20%)</dt><dd>${money(v.night)}</dd>` : ''}
      ${v.interval ? html`<dt>Intervalo não concedido (+50%)</dt><dd>${money(v.interval)}</dd>` : ''}
      ${v.discount ? html`<dt>Desconto de saldo negativo</dt><dd class="neg">−${money(v.discount)}</dd>` : ''}
      <dt><b>Total a acrescentar ao salário</b></dt><dd><b>${money(v.total)}</b></dd>
    </dl>
    <p class="muted small">Reflexo no DSR calculado sobre as extras a ${v.pct}%. Valores de conferência; o recibo oficial é o do eSocial.</p>
  </div>`;
}
function closureBox(M, role) {
  const cs = (M.closures || []).filter((c) => !c.reopened_at);
  const c = cs[cs.length - 1];
  if (!c) return role === 'employer' ? html`<p class="muted">Mês em aberto.</p>` : html`<p class="muted">O espelho deste mês ainda não foi fechado.</p>`;
  const ack = c.ack_status ? html`<p>Empregada <b>${c.ack_status === 'aceito' ? 'concordou' : 'contestou'}</b> em ${fmtDateTime(c.ack_at)}${c.ack_comment ? html`: “${c.ack_comment}”` : ''}.</p>` : html`<p>Aguardando a confirmação da empregada.</p>`;
  return html`<div class="card closed"><p><b>Mês fechado</b> em ${fmtDateTime(c.closed_at)} (versão ${c.version}). Código de verificação: <code>${c.hash.slice(0, 16)}</code></p>${ack}
    ${role === 'employee' && !c.ack_status ? html`<form data-form="ack" data-id="${c.id}">
      <label>Comentário (obrigatório se discordar)<textarea name="comment" rows="2"></textarea></label>
      ${pinField()}
      <div class="row"><button class="primary" name="accept" value="1" type="submit">Concordo com o espelho</button><button name="accept" value="0" type="submit">Discordo</button></div>
    </form>` : ''}
    ${role === 'employer' ? html`<button data-action="reopen" data-id="${c.id}">Reabrir mês</button>` : ''}
  </div>`;
}
function monthPicker() {
  return html`<div class="row month"><button data-action="month" data-d="-1">‹</button><b>${monthLabel(S.month)}</b><button data-action="month" data-d="1">›</button></div>`;
}
function printHeader(M) {
  const sch = M.employee.schedule.map((m, i) => (m ? `${WD3[i]} ${fmtMin(m)}` : null)).filter(Boolean).join(', ');
  return html`<div class="print-only print-head">
    <h2>Espelho de ponto: ${monthLabel(M.month)}</h2>
    <p>Empregador(a): ${M.employer.name || '________________'} · Empregada: <b>${M.employee.name}</b>${M.employee.role_title ? ` (${M.employee.role_title})` : ''}</p>
    <p>Jornada contratual: ${sch} · Repouso semanal: ${WD[M.employee.dsr_weekday]}</p>
  </div>`;
}
function printFooter(M) {
  const c = (M.closures || []).filter((x) => !x.reopened_at).pop();
  return html`<div class="print-only print-foot">
    <p>Gerado em ${fmtDateTime(M.generated_at)}${c ? ` · fechamento v${c.version} · verificação ${c.hash.slice(0, 16)}` : ' · mês em aberto'}${c && c.ack_status ? ` · ${c.ack_status === 'aceito' ? 'confirmado' : 'contestado'} pela empregada em ${fmtDateTime(c.ack_at)}` : ''}</p>
    <div class="sign"><span>${M.employer.city ? `${M.employer.city}, ` : ''}____/____/______</span></div>
    <div class="sign two"><span>Empregador(a)</span><span>Empregada</span></div>
  </div>`;
}

// ---------- empregada: espelho e ajustes ----------
async function viewMeuEspelho() {
  const M = await api('GET', `/api/my/month?m=${S.month}`);
  S.M = M;
  return html`${monthPicker()}${printHeader(M)}${closureBox(M, 'employee')}${espelhoTable(M)}${printFooter(M)}
    <div class="row no-print"><button data-action="print">Imprimir / salvar PDF</button></div>`;
}
async function viewAjustes() {
  const reqs = await api('GET', '/api/my/requests');
  const today = S.me.today;
  return html`
  <form class="card" data-form="request">
    <h3>Pedir ajuste</h3>
    <label>O que aconteceu?<select name="action" data-action="req-action">
      <option value="add">Esqueci de bater uma marcação</option>
      <option value="void">Bati uma marcação por engano</option>
    </select></label>
    <label>Dia<input type="date" name="work_date" value="${today}" max="${today}" required data-action="req-date"></label>
    <div id="req-add">
      <label>Qual marcação<select name="kind">${Object.entries(KIND_SHORT).map(([k, l]) => html`<option value="${k}">${l}</option>`)}</select></label>
      <label>Horário<input type="time" name="hm"></label>
      <label class="check"><input type="checkbox" name="next_day"> Foi depois da meia-noite (dia seguinte)</label>
    </div>
    <div id="req-void" hidden><label>Qual marcação anular<select name="punch_id"></select></label></div>
    <label>Motivo<textarea name="reason" rows="2" required></textarea></label>
    ${pinField()}
    <button class="primary" type="submit">Enviar pedido</button>
  </form>
  <div class="card"><h3>Meus pedidos</h3>
    ${reqs.length ? html`<ul class="plist">${reqs.map((r) => html`<li>${ddmm(r.work_date)} ${r.action === 'void' ? 'anular marcação' : `${KIND_SHORT[r.kind]} ${r.hm}`}: <span class="tag ${r.status}">${STATUS[r.status]}</span>${r.decision_note ? html` <i>${r.decision_note}</i>` : ''}</li>`)}</ul>` : html`<p class="muted">Nenhum pedido.</p>`}
  </div>`;
}
async function fillVoidOptions() {
  const f = $('form[data-form="request"]'); if (!f) return;
  const date = f.work_date.value; if (!date) return;
  const M = await api('GET', `/api/my/month?m=${date.slice(0, 7)}`);
  const d = M.days.find((x) => x.date === date);
  f.punch_id.innerHTML = (d && d.punches.length ? d.punches.map((p) => html`<option value="${p.id}">${p.hm} ${KIND_SHORT[p.kind]}</option>`).join('') : '<option value="">Nenhuma marcação neste dia</option>');
}

// ---------- empregador ----------
async function viewHoje() {
  const st = await api('GET', '/api/status');
  if (!st.length) return html`<div class="card"><p>Nenhuma empregada cadastrada ainda.</p><button class="primary" data-tab="equipe">Cadastrar empregada</button></div>`;
  return html`${st.map((e) => {
    const state = !e.last || e.next.includes('entrada') ? ['fora', 'Fora do expediente'] : e.next.includes('intervalo_fim') ? ['intervalo', 'Em intervalo'] : ['trabalhando', 'Trabalhando'];
    // horários de ontem: se o turno já terminou, ela ainda não começou hoje; se não terminou, é um turno que passou da meia-noite
    const yesterday = e.day && e.date && e.day < e.date && e.today.length;
    if (yesterday && state[0] === 'fora') state[1] = 'Ainda não começou hoje';
    const list = html`<ul class="plist inline ${yesterday && state[0] === 'fora' ? 'old' : ''}">${e.today.map((p) => html`<li><b>${p.hm}</b> ${KIND_SHORT[p.kind]}</li>`)}</ul>`;
    return html`<div class="card emp">
      <div class="row between"><h3>${e.name}</h3><span class="state ${state[0]}">${state[1]}</span></div>
      ${!e.today.length ? html`<p class="muted">Sem marcações hoje.${e.last ? ` Última: ${fmtDateTime(e.last.ts)}` : ''}</p>`
        : yesterday ? html`<p class="muted small day-tag">${state[0] === 'fora' ? `Último expediente: ontem, ${ddmm(e.day)}` : `Turno começou ontem, ${ddmm(e.day)}`}</p>${list}`
        : list}
      <button class="link" data-action="open-espelho" data-id="${e.id}">Ver espelho</button>
    </div>`;
  })}`;
}
async function viewEspelhoPatrao() {
  const emps = (await api('GET', '/api/employees')).filter((e) => e.active);
  if (!emps.length) return html`<p class="muted">Cadastre uma empregada primeiro.</p>`;
  if (!S.empId || !emps.some((e) => e.id === S.empId)) S.empId = emps[0].id;
  const M = await api('GET', `/api/month?employee=${S.empId}&m=${S.month}`);
  S.M = M;
  const closed = (M.closures || []).some((c) => !c.reopened_at);
  return html`
  <div class="row no-print"><select data-action="pick-emp">${emps.map((e) => html`<option value="${e.id}" ${e.id === S.empId ? raw('selected') : ''}>${e.name}</option>`)}</select></div>
  ${monthPicker()}${printHeader(M)}
  <div class="no-print">${closureBox(M, 'employer')}</div>
  ${!closed ? html`<p class="muted small no-print">Toque no dia para lançar ocorrência ou marcação; toque num horário para corrigir ou anular.</p>` : ''}
  <div id="day-panel"></div>
  ${espelhoTable(M, { editable: !closed })}
  ${await absencesCard(S.empId)}
  ${printFooter(M)}
  <div class="row no-print">
    <button data-action="print">Imprimir / salvar PDF</button>
    ${!closed ? html`<button class="primary" data-action="close-month">Fechar mês e enviar para a empregada</button>` : ''}
  </div>`;
}
// Férias, atestados e afastamentos: lançar por período e ver o que já está lançado (sem precisar tocar dia a dia)
const ABS_TYPES = { ferias: 'Férias', atestado: 'Atestado', licenca: 'Licença / afastamento', abono: 'Abono', folga: 'Folga' };
async function absencesCard(empId) {
  const list = await api('GET', `/api/absences?employee=${empId}`);
  const today = S.me.today;
  return html`<details class="card no-print absences" ${list.some((p) => p.until >= today) ? raw('open') : ''}>
    <summary><b>Férias, atestados e afastamentos</b></summary>
    <p class="muted small">Os dias lançados aqui não contam como previstos: as horas não trabalhadas não descontam do banco. Para abonar só parte de um dia, use "Horas abonadas".</p>
    <form data-form="mark">
      <div class="row wrap">
        <select name="type">${Object.entries(ABS_TYPES).map(([k, l]) => html`<option value="${k}">${l}</option>`)}</select>
        <label>de <input type="date" name="date" value="${today}" required></label>
        <label>até <input type="date" name="until" value="${today}" required></label>
      </div>
      <label>Horas abonadas <input type="time" name="minutes"> <span class="muted small">em branco = dia todo</span></label>
      <input name="note" placeholder="Observação (opcional)">
      <button class="primary" type="submit">Lançar</button>
    </form>
    ${list.length ? html`<ul class="plist">${list.map((p) => html`<li class="row between"><span><b>${MARKS[p.type]}</b> ${p.days > 1 ? `${ddmmyyyy(p.date)} a ${ddmmyyyy(p.until)} (${p.days} dias)` : ddmmyyyy(p.date)}${p.minutes ? ` · ${fmtMin(p.minutes)} abonadas` : ''}${p.note ? html` · <span class="muted">${p.note}</span>` : ''}</span>
      <button class="link" data-action="remove-period" data-type="${p.type}" data-date="${p.date}" data-until="${p.until}">remover</button></li>`)}</ul>` : html`<p class="muted small">Nada lançado nos últimos 60 dias.</p>`}
  </details>`;
}
function dayPanel(date) {
  const d = S.M.days.find((x) => x.date === date);
  return html`<div class="card panel">
    <div class="row between"><h3>${WD[d.weekday]}, ${ddmmyyyy(date)}</h3><button class="link" data-action="close-panel">Fechar</button></div>
    ${d.mark ? html`<p>Ocorrência: <b>${MARKS[d.mark.type]}</b>${d.mark.note ? ` (${d.mark.note})` : ''} <button class="link" data-action="remove-mark" data-id="${d.mark.id}">remover</button></p>` : ''}
    <form data-form="add-punch" data-date="${date}">
      <h4>Lançar marcação</h4>
      <div class="row wrap">
        <select name="kind">${Object.entries(KIND_SHORT).map(([k, l]) => html`<option value="${k}">${l}</option>`)}</select>
        <input type="time" name="hm" required>
        <label class="check"><input type="checkbox" name="next_day"> dia seguinte</label>
      </div>
      <input name="reason" placeholder="Motivo (fica registrado)" required>
      <button class="primary" type="submit">Lançar</button>
    </form>
    <form data-form="mark" data-date="${date}">
      <h4>Ocorrência</h4>
      <div class="row wrap">
        <select name="type">${Object.entries(MARKS).map(([k, l]) => html`<option value="${k}">${l}</option>`)}</select>
        <label>até <input type="date" name="until" value="${date}" min="${date}"></label>
      </div>
      <label>Horas abonadas <input type="time" name="minutes"> <span class="muted small">em branco = dia todo; só para um dia (ex.: atestado de 2 h)</span></label>
      <input name="note" placeholder="Observação (opcional)">
      <button type="submit">Lançar ocorrência</button>
    </form>
  </div>`;
}
function punchPanel(id) {
  let p = null; for (const d of S.M.days) { p = (d.punches || []).find((x) => x.id === id); if (p) break; }
  if (!p) return html``;
  return html`<div class="card panel">
    <div class="row between"><h3>${KIND_SHORT[p.kind]} de ${ddmmyyyy(p.work_date)} às ${p.hm}</h3><button class="link" data-action="close-panel">Fechar</button></div>
    <p class="small muted">Origem: ${p.source}${p.created_by_name ? `, por ${p.created_by_name}` : ''}; recebida em ${fmtDateTime(p.received_at)}${p.reason ? `. Motivo: ${p.reason}` : ''}</p>
    <form data-form="fix-punch" data-id="${p.id}" data-date="${p.work_date}">
      <h4>Corrigir horário</h4>
      <div class="row wrap"><select name="kind">${Object.entries(KIND_SHORT).map(([k, l]) => html`<option value="${k}" ${k === p.kind ? raw('selected') : ''}>${l}</option>`)}</select>
      <input type="time" name="hm" value="${p.hm}" required><label class="check"><input type="checkbox" name="next_day" ${p.date !== p.work_date ? raw('checked') : ''}> dia seguinte</label></div>
      <input name="reason" placeholder="Motivo da correção" required>
      <div class="row"><button class="primary" type="submit">Corrigir</button><button type="button" class="danger" data-action="void-punch" data-id="${p.id}">Anular</button></div>
    </form>
    <p class="small muted">A marcação original nunca é apagada: fica no histórico como anulada.</p>
  </div>`;
}
async function viewPedidos() {
  const reqs = await api('GET', '/api/requests?status=all');
  const pend = reqs.filter((r) => r.status === 'pending');
  const done = reqs.filter((r) => r.status !== 'pending').slice(0, 30);
  const item = (r) => html`<li class="${r.status}">
    <b>${r.employee_name}</b> · ${ddmmyyyy(r.work_date)} · ${r.action === 'void' ? `anular ${KIND_SHORT[r.punch_kind] || ''} das ${r.punch_hm || ''}` : `incluir ${KIND_SHORT[r.kind]} às ${r.hm}${r.next_day ? ' (dia seguinte)' : ''}`}
    <div class="muted">Motivo: ${r.reason}</div>
    ${r.status === 'pending' ? html`<div class="row"><input placeholder="Observação (opcional)" data-note="${r.id}"><button class="primary" data-action="decide" data-id="${r.id}" data-ok="1">Aprovar</button><button data-action="decide" data-id="${r.id}" data-ok="0">Recusar</button></div>` : html`<span class="tag ${r.status}">${STATUS[r.status]}</span> ${r.decision_note || ''}`}
  </li>`;
  return html`<div class="card"><h3>Pendentes</h3>${pend.length ? html`<ul class="reqs">${pend.map(item)}</ul>` : html`<p class="muted">Nenhum pedido pendente.</p>`}</div>
    ${done.length ? html`<div class="card"><h3>Decididos</h3><ul class="reqs">${done.map(item)}</ul></div>` : ''}`;
}
async function viewFeriados() {
  const y = Number(S.month.slice(0, 4));
  const H = await api('GET', `/api/holidays?y=${y}`);
  return html`
  <div class="row month"><button data-action="year" data-d="-1">‹</button><b>${y}</b><button data-action="year" data-d="1">›</button></div>
  <div class="card"><h3>Feriados de ${y}</h3><ul class="plist">
    ${H.effective.map((h) => html`<li><b>${ddmm(h.date)}</b> ${WD3[new Date(h.date + 'T12:00:00Z').getUTCDay()]} · ${h.name} <span class="tag">${h.national ? 'nacional' : h.recurring ? 'todo ano' : 'só este ano'}</span></li>`)}
  </ul></div>
  <form class="card" data-form="holiday">
    <h3>Adicionar feriado estadual ou municipal</h3>
    <label>Data<input type="date" name="date" required></label>
    <label>Nome<input name="name" required placeholder="Ex.: Data Magna do Ceará"></label>
    <label class="check"><input type="checkbox" name="recurring" checked> Repete todo ano na mesma data</label>
    <label class="check"><input type="checkbox" name="ignore"> Não é feriado para nós (anula um nacional na mesma data)</label>
    <p class="muted small">Se ela trabalhar no feriado, você escolhe no espelho, antes de fechar o mês, se foi pago em dobro ou compensado.</p>
    <button class="primary" type="submit">Adicionar</button>
  </form>
  ${H.custom.length ? html`<div class="card"><h3>Cadastrados por você</h3><ul class="plist">${H.custom.map((h) => html`<li>${h.date ? ddmmyyyy(h.date) : `${h.md.slice(3)}/${h.md.slice(0, 2)} (todo ano)`} · ${h.name}${h.treatment === 'ignorar' ? ' · anula o nacional' : ''} <button class="link" data-action="del-holiday" data-id="${h.id}">remover</button></li>`)}</ul></div>` : ''}`;
}
function scheduleInputs(s) {
  return html`<div class="sched">${WD.map((w, i) => html`<label>${WD3[i]}<input name="d${i}" value="${s ? fmtMin(s[i]) : '00:00'}" inputmode="numeric" placeholder="08:00"></label>`)}</div>`;
}
async function viewEquipe() {
  const emps = await api('GET', '/api/employees');
  const editing = S.editEmp ? emps.find((e) => e.id === S.editEmp) : null;
  const e = editing || { schedule: [0, 504, 504, 504, 504, 504, 0], dsr_weekday: 0, min_interval: 60, max_interval: 120, night_reduction: 1, live_in: 0, active: 1, require_pin: 1, devices: [] };
  const weekly = (s) => fmtMin(s.reduce((a, b) => a + b, 0));
  return html`
  <div class="card"><h3>Empregadas</h3>${emps.length ? html`<ul class="plist">${emps.map((x) => html`<li>${x.active ? '' : html`<span class="tag">inativa</span> `}<b>${x.name}</b> ${x.role_title ? `(${x.role_title})` : ''} · ${weekly(x.schedule)} semanais · ${x.devices.length ? 'celular ativado' : html`<span class="tag pending">sem celular</span>`} <button class="link" data-action="edit-emp" data-id="${x.id}">editar</button></li>`)}</ul>` : html`<p class="muted">Nenhuma ainda.</p>`}</div>
  <form class="card" data-form="emp" data-id="${editing ? editing.id : ''}">
    <h3>${editing ? `Editar ${editing.name}` : 'Nova empregada'}</h3>
    <label>Nome<input name="name" value="${e.name || ''}" required></label>
    <label>Função<input name="role_title" value="${e.role_title || ''}" placeholder="Babá, cozinheira…"></label>
    <label>Nome completo, como no eSocial (para separar o recibo)<input name="full_name" value="${e.full_name || ''}"></label>
    <label>Admissão<input type="date" name="admission" value="${e.admission || ''}"></label>
    <div class="row wrap">
      <label>Salário (R$)<input name="salary" inputmode="decimal" value="${e.salary_cents != null ? (e.salary_cents / 100).toFixed(2).replace('.', ',') : ''}" placeholder="1.518,00"></label>
      <label>Divisor<input type="number" name="divisor" value="${e.divisor || 210}" min="100" max="240"></label>
      <label>Adicional de hora extra (%)<input type="number" name="he_pct" value="${e.he_pct || 50}" min="50" max="200"></label>
    </div>
    <fieldset><legend>Horas previstas por dia (HH:MM)</legend>${scheduleInputs(e.schedule)}<p class="muted small">Total semanal atual: ${weekly(e.schedule)}. Coloque 00:00 nos dias de folga.</p></fieldset>
    <label>Repouso semanal remunerado<select name="dsr_weekday">${WD.map((w, i) => html`<option value="${i}" ${i === e.dsr_weekday ? raw('selected') : ''}>${w}</option>`)}</select></label>
    <label>Intervalo mínimo (min)<input type="number" name="min_interval" value="${e.min_interval}" min="0" max="120"></label>
    <label>Intervalo máximo para alerta (min)<input type="number" name="max_interval" value="${e.max_interval}" min="30" max="480"></label>
    <label class="check"><input type="checkbox" name="live_in" ${e.live_in ? raw('checked') : ''}> Dorme no emprego</label>
    <label class="check"><input type="checkbox" name="night_reduction" ${e.night_reduction ? raw('checked') : ''}> Aplicar hora noturna reduzida (52min30s)</label>
    <label class="check"><input type="checkbox" name="require_pin" ${e.require_pin ? raw('checked') : ''}> Pedir o PIN dela a cada batida</label>
    ${editing ? html`<label class="check"><input type="checkbox" name="active" ${e.active ? raw('checked') : ''}> Ativa</label>` : ''}
    <div class="row"><button class="primary" type="submit">Salvar</button>${editing ? html`<button type="button" data-action="cancel-edit">Cancelar</button>` : ''}</div>
  </form>
  ${editing ? devicesBox(editing) : ''}`;
}
function devicesBox(e) {
  return html`<div class="card"><h3>Celular de ${e.name}</h3>
    ${e.devices.length ? html`<ul class="plist">${e.devices.map((d) => html`<li>Ativado em ${fmtDateTime(d.created_at)} · ${d.bio_at ? 'digital ativa' : 'só PIN'} · último uso ${d.last_used_at ? fmtDateTime(d.last_used_at) : '—'}
      <div class="muted small">${d.user_agent || ''}</div>
      ${d.locked_until ? html`<div class="warn small">Bloqueado por PIN errado até ${fmtDateTime(d.locked_until)} <button class="link" data-action="unlock-dev" data-id="${d.id}">desbloquear</button></div>` : d.pin_fails ? html`<div class="muted small">${d.pin_fails} erro(s) de PIN recentes</div>` : ''}
      <button class="link" data-action="revoke-dev" data-id="${d.id}">desativar este celular</button></li>`)}</ul>` : html`<p class="muted">Nenhum celular ativado.</p>`}
    <div id="pair-code"></div>
    <button class="primary" data-action="pair" data-id="${e.id}">${e.devices.length ? 'Gerar código para trocar de celular' : 'Gerar código de ativação'}</button>
    <p class="muted small">O código vale 10 minutos e só funciona uma vez. Ao ativar um celular novo, o anterior é desativado. Você não fica sabendo o PIN dela.</p>
  </div>`;
}
async function viewHistorico() {
  const rows = await api('GET', '/api/audit');
  const A = { marcacao: 'Marcação', marcacao_anulada: 'Marcação anulada', pedido_ajuste: 'Pedido de ajuste', pedido_aprovado: 'Pedido aprovado', pedido_recusado: 'Pedido recusado', ocorrencia_lancada: 'Ocorrência', ocorrencia_removida: 'Ocorrência removida', mes_fechado: 'Mês fechado', mes_reaberto: 'Mês reaberto', espelho_aceito: 'Espelho aceito', espelho_contestado: 'Espelho contestado', login: 'Login', login_falhou: 'Login falhou', empregada_criada: 'Empregada criada', empregada_alterada: 'Cadastro alterado', senha_redefinida: 'Senha redefinida', troca_senha: 'Troca de senha', feriado_criado: 'Feriado criado', feriado_removido: 'Feriado removido', configuracao: 'Configuração', documento_salvo: 'Documento salvo', documento_aberto: 'Documento aberto pela empregada' };
  return html`<div class="card"><h3>Histórico (últimos 300 eventos)</h3><ul class="plist small audit">${rows.map((r) => html`<li><b>${fmtDateTime(r.at)}</b> · ${A[r.action] || r.action} · ${r.user_name || '—'}${r.ip ? ` · ${r.ip}` : ''}<details><summary>detalhes</summary><code>${r.detail || ''}</code></details></li>`)}</ul></div>`;
}
async function viewConta() {
  if (S.user.role === 'employee') S.bioAvail = await bioAvailable();
  const s = S.user.role === 'employer' ? await api('GET', '/api/settings') : null;
  return html`
  ${s ? html`<form class="card" data-form="settings"><h3>Configurações</h3>
    <label>Nome do empregador (sai no espelho)<input name="employer_name" value="${s.employer_name}"></label>
    <label>Cidade<input name="city" value="${s.city}"></label>
    <label>Saldo negativo no fim do mês<select name="negative_policy">
      <option value="desconsiderar" ${s.negative_policy === 'desconsiderar' ? raw('selected') : ''}>Desconsiderar (não desconta nem acumula)</option>
      <option value="descontar" ${s.negative_policy === 'descontar' ? raw('selected') : ''}>Descontar</option>
    </select></label>
    <button class="primary" type="submit">Salvar</button></form>` : ''}
  ${s ? html`<form class="card" data-form="password"><h3>Trocar minha senha</h3>
    <label>Senha atual<input type="password" name="current" required autocomplete="current-password"></label>
    <label>Nova senha (mínimo 10 caracteres)<input type="password" name="password" required minlength="10" autocomplete="new-password"></label>
    <button type="submit">Trocar</button></form>` : html`<form class="card" data-form="pin"><h3>Trocar meu PIN</h3>
    <label>PIN atual<input type="password" name="pin" inputmode="numeric" maxlength="6" required></label>
    <label>PIN novo (4 a 6 números)<input type="password" name="new_pin" inputmode="numeric" pattern="[0-9]{4,6}" maxlength="6" required></label>
    <label>Repita o PIN novo<input type="password" name="new_pin2" inputmode="numeric" maxlength="6" required></label>
    <button type="submit">Trocar PIN</button></form>
    <form class="card" data-form="bio"><h3>Digital</h3>
      ${bioOn() ? html`<p>A digital está <b>ativada</b> neste celular. Ao bater o ponto, basta encostar o dedo.</p>` : html`<p class="muted">${S.bioAvail ? 'Use a digital (ou o desbloqueio do celular) em vez de digitar o PIN.' : 'Este celular ou navegador não oferece digital para o app. Continue usando o PIN.'}</p>`}
      ${bioOn() || S.bioAvail ? html`<label>Seu PIN (para confirmar)<input type="password" name="pin" inputmode="numeric" maxlength="6" required></label>
      <button class="${bioOn() ? '' : 'primary'}" type="submit" name="op" value="${bioOn() ? 'off' : 'on'}">${bioOn() ? 'Desativar a digital' : 'Ativar a digital'}</button>` : ''}
    </form>`}
  <p class="muted small">Para instalar no celular: abra este endereço no Chrome e toque em ⋮ › Adicionar à tela inicial (no iPhone, Compartilhar › Adicionar à Tela de Início).</p>`;
}

// ---------- documentos (empregador) ----------
const fileB64 = (file) => new Promise((ok, err) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.onerror = () => err(new Error('Não consegui ler o arquivo')); r.readAsDataURL(file); });
const PIX_KINDS = [['salario', 'Salário'], ['ferias', 'Férias'], ['13-1', '13º (1ª parcela)'], ['13-2', '13º (2ª parcela)'], ['rescisao', 'Rescisão'], ['adiantamento', 'Adiantamento'], ['outro', 'Outro']];
const fmtSize = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`);
async function viewMyDocs() {
  const files = await api('GET', '/api/my/docs');
  return html`<div class="card"><h3>Meus documentos</h3>
    <p class="muted small">Recibos do eSocial e comprovantes de pagamento.</p>
    ${files.length ? html`<ul class="plist small">${files.map((f) => html`<li><a href="/api/my/docs/download?path=${encodeURIComponent(f.path)}" target="_blank" rel="noopener">${f.path.split('/').slice(1).join(' / ')}</a> <span class="muted">${fmtSize(f.size)}</span></li>`)}</ul>` : html`<p class="muted">Nenhum documento ainda.</p>`}
  </div>`;
}
async function viewDocs() {
  const emps = (await api('GET', '/api/employees')).filter((e) => e.active);
  if (!emps.length) return html`<p class="muted">Cadastre uma empregada primeiro.</p>`;
  if (!S.docEmp || !emps.some((e) => e.id === S.docEmp)) S.docEmp = emps[0].id;
  const files = await api('GET', `/api/docs/list?employee=${S.docEmp}`);
  const prev = shiftMonth(S.me.today.slice(0, 7), -1);
  const empOpts = (sel) => emps.map((e) => html`<option value="${e.id}" ${e.id === sel ? raw('selected') : ''}>${e.name}</option>`);
  return html`
  <form class="card" data-form="esocial">
    <h3>Recibo do eSocial</h3>
    <p class="muted small">Mande o PDF do mês com todas as empregadas. O app separa a via de cada uma e salva na pasta dela.</p>
    <input type="file" name="file" accept="application/pdf,.pdf" required>
    <button class="primary" type="submit">Ler recibo</button>
    <div id="esocial-preview"></div>
  </form>
  <form class="card" data-form="pix">
    <h3>Comprovante de pagamento (Pix)</h3>
    <div class="row wrap">
      <label>Empregada<select name="employee_id">${empOpts(S.docEmp)}</select></label>
      <label>Tipo<select name="kind" data-action="pix-kind">${PIX_KINDS.map(([k, l]) => html`<option value="${k}">${l}</option>`)}</select></label>
      <label>Competência<input type="month" name="month" value="${prev}" required></label>
    </div>
    <label id="pix-label" hidden>Descrição<input name="label" placeholder="Ex.: reembolso"></label>
    <input type="file" name="file" accept="application/pdf,image/*" multiple required>
    <button class="primary" type="submit">Salvar comprovante</button>
    <p class="muted small">O arquivo é salvo como "Pix salário AAAA-MM Nome".</p>
  </form>
  <div class="card">
    <div class="row between"><h3>Arquivos</h3><select data-action="doc-emp">${empOpts(S.docEmp)}</select></div>
    ${files.length ? html`<ul class="plist small">${files.map((f) => html`<li><a href="/api/docs/download?path=${encodeURIComponent(f.path)}" target="_blank" rel="noopener">${f.path.split('/').slice(1).join(' / ')}</a> <span class="muted">${fmtSize(f.size)}</span></li>`)}</ul>` : html`<p class="muted">Nenhum arquivo ainda.</p>`}
  </div>
  <details class="card"><summary>Importar marcações do Doméstica App (temporário)</summary>
    <form data-form="domestica">
      <p class="muted small">Mande o espelho em PDF de uma empregada. Só entram os dias que ainda não têm marcação no app novo; elas ficam marcadas com ⁱ.</p>
      <div class="row wrap">
        <label>Empregada<select name="employee_id">${empOpts(S.docEmp)}</select></label>
        <label>Mês do espelho<input type="month" name="month" value="${S.me.today.slice(0, 7)}" required></label>
      </div>
      <input type="file" name="file" accept="application/pdf,.pdf" required>
      <button class="primary" type="submit">Ler espelho</button>
    </form>
    <div id="dom-preview"></div>
  </details>`;
}
function esocialPreview(r) {
  return html`<div class="preview">
    <p>${r.pages} páginas · ${r.items.length} via(s) de empregada · ${r.employer_pages} via(s) do empregador ignoradas${r.unknown_pages.length ? html` · <span class="neg">páginas não reconhecidas: ${r.unknown_pages.join(', ')}</span>` : ''}</p>
    ${r.items.length ? html`<table class="mini"><thead><tr><th>Nome no recibo</th><th>Competência</th><th>Págs.</th><th>Salvar na pasta de</th></tr></thead><tbody>
      ${r.items.map((it) => html`<tr><td>${it.name}</td><td>${it.kind === '13' ? `13º salário ${it.month.slice(0, 4)}` : it.month ? monthLabel(it.month) : html`<span class="neg">não achei</span>`}</td><td>${it.pages.join(', ')}</td>
        <td><select data-esocial-item="${it.index}"><option value="">não salvar</option>${r.employees.map((e) => html`<option value="${e.id}" ${e.id === it.employee_id ? raw('selected') : ''}>${e.name}</option>`)}</select></td></tr>`)}
    </tbody></table>
    <button class="primary" type="button" data-action="esocial-save" data-id="${r.upload_id}">Salvar nas pastas</button>` : html`<p class="neg">Não encontrei nenhuma via de empregada neste PDF.</p>`}
  </div>`;
}
function domesticaPreviewView(r, empId, month) {
  const ok = r.days.filter((d) => !d.skip);
  return html`<div class="preview">
    <p><b>${ok.length}</b> dia(s) a importar, ${r.days.length - ok.length} pulado(s).</p>
    <table class="mini"><thead><tr><th>Dia</th><th>Marcações</th><th></th></tr></thead><tbody>
      ${r.days.map((d) => html`<tr class="${d.skip ? 'muted' : ''}"><td>${ddmm(d.date)}</td><td>${d.punches.map((p) => `${p.hm}${p.next_day ? '+1' : ''}`).join(' · ')}</td><td>${d.skip ? `pula: ${d.skip}` : 'importa'}</td></tr>`)}
    </tbody></table>
    ${r.problems.length ? html`<p class="warn small">Linhas para conferir:<br>${r.problems.map((p) => html`${p.day}: ${p.motivo}<br>`)}</p>` : ''}
    ${ok.length ? html`<button class="primary" type="button" data-action="dom-save" data-id="${r.upload_id}" data-emp="${empId}" data-month="${month}">Importar ${ok.length} dia(s)</button>` : ''}
  </div>`;
}

const VIEWS = { docs: () => (S.user.role === 'employer' ? viewDocs() : viewMyDocs()), ponto: viewPonto, espelho: () => (S.user.role === 'employer' ? viewEspelhoPatrao() : viewMeuEspelho()), ajustes: viewAjustes, hoje: viewHoje, pedidos: viewPedidos, feriados: viewFeriados, equipe: viewEquipe, historico: viewHistorico, conta: viewConta };

// ---------- eventos ----------
document.addEventListener('click', async (ev) => {
  const t = ev.target.closest('[data-tab],[data-action]');
  if (!t) return;
  if (t.dataset.tab && !t.dataset.action) { S.tab = t.dataset.tab; S.editEmp = null; render(); return; }
  const a = t.dataset.action;
  try {
    if (a === 'logout') { await api('POST', '/api/logout', {}).catch(() => {}); S.user = null; localStorage.removeItem('ponto_me'); render(); }
    else if (a === 'punch') askPunch(t.dataset.kind);
    else if (a === 'punch-cancel') $('#confirm').innerHTML = '';
    else if (a === 'flush') await flushQueue();
    else if (a === 'month') { S.month = shiftMonth(S.month, Number(t.dataset.d)); loadTab(); }
    else if (a === 'year') { S.month = shiftMonth(S.month, 12 * Number(t.dataset.d)); loadTab(); }
    else if (a === 'print') window.print();
    else if (a === 'remove-period') {
      if (!confirm(`Remover ${MARKS[t.dataset.type]} de ${ddmmyyyy(t.dataset.date)} a ${ddmmyyyy(t.dataset.until)}?`)) return;
      await api('POST', '/api/marks/remove-range', { employee_id: S.empId, type: t.dataset.type, date: t.dataset.date, until: t.dataset.until }); toast('Removido'); loadTab();
    }
    else if (a === 'open-espelho') { S.empId = Number(t.dataset.id); S.tab = 'espelho'; render(); }
    else if (a === 'day') { $('#day-panel').innerHTML = dayPanel(t.dataset.date).s; $('#day-panel').scrollIntoView({ behavior: 'smooth' }); }
    else if (a === 'edit-punch') { $('#day-panel').innerHTML = punchPanel(Number(t.dataset.id)).s; $('#day-panel').scrollIntoView({ behavior: 'smooth' }); }
    else if (a === 'close-panel') $('#day-panel').innerHTML = '';
    else if (a === 'void-punch') {
      const f = t.closest('form'); const reason = f.reason.value.trim();
      if (reason.length < 3) { toast('Informe o motivo antes de anular', true); f.reason.focus(); return; }
      await api('POST', `/api/punches/${t.dataset.id}/void`, { reason }); toast('Marcação anulada'); loadTab();
    }
    else if (a === 'remove-mark') { await api('POST', `/api/marks/${t.dataset.id}/remove`, {}); toast('Ocorrência removida'); loadTab(); }
    else if (a === 'close-month') {
      if (!t.dataset.armed) { t.dataset.armed = '1'; t.textContent = 'Toque de novo para confirmar o fechamento'; return; }
      const r = await api('POST', '/api/close', { employee_id: S.empId, month: S.month }); toast(r.pdf ? 'Mês fechado. PDF salvo em Documentos' : 'Mês fechado e enviado para a empregada'); loadTab();
    }
    else if (a === 'reopen') {
      const box = t.parentElement;
      if (!box.querySelector('[name=reopen_reason]')) { box.insertAdjacentHTML('beforeend', html`<input name="reopen_reason" placeholder="Motivo da reabertura"><button data-action="reopen" data-id="${t.dataset.id}" class="danger">Confirmar reabertura</button>`.s); return; }
      const reason = box.querySelector('[name=reopen_reason]').value;
      await api('POST', `/api/closures/${t.dataset.id}/reopen`, { reason }); toast('Mês reaberto'); loadTab();
    }
    else if (a === 'decide') {
      const note = ($(`[data-note="${t.dataset.id}"]`) || {}).value || '';
      await api('POST', `/api/requests/${t.dataset.id}/decide`, { approve: t.dataset.ok === '1', note }); toast('Pedido decidido'); loadTab();
    }
    else if (a === 'del-holiday') { await api('POST', `/api/holidays/${t.dataset.id}/remove`, {}); loadTab(); }
    else if (a === 'esocial-save') {
      const items = [...document.querySelectorAll('[data-esocial-item]')].map((sel) => ({ index: Number(sel.dataset.esocialItem), employee_id: sel.value ? Number(sel.value) : null })).filter((x) => x.employee_id);
      if (!items.length) { toast('Escolha ao menos uma empregada', true); return; }
      t.disabled = true;
      const r = await api('POST', '/api/docs/esocial/save', { upload_id: t.dataset.id, items });
      toast(`${r.saved.length} via(s) salva(s)`); loadTab();
    }
    else if (a === 'dom-save') {
      t.disabled = true;
      const r = await api('POST', '/api/import/domestica/save', { upload_id: t.dataset.id, employee_id: Number(t.dataset.emp), month: t.dataset.month });
      toast(`${r.punches} marcações importadas em ${r.days} dia(s)`); $('#dom-preview').innerHTML = '';
    }
    else if (a === 'hol-dec') {
      const d = S.M.days.find((x) => x.date === t.dataset.date);
      const dec = d && d.holiday && d.holiday.decision === t.dataset.dec ? null : t.dataset.dec; // tocar de novo desfaz
      await api('POST', '/api/holiday-decision', { employee_id: S.empId, date: t.dataset.date, decision: dec }); loadTab();
    }
    else if (a === 'pair') {
      const r = await api('POST', `/api/employees/${t.dataset.id}/pair`, {});
      $('#pair-code').innerHTML = html`<div class="paircode"><div class="code">${r.code}</div><div class="muted small">Válido até ${fmtHm(r.expires_at)}. No celular dela: abrir o endereço do ponto › Ativar este celular.</div></div>`.s;
    }
    else if (a === 'revoke-dev') {
      if (!t.dataset.armed) { t.dataset.armed = '1'; t.textContent = 'toque de novo para confirmar'; return; }
      await api('POST', `/api/devices/${t.dataset.id}/revoke`, {}); toast('Celular desativado'); loadTab();
    }
    else if (a === 'unlock-dev') { await api('POST', `/api/devices/${t.dataset.id}/unlock`, {}); toast('Desbloqueado'); loadTab(); }
    else if (a === 'edit-emp') { S.editEmp = Number(t.dataset.id); loadTab(); }
    else if (a === 'cancel-edit') { S.editEmp = null; loadTab(); }
  } catch (e) { toast(e.message, true); }
});
document.addEventListener('change', (ev) => {
  const t = ev.target;
  if (t.dataset.action === 'pick-emp') { S.empId = Number(t.value); loadTab(); }
  if (t.dataset.action === 'doc-emp') { S.docEmp = Number(t.value); loadTab(); }
  if (t.dataset.action === 'pix-kind') $('#pix-label').hidden = t.value !== 'outro';
  if (t.dataset.action === 'req-action' || (t.dataset.action === 'req-date' && t.form.action.value === 'void')) {
    const v = t.form.action.value === 'void';
    $('#req-add').hidden = v; $('#req-void').hidden = !v;
    if (v) fillVoidOptions().catch((e) => toast(e.message, true));
  }
});
document.addEventListener('submit', async (ev) => {
  const f = ev.target; const kind = f.dataset.form; if (!kind) return;
  ev.preventDefault();
  const fd = Object.fromEntries(new FormData(f).entries());
  const btn = ev.submitter; if (btn) btn.disabled = true;
  try {
    if (kind === 'login') {
      await api('POST', '/api/login', { username: fd.username, password: fd.password });
      S.tab = null; await boot(); return;
    }
    if (kind === 'pair') {
      if (fd.pin !== fd.pin2) throw new Error('Os dois PINs não são iguais');
      await api('POST', '/api/pair', { code: fd.code, pin: fd.pin });
      S.tab = null; await boot();
      if (await bioAvailable()) { S.tab = 'conta'; render(); toast('Celular ativado. Agora você pode ativar a digital.'); } else toast('Celular ativado');
      return;
    }
    if (kind === 'punch') { await doPunch(f.dataset.kind, fd.pin); return; }
    if (kind === 'pin') {
      if (fd.new_pin !== fd.new_pin2) throw new Error('Os dois PINs novos não são iguais');
      await api('POST', '/api/my/pin', { pin: fd.pin, new_pin: fd.new_pin }); toast('PIN trocado'); f.reset(); return;
    }
    if (kind === 'esocial') {
      const r = await api('POST', '/api/docs/esocial/preview', { file_b64: await fileB64(f.file.files[0]) });
      $('#esocial-preview').innerHTML = esocialPreview(r).s; return;
    }
    if (kind === 'pix') {
      const saved = [];
      for (const file of f.file.files) {
        const r = await api('POST', '/api/docs/upload', { employee_id: Number(fd.employee_id), kind: fd.kind, label: fd.label, month: fd.month, file_b64: await fileB64(file) });
        saved.push(r.saved);
      }
      toast(`${saved.length} comprovante(s) salvo(s)`); S.docEmp = Number(fd.employee_id); loadTab(); return;
    }
    if (kind === 'domestica') {
      const r = await api('POST', '/api/import/domestica/preview', { employee_id: Number(fd.employee_id), month: fd.month, file_b64: await fileB64(f.file.files[0]) });
      $('#dom-preview').innerHTML = domesticaPreviewView(r, Number(fd.employee_id), fd.month).s; return;
    }
    if (kind === 'bio') {
      if (btn && btn.value === 'off') { await api('POST', '/api/my/biometric/remove', { pin: fd.pin }); toast('Digital desativada'); }
      else { await enableBio(fd.pin); toast('Digital ativada'); }
      await boot(); return;
    }
    if (kind === 'request') {
      const body = { nonce: newId(), action: fd.action, work_date: fd.work_date, reason: fd.reason, pin: fd.pin || undefined };
      if (fd.action === 'void') body.punch_id = Number(fd.punch_id); else Object.assign(body, { kind: fd.kind, hm: fd.hm, next_day: !!fd.next_day });
      if (needPin()) await signIfBio(body, 'req', [body.nonce, body.action, body.work_date, body.hm, body.kind, body.punch_id, body.reason]);
      await api('POST', '/api/my/requests', body); toast('Pedido enviado'); loadTab();
    } else if (kind === 'ack') {
      const accept = btn && btn.value === '1';
      const body = { nonce: newId(), closure_id: Number(f.dataset.id), accept, comment: fd.comment || '', pin: fd.pin || undefined };
      if (needPin()) await signIfBio(body, 'ack', [body.nonce, body.closure_id, accept ? 1 : 0, body.comment]);
      await api('POST', '/api/my/ack', body); toast(accept ? 'Espelho confirmado' : 'Contestação enviada'); loadTab();
    } else if (kind === 'add-punch') {
      await api('POST', '/api/punches', { employee_id: S.empId, work_date: f.dataset.date, kind: fd.kind, hm: fd.hm, next_day: !!fd.next_day, reason: fd.reason }); toast('Marcação lançada'); loadTab();
    } else if (kind === 'fix-punch') {
      await api('POST', '/api/punches', { employee_id: S.empId, work_date: f.dataset.date, kind: fd.kind, hm: fd.hm, next_day: !!fd.next_day, reason: fd.reason, replaces_id: Number(f.dataset.id) }); toast('Marcação corrigida'); loadTab();
    } else if (kind === 'mark') {
      const minutes = fd.minutes ? parseHm(fd.minutes) : null;
      await api('POST', '/api/marks', { employee_id: S.empId, date: f.dataset.date || fd.date, until: fd.until || f.dataset.date || fd.date, type: fd.type, note: fd.note, minutes }); toast('Ocorrência lançada'); loadTab();
    } else if (kind === 'holiday') {
      await api('POST', '/api/holidays', { date: fd.date, name: fd.name, recurring: !!fd.recurring, ignore: !!fd.ignore }); toast('Feriado adicionado'); loadTab();
    } else if (kind === 'emp') {
      const schedule = []; for (let i = 0; i < 7; i++) { const m = parseHm(fd[`d${i}`] || '0:00'); if (m == null) throw new Error(`Horário inválido em ${WD[i]}`); schedule.push(m); }
      const body = { name: fd.name, role_title: fd.role_title, admission: fd.admission, schedule, dsr_weekday: Number(fd.dsr_weekday), min_interval: Number(fd.min_interval), max_interval: Number(fd.max_interval), live_in: !!fd.live_in, night_reduction: !!fd.night_reduction, require_pin: !!fd.require_pin, full_name: fd.full_name, salary: fd.salary, divisor: Number(fd.divisor), he_pct: Number(fd.he_pct) };
      if (f.dataset.id) { body.active = !!fd.active; await api('PUT', `/api/employees/${f.dataset.id}`, body); S.editEmp = null; }
      else { const r = await api('POST', '/api/employees', body); S.editEmp = r.id; } // abre a ficha para gerar o código do celular
      toast('Cadastro salvo'); loadTab();
    } else if (kind === 'settings') {
      await api('PUT', '/api/settings', fd); toast('Configurações salvas');
    } else if (kind === 'password') {
      await api('POST', '/api/me/password', fd); toast('Senha trocada'); f.reset();
    }
  } catch (e) { toast(e.message, true); } finally { if (btn) btn.disabled = false; }
});

boot();
