if (window.__gemini_batch_loaded__) {
  // already injected
} else {
  window.__gemini_batch_loaded__ = true;

  let stopped = false;
  let activePort = null;

  function safePost(msg) {
    try {
      if (activePort) activePort.postMessage(msg);
    } catch (_) {
      activePort = null;
    }
  }

  function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  function getInputElement() {
    return (
      document.querySelector('.ql-editor[contenteditable="true"]') ||
      document.querySelector('div[contenteditable="true"].text-input-field') ||
      document.querySelector('rich-textarea .ql-editor') ||
      document.querySelector('div[contenteditable="true"][role="textbox"]') ||
      document.querySelector('div[contenteditable="true"]')
    );
  }

  function getSendButton() {
    return (
      document.querySelector('button[aria-label="Send message"]') ||
      document.querySelector('button[aria-label="发送消息"]') ||
      document.querySelector('button.send-button') ||
      document.querySelector('button[data-at="send"]') ||
      document.querySelector('.send-button-container button') ||
      document.querySelector('button[mattooltip="Send message"]') ||
      document.querySelector('button[mattooltip="发送消息"]')
    );
  }

  function getChatHistory() {
    return document.getElementById('chat-history');
  }

  function getResponseImages() {
    const container = getChatHistory();
    if (!container) return [];
    return Array.from(container.querySelectorAll('img'));
  }

  function getResponseImageCount() {
    return getResponseImages().length;
  }

  function hasStopButton() {
    const stopBtn =
      document.querySelector('button[aria-label="Stop response"]') ||
      document.querySelector('button[aria-label="停止回复"]') ||
      document.querySelector('button[aria-label="Stop generating"]') ||
      document.querySelector('button[aria-label="停止生成"]') ||
      document.querySelector('.stop-button');
    return stopBtn && stopBtn.offsetParent !== null;
  }

  function isInputReady() {
    const input = getInputElement();
    if (!input) return false;
    if (input.getAttribute('contenteditable') !== 'true') return false;
    if (input.getAttribute('aria-disabled') === 'true') return false;
    if (hasStopButton()) return false;
    return true;
  }

  function setInputValue(el, text) {
    el.focus();
    el.innerHTML = '';

    const p = document.createElement('p');
    p.textContent = text;
    el.appendChild(p);

    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  async function waitForInputReady(maxWaitMs = 30000) {
    const start = Date.now();
    while (Date.now() - start < maxWaitMs) {
      if (stopped) return false;
      if (isInputReady()) return true;
      await sleep(1000);
    }
    return false;
  }

  function waitForComplete(prevImageCount, maxWaitMs = 600000) {
    return new Promise((resolve, reject) => {
      const startTime = Date.now();
      let waitingNotified = false;
      let sawProcessing = false;
      let inputReadyStreak = 0;

      const check = () => {
        if (stopped) {
          resolve(false);
          return;
        }

        if (Date.now() - startTime > maxWaitMs) {
          reject(new Error('等待超时（10 分钟），请检查 Gemini 页面状态'));
          return;
        }

        const currentCount = getResponseImageCount();
        const inputReady = isInputReady();
        const stopVisible = hasStopButton();

        if (stopVisible || !inputReady) {
          sawProcessing = true;
          inputReadyStreak = 0;
        }

        if (currentCount > prevImageCount && inputReady) {
          resolve(true);
          return;
        }

        if (sawProcessing && inputReady) {
          inputReadyStreak++;
          if (inputReadyStreak >= 3) {
            safePost({ type: 'DEBUG', data: '回退检测：响应已完成（输入框连续就绪）' });
            resolve(true);
            return;
          }
        }

        if (!waitingNotified) {
          safePost({ type: 'WAITING' });
          waitingNotified = true;
        }

        setTimeout(check, 2000);
      };

      setTimeout(check, 3000);
    });
  }

  async function submitPrompt(text) {
    const input = getInputElement();
    if (!input) {
      throw new Error('找不到 Gemini 输入框，请确保页面已完全加载');
    }

    setInputValue(input, text);
    await sleep(500);

    for (let attempt = 0; attempt < 5; attempt++) {
      const sendBtn = getSendButton();
      if (sendBtn && !sendBtn.disabled) {
        sendBtn.click();
        return;
      }
      await sleep(300);
    }

    input.focus();
    input.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true,
    }));
  }

  function collectImageUrls() {
    const images = getResponseImages();
    const urls = [];

    for (const img of images) {
      const src = img.src || img.getAttribute('src');
      if (!src || src.startsWith('data:')) continue;
      urls.push(src);
    }

    return { success: urls.length > 0, count: urls.length, urls };
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.type === 'PING') {
      sendResponse({ pong: true });
      return false;
    }

    if (msg.type === 'EXPORT_IMAGES') {
      const result = collectImageUrls();
      sendResponse(result);
      return false;
    }

    return false;
  });

  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== 'batch-generator') return;

    activePort = port;
    stopped = false;

    port.onMessage.addListener(async (msg) => {
      if (msg.type === 'STOP') {
        stopped = true;
        return;
      }

      if (msg.type !== 'START') return;

      const { prompts, delay } = msg;

      for (let i = 0; i < prompts.length; i++) {
        if (stopped) {
          safePost({ type: 'STOPPED', index: i });
          return;
        }

        const prompt = prompts[i];
        safePost({ type: 'PROGRESS', index: i, total: prompts.length, prompt });

        try {
          const inputOk = await waitForInputReady();
          if (!inputOk) {
            throw new Error('输入框未就绪，请检查 Gemini 页面状态');
          }

          const prevCount = getResponseImageCount();

          await submitPrompt(prompt);

          const ready = await waitForComplete(prevCount);

          if (stopped || !ready) {
            safePost({ type: 'STOPPED', index: i });
            return;
          }

          safePost({ type: 'GENERATED', index: i });

          if (i < prompts.length - 1) {
            await sleep(delay * 1000);
          }
        } catch (err) {
          safePost({ type: 'ERROR', message: err.message, index: i });
          return;
        }
      }

      safePost({ type: 'DONE', total: prompts.length });
    });

    port.onDisconnect.addListener(() => {
      if (activePort === port) {
        activePort = null;
      }
    });
  });
}
