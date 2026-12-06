'use strict';

(() => {
  const STORAGE_KEY = 'lizhi.gift-session.v2';
  const FAVORITES_KEY = 'haoli.favorites.v1';
  const stream = document.getElementById('chatStream');
  const input = document.getElementById('chatInput');
  const sendButton = document.getElementById('sendBtn');
  const apiBaseUrl = String(window.LIZHI_CONFIG?.apiBaseUrl || '').replace(/\/+$/, '');
  let config = null;
  let pending = false;
  let lastAttempt = null;
  let disposeDeck = null;
  let media = new Map();
  const mediaRequested = new Set();
  const mediaInFlight = new Set();
  const mediaRetries = new Map();
  let session = { state: null, turn: null, messages: [], reference: null };
  let favorites = [];
  let favoritesOpen = false;
  let favoritesExpanded = false;
  let favoritesCycling = false;
  let favoritesQuery = '';
  let favoritesActiveId = null;
  let favoritesViewMode = 'stack';
  let favoritesCloseTimer = null;
  let referencePreview = '';
  const referenceInput = document.createElement('input');
  referenceInput.type = 'file'; referenceInput.accept = 'image/jpeg,image/png,image/webp'; referenceInput.hidden = true;
  referenceInput.setAttribute('aria-label', '选择物品参考图');
  const referenceButton = document.createElement('button');
  referenceButton.type = 'button'; referenceButton.className = 'reference-upload'; referenceButton.disabled = true;
  referenceButton.setAttribute('aria-label', '添加物品参考图'); referenceButton.title = '添加物品参考图';
  referenceButton.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="3" height="18" width="18" y="3" rx="5"/><circle cx="8" cy="8" r="1.5"/><path d="m4 17 5-5 4 4 3-3 5 5"/></svg>';
  const composerWrap = document.querySelector('.composer-wrap');
  const inputBar = document.querySelector('.input-bar');
  inputBar.prepend(referenceButton);
  composerWrap.append(referenceInput);
  const favoritesDock = document.createElement('section');
  favoritesDock.className = 'favorites-dock';
  favoritesDock.setAttribute('aria-label', '收藏夹');
  composerWrap.insertBefore(favoritesDock, inputBar);
  const favoritesOverlay = document.createElement('div');
  favoritesOverlay.className = 'favorites-overlay';
  favoritesOverlay.hidden = true;
  document.body.append(favoritesOverlay);
  const referenceBar = document.createElement('div'); referenceBar.className = 'reference-bar'; referenceBar.hidden = true;
  composerWrap.insertBefore(referenceBar, favoritesDock);
  const integrationDialog = document.createElement('dialog');
  integrationDialog.className = 'integration-dialog';
  integrationDialog.setAttribute('aria-labelledby', 'integrationTitle');
  document.body.append(integrationDialog);
  const integrationButton = document.createElement('button');
  integrationButton.type = 'button';
  integrationButton.className = 'tool-btn';
  integrationButton.textContent = '接入';
  document.querySelector('.top-tools').prepend(integrationButton);
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY));
    if (saved?.version === 2 && Array.isArray(saved.messages) && saved.messages.length <= 40
      && saved.messages.every(message => ['user', 'assistant'].includes(message.role) && typeof message.text === 'string')
      && (!saved.state || saved.state.version === 1)
      && (!saved.turn || (Array.isArray(saved.turn.candidates) && Array.isArray(saved.turn.profile)))) session = saved;
  } catch { /* Storage may be unavailable; the current conversation still works. */ }
  try {
    const savedFavs = JSON.parse(localStorage.getItem(FAVORITES_KEY));
    if (Array.isArray(savedFavs)) {
      favorites = savedFavs.filter(item => item && typeof item.id === 'string' && typeof item.name === 'string').slice(0, 50);
    }
  } catch { /* Ignore storage read failures. */ }

  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  const button = (label, attributes = '', style = 'agent-option') => `<button type="button" class="${style}" ${attributes} ${pending ? 'disabled' : ''}>${escape(label)}</button>`;
  const safeUrl = value => {
    try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : ''; }
    catch { return ''; }
  };

  function connectionSnippet(title, text) {
    return `<div class="integration-snippet"><div><span>${escape(title)}</span><button type="button" class="agent-option" data-copy-integration>复制</button></div><pre><code>${escape(text)}</code></pre></div>`;
  }

  async function openIntegrations() {
    integrationDialog.innerHTML = '<header><h2 id="integrationTitle">接入 HaoLi</h2><button type="button" class="agent-option" data-close-integration aria-label="关闭接入说明">关闭</button></header><p role="status">正在读取接入状态…</p>';
    if (!integrationDialog.open) integrationDialog.showModal();
    try {
      const metadata = await fetchJson('/api/integrations');
      const base = apiBaseUrl || window.location.origin;
      const mcp = `${base}/mcp`;
      const api = `${base}/api/v1`;
      const codex = `[mcp_servers.haoli]\nurl = "${mcp}"\nbearer_token_env_var = "HAOLI_API_KEY"\nstartup_timeout_sec = 60\ntool_timeout_sec = 150`;
      const curl = `curl '${api}/chat' \\\n  -H "Authorization: Bearer $HAOLI_API_KEY" \\\n  -H 'Content-Type: application/json' \\\n  -d '{"text":"给妈妈过生日，预算500，不着急，不要厨房用品"}'`;
      integrationDialog.innerHTML = `<header><h2 id="integrationTitle">接入 HaoLi</h2><button type="button" class="agent-option" data-close-integration aria-label="关闭接入说明">关闭</button></header>
        <p class="integration-status">${metadata.enabled ? 'MCP 与 API 接入已启用。' : '软件接入暂未开放，选礼功能仍可正常使用。'}</p>
        <section><h3>让 Codex 等软件调用 HaoLi</h3><p>将下面配置加入 Codex 的 config.toml，并在客户端环境中配置 HAOLI_API_KEY。</p>
          ${connectionSnippet('Codex MCP 配置', codex)}<p class="integration-muted">兼容支持 Streamable HTTP 和 Bearer 授权的 MCP 客户端。继续对话时，软件需传回上次结果中的 state。</p>
          <ul>${(metadata.tools || []).map(tool => `<li><code>${escape(tool.name)}</code></li>`).join('')}</ul></section>
        <section><h3>HTTP API 接入</h3><p>通过 HTTPS 调用 HaoLi，使用接入凭据完成验证。</p>${connectionSnippet('请求示例', curl)}
          <a href="${escape(api)}/openapi.json" target="_blank" rel="noopener noreferrer">查看 OpenAPI 接口说明</a></section>`;
    } catch {
      integrationDialog.querySelector('[role=status]').textContent = '暂时无法读取接入状态，请关闭后重试。';
    }
  }
  integrationButton.onclick = openIntegrations;
  integrationDialog.addEventListener('click', async event => {
    if (event.target.closest('[data-close-integration]')) { integrationDialog.close(); return; }
    const copy = event.target.closest('[data-copy-integration]');
    if (!copy) return;
    try {
      await navigator.clipboard.writeText(copy.closest('.integration-snippet').querySelector('code').textContent);
      copy.textContent = '已复制';
    } catch { copy.textContent = '请选中文本复制'; }
  });

  function persist() {
    try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ ...session, version: 2 })); }
    catch { showStatus('当前浏览器无法保存会话，关闭页面后记录可能无法恢复。'); }
  }

  function showStatus(message, retry = false) {
    let box = document.getElementById('agentStatus');
    if (!box) {
      box = document.createElement('div');
      box.id = 'agentStatus';
      box.setAttribute('role', 'status');
      document.querySelector('.composer-wrap').prepend(box);
    }
    box.innerHTML = message ? `<span>${escape(message)}</span>${retry ? button('重试', 'data-retry') : ''}` : '';
  }

  async function fetchJson(url, options = {}, timeout = 65000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(`${apiBaseUrl}${url}`, { ...options, signal: controller.signal,
        headers: { 'Content-Type': 'application/json', ...options.headers } });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '请求失败，请稍后重试。');
      return result;
    } finally { clearTimeout(timer); }
  }

  function updateReference() {
    referenceButton.disabled = pending || !config?.visionEnabled;
    referenceButton.title = config?.visionEnabled ? '添加物品参考图' : '参考图识别暂不可用，先用文字描述也可以';
    referenceBar.hidden = !session.reference;
    if (!session.reference) { referenceBar.replaceChildren(); return; }
    referenceBar.innerHTML = `${referencePreview ? `<img src="${referencePreview}" alt="你添加的物品参考图" />` : '<span class="reference-symbol" aria-hidden="true">▧</span>'}<span>参考图已添加</span><div>${session.reference.canRank && session.turn?.candidates?.length ? button('按参考图匹配', 'data-reference-rank') : ''}${button('移除', 'data-reference-remove')}</div>`;
  }
  async function compactImage(file) {
    if (!['image/jpeg','image/png','image/webp'].includes(file.type) || file.size > 12 * 1024 * 1024) throw new Error('请选择不超过 12MB 的 JPG、PNG 或 WebP 物品图片。');
    let objectUrl;
    const bitmap = window.createImageBitmap ? await createImageBitmap(file) : await new Promise((resolve,reject)=>{objectUrl=URL.createObjectURL(file);const image=new Image();image.onload=()=>resolve(image);image.onerror=()=>{URL.revokeObjectURL(objectUrl);reject(new Error('图片无法读取，请换一张清晰图片。'));};image.src=objectUrl;});
    try {
      if (bitmap.width * bitmap.height > 24000000 || Math.max(bitmap.width,bitmap.height)>8000) throw new Error('图片尺寸过大，请裁剪物品后重新上传。');
      const scale = Math.min(1,1280/Math.max(bitmap.width,bitmap.height));
      const canvas = document.createElement('canvas'); canvas.width = Math.round(bitmap.width*scale); canvas.height = Math.round(bitmap.height*scale);
      const context = canvas.getContext('2d'); context.fillStyle = '#fff'; context.fillRect(0,0,canvas.width,canvas.height); context.drawImage(bitmap,0,0,canvas.width,canvas.height);
      const image = canvas.toDataURL('image/jpeg',.82);
      if(image.length>2800000)throw new Error('图片仍然过大，请裁剪后再试。');
      const thumb=document.createElement('canvas');thumb.width=80;thumb.height=80;const tc=thumb.getContext('2d');tc.fillStyle='#fff';tc.fillRect(0,0,80,80);
      const ratio=Math.min(80/canvas.width,80/canvas.height);tc.drawImage(canvas,(80-canvas.width*ratio)/2,(80-canvas.height*ratio)/2,canvas.width*ratio,canvas.height*ratio);
      return {image,preview:thumb.toDataURL('image/jpeg',.8)};
    } finally {bitmap.close?.();if(objectUrl)URL.revokeObjectURL(objectUrl);}
  }
  async function referenceAction(work, message) {
    if(pending)return;
    pending=true;
    const controls=[...document.querySelectorAll('button,input:not(#chatInput),select')].map(element=>({element,disabled:element.disabled}));
    controls.forEach(({element})=>element.disabled=true);sendButton.disabled=true;stream.setAttribute('aria-busy','true');showStatus(message);
    let changed=false;
    try {changed=await work();if(changed)showStatus('');}
    catch(error){showStatus(error.name==='AbortError'?'参考图处理超时，已有对话和礼物已保留，可以稍后重试。':error.message||'参考图处理失败，请稍后重试。');}
    finally {pending=false;controls.forEach(({element,disabled})=>element.disabled=disabled);sendButton.disabled=false;stream.setAttribute('aria-busy','false');if(changed){persist();render();stream.scrollTop=stream.scrollHeight;loadVisibleMedia();}updateReference();}
  }
  referenceButton.onclick = () => {if(!pending&&config?.visionEnabled)referenceInput.click();};
  referenceInput.onchange = async () => {
    const file=referenceInput.files[0];if(!file)return;
    await referenceAction(async()=>{
      const prepared=await compactImage(file);
      const result=await fetchJson('/api/reference/analyze',{method:'POST',body:JSON.stringify({image:prepared.image})});
      if(typeof result.id!=='string'||typeof result.description!=='string')throw new Error('参考图回复异常，请重试。');
      if(session.reference)fetchJson(`/api/reference/${encodeURIComponent(session.reference.id)}`,{method:'DELETE'}).catch(()=>{});
      if(session.turn)session.turn.sources=[];
      session.reference={id:result.id,description:result.description,cues:result.cues,canRank:Boolean(result.canRank),expiresAt:result.expiresAt};referencePreview=prepared.preview;
      session.messages=[...session.messages,{role:'user',text:'添加了一张物品参考图。'},{role:'assistant',text:`参考图里可以看到：${result.description}\n你更想借鉴它的颜色、造型，还是整体风格？`}].slice(-40);
      return true;
    },'正在看这张参考图…');referenceInput.value='';
  };
  referenceBar.onclick = event => {
    if(pending)return;
    if(event.target.closest('[data-reference-remove]')){
      const id=session.reference?.id;session.reference=null;referencePreview='';if(session.state?.decision)delete session.state.decision.visualReference;persist();updateReference();
      if(id)fetchJson(`/api/reference/${encodeURIComponent(id)}`,{method:'DELETE'}).catch(()=>{});
    }
    if(event.target.closest('[data-reference-rank]'))referenceAction(async()=>{
      const current=session.turn.candidates;const ids=current.map(item=>item.id);
      const result=await fetchJson('/api/reference/rank',{method:'POST',body:JSON.stringify({referenceId:session.reference.id,ids})},45000);
      if(!Array.isArray(result.orderedIds)||result.orderedIds.length!==ids.length||new Set(result.orderedIds).size!==ids.length||result.orderedIds.some(id=>!ids.includes(id)))throw new Error('排序结果异常，原有礼物已保留。');
      const byId=new Map(current.map(item=>[item.id,item]));session.turn.candidates=result.orderedIds.map(id=>byId.get(id));session.state.decision.currentCandidates=result.orderedIds;return true;
    },'正在按参考图调整这一批礼物的顺序…');
  };

  function persistFavorites() {
    try { localStorage.setItem(FAVORITES_KEY, JSON.stringify(favorites.slice(0, 50))); }
    catch { /* Ignore localStorage quota errors. */ }
  }
  const isFavorited = id => favorites.some(item => item.id === id);

  function haptic(pattern = 12) {
    try { if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') navigator.vibrate(pattern); }
    catch { /* Ignore unsupported haptics. */ }
  }

  function spawnTouchRipple(host, clientX, clientY) {
    if (!host || !Number.isFinite(clientX) || !Number.isFinite(clientY)) return;
    const rect = host.getBoundingClientRect();
    const ripple = document.createElement('span');
    ripple.className = 'fav-touch-ripple';
    ripple.style.left = `${clientX - rect.left}px`;
    ripple.style.top = `${clientY - rect.top}px`;
    host.append(ripple);
    setTimeout(() => ripple.remove(), 520);
  }

  function syncFavoriteButtons() {
    for (const btn of stream.querySelectorAll('[data-favorite]')) {
      const saved = isFavorited(btn.dataset.favorite);
      btn.textContent = saved ? '已加入收藏' : '加入收藏';
      btn.classList.toggle('is-favorited', saved);
      btn.setAttribute('aria-pressed', String(saved));
    }
  }

  function hydrateFavoritePhotos() {
    const missing = favorites.filter(item => !safeUrl(item.imageUrl) && !media.get(item.id)?.imageUrl && !mediaRequested.has(item.id)).slice(0, 3);
    if (!missing.length) return;
    missing.forEach(item => mediaRequested.add(item.id));
    api('/api/product/media', { method: 'POST', body: JSON.stringify({ ids: missing.map(item => item.id) }) })
      .then(result => {
        let changed = false;
        for (const entry of result.items || []) {
          media.set(entry.productId, entry);
          const fav = favorites.find(f => f.id === entry.productId);
          if (fav && entry.verified && safeUrl(entry.imageUrl) && fav.imageUrl !== entry.imageUrl) {
            fav.imageUrl = entry.imageUrl;
            changed = true;
          }
        }
        if (changed) { persistFavorites(); renderFavorites({ keepSearchFocus: true }); }
      })
      .catch(() => { missing.forEach(item => mediaRequested.delete(item.id)); });
  }

  function setFolderOriginFromDock() {
    const trigger = favoritesDock.querySelector('.favorites-toggle') || favoritesDock;
    const rect = trigger.getBoundingClientRect();
    if (!rect.width && !rect.height) return;
    const dx = Math.round((rect.left + rect.width / 2) - (window.innerWidth / 2));
    const dy = Math.round((rect.top + rect.height / 2) - (window.innerHeight / 2));
    favoritesOverlay.style.setProperty('--fav-origin-x', `${dx}px`);
    favoritesOverlay.style.setProperty('--fav-origin-y', `${dy}px`);
  }

  function cardTint(id) {
    let hash = 0;
    const str = String(id || '');
    for (let i = 0; i < str.length; i += 1) hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
    return hash % 6;
  }

  function openFavoritesFolder(focusId = null) {
    if (favoritesCloseTimer) { clearTimeout(favoritesCloseTimer); favoritesCloseTimer = null; }
    if (focusId) favoritesActiveId = focusId;
    favoritesOpen = true;
    favoritesExpanded = Boolean(focusId);
    favoritesViewMode = 'stack';
    setFolderOriginFromDock();
    favoritesOverlay.hidden = false;
    favoritesOverlay.classList.remove('is-closing');
    renderFavorites();
    haptic([10, 20, 12]);
    requestAnimationFrame(() => {
      favoritesOverlay.classList.add('is-open');
      document.body.classList.add('has-favorites-open');
    });
    hydrateFavoritePhotos();
  }

  function closeFavoritesFolder({ immediate = false } = {}) {
    if (!favoritesOpen && favoritesOverlay.hidden) return;
    favoritesOpen = false;
    favoritesExpanded = false;
    favoritesCycling = false;
    document.body.classList.remove('has-favorites-open');
    renderFavoritesDock();
    if (immediate) {
      favoritesOverlay.classList.remove('is-open', 'is-closing');
      favoritesOverlay.hidden = true;
      favoritesOverlay.innerHTML = '';
      return;
    }
    setFolderOriginFromDock();
    favoritesOverlay.classList.remove('is-open');
    favoritesOverlay.classList.add('is-closing');
    haptic(8);
    if (favoritesCloseTimer) clearTimeout(favoritesCloseTimer);
    favoritesCloseTimer = setTimeout(() => {
      favoritesCloseTimer = null;
      if (!favoritesOpen) {
        favoritesOverlay.classList.remove('is-closing');
        favoritesOverlay.hidden = true;
        favoritesOverlay.innerHTML = '';
      }
    }, 560);
  }

  function getFilteredFavorites() {
    const q = favoritesQuery.trim().toLowerCase();
    if (!q) return favorites;
    return favorites.filter(item => {
      const hay = `${item.brand || ''} ${item.name || ''} ${item.intro || ''} ${item.priceRef || ''} ${(item.reasonTags || []).map(t => t.label).join(' ')}`.toLowerCase();
      return hay.includes(q);
    });
  }

  function renderFavoritesDock() {
    const count = favorites.length;
    const quickChips = count
      ? `<div class="favorites-quick-pills">${favorites.slice(0, 8).map(item => `<button type="button" class="favorites-pill" data-fav-open-item="${escape(item.id)}" title="${escape(item.brand ? `${item.brand} · ${item.name}` : item.name)}"><strong>${escape(item.brand || '好礼')}</strong><span>${escape(item.name)}</span></button>`).join('')}</div>`
      : '<span class="favorites-bar-hint">点击礼物卡上的「加入收藏」即可装进文件夹</span>';
    favoritesDock.innerHTML = `<div class="favorites-bar">
      <button type="button" class="favorites-toggle" data-fav-toggle aria-expanded="${String(favoritesOpen)}">
        <span class="fav-mini-folder" aria-hidden="true"><svg width="15" height="13" viewBox="0 0 18 15" fill="none"><path d="M1.5 3.2C1.5 2.09 2.39 1.2 3.5 1.2H6.7C7.34 1.2 7.94 1.5 8.32 2.02L9.06 3.02C9.3 3.35 9.69 3.55 10.1 3.55H14.5C15.6 3.55 16.5 4.45 16.5 5.55V11.8C16.5 12.9 15.6 13.8 14.5 13.8H3.5C2.39 13.8 1.5 12.9 1.5 11.8V3.2Z" fill="currentColor" fill-opacity=".22" stroke="currentColor" stroke-width="1.35"/></svg></span>
        <span>收藏夹</span>
        <span class="favorites-count">${count}</span>
      </button>
      ${quickChips}
    </div>`;
  }

  function formatFolderMeta(filtered, activeIdx) {
    const count = favorites.length;
    const activeItem = filtered[activeIdx] || null;
    const updatedLabel = activeItem?.savedAt
      ? new Date(activeItem.savedAt).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' })
      : '随时可看';
    if (!count) return '还没有收藏';
    if (favoritesViewMode === 'stack' && !favoritesExpanded) return `${count} 件好礼 · 点击展开扇形卡片`;
    if (filtered.length > 1 && favoritesViewMode === 'stack') return `${activeIdx + 1} / ${filtered.length} 件 · 点击卡片切换下一张`;
    return `${count} 件好礼 · ${updatedLabel}`;
  }

  function setFolderExpanded(next) {
    favoritesExpanded = Boolean(next);
    const shell = favoritesOverlay.querySelector('.fav-folder-shell');
    if (shell) {
      shell.dataset.expanded = String(favoritesExpanded);
      const filtered = getFilteredFavorites();
      const idx = Math.max(0, filtered.findIndex(item => item.id === favoritesActiveId));
      const metaEl = shell.querySelector('.fav-front-meta');
      if (metaEl) metaEl.textContent = formatFolderMeta(filtered, idx);
    }
    haptic(favoritesExpanded ? [10, 18, 12] : 8);
  }

  function renderFavoritesOverlay({ keepSearchFocus = false } = {}) {
    if (!favoritesOpen) return;
    const activeEl = document.activeElement;
    const caret = keepSearchFocus && activeEl?.classList?.contains('favorites-search') ? activeEl.selectionStart : null;
    const count = favorites.length;
    const filtered = getFilteredFavorites();
    const tones = new Set(['blue', 'purple', 'green', 'pink', 'amber', 'teal']);
    const inBatch = new Set((session.turn?.candidates || []).map(item => item.id));

    let activeIdx = filtered.findIndex(item => item.id === favoritesActiveId);
    if (activeIdx < 0) activeIdx = 0;
    if (filtered[activeIdx]) favoritesActiveId = filtered[activeIdx].id;

    // Order stack so active item is depth 0 (front), followed by up to 4 cards behind it in sequential order.
    const ordered = filtered.length
      ? [...filtered.slice(activeIdx), ...filtered.slice(0, activeIdx)]
      : [];
    const activeItem = ordered[0] || null;
    const activeImg = activeItem ? safeUrl(activeItem.imageUrl || media.get(activeItem.id)?.imageUrl || '') : '';
    const isExpanded = favoritesViewMode === 'list' || favoritesExpanded;

    const renderFavCard = (item, idx) => {
      const imgUrl = safeUrl(item.imageUrl || media.get(item.id)?.imageUrl || '');
      const monogram = escape((item.brand || item.name || '礼').slice(0, 2));
      const tags = (item.reasonTags || []).slice(0, 3).map(tag => `<span class="agent-reason-tag" data-tag-tone="${tones.has(tag.tone) ? tag.tone : 'blue'}">${escape(tag.label)}</span>`).join('');
      const introText = String(item.intro || (Array.isArray(item.reasons) && item.reasons[0]) || '已收藏的精选礼物方向，点击可回到对话继续评估。').trim();
      const sourceHref = safeUrl(item.sourcePageUrl || '');
      const located = inBatch.has(item.id);
      const isStack = favoritesViewMode === 'stack';
      const depth = Math.min(idx, 4);
      const hiddenInStack = isStack && idx > 3 ? ' is-stacked-hidden' : '';
      const tint = cardTint(item.id);
      return `<article class="favorites-item fav-card${idx === 0 && isStack ? ' is-front' : ''}${hiddenInStack}" data-fav-item="${escape(item.id)}" data-depth="${depth}" data-tint="${tint}" data-fav-select="${escape(item.id)}">
        <header class="fav-card-head">
          <span class="fav-card-brand">${escape(item.brand || '精选好礼')}</span>
          <span class="fav-card-price">${escape(item.priceRef || '参考待核实')}</span>
        </header>
        <div class="fav-card-body">
          <div class="fav-card-photo" data-monogram="${monogram}">${imgUrl ? `<img src="${escape(imgUrl)}" alt="${escape(item.name)}" referrerpolicy="no-referrer" />` : `<span class="fav-card-monogram">${monogram}</span>`}</div>
          <div class="fav-card-copy">
            <h4>${escape(item.name)}</h4>
            <p class="fav-card-intro">${escape(introText)}</p>
            ${tags ? `<div class="favorites-tags">${tags}</div>` : ''}
          </div>
        </div>
        <footer class="fav-card-foot">
          <button type="button" class="agent-option favorites-locate" data-fav-locate="${escape(item.id)}">${located ? '定位卡片' : '继续评估'}</button>
          ${sourceHref ? `<a class="fav-source-link" href="${escape(sourceHref)}" target="_blank" rel="noopener noreferrer">来源</a>` : ''}
          <button type="button" class="favorites-remove" data-fav-remove="${escape(item.id)}" aria-label="移除 ${escape(item.name)}">移除</button>
        </footer>
      </article>`;
    };

    const cardsHtml = ordered.length
      ? ordered.map(renderFavCard).join('')
      : `<div class="fav-empty-card"><p class="favorites-empty">${count ? '没有找到匹配的收藏商品。' : '文件夹还是空的，看到心仪礼物点「加入收藏」就会收进这里。'}</p></div>`;

    const counterText = formatFolderMeta(filtered, activeIdx);

    favoritesOverlay.innerHTML = `<div class="favorites-backdrop" data-fav-close></div>
      <div class="favorites-panel fav-folder-shell" role="dialog" aria-modal="true" aria-label="收藏夹" data-view="${favoritesViewMode}" data-expanded="${String(isExpanded)}">
        <div class="fav-top-bar">
          ${count ? `<label class="fav-search-wrap"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg><input type="search" class="favorites-search" value="${escape(favoritesQuery)}" placeholder="搜索品牌、商品或简介" aria-label="搜索已收藏的商品" /></label>` : '<span class="fav-top-spacer"></span>'}
          <div class="fav-top-actions">
            ${count ? '<button type="button" class="fav-top-btn" data-fav-clear>清空</button>' : ''}
            <button type="button" class="fav-top-btn fav-close-btn" data-fav-toggle aria-label="收起收藏夹">收起</button>
          </div>
        </div>
        <div class="fav-folder-stage" data-fav-folder>
          <div class="fav-folder-back" aria-hidden="true">
            <span class="fav-folder-tab"></span>
            <div class="fav-folder-cover"${activeImg ? ` style="background-image:url('${escape(activeImg)}')"` : ''}></div>
          </div>
          <div class="fav-folder-cards" data-fav-cards>${cardsHtml}</div>
          <div class="fav-folder-front" data-fav-front>
            <svg class="fav-front-shape" viewBox="0 0 420 156" preserveAspectRatio="none" aria-hidden="true">
              <path d="M26,20 L132,20 C150,20 158,34 176,34 L394,34 C408,34 420,46 420,60 L420,130 C420,144 408,156 394,156 L26,156 C12,156 0,144 0,130 L0,46 C0,32 12,20 26,20 Z" />
            </svg>
            <div class="fav-folder-glint" aria-hidden="true"></div>
            <div class="fav-front-content">
              <div class="fav-front-info">
                <strong class="fav-front-title">收藏夹</strong>
                <span class="fav-front-meta">${escape(counterText)}</span>
              </div>
              <div class="fav-front-controls">
                ${filtered.length > 1 && favoritesViewMode === 'stack' ? '<button type="button" class="fav-squircle" data-fav-prev aria-label="上一张收藏">‹</button><button type="button" class="fav-squircle" data-fav-next aria-label="下一张收藏">›</button>' : ''}
                ${count > 1 ? `<button type="button" class="fav-squircle fav-squircle-dark" data-fav-mode title="${favoritesViewMode === 'stack' ? '展开全部列表' : '切换文件夹叠放'}" aria-label="${favoritesViewMode === 'stack' ? '展开全部列表' : '切换文件夹叠放'}">${favoritesViewMode === 'stack' ? '•••' : '叠'}</button>` : ''}
              </div>
            </div>
          </div>
        </div>
      </div>`;

    // Graceful fallback if any saved third-party image fails to load in the browser (never show broken [?] icon).
    for (const img of favoritesOverlay.querySelectorAll('.fav-card-photo img')) {
      img.addEventListener('error', () => {
        const box = img.closest('.fav-card-photo');
        if (!box) return;
        const mono = box.dataset.monogram || '礼';
        box.innerHTML = `<span class="fav-card-monogram">${escape(mono)}</span>`;
      }, { once: true });
    }

    bindFolderTactile();
    if (keepSearchFocus) {
      const searchInput = favoritesOverlay.querySelector('.favorites-search');
      if (searchInput) {
        searchInput.focus();
        if (caret != null) searchInput.setSelectionRange(caret, caret);
      }
    }
  }

  function renderFavorites(options = {}) {
    renderFavoritesDock();
    renderFavoritesOverlay(options);
  }

  function cycleFavorite(delta) {
    const filtered = getFilteredFavorites();
    if (filtered.length < 2) return;
    if (!favoritesExpanded) favoritesExpanded = true;
    let idx = filtered.findIndex(item => item.id === favoritesActiveId);
    if (idx < 0) idx = 0;
    idx = (idx + delta + filtered.length) % filtered.length;
    favoritesActiveId = filtered[idx].id;
    haptic(10);
    renderFavoritesOverlay();
  }

  function sendFrontCardToBack() {
    const filtered = getFilteredFavorites();
    if (filtered.length < 2 || favoritesCycling) return;
    const frontCard = favoritesOverlay.querySelector('.fav-card[data-depth="0"]');
    if (!frontCard) { cycleFavorite(1); return; }
    favoritesCycling = true;
    haptic([10, 14]);
    frontCard.classList.add('is-sending-back');
    const stage = favoritesOverlay.querySelector('.fav-folder-cards');
    if (stage) stage.classList.add('is-advancing');
    setTimeout(() => {
      favoritesCycling = false;
      if (favoritesOpen) cycleFavorite(1);
    }, 340);
  }

  function bindFolderTactile() {
    const folder = favoritesOverlay.querySelector('[data-fav-folder]');
    const front = favoritesOverlay.querySelector('[data-fav-front]');
    if (!folder) return;
    let touchStart = null;

    const updateTilt = (clientX, clientY) => {
      if (favoritesViewMode !== 'stack') return;
      const rect = folder.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const nx = Math.max(-1, Math.min(1, ((clientX - rect.left) / rect.width) * 2 - 1));
      const ny = Math.max(-1, Math.min(1, ((clientY - rect.top) / rect.height) * 2 - 1));
      folder.style.setProperty('--tilt-x', `${(-ny * 4.5).toFixed(2)}deg`);
      folder.style.setProperty('--tilt-y', `${(nx * 5.5).toFixed(2)}deg`);
      folder.style.setProperty('--glint-x', `${Math.round(((nx + 1) / 2) * 100)}%`);
      folder.style.setProperty('--glint-y', `${Math.round(((ny + 1) / 2) * 100)}%`);
    };

    const resetTilt = () => {
      folder.classList.remove('is-touched', 'is-pressed');
      folder.style.setProperty('--tilt-x', '0deg');
      folder.style.setProperty('--tilt-y', '0deg');
    };

    folder.addEventListener('pointerenter', () => folder.classList.add('is-touched'));
    folder.addEventListener('pointermove', event => {
      if (event.pointerType === 'mouse' || touchStart) updateTilt(event.clientX, event.clientY);
    });
    folder.addEventListener('pointerleave', resetTilt);
    folder.addEventListener('pointerdown', event => {
      if (event.target.closest('button, a, input')) return;
      touchStart = { x: event.clientX, y: event.clientY, onFront: Boolean(event.target.closest('[data-fav-front]')) };
      folder.classList.add('is-touched', 'is-pressed');
      updateTilt(event.clientX, event.clientY);
      spawnTouchRipple(front || folder, event.clientX, event.clientY);
      haptic(12);
    });
    folder.addEventListener('pointerup', event => {
      const start = touchStart;
      touchStart = null;
      folder.classList.remove('is-pressed');
      if (!start) return;
      const dx = event.clientX - start.x;
      const dy = event.clientY - start.y;
      if (favoritesViewMode === 'stack' && Math.abs(dx) > 42 && Math.abs(dx) > Math.abs(dy)) {
        if (!favoritesExpanded) setFolderExpanded(true);
        else if (dx < 0) sendFrontCardToBack();
        else cycleFavorite(-1);
      } else if (start.onFront && dy > 70 && Math.abs(dy) > Math.abs(dx)) {
        closeFavoritesFolder();
      } else if (event.pointerType !== 'mouse') {
        setTimeout(() => folder.classList.remove('is-touched'), 360);
      }
    });
    folder.addEventListener('pointercancel', () => { touchStart = null; resetTilt(); });
  }

  function toggleFavorite(id) {
    const existing = favorites.findIndex(item => item.id === id);
    if (existing >= 0) {
      favorites.splice(existing, 1);
      if (favoritesActiveId === id) favoritesActiveId = favorites[0]?.id || null;
      persistFavorites();
      syncFavoriteButtons();
      renderFavorites();
      haptic(8);
      showStatus('已从收藏夹中移除。');
      return;
    }
    const candidate = (session.turn?.candidates || []).find(item => item.id === id);
    if (!candidate) return;
    const savedMedia = media.get(id);
    favorites.unshift({
      id: candidate.id,
      name: candidate.name,
      brand: candidate.brand || '',
      priceRef: candidate.priceRef || '',
      intro: candidate.intro || '',
      reasons: Array.isArray(candidate.reasons) ? candidate.reasons.slice(0, 2) : [],
      reasonTags: Array.isArray(candidate.reasonTags) ? candidate.reasonTags.slice(0, 3) : [],
      imageUrl: savedMedia?.verified && safeUrl(savedMedia.imageUrl) ? savedMedia.imageUrl : '',
      sourcePageUrl: safeUrl(candidate.sourcePageUrl || candidate.productUrl || ''),
      savedAt: new Date().toISOString()
    });
    favorites = favorites.slice(0, 50);
    favoritesActiveId = candidate.id;
    persistFavorites();
    syncFavoriteButtons();
    renderFavorites();
    haptic([10, 18, 12]);
    const toggleBtn = favoritesDock.querySelector('.favorites-toggle');
    if (toggleBtn) {
      toggleBtn.classList.remove('is-pop');
      void toggleBtn.offsetWidth;
      toggleBtn.classList.add('is-pop');
    }
    showStatus(`已将「${candidate.name}」放进收藏夹。`);
  }

  function locateFavorite(id) {
    const item = favorites.find(entry => entry.id === id);
    if (!item) return;
    const stage = stream.querySelector('.agent-deck-stage');
    if (stage && typeof stage._focusProduct === 'function' && stage._focusProduct(id)) {
      closeFavoritesFolder();
      stage.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    closeFavoritesFolder();
    const label = item.brand ? `${item.brand} ${item.name}` : item.name;
    input.value = `我想再看看之前收藏的「${label}」（${item.priceRef || '参考待确认'}），帮我结合现在的需求评估一下。`;
    input.focus();
    showStatus(`已将收藏商品「${item.name}」填入输入框，按发送即可继续评估。`);
  }

  favoritesDock.addEventListener('click', event => {
    const toggle = event.target.closest('[data-fav-toggle]');
    if (toggle) {
      if (favoritesOpen) closeFavoritesFolder();
      else openFavoritesFolder();
      return;
    }
    const openItem = event.target.closest('[data-fav-open-item]');
    if (openItem) {
      openFavoritesFolder(openItem.dataset.favOpenItem);
      return;
    }
    const locate = event.target.closest('[data-fav-locate]');
    if (locate) locateFavorite(locate.dataset.favLocate);
  });

  favoritesOverlay.addEventListener('click', event => {
    if (event.target.closest('[data-fav-close]') || event.target.closest('[data-fav-toggle]')) {
      closeFavoritesFolder();
      return;
    }
    const clear = event.target.closest('[data-fav-clear]');
    if (clear) {
      favorites = []; favoritesQuery = ''; favoritesActiveId = null; favoritesExpanded = false;
      persistFavorites(); syncFavoriteButtons(); renderFavorites();
      haptic(12); showStatus('已清空收藏夹。');
      return;
    }
    const remove = event.target.closest('[data-fav-remove]');
    if (remove) { toggleFavorite(remove.dataset.favRemove); return; }
    const locate = event.target.closest('[data-fav-locate]');
    if (locate) { locateFavorite(locate.dataset.favLocate); return; }
    if (event.target.closest('[data-fav-prev]')) { cycleFavorite(-1); return; }
    if (event.target.closest('[data-fav-next]')) {
      if (!favoritesExpanded) setFolderExpanded(true);
      else sendFrontCardToBack();
      return;
    }
    if (event.target.closest('[data-fav-mode]')) {
      favoritesViewMode = favoritesViewMode === 'stack' ? 'list' : 'stack';
      if (favoritesViewMode === 'list') favoritesExpanded = true;
      haptic(12);
      renderFavoritesOverlay();
      return;
    }
    // First click on the tucked folder pops the cards out in a fan.
    if (favoritesViewMode === 'stack' && !favoritesExpanded && event.target.closest('[data-fav-folder]') && !event.target.closest('button, a, input')) {
      setFolderExpanded(true);
      return;
    }
    // Clicking the front pocket toggles tuck/fan cleanly.
    if (favoritesViewMode === 'stack' && favoritesExpanded && event.target.closest('[data-fav-front]') && !event.target.closest('button, a')) {
      setFolderExpanded(false);
      return;
    }
    const card = event.target.closest('[data-fav-select]');
    if (card && !event.target.closest('button, a') && favoritesViewMode === 'stack' && favoritesExpanded) {
      const selectedId = card.dataset.favSelect;
      if (selectedId && selectedId === favoritesActiveId) {
        // Clicking the front card automatically sends it to the back and promotes card #2 -> #1.
        sendFrontCardToBack();
      } else if (selectedId) {
        favoritesActiveId = selectedId;
        haptic(10);
        renderFavoritesOverlay();
      }
    }
  });

  favoritesOverlay.addEventListener('input', event => {
    if (!event.target.classList.contains('favorites-search')) return;
    favoritesQuery = event.target.value;
    if (favoritesQuery.trim()) favoritesExpanded = true;
    renderFavoritesOverlay({ keepSearchFocus: true });
  });

  document.addEventListener('keydown', event => {
    if (!favoritesOpen) return;
    if (event.key === 'Escape') { closeFavoritesFolder(); }
    else if (favoritesViewMode === 'stack' && document.activeElement?.tagName !== 'INPUT') {
      if (event.key === 'ArrowLeft') cycleFavorite(-1);
      else if (event.key === 'ArrowRight') cycleFavorite(1);
    }
  });

  function renderCandidate(candidate, index) {
    const id = escape(candidate.id);
    const favorited = isFavorited(candidate.id);
    const tones = new Set(['blue', 'purple', 'green', 'pink', 'amber', 'teal']);
    const tags = (Array.isArray(candidate.reasonTags) ? candidate.reasonTags : []).filter(tag => tag && typeof tag.label === 'string').slice(0, 3);
    return `<article class="agent-gift-card" data-tone="${index % 4}" data-product="${id}" aria-label="${escape(candidate.name)}">
      <span class="agent-folder-tab" aria-hidden="true">档案 ${String(index + 1).padStart(2, '0')}</span>
      <button type="button" class="agent-card-rail" aria-label="展开礼物 ${index + 1}：${escape(candidate.name)}" aria-expanded="false"><span>${String(index + 1).padStart(2, '0')}</span><span class="agent-rail-title">${escape(candidate.brand || candidate.name)}</span><span aria-hidden="true">＋</span></button>
      <div class="agent-card-inner">
        <header class="agent-card-heading"><div class="agent-gift-copy"><p class="agent-brand">${escape(candidate.brand || '品牌待确认')}</p>
          <h3>${escape(candidate.name)}</h3><p class="agent-price"><span>参考价位</span> ${escape(candidate.priceRef)}</p></div>
          <ul class="agent-reason-tags" aria-label="推荐理由">${tags.map(tag => `<li class="agent-reason-tag" data-tag-tone="${tones.has(tag.tone) ? tag.tone : 'blue'}">${escape(tag.label)}</li>`).join('')}</ul></header>
      <figure class="agent-photo"><div class="agent-photo-placeholder is-loading" role="img" aria-label="${escape(candidate.name)}，正在查找商品图片"><span>正在查找商品图片…</span></div></figure>
      <footer class="agent-card-utilities"><div class="agent-actions">${button(favorited ? '已加入收藏' : '加入收藏', `data-favorite="${id}" aria-pressed="${String(favorited)}"`, favorited ? 'btn-primary is-favorited' : 'btn-primary')}</div>
        <details class="agent-card-feedback"><summary>告诉我哪里合适或不合适</summary><div class="agent-options">${(config?.feedbackTypes || ['已经有了', '不太会用', '太普通了', '关系不合适', '太贵/有负担', '占地方/打理麻烦', '方向不错', '自己补充']).map(type => button(type, `data-feedback="${escape(type)}" data-id="${id}"`)).join('')}</div>
          <form data-feedback-form="${id}" hidden><label>补充对这款的看法<input name="feedback" maxlength="200" placeholder="例如：这款颜色不喜欢，但方向不错" required /></label><button type="submit" class="agent-option">提交反馈</button></form>
        </details>
        <details class="agent-product-source"><summary>商品来源与图片</summary><div class="agent-source-info" aria-live="polite">正在查找可核验的图片。</div>
          <form data-product-form="${id}"><label>已有商品链接<input name="productUrl" type="url" placeholder="粘贴官方或商家商品页链接" maxlength="2000" required /></label><button type="submit" class="agent-option">核验链接</button></form>
          ${button('重试图片', `data-retry-media="${id}"`)}
        </details>
      </footer></div></article>`;
  }

  function installDeck() {
    const stage = stream.querySelector('.agent-deck-stage');
    if (!stage) return null;
    const cards = [...stage.querySelectorAll('.agent-gift-card')];
    const originalOrder = cards.map(card => card.dataset.product);
    const controls = stage.parentElement.querySelector('.agent-deck-controls');
    const mode = window.matchMedia('(min-width: 900px)');
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const events = new AbortController();
    const on = (target, type, fn, options = {}) => target.addEventListener(type, fn, { ...options, signal: events.signal });
    let active = cards[0];
    let rotating = false;
    let timer;
    let ignoreClickUntil = 0;
    let lastWheel = 0;
    let wheelDistance = 0;
    let wheelTime = 0;
    let pointer = null;
    let lastHover = null;
    const interactive = target => target.closest('button, a, input, select, textarea, details, label');

    function arrange(animate = true) {
      const desktop = mode.matches;
      stage.dataset.mode = desktop ? 'accordion' : 'stack';
      stage.setAttribute('aria-label', desktop ? '礼物卡组，悬停或点击展开，左右方向键切换' : '礼物卡组，点击、滑动或滚轮翻看，左右方向键切换');
      stage.style.setProperty('--expanded-width', `${Math.max(0, stage.clientWidth - (cards.length - 1) * 76 - 2)}px`);
      if (!desktop) active = cards[0];
      cards.forEach((card, index) => {
        const expanded = card === active;
        const inner = card.querySelector('.agent-card-inner');
        const rail = card.querySelector('.agent-card-rail');
        const depth = Math.min(index, 2);
        card.classList.toggle('is-top', expanded);
        card.classList.toggle('is-expanded', expanded);
        card.inert = !desktop && !expanded;
        card.setAttribute('aria-hidden', String(!desktop && !expanded));
        inner.inert = !expanded;
        inner.setAttribute('aria-hidden', String(!expanded));
        rail.tabIndex = desktop && !expanded ? 0 : -1;
        rail.setAttribute('aria-expanded', String(expanded));
        rail.setAttribute('aria-hidden', String(!desktop || expanded));
        card.style.zIndex = desktop ? '' : String(Math.max(1, 30 - index * 10));
        card.style.opacity = desktop ? '' : String(index > 2 ? 0 : 1 - depth * .1);
        card.style.transition = desktop ? '' : animate && !motion.matches ? 'transform 430ms cubic-bezier(.22,1,.36,1), opacity 250ms ease' : 'none';
        card.style.transform = desktop ? '' : `translate3d(${depth * 4}px, ${depth * 13}px, 0) rotate(${depth * 1.3}deg) scale(${1 - depth * .04})`;
      });
      const activeHeight = Math.ceil(active.querySelector('.agent-card-inner').offsetHeight);
      stage.style.setProperty('--active-height', `${activeHeight}px`);
      stage.style.height = `${activeHeight + (desktop ? 0 : Math.min(cards.length - 1, 2) * 13)}px`;
      const index = originalOrder.indexOf(active.dataset.product);
      controls.querySelector('output').textContent = `${String(index + 1).padStart(2, '0')} / ${String(cards.length).padStart(2, '0')}`;
    }

    function activate(card) {
      if (pending || rotating || active === card) return;
      // Keep focus out of the content that is about to collapse.
      if (active.contains(document.activeElement) || card.querySelector('.agent-card-rail').contains(document.activeElement)) stage.focus({ preventScroll: true });
      active = card;
      arrange();
      if (!media.get(card.dataset.product)?.verified) loadMedia(card.dataset.product, '', { priority: true });
    }

    function cycle(previous = false) {
      if (pending || rotating || cards.length < 2) return;
      if (mode.matches) {
        const index = cards.indexOf(active);
        activate(cards[(index + (previous ? -1 : 1) + cards.length) % cards.length]);
        return;
      }
      rotating = true;
      const outgoing = cards[0];
      if (outgoing.contains(document.activeElement)) stage.focus({ preventScroll: true });
      if (previous) cards.unshift(cards.pop());
      else cards.push(cards.shift());
      // Mobile presentation order anchors natural references such as “第一个”.
      const byId = new Map(session.turn.candidates.map(candidate => [candidate.id, candidate]));
      session.turn.candidates = cards.map(card => byId.get(card.dataset.product));
      session.state.decision.currentCandidates = cards.map(card => card.dataset.product);
      persist();
      arrange();
      if (cards[0] && !media.get(cards[0].dataset.product)?.verified) loadMedia(cards[0].dataset.product, '', { priority: true });
      if (!previous && !motion.matches) {
        outgoing.style.zIndex = '35';
        outgoing.style.transition = 'transform 220ms cubic-bezier(.22,1,.36,1), opacity 200ms ease';
        outgoing.style.transform = 'translate3d(24%, -18px, 0) rotate(9deg) scale(.94)';
        outgoing.style.opacity = '0';
      }
      timer = setTimeout(() => {
        cards.forEach(card => stage.append(card));
        arrange();
        rotating = false;
      }, motion.matches ? 0 : 230);
    }

    on(stage, 'click', event => {
      const card = event.target.closest('.agent-gift-card');
      if (!card || performance.now() < ignoreClickUntil) return;
      if (mode.matches) {
        if (!interactive(event.target) || event.target.closest('.agent-card-rail')) activate(card);
      } else if (!interactive(event.target) && card === cards[0]) cycle();
    });
    on(stage, 'pointermove', event => {
      if (!mode.matches || event.pointerType !== 'mouse' || interactive(event.target)) return;
      if (lastHover && Math.hypot(event.clientX - lastHover.x, event.clientY - lastHover.y) < 4) return;
      lastHover = { x: event.clientX, y: event.clientY };
      const card = event.target.closest('.agent-gift-card');
      if (card) activate(card);
    });
    // Rail buttons also expand on a real mouse hover, without hiding keyboard access.
    for (const card of cards) on(card.querySelector('.agent-card-rail'), 'pointermove', event => {
      if (mode.matches && event.pointerType === 'mouse') activate(card);
    });
    on(controls.querySelector('[data-deck-next]'), 'click', () => cycle());
    on(controls.querySelector('[data-deck-prev]'), 'click', () => cycle(true));
    on(stage, 'keydown', event => {
      if (interactive(event.target)) return;
      if (['ArrowLeft', 'ArrowRight', 'Enter', ' '].includes(event.key)) {
        event.preventDefault();
        cycle(event.key === 'ArrowLeft');
      }
    });
    on(stage, 'wheel', event => {
      if (mode.matches || event.ctrlKey || pending || interactive(event.target)) return;
      const delta = (Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY) * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? stage.clientHeight : 1);
      if (!delta) return;
      event.preventDefault();
      const now = performance.now();
      if (now - wheelTime > 180 || Math.sign(delta) !== Math.sign(wheelDistance)) wheelDistance = 0;
      wheelTime = now;
      wheelDistance += delta;
      if (Math.abs(wheelDistance) >= 38 && now - lastWheel > 520) {
        lastWheel = now;
        cycle(wheelDistance < 0);
        wheelDistance = 0;
      }
    }, { passive: false });
    on(stage, 'pointerdown', event => {
      if (mode.matches || interactive(event.target) || pending || rotating || event.target.closest('.agent-gift-card') !== cards[0]) return;
      pointer = { id: event.pointerId, x: event.clientX, y: event.clientY };
    });
    on(stage, 'pointerup', event => {
      if (!pointer || pointer.id !== event.pointerId) return;
      const dx = event.clientX - pointer.x;
      const dy = event.clientY - pointer.y;
      pointer = null;
      if (Math.abs(dx) > 52 && Math.abs(dx) > Math.abs(dy)) {
        ignoreClickUntil = performance.now() + 350;
        cycle(dx > 0);
      }
    });
    on(stage, 'pointercancel', () => { pointer = null; });
    on(mode, 'change', () => {
      clearTimeout(timer); rotating = false;
      if (!mode.matches && active !== cards[0]) {
        while (cards[0] !== active) cards.push(cards.shift());
        const byId = new Map(session.turn.candidates.map(candidate => [candidate.id, candidate]));
        session.turn.candidates = cards.map(card => byId.get(card.dataset.product));
        session.state.decision.currentCandidates = cards.map(card => card.dataset.product);
        persist();
      }
      cards.forEach(card => stage.append(card));
      arrange(false);
    });
    const observer = new ResizeObserver(() => { if (!rotating) arrange(false); });
    observer.observe(stage);
    cards.forEach(card => observer.observe(card.querySelector('.agent-card-inner')));
    stage._focusProduct = id => {
      const targetCard = cards.find(card => card.dataset.product === id);
      if (!targetCard) return false;
      if (mode.matches) {
        activate(targetCard);
      } else {
        while (cards[0] !== targetCard) cards.push(cards.shift());
        cards.forEach(card => stage.append(card));
        const byId = new Map(session.turn.candidates.map(candidate => [candidate.id, candidate]));
        session.turn.candidates = cards.map(card => byId.get(card.dataset.product));
        session.state.decision.currentCandidates = cards.map(card => card.dataset.product);
        persist();
        arrange(true);
      }
      return true;
    };
    arrange(false);
    return () => { delete stage._focusProduct; clearTimeout(timer); observer.disconnect(); events.abort(); };
  }

  function render() {
    disposeDeck?.();
    disposeDeck = null;
    sendButton.disabled = pending;
    sendButton.setAttribute('aria-label', pending ? '正在整理' : '发送');
    stream.setAttribute('aria-busy', String(pending));
    if (!session.messages.length) {
      stream.innerHTML = `<div class="welcome-hero agent-welcome"><p class="agent-eyebrow">HAOLI · 用心挑，刚刚好</p><h1>一份好礼，<br><span>刚好懂你。</span></h1><p>${escape(config?.opening || '告诉我想送给谁、为什么送，以及大概预算就行。想到什么说什么，我会帮你整理，再补问几个影响选择的问题。')}</p>
        <div class="agent-starters">${button('给妈妈选生日礼物', 'data-starter="我想给妈妈送生日礼物，她下个星期五过生日，预算 2000 左右，她不喜欢太华丽的衣服"')}${button('先帮我找个方向', 'data-starter="帮我选个礼物。"')}</div></div>`;
    } else {
      stream.innerHTML = session.messages.map(message => `<div class="agent-message agent-${message.role === 'user' ? 'user' : 'assistant'}"><p>${escape(message.text)}</p></div>`).join('');
    }
    const turn = session.turn;
    const lastReply = session.messages.at(-1)?.text || '';
    if (turn?.question && !turn.candidates?.length && turn.mode !== 'live_ai' && !lastReply.includes(turn.question.text)) {
      const prompt = document.createElement('div');
      prompt.className = 'agent-message agent-assistant';
      prompt.textContent = turn.question.text;
      stream.append(prompt);
    }
    if (turn?.sources?.length) {
      const sources=document.createElement('nav');sources.className='agent-web-sources';sources.setAttribute('aria-label','本轮搜索来源');
      sources.innerHTML='<span>本轮搜索来源</span>'+turn.sources.filter(item=>safeUrl(item.url)).map(item=>`<a href="${escape(safeUrl(item.url))}" target="_blank" rel="noopener noreferrer">${escape(item.title || '查看来源')}</a>`).join('');stream.append(sources);
    }
    if (turn) {
      const active = document.createElement('div');
      active.className = 'agent-current';
      active.innerHTML = (turn.reminders || []).map(reminder => `<p class="agent-reminder">${escape(reminder.message)} ${escape(reminder.suggestion)}</p>`).join('')
        + (turn.candidates?.length ? `<section class="agent-deck"><header class="agent-deck-heading"><div><p class="agent-eyebrow">为这份心意精选</p><h2>看看这些，心动哪一份？</h2></div><p class="agent-deck-hint"><span class="hint-desktop">悬停或点击，展开看看</span><span class="hint-mobile">轻点、滑动或滚轮，翻看下一份</span></p></header><div class="agent-deck-stage" tabindex="0" aria-label="礼物卡组，点击卡片或使用左右方向键翻看">${turn.candidates.map(renderCandidate).join('')}</div><nav class="agent-deck-controls" aria-label="翻看礼物" ${turn.candidates.length < 2 ? 'hidden' : ''}>${button('←', 'data-deck-prev aria-label="上一个礼物"')}<output class="agent-deck-position" aria-live="polite"></output>${button('→', 'data-deck-next aria-label="下一个礼物"')}</nav>${turn.candidates.length > 1 ? button('这一批都不满意，换一批', 'data-new-batch', 'agent-option agent-new-batch') : ''}</section>` : '');
      stream.append(active);
    }
    if (pending) {
      const waiting = document.createElement('p');
      waiting.className = 'agent-waiting';
      waiting.setAttribute('role', 'status');
      waiting.textContent = '思考中…';
      stream.append(waiting);
    }
    document.getElementById('quickPrompts').replaceChildren();
    disposeDeck = installDeck();
    updateReference();
    renderFavorites();
    for (const card of stream.querySelectorAll('[data-product]')) {
      const saved = media.get(card.dataset.product);
      if (saved) showMedia(card, saved);
    }
  }

  async function perform(attempt) {
    if (pending) return;
    pending = true;
    lastAttempt = attempt;
    showStatus('');
    const controls = [...document.querySelectorAll('button, input:not(#chatInput), select')].map(element => ({ element, disabled: element.disabled }));
    controls.forEach(({ element }) => { element.disabled = true; });
    stream.setAttribute('aria-busy', 'true');
    const welcome = stream.querySelector('.agent-welcome');
    if (welcome) welcome.hidden = true;
    const optimisticUser = document.createElement('div');
    optimisticUser.className = 'agent-message agent-user';
    optimisticUser.innerHTML = `<p>${escape(attempt.display)}</p>`;
    stream.append(optimisticUser);
    if (input.value === attempt.inputValue) input.value = '';
    const waiting = document.createElement('p');
    waiting.className = 'agent-waiting';
    waiting.setAttribute('role', 'status');
    waiting.textContent = '思考中…';
    stream.append(waiting);
    stream.scrollTop = stream.scrollHeight;
    let committed = false;
    try {
      const result = await fetchJson(attempt.url, { method: attempt.method, body: JSON.stringify({ ...attempt.payload, state: attempt.snapshot.state, referenceId: attempt.snapshot.reference?.id }) }, config?.assistantProvider === 'mcp' ? 125000 : config?.imageSearchEnabled ? 95000 : 65000);
      if (!result.state || !Array.isArray(result.profile) || !Array.isArray(result.candidates) || typeof result.reply !== 'string') throw new Error('回复格式异常，记录已保留，请重试。');
      const { state, ...turn } = result;
      session = { state, turn, reference: result.referenceExpired ? null : attempt.snapshot.reference || null, messages: [...attempt.snapshot.messages, { role: 'user', text: attempt.display }, { role: 'assistant', text: result.reply }].slice(-40) };
      committed = true;
      persist();
      if (result.referenceExpired) referencePreview='';
      if (result.notice) showStatus(result.notice, result.modelStatus === 'error');
    } catch (error) {
      optimisticUser.remove();
      if (welcome) welcome.hidden = false;
      if (!input.value && attempt.inputValue) input.value = attempt.inputValue;
      showStatus(error.name === 'AbortError' ? '等待超时，输入和已有记录都已保留，可以重试。' : error.message || '连接失败，输入和已有记录都已保留。', true);
    } finally {
      pending = false;
      controls.forEach(({ element, disabled }) => { element.disabled = disabled; });
      waiting.remove();
      stream.setAttribute('aria-busy', 'false');
      if (committed) render();
      // The retry button was rendered while pending, so re-enable it after completion.
      document.querySelectorAll('#agentStatus button').forEach(element => { element.disabled = false; });
      stream.scrollTop = stream.scrollHeight;
      loadVisibleMedia();
    }
  }

  function submit(url, payload, display, method = 'POST') {
    return perform({ url, method, payload, display, snapshot: structuredClone(session), inputValue: input.value });
  }

  function sendText() {
    if (pending || !input.value.trim()) return;
    const text = input.value.trim();
    return submit('/api/chat/turn', { text }, text);
  }

  async function loadMedia(id, productUrl = '', { priority = false } = {}) {
    const card = [...stream.querySelectorAll('[data-product]')].find(element => element.dataset.product === id);
    if (!card || card.dataset.mediaPending === 'true') return;
    if (!productUrl && media.get(id)?.verified) return;
    if (mediaInFlight.has(id)) return;
    if (!priority && mediaInFlight.size >= 3) return;
    mediaRequested.add(id);
    mediaInFlight.add(id);
    card.dataset.mediaPending = 'true';
    const fig = card.querySelector('.agent-photo');
    if (fig && !fig.querySelector('img')) {
      fig.innerHTML = '<div class="agent-photo-placeholder is-loading" role="img" aria-label="正在查找商品图片"><span>正在查找商品图片…</span></div>';
    }
    try {
      const result = await fetchJson('/api/product/media', { method: 'POST', body: JSON.stringify({ id, productUrl }) }, 55000);
      const item = result.items?.find(entry => entry.productId === id);
      if (!item) throw new Error('empty_media');
      const transient = !item.verified && /暂时不可用|较多商品图片/.test(item.limitationNote || '');
      const attempts = mediaRetries.get(id) || 0;
      if (transient && !productUrl && attempts < 1) {
        mediaRetries.set(id, attempts + 1);
        mediaRequested.delete(id);
        setTimeout(() => loadMedia(id, '', { priority: card.classList.contains('is-expanded') }), 1800);
        return;
      }
      media.set(id, item);
      const currentCard = [...stream.querySelectorAll('[data-product]')].find(element => element.dataset.product === id);
      if (currentCard) showMedia(currentCard, item);
    } catch {
      const attempts = mediaRetries.get(id) || 0;
      if (!productUrl && attempts < 1) {
        mediaRetries.set(id, attempts + 1);
        mediaRequested.delete(id);
        setTimeout(() => loadMedia(id, '', { priority: card.classList.contains('is-expanded') }), 1800);
      } else if (card.isConnected) {
        card.querySelector('.agent-source-info').textContent = '图片查询暂时不可用，礼物信息已保留，可以重试。';
        const f = card.querySelector('.agent-photo');
        if (f && !f.querySelector('img')) f.innerHTML = '<div class="agent-photo-placeholder" role="img" aria-label="商品图片待核验"><span>商品图片待核验</span></div>';
      }
    } finally {
      card.dataset.mediaPending = 'false';
      mediaInFlight.delete(id);
      loadVisibleMedia();
    }
  }

  function loadVisibleMedia() {
    const cards = [...stream.querySelectorAll('[data-product]')];
    cards.sort((a, b) => Number(b.classList.contains('is-expanded') || b.classList.contains('is-top')) - Number(a.classList.contains('is-expanded') || a.classList.contains('is-top')));
    for (const card of cards) {
      if (mediaInFlight.size >= 3) break;
      const id = card.dataset.product;
      if (!media.has(id) && !mediaRequested.has(id)) loadMedia(id, '', { priority: card.classList.contains('is-expanded') });
    }
  }

  function showMedia(card, item) {
    const figure = card.querySelector('.agent-photo');
    const info = card.querySelector('.agent-source-info');
    info.replaceChildren();
    const note = document.createElement('p');
    note.textContent = item.limitationNote || '商品信息待核验。';
    info.append(note);
    const source = document.createElement('a');
    source.target = '_blank'; source.rel = 'noopener noreferrer'; source.textContent = '查看图片来源页';
    if (safeUrl(item.sourcePageUrl)) { source.href = safeUrl(item.sourcePageUrl); info.append(source); }
    const stamp = document.createElement('p');
    const date = new Date(item.fetchedAt);
    stamp.textContent = Number.isFinite(date.getTime()) ? `查询时间 ${date.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}` : '';
    info.append(stamp);
    if (!item.verified || !safeUrl(item.imageUrl)) {
      figure.innerHTML = '<div class="agent-photo-placeholder" role="img" aria-label="商品图片待核验"><span>商品图片待核验</span></div>';
      return;
    }
    const image = document.createElement('img');
    image.alt = card.querySelector('h3').textContent;
    image.referrerPolicy = 'no-referrer';
    const urls = [item.imageUrl, ...(item.backupUrls || [])].map(safeUrl).filter(Boolean);
    image.onerror = () => {
      const backup = urls.shift();
      if (backup) {
        image.src = backup;
        const origin = item.sources?.find(entry => entry.imageUrl === backup);
        if (origin && safeUrl(origin.sourcePageUrl)) source.href = safeUrl(origin.sourcePageUrl);
      } else {
        image.remove();
        figure.innerHTML = '<div class="agent-photo-placeholder" role="img" aria-label="商品图片加载失败"><span>图片暂时无法显示</span></div>';
        note.textContent = '匹配图片加载失败，可以稍后重试。';
      }
    };
    image.src = urls.shift();
    figure.replaceChildren(image);
    const fav = favorites.find(entry => entry.id === item.productId);
    if (fav && fav.imageUrl !== item.imageUrl) { fav.imageUrl = item.imageUrl; persistFavorites(); renderFavorites(); }
  }

  document.addEventListener('click', event => {
    const target = event.target.closest('button');
    if (!target || pending || target.disabled) return;
    if (target.hasAttribute('data-starter')) { input.value = target.dataset.starter; sendText(); }
    if (target.hasAttribute('data-retry') && lastAttempt) perform(lastAttempt);
    if (target.hasAttribute('data-new-batch')) submit('/api/chat/turn', { text: '这一批都不满意，重新推荐' }, '这一批都不满意，重新推荐');
    if (target.hasAttribute('data-feedback')) {
      if (target.dataset.feedback === '自己补充') {
        const form = target.closest('.agent-card-feedback').querySelector('form');
        form.hidden = false; form.querySelector('input').focus();
      } else submit('/api/chat/feedback', { candidateId: target.dataset.id, feedbackType: target.dataset.feedback }, `对「${target.closest('article').querySelector('h3').textContent}」：${target.dataset.feedback}`);
    }
    if (target.hasAttribute('data-favorite')) toggleFavorite(target.dataset.favorite);
    if (target.hasAttribute('data-select')) submit('/api/chat/select', { candidateId: target.dataset.select }, `选定「${target.closest('article').querySelector('h3').textContent}」`);
    if (target.hasAttribute('data-retry-media')) { const mid = target.dataset.retryMedia; media.delete(mid); mediaRequested.delete(mid); mediaRetries.delete(mid); loadMedia(mid, '', { priority: true }); }
  });

  document.addEventListener('submit', event => {
    const form = event.target;
    event.preventDefault();
    if (pending) return;
    const values = new FormData(form);
    if (form.hasAttribute('data-feedback-form')) submit('/api/chat/feedback', { candidateId: form.dataset.feedbackForm, feedbackType: '自己补充', customText: values.get('feedback') }, `对这款的反馈：${values.get('feedback')}`);
    if (form.hasAttribute('data-product-form')) { const mid = form.dataset.productForm; media.delete(mid); mediaRequested.delete(mid); loadMedia(mid, values.get('productUrl'), { priority: true }); }
  });

  sendButton.onclick = sendText;
  input.maxLength = 2000;
  input.placeholder = '我想给妈妈送生日礼物，她下个星期五过生日，预算 2000 左右，她不喜欢太华丽的衣服';
  input.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); sendText(); } });
  document.getElementById('newChatBtn').onclick = () => {
    if (pending) return;
    if(session.reference)fetchJson(`/api/reference/${encodeURIComponent(session.reference.id)}`,{method:'DELETE'}).catch(()=>{});
    session = { state: null, turn: null, messages: [], reference: null }; referencePreview=''; media.clear(); mediaRequested.clear(); mediaRetries.clear(); lastAttempt = null; input.value = ''; persist(); showStatus(''); render();
  };
  const serviceButton = document.getElementById('openApiBtn');
  serviceButton.textContent = '连接服务中';
  serviceButton.onclick = () => { if (!config) showStatus('服务连接失败，可以刷新页面重试。'); };
  document.querySelector('.recipient-bar-wrap').remove();
  for (const id of ['apiModal', 'newRecipientModal', 'drawerBackdrop', 'profileDrawer']) document.getElementById(id)?.remove();
  function resize() { document.body.style.setProperty('--app-height', `${window.visualViewport?.height || window.innerHeight}px`); }
  window.visualViewport?.addEventListener('resize', resize);
  window.addEventListener('resize', resize);
  resize(); render(); loadVisibleMedia();
  fetchJson('/api/chat/config').then(result => {
    config = result;
    serviceButton.textContent = result.llmEnabled ? '在线模型' : '本地推荐';
    input.placeholder = result.placeholder || input.placeholder;
    if (!pending) { render(); loadVisibleMedia(); }
  }).catch(() => { serviceButton.textContent = '服务未连接'; showStatus('暂时无法连接服务，请检查网络后刷新。'); });
})();
