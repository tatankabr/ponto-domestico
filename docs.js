'use strict';
// Documentos: recibo do eSocial (separado por empregada), comprovantes de Pix e
// importação do espelho do Doméstica App. Usa o poppler-utils (pdftotext, pdfseparate, pdfunite).
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const DOCS_DIR = process.env.DOCS_DIR || path.join(__dirname, 'documentos');
const MONTHS = ['janeiro', 'fevereiro', 'marco', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
// nome seguro para pasta/arquivo (Windows e Linux)
const safeName = (s) => String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 120) || 'sem-nome';

function run(cmd, args) { return execFileSync(cmd, args, { timeout: 60000, maxBuffer: 64 * 1024 * 1024 }).toString('utf8'); }

function pdfPages(file) {
  const info = run('pdfinfo', [file]);
  const n = Number((/^Pages:\s+(\d+)/m.exec(info) || [])[1] || 0);
  if (!n) throw new Error('PDF sem páginas');
  if (n > 200) throw new Error('PDF com páginas demais');
  const pages = [];
  for (let i = 1; i <= n; i++) pages.push(run('pdftotext', ['-layout', '-enc', 'UTF-8', '-f', String(i), '-l', String(i), file, '-']));
  return pages;
}
function isPdf(buf) { return buf.subarray(0, 5).toString('latin1') === '%PDF-'; }
function fileKind(buf) {
  if (isPdf(buf)) return 'pdf';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.subarray(4, 12).toString('latin1').startsWith('ftyphei') || buf.subarray(4, 12).toString('latin1').startsWith('ftypmif1')) return 'heic';
  return null;
}

// ---------- eSocial ----------
// 13º salário: "Competência  Décimo Terceiro - 2026" -> fica na pasta de dezembro.
const thirteenthYear = (t) => { const m = /Compet[eêÊE]ncia\s+D[eéÉE]cimo\s+Terceiro\D{0,5}(\d{4})/i.exec(t); return m ? m[1] : null; };
function monthFromText(t) {
  const y13 = thirteenthYear(t);
  if (y13) return `${y13}-12`;
  const m = /Compet[eêÊE]ncia\s+([A-Za-zçÇãÃ]+)\s*\/\s*(\d{4})/i.exec(t) || /Compet[eêÊE]ncia\s+(\d{2})\s*\/\s*(\d{4})/i.exec(t);
  if (!m) return null;
  let mo = Number(m[1]);
  if (!mo) mo = MONTHS.indexOf(norm(m[1]).toLowerCase()) + 1;
  return mo >= 1 && mo <= 12 ? `${m[2]}-${String(mo).padStart(2, '0')}` : null;
}
function employeeNameFromText(t) {
  const lines = t.split('\n');
  const i = lines.findIndex((l) => /^\s*EMPREGAD[OA]\s*:/.test(l));
  if (i < 0) return null;
  for (let j = i + 1; j < Math.min(lines.length, i + 5); j++) {
    const l = lines[j].trim();
    if (!l || /^Nome\s*:/i.test(l)) continue;
    const name = l.split(/\s{2,}|\s\d/)[0].trim();
    if (/^[A-Za-zÀ-ÿ' .-]{3,}$/.test(name)) return name;
  }
  return null;
}
// Uma entrada por página: via (empregado/empregador), competência e nome da empregada.
function parseEsocialPages(pages) {
  return pages.map((t, i) => ({
    page: i + 1,
    via: /VIA DO EMPREGADOR/i.test(t) ? 'empregador' : /VIA DO EMPREGAD[OA]/i.test(t) ? 'empregado' : null,
    month: monthFromText(t),
    kind: thirteenthYear(t) ? '13' : 'mensal',
    name: employeeNameFromText(t),
  }));
}
// Junta as páginas da via do empregado por (nome, competência), na ordem do arquivo.
function groupEsocial(parsed) {
  const out = [];
  for (const p of parsed) {
    if (p.via !== 'empregado' || !p.name) continue;
    const last = out[out.length - 1];
    if (last && last.name === p.name && last.month === p.month && last.kind === p.kind && last.pages[last.pages.length - 1] === p.page - 1) last.pages.push(p.page);
    else out.push({ name: p.name, month: p.month, kind: p.kind, pages: [p.page] });
  }
  return out;
}
// Casa o nome do PDF com a empregada: nome completo cadastrado, ou todas as palavras do nome curto.
function matchEmployee(pdfName, employees) {
  const n = norm(pdfName);
  const exact = employees.filter((e) => e.full_name && norm(e.full_name) === n);
  if (exact.length === 1) return exact[0];
  const tokens = new Set(n.split(' '));
  const partial = employees.filter((e) => { const t = norm(e.name).split(' ').filter((x) => x.length > 1); return t.length && t.every((x) => tokens.has(x)); });
  return partial.length === 1 ? partial[0] : null;
}
function extractPages(src, pages, dest) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-'));
  try {
    const parts = pages.map((p) => { const f = path.join(tmp, `p${p}.pdf`); run('pdfseparate', ['-f', String(p), '-l', String(p), src, f]); return f; });
    if (parts.length === 1) fs.copyFileSync(parts[0], dest);
    else run('pdfunite', [...parts, dest]);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

// ---------- gravação ----------
function employeeDir(emp, month) {
  return path.join(DOCS_DIR, safeName(emp.name), month.slice(0, 4), month.slice(5, 7));
}
function uniquePath(dir, base, ext) {
  fs.mkdirSync(dir, { recursive: true });
  let f = path.join(dir, `${base}.${ext}`);
  for (let i = 2; fs.existsSync(f); i++) f = path.join(dir, `${base} (${i}).${ext}`);
  return f;
}
const rel = (f) => path.relative(DOCS_DIR, f).split(path.sep).join('/');
const docRoot = (emp) => path.join(DOCS_DIR, safeName(emp.name));
function listDocs(emp) {
  const root = docRoot(emp);
  const out = [];
  const walk = (d) => {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else { const st = fs.statSync(f); out.push({ path: rel(f), name: e.name, size: st.size, mtime: st.mtimeMs }); }
    }
  };
  walk(root);
  return out.sort((a, b) => b.path.localeCompare(a.path));
}
// emp: se informado, só aceita arquivos dentro da pasta dessa empregada.
function resolveDoc(relPath, emp = null) {
  const f = path.resolve(DOCS_DIR, String(relPath || ''));
  const base = path.resolve(emp ? docRoot(emp) : DOCS_DIR) + path.sep;
  if (!f.startsWith(base) || !fs.existsSync(f) || !fs.statSync(f).isFile()) return null;
  return f;
}

// ---------- uploads temporários ----------
const TMP_DIR = path.join(process.env.DATA_DIR || path.join(__dirname, 'data'), 'tmp');
function saveTemp(buf, ext) {
  fs.mkdirSync(TMP_DIR, { recursive: true });
  for (const f of fs.readdirSync(TMP_DIR)) { const p = path.join(TMP_DIR, f); if (Date.now() - fs.statSync(p).mtimeMs > 3600000) fs.rmSync(p, { force: true }); }
  const id = crypto.randomBytes(12).toString('hex');
  fs.writeFileSync(path.join(TMP_DIR, `${id}.${ext}`), buf);
  return id;
}
function tempPath(id, ext) {
  if (!/^[a-f0-9]{24}$/.test(String(id))) return null;
  const f = path.join(TMP_DIR, `${id}.${ext}`);
  return fs.existsSync(f) ? f : null;
}

// ---------- espelho do Doméstica App ----------
// Linhas do tipo "03 Terça  06:07  13:18  14:02  20:05  --:--  --:--  05:14":
// Entrada, Início intervalo, Fim intervalo, Saída, Retorno, Fim do dia e Saldo.
const WD = 'Domingo|Segunda|Ter[çc]a|Quarta|Quinta|Sexta|S[áa]bado';
const IMPORT_KINDS = ['entrada', 'intervalo_inicio', 'intervalo_fim', 'saida', 'entrada', 'saida'];
function parseDomestica(text, month) {
  const days = [], problems = [];
  for (const line of text.split('\n')) {
    const m = new RegExp(`^\\s*(\\d{1,2})\\s*(?:-\\s*)?(${WD})\\b(.*)$`, 'i').exec(line);
    if (!m) continue;
    const day = Number(m[1]);
    const toks = m[3].match(/-?\d{1,2}:\d{2}|--:--/g) || [];
    if (toks.length < 7) { problems.push({ day, line: line.trim(), motivo: 'colunas a menos que o esperado' }); continue; }
    const cols = toks.slice(toks.length - 7, toks.length - 1); // descarta o saldo (última coluna)
    if (toks.length > 7) problems.push({ day, line: line.trim(), motivo: 'coluna "Desconsiderado" preenchida; conferir' });
    const punches = [];
    cols.forEach((v, i) => { if (v !== '--:--' && !v.startsWith('-')) punches.push({ hm: v.padStart(5, '0'), kind: IMPORT_KINDS[i] }); });
    // horário menor que o anterior = passou da meia-noite
    let prev = -1, offset = 0;
    for (const p of punches) {
      let mins = Number(p.hm.slice(0, 2)) * 60 + Number(p.hm.slice(3)) + offset;
      if (mins < prev) { offset += 1440; mins += 1440; }
      p.next_day = offset > 0; prev = mins;
    }
    if (punches.length % 2) problems.push({ day, line: line.trim(), motivo: 'número ímpar de batidas' });
    if (punches.length) days.push({ date: `${month}-${String(day).padStart(2, '0')}`, punches });
  }
  return { days, problems };
}

module.exports = { DOCS_DIR, norm, safeName, pdfPages, isPdf, fileKind, parseEsocialPages, groupEsocial, matchEmployee, extractPages, employeeDir, uniquePath, rel, docRoot, listDocs, resolveDoc, saveTemp, tempPath, parseDomestica, monthFromText };
