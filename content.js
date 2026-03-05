if (window.__gemini_batch_loaded__) {
  // already injected
} else {
  window.__gemini_batch_loaded__ = true;

  let stopped = false;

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

  function waitForComplete(port, prevImageCount, maxWaitMs = 600000) {
    return new Promise((resolve, reject) => {
      const startTime = Date.now();
      let waitingNotified = false;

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

        if (currentCount > prevImageCount && inputReady) {
          resolve(true);
          return;
        }

        if (!waitingNotified) {
          port.postMessage({ type: 'WAITING' });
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

    const sendBtn = getSendButton();
    if (sendBtn && !sendBtn.disabled) {
      sendBtn.click();
      return;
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
          port.postMessage({ type: 'STOPPED', index: i });
          return;
        }

        const prompt = prompts[i];
        port.postMessage({ type: 'PROGRESS', index: i, total: prompts.length, prompt });

        try {
          const prevCount = getResponseImageCount();

          await submitPrompt(prompt);

          const ready = await waitForComplete(port, prevCount);

          if (stopped || !ready) {
            port.postMessage({ type: 'STOPPED', index: i });
            return;
          }

          port.postMessage({ type: 'GENERATED', index: i });

          if (i < prompts.length - 1) {
            await sleep(delay * 1000);
          }
        } catch (err) {
          port.postMessage({ type: 'ERROR', message: err.message, index: i });
          return;
        }
      }

      port.postMessage({ type: 'DONE', total: prompts.length });
    });

    port.onDisconnect.addListener(() => {
      stopped = true;
    });
  });
}
