const { mapTable, tableFromRows, importError, text } = require('./family-import-parser');

function rectangle(polygon, fallback) {
  if (Array.isArray(polygon) && polygon.length && polygon.every(point => Number.isFinite(point.X) && Number.isFinite(point.Y))) {
    return {
      left: Math.min(...polygon.map(p => p.X)), top: Math.min(...polygon.map(p => p.Y)),
      right: Math.max(...polygon.map(p => p.X)), bottom: Math.max(...polygon.map(p => p.Y))
    };
  }
  if (fallback && ['X', 'Y', 'Width', 'Height'].every(key => Number.isFinite(fallback[key]))) {
    return { left: fallback.X, top: fallback.Y, right: fallback.X + fallback.Width, bottom: fallback.Y + fallback.Height };
  }
  return null;
}

function tableSheets(response) {
  const tables = response.TableDetections || [];
  return tables.flatMap((table, index) => {
    if (table.Type === 0) return [];
    const rows = [];
    const boxes = {};
    for (const cell of table.Cells || []) {
      const row = cell.RowTl;
      const col = cell.ColTl;
      if (!Number.isInteger(row) || row < 0 || row > 500 || !Number.isInteger(col) || col < 0 || col > 23) {
        throw importError('IMPORT_TABLE_LIMIT', '该页行列过多，请裁成较小的成员表后重拍');
      }
      rows[row] ||= [];
      rows[row][col] = text(cell.Text);
      boxes[row + 1] ||= {};
      const box = rectangle(cell.Polygon);
      if (box) boxes[row + 1][col] = box;
    }
    const dense = Array.from(rows, row => Array.from(row || [], value => value || ''));
    const sheet = tableFromRows([{ name: '表格 ' + (index + 1), rows: dense }])[0];
    if (!sheet) return [];
    for (const row of sheet.rows) row.position = boxes[row.row] || null;
    return [sheet];
  });
}

function verticalColumns(response) {
  const segments = (response.TextDetections || []).map(line => ({
    text: text(line.DetectedText),
    position: rectangle(line.Polygon, line.ItemPolygon),
    uncertain: Number.isFinite(line.Confidence) && line.Confidence < 80
  })).filter(line => line.text && line.position);
  segments.sort((a, b) => b.position.right - a.position.right || a.position.top - b.position.top);
  const columns = [];
  for (const segment of segments) {
    const { left, right } = segment.position;
    const center = (left + right) / 2;
    const column = columns.find(item => {
      const tolerance = Math.max(3, (right - left) / 3);
      if (Math.abs(item.center - center) <= tolerance) return true;
      // A punctuation mark can occupy just one edge of the column.
      return /^[，,；;。、]$/.test(segment.text) && center >= item.left && center <= item.right;
    });
    if (column) column.segments.push(segment);
    else columns.push({ center, left, right, segments: [segment] });
  }
  return columns.map(column => {
    const lines = column.segments.sort((a, b) => a.position.top - b.position.top);
    return {
      text: lines.map(line => line.text).join(''),
      position: {
        left: Math.min(...lines.map(line => line.position.left)), top: Math.min(...lines.map(line => line.position.top)),
        right: Math.max(...lines.map(line => line.position.right)), bottom: Math.max(...lines.map(line => line.position.bottom))
      },
      uncertain: lines.some(line => line.uncertain)
    };
  });
}

function verticalDraft(sourceId, response) {
  const columns = verticalColumns(response).slice(0, 160);
  const people = [];
  const links = [];
  const snippets = [];
  columns.forEach((column, index) => {
    const source = { sourceId, row: index + 1, position: column.position, excerpt: column.text };
    const raw = column.text.replace(/\s+/g, '').replace(/^(?:第?[一二三四五六七八九十百\d]+世)[：:]*/, '');
    const parts = raw.split(/[，,；;。、]/).map(part => part.trim()).filter(Boolean);
    const owner = parts[0];
    if (column.uncertain || !owner || !/^[\p{Script=Han}·]{2,12}$/u.test(owner) ||
        /^(?:配|娶|續|续|[長长次三四五六幼]?[子女])/.test(owner) || !parts.slice(1).some(part => /^(?:配|娶|[長长次三四五六幼]?[子女])/.test(part))) {
      snippets.push(source);
      return;
    }
    const id = sourceId + ':v:' + index;
    people.push({ id, source, fields: { name: owner }, matchId: '', confirmed: false });
    for (const [partIndex, part] of parts.slice(1).entries()) {
      const match = /^(配偶|配|娶|[長长次三四五六幼]?[子女])[：:\s]*([\p{Script=Han}·]{1,12})$/u.exec(part);
      if (!match) {
        snippets.push({ ...source, excerpt: part });
        continue;
      }
      const [, word, name] = match;
      const spouse = /^(配|娶)/.test(word);
      const target = id + ':' + partIndex;
      people.push({
        id: target, source: { ...source, excerpt: part },
        fields: { name, gender: spouse ? '' : word.endsWith('子') ? 'male' : 'female' },
        matchId: '', confirmed: false
      });
      links.push({ id: target + ':r', type: spouse ? 'spouse' : 'parent_child', from: id, to: target, source, confirmed: false });
    }
  });
  return { people, links, snippets };
}

function client() {
  if (process.env.SCF_FUNCTIONNAME === 'youpuUserApi' &&
      (process.env.SCF_NAMESPACE || process.env.TCB_ENV) === 'cloud1-d5gs5yj4l283d9c6d') {
    if (!process.env.FAMILY_IMPORT_OCR_KEY) throw importError('IMPORT_OCR_UNAVAILABLE', '拍照识别尚未配置，可以保留照片或手动校对');
    return require('./import-ocr-channel').client(process.env);
  }
  const secretId = process.env.FAMILY_IMPORT_OCR_SECRET_ID || process.env.TENCENTCLOUD_SECRETID;
  const secretKey = process.env.FAMILY_IMPORT_OCR_SECRET_KEY || process.env.TENCENTCLOUD_SECRETKEY;
  const token = process.env.FAMILY_IMPORT_OCR_SECRET_ID ? process.env.FAMILY_IMPORT_OCR_TOKEN : process.env.TENCENTCLOUD_SESSIONTOKEN;
  const region = process.env.FAMILY_IMPORT_OCR_REGION;
  if (!secretId || !secretKey || !region) throw importError('IMPORT_OCR_UNAVAILABLE', '拍照识别尚未配置，可以保留照片或手动校对');
  const { Client } = require('tencentcloud-sdk-nodejs-ocr').ocr.v20181119;
  return new Client({
    credential: { secretId, secretKey, ...(token ? { token } : {}) },
    region,
    profile: { httpProfile: { endpoint: 'ocr.tencentcloudapi.com', reqTimeout: 8 } }
  });
}

async function recognize(bytes, sourceId, layout, createClient = client) {
  const image = { ImageBase64: bytes.toString('base64') };
  const retake = layout === 'table'
    ? '没能读出表格，请正对纸面重拍，拍全表头和表格边线'
    : '没能读出文字，请正对谱页重拍，确保文字清晰';
  try {
    const ocr = createClient();
    if (layout === 'table') {
      const sheets = tableSheets(await ocr.RecognizeTableOCR(image));
      if (!sheets.some(sheet => sheet.rows.length)) throw importError('IMPORT_RETAKE', retake);
      return { sheets, ...mapTable(sourceId, sheets) };
    }
    const draft = verticalDraft(sourceId, await ocr.GeneralAccurateOCR(image));
    if (!draft.people.length && !draft.snippets.length) throw importError('IMPORT_RETAKE', retake);
    return draft;
  } catch (error) {
    if (String(error.code).startsWith('IMPORT_')) throw error;
    const code = String(error.code || error.type || '');
    const category = [
      [/UnauthorizedOperation|AuthFailure|AccessDenied|NoPermission/i, 'DENIED', '识别服务授权异常，请联系管理员或手动录入'],
      [/^FailedOperation\.UnOpenError$/i, 'NOT_OPEN', '文字识别服务尚未开通，请联系管理员或手动录入'],
      [/ServiceNotOpened|NotActivate|NotOpen|ServiceIsolate|AccountArrears|ResourceUnavailable/i, 'SERVICE', '识别服务暂不可用，请联系管理员'],
      [/LimitExceeded|RequestLimit|Quota|TooManyRequests/i, 'LIMIT', '识别请求过多，请稍后重试'],
      [/timeout|timedout/i, 'TIMEOUT', '识别超时，请稍后重试本页'],
      [/Image|InvalidParameter|FileDecode|NoText/i, 'IMAGE', '未能读取图片，请拍清整页后重试']
    ].find(([pattern]) => pattern.test(code)) || [null, 'FAILED', '这一页暂时无法识别，可以重试或手动录入'];
    const failure = code === 'FailedOperation.OcrFailed'
      ? importError('IMPORT_RETAKE', retake)
      : importError('IMPORT_OCR_' + category[1], category[2]);
    failure.vendorCode = /^[a-zA-Z][a-zA-Z0-9_.-]{0,65}$/.test(code) ? code : 'Unknown';
    failure.vendorRequest = /^[a-f0-9-]{20,50}$/i.test(error.requestId || '') ? error.requestId : '';
    throw failure;
  }
}

module.exports = { recognize, tableSheets, verticalDraft, client };
