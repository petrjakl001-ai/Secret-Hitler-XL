/* =========================================================
   Secret Hitler XL — game.js
   Authoritative state machine running on the host device.
   Uses window.SHRules and integrates with window.SHNetwork.
   Hands-free TV flow: auto-advances after votes, Confession
   & Congress, and broadcasts policy-enacted for folder anim.
   Exports window.SHGame (and module.exports).
   ========================================================= */

(function (global) {
  'use strict';

  const PHASES = Object.freeze({
    LOBBY: 'LOBBY',
    ROLE_REVEAL: 'ROLE_REVEAL',
    NOMINATION: 'NOMINATION',
    ELECTION: 'ELECTION',
    ELECTION_RESULT: 'ELECTION_RESULT',
    LEGISLATIVE_PRESIDENT: 'LEGISLATIVE_PRESIDENT',
    LEGISLATIVE_CHANCELLOR: 'LEGISLATIVE_CHANCELLOR',
    LEGISLATIVE_VETO: 'LEGISLATIVE_VETO',
    POWER_RESOLUTION: 'POWER_RESOLUTION',
    GAME_OVER: 'GAME_OVER',
  });

  const PHASE_LABELS = Object.freeze({
    LOBBY: 'Lobby',
    ROLE_REVEAL: 'Role Reveal',
    NOMINATION: 'Nomination',
    ELECTION: 'Election',
    ELECTION_RESULT: 'Election Result',
    LEGISLATIVE_PRESIDENT: 'President Turn',
    LEGISLATIVE_CHANCELLOR: 'Chancellor Turn',
    LEGISLATIVE_VETO: 'Veto Proposal',
    POWER_RESOLUTION: 'Executive Power',
    GAME_OVER: 'Game Over',
  });

  function rules() {
    if (!global.SHRules) {
      throw new Error('SHRules is not loaded — check script order (rules.js before game.js).');
    }
    return global.SHRules;
  }

  function policyCssClass(type) {
    const R = rules();
    switch (type) {
      case R.POLICIES.LIBERAL: return 'liberal';
      case R.POLICIES.FASCIST: return 'fascist';
      case R.POLICIES.COMMUNIST: return 'communist';
      case R.POLICIES.ANARCHIST: return 'anarchist';
      case R.POLICIES.ANTI_COMMUNIST: return 'anti-communist';
      case R.POLICIES.ANTI_FASCIST: return 'anti-fascist';
      case R.POLICIES.SOCIAL_DEMOCRATIC: return 'social-democratic';
      case R.POLICIES.ARTICLE_48:
      case R.POLICIES.ENABLING_ACT:
        return 'emergency';
      default: return '';
    }
  }

  function serializeCard(card) {
    const R = rules();
    return {
      id: card.id,
      type: card.type,
      label: R.POLICY_LABELS[card.type] || card.type,
      cssClass: policyCssClass(card.type),
      isEmergency: card.type === R.POLICIES.ARTICLE_48 || card.type === R.POLICIES.ENABLING_ACT,
    };
  }

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  // ---------- Callbacks wired by app.js ----------
  let callbacks = {
    onSync: null,           // (publicState, getPrivateState) => void
    onEvent: null,          // (playerId, name, data) => void
    onBroadcastEvent: null, // (name, data) => void
    onChange: null,         // (snapshot) => void (for localStorage backup)
    getRoomCode: () => '',
  };

  let logSeq = 1;
  let noticeSeq = 1;
  let delayedTimer = null;

  function clearDelayedTimer() {
    if (delayedTimer) {
      clearTimeout(delayedTimer);
      delayedTimer = null;
    }
  }

  // ---------- Default Empty State ----------
  function createEmptyState() {
    return {
      phase: PHASES.LOBBY,
      round: 0,
      config: rules().createDefaultConfig(),
      players: [],
      trackers: null,
      deck: [],
      discard: [],
      removedEmergencyCount: 0,
      unusedArticle48Powers: [],
      unusedEnablingActPowers: [],
      electionTracker: 0,
      presidentIndex: 0,
      specialElectionReturnFromIndex: null,
      chancellorId: null,
      lastPresidentId: null,
      lastChancellorId: null,
      vetoRejectedThisRound: false,
      votes: {},                 // playerId -> 'JA' | 'NEIN'
      lastVote: null,
      presidentHand: [],
      chancellorHand: [],
      lastDiscardedByPresident: null,
      hitlerBecameChancellorAfter3F: false,
      activePower: null,
      pendingEffects: [],
      publicReveals: [],
      enactedSeq: 0,
      lastEnacted: null,
      initialRoleCounts: null,
      announcement: 'Waiting for players in lobby...',
      substatus: '',
      log: [],
      gameOver: null,
      readyIds: [],
      investigatedIds: [],
    };
  }

  let state = createEmptyState();

  // ---------- Query Helpers ----------
  function getPlayer(playerId) {
    return state.players.find((p) => p.id === playerId) || null;
  }

  function getAlivePlayers() {
    return state.players.filter((p) => p.alive);
  }

  function getPresident() {
    return state.players[state.presidentIndex] || null;
  }

  function getChancellor() {
    return state.chancellorId ? getPlayer(state.chancellorId) : null;
  }

  function countFilled(tracker) {
    if (!Array.isArray(tracker)) return 0;
    return tracker.reduce((sum, s) => sum + (s.card ? 1 : 0), 0);
  }

  function countCardsOfType(tracker, type) {
    if (!Array.isArray(tracker)) return 0;
    return tracker.reduce((sum, s) => sum + (s.card === type ? 1 : 0), 0);
  }

  function getUnenactedCounts() {
    const R = rules();
    const counts = {
      LIBERAL: 0,
      FASCIST: 0,
      COMMUNIST: 0,
      ANARCHIST: 0,
      EMERGENCY: 0,
    };
    const pool = [
      ...state.deck,
      ...state.discard,
      ...state.presidentHand,
      ...state.chancellorHand,
    ];
    for (const c of pool) {
      if (c.type === R.POLICIES.LIBERAL || c.type === R.POLICIES.SOCIAL_DEMOCRATIC) counts.LIBERAL++;
      else if (c.type === R.POLICIES.FASCIST || c.type === R.POLICIES.ANTI_COMMUNIST) counts.FASCIST++;
      else if (c.type === R.POLICIES.COMMUNIST || c.type === R.POLICIES.ANTI_FASCIST) counts.COMMUNIST++;
      else if (c.type === R.POLICIES.ANARCHIST) counts.ANARCHIST++;
      else if (c.type === R.POLICIES.ARTICLE_48 || c.type === R.POLICIES.ENABLING_ACT) counts.EMERGENCY++;
    }
    return counts;
  }

  function recordEnactedPolicy(type, viaElectionTracker) {
    const R = rules();
    state.enactedSeq += 1;
    const entry = {
      seq: state.enactedSeq,
      type,
      label: R.POLICY_LABELS[type] || type,
      cssClass: policyCssClass(type),
      viaElectionTracker: Boolean(viaElectionTracker),
      isEmergency: type === R.POLICIES.ARTICLE_48 || type === R.POLICIES.ENABLING_ACT,
    };
    state.lastEnacted = entry;
    if (typeof callbacks.onBroadcastEvent === 'function') {
      callbacks.onBroadcastEvent('policy-enacted', entry);
    }
  }

  function isTrackerFull(tracker) {
    return Array.isArray(tracker) && tracker.length > 0 && countFilled(tracker) >= tracker.length;
  }

  function findNextEmptySlot(tracker) {
    if (!Array.isArray(tracker)) return null;
    return tracker.find((s) => s.card === null) || null;
  }

  function findLastFilledSlot(tracker) {
    if (!Array.isArray(tracker)) return null;
    for (let i = tracker.length - 1; i >= 0; i--) {
      if (tracker[i].card !== null) return tracker[i];
    }
    return null;
  }

  function findNextAliveIndex(fromIndex) {
    const n = state.players.length;
    if (n === 0) return 0;
    for (let step = 1; step <= n; step++) {
      const idx = (fromIndex + step) % n;
      if (state.players[idx].alive) return idx;
    }
    return fromIndex;
  }

  function addLog(text) {
    state.log.unshift({
      id: `log_${logSeq++}`,
      round: state.round,
      text,
    });
    if (state.log.length > 60) state.log.length = 60;
  }

  function addKnownPlayer(viewer, target, roleLabel, note = '') {
    if (!viewer || !target || viewer.id === target.id) return;
    const R = rules();
    if (!Array.isArray(viewer.knownPlayers)) viewer.knownPlayers = [];
    const entry = {
      targetId: target.id,
      name: target.name,
      party: target.party,
      partyLabel: R.PARTY_LABELS[target.party] || target.party,
      roleLabel,
      note,
    };
    const idx = viewer.knownPlayers.findIndex((k) => k.targetId === target.id);
    if (idx >= 0) viewer.knownPlayers[idx] = entry;
    else viewer.knownPlayers.push(entry);
  }

  function pushNotice(player, title, body, partyReveal = null) {
    if (!player) return;
    if (!Array.isArray(player.notices)) player.notices = [];
    player.notices.push({
      id: `ntc_${noticeSeq++}`,
      title,
      body,
      partyReveal,
    });
  }

  function emitSync() {
    if (typeof callbacks.onSync === 'function') {
      callbacks.onSync(getPublicState(), (pid) => getPrivateState(pid));
    }
    if (typeof callbacks.onChange === 'function') {
      callbacks.onChange(saveSnapshot());
    }
  }

  function ensureDeckSize(needed) {
    const R = rules();
    if (state.deck.length >= needed) return;
    if (state.discard.length === 0) return;
    state.deck = R.shuffle(state.deck.concat(state.discard));
    state.discard = [];
    addLog('Policy deck reshuffled from the discard pile.');
  }

  function drawCards(count) {
    ensureDeckSize(count);
    const drawn = [];
    while (drawn.length < count && state.deck.length > 0) {
      drawn.push(state.deck.shift());
    }
    return drawn;
  }

  function getEligibleChancellors() {
    const pres = getPresident();
    const alive = getAlivePlayers();
    const aliveCount = alive.length;

    const filterEligible = (checkPrevPres, checkPrevChanc) =>
      alive.filter((p) => {
        if (pres && p.id === pres.id) return false;
        if (checkPrevChanc && state.lastChancellorId && p.id === state.lastChancellorId) return false;
        if (checkPrevPres && aliveCount > 5 && state.lastPresidentId && p.id === state.lastPresidentId) return false;
        return true;
      });

    let candidates = filterEligible(true, true);
    if (candidates.length === 0) candidates = filterEligible(false, true);
    if (candidates.length === 0) candidates = filterEligible(false, false);
    return candidates;
  }

  function isCommunistVoter(player) {
    const R = rules();
    return Boolean(player && player.alive && player.party === R.PARTIES.COMMUNIST);
  }

  function getAliveCommunists() {
    return state.players.filter(isCommunistVoter);
  }

  function getRoleDisplayLabelForOwner(player) {
    const R = rules();
    if (player.wasRadicalised) {
      return `Communist (formerly ${R.ROLE_LABELS[player.role] || player.role})`;
    }
    return R.ROLE_LABELS[player.role] || player.role;
  }

  function getRoleImageForPlayer(player) {
    const R = rules();
    const key = player.wasRadicalised ? R.ROLES.COMMUNIST : player.role;
    return R.ROLE_IMAGES[key] || null;
  }

  function getSpecialAlerts() {
    const alerts = [];
    const marked = state.players.filter((p) => p.alive && p.markedForExecution);
    if (marked.length > 0) {
      const fCount = countFilled(state.trackers?.fascist);
      alerts.push(
        `Marked for Execution (triggers at 3 Fascist, now ${fCount}/3): ${marked.map((p) => p.name).join(', ')}`
      );
    }
    if (state.trackers && countFilled(state.trackers.fascist) >= state.trackers.vetoAfterFascist) {
      alerts.push('Veto Power is unlocked.');
    }
    if (state.trackers && countFilled(state.trackers.fascist) >= 3) {
      alerts.push('Danger: electing Hitler as Chancellor wins the game for Fascists!');
    }
    return alerts;
  }

  // ---------- Win Conditions ----------
  function computePlayerWon(player, winners) {
    const R = rules();
    const isWithCommAnarchist =
      state.config.anarchist === 'with-communists' && player.role === R.ROLES.ANARCHIST;

    if (isWithCommAnarchist) return winners.includes(R.ROLES.ANARCHIST);
    if (player.role === R.ROLES.CAPITALIST) return winners.includes(R.ROLES.CAPITALIST);
    if (player.role === R.ROLES.HITLER) return winners.includes(R.PARTIES.FASCIST);
    if (player.wasRadicalised) return winners.includes(R.PARTIES.COMMUNIST);
    if (player.role === R.ROLES.MONARCHIST) return winners.includes(R.ROLES.MONARCHIST);
    if (player.role === R.ROLES.ANARCHIST) return winners.includes(R.ROLES.ANARCHIST);
    return winners.includes(player.party);
  }

  function finishGame(winners, title, reason) {
    const R = rules();
    clearDelayedTimer();
    state.phase = PHASES.GAME_OVER;
    state.activePower = null;
    state.pendingEffects = [];
    state.announcement = title;
    state.substatus = reason;
    addLog(`GAME OVER: ${title} (${reason})`);

    const labelMap = {
      LIBERAL: 'Liberals',
      FASCIST: 'Fascists',
      COMMUNIST: 'Communists',
      ANARCHIST: 'Anarchist',
      MONARCHIST: 'Monarchist',
      CAPITALIST: 'Capitalist',
    };

    const rolesReveal = state.players.map((p) => ({
      id: p.id,
      name: p.name,
      role: p.role,
      roleImage: getRoleImageForPlayer(p),
      roleLabel: getRoleDisplayLabelForOwner(p),
      party: p.party,
      partyLabel: R.PARTY_LABELS[p.party] || p.party,
      wasRadicalised: Boolean(p.wasRadicalised),
      alive: p.alive,
      won: computePlayerWon(p, winners),
    }));

    state.gameOver = {
      title,
      reason,
      winners,
      winningLabels: winners.map((w) => labelMap[w] || w),
      roles: rolesReveal,
    };

    emitSync();
    return true;
  }

  function checkWinConditions(context = {}) {
    const R = rules();

    // 1) Hitler assassinated
    if (context.hitlerAssassinated) {
      const winners = [R.PARTIES.LIBERAL];
      if (state.config.communists) winners.push(R.PARTIES.COMMUNIST);
      if (state.config.anarchist === 'with-communists') winners.push(R.ROLES.ANARCHIST);
      return finishGame(
        winners,
        state.config.communists ? 'Liberals & Communists Win!' : 'Liberals Win!',
        'Hitler was assassinated.' + (state.config.monarchist ? ' The Monarchist loses.' : '')
      );
    }

    // 2) Hitler elected Chancellor after 3+ Fascist policies
    if (context.hitlerElectedChancellor) {
      const winners = [R.PARTIES.FASCIST];
      if (state.config.capitalist) winners.push(R.ROLES.CAPITALIST);
      return finishGame(
        winners,
        'Fascists Win!',
        'Hitler was elected Chancellor after 3+ Fascist policies.' +
          (state.config.monarchist ? ' The Monarchist loses.' : '')
      );
    }

    // 3) Anarchist (without Communists) wins via Election Tracker top-deck
    if (context.anarchistElectionWin) {
      return finishGame(
        [R.ROLES.ANARCHIST],
        'Anarchist Wins!',
        'An Anarchist policy was enacted via the Election Tracker.'
      );
    }

    // 4) Full Liberal track
    if (isTrackerFull(state.trackers?.liberal)) {
      const winners = [R.PARTIES.LIBERAL];
      if (state.config.capitalist) winners.push(R.ROLES.CAPITALIST);
      return finishGame(
        winners,
        'Liberals Win!',
        'The Liberal policy track is full.'
      );
    }

    // 5) Full Fascist track
    if (isTrackerFull(state.trackers?.fascist)) {
      const winners = [R.PARTIES.FASCIST];
      if (state.config.capitalist) winners.push(R.ROLES.CAPITALIST);
      if (state.config.monarchist && !state.hitlerBecameChancellorAfter3F) {
        winners.push(R.ROLES.MONARCHIST);
      }
      return finishGame(
        winners,
        winners.includes(R.ROLES.MONARCHIST)
          ? 'Fascists & Monarchist Win!'
          : 'Fascists Win!',
        'The Fascist policy track is full.'
      );
    }

    // 6) Full Communist track
    if (state.trackers?.communist && isTrackerFull(state.trackers.communist)) {
      const winners = [R.PARTIES.COMMUNIST];
      const anarchCards = countCardsOfType(state.trackers.communist, R.POLICIES.ANARCHIST);
      if (state.config.anarchist === 'with-communists' && anarchCards >= 2) {
        winners.push(R.ROLES.ANARCHIST);
      }
      return finishGame(
        winners,
        winners.includes(R.ROLES.ANARCHIST)
          ? 'Communists & Anarchist Win!'
          : 'Communists Win!',
        winners.includes(R.ROLES.ANARCHIST)
          ? 'The Communist track is full with at least 2 Anarchist policies.'
          : 'The Communist policy track is full.'
      );
    }

    return false;
  }

  // ---------- Round Transitions ----------
  function startNextNomination(customPresidentIndex = null) {
    if (state.phase === PHASES.GAME_OVER) return;
    if (customPresidentIndex !== null) {
      state.presidentIndex = customPresidentIndex;
    } else if (state.specialElectionReturnFromIndex !== null) {
      const resumeIdx = findNextAliveIndex(state.specialElectionReturnFromIndex);
      state.specialElectionReturnFromIndex = null;
      state.presidentIndex = resumeIdx;
    } else {
      state.presidentIndex = findNextAliveIndex(state.presidentIndex);
    }

    state.round += 1;
    state.chancellorId = null;
    state.votes = {};
    state.presidentHand = [];
    state.chancellorHand = [];
    state.lastDiscardedByPresident = null;
    state.vetoRejectedThisRound = false;
    state.activePower = null;
    state.phase = PHASES.NOMINATION;

    const pres = getPresident();
    state.announcement = `Round ${state.round}: ${pres?.name || '—'} nominates a Chancellor`;
    state.substatus = 'Waiting for the President to choose a candidate on their phone.';
    emitSync();
  }

  function finishCurrentTurnOrEffects() {
    if (checkWinConditions()) return;
    if (processPendingEffects()) return;
    startNextNomination();
  }

  // ---------- Execution & Marked For Execution ----------
  function executePlayer(target, reasonLabel) {
    const R = rules();
    if (!target || !target.alive) return false;
    target.alive = false;
    target.markedForExecution = false;

    if (target.role === R.ROLES.HITLER) {
      addLog(`EXECUTION: ${target.name} was executed (${reasonLabel}) — they were HITLER!`);
      return checkWinConditions({ hitlerAssassinated: true });
    }

    if (target.role === R.ROLES.CAPITALIST) {
      state.deck.push(R.createPolicyCard(R.POLICIES.COMMUNIST));
      state.deck = R.shuffle(state.deck);
      addLog(
        `EXECUTION: ${target.name} was executed (${reasonLabel}) — they were the CAPITALIST! +1 Communist policy shuffled into the deck.`
      );
      if (typeof callbacks.onBroadcastEvent === 'function') {
        callbacks.onBroadcastEvent('notice', {
          title: 'Capitalist Executed!',
          body: `${target.name} was the Capitalist. One extra Communist policy was shuffled into the deck.`,
        });
      }
      return false;
    }

    addLog(`EXECUTION: ${target.name} was executed (${reasonLabel}). Their role remains secret.`);
    return false;
  }

  function resolveMarkedExecutionsIfTriggered() {
    if (!state.trackers) return false;
    if (countFilled(state.trackers.fascist) < 3) return false;

    const marked = state.players.filter((p) => p.alive && p.markedForExecution);
    for (const target of marked) {
      const ended = executePlayer(target, 'marked for execution at 3 Fascist policies');
      if (ended) return true;
    }
    return false;
  }

  // ---------- Pending Effects Queue (Anti-Policies) ----------
  function removeLastPolicyFromTracker(trackerKey) {
    const tracker = trackerKey === 'fascist' ? state.trackers?.fascist : state.trackers?.communist;
    const slot = findLastFilledSlot(tracker);
    if (!slot) return null;
    const removedType = slot.card;
    slot.card = null;
    slot.powerConsumed = true; // power on this slot cannot be reused
    return removedType;
  }

  function processPendingEffects() {
    const R = rules();
    while (state.pendingEffects.length > 0) {
      const effect = state.pendingEffects.shift();

      if (effect.type === 'REMOVE_LAST_POLICY') {
        const removed = removeLastPolicyFromTracker(effect.tracker);
        if (removed) {
          addLog(
            `Anti-policy removed ${R.POLICY_LABELS[removed] || removed} from the ${
              effect.tracker === 'fascist' ? 'Fascist' : 'Communist'
            } track. Its power will not be reused.`
          );
        } else {
          addLog(
            `Anti-policy had nothing to remove (${
              effect.tracker === 'fascist' ? 'Fascist' : 'Communist'
            } track is empty).`
          );
        }
        continue;
      }

      if (effect.type === 'SOC_DEM_REMOVE') {
        const hasF = countFilled(state.trackers?.fascist) > 0;
        const hasC = state.trackers?.communist && countFilled(state.trackers.communist) > 0;
        if (!hasF && !hasC) {
          addLog('Social Democratic policy: neither track had a policy to remove.');
          continue;
        }
        if (hasF && !hasC) {
          const removed = removeLastPolicyFromTracker('fascist');
          addLog(`Social Democratic policy removed ${R.POLICY_LABELS[removed] || removed} from the Fascist track.`);
          continue;
        }
        if (!hasF && hasC) {
          const removed = removeLastPolicyFromTracker('communist');
          addLog(`Social Democratic policy removed ${R.POLICY_LABELS[removed] || removed} from the Communist track.`);
          continue;
        }
        if (effect.viaElectionTracker) {
          const pick =
            countFilled(state.trackers.fascist) >= countFilled(state.trackers.communist)
              ? 'fascist'
              : 'communist';
          const removed = removeLastPolicyFromTracker(pick);
          addLog(`Social Democratic policy (chaos) removed ${R.POLICY_LABELS[removed] || removed} from the ${pick} track.`);
          continue;
        }

        const pres = getPresident();
        if (!pres || !pres.alive) {
          const pick =
            countFilled(state.trackers.fascist) >= countFilled(state.trackers.communist)
              ? 'fascist'
              : 'communist';
          const removed = removeLastPolicyFromTracker(pick);
          addLog(`Social Democratic policy removed ${R.POLICY_LABELS[removed] || removed} from the ${pick} track.`);
          continue;
        }

        state.phase = PHASES.POWER_RESOLUTION;
        state.activePower = {
          type: 'SOC_DEM_REMOVE',
          source: 'SOCIAL_DEMOCRATIC',
          actorId: pres.id,
          label: 'Social Democratic Removal',
          waitingText: `${pres.name} is choosing whether to remove a Fascist or Communist policy.`,
        };
        state.announcement = state.activePower.waitingText;
        state.substatus = 'Removed slot powers will not trigger again.';
        emitSync();
        return true;
      }

      if (effect.type === 'START_POWER') {
        if (startPower(effect.power, effect.actorId, effect.source, effect.emergencyType || null)) {
          return true;
        }
      }
    }
    return false;
  }

  // ---------- Executive, Communist & Emergency Powers ----------
  function startEmergencyPower(cardType, actorId) {
    const R = rules();
    const isA48 = cardType === R.POLICIES.ARTICLE_48;
    const poolKey = isA48 ? 'unusedArticle48Powers' : 'unusedEnablingActPowers';
    if (!Array.isArray(state[poolKey]) || state[poolKey].length === 0) {
      state[poolKey] = R.shuffle(R.getEmergencyPowerPool(cardType));
    }
    const power = state[poolKey].shift();
    state.removedEmergencyCount += 1;

    addLog(
      `EMERGENCY POWER: ${R.POLICY_LABELS[cardType]} enacted — ${R.POWER_LABELS[power] || power} (removed from game).`
    );

    if (power === R.EMERGENCY_POWERS.VOTE_OF_NO_CONFIDENCE) {
      const discarded = state.lastDiscardedByPresident;
      if (!discarded) {
        addLog('Vote of No Confidence: no card was discarded by the President — skipped.');
        finishCurrentTurnOrEffects();
        return true;
      }
      const dIdx = state.discard.findIndex((c) => c.id === discarded.id);
      if (dIdx >= 0) state.discard.splice(dIdx, 1);
      state.lastDiscardedByPresident = null;
      addLog(`Vote of No Confidence: enacting the card discarded by the President (${R.POLICY_LABELS[discarded.type]}).`);
      enactPolicy(discarded, {
        viaElectionTracker: false,
        actorId: getPresident()?.id || null,
        source: 'VOTE_OF_NO_CONFIDENCE',
      });
      return true;
    }

    const started = startPower(power, actorId, cardType, cardType);
    if (!started) finishCurrentTurnOrEffects();
    return true;
  }

  function startPower(power, actorId, source, emergencyType = null) {
    const R = rules();
    const actor = getPlayer(actorId) || getPresident();
    if (!power) return false;

    // 1) Instant effects requiring zero clicks on TV
    if (power === R.COMMUNIST_POWERS.FIVE_YEAR_PLAN) {
      state.deck.push(R.createPolicyCard(R.POLICIES.COMMUNIST));
      state.deck.push(R.createPolicyCard(R.POLICIES.COMMUNIST));
      state.deck.push(R.createPolicyCard(R.POLICIES.LIBERAL));
      state.deck = R.shuffle(state.deck);
      addLog('5-Year Plan: 2 Communist and 1 Liberal policy shuffled into the draw pile.');
      if (typeof callbacks.onBroadcastEvent === 'function') {
        callbacks.onBroadcastEvent('notice', {
          title: '5-Year Plan!',
          body: '2 Communist and 1 Liberal policy were shuffled into the draw pile.',
        });
      }
      return false;
    }

    if (power === R.COMMUNIST_POWERS.CONFESSION) {
      if (actor) {
        state.publicReveals.push({
          playerId: actor.id,
          name: actor.name,
          party: actor.party,
          partyLabel: R.PARTY_LABELS[actor.party] || actor.party,
          reason: 'Confession',
        });
        const msg = `President ${actor.name} revealed their party membership: ${R.PARTY_LABELS[actor.party]}!`;
        addLog(`Confession: ${msg}`);
        if (typeof callbacks.onBroadcastEvent === 'function') {
          callbacks.onBroadcastEvent('notice', {
            title: 'Confession',
            body: msg,
            hostOnly: true,
          });
        }
      }
      return false;
    }

    if (power === R.COMMUNIST_POWERS.CONGRESS) {
      const communists = state.players.filter((p) => p.party === R.PARTIES.COMMUNIST);
      for (const viewer of communists) {
        for (const other of communists) {
          if (viewer.id === other.id) continue;
          addKnownPlayer(
            viewer,
            other,
            'Communist',
            other.isOriginalCommunist ? 'Original' : 'Radicalised'
          );
        }
        pushNotice(
          viewer,
          'Communist Congress',
          communists.length > 1
            ? `Fellow Communists: ${communists
                .filter((c) => c.id !== viewer.id)
                .map((c) => `${c.name} (${c.isOriginalCommunist ? 'original' : 'radicalised'})`)
                .join(', ')}`
            : 'You are currently the only Communist.'
        );
      }
      addLog('Congress: Communists learned who their fellow party members are.');
      if (typeof callbacks.onBroadcastEvent === 'function') {
        callbacks.onBroadcastEvent('notice', {
          title: 'Congress',
          body: 'Communists now know each other (check your phones).',
          hostOnly: true,
        });
      }
      return false;
    }

    // 2) Collective Communist actions (Bugging / Radicalisation)
    if (power === R.COMMUNIST_POWERS.BUGGING || power === R.COMMUNIST_POWERS.RADICALISATION) {
      const voters = getAliveCommunists();
      if (voters.length === 0) {
        addLog(`${R.POWER_LABELS[power]}: no living Communists — skipped.`);
        return false;
      }
      state.phase = PHASES.POWER_RESOLUTION;
      state.activePower = {
        type: power,
        source,
        emergencyType,
        actorId: null,
        label: R.POWER_LABELS[power],
        waitingText: 'Secret action in progress...',
        communistVotes: {}, // voterId -> targetId
        resolved: false,
      };
      state.announcement = 'Secret action in progress...';
      state.substatus = 'Please wait while the action resolves.';
      emitSync();
      return true;
    }

    // Single-actor powers require a living actor
    if (!actor || !actor.alive) {
      addLog(`${R.POWER_LABELS[power] || power}: acting player is eliminated — skipped.`);
      return false;
    }

    // 3) Policy Peek (top 3 cards)
    if (power === R.FASCIST_POWERS.POLICY_PEEK) {
      ensureDeckSize(3);
      const peekCards = state.deck.slice(0, 3).map(serializeCard);
      addLog(`${actor.name} secretly viewed the top 3 cards of the deck.`);
      state.phase = PHASES.POWER_RESOLUTION;
      state.activePower = {
        type: 'POLICY_PEEK',
        source,
        emergencyType,
        actorId: actor.id,
        label: R.POWER_LABELS.POLICY_PEEK,
        waitingText: `${actor.name} is peeking at the top 3 policies.`,
        peekCards,
      };
      state.announcement = state.activePower.waitingText;
      state.substatus = 'Deck order remains unchanged.';
      emitSync();
      return true;
    }

    // 4) Propaganda (top card: keep or discard)
    if (power === R.EMERGENCY_POWERS.PROPAGANDA) {
      ensureDeckSize(1);
      if (state.deck.length === 0) {
        addLog('Propaganda: deck is empty.');
        return false;
      }
      const topCard = state.deck[0];
      state.phase = PHASES.POWER_RESOLUTION;
      state.activePower = {
        type: 'PROPAGANDA',
        source,
        emergencyType,
        actorId: actor.id,
        label: 'Propaganda',
        waitingText: `${actor.name} is inspecting the top policy card.`,
        topCardId: topCard.id,
        peekCards: [serializeCard(topCard)],
      };
      state.announcement = state.activePower.waitingText;
      state.substatus = 'They may keep it on top or discard it.';
      emitSync();
      return true;
    }

    // 5) Presidential Pardon (Article 48)
    if (power === R.EMERGENCY_POWERS.PRESIDENTIAL_PARDON) {
      const marked = state.players.filter((p) => p.alive && p.markedForExecution);
      if (marked.length === 0) {
        addLog('Presidential Pardon: nobody is marked for execution — skipped.');
        return false;
      }
      state.phase = PHASES.POWER_RESOLUTION;
      state.activePower = {
        type: 'PRESIDENTIAL_PARDON',
        source,
        emergencyType,
        actorId: actor.id,
        label: 'Presidential Pardon',
        waitingText: `${actor.name} is choosing a marked player to pardon.`,
      };
      state.announcement = state.activePower.waitingText;
      state.substatus = '';
      emitSync();
      return true;
    }

    // 6) Impeachment (choose a 3rd player to see the counterpart's party card)
    if (power === R.EMERGENCY_POWERS.IMPEACHMENT) {
      const isEnabling = emergencyType === R.POLICIES.ENABLING_ACT;
      const subject = isEnabling ? getPresident() : getChancellor();
      const eligibleViewers = getAlivePlayers().filter(
        (p) => p.id !== actor.id && (!subject || p.id !== subject.id)
      );
      if (!subject || eligibleViewers.length === 0) {
        addLog('Impeachment: no eligible witness available.');
        return false;
      }
      state.phase = PHASES.POWER_RESOLUTION;
      state.activePower = {
        type: 'IMPEACHMENT',
        source,
        emergencyType,
        actorId: actor.id,
        subjectId: subject.id,
        label: 'Impeachment',
        waitingText: `${actor.name} is choosing who will see ${subject.name}'s party card.`,
      };
      state.announcement = state.activePower.waitingText;
      state.substatus = 'Witness cannot be the acting player or the inspected player.';
      emitSync();
      return true;
    }

    // 7) Target-selection powers
    if (
      power === R.FASCIST_POWERS.INVESTIGATE ||
      power === R.FASCIST_POWERS.SPECIAL_ELECTION ||
      power === R.FASCIST_POWERS.EXECUTION ||
      power === R.EMERGENCY_POWERS.MARKED_FOR_EXECUTION
    ) {
      const eligible = getPowerTargetCandidates(power, actor.id);
      if (eligible.length === 0) {
        addLog(`${R.POWER_LABELS[power] || power}: no valid targets.`);
        return false;
      }
      state.phase = PHASES.POWER_RESOLUTION;
      state.activePower = {
        type: power,
        source,
        emergencyType,
        actorId: actor.id,
        label: R.POWER_LABELS[power] || power,
        waitingText: `${actor.name} is resolving: ${R.POWER_LABELS[power] || power}.`,
      };
      state.announcement = state.activePower.waitingText;
      state.substatus =
        power === R.EMERGENCY_POWERS.MARKED_FOR_EXECUTION && countFilled(state.trackers?.fascist) >= 3
          ? '3+ Fascist policies are enacted — the marked player will be executed immediately.'
          : '';
      emitSync();
      return true;
    }

    return false;
  }

  function getPowerTargetCandidates(powerType, actorId) {
    const R = rules();
    const alive = getAlivePlayers();
    switch (powerType) {
      case R.FASCIST_POWERS.INVESTIGATE:
        return alive.filter((p) => p.id !== actorId && !state.investigatedIds.includes(p.id));
      case R.FASCIST_POWERS.SPECIAL_ELECTION:
      case R.FASCIST_POWERS.EXECUTION:
        return alive.filter((p) => p.id !== actorId);
      case R.EMERGENCY_POWERS.MARKED_FOR_EXECUTION:
        return alive.filter((p) => !p.markedForExecution);
      case R.EMERGENCY_POWERS.PRESIDENTIAL_PARDON:
        return alive.filter((p) => p.markedForExecution);
      case R.EMERGENCY_POWERS.IMPEACHMENT: {
        const subjectId = state.activePower?.subjectId;
        return alive.filter((p) => p.id !== actorId && p.id !== subjectId);
      }
      case R.COMMUNIST_POWERS.BUGGING:
      case R.COMMUNIST_POWERS.RADICALISATION:
        return alive.slice();
      default:
        return [];
    }
  }

  // ---------- Enact Policy ----------
  function enactPolicy(card, options = {}) {
    const R = rules();
    const viaElectionTracker = Boolean(options.viaElectionTracker);
    const actorId = options.actorId || getPresident()?.id || null;
    const type = card.type;

    // Emergency Power revealed by chaos is discarded and a replacement is drawn
    if (
      viaElectionTracker &&
      (type === R.POLICIES.ARTICLE_48 || type === R.POLICIES.ENABLING_ACT)
    ) {
      state.discard.push(card);
      addLog(`Chaos drew ${R.POLICY_LABELS[type]} — skipped and drawing the next card.`);
      const next = drawCards(1)[0];
      if (next) return enactPolicy(next, { viaElectionTracker: true });
      finishCurrentTurnOrEffects();
      return;
    }

    // Emergency Power played from hand
    if (type === R.POLICIES.ARTICLE_48) {
      state.electionTracker = 0;
      recordEnactedPolicy(type, viaElectionTracker);
      return startEmergencyPower(R.POLICIES.ARTICLE_48, getPresident()?.id || actorId);
    }
    if (type === R.POLICIES.ENABLING_ACT) {
      state.electionTracker = 0;
      recordEnactedPolicy(type, viaElectionTracker);
      return startEmergencyPower(R.POLICIES.ENABLING_ACT, getChancellor()?.id || actorId);
    }

    // Anarchist WITHOUT Communists
    if (type === R.POLICIES.ANARCHIST && state.config.anarchist === 'without-communists') {
      recordEnactedPolicy(type, viaElectionTracker);
      if (viaElectionTracker) {
        addLog('ANARCHIST policy enacted from the Election Tracker!');
        return checkWinConditions({ anarchistElectionWin: true });
      }
      state.deck.push(R.createPolicyCard(R.POLICIES.ANARCHIST));
      state.deck = R.shuffle(state.deck);
      state.electionTracker = 0;
      state.lastPresidentId = null;
      state.lastChancellorId = null;
      addLog('ANARCHIST policy enacted! A new Anarchist card was shuffled in and the top policy is enacted automatically.');
      const top = drawCards(1)[0];
      if (top) return enactPolicy(top, { viaElectionTracker: true });
      finishCurrentTurnOrEffects();
      return;
    }

    if (!viaElectionTracker) {
      state.electionTracker = 0;
    }

    // Liberal / Social Democratic -> Liberal track
    if (type === R.POLICIES.LIBERAL || type === R.POLICIES.SOCIAL_DEMOCRATIC) {
      const slot = findNextEmptySlot(state.trackers.liberal);
      if (slot) slot.card = type;
      recordEnactedPolicy(type, viaElectionTracker);
      addLog(
        `${viaElectionTracker ? 'CHAOS: ' : ''}${R.POLICY_LABELS[type]} policy enacted (${countFilled(
          state.trackers.liberal
        )}/${state.trackers.liberal.length}).`
      );
      if (checkWinConditions()) return;

      if (type === R.POLICIES.SOCIAL_DEMOCRATIC) {
        state.pendingEffects.push({ type: 'SOC_DEM_REMOVE', viaElectionTracker });
      }
      finishCurrentTurnOrEffects();
      return;
    }

    // Fascist / Anti-Communist -> Fascist track
    if (type === R.POLICIES.FASCIST || type === R.POLICIES.ANTI_COMMUNIST) {
      const slot = findNextEmptySlot(state.trackers.fascist);
      if (slot) slot.card = type;
      recordEnactedPolicy(type, viaElectionTracker);
      const fCount = countFilled(state.trackers.fascist);
      addLog(
        `${viaElectionTracker ? 'CHAOS: ' : ''}${R.POLICY_LABELS[type]} policy enacted (${fCount}/${
          state.trackers.fascist.length
        }).`
      );
      if (checkWinConditions()) return;

      if (resolveMarkedExecutionsIfTriggered()) return;

      // Anti-Communist: President uses slot power first, THEN removes 1 Communist policy
      if (type === R.POLICIES.ANTI_COMMUNIST) {
        state.pendingEffects.push({ type: 'REMOVE_LAST_POLICY', tracker: 'communist' });
      }

      if (!viaElectionTracker && slot && slot.power && !slot.powerConsumed) {
        slot.powerConsumed = true;
        if (startPower(slot.power, actorId, type, null)) return;
      }

      finishCurrentTurnOrEffects();
      return;
    }

    // Communist / Anti-Fascist / Anarchist (with Communists) -> Communist track
    if (
      state.trackers.communist &&
      (type === R.POLICIES.COMMUNIST ||
        type === R.POLICIES.ANTI_FASCIST ||
        type === R.POLICIES.ANARCHIST)
    ) {
      const slot = findNextEmptySlot(state.trackers.communist);
      if (slot) slot.card = type;
      recordEnactedPolicy(type, viaElectionTracker);
      const cCount = countFilled(state.trackers.communist);
      addLog(
        `${viaElectionTracker ? 'CHAOS: ' : ''}${R.POLICY_LABELS[type]} policy enacted (${cCount}/${
          state.trackers.communist.length
        }).`
      );
      if (checkWinConditions()) return;

      if (type === R.POLICIES.ANARCHIST) {
        if (slot) slot.powerConsumed = true;
        addLog('Anarchist policy blocked the Communist slot power.');
        finishCurrentTurnOrEffects();
        return;
      }

      if (type === R.POLICIES.ANTI_FASCIST) {
        state.pendingEffects.push({ type: 'REMOVE_LAST_POLICY', tracker: 'fascist' });
      }

      if (!viaElectionTracker && slot && slot.power && !slot.powerConsumed) {
        slot.powerConsumed = true;
        if (startPower(slot.power, actorId, type, null)) return;
      }

      finishCurrentTurnOrEffects();
      return;
    }

    finishCurrentTurnOrEffects();
  }

  // ---------- Vote Resolution (auto-advances without clicking TV) ----------
  function resolveElectionVotes() {
    const alive = getAlivePlayers();
    const votesList = alive.map((p) => ({
      playerId: p.id,
      name: p.name,
      vote: state.votes[p.id] || 'NEIN',
    }));
    const jaCount = votesList.filter((v) => v.vote === 'JA').length;
    const neinCount = votesList.filter((v) => v.vote === 'NEIN').length;
    const passed = jaCount > neinCount;

    const pres = getPresident();
    const chanc = getChancellor();

    state.lastVote = {
      presidentName: pres?.name || '—',
      chancellorName: chanc?.name || '—',
      passed,
      jaCount,
      neinCount,
      votes: votesList,
    };

    addLog(
      `Election ${pres?.name} + ${chanc?.name}: ${passed ? 'PASSED' : 'FAILED'} (${jaCount} JA / ${neinCount} NEIN).`
    );

    if (!passed) state.electionTracker += 1;
    proceedFromElectionResult();
  }

  function proceedFromElectionResult() {
    if (!state.lastVote) return startNextNomination();
    const R = rules();
    const pres = getPresident();
    const chanc = getChancellor();

    if (state.lastVote.passed) {
      state.lastPresidentId = pres?.id || null;
      state.lastChancellorId = chanc?.id || null;

      if (chanc && chanc.role === R.ROLES.HITLER && countFilled(state.trackers.fascist) >= 3) {
        state.hitlerBecameChancellorAfter3F = true;
        return checkWinConditions({ hitlerElectedChancellor: true });
      }

      state.presidentHand = drawCards(3);
      state.chancellorHand = [];
      state.lastDiscardedByPresident = null;
      state.phase = PHASES.LEGISLATIVE_PRESIDENT;
      state.announcement = `${pres?.name || '—'} is selecting policies`;
      state.substatus = `Vote passed (${state.lastVote.jaCount} - ${state.lastVote.neinCount}) — discarding 1 of 3 cards.`;
      emitSync();
      return;
    }

    // Failed election — chaos top-deck at 3/3
    if (state.electionTracker >= 3) {
      state.electionTracker = 0;
      state.lastPresidentId = null;
      state.lastChancellorId = null;
      const top = drawCards(1)[0];
      if (top) {
        if (typeof callbacks.onBroadcastEvent === 'function') {
          callbacks.onBroadcastEvent('notice', {
            title: 'Chaos (3/3 Failed Elections)',
            body: `Enacting top policy automatically: ${R.POLICY_LABELS[top.type] || top.type}.`,
            hostOnly: true,
          });
        }
        enactPolicy(top, { viaElectionTracker: true });
        return;
      }
    }

    startNextNomination();
  }

  // ---------- Collective Communist Resolution ----------
  function resolveCommunistChoice(targetId) {
    const R = rules();
    const power = state.activePower;
    if (!power || power.resolved) return;

    const target = getPlayer(targetId);
    const voters = getAliveCommunists();
    power.resolved = true;

    if (power.type === R.COMMUNIST_POWERS.BUGGING) {
      for (const comm of voters) {
        addKnownPlayer(comm, target, R.PARTY_LABELS[target.party], 'Bugging');
        pushNotice(
          comm,
          'Bugging Result',
          `${target.name}'s party membership card is: ${R.PARTY_LABELS[target.party]}.`,
          { name: target.name, party: target.party, partyLabel: R.PARTY_LABELS[target.party] }
        );
      }
      addLog('Bugging action completed.');
    } else if (power.type === R.COMMUNIST_POWERS.RADICALISATION) {
      const protectedRole =
        target.role === R.ROLES.HITLER || target.role === R.ROLES.CAPITALIST;

      if (protectedRole) {
        pushNotice(
          target,
          'Radicalisation Attempt',
          `Someone tried to radicalise you, but as ${R.ROLE_LABELS[target.role]} you remain loyal to your side.`
        );
      } else if (target.party === R.PARTIES.COMMUNIST) {
        pushNotice(
          target,
          'Radicalisation Attempt',
          'Someone tried to radicalise you — you are already a Communist.'
        );
      } else {
        target.party = R.PARTIES.COMMUNIST;
        target.wasRadicalised = true;
        pushNotice(
          target,
          'You Were Radicalised!',
          'Your party card was switched to Communist. You now win with the Communists!'
        );
      }

      // Neutral confirmation keeps Hitler/Capitalist immunity secret
      for (const comm of voters) {
        pushNotice(
          comm,
          'Radicalisation Complete',
          'Action completed. The outcome remains secret.'
        );
      }
      addLog('Radicalisation action completed.');
    }

    state.announcement = 'Secret action completed.';
    state.substatus = 'Moving to the next round...';
    emitSync();

    clearDelayedTimer();
    delayedTimer = setTimeout(() => {
      delayedTimer = null;
      if (state.phase === PHASES.POWER_RESOLUTION && state.activePower === power) {
        state.activePower = null;
        finishCurrentTurnOrEffects();
      }
    }, 1500);
  }

  function tryResolveCommunistVotes(forceNow = false) {
    const power = state.activePower;
    if (!power || power.resolved) return;

    const voters = getAliveCommunists();
    if (voters.length === 0) {
      state.activePower = null;
      finishCurrentTurnOrEffects();
      return;
    }

    const counts = {};
    for (const v of voters) {
      const tid = power.communistVotes[v.id];
      if (tid) counts[tid] = (counts[tid] || 0) + 1;
    }

    const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    if (entries.length === 0) {
      if (forceNow) {
        const alive = getAlivePlayers();
        if (alive.length > 0) {
          resolveCommunistChoice(alive[Math.floor(Math.random() * alive.length)].id);
        }
      }
      return;
    }

    const [topTargetId, topVotes] = entries[0];
    const majorityNeeded = Math.floor(voters.length / 2) + 1;
    const allVoted = voters.every((v) => Boolean(power.communistVotes[v.id]));

    if (voters.length === 1 || topVotes >= majorityNeeded || forceNow) {
      if (allVoted && entries.length > 1 && entries[1][1] === topVotes && !forceNow) {
        emitSync();
        return;
      }
      if (forceNow && entries.length > 1 && entries[1][1] === topVotes) {
        const tied = entries.filter((e) => e[1] === topVotes).map((e) => e[0]);
        resolveCommunistChoice(tied[Math.floor(Math.random() * tied.length)]);
        return;
      }
      resolveCommunistChoice(topTargetId);
      return;
    }

    emitSync();
  }

  // ---------- Public State (TV + All Clients, No Secret Roles) ----------
  function getPublicState() {
    const R = rules();
    const validation =
      state.phase === PHASES.LOBBY
        ? R.validateConfig(state.players.length, state.config)
        : null;

    const pres = getPresident();
    const chanc = getChancellor();

    // Main screen is strictly hands-free during active play
    const hostCanAdvance = false;
    const hostAdvanceLabel = 'Continue';

    const revealedMap = new Map();
    for (const rev of state.publicReveals) revealedMap.set(rev.playerId, rev);

    return {
      roomCode: callbacks.getRoomCode ? callbacks.getRoomCode() : '',
      phase: state.phase,
      phaseLabel: PHASE_LABELS[state.phase] || state.phase,
      round: state.round,
      announcement: state.announcement,
      substatus: state.substatus,
      config: clone(state.config),
      validation: validation
        ? {
            ok: validation.ok,
            errors: validation.errors,
            warnings: validation.warnings,
            summary: R.formatConfigSummary(validation),
            maxRecommended: validation.maxRecommended,
          }
        : null,
      players: state.players.map((p) => {
        const reveal = revealedMap.get(p.id) || null;
        return {
          id: p.id,
          name: p.name,
          connected: Boolean(p.connected),
          alive: Boolean(p.alive),
          isPresident: Boolean(state.phase !== PHASES.LOBBY && pres && pres.id === p.id),
          isChancellor: Boolean(state.phase !== PHASES.LOBBY && chanc && chanc.id === p.id),
          isLastPresident: Boolean(state.lastPresidentId && state.lastPresidentId === p.id),
          isLastChancellor: Boolean(state.lastChancellorId && state.lastChancellorId === p.id),
          markedForExecution: Boolean(p.markedForExecution),
          hasVoted: Boolean(state.phase === PHASES.ELECTION && state.votes[p.id]),
          isReady: Boolean(state.readyIds.includes(p.id)),
          revealedParty: reveal ? reveal.party : null,
          revealedPartyLabel: reveal ? reveal.partyLabel : null,
        };
      }),
      trackers: state.trackers
        ? {
            liberal: state.trackers.liberal.map((s) => ({
              ...s,
              label: s.card ? R.POLICY_LABELS[s.card] : '',
              cssClass: s.card ? policyCssClass(s.card) : '',
            })),
            fascist: state.trackers.fascist.map((s) => ({
              ...s,
              label: s.card ? R.POLICY_LABELS[s.card] : s.power ? R.POWER_LABELS[s.power] : '',
              powerLabel: s.power ? R.POWER_LABELS[s.power] : '',
              cssClass: s.card ? policyCssClass(s.card) : '',
            })),
            communist: state.trackers.communist
              ? state.trackers.communist.map((s) => ({
                  ...s,
                  label: s.card ? R.POLICY_LABELS[s.card] : s.power ? R.POWER_LABELS[s.power] : '',
                  powerLabel: s.power ? R.POWER_LABELS[s.power] : '',
                  cssClass: s.card ? policyCssClass(s.card) : '',
                }))
              : null,
            vetoAfterFascist: state.trackers.vetoAfterFascist,
          }
        : null,
      deckCount: state.deck.length,
      discardCount: state.discard.length,
      removedEmergencyCount: state.removedEmergencyCount,
      electionTracker: state.electionTracker,
      presidentId: pres?.id || null,
      chancellorId: state.chancellorId,
      lastVote: state.lastVote ? clone(state.lastVote) : null,
      lastEnacted: state.lastEnacted ? clone(state.lastEnacted) : null,
      initialRoleCounts: state.initialRoleCounts ? clone(state.initialRoleCounts) : null,
      unenactedCounts: getUnenactedCounts(),
      votedCount: Object.keys(state.votes || {}).length,
      aliveCount: getAlivePlayers().length,
      publicReveals: clone(state.publicReveals),
      specialAlerts: getSpecialAlerts(),
      log: clone(state.log.slice(0, 25)),
      activePower: state.activePower
        ? {
            type: state.activePower.type,
            label: state.activePower.label,
            waitingText: state.activePower.waitingText,
            revealParty: state.activePower.revealParty || null,
          }
        : null,
      gameOver: state.gameOver ? clone(state.gameOver) : null,
      hostCanAdvance,
      hostAdvanceLabel,
    };
  }

  // ---------- Private Player Projection ----------
  function buildPlayerAction(player) {
    const R = rules();
    const pres = getPresident();
    const chanc = getChancellor();
    const isPres = Boolean(pres && pres.id === player.id);
    const isChanc = Boolean(chanc && chanc.id === player.id);

    if (state.phase === PHASES.LOBBY || state.phase === PHASES.GAME_OVER) return null;

    if (state.phase === PHASES.ROLE_REVEAL) {
      const ready = state.readyIds.includes(player.id);
      return {
        kind: 'ROLE_REVEAL_WAIT',
        title: ready ? 'You Are Ready' : 'Check Your Secret Role',
        desc: ready
          ? 'Waiting for the remaining players to confirm.'
          : 'Hold the button above to peek at your role card, then tap Ready.',
        ackLabel: ready ? null : 'Got It — Ready',
      };
    }

    if (!player.alive) {
      return {
        kind: 'WAIT',
        title: 'You Were Eliminated',
        desc: 'You may watch the game, but you cannot speak, vote, or run for office.',
      };
    }

    if (state.phase === PHASES.NOMINATION) {
      if (isPres) {
        const eligible = getEligibleChancellors();
        return {
          kind: 'NOMINATE',
          title: 'Nominate a Chancellor',
          desc: 'Choose a player to form a government with.',
          targets: eligible.map((p) => ({ id: p.id, name: p.name })),
        };
      }
      return {
        kind: 'WAIT',
        title: 'Awaiting Nomination',
        desc: `${pres?.name || '—'} is choosing a Chancellor candidate.`,
      };
    }

    if (state.phase === PHASES.ELECTION) {
      const myVote = state.votes[player.id] || null;
      if (myVote) {
        return {
          kind: 'WAIT',
          title: `You Voted: ${myVote}`,
          desc: 'Waiting for everyone else. Votes reveal together on the main screen.',
        };
      }
      return {
        kind: 'VOTE',
        title: 'Vote on Government',
        desc: `President: ${pres?.name || '—'} • Chancellor: ${chanc?.name || '—'}`,
      };
    }

    if (state.phase === PHASES.LEGISLATIVE_PRESIDENT) {
      if (isPres) {
        const hasA48 = state.presidentHand.some((c) => c.type === R.POLICIES.ARTICLE_48);
        return {
          kind: 'PRES_LEGISLATIVE',
          title: 'Discard 1 Policy',
          desc:
            'The chosen card is discarded and the other 2 go to the Chancellor.' +
            (hasA48 ? ' You may also enact Article 48 immediately.' : ''),
          cards: state.presidentHand.map((c) => ({
            ...serializeCard(c),
            canPlayEmergency: c.type === R.POLICIES.ARTICLE_48,
          })),
          canPlayArticle48: hasA48,
        };
      }
      return {
        kind: 'WAIT',
        title: 'Legislative Session',
        desc: `President ${pres?.name || '—'} is reviewing 3 policy cards.`,
      };
    }

    if (state.phase === PHASES.LEGISLATIVE_CHANCELLOR) {
      if (isChanc) {
        const vetoUnlocked =
          countFilled(state.trackers?.fascist) >= state.trackers?.vetoAfterFascist &&
          !state.vetoRejectedThisRound;
        return {
          kind: 'CHANC_LEGISLATIVE',
          title: 'Enact 1 Policy',
          desc: 'The chosen card will be enacted (or activated as an Emergency Power).',
          cards: state.chancellorHand.map(serializeCard),
          canProposeVeto: vetoUnlocked,
        };
      }
      return {
        kind: 'WAIT',
        title: 'Legislative Session',
        desc: `Chancellor ${chanc?.name || '—'} is choosing 1 of 2 policy cards.`,
      };
    }

    if (state.phase === PHASES.LEGISLATIVE_VETO) {
      if (isPres) {
        return {
          kind: 'PRES_VETO',
          title: 'Veto Proposed',
          desc: 'If accepted, both cards are discarded and the Election Tracker advances by 1.',
        };
      }
      return {
        kind: 'WAIT',
        title: 'Veto',
        desc: `Waiting for President ${pres?.name || '—'} to accept or reject the veto.`,
      };
    }

    if (state.phase === PHASES.POWER_RESOLUTION && state.activePower) {
      const p = state.activePower;

      // Collective Communist actions
      if (p.type === R.COMMUNIST_POWERS.BUGGING || p.type === R.COMMUNIST_POWERS.RADICALISATION) {
        if (!isCommunistVoter(player) || p.resolved) {
          return {
            kind: 'WAIT',
            title: 'Secret Action',
            desc: 'Secret action in progress... Please wait.',
          };
        }
        const candidates = getPowerTargetCandidates(p.type, player.id);
        const mySel = p.communistVotes[player.id] || null;
        return {
          kind: 'COMMUNIST_VOTE',
          title: p.type === R.COMMUNIST_POWERS.BUGGING ? 'Bugging' : 'Radicalisation',
          desc:
            p.type === R.COMMUNIST_POWERS.BUGGING
              ? 'Agree with your fellow Communists on a player whose party card to inspect.'
              : 'Agree on a player to convert to Communist (Hitler and Capitalist are immune).',
          mySelection: mySel,
          targets: candidates.map((cand) => {
            const votesFrom = Object.entries(p.communistVotes)
              .filter(([, tid]) => tid === cand.id)
              .map(([vid]) => getPlayer(vid)?.name || '?');
            return { id: cand.id, name: cand.name, votesFrom };
          }),
        };
      }

      if (p.actorId !== player.id) {
        return {
          kind: 'WAIT',
          title: p.label,
          desc: p.waitingText,
        };
      }

      if (p.type === 'POLICY_PEEK') {
        return {
          kind: 'INFO_ACK',
          title: 'Policy Peek (Top 3)',
          desc: 'Order left to right (top card first):',
          peekCards: p.peekCards || [],
          ackLabel: 'Close & Continue',
        };
      }

      if (p.type === 'PROPAGANDA') {
        return {
          kind: 'PROPAGANDA',
          title: 'Propaganda (Top Card)',
          desc: 'Keep this card on top of the deck, or discard it?',
          peekCards: p.peekCards || [],
        };
      }

      if (p.type === 'SOC_DEM_REMOVE') {
        return {
          kind: 'SOC_DEM',
          title: 'Social Democratic Policy',
          desc: 'Choose which track loses its most recently enacted policy.',
          socDemOptions: ['FASCIST', 'COMMUNIST'],
        };
      }

      const candidates = getPowerTargetCandidates(p.type, player.id);
      return {
        kind: 'TARGET_SELECT',
        title: p.label,
        desc:
          p.type === R.EMERGENCY_POWERS.IMPEACHMENT
            ? `Pick a witness who will secretly see ${getPlayer(p.subjectId)?.name || '—'}'s party card.`
            : p.waitingText,
        targets: candidates.map((c) => ({ id: c.id, name: c.name })),
      };
    }

    return null;
  }

  function getPrivateState(playerId) {
    const R = rules();
    const player = getPlayer(playerId);
    if (!player) return null;

    const currentNotice =
      Array.isArray(player.notices) && player.notices.length > 0 ? player.notices[0] : null;

    return {
      playerId: player.id,
      name: player.name,
      alive: Boolean(player.alive),
      phase: state.phase,
      role: player.role,
      roleImage: player.role ? getRoleImageForPlayer(player) : null,
      roleLabel: player.role ? getRoleDisplayLabelForOwner(player) : null,
      party: player.party,
      partyLabel: player.party ? R.PARTY_LABELS[player.party] || player.party : null,
      wasRadicalised: Boolean(player.wasRadicalised),
      isOriginalCommunist: Boolean(player.isOriginalCommunist),
      knownPlayers: clone(player.knownPlayers || []),
      ready: state.readyIds.includes(player.id),
      hasVoted: Boolean(state.votes[player.id]),
      myVote: state.votes[player.id] || null,
      action: buildPlayerAction(player),
      notice: currentNotice ? clone(currentNotice) : null,
      statusText: '',
    };
  }

  // ---------- Lobby & Player Management ----------
  function canAcceptJoin({ isReconnect, playerId }) {
    if (isReconnect && playerId && getPlayer(playerId)) return { ok: true };
    if (state.phase !== PHASES.LOBBY) {
      return { ok: false, error: 'Game has already started.' };
    }
    if (state.players.length >= 20) {
      return { ok: false, error: 'Room is full (max 20 players).' };
    }
    return { ok: true };
  }

  function addOrReconnectPlayer(playerId, name) {
    const existing = getPlayer(playerId);
    if (existing) {
      existing.connected = true;
      emitSync();
      return existing;
    }
    const p = {
      id: playerId,
      name,
      connected: true,
      alive: true,
      role: null,
      party: null,
      isOriginalCommunist: false,
      wasRadicalised: false,
      markedForExecution: false,
      knownPlayers: [],
      notices: [],
    };
    state.players.push(p);
    emitSync();
    return p;
  }

  function setPlayerConnected(playerId, connected) {
    const p = getPlayer(playerId);
    if (!p) return;
    p.connected = Boolean(connected);
    emitSync();
  }

  function removePlayer(playerId) {
    if (state.phase !== PHASES.LOBBY) return false;
    const before = state.players.length;
    state.players = state.players.filter((p) => p.id !== playerId);
    if (state.players.length !== before) {
      emitSync();
      return true;
    }
    return false;
  }

  function syncLobbyPlayers(playersList) {
    if (state.phase !== PHASES.LOBBY || !Array.isArray(playersList)) return;
    const map = new Map(state.players.map((p) => [p.id, p]));
    state.players = playersList.map((raw) => {
      const existing = map.get(raw.id);
      if (existing) {
        existing.name = raw.name;
        existing.connected = Boolean(raw.connected);
        return existing;
      }
      return {
        id: raw.id,
        name: raw.name,
        connected: Boolean(raw.connected),
        alive: true,
        role: null,
        party: null,
        isOriginalCommunist: false,
        wasRadicalised: false,
        markedForExecution: false,
        knownPlayers: [],
        notices: [],
      };
    });
    emitSync();
  }

  function setConfig(partialConfig) {
    const R = rules();
    state.config = R.normalizeConfig({
      ...state.config,
      ...partialConfig,
      customRatios: {
        ...state.config.customRatios,
        ...(partialConfig?.customRatios || {}),
      },
    });
    emitSync();
    return clone(state.config);
  }

  function setPreset(presetName) {
    state.config = rules().applyPreset(presetName, state.config);
    emitSync();
    return clone(state.config);
  }

  function resetToLobby() {
    clearDelayedTimer();
    const keepPlayers = state.players.map((p) => ({
      id: p.id,
      name: p.name,
      connected: p.connected,
      alive: true,
      role: null,
      party: null,
      isOriginalCommunist: false,
      wasRadicalised: false,
      markedForExecution: false,
      knownPlayers: [],
      notices: [],
    }));
    const keepConfig = clone(state.config);
    state = createEmptyState();
    state.players = keepPlayers;
    state.config = keepConfig;
    state.announcement = 'Waiting for players in lobby...';
    emitSync();
  }

  // ---------- Start Game ----------
  function startGame() {
    const R = rules();
    if (state.phase !== PHASES.LOBBY) {
      return { ok: false, error: 'Game has already started.' };
    }
    const validation = R.validateConfig(state.players.length, state.config);
    if (!validation.ok) {
      return { ok: false, error: validation.errors.join(' ') };
    }

    clearDelayedTimer();
    state.config = validation.config;
    state.round = 0;
    state.log = [];
    state.publicReveals = [];
    state.investigatedIds = [];
    state.pendingEffects = [];
    state.activePower = null;
    state.gameOver = null;
    state.readyIds = [];
    state.electionTracker = 0;
    state.specialElectionReturnFromIndex = null;
    state.chancellorId = null;
    state.lastPresidentId = null;
    state.lastChancellorId = null;
    state.hitlerBecameChancellorAfter3F = false;
    state.removedEmergencyCount = 0;
    state.votes = {};
    state.lastVote = null;
    state.presidentHand = [];
    state.chancellorHand = [];
    state.lastDiscardedByPresident = null;
    state.enactedSeq = 0;
    state.lastEnacted = null;

    state.players = R.shuffle(state.players);
    state.presidentIndex = Math.floor(Math.random() * state.players.length);

    const roleList = R.buildRoleList(state.players.length, state.config);
    state.players.forEach((p, idx) => {
      const assigned = roleList[idx];
      p.alive = true;
      p.role = assigned.role;
      p.party = assigned.party;
      p.isOriginalCommunist = Boolean(assigned.isOriginalCommunist);
      p.wasRadicalised = false;
      p.markedForExecution = false;
      p.knownPlayers = [];
      p.notices = [];
    });

    // Stored once at game start so Radicalisation never leaks blocked attempts
    state.initialRoleCounts = {
      liberal: state.players.filter((p) => p.party === R.PARTIES.LIBERAL).length,
      fascist: state.players.filter((p) => p.party === R.PARTIES.FASCIST && p.role !== R.ROLES.HITLER).length,
      hitler: state.players.filter((p) => p.role === R.ROLES.HITLER).length,
      communist: state.players.filter((p) => p.party === R.PARTIES.COMMUNIST).length,
    };

    // Starting team knowledge
    const fascists = state.players.filter((p) => p.party === R.PARTIES.FASCIST);
    const communists = state.players.filter((p) => p.party === R.PARTIES.COMMUNIST);
    const hitler = state.players.find((p) => p.role === R.ROLES.HITLER);
    const playerCount = state.players.length;

    for (const f of fascists) {
      if (f.role === R.ROLES.HITLER) {
        if (playerCount <= 6) {
          for (const other of fascists) {
            if (other.id !== f.id) addKnownPlayer(f, other, 'Fascist');
          }
        }
      } else {
        if (hitler) addKnownPlayer(f, hitler, 'Hitler');
        for (const other of fascists) {
          if (other.id !== f.id && other.role !== R.ROLES.HITLER) {
            addKnownPlayer(f, other, 'Fascist');
          }
        }
      }
    }

    if (validation.communistsKnowEachOther) {
      for (const c of communists) {
        for (const other of communists) {
          if (other.id !== c.id) addKnownPlayer(c, other, 'Communist');
        }
      }
    }

    state.trackers = validation.trackers;
    state.deck = R.buildPolicyDeck(playerCount, state.config);
    state.discard = [];
    state.unusedArticle48Powers = R.shuffle(R.ARTICLE_48_POOL);
    state.unusedEnablingActPowers = R.shuffle(R.ENABLING_ACT_POOL);

    state.phase = PHASES.ROLE_REVEAL;
    state.announcement = 'Roles Have Been Dealt!';
    state.substatus = 'Hold the button on your phone to inspect your secret role, then tap Ready.';
    addLog(`Game started (${playerCount} players).`);

    emitSync();
    return { ok: true };
  }

  // ---------- Player Action Handler ----------
  function handleAction(playerId, action, payload = {}) {
    const R = rules();
    const player = getPlayer(playerId);
    if (!player) return { ok: false, error: 'Unknown player.' };

    if (action === 'DISMISS_NOTICE') {
      if (Array.isArray(player.notices) && player.notices.length > 0) {
        if (!payload?.noticeId || player.notices[0].id === payload.noticeId) {
          player.notices.shift();
          emitSync();
        }
      }
      return { ok: true };
    }

    if (action === 'READY' && state.phase === PHASES.ROLE_REVEAL) {
      if (!state.readyIds.includes(player.id)) {
        state.readyIds.push(player.id);
        if (state.readyIds.length >= state.players.length) {
          startNextNomination(state.presidentIndex);
        } else {
          emitSync();
        }
      }
      return { ok: true };
    }

    if (!player.alive) {
      return { ok: false, error: 'Eliminated players cannot perform actions.' };
    }

    const pres = getPresident();
    const chanc = getChancellor();

    switch (action) {
      case 'NOMINATE_CHANCELLOR': {
        if (state.phase !== PHASES.NOMINATION || pres?.id !== player.id) {
          return { ok: false, error: 'You cannot nominate a Chancellor right now.' };
        }
        const eligible = getEligibleChancellors();
        const target = eligible.find((p) => p.id === payload?.targetId);
        if (!target) return { ok: false, error: 'This player is not eligible.' };

        state.chancellorId = target.id;
        state.votes = {};
        state.phase = PHASES.ELECTION;
        state.announcement = `Election: ${pres.name} + ${target.name}`;
        state.substatus = 'All living players vote secretly on their phones (JA! / NEIN).';
        emitSync();
        return { ok: true };
      }

      case 'CAST_VOTE': {
        if (state.phase !== PHASES.ELECTION) {
          return { ok: false, error: 'Voting is not open right now.' };
        }
        const vote = payload?.vote;
        if (vote !== 'JA' && vote !== 'NEIN') {
          return { ok: false, error: 'Invalid ballot.' };
        }
        state.votes[player.id] = vote;
        const allAliveVoted = getAlivePlayers().every((p) => Boolean(state.votes[p.id]));
        if (allAliveVoted) resolveElectionVotes();
        else emitSync();
        return { ok: true };
      }

      case 'PRESIDENT_DISCARD': {
        if (state.phase !== PHASES.LEGISLATIVE_PRESIDENT || pres?.id !== player.id) {
          return { ok: false, error: 'You cannot discard a policy right now.' };
        }
        const idx = state.presidentHand.findIndex((c) => c.id === payload?.cardId);
        if (idx < 0) return { ok: false, error: 'Card not found in hand.' };

        const [discarded] = state.presidentHand.splice(idx, 1);
        state.discard.push(discarded);
        state.lastDiscardedByPresident = discarded;
        state.chancellorHand = state.presidentHand.slice();
        state.presidentHand = [];
        state.phase = PHASES.LEGISLATIVE_CHANCELLOR;
        state.announcement = `${chanc?.name || '—'} is choosing a policy`;
        state.substatus = 'The President passed 2 cards to the Chancellor.';
        emitSync();
        return { ok: true };
      }

      case 'PRESIDENT_PLAY_EMERGENCY': {
        if (state.phase !== PHASES.LEGISLATIVE_PRESIDENT || pres?.id !== player.id) {
          return { ok: false, error: 'You cannot play Article 48 right now.' };
        }
        const idx = state.presidentHand.findIndex(
          (c) => c.id === payload?.cardId && c.type === R.POLICIES.ARTICLE_48
        );
        if (idx < 0) return { ok: false, error: 'Article 48 is not in your hand.' };

        const [card] = state.presidentHand.splice(idx, 1);
        state.discard.push(...state.presidentHand);
        state.presidentHand = [];
        state.chancellorHand = [];
        state.lastDiscardedByPresident = null;
        enactPolicy(card, { actorId: player.id });
        return { ok: true };
      }

      case 'CHANCELLOR_ENACT': {
        if (state.phase !== PHASES.LEGISLATIVE_CHANCELLOR || chanc?.id !== player.id) {
          return { ok: false, error: 'You cannot enact a policy right now.' };
        }
        const idx = state.chancellorHand.findIndex((c) => c.id === payload?.cardId);
        if (idx < 0) return { ok: false, error: 'Card not found in hand.' };

        const [chosen] = state.chancellorHand.splice(idx, 1);
        state.discard.push(...state.chancellorHand);
        state.chancellorHand = [];
        enactPolicy(chosen, { actorId: pres?.id || player.id });
        return { ok: true };
      }

      case 'CHANCELLOR_PROPOSE_VETO': {
        if (state.phase !== PHASES.LEGISLATIVE_CHANCELLOR || chanc?.id !== player.id) {
          return { ok: false, error: 'You cannot propose a veto right now.' };
        }
        if (
          countFilled(state.trackers?.fascist) < state.trackers?.vetoAfterFascist ||
          state.vetoRejectedThisRound
        ) {
          return { ok: false, error: 'Veto is not available right now.' };
        }
        state.phase = PHASES.LEGISLATIVE_VETO;
        state.announcement = `${chanc.name} proposed a VETO`;
        state.substatus = `Waiting for President ${pres?.name || '—'} to decide.`;
        emitSync();
        return { ok: true };
      }

      case 'PRESIDENT_VETO_RESPONSE': {
        if (state.phase !== PHASES.LEGISLATIVE_VETO || pres?.id !== player.id) {
          return { ok: false, error: 'You cannot respond to a veto right now.' };
        }
        if (payload?.accept) {
          state.discard.push(...state.chancellorHand);
          state.chancellorHand = [];
          state.electionTracker += 1;
          addLog(`VETO accepted! Both policies discarded; Election Tracker: ${state.electionTracker}/3.`);
          if (state.electionTracker >= 3) {
            state.electionTracker = 0;
            state.lastPresidentId = null;
            state.lastChancellorId = null;
            const top = drawCards(1)[0];
            if (top) {
              enactPolicy(top, { viaElectionTracker: true });
              return { ok: true };
            }
          }
          startNextNomination();
        } else {
          state.vetoRejectedThisRound = true;
          state.phase = PHASES.LEGISLATIVE_CHANCELLOR;
          state.announcement = `Veto rejected — ${chanc?.name || 'Chancellor'} must enact`;
          state.substatus = 'The Chancellor must choose one of the 2 policy cards.';
          addLog('VETO rejected by the President.');
          emitSync();
        }
        return { ok: true };
      }

      case 'SUBMIT_PROPAGANDA': {
        const p = state.activePower;
        if (
          state.phase !== PHASES.POWER_RESOLUTION ||
          !p ||
          p.type !== 'PROPAGANDA' ||
          p.actorId !== player.id
        ) {
          return { ok: false, error: 'Invalid action.' };
        }
        if (payload?.decision === 'DISCARD') {
          const card = state.deck.shift();
          if (card) state.discard.push(card);
          addLog(`Propaganda: ${player.name} discarded the top policy.`);
        } else {
          addLog(`Propaganda: ${player.name} kept the top policy on the deck.`);
        }
        state.activePower = null;
        finishCurrentTurnOrEffects();
        return { ok: true };
      }

      case 'SUBMIT_SOC_DEM_CHOICE': {
        const p = state.activePower;
        if (
          state.phase !== PHASES.POWER_RESOLUTION ||
          !p ||
          p.type !== 'SOC_DEM_REMOVE' ||
          p.actorId !== player.id
        ) {
          return { ok: false, error: 'Invalid action.' };
        }
        const trackerKey = payload?.tracker === 'FASCIST' ? 'fascist' : 'communist';
        const removed = removeLastPolicyFromTracker(trackerKey);
        if (removed) {
          addLog(
            `Social Democratic policy: removed ${R.POLICY_LABELS[removed] || removed} from the ${
              trackerKey === 'fascist' ? 'Fascist' : 'Communist'
            } track.`
          );
        }
        state.activePower = null;
        finishCurrentTurnOrEffects();
        return { ok: true };
      }

      case 'SUBMIT_COMMUNIST_VOTE': {
        const p = state.activePower;
        if (
          state.phase !== PHASES.POWER_RESOLUTION ||
          !p ||
          p.resolved ||
          (p.type !== R.COMMUNIST_POWERS.BUGGING && p.type !== R.COMMUNIST_POWERS.RADICALISATION)
        ) {
          return { ok: false, error: 'Invalid action.' };
        }
        if (!isCommunistVoter(player)) {
          return { ok: false, error: 'Only Communists may vote on this action.' };
        }
        const target = getPlayer(payload?.targetId);
        if (!target || !target.alive) {
          return { ok: false, error: 'Invalid target.' };
        }
        p.communistVotes[player.id] = target.id;
        tryResolveCommunistVotes(false);
        return { ok: true };
      }

      case 'SUBMIT_POWER_TARGET': {
        const p = state.activePower;
        if (state.phase !== PHASES.POWER_RESOLUTION || !p || p.actorId !== player.id) {
          return { ok: false, error: 'Invalid action.' };
        }
        const candidates = getPowerTargetCandidates(p.type, player.id);
        const target = candidates.find((c) => c.id === payload?.targetId);
        if (!target) return { ok: false, error: 'Invalid target.' };

        if (p.type === R.FASCIST_POWERS.INVESTIGATE) {
          state.investigatedIds.push(target.id);
          addKnownPlayer(player, target, R.PARTY_LABELS[target.party], 'Investigated');
          pushNotice(
            player,
            'Investigation Result',
            `${target.name}'s party membership card is: ${R.PARTY_LABELS[target.party]}.`,
            { name: target.name, party: target.party, partyLabel: R.PARTY_LABELS[target.party] }
          );
          addLog(`Investigation: ${player.name} checked ${target.name}'s party affiliation.`);
          state.activePower = null;
          finishCurrentTurnOrEffects();
          return { ok: true };
        }

        if (p.type === R.FASCIST_POWERS.SPECIAL_ELECTION) {
          if (state.specialElectionReturnFromIndex === null) {
            state.specialElectionReturnFromIndex = state.presidentIndex;
          }
          const targetIdx = state.players.findIndex((pl) => pl.id === target.id);
          addLog(`Special Election: ${target.name} is the next President!`);
          state.activePower = null;
          if (!checkWinConditions() && !processPendingEffects()) {
            startNextNomination(targetIdx);
          }
          return { ok: true };
        }

        if (p.type === R.FASCIST_POWERS.EXECUTION) {
          const ended = executePlayer(target, `executed by ${player.name}`);
          if (ended) return { ok: true };
          state.activePower = null;
          finishCurrentTurnOrEffects();
          return { ok: true };
        }

        if (p.type === R.EMERGENCY_POWERS.MARKED_FOR_EXECUTION) {
          target.markedForExecution = true;
          addLog(`Marked for Execution: ${player.name} marked ${target.name}.`);
          if (resolveMarkedExecutionsIfTriggered()) return { ok: true };
          state.activePower = null;
          finishCurrentTurnOrEffects();
          return { ok: true };
        }

        if (p.type === R.EMERGENCY_POWERS.PRESIDENTIAL_PARDON) {
          target.markedForExecution = false;
          addLog(`Presidential Pardon: ${player.name} removed the execution mark from ${target.name}.`);
          state.activePower = null;
          finishCurrentTurnOrEffects();
          return { ok: true };
        }

        if (p.type === R.EMERGENCY_POWERS.IMPEACHMENT) {
          const subject = getPlayer(p.subjectId);
          if (subject) {
            addKnownPlayer(target, subject, R.PARTY_LABELS[subject.party], 'Impeachment');
            pushNotice(
              target,
              'Impeachment — Secret Reveal',
              `${subject.name} must reveal their party card to you: ${R.PARTY_LABELS[subject.party]}.`,
              { name: subject.name, party: subject.party, partyLabel: R.PARTY_LABELS[subject.party] }
            );
            addLog(`Impeachment: ${player.name} chose ${target.name} to inspect ${subject.name}'s party card.`);
          }
          state.activePower = null;
          finishCurrentTurnOrEffects();
          return { ok: true };
        }

        return { ok: false, error: 'Unsupported executive power.' };
      }

      case 'ACK_POWER': {
        const p = state.activePower;
        if (state.phase !== PHASES.POWER_RESOLUTION || !p || p.actorId !== player.id) {
          return { ok: false, error: 'Nothing to acknowledge right now.' };
        }
        state.activePower = null;
        finishCurrentTurnOrEffects();
        return { ok: true };
      }

      default:
        return { ok: false, error: `Unknown action: ${action}` };
    }
  }

  // ---------- Optional Emergency Advance Helper (unused in hands-free UI) ----------
  function advanceFromHost() {
    const R = rules();
    if (state.phase === PHASES.ROLE_REVEAL) {
      startNextNomination(state.presidentIndex);
      return true;
    }
    if (state.phase === PHASES.ELECTION) {
      resolveElectionVotes();
      return true;
    }
    if (state.phase === PHASES.ELECTION_RESULT) {
      proceedFromElectionResult();
      return true;
    }
    if (state.phase === PHASES.POWER_RESOLUTION && state.activePower) {
      const t = state.activePower.type;
      if (t === 'POLICY_PEEK') {
        state.activePower = null;
        finishCurrentTurnOrEffects();
        return true;
      }
      if (t === R.COMMUNIST_POWERS.BUGGING || t === R.COMMUNIST_POWERS.RADICALISATION) {
        tryResolveCommunistVotes(true);
        return true;
      }
    }
    return false;
  }

  // ---------- Snapshot Save / Restore (Host Refresh Recovery) ----------
  function saveSnapshot() {
    return clone({
      state,
      logSeq,
      noticeSeq,
    });
  }

  function loadSnapshot(snapshot) {
    if (!snapshot || !snapshot.state || !Array.isArray(snapshot.state.players)) return false;
    clearDelayedTimer();
    state = clone(snapshot.state);
    for (const p of state.players) p.connected = false;
    logSeq = snapshot.logSeq || 1;
    noticeSeq = snapshot.noticeSeq || 1;
    emitSync();
    return true;
  }

  // ---------- Init ----------
  function init(opts = {}) {
    callbacks = {
      onSync: typeof opts.onSync === 'function' ? opts.onSync : callbacks.onSync,
      onEvent: typeof opts.onEvent === 'function' ? opts.onEvent : callbacks.onEvent,
      onBroadcastEvent:
        typeof opts.onBroadcastEvent === 'function'
          ? opts.onBroadcastEvent
          : callbacks.onBroadcastEvent,
      onChange: typeof opts.onChange === 'function' ? opts.onChange : callbacks.onChange,
      getRoomCode: typeof opts.getRoomCode === 'function' ? opts.getRoomCode : callbacks.getRoomCode,
    };
    return SHGame;
  }

  // ---------- Public API ----------
  const SHGame = Object.freeze({
    PHASES,
    PHASE_LABELS,
    init,
    canAcceptJoin,
    addOrReconnectPlayer,
    setPlayerConnected,
    removePlayer,
    syncLobbyPlayers,
    getConfig: () => clone(state.config),
    setConfig,
    setPreset,
    resetToLobby,
    startGame,
    handleAction,
    advanceFromHost,
    getPublicState,
    getPrivateState,
    getPhase: () => state.phase,
    getPlayersForRestore: () => state.players.map((p) => ({ id: p.id, name: p.name })),
    saveSnapshot,
    loadSnapshot,
  });

  global.SHGame = SHGame;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = SHGame;
  }
})(typeof window !== 'undefined' ? window : globalThis);
