require('./helpers/test-environment');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const domain = require('../cloudfunctions/youpuUserApi/domain');

test('旧卡片继续支持无限次使用、历史限次、到期及撤销', function () {
  const now = Date.parse('2026-11-18');
  assert.equal(domain.invitationState({ status: 'active', expiresAt: null, maxUses: null, useCount: 51 }, now), 'active');
  assert.equal(domain.invitationState({ status: 'active', expiresAt: null, maxUses: 50, useCount: 50 }, now), 'exhausted');
  assert.equal(domain.invitationState({ status: 'active', expiresAt: '2020-01-01', maxUses: null, useCount: 2 }, now), 'expired');
  assert.equal(domain.invitationState({ status: 'revoked', expiresAt: null, maxUses: null }, now), 'revoked');
  const tree = fs.readFileSync(path.join(__dirname, '..', 'miniprogram/pages/tree/index.wxml'), 'utf8');
  assert.doesNotMatch(tree, /分享卡片将在 30 天后失效/);
});
