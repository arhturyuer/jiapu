<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { callOps, getErrorMessage, hasLoginState, signIn, signOut } from './cloudbase';
import ExampleManager from './components/ExampleManager.vue';
import GuideManager from './components/GuideManager.vue';
import FeedbackGroupManager from './components/FeedbackGroupManager.vue';
import DataManager from './components/DataManager.vue';
import MembershipManager from './components/MembershipManager.vue';

type ModuleKey = 'analytics' | 'dashboard' | 'commerce' | 'users' | 'families' | 'examples' | 'guides' | 'feedbackGroup' | 'reports' | 'moderation' | 'deletions' | 'audits' | 'operators';
type ModerationScope = 'pending' | 'reviewed';
type ModerationMode = 'strict' | 'review';
type ParticipationFilter = 'all' | 'visitor' | 'creator' | 'member' | 'creator_member' | 'participating';
type Row = Record<string, any>;

type MediaPreview = Row & {
  type: 'image' | 'text';
  taskId: string;
  status: string;
  available: boolean;
  url?: string;
  text?: string;
  unavailableReason?: string;
};

interface Operator {
  _id: string;
  displayName: string;
  email: string;
  role: 'super_admin' | 'operator';
}

interface PageResult {
  items: Row[];
  nextCursor: string;
  hasMore: boolean;
}

interface ShareFunnelItem {
  kind: string;
  label: string;
  conversionLabel: string;
  prepared: number;
  sent: number;
  opened: number;
  converted: number;
  openRate: number;
  conversionRate: number;
}

const navItems: Array<{ key: ModuleKey; label: string; caption: string }> = [
  { key: 'dashboard', label: '概览', caption: '运行状态' },
  { key: 'analytics', label: '数据管理', caption: '增长、活跃与付费' },
  { key: 'commerce', label: '商业化', caption: '收入与订单' },
  { key: 'users', label: '用户', caption: '账号处置' },
  { key: 'families', label: '家谱', caption: '风险治理' },
  { key: 'examples', label: '示例家谱', caption: '内容发布' },
  { key: 'guides', label: '修谱指南', caption: '图文发布' },
  { key: 'feedbackGroup', label: '反馈群', caption: '用户沟通' },
  { key: 'reports', label: '举报', caption: '工单闭环' },
  { key: 'moderation', label: '内容复核', caption: '图片审核' },
  { key: 'deletions', label: '注销工单', caption: '数据权利' },
  { key: 'audits', label: '审计日志', caption: '操作留痕' },
  { key: 'operators', label: '运营账号', caption: '白名单' }
];

const actionByModule: Record<Exclude<ModuleKey, 'analytics' | 'dashboard' | 'examples' | 'guides' | 'feedbackGroup'>, string> = {
  commerce: 'commerce.orders',
  users: 'users.list',
  families: 'families.list',
  reports: 'reports.list',
  moderation: 'moderation.list',
  deletions: 'deletions.list',
  audits: 'audits.list',
  operators: 'operators.list'
};

const login = reactive({ email: '', password: '', loading: false, error: '' });
const booting = ref(true);
const authenticated = ref(false);
const operator = ref<Operator | null>(null);
const activeModule = ref<ModuleKey>('dashboard');
const sidebarCollapsed = ref(false);
const guideManager = ref<InstanceType<typeof GuideManager> | null>(null);
const moderationScope = ref<ModerationScope>('pending');
const moderationMode = ref<ModerationMode>('strict');
const userParticipationFilter = ref<ParticipationFilter>('all');
const listScope = ref('');
const listStatus = ref('');
const loading = ref(false);
const error = ref('');
const notice = ref('');
const rows = ref<Row[]>([]);
const nextCursor = ref('');
const hasMore = ref(false);
const pageNumber = ref(1);
const pageCursors = ref<string[]>(['']);
const totals = reactive({ activeUsers: 0, currentParticipatingUsers: 0, visitorUsers: 0, activeFamilies: 0, reportBacklog: 0, moderationBacklog: 0, deletionBacklog: 0 });
const shareFunnel = ref<{ days: number; items: ShareFunnelItem[] }>({ days: 30, items: [] });
const commerceStats = ref<Row>({});
const analyticsRefreshKey = ref(0);
const analyticsLoading = ref(false);
const dialog = reactive({
  open: false,
  title: '',
  message: '',
  reason: '',
  confirmText: '确认',
  danger: false,
  action: '' as string,
  payload: {} as Record<string, unknown>
});
const detail = ref<Row | null>(null);
const detailKind = ref<'family' | 'user' | 'report' | 'order'>('family');
const familyPeople = reactive({
  familyId: '', keyword: '', items: [] as Row[], nextCursor: '', hasMore: false, loading: false, error: ''
});
const personDetail = ref<Row | null>(null);
let familyPeopleRequest = 0;
const mediaPreview = ref<MediaPreview | null>(null);
const operatorForm = reactive({ open: false, authUid: '', displayName: '', email: '', role: 'operator' });

const visibleNav = computed(() => navItems.filter((item) => !['operators', 'audits'].includes(item.key) || operator.value?.role === 'super_admin'));
const currentNav = computed(() => navItems.find((item) => item.key === activeModule.value) || navItems[0]);
const dialogNeedsReason = computed(() => dialog.action === 'reports.resolve' || (
  dialog.action === 'moderation.review' && dialog.payload.decision === 'reject'
) || dialog.action === 'moderation.violate');

function formatDate(value: unknown): string {
  if (!value) return '—';
  const date = new Date(value as string);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('zh-CN', { hour12: false });
}

function formatMoney(cents: unknown): string { return `¥${(Number(cents || 0) / 100).toFixed(2)}`; }

function resetListPagination(): void {
  pageNumber.value = 1;
  pageCursors.value = [''];
  nextCursor.value = '';
  hasMore.value = false;
}

function timeColumnLabel(): string {
  if (activeModule.value === 'users') return '注册时间';
  if (activeModule.value === 'reports') return '提交时间';
  if (activeModule.value === 'moderation') return moderationScope.value === 'reviewed' ? '复核时间' : '提交时间';
  if (activeModule.value === 'deletions') return '申请时间';
  if (activeModule.value === 'audits') return '操作时间';
  return '创建时间';
}

function rowTime(row: Row): unknown {
  if (activeModule.value === 'moderation') return moderationScope.value === 'reviewed' ? row.decidedAt : row.createdAt;
  if (activeModule.value === 'deletions') return row.requestedAt || row.createdAt || row.updatedAt;
  return row.createdAt || row.updatedAt;
}

function statusLabel(value: string): string {
  const labels: Record<string, string> = {
    active: '正常', frozen: '已冻结', archived: '回收站', deleting: '删除中',
    open: '待处理', processing: '处理中', resolved: '已解决', rejected: '已驳回',
    pending: '待执行', failed: '失败', completed: '已完成', cancelled: '已撤销',
    review: '待人工复核', approved: '已通过', disabled: '已停用'
  };
  return labels[value] || value || '—';
}

function commerceStatusLabel(value: string): string {
  const labels: Record<string, string> = { pending: '待确认', fulfilled: '已发货', refunded: '已退款', failed: '失败', closed: '已关闭' };
  return labels[value] || value || '—';
}

function moderationStatusLabel(value: string): string {
  const labels: Record<string, string> = {
    pending: '机器审核中', review: '待人工复核', approved: '已通过', rejected: '已拒绝'
  };
  return labels[value] || statusLabel(value);
}

function reviewSourceLabel(value: string): string {
  if (value === 'manual') return '人工复核';
  if (value === 'review_mode') return '复核模式默认通过';
  return '机器审核';
}

function machineDecisionLabel(value: string): string {
  const labels: Record<string, string> = { pending: '机审结果待回传', pass: '机审通过', risky: '机审提示风险', review: '机审建议复核', skipped: '未调用机审', unavailable: '机审结果不可用' };
  return labels[value] || value || '暂无机审结论';
}

async function loadModerationMode(): Promise<void> {
  const data = await callOps<{ mode: ModerationMode }>('moderation.mode.get');
  moderationMode.value = data.mode === 'review' ? 'review' : 'strict';
}

function roleLabel(value: string): string {
  const labels: Record<string, string> = {
    admin: '管理员', member: '家庭成员', viewer: '访客',
    super_admin: '超级管理员', operator: '运营人员'
  };
  return labels[value] || value || '—';
}

function participationLabel(value: string): string {
  const labels: Record<string, string> = {
    visitor: '访问用户', creator: '创建者', member: '加入者', creator_member: '创建并加入'
  };
  return labels[value] || '访问用户';
}

function participationSummary(row: Row): string {
  if (row.participationType === 'visitor') return '仅访问，尚未参与家谱';
  return `创建 ${row.createdFamilyCount || 0} · 加入 ${row.joinedFamilyCount || 0}`;
}

function targetTypeLabel(value: string): string {
  const labels: Record<string, string> = {
    person: '人物资料', avatar: '人物头像', family: '家谱资料',
    description: '家谱简介', invite: '邀请链接', media: '图片内容'
  };
  return labels[value] || value || '未标明';
}

function genderLabel(value: string): string {
  return value === 'male' ? '男' : value === 'female' ? '女' : '未填写';
}

function lifeStatusLabel(value: string): string {
  return value === 'alive' ? '在世' : value === 'deceased' ? '已故' : '未填写';
}

function avatarStatusLabel(value: string): string {
  const labels: Record<string, string> = {
    none: '无头像', pending: '审核中', review: '待复核', approved: '已通过', rejected: '已拒绝', active: '已通过'
  };
  return labels[value] || '待确认';
}

function operationLabel(value: string): string {
  const labels: Record<string, string> = {
    'ops.family.freeze': '冻结家谱', 'ops.family.unfreeze': '解除冻结',
    'ops.family.person.view': '查看人物资料'
  };
  return labels[value] || value || '运营操作';
}

function personDateText(person: Row, prefix: 'birth' | 'death'): string {
  const info = person?.[prefix + 'DateInfo'];
  if (info?.year) return `${info.calendar === 'lunar' ? '农历' : '公历'} ${info.year} 年${info.precision === 'year' ? '' : `${info.isLeapMonth ? '闰' : ''}${info.month} 月`}${info.precision === 'day' ? `${info.day} 日` : ''}`;
  const legacy = person?.[prefix + 'Date'];
  return legacy ? `公历 ${legacy}` : '';
}

function lifeYears(person: Row): string {
  const birth = personDateText(person, 'birth');
  const death = personDateText(person, 'death');
  if (birth && death) return `${birth}—${death}`;
  if (birth) return `${birth}出生`;
  if (death) return `${death}离世`;
  return '生卒年未填写';
}

async function bootstrap(): Promise<void> {
  try {
    if (!(await hasLoginState())) return;
    const data = await callOps<{ operator: Operator }>('session.me');
    operator.value = data.operator;
    authenticated.value = true;
    await loadModule('dashboard');
  } catch (err) {
    await signOut().catch(() => undefined);
    login.error = getErrorMessage(err, '登录状态无效');
    authenticated.value = false;
  } finally {
    booting.value = false;
  }
}

async function submitLogin(): Promise<void> {
  if (!login.email || !login.password || login.loading) return;
  login.loading = true;
  login.error = '';
  let signedIn = false;
  try {
    await signIn(login.email.trim(), login.password);
    signedIn = true;
    const data = await callOps<{ operator: Operator }>('session.me');
    operator.value = data.operator;
    authenticated.value = true;
    await loadModule('dashboard');
  } catch (err) {
    if (signedIn) await signOut().catch(() => undefined);
    login.error = getErrorMessage(err, '登录失败');
  } finally {
    login.loading = false;
  }
}

async function logout(): Promise<void> {
  if (activeModule.value === 'guides' && !guideManager.value?.canLeave()) return;
  await signOut();
  authenticated.value = false;
  operator.value = null;
  rows.value = [];
}

async function loadModule(module: ModuleKey, direction: 'reset' | 'next' | 'previous' = 'reset'): Promise<void> {
  const previousPageNumber = pageNumber.value;
  const previousCursors = pageCursors.value.slice();
  const previousNextCursor = nextCursor.value;
  const previousHasMore = hasMore.value;
  if (module === 'moderation' && activeModule.value !== 'moderation') moderationScope.value = 'pending';
  activeModule.value = module;
  if (module !== 'moderation') notice.value = '';
  if (direction === 'reset') {
    resetListPagination();
  } else if (direction === 'next') {
    if (!hasMore.value || !nextCursor.value) return;
    pageCursors.value = pageCursors.value.slice(0, pageNumber.value);
    pageCursors.value.push(nextCursor.value);
    pageNumber.value += 1;
  } else {
    if (pageNumber.value <= 1) return;
    pageNumber.value -= 1;
    pageCursors.value = pageCursors.value.slice(0, pageNumber.value);
  }
  loading.value = true;
  error.value = '';
  detail.value = null;
  personDetail.value = null;
  try {
    if (module === 'dashboard') {
      const data = await callOps<{ totals: typeof totals; shareFunnel?: { days: number; items: ShareFunnelItem[] } }>('dashboard.summary');
      Object.assign(totals, data.totals);
      shareFunnel.value = data.shareFunnel || { days: 30, items: [] };
      rows.value = [];
      resetListPagination();
      return;
    }
    if (module === 'analytics') {
      analyticsRefreshKey.value += 1;
      rows.value = [];
      resetListPagination();
      return;
    }
    if (module === 'examples' || module === 'guides' || module === 'feedbackGroup') {
      rows.value = [];
      resetListPagination();
      return;
    }
    const params: Record<string, unknown> = {
      pageSize: 25,
      cursor: pageCursors.value[pageNumber.value - 1] || ''
    };
    if (module === 'moderation') {
      params.scope = moderationScope.value;
      await loadModerationMode();
    }
    if (['users', 'families'].includes(module) && listStatus.value) params.status = listStatus.value;
    if (['reports', 'deletions'].includes(module) && listScope.value) params.scope = listScope.value;
    if (module === 'users' && userParticipationFilter.value !== 'all') params.participationType = userParticipationFilter.value;
    if (module === 'commerce') {
      commerceStats.value = await callOps<Row>('commerce.summary');
      rows.value = []; resetListPagination(); return;
    }
    const data = await callOps<PageResult>(actionByModule[module], params);
    rows.value = data.items;
    nextCursor.value = data.nextCursor;
    hasMore.value = data.hasMore;
  } catch (err) {
    if (direction !== 'reset') {
      pageNumber.value = previousPageNumber;
      pageCursors.value = previousCursors;
      nextCursor.value = previousNextCursor;
      hasMore.value = previousHasMore;
    }
    error.value = err instanceof Error ? err.message : '数据加载失败';
  } finally {
    loading.value = false;
  }
}

function clearListFilters(): void {
  userParticipationFilter.value = 'all';
  listScope.value = '';
  listStatus.value = '';
  moderationScope.value = 'pending';
}

async function navigateModule(module: ModuleKey): Promise<void> {
  if (loading.value) return;
  if (activeModule.value === 'guides' && module !== 'guides' && !guideManager.value?.canLeave()) return;
  clearListFilters();
  await loadModule(module);
}

async function openDashboardList(module: ModuleKey, options: { participationType?: ParticipationFilter; scope?: string; status?: string } = {}): Promise<void> {
  if (loading.value) return;
  clearListFilters();
  if (options.participationType) userParticipationFilter.value = options.participationType;
  if (options.scope) listScope.value = options.scope;
  if (options.status) listStatus.value = options.status;
  await loadModule(module);
}

async function showAllRecords(): Promise<void> {
  if (loading.value) return;
  clearListFilters();
  await loadModule(activeModule.value);
}

function activeFilterDescription(): string {
  if (activeModule.value === 'users') {
    const labels: Record<ParticipationFilter, string> = {
      all: '', visitor: '仅访问未参与用户', participating: '当前参与家谱用户', creator: '创建者', member: '加入者', creator_member: '创建并加入用户'
    };
    const type = labels[userParticipationFilter.value];
    return type || (listStatus.value === 'active' ? '可用用户' : '');
  }
  if (activeModule.value === 'families' && listStatus.value === 'active') return '有效家谱（未归档、未冻结）';
  if (activeModule.value === 'reports' && listScope.value === 'backlog') return '举报待办（待领取或处理中）';
  if (activeModule.value === 'deletions' && listScope.value === 'backlog') return '注销待办（待执行或失败）';
  return '';
}

async function switchUserParticipationFilter(filter: ParticipationFilter): Promise<void> {
  if (userParticipationFilter.value === filter || loading.value) return;
  userParticipationFilter.value = filter;
  listScope.value = '';
  rows.value = [];
  nextCursor.value = '';
  hasMore.value = false;
  await loadModule('users');
}

async function switchModerationScope(scope: ModerationScope): Promise<void> {
  if (moderationScope.value === scope || loading.value) return;
  moderationScope.value = scope;
  mediaPreview.value = null;
  rows.value = [];
  nextCursor.value = '';
  hasMore.value = false;
  await loadModule('moderation');
}

function openAction(title: string, message: string, action: string, payload: Record<string, unknown>, danger = false, confirmText = '确认'): void {
  Object.assign(dialog, { open: true, title, message, reason: '', action, payload, danger, confirmText });
}

async function confirmAction(): Promise<void> {
  if (dialogNeedsReason.value && !dialog.reason.trim()) return;
  loading.value = true;
  try {
    const payload: Record<string, unknown> = { ...dialog.payload };
    if (dialog.action === 'reports.resolve') {
      payload.resolution = dialog.reason.trim();
    }
    if (dialog.action === 'moderation.review' && dialog.payload.decision === 'reject') {
      payload.reason = dialog.reason.trim();
    }
    if (dialog.action === 'moderation.violate') {
      payload.reason = dialog.reason.trim();
    }
    await callOps(dialog.action, payload);
    if (dialog.action === 'moderation.review') {
      notice.value = dialog.payload.decision === 'approve'
        ? '内容已通过，审核结果已写入审核记录。'
        : '内容已拒绝，审核结果和原因已写入审核记录。';
      mediaPreview.value = null;
    }
    if (dialog.action === 'moderation.mode.set') {
      moderationMode.value = dialog.payload.mode === 'review' ? 'review' : 'strict';
      notice.value = moderationMode.value === 'review' ? '已切换为复核模式，新上传图片会默认通过并记录机审结论。' : '已切换为审核模式，新上传图片将按机器审核流程处理。';
    }
    if (dialog.action === 'moderation.violate') {
      notice.value = '图片已标记违规并停止向用户展示，原文件已保留供调查。';
      mediaPreview.value = null;
    }
    dialog.open = false;
    await loadModule(activeModule.value);
  } catch (err) {
    error.value = err instanceof Error ? err.message : '操作失败';
  } finally {
    loading.value = false;
  }
}

async function viewUser(row: Row): Promise<void> {
  try {
    detail.value = await callOps<Row>('users.detail', { userId: row._id });
    detailKind.value = 'user';
  } catch (err) {
    error.value = err instanceof Error ? err.message : '详情加载失败';
  }
}

async function viewOrder(row: Row): Promise<void> {
  try {
    detail.value = await callOps<Row>('commerce.detail', { orderId: row._id });
    detailKind.value = 'order';
  } catch (err) {
    error.value = err instanceof Error ? err.message : '订单详情加载失败';
  }
}

async function viewFamily(row: Row): Promise<void> {
  try {
    detail.value = await callOps<Row>('families.detail', { familyId: row._id });
    detailKind.value = 'family';
    personDetail.value = null;
    Object.assign(familyPeople, { familyId: row._id, keyword: '', items: [], nextCursor: '', hasMore: false, error: '' });
    await loadFamilyPeople(true);
  } catch (err) {
    error.value = err instanceof Error ? err.message : '家谱详情加载失败';
  }
}

async function loadFamilyPeople(reset = false): Promise<void> {
  if (!familyPeople.familyId || familyPeople.loading) return;
  const request = ++familyPeopleRequest;
  familyPeople.loading = true;
  familyPeople.error = '';
  if (reset) {
    familyPeople.items = [];
    familyPeople.nextCursor = '';
    familyPeople.hasMore = false;
  }
  try {
    const data = await callOps<PageResult>('families.persons', {
      familyId: familyPeople.familyId,
      keyword: familyPeople.keyword.trim(),
      pageSize: 20,
      cursor: reset ? '' : familyPeople.nextCursor
    });
    if (request !== familyPeopleRequest) return;
    familyPeople.items = reset ? data.items : familyPeople.items.concat(data.items);
    familyPeople.nextCursor = data.nextCursor;
    familyPeople.hasMore = data.hasMore;
  } catch (err) {
    if (request === familyPeopleRequest) familyPeople.error = err instanceof Error ? err.message : '人物列表加载失败';
  } finally {
    if (request === familyPeopleRequest) familyPeople.loading = false;
  }
}

async function searchFamilyPeople(): Promise<void> {
  familyPeopleRequest += 1;
  familyPeople.loading = false;
  await loadFamilyPeople(true);
}

async function viewFamilyPerson(person: Row): Promise<void> {
  try {
    personDetail.value = await callOps<Row>('families.personDetail', {
      familyId: familyPeople.familyId,
      personId: person._id
    });
  } catch (err) {
    familyPeople.error = err instanceof Error ? err.message : '人物详情加载失败';
  }
}

async function previewMedia(row: Row): Promise<void> {
  try {
    const preview = await callOps<MediaPreview>('moderation.getUrl', {
      taskId: row._id
    });
    mediaPreview.value = { ...row, ...preview };
  } catch (err) {
    error.value = err instanceof Error ? err.message : '内容预览失败';
  }
}

async function viewReport(row: Row): Promise<void> {
  try {
    detail.value = await callOps<Row>('reports.detail', { reportId: row._id });
    detailKind.value = 'report';
  } catch (err) {
    error.value = err instanceof Error ? err.message : '举报详情加载失败';
  }
}

async function createOperator(): Promise<void> {
  if (!operatorForm.authUid || !operatorForm.displayName) return;
  try {
    await callOps('operators.create', {
      authUid: operatorForm.authUid.trim(),
      displayName: operatorForm.displayName.trim(),
      email: operatorForm.email.trim(),
      role: operatorForm.role
    });
    operatorForm.open = false;
    operatorForm.authUid = '';
    operatorForm.displayName = '';
    operatorForm.email = '';
    await loadModule('operators');
  } catch (err) {
    error.value = err instanceof Error ? err.message : '创建失败';
  }
}

onMounted(bootstrap);
</script>

<template>
  <div v-if="booting" class="boot-screen"><div class="spinner"></div><p>正在验证运营身份...</p></div>

  <main v-else-if="!authenticated" class="login-page">
    <section class="login-copy"><div class="brand-mark">谱</div><p class="eyebrow">YOUPU OPERATIONS</p><h1>让每一份家谱<br />都被稳妥地守护</h1><p>查看用户增长、家谱活跃与付费数据，处理安全、举报与数据权利工单。</p></section>
    <form class="login-card" aria-describedby="login-help login-error" @submit.prevent="submitLogin">
      <div><p class="eyebrow">运营人员登录</p><h2>欢迎回来</h2><p class="muted">仅限白名单中的 CloudBase 邮箱账号。</p></div>
      <label>邮箱<input v-model="login.email" type="email" inputmode="email" autocomplete="username" autocapitalize="none" spellcheck="false" placeholder="operator@example.com" :disabled="login.loading" required /></label>
      <label>密码<input v-model="login.password" type="password" autocomplete="current-password" placeholder="请输入密码" :disabled="login.loading" required /></label>
      <p id="login-help" class="login-help">账号需同时存在于 CloudBase 用户列表和运营白名单中。</p>
      <p v-if="login.error" id="login-error" class="form-error" role="alert" aria-live="polite">{{ login.error }}</p>
      <button class="primary" type="submit" :disabled="login.loading">{{ login.loading ? '正在验证...' : '安全登录' }}</button>
    </form>
  </main>

  <div v-else class="app-shell" :class="{ 'sidebar-collapsed': sidebarCollapsed }">
    <aside class="sidebar" aria-label="运营后台侧栏">
      <div class="sidebar-heading">
        <div v-show="!sidebarCollapsed" class="sidebar-brand"><div class="brand-mark small">谱</div><div><strong>有谱</strong><span>运营控制台</span></div></div>
        <button class="sidebar-toggle" type="button" :aria-label="sidebarCollapsed ? '展开目录' : '收起目录'" :title="sidebarCollapsed ? '展开目录' : '收起目录'" :aria-expanded="!sidebarCollapsed" aria-controls="operations-navigation" @click="sidebarCollapsed = !sidebarCollapsed">
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path :d="sidebarCollapsed ? 'm9 6 6 6-6 6' : 'm15 6-6 6 6 6'" /></svg>
        </button>
      </div>
      <nav v-show="!sidebarCollapsed" id="operations-navigation" class="sidebar-nav" aria-label="运营模块"><button v-for="item in visibleNav" :key="item.key" :class="{ active: activeModule === item.key }" @click="navigateModule(item.key)"><span>{{ item.label }}</span><small>{{ item.caption }}</small></button></nav>
      <div v-show="!sidebarCollapsed" class="operator-card"><div class="operator-avatar">{{ operator?.displayName?.slice(0, 1) }}</div><div class="operator-info"><strong :title="operator?.displayName">{{ operator?.displayName }}</strong><span>{{ operator?.role === 'super_admin' ? '超级管理员' : '运营人员' }}</span></div><button @click="logout">退出</button></div>
    </aside>

    <main class="workspace">
      <header><div><p class="eyebrow">{{ currentNav.caption }}</p><h1>{{ currentNav.label }}</h1></div><div class="header-actions"><button v-if="activeModule === 'operators' && operator?.role === 'super_admin'" class="primary compact" @click="operatorForm.open = true">新增运营账号</button><button class="secondary compact" :disabled="loading || (activeModule === 'analytics' && analyticsLoading)" @click="showAllRecords">刷新数据</button></div></header>

      <p v-if="error" class="alert">{{ error }} <button @click="error = ''">关闭</button></p>
      <p v-if="notice" class="alert success" role="status">{{ notice }} <button @click="notice = ''">关闭</button></p>

      <DataManager v-if="activeModule === 'analytics'" :refresh-key="analyticsRefreshKey" @loading="analyticsLoading = $event" @view-user="viewUser" @view-family="viewFamily" @view-order="viewOrder" />

      <section v-if="activeModule === 'dashboard'" class="dashboard-grid">
        <button class="dashboard-card" :disabled="loading" @click="openDashboardList('users', { status: 'active' })"><span>可用用户总数</span><strong>{{ totals.activeUsers }}</strong><small>已进入小程序的可用用户</small><em>查看列表 →</em></button>
        <button class="dashboard-card" :disabled="loading" @click="openDashboardList('users', { status: 'active', participationType: 'participating' })"><span>当前参与家谱用户</span><strong>{{ totals.currentParticipatingUsers }}</strong><small>创建或加入有效家谱</small><em>查看列表 →</em></button>
        <button class="dashboard-card" :disabled="loading" @click="openDashboardList('users', { status: 'active', participationType: 'visitor' })"><span>仅访问未参与用户</span><strong>{{ totals.visitorUsers }}</strong><small>已进入，尚未参与家谱</small><em>查看列表 →</em></button>
        <button class="dashboard-card" :disabled="loading" @click="openDashboardList('families', { status: 'active' })"><span>有效家谱总数</span><strong>{{ totals.activeFamilies }}</strong><small>未归档、未冻结</small><em>查看列表 →</em></button>
        <button class="dashboard-card" :disabled="loading" :class="{ attention: totals.reportBacklog > 0 }" @click="openDashboardList('reports', { scope: 'backlog' })"><span>举报待办</span><strong>{{ totals.reportBacklog }}</strong><small>待领取或处理中</small><em>查看列表 →</em></button>
        <button class="dashboard-card" :disabled="loading" :class="{ attention: totals.moderationBacklog > 0 }" @click="openDashboardList('moderation')"><span>内容复核</span><strong>{{ totals.moderationBacklog }}</strong><small>机器疑似与审核中</small><em>查看列表 →</em></button>
        <button class="dashboard-card" :disabled="loading" :class="{ attention: totals.deletionBacklog > 0 }" @click="openDashboardList('deletions', { scope: 'backlog' })"><span>注销任务</span><strong>{{ totals.deletionBacklog }}</strong><small>待执行或失败</small><em>查看列表 →</em></button>
        <article class="principle-card"><span>今日原则</span><strong>访问可追溯</strong><small>查看家庭资料时自动记录运营账号与访问对象。</small></article>
      </section>
      <section v-if="activeModule === 'dashboard'" class="share-funnel-card">
        <div class="share-funnel-heading"><div><p class="eyebrow">SHARE FUNNEL</p><h2>近 {{ shareFunnel.days }} 天分享回流</h2></div><small>仅统计聚合计数，不保存分享内容或个人身份。</small></div>
        <div v-if="shareFunnel.items.length" class="table-wrap"><table><thead><tr><th>分享卡</th><th>已准备</th><th>已发送</th><th>已打开</th><th>打开率</th><th>转化</th><th>转化率</th></tr></thead><tbody><tr v-for="item in shareFunnel.items" :key="item.kind"><td><strong>{{ item.label }}</strong><small>{{ item.conversionLabel }}转化</small></td><td>{{ item.prepared }}</td><td>{{ item.sent }}</td><td>{{ item.opened }}</td><td>{{ item.openRate }}%</td><td>{{ item.converted }}</td><td>{{ item.conversionRate }}%</td></tr></tbody></table></div>
        <p v-else class="share-funnel-empty">分享卡产生数据后，会在这里显示近 30 天的回流漏斗。</p>
      </section>

      <ExampleManager v-else-if="activeModule === 'examples'" :is-super-admin="operator?.role === 'super_admin'" />
      <GuideManager v-else-if="activeModule === 'guides'" ref="guideManager" />
      <FeedbackGroupManager v-else-if="activeModule === 'feedbackGroup'" />

      <section v-else-if="activeModule === 'commerce'" class="commerce-module">
        <div class="dashboard-grid">
          <article class="dashboard-card"><span>本月 GMV</span><strong>{{ formatMoney(commerceStats.gmvCents) }}</strong><small>净收入 {{ formatMoney(commerceStats.netCents) }}</small></article>
          <article class="dashboard-card"><span>退款</span><strong>{{ formatMoney(commerceStats.refundCents) }}</strong><small>{{ commerceStats.refundedCount || 0 }} 笔退款订单</small></article>
          <article class="dashboard-card"><span>支付转化</span><strong>{{ commerceStats.conversionRate || 0 }}%</strong><small>{{ commerceStats.fulfilledCount || 0 }} / {{ commerceStats.orderCount || 0 }} 笔</small></article>
          <article class="dashboard-card"><span>有效个人会员</span><strong>{{ commerceStats.activePersonalMembers || 0 }}</strong><small>期限与永久会员合计</small></article>
          <article class="dashboard-card"><span>存量会员家谱</span><strong>{{ commerceStats.activeMemberFamilies || 0 }}</strong><small>期限与永久会员合计</small></article>
          <article class="dashboard-card" :class="{ attention: commerceStats.alertLevel }"><span>月支付额度</span><strong>{{ commerceStats.monthlyLimitPercent || 0 }}%</strong><small>上限 {{ formatMoney(commerceStats.monthlyLimitCents) }}<template v-if="commerceStats.alertLevel"> · 已触发 {{ commerceStats.alertLevel }}% 告警</template></small></article>
        </div>
        <div class="share-funnel-card"><div class="share-funnel-heading"><div><p class="eyebrow">SKU MIX</p><h2>本月商品结构</h2></div><small>价格由用户 API 服务端商品目录决定，后台不可修改。</small></div><div class="table-wrap"><table><thead><tr><th>商品</th><th>订单</th><th>GMV</th></tr></thead><tbody><tr v-for="item in commerceStats.sku || []" :key="item.productId"><td><strong>{{ item.name }}</strong><small>{{ item.productId }}</small></td><td>{{ item.orders }}</td><td>{{ formatMoney(item.gmvCents) }}</td></tr></tbody></table></div></div>
        <MembershipManager :is-super-admin="operator?.role === 'super_admin'" />
      </section>

      <section v-else-if="activeModule !== 'analytics'" class="table-card">
        <div v-if="activeFilterDescription()" class="active-filter"><span>当前查看：{{ activeFilterDescription() }}</span><button :disabled="loading" @click="showAllRecords">查看全部</button></div>
        <div v-if="activeModule === 'users'" class="moderation-tabs" role="tablist" aria-label="用户家谱参与筛选">
          <button v-for="filter in ([['all', '全部'], ['visitor', '仅访问'], ['participating', '参与中'], ['creator', '创建者'], ['member', '加入者'], ['creator_member', '创建并加入']] as Array<[ParticipationFilter, string]>)" :key="filter[0]" role="tab" :aria-selected="userParticipationFilter === filter[0]" :class="{ active: userParticipationFilter === filter[0] }" :disabled="loading" @click="switchUserParticipationFilter(filter[0])">{{ filter[1] }}</button>
        </div>
        <div v-if="activeModule === 'moderation'" class="moderation-tabs" role="tablist" aria-label="内容复核视图">
          <button role="tab" :aria-selected="moderationScope === 'pending'" :class="{ active: moderationScope === 'pending' }" :disabled="loading" @click="switchModerationScope('pending')">待复核</button>
          <button role="tab" :aria-selected="moderationScope === 'reviewed'" :class="{ active: moderationScope === 'reviewed' }" :disabled="loading" @click="switchModerationScope('reviewed')">审核记录</button>
        </div>
        <div v-if="activeModule === 'moderation'" class="moderation-mode">
          <div><strong>图片{{ moderationMode === 'review' ? '复核模式' : '审核模式' }}</strong><small>{{ moderationMode === 'review' ? '新上传图片会默认通过；机审结论仅记录，不会自动下架。' : '新上传图片需等待机器审核或人工复核后展示。' }}</small></div>
          <div v-if="operator?.role === 'super_admin'" class="mode-switch" role="group" aria-label="图片审核模式">
            <button :class="{ active: moderationMode === 'strict' }" :disabled="loading || moderationMode === 'strict'" @click="openAction('切换为审核模式', '仅影响之后的新上传图片；既有待审任务将继续按原流程处理。', 'moderation.mode.set', { mode: 'strict' })">审核模式</button>
            <button :class="{ active: moderationMode === 'review' }" :disabled="loading || moderationMode === 'review'" @click="openAction('切换为复核模式', '仅影响之后的新上传图片。图片会默认通过，机审结论只会记录在审核历史中。', 'moderation.mode.set', { mode: 'review' }, true, '确认切换')">复核模式</button>
          </div>
          <small v-else>仅超级管理员可切换模式。</small>
        </div>
        <div v-if="loading && !rows.length" class="loading-state"><div class="spinner"></div><p>正在读取数据...</p></div>
        <div v-else-if="!rows.length" class="empty-state"><div>空</div><h3>{{ activeModule === 'moderation' && moderationScope === 'pending' ? '当前没有待复核内容' : '当前没有记录' }}</h3><p>{{ activeModule === 'moderation' && moderationScope === 'reviewed' ? '人工复核和机器审核完成后会显示在这里。' : '新的数据会自动显示在这里。' }}</p></div>
        <div v-else class="table-wrap">
          <table>
            <thead><tr><th>标识 / 名称</th><th>类型 / 角色</th><th v-if="activeModule === 'moderation' && moderationScope === 'reviewed'">预览</th><th v-if="activeModule === 'families'">用户数</th><th v-if="activeModule === 'families'">成员数</th><th v-if="activeModule === 'users'">家谱参与</th><th>状态</th><th>{{ timeColumnLabel() }}</th><th>操作</th></tr></thead>
            <tbody>
              <tr v-for="row in rows" :key="row._id">
                <td><strong>{{ row.name || row.nickName || row.displayName || row.actorName || row.identity || row.targetType || row.action || row._id }}</strong><small>{{ row.email || row.actorId || row.reason || row.summary || row.familyId || row._id }}</small></td>
                <td><template v-if="activeModule === 'moderation'"><span>{{ row.kind }}</span><small v-if="moderationScope === 'reviewed'" class="source-tag" :class="row.reviewSource">{{ reviewSourceLabel(row.reviewSource) }}</small></template><template v-else>{{ row.role || row.kind || row.objectType || row.targetType || '—' }}</template></td>
                <td v-if="activeModule === 'moderation' && moderationScope === 'reviewed'" class="moderation-thumbnail"><button v-if="row.thumbnailUrl" :aria-label="'查看图片大图'" @click="previewMedia(row)"><img :src="row.thumbnailUrl" alt="审核图片预览" /></button><span v-else>无预览</span></td>
                <td v-if="activeModule === 'families'"><strong>{{ row.userCount || 0 }}</strong><small>已加入用户</small></td>
                <td v-if="activeModule === 'families'"><strong>{{ row.memberCount || 0 }}</strong><small>谱内成员</small></td>
                <td v-if="activeModule === 'users'"><strong>{{ participationLabel(row.participationType) }}</strong><small>{{ participationSummary(row) }}</small></td>
                <td><span class="status" :class="row.status || row.moderationStatus">{{ activeModule === 'moderation' ? moderationStatusLabel(row.moderationStatus) : statusLabel(row.status || row.moderationStatus) }}</span></td>
                <td>{{ formatDate(rowTime(row)) }}</td>
                <td class="row-actions">
                  <button v-if="activeModule === 'users'" @click="viewUser(row)">查看</button>
                  <button v-if="activeModule === 'users' && operator?.role === 'super_admin' && ['active','frozen'].includes(row.status)" :class="{ danger: row.status !== 'frozen' }" @click="openAction(row.status === 'frozen' ? '解除用户冻结' : '冻结用户', '该操作会立即影响用户访问。', 'users.freeze', { userId: row._id, freeze: row.status !== 'frozen' }, row.status !== 'frozen')">{{ row.status === 'frozen' ? '解冻' : '冻结' }}</button>
                  <button v-if="activeModule === 'families'" @click="viewFamily(row)">查看</button>
                  <button v-if="activeModule === 'families' && operator?.role === 'super_admin' && ['active','archived','frozen'].includes(row.status)" :class="{ danger: row.status !== 'frozen' }" @click="openAction(row.status === 'frozen' ? '解除家谱冻结' : '冻结家谱', '运营人员不能修改家谱内容，只能控制访问状态。', 'families.freeze', { familyId: row._id, freeze: row.status !== 'frozen' }, row.status !== 'frozen')">{{ row.status === 'frozen' ? '解冻' : '冻结' }}</button>
                  <button v-if="activeModule === 'reports' && row.status === 'open'" @click="openAction('领取举报工单', '领取后工单将进入处理中。', 'reports.assign', { reportId: row._id })">领取</button>
                  <button v-if="activeModule === 'reports'" @click="viewReport(row)">详情</button>
                  <button v-if="activeModule === 'reports' && ['open','processing'].includes(row.status)" @click="openAction('解决举报', '填写处理结论，用户将看到工单已完成。', 'reports.resolve', { reportId: row._id, decision: 'resolve', resolution: '' })">解决</button>
                  <button v-if="activeModule === 'reports' && ['open','processing'].includes(row.status)" @click="openAction('驳回举报', '确认举报不成立并填写理由。', 'reports.resolve', { reportId: row._id, decision: 'reject', resolution: '' }, true, '驳回')">驳回</button>
                  <button v-if="activeModule === 'moderation'" @click="previewMedia(row)">{{ moderationScope === 'reviewed' ? '查看记录' : '受控预览' }}</button>
                  <button v-if="activeModule === 'moderation' && moderationScope === 'pending'" @click="openAction('通过内容', '确认内容符合产品规范。', 'moderation.review', { taskId: row._id, decision: 'approve' })">通过</button>
                  <button v-if="activeModule === 'moderation' && moderationScope === 'pending'" class="danger" @click="openAction('拒绝内容', '拒绝后内容不会向家庭成员展示，请填写人工复核原因。', 'moderation.review', { taskId: row._id, decision: 'reject' }, true, '拒绝')">拒绝</button>
                  <button v-if="activeModule === 'moderation' && moderationScope === 'reviewed' && row.canViolate" class="danger" @click="openAction('违规并删除', '图片将立即停止向用户展示，原文件将保留供调查。请填写违规原因。', 'moderation.violate', { taskId: row._id }, true, '违规并删除')">违规并删除</button>
                  <button v-if="activeModule === 'deletions' && row.status === 'failed' && operator?.role === 'super_admin'" @click="openAction('重试注销', '任务会由后台维护函数重新执行。', 'deletions.retry', { deletionId: row._id }, true, '重试')">重试</button>
                  <button v-if="activeModule === 'operators' && row.status === 'active'" class="danger" @click="openAction('停用运营账号', '该账号将立即失去运营后台访问权限。', 'operators.disable', { operatorId: row._id }, true, '停用')">停用</button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-if="rows.length" class="pagination" aria-label="列表分页">
          <span>本页 {{ rows.length }} 条</span>
          <div>
            <button :disabled="loading || pageNumber === 1" @click="loadModule(activeModule, 'previous')">上一页</button>
            <strong>第 {{ pageNumber }} 页</strong>
            <button :disabled="loading || !hasMore" @click="loadModule(activeModule, 'next')">下一页</button>
          </div>
        </div>
      </section>

      <section v-if="detail" class="detail-drawer">
        <button class="drawer-close" aria-label="关闭详情" @click="detail = null">×</button>

        <template v-if="detailKind === 'user'">
          <div class="detail-hero">
            <div class="detail-avatar">{{ (detail.user?.nickName || '用').slice(0, 1) }}</div>
            <div class="detail-heading">
              <p class="eyebrow">用户资料 · 已脱敏</p>
              <h2>{{ detail.user?.nickName || '未设置昵称' }}</h2>
              <span class="status" :class="detail.user?.status">{{ statusLabel(detail.user?.status) }}</span>
            </div>
          </div>

          <div class="detail-stats three">
            <article><span>创建家谱</span><strong>{{ detail.user?.createdFamilyCount || 0 }}</strong><small>当前有效家谱</small></article>
            <article><span>加入家谱</span><strong>{{ detail.user?.joinedFamilyCount || 0 }}</strong><small>不含自己创建的家谱</small></article>
            <article><span>当前参与</span><strong>{{ detail.user?.activeFamilyCount || 0 }}</strong><small>{{ participationLabel(detail.user?.participationType) }}</small></article>
          </div>

          <section class="detail-section">
            <div class="detail-section-title"><h3>账号信息</h3><span>基础资料</span></div>
            <dl class="detail-info-grid">
              <div><dt>用户 ID</dt><dd>{{ detail.user?._id || '—' }}</dd></div>
              <div><dt>身份标识</dt><dd>{{ detail.user?.identity || '—' }}</dd></div>
              <div><dt>首次进入时间</dt><dd>{{ formatDate(detail.user?.createdAt) }}</dd></div>
              <div><dt>最近更新</dt><dd>{{ formatDate(detail.user?.updatedAt) }}</dd></div>
            </dl>
          </section>

          <section class="detail-section">
            <div class="detail-section-title"><h3>家谱参与记录</h3><span>{{ detail.memberships?.length || 0 }} 项</span></div>
            <div v-if="detail.memberships?.length" class="detail-list">
              <article v-for="item in detail.memberships" :key="`${item.familyId}-${item.role}`">
                <div><strong>{{ item.familyId || '未知家谱' }}</strong><small>加入于 {{ formatDate(item.joinedAt) }}</small></div>
                <span class="detail-role">{{ item.participationSource === 'created' ? '创建' : '加入' }} · {{ roleLabel(item.role) }}</span>
                <span class="status" :class="item.status">{{ statusLabel(item.status) }}</span>
              </article>
            </div>
            <p v-else class="detail-empty">该用户尚未加入任何家谱。</p>
          </section>
        </template>

        <template v-else-if="detailKind === 'family'">
          <div class="detail-hero">
            <div class="detail-avatar family">谱</div>
            <div class="detail-heading">
              <p class="eyebrow">家谱资料 · 已脱敏</p>
              <h2>{{ detail.family?.name || '未命名家谱' }}</h2>
              <span class="status" :class="detail.family?.status">{{ statusLabel(detail.family?.status) }}</span>
            </div>
          </div>

          <div class="detail-stats three">
            <article><span>人物数量</span><strong>{{ detail.family?.personCount || 0 }}</strong><small>谱内人物</small></article>
            <article><span>关系数量</span><strong>{{ detail.family?.relationCount || 0 }}</strong><small>已建立关系</small></article>
            <article><span>协作者</span><strong>{{ detail.collaborators?.length || 0 }}</strong><small>有效家庭成员</small></article>
          </div>

          <section class="detail-section">
            <div class="detail-section-title"><h3>家谱信息</h3><span>基础资料</span></div>
            <dl class="detail-info-grid">
              <div class="wide"><dt>家谱 ID</dt><dd>{{ detail.family?._id || '—' }}</dd></div>
              <div><dt>创建时间</dt><dd>{{ formatDate(detail.family?.createdAt) }}</dd></div>
              <div><dt>最近更新</dt><dd>{{ formatDate(detail.family?.updatedAt) }}</dd></div>
            </dl>
          </section>

          <section class="detail-section">
            <div class="detail-section-title"><h3>家庭协作者</h3><span>{{ detail.collaborators?.length || 0 }} 人</span></div>
            <div v-if="detail.collaborators?.length" class="detail-list collaborators">
              <article v-for="(item, index) in detail.collaborators" :key="`${item.displayName}-${item.role}-${index}`">
                <div class="mini-avatar">{{ (item.displayName || '家').slice(0, 1) }}</div>
                <div><strong>{{ item.displayName || '家人' }}</strong><small>{{ roleLabel(item.role) }}</small></div>
                <span class="status" :class="item.status">{{ statusLabel(item.status) }}</span>
              </article>
            </div>
            <p v-else class="detail-empty">当前没有有效协作者。</p>
          </section>

          <section class="detail-section people-section">
            <div class="detail-section-title"><h3>谱内人物</h3><span>最多显示 20 人/页</span></div>
            <form class="person-search" @submit.prevent="searchFamilyPeople">
              <input v-model="familyPeople.keyword" maxlength="40" placeholder="输入姓名搜索" aria-label="搜索谱内人物" />
              <button class="primary compact" type="submit" :disabled="familyPeople.loading">搜索</button>
            </form>
            <p v-if="familyPeople.error" class="inline-error">{{ familyPeople.error }}</p>
            <div v-if="familyPeople.items.length" class="person-list">
              <article v-for="person in familyPeople.items" :key="person._id">
                <div class="mini-avatar person">{{ (person.name || '人').slice(0, 1) }}</div>
                <div class="person-main">
                  <div><strong>{{ person.name || '未命名人物' }}</strong><span v-if="person.isStartPerson" class="origin-tag">起始人物</span></div>
                  <small>{{ genderLabel(person.gender) }} · {{ lifeStatusLabel(person.lifeStatus) }} · {{ lifeYears(person) }}</small>
                </div>
                <div class="person-meta"><strong>{{ person.relationCount || 0 }}</strong><small>条关系</small></div>
                <span class="avatar-state" :class="person.avatarStatus">{{ avatarStatusLabel(person.avatarStatus) }}</span>
                <button @click="viewFamilyPerson(person)">详情</button>
              </article>
            </div>
            <div v-else-if="familyPeople.loading" class="inline-loading"><div class="spinner small"></div><span>正在加载人物…</span></div>
            <p v-else class="detail-empty">{{ familyPeople.keyword ? '没有找到匹配的人物。' : '当前家谱还没有人物资料。' }}</p>
            <button v-if="familyPeople.hasMore" class="load-more people-more" :disabled="familyPeople.loading" @click="loadFamilyPeople(false)">{{ familyPeople.loading ? '加载中…' : '加载更多人物' }}</button>
          </section>

          <section class="detail-section">
            <div class="detail-section-title"><h3>举报与内容风险</h3><span>当前待办</span></div>
            <div class="risk-grid">
              <article :class="{ attention: (detail.risk?.reportBacklog || 0) > 0 }"><span>待处理举报</span><strong>{{ detail.risk?.reportBacklog || 0 }}</strong><small>{{ detail.risk?.reportBacklog ? '需要运营跟进' : '当前无待办' }}</small></article>
              <article :class="{ attention: (detail.risk?.moderationBacklog || 0) > 0 }"><span>内容待复核</span><strong>{{ detail.risk?.moderationBacklog || 0 }}</strong><small>{{ detail.risk?.moderationBacklog ? '需要人工判断' : '当前无待办' }}</small></article>
            </div>
          </section>

          <section class="detail-section">
            <div class="detail-section-title"><h3>最近运营记录</h3><span>最近 5 条</span></div>
            <div v-if="detail.recentOperations?.length" class="operation-list">
              <article v-for="item in detail.recentOperations" :key="item._id">
                <div class="operation-dot"></div>
                <div><strong>{{ operationLabel(item.action) }}</strong><small>{{ item.actorAccount }} · {{ formatDate(item.createdAt) }}</small></div>
                <span>{{ item.summary || '运营操作' }}</span>
              </article>
            </div>
            <p v-else class="detail-empty">暂无需要展示的运营动作。</p>
          </section>
        </template>

        <template v-else-if="detailKind === 'order'">
          <div class="detail-hero"><div class="detail-heading"><p class="eyebrow">订单资料</p><h2>{{ detail.productName }}</h2><span class="status" :class="detail.status">{{ commerceStatusLabel(detail.status) }}</span></div></div>
          <section class="detail-section"><dl class="detail-info-grid">
            <div class="wide"><dt>订单 ID</dt><dd>{{ detail._id }}</dd></div><div class="wide"><dt>家谱 ID</dt><dd>{{ detail.familyId }}</dd></div>
            <div><dt>金额</dt><dd>{{ formatMoney(detail.priceCents) }}</dd></div><div><dt>支付环境</dt><dd>{{ detail.paymentMode }}</dd></div>
            <div><dt>创建</dt><dd>{{ formatDate(detail.createdAt) }}</dd></div><div><dt>支付</dt><dd>{{ formatDate(detail.paidAt) }}</dd></div>
            <div><dt>退款</dt><dd>{{ formatDate(detail.refundedAt) }}</dd></div><div><dt>查单状态</dt><dd>{{ detail.reconcileStatus || '—' }}</dd></div>
          </dl></section>
        </template>

        <template v-else>
          <div class="detail-hero report">
            <div class="detail-avatar report">举</div>
            <div class="detail-heading">
              <p class="eyebrow">举报资料</p>
              <h2>{{ detail.reason || `${targetTypeLabel(detail.targetType)}举报` }}</h2>
              <span class="status" :class="detail.status">{{ statusLabel(detail.status) }}</span>
            </div>
          </div>

          <section class="detail-section">
            <div class="detail-section-title"><h3>定位信息</h3><span>{{ targetTypeLabel(detail.targetType) }}</span></div>
            <dl class="detail-info-grid">
              <div class="wide"><dt>举报 ID</dt><dd>{{ detail._id || '—' }}</dd></div>
              <div class="wide"><dt>关联家谱</dt><dd>{{ detail.familyId || '—' }}</dd></div>
              <div><dt>举报对象</dt><dd>{{ targetTypeLabel(detail.targetType) }}</dd></div>
              <div><dt>对象 ID</dt><dd>{{ detail.targetId || '—' }}</dd></div>
              <div><dt>举报用户</dt><dd>{{ detail.reporterId || '—' }}</dd></div>
              <div><dt>提交时间</dt><dd>{{ formatDate(detail.createdAt) }}</dd></div>
              <div><dt>最近更新</dt><dd>{{ formatDate(detail.updatedAt) }}</dd></div>
            </dl>
          </section>

          <section class="detail-section">
            <div class="detail-section-title"><h3>举报内容</h3><span>用户提交</span></div>
            <div class="detail-copy"><strong>举报原因</strong><p>{{ detail.reason || '未填写举报原因' }}</p></div>
            <div class="detail-copy"><strong>补充说明</strong><p>{{ detail.detail || '没有补充说明' }}</p></div>
          </section>

          <section v-if="detail.resolution" class="detail-section resolution">
            <div class="detail-section-title"><h3>处理结果</h3><span>{{ statusLabel(detail.status) }}</span></div>
            <p>{{ detail.resolution }}</p>
          </section>
        </template>
      </section>
    </main>

    <div v-if="dialog.open" class="modal-mask" @click.self="dialog.open = false"><section class="modal"><p class="eyebrow">二次确认</p><h2>{{ dialog.title }}</h2><p>{{ dialog.message }}</p><label v-if="dialogNeedsReason">{{ dialog.action === 'reports.resolve' ? '处理结论' : dialog.action === 'moderation.violate' ? '违规原因' : '拒绝原因' }}<textarea v-model="dialog.reason" :maxlength="dialog.action === 'reports.resolve' ? 300 : 200" :placeholder="dialog.action === 'reports.resolve' ? '填写给举报用户查看的处理结果' : dialog.action === 'moderation.violate' ? '填写图片违规的具体原因' : '填写内容不符合规范的具体原因'"></textarea></label><div class="modal-actions"><button class="secondary" @click="dialog.open = false">取消</button><button :class="dialog.danger ? 'danger-button' : 'primary'" :disabled="dialogNeedsReason && !dialog.reason.trim()" @click="confirmAction">{{ dialog.confirmText }}</button></div></section></div>

    <div v-if="mediaPreview" class="modal-mask" @click.self="mediaPreview = null">
      <section class="modal media-modal">
        <p class="eyebrow">{{ moderationScope === 'reviewed' ? '审核记录' : '内容预览' }}</p>
        <h2>{{ moderationScope === 'reviewed' ? `${mediaPreview.type === 'text' ? '文字' : '图片'}审核详情` : `待复核${mediaPreview.type === 'text' ? '文字' : '图片'}` }}</h2>
        <dl v-if="moderationScope === 'reviewed'" class="detail-info-grid moderation-record">
          <div class="wide"><dt>任务 ID</dt><dd>{{ mediaPreview.taskId }}</dd></div>
          <div class="wide"><dt>关联家谱</dt><dd>{{ mediaPreview.familyId || '未关联家谱' }}</dd></div>
          <div><dt>审核结果</dt><dd><span class="status" :class="mediaPreview.status">{{ moderationStatusLabel(mediaPreview.status) }}</span></dd></div>
          <div><dt>审核来源</dt><dd>{{ reviewSourceLabel(mediaPreview.reviewSource) }}</dd></div>
          <div><dt>审核人</dt><dd>{{ mediaPreview.reviewerName || '系统审核' }}</dd></div>
          <div><dt>审核时间</dt><dd>{{ formatDate(mediaPreview.decidedAt) }}</dd></div>
          <div><dt>机审结论</dt><dd>{{ machineDecisionLabel(mediaPreview.machineDecision) }}</dd></div>
          <div class="wide"><dt>审核结论</dt><dd>{{ mediaPreview.reviewReason || '未记录具体结论' }}</dd></div>
        </dl>
        <img v-if="mediaPreview.available && mediaPreview.type === 'image'" :src="mediaPreview.url" alt="受控查看的家庭图片" />
        <pre v-else-if="mediaPreview.available && mediaPreview.type === 'text'" class="moderation-text">{{ mediaPreview.text }}</pre>
        <div v-else class="moderation-unavailable"><strong>原内容已不可查看</strong><p>{{ mediaPreview.unavailableReason || '内容已按保留策略清理。' }}</p></div>
        <p class="muted">本次查看已自动记录运营账号和复核任务。</p>
        <div class="modal-actions single"><button class="secondary" @click="mediaPreview = null">关闭</button></div>
      </section>
    </div>

    <div v-if="personDetail" class="modal-mask" @click.self="personDetail = null">
      <section class="modal person-detail-modal">
        <button class="drawer-close" aria-label="关闭人物详情" @click="personDetail = null">×</button>
        <div class="detail-hero compact-hero">
          <div class="detail-avatar">{{ (personDetail.person?.name || '人').slice(0, 1) }}</div>
          <div class="detail-heading"><p class="eyebrow">谱内人物 · 已脱敏</p><h2>{{ personDetail.person?.name || '未命名人物' }}</h2><span v-if="personDetail.person?.isStartPerson" class="origin-tag">起始人物</span></div>
        </div>
        <dl class="detail-info-grid">
          <div class="wide"><dt>人物 ID</dt><dd>{{ personDetail.person?._id || '—' }}</dd></div>
          <div><dt>性别</dt><dd>{{ genderLabel(personDetail.person?.gender) }}</dd></div>
          <div><dt>生存状态</dt><dd>{{ lifeStatusLabel(personDetail.person?.lifeStatus) }}</dd></div>
          <div><dt>出生时间</dt><dd>{{ personDateText(personDetail.person || {}, 'birth') || '—' }}</dd></div>
          <div><dt>离世时间</dt><dd>{{ personDateText(personDetail.person || {}, 'death') || '—' }}</dd></div>
          <div><dt>出生地</dt><dd>{{ personDetail.person?.birthPlace || '—' }}</dd></div>
          <div><dt>头像状态</dt><dd>{{ avatarStatusLabel(personDetail.person?.avatarStatus) }}</dd></div>
          <div><dt>资料情况</dt><dd>{{ personDetail.person?.hasBio ? '已填写人物简介' : '未填写人物简介' }}</dd></div>
          <div><dt>最近更新</dt><dd>{{ formatDate(personDetail.person?.updatedAt) }}</dd></div>
        </dl>
        <section class="person-relatives">
          <div class="detail-section-title"><h3>直接亲属关系</h3><span>{{ personDetail.relatives?.length || 0 }} 人</span></div>
          <div v-if="personDetail.relatives?.length" class="relative-chips"><span v-for="item in personDetail.relatives" :key="`${item.personId}-${item.role}`"><strong>{{ item.role }}</strong>{{ item.name }}</span></div>
          <p v-else class="detail-empty">暂无直接亲属关系。</p>
        </section>
        <div class="modal-actions single"><button class="secondary" @click="personDetail = null">关闭</button></div>
      </section>
    </div>

    <div v-if="operatorForm.open" class="modal-mask" @click.self="operatorForm.open = false"><section class="modal"><p class="eyebrow">运营白名单</p><h2>新增运营账号</h2><label>CloudBase Auth UID<input v-model="operatorForm.authUid" /></label><label>姓名<input v-model="operatorForm.displayName" /></label><label>邮箱<input v-model="operatorForm.email" type="email" /></label><label>角色<select v-model="operatorForm.role"><option value="operator">运营人员</option><option value="super_admin">超级管理员</option></select></label><div class="modal-actions"><button class="secondary" @click="operatorForm.open = false">取消</button><button class="primary" :disabled="!operatorForm.authUid || !operatorForm.displayName" @click="createOperator">创建账号</button></div></section></div>
  </div>
</template>
