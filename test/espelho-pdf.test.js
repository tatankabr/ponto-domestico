'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ponto-pdf-'));
process.env.DOCS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ponto-pdf-docs-'));
const { get, run } = require('../db');
const C = require('../calc');
const { buildMonth, saveClosurePdf } = require('../server');
const { pdfStr } = require('../espelho-pdf');

const hasPoppler = (() => { try { execFileSync('pdftotext', ['-v'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const textOf = (f) => execFileSync('pdftotext', ['-layout', f, '-'], { encoding: 'utf8' });

const empId = Number(run('INSERT INTO employees(name, role_title, admission, created_at) VALUES(?,?,?,?)', 'Maria Teste', 'Babá', '2026-01-01', Date.now()).lastInsertRowid);
run("INSERT OR IGNORE INTO users(id, role, username, created_at) VALUES(1, 'employer', 'patrao', ?)", Date.now());
for (const [hm, kind] of [['08:00', 'entrada'], ['12:00', 'intervalo_inicio'], ['13:00', 'intervalo_fim'], ['18:30', 'saida']]) {
  run('INSERT INTO punches(employee_id, work_date, ts, kind, source, received_at, created_by) VALUES(?,?,?,?,?,?,1)', empId, '2026-11-03', C.fromLocal('2026-11-03', hm), kind, 'app', Date.now());
}
function close(version) {
  const snap = buildMonth(empId, '2026-11'); delete snap.closures;
  const json = JSON.stringify(snap);
  return Number(run('INSERT INTO closures(employee_id, month, version, snapshot, hash, closed_at) VALUES(?,?,?,?,?,?)', empId, '2026-11', version, json, crypto.createHash('sha256').update(json).digest('hex'), Date.now()).lastInsertRowid);
}

test('acentos e caracteres fora do WinAnsi viram texto PDF válido', () => {
  assert.equal(pdfStr('Sáb (x) ⁱ − “a”'), '(S\\341b \\(x\\) i - \\223a\\224)');
});

test('fechar o mês salva o PDF do espelho na pasta da empregada; resposta e reabertura atualizam o arquivo', () => {
  const id = close(1);
  const rel = saveClosurePdf(id);
  assert.equal(rel, 'Maria Teste/2026/11/Espelho de ponto 2026-11 Maria Teste.pdf');
  const f = path.join(process.env.DOCS_DIR, rel);
  assert.equal(fs.readFileSync(f).subarray(0, 5).toString(), '%PDF-');
  assert.equal(get('SELECT pdf_path FROM closures WHERE id = ?', id).pdf_path, rel);
  if (hasPoppler) {
    const t = textOf(f);
    assert.match(t, /Espelho de ponto: novembro de 2026/);
    assert.match(t, /Maria Teste \(Babá\)/);
    assert.match(t, /03 Ter\s+08:00\s+12:00\s+13:00\s+18:30\s+09:30\s+08:00\s+01:30/);
    assert.match(t, /Aguardando a confirmação/);
    assert.doesNotMatch(t, /R\$/, 'sem valores: a pasta é visível para a empregada');
  }

  run("UPDATE closures SET ack_status='aceito', ack_at=? WHERE id=?", Date.now(), id);
  assert.equal(saveClosurePdf(id), rel, 'mesmo arquivo, refeito');
  if (hasPoppler) assert.match(textOf(f), /Empregada concordou em/);

  run("UPDATE closures SET reopened_at=?, reopen_reason='faltou uma batida' WHERE id=?", Date.now(), id);
  const rel2 = saveClosurePdf(id);
  assert.equal(rel2, 'Maria Teste/2026/11/Espelho de ponto 2026-11 Maria Teste reaberto.pdf');
  assert.ok(!fs.existsSync(f));
  if (hasPoppler) assert.match(textOf(path.join(process.env.DOCS_DIR, rel2)), /VERSÃO SUBSTITUÍDA.*faltou uma batida/);

  const id2 = close(2);
  assert.equal(saveClosurePdf(id2), 'Maria Teste/2026/11/Espelho de ponto 2026-11 Maria Teste v2.pdf');
});

test('PDF apagado à mão não é recriado', () => {
  const id = get('SELECT id FROM closures WHERE version = 2').id;
  fs.rmSync(path.join(process.env.DOCS_DIR, get('SELECT pdf_path FROM closures WHERE id = ?', id).pdf_path));
  assert.equal(saveClosurePdf(id), null);
});
