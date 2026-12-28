export const lifecycleScript = `  if (!window.__catMcpLifecycleHooked) {
    window.__catMcpLifecycleHooked = true;
    var rawSetInterval = window.setInterval.bind(window);
    var rawClearInterval = window.clearInterval.bind(window);
    var rawAddWinListener = window.addEventListener.bind(window);
    var rawRemoveWinListener = window.removeEventListener.bind(window);
    var trackedIntervals = new Set();
    var trackedWinListeners = [];
    window.__catMcpRawAddWinListener = rawAddWinListener;
    window.__catMcpRawRemoveWinListener = rawRemoveWinListener;
    window.setInterval = function (fn, delay) {
      var args = Array.prototype.slice.call(arguments);
      var id = rawSetInterval.apply(window, args);
      trackedIntervals.add(id);
      return id;
    };
    window.clearInterval = function (id) {
      trackedIntervals.delete(id);
      return rawClearInterval(id);
    };
    window.addEventListener = function (type, listener, options) {
      var mcpMsgFn = window.__catMcpAppInstance && window.__catMcpAppInstance.transport && window.__catMcpAppInstance.transport.messageListener;
      if (typeof listener === 'function' && listener !== mcpMsgFn) {
        trackedWinListeners.push({ type: type, listener: listener, options: options });
      }
      return rawAddWinListener(type, listener, options);
    };
    window.removeEventListener = function (type, listener, options) {
      for (var i = trackedWinListeners.length - 1; i >= 0; i -= 1) {
        var it = trackedWinListeners[i];
        if (it.type === type && it.listener === listener) {
          trackedWinListeners.splice(i, 1);
        }
      }
      return rawRemoveWinListener(type, listener, options);
    };
    window.__catMcpCleanupBeforeReload = function () {
      trackedIntervals.forEach(function (id) {
        try { rawClearInterval(id); } catch (_) {}
      });
      trackedIntervals.clear();
      while (trackedWinListeners.length > 0) {
        var entry = trackedWinListeners.pop();
        try { rawRemoveWinListener(entry.type, entry.listener, entry.options); } catch (_) {}
      }
      window.__allViewsBootstrapped = false;
      window.__initialRolePreloaded = false;
      window.__msCatalogLoaded = false;
      window.__msInitialStaggered = false;
      window.__rolesInitialStaggered = false;
      window.__ncmFormLoaded = false;
    };
  }

  var ext = window.__MCP_EXT_APPS__ || {};
  var AppClass = ext.App;
  if (!AppClass) return;

  function syncTheme(_ctx) {
    // 默认保持控制台浅色模式，不被深色宿主自动覆盖；用户可通过顶栏按钮随时手动切换深浅色
    if (!window.__catUserPickedTheme && !document.documentElement.dataset.theme) {
      document.documentElement.dataset.theme = 'light';
      document.documentElement.style.colorScheme = 'light';
    }
  }

`;
export function connectionScript(pluginVer) {
    return `  function withMcpTimeout(promise, ms, errMsg) {
    return new Promise(function (resolve, reject) {
      var settled = false;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        var err = new Error(errMsg);
        err.code = 'MCP_TIMEOUT';
        err.isMcpChannelError = true;
        reject(err);
      }, ms);
      Promise.resolve(promise).then(function (val) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(val);
      }, function (err) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  function detachAppTransportListener(targetApp) {
    var msgFn = targetApp && targetApp.transport && targetApp.transport.messageListener;
    if (typeof msgFn === 'function' && typeof window.__catMcpRawRemoveWinListener === 'function') {
      try { window.__catMcpRawRemoveWinListener('message', msgFn); } catch (_) {}
    }
  }

  function bindAppHandlers(targetApp) {
    targetApp.ontoolinput = function (params) {
      var page = params && params.arguments && params.arguments.page;
      if (page && typeof window.setConsolePage === 'function') {
        window.setConsolePage(page, { updateHash: false });
      }
    };
    targetApp.ontoolresult = function (res) {
      var sc = res && res.structuredContent;
      if (sc && sc.page && typeof window.setConsolePage === 'function') {
        window.setConsolePage(sc.page, { updateHash: false });
      }
    };
    targetApp.onhostcontextchanged = function (ctx) { syncTheme(ctx); };
  }

  var app = window.__catMcpAppInstance;
  var readyPromise = window.__catMcpReadyPromise;
  var reusingConnectedApp = Boolean(app && app.transport && readyPromise && window.__catMcpConnected !== false);
  if (reusingConnectedApp) {
    app._appInfo = { name: 'AGY哈基米控制台', version: ${JSON.stringify(pluginVer)} };
    if (typeof app.transport.messageListener === 'function' && typeof window.__catMcpRawAddWinListener === 'function') {
      try { window.__catMcpRawRemoveWinListener('message', app.transport.messageListener); } catch (_) {}
      window.__catMcpRawAddWinListener('message', app.transport.messageListener);
    }
    bindAppHandlers(app);
    syncTheme(typeof app.getHostContext === 'function' ? app.getHostContext() : null);
  }

  function ensureMcpConnected() {
    if (window.__catMcpReadyPromise && window.__catMcpAppInstance) {
      return window.__catMcpReadyPromise;
    }
    var lastFailAt = Number(window.__catMcpConnectFailedAt) || 0;
    if (lastFailAt > 0 && (Date.now() - lastFailAt) < 2500 && window.__catMcpConnectError) {
      return Promise.reject(window.__catMcpConnectError);
    }
    var nextApp = new AppClass({ name: 'AGY哈基米控制台', version: ${JSON.stringify(pluginVer)} }, {}, { autoResize: false });
    bindAppHandlers(nextApp);
    app = nextApp;
    window.__catMcpAppInstance = nextApp;
    window.__catMcpConnected = false;
    var p;
    p = withMcpTimeout(
      nextApp.connect(),
      CONNECT_TIMEOUT_MS,
      '客户端内嵌通道未响应（握手超时 4s），请点击右上角 🌐 在浏览器打开'
    ).then(function () {
      window.__catMcpConnected = true;
      window.__catMcpConnectFailedAt = 0;
      window.__catMcpConnectError = null;
      syncTheme(typeof nextApp.getHostContext === 'function' ? nextApp.getHostContext() : null);
      return nextApp;
    }).catch(function (err) {
      if (err && typeof err === 'object') err.isMcpChannelError = true;
      detachAppTransportListener(nextApp);
      if (window.__catMcpAppInstance === nextApp) {
        window.__catMcpAppInstance = null;
      }
      if (window.__catMcpReadyPromise === p) {
        window.__catMcpReadyPromise = null;
      }
      if (app === nextApp) {
        app = null;
      }
      readyPromise = null;
      window.__catMcpConnected = false;
      window.__catMcpConnectFailedAt = Date.now();
      window.__catMcpConnectError = err;
      console.error('[qq-cat-mcp-app] connect failed:', err);
      throw err;
    });
    readyPromise = p;
    window.__catMcpReadyPromise = p;
    return p;
  }

  if (!reusingConnectedApp) {
    // 立即发起首轮连接并静默挂载空 catch 防止未捕获拒绝告警（实际错误由各调用方 await 接收）
    ensureMcpConnected().catch(function () {});
  }

`;
}
export const resultScript = `  function getClientToolTimeoutMs(task) {
    if (!task) return 20000;
    var reqPath = String((task.args && task.args.path) || '');
    while (reqPath.charAt(0) === '/') reqPath = reqPath.slice(1);
    if (reqPath.indexOf('api/system/update-apply') === 0) return 305000;
    if (reqPath.indexOf('api/system/update-check') === 0 || reqPath.indexOf('codex-generate-image') !== -1) return 125000;
    if (reqPath === 'api/status') return 8000;
    return 32000;
  }

  function extractStructuredResult(res) {
    var sc = res && res.structuredContent;
    if (!sc && res && Array.isArray(res.content) && res.content[0] && res.content[0].text) {
      try { sc = JSON.parse(res.content[0].text); } catch (_) {}
    }
    return sc;
  }

`;
export const queueScript = `  function pumpQueue() {
    while (queue.length > 0 && (inFlight + statusInFlight) < MAX_TOTAL_INFLIGHT) {
      var dispatched = false;
      var i;
      var cand;
      // 1) 优先派发 api/status 探活快车道
      if (statusInFlight < MAX_STATUS_CONCURRENT) {
        for (i = 0; i < queue.length; i += 1) {
          cand = queue[i];
          if (isStatusProbeTask(cand)) {
            queue.splice(i, 1);
            statusInFlight += 1;
            runTask(cand, true);
            dispatched = true;
            break;
          }
        }
        if (dispatched) continue;
      }
      // 2) 优先派发前台交互数据请求（如 starmap / overview / 配置保存），绝不被批量头像或贴纸缩略图队头阻塞
      if (inFlight < MAX_CONCURRENT) {
        for (i = 0; i < queue.length; i += 1) {
          cand = queue[i];
          if (!isStatusProbeTask(cand) && !isLowPriorityMediaTask(cand)) {
            queue.splice(i, 1);
            inFlight += 1;
            runTask(cand, false);
            dispatched = true;
            break;
          }
        }
        if (dispatched) continue;
      }
      // 3) 后台缩略图/头像请求仅在前台完全空闲（inFlight === 0）时单槽涓流拉取，始终预留 1 个交互槽位秒响应点击
      if (inFlight === 0) {
        for (i = 0; i < queue.length; i += 1) {
          cand = queue[i];
          if (isLowPriorityMediaTask(cand)) {
            queue.splice(i, 1);
            inFlight += 1;
            runTask(cand, false);
            dispatched = true;
            break;
          }
        }
      }
      if (!dispatched) break;
    }
  }

  function runTask(task, isStatusLane) {
    ensureMcpConnected().then(function (liveApp) {
      return withMcpTimeout(
        liveApp.callServerTool({
          name: task.toolName,
          arguments: task.args,
        }),
        getClientToolTimeoutMs(task),
        '客户端内嵌 MCP 工具调用超时，请点击右上角 🌐 在浏览器打开'
      );
    }).then(function (res) {
      var sc = extractStructuredResult(res);
      task.resolve(sc || { ok: false, status: 500, error: 'Empty MCP tool response' });
    }).catch(function (err) {
      // 一旦 ui/initialize 已握手成功 (__catMcpConnected === true)，单次接口轮询超时（如桥接热重启窗口期）
      // 绝不能销毁已连接的 app transport 并重复发起宿主不再响应的二次 ui/initialize 握手！
      task.reject(err);
    }).finally(function () {
      if (isStatusLane) statusInFlight = Math.max(0, statusInFlight - 1);
      else inFlight = Math.max(0, inFlight - 1);
      pumpQueue();
    });
  }

  window.__catMcpApiCall = function (reqPath, method, bodyObj) {
    var upperMethod = String(method || 'GET').toUpperCase();
    var cleanProbe = String(reqPath || '');
    while (cleanProbe.charAt(0) === '/') cleanProbe = cleanProbe.slice(1);
    var isStatusGet = upperMethod === 'GET' && cleanProbe === 'api/status';
    return new Promise(function (resolve, reject) {
      var item = {
        toolName: 'qq_cat_api_proxy',
        args: {
          path: String(reqPath || ''),
          method: upperMethod,
          body: bodyObj !== undefined ? JSON.stringify(bodyObj) : undefined,
        },
        resolve: resolve,
        reject: reject,
      };
      if (isStatusGet) queue.unshift(item);
      else queue.push(item);
      pumpQueue();
    });
  };

`;
export const browserScript = `  function buildFallbackBridgeUrl() {
    var base = 'http://127.0.0.1:' + BRIDGE_PORT + '/';
    try {
      var savedTok = (window.localStorage && (window.localStorage.getItem('consoleToken') || window.localStorage.getItem('qq_bridge_console_token'))) || '';
      savedTok = String(savedTok).trim();
      if (savedTok && savedTok !== 'mcp-app-managed') {
        return base + '?token=' + encodeURIComponent(savedTok);
      }
    } catch (_) {}
    return base;
  }

  function tryCopyTextToClipboard(text) {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        return Promise.resolve(navigator.clipboard.writeText(text)).then(function () { return true; }, function () { return false; });
      }
    } catch (_) {}
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', 'readonly');
      ta.style.cssText = 'position:fixed;left:-9999px;top:-9999px;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      var ok = Boolean(document.execCommand && document.execCommand('copy'));
      ta.remove();
      return Promise.resolve(ok);
    } catch (_) {
      return Promise.resolve(false);
    }
  }

  function fallbackOpenLocalBridge(reasonMsg) {
    var fallbackUrl = buildFallbackBridgeUrl();
    var winOpened = false;
    try {
      if (typeof window.open === 'function') {
        var pop = window.open(fallbackUrl, '_blank');
        if (pop) {
          winOpened = true;
          try { pop.opener = null; } catch (_) {}
        }
      }
    } catch (_) {}

    var hostLinkTry = (!winOpened && app && typeof app.openLink === 'function')
      ? withMcpTimeout(app.openLink({ url: fallbackUrl }), 600, 'host openLink timeout')
        .then(function (lr) { return Boolean(lr && !lr.isError); }, function () { return false; })
      : Promise.resolve(false);

    return Promise.all([hostLinkTry, tryCopyTextToClipboard(fallbackUrl)]).then(function (pair) {
      var hostOpened = pair[0];
      var copied = pair[1];
      if (winOpened || hostOpened) {
        return {
          ok: true,
          url: fallbackUrl,
          fallbackUrl: fallbackUrl,
          fallbackOpened: true,
          copied: copied,
        };
      }
      var prefix = reasonMsg || '客户端内嵌通道未响应';
      return {
        ok: false,
        url: fallbackUrl,
        fallbackUrl: fallbackUrl,
        copied: copied,
        error: copied
          ? (prefix + '，已复制本地控制台地址 ' + fallbackUrl + '，请粘贴到浏览器打开')
          : (prefix + '，请在系统浏览器打开 ' + fallbackUrl),
      };
    });
  }

  // 独立快车道：不与普通 API 共用 MAX_CONCURRENT = 3 队列，且自带 3000ms 硬超时与本地地址直开/复制兜底
  window.__catMcpOpenBrowser = function () {
    if (!window.__catMcpReadyPromise && window.__catMcpConnectError) {
      return fallbackOpenLocalBridge('客户端内嵌通道未响应');
    }
    var connPromise = window.__catMcpReadyPromise || ensureMcpConnected();
    return withMcpTimeout(
      connPromise.then(function (liveApp) {
        return liveApp.callServerTool({
          name: 'qq_cat_open_browser',
          arguments: { clientHandlesOpen: false },
        });
      }),
      OPEN_BROWSER_TIMEOUT_MS,
      '内嵌通道响应超时（3s）'
    ).then(function (rawRes) {
      var res = extractStructuredResult(rawRes);
      if (!res || res.ok === false) {
        return fallbackOpenLocalBridge((res && res.error) || '打开浏览器未成功');
      }
      if (res.url && !res.openedByServer && app && typeof app.openLink === 'function') {
        return withMcpTimeout(app.openLink({ url: res.url }), 1500, '宿主打开外部浏览器超时')
          .then(function (linkRes) {
            if (linkRes && linkRes.isError) {
              return fallbackOpenLocalBridge('宿主拦截了外部浏览器打开请求');
            }
            return res;
          })
          .catch(function () {
            return fallbackOpenLocalBridge('宿主打开外部浏览器未响应');
          });
      }
      return res;
    }).catch(function (err) {
      return fallbackOpenLocalBridge((err && err.message) || '客户端内嵌通道未响应');
    });
  };

`;
export const reloadScript = `  window.__catMcpReloadInPlace = function () {
    return new Promise(function (resolve, reject) {
      queue.push({
        toolName: 'qq_cat_get_console_html',
        args: {},
        resolve: function (res) {
          if (!res || res.ok === false || typeof res.html !== 'string' || !/<!doctype\\s+html>/i.test(res.html)) {
            reject(new Error((res && res.error) || '未获取到新版控制台 HTML'));
            return;
          }
          var html = res.html;
          try {
            var prevPage = (typeof window.__catMcpGetCurrentPage === 'function' ? window.__catMcpGetCurrentPage() : '')
              || (window.location && window.location.hash ? window.location.hash.slice(1) : '');
            if (prevPage) window.__catMcpRestorePage = prevPage;
            if (typeof window.__catMcpCleanupBeforeReload === 'function') {
              window.__catMcpCleanupBeforeReload();
            }
            document.open('text/html', 'replace');
            document.write(html);
            document.close();
            resolve({ ok: true, version: res.version || '', uiHash: res.uiHash || '' });
          } catch (writeErr) {
            reject(writeErr);
          }
        },
        reject: reject,
      });
      pumpQueue();
    });
  };

  window.__catMcpOpenExternalUrl = function (rawUrl) {
    var targetUrl = String(rawUrl || '').trim();
    if (!targetUrl) {
      return Promise.reject(new Error('仅支持打开 https:// 外部链接'));
    }
    for (var i = 0; i < targetUrl.length; i += 1) {
      var code = targetUrl.charCodeAt(i);
      if (code <= 31 || code === 127) {
        return Promise.reject(new Error('外部链接包含非法控制字符'));
      }
    }
    var parsedExternal;
    try {
      parsedExternal = new URL(targetUrl);
    } catch (_) {
      return Promise.reject(new Error('仅支持打开 https:// 外部链接'));
    }
    if (parsedExternal.protocol !== 'https:') {
      return Promise.reject(new Error('仅支持打开 https:// 外部链接'));
    }
    var safeUrl = parsedExternal.href;

    function fallbackToServer() {
      return new Promise(function (resolve, reject) {
        queue.push({
          toolName: 'qq_cat_open_external_url',
          args: { url: safeUrl },
          resolve: function (res) {
            if (!res || res.ok === false) {
              reject(new Error((res && res.error) || '服务端打开外部链接失败'));
              return;
            }
            resolve(res);
          },
          reject: reject,
        });
        pumpQueue();
      });
    }

    if (app && typeof app.openLink === 'function') {
      return readyPromise
        .then(function () {
          return app.openLink({ url: safeUrl });
        })
        .then(function (linkRes) {
          if (linkRes && linkRes.isError) {
            return fallbackToServer();
          }
          return { ok: true, url: safeUrl, openedByHost: true };
        })
        .catch(function () {
          return fallbackToServer();
        });
    }
    return fallbackToServer();
  };

  document.addEventListener('click', function (e) {
    if (!e || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var targetEl = e.target;
    var anchor = targetEl && typeof targetEl.closest === 'function' ? targetEl.closest('a[href]') : null;
    if (!anchor) return;
    var rawHref = String(anchor.getAttribute('href') || '').trim();
    if (rawHref.slice(0, 8).toLowerCase() !== 'https://') return;
    var isBlank = String(anchor.getAttribute('target') || '').toLowerCase() === '_blank';
    var isExternalHost = !!(anchor.hostname && anchor.hostname !== window.location.hostname);
    if (!isBlank && !isExternalHost) return;
    e.preventDefault();
    window.__catMcpOpenExternalUrl(anchor.href).catch(function (err) {
      var toastFn = typeof window.showConsoleToast === 'function' ? window.showConsoleToast : (typeof showConsoleToast === 'function' ? showConsoleToast : null);
      if (toastFn) {
        toastFn('❌ 打开外部链接失败：' + (err && err.message ? err.message : err));
      }
    });
  });
`;
