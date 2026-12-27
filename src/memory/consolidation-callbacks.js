function resolveMemoryRole({ resolveSessionRole, getSelfDisplayName }, args) {
  const scope = args?.scope || args?.currentProfile?.scope || args?.groupId;
  try {
    const role = String(resolveSessionRole?.(scope) || '').trim();
    if (role) return role;
  } catch {}
  try {
    return String(getSelfDisplayName?.() || '').trim() || '当前角色';
  } catch {
    return '当前角色';
  }
}

export function consolidationCallbacks(ctx) {
  const aux = ctx.semanticAux;
  const withRole = (args) => ({ ...args, roleName: resolveMemoryRole(ctx, args) });
  const events = aux?.consolidateEventsWithLlm || aux?.consolidateSleepWithLlm;
  return {
    llmConsolidate: typeof events === 'function' ? (args) => events.call(aux, withRole(args)) : null,
    llmMemberConsolidate: typeof aux?.consolidateMemberProfileWithLlm === 'function'
      ? (args) => aux.consolidateMemberProfileWithLlm(withRole(args))
      : null,
  };
}

export function replaySleepDlq(sc, ctx) {
  // 现有两类死信都依赖模型，关闭时不消耗重试次数或改写失败原因。
  if (!sc?.enabled || !sc.sleepLlmEnabled) {
    return { ok: true, skipped: true, replayed: 0, failed: 0, results: [] };
  }
  return ctx.sqliteMemory.replayAllPendingDlq(consolidationCallbacks(ctx));
}
