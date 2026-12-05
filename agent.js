'use strict';

(() => {
  const STORAGE_KEY = 'lizhi.gift-session.v2';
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
  let session = { state: null, turn: null, messages: [] };
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY));
    if (saved?.version === 2 && Array.isArray(saved.messages) && saved.messages.length <= 40
      && saved.messages.every(message => ['user', 'assistant'].includes(message.role) && typeof message.text === 'string')
      && (!saved.state || saved.state.version === 1)
      && (!saved.turn || (Array.isArray(saved.turn.candidates) && Array.isArray(saved.turn.profile)))) session = saved;
  } catch { /* Storage may be unavailable; the current conversation still works. */ }

  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  const button = (label, attributes = '', style = 'agent-option') => `<button type="button" class="${style}" ${attributes} ${pending ? 'disabled' : ''}>${escape(label)}</button>`;
  const safeUrl = value => {
    try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : ''; }
    catch { return ''; }
  };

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

  function renderCandidate(candidate) {
    const id = escape(candidate.id);
    const selected = session.state?.decision?.selectedId === candidate.id;
    return `<article class="agent-gift-card" data-tone="${Number(candidate.id.replace(/\D/g, '')) % 3}" data-product="${id}">
      <figure class="agent-photo"><div class="agent-photo-placeholder" role="img" aria-label="${escape(candidate.name)}，商品图片待核验"><span>商品图片待核验</span></div></figure>
      <div class="agent-gift-copy"><p class="agent-brand">${escape(candidate.brand || '品牌待确认')}</p>
        <h3>${escape(candidate.name)}</h3><p class="agent-price">参考价位 ${escape(candidate.priceRef)}</p>
        <p class="agent-intro">${escape(candidate.intro)}</p>
        <div class="agent-actions">${button(selected ? '已选定这个方向' : '选定这个方向', `data-select="${id}" ${selected ? 'disabled' : ''}`, 'btn-primary')}</div>
        <details class="agent-card-feedback"><summary>告诉我哪里合适或不合适</summary><div class="agent-options">${(config?.feedbackTypes || ['已经有了', '不太会用', '太普通了', '关系不合适', '太贵/有负担', '占地方/打理麻烦', '方向不错', '自己补充']).map(type => button(type, `data-feedback="${escape(type)}" data-id="${id}"`)).join('')}</div>
          <form data-feedback-form="${id}" hidden><label>补充对这款的看法<input name="feedback" maxlength="200" placeholder="例如：这款颜色不喜欢，但方向不错" required /></label><button type="submit" class="agent-option">提交反馈</button></form>
        </details>
        <details class="agent-product-source"><summary>商品来源与图片</summary><div class="agent-source-info" aria-live="polite">正在查找可核验的图片。</div>
          <form data-product-form="${id}"><label>已有商品链接<input name="productUrl" type="url" placeholder="粘贴官方或商家商品页链接" maxlength="2000" required /></label><button type="submit" class="agent-option">核验链接</button></form>
          ${button('重试图片', `data-retry-media="${id}"`)}
        </details>
      </div></article>`;
  }

  function installDeck() {
    const stage = stream.querySelector('.agent-deck-stage');
    if (!stage) return null;
    const cards = [...stage.querySelectorAll('.agent-gift-card')];
    const originalOrder = cards.map(card => card.dataset.product);
    const controls = stage.parentElement.querySelector('.agent-deck-controls');
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let rotating = false;
    let timer;
    let ignoreClickUntil = 0;
    let pointer = null;

    function arrange(animate = true) {
      cards.forEach((card, index) => {
        const depth = Math.min(index, 2);
        card.classList.toggle('is-top', index === 0);
        card.inert = index !== 0;
        card.setAttribute('aria-hidden', String(index !== 0));
        card.style.zIndex = String(Math.max(1, 30 - index * 10));
        card.style.opacity = String(index > 2 ? 0 : index === 0 ? 1 : 0.8 - depth * 0.13);
        card.style.transition = animate && !reducedMotion ? 'transform 340ms cubic-bezier(.22,1,.36,1), opacity 240ms ease' : 'none';
        card.style.transform = `translate3d(0, ${depth * 14}px, 0) scale(${1 - depth * 0.045})`;
      });
      stage.style.height = `${cards[0].offsetHeight + Math.min(cards.length - 1, 2) * 14}px`;
      const index = originalOrder.indexOf(cards[0].dataset.product);
      controls.querySelector('output').textContent = `${index + 1} / ${cards.length}`;
    }

    function cycle(previous = false) {
      if (pending || rotating || cards.length < 2) return;
      rotating = true;
      const outgoing = cards[0];
      if (previous) cards.unshift(cards.pop());
      else cards.push(cards.shift());
      // Presentation order also anchors natural-language references such as “第一个”.
      const byId = new Map(session.turn.candidates.map(candidate => [candidate.id, candidate]));
      session.turn.candidates = cards.map(card => byId.get(card.dataset.product));
      session.state.decision.currentCandidates = cards.map(card => card.dataset.product);
      persist();
      arrange();
      if (!previous && !reducedMotion) {
        outgoing.style.zIndex = '35';
        outgoing.style.transition = 'transform 190ms cubic-bezier(.22,1,.36,1), opacity 180ms ease';
        outgoing.style.transform = 'translate3d(34%, -12px, 0) rotate(8deg) scale(.94)';
        outgoing.style.opacity = '.28';
      }
      timer = setTimeout(() => {
        cards.forEach(card => stage.append(card));
        arrange();
        rotating = false;
      }, reducedMotion ? 0 : 190);
    }

    const interactive = target => target.closest('button, a, input, select, textarea, details, label');
    stage.addEventListener('click', event => {
      if (interactive(event.target) || performance.now() < ignoreClickUntil) return;
      if (event.target.closest('.agent-gift-card') === cards[0]) cycle();
    });
    controls.querySelector('[data-deck-next]').onclick = () => cycle();
    controls.querySelector('[data-deck-prev]').onclick = () => cycle(true);
    stage.addEventListener('keydown', event => {
      if (interactive(event.target)) return;
      if (['ArrowLeft', 'ArrowRight', 'Enter', ' '].includes(event.key)) {
        event.preventDefault();
        cycle(event.key === 'ArrowLeft');
      }
    });
    stage.addEventListener('pointerdown', event => {
      if (interactive(event.target) || pending || rotating || event.target.closest('.agent-gift-card') !== cards[0]) return;
      pointer = { id: event.pointerId, x: event.clientX, y: event.clientY };
    });
    stage.addEventListener('pointerup', event => {
      if (!pointer || pointer.id !== event.pointerId) return;
      const dx = event.clientX - pointer.x;
      const dy = event.clientY - pointer.y;
      pointer = null;
      if (Math.abs(dx) > 52 && Math.abs(dx) > Math.abs(dy)) {
        ignoreClickUntil = performance.now() + 350;
        cycle(dx > 0);
      }
    });
    stage.addEventListener('pointercancel', () => { pointer = null; });
    const observer = new ResizeObserver(() => { if (!rotating) arrange(false); });
    cards.forEach(card => observer.observe(card));
    arrange(false);
    return () => { clearTimeout(timer); observer.disconnect(); };
  }

  function render() {
    disposeDeck?.();
    disposeDeck = null;
    sendButton.disabled = pending;
    sendButton.setAttribute('aria-label', pending ? '正在整理' : '发送');
    stream.setAttribute('aria-busy', String(pending));
    if (!session.messages.length) {
      stream.innerHTML = `<div class="welcome-hero agent-welcome"><h1>想给谁挑一份恰到好处的礼？</h1><p>${escape(config?.opening || '告诉我想送给谁、为什么送，以及大概预算就行。想到什么说什么，我会帮你整理，再补问几个影响选择的问题。')}</p>
        <div class="agent-starters">${button('给妈妈选生日礼物', 'data-starter="给妈妈过生日，预算三百左右，她平时爱做饭，但家里厨房东西已经很多了。"')}${button('先帮我找个方向', 'data-starter="帮我选个礼物。"')}</div></div>`;
    } else {
      stream.innerHTML = session.messages.map(message => `<div class="agent-message agent-${message.role === 'user' ? 'user' : 'assistant'}"><p>${escape(message.text)}</p></div>`).join('');
    }
    const turn = session.turn;
    if (turn?.question && !turn.candidates?.length && !session.messages.at(-1)?.text.includes(turn.question.text)) {
      const prompt = document.createElement('div');
      prompt.className = 'agent-message agent-assistant';
      prompt.textContent = turn.question.text;
      stream.append(prompt);
    }
    if (turn) {
      const active = document.createElement('div');
      active.className = 'agent-current';
      active.innerHTML = (turn.reminders || []).map(reminder => `<p class="agent-reminder">${escape(reminder.message)} ${escape(reminder.suggestion)}</p>`).join('')
        + (turn.candidates?.length ? `<section class="agent-deck"><div class="agent-deck-stage" tabindex="0" aria-label="礼物卡组，点击卡片或使用左右方向键翻看">${turn.candidates.map(renderCandidate).join('')}</div><nav class="agent-deck-controls" aria-label="翻看礼物" ${turn.candidates.length < 2 ? 'hidden' : ''}>${button('上一张', 'data-deck-prev')}<output class="agent-deck-position" aria-live="polite"></output>${button('下一张', 'data-deck-next')}</nav>${turn.candidates.length > 1 ? button('这一批都不满意，换一批', 'data-new-batch', 'agent-option agent-new-batch') : ''}</section>` : '');
      stream.append(active);
    }
    if (pending) {
      const waiting = document.createElement('p');
      waiting.className = 'agent-waiting';
      waiting.setAttribute('role', 'status');
      waiting.textContent = '正在整理这条信息…';
      stream.append(waiting);
    }
    document.getElementById('quickPrompts').replaceChildren();
    disposeDeck = installDeck();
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
    const waiting = document.createElement('p');
    waiting.className = 'agent-waiting';
    waiting.setAttribute('role', 'status');
    waiting.textContent = '正在整理这条信息…';
    stream.append(waiting);
    stream.scrollTop = stream.scrollHeight;
    let committed = false;
    try {
      const result = await fetchJson(attempt.url, { method: attempt.method, body: JSON.stringify({ ...attempt.payload, state: attempt.snapshot.state }) });
      if (!result.state || !Array.isArray(result.profile) || !Array.isArray(result.candidates) || typeof result.reply !== 'string') throw new Error('回复格式异常，记录已保留，请重试。');
      const { state, ...turn } = result;
      session = { state, turn, messages: [...attempt.snapshot.messages, { role: 'user', text: attempt.display }, { role: 'assistant', text: result.reply }].slice(-40) };
      committed = true;
      if (input.value === attempt.inputValue) input.value = '';
      persist();
      if (result.notice) showStatus(result.notice, true);
    } catch (error) {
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

  async function loadMedia(id, productUrl = '') {
    const card = [...stream.querySelectorAll('[data-product]')].find(element => element.dataset.product === id);
    if (!card || card.dataset.mediaPending === 'true') return;
    if (mediaInFlight.has(id)) return;
    mediaRequested.add(id);
    mediaInFlight.add(id);
    card.dataset.mediaPending = 'true';
    try {
      const result = await fetchJson('/api/product/media', { method: 'POST', body: JSON.stringify({ id, productUrl }) }, 35000);
      const item = result.items?.find(entry => entry.productId === id);
      if (!item) throw new Error('empty_media');
      media.set(id, item);
      const currentCard = [...stream.querySelectorAll('[data-product]')].find(element => element.dataset.product === id);
      if (currentCard) showMedia(currentCard, item);
    } catch {
      if (card.isConnected) card.querySelector('.agent-source-info').textContent = '图片查询暂时不可用，礼物信息已保留，可以重试。';
    } finally {
      card.dataset.mediaPending = 'false';
      mediaInFlight.delete(id);
      loadVisibleMedia();
    }
  }

  function loadVisibleMedia() {
    for (const card of stream.querySelectorAll('[data-product]')) {
      if (mediaInFlight.size >= 2) break;
      if (!media.has(card.dataset.product) && !mediaRequested.has(card.dataset.product)) loadMedia(card.dataset.product);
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
    image.loading = 'lazy'; image.referrerPolicy = 'no-referrer';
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
    if (target.hasAttribute('data-select')) submit('/api/chat/select', { candidateId: target.dataset.select }, `选定「${target.closest('article').querySelector('h3').textContent}」`);
    if (target.hasAttribute('data-retry-media')) loadMedia(target.dataset.retryMedia);
  });

  document.addEventListener('submit', event => {
    const form = event.target;
    event.preventDefault();
    if (pending) return;
    const values = new FormData(form);
    if (form.hasAttribute('data-feedback-form')) submit('/api/chat/feedback', { candidateId: form.dataset.feedbackForm, feedbackType: '自己补充', customText: values.get('feedback') }, `对这款的反馈：${values.get('feedback')}`);
    if (form.hasAttribute('data-product-form')) loadMedia(form.dataset.productForm, values.get('productUrl'));
  });

  sendButton.onclick = sendText;
  input.maxLength = 2000;
  input.placeholder = '给妈妈过生日，预算三百左右，她爱做饭，但厨房东西已经很多了。';
  input.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); sendText(); } });
  document.getElementById('newChatBtn').onclick = () => {
    if (pending) return;
    session = { state: null, turn: null, messages: [] }; media.clear(); mediaRequested.clear(); lastAttempt = null; input.value = ''; persist(); showStatus(''); render();
  };
  const serviceButton = document.getElementById('openApiBtn');
  serviceButton.textContent = '连接服务中';
  serviceButton.onclick = () => showStatus(config ? `${config.llmEnabled ? '在线模型已配置，实际调用状态随每轮回复更新。' : '当前使用本地规则推荐。'}${config.firecrawlEnabled ? '商品图片服务已配置。' : '商品图片服务尚未配置。'}` : '服务连接失败，可以刷新页面重试。');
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
