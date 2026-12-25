'use strict';
// Cálculo da jornada (LC 150/2015 + CLT subsidiária). Funções puras, sem banco.

const TZ = process.env.TZ_NAME || 'America/Fortaleza';

const fmtParts = new Intl.DateTimeFormat('en-CA', {
  timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

// ts (ms UTC) -> { date: 'YYYY-MM-DD', min: minutos desde a meia-noite local, hm: 'HH:MM' }
function toLocal(ts) {
  const p = {};
  for (const x of fmtParts.formatToParts(new Date(ts))) p[x.type] = x.value;
  const date = `${p.year}-${p.month}-${p.day}`;
  const h = Number(p.hour), m = Number(p.minute);
  return { date, min: h * 60 + m, hm: `${p.hour}:${p.minute}`, sec: Number(p.second) };
}

// data local + 'HH:MM' -> ts UTC (ms)
function fromLocal(date, hm) {
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = hm.split(':').map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const l = toLocal(guess);
  const [ly, lmo, ld] = l.date.split('-').map(Number);
  const asUtc = Date.UTC(ly, lmo - 1, ld, Math.floor(l.min / 60), l.min % 60);
  return guess - (asUtc - guess);
}

function todayLocal(now = Date.now()) { return toLocal(now).date; }

function addDays(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}
function weekday(date) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 = domingo
}
function daysBetween(a, b) {
  const [y1, m1, d1] = a.split('-').map(Number);
  const [y2, m2, d2] = b.split('-').map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
}
function monthDays(month) { // 'YYYY-MM'
  const [y, m] = month.split('-').map(Number);
  const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: n }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
}

// ---------- Feriados nacionais ----------
function easter(y) { // algoritmo de Meeus/Jones/Butcher
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}
function nationalHolidays(y) {
  const list = [
    [`${y}-01-01`, 'Confraternização Universal'],
    [addDays(easter(y), -2), 'Paixão de Cristo'],
    [`${y}-04-21`, 'Tiradentes'],
    [`${y}-05-01`, 'Dia do Trabalho'],
    [`${y}-09-07`, 'Independência do Brasil'],
    [`${y}-10-12`, 'Nossa Senhora Aparecida'],
    [`${y}-11-02`, 'Finados'],
    [`${y}-11-15`, 'Proclamação da República'],
    [`${y}-12-25`, 'Natal'],
  ];
  if (y >= 2024) list.push([`${y}-11-20`, 'Dia Nacional de Zumbi e da Consciência Negra']); // Lei 14.759/2023
  return list.map(([date, name]) => ({ date, name, national: true }));
}

// ---------- Cálculo do dia ----------
const NIGHT_START = 22 * 60, NIGHT_END = 5 * 60; // 22h às 5h
const ABSENCE_TYPES = { folga: 'Folga', atestado: 'Atestado', ferias: 'Férias', abono: 'Abono', licenca: 'Licença', falta: 'Falta', dsr: 'Repouso' };

function overlap(a1, a2, b1, b2) { return Math.max(0, Math.min(a2, b2) - Math.max(a1, b1)); }

// minutos noturnos (reais) num intervalo expresso em minutos relativos à meia-noite do dia de referência
function nightMinutes(start, end) {
  let n = 0;
  for (let k = -1; k <= 3; k++) {
    const base = k * 1440;
    n += overlap(start, end, base + NIGHT_START, base + 1440 + NIGHT_END);
  }
  return n;
}

// punches: [{ts, kind, ...}] válidos do dia de trabalho, em qualquer ordem
// emp: { schedule:[7], dsr_weekday, min_interval, max_interval, night_reduction }
// holiday: {name, decision?: 'dobro'|'compensado'} | null ; mark: {type, note} | null
function calcDay({ date, punches, emp, holiday, mark, prevLastOutTs }) {
  const wd = weekday(date);
  const sorted = [...punches].sort((a, b) => a.ts - b.ts);
  const baseTs = fromLocal(date, '00:00');
  const rel = (ts) => Math.round((ts - baseTs) / 60000);

  let expected = Number(emp.schedule[wd] || 0);
  const isDsr = wd === Number(emp.dsr_weekday ?? 0);
  // Feriado: sem trabalho, previsto zero. Trabalhado e "compensado" (folga dada em outro dia):
  // conta como dia normal. Trabalhado sem decisão: fica pendente e bloqueia o fechamento.
  if (holiday && holiday.decision !== 'compensado') expected = 0;
  // Ocorrência abona o dia (previsto zero). Com minutos (ex.: atestado de 2 h), abona só essa parte:
  // o resto do previsto continua valendo, e as horas abonadas não viram hora extra.
  const abonado = mark && mark.type !== 'falta' ? (mark.minutes > 0 ? Math.min(expected, Number(mark.minutes)) : expected) : 0;
  expected -= abonado;

  const pairs = [];
  for (let i = 0; i + 1 < sorted.length; i += 2) pairs.push([rel(sorted[i].ts), rel(sorted[i + 1].ts)]);
  const odd = sorted.length % 2 === 1;

  let real = 0, night = 0;
  for (const [a, b] of pairs) { real += b - a; night += nightMinutes(a, b); }
  const nightBonus = emp.night_reduction === 0 || emp.night_reduction === false ? 0 : Math.round(night * 60 / 52.5) - night;
  const worked = real + nightBonus;

  let intervalTotal = 0;
  for (let i = 1; i < pairs.length; i++) intervalTotal += pairs[i][0] - pairs[i - 1][1];

  const alerts = [];
  let suppressed = 0;
  if (odd) alerts.push('Marcação incompleta (número ímpar de batidas)');
  if (real > 360) {
    const min = Number(emp.min_interval ?? 60);
    if (intervalTotal < min) { suppressed = min - intervalTotal; alerts.push(`Intervalo de ${intervalTotal} min, abaixo de ${min} min`); }
  } else if (real > 240 && intervalTotal < 15) {
    suppressed = 15 - intervalTotal; alerts.push(`Intervalo de ${intervalTotal} min, abaixo de 15 min`);
  }
  const maxI = Number(emp.max_interval ?? 120);
  if (intervalTotal > maxI) alerts.push(`Intervalo de ${intervalTotal} min, acima de ${maxI} min`);
  if (prevLastOutTs && sorted.length) {
    const gap = Math.round((sorted[0].ts - prevLastOutTs) / 60000);
    if (gap < 660) alerts.push(`Interjornada de ${fmtMin(gap)}, abaixo de 11h`);
  }
  if (real > 600) alerts.push(`Jornada de ${fmtMin(real)}, acima de 10h`);
  if (!sorted.length && expected > 0 && !mark) alerts.push('Dia útil sem marcação');
  if (mark && mark.type === 'falta' && real > 0) alerts.push('Dia marcado como falta, mas há batidas');

  // 100%: feriado trabalhado e pago em dobro, ou trabalho no dia de repouso semanal
  let he100 = 0, saldo = 0, holidayPending = false;
  if (holiday && worked > 0 && !holiday.decision) { holidayPending = true; alerts.push('Feriado trabalhado: escolha "pago em dobro" ou "compensado"'); }
  else if ((holiday && holiday.decision === 'dobro') || (isDsr && !holiday && expected === 0)) he100 = worked;
  else saldo = worked - expected;

  return {
    date, weekday: wd, punches: sorted, pairs, odd,
    real, night, nightBonus, worked, expected, saldo, he100, intervalTotal, suppressed,
    holiday: holiday || null, mark: mark || null, abonado, isDsr, alerts, holidayPending,
    lastOutTs: !odd && sorted.length ? sorted[sorted.length - 1].ts : null,
  };
}

// Resumo mensal. Banco de horas dentro do mês: saldo positivo vira extra 50%;
// negativo é desconsiderado (padrão) ou descontado, conforme a configuração.
function calcMonth({ month, emp, punchesByDate, holidaysByDate, marksByDate, prevLastOutTs, negativePolicy = 'desconsiderar', until }) {
  const days = [];
  let last = prevLastOutTs || null;
  for (const date of monthDays(month)) {
    if (until && date > until) { days.push({ date, weekday: weekday(date), future: true, punches: [], alerts: [], holiday: holidaysByDate[date] || null, mark: marksByDate[date] || null }); continue; }
    if (emp.admission && date < emp.admission) { days.push({ date, weekday: weekday(date), future: true, punches: [], alerts: [], holiday: null, mark: null }); continue; }
    const d = calcDay({ date, punches: punchesByDate[date] || [], emp, holiday: holidaysByDate[date], mark: marksByDate[date], prevLastOutTs: last });
    if (d.lastOutTs) last = d.lastOutTs;
    // dia de hoje ainda sem saída: aparece no espelho, mas fica fora dos totais
    if (until && date === until && (d.odd || !d.punches.length)) {
      d.inProgress = true;
      d.alerts = d.alerts.filter((a) => !a.startsWith('Marcação incompleta') && a !== 'Dia útil sem marcação');
    }
    days.push(d);
  }
  const t = { real: 0, worked: 0, expected: 0, saldo: 0, he100: 0, night: 0, nightBonus: 0, suppressed: 0, positives: 0, negatives: 0, faltas: 0, abonado: 0, alerts: 0, holidaysPending: 0 };
  for (const d of days) {
    if (d.future || d.inProgress) continue;
    t.real += d.real; t.worked += d.worked; t.expected += d.expected; t.saldo += d.saldo; t.he100 += d.he100;
    t.night += d.night; t.nightBonus += d.nightBonus; t.suppressed += d.suppressed;
    if (d.saldo > 0) t.positives += d.saldo; else t.negatives += d.saldo;
    if (d.mark && d.mark.type === 'falta') t.faltas++;
    t.abonado += d.abonado || 0;
    t.alerts += d.alerts.length;
    if (d.holidayPending) t.holidaysPending++;
  }
  t.nightReduced = t.night + t.nightBonus; // horas noturnas já computadas como reduzidas (base do adicional de 20%)
  t.he50 = Math.max(0, t.saldo);
  t.negativeBalance = Math.min(0, t.saldo);
  t.discount = negativePolicy === 'descontar' ? -t.negativeBalance : 0;
  t.negativePolicy = negativePolicy;
  const values = calcValues({ month, emp, totals: t, holidaysByDate });
  return { month, days, totals: t, values };
}

// Valores em R$ (só quando o salário está cadastrado).
// Salário-hora = salário ÷ divisor (210 para 42 h semanais). Extras com o adicional do contrato (50% padrão).
// Reflexo no DSR = valor das extras a 50% ÷ dias úteis do mês × (dias de repouso + feriados do mês).
function calcValues({ month, emp, totals: t, holidaysByDate }) {
  const salary = Number(emp.salary_cents || 0) / 100;
  if (!salary) return null;
  const divisor = Number(emp.divisor || 210);
  const pct = Number(emp.he_pct ?? 50);
  const hourly = salary / divisor;
  const dsrWd = Number(emp.dsr_weekday ?? 0);
  let rest = 0;
  const days = monthDays(month);
  for (const d of days) if (weekday(d) === dsrWd || holidaysByDate[d]) rest++;
  const workdays = days.length - rest;
  const r2 = (x) => Math.round(x * 100) / 100;
  const he50 = r2((t.he50 / 60) * hourly * (1 + pct / 100));
  const he100 = r2((t.he100 / 60) * hourly * 2);
  const dsr = workdays > 0 ? r2((he50 / workdays) * rest) : 0;
  const night = r2((t.nightReduced / 60) * hourly * 0.2);
  const interval = r2((t.suppressed / 60) * hourly * 1.5);
  const discount = r2((t.discount / 60) * hourly);
  return { salary, divisor, pct, hourly: r2(hourly), workdays, rest, he50, he100, dsr, night, interval, discount,
    total: r2(he50 + he100 + dsr + night + interval - discount) };
}

function fmtMin(m) {
  const s = m < 0 ? '-' : '';
  m = Math.abs(Math.round(m));
  return `${s}${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

module.exports = { TZ, toLocal, fromLocal, todayLocal, addDays, weekday, daysBetween, monthDays, easter, nationalHolidays, calcDay, calcMonth, calcValues, nightMinutes, fmtMin, ABSENCE_TYPES };
