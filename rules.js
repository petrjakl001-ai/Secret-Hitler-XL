/* =========================================================
   Secret Hitler XL — rules.js
   Čistá datová vrstva a pravidla (tabulky rolí, trackery,
   balíčky politik, Emergency Powers, validátor konfigurace).
   Exportuje globální objekt window.SHRules (i module.exports).
   ========================================================= */

(function (global) {
  'use strict';

  // ---------- Výčty stran, rolí, karet a sil ----------
  const PARTIES = Object.freeze({
    LIBERAL: 'LIBERAL',
    FASCIST: 'FASCIST',
    COMMUNIST: 'COMMUNIST',
  });

  const ROLES = Object.freeze({
    LIBERAL: 'LIBERAL',
    FASCIST: 'FASCIST',
    HITLER: 'HITLER',
    COMMUNIST: 'COMMUNIST',
    CAPITALIST: 'CAPITALIST',
    ANARCHIST: 'ANARCHIST',
    MONARCHIST: 'MONARCHIST', // v úvodu PDF zmiňován i jako Nationalist
  });

  const POLICIES = Object.freeze({
    LIBERAL: 'LIBERAL',
    FASCIST: 'FASCIST',
    COMMUNIST: 'COMMUNIST',
    ANARCHIST: 'ANARCHIST',
    ANTI_COMMUNIST: 'ANTI_COMMUNIST',
    ANTI_FASCIST: 'ANTI_FASCIST',
    SOCIAL_DEMOCRATIC: 'SOCIAL_DEMOCRATIC',
    ARTICLE_48: 'ARTICLE_48',
    ENABLING_ACT: 'ENABLING_ACT',
  });

  // Fašistické síly (standardní Secret Hitler; XL PDF je nemění)
  const FASCIST_POWERS = Object.freeze({
    POLICY_PEEK: 'POLICY_PEEK',
    INVESTIGATE: 'INVESTIGATE',
    SPECIAL_ELECTION: 'SPECIAL_ELECTION',
    EXECUTION: 'EXECUTION',
  });

  // Komunistické síly z PDF
  const COMMUNIST_POWERS = Object.freeze({
    BUGGING: 'BUGGING',
    RADICALISATION: 'RADICALISATION',
    FIVE_YEAR_PLAN: 'FIVE_YEAR_PLAN',
    CONGRESS: 'CONGRESS',
    CONFESSION: 'CONFESSION',
  });

  // Emergency Powers karty (Article 48 = prezident, Enabling Act = kancléř)
  const EMERGENCY_POWERS = Object.freeze({
    PROPAGANDA: 'PROPAGANDA',
    POLICY_PEEK: 'POLICY_PEEK',
    IMPEACHMENT: 'IMPEACHMENT',
    MARKED_FOR_EXECUTION: 'MARKED_FOR_EXECUTION',
    EXECUTION: 'EXECUTION',
    PRESIDENTIAL_PARDON: 'PRESIDENTIAL_PARDON',
    VOTE_OF_NO_CONFIDENCE: 'VOTE_OF_NO_CONFIDENCE',
  });

  const ARTICLE_48_POOL = Object.freeze([
    EMERGENCY_POWERS.PROPAGANDA,
    EMERGENCY_POWERS.POLICY_PEEK,
    EMERGENCY_POWERS.IMPEACHMENT,
    EMERGENCY_POWERS.MARKED_FOR_EXECUTION,
    EMERGENCY_POWERS.EXECUTION,
    EMERGENCY_POWERS.PRESIDENTIAL_PARDON,
  ]);

  const ENABLING_ACT_POOL = Object.freeze([
    EMERGENCY_POWERS.PROPAGANDA,
    EMERGENCY_POWERS.POLICY_PEEK,
    EMERGENCY_POWERS.IMPEACHMENT,
    EMERGENCY_POWERS.MARKED_FOR_EXECUTION,
    EMERGENCY_POWERS.EXECUTION,
    EMERGENCY_POWERS.VOTE_OF_NO_CONFIDENCE,
  ]);

  // ---------- České popisky pro UI ----------
  const PARTY_LABELS = Object.freeze({
    LIBERAL: 'Liberálové',
    FASCIST: 'Fašisté',
    COMMUNIST: 'Komunisté',
  });

  const ROLE_LABELS = Object.freeze({
    LIBERAL: 'Liberál',
    FASCIST: 'Fašista',
    HITLER: 'Hitler',
    COMMUNIST: 'Komunista',
    CAPITALIST: 'Kapitalista',
    ANARCHIST: 'Anarchista',
    MONARCHIST: 'Monarchista',
  });

  const POLICY_LABELS = Object.freeze({
    LIBERAL: 'Liberální',
    FASCIST: 'Fašistická',
    COMMUNIST: 'Komunistická',
    ANARCHIST: 'Anarchistická',
    ANTI_COMMUNIST: 'Anti-komunistická',
    ANTI_FASCIST: 'Anti-fašistická',
    SOCIAL_DEMOCRATIC: 'Sociálně demokratická',
    ARTICLE_48: 'Article 48 (Prezident)',
    ENABLING_ACT: 'Enabling Act (Kancléř)',
  });

  const POWER_LABELS = Object.freeze({
    // Fašistické
    POLICY_PEEK: 'Pohled na 3 karty',
    INVESTIGATE: 'Vyšetření strany',
    SPECIAL_ELECTION: 'Mimořádné volby',
    EXECUTION: 'Poprava',
    // Komunistické
    BUGGING: 'Odposlech (Bugging)',
    RADICALISATION: 'Radikalizace',
    FIVE_YEAR_PLAN: 'Pětiletka (+2 C, +1 L)',
    CONGRESS: 'Kongres komunistů',
    CONFESSION: 'Přiznání prezidenta',
    // Emergency
    PROPAGANDA: 'Propaganda (vrchní karta)',
    IMPEACHMENT: 'Odhalení karty (Impeachment)',
    MARKED_FOR_EXECUTION: 'Označen k popravě',
    PRESIDENTIAL_PARDON: 'Prezidentská milost',
    VOTE_OF_NO_CONFIDENCE: 'Vyslovení nedůvěry',
  });

  // ---------- Oficiální tabulky rozdělení rolí ----------
  // S komunisty (PDF: 6–16 hráčů; fašisté jsou vždy BEZ Hitlera)
  const COMMUNIST_RATIOS = Object.freeze({
    6:  { liberal: 3, fascist: 1, hitler: 1, communist: 1 },
    7:  { liberal: 4, fascist: 1, hitler: 1, communist: 1 },
    8:  { liberal: 4, fascist: 2, hitler: 1, communist: 1 },
    9:  { liberal: 4, fascist: 2, hitler: 1, communist: 2 },
    10: { liberal: 5, fascist: 2, hitler: 1, communist: 2 },
    11: { liberal: 5, fascist: 3, hitler: 1, communist: 2 },
    12: { liberal: 6, fascist: 3, hitler: 1, communist: 2 },
    13: { liberal: 6, fascist: 3, hitler: 1, communist: 3 },
    14: { liberal: 7, fascist: 3, hitler: 1, communist: 3 },
    15: { liberal: 7, fascist: 4, hitler: 1, communist: 3 },
    16: { liberal: 7, fascist: 4, hitler: 1, communist: 4 },
  });

  // Základní Secret Hitler bez komunistů (5–10 hráčů)
  const BASE_RATIOS = Object.freeze({
    5:  { liberal: 3, fascist: 1, hitler: 1, communist: 0 },
    6:  { liberal: 4, fascist: 1, hitler: 1, communist: 0 },
    7:  { liberal: 4, fascist: 2, hitler: 1, communist: 0 },
    8:  { liberal: 5, fascist: 2, hitler: 1, communist: 0 },
    9:  { liberal: 5, fascist: 3, hitler: 1, communist: 0 },
    10: { liberal: 6, fascist: 3, hitler: 1, communist: 0 },
  });

  // Neoficiální doporučení pro 17–20 hráčů (PDF tabulka končí u 16)
  const EXTRAPOLATED_XL_RATIOS = Object.freeze({
    17: { liberal: 8, fascist: 4, hitler: 1, communist: 4 },
    18: { liberal: 8, fascist: 5, hitler: 1, communist: 4 },
    19: { liberal: 9, fascist: 5, hitler: 1, communist: 4 },
    20: { liberal: 9, fascist: 5, hitler: 1, communist: 5 },
  });

  // ---------- Presety do konfigurátoru v lobby ----------
  const PRESETS = Object.freeze({
    'classic-xl': {
      communists: true,
      shortComm: false,
      capitalist: false,
      monarchist: false,
      anarchist: 'none',
      antiComm: false,
      antiFasc: false,
      socDem: false,
      lib6: false,
      emergencyMode: 'auto',
      emergencyCount: 0,
      customRatiosEnabled: false,
    },
    'short-comm': {
      communists: true,
      shortComm: true,
      capitalist: false,
      monarchist: false,
      anarchist: 'none',
      antiComm: false,
      antiFasc: false,
      socDem: false,
      lib6: false,
      emergencyMode: 'off',
      emergencyCount: 0,
      customRatiosEnabled: false,
    },
    base: {
      communists: false,
      shortComm: false,
      capitalist: false,
      monarchist: false,
      anarchist: 'none',
      antiComm: false,
      antiFasc: false,
      socDem: false,
      lib6: false,
      emergencyMode: 'off',
      emergencyCount: 0,
      customRatiosEnabled: false,
    },
  });

  function createDefaultConfig() {
    return {
      preset: 'classic-xl',
      ...PRESETS['classic-xl'],
      customRatios: { liberal: 8, fascist: 4, communist: 4 },
    };
  }

  function applyPreset(presetName, currentConfig) {
    const base = currentConfig ? { ...currentConfig } : createDefaultConfig();
    if (!PRESETS[presetName]) {
      return normalizeConfig({ ...base, preset: 'custom' });
    }
    return normalizeConfig({
      ...base,
      ...PRESETS[presetName],
      preset: presetName,
      customRatios: base.customRatios ? { ...base.customRatios } : { liberal: 8, fascist: 4, communist: 4 },
    });
  }

  function clampInt(val, min, max, fallback) {
    const n = Number.parseInt(val, 10);
    if (Number.isNaN(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  // Opraví nekompatibilní přepínače tak, aby UI i server pracovaly se stejnými pravidly
  function normalizeConfig(raw = {}) {
    const cfg = {
      ...createDefaultConfig(),
      ...raw,
      customRatios: {
        liberal: clampInt(raw.customRatios?.liberal, 1, 15, 8),
        fascist: clampInt(raw.customRatios?.fascist, 1, 10, 4),
        communist: clampInt(raw.customRatios?.communist, 0, 10, 4),
      },
    };

    cfg.communists = Boolean(cfg.communists);
    cfg.shortComm = cfg.communists && Boolean(cfg.shortComm);
    cfg.capitalist = cfg.communists && Boolean(cfg.capitalist);
    cfg.monarchist = Boolean(cfg.monarchist);
    cfg.antiComm = cfg.communists && Boolean(cfg.antiComm);
    cfg.antiFasc = cfg.communists && Boolean(cfg.antiFasc);
    cfg.socDem = Boolean(cfg.socDem);
    cfg.lib6 = !cfg.shortComm && Boolean(cfg.lib6);
    cfg.customRatiosEnabled = Boolean(cfg.customRatiosEnabled);

    if (!['none', 'with-communists', 'without-communists'].includes(cfg.anarchist)) {
      cfg.anarchist = 'none';
    }
    if (!cfg.communists && cfg.anarchist === 'with-communists') {
      cfg.anarchist = 'none';
    }
    if (cfg.communists && cfg.anarchist === 'without-communists') {
      cfg.anarchist = 'with-communists';
    }

    if (!['auto', 'off', 'manual'].includes(cfg.emergencyMode)) {
      cfg.emergencyMode = 'auto';
    }
    cfg.emergencyCount = clampInt(cfg.emergencyCount, 0, 6, 0);

    return cfg;
  }

  // ---------- Náhodné míchání (Fisher-Yates s crypto.getRandomValues) ----------
  function randomInt(maxExclusive) {
    if (maxExclusive <= 1) return 0;
    if (global.crypto && typeof global.crypto.getRandomValues === 'function') {
      const limit = Math.floor(0x100000000 / maxExclusive) * maxExclusive;
      const buf = new Uint32Array(1);
      let val;
      do {
        global.crypto.getRandomValues(buf);
        val = buf[0];
      } while (val >= limit);
      return val % maxExclusive;
    }
    return Math.floor(Math.random() * maxExclusive);
  }

  function shuffle(list) {
    const arr = list.slice();
    for (let i = arr.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  // ---------- Poměry rolí ----------
  function getBaseRatios(playerCount, rawConfig) {
    const cfg = normalizeConfig(rawConfig);

    if (cfg.customRatiosEnabled) {
      return {
        liberal: cfg.customRatios.liberal,
        fascist: cfg.customRatios.fascist,
        hitler: 1,
        communist: cfg.communists ? cfg.customRatios.communist : 0,
        isCustom: true,
        isOfficial: false,
      };
    }

    if (cfg.communists) {
      if (COMMUNIST_RATIOS[playerCount]) {
        return { ...COMMUNIST_RATIOS[playerCount], isCustom: false, isOfficial: true };
      }
      if (EXTRAPOLATED_XL_RATIOS[playerCount]) {
        return { ...EXTRAPOLATED_XL_RATIOS[playerCount], isCustom: false, isOfficial: false };
      }
      // Fallback pro náhled mimo rozsah (validátor vrátí chybu)
      return { liberal: 0, fascist: 0, hitler: 1, communist: 0, isCustom: false, isOfficial: false };
    }

    if (BASE_RATIOS[playerCount]) {
      return { ...BASE_RATIOS[playerCount], isCustom: false, isOfficial: true };
    }

    // Extrapolace bez komunistů pro > 10 hráčů (neoficiální)
    if (playerCount > 10 && playerCount <= 20) {
      const fascist = Math.floor((playerCount - 1) / 3);
      const hitler = 1;
      const liberal = playerCount - fascist - hitler;
      return { liberal, fascist, hitler, communist: 0, isCustom: false, isOfficial: false };
    }

    return { liberal: 0, fascist: 0, hitler: 1, communist: 0, isCustom: false, isOfficial: false };
  }

  /**
   * Vytvoří a zamíchá seznam rolí pro daný počet hráčů.
   * Poznámky ke speciálním rolím:
   * - Monarchista nahrazuje 1 fašistu (je ve straně FASCIST).
   * - Anarchista s komunisty nahrazuje 1 komunistu (strana COMMUNIST).
   * - PDF neuvádí výměnu pro Kapitalistu ani Anarchistu bez komunistů;
   *   zde oba nahrazují 1 liberála a nesou kartu strany LIBERAL (Kapitalista
   *   je chráněn proti Radicalisation pomocí kontroly role === CAPITALIST).
   */
  function buildRoleList(playerCount, rawConfig) {
    const cfg = normalizeConfig(rawConfig);
    const ratios = getBaseRatios(playerCount, cfg);

    let liberals = ratios.liberal;
    let fascists = ratios.fascist;
    const hitlers = ratios.hitler;
    let communists = ratios.communist;

    const roles = [];

    if (cfg.monarchist && fascists > 0) {
      fascists -= 1;
      roles.push({ role: ROLES.MONARCHIST, party: PARTIES.FASCIST, isOriginalCommunist: false });
    }

    if (cfg.capitalist && liberals > 0) {
      liberals -= 1;
      roles.push({ role: ROLES.CAPITALIST, party: PARTIES.LIBERAL, isOriginalCommunist: false });
    }

    if (cfg.anarchist === 'with-communists' && communists > 0) {
      communists -= 1;
      roles.push({ role: ROLES.ANARCHIST, party: PARTIES.COMMUNIST, isOriginalCommunist: true });
    } else if (cfg.anarchist === 'without-communists' && liberals > 0) {
      liberals -= 1;
      roles.push({ role: ROLES.ANARCHIST, party: PARTIES.LIBERAL, isOriginalCommunist: false });
    }

    for (let i = 0; i < liberals; i++) {
      roles.push({ role: ROLES.LIBERAL, party: PARTIES.LIBERAL, isOriginalCommunist: false });
    }
    for (let i = 0; i < fascists; i++) {
      roles.push({ role: ROLES.FASCIST, party: PARTIES.FASCIST, isOriginalCommunist: false });
    }
    for (let i = 0; i < hitlers; i++) {
      roles.push({ role: ROLES.HITLER, party: PARTIES.FASCIST, isOriginalCommunist: false });
    }
    for (let i = 0; i < communists; i++) {
      roles.push({ role: ROLES.COMMUNIST, party: PARTIES.COMMUNIST, isOriginalCommunist: true });
    }

    return shuffle(roles);
  }

  // ---------- Trackery ----------
  function makeSlots(powers) {
    return powers.map((power, index) => ({
      index,
      power: power || null,
      card: null,
      powerConsumed: false,
    }));
  }

  function buildTrackers(playerCount, rawConfig) {
    const cfg = normalizeConfig(rawConfig);

    // Liberální tracker (standard 5, zkrácený s komunisty 3, nevýhoda liberálů 6)
    const libLength = cfg.shortComm ? 3 : cfg.lib6 ? 6 : 5;
    const liberal = makeSlots(Array(libLength).fill(null));

    // Fašistický tracker (standardní Secret Hitler síly)
    let fascistPowers;
    if (playerCount <= 6) {
      fascistPowers = [null, null, FASCIST_POWERS.POLICY_PEEK, FASCIST_POWERS.EXECUTION, FASCIST_POWERS.EXECUTION, null];
    } else if (playerCount <= 8) {
      fascistPowers = [null, FASCIST_POWERS.INVESTIGATE, FASCIST_POWERS.SPECIAL_ELECTION, FASCIST_POWERS.EXECUTION, FASCIST_POWERS.EXECUTION, null];
    } else {
      fascistPowers = [
        FASCIST_POWERS.INVESTIGATE,
        FASCIST_POWERS.INVESTIGATE,
        FASCIST_POWERS.SPECIAL_ELECTION,
        FASCIST_POWERS.EXECUTION,
        FASCIST_POWERS.EXECUTION,
        null,
      ];
    }
    const fascist = makeSlots(fascistPowers);

    // Komunistický tracker podle PDF
    let communist = null;
    if (cfg.communists) {
      let commPowers;
      if (cfg.shortComm) {
        // Zkrácená verze: 3 sloty
        commPowers = [
          COMMUNIST_POWERS.CONFESSION,
          COMMUNIST_POWERS.RADICALISATION,
          null,
        ];
      } else if (playerCount <= 8) {
        // 6–8 hráčů: 5 slotů
        commPowers = [
          COMMUNIST_POWERS.BUGGING,
          COMMUNIST_POWERS.RADICALISATION,
          COMMUNIST_POWERS.FIVE_YEAR_PLAN,
          COMMUNIST_POWERS.CONGRESS,
          null,
        ];
      } else if (playerCount <= 10) {
        // 9–10 hráčů: 6 slotů
        commPowers = [
          COMMUNIST_POWERS.BUGGING,
          COMMUNIST_POWERS.RADICALISATION,
          COMMUNIST_POWERS.FIVE_YEAR_PLAN,
          COMMUNIST_POWERS.CONGRESS,
          COMMUNIST_POWERS.CONFESSION,
          null,
        ];
      } else {
        // 11+ hráčů: 6 slotů
        commPowers = [
          null,
          COMMUNIST_POWERS.RADICALISATION,
          COMMUNIST_POWERS.FIVE_YEAR_PLAN,
          COMMUNIST_POWERS.RADICALISATION,
          COMMUNIST_POWERS.CONFESSION,
          null,
        ];
      }
      communist = makeSlots(commPowers);
    }

    return {
      liberal,
      fascist,
      communist,
      vetoAfterFascist: 5,
    };
  }

  // Vzorec z PDF: součet slotů - 1, a -2 navíc pokud hrají komunisté
  function getMaxRecommendedPlayers(trackers, rawConfig) {
    const cfg = normalizeConfig(rawConfig);
    const totalSlots =
      trackers.liberal.length +
      trackers.fascist.length +
      (trackers.communist ? trackers.communist.length : 0);
    return totalSlots - 1 - (cfg.communists ? 2 : 0);
  }

  function getCommunistsKnowEachOtherAtStart(playerCount, rawConfig) {
    const cfg = normalizeConfig(rawConfig);
    return cfg.communists && playerCount >= 11;
  }

  // ---------- Emergency Powers ----------
  function getEmergencyPowerCount(playerCount, rawConfig) {
    const cfg = normalizeConfig(rawConfig);
    let total = 0;

    if (cfg.emergencyMode === 'manual') {
      total = clampInt(cfg.emergencyCount, 0, 6, 0);
    } else if (cfg.emergencyMode === 'auto') {
      if (cfg.communists) {
        total = playerCount > 13 ? (playerCount - 13) * 2 : 0;
      } else {
        total = playerCount > 10 ? playerCount - 10 : 0;
      }
      total = Math.min(6, total);
    }

    // Max 3 Article 48 a 3 Enabling Act
    const article48 = Math.min(3, Math.ceil(total / 2));
    const enablingAct = Math.min(3, total - article48);

    return {
      total: article48 + enablingAct,
      article48,
      enablingAct,
    };
  }

  function getEmergencyPowerPool(cardType) {
    if (cardType === POLICIES.ARTICLE_48) return ARTICLE_48_POOL.slice();
    if (cardType === POLICIES.ENABLING_ACT) return ENABLING_ACT_POOL.slice();
    return [];
  }

  // ---------- Počty a stavba balíčku politik ----------
  function getDeckCounts(playerCount, rawConfig) {
    const cfg = normalizeConfig(rawConfig);
    const counts = {
      [POLICIES.LIBERAL]: 0,
      [POLICIES.FASCIST]: 0,
      [POLICIES.COMMUNIST]: 0,
      [POLICIES.ANARCHIST]: 0,
      [POLICIES.ANTI_COMMUNIST]: 0,
      [POLICIES.ANTI_FASCIST]: 0,
      [POLICIES.SOCIAL_DEMOCRATIC]: 0,
      [POLICIES.ARTICLE_48]: 0,
      [POLICIES.ENABLING_ACT]: 0,
    };

    if (cfg.communists) {
      if (cfg.shortComm) {
        counts[POLICIES.FASCIST] = 10;
        counts[POLICIES.LIBERAL] = 4;
        counts[POLICIES.COMMUNIST] = 6;
      } else if (playerCount === 8) {
        counts[POLICIES.COMMUNIST] = 8;
        counts[POLICIES.LIBERAL] = 6;
        counts[POLICIES.FASCIST] = 9;
      } else {
        counts[POLICIES.COMMUNIST] = 8;
        counts[POLICIES.LIBERAL] = 5;
        counts[POLICIES.FASCIST] = 10;
      }
    } else {
      counts[POLICIES.LIBERAL] = 6;
      counts[POLICIES.FASCIST] = 11;
    }

    // Anarchistické politiky
    if (cfg.anarchist === 'with-communists') {
      const swap = Math.min(2, counts[POLICIES.COMMUNIST]);
      counts[POLICIES.COMMUNIST] -= swap;
      counts[POLICIES.ANARCHIST] += swap;
    } else if (cfg.anarchist === 'without-communists') {
      counts[POLICIES.ANARCHIST] += 3;
    }

    // Anti-politiky (opravený překlep z PDF: Anti-Communist nahrazuje F, Anti-Fascist nahrazuje C)
    if (cfg.antiComm && counts[POLICIES.FASCIST] > 0) {
      counts[POLICIES.FASCIST] -= 1;
      counts[POLICIES.ANTI_COMMUNIST] += 1;
    }
    if (cfg.antiFasc && counts[POLICIES.COMMUNIST] > 0) {
      counts[POLICIES.COMMUNIST] -= 1;
      counts[POLICIES.ANTI_FASCIST] += 1;
    }
    if (cfg.socDem && counts[POLICIES.LIBERAL] > 0) {
      counts[POLICIES.LIBERAL] -= 1;
      counts[POLICIES.SOCIAL_DEMOCRATIC] += 1;
    }

    // Emergency Powers
    const emergency = getEmergencyPowerCount(playerCount, cfg);
    counts[POLICIES.ARTICLE_48] = emergency.article48;
    counts[POLICIES.ENABLING_ACT] = emergency.enablingAct;

    const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
    return { counts, total, emergency };
  }

  let nextCardUid = 1;
  function createPolicyCard(type) {
    return {
      id: `pol_${nextCardUid++}_${type}`,
      type,
    };
  }

  function buildPolicyDeck(playerCount, rawConfig) {
    const { counts } = getDeckCounts(playerCount, rawConfig);
    const deck = [];
    for (const [type, amount] of Object.entries(counts)) {
      for (let i = 0; i < amount; i++) {
        deck.push(createPolicyCard(type));
      }
    }
    return shuffle(deck);
  }

  // ---------- Validátor pro lobby (chyby blokují start, varování informují) ----------
  function validateConfig(playerCount, rawConfig) {
    const cfg = normalizeConfig(rawConfig);
    const errors = [];
    const warnings = [];

    const minPlayers = cfg.communists ? 6 : 5;
    if (playerCount < minPlayers) {
      errors.push(`Pro vybraný režim je potřeba alespoň ${minPlayers} hráčů (aktuálně ${playerCount}).`);
    }
    if (playerCount > 20) {
      errors.push(`Maximální podporovaný počet hráčů je 20 (aktuálně ${playerCount}).`);
    }

    const ratios = getBaseRatios(playerCount, cfg);
    const roleTotal = ratios.liberal + ratios.fascist + ratios.hitler + ratios.communist;

    if (playerCount >= minPlayers && roleTotal !== playerCount) {
      errors.push(`Součet rolí (${roleTotal}) neodpovídá počtu hráčů (${playerCount}).`);
    }

    if (cfg.monarchist && ratios.fascist < 1) {
      errors.push('Monarchista vyžaduje alespoň 1 běžného fašistu k nahrazení.');
    }
    if (cfg.anarchist === 'with-communists' && ratios.communist < 1) {
      errors.push('Anarchista s komunisty vyžaduje alespoň 1 komunistu k nahrazení.');
    }
    if (cfg.capitalist && ratios.liberal < 1) {
      errors.push('Kapitalista vyžaduje alespoň 1 liberála k nahrazení.');
    }
    if (cfg.anarchist === 'without-communists' && ratios.liberal < 1) {
      errors.push('Anarchista vyžaduje alespoň 1 liberála k nahrazení.');
    }
    if (cfg.capitalist && cfg.anarchist === 'without-communists' && ratios.liberal < 2) {
      errors.push('Kapitalista a Anarchista dohromady vyžadují alespoň 2 liberály.');
    }

    const trackers = buildTrackers(Math.max(playerCount, minPlayers), cfg);
    const maxRecommended = getMaxRecommendedPlayers(trackers, cfg);
    const deck = getDeckCounts(Math.max(playerCount, minPlayers), cfg);

    if (playerCount >= minPlayers && !ratios.isOfficial && !ratios.isCustom) {
      warnings.push(
        `Tabulka v pravidlech končí u ${cfg.communists ? 16 : 10} hráčů — použit je neoficiální odhad. Případně zapni „Vlastní poměr rolí“.`
      );
    }

    if (playerCount > maxRecommended) {
      warnings.push(
        `Počet hráčů (${playerCount}) přesahuje doporučené maximum (${maxRecommended}) podle počtu slotů na trackerech. Zvaž 6slotový liberální tracker nebo Anti-politiky.`
      );
    }

    if (cfg.socDem) {
      warnings.push('Social Democratic politika je v pravidlech doporučená jen tehdy, když jsou Liberálové ve výrazné nevýhodě.');
    }

    if (cfg.shortComm && playerCount > 10) {
      warnings.push('Zkrácená verze s 3slotovým trackerem je vhodnější pro menší počet hráčů.');
    }

    if (deck.emergency.total > 0 && rawConfig?.emergencyMode !== 'off') {
      // Čistě informativní detail v summary, bez zbytečného varování
    }

    return {
      ok: errors.length === 0,
      errors,
      warnings,
      config: cfg,
      ratios,
      trackers,
      deck,
      maxRecommended,
      emergency: deck.emergency,
      communistsKnowEachOther: getCommunistsKnowEachOtherAtStart(playerCount, cfg),
    };
  }

  // ---------- Shrnutí pro zobrazení v lobby ----------
  function formatConfigSummary(validation) {
    const { ratios, deck, trackers, maxRecommended, emergency, communistsKnowEachOther, config } = validation;
    const parts = [
      `Role: ${ratios.liberal} L / ${ratios.fascist} F + Hitler` +
        (config.communists ? ` / ${ratios.communist} C` : ''),
      `Sloty: L${trackers.liberal.length} · F${trackers.fascist.length}` +
        (trackers.communist ? ` · C${trackers.communist.length}` : '') +
        ` (doporučené max. ${maxRecommended} hráčů)`,
      `Balíček: ${deck.total} karet` +
        (emergency.total ? ` (včetně ${emergency.total}× Emergency: ${emergency.article48}× A48, ${emergency.enablingAct}× EA)` : ''),
    ];
    if (config.communists) {
      parts.push(
        communistsKnowEachOther
          ? 'Komunisté o sobě na začátku vědí (11+ hráčů).'
          : 'Komunisté o sobě na začátku nevědí (< 11 hráčů).'
      );
    }
    return parts.join(' • ');
  }

  // ---------- Veřejné API ----------
  const SHRules = Object.freeze({
    PARTIES,
    ROLES,
    POLICIES,
    FASCIST_POWERS,
    COMMUNIST_POWERS,
    EMERGENCY_POWERS,
    ARTICLE_48_POOL,
    ENABLING_ACT_POOL,
    PARTY_LABELS,
    ROLE_LABELS,
    POLICY_LABELS,
    POWER_LABELS,
    COMMUNIST_RATIOS,
    BASE_RATIOS,
    EXTRAPOLATED_XL_RATIOS,
    PRESETS,
    createDefaultConfig,
    applyPreset,
    normalizeConfig,
    shuffle,
    getBaseRatios,
    buildRoleList,
    buildTrackers,
    getMaxRecommendedPlayers,
    getCommunistsKnowEachOtherAtStart,
    getEmergencyPowerCount,
    getEmergencyPowerPool,
    getDeckCounts,
    createPolicyCard,
    buildPolicyDeck,
    validateConfig,
    formatConfigSummary,
  });

  global.SHRules = SHRules;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = SHRules;
  }
})(typeof window !== 'undefined' ? window : globalThis);
