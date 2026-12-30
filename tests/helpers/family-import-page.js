const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadPage(chooseMessageFile, overrides = {}, call, app) {
  let page;
  let upload;
  const source = fs.readFileSync(path.join(__dirname, '../../miniprogram/pages/family-import/index.js'), 'utf8');
  vm.runInNewContext(source, {
    Page: definition => { page = definition; },
    getApp: () => app,
    require: id => id.endsWith('/launch-ad') ? { wrap: definition => definition } : { userMessage: (_, fallback) => fallback, call },
    wx: { chooseMessageFile, ...overrides }
  });
  page._active = true;
  page.setData = (data, done) => {
    // WeChat supports updates such as editing.row.aliasId and editing.sheets[0].rows[1].index.
    for (const [key, value] of Object.entries(data)) {
      const parts = key.replace(/\[(\d+)\]/g, '.$1').split('.');
      const field = parts.pop();
      let target = page.data;
      for (const part of parts) target = target[part];
      target[field] = value;
    }
    done?.();
  };
  const realUpload = page.upload;
  page.upload = (...args) => { upload = args; };
  return { page, realUpload, uploaded: () => upload };
}

module.exports = { loadPage };
