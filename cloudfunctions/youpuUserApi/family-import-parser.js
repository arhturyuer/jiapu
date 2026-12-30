const { Readable } = require('node:stream');

const MAX_ROWS = 500;
const MAX_COLUMNS = 24;
const MAX_TEXT = 500;
const columns = {
  key: ['人物编号', '编号', 'id'], name: ['姓名', '名字', '成员姓名', 'name'],
  gender: ['性别', 'gender'], birthDate: ['出生日期', '出生年', '生年', 'birthDate'],
  genealogyName: ['谱名'], generationCharacter: ['字辈'], bio: ['简介', '备注'],
  father: ['父亲', '父名', '父亲编号', 'father'], mother: ['母亲', '母名', '母亲编号', 'mother'],
  spouse: ['配偶', '伴侣', '配偶编号', 'spouse']
};
const fields = ['name', 'gender', 'birthDate', 'genealogyName', 'generationCharacter', 'bio'];

function text(value, length = MAX_TEXT) {
  return String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, length);
}

function importError(code, message) {
  return Object.assign(new Error(message), { code });
}

function tableFromRows(sheets) {
  return sheets.flatMap(({ name, rows }) => {
    const clean = rows.map((cells, index) => ({
      cells: cells.slice(0, MAX_COLUMNS).map(value => text(value)), row: index + 1
    })).filter(row => row.cells.some(Boolean));
    if (!clean.length) return [];
    if (rows.some(row => row.slice(MAX_COLUMNS).some(value => text(value))) || clean.length > MAX_ROWS + 1) {
      throw importError('IMPORT_TABLE_LIMIT', '单个工作表最多支持 500 行成员和 24 列，请拆分后再导入');
    }
    const headerIndex = clean.findIndex(row => row.cells.some(cell => columns.name.includes(cell) || cell.toLowerCase() === 'name'));
    const first = Math.max(0, headerIndex);
    return [{ name, header: clean[first].cells, rows: clean.slice(first + 1) }];
  });
}

function checkWorkbookSize(bytes) {
  // Verify the archive's entry count and declared expanded size before passing it to ExcelJS.
  let end = bytes.length - 22;
  while (end >= Math.max(0, bytes.length - 65557) && bytes.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0 || end < bytes.length - 65557) throw importError('IMPORT_BAD_FILE', '无法读取 .xlsx 文件');
  const count = bytes.readUInt16LE(end + 10);
  let cursor = bytes.readUInt32LE(end + 16);
  let expanded = 0;
  if (count < 1 || count > 200) throw importError('IMPORT_TABLE_LIMIT', '工作簿内容太多，请精简后重新上传');
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || bytes.readUInt32LE(cursor) !== 0x02014b50) throw importError('IMPORT_BAD_FILE', '无法读取 .xlsx 文件');
    expanded += bytes.readUInt32LE(cursor + 24);
    cursor += 46 + bytes.readUInt16LE(cursor + 28) + bytes.readUInt16LE(cursor + 30) + bytes.readUInt16LE(cursor + 32);
    if (expanded > 16 * 1024 * 1024) throw importError('IMPORT_TABLE_LIMIT', '工作簿内容太多，请精简后重新上传');
  }
}

function decodeCsv(bytes) {
  const utf8 = new TextDecoder('utf-8').decode(bytes);
  return utf8.includes('\ufffd') ? new TextDecoder('gb18030', { fatal: true }).decode(bytes) : utf8;
}

async function parseSpreadsheet(bytes, extension) {
  const ExcelJS = require('exceljs');
  const workbook = new ExcelJS.Workbook();
  try {
    if (extension === 'csv') {
      const source = decodeCsv(bytes);
      if (source.includes('\0')) throw importError('IMPORT_BAD_FILE', '请选择有效的 CSV 文件');
      await workbook.csv.read(Readable.from([source]), { map: value => value, sheetName: 'CSV' });
    } else {
      checkWorkbookSize(bytes);
      await workbook.xlsx.load(bytes, { ignoreNodes: ['dataValidations', 'conditionalFormatting', 'drawing'] });
    }
    if (workbook.worksheets.length > 12) throw importError('IMPORT_TABLE_LIMIT', '工作表过多，请拆分后再导入');
    const sheets = workbook.worksheets.map(sheet => {
      if (sheet.rowCount > 5000 || sheet.columnCount > 256) throw importError('IMPORT_TABLE_LIMIT', '工作表区域过大，请清理多余行列');
      const rows = [];
      sheet.eachRow((row, index) => {
        rows[index - 1] = Array.from({ length: row.cellCount }, (_, column) => {
          const cell = row.getCell(column + 1);
          const value = cell.value;
          if (value instanceof Date) return value.toISOString().slice(0, 10);
          if (value && typeof value === 'object' && ('formula' in value || 'sharedFormula' in value)) {
            return value.result instanceof Date ? value.result.toISOString().slice(0, 10) : text(value.result);
          }
          return cell.text;
        });
      });
      return { name: sheet.name, rows: Array.from(rows, row => row || []) };
    });
    const table = tableFromRows(sheets);
    if (!table.some(sheet => sheet.rows.length) || table.reduce((n, sheet) => n + sheet.rows.length, 0) > MAX_ROWS) {
      throw importError('IMPORT_TABLE_LIMIT', '表格需要包含 1 至 500 行成员');
    }
    return table;
  } catch (error) {
    if (String(error.code).startsWith('IMPORT_')) throw error;
    throw importError('IMPORT_BAD_FILE', '无法读取表格，请检查格式或另存后再试');
  }
}

function suggestMapping(header) {
  const normalized = header.map(cell => text(cell).toLowerCase());
  return Object.fromEntries(Object.entries(columns).map(([field, labels]) => [
    field, normalized.findIndex(cell => labels.some(label => label.toLowerCase() === cell))
  ]));
}

function standardized(field, value) {
  if (field === 'gender') {
    const gender = value.toLowerCase();
    if (gender === '男' || gender === 'male') return 'male';
    if (gender === '女' || gender === 'female') return 'female';
    return '';
  }
  return value;
}

function mapTable(sourceId, sheets, mappings = {}) {
  const people = [];
  const references = [];
  sheets.forEach((sheet, index) => {
    const mapping = { ...suggestMapping(sheet.header), ...(mappings[index] || {}) };
    if (mapping.name < 0) return;
    for (const row of sheet.rows) {
      const position = row.position?.[mapping.name] || null;
      const value = key => text(Number.isInteger(mapping[key]) && mapping[key] >= 0 ? row.cells[mapping[key]] : '');
      const id = sourceId + ':' + index + ':' + row.row;
      const person = { id, key: value('key'), source: { sourceId, sheet: sheet.name, row: row.row, position }, fields: {}, confirmed: false, matchId: '' };
      for (const field of fields) person.fields[field] = standardized(field, value(field));
      people.push(person);
      for (const column of ['father', 'mother', 'spouse']) {
        const label = value(column);
        if (label) references.push({ from: id, column, label, byKey: /编号|\bid\b/i.test(sheet.header[mapping[column]] || ''), source: { ...person.source, position: row.position?.[mapping[column]] || position } });
      }
    }
  });
  const links = references.map((ref, index) => {
    const candidates = people.filter(person => ref.byKey ? person.key && person.key === ref.label : person.fields.name === ref.label);
    const target = candidates.length === 1 && candidates[0].id !== ref.from ? candidates[0].id : '';
    return {
      id: sourceId + ':r:' + index, type: ref.column === 'spouse' ? 'spouse' : 'parent_child',
      from: ref.column === 'spouse' ? ref.from : target, to: ref.column === 'spouse' ? target : ref.from,
      label: ref.label, source: ref.source, confirmed: false
    };
  });
  return { people, links };
}

async function template() {
  const { Workbook } = require('exceljs');
  const workbook = new Workbook();
  const sheet = workbook.addWorksheet('人物');
  sheet.addRow(['人物编号', '姓名', '性别', '出生日期', '父亲编号', '母亲编号', '配偶编号', '谱名', '字辈', '简介']);
  sheet.getRow(1).font = { bold: true };
  return Buffer.from(await workbook.xlsx.writeBuffer()).toString('base64');
}

module.exports = { decodeCsv, parseSpreadsheet, mapTable, suggestMapping, tableFromRows, template, fields, columns, importError, text };
