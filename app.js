/* =========================================================
   Secret Hitler XL — app.js
   Connects the English vintage tabletop UI (index.html)
   with SHRules, SHNetwork and SHGame.
   - Loads 2:3 rounded role cards directly from repo root
   - Runs hands-free 3D NEW POLICY folder enactment animation
   - Keeps TV completely click-free during active gameplay
   ========================================================= */

(function () {
  'use strict';

  const HOST_SNAPSHOT_KEY = 'shxl_host_snapshot';
  const $ = (id) => document.getElementById(id);

  const R = window.SHRules;
  const Net = window.SHNetwork;
  const Game = window.SHGame;

  if (!R || !Net || !Game) {
    console.error('[SHApp] Missing required module (rules.js / network.js / game.js).');
    return;
  }

  // ---------- Retro SVG Icons ----------
  const ICONS = {
    dove: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 5.5c-1.8.8-3.8 1-5.6.5-1.1 1.6-2.8 2.6-4.7 2.8-.6-1.8-2.2-3.2-4.2-3.4.5 1.8.2 3.8-.9 5.3-.9 1.2-2.2 2-3.6 2.3 1.4.8 3 1.2 4.6 1.1 1.2 2.4 3.7 4 6.6 4 4.3 0 7.8-3.5 7.8-7.8 0-.8-.1-1.6-.4-2.3 1.1-.7 2-1.6 2.6-2.7-.8.3-1.5.4-2.2.2z"/></svg>',
    skull: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2C7.6 2 4 5.5 4 9.8c0 2.7 1.4 5.1 3.5 6.5V20c0 .6.4 1 1 1h1.5v-2h1.5v2h1v-2H14v2h1.5c.6 0 1-.4 1-1v-3.7c2.1-1.4 3.5-3.8 3.5-6.5C20 5.5 16.4 2 12 2zm-3 9.2c-1 0-1.8-.8-1.8-1.8S8 7.6 9 7.6s1.8.8 1.8 1.8-.8 1.8-1.8 1.8zm6 0c-1 0-1.8-.8-1.8-1.8s.8-1.8 1.8-1.8 1.8.8 1.8 1.8-.8 1.8-1.8 1.8z"/></svg>',
    star: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.5l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.4 6.1 20.5l1.2-6.5L2.5 9.4l6.6-.9L12 2.5z"/></svg>',
    anarchist: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2a10 10 0 100 20 10 10 0 000-20zm0 2a8 8 0 017.2 4.5L12 4.8 4.8 8.5A8 8 0 0112 4zm-1.1 10.2L12 9.4l1.1 4.8h-2.2zM5.6 16.6L12 6.2l6.4 10.4a8 8 0 01-12.8 0z"/></svg>',
    bolt: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 2L4 14h6l-1 8 9-12h-6l1-8z"/></svg>',
  };

  const POWER_ICONS = {
    POLICY_PEEK: '👁',
    INVESTIGATE: '🔎',
    SPECIAL_ELECTION: '★',
    EXECUTION: '☠',
    BUGGING: '🎧',
    RADICALISATION: '☭',
    FIVE_YEAR_PLAN: '+3',
    CONGRESS: '🤝',
    CONFESSION: '📢',
  };

  const ROLE_FALLBACK_COLORS = {
    ANARCHIST: 'var(--role-anarchist)',
    COMMUNIST: 'var(--role-communist)',
    MONARCHIST: 'var(--role-monarchist)',
    CAPITALIST: 'var(--role-capitalist)',
    LIBERAL: 'var(--role-liberal)',
    FASCIST: 'var(--role-fascist)',
    HITLER: 'var(--role-hitler)',
  };

  // Preload all 7 role PNGs from repo root for instant mobile card reveal
  function preloadRoleImages() {
    if (!R.ROLE_IMAGES) return;
    for (const src of Object.values(R.ROLE_IMAGES)) {
      if (!src) continue;
      const img = new Image();
      img.src = src;
    }
  }

  // ---------- Storage Helpers ----------
  function getStorage() {
    try {
      const params = new URLSearchParams(window.location.search || '');
      return params.get('dev') === '1' ? window.sessionStorage : window.localStorage;
    } catch {
      return null;
    }
  }

  function saveHostSnapshot(snapshot) {
    try {
      const store = getStorage();
      const code = Net.getRoomCode();
      if (!store || !code || !snapshot) return;
      store.setItem(HOST_SNAPSHOT_KEY, JSON.stringify({ code, snapshot }));
    } catch {
      // ignore storage errors
    }
  }

  function loadHostSnapshot() {
    try {
      const raw = getStorage()?.getItem(HOST_SNAPSHOT_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && parsed.code && parsed.snapshot ? parsed : null;
    } catch {
      return null;
    }
  }

  function clearHostSnapshot() {
    try {
      getStorage()?.removeItem(HOST_SNAPSHOT_KEY);
    } catch {
      // ignore
    }
  }

  // Displays exact subpath on GitHub Pages (e.g. nick.github.io/Secret-Hitler-XL)
  // and clean root domain later on Cloudflare Pages (e.g. your-game.pages.dev)
  function getDisplayJoinUrl() {
    const host = window.location.host || '';
    if (!host) return 'your-game.pages.dev';
    const path = (window.location.pathname || '')
      .replace(/\/index\.html$/i, '')
      .replace(/\/+$/, '');
    return `${host}${path}`;
  }

  // ---------- Local UI State ----------
  let appMode = 'landing'; // 'landing' | 'host' | 'player'
  let lastPublicState = null;
  let lastPrivateState = null;
  let lastPlayerPhase = null;
  let lastRenderedRoleKey = '';
  let roleRevealed = false;
  let actionBusy = false;
  let playerDisconnected = false;

  // Auto-clearing TV flash notice
  let hostFlashNotice = null;
  let hostFlashTimer = null;

  // 3D NEW POLICY folder animation queue
  const enactedQueue = [];
  const seenEnactedSeqs = new Set();
  let enactedPlaying = false;
  let enactedTimers = [];

  // Universal modal state (mobile private notices & confirmations)
  let modalState = null;
  let activeNoticeId = null;

  // ---------- DOM Utilities ----------
  function showView(viewId) {
    for (const id of ['view-landing', 'view-host', 'view-host-game', 'view-player', 'view-gameover']) {
      const node = $(id);
      if (node) node.hidden = id !== viewId;
    }
  }

  function el(tag, attrs = {}, text = '') {
    const node = document.createElement(tag);
    for (const [key, val] of Object.entries(attrs)) {
      if (val === null || val === undefined || val === false) continue;
      if (key === 'className') node.className = val;
      else if (key === 'textContent') node.textContent = val;
      else if (key.startsWith('on') && typeof val === 'function') {
        node.addEventListener(key.slice(2).toLowerCase(), val);
      } else {
        node.setAttribute(key, String(val));
      }
    }
    if (text !== '') node.textContent = text;
    return node;
  }

  function clearNode(node) {
    if (node) node.innerHTML = '';
  }

  function setJoinBusy(busy) {
    $('join-btn').disabled = busy;
    $('resume-btn').disabled = busy;
  }

  function policyIconSvg(type) {
    if (type === R.POLICIES.LIBERAL || type === R.POLICIES.SOCIAL_DEMOCRATIC) return ICONS.dove;
    if (type === R.POLICIES.FASCIST || type === R.POLICIES.ANTI_COMMUNIST) return ICONS.skull;
    if (type === R.POLICIES.COMMUNIST || type === R.POLICIES.ANTI_FASCIST) return ICONS.star;
    if (type === R.POLICIES.ANARCHIST) return ICONS.anarchist;
    return ICONS.bolt;
  }

  function policyEnactedHeadline(type) {
    switch (type) {
      case R.POLICIES.LIBERAL: return 'LIBERAL';
      case R.POLICIES.FASCIST: return 'FASCIST';
      case R.POLICIES.COMMUNIST: return 'COMMUNIST';
      case R.POLICIES.ANARCHIST: return 'ANARCHIST';
      case R.POLICIES.ANTI_COMMUNIST: return 'ANTI-COMMUNIST';
      case R.POLICIES.ANTI_FASCIST: return 'ANTI-FASCIST';
      case R.POLICIES.SOCIAL_DEMOCRATIC: return 'SOCIAL DEM.';
      case R.POLICIES.ARTICLE_48: return 'ARTICLE 48';
      case R.POLICIES.ENABLING_ACT: return 'ENABLING ACT';
      default: return String(type || '').toUpperCase();
    }
  }

  function partyCssKey(party) {
    if (party === R.PARTIES.LIBERAL) return 'liberal';
    if (party === R.PARTIES.FASCIST) return 'fascist';
    if (party === R.PARTIES.COMMUNIST) return 'communist';
    return '';
  }

  function roleCssKey(priv) {
    if (!priv || !priv.role) return '';
    if (priv.wasRadicalised) return 'role-communist';
    return `role-${String(priv.role).toLowerCase()}`;
  }

  function getRoleImageSrc(roleObj) {
    if (!roleObj) return null;
    if (roleObj.roleImage) return roleObj.roleImage;
    const key = roleObj.wasRadicalised ? R.ROLES.COMMUNIST : roleObj.role;
    return R.ROLE_IMAGES?.[key] || null;
  }

  // Deterministic vintage portrait SVG for players on the main screen
  function renderAvatarSvg(name) {
    let hash = 0;
    const str = name || '';
    for (let i = 0; i < str.length; i++) {
      hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
    }
    const coats = ['#5b544c', '#4f5d66', '#6c4d49', '#5a604b', '#4d4859', '#6e5c45'];
    const hairs = ['#2f261e', '#4b3728', '#3c3b3a', '#5a4636'];
    const coat = coats[hash % coats.length];
    const hair = hairs[(hash >> 3) % hairs.length];

    return `
      <svg viewBox="0 0 64 64" aria-hidden="true">
        <path d="M10 64c2-15 10-22 22-22s20 7 22 22H10z" fill="${coat}"/>
        <rect x="27" y="34" width="10" height="10" fill="#7c7366"/>
        <circle cx="32" cy="24" r="13" fill="#8b8173"/>
        <path d="M19 23c0-8 6-14 13-14s13 6 13 14c-3-4-8-6-13-6s-10 2-13 6z" fill="${hair}"/>
        <circle cx="27" cy="25" r="2" fill="#231e19"/>
        <circle cx="37" cy="25" r="2" fill="#231e19"/>
        <path d="M27 32c2.5 1.8 7.5 1.8 10 0" stroke="#231e19" stroke-width="2" fill="none" stroke-linecap="round"/>
      </svg>`;
  }

  // ---------- TV Flash Alerts (zero clicks) ----------
  function renderHostAlerts(pub) {
    const items = [];
    if (hostFlashNotice) items.push(hostFlashNotice);
    if (pub && Array.isArray(pub.specialAlerts)) {
      items.push(...pub.specialAlerts);
    }
    // Leave strictly empty when no alerts so .alert-strip:empty hides the box
    $('host-special-alerts').textContent = items.join(' • ');
  }

  function showHostFlashNotice(title, body, ms = 6000) {
    hostFlashNotice = body ? `${title}: ${body}` : title;
    if (hostFlashTimer) clearTimeout(hostFlashTimer);
    renderHostAlerts(lastPublicState);
    hostFlashTimer = setTimeout(() => {
      hostFlashNotice = null;
      hostFlashTimer = null;
      renderHostAlerts(lastPublicState);
    }, ms);
  }

  // ---------- 3D NEW POLICY Folder Animation ----------
  function clearPolicyAnimation() {
    for (const t of enactedTimers) clearTimeout(t);
    enactedTimers = [];
    enactedPlaying = false;
    enactedQueue.length = 0;

    const overlay = $('policy-overlay');
    const folder = $('policy-folder');
    if (overlay) {
      overlay.hidden = true;
      overlay.classList.remove('is-leaving');
    }
    if (folder) folder.classList.remove('is-open');
  }

  function enqueuePolicyAnimation(entry) {
    if (!entry || !entry.seq || seenEnactedSeqs.has(entry.seq)) return;
    seenEnactedSeqs.add(entry.seq);
    enactedQueue.push(entry);
    if (!enactedPlaying && appMode === 'host') {
      playNextPolicyAnimation();
    }
  }

  function playNextPolicyAnimation() {
    const next = enactedQueue.shift();
    if (!next) {
      enactedPlaying = false;
      if (appMode === 'host' && lastPublicState?.phase === Game.PHASES.GAME_OVER) {
        renderGameOver(lastPublicState, true);
      }
      return;
    }

    enactedPlaying = true;
    const overlay = $('policy-overlay');
    const folder = $('policy-folder');
    const card = $('enacted-card');

    $('policy-overlay-title').textContent = next.isEmergency
      ? 'EMERGENCY POWER'
      : 'POLICY ENACTED';
    $('policy-overlay-sub').textContent = next.viaElectionTracker
      ? 'Enacted automatically from the top of the draw pile'
      : '';

    card.className = `enacted-card ${next.cssClass || ''}`;
    $('enacted-card-icon').innerHTML = policyIconSvg(next.type);
    $('enacted-card-title').textContent = policyEnactedHeadline(next.type);
    $('enacted-card-sub').textContent = next.isEmergency ? 'EMERGENCY' : 'ARTICLE';

    // Reset to closed folder state before triggering reflow
    overlay.classList.remove('is-leaving');
    folder.classList.remove('is-open');
    overlay.hidden = false;
    void folder.offsetWidth;

    const tOpen = setTimeout(() => {
      folder.classList.add('is-open');
    }, 850);

    const tLeave = setTimeout(() => {
      overlay.classList.add('is-leaving');
    }, 3950);

    const tDone = setTimeout(() => {
      overlay.hidden = true;
      overlay.classList.remove('is-leaving');
      folder.classList.remove('is-open');
      playNextPolicyAnimation();
    }, 4400);

    enactedTimers = [tOpen, tLeave, tDone];
  }

  // ---------- Player Status Line ----------
  function setPlayerStatus(message, isDisconnectedRetry = false) {
    const statusEl = $('player-status');
    clearNode(statusEl);
    if (!message && !isDisconnectedRetry) return;
    if (message) statusEl.appendChild(document.createTextNode(message));
    if (isDisconnectedRetry) {
      statusEl.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: 'ghost',
            onClick: () => Net.reconnect(),
          },
          'Reconnect'
        )
      );
    }
  }

  // ---------- Universal Modal ----------
  function closeModal(runCloseCallback = true) {
    const prev = modalState;
    modalState = null;
    $('modal-backdrop').hidden = true;
    clearNode($('modal-content'));
    clearNode($('modal-actions'));
    $('modal-close-btn').hidden = true;
    if (runCloseCallback && prev && typeof prev.onClose === 'function') {
      prev.onClose();
    }
  }

  function openConfirmModal({ title, body, confirmLabel = 'Confirm', cancelLabel = 'Cancel', onConfirm }) {
    closeModal(false);
    modalState = { kind: 'confirm' };
    $('modal-title').textContent = title;
    $('modal-body').textContent = body || '';
    clearNode($('modal-content'));
    clearNode($('modal-actions'));
    $('modal-close-btn').hidden = true;

    $('modal-actions').appendChild(
      el(
        'button',
        {
          type: 'button',
          onClick: () => {
            closeModal(false);
            if (typeof onConfirm === 'function') onConfirm();
          },
        },
        confirmLabel
      )
    );
    $('modal-actions').appendChild(
      el(
        'button',
        {
          type: 'button',
          className: 'ghost',
          onClick: () => closeModal(false),
        },
        cancelLabel
      )
    );
    $('modal-backdrop').hidden = false;
  }

  function openInfoModal({ title, body, partyReveal = null, kind = 'info', id = null, closeLabel = 'Close', onClose = null }) {
    closeModal(false);
    modalState = { kind, id, onClose };
    $('modal-title').textContent = title;
    $('modal-body').textContent = body || '';
    clearNode($('modal-content'));
    clearNode($('modal-actions'));

    if (partyReveal) {
      const box = el('div', { className: 'info-box' });
      box.style.background = 'var(--cream)';
      box.style.color = 'var(--cream-ink)';
      box.style.borderWidth = '3px';
      box.style.borderColor =
        partyReveal.party === R.PARTIES.LIBERAL
          ? 'var(--lib-dark)'
          : partyReveal.party === R.PARTIES.COMMUNIST
          ? 'var(--comm-dark)'
          : 'var(--fasc-main)';
      box.appendChild(el('strong', {}, `${partyReveal.name}: ${partyReveal.partyLabel}`));
      $('modal-content').appendChild(box);
    }

    const closeBtn = $('modal-close-btn');
    closeBtn.textContent = closeLabel;
    closeBtn.hidden = false;
    $('modal-backdrop').hidden = false;
  }

  $('modal-close-btn').addEventListener('click', () => closeModal(true));
  $('modal-backdrop').addEventListener('click', (e) => {
    if (e.target === $('modal-backdrop') && modalState && modalState.kind !== 'notice') {
      closeModal(true);
    }
  });

  // ---------- Landing View ----------
  function updateResumeButton() {
    const btn = $('resume-btn');
    const lastRoom = Net.getLastRoom();
    const lastPid = lastRoom ? Net.getSavedPlayerId(lastRoom) : null;
    if (lastRoom && lastPid) {
      btn.hidden = false;
      btn.dataset.mode = 'player';
      btn.dataset.code = lastRoom;
      btn.textContent = `Rejoin Room ${lastRoom}`;
      return;
    }

    const savedHost = loadHostSnapshot();
    const hasPlayers = savedHost?.snapshot?.state?.players?.length > 0;
    const savedPhase = savedHost?.snapshot?.state?.phase;
    if (savedHost && hasPlayers && savedPhase && savedPhase !== Game.PHASES.GAME_OVER) {
      btn.hidden = false;
      btn.dataset.mode = 'host';
      btn.dataset.code = savedHost.code;
      btn.textContent = `Restore Host Room ${savedHost.code}`;
      return;
    }

    btn.hidden = true;
    btn.dataset.mode = '';
    btn.dataset.code = '';
  }

  function resetToLanding() {
    appMode = 'landing';
    lastPublicState = null;
    lastPrivateState = null;
    lastPlayerPhase = null;
    lastRenderedRoleKey = '';
    activeNoticeId = null;
    roleRevealed = false;
    actionBusy = false;
    playerDisconnected = false;
    hostFlashNotice = null;
    if (hostFlashTimer) {
      clearTimeout(hostFlashTimer);
      hostFlashTimer = null;
    }
    seenEnactedSeqs.clear();
    clearPolicyAnimation();
    closeModal(false);
    setJoinBusy(false);
    $('landing-status').textContent = '';
    updateResumeButton();
    showView('view-landing');
  }

  // ---------- Host Lobby Chips ----------
  function renderLobbyChips(targetUl, players) {
    clearNode(targetUl);
    for (const p of players) {
      const li = el('li', { className: 'chip', style: 'cursor: pointer;' });
      li.title = 'Click to remove player from lobby';
      li.appendChild(el('span', { className: 'dot' + (p.connected ? '' : ' off') }));
      li.appendChild(el('span', {}, p.name));
      li.addEventListener('click', () => {
        openConfirmModal({
          title: 'Remove Player?',
          body: `Remove ${p.name} from the lobby?`,
          confirmLabel: 'Remove',
          onConfirm: () => Net.removePlayer(p.id, 'The host removed you from the room.'),
        });
      });
      targetUl.appendChild(li);
    }
  }

  // ---------- Rules Configurator ----------
  function syncConfigControls(cfg) {
    if (!cfg) return;
    $('cfg-preset').value = cfg.preset || 'custom';
    $('cfg-communists').checked = Boolean(cfg.communists);
    $('cfg-short-comm').checked = Boolean(cfg.shortComm);
    $('cfg-capitalist').checked = Boolean(cfg.capitalist);
    $('cfg-monarchist').checked = Boolean(cfg.monarchist);
    $('cfg-anti-comm').checked = Boolean(cfg.antiComm);
    $('cfg-anti-fasc').checked = Boolean(cfg.antiFasc);
    $('cfg-soc-dem').checked = Boolean(cfg.socDem);
    $('cfg-lib-6').checked = Boolean(cfg.lib6);
    $('cfg-custom-toggle').checked = Boolean(cfg.customRatiosEnabled);

    $('cfg-anarchist').value = cfg.anarchist || 'none';
    $('cfg-emergency').value = cfg.emergencyMode || 'auto';
    $('cfg-emergency-count').value = String(cfg.emergencyCount ?? 0);

    $('cfg-ratio-lib').value = String(cfg.customRatios?.liberal ?? 8);
    $('cfg-ratio-fasc').value = String(cfg.customRatios?.fascist ?? 4);
    $('cfg-ratio-comm').value = String(cfg.customRatios?.communist ?? 4);

    $('cfg-short-comm').disabled = !cfg.communists;
    $('cfg-capitalist').disabled = !cfg.communists;
    $('cfg-anti-comm').disabled = !cfg.communists;
    $('cfg-anti-fasc').disabled = !cfg.communists;
    $('cfg-lib-6').disabled = cfg.shortComm;
    $('cfg-ratio-comm').disabled = !cfg.communists;

    const anarchSelect = $('cfg-anarchist');
    const optWith = anarchSelect.querySelector('option[value="with-communists"]');
    const optWithout = anarchSelect.querySelector('option[value="without-communists"]');
    if (optWith) optWith.disabled = !cfg.communists;
    if (optWithout) optWithout.disabled = cfg.communists;

    $('cfg-emergency-manual-wrap').hidden = cfg.emergencyMode !== 'manual';
    $('cfg-custom-ratios').hidden = !cfg.customRatiosEnabled;
  }

  function applyConfigFromUi() {
    if (appMode !== 'host' || Game.getPhase() !== Game.PHASES.LOBBY) return;
    Game.setConfig({
      preset: 'custom',
      communists: $('cfg-communists').checked,
      shortComm: $('cfg-short-comm').checked,
      capitalist: $('cfg-capitalist').checked,
      monarchist: $('cfg-monarchist').checked,
      antiComm: $('cfg-anti-comm').checked,
      antiFasc: $('cfg-anti-fasc').checked,
      socDem: $('cfg-soc-dem').checked,
      lib6: $('cfg-lib-6').checked,
      customRatiosEnabled: $('cfg-custom-toggle').checked,
      anarchist: $('cfg-anarchist').value,
      emergencyMode: $('cfg-emergency').value,
      emergencyCount: Number.parseInt($('cfg-emergency-count').value, 10) || 0,
      customRatios: {
        liberal: Number.parseInt($('cfg-ratio-lib').value, 10) || 1,
        fascist: Number.parseInt($('cfg-ratio-fasc').value, 10) || 1,
        communist: Number.parseInt($('cfg-ratio-comm').value, 10) || 0,
      },
    });
  }

  // ---------- Vintage Policy Boards ----------
  function renderTrackerBoard(container, slots) {
    clearNode(container);
    if (!Array.isArray(slots)) return;

    for (const s of slots) {
      const filled = Boolean(s.card);
      const cls =
        'tracker-slot' +
        (filled ? ` filled ${s.cssClass || ''}` : '') +
        (!filled && s.powerConsumed ? ' consumed' : '');
      const slotEl = el('div', { className: cls });

      if (filled) {
        const inner = el('div', { className: 'slot-card-inner' });
        const iconDiv = el('div', { className: 'slot-icon' });
        iconDiv.innerHTML = policyIconSvg(s.card);
        inner.appendChild(iconDiv);
        inner.appendChild(el('div', { className: 'slot-label' }, policyEnactedHeadline(s.card)));
        if (s.powerConsumed && s.powerLabel) {
          inner.appendChild(el('div', { className: 'slot-stamp' }, 'USED'));
        }
        slotEl.appendChild(inner);
      } else {
        if (s.power && POWER_ICONS[s.power]) {
          slotEl.appendChild(el('div', { className: 'slot-icon' }, POWER_ICONS[s.power]));
        }
        slotEl.appendChild(el('div', { className: 'slot-label' }, s.label || ''));
        if (s.powerConsumed && s.powerLabel) {
          slotEl.appendChild(el('div', { className: 'slot-stamp' }, 'DISABLED'));
        }
      }
      container.appendChild(slotEl);
    }
  }

  // ---------- Game Over Reveal (Uniform 2:3 Rounded Cards) ----------
  function buildFallbackRoleContent(container, roleLabel, partyLabel, roleKey) {
    container.style.background = ROLE_FALLBACK_COLORS[roleKey] || '#2b241d';
    container.style.color = roleKey === R.ROLES.CAPITALIST ? '#2b261e' : '#ffffff';
    container.style.padding = '10px 6px';
    container.style.flexDirection = 'column';
    container.appendChild(el('div', { style: 'font-family:var(--font-display);font-size:1.15rem;font-weight:800;text-transform:uppercase;' }, roleLabel));
    container.appendChild(el('div', { className: 'badge', style: 'margin-top:6px;' }, partyLabel));
  }

  function renderGameOver(pub, isHost) {
    const go = pub.gameOver;
    if (!go) return;

    $('gameover-title').textContent = go.title || 'Game Over';
    $('gameover-reason').textContent = go.reason || '';

    const grid = $('gameover-roles');
    clearNode(grid);
    for (const r of go.roles || []) {
      const card = el('div', {
        className: 'gameover-card' + (r.won ? ' is-winner' : '') + (r.alive ? '' : ' is-dead'),
      });

      const frame = el('div', { className: 'gameover-role-frame' });
      const imgSrc = getRoleImageSrc(r);
      const artKey = r.wasRadicalised ? R.ROLES.COMMUNIST : r.role;

      if (imgSrc) {
        const img = el('img', {
          className: 'gameover-role-img',
          src: imgSrc,
          alt: r.roleLabel || r.role,
        });
        img.addEventListener('error', () => {
          img.remove();
          buildFallbackRoleContent(frame, r.roleLabel || r.role, r.partyLabel || r.party, artKey);
        });
        frame.appendChild(img);
      } else {
        buildFallbackRoleContent(frame, r.roleLabel || r.role, r.partyLabel || r.party, artKey);
      }

      card.appendChild(frame);
      card.appendChild(el('div', {}, r.name));
      card.appendChild(el('div', { className: 'badge' }, r.roleLabel || r.role));
      card.appendChild(el('div', { className: 'badge' }, r.won ? 'WIN' : 'LOSS'));
      grid.appendChild(card);
    }

    $('gameover-lobby-btn').hidden = !isHost;
    $('gameover-home-btn').textContent = isHost ? 'Close Room & Main Menu' : 'Leave Game';
    showView('view-gameover');
  }

  // ---------- TV Player Portraits & Vote Bubbles ----------
  function renderPortraitGrid(pub) {
    const grid = $('host-player-grid');
    clearNode(grid);

    const voteMap = new Map();
    const showVoteBubbles =
      pub.lastVote &&
      [
        Game.PHASES.NOMINATION,
        Game.PHASES.LEGISLATIVE_PRESIDENT,
        Game.PHASES.LEGISLATIVE_CHANCELLOR,
        Game.PHASES.LEGISLATIVE_VETO,
        Game.PHASES.POWER_RESOLUTION,
      ].includes(pub.phase);

    if (showVoteBubbles) {
      for (const v of pub.lastVote.votes || []) {
        voteMap.set(v.playerId, v.vote);
      }
    }

    for (const p of pub.players || []) {
      const cls =
        'player-portrait' +
        (p.isPresident ? ' is-president' : '') +
        (p.isChancellor ? ' is-chancellor' : '') +
        (!p.alive ? ' is-dead' : '') +
        (p.markedForExecution && p.alive ? ' is-marked' : '');

      const card = el('div', { className: cls });

      if (p.isPresident) card.appendChild(el('div', { className: 'office-tag' }, 'PRESIDENT'));
      else if (p.isChancellor) card.appendChild(el('div', { className: 'office-tag' }, 'CHANCELLOR'));

      card.appendChild(el('span', { className: 'portrait-dot' + (p.connected ? '' : ' off') }));

      const art = el('div', { className: 'portrait-art' });
      art.innerHTML = renderAvatarSvg(p.name);

      if (pub.phase === Game.PHASES.ELECTION && p.alive && p.hasVoted) {
        art.appendChild(el('div', { className: 'vote-bubble waiting' }, '✓'));
      } else if (voteMap.has(p.id)) {
        const voteVal = voteMap.get(p.id);
        art.appendChild(
          el(
            'div',
            { className: `vote-bubble ${voteVal === 'JA' ? 'ja' : 'nein'}` },
            `${voteVal.toLowerCase()}!`
          )
        );
      } else if (pub.phase === Game.PHASES.ROLE_REVEAL && p.isReady) {
        art.appendChild(el('div', { className: 'vote-bubble waiting' }, 'ok'));
      }

      card.appendChild(art);
      card.appendChild(el('div', { className: 'portrait-name' }, p.name));

      if (p.revealedPartyLabel) {
        const pk = partyCssKey(p.revealedParty);
        card.appendChild(el('div', { className: `portrait-meta party-${pk}` }, p.revealedPartyLabel));
      } else if (!p.alive) {
        card.appendChild(el('div', { className: 'portrait-meta' }, 'Executed'));
      } else if (p.markedForExecution) {
        card.appendChild(el('div', { className: 'portrait-meta marked' }, 'Marked'));
      } else if (!p.isPresident && p.isLastPresident) {
        card.appendChild(el('div', { className: 'portrait-meta' }, 'Prev. Pres.'));
      } else if (!p.isChancellor && p.isLastChancellor) {
        card.appendChild(el('div', { className: 'portrait-meta' }, 'Prev. Chanc.'));
      }

      grid.appendChild(card);
    }
  }

  function renderDeckDashboard(pub) {
    $('game-deck-count').textContent = String(pub.deckCount ?? 0);
    $('game-discard-count').textContent = String(pub.discardCount ?? 0);

    // Starting role counts (never changes after Radicalisation to protect hidden immunity)
    const rolesEl = $('host-info-roles');
    clearNode(rolesEl);
    if (pub.initialRoleCounts) {
      const rc = pub.initialRoleCounts;
      rolesEl.appendChild(el('span', { className: 'stat-chip liberal' }, `🕊 ${rc.liberal}`));
      rolesEl.appendChild(el('span', { className: 'stat-chip fascist' }, `☠ ${rc.fascist} + H${rc.hitler}`));
      if (rc.communist > 0) {
        rolesEl.appendChild(el('span', { className: 'stat-chip communist' }, `★ ${rc.communist}`));
      }
    }

    // Unenacted policy counts (draw + discard + in hand)
    const polEl = $('host-info-policies');
    clearNode(polEl);
    if (pub.unenactedCounts) {
      const uc = pub.unenactedCounts;
      if (uc.LIBERAL > 0) polEl.appendChild(el('span', { className: 'stat-chip liberal' }, `🕊 ${uc.LIBERAL}`));
      if (uc.FASCIST > 0) polEl.appendChild(el('span', { className: 'stat-chip fascist' }, `☠ ${uc.FASCIST}`));
      if (uc.COMMUNIST > 0) polEl.appendChild(el('span', { className: 'stat-chip communist' }, `★ ${uc.COMMUNIST}`));
      if (uc.ANARCHIST > 0) polEl.appendChild(el('span', { className: 'stat-chip anarchist' }, `Ⓐ ${uc.ANARCHIST}`));
      if (uc.EMERGENCY > 0) polEl.appendChild(el('span', { className: 'stat-chip emergency' }, `⚡ ${uc.EMERGENCY}`));
    }
  }

  // ---------- Host View ----------
  function renderHost(pub) {
    if (appMode !== 'host' || !pub) return;
    lastPublicState = pub;

    // Defer Game Over view until final policy folder animation finishes
    if (pub.phase === Game.PHASES.GAME_OVER) {
      if (!enactedPlaying && enactedQueue.length === 0) {
        renderGameOver(pub, true);
      }
      return;
    }

    if (pub.phase === Game.PHASES.LOBBY) {
      clearPolicyAnimation();
      seenEnactedSeqs.clear();
      $('host-count').textContent = String(pub.players.length);
      renderLobbyChips($('host-players'), pub.players);
      syncConfigControls(pub.config);

      const val = pub.validation;
      if (val) {
        $('host-config-summary').textContent = val.summary || '';
        const messages = [...(val.errors || []), ...(val.warnings || [])];
        $('host-config-warning').textContent = messages.join(' ');
        $('host-config-warning').style.color =
          val.errors && val.errors.length > 0 ? 'var(--danger)' : 'var(--warn)';
        $('host-start-btn').disabled = !val.ok;
      }
      showView('view-host');
      return;
    }

    $('game-room-code').textContent = pub.roomCode || Net.getRoomCode() || '----';
    $('game-phase-label').textContent = pub.round
      ? `Round ${pub.round} · ${pub.phaseLabel}`
      : pub.phaseLabel;
    $('game-announcement').textContent = pub.announcement || '';
    $('game-substatus').textContent = pub.substatus || '';

    if (pub.trackers) {
      renderTrackerBoard($('tracker-liberal'), pub.trackers.liberal);
      renderTrackerBoard($('tracker-fascist'), pub.trackers.fascist);
      const hasComm = Array.isArray(pub.trackers.communist);
      $('tracker-communist-wrap').hidden = !hasComm;
      if (hasComm) {
        renderTrackerBoard($('tracker-communist'), pub.trackers.communist);
      }
    }

    // Election tracker inside Liberal board
    const stepNow = pub.electionTracker || 0;
    document.querySelectorAll('#election-pips .election-node').forEach((node) => {
      const s = Number.parseInt(node.getAttribute('data-step'), 10);
      node.classList.toggle('active', s === stepNow);
    });
    $('host-election-label').textContent = `${stepNow} / 3`;

    renderHostAlerts(pub);
    renderPortraitGrid(pub);
    renderDeckDashboard(pub);

    // Solid black vote result banner
    const banner = $('host-vote-banner');
    if (pub.phase === Game.PHASES.ELECTION) {
      banner.textContent = `Tallying votes... (${pub.votedCount || 0} / ${pub.aliveCount || 0})`;
    } else if (pub.lastVote) {
      banner.textContent = `${pub.lastVote.jaCount} - ${pub.lastVote.neinCount}: ${
        pub.lastVote.passed ? 'Vote passed' : 'Vote failed'
      }`;
    } else {
      banner.textContent =
        pub.phase === Game.PHASES.ROLE_REVEAL
          ? 'Players are checking their secret roles'
          : 'Waiting for first election';
    }

    // Round history drawer
    const logUl = $('host-log');
    clearNode(logUl);
    for (const entry of pub.log || []) {
      logUl.appendChild(
        el('li', {}, `${entry.round ? `[R${entry.round}] ` : ''}${entry.text}`)
      );
    }

    showView('view-host-game');
  }

  // ---------- Player Mobile Controller ----------
  function sendPlayerAction(action, payload = null) {
    if (actionBusy || playerDisconnected) return;
    actionBusy = true;
    setPlayerStatus('Sending...');
    if (!Net.sendAction(action, payload)) actionBusy = false;
  }

  function renderRoleCard() {
    const priv = lastPrivateState;
    const roleBox = $('player-role');
    const captionEl = $('player-role-caption');
    const revealBtn = $('player-reveal-btn');
    const knownBox = $('player-known');

    if (!priv || !priv.role) {
      lastRenderedRoleKey = 'none';
      roleBox.className = 'secret-role-card is-hidden';
      roleBox.textContent = 'Your role will be dealt when the game starts.';
      captionEl.hidden = true;
      revealBtn.hidden = true;
      knownBox.hidden = true;
      return;
    }

    revealBtn.hidden = false;

    if (!roleRevealed) {
      if (lastRenderedRoleKey !== 'hidden') {
        lastRenderedRoleKey = 'hidden';
        roleBox.className = 'secret-role-card is-hidden';
        roleBox.textContent = 'Your role is hidden.';
      }
      captionEl.hidden = true;
      knownBox.hidden = true;
      return;
    }

    const imgSrc = getRoleImageSrc(priv);
    const nextKey = `${priv.role}|${priv.wasRadicalised}|${priv.party}|${imgSrc || ''}`;

    if (lastRenderedRoleKey !== nextKey) {
      lastRenderedRoleKey = nextKey;
      roleBox.className = 'secret-role-card';
      clearNode(roleBox);

      const renderTextFallback = () => {
        roleBox.classList.remove('has-art');
        const rCls = roleCssKey(priv);
        if (rCls) roleBox.classList.add(rCls);
        roleBox.appendChild(el('div', { className: 'secret-role-header' }, 'Your Secret Role'));
        roleBox.appendChild(el('div', { className: 'secret-role-name' }, priv.roleLabel || priv.role));
        roleBox.appendChild(
          el('div', { className: 'secret-role-party' }, `Party: ${priv.partyLabel || priv.party}`)
        );
        captionEl.hidden = true;
      };

      if (imgSrc) {
        roleBox.classList.add('has-art');
        const img = el('img', {
          className: 'secret-role-img',
          src: imgSrc,
          alt: priv.roleLabel || priv.role,
        });
        img.addEventListener('error', () => {
          img.remove();
          if (!roleBox.querySelector('.secret-role-name')) {
            renderTextFallback();
          }
        });
        roleBox.appendChild(img);
        captionEl.textContent = priv.wasRadicalised
          ? `Radicalised • Party: ${priv.partyLabel}`
          : `${priv.roleLabel} • Party: ${priv.partyLabel}`;
        captionEl.hidden = false;
      } else {
        renderTextFallback();
      }
    } else if (roleBox.classList.contains('has-art')) {
      captionEl.hidden = false;
    }

    if (Array.isArray(priv.knownPlayers) && priv.knownPlayers.length > 0) {
      clearNode(knownBox);
      knownBox.hidden = false;
      knownBox.appendChild(el('strong', {}, 'Known Players:'));
      const list = el('ul', { className: 'chips', style: 'margin-top: 8px;' });
      for (const kp of priv.knownPlayers) {
        const text = kp.note ? `${kp.name}: ${kp.roleLabel} (${kp.note})` : `${kp.name}: ${kp.roleLabel}`;
        list.appendChild(el('li', { className: 'chip' }, text));
      }
      knownBox.appendChild(list);
    } else {
      knownBox.hidden = true;
    }
  }

  function renderPlayerAction(priv) {
    const titleEl = $('player-action-title');
    const descEl = $('player-action-desc');
    const targetGrid = $('player-target-grid');
    const voteRow = $('player-vote-row');
    const policyHand = $('player-policy-hand');
    const extraEl = $('player-extra-actions');

    titleEl.hidden = true;
    descEl.hidden = true;
    targetGrid.hidden = true;
    voteRow.hidden = true;
    policyHand.hidden = true;
    extraEl.hidden = true;
    clearNode(targetGrid);
    clearNode(policyHand);
    clearNode(extraEl);

    const action = priv?.action;
    if (!action) return;

    if (action.title) {
      titleEl.hidden = false;
      titleEl.textContent = action.title;
    }
    if (action.desc) {
      descEl.hidden = false;
      descEl.textContent = action.desc;
    }

    if (action.kind === 'VOTE') {
      voteRow.hidden = false;
      $('vote-ja-btn').disabled = actionBusy || playerDisconnected;
      $('vote-nein-btn').disabled = actionBusy || playerDisconnected;
      return;
    }

    if (
      action.kind === 'NOMINATE' ||
      action.kind === 'TARGET_SELECT' ||
      action.kind === 'COMMUNIST_VOTE'
    ) {
      targetGrid.hidden = false;
      for (const t of action.targets || []) {
        const isSelected = action.kind === 'COMMUNIST_VOTE' && action.mySelection === t.id;
        const btn = el('button', {
          type: 'button',
          className: isSelected ? 'primary-green' : 'ghost',
          style: 'margin-top: 0;',
          disabled: actionBusy || playerDisconnected,
          onClick: () => {
            if (action.kind === 'NOMINATE') {
              sendPlayerAction('NOMINATE_CHANCELLOR', { targetId: t.id });
            } else if (action.kind === 'COMMUNIST_VOTE') {
              sendPlayerAction('SUBMIT_COMMUNIST_VOTE', { targetId: t.id });
            } else if (String(action.title || '').trim().toLowerCase() === 'execution') {
              openConfirmModal({
                title: 'Confirm Execution',
                body: `Are you sure you want to execute ${t.name}?`,
                confirmLabel: 'Execute',
                onConfirm: () => sendPlayerAction('SUBMIT_POWER_TARGET', { targetId: t.id }),
              });
            } else {
              sendPlayerAction('SUBMIT_POWER_TARGET', { targetId: t.id });
            }
          },
        });
        btn.appendChild(el('div', {}, t.name));
        if (action.kind === 'COMMUNIST_VOTE' && Array.isArray(t.votesFrom) && t.votesFrom.length > 0) {
          btn.appendChild(el('div', { className: 'badge' }, `Votes: ${t.votesFrom.join(', ')}`));
        }
        targetGrid.appendChild(btn);
      }
      return;
    }

    if (action.kind === 'PRES_LEGISLATIVE') {
      policyHand.hidden = false;
      const a48Cards = [];
      for (const c of action.cards || []) {
        if (c.canPlayEmergency) a48Cards.push(c);
        policyHand.appendChild(
          el(
            'button',
            {
              type: 'button',
              className: `policy-card ${c.cssClass || ''}`,
              disabled: actionBusy || playerDisconnected,
              onClick: () => {
                openConfirmModal({
                  title: 'Discard Policy?',
                  body: `Discard "${c.label}" and pass the other 2 cards to the Chancellor?`,
                  confirmLabel: 'Discard',
                  onConfirm: () => sendPlayerAction('PRESIDENT_DISCARD', { cardId: c.id }),
                });
              },
            },
            c.label
          )
        );
      }
      if (a48Cards.length > 0) {
        extraEl.hidden = false;
        for (const c of a48Cards) {
          extraEl.appendChild(
            el(
              'button',
              {
                type: 'button',
                className: 'ghost',
                disabled: actionBusy || playerDisconnected,
                onClick: () => {
                  openConfirmModal({
                    title: 'Activate Article 48?',
                    body: 'The other cards are discarded and your Emergency Power triggers immediately.',
                    confirmLabel: 'Activate',
                    onConfirm: () => sendPlayerAction('PRESIDENT_PLAY_EMERGENCY', { cardId: c.id }),
                  });
                },
              },
              `Activate ${c.label} (ends turn)`
            )
          );
        }
      }
      return;
    }

    if (action.kind === 'CHANC_LEGISLATIVE') {
      policyHand.hidden = false;
      for (const c of action.cards || []) {
        policyHand.appendChild(
          el(
            'button',
            {
              type: 'button',
              className: `policy-card ${c.cssClass || ''}`,
              disabled: actionBusy || playerDisconnected,
              onClick: () => {
                openConfirmModal({
                  title: c.isEmergency ? 'Activate Emergency Power?' : 'Enact Policy?',
                  body: c.isEmergency
                    ? `Activate "${c.label}" immediately?`
                    : `Enact "${c.label}" onto the policy board?`,
                  confirmLabel: 'Confirm',
                  onConfirm: () => sendPlayerAction('CHANCELLOR_ENACT', { cardId: c.id }),
                });
              },
            },
            c.label
          )
        );
      }
      if (action.canProposeVeto) {
        extraEl.hidden = false;
        extraEl.appendChild(
          el(
            'button',
            {
              type: 'button',
              className: 'ghost',
              disabled: actionBusy || playerDisconnected,
              onClick: () => sendPlayerAction('CHANCELLOR_PROPOSE_VETO'),
            },
            'Propose Veto'
          )
        );
      }
      return;
    }

    if (action.kind === 'PRES_VETO') {
      extraEl.hidden = false;
      extraEl.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: 'primary-green',
            disabled: actionBusy || playerDisconnected,
            onClick: () => sendPlayerAction('PRESIDENT_VETO_RESPONSE', { accept: true }),
          },
          'Accept Veto (Discard Both)'
        )
      );
      extraEl.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: 'ghost',
            disabled: actionBusy || playerDisconnected,
            onClick: () => sendPlayerAction('PRESIDENT_VETO_RESPONSE', { accept: false }),
          },
          'Reject Veto'
        )
      );
      return;
    }

    if (action.kind === 'PROPAGANDA') {
      if (Array.isArray(action.peekCards) && action.peekCards.length > 0) {
        policyHand.hidden = false;
        for (const c of action.peekCards) {
          policyHand.appendChild(el('div', { className: `policy-card ${c.cssClass || ''}` }, c.label));
        }
      }
      extraEl.hidden = false;
      extraEl.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: 'primary-blue',
            disabled: actionBusy || playerDisconnected,
            onClick: () => sendPlayerAction('SUBMIT_PROPAGANDA', { decision: 'KEEP' }),
          },
          'Keep on Top'
        )
      );
      extraEl.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: 'ghost',
            disabled: actionBusy || playerDisconnected,
            onClick: () => sendPlayerAction('SUBMIT_PROPAGANDA', { decision: 'DISCARD' }),
          },
          'Discard Card'
        )
      );
      return;
    }

    if (action.kind === 'SOC_DEM') {
      extraEl.hidden = false;
      extraEl.appendChild(
        el(
          'button',
          {
            type: 'button',
            disabled: actionBusy || playerDisconnected,
            onClick: () => sendPlayerAction('SUBMIT_SOC_DEM_CHOICE', { tracker: 'FASCIST' }),
          },
          'Remove Fascist Policy'
        )
      );
      extraEl.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: 'ghost',
            disabled: actionBusy || playerDisconnected,
            onClick: () => sendPlayerAction('SUBMIT_SOC_DEM_CHOICE', { tracker: 'COMMUNIST' }),
          },
          'Remove Communist Policy'
        )
      );
      return;
    }

    if (action.kind === 'ROLE_REVEAL_WAIT' || action.kind === 'INFO_ACK') {
      if (Array.isArray(action.peekCards) && action.peekCards.length > 0) {
        policyHand.hidden = false;
        for (const c of action.peekCards) {
          policyHand.appendChild(el('div', { className: `policy-card ${c.cssClass || ''}` }, c.label));
        }
      }
      if (action.ackLabel) {
        extraEl.hidden = false;
        extraEl.appendChild(
          el(
            'button',
            {
              type: 'button',
              className: 'primary-green',
              disabled: actionBusy || playerDisconnected,
              onClick: () => {
                if (action.kind === 'ROLE_REVEAL_WAIT') sendPlayerAction('READY');
                else sendPlayerAction('ACK_POWER');
              },
            },
            action.ackLabel
          )
        );
      }
    }
  }

  function renderPlayerPrivate(priv) {
    if (appMode !== 'player' || !priv) return;

    if (lastPlayerPhase && lastPlayerPhase !== priv.phase && modalState?.kind === 'confirm') {
      closeModal(false);
    }
    lastPlayerPhase = priv.phase;
    lastPrivateState = priv;
    actionBusy = false;

    $('player-self-name').textContent = priv.name || Net.getPlayerName() || 'Player';
    $('player-alive-badge').textContent = priv.alive ? 'Alive' : 'Executed';

    $('player-phase-info').textContent =
      priv.phase === Game.PHASES.LOBBY
        ? 'Waiting for host to start the game...'
        : Game.PHASE_LABELS[priv.phase] || priv.phase || '';

    if (!playerDisconnected) setPlayerStatus('');

    renderRoleCard();
    renderPlayerAction(priv);

    // Private modal notices (Bugging, Radicalisation, Investigate, Impeachment, Congress)
    if (priv.notice && priv.notice.id !== activeNoticeId) {
      activeNoticeId = priv.notice.id;
      openInfoModal({
        title: priv.notice.title || 'Secret Notice',
        body: priv.notice.body || '',
        partyReveal: priv.notice.partyReveal || null,
        kind: 'notice',
        id: priv.notice.id,
        closeLabel: 'Got It',
        onClose: () => {
          const nid = activeNoticeId;
          activeNoticeId = null;
          Net.sendAction('DISMISS_NOTICE', { noticeId: nid });
        },
      });
    } else if (!priv.notice && modalState?.kind === 'notice') {
      activeNoticeId = null;
      closeModal(false);
    }
  }

  function renderPlayerPublic(pub) {
    if (appMode !== 'player' || !pub) return;
    lastPublicState = pub;
    $('player-room').textContent = pub.roomCode || Net.getRoomCode() || '----';

    // Deliberately no full player list rendered on mobile phones
    if (pub.phase === Game.PHASES.GAME_OVER && pub.gameOver) {
      renderGameOver(pub, false);
    } else if ($('view-player').hidden) {
      showView('view-player');
    }
  }

  // ---------- Hold-to-Reveal Protection ----------
  const revealBtn = $('player-reveal-btn');
  revealBtn.addEventListener('contextmenu', (e) => e.preventDefault());

  function setRoleReveal(show) {
    if (roleRevealed === show) return;
    roleRevealed = show;
    renderRoleCard();
  }

  revealBtn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    try {
      revealBtn.setPointerCapture?.(e.pointerId);
    } catch {
      // ignore
    }
    setRoleReveal(true);
  });
  revealBtn.addEventListener('pointerup', () => setRoleReveal(false));
  revealBtn.addEventListener('pointercancel', () => setRoleReveal(false));
  revealBtn.addEventListener('pointerleave', () => setRoleReveal(false));
  window.addEventListener('blur', () => setRoleReveal(false));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') setRoleReveal(false);
  });

  // ---------- Wire Game <-> Network ----------
  Game.init({
    getRoomCode: () => Net.getRoomCode(),
    onSync: (pub, getPriv) => {
      if (appMode === 'host') {
        renderHost(pub);
        Net.sendStateSync(pub, getPriv);
      }
    },
    onEvent: (playerId, name, data) => {
      if (appMode === 'host') Net.sendEvent(playerId, name, data);
    },
    onBroadcastEvent: (name, data) => {
      if (appMode !== 'host') return;
      if (name === 'policy-enacted' && data) {
        enqueuePolicyAnimation(data);
        return;
      }
      if (name === 'notice' && data) {
        showHostFlashNotice(data.title || 'Notice', data.body || '');
        if (!data.hostOnly) Net.broadcastEvent(name, data);
        return;
      }
      Net.broadcastEvent(name, data);
    },
    onChange: (snapshot) => {
      if (appMode === 'host') saveHostSnapshot(snapshot);
    },
  });

  // Wake Lock status feedback
  Net.on('wakelock:status', ({ active, reason }) => {
    if (appMode === 'host' && !active) {
      if (Game.getPhase() === Game.PHASES.LOBBY) {
        $('host-status').textContent = reason || '';
      } else {
        showHostFlashNotice('Screen Awake', reason || 'Disable sleep in system settings.', 7000);
      }
    }
  });

  // Host network events
  Net.on('host:status', ({ message }) => {
    if (appMode === 'host') $('host-status').textContent = message || '';
  });

  Net.on('host:ready', ({ code }) => {
    if (appMode !== 'host') return;
    $('host-domain').textContent = getDisplayJoinUrl();
    $('host-code').textContent = code || '----';
    $('game-room-code').textContent = code || '----';
    if ($('host-status').textContent.includes('Creating room')) {
      $('host-status').textContent = '';
    }
    saveHostSnapshot(Game.saveSnapshot());
    renderHost(Game.getPublicState());
  });

  Net.on('host:error', ({ message }) => {
    if (appMode === 'host') $('host-status').textContent = message || 'Failed to create room.';
  });

  Net.on('host:player-join', ({ playerId, name }) => {
    if (appMode === 'host') Game.addOrReconnectPlayer(playerId, name);
  });

  Net.on('host:player-disconnect', ({ playerId }) => {
    if (appMode === 'host') Game.setPlayerConnected(playerId, false);
  });

  Net.on('host:player-removed', ({ playerId }) => {
    if (appMode === 'host') Game.removePlayer(playerId);
  });

  Net.on('host:action', ({ playerId, action, payload }) => {
    if (appMode !== 'host') return;
    const result = Game.handleAction(playerId, action, payload);
    if (result && result.ok === false) {
      Net.sendEvent(playerId, 'action-error', { message: result.error || 'Action rejected.' });
    }
  });

  // Player network events
  Net.on('player:connecting', ({ message }) => {
    if (appMode !== 'player') return;
    setJoinBusy(true);
    $('landing-status').textContent = message || 'Connecting...';
    if (!$('view-player').hidden) {
      $('player-conn').textContent = 'Connecting...';
      setPlayerStatus(message || 'Connecting...');
    }
  });

  Net.on('player:joined', ({ code, name }) => {
    if (appMode !== 'player') return;
    setJoinBusy(false);
    playerDisconnected = false;
    $('landing-status').textContent = '';
    $('player-room').textContent = code || '----';
    $('player-self-name').textContent = name || 'Player';
    $('player-conn').textContent = 'Connected';
    setPlayerStatus('');
    showView('view-player');
  });

  Net.on('player:reconnecting', ({ message }) => {
    if (appMode !== 'player') return;
    playerDisconnected = true;
    $('player-conn').textContent = 'Reconnecting...';
    setPlayerStatus(message || 'Reconnecting...');
  });

  Net.on('player:disconnected', ({ message, canRetry }) => {
    if (appMode !== 'player') return;
    playerDisconnected = true;
    actionBusy = false;
    $('player-conn').textContent = 'Offline';
    setPlayerStatus(message || 'Disconnected.', Boolean(canRetry));
    if (lastPrivateState) renderPlayerAction(lastPrivateState);
  });

  Net.on('player:error', ({ message }) => {
    if (appMode !== 'player') return;
    actionBusy = false;
    setJoinBusy(false);
    if (!$('view-landing').hidden) $('landing-status').textContent = message || 'Connection error.';
    else setPlayerStatus(message || 'Connection error.', true);
  });

  Net.on('player:kicked', ({ message }) => {
    resetToLanding();
    $('landing-status').textContent = message || 'You were removed from the room.';
  });

  Net.on('player:public-state', (pub) => renderPlayerPublic(pub));
  Net.on('player:private-state', (priv) => renderPlayerPrivate(priv));

  Net.on('player:event', ({ name, data }) => {
    if (appMode !== 'player') return;
    if (name === 'action-error') {
      actionBusy = false;
      setPlayerStatus(data?.message || 'Invalid action.');
      if (lastPrivateState) renderPlayerAction(lastPrivateState);
    } else if (name === 'notice' && data && !data.hostOnly && modalState?.kind !== 'notice') {
      openInfoModal({
        title: data.title || 'Notice',
        body: data.body || '',
        kind: 'info',
        closeLabel: 'OK',
      });
    }
  });

  // ---------- UI Controls ----------
  $('code-input').addEventListener('input', (e) => {
    e.target.value = Net.normalizeCode(e.target.value);
  });

  $('join-form').addEventListener('submit', (e) => {
    e.preventDefault();
    appMode = 'player';
    playerDisconnected = false;
    activeNoticeId = null;
    Net.requestWakeLock();
    Net.joinRoom($('code-input').value, $('name-input').value);
  });

  $('resume-btn').addEventListener('click', () => {
    const mode = $('resume-btn').dataset.mode;
    const code = $('resume-btn').dataset.code;
    if (!code) return;

    if (mode === 'host') {
      const saved = loadHostSnapshot();
      if (!saved) return;
      appMode = 'host';
      seenEnactedSeqs.clear();
      Game.loadSnapshot(saved.snapshot);
      const lastSeq = Game.getPublicState()?.lastEnacted?.seq;
      if (lastSeq) {
        for (let i = 1; i <= lastSeq; i++) seenEnactedSeqs.add(i);
      }
      $('host-code').textContent = saved.code;
      $('host-domain').textContent = getDisplayJoinUrl();
      renderHost(Game.getPublicState());
      Net.startHost({
        code: saved.code,
        restorePlayers: Game.getPlayersForRestore(),
        canAcceptNewPlayer: (info) => Game.canAcceptJoin(info),
      });
      return;
    }

    appMode = 'player';
    playerDisconnected = false;
    activeNoticeId = null;
    Net.requestWakeLock();
    Net.joinRoom(code, $('name-input').value);
  });

  $('host-btn').addEventListener('click', () => {
    clearHostSnapshot();
    seenEnactedSeqs.clear();
    clearPolicyAnimation();
    appMode = 'host';
    Game.resetToLobby();
    const snapshot = Game.saveSnapshot();
    snapshot.state.players = [];
    Game.loadSnapshot(snapshot);
    $('host-code').textContent = '....';
    $('host-domain').textContent = getDisplayJoinUrl();
    showView('view-host');
    Net.startHost({ canAcceptNewPlayer: (info) => Game.canAcceptJoin(info) });
  });

  $('cfg-preset').addEventListener('change', (e) => {
    if (appMode !== 'host') return;
    if (e.target.value === 'custom') Game.setConfig({ preset: 'custom' });
    else Game.setPreset(e.target.value);
  });

  for (const id of [
    'cfg-communists',
    'cfg-short-comm',
    'cfg-capitalist',
    'cfg-monarchist',
    'cfg-anti-comm',
    'cfg-anti-fasc',
    'cfg-soc-dem',
    'cfg-lib-6',
    'cfg-custom-toggle',
    'cfg-anarchist',
    'cfg-emergency',
    'cfg-emergency-count',
    'cfg-ratio-lib',
    'cfg-ratio-fasc',
    'cfg-ratio-comm',
  ]) {
    $(id).addEventListener('change', applyConfigFromUi);
  }

  $('host-start-btn').addEventListener('click', () => {
    if (appMode !== 'host') return;
    seenEnactedSeqs.clear();
    clearPolicyAnimation();
    const res = Game.startGame();
    $('host-status').textContent = res.ok ? '' : (res.error || 'Could not start game.');
  });

  $('host-back-btn').addEventListener('click', () => {
    const count = lastPublicState?.players?.length || 0;
    const finish = () => {
      clearHostSnapshot();
      Net.stop();
      resetToLanding();
    };
    if (count > 0) {
      openConfirmModal({
        title: 'Close Room?',
        body: `${count} player(s) are currently connected. Close the room anyway?`,
        confirmLabel: 'Close Room',
        onConfirm: finish,
      });
    } else {
      finish();
    }
  });

  $('host-end-btn').addEventListener('click', () => {
    if (appMode !== 'host') return;
    openConfirmModal({
      title: 'Return to Lobby?',
      body: 'All players stay connected and the current round ends.',
      confirmLabel: 'Back to Lobby',
      onConfirm: () => {
        clearPolicyAnimation();
        Game.resetToLobby();
      },
    });
  });

  $('vote-ja-btn').addEventListener('click', () => sendPlayerAction('CAST_VOTE', { vote: 'JA' }));
  $('vote-nein-btn').addEventListener('click', () => sendPlayerAction('CAST_VOTE', { vote: 'NEIN' }));

  $('player-leave-btn').addEventListener('click', () => {
    const leave = () => {
      Net.leaveRoom();
      resetToLanding();
    };
    if (lastPrivateState && lastPrivateState.phase !== Game.PHASES.LOBBY) {
      openConfirmModal({
        title: 'Leave Game Screen?',
        body: 'You can rejoin the same room later using "Rejoin Room".',
        confirmLabel: 'Leave',
        onConfirm: leave,
      });
    } else {
      leave();
    }
  });

  $('gameover-lobby-btn').addEventListener('click', () => {
    if (appMode === 'host') {
      clearPolicyAnimation();
      Game.resetToLobby();
    }
  });

  $('gameover-home-btn').addEventListener('click', () => {
    if (appMode === 'host') {
      clearHostSnapshot();
      Net.stop();
    } else {
      Net.leaveRoom();
    }
    resetToLanding();
  });

  // ---------- Boot ----------
  preloadRoleImages();
  $('name-input').value = Net.getLastName();
  updateResumeButton();
  showView('view-landing');
})();
