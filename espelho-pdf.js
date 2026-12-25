'use strict';
// PDF do espelho de ponto fechado, gerado no servidor sem dependências.
// Escrita mínima de PDF 1.4: A4 retrato, fontes padrão Helvetica (WinAnsi), texto e linhas.
// Não traz valores em reais: o arquivo vai para a pasta que a empregada vê.
const C = require('./calc');

const W = 595.28, H = 841.89, M = 36;
const WD3 = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const WD = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const HOL_DEC = { dobro: 'pago em dobro', compensado: 'compensado' };
const MARKS = C.ABSENCE_TYPES;

const fmtMin = C.fmtMin;
const monthLabel = (m) => `${MONTHS[Number(m.slice(5)) - 1]} de ${m.slice(0, 4)}`;
const ddmmyyyy = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
function fmtTs(ts) { const l = C.toLocal(ts); return `${ddmmyyyy(l.date)} às ${l.hm}`; }

// Texto para string PDF em WinAnsi (bytes acima de 127 viram escape octal).
const CP1252 = { '€': 0x80, '‚': 0x82, '„': 0x84, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97 };
const SUBST = { '−': '-', 'ⁱ': 'i', '⚠': '!', '✓': 'v' };
function pdfStr(s) {
  let out = '';
  for (const ch of String(s ?? '')) {
    const c = SUBST[ch] ?? ch;
    let b = CP1252[c] ?? c.codePointAt(0);
    if (b > 255) b = 63; // ?
    if (b === 40 || b === 41 || b === 92) out += `\\${String.fromCharCode(b)}`;
    else if (b < 32 || b > 126) out += `\\${b.toString(8).padStart(3, '0')}`;
    else out += String.fromCharCode(b);
  }
  return `(${out})`;
}
// largura aproximada (Helvetica tem média ~0,5 em; folga para não estourar a margem)
const approxW = (s, size) => String(s).length * size * 0.53;
function wrap(s, size, maxW) {
  const lines = []; let cur = '';
  for (const w of String(s).split(/\s+/)) {
    const t = cur ? `${cur} ${w}` : w;
    if (approxW(t, size) > maxW && cur) { lines.push(cur); cur = w; } else cur = t;
  }
  if (cur) lines.push(cur);
  return lines;
}

class Doc {
  constructor() { this.pages = []; this.newPage(); }
  newPage() { this.ops = []; this.pages.push(this.ops); this.y = H - M; }
  text(x, y, s, { size = 9, font = 'F1', gray = 0 } = {}) {
    this.ops.push(`BT ${gray ? `${gray} g ` : ''}/${font} ${size} Tf ${x.toFixed(2)} ${y.toFixed(2)} Td ${pdfStr(s)} Tj ET${gray ? ' 0 g' : ''}`);
  }
  line(x1, y1, x2, y2, w = 0.5) { this.ops.push(`${w} w ${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S`); }
  rect(x, y, w, h, gray) { this.ops.push(`${gray} g ${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f 0 g`); }
  build() {
    const objs = [];
    const add = (s) => { objs.push(s); return objs.length; };
    const catalog = add(null), pagesId = add(null);
    const fonts = { F1: 'Helvetica', F2: 'Helvetica-Bold', F3: 'Helvetica-Oblique' };
    const fontRefs = Object.entries(fonts).map(([k, f]) => `/${k} ${add(`<< /Type /Font /Subtype /Type1 /BaseFont /${f} /Encoding /WinAnsiEncoding >>`)} 0 R`).join(' ');
    const kids = [];
    for (const ops of this.pages) {
      const body = ops.join('\n');
      const content = add(`<< /Length ${Buffer.byteLength(body, 'latin1')} >>\nstream\n${body}\nendstream`);
      kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << ${fontRefs} >> >> /Contents ${content} 0 R >>`));
    }
    objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
    objs[pagesId - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
    let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
    const offs = [];
    objs.forEach((o, i) => { offs.push(Buffer.byteLength(out, 'latin1')); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
    const xref = Buffer.byteLength(out, 'latin1');
    out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
    out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(out, 'latin1');
  }
}

function dayNote(d) {
  const bits = [];
  if (d.holiday) bits.push(`Feriado: ${d.holiday.name}${d.holiday.decision ? ` (${HOL_DEC[d.holiday.decision]})` : ''}`);
  if (d.mark) bits.push((MARKS[d.mark.type] || d.mark.type) + (d.mark.minutes ? ` (${fmtMin(d.mark.minutes)} abonadas)` : '') + (d.mark.note ? `: ${d.mark.note}` : ''));
  for (const a of d.alerts || []) bits.push(`! ${a}`);
  return bits.join(' · ');
}

// snap = snapshot gravado no fechamento; c = linha de closures (versão, hash, datas, resposta da empregada)
function renderEspelho(snap, c) {
  const doc = new Doc();
  const right = W - M;
  const emp = snap.employee, er = snap.employer || {};

  // cabeçalho
  doc.text(M, doc.y - 12, `Espelho de ponto: ${monthLabel(snap.month)}`, { size: 15, font: 'F2' });
  doc.y -= 30;
  doc.text(M, doc.y, `Empregador(a): ${er.name || '________________'}`, { size: 9 }); doc.y -= 12;
  doc.text(M, doc.y, `Empregada: ${emp.full_name || emp.name}${emp.role_title ? ` (${emp.role_title})` : ''}`, { size: 9, font: 'F2' }); doc.y -= 12;
  const sch = (emp.schedule || []).map((m, i) => (m ? `${WD3[i]} ${fmtMin(m)}` : null)).filter(Boolean).join(', ');
  doc.text(M, doc.y, `Jornada contratual: ${sch} · Repouso semanal: ${WD[emp.dsr_weekday ?? 0]}`, { size: 9 }); doc.y -= 12;
  doc.text(M, doc.y, `Fechado em ${fmtTs(c.closed_at)} · versão ${c.version}`, { size: 9 }); doc.y -= 10;
  if (c.reopened_at) {
    doc.y -= 4;
    doc.text(M, doc.y, `VERSÃO SUBSTITUÍDA: mês reaberto em ${fmtTs(c.reopened_at)}${c.reopen_reason ? `. Motivo: ${c.reopen_reason}` : ''}`, { size: 9, font: 'F2' });
    doc.y -= 10;
  }
  doc.y -= 8;

  // tabela
  const maxPairs = Math.max(2, ...snap.days.map((d) => Math.ceil((d.punches || []).length / 2)));
  const head = [];
  for (let i = 0; i < maxPairs; i++) head.push(i === 0 ? 'Entrada' : i === 1 ? 'Volta' : 'Entrada', i === 0 && maxPairs > 1 ? 'Saída int.' : 'Saída');
  const dayW = 44, numW = 40;
  const pw = Math.min(44, (right - M - dayW - numW * 5) / (maxPairs * 2));
  const cols = [M]; let x = M + dayW;
  for (let i = 0; i < maxPairs * 2; i++) { cols.push(x); x += pw; }
  for (let i = 0; i < 5; i++) { cols.push(x); x += numW; }
  const tableRight = x;
  const headers = ['Dia', ...head, 'Trab.', 'Prev.', 'Saldo', '100%', 'Not.'];
  const rowH = 11, size = 8;
  const drawHead = () => {
    doc.rect(M, doc.y - 3, tableRight - M, rowH + 1, 0.88);
    headers.forEach((h, i) => doc.text(cols[i] + 2, doc.y, h, { size, font: 'F2' }));
    doc.y -= rowH;
  };
  const ensure = (need) => { if (doc.y - need < M + 20) { doc.newPage(); drawHead(); } };
  drawHead();
  for (const d of snap.days) {
    const note = dayNote(d);
    const noteLines = note ? wrap(note, 7, tableRight - M - dayW - 4) : [];
    ensure(rowH + noteLines.length * 9);
    if (d.holiday || d.isDsr || d.weekday === 6) doc.rect(M, doc.y - 3 - noteLines.length * 9, tableRight - M, rowH + noteLines.length * 9, 0.93);
    const ps = d.punches || [];
    const cells = [`${d.date.slice(8)} ${WD3[d.weekday]}`];
    for (let i = 0; i < maxPairs * 2; i++) {
      const p = ps[i];
      cells.push(p ? `${p.hm}${p.date !== p.work_date ? '+1' : ''}${p.source === 'ajuste' ? '*' : p.source === 'offline' ? '°' : p.source === 'importado' ? 'i' : ''}` : (d.future ? '' : '--:--'));
    }
    if (d.future) cells.push('', '', '');
    else cells.push(fmtMin(d.worked), fmtMin(d.expected), fmtMin(d.saldo));
    cells.push(d.he100 ? fmtMin(d.he100) : '', d.night ? fmtMin(d.night + (d.nightBonus || 0)) : '');
    cells.forEach((s, i) => doc.text(cols[i] + 2, doc.y, s, { size, font: i === 0 ? 'F2' : 'F1' }));
    doc.y -= rowH;
    for (const l of noteLines) { doc.text(cols[1] + 2, doc.y + 2, l, { size: 7, font: 'F3', gray: 0.3 }); doc.y -= 9; }
    doc.line(M, doc.y + 7.5, tableRight, doc.y + 7.5, 0.2);
  }
  doc.y -= 4;
  doc.text(M, doc.y, '* lançada por ajuste · ° registrada sem internet · i importada do Doméstica App · +1 após a meia-noite. Saldo = trabalhado - previsto, compensado dentro do mês.', { size: 6.5, gray: 0.3 });
  doc.y -= 18;

  // resumo
  const t = snap.totals;
  const rows = [
    ['Horas trabalhadas', fmtMin(t.worked)],
    ['Horas previstas', fmtMin(t.expected)],
    ['Saldo do banco no mês', fmtMin(t.saldo)],
    ['Horas extras a 50%', fmtMin(t.he50), true],
    ['Horas a 100% (repouso e feriado)', fmtMin(t.he100), true],
    ['Horas noturnas (reduzidas, adicional 20%)', fmtMin(t.nightReduced)],
    ['Intervalo não concedido (indenizar a 50%)', fmtMin(t.suppressed)],
  ];
  if (t.negativeBalance < 0) rows.push(['Saldo negativo', `${fmtMin(t.negativeBalance)} ${t.negativePolicy === 'descontar' ? '(descontado)' : '(desconsiderado)'}`]);
  if (t.abonado) rows.push(['Horas abonadas (atestado, férias, afastamento)', fmtMin(t.abonado)]);
  rows.push(['Faltas', String(t.faltas ?? 0)]);
  if (doc.y - (rows.length * 12 + 140) < M) doc.newPage();
  doc.text(M, doc.y, `Resumo de ${monthLabel(snap.month)}`, { size: 11, font: 'F2' }); doc.y -= 15;
  for (const [k, v, b] of rows) {
    doc.text(M, doc.y, k, { size: 9, font: b ? 'F2' : 'F1' });
    doc.text(M + 230, doc.y, v, { size: 9, font: b ? 'F2' : 'F1' });
    doc.y -= 12;
  }
  doc.y -= 10;

  // fechamento, resposta da empregada e assinaturas
  const ack = c.ack_status
    ? `${c.ack_status === 'aceito' ? 'Empregada concordou' : 'Empregada contestou'} em ${fmtTs(c.ack_at)}${c.ack_comment ? `: "${c.ack_comment}"` : ''}`
    : 'Aguardando a confirmação da empregada no app.';
  for (const l of wrap(ack, 9, right - M)) { doc.text(M, doc.y, l, { size: 9, font: 'F2' }); doc.y -= 12; }
  doc.text(M, doc.y, `Código de verificação (SHA-256 do fechamento): ${c.hash}`, { size: 7, gray: 0.3 }); doc.y -= 40;
  doc.text(M, doc.y, `${er.city ? `${er.city}, ` : ''}____/____/______`, { size: 9 }); doc.y -= 40;
  doc.line(M, doc.y, M + 220, doc.y); doc.line(right - 220, doc.y, right, doc.y);
  doc.y -= 11;
  doc.text(M, doc.y, 'Empregador(a)', { size: 9 }); doc.text(right - 220, doc.y, 'Empregada', { size: 9 });

  // rodapé com página
  const n = doc.pages.length;
  doc.pages.forEach((ops, i) => {
    doc.ops = ops;
    doc.text(M, 20, `${emp.name} · ${monthLabel(snap.month)} · v${c.version} · verificação ${c.hash.slice(0, 16)}`, { size: 7, gray: 0.4 });
    doc.text(right - 60, 20, `Página ${i + 1} de ${n}`, { size: 7, gray: 0.4 });
  });
  return doc.build();
}

module.exports = { renderEspelho, pdfStr };
