const taskActions = new Set(['task.account-export', 'task.family-backup', 'task.family-copy', 'task.pdf-export']);

// The application already writes pending task documents before dispatch.
// A test timer claims those documents without a credential for SCF Invoke.
async function dispatchJob(action, taskId) {
  if (!taskActions.has(action) || !/^[\w-]{1,80}$/.test(taskId || '')) {
    throw Object.assign(new Error('测试任务派发参数不合法'), { code: 'JOB_DISPATCH_INVALID' });
  }
}

module.exports = { dispatchJob };
