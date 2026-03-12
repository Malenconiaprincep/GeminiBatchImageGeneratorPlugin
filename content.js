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

  /** 是否出现 Gemini 1013 限制提示（频率/配额限制），需要刷新页面 */
  function hasGemini1013Tip() {
    const input = getInputElement();
    const likelyTipSelectors = [
      '[role="alert"]',
      '[role="status"]',
      '[class*="snack"]',
      '[class*="toast"]',
      '[class*="banner"]',
      '[class*="error"]',
      '[class*="limit"]',
      '[class*="overlay"]'
    ];
    for (const sel of likelyTipSelectors) {
      try {
        const nodes = document.querySelectorAll(sel);
        for (const el of nodes) {
          if (el.offsetParent != null && el.textContent && el.textContent.includes('1013')) {
            return true;
          }
        }
      } catch (_) {}
    }
    if (document.body && document.body.innerText && document.body.innerText.includes('1013')) {
      if (input && input.innerText && input.innerText.includes('1013')) return false;
      return true;
    }
    return false;
  }

  /** 是否出现页面级错误提示（如 Something went wrong、出错了、rate limit 等），需要刷新后继续 */
  function hasGeminiPageError() {
    const bodyText = (document.body && document.body.innerText) || '';
    const lower = bodyText.toLowerCase();
    const errorPhrases = [
      'something went wrong',
      '出了点问题',
      '出错了',
      '出错了，',
      'went wrong',
      'rate limit',
      'quota',
      'try again later',
      '请稍后再试',
      '503',
      '502',
      '429',
      'overloaded'
    ];
    for (const phrase of errorPhrases) {
      if (lower.includes(phrase)) return true;
    }
    const alertNodes = document.querySelectorAll('[role="alert"], [class*="error"], [class*="snack"], [class*="toast"]');
    for (const el of alertNodes) {
      if (el.offsetParent != null && el.textContent) {
        const t = el.textContent.toLowerCase();
        if (errorPhrases.some(p => t.includes(p))) return true;
      }
    }
    return false;
  }

  /** 是否出现「Loading...」/「Nano Banana」/「Generating」等存图或生成中的提示 — 此时不能算完成 */
  function hasGeminiSavingIndicator() {
    const bodyText = (document.body && document.body.innerText) || '';
    if (/Loading\s*Nano\s*Banana|Loading\s*\.\.\.|Generating|Creating\s*image|Creating\s*picture|生成中|正在生成/i.test(bodyText)) return true;
    const statusNodes = document.querySelectorAll('[role="status"], [aria-live], [class*="loading"], [class*="Loading"]');
    for (const el of statusNodes) {
      if (el.offsetParent != null && el.textContent && /Loading|Nano\s*Banana|Generating|Creating|生成/i.test(el.textContent)) return true;
    }
    return false;
  }

  /** 最新一张图是否已真正加载完成（避免占位/loading 图或未加载完的 img 被当成完成） */
  function isLatestImageLoaded() {
    const images = getResponseImages();
    if (images.length === 0) return false;
    const last = images[images.length - 1];
    return Boolean(last.complete && last.naturalWidth > 0);
  }

  /** 是否出现「你已让系统停止这条回答」— 当前这条生成被中止，需要刷新后继续 */
  function hasStoppedDraftMessage() {
    const bodyText = (document.body && document.body.innerText) || '';
    if (bodyText.includes('你已让系统停止这条回答')) return true;
    const el =
      document.querySelector('.stopped-draft-message') ||
      Array.from(document.querySelectorAll('[role="status"]')).find(
        (n) => n.textContent && n.textContent.includes('你已让系统停止这条回答')
      );
    return el && el.offsetParent !== null;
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
        safePost({ type: 'DEBUG', data: `[waitForInputReady] 因用户停止而退出 (第${checkCount}次检查, 已等待${Date.now() - start}ms)` });
        return false;
      }
      if (hasGemini1013Tip()) {
        safePost({ type: 'DEBUG', data: '[waitForInputReady] 检测到 1013 限制提示，将刷新页面' });
        throw new Error(REFRESH_1013);
      }
      if (hasGeminiPageError()) {
        safePost({ type: 'DEBUG', data: '[waitForInputReady] 检测到页面错误提示，将刷新页面' });
        throw new Error(REFRESH_1013);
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

  const REFRESH_1013 = 'REFRESH_1013';
  /** 「你已让系统停止这条回答」时刷新页面并从当前条继续，否则会一直异常 */
  const REFRESH_STOPPED_DRAFT = 'REFRESH_STOPPED_DRAFT';

  async function waitForComplete(maxWaitMs = 600000) {
    const POLL_MS = 2000;
    const SETTLE_MS = 3000;
    const START_TIMEOUT_MS = 30000;

    const startTime = Date.now();
    const elapsed = () => Math.round((Date.now() - startTime) / 1000);
    const initialImageCount = getResponseImageCount();

    // 阶段1: 等待 Gemini 开始处理（停止按钮 / 输入框不可用 / 或新图片 DOM 出现）
    safePost({ type: 'DEBUG', data: `[waitForComplete] 阶段1: 等待开始处理 (当前图片数=${initialImageCount})...` });
    safePost({ type: 'WAITING' });
    let started = false;
    while (Date.now() - startTime < START_TIMEOUT_MS) {
      if (stopped) {
        safePost({ type: 'DEBUG', data: `[waitForComplete] 阶段1中因用户停止而退出 (${elapsed()}s)` });
        return false;
      }
      if (hasGemini1013Tip()) {
        safePost({ type: 'DEBUG', data: '[waitForComplete] 检测到 Gemini 1013 限制提示，将刷新页面' });
        throw new Error(REFRESH_1013);
      }
      if (hasGeminiPageError()) {
        safePost({ type: 'DEBUG', data: '[waitForComplete] 阶段1 检测到页面错误提示，将刷新页面' });
        throw new Error(REFRESH_1013);
      }
      const stopBtn = hasStopButton();
      const inputReady = isInputReady();
      const newImages = getResponseImageCount() > initialImageCount;
      if (stopBtn || !inputReady || newImages) {
        started = true;
        safePost({ type: 'DEBUG', data: `[waitForComplete] Gemini已开始处理 (${elapsed()}s) stopBtn=${stopBtn} inputReady=${inputReady} newImages=${newImages}` });
        break;
      }
      await sleep(500);
    }
    if (!started) {
      safePost({ type: 'DEBUG', data: `[waitForComplete] ${START_TIMEOUT_MS / 1000}s内未检测到处理开始，强制进入阶段2` });
    }

    // 阶段2: 轮询等待停止按钮消失 + 输入框恢复可用 + 新图片出现（以「停止消失时」的图片数为基准，避免历史 20 张导致 当前1张 永远不>20）
    safePost({ type: 'DEBUG', data: '[waitForComplete] 阶段2: 等待生成完成(停止按钮消失+新图出现)...' });
    let countWhenStopFirstGone = null;
    let stopGoneSince = null;
    const MIN_IMAGE_WAIT_MS = 4000;
    while (Date.now() - startTime < maxWaitMs) {
      if (stopped) {
        safePost({ type: 'DEBUG', data: `[waitForComplete] 阶段2中因用户停止而退出 (${elapsed()}s)` });
        return false;
      }
      if (hasGemini1013Tip()) {
        safePost({ type: 'DEBUG', data: '[waitForComplete] 检测到 Gemini 1013 限制提示，将刷新页面' });
        throw new Error(REFRESH_1013);
      }
      if (hasGeminiPageError()) {
        safePost({ type: 'DEBUG', data: '[waitForComplete] 阶段2 检测到页面错误提示，将刷新页面' });
        throw new Error(REFRESH_1013);
      }
      if (hasStoppedDraftMessage()) {
        safePost({ type: 'DEBUG', data: '[waitForComplete] 检测到「你已让系统停止这条回答」，将刷新页面后从当前条继续' });
        throw new Error(REFRESH_STOPPED_DRAFT);
      }

      const currentImageCount = getResponseImageCount();
      if (!hasStopButton() && isInputReady()) {
        if (countWhenStopFirstGone === null) {
          countWhenStopFirstGone = currentImageCount;
          stopGoneSince = Date.now();
        }
        const moreThanWhenStopGone = currentImageCount > countWhenStopFirstGone;
        const atLeastOneAndStable = currentImageCount >= 1 && stopGoneSince && (Date.now() - stopGoneSince >= MIN_IMAGE_WAIT_MS);
        // 满足其一即视为「新图出现」：(1) 数量增加 (2) 已有至少 1 张且等满 4s，且要么基准为 0（首图），要么当前数=基准（例如当前1张基准1张，这一张就是刚生成完的）
        const newImageVisible = moreThanWhenStopGone || (atLeastOneAndStable && (countWhenStopFirstGone === 0 || currentImageCount === countWhenStopFirstGone));
        if (!newImageVisible) {
          if (elapsed() % 4 < 2) {
            safePost({ type: 'DEBUG', data: `[waitForComplete] 停止已消失 (${elapsed()}s) 当前${currentImageCount}张, 基准${countWhenStopFirstGone}张, 继续等新图或${MIN_IMAGE_WAIT_MS / 1000}s...` });
          }
        } else if (hasGeminiSavingIndicator()) {
          if (elapsed() % 6 < 2) {
            safePost({ type: 'DEBUG', data: '[waitForComplete] 新图已出现但仍在存图(Loading...)，等 Gemini 存完再进入稳定期' });
          }
        } else if (!isLatestImageLoaded()) {
          if (elapsed() % 6 < 2) {
            safePost({ type: 'DEBUG', data: '[waitForComplete] 新图已出现但最新图仍在加载(未 complete)，等待加载完成...' });
          }
        } else {
          safePost({ type: 'DEBUG', data: `[waitForComplete] 停止按钮已消失且新图片已出现、存图已结束, 等待${SETTLE_MS / 1000}s稳定期... (${elapsed()}s)` });
          await sleep(SETTLE_MS);
          if (stopped) {
            safePost({ type: 'DEBUG', data: `[waitForComplete] 稳定期内因用户停止而退出 (${elapsed()}s)` });
            return false;
          }
          if (hasGemini1013Tip()) {
            safePost({ type: 'DEBUG', data: '[waitForComplete] 稳定期内检测到 1013 限制，将刷新页面' });
            throw new Error(REFRESH_1013);
          }
          if (hasGeminiPageError()) {
            safePost({ type: 'DEBUG', data: '[waitForComplete] 稳定期内检测到页面错误，将刷新页面' });
            throw new Error(REFRESH_1013);
          }
          if (hasStoppedDraftMessage()) {
            safePost({ type: 'DEBUG', data: '[waitForComplete] 稳定期内检测到「你已让系统停止这条回答」，将刷新页面后从当前条继续' });
            throw new Error(REFRESH_STOPPED_DRAFT);
          }
          if (hasGeminiSavingIndicator()) {
            safePost({ type: 'DEBUG', data: '[waitForComplete] 检测到仍在存图(Loading...)，等 Gemini 存完再确认完成' });
          } else if (!isLatestImageLoaded()) {
            safePost({ type: 'DEBUG', data: '[waitForComplete] 最新图片仍在加载(未 complete 或无尺寸)，继续等待...' });
          } else if (!hasStopButton() && isInputReady()) {
            safePost({ type: 'DEBUG', data: `[waitForComplete] 确认生成完成（新图片已出现且存图结束）! 总耗时${elapsed()}s` });
            return true;
          } else {
            safePost({ type: 'DEBUG', data: '[waitForComplete] 稳定期内状态变化, 继续等待...' });
          }
        }
      }

      await sleep(POLL_MS);
      if (elapsed() % 10 < 3) {
        safePost({ type: 'DEBUG', data: `[waitForComplete] 仍在生成中... stopBtn=${hasStopButton()}, inputReady=${isInputReady()}, ${elapsed()}s` });
      }
    }

    throw new Error('等待超时（10分钟），请检查 Gemini 页面状态');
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
        safePost({ type: 'DEBUG', data: '[停止] 收到用户停止请求，已设置 stopped=true' });
        return;
      }

      if (msg.type !== 'START') return;

      const { prompts, delay, startIndex: msgStartIndex, onePerRefresh } = msg;
      const startIndex = typeof msgStartIndex === 'number' && msgStartIndex >= 0 ? msgStartIndex : 0;

      safePost({ type: 'DEBUG', data: `[主循环] 开始批量生成, 共${prompts.length}个, 从第${startIndex + 1}条开始, 间隔${delay}秒${onePerRefresh ? ', 每张后刷新' : ''}` });

      const MAX_RETRIES_PER_PROMPT = 2; // 每条最多尝试次数（含首次，即最多重试 1 次）
      const retryCountByIndex = {};

      for (let i = startIndex; i < prompts.length; i++) {
        safePost({ type: 'DEBUG', data: `[主循环] ===== 第${i + 1}/${prompts.length}个 =====` });

        if (stopped) {
          safePost({ type: 'DEBUG', data: `[主循环] 停止原因: 用户点击了停止 (在开始第${i + 1}个之前)` });
          safePost({ type: 'STOPPED', index: i });
          return;
        }
        if (hasGemini1013Tip()) {
          const resumeFrom = Math.max(0, i - 1);
          safePost({ type: 'DEBUG', data: `[主循环] 检测到 1013 限制，刷新后从第${resumeFrom + 1}条继续` });
          safePost({ type: 'REFRESH_AND_RESUME', index: resumeFrom, total: prompts.length });
          chrome.storage.local.set({ resumeBatch: { index: resumeFrom, prompts, delay, onePerRefresh } }, () => {
            window.location.reload();
          });
          return;
        }
        if (hasGeminiPageError()) {
          const resumeFrom = Math.max(0, i - 1);
          safePost({ type: 'DEBUG', data: `[主循环] 检测到页面错误提示，刷新后从第${resumeFrom + 1}条继续` });
          safePost({ type: 'REFRESH_AND_RESUME', index: resumeFrom, total: prompts.length });
          chrome.storage.local.set({ resumeBatch: { index: resumeFrom, prompts, delay, onePerRefresh } }, () => {
            window.location.reload();
          });
          return;
        }
        if (hasStoppedDraftMessage()) {
          safePost({ type: 'DEBUG', data: `[主循环] 发送前检测到「你已让系统停止这条回答」等报错，刷新后从第${i + 1}条继续` });
          safePost({ type: 'REFRESH_AND_RESUME', index: i, total: prompts.length });
          chrome.storage.local.set({ resumeBatch: { index: i, prompts, delay, onePerRefresh } }, () => {
            window.location.reload();
          });
          return;
        }

        const expectedImageCount = i;
        const currentImageCount = getResponseImageCount();
        if (currentImageCount < expectedImageCount) {
          safePost({ type: 'DEBUG', data: `[主循环] 漏生成检测: 当前${currentImageCount}张图，应有${expectedImageCount}张(与提示词序号对应)，刷新后从第${currentImageCount + 1}条补发` });
          safePost({ type: 'REFRESH_AND_RESUME', index: currentImageCount, total: prompts.length });
          chrome.storage.local.set({ resumeBatch: { index: currentImageCount, prompts, delay, onePerRefresh } }, () => {
            window.location.reload();
          });
          return;
        }
        if (currentImageCount > expectedImageCount) {
          safePost({ type: 'DEBUG', data: `[主循环] 当前${currentImageCount}张图多于已发提示数${expectedImageCount}，可能为历史记录，继续发送第${i + 1}条` });
        }

        const prompt = prompts[i];
        safePost({ type: 'PROGRESS', index: i, total: prompts.length, prompt });

        try {
          safePost({ type: 'DEBUG', data: `[主循环] 步骤1: 等待输入框就绪...` });
          const inputOk = await waitForInputReady();
          if (!inputOk) {
            throw new Error('输入框未就绪，请检查 Gemini 页面状态');
          }

          safePost({ type: 'DEBUG', data: `[主循环] 步骤2: 准备发送提示词` });
          await submitPrompt(prompt);

          safePost({ type: 'DEBUG', data: `[主循环] 步骤3: 提示词已发送, 等待生成完成...` });
          const ready = await waitForComplete();

          if (stopped || !ready) {
            const reason = stopped
              ? '用户点击了停止'
              : (ready === false ? 'waitForComplete 未就绪(可能超时或中途被停止)' : '未知');
            safePost({ type: 'DEBUG', data: `[主循环] 停止原因: ${reason} (stopped=${stopped}, ready=${ready})` });
            safePost({ type: 'STOPPED', index: i });
            return;
          }

          safePost({ type: 'GENERATED', index: i });
          safePost({ type: 'DEBUG', data: `[主循环] 第${i + 1}个生成完成!` });

          if (onePerRefresh && i < prompts.length - 1) {
            const POST_IMAGE_WAIT_MS = 14000;
            const WAIT_SAVING_GONE_MS = 90000;
            const POLL_SAVING_MS = 2000;
            safePost({ type: 'REFRESH_AND_RESUME', index: i + 1, total: prompts.length });
            // 先等「Loading Nano Banana...」消失，否则刷新会丢图
            let waited = 0;
            while (hasGeminiSavingIndicator() && waited < WAIT_SAVING_GONE_MS && !stopped) {
              if (waited > 0 && waited % 6 < 2) {
                safePost({ type: 'DEBUG', data: `[主循环] 等待存图提示消失再刷新... (已等${waited / 1000}s)` });
              }
              await sleep(POLL_SAVING_MS);
              waited += POLL_SAVING_MS;
            }
            if (stopped) {
              safePost({ type: 'DEBUG', data: '[主循环] 等待存图期间用户停止，取消刷新' });
              return;
            }
            if (waited >= WAIT_SAVING_GONE_MS && hasGeminiSavingIndicator()) {
              safePost({ type: 'DEBUG', data: '[主循环] 存图提示超时未消失，仍将等待固定时间后刷新' });
            } else if (waited > 0) {
              safePost({ type: 'DEBUG', data: `[主循环] 存图提示已消失 (等了${waited / 1000}s)，再等${POST_IMAGE_WAIT_MS / 1000}s后刷新` });
            }
            safePost({ type: 'DEBUG', data: `[主循环] 每张后刷新模式：再等${POST_IMAGE_WAIT_MS / 1000}s后刷新...` });
            await sleep(POST_IMAGE_WAIT_MS);
            if (stopped) {
              safePost({ type: 'DEBUG', data: '[主循环] 等待存图期间用户停止，取消刷新' });
              return;
            }
            chrome.storage.local.set({ resumeBatch: { index: i + 1, prompts, delay, onePerRefresh: true } }, () => {
              window.location.reload();
            });
            return;
          }

          if (i < prompts.length - 1) {
            safePost({ type: 'DEBUG', data: `[主循环] 等待${delay}秒后继续下一个...` });
            await sleep(delay * 1000);
            safePost({ type: 'DEBUG', data: `[主循环] 等待结束, 准备第${i + 2}个` });
          }
        } catch (err) {
          if (err.message === REFRESH_STOPPED_DRAFT) {
            safePost({ type: 'ERROR', message: '检测到「你已让系统停止这条回答」，将刷新页面并从第' + (i + 1) + '条继续', index: i });
            safePost({ type: 'REFRESH_AND_RESUME', index: i, total: prompts.length });
            chrome.storage.local.set({ resumeBatch: { index: i, prompts, delay, onePerRefresh } }, () => {
              window.location.reload();
            });
            return;
          }
          if (err.message === REFRESH_1013) {
            const resumeFrom = Math.max(0, i - 1);
            safePost({ type: 'ERROR', message: '检测到 Gemini 1013 限制，将刷新页面并从第' + (resumeFrom + 1) + '条继续', index: i });
            safePost({ type: 'REFRESH_AND_RESUME', index: resumeFrom, total: prompts.length });
            chrome.storage.local.set({ resumeBatch: { index: resumeFrom, prompts, delay, onePerRefresh } }, () => {
              window.location.reload();
            });
            return;
          }
          // 其它错误也拦截：刷新页面并保存进度，用户可点击「从第 N 条继续」
          safePost({ type: 'ERROR', message: err.message, index: i });
          safePost({ type: 'DEBUG', data: `[主循环] 发生异常，将刷新页面并从第${i + 1}条继续 - ${err.message}\n${err.stack}` });
          safePost({ type: 'REFRESH_AND_RESUME', index: i, total: prompts.length });
          chrome.storage.local.set({ resumeBatch: { index: i, prompts, delay, onePerRefresh } }, () => {
            window.location.reload();
          });
          return;
        }
      }

      safePost({ type: 'DEBUG', data: `[主循环] 全部完成!` });
      safePost({ type: 'DONE', total: prompts.length });
      chrome.storage.local.remove('resumeBatch');
    });

    port.onDisconnect.addListener(() => {
      if (activePort === port) {
        activePort = null;
      }
    });
  });
}
