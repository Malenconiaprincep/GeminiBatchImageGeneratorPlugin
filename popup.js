const btnStart = document.getElementById('btn-start');
const btnStop = document.getElementById('btn-stop');
const promptsTextarea = document.getElementById('prompts');
const delayInput = document.getElementById('delay');
const statusEl = document.getElementById('status');
const statusIcon = document.getElementById('status-icon');
const statusText = document.getElementById('status-text');
const statusDetail = document.getElementById('status-detail');
const progressFill = document.getElementById('progress-fill');
const logEl = document.getElementById('log');
const logContent = document.getElementById('log-content');

const btnExport = document.getElementById('btn-export');
const btnCopy = document.getElementById('btn-copy');
const urlsPanel = document.getElementById('urls-panel');
const urlsOutput = document.getElementById('urls-output');
const urlsCount = document.getElementById('urls-count');

const batchPanel = document.getElementById('batch-panel');
const batchList = document.getElementById('batch-list');
const batchCount = document.getElementById('batch-count');
const apiUrlInput = document.getElementById('api-url');
const btnSubmitBatch = document.getElementById('btn-submit-batch');

const resumePanel = document.getElementById('resume-panel');
const resumeIndexEl = document.getElementById('resume-index');
const resumeIndexBtnEl = document.getElementById('resume-index-btn');
const btnResume = document.getElementById('btn-resume');
const btnResumeCancel = document.getElementById('btn-resume-cancel');
const onePerRefreshCheckbox = document.getElementById('one-per-refresh');
const autoSubmitAfterGenerate = document.getElementById('auto-submit-after-generate');

let batchItems = [];
let port = null;
let currentBatchTabId = null;
let autoResumeTimer = null;
/** 生成停止后若勾选了「自动获取并提交」，在「获取图片链接」成功后会再自动点「提交到接口」 */
let shouldAutoSubmitAfterExport = false;
const AUTO_RESUME_DELAY_MS = 3000;

async function ensureContentScript(tabId) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'PING' });
  } catch {
    await chrome.runtime.sendMessage({ type: 'INJECT_CONTENT_SCRIPT', tabId });
    await new Promise(r => setTimeout(r, 500));
  }
}

function addLog(text, type = 'info') {
  const now = new Date();
  const time = now.toLocaleTimeString('zh-CN', { hour12: false });
  const entry = document.createElement('div');
  entry.className = `log-entry ${type}`;
  entry.innerHTML = `<span class="time">[${time}]</span>${text}`;
  logContent.appendChild(entry);
  logContent.scrollTop = logContent.scrollHeight;
}

function updateStatus(icon, text, detail, progress) {
  statusEl.classList.remove('hidden');
  statusIcon.textContent = icon;
  statusText.textContent = text;
  statusDetail.textContent = detail || '';
  if (progress !== undefined) {
    progressFill.style.width = `${progress}%`;
  }
}

function setRunning(running) {
  btnStart.disabled = running;
  btnStop.disabled = !running;
  promptsTextarea.disabled = running;
  delayInput.disabled = running;
}

// --- Restore saved data ---

chrome.storage.local.get(['savedPrompts', 'resumeBatch'], (result) => {
  if (result.savedPrompts) {
    promptsTextarea.value = result.savedPrompts;
  }
  if (result.resumeBatch) {
    showResumePanel(result.resumeBatch, true);
  }
});

function showResumePanel(data, autoResume = true) {
  if (autoResumeTimer) {
    clearTimeout(autoResumeTimer);
    autoResumeTimer = null;
  }
  const n = data.index + 1;
  resumeIndexEl.textContent = n;
  resumeIndexBtnEl.textContent = n;
  resumePanel.classList.remove('hidden');
  if (autoResume && data.prompts && data.prompts.length > 0) {
    autoResumeTimer = setTimeout(() => {
      autoResumeTimer = null;
      doResumeBatch();
    }, AUTO_RESUME_DELAY_MS);
    addLog(`${AUTO_RESUME_DELAY_MS / 1000} 秒后自动从第 ${n} 条继续...`, 'info');
  }
}

function hideResumePanel() {
  if (autoResumeTimer) {
    clearTimeout(autoResumeTimer);
    autoResumeTimer = null;
  }
  resumePanel.classList.add('hidden');
}

async function doResumeBatch() {
  const result = await chrome.storage.local.get('resumeBatch');
  const data = result.resumeBatch;
  if (!data || !Array.isArray(data.prompts) || data.prompts.length === 0) {
    hideResumePanel();
    return;
  }
  await chrome.storage.local.remove('resumeBatch');
  hideResumePanel();
  addLog('正在自动从第 ' + (data.index + 1) + ' 条继续...', 'info');
  await startBatch(data.prompts, data.delay || 5, data.index, data.onePerRefresh);
}

// --- Batch generation ---

async function startBatch(prompts, delay, startIndex = 0, onePerRefresh = false) {
  if (startIndex === 0) {
    await chrome.storage.local.remove('resumeBatch');
  }
  hideResumePanel();

  logEl.classList.remove('hidden');
  if (startIndex === 0) {
    logContent.innerHTML = '';
  }
  addLog(`共 ${prompts.length} 个提示词，从第 ${startIndex + 1} 条开始，间隔 ${delay} 秒${onePerRefresh ? '，每张后刷新' : ''}`, 'info');

  setRunning(true);
  updateStatus('🚀', '正在启动...', `共 ${prompts.length} 个，从第 ${startIndex + 1} 条开始`, 0);

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  if (!tab || !tab.url?.includes('gemini.google.com')) {
    updateStatus('❌', '请先打开 gemini.google.com', '在浏览器中打开 Gemini 页面后重试');
    setRunning(false);
    addLog('错误：当前标签页不是 gemini.google.com', 'error');
    return;
  }

  await ensureContentScript(tab.id);
  currentBatchTabId = tab.id;
  port = chrome.tabs.connect(tab.id, { name: 'batch-generator' });

  port.onMessage.addListener((msg) => {
    switch (msg.type) {
      case 'PROGRESS': {
        const pct = Math.round(((msg.index + 1) / msg.total) * 100);
        updateStatus('⏳', `正在生成 (${msg.index + 1}/${msg.total})`, msg.prompt, pct);
        addLog(`[${msg.index + 1}/${msg.total}] 发送: ${msg.prompt}`, 'info');
        break;
      }
      case 'WAITING':
        addLog('等待生成完成...', 'info');
        break;
      case 'DEBUG':
        addLog(`🔍 ${msg.data}`, 'info');
        break;
      case 'GENERATED':
        addLog(`✅ 第 ${msg.index + 1} 个已完成`, 'success');
        break;
      case 'DOWNLOAD_PROGRESS':
        addLog(`📥 第 ${msg.index + 1} 个：已下载 ${msg.downloadCount} 张图片到本地`, 'success');
        break;
      case 'RETRY':
        updateStatus('🔄', `第 ${msg.index + 1} 条重试中`, `检测到「你已让系统停止这条回答」(${msg.retries}/${msg.maxRetries})`);
        addLog(`🔄 第 ${msg.index + 1} 条将重试 (${msg.retries}/${msg.maxRetries})`, 'info');
        break;
      case 'REFRESH_AND_RESUME':
        updateStatus('🔄', '正在刷新页面...', `将从第 ${msg.index + 1} 条继续`);
        addLog(`页面将刷新，刷新后请点击「从第 ${msg.index + 1} 条继续」`, 'info');
        break;
      case 'DONE':
        updateStatus('✅', '全部完成！', `共生成 ${msg.total} 张图片`, 100);
        addLog(`🎉 全部 ${msg.total} 个提示词已处理完成`, 'success');
        setRunning(false);
        port = null;
        loadDownloadedItems();
        if (autoSubmitAfterGenerate?.checked) {
          shouldAutoSubmitAfterExport = true;
          addLog('正在自动点击「获取图片链接」...', 'info');
          btnExport.click();
        }
        break;
      case 'ERROR':
        updateStatus('❌', '发生错误', msg.message);
        addLog(`错误: ${msg.message}`, 'error');
        setRunning(false);
        port = null;
        if (autoSubmitAfterGenerate?.checked) {
          shouldAutoSubmitAfterExport = true;
          addLog('正在自动点击「获取图片链接」...', 'info');
          btnExport.click();
        }
        break;
      case 'STOPPED':
        updateStatus('⏹', '已停止', `在第 ${msg.index + 1} 个提示词处停止`);
        addLog('已手动停止', 'info');
        setRunning(false);
        port = null;
        if (autoSubmitAfterGenerate?.checked) {
          shouldAutoSubmitAfterExport = true;
          addLog('正在自动点击「获取图片链接」...', 'info');
          btnExport.click();
        }
        break;
    }
  });

  port.onDisconnect.addListener(() => {
    if (chrome.runtime.lastError) {
      addLog(`连接断开: ${chrome.runtime.lastError.message}`, 'error');
    }
    setRunning(false);
    port = null;
    chrome.storage.local.get('resumeBatch', (res) => {
      if (res.resumeBatch) showResumePanel(res.resumeBatch, true);
    });
  });

  port.postMessage({ type: 'START', prompts, delay, startIndex, onePerRefresh: !!onePerRefresh });
}

btnStart.addEventListener('click', async () => {
  const raw = promptsTextarea.value.trim();
  if (!raw) {
    updateStatus('⚠️', '请输入提示词', '至少输入一个提示词');
    return;
  }

  const prompts = parsePromptBlocks(raw);
  if (prompts.length === 0) {
    updateStatus('⚠️', '请输入提示词', '至少输入一个提示词');
    return;
  }

  const delay = parseInt(delayInput.value, 10) || 5;
  const onePerRefresh = onePerRefreshCheckbox ? onePerRefreshCheckbox.checked : false;
  chrome.storage.local.set({ savedPrompts: raw });

  await chrome.runtime.sendMessage({ type: 'CLEAR_DOWNLOADED_ITEMS' });

  await startBatch(prompts, delay, 0, onePerRefresh);
});

btnResume.addEventListener('click', async () => {
  if (autoResumeTimer) {
    clearTimeout(autoResumeTimer);
    autoResumeTimer = null;
  }
  await doResumeBatch();
});

btnResumeCancel.addEventListener('click', () => {
  chrome.storage.local.remove('resumeBatch');
  hideResumePanel();
});

btnStop.addEventListener('click', () => {
  if (port) {
    port.postMessage({ type: 'STOP' });
    addLog('正在停止...', 'info');
  }
});

// --- Load downloaded items from storage ---

async function loadDownloadedItems() {
  try {
    const resp = await chrome.runtime.sendMessage({ type: 'GET_DOWNLOADED_ITEMS' });
    const items = resp?.items || [];

    if (items.length === 0) {
      addLog('⚠️ 没有自动下载的图片数据', 'info');
      return;
    }

    batchItems = items.map(item => ({
      word: item.word,
      flashcard_image: item.flashcard_image,
      localPath: item.localPath || '',
      originalUrl: item.originalUrl || ''
    }));

    batchPanel.classList.remove('hidden');
    renderBatchList();

    const withPath = items.filter(i => i.localPath).length;
    const withBase64 = items.filter(i => i.flashcard_image?.startsWith('data:')).length;
    addLog(`📦 已自动收集 ${items.length} 张图片 (base64: ${withBase64}, 本地路径: ${withPath})`, 'success');

    // 显示本地路径信息
    items.forEach((item, i) => {
      if (item.localPath) {
        addLog(`  📁 ${item.word}: ${item.localPath}`, 'info');
      }
    });
  } catch (err) {
    addLog(`加载下载数据失败: ${err.message}`, 'error');
  }
}

// --- 按「序号. Subject 单词」分块，与 crossword-api 一致，避免按空行拆成 60 条 ---
function parsePromptBlocks(rawResult) {
  if (!rawResult || !rawResult.trim()) return [];
  return rawResult
    .split(/\n(?=\d+\.\s+Subject\s+)/)
    .map(s => s.trim())
    .filter(s => /^\d+\.\s+Subject\s+/.test(s));
}

// --- Extract word from prompt text（仅认「数字. Subject 单词」格式，避免误用「你说」等界面文案）---
function extractWord(promptText) {
  if (!promptText || typeof promptText !== 'string') return '';
  const firstLine = promptText.split('\n')[0].trim();
  const subjectMatch = firstLine.match(/^\d+\.\s*Subject\s+(.+)/i);
  const word = subjectMatch ? subjectMatch[1].trim() : (firstLine.match(/^\d+\.\s*(.+)/) || [])[1]?.trim() || firstLine.slice(0, 30);
  if (!word) return '';
  if (/[\u4e00-\u9fff]/.test(word)) return '';
  return word;
}

// --- Render batch items list ---

function renderBatchList() {
  batchList.innerHTML = '';
  batchCount.textContent = batchItems.length;

  if (batchItems.length === 0) {
    batchList.innerHTML = '<div class="batch-empty">暂无数据</div>';
    return;
  }

  batchItems.forEach((item, i) => {
    const el = document.createElement('div');
    el.className = 'batch-item';

    const urlDisplay = item.flashcard_image.startsWith('data:')
      ? `data:image (${Math.round(item.flashcard_image.length / 1024)}KB)`
      : item.flashcard_image;

    const pathDisplay = item.localPath
      ? `<span class="batch-item-path" title="${item.localPath}">📁 ${item.localPath.split('/').pop()}</span>`
      : '';

    el.innerHTML = `
      <span class="batch-item-index">${i + 1}</span>
      <img class="batch-item-thumb" src="${item.flashcard_image}" alt="${item.word}" referrerpolicy="no-referrer" />
      <div class="batch-item-info">
        <span class="batch-item-word">${item.word}</span>
        <span class="batch-item-url" title="${urlDisplay}">${urlDisplay}</span>
        ${pathDisplay}
      </div>
      <button class="batch-item-remove" data-idx="${i}" title="移除">✕</button>
    `;

    el.querySelector('.batch-item-thumb').addEventListener('error', function () {
      this.style.display = 'none';
    });

    batchList.appendChild(el);
  });

  batchList.querySelectorAll('.batch-item-remove').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = parseInt(btn.dataset.idx, 10);
      batchItems.splice(idx, 1);
      renderBatchList();
      addLog(`已移除第 ${idx + 1} 项`, 'info');
    });
  });
}

// --- Export image URLs ---

btnExport.addEventListener('click', async () => {
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const tabIdToUse = currentBatchTabId || activeTab?.id;
  if (!tabIdToUse) {
    updateStatus('❌', '无法获取标签页', '请确保有当前窗口的标签页');
    return;
  }
  let tab = activeTab?.id === tabIdToUse ? activeTab : null;
  if (!tab && tabIdToUse) {
    try {
      tab = await chrome.tabs.get(tabIdToUse);
    } catch (_) {}
  }
  if (!tab?.url?.includes('gemini.google.com')) {
    updateStatus('❌', '请先打开 gemini.google.com', '在浏览器中打开 Gemini 页面后重试');
    return;
  }

  btnExport.disabled = true;
  btnExport.textContent = '⏳ 正在获取...';
  logEl.classList.remove('hidden');
  addLog('正在收集图片链接...', 'info');

  try {
    await chrome.storage.local.remove('collectResult');
    await chrome.runtime.sendMessage({ type: 'COLLECT_IMAGES', tabId: tabIdToUse });
    await new Promise(r => setTimeout(r, 500));

    const { collectResult: response } = await chrome.storage.local.get('collectResult');
    if (response?.success && response.urls?.length > 0) {
      const base64List = response.urls;
      const originalUrls = response.originalUrls || response.urls;
      const promptTexts = response.promptTexts || [];
      const convertedCount = base64List.filter(b => b.startsWith('data:')).length;

      urlsPanel.classList.remove('hidden');
      urlsCount.textContent = originalUrls.length;
      urlsOutput.value = originalUrls.join('\n');
      updateStatus('✅', '获取完成', `共 ${originalUrls.length} 个图片，${convertedCount} 个已转 base64`);
      addLog(`✅ 获取到 ${originalUrls.length} 个图片，${convertedCount} 个已转 base64`, 'success');

      const raw = promptsTextarea.value.trim();
      const prompts = parsePromptBlocks(raw);

      batchItems = [];
      for (let i = 0; i < base64List.length; i++) {
        const textFromDom = promptTexts[i];
        const word = textFromDom
          ? extractWord(textFromDom)
          : (i < prompts.length ? extractWord(prompts[i]) : `UNKNOWN_${i + 1}`);
        batchItems.push({ word: word || `UNKNOWN_${i + 1}`, flashcard_image: base64List[i] });
      }

      batchPanel.classList.remove('hidden');
      renderBatchList();
      addLog(`✅ 已按「图上/上文提示词」配对 ${batchItems.length} 组单词-图片（避免跳数错位）`, 'success');

      if (shouldAutoSubmitAfterExport) {
        shouldAutoSubmitAfterExport = false;
        if (apiUrlInput.value.trim()) {
          addLog('获取完成，正在自动点击「提交到接口」...', 'info');
          setTimeout(() => btnSubmitBatch.click(), 300);
        } else {
          addLog('未设置接口地址，请填写后手动点击「提交到接口」', 'info');
        }
      }
    } else {
      if (shouldAutoSubmitAfterExport) shouldAutoSubmitAfterExport = false;
      updateStatus('⚠️', '没有找到图片', response?.debug || '请先生成图片后再获取');
      addLog(`未找到图片 (${response?.debug || '无详情'})`, 'error');
    }
  } catch (err) {
    if (shouldAutoSubmitAfterExport) shouldAutoSubmitAfterExport = false;
    updateStatus('❌', '获取失败', err.message);
    addLog(`获取失败: ${err.message}`, 'error');
  } finally {
    btnExport.disabled = false;
    btnExport.textContent = '📥 获取图片链接';
  }
});

btnCopy.addEventListener('click', () => {
  const text = urlsOutput.value;
  if (!text) return;

  navigator.clipboard.writeText(text).then(() => {
    const original = btnCopy.textContent;
    btnCopy.textContent = '✅ 已复制';
    setTimeout(() => { btnCopy.textContent = original; }, 1500);
    addLog('图片链接已复制到剪贴板', 'success');
  }).catch(() => {
    urlsOutput.select();
    document.execCommand('copy');
    btnCopy.textContent = '✅ 已复制';
    setTimeout(() => { btnCopy.textContent = '📋 复制全部'; }, 1500);
  });
});

// --- Submit batch to API ---

btnSubmitBatch.addEventListener('click', async () => {
  if (batchItems.length === 0) {
    updateStatus('⚠️', '没有数据', '请先获取图片链接');
    return;
  }

  const apiUrl = apiUrlInput.value.trim();
  if (!apiUrl) {
    updateStatus('⚠️', '请输入接口地址', '');
    return;
  }

  btnSubmitBatch.disabled = true;
  btnSubmitBatch.textContent = '⏳ 提交中...';
  addLog(`正在提交 ${batchItems.length} 条数据到 ${apiUrl}`, 'info');

  try {
    await chrome.storage.local.set({
      proxyRequest: {
        url: apiUrl,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: batchItems }),
      }
    });

    const resp = await chrome.runtime.sendMessage({ type: 'PROXY_FETCH_FROM_STORAGE' });

    if (!resp || !resp.ok) {
      throw new Error(resp ? `HTTP ${resp.status}: ${resp.body}` : 'background 无响应，请重新加载扩展');
    }

    const result = JSON.parse(resp.body);
    updateStatus('✅', '提交成功', `已提交 ${batchItems.length} 条数据`);
    addLog(`✅ 提交成功: ${JSON.stringify(result).slice(0, 200)}`, 'success');
  } catch (err) {
    updateStatus('❌', '提交失败', err.message);
    addLog(`提交失败: ${err.message}`, 'error');
  } finally {
    btnSubmitBatch.disabled = false;
    btnSubmitBatch.textContent = '🚀 提交到接口';
  }
});

// --- Restore saved API URL & auto-submit checkbox ---

chrome.storage.local.get(['savedApiUrl', 'autoSubmitAfterGenerate'], (result) => {
  if (result.savedApiUrl) apiUrlInput.value = result.savedApiUrl;
  if (autoSubmitAfterGenerate && typeof result.autoSubmitAfterGenerate === 'boolean') {
    autoSubmitAfterGenerate.checked = result.autoSubmitAfterGenerate;
  }
});

apiUrlInput.addEventListener('change', () => {
  chrome.storage.local.set({ savedApiUrl: apiUrlInput.value.trim() });
});

if (autoSubmitAfterGenerate) {
  autoSubmitAfterGenerate.addEventListener('change', () => {
    chrome.storage.local.set({ autoSubmitAfterGenerate: autoSubmitAfterGenerate.checked });
  });
}

