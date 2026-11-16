// Load the real routing code without developer-local files.
function loadEnvironment() {
  return require('../../miniprogram/config/env');
}

module.exports = { loadEnvironment };
