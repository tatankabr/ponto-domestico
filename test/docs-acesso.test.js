'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ponto-docs-'));
process.env.DOCS_DIR = dir;
delete require.cache[require.resolve('../docs')];
const D = require('../docs');

test('empregada só abre arquivos da própria pasta', () => {
  const ana = { name: 'Ana' }, anaMaria = { name: 'Ana Maria' };
  const f1 = path.join(D.employeeDir(ana, '2026-11'), 'recibo.pdf');
  const f2 = path.join(D.employeeDir(anaMaria, '2026-11'), 'recibo.pdf');
  for (const f of [f1, f2]) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, '%PDF-'); }
  assert.equal(D.listDocs(ana).length, 1);
  assert.ok(D.resolveDoc(D.rel(f1), ana));
  assert.equal(D.resolveDoc(D.rel(f2), ana), null, 'pasta de nome parecido');
  assert.equal(D.resolveDoc(`Ana/../Ana Maria/2026/11/recibo.pdf`, ana), null, 'subindo de pasta');
  assert.equal(D.resolveDoc('../etc/passwd', ana), null);
  assert.ok(D.resolveDoc(D.rel(f2)), 'empregador vê tudo');
  fs.rmSync(dir, { recursive: true, force: true });
});
