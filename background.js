chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'GET_TAB_ID') {
    sendResponse({ tabId: sender.tab?.id });
    return true;
  }

  if (message.type === 'INJECT_CONTENT_SCRIPT') {
    const inject = (tabId) => {
      chrome.scripting.executeScript({
        target: { tabId },
        files: ['content.js']
      }).then(() => sendResponse({ success: true }))
        .catch(err => sendResponse({ success: false, error: err.message }));
    };

    if (message.tabId) {
      inject(message.tabId);
    } else {
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        if (tabs[0]) inject(tabs[0].id);
        else sendResponse({ success: false, error: 'No active tab' });
      });
    }
    return true;
  }

  if (message.type === 'COLLECT_IMAGES') {
    (async () => {
      try {
        const results = await chrome.scripting.executeScript({
          target: { tabId: message.tabId },
          world: 'MAIN',
          func: async () => {
            const chatHistory = document.getElementById('chat-history');
            const allImgs = document.querySelectorAll('img');
            const chatImgs = chatHistory ? chatHistory.querySelectorAll('img') : [];
            const source = chatImgs.length > 0 ? chatImgs : allImgs;

            const originalUrls = [];
            const base64List = [];

            for (const img of source) {
              const src = img.src || img.getAttribute('src');
              if (!src || src.startsWith('data:')) continue;
              originalUrls.push(src);

              let b64 = null;
              try {
                const resp = await fetch(src, { credentials: 'include' });
                const blob = await resp.blob();
                b64 = await new Promise((res, rej) => {
                  const r = new FileReader();
                  r.onloadend = () => res(r.result);
                  r.onerror = rej;
                  r.readAsDataURL(blob);
                });
              } catch (_) { }

              base64List.push(b64 || src);
            }

            const converted = base64List.filter(b => b.startsWith('data:')).length;
            return {
              success: originalUrls.length > 0,
              urls: base64List,
              originalUrls,
              debug: `total: ${source.length}, valid: ${originalUrls.length}, base64: ${converted}`
            };
          }
        });

        const data = results?.[0]?.result
          || { success: false, urls: [], originalUrls: [], debug: 'no result' };

        await chrome.storage.local.set({ collectResult: data });
      } catch (err) {
        await chrome.storage.local.set({
          collectResult: { success: false, urls: [], originalUrls: [], debug: 'bg catch: ' + err.message }
        });
      }
      sendResponse({ done: true });
    })();
    return true;
  }

  if (message.type === 'PROXY_FETCH_FROM_STORAGE') {
    (async () => {
      try {
        const { proxyRequest } = await chrome.storage.local.get('proxyRequest');
        if (!proxyRequest) {
          sendResponse({ ok: false, status: 0, body: '没有找到请求数据' });
          return;
        }
        const resp = await fetch(proxyRequest.url, {
          method: proxyRequest.method || 'POST',
          headers: proxyRequest.headers || { 'Content-Type': 'application/json' },
          body: proxyRequest.body,
        });
        const text = await resp.text();
        await chrome.storage.local.remove('proxyRequest');
        sendResponse({ ok: resp.ok, status: resp.status, body: text });
      } catch (err) {
        sendResponse({ ok: false, status: 0, body: err.message });
      }
    })();
    return true;
  }

});
