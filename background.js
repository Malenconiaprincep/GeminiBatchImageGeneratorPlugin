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
          func: () => {
            try {
              const allImgs = document.querySelectorAll('img');
              const chatHistory = document.getElementById('chat-history');
              const chatImgs = chatHistory ? chatHistory.querySelectorAll('img') : [];

              const urls = [];
              const source = chatImgs.length > 0 ? chatImgs : allImgs;
              for (const img of source) {
                const src = img.src || img.getAttribute('src');
                if (!src || src.startsWith('data:')) continue;
                urls.push(src);
              }

              return {
                success: urls.length > 0,
                urls,
                debug: 'page imgs: ' + allImgs.length + ', chat-history: ' + !!chatHistory + ', chat imgs: ' + chatImgs.length + ', valid: ' + urls.length
              };
            } catch (e) {
              return { success: false, urls: [], debug: 'func error: ' + e.message };
            }
          }
        });

        const data = results && results[0] && results[0].result
          ? results[0].result
          : { success: false, urls: [], debug: 'no result' };

        await chrome.storage.local.set({ collectResult: data });
      } catch (err) {
        await chrome.storage.local.set({
          collectResult: { success: false, urls: [], debug: 'bg catch: ' + err.message }
        });
      }
      sendResponse({ done: true });
    })();
    return true;
  }

  if (message.type === 'FETCH_IMAGE') {
    (async () => {
      try {
        const results = await chrome.scripting.executeScript({
          target: { tabId: message.tabId },
          func: async (imageUrl) => {
            try {
              const resp = await fetch(imageUrl);
              const blob = await resp.blob();
              return await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onloadend = () => resolve({
                  success: true,
                  dataUrl: reader.result,
                  type: blob.type
                });
                reader.onerror = () => reject(new Error('FileReader error'));
                reader.readAsDataURL(blob);
              });
            } catch (e) {
              return { success: false, error: e.message };
            }
          },
          args: [message.imageUrl]
        });

        const data = results && results[0] && results[0].result
          ? results[0].result
          : { success: false, error: 'no result from executeScript' };

        sendResponse(data);
      } catch (err) {
        sendResponse({ success: false, error: err.message });
      }
    })();
    return true;
  }
});
