import { strFromU8, unzipSync } from 'fflate';

const heading = value => String(value ?? '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
const fields = {
  studentId: ['studentid', 'studentnumber', 'studentno', 'idnumber'],
  surname: ['surname', 'lastname', 'familyname'],
  firstName: ['firstname', 'givenname', 'givennames'],
  middleInitial: ['mi', 'middleinitial'],
  name: ['name', 'fullname', 'studentname'],
  email: ['dnscemail', 'dnscemailaddress', 'email', 'emailaddress', 'institutionalemail']
};
function headers(row) {
  const columns = Object.fromEntries(Object.entries(fields).map(([key, labels]) =>
    [key, row.findIndex(value => labels.includes(heading(value)))]));
  return columns.studentId >= 0 && (columns.name >= 0 || (columns.surname >= 0 && columns.firstName >= 0)) ? columns : null;
}

export function classListRows(table) {
  const index = table.findIndex(row => headers(row));
  if (index < 0) throw new Error('Include Student ID and either Full Name or Surname and First Name. DNSC Email and M.I. are optional.');
  const columns = headers(table[index]);
  const rows = [];
  for (const row of table.slice(index + 1)) {
    if (headers(row)) continue;
    const data = Object.fromEntries(Object.entries(columns).map(([key, i]) => [key, String(row[i] ?? '').trim()]));
    if (!Object.values(data).some(Boolean)) continue;
    rows.push(data);
  }
  if (!rows.length) throw new Error('The class list has no student rows.');
  return rows;
}

export function csvRows(content) {
  const rows = [];
  let row = [], value = '', quoted = false;
  for (let i = 0; i < content.length; i++) {
    const c = content[i];
    if (c === '"') {
      if (quoted && content[i + 1] === '"') { value += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && (c === ',' || c === '\n' || c === '\r')) {
      row.push(value);
      value = '';
      if (c !== ',') {
        rows.push(row);
        row = [];
        if (c === '\r' && content[i + 1] === '\n') i++;
      }
    } else value += c;
  }
  if (quoted) throw new Error('The CSV contains an unfinished quoted field.');
  if (row.length || value) rows.push([...row, value]);
  return rows;
}

// The BSIT workbook has title rows, a Class List sheet and a linked export.
// Read cell values only. Do not evaluate formulas or upload the workbook.
function excelRows(bytes) {
  let remaining = 12 * 1024 * 1024;
  const files = unzipSync(bytes, { filter(file) {
    if (!/^xl\/(sharedStrings|worksheets\/sheet[1-9]\d*)\.xml$/.test(file.name)) return false;
    remaining -= file.originalSize;
    if (remaining < 0) throw new Error('Workbook too large. Export your class list as CSV.');
    return true;
  } });
  function xml(path) {
    const source = strFromU8(files[path]);
    if (/<!DOCTYPE/i.test(source)) throw new Error('Unsupported spreadsheet format.');
    const doc = new DOMParser().parseFromString(source, 'application/xml');
    if (doc.querySelector('parsererror')) throw new Error('Could not read this workbook. Export it as CSV.');
    return doc;
  }
  const strings = files['xl/sharedStrings.xml']
    ? Array.from(xml('xl/sharedStrings.xml').querySelectorAll('si'), item => item.textContent) : [];
  for (const path of Object.keys(files).filter(key => key.startsWith('xl/worksheets/')).sort()) {
    const rows = Array.from(xml(path).querySelectorAll('sheetData row'), node => {
      const row = [];
      for (const cell of node.querySelectorAll('c')) {
        const letter = cell.getAttribute('r')?.match(/^[A-Z]{1,3}(?=\d)/)?.[0];
        if (!letter) continue;
        const col = [...letter].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
        if (col >= 64) continue;
        const type = cell.getAttribute('t');
        const value = cell.querySelector('v')?.textContent;
        row[col] = type === 's' ? strings[value] : type === 'inlineStr' ? cell.querySelector('is')?.textContent : value;
      }
      return row;
    });
    if (rows.some(row => headers(row))) return rows;
  }
  return [];
}

async function pdfRows(bytes) {
  const [{ getDocument, GlobalWorkerOptions }, worker] = await Promise.all([
    import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')
  ]);
  GlobalWorkerOptions.workerSrc = worker.default;
  const assets = new URL(import.meta.env.BASE_URL + 'pdfjs-assets/', window.location.href).href;
  const task = getDocument({ data: bytes, isEvalSupported: false, cMapUrl: assets + 'cmaps/',
    standardFontDataUrl: assets + 'standard_fonts/' });
  try {
    const document = await task.promise;
    if (document.numPages > 25) throw new Error('Use a shorter PDF or an Excel file.');
    const table = [];
    for (let pageNo = 1; pageNo <= document.numPages; pageNo++) {
      const page = await document.getPage(pageNo);
      const { items } = await page.getTextContent();
      const lines = new Map();
      for (const item of items) {
        if (!item.str?.trim()) continue;
        const y = Math.round(item.transform[5]);
        if (!lines.has(y)) lines.set(y, []);
        lines.get(y).push({ x: item.transform[4], text: item.str.trim() });
      }
      let columns;
      for (const [, line] of [...lines].sort(([a], [b]) => b - a)) {
        line.sort((a, b) => a.x - b.x);
        const values = line.map(cell => cell.text);
        if (headers(values)) {
          columns = line;
          if (!table.length) table.push(values);
        } else if (columns && line.length > 1) {
          // A page footer can span multiple cells, including the email column.
          if (/^(?:page\s+)?\d+\s+of\s+\d+$/i.test(values.at(-1))) continue;
          const row = columns.map(() => '');
          for (const { x, text } of line) {
            const col = columns.findLastIndex(header => x >= header.x - 5);
            if (col >= 0) row[col] = (row[col] + ' ' + text).trim();
          }
          table.push(row);
        }
      }
      if (!columns) throw new Error('Use the text-based BSIT class list PDF with headers on each page, or upload Excel or CSV.');
    }
    return table;
  } finally {
    await task.destroy();
  }
}

export async function readClassList(file) {
  if (file.size > 3 * 1024 * 1024) throw new Error('Choose a file up to 3 MB.');
  const ext = file.name.split('.').pop().toLowerCase();
  if (ext === 'csv') return classListRows(csvRows(await file.text()));
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (ext === 'xlsx') return classListRows(excelRows(bytes));
  if (ext === 'pdf') return classListRows(await pdfRows(bytes));
  throw new Error('Choose an Excel (.xlsx), CSV or text-based PDF file.');
}
