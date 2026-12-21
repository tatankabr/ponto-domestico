'use strict';
const test = require('node:test');
const assert = require('node:assert');
const D = require('../docs');

const page = (via, nome, comp = 'Outubro/2026') => `                                     VIA DO ${via}

                    Competência                             ${comp}

EMPREGADOR:
 Nome:                                                       CPF:
 FULANO DE TAL EMPREGADOR                                           00000000000
EMPREGADO:
 Nome:                                     CPF:                         NIS:
 ${nome}                                      11111111111                 22222222222

          Demonstrativo dos Valores Devidos`;

test('eSocial: separa só a via do empregado, por nome e competência', () => {
  const parsed = D.parseEsocialPages([page('EMPREGADO', 'MARIA DA SILVA'), page('EMPREGADOR', 'MARIA DA SILVA'), page('EMPREGADO', 'JOSEFA SOUZA LIMA'), page('EMPREGADOR', 'JOSEFA SOUZA LIMA')]);
  assert.deepEqual(parsed.map((p) => p.via), ['empregado', 'empregador', 'empregado', 'empregador']);
  assert.equal(parsed[0].month, '2026-10');
  assert.equal(parsed[2].name, 'JOSEFA SOUZA LIMA');
  const g = D.groupEsocial(parsed);
  assert.deepEqual(g.map((x) => [x.name, x.pages]), [['MARIA DA SILVA', [1]], ['JOSEFA SOUZA LIMA', [3]]]);
});
test('eSocial: competência com mês acentuado e numérico', () => {
  assert.equal(D.monthFromText('Competência   Março/2027'), '2027-03');
  assert.equal(D.monthFromText('Competencia 12/2026'), '2026-12');
});
test('casa o nome do recibo com a empregada', () => {
  const emps = [{ id: 1, name: 'Maria', full_name: null }, { id: 2, name: 'Josefa', full_name: 'Josefa Souza Lima' }, { id: 3, name: 'Ana Maria', full_name: null }];
  assert.equal(D.matchEmployee('JOSEFA SOUZA LIMA', emps).id, 2);
  assert.equal(D.matchEmployee('MARIA DA SILVA', emps).id, 1);
  assert.equal(D.matchEmployee('ANA MARIA COSTA', emps), null); // ambíguo: Maria e Ana Maria
  assert.equal(D.matchEmployee('JOÃO NINGUÉM', emps), null);
});
test('nome de arquivo seguro', () => {
  assert.equal(D.safeName('Pix 13º 1ª parcela 2026-11 Maria/Silva?'), 'Pix 13º 1ª parcela 2026-11 Maria Silva');
});
test('espelho do Doméstica App', () => {
  const txt = [
    'Dia        Desconsiderado   Entrada  Início Intervalo  Fim Intervalo  Saída   Retorno  Fim do dia  Saldo do dia',
    '01 Domingo                   --:--    --:--   --:--   --:--   --:--   --:--   00:00',
    '03 Terça                     06:07    13:18   14:02   20:05   --:--   --:--   05:14',
    '06 Sexta                     06:00    --:--   --:--   11:53   --:--   --:--   -00:07',
    '10 Quarta                    18:00    22:00   22:30   01:30   --:--   --:--   02:00',
  ].join('\n');
  const r = D.parseDomestica(txt, '2026-12');
  assert.equal(r.days.length, 3);
  assert.deepEqual(r.days[0].punches.map((p) => `${p.kind}@${p.hm}`), ['entrada@06:07', 'intervalo_inicio@13:18', 'intervalo_fim@14:02', 'saida@20:05']);
  assert.deepEqual(r.days[1].punches.map((p) => p.kind), ['entrada', 'saida']);
  assert.equal(r.days[1].date, '2026-12-06');
  assert.deepEqual(r.days[2].punches.map((p) => p.next_day), [false, false, false, true]);
  assert.equal(r.problems.length, 0);
});
test('eSocial: recibo do 13º vai para dezembro, separado do mensal', () => {
  const parsed = D.parseEsocialPages([page('EMPREGADO', 'MARIA DA SILVA', 'Décimo Terceiro - 2026'), page('EMPREGADOR', 'MARIA DA SILVA', 'Décimo Terceiro - 2026'), page('EMPREGADO', 'MARIA DA SILVA', 'Dezembro/2026')]);
  assert.deepEqual(parsed.map((p) => [p.month, p.kind]), [['2026-12', '13'], ['2026-12', '13'], ['2026-12', 'mensal']]);
  assert.deepEqual(D.groupEsocial(parsed).map((g) => [g.kind, g.pages]), [['13', [1]], ['mensal', [3]]]);
});
