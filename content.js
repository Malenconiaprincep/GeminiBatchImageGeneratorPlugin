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
    if (!input) {
      safePost({ type: 'DEBUG', data: '[isInputReady] 找不到输入框元素' });
      return false;
    }
    if (input.getAttribute('contenteditable') !== 'true') {
      safePost({ type: 'DEBUG', data: `[isInputReady] contenteditable=${input.getAttribute('contenteditable')}` });
      return false;
    }
    if (input.getAttribute('aria-disabled') === 'true') {
      safePost({ type: 'DEBUG', data: '[isInputReady] 输入框 aria-disabled=true' });
      return false;
    }
    if (hasStopButton()) {
      safePost({ type: 'DEBUG', data: '[isInputReady] 停止按钮仍然可见，生成未完成' });
      return false;
    }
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
    safePost({ type: 'DEBUG', data: '[waitForInputReady] 开始等待输入框就绪...' });
    const start = Date.now();
    let checkCount = 0;
    while (Date.now() - start < maxWaitMs) {
      if (stopped) {
        safePost({ type: 'DEBUG', data: '[waitForInputReady] 已停止' });
        return false;
      }
      checkCount++;
      if (isInputReady()) {
        safePost({ type: 'DEBUG', data: `[waitForInputReady] 输入框就绪 (第${checkCount}次检查, ${Date.now() - start}ms)` });
        return true;
      }
      await sleep(1000);
    }
    safePost({ type: 'DEBUG', data: `[waitForInputReady] 超时! 等了${maxWaitMs}ms，共检查${checkCount}次` });
    return false;
  }

  function waitForComplete(prevImageCount, maxWaitMs = 600000) {
    const DOM_STABLE_MS = 8000;
    const DOM_STABLE_WITH_IMG_MS = 3000;
    const MIN_WAIT_MS = 10000;

    safePost({ type: 'DEBUG', data: `[waitForComplete] 开始等待, 图片数=${prevImageCount}, DOM稳定阈值=${DOM_STABLE_MS / 1000}s` });

    return new Promise((resolve, reject) => {
      const startTime = Date.now();
      let lastDomChange = Date.now();
      let checkRound = 0;

      const container = getChatHistory();
      const observer = new MutationObserver((mutations) => {
        const dominated = mutations.some(m =>
          (m.type === 'childList' && (m.addedNodes.length > 0 || m.removedNodes.length > 0)) ||
          m.type === 'characterData'
        );
        if (dominated) lastDomChange = Date.now();
      });

      if (container) {
        observer.observe(container, { childList: true, subtree: true, characterData: true });
      }

      const done = (val) => { observer.disconnect(); resolve(val); };
      const fail = (err) => { observer.disconnect(); reject(err); };

      const check = () => {
        checkRound++;
        if (stopped) {
          safePost({ type: 'DEBUG', data: '[waitForComplete] 已停止' });
          done(false);
          return;
        }

        const elapsed = Date.now() - startTime;
        if (elapsed > maxWaitMs) {
          fail(new Error('等待超时（10 分钟），请检查 Gemini 页面状态'));
          return;
        }

        const currentCount = getResponseImageCount();
        const inputReady = isInputReady();
        const domStableFor = Date.now() - lastDomChange;

        if (checkRound % 5 === 1) {
          safePost({ type: 'DEBUG', data: `[waitForComplete] #${checkRound}: 图片 ${prevImageCount}->${currentCount}, 输入就绪=${inputReady}, DOM稳定=${Math.round(domStableFor / 1000)}s, 已等${Math.round(elapsed / 1000)}s` });
        }

        if (currentCount > prevImageCount && inputReady && domStableFor > DOM_STABLE_WITH_IMG_MS) {
          safePost({ type: 'DEBUG', data: `[waitForComplete] 完成! 新图片 ${prevImageCount}->${currentCount}, DOM稳定${Math.round(domStableFor / 1000)}s, 耗时${Math.round(elapsed / 1000)}s` });
          done(true);
          return;
        }

        if (elapsed > MIN_WAIT_MS && inputReady && domStableFor > DOM_STABLE_MS) {
          safePost({ type: 'DEBUG', data: `[waitForComplete] 回退完成: DOM已稳定${Math.round(domStableFor / 1000)}s, 输入就绪, 耗时${Math.round(elapsed / 1000)}s` });
          done(true);
          return;
        }

        setTimeout(check, 2000);
      };

      safePost({ type: 'WAITING' });
      setTimeout(check, 3000);
    });
  }

  async function submitPrompt(text) {
    safePost({ type: 'DEBUG', data: `[submitPrompt] 准备发送: "${text.slice(0, 50)}..."` });
    const input = getInputElement();
    if (!input) {
      throw new Error('找不到 Gemini 输入框，请确保页面已完全加载');
    }

    setInputValue(input, text);
    await sleep(500);

    for (let attempt = 0; attempt < 5; attempt++) {
      const sendBtn = getSendButton();
      safePost({ type: 'DEBUG', data: `[submitPrompt] 尝试${attempt + 1}: sendBtn=${!!sendBtn}, disabled=${sendBtn?.disabled}` });
      if (sendBtn && !sendBtn.disabled) {
        sendBtn.click();
        safePost({ type: 'DEBUG', data: '[submitPrompt] 已点击发送按钮' });
        return;
      }
      await sleep(300);
    }

    safePost({ type: 'DEBUG', data: '[submitPrompt] 发送按钮不可用，尝试回车键发送' });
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

      safePost({ type: 'DEBUG', data: `[主循环] 开始批量生成, 共${prompts.length}个, 间隔${delay}秒` });

      for (let i = 0; i < prompts.length; i++) {
        safePost({ type: 'DEBUG', data: `[主循环] ===== 第${i + 1}/${prompts.length}个 =====` });

        if (stopped) {
          safePost({ type: 'DEBUG', data: `[主循环] stopped=true, 退出` });
          safePost({ type: 'STOPPED', index: i });
          return;
        }

        const prompt = prompts[i];
        safePost({ type: 'PROGRESS', index: i, total: prompts.length, prompt });

        try {
          safePost({ type: 'DEBUG', data: `[主循环] 步骤1: 等待输入框就绪...` });
          const inputOk = await waitForInputReady();
          if (!inputOk) {
            throw new Error('输入框未就绪，请检查 Gemini 页面状态');
          }

          const prevCount = getResponseImageCount();
          safePost({ type: 'DEBUG', data: `[主循环] 步骤2: 当前图片数=${prevCount}, 准备发送提示词` });

          await submitPrompt(prompt);

          safePost({ type: 'DEBUG', data: `[主循环] 步骤3: 提示词已发送, 等待生成完成...` });
          const ready = await waitForComplete(prevCount);

          if (stopped || !ready) {
            safePost({ type: 'DEBUG', data: `[主循环] 等待结束: stopped=${stopped}, ready=${ready}` });
            safePost({ type: 'STOPPED', index: i });
            return;
          }

          safePost({ type: 'GENERATED', index: i });
          safePost({ type: 'DEBUG', data: `[主循环] 第${i + 1}个生成完成!` });

          if (i < prompts.length - 1) {
            safePost({ type: 'DEBUG', data: `[主循环] 等待${delay}秒后继续下一个...` });
            await sleep(delay * 1000);
            safePost({ type: 'DEBUG', data: `[主循环] 等待结束, 准备第${i + 2}个` });
          }
        } catch (err) {
          safePost({ type: 'ERROR', message: err.message, index: i });
          safePost({ type: 'DEBUG', data: `[主循环] 异常: ${err.message}\n${err.stack}` });
          return;
        }
      }

      safePost({ type: 'DEBUG', data: `[主循环] 全部完成!` });
      safePost({ type: 'DONE', total: prompts.length });
    });

    port.onDisconnect.addListener(() => {
      if (activePort === port) {
        activePort = null;
      }
    });
  });
}
