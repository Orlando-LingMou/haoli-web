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
  let favoritesQuery = '';
  let referencePreview = '';
  const referenceInput = document.createElement('input');
  referenceInput.type = 'file'; referenceInput.accept = 'image/jpeg,image/png,image/webp'; referenceInput.hidden = true;
  referenceInput.setAttribute('aria-label', '选择物品参考图');
  const referenceButton = document.createElement('button');
  referenceButton.type = 'button'; referenceButton.className = 'reference-upload'; referenceButton.disabled = true;
  referenceButton.setAttribute('aria-label', '添加物品参考图'); referenceButton.title = '添加物品参考图';
  referenceButton.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="8" cy="8" r="1.5"/><path d="m4 17 5-5 4 4 3-3 5 5"/></svg>';
  const composerWrap = document.querySelector('.composer-wrap');
  const inputBar = document.querySelector('.input-bar');
  inputBar.prepend(referenceButton);
  composerWrap.append(referenceInput);
  const favoritesDock = document.createElement('section');
  favoritesDock.className = 'favorites-dock';
  favoritesDock.setAttribute('aria-label', '收藏列表');
  composerWrap.insertBefore(favoritesDock, inputBar);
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

  function syncFavoriteButtons() {
    for (const btn of stream.querySelectorAll('[data-favorite]')) {
      const saved = isFavorited(btn.dataset.favorite);
      btn.textContent = saved ? '已加入收藏' : '加入收藏';
      btn.classList.toggle('is-favorited', saved);
      btn.setAttribute('aria-pressed', String(saved));
    }
  }

  function renderFavorites({ keepSearchFocus = false } = {}) {
    const activeEl = document.activeElement;
    const caret = keepSearchFocus && activeEl?.classList?.contains('favorites-search') ? activeEl.selectionStart : null;
    const count = favorites.length;
    const q = favoritesQuery.trim().toLowerCase();
    const filtered = q ? favorites.filter(item => {
      const hay = `${item.brand || ''} ${item.name || ''} ${item.priceRef || ''} ${(item.reasonTags || []).map(t => t.label).join(' ')}`.toLowerCase();
      return hay.includes(q);
    }) : favorites;
    const tones = new Set(['blue', 'purple', 'green', 'pink', 'amber', 'teal']);
    const inBatch = new Set((session.turn?.candidates || []).map(item => item.id));
    const panelHtml = favoritesOpen ? `<div class="favorites-panel" role="region" aria-label="已收藏的商品">
      <div class="favorites-panel-head"><strong>收藏列表（${count}）</strong><div class="favorites-head-actions">${count ? '<button type="button" class="favorites-link" data-fav-clear>清空</button>' : ''}<button type="button" class="favorites-link" data-fav-toggle>收起</button></div></div>
      ${count ? `<input type="search" class="favorites-search" value="${escape(favoritesQuery)}" placeholder="搜索已收藏的礼物、品牌或理由" aria-label="搜索已收藏的商品" />` : ''}
      <div class="favorites-list">${filtered.length ? filtered.map(item => {
        const imgUrl = safeUrl(item.imageUrl || media.get(item.id)?.imageUrl || '');
        const tags = (item.reasonTags || []).slice(0, 3).map(tag => `<span class="agent-reason-tag" data-tag-tone="${tones.has(tag.tone) ? tag.tone : 'blue'}">${escape(tag.label)}</span>`).join('');
        const located = inBatch.has(item.id);
        return `<div class="favorites-item" data-fav-item="${escape(item.id)}">
          <div class="favorites-thumb">${imgUrl ? `<img src="${escape(imgUrl)}" alt="${escape(item.name)}" referrerpolicy="no-referrer" />` : `<span>${escape((item.brand || item.name || '礼').slice(0, 2))}</span>`}</div>
          <div class="favorites-info"><p class="favorites-brand">${escape(item.brand || '精选好礼')}</p><h4>${escape(item.name)}</h4><p class="favorites-price">${escape(item.priceRef || '')}</p>${tags ? `<div class="favorites-tags">${tags}</div>` : ''}</div>
          <div class="favorites-item-actions"><button type="button" class="agent-option favorites-locate" data-fav-locate="${escape(item.id)}">${located ? '定位卡片' : '再看看这款'}</button><button type="button" class="favorites-remove" data-fav-remove="${escape(item.id)}" aria-label="移除 ${escape(item.name)}">移除</button></div>
        </div>`;
      }).join('') : `<p class="favorites-empty">${count ? '没有找到匹配的收藏商品。' : '还没有收藏的礼物，看到心仪的点「加入收藏」就会出现在这里。'}</p>`}</div>
    </div>` : '';
    const quickChips = count ? `<div class="favorites-quick-pills">${favorites.slice(0, 8).map(item => `<button type="button" class="favorites-pill" data-fav-locate="${escape(item.id)}" title="${escape(item.brand ? `${item.brand} · ${item.name}` : item.name)}"><strong>${escape(item.brand || '好礼')}</strong><span>${escape(item.name)}</span></button>`).join('')}</div>` : '<span class="favorites-bar-hint">点击礼物卡上的「加入收藏」即可保存</span>';
    favoritesDock.innerHTML = `${panelHtml}<div class="favorites-bar">
      <button type="button" class="favorites-toggle" data-fav-toggle aria-expanded="${String(favoritesOpen)}"><span>收藏列表</span><span class="favorites-count">${count}</span><span class="favorites-chevron" aria-hidden="true">${favoritesOpen ? '▾' : '▴'}</span></button>
      ${quickChips}
    </div>`;
    if (keepSearchFocus && favoritesOpen) {
      const searchInput = favoritesDock.querySelector('.favorites-search');
      if (searchInput) {
        searchInput.focus();
        if (caret != null) searchInput.setSelectionRange(caret, caret);
      }
    }
  }

  function toggleFavorite(id) {
    const existing = favorites.findIndex(item => item.id === id);
    if (existing >= 0) {
      favorites.splice(existing, 1);
      persistFavorites();
      syncFavoriteButtons();
      renderFavorites();
      showStatus('已从收藏列表中移除。');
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
      reasonTags: Array.isArray(candidate.reasonTags) ? candidate.reasonTags.slice(0, 3) : [],
      imageUrl: savedMedia?.verified && safeUrl(savedMedia.imageUrl) ? savedMedia.imageUrl : '',
      savedAt: new Date().toISOString()
    });
    favorites = favorites.slice(0, 50);
    persistFavorites();
    syncFavoriteButtons();
    renderFavorites();
    showStatus(`已将「${candidate.name}」加入收藏。`);
  }

  function locateFavorite(id) {
    const item = favorites.find(entry => entry.id === id);
    if (!item) return;
    const stage = stream.querySelector('.agent-deck-stage');
    if (stage && typeof stage._focusProduct === 'function' && stage._focusProduct(id)) {
      favoritesOpen = false;
      renderFavorites();
      stage.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    favoritesOpen = false;
    renderFavorites();
    const label = item.brand ? `${item.brand} ${item.name}` : item.name;
    input.value = `我想再看看之前收藏的「${label}」（${item.priceRef || '参考待确认'}），帮我结合现在的需求评估一下。`;
    input.focus();
    showStatus(`已将收藏商品「${item.name}」填入输入框，按发送即可继续评估。`);
  }

  favoritesDock.addEventListener('click', event => {
    const toggle = event.target.closest('[data-fav-toggle]');
    if (toggle) { favoritesOpen = !favoritesOpen; renderFavorites(); return; }
    const clear = event.target.closest('[data-fav-clear]');
    if (clear) { favorites = []; favoritesQuery = ''; persistFavorites(); syncFavoriteButtons(); renderFavorites(); showStatus('已清空收藏列表。'); return; }
    const remove = event.target.closest('[data-fav-remove]');
    if (remove) { toggleFavorite(remove.dataset.favRemove); return; }
    const locate = event.target.closest('[data-fav-locate]');
    if (locate) { locateFavorite(locate.dataset.favLocate); }
  });
  favoritesDock.addEventListener('input', event => {
    if (!event.target.classList.contains('favorites-search')) return;
    favoritesQuery = event.target.value;
    renderFavorites({ keepSearchFocus: true });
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
        <div class="agent-starters">${button('给妈妈选生日礼物', 'data-starter="给妈妈过生日，预算三百左右，她平时爱做饭，但家里厨房东西已经很多了。"')}${button('先帮我找个方向', 'data-starter="帮我选个礼物。"')}</div></div>`;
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
  input.placeholder = '给妈妈过生日，预算三百左右，她爱做饭，但厨房东西已经很多了。';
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
