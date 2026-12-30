const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), 'utf8');
}

test('家庭卡片只展示资料，管理操作位于卡片之外', function () {
  const template = read('miniprogram/pages/members/index.wxml');
  assert.match(template, /<view[^>]*aria-role="button"[^>]*aria-label="查看家谱资料"[^>]*class="family-hero surface-card"[^>]*bindtap="openFamilyProfile"/);
  const card = template.slice(template.indexOf('class="family-hero surface-card"'), template.indexOf('<view class="family-actions"'));
  assert.match(card, /family-card-arrow/);
  assert.doesNotMatch(card, /bindtap="openMembership"|invite-button|progress-track|contribution-entry|family-profile-entry/);
  assert.match(template, /class="family-actions"><text class="family-role"/);
  assert.match(template, /setting-row" bindtap="openMembership"/);
  assert.match(template, /setting-row" bindtap="openContributions"/);

  let definition;
  const navigations = [];
  vm.runInNewContext(read('assets/family-profile/members.js'), {
    getApp: function () { return {}; },
    Page: function (value) { definition = value; },
    wx: { navigateTo: function (options) { navigations.push(options.url); } },
    require: function (name) {
      if (name === '../../utils/launch-ad') return { wrap: function (value) { return value; } };
      if (name === '../../utils/share-card') return { create: function () { return {}; } };
      return {};
    }
  });
  const page = Object.assign({}, definition, { data: { currentFamily: null } });
  page.openFamilyProfile();
  assert.deepEqual(navigations, []);
  for (const familyId of ['family-1', 'family-2']) {
    page.data.currentFamily = { _id: familyId };
    for (const role of ['admin', 'member', 'viewer']) {
      page.data.currentRole = role;
      page.openFamilyProfile();
      assert.equal(navigations.at(-1), '/pages/family-profile/index?familyId=' + familyId);
    }
  }
  assert.equal(navigations.length, 6);
  for (const [status, currentRole] of [['active', 'viewer'], ['archived', 'admin'], ['active', 'admin']]) {
    page.data.currentFamily = { status, currentRole, _id: 'f?1' };
    page.openFamilyImport();
  }
  assert.deepEqual(navigations.slice(6), ['/pages/family-import/index?familyId=f%3F1']);
});

test('家庭页统计提供人物、关系和待处理入口', function () {
  const template = read('miniprogram/pages/members/index.wxml');
  const source = read('assets/family-profile/members.js');
  assert.match(template, /bindtap="openPersonList"/);
  assert.match(template, /bindtap="openGraph"/);
  assert.doesNotMatch(template, /已加入的家人|openCollaborators|collaboratorCount/);
  assert.match(template, /bindtap="openPendingChanges"/);
  assert.match(source, /pages\/person-list\/index\?familyId=/);
  assert.doesNotMatch(source, /openCollaborators|section=collaborators/);
  assert.match(source, /pages\/change-list\/index\?familyId=/);
  assert.match(source, /app\.openFullGraph/);
});

test('家庭页集中家谱管理入口并移除最近动态', function () {
  const template = read('miniprogram/pages/members/index.wxml');
  const source = read('assets/family-profile/members.js');
  const profileTemplate = read('miniprogram/pages/profile/index.wxml');
  const profileSource = read('miniprogram/pages/profile/index.js');
  const userApi = read('cloudfunctions/youpuUserApi/index.js');
  const legacyApi = read('cloudfunctions/familyFunctions/index.js');
  const userDashboard = userApi.match(/async function familyDashboard\(event\) \{([\s\S]*?)\n\}/);
  const legacyDashboard = legacyApi.match(/async function familyDashboard\(event\) \{([\s\S]*?)\n\}/);

  assert.match(template, /家谱管理/);
  const singleLineEntries = {
    openFamilySheet: '切换家谱',
    openFamilyProfile: '家谱资料',
    openMembership: '{{membershipTierText}}',
    openContributions: '资料维护记录',
    openActivity: '家谱变更历史',
    openFamilyBackup: '完整家庭备份',
    openDisplaySettings: '家谱显示设置',
    openFamilyManage: '家谱操作'
  };
  const managementList = template.slice(template.indexOf('>家谱管理</text>'), template.indexOf('class="family-upgrade"'));
  assert.equal((managementList.match(/class="setting-row"/g) || []).length, Object.keys(singleLineEntries).length + 1);
  assert.match(managementList, /wx:if="\{\{isAdmin && currentFamily.status === 'active'\}\}"[^>]*bindtap="openFamilyImport"[\s\S]*导入到当前家谱[\s\S]*补充「\{\{currentFamily.name\}\}」的成员和关系/);
  assert.match(managementList, /新建另一份家谱[\s\S]*<template is="familyStart"/);
  assert.doesNotMatch(managementList, />新建</);
  assert.doesNotMatch(read('miniprogram/pages/family-manage/index.wxml'), /openFamilyImport/);
  assert.doesNotMatch(template, /待处理事项提醒|openNotificationSettings|showNotificationPrompt/);
  assert.match(template, /bindtap="reviewChange"/);
  assert.equal((managementList.match(/class="setting-desc"/g) || []).length, 1);
  for (const [handler, title] of Object.entries(singleLineEntries)) {
    const row = managementList.match(new RegExp(`<view[^>]*class="setting-row"[^>]*bindtap="${handler}"[^>]*>([^\\n]*)</view>`));
    assert.ok(row, title);
    assert.equal(row[1], `<text class="setting-title">${title}</text><text class="setting-arrow">›</text>`);
  }
  assert.doesNotMatch(source, /contributionText|contributionEntry\.(load|cancel)|getContributionSummary/);
  assert.match(template, /家谱回收站/);
  assert.match(source, /app\.loadFamilyPages\(true/);
  assert.match(source, /switchFamily\s*:/);
  assert.match(source, /openArchivedFamily\s*:/);
  assert.doesNotMatch(template, /最近动态|activity-list|empty-activity/);
  assert.doesNotMatch(source, /recentActivities/);
  assert.ok(userDashboard);
  assert.ok(legacyDashboard);
  assert.doesNotMatch(userDashboard[1], /audit_logs|recentActivities/);
  assert.doesNotMatch(legacyDashboard[1], /audit_logs|recentActivities/);
  assert.doesNotMatch(profileTemplate, /切换家谱|家谱回收站|家谱变更历史|完整家庭备份|家庭管理/);
  assert.doesNotMatch(profileSource, /openFamilyManage|openActivity|openFamilyBackup|openArchivedFamily/);
});

test('家庭页不展示共同维护成员模块和查看完整家谱按钮', function () {
  const template = read('miniprogram/pages/members/index.wxml');
  const source = read('assets/family-profile/members.js');
  const style = read('miniprogram/pages/members/index.wxss');

  assert.doesNotMatch(template, /collaborator-scroll|collaborator-card|查看完整家谱/);
  assert.doesNotMatch(source, /collaborators:\s*\[\]|data\.collaborators|api\.getMediaUrls\(collaborators/);
  assert.doesNotMatch(style, /\.collaborator-(?:scroll|row|card|avatar|placeholder|name|role)|\.graph-button/);
});

test('家庭页顶部卡片在窄屏完整展示家谱名称', function () {
  const template = read('miniprogram/pages/members/index.wxml');
  const style = read('miniprogram/pages/members/index.wxss');

  assert.match(template, /family-title-row[\s\S]*family-name[\s\S]*family-card-arrow/);
  assert.match(template, /family-completion[\s\S]*progress-track/);
  assert.match(style, /\.family-name\s*\{[^}]*flex:\s*1[^}]*white-space:\s*normal[^}]*overflow-wrap:\s*anywhere/);
  assert.match(style, /\.family-fact-label\s*\{[^}]*width:\s*2\.5em/);
  assert.match(style, /\.family-fact-value\s*\{[^}]*min-width:\s*0/);
  assert.match(style, /\.family-role\s*\{[^}]*min-width:\s*0/);
  assert.doesNotMatch(style, /\.family-name\s*\{[^}]*text-overflow:\s*ellipsis/);
});

test('家庭页角色行后紧接资料完整度，移除家谱和人物的转发操作', function () {
  const familyTemplate = read('miniprogram/pages/members/index.wxml');
  const treeTemplate = read('miniprogram/pages/tree/index.wxml');
  const largeScreenStyle = read('miniprogram/styles/large-screen.wxss');

  assert.match(familyTemplate, /class="family-actions"><text class="family-role"[^\n]*<\/text><\/view>\s*<view class="family-completion"/);
  assert.match(largeScreenStyle, /@media \(min-width: 1024px\)[\s\S]*?\.family-page \.family-actions,\s*page \.family-page \.family-completion[^{}]*\{ grid-column:1 \/ -1; \}/);
  for (const template of [familyTemplate, treeTemplate]) {
    assert.doesNotMatch(template, /open-type="share"|data-forward-view|forward-card|正在准备转发/);
  }
  assert.match(treeTemplate, /bindtap="openExportSheet"/);
  assert.match(treeTemplate, /bindtap="openMemberDetail"/);
  assert.match(treeTemplate, /bindtap="chooseRelation"/);
});

test('成员列表可搜索并进入人物资料', function () {
  const source = read('miniprogram/pages/person-list/index.js');
  const template = read('miniprogram/pages/person-list/index.wxml');
  assert.match(source, /app\.getGraph\(this\.data\.familyId, options\)/);
  assert.match(source, /pages\/member-detail\/index\?id=/);
  assert.match(template, /输入姓名查找成员/);
  assert.match(template, /bindtap="openMember"/);
});

test('申请列表区分角色、状态并保留管理员审核能力', function () {
  const source = read('miniprogram/pages/change-list/index.js');
  const template = read('miniprogram/pages/change-list/index.wxml');
  assert.match(source, /api\.call\('change\.list'/);
  assert.match(source, /status:\s*this\.data\.activeStatus/);
  assert.match(source, /family\.currentRole === 'viewer'/);
  assert.match(source, /api\.call\('change\.review'/);
  assert.match(source, /label:\s*'已通过'/);
  assert.match(source, /label:\s*'未通过'/);
  assert.match(template, /isAdmin && item\.status === 'pending'/);
});
