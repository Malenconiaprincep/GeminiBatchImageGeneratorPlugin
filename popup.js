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

const btnUploadCos = document.getElementById('btn-upload-cos');
const cosSecretId = document.getElementById('cos-secret-id');
const cosSecretKey = document.getElementById('cos-secret-key');
const cosBucket = document.getElementById('cos-bucket');
const cosRegion = document.getElementById('cos-region');
const cosPrefix = document.getElementById('cos-prefix');

let port = null;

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

chrome.storage.local.get(['savedPrompts', 'cosConfig'], (result) => {
  if (result.savedPrompts) {
    promptsTextarea.value = result.savedPrompts;
  }
  if (result.cosConfig) {
    cosSecretId.value = result.cosConfig.secretId || '';
    cosSecretKey.value = result.cosConfig.secretKey || '';
    cosBucket.value = result.cosConfig.bucket || '';
    cosRegion.value = result.cosConfig.region || '';
    cosPrefix.value = result.cosConfig.prefix || 'gemini-images/';
  }
});

function saveCosConfig() {
  chrome.storage.local.set({
    cosConfig: {
      secretId: cosSecretId.value.trim(),
      secretKey: cosSecretKey.value.trim(),
      bucket: cosBucket.value.trim(),
      region: cosRegion.value.trim(),
      prefix: cosPrefix.value.trim()
    }
  });
}

[cosSecretId, cosSecretKey, cosBucket, cosRegion, cosPrefix].forEach(el => {
  el.addEventListener('change', saveCosConfig);
  el.addEventListener('blur', saveCosConfig);
});

// --- Batch generation ---

btnStart.addEventListener('click', async () => {
  const raw = promptsTextarea.value.trim();
  if (!raw) {
    updateStatus('⚠️', '请输入提示词', '至少输入一个提示词');
    return;
  }

  const prompts = raw.split(/\n\s*\n/).map(b => b.trim()).filter(Boolean);
  if (prompts.length === 0) {
    updateStatus('⚠️', '请输入提示词', '至少输入一个提示词');
    return;
  }

  const delay = parseInt(delayInput.value, 10) || 5;
  chrome.storage.local.set({ savedPrompts: raw });

  logEl.classList.remove('hidden');
  logContent.innerHTML = '';
  addLog(`共 ${prompts.length} 个提示词，间隔 ${delay} 秒`, 'info');

  setRunning(true);
  updateStatus('🚀', '正在启动...', `共 ${prompts.length} 个提示词`, 0);

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  if (!tab || !tab.url?.includes('gemini.google.com')) {
    updateStatus('❌', '请先打开 gemini.google.com', '在浏览器中打开 Gemini 页面后重试');
    setRunning(false);
    addLog('错误：当前标签页不是 gemini.google.com', 'error');
    return;
  }

  await ensureContentScript(tab.id);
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
      case 'GENERATED':
        addLog(`✅ 第 ${msg.index + 1} 个已完成`, 'success');
        break;
      case 'DONE':
        updateStatus('✅', '全部完成！', `共生成 ${msg.total} 张图片`, 100);
        addLog(`🎉 全部 ${msg.total} 个提示词已处理完成`, 'success');
        setRunning(false);
        port = null;
        break;
      case 'ERROR':
        updateStatus('❌', '发生错误', msg.message);
        addLog(`错误: ${msg.message}`, 'error');
        setRunning(false);
        port = null;
        break;
      case 'STOPPED':
        updateStatus('⏹', '已停止', `在第 ${msg.index + 1} 个提示词处停止`);
        addLog('已手动停止', 'info');
        setRunning(false);
        port = null;
        break;
    }
  });

  port.onDisconnect.addListener(() => {
    if (chrome.runtime.lastError) {
      addLog(`连接断开: ${chrome.runtime.lastError.message}`, 'error');
    }
    setRunning(false);
    port = null;
  });

  port.postMessage({ type: 'START', prompts, delay });
});

btnStop.addEventListener('click', () => {
  if (port) {
    port.postMessage({ type: 'STOP' });
    addLog('正在停止...', 'info');
  }
});

// --- Export image URLs ---

btnExport.addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  if (!tab || !tab.url?.includes('gemini.google.com')) {
    updateStatus('❌', '请先打开 gemini.google.com', '在浏览器中打开 Gemini 页面后重试');
    return;
  }

  btnExport.disabled = true;
  btnExport.textContent = '⏳ 正在获取...';
  logEl.classList.remove('hidden');
  addLog('正在收集图片链接...', 'info');

  try {
    await chrome.storage.local.remove('collectResult');
    await chrome.runtime.sendMessage({ type: 'COLLECT_IMAGES', tabId: tab.id });
    await new Promise(r => setTimeout(r, 500));

    const { collectResult: response } = await chrome.storage.local.get('collectResult');

    if (response?.success && response.urls?.length > 0) {
      urlsPanel.classList.remove('hidden');
      urlsCount.textContent = response.urls.length;
      urlsOutput.value = response.urls.join('\n');
      updateStatus('✅', '获取完成', `共 ${response.urls.length} 个图片链接`);
      addLog(`✅ 获取到 ${response.urls.length} 个图片链接`, 'success');
    } else {
      updateStatus('⚠️', '没有找到图片', response?.debug || '请先生成图片后再获取');
      addLog(`未找到图片 (${response?.debug || '无详情'})`, 'error');
    }
  } catch (err) {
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

// --- Upload to COS ---

function dataUrlToBlob(dataUrl) {
  const parts = dataUrl.split(',');
  const mime = parts[0].match(/:(.*?);/)[1];
  const raw = atob(parts[1]);
  const arr = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
  return new Blob([arr], { type: mime });
}

function getFileExt(mimeType) {
  if (mimeType.includes('png')) return 'png';
  if (mimeType.includes('webp')) return 'webp';
  if (mimeType.includes('gif')) return 'gif';
  return 'jpg';
}

btnUploadCos.addEventListener('click', async () => {
  const urls = urlsOutput.value.trim().split('\n').filter(Boolean);
  if (urls.length === 0) {
    updateStatus('⚠️', '没有图片链接', '请先获取图片链接');
    return;
  }

  const secretId = cosSecretId.value.trim();
  const secretKey = cosSecretKey.value.trim();
  const bucket = cosBucket.value.trim();
  const region = cosRegion.value.trim();
  const prefix = cosPrefix.value.trim();

  if (!secretId || !secretKey || !bucket || !region) {
    updateStatus('⚠️', '请填写 COS 配置', '展开下方 COS 配置面板填写');
    document.getElementById('cos-config').open = true;
    return;
  }

  saveCosConfig();

  const cos = new COS({
    SecretId: secretId,
    SecretKey: secretKey,
  });

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) {
    updateStatus('❌', '找不到活动标签页');
    return;
  }

  btnUploadCos.disabled = true;
  btnUploadCos.textContent = '⏳ 上传中...';
  logEl.classList.remove('hidden');
  addLog(`开始上传 ${urls.length} 张图片到 COS...`, 'info');
  updateStatus('☁️', '正在上传到 COS', `0/${urls.length}`, 0);

  const cosUrls = [];
  let uploaded = 0;

  for (let i = 0; i < urls.length; i++) {
    const imageUrl = urls[i];
    addLog(`[${i + 1}/${urls.length}] 正在下载图片...`, 'info');

    try {
      const fetchResult = await chrome.runtime.sendMessage({
        type: 'FETCH_IMAGE',
        tabId: tab.id,
        imageUrl
      });

      if (!fetchResult?.success) {
        addLog(`[${i + 1}] 下载失败: ${fetchResult?.error || '未知错误'}`, 'error');
        continue;
      }

      const blob = dataUrlToBlob(fetchResult.dataUrl);
      const ext = getFileExt(fetchResult.type || blob.type);
      const timestamp = Date.now();
      const key = `${prefix}${timestamp}_${i + 1}.${ext}`;

      addLog(`[${i + 1}/${urls.length}] 上传到 COS: ${key}`, 'info');

      await new Promise((resolve, reject) => {
        cos.putObject({
          Bucket: bucket,
          Region: region,
          Key: key,
          Body: blob,
        }, (err, data) => {
          if (err) {
            reject(err);
          } else {
            const cosUrl = `https://${bucket}.cos.${region}.myqcloud.com/${key}`;
            cosUrls.push(cosUrl);
            resolve(data);
          }
        });
      });

      uploaded++;
      const pct = Math.round(((i + 1) / urls.length) * 100);
      updateStatus('☁️', `上传中 (${uploaded}/${urls.length})`, key, pct);
      addLog(`✅ [${i + 1}] 上传成功`, 'success');

    } catch (err) {
      addLog(`[${i + 1}] 上传失败: ${err.message}`, 'error');
    }
  }

  if (cosUrls.length > 0) {
    urlsOutput.value = cosUrls.join('\n');
    urlsCount.textContent = cosUrls.length;
    updateStatus('✅', '上传完成', `成功 ${cosUrls.length}/${urls.length} 张`, 100);
    addLog(`🎉 上传完成，成功 ${cosUrls.length} 张`, 'success');
  } else {
    updateStatus('❌', '上传失败', '没有成功上传的图片');
    addLog('所有图片上传均失败', 'error');
  }

  btnUploadCos.disabled = false;
  btnUploadCos.textContent = '☁️ 上传到 COS';
});
