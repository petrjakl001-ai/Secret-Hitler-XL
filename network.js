/* =========================================================
   Secret Hitler XL — network.js
   P2P síťová vrstva přes PeerJS (star topologie: hostitel
   drží pravdivý stav hry, hráči posílají pouze akce).
   Exportuje globální objekt window.SHNetwork.
   ========================================================= */

(function (global) {
  'use strict';

  const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const CODE_LENGTH = 4;
  const JOIN_TIMEOUT_MS = 12000;
  const HOST_RETRY_LIMIT = 5;
  const HEARTBEAT_INTERVAL_MS = 15000;
  const HEARTBEAT_TIMEOUT_MS = 45000;
  const MAX_AUTO_RECONNECTS = 3;

  // Přizpůsobitelná konfigurace (před startHost/joinRoom lze změnit přes SHNetwork.configure)
  const config = {
    prefix: 'moje-shxl-2026-', // změň si na vlastní unikátní předponu
    iceServers: null,          // volitelně pole STUN/TURN serverů
    peerOptions: null,         // volitelně vlastní volby pro new Peer(...)
  };

  // Při ?dev=1 v URL používá sessionStorage (snadné testování více hráčů v záložkách)
  function getStorage() {
    try {
      const params = new URLSearchParams(global.location?.search || '');
      return params.get('dev') === '1' ? global.sessionStorage : global.localStorage;
    } catch {
      return null;
    }
  }

  function storageGet(key) {
    try {
      return getStorage()?.getItem(key) || null;
    } catch {
      return null;
    }
  }

  function storageSet(key, value) {
    try {
      getStorage()?.setItem(key, value);
    } catch {
      // ignore (např. zakázané úložiště v anonymním režimu)
    }
  }

  function storageRemove(key) {
    try {
      getStorage()?.removeItem(key);
    } catch {
      // ignore
    }
  }

  // ---------- Pomocné funkce ----------
  function normalizeCode(code) {
    return String(code || '')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, CODE_LENGTH);
  }

  function isValidCode(code) {
    return /^[A-Z0-9]{4}$/.test(code);
  }

  function generateCode(len = CODE_LENGTH) {
    let out = '';
    for (let i = 0; i < len; i++) {
      out += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
    }
    return out;
  }

  function generateId() {
    if (global.crypto && typeof global.crypto.randomUUID === 'function') {
      return global.crypto.randomUUID();
    }
    return `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  }

  function sanitizeName(name) {
    return String(name || '')
      .trim()
      .replace(/\s+/g, ' ')
      .slice(0, 20);
  }

  function getPeerIdForRoom(code) {
    return `${config.prefix}${normalizeCode(code)}`.toLowerCase();
  }

  function getPeerOptions() {
    const opts = {};
    if (Array.isArray(config.iceServers) && config.iceServers.length > 0) {
      opts.config = { iceServers: config.iceServers };
    }
    if (config.peerOptions && typeof config.peerOptions === 'object') {
      Object.assign(opts, config.peerOptions);
    }
    return opts;
  }

  function sendRaw(conn, msg) {
    if (!conn || !conn.open) return false;
    try {
      conn.send(msg);
      return true;
    } catch (err) {
      console.warn('[SHNetwork] Chyba při odesílání:', err);
      return false;
    }
  }

  // ---------- Jednoduchý event emitter ----------
  const listeners = new Map();

  function on(event, handler) {
    if (typeof handler !== 'function') return () => {};
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(handler);
    return () => off(event, handler);
  }

  function off(event, handler) {
    const set = listeners.get(event);
    if (!set) return;
    set.delete(handler);
    if (set.size === 0) listeners.delete(event);
  }

  function emit(event, payload) {
    const set = listeners.get(event);
    if (!set) return;
    for (const fn of Array.from(set)) {
      try {
        fn(payload);
      } catch (err) {
        console.error(`[SHNetwork] Chyba v listeneru "${event}":`, err);
      }
    }
  }

  // ---------- Vnitřní stav ----------
  let mode = 'idle'; // 'idle' | 'host' | 'player'
  let peer = null;
  let roomCode = '';
  let wakeLock = null;

  // Hostitelský stav spojení (oddělený od herních rolí)
  const hostClients = new Map(); // playerId -> { id, name, conn, connected, lastSeen }
  const connToPlayer = new Map(); // DataConnection -> playerId
  let hostRetryCount = 0;
  let hostHeartbeatTimer = null;
  let hostReconnectTimer = null;
  let joinGuard = () => ({ ok: true });

  // Hráčský stav spojení
  let playerConn = null;
  let currentPlayerId = null;
  let currentPlayerName = '';
  let joinTimeout = null;
  let playerHeartbeatTimer = null;
  let playerLastPong = 0;
  let autoReconnectEnabled = false;
  let autoReconnectAttempts = 0;
  let autoReconnectTimer = null;
  let lastJoinTarget = null; // { code, name }
  let isConnecting = false;

  // ---------- Wake Lock (udrží obrazovku TV/hostitele rozsvícenou) ----------
  async function requestWakeLock() {
    if (!global.navigator?.wakeLock?.request) return false;
    try {
      if (wakeLock && !wakeLock.released) return true;
      wakeLock = await global.navigator.wakeLock.request('screen');
      wakeLock.addEventListener?.('release', () => {
        wakeLock = null;
      });
      return true;
    } catch {
      return false;
    }
  }

  async function releaseWakeLock() {
    if (!wakeLock) return;
    try {
      await wakeLock.release();
    } catch {
      // ignore
    }
    wakeLock = null;
  }

  // ---------- Časovače a úklid ----------
  function clearTimers() {
    if (joinTimeout) {
      clearTimeout(joinTimeout);
      joinTimeout = null;
    }
    if (hostHeartbeatTimer) {
      clearInterval(hostHeartbeatTimer);
      hostHeartbeatTimer = null;
    }
    if (hostReconnectTimer) {
      clearTimeout(hostReconnectTimer);
      hostReconnectTimer = null;
    }
    if (playerHeartbeatTimer) {
      clearInterval(playerHeartbeatTimer);
      playerHeartbeatTimer = null;
    }
    if (autoReconnectTimer) {
      clearTimeout(autoReconnectTimer);
      autoReconnectTimer = null;
    }
  }

  function destroyPeerOnly() {
    if (joinTimeout) {
      clearTimeout(joinTimeout);
      joinTimeout = null;
    }
    if (playerHeartbeatTimer) {
      clearInterval(playerHeartbeatTimer);
      playerHeartbeatTimer = null;
    }
    if (playerConn) {
      const oldConn = playerConn;
      playerConn = null;
      try { oldConn.close(); } catch { /* ignore */ }
    }
    if (peer) {
      const oldPeer = peer;
      peer = null;
      try { oldPeer.destroy(); } catch { /* ignore */ }
    }
    isConnecting = false;
  }

  function stop() {
    autoReconnectEnabled = false;
    autoReconnectAttempts = 0;
    lastJoinTarget = null;
    clearTimers();
    destroyPeerOnly();
    connToPlayer.clear();
    hostClients.clear();
    mode = 'idle';
    roomCode = '';
    currentPlayerId = null;
    currentPlayerName = '';
    releaseWakeLock();
    emit('mode:changed', { mode });
  }

  // ---------- Uložené údaje hráče ----------
  function getSavedPlayerId(code) {
    const clean = normalizeCode(code);
    return clean ? storageGet(`shxl_playerId_${clean}`) : null;
  }

  function setSavedPlayerId(code, playerId) {
    const clean = normalizeCode(code);
    if (clean && playerId) storageSet(`shxl_playerId_${clean}`, playerId);
  }

  function forgetPlayerId(code) {
    const clean = normalizeCode(code);
    if (clean) storageRemove(`shxl_playerId_${clean}`);
    if (storageGet('shxl_lastRoom') === clean) {
      storageRemove('shxl_lastRoom');
    }
  }

  function getLastRoom() {
    return storageGet('shxl_lastRoom');
  }

  function getLastName() {
    return storageGet('shxl_lastName') || '';
  }

  function setLastName(name) {
    const clean = sanitizeName(name);
    if (clean) storageSet('shxl_lastName', clean);
  }

  // =========================================================
  // HOSTITELSKÝ REŽIM
  // =========================================================
  function startHostHeartbeat() {
    if (hostHeartbeatTimer) clearInterval(hostHeartbeatTimer);
    hostHeartbeatTimer = setInterval(() => {
      if (mode !== 'host') return;
      const now = Date.now();
      for (const client of hostClients.values()) {
        if (!client.connected || !client.conn) continue;
        if (now - client.lastSeen > HEARTBEAT_TIMEOUT_MS) {
          const deadConn = client.conn;
          client.connected = false;
          client.conn = null;
          connToPlayer.delete(deadConn);
          try { deadConn.close(); } catch { /* ignore */ }
          emit('host:player-disconnect', { playerId: client.id, name: client.name, reason: 'timeout' });
        } else {
          sendRaw(client.conn, { type: 'ping', ts: now });
        }
      }
    }, HEARTBEAT_INTERVAL_MS);
  }

  function scheduleHostSignalingReconnect(instance) {
    if (hostReconnectTimer || mode !== 'host' || peer !== instance) return;
    hostReconnectTimer = setTimeout(() => {
      hostReconnectTimer = null;
      if (mode === 'host' && peer === instance && instance.disconnected && !instance.destroyed) {
        try { instance.reconnect(); } catch { /* ignore */ }
      }
    }, 2000);
  }

  function handleHostIncomingMessage(conn, raw) {
    if (!raw || typeof raw !== 'object' || typeof raw.type !== 'string') return;

    // 1) Keepalive
    if (raw.type === 'ping') {
      const pid = connToPlayer.get(conn);
      const client = pid ? hostClients.get(pid) : null;
      if (client) client.lastSeen = Date.now();
      sendRaw(conn, { type: 'pong', ts: raw.ts || Date.now() });
      return;
    }

    if (raw.type === 'pong') {
      const pid = connToPlayer.get(conn);
      const client = pid ? hostClients.get(pid) : null;
      if (client) client.lastSeen = Date.now();
      return;
    }

    // 2) Připojení nového hráče nebo návrat po zamknutí mobilu
    if (raw.type === 'join') {
      const requestedId = typeof raw.playerId === 'string' ? raw.playerId : null;
      const existing = requestedId ? hostClients.get(requestedId) : null;

      if (existing) {
        const guard = joinGuard({ isReconnect: true, playerId: existing.id, name: existing.name });
        if (guard && guard.ok === false) {
          sendRaw(conn, { type: 'error', message: guard.error || 'Návrat do místnosti není povolen.' });
          return;
        }

        // Zavři případné staré mrtvé spojení téhož hráče bez označení offline
        if (existing.conn && existing.conn !== conn) {
          const oldConn = existing.conn;
          connToPlayer.delete(oldConn);
          try { oldConn.close(); } catch { /* ignore */ }
        }

        existing.conn = conn;
        existing.connected = true;
        existing.lastSeen = Date.now();
        connToPlayer.set(conn, existing.id);

        sendRaw(conn, {
          type: 'joined',
          playerId: existing.id,
          name: existing.name,
          code: roomCode,
          reconnected: true,
        });

        emit('host:player-join', {
          playerId: existing.id,
          name: existing.name,
          reconnected: true,
        });
        return;
      }

      // Nový hráč
      const cleanName = sanitizeName(raw.name);
      if (!cleanName) {
        sendRaw(conn, { type: 'error', code: 'EMPTY_NAME', message: 'Zadej přezdívku.' });
        return;
      }

      const guard = joinGuard({ isReconnect: false, playerId: null, name: cleanName });
      if (guard && guard.ok === false) {
        sendRaw(conn, { type: 'error', code: 'JOIN_REJECTED', message: guard.error || 'Hra už běží.' });
        return;
      }

      const lower = cleanName.toLocaleLowerCase('cs');
      const nameTaken = Array.from(hostClients.values()).some(
        (c) => c.name.toLocaleLowerCase('cs') === lower
      );
      if (nameTaken) {
        sendRaw(conn, {
          type: 'error',
          code: 'DUPLICATE_NAME',
          message: 'Tahle přezdívka je už v místnosti obsazená.',
        });
        return;
      }

      const newId = generateId();
      const client = {
        id: newId,
        name: cleanName,
        conn,
        connected: true,
        lastSeen: Date.now(),
      };
      hostClients.set(newId, client);
      connToPlayer.set(conn, newId);

      sendRaw(conn, {
        type: 'joined',
        playerId: newId,
        name: cleanName,
        code: roomCode,
        reconnected: false,
      });

      emit('host:player-join', {
        playerId: newId,
        name: cleanName,
        reconnected: false,
      });
      return;
    }

    // Ostatní zprávy vyžadují autentizované spojení hráče
    const senderId = connToPlayer.get(conn);
    const sender = senderId ? hostClients.get(senderId) : null;
    if (!sender) {
      sendRaw(conn, { type: 'error', code: 'NOT_JOINED', message: 'Nejprve se připoj do místnosti.' });
      return;
    }
    sender.lastSeen = Date.now();

    // 3) Dobrovolné opuštění obrazovky (hráč zůstává v evidenci pro možný návrat)
    if (raw.type === 'leave') {
      connToPlayer.delete(conn);
      if (sender.conn === conn) {
        sender.conn = null;
        sender.connected = false;
      }
      try { conn.close(); } catch { /* ignore */ }
      emit('host:player-disconnect', { playerId: sender.id, name: sender.name, reason: 'leave' });
      return;
    }

    // 4) Herní akce směrem do game.js
    if (raw.type === 'action' && typeof raw.action === 'string') {
      emit('host:action', {
        playerId: sender.id,
        name: sender.name,
        action: raw.action,
        payload: raw.payload ?? null,
      });
    }
  }

  function bindHostConnection(conn) {
    conn.on('data', (msg) => {
      try {
        handleHostIncomingMessage(conn, msg);
      } catch (err) {
        console.error('[SHNetwork] Chyba při zpracování zprávy hostitele:', err);
      }
    });

    conn.on('close', () => {
      const pid = connToPlayer.get(conn);
      connToPlayer.delete(conn);
      const client = pid ? hostClients.get(pid) : null;
      // Ochrana proti race condition při rychlém reconnectu z mobilu
      if (client && client.conn === conn) {
        client.conn = null;
        client.connected = false;
        emit('host:player-disconnect', { playerId: client.id, name: client.name, reason: 'close' });
      }
    });

    conn.on('error', (err) => {
      console.warn('[SHNetwork] Chyba kanálu hráče:', err);
    });
  }

  function openHostPeer(preferredCode) {
    destroyPeerOnly();
    const candidate = preferredCode && isValidCode(normalizeCode(preferredCode))
      ? normalizeCode(preferredCode)
      : generateCode(CODE_LENGTH);

    roomCode = candidate;
    emit('host:status', { state: 'creating', code: roomCode, message: 'Vytvářím místnost…' });

    const instance = new global.Peer(getPeerIdForRoom(roomCode), getPeerOptions());
    peer = instance;

    instance.on('open', () => {
      if (peer !== instance) return;
      hostRetryCount = 0;
      startHostHeartbeat();
      emit('host:ready', {
        code: roomCode,
        domain: global.location?.host || '',
      });
    });

    instance.on('connection', (conn) => {
      if (peer !== instance) return;
      bindHostConnection(conn);
    });

    instance.on('disconnected', () => {
      if (peer !== instance) return;
      emit('host:status', {
        state: 'reconnecting',
        code: roomCode,
        message: 'Spojení s párovacím serverem vypadlo — obnovuji…',
      });
      scheduleHostSignalingReconnect(instance);
    });

    instance.on('error', (err) => {
      if (peer !== instance) return;
      if (err?.type === 'unavailable-id' && hostRetryCount < HOST_RETRY_LIMIT) {
        hostRetryCount += 1;
        // Při obnově uloženého kódu zkus nejprve chvíli počkat na uvolnění starého ID
        const keepSame = Boolean(preferredCode) && hostRetryCount <= 2;
        setTimeout(() => {
          if (mode === 'host' && peer === instance) {
            openHostPeer(keepSame ? candidate : null);
          }
        }, keepSame ? 700 : 150);
        return;
      }
      console.error('[SHNetwork] Host peer error:', err);
      emit('host:error', {
        type: err?.type || 'unknown',
        message: 'Nepodařilo se vytvořit místnost na párovacím serveru.',
      });
    });
  }

  function startHost(options = {}) {
    if (typeof global.Peer === 'undefined') {
      emit('host:error', {
        type: 'missing-peerjs',
        message: 'Knihovna PeerJS se nenačetla. Zkontroluj připojení k internetu.',
      });
      return false;
    }

    stop();
    mode = 'host';
    hostRetryCount = 0;
    if (typeof options.canAcceptNewPlayer === 'function') {
      joinGuard = options.canAcceptNewPlayer;
    } else {
      joinGuard = () => ({ ok: true });
    }
    if (Array.isArray(options.restorePlayers)) {
      restoreHostPlayers(options.restorePlayers);
    }

    emit('mode:changed', { mode });
    requestWakeLock();
    openHostPeer(options.code || null);
    return true;
  }

  // Umožní po obnovení stránky hostitele (F5) znovu zaregistrovat známé hráče
  function restoreHostPlayers(players) {
    if (!Array.isArray(players)) return;
    for (const p of players) {
      if (!p || !p.id || !p.name) continue;
      if (!hostClients.has(p.id)) {
        hostClients.set(p.id, {
          id: p.id,
          name: sanitizeName(p.name),
          conn: null,
          connected: false,
          lastSeen: 0,
        });
      }
    }
  }

  function setJoinGuard(fn) {
    if (typeof fn === 'function') joinGuard = fn;
  }

  function getConnectedPlayers() {
    return Array.from(hostClients.values()).map((c) => ({
      id: c.id,
      name: c.name,
      connected: c.connected,
    }));
  }

  function sendToPlayer(playerId, msg) {
    if (mode !== 'host') return false;
    const client = hostClients.get(playerId);
    if (!client || !client.conn) return false;
    return sendRaw(client.conn, msg);
  }

  function broadcast(msg) {
    if (mode !== 'host') return 0;
    let sent = 0;
    for (const client of hostClients.values()) {
      if (client.conn && sendRaw(client.conn, msg)) sent += 1;
    }
    return sent;
  }

  // Bezpečné rozeslání stavů: veřejný všem, privátní projekce každému zvlášť
  function sendStateSync(publicState, getPrivateState) {
    if (mode !== 'host') return;
    broadcast({ type: 'state:public', state: publicState });
    if (typeof getPrivateState === 'function') {
      for (const client of hostClients.values()) {
        if (!client.conn || !client.conn.open) continue;
        const priv = getPrivateState(client.id);
        if (priv !== undefined) {
          sendRaw(client.conn, { type: 'state:private', state: priv });
        }
      }
    }
  }

  function sendEvent(playerId, name, data = null) {
    return sendToPlayer(playerId, { type: 'event', name, data });
  }

  function broadcastEvent(name, data = null) {
    return broadcast({ type: 'event', name, data });
  }

  function removePlayer(playerId, reasonMessage) {
    const client = hostClients.get(playerId);
    if (!client) return false;
    if (client.conn) {
      if (reasonMessage) {
        sendRaw(client.conn, { type: 'kicked', message: reasonMessage });
      }
      connToPlayer.delete(client.conn);
      try { client.conn.close(); } catch { /* ignore */ }
    }
    hostClients.delete(playerId);
    emit('host:player-removed', { playerId, name: client.name });
    return true;
  }

  // =========================================================
  // HRÁČSKÝ REŽIM
  // =========================================================
  function startPlayerHeartbeat(instance, conn) {
    if (playerHeartbeatTimer) clearInterval(playerHeartbeatTimer);
    playerLastPong = Date.now();

    playerHeartbeatTimer = setInterval(() => {
      if (mode !== 'player' || peer !== instance || playerConn !== conn) return;
      if (!conn.open) {
        schedulePlayerAutoReconnect('Spojení bylo přerušeno.');
        return;
      }
      if (Date.now() - playerLastPong > HEARTBEAT_TIMEOUT_MS) {
        try { conn.close(); } catch { /* ignore */ }
        schedulePlayerAutoReconnect('Spojení vypršelo — zkouším se znovu připojit…');
        return;
      }
      sendRaw(conn, { type: 'ping', ts: Date.now() });
    }, HEARTBEAT_INTERVAL_MS);
  }

  function schedulePlayerAutoReconnect(statusMessage) {
    if (mode !== 'player' || !autoReconnectEnabled || !lastJoinTarget) return;
    if (autoReconnectTimer || isConnecting) return;

    if (autoReconnectAttempts >= MAX_AUTO_RECONNECTS) {
      emit('player:disconnected', {
        message: 'Odpojeno — klepni na návrat nebo obnov stránku.',
        canRetry: true,
      });
      return;
    }

    autoReconnectAttempts += 1;
    const delayMs = 1500 * autoReconnectAttempts;
    emit('player:reconnecting', {
      attempt: autoReconnectAttempts,
      maxAttempts: MAX_AUTO_RECONNECTS,
      message: statusMessage || `Obnovuji spojení (${autoReconnectAttempts}/${MAX_AUTO_RECONNECTS})…`,
    });

    autoReconnectTimer = setTimeout(() => {
      autoReconnectTimer = null;
      if (mode === 'player' && autoReconnectEnabled && lastJoinTarget) {
        connectPlayerInternal(lastJoinTarget.code, lastJoinTarget.name, true);
      }
    }, delayMs);
  }

  function failPlayerConnect(message, isAutoRetry, code) {
    destroyPeerOnly();
    if (isAutoRetry && autoReconnectEnabled) {
      schedulePlayerAutoReconnect(message);
      return;
    }
    emit('player:error', { message, code: code || null });
  }

  function connectPlayerInternal(code, name, isAutoRetry) {
    const cleanCode = normalizeCode(code);
    const savedId = getSavedPlayerId(cleanCode);
    const cleanName = sanitizeName(name);

    isConnecting = true;
    destroyPeerOnly();
    isConnecting = true;

    const instance = new global.Peer(undefined, getPeerOptions());
    peer = instance;

    joinTimeout = setTimeout(() => {
      if (peer === instance) {
        failPlayerConnect(
          'Spojení vypršelo. Zkontroluj kód místnosti nebo síť.',
          isAutoRetry,
          'TIMEOUT'
        );
      }
    }, JOIN_TIMEOUT_MS);

    instance.on('open', () => {
      if (peer !== instance) return;
      const conn = instance.connect(getPeerIdForRoom(cleanCode), { reliable: true });
      playerConn = conn;

      conn.on('open', () => {
        if (peer !== instance || playerConn !== conn) return;
        sendRaw(conn, {
          type: 'join',
          playerId: savedId,
          name: cleanName,
        });
      });

      conn.on('data', (msg) => {
        if (peer !== instance || !msg || typeof msg !== 'object') return;

        if (msg.type === 'ping') {
          playerLastPong = Date.now();
          sendRaw(conn, { type: 'pong', ts: msg.ts || Date.now() });
          return;
        }
        if (msg.type === 'pong') {
          playerLastPong = Date.now();
          return;
        }
        if (msg.type === 'error') {
          // Fatální odmítnutí (např. hra už běží / duplicitní přezdívka) nemá opakovat reconnect
          if (joinTimeout) {
            clearTimeout(joinTimeout);
            joinTimeout = null;
          }
          autoReconnectEnabled = false;
          destroyPeerOnly();
          emit('player:error', { message: msg.message || 'Připojení odmítnuto.', code: msg.code || null });
          return;
        }
        if (msg.type === 'kicked') {
          autoReconnectEnabled = false;
          forgetPlayerId(cleanCode);
          stop();
          emit('player:kicked', { message: msg.message || 'Byl jsi odebrán z místnosti.' });
          return;
        }
        if (msg.type === 'joined') {
          if (joinTimeout) {
            clearTimeout(joinTimeout);
            joinTimeout = null;
          }
          isConnecting = false;
          autoReconnectEnabled = true;
          autoReconnectAttempts = 0;

          roomCode = cleanCode;
          currentPlayerId = msg.playerId;
          currentPlayerName = msg.name || cleanName;
          lastJoinTarget = { code: cleanCode, name: currentPlayerName };

          setSavedPlayerId(cleanCode, msg.playerId);
          storageSet('shxl_lastRoom', cleanCode);
          setLastName(currentPlayerName);

          startPlayerHeartbeat(instance, conn);
          emit('player:joined', {
            code: cleanCode,
            playerId: currentPlayerId,
            name: currentPlayerName,
            reconnected: Boolean(msg.reconnected),
          });
          return;
        }

        playerLastPong = Date.now();

        if (msg.type === 'state:public') {
          emit('player:public-state', msg.state);
        } else if (msg.type === 'state:private') {
          emit('player:private-state', msg.state);
        } else if (msg.type === 'event') {
          emit('player:event', { name: msg.name, data: msg.data });
        } else {
          emit('player:message', msg);
        }
      });

      conn.on('error', (err) => {
        if (peer !== instance) return;
        console.warn('[SHNetwork] Chyba spojení hráče:', err);
        if (!isConnecting && autoReconnectEnabled) {
          schedulePlayerAutoReconnect('Chyba spojení — zkouším obnovit…');
        }
      });

      conn.on('close', () => {
        if (peer !== instance) return;
        if (isConnecting) {
          failPlayerConnect('Spojení bylo přerušeno.', isAutoRetry, 'CLOSED');
        } else if (autoReconnectEnabled) {
          schedulePlayerAutoReconnect('Spojení bylo přerušeno — obnovuji…');
        } else {
          emit('player:disconnected', { message: 'Odpojeno.', canRetry: true });
        }
      });
    });

    instance.on('error', (err) => {
      if (peer !== instance) return;
      console.error('[SHNetwork] Player peer error:', err);
      const message =
        err?.type === 'peer-unavailable'
          ? `Místnost „${cleanCode}“ nebyla nalezena.`
          : 'Chyba spojení. Zkus to znovu.';
      failPlayerConnect(message, isAutoRetry, err?.type || 'ERROR');
    });
  }

  function joinRoom(code, name) {
    if (typeof global.Peer === 'undefined') {
      emit('player:error', {
        type: 'missing-peerjs',
        message: 'Knihovna PeerJS se nenačetla. Zkontroluj připojení k internetu.',
      });
      return false;
    }

    const cleanCode = normalizeCode(code);
    if (!isValidCode(cleanCode)) {
      emit('player:error', { code: 'INVALID_CODE', message: 'Zadej 4znakový kód místnosti.' });
      return false;
    }

    const savedId = getSavedPlayerId(cleanCode);
    const cleanName = sanitizeName(name);
    if (!savedId && !cleanName) {
      emit('player:error', { code: 'EMPTY_NAME', message: 'Zadej přezdívku.' });
      return false;
    }

    if (autoReconnectTimer) {
      clearTimeout(autoReconnectTimer);
      autoReconnectTimer = null;
    }

    mode = 'player';
    autoReconnectEnabled = false;
    autoReconnectAttempts = 0;
    lastJoinTarget = { code: cleanCode, name: cleanName };

    emit('mode:changed', { mode });
    emit('player:connecting', { code: cleanCode, message: 'Připojuji se…' });
    connectPlayerInternal(cleanCode, cleanName, false);
    return true;
  }

  function reconnect() {
    if (mode !== 'player' || !lastJoinTarget || isConnecting) return false;
    autoReconnectAttempts = 0;
    if (autoReconnectTimer) {
      clearTimeout(autoReconnectTimer);
      autoReconnectTimer = null;
    }
    emit('player:connecting', { code: lastJoinTarget.code, message: 'Obnovuji spojení…' });
    connectPlayerInternal(lastJoinTarget.code, lastJoinTarget.name, false);
    return true;
  }

  function sendAction(action, payload = null) {
    if (mode !== 'player' || !playerConn || !playerConn.open) {
      emit('player:error', { code: 'NOT_CONNECTED', message: 'Nejsi připojený k hostiteli.' });
      return false;
    }
    return sendRaw(playerConn, { type: 'action', action, payload });
  }

  function leaveRoom() {
    autoReconnectEnabled = false;
    if (playerConn && playerConn.open) {
      sendRaw(playerConn, { type: 'leave' });
    }
    stop();
  }

  // Reakce na odemčení mobilu / návrat na záložku
  if (global.document && typeof global.document.addEventListener === 'function') {
    global.document.addEventListener('visibilitychange', () => {
      if (global.document.visibilityState !== 'visible') return;
      if (mode === 'host') {
        requestWakeLock();
        if (peer && peer.disconnected && !peer.destroyed) {
          scheduleHostSignalingReconnect(peer);
        }
      } else if (mode === 'player') {
        if (playerConn && playerConn.open) {
          sendRaw(playerConn, { type: 'ping', ts: Date.now() });
        } else if (autoReconnectEnabled && lastJoinTarget && !isConnecting && !autoReconnectTimer) {
          autoReconnectAttempts = 0;
          schedulePlayerAutoReconnect('Obnovuji spojení po návratu…');
        }
      }
    });
  }

  // ---------- Veřejné API ----------
  const SHNetwork = Object.freeze({
    configure(opts = {}) {
      if (typeof opts.prefix === 'string' && opts.prefix.trim()) {
        config.prefix = opts.prefix.trim();
      }
      if (Array.isArray(opts.iceServers) || opts.iceServers === null) {
        config.iceServers = opts.iceServers;
      }
      if (opts.peerOptions && typeof opts.peerOptions === 'object') {
        config.peerOptions = { ...opts.peerOptions };
      }
    },

    // Event bus
    on,
    off,

    // Pomocné funkce / storage
    normalizeCode,
    isValidCode,
    sanitizeName,
    getSavedPlayerId,
    forgetPlayerId,
    getLastRoom,
    getLastName,
    setLastName,

    // Stav
    getMode: () => mode,
    getRoomCode: () => roomCode,
    getPlayerId: () => currentPlayerId,
    getPlayerName: () => currentPlayerName,
    isConnected: () =>
      mode === 'host'
        ? Boolean(peer && !peer.destroyed && !peer.disconnected)
        : Boolean(playerConn && playerConn.open),

    // Hostitel
    startHost,
    restoreHostPlayers,
    setJoinGuard,
    getConnectedPlayers,
    sendToPlayer,
    broadcast,
    sendStateSync,
    sendEvent,
    broadcastEvent,
    removePlayer,

    // Hráč
    joinRoom,
    reconnect,
    sendAction,
    leaveRoom,

    // Obecný úklid
    stop,
    requestWakeLock,
    releaseWakeLock,
  });

  global.SHNetwork = SHNetwork;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = SHNetwork;
  }
})(typeof window !== 'undefined' ? window : globalThis);
