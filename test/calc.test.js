'use strict';
process.env.TZ_NAME = 'America/Fortaleza';
const test = require('node:test');
const assert = require('node:assert');
const C = require('../calc');

const emp = { schedule: [0, 480, 480, 480, 480, 360, 0], dsr_weekday: 0, min_interval: 60, max_interval: 120, night_reduction: 1 };
const P = (date, ...hms) => hms.map((hm, i) => ({ ts: C.fromLocal(date, hm), kind: ['entrada', 'intervalo_inicio', 'intervalo_fim', 'saida'][i % 4] }));

test('fuso: conversão ida e volta', () => {
  const ts = C.fromLocal('2026-12-03', '06:07');
  assert.equal(new Date(ts).toISOString(), '2026-12-03T09:07:00.000Z');
  assert.deepEqual([C.toLocal(ts).date, C.toLocal(ts).hm], ['2026-12-03', '06:07']);
});

test('Páscoa e feriados nacionais', () => {
  assert.equal(C.easter(2026), '2026-04-05');
  assert.equal(C.easter(2027), '2027-03-28');
  const h = C.nationalHolidays(2026).map((x) => x.date);
  assert.ok(h.includes('2026-04-03')); // Paixão
  assert.ok(h.includes('2026-11-20'));
  assert.equal(h.length, 10);
});

test('dia igual ao espelho do app atual (terça, saldo 05:14)', () => {
  const d = C.calcDay({ date: '2026-11-03', punches: P('2026-11-03', '06:07', '13:18', '14:02', '20:05'), emp });
  assert.equal(d.real, 794);
  assert.equal(C.fmtMin(d.saldo), '05:14');
  assert.equal(d.intervalTotal, 44);
  assert.equal(d.suppressed, 16);
  assert.ok(d.alerts.some((a) => a.includes('Jornada de 13:14')));
});

test('sexta 06:00–11:53, previsto 6h: saldo -00:07', () => {
  const d = C.calcDay({ date: '2026-11-06', punches: P('2026-11-06', '06:00', '11:53'), emp });
  assert.equal(C.fmtMin(d.saldo), '-00:07');
  assert.equal(d.suppressed, 15); // mais de 4h e até 6h: 15 min de intervalo
});

test('hora noturna reduzida', () => {
  const d = C.calcDay({ date: '2026-11-04', punches: P('2026-11-04', '14:00', '23:00').map((p, i) => ({ ...p, kind: i ? 'saida' : 'entrada' })), emp });
  assert.equal(d.night, 60);
  assert.equal(d.nightBonus, 9); // 60 / 52,5 * 60 = 68,57 -> 69
  assert.equal(d.worked, 549);
});

test('virada da meia-noite conta como noturno', () => {
  const punches = [{ ts: C.fromLocal('2026-11-04', '20:00'), kind: 'entrada' }, { ts: C.fromLocal('2026-11-05', '01:00'), kind: 'saida' }];
  const d = C.calcDay({ date: '2026-11-04', punches, emp });
  assert.equal(d.real, 300);
  assert.equal(d.night, 180);
});

test('domingo e feriado trabalhados vão para 100%; sábado vai para o banco', () => {
  const dom = C.calcDay({ date: '2026-11-08', punches: P('2026-11-08', '08:00', '12:00'), emp });
  assert.equal(dom.he100, 240); assert.equal(dom.saldo, 0);
  const sab = C.calcDay({ date: '2026-11-07', punches: P('2026-11-07', '08:00', '12:00'), emp });
  assert.equal(sab.he100, 0); assert.equal(sab.saldo, 240);
  const fer = C.calcDay({ date: '2026-11-20', punches: P('2026-11-20', '08:00', '12:00'), emp, holiday: { name: 'X', decision: 'dobro' } });
  assert.equal(fer.he100, 240); assert.equal(fer.expected, 0);
  // compensado: vira dia normal (previsto da sexta = 6h)
  const comp = C.calcDay({ date: '2026-11-20', punches: P('2026-11-20', '08:00', '12:00'), emp, holiday: { name: 'X', decision: 'compensado' } });
  assert.equal(comp.he100, 0); assert.equal(comp.saldo, 240 - 360);
  // sem decisão: pendente, fora dos totais
  const pend = C.calcDay({ date: '2026-11-20', punches: P('2026-11-20', '08:00', '12:00'), emp, holiday: { name: 'X' } });
  assert.ok(pend.holidayPending); assert.equal(pend.he100 + pend.saldo, 0);
  // feriado sem trabalho: não precisa de decisão
  assert.ok(!C.calcDay({ date: '2026-11-20', punches: [], emp, holiday: { name: 'X' } }).holidayPending);
});

test('ocorrências zeram o previsto, exceto falta', () => {
  assert.equal(C.calcDay({ date: '2026-11-03', punches: [], emp, mark: { type: 'atestado' } }).saldo, 0);
  assert.equal(C.calcDay({ date: '2026-11-03', punches: [], emp, mark: { type: 'falta' } }).saldo, -480);
});

test('interjornada abaixo de 11h gera alerta', () => {
  const d = C.calcDay({ date: '2026-11-04', punches: P('2026-11-04', '06:00', '10:00'), emp, prevLastOutTs: C.fromLocal('2026-11-03', '22:00') });
  assert.ok(d.alerts.some((a) => a.includes('Interjornada')));
});

test('mês: banco positivo vira extra 50%, negativo desconsiderado', () => {
  const byDate = {
    '2026-11-03': P('2026-11-03', '06:00', '12:00', '13:00', '17:00'), // +2h
    '2026-11-04': P('2026-11-04', '06:00', '12:00', '13:00', '15:00'), // 0
  };
  const m = C.calcMonth({ month: '2026-11', emp, punchesByDate: byDate, holidaysByDate: {}, marksByDate: {}, until: '2026-11-04' });
  assert.equal(m.totals.he50, 0); // dia 02 (seg) sem batida: -8h, então o mês fica negativo
  assert.equal(m.totals.saldo, 120 - 480);
  assert.equal(m.totals.discount, 0);
  const m2 = C.calcMonth({ month: '2026-11', emp: { ...emp, admission: '2026-11-03' }, punchesByDate: byDate, holidaysByDate: {}, marksByDate: {}, until: '2026-11-04' });
  assert.equal(m2.totals.he50, 120);
  const m3 = C.calcMonth({ month: '2026-11', emp, punchesByDate: byDate, holidaysByDate: {}, marksByDate: {}, until: '2026-11-04', negativePolicy: 'descontar' });
  assert.equal(m3.totals.discount, 360);
});

test('dia de hoje sem saída fica fora dos totais', () => {
  const byDate = { '2026-11-03': P('2026-11-03', '06:00') };
  const m = C.calcMonth({ month: '2026-11', emp: { ...emp, admission: '2026-11-03' }, punchesByDate: byDate, holidaysByDate: {}, marksByDate: {}, until: '2026-11-03' });
  assert.equal(m.totals.saldo, 0);
  assert.ok(m.days[2].inProgress);
  assert.deepEqual(m.days[2].alerts, []);
});

test('valores: divisor 210, extras a 50% e reflexo no DSR', () => {
  // novembro/2026: 30 dias, 5 domingos + feriados de 02/11 (seg), 15/11 (dom) e 20/11 (sex)
  const hol = { '2026-11-02': { name: 'Finados' }, '2026-11-15': { name: 'República' }, '2026-11-20': { name: 'Consciência Negra' } };
  const v = C.calcValues({ month: '2026-11', emp: { salary_cents: 210000, divisor: 210, he_pct: 50, dsr_weekday: 0 }, totals: { he50: 600, he100: 120, nightReduced: 0, suppressed: 0, discount: 0 }, holidaysByDate: hol });
  assert.equal(v.hourly, 10);
  assert.equal(v.rest, 7); assert.equal(v.workdays, 23); // 5 domingos + 2 feriados fora do domingo
  assert.equal(v.he50, 150);     // 10 h × 10 × 1,5
  assert.equal(v.he100, 40);     // 2 h × 10 × 2
  assert.equal(v.dsr, Math.round(150 / 23 * 7 * 100) / 100);
  // exemplo do pedido: mês de 30 dias com 4 repousos -> ÷ 26 × 4
  const v2 = C.calcValues({ month: '2026-09', emp: { salary_cents: 210000, divisor: 210, he_pct: 50, dsr_weekday: 3 }, totals: { he50: 600, he100: 0, nightReduced: 0, suppressed: 0, discount: 0 }, holidaysByDate: {} });
  assert.equal(v2.rest + v2.workdays, 30);
  assert.equal(v2.dsr, Math.round(150 / v2.workdays * v2.rest * 100) / 100);
  assert.equal(C.calcValues({ month: '2026-11', emp: {}, totals: {}, holidaysByDate: {} }), null);
});

test('feriado pago em dobro entra só na 100%, nunca na 50% (sem pagamento em duplicidade)', () => {
  const e = { ...emp, admission: '2026-11-19', salary_cents: 210000, divisor: 210, he_pct: 50 };
  const byDate = {
    '2026-11-19': P('2026-11-19', '08:00', '12:00', '13:00', '18:00'), // quinta: 1 h além das 8 h previstas
    '2026-11-20': P('2026-11-20', '08:00', '12:00'), // feriado trabalhado, decidido "em dobro"
  };
  const hol = { '2026-11-20': { name: 'Feriado', decision: 'dobro' } };
  const m = C.calcMonth({ month: '2026-11', emp: e, punchesByDate: byDate, holidaysByDate: hol, marksByDate: {}, until: '2026-11-20' });
  const fer = m.days.find((d) => d.date === '2026-11-20');
  assert.equal(fer.he100, 240); assert.equal(fer.saldo, 0); assert.equal(fer.expected, 0);
  assert.equal(m.totals.he100, 240);
  assert.equal(m.totals.he50, m.days.reduce((s, d) => s + (d.saldo || 0), 0)); // 50% vem só do saldo dos dias comuns
  assert.ok(m.totals.he50 < 240);
  // valores: hora = 2100/210 = 10; 100% = 4 h × 10 × 2 = 80; 50% = he50 × 10 × 1,5
  assert.equal(m.values.he100, 80);
  assert.equal(m.values.he50, Math.round((m.totals.he50 / 60) * 10 * 1.5 * 100) / 100);
  // compensado: as mesmas 4 h viram dia normal (saldo), e nada na 100%
  const m2 = C.calcMonth({ month: '2026-11', emp: e, punchesByDate: byDate, holidaysByDate: { '2026-11-20': { name: 'Feriado', decision: 'compensado' } }, marksByDate: {}, until: '2026-11-20' });
  assert.equal(m2.totals.he100, 0);
});

test('abono: dia todo zera o previsto; horas abonadas descontam só essa parte e não viram extra', () => {
  // quarta, previsto 8 h
  const todo = C.calcDay({ date: '2026-11-04', punches: [], emp, mark: { type: 'atestado' } });
  assert.equal(todo.expected, 0); assert.equal(todo.saldo, 0); assert.equal(todo.abonado, 480);
  // atestado de 2 h: trabalhou 6 h, saldo zero (antes: -2 h)
  const parte = C.calcDay({ date: '2026-11-04', punches: P('2026-11-04', '10:00', '13:00', '14:00', '17:00'), emp, mark: { type: 'atestado', minutes: 120 } });
  assert.equal(parte.expected, 360); assert.equal(parte.saldo, 0); assert.equal(parte.abonado, 120);
  // abono maior que o previsto não gera saldo positivo
  const maior = C.calcDay({ date: '2026-11-06', punches: [], emp, mark: { type: 'abono', minutes: 600 } });
  assert.equal(maior.expected, 0); assert.equal(maior.saldo, 0);
  // falta não abona
  const falta = C.calcDay({ date: '2026-11-04', punches: [], emp, mark: { type: 'falta' } });
  assert.equal(falta.saldo, -480); assert.equal(falta.abonado, 0);
  // férias no mês: total de horas abonadas
  const marks = {}; for (const d of ['2026-11-02', '2026-11-03', '2026-11-04']) marks[d] = { type: 'ferias' };
  const m = C.calcMonth({ month: '2026-11', emp: { ...emp, admission: '2026-11-01' }, punchesByDate: {}, holidaysByDate: {}, marksByDate: marks, until: '2026-11-05' });
  assert.equal(m.totals.abonado, 480 * 3); assert.equal(m.totals.expected, 0); assert.equal(m.totals.saldo, 0);
});
