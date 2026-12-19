/* =========================================================
   Secret Hitler XL — game.js
   Server-authoritative stavový automat běžící u hostitele.
   Využívá window.SHRules a spolupracuje s window.SHNetwork.
   Exportuje globální objekt window.SHGame.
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
    ROLE_REVEAL: 'Rozdání rolí',
    NOMINATION: 'Nominace kancléře',
    ELECTION: 'Hlasování',
    ELECTION_RESULT: 'Výsledek voleb',
    LEGISLATIVE_PRESIDENT: 'Tah prezidenta',
    LEGISLATIVE_CHANCELLOR: 'Tah kancléře',
    LEGISLATIVE_VETO: 'Návrh veta',
    POWER_RESOLUTION: 'Vyhodnocení síly',
    GAME_OVER: 'Konec hry',
  });

  function rules() {
    if (!global.SHRules) {
      throw new Error('SHRules není načteno — zkontroluj pořadí skriptů (rules.js před game.js).');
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

  // ---------- Callbacky pro propojení s network.js / app.js ----------
  let callbacks = {
    onSync: null,           // (publicState, getPrivateState) => void
    onEvent: null,          // (playerId, name, data) => void
    onBroadcastEvent: null, // (name, data) => void
    onChange: null,         // (snapshot) => void (pro uložení do localStorage)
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

  // ---------- Výchozí stav hry ----------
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
      pendingEffects: [],        // např. odstranění karty u Anti-politik
      publicReveals: [],         // např. Confession
      announcement: 'Čeká se na hráče v lobby…',
      substatus: '',
      log: [],
      gameOver: null,
      readyIds: [],              // potvrzení v ROLE_REVEAL
      investigatedIds: [],       // hráči už vyšetření fašistickou silou
    };
  }

  let state = createEmptyState();

  // ---------- Pomocné dotazy ----------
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
    addLog('Balíček politik byl znovu zamíchán z odhazovací hromádky.');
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
      return `Komunista (dříve ${R.ROLE_LABELS[player.role] || player.role})`;
    }
    return R.ROLE_LABELS[player.role] || player.role;
  }

  function getSpecialAlerts() {
    const alerts = [];
    const marked = state.players.filter((p) => p.alive && p.markedForExecution);
    if (marked.length > 0) {
      const fCount = countFilled(state.trackers?.fascist);
      alerts.push(
        `Označeni k popravě (po 3. fašistické politice, nyní ${fCount}/3): ${marked.map((p) => p.name).join(', ')}`
      );
    }
    if (state.trackers && countFilled(state.trackers.fascist) >= state.trackers.vetoAfterFascist) {
      alerts.push('Právo veta je aktivní.');
    }
    if (state.trackers && countFilled(state.trackers.fascist) >= 3) {
      alerts.push('Pozor: zvolení Hitlera kancléřem okamžitě ukončí hru!');
    }
    return alerts;
  }

  // ---------- Vyhodnocení výher ----------
  function computePlayerWon(player, winners) {
    const R = rules();
    const isWithCommAnarchist =
      state.config.anarchist === 'with-communists' && player.role === R.ROLES.ANARCHIST;

    if (isWithCommAnarchist) {
      return winners.includes(R.ROLES.ANARCHIST);
    }
    if (player.role === R.ROLES.CAPITALIST) {
      return winners.includes(R.ROLES.CAPITALIST);
    }
    if (player.role === R.ROLES.HITLER) {
      return winners.includes(R.PARTIES.FASCIST);
    }
    if (player.wasRadicalised) {
      return winners.includes(R.PARTIES.COMMUNIST);
    }
    if (player.role === R.ROLES.MONARCHIST) {
      return winners.includes(R.ROLES.MONARCHIST);
    }
    if (player.role === R.ROLES.ANARCHIST) {
      return winners.includes(R.ROLES.ANARCHIST);
    }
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
    addLog(`KONEC HRY: ${title} (${reason})`);

    const labelMap = {
      LIBERAL: 'Liberálové',
      FASCIST: 'Fašisté',
      COMMUNIST: 'Komunisté',
      ANARCHIST: 'Anarchista',
      MONARCHIST: 'Monarchista',
      CAPITALIST: 'Kapitalista',
    };

    const rolesReveal = state.players.map((p) => ({
      id: p.id,
      name: p.name,
      role: p.role,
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

    // 1) Hitler zabit
    if (context.hitlerAssassinated) {
      const winners = [R.PARTIES.LIBERAL];
      if (state.config.communists) winners.push(R.PARTIES.COMMUNIST);
      if (state.config.anarchist === 'with-communists') winners.push(R.ROLES.ANARCHIST);
      return finishGame(
        winners,
        state.config.communists ? 'Vyhrávají Liberálové a Komunisté!' : 'Vyhrávají Liberálové!',
        'Hitler byl popraven.' + (state.config.monarchist ? ' Monarchista prohrává.' : '')
      );
    }

    // 2) Hitler zvolen kancléřem po 3+ F politikách
    if (context.hitlerElectedChancellor) {
      const winners = [R.PARTIES.FASCIST];
      if (state.config.capitalist) winners.push(R.ROLES.CAPITALIST);
      return finishGame(
        winners,
        'Vyhrávají Fašisté!',
        'Hitler byl zvolen kancléřem po vyložení alespoň 3 fašistických politik.' +
          (state.config.monarchist ? ' Monarchista prohrává.' : '')
      );
    }

    // 3) Anarchista bez komunistů vyhraje vyložením A karty přes Election Tracker
    if (context.anarchistElectionWin) {
      return finishGame(
        [R.ROLES.ANARCHIST],
        'Vyhrává Anarchista!',
        'Anarchistická politika byla vyložena z balíčku kvůli neúspěšným volbám.'
      );
    }

    // 4) Plný liberální tracker
    if (isTrackerFull(state.trackers?.liberal)) {
      const winners = [R.PARTIES.LIBERAL];
      if (state.config.capitalist) winners.push(R.ROLES.CAPITALIST);
      return finishGame(
        winners,
        'Vyhrávají Liberálové!',
        'Liberální tracker byl zcela zaplněn.'
      );
    }

    // 5) Plný fašistický tracker
    if (isTrackerFull(state.trackers?.fascist)) {
      const winners = [R.PARTIES.FASCIST];
      if (state.config.capitalist) winners.push(R.ROLES.CAPITALIST);
      if (state.config.monarchist && !state.hitlerBecameChancellorAfter3F) {
        winners.push(R.ROLES.MONARCHIST);
      }
      return finishGame(
        winners,
        winners.includes(R.ROLES.MONARCHIST)
          ? 'Vyhrávají Fašisté a Monarchista!'
          : 'Vyhrávají Fašisté!',
        'Fašistický tracker byl zcela zaplněn.'
      );
    }

    // 6) Plný komunistický tracker
    if (state.trackers?.communist && isTrackerFull(state.trackers.communist)) {
      const winners = [R.PARTIES.COMMUNIST];
      const anarchCards = countCardsOfType(state.trackers.communist, R.POLICIES.ANARCHIST);
      if (state.config.anarchist === 'with-communists' && anarchCards >= 2) {
        winners.push(R.ROLES.ANARCHIST);
      }
      return finishGame(
        winners,
        winners.includes(R.ROLES.ANARCHIST)
          ? 'Vyhrávají Komunisté a Anarchista!'
          : 'Vyhrávají Komunisté!',
        winners.includes(R.ROLES.ANARCHIST)
          ? 'Komunistický tracker je plný a obsahuje alespoň 2 anarchistické politiky.'
          : 'Komunistický tracker byl zcela zaplněn.'
      );
    }

    return false;
  }

  // ---------- Přechody mezi koly ----------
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
    state.announcement = `Kolo ${state.round}: Prezident ${pres?.name || '—'} nominuje kancléře`;
    state.substatus = 'Čeká se na výběr kandidáta na mobilu prezidenta.';
    emitSync();
  }

  function finishCurrentTurnOrEffects() {
    if (checkWinConditions()) return;
    if (processPendingEffects()) return;
    startNextNomination();
  }

  // ---------- Poprava a Marked For Execution ----------
  function executePlayer(target, reasonLabel) {
    const R = rules();
    if (!target || !target.alive) return false;
    target.alive = false;
    target.markedForExecution = false;

    if (target.role === R.ROLES.HITLER) {
      addLog(`POPRAVA: ${target.name} byl popraven (${reasonLabel}) — byl to HITLER!`);
      return checkWinConditions({ hitlerAssassinated: true });
    }

    if (target.role === R.ROLES.CAPITALIST) {
      state.deck.push(R.createPolicyCard(R.POLICIES.COMMUNIST));
      state.deck = R.shuffle(state.deck);
      addLog(
        `POPRAVA: ${target.name} byl popraven (${reasonLabel}) — byl to KAPITALISTA! Do balíčku byla přimíchána +1 komunistická politika.`
      );
      if (typeof callbacks.onBroadcastEvent === 'function') {
        callbacks.onBroadcastEvent('notice', {
          title: 'Popraven Kapitalista!',
          body: `${target.name} byl Kapitalista. Do balíčku byla přimíchána jedna komunistická politika navíc.`,
        });
      }
      return false;
    }

    addLog(`POPRAVA: ${target.name} byl popraven (${reasonLabel}). Jeho role zůstává tajná.`);
    return false;
  }

  function resolveMarkedExecutionsIfTriggered() {
    if (!state.trackers) return false;
    if (countFilled(state.trackers.fascist) < 3) return false;

    const marked = state.players.filter((p) => p.alive && p.markedForExecution);
    for (const target of marked) {
      const ended = executePlayer(target, 'označen k popravě po 3. fašistické politice');
      if (ended) return true;
    }
    return false;
  }

  // ---------- Fronta dodatečných efektů (Anti-politiky) ----------
  function removeLastPolicyFromTracker(trackerKey) {
    const tracker = trackerKey === 'fascist' ? state.trackers?.fascist : state.trackers?.communist;
    const slot = findLastFilledSlot(tracker);
    if (!slot) return null;
    const removedType = slot.card;
    slot.card = null;
    slot.powerConsumed = true; // síla na tomto slotu se podruhé nepoužije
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
            `Anti-politika odebrala kartu (${R.POLICY_LABELS[removed] || removed}) z ${
              effect.tracker === 'fascist' ? 'fašistického' : 'komunistického'
            } trackeru. Jeho síla se znovu nespustí.`
          );
        } else {
          addLog(
            `Anti-politika neměla co odebrat (${
              effect.tracker === 'fascist' ? 'fašistický' : 'komunistický'
            } tracker je prázdný).`
          );
        }
        continue;
      }

      if (effect.type === 'SOC_DEM_REMOVE') {
        const hasF = countFilled(state.trackers?.fascist) > 0;
        const hasC = state.trackers?.communist && countFilled(state.trackers.communist) > 0;
        if (!hasF && !hasC) {
          addLog('Sociálně demokratická politika: nebylo co odebrat z fašistického ani komunistického trackeru.');
          continue;
        }
        if (hasF && !hasC) {
          const removed = removeLastPolicyFromTracker('fascist');
          addLog(`Sociálně demokratická politika odebrala kartu (${R.POLICY_LABELS[removed] || removed}) z fašistického trackeru.`);
          continue;
        }
        if (!hasF && hasC) {
          const removed = removeLastPolicyFromTracker('communist');
          addLog(`Sociálně demokratická politika odebrala kartu (${R.POLICY_LABELS[removed] || removed}) z komunistického trackeru.`);
          continue;
        }
        if (effect.viaElectionTracker) {
          const pick = countFilled(state.trackers.fascist) >= countFilled(state.trackers.communist)
            ? 'fascist'
            : 'communist';
          const removed = removeLastPolicyFromTracker(pick);
          addLog(`Sociálně demokratická politika (z volebního trackeru) odebrala kartu (${R.POLICY_LABELS[removed] || removed}).`);
          continue;
        }

        const pres = getPresident();
        state.phase = PHASES.POWER_RESOLUTION;
        state.activePower = {
          type: 'SOC_DEM_REMOVE',
          source: 'SOCIAL_DEMOCRATIC',
          actorId: pres?.id || null,
          label: 'Odebrání politiky (Soc. dem.)',
          waitingText: `Prezident ${pres?.name || '—'} vybírá, zda odebere fašistickou nebo komunistickou politiku.`,
        };
        state.announcement = state.activePower.waitingText;
        state.substatus = 'Odebraná síla se při opětovném obsazení nespustí.';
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

  // ---------- Spuštění prezidentských / komunistických / Emergency sil ----------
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
      `EMERGENCY POWER: Aktivována karta ${R.POLICY_LABELS[cardType]} — ${R.POWER_LABELS[power] || power} (karta odstraněna ze hry).`
    );

    if (power === R.EMERGENCY_POWERS.VOTE_OF_NO_CONFIDENCE) {
      const discarded = state.lastDiscardedByPresident;
      if (!discarded) {
        addLog('Vyslovení nedůvěry: prezident předtím žádnou kartu nezahodil — efekt se přeskakuje.');
        finishCurrentTurnOrEffects();
        return true;
      }
      // Vyjmi přesně tu kartu z odhazovací hromádky, pokud tam stále je
      const dIdx = state.discard.findIndex((c) => c.id === discarded.id);
      if (dIdx >= 0) state.discard.splice(dIdx, 1);
      state.lastDiscardedByPresident = null;
      addLog(`Vyslovení nedůvěry: vyložena karta, kterou prezident zahodil (${R.POLICY_LABELS[discarded.type]}).`);
      enactPolicy(discarded, {
        viaElectionTracker: false,
        actorId: state.presidentIndex !== null ? getPresident()?.id : null,
        source: 'VOTE_OF_NO_CONFIDENCE',
      });
      return true;
    }

    const started = startPower(power, actorId, cardType, cardType);
    if (!started) {
      finishCurrentTurnOrEffects();
    }
    return true;
  }

  function startPower(power, actorId, source, emergencyType = null) {
    const R = rules();
    const actor = getPlayer(actorId) || getPresident();
    if (!power) return false;

    // 1) Okamžité efekty bez čekání na kliknutí cíle
    if (power === R.COMMUNIST_POWERS.FIVE_YEAR_PLAN) {
      state.deck.push(R.createPolicyCard(R.POLICIES.COMMUNIST));
      state.deck.push(R.createPolicyCard(R.POLICIES.COMMUNIST));
      state.deck.push(R.createPolicyCard(R.POLICIES.LIBERAL));
      state.deck = R.shuffle(state.deck);
      addLog('Pětiletka: do balíčku byly přidány 2 komunistické a 1 liberální politika a balíček byl zamíchán.');
      if (typeof callbacks.onBroadcastEvent === 'function') {
        callbacks.onBroadcastEvent('notice', {
          title: 'Pětiletka!',
          body: 'Do balíčku byly přimíchány 2 komunistické a 1 liberální politika.',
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
          reason: 'Přiznání (Confession)',
        });
        addLog(`Přiznání: prezident ${actor.name} musel všem odhalit svou stranu — ${R.PARTY_LABELS[actor.party]}!`);
      }
      state.phase = PHASES.POWER_RESOLUTION;
      state.activePower = {
        type: 'CONFESSION',
        source,
        emergencyType,
        actorId: actor?.id || null,
        label: 'Přiznání prezidenta',
        waitingText: actor
          ? `Prezident ${actor.name} odhaluje všem svou stranu: ${R.PARTY_LABELS[actor.party]}!`
          : 'Přiznání prezidenta.',
        revealParty: actor
          ? { name: actor.name, party: actor.party, partyLabel: R.PARTY_LABELS[actor.party] }
          : null,
      };
      state.announcement = state.activePower.waitingText;
      state.substatus = 'Potvrďte pro pokračování do dalšího kola.';
      emitSync();
      return true;
    }

    if (power === R.COMMUNIST_POWERS.CONGRESS) {
      const communists = state.players.filter((p) => p.party === R.PARTIES.COMMUNIST);
      for (const viewer of communists) {
        for (const other of communists) {
          if (viewer.id === other.id) continue;
          addKnownPlayer(
            viewer,
            other,
            'Komunista',
            other.isOriginalCommunist ? 'Původní komunista' : 'Radikalizovaný komunista'
          );
        }
        pushNotice(
          viewer,
          'Kongres komunistů',
          communists.length > 1
            ? `Spoluhráči ve straně: ${communists
                .filter((c) => c.id !== viewer.id)
                .map((c) => `${c.name} (${c.isOriginalCommunist ? 'původní' : 'radikalizovaný'})`)
                .join(', ')}`
            : 'Zatím jsi jediný komunista.'
        );
      }
      addLog('Kongres komunistů: komunisté se navzájem poznali.');
      state.phase = PHASES.POWER_RESOLUTION;
      state.activePower = {
        type: 'CONGRESS',
        source,
        emergencyType,
        actorId: null,
        label: 'Kongres komunistů',
        waitingText: 'Komunisté se navzájem poznávají…',
      };
      state.announcement = state.activePower.waitingText;
      state.substatus = 'Všichni komunisté vidí aktuální seznam své strany.';
      emitSync();
      return true;
    }

    // 2) Kolektivní komunistické akce (Bugging, Radicalisation)
    if (power === R.COMMUNIST_POWERS.BUGGING || power === R.COMMUNIST_POWERS.RADICALISATION) {
      const voters = getAliveCommunists();
      if (voters.length === 0) {
        addLog(`${R.POWER_LABELS[power]}: žádní živí komunisté nejsou ve hře — akce přeskočena.`);
        return false;
      }
      state.phase = PHASES.POWER_RESOLUTION;
      state.activePower = {
        type: power,
        source,
        emergencyType,
        actorId: null,
        label: R.POWER_LABELS[power],
        waitingText: 'Probíhá tajná akce…',
        communistVotes: {}, // voterId -> targetId
        resolved: false,
      };
      state.announcement = 'Probíhá tajná akce…';
      state.substatus = 'Počkejte, než se dokončí vyhodnocení.';
      emitSync();
      return true;
    }

    // 3) Policy Peek (3 karty)
    if (power === R.FASCIST_POWERS.POLICY_PEEK) {
      ensureDeckSize(3);
      const peekCards = state.deck.slice(0, 3).map(serializeCard);
      addLog(`${actor?.name || 'Hráč'} si tajně prohlédl vrchní 3 karty balíčku.`);
      state.phase = PHASES.POWER_RESOLUTION;
      state.activePower = {
        type: 'POLICY_PEEK',
        source,
        emergencyType,
        actorId: actor?.id || null,
        label: R.POWER_LABELS.POLICY_PEEK,
        waitingText: `${actor?.name || 'Hráč'} si tajně prohlíží vrchní 3 karty balíčku.`,
        peekCards,
      };
      state.announcement = state.activePower.waitingText;
      state.substatus = 'Pořadí karet zůstává nezměněno.';
      emitSync();
      return true;
    }

    // 4) Propaganda (Emergency Power: vrchní 1 karta, ponechat / zahodit)
    if (power === R.EMERGENCY_POWERS.PROPAGANDA) {
      ensureDeckSize(1);
      if (state.deck.length === 0) {
        addLog('Propaganda: balíček je prázdný.');
        return false;
      }
      const topCard = state.deck[0];
      state.phase = PHASES.POWER_RESOLUTION;
      state.activePower = {
        type: 'PROPAGANDA',
        source,
        emergencyType,
        actorId: actor?.id || null,
        label: 'Propaganda',
        waitingText: `${actor?.name || 'Hráč'} se dívá na vrchní kartu balíčku.`,
        topCardId: topCard.id,
        peekCards: [serializeCard(topCard)],
      };
      state.announcement = state.activePower.waitingText;
      state.substatus = 'Může ji ponechat nahoře nebo zahodit.';
      emitSync();
      return true;
    }

    // 5) Presidential Pardon (Article 48)
    if (power === R.EMERGENCY_POWERS.PRESIDENTIAL_PARDON) {
      const marked = state.players.filter((p) => p.alive && p.markedForExecution);
      if (marked.length === 0) {
        addLog('Prezidentská milost: nikdo není označen k popravě — efekt přeskočen.');
        return false;
      }
      state.phase = PHASES.POWER_RESOLUTION;
      state.activePower = {
        type: 'PRESIDENTIAL_PARDON',
        source,
        emergencyType,
        actorId: actor?.id || null,
        label: 'Prezidentská milost',
        waitingText: `${actor?.name || 'Prezident'} vybírá hráče, kterému zruší označení k popravě.`,
      };
      state.announcement = state.activePower.waitingText;
      state.substatus = '';
      emitSync();
      return true;
    }

    // 6) Impeachment (vybere třetí osobu, která uvidí stranu druhého z dvojice P/K)
    if (power === R.EMERGENCY_POWERS.IMPEACHMENT) {
      const isEnabling = emergencyType === R.POLICIES.ENABLING_ACT;
      const subject = isEnabling ? getPresident() : getChancellor();
      const eligibleViewers = getAlivePlayers().filter(
        (p) => p.id !== actor?.id && (!subject || p.id !== subject.id)
      );
      if (!subject || eligibleViewers.length === 0) {
        addLog('Impeachment: není k dispozici žádný vhodný svědek.');
        return false;
      }
      state.phase = PHASES.POWER_RESOLUTION;
      state.activePower = {
        type: 'IMPEACHMENT',
        source,
        emergencyType,
        actorId: actor?.id || null,
        subjectId: subject.id,
        label: 'Impeachment',
        waitingText: `${actor?.name || 'Hráč'} vybírá, kdo uvidí stranickou kartu hráče ${subject.name}.`,
      };
      state.announcement = state.activePower.waitingText;
      state.substatus = 'Vybraný hráč nesmí být prezident ani kancléř.';
      emitSync();
      return true;
    }

    // 7) Vyžaduje výběr cíle (Investigate, Special Election, Execution, Marked For Execution)
    if (
      power === R.FASCIST_POWERS.INVESTIGATE ||
      power === R.FASCIST_POWERS.SPECIAL_ELECTION ||
      power === R.FASCIST_POWERS.EXECUTION ||
      power === R.EMERGENCY_POWERS.MARKED_FOR_EXECUTION
    ) {
      const eligible = getPowerTargetCandidates(power, actor?.id);
      if (eligible.length === 0) {
        addLog(`${R.POWER_LABELS[power] || power}: nejsou žádné platné cíle.`);
        return false;
      }
      state.phase = PHASES.POWER_RESOLUTION;
      state.activePower = {
        type: power,
        source,
        emergencyType,
        actorId: actor?.id || null,
        label: R.POWER_LABELS[power] || power,
        waitingText: `${actor?.name || 'Hráč'} provádí akci: ${R.POWER_LABELS[power] || power}.`,
      };
      state.announcement = state.activePower.waitingText;
      state.substatus =
        power === R.EMERGENCY_POWERS.MARKED_FOR_EXECUTION && countFilled(state.trackers?.fascist) >= 3
          ? 'Protože už jsou vyloženy 3+ fašistické politiky, poprava proběhne ihned.'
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

  // ---------- Vyhodnocení vyložení karty ----------
  function enactPolicy(card, options = {}) {
    const R = rules();
    const viaElectionTracker = Boolean(options.viaElectionTracker);
    const actorId = options.actorId || getPresident()?.id || null;
    const type = card.type;

    // Emergency Power vytažená při chaosu se odhodí a líže se další karta
    if (
      viaElectionTracker &&
      (type === R.POLICIES.ARTICLE_48 || type === R.POLICIES.ENABLING_ACT)
    ) {
      state.discard.push(card);
      addLog(`Chaos vyložil ${R.POLICY_LABELS[type]} — při chaosu se neaktivuje, líže se další karta.`);
      const next = drawCards(1)[0];
      if (next) return enactPolicy(next, { viaElectionTracker: true });
      finishCurrentTurnOrEffects();
      return;
    }

    // Emergency Power z ruky prezidenta nebo kancléře
    if (type === R.POLICIES.ARTICLE_48) {
      state.electionTracker = 0;
      return startEmergencyPower(R.POLICIES.ARTICLE_48, getPresident()?.id || actorId);
    }
    if (type === R.POLICIES.ENABLING_ACT) {
      state.electionTracker = 0;
      return startEmergencyPower(R.POLICIES.ENABLING_ACT, getChancellor()?.id || actorId);
    }

    // Anarchista BEZ komunistů
    if (type === R.POLICIES.ANARCHIST && state.config.anarchist === 'without-communists') {
      if (viaElectionTracker) {
        addLog('Vyložena ANARCHISTICKÁ politika z volebního trackeru!');
        return checkWinConditions({ anarchistElectionWin: true });
      }
      state.deck.push(R.createPolicyCard(R.POLICIES.ANARCHIST));
      state.deck = R.shuffle(state.deck);
      state.electionTracker = 0;
      state.lastPresidentId = null;
      state.lastChancellorId = null;
      addLog(
        'Vyložena ANARCHISTICKÁ politika! Do balíčku přidána nová anarchistická karta a automaticky se vyloží vrchní karta balíčku.'
      );
      const top = drawCards(1)[0];
      if (top) {
        return enactPolicy(top, { viaElectionTracker: true });
      }
      finishCurrentTurnOrEffects();
      return;
    }

    // Reset Election Trackeru po běžně vyložené kartě
    if (!viaElectionTracker) {
      state.electionTracker = 0;
    }

    // Liberální / Social Democratic -> Liberální tracker
    if (type === R.POLICIES.LIBERAL || type === R.POLICIES.SOCIAL_DEMOCRATIC) {
      const slot = findNextEmptySlot(state.trackers.liberal);
      if (slot) slot.card = type;
      addLog(
        `${viaElectionTracker ? 'CHAOS: ' : ''}Vyložena ${R.POLICY_LABELS[type]} politika (${countFilled(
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

    // Fašistická / Anti-Communist -> Fašistický tracker
    if (type === R.POLICIES.FASCIST || type === R.POLICIES.ANTI_COMMUNIST) {
      const slot = findNextEmptySlot(state.trackers.fascist);
      if (slot) slot.card = type;
      const fCount = countFilled(state.trackers.fascist);
      addLog(
        `${viaElectionTracker ? 'CHAOS: ' : ''}Vyložena ${R.POLICY_LABELS[type]} politika (${fCount}/${
          state.trackers.fascist.length
        }).`
      );
      if (checkWinConditions()) return;

      // Marked For Execution spouštěč po 3. fašistické politice
      if (resolveMarkedExecutionsIfTriggered()) return;

      // Anti-Communist: prezident použije sílu na slotu a POTOM odebere 1 komunistickou kartu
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

    // Komunistická / Anti-Fascist / Anarchista s komunisty -> Komunistický tracker
    if (
      state.trackers.communist &&
      (type === R.POLICIES.COMMUNIST ||
        type === R.POLICIES.ANTI_FASCIST ||
        type === R.POLICIES.ANARCHIST)
    ) {
      const slot = findNextEmptySlot(state.trackers.communist);
      if (slot) slot.card = type;
      const cCount = countFilled(state.trackers.communist);
      addLog(
        `${viaElectionTracker ? 'CHAOS: ' : ''}Vyložena ${R.POLICY_LABELS[type]} politika (${cCount}/${
          state.trackers.communist.length
        }).`
      );
      if (checkWinConditions()) return;

      if (type === R.POLICIES.ANARCHIST) {
        // Anarchistická karta blokuje sílu na komunistickém slotu
        if (slot) slot.powerConsumed = true;
        addLog('Anarchistická karta zablokovala sílu komunistického trackeru.');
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

  // ---------- Vyhodnocení hlasů ----------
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

    state.phase = PHASES.ELECTION_RESULT;
    addLog(
      `Volba vlády ${pres?.name} + ${chanc?.name}: ${passed ? 'SCHVÁLENA' : 'ZAMÍTNUTA'} (${jaCount} JA / ${neinCount} NEIN).`
    );

    if (passed) {
      state.announcement = `Vláda schválena! (${jaCount} : ${neinCount})`;
      state.substatus = `Prezident ${pres?.name} a kancléř ${chanc?.name} jdou do legislativní fáze.`;
    } else {
      state.electionTracker += 1;
      state.announcement = `Vláda zamítnuta! (${jaCount} : ${neinCount})`;
      state.substatus =
        state.electionTracker >= 3
          ? '3. neúspěšná volba — nastává chaos a vykládá se vrchní karta z balíčku!'
          : `Volební tracker posunut na ${state.electionTracker} / 3.`;
    }

    emitSync();
  }

  function proceedFromElectionResult() {
    if (!state.lastVote) return startNextNomination();
    const R = rules();
    const pres = getPresident();
    const chanc = getChancellor();

    if (state.lastVote.passed) {
      state.lastPresidentId = pres?.id || null;
      state.lastChancellorId = chanc?.id || null;

      // Kontrola výhry Hitlera jako kancléře po 3+ fašistických politikách
      if (chanc && chanc.role === R.ROLES.HITLER && countFilled(state.trackers.fascist) >= 3) {
        state.hitlerBecameChancellorAfter3F = true;
        return checkWinConditions({ hitlerElectedChancellor: true });
      }

      // Legislativní tah prezidenta
      state.presidentHand = drawCards(3);
      state.chancellorHand = [];
      state.lastDiscardedByPresident = null;
      state.phase = PHASES.LEGISLATIVE_PRESIDENT;
      state.announcement = `Prezident ${pres?.name || '—'} vybírá karty`;
      state.substatus = 'Ze 3 karet jednu zahodí a 2 předá kancléři.';
      emitSync();
      return;
    }

    // Neúspěšné volby
    if (state.electionTracker >= 3) {
      state.electionTracker = 0;
      state.lastPresidentId = null;
      state.lastChancellorId = null;
      const top = drawCards(1)[0];
      if (top) {
        enactPolicy(top, { viaElectionTracker: true });
        return;
      }
    }

    startNextNomination();
  }

  // ---------- Vyhodnocení kolektivního hlasování komunistů ----------
  function resolveCommunistChoice(targetId) {
    const R = rules();
    const power = state.activePower;
    if (!power || power.resolved) return;

    const target = getPlayer(targetId);
    const voters = getAliveCommunists();
    power.resolved = true;

    if (power.type === R.COMMUNIST_POWERS.BUGGING) {
      for (const comm of voters) {
        addKnownPlayer(comm, target, R.PARTY_LABELS[target.party], 'Zjištěno odposlechem');
        pushNotice(
          comm,
          'Výsledek odposlechu (Bugging)',
          `Stranická karta hráče ${target.name} je: ${R.PARTY_LABELS[target.party]}.`,
          { name: target.name, party: target.party, partyLabel: R.PARTY_LABELS[target.party] }
        );
      }
      addLog('Odposlech (Bugging) byl dokončen.');
    } else if (power.type === R.COMMUNIST_POWERS.RADICALISATION) {
      const protectedRole =
        target.role === R.ROLES.HITLER || target.role === R.ROLES.CAPITALIST;

      if (protectedRole) {
        pushNotice(
          target,
          'Pokus o radikalizaci',
          `Někdo se tě pokusil radikalizovat, ale jako ${R.ROLE_LABELS[target.role]} zůstáváš věrný své straně.`
        );
      } else if (target.party === R.PARTIES.COMMUNIST) {
        pushNotice(
          target,
          'Pokus o radikalizaci',
          'Někdo se tě pokusil radikalizovat — už však jsi členem Komunistů.'
        );
      } else {
        target.party = R.PARTIES.COMMUNIST;
        target.wasRadicalised = true;
        pushNotice(
          target,
          'Byl jsi radikalizován!',
          'Tvá stranická karta byla vyměněna za komunistickou. Od teď vyhráváš s Komunisty!'
        );
      }

      // Komunisté dostanou jen neutrální zprávu — neprozradí úspěch ani Hitlera/Kapitalistu
      for (const comm of voters) {
        pushNotice(
          comm,
          'Radikalizace proběhla',
          'Akce proběhla. Výsledek zůstává tajný.'
        );
      }
      addLog('Radikalizace byla dokončena.');
    }

    // Krátká jednotná pauza, aby ostatní nepoznali nic z rychlosti klikání
    state.announcement = 'Tajná akce dokončena.';
    state.substatus = 'Pokračování do dalšího kola…';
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
        // Při rovnosti hlasů vyčkají, až se domluví (nebo hostitel vynutí)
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

  // ---------- Veřejný stav (TV + všechny mobily, bez tajných rolí) ----------
  function getPublicState() {
    const R = rules();
    const validation =
      state.phase === PHASES.LOBBY
        ? R.validateConfig(state.players.length, state.config)
        : null;

    const pres = getPresident();
    const chanc = getChancellor();

    let hostCanAdvance = false;
    let hostAdvanceLabel = 'Pokračovat';

    if (state.phase === PHASES.ROLE_REVEAL) {
      hostCanAdvance = true;
      hostAdvanceLabel = 'Zahájit 1. kolo';
    } else if (state.phase === PHASES.ELECTION) {
      hostCanAdvance = true;
      hostAdvanceLabel = 'Uzavřít hlasování';
    } else if (state.phase === PHASES.ELECTION_RESULT) {
      hostCanAdvance = true;
      hostAdvanceLabel = 'Pokračovat';
    } else if (state.phase === PHASES.POWER_RESOLUTION && state.activePower) {
      const t = state.activePower.type;
      if (t === 'CONFESSION' || t === 'CONGRESS' || t === 'POLICY_PEEK') {
        hostCanAdvance = true;
        hostAdvanceLabel = 'Pokračovat';
      } else if (t === R.COMMUNIST_POWERS.BUGGING || t === R.COMMUNIST_POWERS.RADICALISATION) {
        hostCanAdvance = !state.activePower.resolved;
        hostAdvanceLabel = 'Vynutit vyhodnocení';
      }
    }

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

  // ---------- Privátní stav pro konkrétního hráče ----------
  function buildPlayerAction(player) {
    const R = rules();
    const pres = getPresident();
    const chanc = getChancellor();
    const isPres = Boolean(pres && pres.id === player.id);
    const isChanc = Boolean(chanc && chanc.id === player.id);

    if (state.phase === PHASES.LOBBY) return null;
    if (state.phase === PHASES.GAME_OVER) return null;

    if (state.phase === PHASES.ROLE_REVEAL) {
      const ready = state.readyIds.includes(player.id);
      return {
        kind: 'ROLE_REVEAL_WAIT',
        title: ready ? 'Jsi připravený' : 'Prohlédni si svou roli',
        desc: ready
          ? 'Čeká se, až hostitel spustí první kolo.'
          : 'Podrž tlačítko výše pro zobrazení tajné role a pak potvrď připravenost.',
        ackLabel: ready ? null : 'Mám roli nastudovanou (Připraven)',
      };
    }

    if (!player.alive) {
      return {
        kind: 'WAIT',
        title: 'Jsi vyřazen ze hry',
        desc: 'Můžeš hru dál sledovat, ale nemůžeš mluvit, hlasovat ani kandidovat.',
      };
    }

    if (state.phase === PHASES.NOMINATION) {
      if (isPres) {
        const eligible = getEligibleChancellors();
        return {
          kind: 'NOMINATE',
          title: 'Nominuj kancléře',
          desc: 'Vyber hráče, se kterým chceš sestavit vládu.',
          targets: eligible.map((p) => ({ id: p.id, name: p.name })),
        };
      }
      return {
        kind: 'WAIT',
        title: 'Čeká se na nominaci',
        desc: `Prezident ${pres?.name || '—'} vybírá kandidáta na kancléře.`,
      };
    }

    if (state.phase === PHASES.ELECTION) {
      const myVote = state.votes[player.id] || null;
      if (myVote) {
        return {
          kind: 'WAIT',
          title: `Hlasoval jsi: ${myVote}`,
          desc: 'Čeká se na ostatní hráče. Výsledek se odhalí najednou.',
        };
      }
      return {
        kind: 'VOTE',
        title: 'Hlasování o vládě',
        desc: `Prezident: ${pres?.name || '—'} • Kancléř: ${chanc?.name || '—'}`,
      };
    }

    if (state.phase === PHASES.ELECTION_RESULT) {
      return {
        kind: 'WAIT',
        title: state.lastVote?.passed ? 'Vláda schválena!' : 'Vláda zamítnuta',
        desc: 'Podívej se na výsledek na hlavní obrazovce.',
      };
    }

    if (state.phase === PHASES.LEGISLATIVE_PRESIDENT) {
      if (isPres) {
        const hasA48 = state.presidentHand.some((c) => c.type === R.POLICIES.ARTICLE_48);
        return {
          kind: 'PRES_LEGISLATIVE',
          title: 'Vyber kartu k ZAHOZENÍ',
          desc: 'Zvolenou kartu zahodíš a zbývající 2 předáš kancléři.' +
            (hasA48 ? ' Kartu Article 48 můžeš místo toho rovnou aktivovat.' : ''),
          cards: state.presidentHand.map((c) => ({
            ...serializeCard(c),
            canPlayEmergency: c.type === R.POLICIES.ARTICLE_48,
          })),
          canPlayArticle48: hasA48,
        };
      }
      return {
        kind: 'WAIT',
        title: 'Legislativní fáze',
        desc: `Prezident ${pres?.name || '—'} si vybírá ze 3 karet.`,
      };
    }

    if (state.phase === PHASES.LEGISLATIVE_CHANCELLOR) {
      if (isChanc) {
        const vetoUnlocked =
          countFilled(state.trackers?.fascist) >= state.trackers?.vetoAfterFascist &&
          !state.vetoRejectedThisRound;
        return {
          kind: 'CHANC_LEGISLATIVE',
          title: 'Vyber kartu k VYLOŽENÍ',
          desc: 'Zvolená karta bude okamžitě vyložena (nebo aktivována jako Emergency Power).',
          cards: state.chancellorHand.map(serializeCard),
          canProposeVeto: vetoUnlocked,
        };
      }
      return {
        kind: 'WAIT',
        title: 'Legislativní fáze',
        desc: `Kancléř ${chanc?.name || '—'} vybírá jednu ze 2 karet k vyložení.`,
      };
    }

    if (state.phase === PHASES.LEGISLATIVE_VETO) {
      if (isPres) {
        return {
          kind: 'PRES_VETO',
          title: 'Kancléř navrhuje VETO',
          desc: 'Pokud souhlasíš, obě karty se zahodí a volební tracker se posune o 1.',
        };
      }
      return {
        kind: 'WAIT',
        title: 'Veto',
        desc: `Čeká se, jak prezident ${pres?.name || '—'} rozhodne o návrhu veta.`,
      };
    }

    if (state.phase === PHASES.POWER_RESOLUTION && state.activePower) {
      const p = state.activePower;

      // Kolektivní komunistické síly
      if (p.type === R.COMMUNIST_POWERS.BUGGING || p.type === R.COMMUNIST_POWERS.RADICALISATION) {
        if (!isCommunistVoter(player) || p.resolved) {
          return {
            kind: 'WAIT',
            title: 'Tajná akce',
            desc: 'Probíhá tajná akce… Počkej prosím.',
          };
        }
        const candidates = getPowerTargetCandidates(p.type, player.id);
        const mySel = p.communistVotes[player.id] || null;
        return {
          kind: 'COMMUNIST_VOTE',
          title: p.type === R.COMMUNIST_POWERS.BUGGING ? 'Odposlech (Bugging)' : 'Radikalizace',
          desc:
            p.type === R.COMMUNIST_POWERS.BUGGING
              ? 'Domluvte se s komunisty a vyberte hráče, jehož stranu chcete vidět.'
              : 'Vyberte hráče, kterého změníte na komunistu (Hitler a Kapitalista jsou chráněni).',
          mySelection: mySel,
          targets: candidates.map((cand) => {
            const votesFrom = Object.entries(p.communistVotes)
              .filter(([, tid]) => tid === cand.id)
              .map(([vid]) => getPlayer(vid)?.name || '?');
            return { id: cand.id, name: cand.name, votesFrom };
          }),
        };
      }

      if (p.type === 'CONFESSION') {
        return {
          kind: isPres ? 'INFO_ACK' : 'WAIT',
          title: 'Přiznání prezidenta',
          desc: p.waitingText,
          revealParty: p.revealParty || null,
          ackLabel: isPres ? 'Rozumím, pokračovat' : null,
        };
      }

      if (p.type === 'CONGRESS') {
        return {
          kind: isCommunistVoter(player) ? 'INFO_ACK' : 'WAIT',
          title: 'Kongres komunistů',
          desc: isCommunistVoter(player)
            ? 'Zkontroluj si seznam své strany v sekci známých hráčů.'
            : 'Probíhá kongres komunistů…',
          ackLabel: isCommunistVoter(player) ? 'Pokračovat' : null,
        };
      }

      // Akce pro jednoho aktéra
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
          title: 'Pohled na vrchní 3 karty',
          desc: 'Pořadí zleva doprava (vrchní karta první):',
          peekCards: p.peekCards || [],
          ackLabel: 'Zavřít a pokračovat',
        };
      }

      if (p.type === 'PROPAGANDA') {
        return {
          kind: 'PROPAGANDA',
          title: 'Propaganda (vrchní karta)',
          desc: 'Chceš tuhle kartu ponechat na vrcholu balíčku, nebo ji zahodit?',
          peekCards: p.peekCards || [],
        };
      }

      if (p.type === 'SOC_DEM_REMOVE') {
        return {
          kind: 'SOC_DEM',
          title: 'Sociálně demokratická politika',
          desc: 'Vyber, ze kterého trackeru chceš odstranit poslední položenou kartu.',
          socDemOptions: ['FASCIST', 'COMMUNIST'],
        };
      }

      // Výběr cíle (Investigate, Special Election, Execution, Marked For Execution, Pardon, Impeachment)
      const candidates = getPowerTargetCandidates(p.type, player.id);
      return {
        kind: 'TARGET_SELECT',
        title: p.label,
        desc:
          p.type === R.EMERGENCY_POWERS.IMPEACHMENT
            ? `Vyber hráče, který tajně uvidí stranickou kartu hráče ${getPlayer(p.subjectId)?.name || '—'}.`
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

  // ---------- Správa hráčů a lobby ----------
  function canAcceptJoin({ isReconnect, playerId }) {
    if (isReconnect && playerId && getPlayer(playerId)) return { ok: true };
    if (state.phase !== PHASES.LOBBY) {
      return { ok: false, error: 'Hra už běží.' };
    }
    if (state.players.length >= 20) {
      return { ok: false, error: 'Místnost je plná (max. 20 hráčů).' };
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
    state.announcement = 'Čeká se na hráče v lobby…';
    emitSync();
  }

  // ---------- Start hry ----------
  function startGame() {
    const R = rules();
    if (state.phase !== PHASES.LOBBY) {
      return { ok: false, error: 'Hra už běží.' };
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

    // Přeházet pořadí sezení? Ponecháme stabilní pořadí připojení a vybereme náhodného 1. prezidenta
    state.players = R.shuffle(state.players);
    state.presidentIndex = Math.floor(Math.random() * state.players.length);

    // Rozdat role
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

    // Počáteční znalosti
    const fascists = state.players.filter((p) => p.party === R.PARTIES.FASCIST);
    const communists = state.players.filter((p) => p.party === R.PARTIES.COMMUNIST);
    const hitler = state.players.find((p) => p.role === R.ROLES.HITLER);
    const playerCount = state.players.length;

    for (const f of fascists) {
      if (f.role === R.ROLES.HITLER) {
        // V malých hrách (<= 6 hráčů) Hitler zná fašisty
        if (playerCount <= 6) {
          for (const other of fascists) {
            if (other.id !== f.id) addKnownPlayer(f, other, 'Fašista');
          }
        }
      } else {
        // Fašista i Monarchista znají Hitlera i ostatní členy fašistické strany (Monarchista je skrytý jako Fašista)
        if (hitler) addKnownPlayer(f, hitler, 'Hitler');
        for (const other of fascists) {
          if (other.id !== f.id && other.role !== R.ROLES.HITLER) {
            addKnownPlayer(f, other, 'Fašista');
          }
        }
      }
    }

    if (validation.communistsKnowEachOther) {
      for (const c of communists) {
        for (const other of communists) {
          if (other.id !== c.id) addKnownPlayer(c, other, 'Komunista');
        }
      }
    }

    // Postavit trackery a balíčky
    state.trackers = validation.trackers;
    state.deck = R.buildPolicyDeck(playerCount, state.config);
    state.discard = [];
    state.unusedArticle48Powers = R.shuffle(R.ARTICLE_48_POOL);
    state.unusedEnablingActPowers = R.shuffle(R.ENABLING_ACT_POOL);

    state.phase = PHASES.ROLE_REVEAL;
    state.announcement = 'Role byly rozdány!';
    state.substatus = 'Každý hráč si na mobilu tajně zobrazí svou roli a potvrdí připravenost.';
    addLog(`Hra zahájena (${playerCount} hráčů).`);

    emitSync();
    return { ok: true };
  }

  // ---------- Zpracování akcí od hráčů ----------
  function handleAction(playerId, action, payload = {}) {
    const R = rules();
    const player = getPlayer(playerId);
    if (!player) return { ok: false, error: 'Neznámý hráč.' };

    // Vždy umožnit odkliknutí soukromého upozornění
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
      return { ok: false, error: 'Vyřazený hráč nemůže provádět akce.' };
    }

    const pres = getPresident();
    const chanc = getChancellor();

    switch (action) {
      case 'NOMINATE_CHANCELLOR': {
        if (state.phase !== PHASES.NOMINATION || pres?.id !== player.id) {
          return { ok: false, error: 'Nyní nemůžeš nominovat kancléře.' };
        }
        const eligible = getEligibleChancellors();
        const target = eligible.find((p) => p.id === payload?.targetId);
        if (!target) return { ok: false, error: 'Tento hráč nemůže být nominován.' };

        state.chancellorId = target.id;
        state.votes = {};
        state.phase = PHASES.ELECTION;
        state.announcement = `Hlasování: ${pres.name} + ${target.name}`;
        state.substatus = 'Všichni živí hráči hlasují tajně na svých mobilech (JA! / NEIN).';
        emitSync();
        return { ok: true };
      }

      case 'CAST_VOTE': {
        if (state.phase !== PHASES.ELECTION) {
          return { ok: false, error: 'Teď se nehlasuje.' };
        }
        const vote = payload?.vote;
        if (vote !== 'JA' && vote !== 'NEIN') {
          return { ok: false, error: 'Neplatný hlas.' };
        }
        state.votes[player.id] = vote;
        const allAliveVoted = getAlivePlayers().every((p) => Boolean(state.votes[p.id]));
        if (allAliveVoted) {
          resolveElectionVotes();
        } else {
          emitSync();
        }
        return { ok: true };
      }

      case 'PRESIDENT_DISCARD': {
        if (state.phase !== PHASES.LEGISLATIVE_PRESIDENT || pres?.id !== player.id) {
          return { ok: false, error: 'Nyní nemůžeš odhazovat kartu.' };
        }
        const idx = state.presidentHand.findIndex((c) => c.id === payload?.cardId);
        if (idx < 0) return { ok: false, error: 'Karta nenalezena v ruce.' };

        const [discarded] = state.presidentHand.splice(idx, 1);
        state.discard.push(discarded);
        state.lastDiscardedByPresident = discarded;
        state.chancellorHand = state.presidentHand.slice();
        state.presidentHand = [];
        state.phase = PHASES.LEGISLATIVE_CHANCELLOR;
        state.announcement = `Kancléř ${chanc?.name || '—'} vybírá politiku`;
        state.substatus = 'Prezident předal 2 karty kancléři.';
        emitSync();
        return { ok: true };
      }

      case 'PRESIDENT_PLAY_EMERGENCY': {
        if (state.phase !== PHASES.LEGISLATIVE_PRESIDENT || pres?.id !== player.id) {
          return { ok: false, error: 'Nyní nemůžeš aktivovat Article 48.' };
        }
        const idx = state.presidentHand.findIndex(
          (c) => c.id === payload?.cardId && c.type === R.POLICIES.ARTICLE_48
        );
        if (idx < 0) return { ok: false, error: 'Article 48 není v ruce.' };

        const [card] = state.presidentHand.splice(idx, 1);
        // Zbývající karty jdou na odhazovací hromádku
        state.discard.push(...state.presidentHand);
        state.presidentHand = [];
        state.chancellorHand = [];
        state.lastDiscardedByPresident = null;
        enactPolicy(card, { actorId: player.id });
        return { ok: true };
      }

      case 'CHANCELLOR_ENACT': {
        if (state.phase !== PHASES.LEGISLATIVE_CHANCELLOR || chanc?.id !== player.id) {
          return { ok: false, error: 'Nyní nemůžeš vyložit kartu.' };
        }
        const idx = state.chancellorHand.findIndex((c) => c.id === payload?.cardId);
        if (idx < 0) return { ok: false, error: 'Karta nenalezena v ruce.' };

        const [chosen] = state.chancellorHand.splice(idx, 1);
        state.discard.push(...state.chancellorHand);
        state.chancellorHand = [];
        enactPolicy(chosen, { actorId: pres?.id || player.id });
        return { ok: true };
      }

      case 'CHANCELLOR_PROPOSE_VETO': {
        if (state.phase !== PHASES.LEGISLATIVE_CHANCELLOR || chanc?.id !== player.id) {
          return { ok: false, error: 'Nyní nemůžeš navrhnout veto.' };
        }
        if (
          countFilled(state.trackers?.fascist) < state.trackers?.vetoAfterFascist ||
          state.vetoRejectedThisRound
        ) {
          return { ok: false, error: 'Veto momentálně není povoleno.' };
        }
        state.phase = PHASES.LEGISLATIVE_VETO;
        state.announcement = `Kancléř ${chanc.name} navrhuje VETO`;
        state.substatus = `Rozhoduje prezident ${pres?.name || '—'}.`;
        emitSync();
        return { ok: true };
      }

      case 'PRESIDENT_VETO_RESPONSE': {
        if (state.phase !== PHASES.LEGISLATIVE_VETO || pres?.id !== player.id) {
          return { ok: false, error: 'Nyní nemůžeš rozhodovat o vetu.' };
        }
        if (payload?.accept) {
          state.discard.push(...state.chancellorHand);
          state.chancellorHand = [];
          state.electionTracker += 1;
          addLog(
            `VETO přijato! Obě karty odhozeny, volební tracker: ${state.electionTracker}/3.`
          );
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
          state.announcement = `Prezident veto zamítl — rozhoduje ${chanc?.name || 'kancléř'}`;
          state.substatus = 'Kancléř musí jednu ze dvou karet vyložit.';
          addLog('VETO zamítnuto prezidentem.');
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
          return { ok: false, error: 'Neplatná akce.' };
        }
        const decision = payload?.decision;
        if (decision === 'DISCARD') {
          const card = state.deck.shift();
          if (card) state.discard.push(card);
          addLog(`Propaganda: ${player.name} zahodil vrchní kartu balíčku.`);
        } else {
          addLog(`Propaganda: ${player.name} ponechal vrchní kartu na vrcholu balíčku.`);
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
          return { ok: false, error: 'Neplatná akce.' };
        }
        const trackerKey = payload?.tracker === 'FASCIST' ? 'fascist' : 'communist';
        const removed = removeLastPolicyFromTracker(trackerKey);
        if (removed) {
          addLog(
            `Sociálně demokratická politika: prezident odebral kartu (${R.POLICY_LABELS[removed] || removed}) z ${
              trackerKey === 'fascist' ? 'fašistického' : 'komunistického'
            } trackeru.`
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
          return { ok: false, error: 'Neplatná akce.' };
        }
        if (!isCommunistVoter(player)) {
          return { ok: false, error: 'Tuhle akci provádí jen komunisté.' };
        }
        const target = getPlayer(payload?.targetId);
        if (!target || !target.alive) {
          return { ok: false, error: 'Neplatný cíl.' };
        }
        p.communistVotes[player.id] = target.id;
        tryResolveCommunistVotes(false);
        return { ok: true };
      }

      case 'SUBMIT_POWER_TARGET': {
        const p = state.activePower;
        if (state.phase !== PHASES.POWER_RESOLUTION || !p || p.actorId !== player.id) {
          return { ok: false, error: 'Neplatná akce.' };
        }
        const candidates = getPowerTargetCandidates(p.type, player.id);
        const target = candidates.find((c) => c.id === payload?.targetId);
        if (!target) return { ok: false, error: 'Neplatný cíl.' };

        if (p.type === R.FASCIST_POWERS.INVESTIGATE) {
          state.investigatedIds.push(target.id);
          addKnownPlayer(player, target, R.PARTY_LABELS[target.party], 'Vyšetření strany');
          pushNotice(
            player,
            'Výsledek vyšetření',
            `Stranická karta hráče ${target.name} je: ${R.PARTY_LABELS[target.party]}.`,
            { name: target.name, party: target.party, partyLabel: R.PARTY_LABELS[target.party] }
          );
          addLog(`Vyšetření: prezident ${player.name} prověřil stranu hráče ${target.name}.`);
          state.activePower = null;
          finishCurrentTurnOrEffects();
          return { ok: true };
        }

        if (p.type === R.FASCIST_POWERS.SPECIAL_ELECTION) {
          if (state.specialElectionReturnFromIndex === null) {
            state.specialElectionReturnFromIndex = state.presidentIndex;
          }
          const targetIdx = state.players.findIndex((pl) => pl.id === target.id);
          addLog(`Mimořádné volby: dalším prezidentem je ${target.name}!`);
          state.activePower = null;
          if (!checkWinConditions() && !processPendingEffects()) {
            startNextNomination(targetIdx);
          }
          return { ok: true };
        }

        if (p.type === R.FASCIST_POWERS.EXECUTION) {
          const ended = executePlayer(target, `popraven hráčem ${player.name}`);
          if (ended) return { ok: true };
          state.activePower = null;
          finishCurrentTurnOrEffects();
          return { ok: true };
        }

        if (p.type === R.EMERGENCY_POWERS.MARKED_FOR_EXECUTION) {
          target.markedForExecution = true;
          addLog(`Označen k popravě: ${player.name} označil hráče ${target.name}.`);
          if (resolveMarkedExecutionsIfTriggered()) return { ok: true };
          state.activePower = null;
          finishCurrentTurnOrEffects();
          return { ok: true };
        }

        if (p.type === R.EMERGENCY_POWERS.PRESIDENTIAL_PARDON) {
          target.markedForExecution = false;
          addLog(`Prezidentská milost: ${player.name} zrušil označení k popravě pro hráče ${target.name}.`);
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
              'Impeachment — tajné odhalení',
              `Hráč ${subject.name} ti musí ukázat svou stranickou kartu: ${R.PARTY_LABELS[subject.party]}.`,
              { name: subject.name, party: subject.party, partyLabel: R.PARTY_LABELS[subject.party] }
            );
            addLog(
              `Impeachment: ${player.name} určil, že hráč ${target.name} tajně uvidí stranickou kartu hráče ${subject.name}.`
            );
          }
          state.activePower = null;
          finishCurrentTurnOrEffects();
          return { ok: true };
        }

        return { ok: false, error: 'Nepodporovaný typ síly.' };
      }

      case 'ACK_POWER': {
        const p = state.activePower;
        if (state.phase !== PHASES.POWER_RESOLUTION || !p) {
          return { ok: false, error: 'Žádná aktivní síla.' };
        }
        const canAck =
          p.actorId === player.id ||
          (p.type === 'CONGRESS' && isCommunistVoter(player));
        if (!canAck) return { ok: false, error: 'Tuhle akci potvrzuje jiný hráč.' };

        state.activePower = null;
        finishCurrentTurnOrEffects();
        return { ok: true };
      }

      default:
        return { ok: false, error: `Neznámá akce: ${action}` };
    }
  }

  // ---------- Hostitelské tlačítko „Pokračovat / Vynutit krok“ ----------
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
      if (t === 'CONFESSION' || t === 'CONGRESS' || t === 'POLICY_PEEK') {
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

  // ---------- Uložení a obnova (např. při F5 u hostitele) ----------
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
    // Po obnovení stránky všichni čekají na reconnect
    for (const p of state.players) p.connected = false;
    logSeq = snapshot.logSeq || 1;
    noticeSeq = snapshot.noticeSeq || 1;
    emitSync();
    return true;
  }

  // ---------- Inicializace ----------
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

  // ---------- Veřejné API ----------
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
