/* =========================================================
   Secret Hitler XL — app.js
   Propojení UI (index.html) s window.SHRules,
   window.SHNetwork a window.SHGame.
   ========================================================= */

(function () {
  'use strict';

  const HOST_SNAPSHOT_KEY = 'shxl_host_snapshot';

  const $ = (id) => document.getElementById(id);

  // Kontrola pořadí načtení skriptů
  const R = window.SHRules;
  const Net = window.SHNetwork;
  const Game = window.SHGame;

  if (!R || !Net || !Game) {
    console.error('[SHApp] Chybí některý z modulů (rules.js / network.js / game.js).');
    return;
  }

  // Stejné pravidlo úložiště jako v network.js (?dev=1 => sessionStorage pro testování více záložek)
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
      // ignore (např. plné úložiště)
    }
  }

  function loadHostSnapshot() {
    try {
      const store = getStorage();
      const raw = store?.getItem(HOST_SNAPSHOT_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !parsed.code || !parsed.snapshot) return null;
      return parsed;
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

  // ---------- Lokální stav UI ----------
  let appMode = 'landing'; // 'landing' | 'host' | 'player'
  let lastPublicState = null;
  let lastPrivateState = null;
  let lastPlayerPhase = null;
  let roleRevealed = false;
  let actionBusy = false;
  let playerDisconnected = false;

  // Stav univerzálního modálu
  let modalState = null; // { kind: 'notice' | 'confirm' | 'info', id?: string, onClose?: fn }
  let activeNoticeId = null;

  // ---------- Pomocné funkce pro DOM ----------
  function showView(viewId) {
    const views = ['view-landing', 'view-host', 'view-host-game', 'view-player', 'view-gameover'];
    for (const id of views) {
      const el = $(id);
      if (el) el.hidden = id !== viewId;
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

  function partyCssKey(party) {
    if (party === R.PARTIES.LIBERAL) return 'liberal';
    if (party === R.PARTIES.FASCIST) return 'fascist';
    if (party === R.PARTIES.COMMUNIST) return 'communist';
    return '';
  }

  function roleCardClass(priv) {
    if (!priv || !priv.role) return '';
    if (priv.wasRadicalised) return 'party-communist';
    switch (priv.role) {
      case R.ROLES.ANARCHIST: return 'party-anarchist';
      case R.ROLES.MONARCHIST: return 'party-monarchist';
      case R.ROLES.CAPITALIST: return 'party-capitalist';
      case R.ROLES.LIBERAL: return 'party-liberal';
      case R.ROLES.FASCIST:
      case R.ROLES.HITLER:
        return 'party-fascist';
      case R.ROLES.COMMUNIST: return 'party-communist';
      default: return '';
    }
  }

  function setPlayerStatus(message, isDisconnectedRetry = false) {
    const statusEl = $('player-status');
    clearNode(statusEl);
    if (!message && !isDisconnectedRetry) return;
    if (message) {
      statusEl.appendChild(document.createTextNode(message));
    }
    if (isDisconnectedRetry) {
      const retryBtn = el('button', {
        type: 'button',
        className: 'ghost',
        style: 'margin-top: 10px;',
        onClick: () => Net.reconnect(),
      }, 'Obnovit spojení');
      statusEl.appendChild(retryBtn);
    }
  }

  // ---------- Univerzální modál ----------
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

  function openConfirmModal({ title, body, confirmLabel = 'Potvrdit', cancelLabel = 'Zrušit', onConfirm }) {
    closeModal(false);
    modalState = { kind: 'confirm' };
    $('modal-title').textContent = title;
    $('modal-body').textContent = body || '';
    clearNode($('modal-content'));
    clearNode($('modal-actions'));
    $('modal-close-btn').hidden = true;

    const confirmBtn = el('button', {
      type: 'button',
      onClick: () => {
        closeModal(false);
        if (typeof onConfirm === 'function') onConfirm();
      },
    }, confirmLabel);

    const cancelBtn = el('button', {
      type: 'button',
      className: 'ghost',
      onClick: () => closeModal(false),
    }, cancelLabel);

    $('modal-actions').appendChild(confirmBtn);
    $('modal-actions').appendChild(cancelBtn);
    $('modal-backdrop').hidden = false;
  }

  function openInfoModal({ title, body, partyReveal = null, kind = 'info', id = null, closeLabel = 'Zavřít', onClose = null }) {
    closeModal(false);
    modalState = { kind, id, onClose };
    $('modal-title').textContent = title;
    $('modal-body').textContent = body || '';
    clearNode($('modal-content'));
    clearNode($('modal-actions'));

    if (partyReveal) {
      const box = el('div', {
        className: `role-card ${partyCssKey(partyReveal.party) ? 'party-' + partyCssKey(partyReveal.party) : ''}`,
      });
      box.appendChild(el('strong', {}, `${partyReveal.name}: ${partyReveal.partyLabel}`));
      $('modal-content').appendChild(box);
    }

    const closeBtn = $('modal-close-btn');
    closeBtn.textContent = closeLabel;
    closeBtn.hidden = false;
    $('modal-backdrop').hidden = false;
  }

  $('modal-close-btn').addEventListener('click', () => {
    closeModal(true);
  });

  // zavření confirm/info modálu kliknutím mimo (tajný notice vyžaduje potvrzení tlačítkem)
  $('modal-backdrop').addEventListener('click', (e) => {
    if (e.target !== $('modal-backdrop')) return;
    if (modalState && modalState.kind !== 'notice') {
      closeModal(true);
    }
  });

  // ---------- Landing (úvodní obrazovka) ----------
  function updateResumeButton() {
    const btn = $('resume-btn');
    const lastRoom = Net.getLastRoom();
    const lastPid = lastRoom ? Net.getSavedPlayerId(lastRoom) : null;
    if (lastRoom && lastPid) {
      btn.hidden = false;
      btn.dataset.mode = 'player';
      btn.dataset.code = lastRoom;
      btn.textContent = `Vrátit se do místnosti ${lastRoom}`;
      return;
    }

    const savedHost = loadHostSnapshot();
    const hasSavedPlayers = savedHost?.snapshot?.state?.players?.length > 0;
    const savedPhase = savedHost?.snapshot?.state?.phase;
    if (savedHost && hasSavedPlayers && savedPhase && savedPhase !== Game.PHASES.GAME_OVER) {
      btn.hidden = false;
      btn.dataset.mode = 'host';
      btn.dataset.code = savedHost.code;
      btn.textContent = `Obnovit hostování místnosti ${savedHost.code}`;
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
    activeNoticeId = null;
    roleRevealed = false;
    actionBusy = false;
    playerDisconnected = false;
    closeModal(false);
    setJoinBusy(false);
    $('landing-status').textContent = '';
    updateResumeButton();
    showView('view-landing');
  }

  // ---------- Renderování čipů hráčů ----------
  function renderPlayerChips(targetUl, players, options = {}) {
    clearNode(targetUl);
    for (const p of players) {
      const li = el('li', {
        className:
          'chip' +
          (p.alive === false ? ' dead' : '') +
          (p.markedForExecution ? ' marked' : ''),
      });
      li.appendChild(el('span', { className: 'dot' + (p.connected ? '' : ' off') }));
      li.appendChild(el('span', {}, p.name));

      if (options.showReady && p.isReady) {
        li.appendChild(el('span', { className: 'badge' }, 'OK'));
      }

      if (options.allowKick) {
        li.style.cursor = 'pointer';
        li.title = 'Kliknutím odebereš hráče z lobby';
        li.addEventListener('click', () => {
          openConfirmModal({
            title: 'Odebrat hráče?',
            body: `Chceš odebrat hráče ${p.name} z místnosti?`,
            confirmLabel: 'Odebrat',
            onConfirm: () => Net.removePlayer(p.id, 'Hostitel tě odebral z místnosti.'),
          });
        });
      }

      targetUl.appendChild(li);
    }
  }

  // ---------- Renderování konfigurátoru pravidel (Host lobby) ----------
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

    // Zneaktivnění neslučitelných voleb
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

  // ---------- Renderování trackerů ----------
  function renderTracker(container, slots) {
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
        slotEl.appendChild(el('div', {}, s.label || s.card));
        if (s.powerConsumed && s.powerLabel) {
          slotEl.appendChild(el('span', { className: 'badge' }, 'Síla použita'));
        }
      } else {
        slotEl.appendChild(el('div', {}, s.label || ''));
        if (s.powerConsumed && s.powerLabel) {
          slotEl.appendChild(el('span', { className: 'badge' }, 'Neaktivní'));
        }
      }
      container.appendChild(slotEl);
    }
  }

  // ---------- Renderování konce hry (sdílený pro Host i Player) ----------
  function renderGameOver(pub, isHost) {
    const go = pub.gameOver;
    if (!go) return;

    $('gameover-title').textContent = go.title || 'Konec hry';
    $('gameover-reason').textContent = go.reason || '';

    const grid = $('gameover-roles');
    clearNode(grid);
    for (const r of go.roles || []) {
      const seat = el('div', {
        className: 'seat' + (r.alive ? '' : ' dead'),
        style: r.won ? 'border-color: var(--ok);' : '',
      });
      seat.appendChild(el('div', {}, r.name));
      seat.appendChild(el('div', { className: 'badge' }, r.roleLabel));
      seat.appendChild(el('div', { className: 'badge' }, r.partyLabel));
      seat.appendChild(
        el(
          'div',
          {
            className: 'badge',
            style: r.won ? 'color: var(--ok); border-color: var(--ok);' : '',
          },
          r.won ? 'VÝHRA' : 'PROHRA'
        )
      );
      grid.appendChild(seat);
    }

    $('gameover-lobby-btn').hidden = !isHost;
    $('gameover-home-btn').textContent = isHost ? 'Zavřít místnost a na úvod' : 'Opustit hru';
    showView('view-gameover');
  }

  // ---------- Renderování HOSTITELE ----------
  function renderHost(pub) {
    if (appMode !== 'host' || !pub) return;
    lastPublicState = pub;

    if (pub.phase === Game.PHASES.GAME_OVER) {
      renderGameOver(pub, true);
      return;
    }

    if (pub.phase === Game.PHASES.LOBBY) {
      $('host-count').textContent = String(pub.players.length);
      renderPlayerChips($('host-players'), pub.players, { allowKick: true });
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

    // Běžící hra (view-host-game)
    $('game-room-code').textContent = pub.roomCode || Net.getRoomCode() || '----';
    $('game-phase-label').textContent = pub.round
      ? `Kolo ${pub.round} · ${pub.phaseLabel}`
      : pub.phaseLabel;
    $('game-deck-count').textContent = String(pub.deckCount ?? 0);
    $('game-discard-count').textContent = String(pub.discardCount ?? 0);
    $('game-announcement').textContent = pub.announcement || '';
    $('game-substatus').textContent = pub.substatus || '';

    if (pub.trackers) {
      renderTracker($('tracker-liberal'), pub.trackers.liberal);
      renderTracker($('tracker-fascist'), pub.trackers.fascist);
      const hasComm = Array.isArray(pub.trackers.communist);
      $('tracker-communist-wrap').hidden = !hasComm;
      if (hasComm) {
        renderTracker($('tracker-communist'), pub.trackers.communist);
      }
    }

    // Election tracker
    const pips = document.querySelectorAll('.election-pip');
    pips.forEach((pip) => {
      const step = Number.parseInt(pip.getAttribute('data-step'), 10);
      pip.classList.toggle('active', step <= (pub.electionTracker || 0));
    });
    $('host-election-label').textContent = `${pub.electionTracker || 0} / 3`;

    // Upozornění
    $('host-special-alerts').textContent = (pub.specialAlerts || []).join(' • ');

    // Mřížka sedadel
    const grid = $('host-player-grid');
    clearNode(grid);
    for (const p of pub.players) {
      const cls =
        'seat' +
        (p.isPresident ? ' president' : '') +
        (p.isChancellor ? ' chancellor' : '') +
        (!p.alive ? ' dead' : '');
      const seat = el('div', {
        className: cls,
        style: p.markedForExecution && p.alive ? 'box-shadow: 0 0 0 1px var(--danger);' : '',
      });

      const nameRow = el('div', { style: 'display:flex;align-items:center;justify-content:center;gap:6px;' });
      nameRow.appendChild(el('span', { className: 'dot' + (p.connected ? '' : ' off') }));
      nameRow.appendChild(el('span', {}, p.name));
      seat.appendChild(nameRow);

      if (p.isPresident) seat.appendChild(el('div', { className: 'badge' }, 'Prezident'));
      if (p.isChancellor) seat.appendChild(el('div', { className: 'badge' }, 'Kancléř'));
      if (!p.isPresident && p.isLastPresident) seat.appendChild(el('div', { className: 'badge' }, 'Min. prezident'));
      if (!p.isChancellor && p.isLastChancellor) seat.appendChild(el('div', { className: 'badge' }, 'Min. kancléř'));
      if (p.markedForExecution && p.alive) {
        seat.appendChild(el('div', { className: 'badge', style: 'color: var(--danger); border-color: var(--danger);' }, 'Terč popravy'));
      }
      if (!p.alive) seat.appendChild(el('div', { className: 'badge' }, 'Vyřazen'));
      if (pub.phase === Game.PHASES.ROLE_REVEAL) {
        seat.appendChild(
          el('div', { className: 'badge', style: p.isReady ? 'color: var(--ok);' : '' }, p.isReady ? 'Připraven' : 'Čeká')
        );
      }
      if (pub.phase === Game.PHASES.ELECTION && p.alive) {
        seat.appendChild(
          el('div', { className: 'badge', style: p.hasVoted ? 'color: var(--ok);' : '' }, p.hasVoted ? 'Hlasoval' : 'Rozmýšlí se')
        );
      }
      if (p.revealedPartyLabel) {
        seat.appendChild(el('div', { className: 'badge' }, `Odhaleno: ${p.revealedPartyLabel}`));
      }

      grid.appendChild(seat);
    }

    // Výsledek posledního hlasování
    const voteBox = $('host-vote-summary');
    const showVotePhases = [
      Game.PHASES.ELECTION_RESULT,
      Game.PHASES.LEGISLATIVE_PRESIDENT,
      Game.PHASES.LEGISLATIVE_CHANCELLOR,
      Game.PHASES.LEGISLATIVE_VETO,
      Game.PHASES.POWER_RESOLUTION,
    ];
    if (pub.lastVote && showVotePhases.includes(pub.phase)) {
      clearNode(voteBox);
      voteBox.hidden = false;
      voteBox.appendChild(
        el(
          'strong',
          {},
          `Poslední volba (${pub.lastVote.presidentName} + ${pub.lastVote.chancellorName}): ` +
            `${pub.lastVote.passed ? 'SCHVÁLENA' : 'ZAMÍTNUTA'} ` +
            `(${pub.lastVote.jaCount} JA / ${pub.lastVote.neinCount} NEIN)`
        )
      );
      const list = el('ul', { className: 'chips', style: 'margin-top: 10px;' });
      for (const v of pub.lastVote.votes || []) {
        const chip = el('li', {
          className: 'chip',
          style: v.vote === 'JA' ? 'border-color: var(--text);' : 'border-color: var(--border); opacity: 0.85;',
        }, `${v.name}: ${v.vote}`);
        list.appendChild(chip);
      }
      voteBox.appendChild(list);
    } else {
      voteBox.hidden = true;
    }

    // Historie kol
    const logUl = $('host-log');
    clearNode(logUl);
    for (const entry of pub.log || []) {
      logUl.appendChild(
        el(
          'li',
          { className: 'chip', style: 'border-radius: 10px; text-align: left;' },
          `${entry.round ? `[Kolo ${entry.round}] ` : ''}${entry.text}`
        )
      );
    }

    // Tlačítko Pokračovat / Vynutit krok
    const nextBtn = $('host-next-btn');
    if (pub.hostCanAdvance) {
      nextBtn.hidden = false;
      nextBtn.textContent = pub.hostAdvanceLabel || 'Pokračovat';
    } else {
      nextBtn.hidden = true;
    }

    showView('view-host-game');
  }

  // ---------- Renderování HRÁČE (mobil) ----------
  function sendPlayerAction(action, payload = null) {
    if (actionBusy || playerDisconnected) return;
    actionBusy = true;
    setPlayerStatus('Odesílám…');
    const ok = Net.sendAction(action, payload);
    if (!ok) {
      actionBusy = false;
    }
  }

  function renderRoleCard() {
    const priv = lastPrivateState;
    const roleBox = $('player-role');
    const revealBtn = $('player-reveal-btn');
    const knownBox = $('player-known');

    roleBox.className = 'role-card';

    if (!priv || !priv.role) {
      roleBox.textContent = 'Role bude odhalena po spuštění hry.';
      revealBtn.hidden = true;
      knownBox.hidden = true;
      return;
    }

    revealBtn.hidden = false;

    if (!roleRevealed) {
      roleBox.textContent = 'Tvoje role je skrytá.';
      knownBox.hidden = true;
      return;
    }

    const partyCls = roleCardClass(priv);
    if (partyCls) roleBox.classList.add(partyCls);

    clearNode(roleBox);
    roleBox.appendChild(el('div', { style: 'font-size: 0.85rem; color: var(--muted);' }, 'Tvoje tajná role'));
    roleBox.appendChild(el('div', { style: 'font-size: 1.5rem; font-weight: 800; margin: 4px 0;' }, priv.roleLabel || priv.role));
    roleBox.appendChild(el('div', {}, `Stranická karta: ${priv.partyLabel || priv.party}`));

    if (Array.isArray(priv.knownPlayers) && priv.knownPlayers.length > 0) {
      clearNode(knownBox);
      knownBox.hidden = false;
      knownBox.appendChild(el('strong', {}, 'Známí hráči:'));
      const list = el('ul', { className: 'chips', style: 'margin-top: 10px;' });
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

    // 1) Hlasování JA! / NEIN
    if (action.kind === 'VOTE') {
      voteRow.hidden = false;
      $('vote-ja-btn').disabled = actionBusy || playerDisconnected;
      $('vote-nein-btn').disabled = actionBusy || playerDisconnected;
      return;
    }

    // 2) Výběr hráče (nominace / síly / komunistická volba)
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
            } else {
              const isExecution = String(action.title || '').toLowerCase().includes('poprav');
              if (isExecution) {
                openConfirmModal({
                  title: 'Potvrdit popravu',
                  body: `Opravdu chceš popravit hráče ${t.name}?`,
                  confirmLabel: 'Popravit',
                  onConfirm: () => sendPlayerAction('SUBMIT_POWER_TARGET', { targetId: t.id }),
                });
              } else {
                sendPlayerAction('SUBMIT_POWER_TARGET', { targetId: t.id });
              }
            }
          },
        });
        btn.appendChild(el('div', {}, t.name));
        if (action.kind === 'COMMUNIST_VOTE' && Array.isArray(t.votesFrom) && t.votesFrom.length > 0) {
          btn.appendChild(el('div', { className: 'badge' }, `Hlasy: ${t.votesFrom.join(', ')}`));
        }
        targetGrid.appendChild(btn);
      }
      return;
    }

    // 3) Legislativní tah prezidenta (zahodit 1 ze 3 nebo zahrát Article 48)
    if (action.kind === 'PRES_LEGISLATIVE') {
      policyHand.hidden = false;
      const a48Cards = [];
      for (const c of action.cards || []) {
        if (c.canPlayEmergency) a48Cards.push(c);
        const cardBtn = el('button', {
          type: 'button',
          className: `policy-card ${c.cssClass || ''}`,
          style: 'margin-top: 0;',
          disabled: actionBusy || playerDisconnected,
          onClick: () => {
            openConfirmModal({
              title: 'Zahodit kartu?',
              body: `Zahodit kartu „${c.label}“ a zbývající 2 předat kancléři?`,
              confirmLabel: 'Zahodit kartu',
              onConfirm: () => sendPlayerAction('PRESIDENT_DISCARD', { cardId: c.id }),
            });
          },
        }, c.label);
        policyHand.appendChild(cardBtn);
      }

      if (a48Cards.length > 0) {
        extraEl.hidden = false;
        for (const c of a48Cards) {
          extraEl.appendChild(
            el('button', {
              type: 'button',
              className: 'ghost',
              disabled: actionBusy || playerDisconnected,
              onClick: () => {
                openConfirmModal({
                  title: 'Aktivovat Article 48?',
                  body: 'Všechny ostatní karty se zahodí a okamžitě aktivuješ nouzovou pravomoc prezidenta.',
                  confirmLabel: 'Aktivovat Article 48',
                  onConfirm: () => sendPlayerAction('PRESIDENT_PLAY_EMERGENCY', { cardId: c.id }),
                });
              },
            }, `Aktivovat ${c.label} (zruší tah)`)
          );
        }
      }
      return;
    }

    // 4) Legislativní tah kancléře (vyložit 1 ze 2 nebo navrhnout veto)
    if (action.kind === 'CHANC_LEGISLATIVE') {
      policyHand.hidden = false;
      for (const c of action.cards || []) {
        const cardBtn = el('button', {
          type: 'button',
          className: `policy-card ${c.cssClass || ''}`,
          style: 'margin-top: 0;',
          disabled: actionBusy || playerDisconnected,
          onClick: () => {
            openConfirmModal({
              title: c.isEmergency ? 'Aktivovat Emergency Power?' : 'Vyložit politiku?',
              body: c.isEmergency
                ? `Okamžitě aktivovat kartu „${c.label}“?`
                : `Vyložit politiku „${c.label}“ na tracker?`,
              confirmLabel: 'Potvrdit',
              onConfirm: () => sendPlayerAction('CHANCELLOR_ENACT', { cardId: c.id }),
            });
          },
        }, c.label);
        policyHand.appendChild(cardBtn);
      }

      if (action.canProposeVeto) {
        extraEl.hidden = false;
        extraEl.appendChild(
          el('button', {
            type: 'button',
            className: 'ghost',
            disabled: actionBusy || playerDisconnected,
            onClick: () => sendPlayerAction('CHANCELLOR_PROPOSE_VETO'),
          }, 'Navrhnout VETO')
        );
      }
      return;
    }

    // 5) Rozhodnutí prezidenta o vetu
    if (action.kind === 'PRES_VETO') {
      extraEl.hidden = false;
      extraEl.appendChild(
        el('button', {
          type: 'button',
          className: 'primary-green',
          disabled: actionBusy || playerDisconnected,
          onClick: () => sendPlayerAction('PRESIDENT_VETO_RESPONSE', { accept: true }),
        }, 'Přijmout VETO (zahodit obě karty)')
      );
      extraEl.appendChild(
        el('button', {
          type: 'button',
          className: 'ghost',
          disabled: actionBusy || playerDisconnected,
          onClick: () => sendPlayerAction('PRESIDENT_VETO_RESPONSE', { accept: false }),
        }, 'Zamítnout VETO (kancléř musí vybrat)')
      );
      return;
    }

    // 6) Propaganda (ukáže vrchní kartu + ponechat/zahodit)
    if (action.kind === 'PROPAGANDA') {
      if (Array.isArray(action.peekCards) && action.peekCards.length > 0) {
        policyHand.hidden = false;
        for (const c of action.peekCards) {
          policyHand.appendChild(
            el('div', { className: `policy-card ${c.cssClass || ''}`, style: 'cursor: default;' }, c.label)
          );
        }
      }
      extraEl.hidden = false;
      extraEl.appendChild(
        el('button', {
          type: 'button',
          className: 'primary-blue',
          disabled: actionBusy || playerDisconnected,
          onClick: () => sendPlayerAction('SUBMIT_PROPAGANDA', { decision: 'KEEP' }),
        }, 'Ponechat kartu nahoře')
      );
      extraEl.appendChild(
        el('button', {
          type: 'button',
          className: 'ghost',
          disabled: actionBusy || playerDisconnected,
          onClick: () => sendPlayerAction('SUBMIT_PROPAGANDA', { decision: 'DISCARD' }),
        }, 'Zahodit kartu')
      );
      return;
    }

    // 7) Sociálně demokratická politika (výběr trackeru k odebrání karty)
    if (action.kind === 'SOC_DEM') {
      extraEl.hidden = false;
      extraEl.appendChild(
        el('button', {
          type: 'button',
          disabled: actionBusy || playerDisconnected,
          onClick: () => sendPlayerAction('SUBMIT_SOC_DEM_CHOICE', { tracker: 'FASCIST' }),
        }, 'Odebrat fašistickou politiku')
      );
      extraEl.appendChild(
        el('button', {
          type: 'button',
          className: 'ghost',
          disabled: actionBusy || playerDisconnected,
          onClick: () => sendPlayerAction('SUBMIT_SOC_DEM_CHOICE', { tracker: 'COMMUNIST' }),
        }, 'Odebrat komunistickou politiku')
      );
      return;
    }

    // 8) ROLE_REVEAL_WAIT a INFO_ACK (Policy Peek, Confession, Congress)
    if (action.kind === 'ROLE_REVEAL_WAIT' || action.kind === 'INFO_ACK') {
      if (Array.isArray(action.peekCards) && action.peekCards.length > 0) {
        policyHand.hidden = false;
        for (const c of action.peekCards) {
          policyHand.appendChild(
            el('div', { className: `policy-card ${c.cssClass || ''}`, style: 'cursor: default;' }, c.label)
          );
        }
      }
      if (action.revealParty) {
        extraEl.hidden = false;
        const pCls = partyCssKey(action.revealParty.party);
        extraEl.appendChild(
          el(
            'div',
            { className: `role-card ${pCls ? 'party-' + pCls : ''}` },
            `${action.revealParty.name}: ${action.revealParty.partyLabel}`
          )
        );
      }
      if (action.ackLabel) {
        extraEl.hidden = false;
        extraEl.appendChild(
          el('button', {
            type: 'button',
            className: 'primary-green',
            disabled: actionBusy || playerDisconnected,
            onClick: () => {
              if (action.kind === 'ROLE_REVEAL_WAIT') sendPlayerAction('READY');
              else sendPlayerAction('ACK_POWER');
            },
          }, action.ackLabel)
        );
      }
    }
  }

  function renderPlayerPrivate(priv) {
    if (appMode !== 'player' || !priv) return;

    // Pokud se změnila fáze, zavři případný zastaralý confirm modál
    if (lastPlayerPhase && lastPlayerPhase !== priv.phase && modalState?.kind === 'confirm') {
      closeModal(false);
    }
    lastPlayerPhase = priv.phase;
    lastPrivateState = priv;
    actionBusy = false;

    $('player-self-name').textContent = priv.name || Net.getPlayerName() || 'Hráč';
    $('player-alive-badge').textContent = priv.alive ? 'Naživu' : 'Vyřazen';
    $('player-alive-badge').style.color = priv.alive ? 'var(--ok)' : 'var(--danger)';

    const phaseLabel = Game.PHASE_LABELS[priv.phase] || priv.phase || '';
    $('player-phase-info').textContent =
      priv.phase === Game.PHASES.LOBBY
        ? 'Čekáš, až hostitel spustí hru…'
        : phaseLabel;

    if (!playerDisconnected) {
      setPlayerStatus('');
    }

    renderRoleCard();
    renderPlayerAction(priv);

    // Tajná upozornění z game.js (Bugging, Radicalisation, Investigate, Impeachment, Congress)
    if (priv.notice && priv.notice.id !== activeNoticeId) {
      activeNoticeId = priv.notice.id;
      openInfoModal({
        title: priv.notice.title || 'Tajná zpráva',
        body: priv.notice.body || '',
        partyReveal: priv.notice.partyReveal || null,
        kind: 'notice',
        id: priv.notice.id,
        closeLabel: 'Rozumím, zavřít',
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
    renderPlayerChips($('player-list'), pub.players || []);

    if (pub.phase === Game.PHASES.GAME_OVER && pub.gameOver) {
      renderGameOver(pub, false);
    } else if ($('view-player').hidden) {
      showView('view-player');
    }
  }

  // ---------- Ochrana role tlačítkem "Podrž pro zobrazení role" ----------
  const revealBtn = $('player-reveal-btn');
  revealBtn.style.touchAction = 'none';
  revealBtn.addEventListener('contextmenu', (e) => e.preventDefault());

  function setRoleReveal(show) {
    if (roleRevealed === show) return;
    roleRevealed = show;
    renderRoleCard();
  }

  revealBtn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    try { revealBtn.setPointerCapture?.(e.pointerId); } catch { /* ignore */ }
    setRoleReveal(true);
  });
  revealBtn.addEventListener('pointerup', () => setRoleReveal(false));
  revealBtn.addEventListener('pointercancel', () => setRoleReveal(false));
  revealBtn.addEventListener('pointerleave', () => setRoleReveal(false));
  window.addEventListener('blur', () => setRoleReveal(false));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') setRoleReveal(false);
  });

  // ---------- Propojení Game <-> Network ----------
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
      Net.broadcastEvent(name, data);
      if (name === 'notice' && data) {
        openInfoModal({
          title: data.title || 'Oznámení',
          body: data.body || '',
          kind: 'info',
          closeLabel: 'OK',
        });
      }
    },
    onChange: (snapshot) => {
      if (appMode === 'host') saveHostSnapshot(snapshot);
    },
  });

  // Události od sítě (Host)
  Net.on('host:status', ({ message }) => {
    if (appMode !== 'host') return;
    $('host-status').textContent = message || '';
  });

  Net.on('host:ready', ({ code, domain }) => {
    if (appMode !== 'host') return;
    $('host-domain').textContent = domain || window.location.host || 'tvojehra.pages.dev';
    $('host-code').textContent = code || '----';
    $('game-room-code').textContent = code || '----';
    $('host-status').textContent = '';
    saveHostSnapshot(Game.saveSnapshot());
    renderHost(Game.getPublicState());
  });

  Net.on('host:error', ({ message }) => {
    if (appMode !== 'host') return;
    $('host-status').textContent = message || 'Chyba při vytváření místnosti.';
  });

  Net.on('host:player-join', ({ playerId, name }) => {
    if (appMode !== 'host') return;
    Game.addOrReconnectPlayer(playerId, name);
  });

  Net.on('host:player-disconnect', ({ playerId }) => {
    if (appMode !== 'host') return;
    Game.setPlayerConnected(playerId, false);
  });

  Net.on('host:player-removed', ({ playerId }) => {
    if (appMode !== 'host') return;
    Game.removePlayer(playerId);
  });

  Net.on('host:action', ({ playerId, action, payload }) => {
    if (appMode !== 'host') return;
    const result = Game.handleAction(playerId, action, payload);
    if (result && result.ok === false) {
      Net.sendEvent(playerId, 'action-error', { message: result.error || 'Akce se nepovedla.' });
    }
  });

  // Události od sítě (Hráč)
  Net.on('player:connecting', ({ message }) => {
    if (appMode !== 'player') return;
    setJoinBusy(true);
    $('landing-status').textContent = message || 'Připojuji se…';
    if (!$('view-player').hidden) {
      $('player-conn').textContent = 'Připojuji…';
      setPlayerStatus(message || 'Připojuji se…');
    }
  });

  Net.on('player:joined', ({ code, name }) => {
    if (appMode !== 'player') return;
    setJoinBusy(false);
    playerDisconnected = false;
    $('landing-status').textContent = '';
    $('player-room').textContent = code || '----';
    $('player-self-name').textContent = name || 'Hráč';
    $('player-conn').textContent = 'Připojeno';
    $('player-conn').style.color = 'var(--ok)';
    setPlayerStatus('');
    showView('view-player');
  });

  Net.on('player:reconnecting', ({ message }) => {
    if (appMode !== 'player') return;
    playerDisconnected = true;
    $('player-conn').textContent = 'Obnovuji…';
    $('player-conn').style.color = 'var(--warn)';
    setPlayerStatus(message || 'Obnovuji spojení…');
  });

  Net.on('player:disconnected', ({ message, canRetry }) => {
    if (appMode !== 'player') return;
    playerDisconnected = true;
    actionBusy = false;
    $('player-conn').textContent = 'Odpojeno';
    $('player-conn').style.color = 'var(--danger)';
    setPlayerStatus(message || 'Odpojeno.', Boolean(canRetry));
    if (lastPrivateState) renderPlayerAction(lastPrivateState);
  });

  Net.on('player:error', ({ message }) => {
    if (appMode !== 'player') return;
    actionBusy = false;
    setJoinBusy(false);
    if (!$('view-landing').hidden) {
      $('landing-status').textContent = message || 'Chyba spojení.';
    } else {
      setPlayerStatus(message || 'Chyba spojení.', true);
    }
  });

  Net.on('player:kicked', ({ message }) => {
    resetToLanding();
    $('landing-status').textContent = message || 'Byl jsi odebrán z místnosti.';
  });

  Net.on('player:public-state', (pub) => {
    renderPlayerPublic(pub);
  });

  Net.on('player:private-state', (priv) => {
    renderPlayerPrivate(priv);
  });

  Net.on('player:event', ({ name, data }) => {
    if (appMode !== 'player') return;
    if (name === 'action-error') {
      actionBusy = false;
      setPlayerStatus(data?.message || 'Neplatná akce.');
      if (lastPrivateState) renderPlayerAction(lastPrivateState);
    } else if (name === 'notice' && data) {
      // Veřejné oznámení zobraz jen pokud právě nevisí důležitější tajný notice
      if (modalState?.kind !== 'notice') {
        openInfoModal({
          title: data.title || 'Oznámení',
          body: data.body || '',
          kind: 'info',
          closeLabel: 'OK',
        });
      }
    }
  });

  // ---------- Ovládací prvky UI ----------
  $('code-input').addEventListener('input', (e) => {
    e.target.value = Net.normalizeCode(e.target.value);
  });

  $('join-form').addEventListener('submit', (e) => {
    e.preventDefault();
    appMode = 'player';
    playerDisconnected = false;
    activeNoticeId = null;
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
      Game.loadSnapshot(saved.snapshot);
      $('host-code').textContent = saved.code;
      $('host-domain').textContent = window.location.host || 'tvojehra.pages.dev';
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
    Net.joinRoom(code, $('name-input').value);
  });

  $('host-btn').addEventListener('click', () => {
    clearHostSnapshot();
    appMode = 'host';
    Game.resetToLobby();
    // Odstraní případné staré hráče z předchozí místnosti
    const snapshot = Game.saveSnapshot();
    snapshot.state.players = [];
    Game.loadSnapshot(snapshot);
    $('host-code').textContent = '....';
    $('host-domain').textContent = window.location.host || 'tvojehra.pages.dev';
    showView('view-host');
    Net.startHost({
      canAcceptNewPlayer: (info) => Game.canAcceptJoin(info),
    });
  });

  // Konfigurátor pravidel
  $('cfg-preset').addEventListener('change', (e) => {
    if (appMode !== 'host') return;
    const val = e.target.value;
    if (val === 'custom') {
      Game.setConfig({ preset: 'custom' });
    } else {
      Game.setPreset(val);
    }
  });

  const cfgInputs = [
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
  ];
  for (const id of cfgInputs) {
    $(id).addEventListener('change', applyConfigFromUi);
  }

  $('host-start-btn').addEventListener('click', () => {
    if (appMode !== 'host') return;
    const res = Game.startGame();
    if (!res.ok) {
      $('host-status').textContent = res.error || 'Hru se nepodařilo spustit.';
    } else {
      $('host-status').textContent = '';
    }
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
        title: 'Zrušit místnost?',
        body: `V místnosti už jsou připojení hráči (${count}). Opravdu ji chceš zavřít?`,
        confirmLabel: 'Zrušit místnost',
        onConfirm: finish,
      });
    } else {
      finish();
    }
  });

  $('host-next-btn').addEventListener('click', () => {
    if (appMode !== 'host') return;
    Game.advanceFromHost();
  });

  $('host-end-btn').addEventListener('click', () => {
    if (appMode !== 'host') return;
    openConfirmModal({
      title: 'Ukončit rozehranou hru?',
      body: 'Všichni hráči zůstanou připojení a vrátíte se zpět do lobby.',
      confirmLabel: 'Vrátit do lobby',
      onConfirm: () => Game.resetToLobby(),
    });
  });

  // Hráčská tlačítka
  $('vote-ja-btn').addEventListener('click', () => {
    sendPlayerAction('CAST_VOTE', { vote: 'JA' });
  });
  $('vote-nein-btn').addEventListener('click', () => {
    sendPlayerAction('CAST_VOTE', { vote: 'NEIN' });
  });

  $('player-leave-btn').addEventListener('click', () => {
    const leave = () => {
      Net.leaveRoom();
      resetToLanding();
    };
    if (lastPrivateState && lastPrivateState.phase !== Game.PHASES.LOBBY) {
      openConfirmModal({
        title: 'Opustit obrazovku hry?',
        body: 'Později se můžeš do stejné místnosti vrátit tlačítkem „Vrátit se do místnosti“.',
        confirmLabel: 'Opustit',
        onConfirm: leave,
      });
    } else {
      leave();
    }
  });

  // Konec hry
  $('gameover-lobby-btn').addEventListener('click', () => {
    if (appMode === 'host') Game.resetToLobby();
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

  // ---------- Start aplikace ----------
  $('name-input').value = Net.getLastName();
  updateResumeButton();
  showView('view-landing');
})();
