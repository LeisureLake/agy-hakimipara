const runClsCleanupArchived = async () => {
    const drawer = document.getElementById('ovClientLsSpeedupDrawer');
    if (drawer && !drawer.open)
        drawer.open = true;
    const resEl = document.getElementById('ovClsBenchResult');
    const cleanBtn = document.getElementById('btnOvClsCleanupArchived');
    if (cleanBtn)
        cleanBtn.disabled = true;
    if (resEl) {
        resEl.hidden = false;
        resEl.textContent =
            '正在按白名单登记表核验并清理已废弃归档的猫猫历史会话（绝不触碰活跃会话与个人项目对话）…';
    }
    try {
        const out = await api('/api/system/cleanup-archived-sessions', 'POST', {});
        if (!out || out.ok === false) {
            throw new Error(out?.error || '清理接口未返回成功结果');
        }
        const msg = `✅ 已清理 ${out.deleted || 0} 条已归档闲置猫猫会话（扫描登记表 ${out.scanned || 0} 条 · 保护活跃会话 ${out.skippedActive || 0} 条${out.prunedStale ? ` · 移除失效登记 ${out.prunedStale} 条` : ''}）`;
        if (resEl)
            resEl.textContent = msg;
        showConsoleToast(msg);
    }
    catch (err) {
        const errText = err?.message || String(err);
        if (resEl)
            resEl.textContent = `❌ 清理旧归档会话失败：${errText}`;
        showConsoleToast(`清理失败：${errText}`);
    }
    finally {
        if (cleanBtn)
            cleanBtn.disabled = false;
    }
};
