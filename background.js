// 点击扩展图标时打开右侧边栏（不会因点击页面而关闭）
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((err) => console.error('[nanobanana] setPanelBehavior:', err));

// === 全局状态 ===
// 跟踪正在下载的文件: downloadId -> { promptIndex, imageIndex, promptText, url }
const pendingDownloads = new Map();

// 从提示词文本中提取单词
function extractWordFromPrompt(promptText) {
  if (!promptText) return 'unknown';
  const firstLine = promptText.split('\n')[0].trim();
  const subjectMatch = firstLine.match(/^\d+\.\s*Subject\s+(.+)/i);
  if (subjectMatch) return subjectMatch[1].trim();
  const numbered = firstLine.match(/^\d+\.\s*(.+)/);
  return numbered ? numbered[1].trim() : firstLine.slice(0, 30);
}

// === 下载完成监听：获取本地文件路径，回填到 storage ===
chrome.downloads.onChanged.addListener((delta) => {
  if (delta.state && delta.state.current === 'complete') {
    const info = pendingDownloads.get(delta.id);
    if (info) {
      chrome.downloads.search({ id: delta.id }, async (items) => {
        if (items && items[0]) {
          const filePath = items[0].filename;
          console.log('[nanobanana] 下载完成, 本地路径:', filePath);

          // 回填 localPath 到 storage 中对应的 item
          try {
            const { downloadedItems = [] } = await chrome.storage.local.get('downloadedItems');
            const match = downloadedItems.find(
              item => item.originalUrl === info.url && item.promptIndex === info.promptIndex && item.imageIndex === info.imageIndex
            );
            if (match) {
              match.localPath = filePath;
              await chrome.storage.local.set({ downloadedItems });
              console.log('[nanobanana] 已回填本地路径:', filePath);
            }
          } catch (err) {
            console.error('[nanobanana] 回填路径失败:', err.message);
          }
        }
      });
      pendingDownloads.delete(delta.id);
    }
  }
});

// === 消息处理 ===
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

  // === 下载图片 + 转 base64 + 存储 ===
  if (message.type === 'DOWNLOAD_IMAGE') {
    const { url, promptIndex, imageIndex, promptText } = message;
    const timestamp = Date.now();
    const sanitized = (promptText || '').replace(/[^a-zA-Z0-9\u4e00-\u9fff]/g, '_').slice(0, 30);
    const filename = `gemini/${String(promptIndex + 1).padStart(3, '0')}_${sanitized}_${imageIndex || 0}_${timestamp}.png`;

    // 步骤1: 下载到本地磁盘
    chrome.downloads.download({
      url: url,
      filename: filename,
      saveAs: false
    }, (downloadId) => {
      if (chrome.runtime.lastError) {
        console.error('[nanobanana] 下载失败:', chrome.runtime.lastError.message, url);
      } else {
        console.log('[nanobanana] 开始下载:', downloadId, filename);
        // 记录 downloadId, 等下载完成后 onChanged 回填本地路径
        pendingDownloads.set(downloadId, { promptIndex, imageIndex, promptText, url });
      }
    });

    // 步骤2: 同时从网络 fetch 图片 → 转 base64 → 存到 chrome.storage.local
    (async () => {
      try {
        const resp = await fetch(url);
        const blob = await resp.blob();
        const reader = new FileReader();
        const base64 = await new Promise((resolve, reject) => {
          reader.onloadend = () => resolve(reader.result);
          reader.onerror = reject;
          reader.readAsDataURL(blob);
        });

        const word = extractWordFromPrompt(promptText);
        const { downloadedItems = [] } = await chrome.storage.local.get('downloadedItems');
        downloadedItems.push({
          word,
          flashcard_image: base64,
          promptIndex,
          imageIndex,
          originalUrl: url,
          localPath: '', // 下载完成后由 onChanged 回填
          timestamp
        });
        await chrome.storage.local.set({ downloadedItems });
        console.log('[nanobanana] base64 转换完成:', word, `(${Math.round(base64.length / 1024)}KB)`);
      } catch (err) {
        console.error('[nanobanana] base64 转换失败:', err.message);
      }
    })();

    return false;
  }

  // === 清空已下载数据 ===
  if (message.type === 'CLEAR_DOWNLOADED_ITEMS') {
    chrome.storage.local.remove('downloadedItems');
    sendResponse({ done: true });
    return false;
  }

  // === 获取已下载数据 ===
  if (message.type === 'GET_DOWNLOADED_ITEMS') {
    (async () => {
      const { downloadedItems = [] } = await chrome.storage.local.get('downloadedItems');
      sendResponse({ items: downloadedItems });
    })();
    return true;
  }

  // === 收集页面图片 (旧的手动方式) ===
  if (message.type === 'COLLECT_IMAGES') {
    (async () => {
      try {
        const results = await chrome.scripting.executeScript({
          target: { tabId: message.tabId },
          func: () => {
            const chatHistory = document.getElementById('chat-history');
            const root = chatHistory || document.body;
            const subjectRe = /^\d+\.\s*Subject\s+\S+/;
            const allElements = root.querySelectorAll('*');
            const promptBlocks = [];
            for (const el of allElements) {
              const text = (el.innerText || el.textContent || '').trim();
              const firstLine = text.split(/\n/)[0] ? text.split(/\n/)[0].trim() : '';
              if (!firstLine || !subjectRe.test(firstLine)) continue;
              const isMinimal = !Array.from(el.querySelectorAll('*')).some(child => {
                const t = (child.innerText || child.textContent || '').trim();
                const fl = t.split(/\n/)[0] ? t.split(/\n/)[0].trim() : '';
                return fl && subjectRe.test(fl);
              });
              if (isMinimal) promptBlocks.push(el);
            }
            promptBlocks.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) ? -1 : 1);
            const orderedPrompts = promptBlocks.map(el => (el.innerText || el.textContent || '').trim());
            const allImgs = root.querySelectorAll('img');
            const orderedUrls = [];
            for (const img of allImgs) {
              const src = img.src || img.getAttribute('src');
              if (src && !src.startsWith('data:')) orderedUrls.push(src);
            }
            return orderedUrls.map((url, i) => ({ url, promptText: orderedPrompts[i] || '' }));
          }
        });

        const pairs = results?.[0]?.result || [];
        const base64List = [];
        const promptTexts = [];

        for (const { url, promptText } of pairs) {
          promptTexts.push(promptText || '');
          try {
            const resp = await fetch(url);
            const blob = await resp.blob();
            const reader = new FileReader();
            const b64 = await new Promise((resolve, reject) => {
              reader.onloadend = () => resolve(reader.result);
              reader.onerror = reject;
              reader.readAsDataURL(blob);
            });
            base64List.push(b64);
          } catch (_) {
            base64List.push(url);
          }
        }

        const converted = base64List.filter(b => b.startsWith('data:')).length;
        await chrome.storage.local.set({
          collectResult: {
            success: pairs.length > 0,
            urls: base64List,
            originalUrls: pairs.map(p => p.url),
            promptTexts,
            debug: `valid: ${pairs.length}, base64: ${converted}`
          }
        });
      } catch (err) {
        await chrome.storage.local.set({
          collectResult: { success: false, urls: [], originalUrls: [], promptTexts: [], debug: 'bg catch: ' + err.message }
        });
      }
      sendResponse({ done: true });
    })();
    return true;
  }

  // === 代理 fetch 请求 ===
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
