// =============================================================================
// PERFECT CHARACTER — 1v1 STAT-DRAFTING DUEL ENGINE
// =============================================================================

export const PERFECT_STATS = [
  {
    key: 'str',
    label: 'Strength',
    short: 'STR',
    icon: '<svg class="w-4 h-4 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M6.5 6.5a2.5 2.5 0 0 1 5 0V11a2 2 0 0 0 2 2h1a3 3 0 0 1 3 3v1a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4v-5.5a2 2 0 0 1 1.5-1.93z"/><path d="M11.5 7.5V6a2 2 0 1 1 4 0v5"/></svg>',
  },
  {
    key: 'spd',
    label: 'Speed',
    short: 'SPD',
    icon: '<svg class="w-4 h-4 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>',
  },
  {
    key: 'ver',
    label: 'Abilities',
    short: 'ABL',
    icon: '<svg class="w-4 h-4 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M12 3l1.9 4.7L18.5 9.5l-4.6 1.8L12 16l-1.9-4.7L5.5 9.5l4.6-1.8L12 3z"/><path d="M5 19l.7 1.7L7.5 21l-1.8.7L5 23l-.7-1.3L2.5 21l1.8-.3L5 19z"/></svg>',
  },
  {
    key: 'iq',
    label: 'IQ',
    short: 'IQ',
    icon: '<svg class="w-4 h-4 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M9.5 2a3.5 3.5 0 0 0-3.3 4.7A3.5 3.5 0 0 0 4 10a3.5 3.5 0 0 0 1.4 2.8A3.5 3.5 0 0 0 8.5 18h1V2z"/><path d="M14.5 2a3.5 3.5 0 0 1 3.3 4.7A3.5 3.5 0 0 1 20 10a3.5 3.5 0 0 1-1.4 2.8A3.5 3.5 0 0 1 15.5 18h-1V2z"/></svg>',
  },
  {
    key: 'dur',
    label: 'Durability',
    short: 'DUR',
    icon: '<svg class="w-4 h-4 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M12 2l7 4v6c0 5-3.4 9.4-7 10-3.6-.6-7-5-7-10V6l7-4z"/></svg>',
  },
];

export const ANIME_VERSE_IDS = new Set([
  'naruto', 'bleach', 'sololeveling', 'onepiece', 'blackclover',
  'jjk', 'demonslayer', 'dragonball', 'onepunchman',
  'tokyorevengers', 'boruto', 'bluelock', 'mha',
]);

export function getPerfectRarity(ovr) {
  const score = Number(ovr) || 0;
  if (score >= 93) return 'MYTHICAL';
  if (score >= 85) return 'LEGENDARY';
  return 'COMMON';
}

export function computeBuildAverage(slots) {
  if (!slots) return 0;
  let total = 0;
  for (const st of PERFECT_STATS) {
    total += Number(slots[st.key]?.char?.stats?.[st.key]) || 0;
  }
  return total / PERFECT_STATS.length;
}

export function computePerfectClashScore(slots1, slots2) {
  let p1Wins = 0;
  let p2Wins = 0;
  let ties = 0;
  for (const st of PERFECT_STATS) {
    const v1 = Number(slots1?.[st.key]?.char?.stats?.[st.key]) || 0;
    const v2 = Number(slots2?.[st.key]?.char?.stats?.[st.key]) || 0;
    if (v1 > v2) p1Wins += 1;
    else if (v2 > v1) p2Wins += 1;
    else ties += 1;
  }
  const p1Avg = computeBuildAverage(slots1);
  const p2Avg = computeBuildAverage(slots2);
  let winnerSide = 'draw';
  let decidedBy = 'draw';
  if (p1Wins > p2Wins) {
    winnerSide = 'p1';
    decidedBy = 'clash';
  } else if (p2Wins > p1Wins) {
    winnerSide = 'p2';
    decidedBy = 'clash';
  } else if (Math.abs(p1Avg - p2Avg) > 1e-9) {
    winnerSide = p1Avg > p2Avg ? 'p1' : 'p2';
    decidedBy = 'avg';
  }
  return { p1Wins, p2Wins, ties, p1Avg, p2Avg, winnerSide, decidedBy };
}

export function buildPerfectPoolEntries(universes, verseFilter = 'all_anime', shuffleFn) {
  const targetUniverses = universes.filter(u =>
    verseFilter === 'all_anime' ? ANIME_VERSE_IDS.has(u.id) : u.id === verseFilter
  );
  const poolSource = [];
  for (const u of targetUniverses) {
    for (const ch of u.characters) {
      poolSource.push({
        id: ch.id,
        name: ch.name,
        role: ch.role,
        ovr: ch.ovr,
        stats: { ...ch.stats },
        universeId: u.id,
        universeName: u.name,
        rarity: getPerfectRarity(ch.ovr),
      });
    }
  }
  return shuffleFn(poolSource).slice(0, 20);
}

function emptyPerfectSlots() {
  return { str: null, spd: null, ver: null, iq: null, dur: null };
}

const STOLEN_TAG_HTML = '<span class="px-1.5 py-0.5 rounded font-mono text-[8px] font-extrabold uppercase tracking-wider bg-violet-500/20 text-violet-300 border border-violet-400/40 shrink-0">STOLEN</span>';

export const ALL_LIFELINE_KEYS = ['revealAll', 'seeBest', 'reroll', 'steal'];

export function pickMatchLifelines(shuffleFn, excludeMap = null) {
  const excludedKeys = excludeMap && typeof excludeMap === 'object' ? new Set(Object.keys(excludeMap)) : null;
  const isSameSet = (pair) =>
    Boolean(excludedKeys && pair.length === excludedKeys.size && pair.every(k => excludedKeys.has(k)));
  for (let attempt = 0; attempt < 6; attempt++) {
    const ordered = typeof shuffleFn === 'function' ? shuffleFn([...ALL_LIFELINE_KEYS]) : [...ALL_LIFELINE_KEYS];
    const candidate = ordered.slice(0, 2);
    if (!isSameSet(candidate)) {
      const map = {};
      for (const key of candidate) map[key] = 1;
      return map;
    }
  }
  const fallback = ALL_LIFELINE_KEYS.filter(k => !excludedKeys?.has(k)).slice(0, 2);
  const map = {};
  for (const key of fallback) map[key] = 1;
  return map;
}

export function initPerfectCharacterModule(ctx) {
  const {
    UNIVERSES,
    local,
    getCurrentUser,
    ensureBackendReady,
    readRoom,
    writeRoom,
    patchRoom,
    mutateRoom,
    subscribeToRoom,
    showScreen,
    showToast,
    setBtnBusy,
    triggerTapFeedback,
    playTone,
    escapeHtml,
    renderCharacterAvatarHTML,
    preloadUniversePortraits,
    cryptoShuffle,
    generateRoomId,
    isRoomExpired,
    isHost,
    nowTime,
    mergeRoomLogs,
    setActivePlayerName,
    loadTimedHistory,
    formatRelativeAge,
    vwIcon,
    rollDurationMs,
    getParticipantPresenceStatus,
    renderPresenceBadgeHTML,
    sendPresenceHeartbeat,
  } = ctx;

  const getPresenceStatus = typeof getParticipantPresenceStatus === 'function'
    ? getParticipantPresenceStatus
    : ((_room, _uid, team) => (team?.leftRoom || team?.leftMidDuel || team?.leftAtVerdict) ? 'left' : (team?.isAI ? 'ai' : 'online'));
  const renderPresenceBadge = typeof renderPresenceBadgeHTML === 'function'
    ? renderPresenceBadgeHTML
    : ((status) => status === 'left'
      ? '<span class="px-1.5 py-0.5 rounded font-mono text-[9px] font-extrabold uppercase tracking-wider bg-rose-500/20 text-rose-300 border border-rose-500/45 shrink-0">LEFT ROOM</span>'
      : (status === 'offline'
        ? '<span class="px-1.5 py-0.5 rounded font-mono text-[9px] font-extrabold uppercase tracking-wider bg-amber-500/20 text-amber-300 border border-amber-400/45 shrink-0">OFFLINE</span>'
        : ''));

  const ROLL_DURATION_MS = Number.isFinite(rollDurationMs) ? Math.max(0, rollDurationMs) : 1150;

  const PERFECT_HISTORY_KEY = 'vw_perfect_history_v1';
  const PERFECT_SESSION_TTL_MS = 24 * 60 * 60 * 1000;

  function loadPerfectMatchHistory() {
    if (typeof loadTimedHistory === 'function') {
      return loadTimedHistory(PERFECT_HISTORY_KEY);
    }
    try {
      const raw = localStorage.getItem(PERFECT_HISTORY_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      const now = Date.now();
      const fresh = parsed.filter(item => item && Number.isFinite(item.timestamp) && (now - item.timestamp) < PERFECT_SESSION_TTL_MS);
      if (fresh.length !== parsed.length) {
        localStorage.setItem(PERFECT_HISTORY_KEY, JSON.stringify(fresh));
      }
      return fresh;
    } catch (_) {
      return [];
    }
  }

  function ageLabel(ts) {
    if (typeof formatRelativeAge === 'function') return formatRelativeAge(ts);
    const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60000));
    if (diffMin < 1) return 'Just now';
    if (diffMin < 60) return `${diffMin}m ago`;
    const hrs = Math.floor(diffMin / 60);
    const mins = diffMin % 60;
    return mins ? `${hrs}h ${mins}m ago` : `${hrs}h ago`;
  }

  function savePerfectMatchToHistory(room, clash) {
    if (!room || !clash) return;
    const p1 = room.teams?.[0] || {};
    const p2 = room.teams?.[1] || {};
    const uid = getCurrentUser()?.uid;
    const matchId = room.matchId || `${room.roomId}_${p1.captainName || 'P1'}_${p2.captainName || 'P2'}_${clash.p1Wins}-${clash.p2Wins}_${Math.round(clash.p1Avg * 10)}-${Math.round(clash.p2Avg * 10)}`;

    const mySide = (
      (uid && p1.captainUid === uid) || (!p1.isAI && local.playerName && p1.captainName === local.playerName)
        ? 'p1'
        : ((uid && p2.captainUid === uid) || (!p2.isAI && local.playerName && p2.captainName === local.playerName) ? 'p2' : null)
    );
    const verseFilter = room.rules?.verseFilter || 'all_anime';
    const verseObj = UNIVERSES.find(u => u.id === verseFilter);
    const verseLabel = verseFilter === 'all_anime' ? 'All Anime Verses' : (verseObj ? verseObj.name : verseFilter);

    const summarizeSide = (team, side) => ({
      side,
      name: team.name || (side === 'p1' ? 'Player 1' : 'Player 2'),
      captainName: team.captainName || (team.isAI ? 'Bot' : (side === 'p1' ? 'Player 1' : 'Player 2')),
      isAI: Boolean(team.isAI),
      clashWins: side === 'p1' ? clash.p1Wins : clash.p2Wins,
      avg: side === 'p1' ? clash.p1Avg : clash.p2Avg,
      picks: PERFECT_STATS.map(st => {
        const ch = team.slots?.[st.key]?.char;
        return ch ? `${st.short}: ${ch.name} (${Number(ch.stats?.[st.key]) || 0})` : `${st.short}: —`;
      }),
    });

    const entry = {
      matchId,
      roomId: room.roomId,
      verseLabel,
      timestamp: Date.now(),
      mySide,
      winnerSide: clash.winnerSide,
      decidedBy: clash.decidedBy,
      p1Wins: clash.p1Wins,
      p2Wins: clash.p2Wins,
      p1Avg: clash.p1Avg,
      p2Avg: clash.p2Avg,
      duelists: [summarizeSide(p1, 'p1'), summarizeSide(p2, 'p2')],
    };

    const existing = loadPerfectMatchHistory().filter(item => item.matchId !== matchId);
    const updated = [entry, ...existing].slice(0, 30);
    try {
      localStorage.setItem(PERFECT_HISTORY_KEY, JSON.stringify(updated));
    } catch (_) {}
    renderPerfectMatchHistory();
  }

  function renderPerfectMatchHistory() {
    const list = loadPerfectMatchHistory();
    const badge = document.getElementById('perfectHistoryCountBadge');
    const summary = document.getElementById('perfectHistoryQuickSummary');
    const clearBtn = document.getElementById('clearPerfectHistoryBtn');
    const container = document.getElementById('perfectMatchHistoryList');
    if (!badge || !container) return;

    badge.textContent = String(list.length);
    if (clearBtn) clearBtn.classList.toggle('hidden', list.length === 0);

    if (summary) {
      if (!list.length) {
        summary.textContent = 'No duels in last 24h';
      } else {
        const wins = list.filter(m => m.mySide && m.winnerSide === m.mySide).length;
        summary.textContent = `${list.length} duel${list.length === 1 ? '' : 's'} • ${wins} win${wins === 1 ? '' : 's'} (24h)`;
      }
    }

    if (!list.length) {
      container.innerHTML = `
        <p class="text-xs text-zinc-500 text-center py-4">
          No 1v1 duels played in the last 24 hours yet. Create or join a 1v1 room to start!
        </p>
      `;
      return;
    }

    container.innerHTML = list.map(match => {
      const trophySvg = typeof vwIcon === 'function' ? vwIcon('trophy', 'w-3 h-3') : '';
      const didWin = Boolean(match.mySide && match.winnerSide === match.mySide);
      const isDraw = match.winnerSide === 'draw';
      const myScore = match.mySide === 'p2' ? match.p2Wins : match.p1Wins;
      const oppScore = match.mySide === 'p2' ? match.p1Wins : match.p2Wins;
      const scoreText = `${Number(myScore) || 0}-${Number(oppScore) || 0}`;

      let statusBadge = '';
      if (isDraw) {
        statusBadge = `<span class="px-2 py-0.5 rounded font-mono text-[10px] font-bold uppercase bg-white/[0.06] text-zinc-200 border border-white/[0.1]">Draw ${scoreText}</span>`;
      } else if (match.mySide) {
        statusBadge = didWin
          ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded font-mono text-[10px] font-bold uppercase bg-amber-400/15 text-amber-300 border border-amber-400/35">${trophySvg} Won ${scoreText}</span>`
          : `<span class="px-2 py-0.5 rounded font-mono text-[10px] font-bold uppercase bg-rose-500/10 text-rose-300 border border-rose-500/30">Lost ${scoreText}</span>`;
      } else {
        const winnerObj = (match.duelists || []).find(d => d.side === match.winnerSide);
        statusBadge = `<span class="px-2 py-0.5 rounded font-mono text-[10px] font-bold uppercase bg-white/[0.05] text-zinc-300 border border-white/[0.08]">Winner: ${escapeHtml(winnerObj?.captainName || '—')} (${Number(match.p1Wins) || 0}-${Number(match.p2Wins) || 0})</span>`;
      }

      const tiebreakBadge = match.decidedBy === 'avg'
        ? '<span class="px-1.5 py-0.5 rounded font-mono text-[9px] font-bold uppercase bg-cyan-400/15 text-cyan-300 border border-cyan-400/30">Avg Tiebreak</span>'
        : '';

      const duelistsHtml = (match.duelists || []).map(d => {
        const isMe = match.mySide && d.side === match.mySide;
        const isRowWinner = match.winnerSide === d.side;
        const picksText = (d.picks || []).join(' • ') || 'No picks';
        const safePicks = escapeHtml(picksText);
        return `
          <div class="p-2.5 rounded-lg bg-[#11141B] border ${isMe ? 'border-cyan-400/35' : (isRowWinner ? 'border-amber-400/25' : 'border-white/[0.06]')} space-y-1">
            <div class="flex items-center justify-between gap-2 text-[11px]">
              <span class="font-semibold text-zinc-100">${escapeHtml(d.captainName)}${d.isAI ? ' <span class="text-amber-300 font-mono text-[10px]">(BOT)</span>' : ''}${isMe ? ' <span class="text-cyan-400 font-mono text-[10px]">(YOU)</span>' : ''}</span>
              <span class="font-mono font-bold ${isRowWinner ? 'text-amber-300' : 'text-zinc-300'}">${Number(d.clashWins) || 0} PTS • Avg ${(Number(d.avg) || 0).toFixed(1)}</span>
            </div>
            <p class="text-[11px] text-zinc-400 truncate" title="${safePicks}">${safePicks}</p>
          </div>
        `;
      }).join('');

      return `
        <div class="p-3.5 rounded-xl vw-surface space-y-2.5">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-2 flex-wrap">
              ${statusBadge}
              ${tiebreakBadge}
              <span class="text-xs font-bold text-zinc-100">${escapeHtml(match.verseLabel || 'All Anime Verses')}</span>
              <span class="font-mono text-[10px] text-zinc-500">ROOM ${escapeHtml(match.roomId)}</span>
            </div>
            <span class="text-[11px] font-mono text-zinc-500">${escapeHtml(ageLabel(match.timestamp))}</span>
          </div>
          <div class="space-y-1.5">${duelistsHtml}</div>
        </div>
      `;
    }).join('');
  }

  window.togglePerfectMatchHistory = () => {
    const panel = document.getElementById('perfectMatchHistoryPanel');
    const chevron = document.getElementById('perfectHistoryChevron');
    if (!panel) return;
    renderPerfectMatchHistory();
    const willShow = panel.classList.contains('hidden');
    panel.classList.toggle('hidden', !willShow);
    if (chevron) chevron.textContent = willShow ? '▴' : '▾';
  };

  window.clearPerfectMatchHistory = () => {
    try {
      localStorage.removeItem(PERFECT_HISTORY_KEY);
    } catch (_) {}
    renderPerfectMatchHistory();
    showToast('Cleared 24h Perfect Character history.', 'info');
  };

  const pLocal = {
    timerRAF: null,
    watchdogInterval: null,
    botTimeout: null,
    botScheduledSig: '',
    stealMode: false,
    stealTargetKey: null,
    seeBestHint: null, // { round, cardId, statKey }
    lastAudioRoundSig: '',
    showdownMatchId: '',
    showdownInterval: null,
    showdownStep: 0,
    preloadedMatchId: '',
    roundClockSig: '',
    localRollEndMs: 0,
    localRoundEndMs: 0,
    resolvingTimeout: false,
    lastTimeoutAttemptMs: 0,
    advanceSentSig: '',
    placeInFlight: false,
    lastLeftSlotsSig: '',
    lastRightSlotsSig: '',
    lastCenterSig: '',
  };

  function showPerfectJoinError(msg) {
    const err = document.getElementById('joinPerfectErrorBanner');
    if (err) {
      err.textContent = msg;
      err.classList.remove('hidden');
    }
    showToast(msg, 'error');
  }

  function stopPerfectTimers() {
    if (pLocal.timerRAF) {
      cancelAnimationFrame(pLocal.timerRAF);
      pLocal.timerRAF = null;
    }
    if (pLocal.watchdogInterval) {
      clearInterval(pLocal.watchdogInterval);
      pLocal.watchdogInterval = null;
    }
    clearTimeout(pLocal.botTimeout);
    pLocal.botTimeout = null;
    pLocal.botScheduledSig = '';
    if (pLocal.showdownInterval) {
      clearInterval(pLocal.showdownInterval);
      pLocal.showdownInterval = null;
    }
  }

  function resetPerfectClientState() {
    stopPerfectTimers();
    pLocal.stealMode = false;
    pLocal.stealTargetKey = null;
    pLocal.seeBestHint = null;
    pLocal.lastAudioRoundSig = '';
    pLocal.showdownMatchId = '';
    pLocal.showdownStep = 0;
    pLocal.preloadedMatchId = '';
    pLocal.roundClockSig = '';
    pLocal.localRollEndMs = 0;
    pLocal.localRoundEndMs = 0;
    pLocal.resolvingTimeout = false;
    pLocal.lastTimeoutAttemptMs = 0;
    pLocal.advanceSentSig = '';
    pLocal.placeInFlight = false;
    pLocal.lastLeftSlotsSig = '';
    pLocal.lastRightSlotsSig = '';
    pLocal.lastCenterSig = '';
  }

  function syncLocalRoundClock(room, perf) {
    const round = perf?.round || 1;
    const sig = `${room.matchId || room.roomId}_${round}`;
    if (pLocal.roundClockSig === sig) return;
    pLocal.roundClockSig = sig;
    pLocal.resolvingTimeout = false;
    pLocal.lastTimeoutAttemptMs = 0;
    pLocal.advanceSentSig = '';
    pLocal.placeInFlight = false;
    pLocal.lastLeftSlotsSig = '';
    pLocal.lastRightSlotsSig = '';
    pLocal.lastCenterSig = '';
    const now = Date.now();
    const timerSec = Number(room.rules?.roundTimerSeconds) || 20;
    const serverStartedAt = Number(perf.roundStartedAt) || 0;
    const serverEndsAt = Number(perf.roundEndsAt) || 0;
    const serverSpan = serverEndsAt - serverStartedAt;
    const totalDuration = serverSpan >= 5000 ? serverSpan : (ROLL_DURATION_MS + timerSec * 1000);
    const remFromServer = serverEndsAt - now;
    if (serverEndsAt > 0 && remFromServer >= -5000 && remFromServer <= totalDuration + 3500) {
      pLocal.localRoundEndMs = serverEndsAt;
      pLocal.localRollEndMs = serverStartedAt > 0
        ? Math.min(serverEndsAt, serverStartedAt + ROLL_DURATION_MS)
        : (now + ROLL_DURATION_MS);
    } else {
      pLocal.localRollEndMs = now + ROLL_DURATION_MS;
      pLocal.localRoundEndMs = now + (ROLL_DURATION_MS > 0 ? totalDuration : timerSec * 1000);
    }
  }

  function isRoundRolling(room, perf) {
    if (!perf || perf.phase === 'SHOWDOWN') return false;
    syncLocalRoundClock(room, perf);
    return Date.now() < pLocal.localRollEndMs;
  }

  function preloadPerfectPoolPortraits(room) {
    const matchKey = room.matchId || `${room.roomId}_m`;
    if (pLocal.preloadedMatchId === matchKey) return;
    pLocal.preloadedMatchId = matchKey;
    const univIds = new Set((room.pool || []).map(c => c?.universeId).filter(Boolean));
    univIds.forEach(uid => {
      preloadUniversePortraits(uid);
    });
  }

  function playRarityCue(rarity) {
    if (rarity === 'MYTHICAL') {
      playTone(523.25, 0.12, 'sawtooth', 0.08);
      setTimeout(() => playTone(659.25, 0.14, 'triangle', 0.1), 80);
      setTimeout(() => playTone(987.77, 0.25, 'triangle', 0.13), 160);
    } else if (rarity === 'LEGENDARY') {
      playTone(440, 0.1, 'triangle', 0.09);
      setTimeout(() => playTone(659.25, 0.2, 'triangle', 0.12), 90);
    } else {
      playTone(480, 0.08, 'sine', 0.06);
    }
  }

  function getPlayerIndices(room) {
    const uid = getCurrentUser()?.uid;
    const teams = room.teams || [];
    const myIdx = teams.findIndex(t => t.captainUid === uid);
    const leftIdx = myIdx >= 0 ? myIdx : 0;
    const rightIdx = leftIdx === 0 ? 1 : 0;
    return { myIdx, leftIdx, rightIdx, leftTeam: teams[leftIdx], rightTeam: teams[rightIdx] };
  }

  window.handleCreatePerfectRoom = async () => {
    if (!local.playerName) return window.confirmPlayerName();
    if (local.createInFlight) return;
    local.createInFlight = true;
    window.clearJoinErrors?.();
    document.getElementById('roomClosedBanner')?.classList.add('hidden');
    triggerTapFeedback();
    setBtnBusy('perfectCreateBtn', true, 'Creating...');
    try {
      await ensureBackendReady();
      const user = getCurrentUser();
      let roomId = generateRoomId();
      for (let attempt = 0; attempt < 5; attempt++) {
        const existing = await readRoom(roomId);
        if (!existing) break;
        roomId = generateRoomId();
      }
      const rules = {
        gameMode: 'perfect_character',
        mode: 'DEFAULT',
        roundTimerSeconds: 20,
        verseFilter: 'all_anime',
        universeId: 'naruto',
      };
      const p1InitLifelines = pickMatchLifelines(cryptoShuffle);
      const p2InitLifelines = pickMatchLifelines(cryptoShuffle, p1InitLifelines);
      const newRoom = {
        roomId,
        hostUid: user.uid,
        hostName: local.playerName,
        isAIHost: false,
        status: 'LOBBY',
        createdAt: Date.now(),
        rules,
        players: [{ uid: user.uid, name: local.playerName, hbSeq: 1, lastSeenAt: Date.now(), isOnline: true, leftRoom: false }],
        teams: [
          {
            id: 0,
            name: 'Player 1',
            captainUid: user.uid,
            captainName: local.playerName,
            isAI: false,
            slots: emptyPerfectSlots(),
            lifelines: p1InitLifelines,
            revealActive: false,
            revealRound: null,
            revealCardIndex: null,
            placedRounds: [],
            activeCardIndex: 0,
          },
          {
            id: 1,
            name: 'Player 2',
            captainUid: null,
            captainName: null,
            isAI: false,
            slots: emptyPerfectSlots(),
            lifelines: p2InitLifelines,
            revealActive: false,
            revealRound: null,
            revealCardIndex: null,
            placedRounds: [],
            activeCardIndex: 5,
          },
        ],
        pool: [],
        auction: {
          isPaused: false,
          currentBidHalf: 0,
          activeSerial: 0,
          perfect: {
            round: 1,
            phase: 'LOBBY',
            roundStartedAt: 0,
            roundEndsAt: 0,
          },
        },
        logs: [{ text: `⚔️ 1v1 Room ${roomId} created by ${local.playerName}`, type: 'info', time: nowTime() }],
      };

      await writeRoom(roomId, newRoom);
      subscribeToRoom(roomId, newRoom);
      showToast(`Created 1v1 Room ${roomId}`, 'success');
    } catch (err) {
      console.error('[VW] Perfect create room error:', err);
      showToast('Could not create 1v1 room. Try again.', 'error');
    } finally {
      local.createInFlight = false;
      setBtnBusy('perfectCreateBtn', false);
    }
  };

  window.handleJoinPerfectRoom = async () => {
    if (!local.playerName) return window.confirmPlayerName();
    if (local.joinInFlight) return;
    const codeInput = document.getElementById('joinPerfectCodeInput');
    document.getElementById('joinPerfectErrorBanner')?.classList.add('hidden');

    const code = (codeInput?.value || '').trim().toUpperCase();
    if (!code || code.length < 4) {
      showPerfectJoinError('Please enter a valid 1v1 Room ID.');
      return;
    }

    local.joinInFlight = true;
    triggerTapFeedback();
    setBtnBusy('joinPerfectRoomBtn', true, 'Joining...');
    try {
      await ensureBackendReady();
      const user = getCurrentUser();
      const room = await readRoom(code);
      if (!room || isRoomExpired(room)) {
        showPerfectJoinError(`Room "${code}" not found. Check the Room ID.`);
        return;
      }
      if (room.rules?.gameMode !== 'perfect_character') {
        showPerfectJoinError('That Room ID is for Anime Auction — use Anime Auction mode to join it.');
        return;
      }
      if (room.status === 'CLOSED') {
        showPerfectJoinError('This room was closed by the host.');
        return;
      }
      if (room.status !== 'LOBBY') {
        showPerfectJoinError('1v1 duel already started.');
        return;
      }

      const res = await mutateRoom(code, (latest) => {
        if (latest.status !== 'LOBBY') return { reason: 'already_started' };
        const t2 = latest.teams?.[1];
        const alreadyIn = latest.teams?.some(t => t.captainUid === user.uid);
        if (!alreadyIn && (!t2 || t2.captainUid || t2.isAI)) {
          return { reason: 'room_full' };
        }
        const nowMs = Date.now();
        const existingPlayers = (latest.players || []).filter(p => p && p.uid);
        const existingMine = existingPlayers.find(p => p.uid === user.uid);
        const players = existingMine
          ? existingPlayers.map(p => p.uid === user.uid
            ? { ...p, name: local.playerName, hbSeq: (Number(p.hbSeq) || 0) + 1, lastSeenAt: nowMs, isOnline: true, leftRoom: false }
            : p)
          : [...existingPlayers, { uid: user.uid, name: local.playerName, hbSeq: 1, lastSeenAt: nowMs, isOnline: true, leftRoom: false }];
        const teams = latest.teams.map((t, idx) =>
          idx === 1 && !alreadyIn
            ? { ...t, captainUid: user.uid, captainName: local.playerName, isAI: false, leftRoom: false, leftMidDuel: false, leftAtVerdict: false }
            : t
        );
        return {
          patch: {
            players,
            teams,
            logs: mergeRoomLogs(latest.logs, [{ text: `⚔️ ${local.playerName} joined the 1v1 room`, type: 'info', time: nowTime() }]),
          },
          meta: { joined: true },
        };
      });

      if (!res.applied) {
        showPerfectJoinError(res.reason === 'room_full' ? 'This 1v1 room already has 2 duelists.' : 'Could not join 1v1 room.');
        return;
      }
      subscribeToRoom(code);
    } catch (err) {
      console.error('[VW] Perfect join room error:', err);
      showPerfectJoinError('Failed to join 1v1 room. Check connection.');
    } finally {
      local.joinInFlight = false;
      setBtnBusy('joinPerfectRoomBtn', false);
    }
  };

  window.hostUpdatePerfectRules = async () => {
    if (!isHost() || !local.roomData || local.roomData.status !== 'LOBBY') return;
    const mode = document.getElementById('perfectRuleMode')?.value === 'BLITZ' ? 'BLITZ' : 'DEFAULT';
    const verseFilter = document.getElementById('perfectRuleVerse')?.value || 'all_anime';
    const roundTimerSeconds = mode === 'BLITZ' ? 12 : 20;
    const rules = {
      ...local.roomData.rules,
      gameMode: 'perfect_character',
      mode,
      roundTimerSeconds,
      verseFilter,
    };
    await patchRoom(local.roomId, { rules });
  };

  window.togglePerfectBotOpponent = async () => {
    if (!isHost() || !local.roomData || local.roomData.status !== 'LOBBY') return;
    triggerTapFeedback();
    const t2 = local.roomData.teams?.[1];
    if (!t2 || t2.captainUid) return;
    const nextIsAI = !t2.isAI;
    const teams = local.roomData.teams.map((t, idx) =>
      idx === 1
        ? { ...t, isAI: nextIsAI, captainName: nextIsAI ? 'Shadow Bot' : null, captainUid: null }
        : t
    );
    await patchRoom(local.roomId, { teams });
  };

  function buildNewMatchPayload(room) {
    const rules = room.rules || {};
    const roundTimerSeconds = Number(rules.roundTimerSeconds) || 20;
    const pool = buildPerfectPoolEntries(UNIVERSES, rules.verseFilter || 'all_anime', cryptoShuffle);
    const now = Date.now();
    const p1Lifelines = pickMatchLifelines(cryptoShuffle);
    const p2Lifelines = pickMatchLifelines(cryptoShuffle, p1Lifelines);
    const teams = (room.teams || []).map((t, idx) => ({
      ...t,
      leftRoom: false,
      leftMidDuel: false,
      leftAtVerdict: false,
      slots: emptyPerfectSlots(),
      lifelines: idx === 0 ? p1Lifelines : p2Lifelines,
      revealActive: false,
      revealRound: null,
      revealCardIndex: null,
      placedRounds: [],
      activeCardIndex: idx === 0 ? 0 : 5,
    }));

    return {
      status: 'AUCTION',
      matchId: generateRoomId() + '_' + now,
      teams,
      pool,
      auction: {
        isPaused: false,
        currentBidHalf: 0,
        activeSerial: 0,
        perfect: {
          round: 1,
          phase: 'ACTIVE',
          roundStartedAt: now,
          roundEndsAt: now + 1200 + roundTimerSeconds * 1000,
        },
      },
      logs: mergeRoomLogs(room.logs, [{ text: '⚔️ 1v1 Perfect Character duel started!', type: 'info', time: nowTime() }]),
    };
  }

  window.hostStartPerfectDuel = async () => {
    if (!isHost() || !local.roomData || local.roomData.status !== 'LOBBY') return;
    triggerTapFeedback();
    setBtnBusy('perfectStartDuelBtn', true, 'Starting...');
    try {
      const res = await mutateRoom(local.roomId, (latest) => {
        if (latest.status !== 'LOBBY') return { reason: 'not_lobby' };
        const t2 = latest.teams?.[1];
        if (!t2 || (!t2.captainUid && !t2.isAI)) return { reason: 'no_opponent' };
        return { patch: buildNewMatchPayload(latest), meta: { started: true } };
      });
      if (!res.applied && res.reason === 'no_opponent') {
        showToast('Wait for an opponent to join or click "Play vs AI Bot" first!', 'error');
      }
    } finally {
      setBtnBusy('perfectStartDuelBtn', false);
    }
  };

  window.hostPerfectRematch = async () => {
    if (!isHost() || !local.roomData) return;
    triggerTapFeedback();
    setBtnBusy('perfectRematchBtn', true, 'Starting Rematch...');
    try {
      resetPerfectClientState();
      const res = await mutateRoom(local.roomId, (latest) => {
        const t2 = latest.teams?.[1];
        const hasActiveOpponent = Boolean(t2 && (t2.captainUid || (t2.isAI && !t2.leftMidDuel)));
        if (!hasActiveOpponent) {
          const p1Lifelines = pickMatchLifelines(cryptoShuffle);
          const p2Lifelines = pickMatchLifelines(cryptoShuffle, p1Lifelines);
          const clearedTeams = (latest.teams || []).map((t, idx) =>
            idx === 0
              ? {
                  ...t,
                  slots: emptyPerfectSlots(),
                  lifelines: p1Lifelines,
                  revealActive: false,
                  revealRound: null,
                  revealCardIndex: null,
                  placedRounds: [],
                  activeCardIndex: 0,
                }
              : {
                  ...t,
                  captainUid: null,
                  captainName: null,
                  isAI: false,
                  leftRoom: false,
                  leftMidDuel: false,
                  leftAtVerdict: false,
                  slots: emptyPerfectSlots(),
                  lifelines: p2Lifelines,
                  revealActive: false,
                  revealRound: null,
                  revealCardIndex: null,
                  placedRounds: [],
                  activeCardIndex: 5,
                }
          );
          const remainingPlayers = (latest.players || []).filter(p => p && !p.leftRoom);
          return {
            patch: {
              status: 'LOBBY',
              players: remainingPlayers,
              teams: clearedTeams,
              pool: [],
              auction: {
                isPaused: false,
                currentBidHalf: 0,
                activeSerial: 0,
                perfect: {
                  round: 1,
                  phase: 'LOBBY',
                  roundStartedAt: 0,
                  roundEndsAt: 0,
                },
              },
              logs: mergeRoomLogs(latest.logs, [{ text: '👋 Opponent left — returned to Lobby for next challenger.', type: 'info', time: nowTime() }]),
            },
            meta: { returnedToLobby: true },
          };
        }
        return { patch: buildNewMatchPayload(latest), meta: { rematch: true } };
      });
      if (res.applied && res.data?.returnedToLobby) {
        showToast('Opponent left — returned to Lobby to invite a player or Play vs AI Bot!', 'info');
      }
    } finally {
      setBtnBusy('perfectRematchBtn', false);
    }
  };

  function renderPerfectLobby(room) {
    stopPerfectTimers();
    const host = isHost();
    const t1 = room.teams?.[0] || {};
    const t2 = room.teams?.[1] || {};
    const readyCount = (t1.captainUid ? 1 : 0) + ((t2.captainUid || t2.isAI) ? 1 : 0);

    document.getElementById('perfectLobbyCodeDisplay').textContent = room.roomId;
    document.getElementById('perfectLobbyHostTag').textContent = `Hosted by ${room.hostName}`;
    document.getElementById('perfectSlotsBadge').textContent = `${readyCount} / 2 Ready`;

    const statusBadge = document.getElementById('perfectLobbyStatusBadge');
    if (readyCount === 2) {
      statusBadge.textContent = 'Ready to Duel';
      statusBadge.className = 'px-2.5 py-0.5 rounded font-mono text-[10px] font-bold uppercase tracking-[0.14em] bg-emerald-400/15 text-emerald-300 border border-emerald-400/35';
    } else {
      statusBadge.textContent = 'Waiting for Opponent';
      statusBadge.className = 'px-2.5 py-0.5 rounded font-mono text-[10px] font-bold uppercase tracking-[0.14em] bg-amber-400/15 text-amber-300 border border-amber-400/35';
    }

    const uid = getCurrentUser()?.uid;
    const slots = [t1, t2];
    document.getElementById('perfectLobbySlotsGrid').innerHTML = slots.map((t, idx) => {
      const isMine = Boolean(uid && t.captainUid === uid);
      const isFilled = Boolean(t.captainUid || t.isAI);
      const roleTag = idx === 0 ? 'HOST • P1' : 'CHALLENGER • P2';
      const presenceBadge = t.captainUid
        ? renderPresenceBadge(getPresenceStatus(room, t.captainUid, t))
        : '';
      const label = t.captainUid
        ? `${escapeHtml(t.captainName)} ${presenceBadge}`
        : (t.isAI
          ? `${escapeHtml(t.captainName || 'Shadow Bot')} <span class="ml-1 px-1.5 py-0.5 rounded font-mono text-[9px] bg-violet-500/20 text-violet-300 border border-violet-400/35">AI BOT</span>`
          : '<span class="text-amber-300 italic">Waiting for player to join...</span>');
      return `
        <div class="p-4 rounded-xl vw-surface-inset border ${isMine ? 'border-cyan-400/50' : (isFilled ? 'border-white/[0.12]' : 'border-dashed border-amber-400/35')} space-y-1.5">
          <div class="flex items-center justify-between gap-2">
            <span class="font-mono text-[10px] font-bold uppercase tracking-wider ${idx === 0 ? 'text-cyan-300' : 'text-rose-300'}">${roleTag}</span>
            ${isMine ? '<span class="font-mono text-[9px] font-bold uppercase text-emerald-400">(YOU)</span>' : ''}
          </div>
          <p class="text-base font-bold text-zinc-100 flex items-center gap-2 flex-wrap">${label}</p>
        </div>
      `;
    }).join('');

    const hostControls = document.getElementById('perfectHostControls');
    const guestWaiting = document.getElementById('perfectGuestWaiting');
    hostControls.classList.toggle('hidden', !host);
    guestWaiting.classList.toggle('hidden', host);

    if (host) {
      const modeSel = document.getElementById('perfectRuleMode');
      const verseSel = document.getElementById('perfectRuleVerse');
      if (modeSel) modeSel.value = room.rules?.mode || 'DEFAULT';
      if (verseSel) verseSel.value = room.rules?.verseFilter || 'all_anime';

      const botBtn = document.getElementById('perfectAddBotBtn');
      if (botBtn) {
        botBtn.classList.toggle('hidden', Boolean(t2.captainUid));
        botBtn.textContent = t2.isAI ? 'Remove AI Bot' : 'Play vs AI Bot';
      }
      const startBtn = document.getElementById('perfectStartDuelBtn');
      if (startBtn) startBtn.disabled = readyCount < 2;
    }
  }

  function renderRarityBadgeHTML(rarity) {
    if (rarity === 'MYTHICAL') {
      return '<span class="px-2 py-0.5 rounded font-mono text-[9px] font-extrabold uppercase tracking-wider bg-violet-500/25 text-violet-200 border border-violet-400/55">MYTHICAL</span>';
    }
    if (rarity === 'LEGENDARY') {
      return '<span class="px-2 py-0.5 rounded font-mono text-[9px] font-extrabold uppercase tracking-wider bg-amber-500/25 text-amber-200 border border-orange-400/55">LEGENDARY</span>';
    }
    return '<span class="px-2 py-0.5 rounded font-mono text-[9px] font-bold uppercase tracking-wider bg-white/[0.06] text-zinc-300 border border-white/[0.1]">COMMON</span>';
  }

  function getRarityAuraClass(rarity) {
    if (rarity === 'MYTHICAL') return 'perfect-aura-mythical';
    if (rarity === 'LEGENDARY') return 'perfect-aura-legendary';
    return 'perfect-aura-common';
  }

  function renderStatSlotColumn(team, isLeftSide, round, isRolling, canPlace, seeBestStatKey, stealUi) {
    return PERFECT_STATS.map((st, idx) => {
      const spanClass = idx === 0 ? 'col-span-2' : '';
      const filled = team?.slots?.[st.key] || null;
      const isBest = Boolean(!filled && canPlace && seeBestStatKey === st.key);
      const canSelectOpp = Boolean(!isLeftSide && filled && stealUi?.canSelectOpp);
      const isStealTarget = Boolean(canSelectOpp && stealUi?.targetKey === st.key);
      const canPlaceStolenHere = Boolean(isLeftSide && !filled && canPlace && stealUi?.canPlaceMine && stealUi?.targetKey);

      if (filled) {
        const tag = canSelectOpp
          ? `onclick="selectPerfectStealTarget('${st.key}')"`
          : '';
        return `
          <${canSelectOpp ? 'button type="button"' : 'div'} ${tag}
            class="${spanClass} w-full text-left p-2.5 rounded-xl vw-surface-inset border ${
              isStealTarget
                ? 'border-violet-300 bg-violet-500/30 ring-2 ring-violet-400/70 cursor-pointer'
                : (canSelectOpp
                  ? 'border-violet-400/80 bg-violet-500/15 hover:bg-violet-500/25 cursor-pointer animate-pulse-fast'
                  : 'border-white/[0.1]')
            } flex items-center justify-between gap-2.5 transition">
            <div class="min-w-0 flex-1 space-y-1">
              <div class="flex items-center gap-1.5 min-w-0 flex-wrap">
                <span class="text-zinc-400 shrink-0">${st.icon}</span>
                <p class="font-mono text-[9px] uppercase tracking-wider text-zinc-400 truncate">${st.label}</p>
                ${filled.stolen ? STOLEN_TAG_HTML : ''}
                ${canSelectOpp
                  ? `<span class="px-1.5 py-0.5 rounded font-mono text-[9px] font-extrabold uppercase ${isStealTarget ? 'bg-amber-400 text-zinc-950' : 'bg-violet-500 text-white'}">${isStealTarget ? 'SELECTED' : 'STEAL'}</span>`
                  : ''}
              </div>
              <p class="text-xs font-bold text-zinc-100 truncate">${escapeHtml(filled.char?.name || '')}</p>
              <p class="font-mono text-[9px] text-zinc-500 uppercase tracking-wider">LOCKED</p>
            </div>
            ${renderCharacterAvatarHTML(filled.char, 'w-12 h-12 !rounded-xl shrink-0', 'text-xs')}
          </${canSelectOpp ? 'button' : 'div'}>
        `;
      }

      if (isLeftSide) {
        const clickHandler = canPlaceStolenHere
          ? `onclick="executePerfectSteal('${stealUi.targetKey}', '${st.key}')"`
          : (canPlace ? `onclick="placePerfectSlot('${st.key}')"` : 'disabled');
        return `
          <button type="button" ${clickHandler}
            class="${spanClass} w-full text-left p-2.5 rounded-xl border transition flex items-center justify-between gap-2 ${
              canPlaceStolenHere
                ? 'bg-violet-500/20 hover:bg-violet-500/30 border-violet-400/80 shadow-[0_0_16px_rgba(139,92,246,0.25)] cursor-pointer'
                : (isBest
                  ? 'bg-emerald-400/15 border-emerald-400/80 shadow-[0_0_16px_rgba(16,185,129,0.25)] cursor-pointer'
                  : (canPlace
                    ? 'bg-[#0E121A] hover:bg-cyan-400/10 border-cyan-400/35 hover:border-cyan-400/75 cursor-pointer'
                    : 'bg-[#0B0D12] border-white/[0.06] opacity-55 cursor-default'))
            }">
            <div class="flex items-center gap-2 min-w-0">
              <span class="shrink-0 ${canPlaceStolenHere ? 'text-violet-300' : (isBest ? 'text-emerald-300' : 'text-cyan-400')}">${st.icon}</span>
              <div class="min-w-0">
                <p class="font-mono text-[10px] font-bold uppercase tracking-wider text-zinc-200 truncate">${st.label}</p>
                <p class="text-[10px] truncate ${canPlaceStolenHere ? 'text-violet-200 font-bold' : (isBest ? 'text-emerald-300 font-bold' : 'text-zinc-400')}">${
                  canPlaceStolenHere
                    ? `STEAL HERE — ${escapeHtml(stealUi.targetCharName || '')}`
                    : (isBest ? 'BEST FIT' : 'Place here')
                }</p>
              </div>
            </div>
            <span class="font-mono text-[10px] font-bold shrink-0 ${canPlaceStolenHere ? 'text-violet-200' : (isBest ? 'text-emerald-300' : 'text-zinc-500')}">${canPlace ? (canPlaceStolenHere ? 'STEAL' : '+') : '—'}</span>
          </button>
        `;
      }

      return `
        <div class="${spanClass} w-full p-2.5 rounded-xl vw-surface-inset border border-dashed border-white/[0.08] flex items-center justify-between gap-2 opacity-65">
          <div class="flex items-center gap-2 min-w-0">
            <span class="text-zinc-500 shrink-0">${st.icon}</span>
            <div class="min-w-0">
              <p class="font-mono text-[10px] font-bold uppercase tracking-wider text-zinc-400 truncate">${st.label}</p>
              <p class="text-[10px] text-zinc-500">Open</p>
            </div>
          </div>
          <span class="font-mono text-[10px] text-zinc-600 shrink-0">—</span>
        </div>
      `;
    }).join('');
  }

  function renderDuelCardHTML(team, card, isMine, isRolling, revealNumbers, hasPlacedThisRound, presenceStatus = 'online') {
    const label = escapeHtml(team?.captainName || team?.name || 'Player');
    const presenceBadge = renderPresenceBadge(presenceStatus);
    if (isRolling || !card) {
      return `
        <div class="sm:col-span-5 space-y-2 text-center">
          <div class="flex items-center justify-center gap-1.5 flex-wrap">
            <p class="font-mono text-[11px] font-bold uppercase tracking-wider ${isMine ? 'text-cyan-300' : 'text-rose-300'} truncate">
              ${label} ${isMine ? '(YOU)' : ''}
            </p>
            ${presenceBadge}
          </div>
          <div class="rounded-2xl p-5 vw-surface-inset border border-white/[0.1] h-64 flex flex-col items-center justify-center gap-3">
            <div class="w-16 h-16 rounded-xl bg-white/[0.06] border border-cyan-400/35 flex items-center justify-center animate-pulse font-display text-3xl text-cyan-300">?</div>
            <p class="font-mono text-xs uppercase tracking-widest text-zinc-400">Rolling Anime Hero...</p>
          </div>
        </div>
      `;
    }

    const rarity = card.rarity || getPerfectRarity(card.ovr);
    const auraClass = getRarityAuraClass(rarity);
    const statRow = revealNumbers
      ? `<div class="grid grid-cols-5 gap-1 pt-1 text-center font-mono text-[10px]">
           ${PERFECT_STATS.map(s => `<div class="py-1 rounded bg-black/40"><p class="text-zinc-500 text-[8px]">${s.short}</p><p class="text-zinc-100 font-bold">${Number(card.stats?.[s.key]) || 0}</p></div>`).join('')}
         </div>`
      : `<p class="font-mono text-[10px] text-zinc-400 pt-1">Stats Hidden (Blind Draft)</p>`;

    return `
      <div class="sm:col-span-5 space-y-2 text-center">
        <div class="flex items-center justify-center gap-1.5 flex-wrap">
          <p class="font-mono text-[11px] font-bold uppercase tracking-wider ${isMine ? 'text-cyan-300' : 'text-rose-300'} truncate">
            ${label} ${isMine ? '(YOU)' : ''}
          </p>
          ${presenceBadge}
        </div>
        <div class="rounded-2xl p-4 bg-[#11151E] ${auraClass} space-y-3 relative overflow-hidden">
          <div class="flex items-center justify-between gap-2">
            ${renderRarityBadgeHTML(rarity)}
            <span class="font-mono text-[10px] text-zinc-400 truncate">${escapeHtml(card.universeName || '')}</span>
          </div>
          <div class="flex justify-center">
            ${renderCharacterAvatarHTML(card, 'w-24 h-24 !rounded-2xl', 'text-xl')}
          </div>
          <div>
            <h4 class="font-display text-2xl sm:text-3xl text-zinc-50 leading-none truncate">${escapeHtml(card.name)}</h4>
            <p class="text-[11px] text-zinc-400 truncate mt-1">${escapeHtml(card.role || 'Fighter')}</p>
          </div>
          ${statRow}
          ${hasPlacedThisRound ? '<span class="inline-block px-2.5 py-0.5 rounded font-mono text-[9px] font-bold uppercase bg-emerald-400/15 text-emerald-300 border border-emerald-400/35">Placed</span>' : ''}
        </div>
      </div>
    `;
  }

  function renderPerfectArena(room, isOptimistic = false) {
    const perf = room.auction?.perfect;
    if (!perf) return;
    if (perf.phase === 'SHOWDOWN') {
      showScreen('perfectVerdictScreen');
      renderPerfectVerdict(room);
      return;
    }
    if (pLocal.showdownInterval) {
      clearInterval(pLocal.showdownInterval);
      pLocal.showdownInterval = null;
    }
    pLocal.showdownMatchId = '';
    pLocal.showdownStep = 0;

    preloadPerfectPoolPortraits(room);
    const rules = room.rules || {};
    const round = perf.round || 1;
    const isRolling = isRoundRolling(room, perf);

    document.getElementById('perfectModeBadge').textContent = rules.mode === 'BLITZ' ? 'BLITZ MODE' : 'DEFAULT MODE';
    document.getElementById('perfectRoundText').textContent = `Round ${round} / 5`;
    const verseLabel = rules.verseFilter && rules.verseFilter !== 'all_anime'
      ? (UNIVERSES.find(u => u.id === rules.verseFilter)?.name || rules.verseFilter)
      : 'All Anime';
    document.getElementById('perfectPoolTag').textContent = verseLabel;

    const { myIdx, leftTeam, rightTeam } = getPlayerIndices(room);
    const leftPresence = getPresenceStatus(room, leftTeam?.captainUid, leftTeam);
    const rightPresence = getPresenceStatus(room, rightTeam?.captainUid, rightTeam);
    const leftPlaced = (leftTeam?.placedRounds || []).includes(round);
    const rightPlaced = (rightTeam?.placedRounds || []).includes(round);
    const leftCard = room.pool?.[leftTeam?.activeCardIndex ?? 0] || null;
    const rightCard = room.pool?.[rightTeam?.activeCardIndex ?? 5] || null;
    const revealLeftCard = Boolean(
      leftTeam?.revealActive &&
      leftTeam?.revealRound === round &&
      leftTeam?.revealCardIndex === leftTeam?.activeCardIndex &&
      !leftPlaced &&
      !isRolling
    );
    const canPlace = myIdx >= 0 && !leftPlaced && !isRolling;

    // Validate steal UI state against live round/slots
    if (!canPlace || (leftTeam?.lifelines?.steal || 0) <= 0) {
      pLocal.stealMode = false;
      pLocal.stealTargetKey = null;
    } else if (pLocal.stealTargetKey && !rightTeam?.slots?.[pLocal.stealTargetKey]) {
      pLocal.stealTargetKey = null;
    }
    const stealTargetChar = pLocal.stealTargetKey ? rightTeam?.slots?.[pLocal.stealTargetKey]?.char : null;

    // Rarity audio cue once per round+card once roll flips open
    if (!isRolling && leftCard) {
      const audioSig = `${room.matchId}_${round}_${leftCard.id}`;
      if (pLocal.lastAudioRoundSig !== audioSig) {
        pLocal.lastAudioRoundSig = audioSig;
        playRarityCue(leftCard.rarity || getPerfectRarity(leftCard.ovr));
      }
    }

    // Status Banner
    const statusBanner = document.getElementById('perfectStatusBanner');
    if (pLocal.stealMode && canPlace && stealTargetChar) {
      statusBanner.textContent = `STOLE ${stealTargetChar.name.toUpperCase()} — CLICK ANY OPEN SLOT ON YOUR BUILD TO PLACE!`;
    } else if (pLocal.stealMode && canPlace) {
      statusBanner.textContent = 'STEAL ACTIVE — SELECT ANY CHARACTER FROM OPPONENT TO STEAL!';
    } else if (isRolling) {
      statusBanner.textContent = 'ROLLING...';
    } else if (!leftPlaced && myIdx >= 0) {
      statusBanner.textContent = 'CLICK TO PLACE YOUR CHARACTER!';
    } else if (!rightPlaced) {
      if (rightPresence === 'left') {
        statusBanner.textContent = 'OPPONENT LEFT ROOM — AUTO-DRAFTING REMAINING SLOTS...';
      } else if (rightPresence === 'offline') {
        statusBanner.textContent = 'OPPONENT OFFLINE — AUTO-PLACES AT TIMER END...';
      } else {
        statusBanner.textContent = 'WAITING FOR OPPONENT...';
      }
    } else {
      statusBanner.textContent = 'ROUND COMPLETE!';
    }

    const seeBestKey = (pLocal.stealMode || !pLocal.seeBestHint)
      ? null
      : ((pLocal.seeBestHint.round === round && pLocal.seeBestHint.cardId === leftCard?.id)
        ? pLocal.seeBestHint.statKey
        : null);

    const oppHasAnySlot = PERFECT_STATS.some(st => Boolean(rightTeam?.slots?.[st.key]));
    const myHasOpenSlot = PERFECT_STATS.some(st => !leftTeam?.slots?.[st.key]);
    const stealUi = {
      active: Boolean(pLocal.stealMode && canPlace),
      targetKey: pLocal.stealTargetKey,
      canSelectOpp: Boolean(pLocal.stealMode && canPlace && oppHasAnySlot && myHasOpenSlot),
      canPlaceMine: Boolean(pLocal.stealMode && canPlace && pLocal.stealTargetKey && stealTargetChar),
      targetCharName: stealTargetChar?.name || '',
    };

    const leftHeaderEl = document.getElementById('perfectLeftHeader');
    const rightHeaderEl = document.getElementById('perfectRightHeader');
    if (leftHeaderEl) {
      const lBadge = renderPresenceBadge(leftPresence);
      leftHeaderEl.innerHTML = `<span class="truncate">${escapeHtml(leftTeam?.captainName || 'Player 1')}${myIdx >= 0 ? ' (YOU)' : ''}</span>${lBadge ? ` ${lBadge}` : ''}`;
      leftHeaderEl.className = 'font-mono text-[11px] font-bold uppercase tracking-wider text-cyan-300 flex items-center gap-1.5 min-w-0';
    }
    if (rightHeaderEl) {
      const rBadge = renderPresenceBadge(rightPresence);
      rightHeaderEl.innerHTML = `<span class="truncate">${escapeHtml(rightTeam?.captainName || 'Opponent')}</span>${rBadge ? ` ${rBadge}` : ''}`;
      rightHeaderEl.className = 'font-mono text-[11px] font-bold uppercase tracking-wider text-rose-300 flex items-center gap-1.5 min-w-0';
    }
    document.getElementById('perfectLeftAvgBadge').textContent = 'AVG ??';
    document.getElementById('perfectRightAvgBadge').textContent = 'AVG ??';

    const leftSlotsEl = document.getElementById('perfectLeftSlots');
    const rightSlotsEl = document.getElementById('perfectRightSlots');
    const centerDuelEl = document.getElementById('perfectCenterDuel');

    const leftSig = JSON.stringify({
      round, myIdx, isRolling, leftPlaced,
      slots: leftTeam?.slots,
      seeBestKey,
      stealTarget: stealUi.canPlaceMine ? stealUi.targetKey : null,
      stealChar: stealUi.canPlaceMine ? stealUi.targetCharName : '',
    });
    if (leftSlotsEl && (pLocal.lastLeftSlotsSig !== leftSig || !leftSlotsEl.innerHTML)) {
      pLocal.lastLeftSlotsSig = leftSig;
      leftSlotsEl.innerHTML = renderStatSlotColumn(leftTeam, true, round, isRolling, canPlace, seeBestKey, stealUi);
    }

    const rightSig = JSON.stringify({
      round, isRolling,
      slots: rightTeam?.slots,
      canSelectOpp: stealUi.canSelectOpp,
      targetKey: stealUi.targetKey,
    });
    if (rightSlotsEl && (pLocal.lastRightSlotsSig !== rightSig || !rightSlotsEl.innerHTML)) {
      pLocal.lastRightSlotsSig = rightSig;
      rightSlotsEl.innerHTML = renderStatSlotColumn(rightTeam, false, round, isRolling, false, null, stealUi);
    }

    const centerSig = JSON.stringify({
      round, myIdx, isRolling, revealLeftCard, leftPlaced, rightPlaced,
      leftPresence, rightPresence,
      leftCardId: leftCard?.id || null,
      rightCardId: rightCard?.id || null,
    });
    if (centerDuelEl && (pLocal.lastCenterSig !== centerSig || !centerDuelEl.innerHTML)) {
      pLocal.lastCenterSig = centerSig;
      centerDuelEl.innerHTML = `
        ${renderDuelCardHTML(leftTeam, leftCard, myIdx >= 0, isRolling, revealLeftCard, leftPlaced, leftPresence)}
        <div class="sm:col-span-1 flex items-center justify-center py-1">
          <span class="w-10 h-10 rounded-full bg-amber-400/15 border border-amber-400/45 flex items-center justify-center font-display text-xl text-amber-300 shadow-lg">VS</span>
        </div>
        ${renderDuelCardHTML(rightTeam, rightCard, false, isRolling, false, rightPlaced, rightPresence)}
      `;
    }

    // Tactical Lifeline Bar (show only this player's 2 dynamically dealt options for the current match)
    const lifelines = leftTeam?.lifelines || {};
    const lifelineDefs = [
      { key: 'revealAll', btnId: 'lifelineRevealBtn', countId: 'lifelineRevealCount', extraDisabled: revealLeftCard },
      { key: 'seeBest', btnId: 'lifelineBestBtn', countId: 'lifelineBestCount', extraDisabled: false },
      { key: 'reroll', btnId: 'lifelineRerollBtn', countId: 'lifelineRerollCount', extraDisabled: false },
      { key: 'steal', btnId: 'lifelineStealBtn', countId: 'lifelineStealCount', extraDisabled: !oppHasAnySlot || !myHasOpenSlot },
    ];
    let visibleCount = 0;
    for (const def of lifelineDefs) {
      const btn = document.getElementById(def.btnId);
      const countEl = document.getElementById(def.countId);
      const hasOption = Object.prototype.hasOwnProperty.call(lifelines, def.key);
      const remaining = Number(lifelines[def.key]) || 0;
      if (countEl) countEl.textContent = String(remaining);
      if (btn) {
        btn.classList.toggle('hidden', !hasOption);
        btn.disabled = !hasOption || !canPlace || remaining <= 0 || def.extraDisabled;
        if (def.key === 'steal') {
          btn.classList.toggle('ring-2', hasOption && Boolean(pLocal.stealMode && canPlace));
          btn.classList.toggle('ring-violet-400', hasOption && Boolean(pLocal.stealMode && canPlace));
        }
      }
      if (hasOption) visibleCount += 1;
    }
    const lifelineGrid = document.getElementById('perfectLifelineGrid');
    if (lifelineGrid) {
      lifelineGrid.classList.toggle('sm:grid-cols-4', visibleCount > 2);
    }

    if (!isOptimistic) {
      if (leftPlaced && rightPlaced && (room.teams || []).length >= 2) {
        advanceCompletedRoundIfNeeded(room);
      }
      startPerfectTimerLoop(room);
      ensurePerfectWatchdog();
      schedulePerfectBotMove(room);
    }
  }

  function refreshPerfectPresence(room) {
    if (!room || room.status !== 'AUCTION' || room.rules?.gameMode !== 'perfect_character') return;
    if (room.auction?.perfect?.phase === 'SHOWDOWN') return;
    renderPerfectArena(room);
  }

  function runPerfectRoundChecks(latest) {
    if (!latest || latest.status !== 'AUCTION' || latest.rules?.gameMode !== 'perfect_character') return false;
    const perf = latest.auction?.perfect;
    if (!perf || perf.phase === 'SHOWDOWN') return false;

    const round = perf.round || 1;
    const bothDone = (latest.teams || []).length >= 2 && (latest.teams || []).every(t => (t.placedRounds || []).includes(round));
    if (bothDone) {
      advanceCompletedRoundIfNeeded(latest);
      return true;
    }

    const now = Date.now();
    const isRolling = isRoundRolling(latest, perf);
    const remMs = Math.max(0, pLocal.localRoundEndMs - now);
    if (!isRolling && remMs <= 0 && !pLocal.resolvingTimeout && (now - (pLocal.lastTimeoutAttemptMs || 0)) >= 950) {
      const resolveAll = now >= pLocal.localRoundEndMs + 2500;
      const uid = getCurrentUser()?.uid;
      const myTeam = uid ? (latest.teams || []).find(t => t.captainUid === uid) : null;
      const myNeedsResolve = Boolean(myTeam && !(myTeam.placedRounds || []).includes(round));
      if (resolveAll || myNeedsResolve) {
        pLocal.lastTimeoutAttemptMs = now;
        autoResolvePerfectRoundTimeout(latest, resolveAll);
      }
    }
    return false;
  }

  function ensurePerfectWatchdog() {
    if (pLocal.watchdogInterval) return;
    pLocal.watchdogInterval = setInterval(() => {
      const latest = local.roomData;
      if (!latest || latest.status !== 'AUCTION' || latest.rules?.gameMode !== 'perfect_character' || latest.auction?.perfect?.phase === 'SHOWDOWN') {
        clearInterval(pLocal.watchdogInterval);
        pLocal.watchdogInterval = null;
        return;
      }
      runPerfectRoundChecks(latest);
      schedulePerfectBotMove(latest);
    }, 1000);
  }

  function startPerfectTimerLoop(room) {
    if (pLocal.timerRAF) {
      cancelAnimationFrame(pLocal.timerRAF);
      pLocal.timerRAF = null;
    }
    const timerBarEl = document.getElementById('perfectTimerBar');
    const statusBannerEl = document.getElementById('perfectStatusBanner');
    let lastBarWidth = '';
    let lastDanger = null;
    const tick = () => {
      pLocal.timerRAF = null;
      const latest = local.roomData;
      if (!latest || latest.status !== 'AUCTION' || latest.rules?.gameMode !== 'perfect_character') return;
      const perf = latest.auction?.perfect;
      if (!perf || perf.phase === 'SHOWDOWN') return;

      const now = Date.now();
      const isRolling = isRoundRolling(latest, perf);
      const remMs = Math.max(0, pLocal.localRoundEndMs - now);
      const totalRoundMs = Math.max(1000, (pLocal.localRoundEndMs - pLocal.localRollEndMs) || ((Number(latest.rules?.roundTimerSeconds) || 20) * 1000));
      const widthPct = isRolling ? '100.0%' : `${Math.min(100, (remMs / totalRoundMs) * 100).toFixed(1)}%`;
      const isDanger = !isRolling && remMs <= 4000;
      if (timerBarEl) {
        if (widthPct !== lastBarWidth) {
          lastBarWidth = widthPct;
          timerBarEl.style.width = widthPct;
        }
        if (isDanger !== lastDanger) {
          lastDanger = isDanger;
          timerBarEl.classList.toggle('bg-rose-500', isDanger);
          timerBarEl.classList.toggle('bg-cyan-400', !isDanger);
        }
      }

      // Re-render once roll animation window finishes
      if (!isRolling && statusBannerEl?.textContent === 'ROLLING...') {
        renderPerfectArena(latest);
        return;
      }

      runPerfectRoundChecks(latest);

      pLocal.timerRAF = requestAnimationFrame(tick);
    };
    pLocal.timerRAF = requestAnimationFrame(tick);
  }

  if (typeof document !== 'undefined' && typeof window !== 'undefined' && typeof window.addEventListener === 'function' && typeof document.addEventListener === 'function') {
    const resumePerfect = () => {
      const latest = local.roomData;
      if (!latest || latest.status !== 'AUCTION' || latest.rules?.gameMode !== 'perfect_character') return;
      if (latest.auction?.perfect?.phase === 'SHOWDOWN') return;
      startPerfectTimerLoop(latest);
      ensurePerfectWatchdog();
      schedulePerfectBotMove(latest);
      runPerfectRoundChecks(latest);
    };
    window.addEventListener('online', resumePerfect);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) resumePerfect();
    });
  }

  function applyRoundProgression(room, teams, round) {
    const bothDone = teams.every(t => (t.placedRounds || []).includes(round));
    if (!bothDone) {
      return {
        patch: { teams },
        meta: { advanced: false },
      };
    }

    if (round < 5) {
      const nextRound = round + 1;
      const now = Date.now();
      const timerSec = Number(room.rules?.roundTimerSeconds) || 20;
      const nextTeams = teams.map((t, idx) => ({
        ...t,
        revealActive: false,
        revealRound: null,
        revealCardIndex: null,
        activeCardIndex: idx === 0 ? (nextRound - 1) : (5 + nextRound - 1),
      }));
      return {
        patch: {
          teams: nextTeams,
          auction: {
            ...room.auction,
            activeSerial: room.auction?.activeSerial ?? 0,
            perfect: {
              round: nextRound,
              phase: 'ACTIVE',
              roundStartedAt: now,
              roundEndsAt: now + 1150 + timerSec * 1000,
            },
          },
        },
        meta: { advanced: true, nextRound },
      };
    }

    // Round 5 complete -> Showdown!
    const nextAuction = {
      ...room.auction,
      activeSerial: room.auction?.activeSerial ?? 0,
      perfect: {
        ...room.auction.perfect,
        phase: 'SHOWDOWN',
      },
    };
    return {
      patch: {
        ...(isHost() ? { status: 'VERDICT' } : {}),
        teams,
        auction: nextAuction,
        logs: mergeRoomLogs(room.logs, [{ text: '🏆 All 5 rounds locked — entering Showdown!', type: 'info', time: nowTime() }]),
      },
      meta: { showdown: true },
    };
  }

  async function advanceCompletedRoundIfNeeded(room) {
    const perf = room?.auction?.perfect;
    if (!perf || perf.phase === 'SHOWDOWN') return;
    const round = perf.round;
    const sig = `${room.matchId || room.roomId}_${round}`;
    if (pLocal.advanceSentSig === sig) return;
    const bothPlaced = (room.teams || []).length >= 2 && (room.teams || []).every(t => (t.placedRounds || []).includes(round));
    if (!bothPlaced) return;
    pLocal.advanceSentSig = sig;
    try {
      await mutateRoom(local.roomId, (latest) => {
        const lp = latest.auction?.perfect;
        if (!lp || lp.round !== round || lp.phase === 'SHOWDOWN') return { reason: 'stale' };
        return applyRoundProgression(latest, latest.teams, round);
      });
    } catch (err) {
      pLocal.advanceSentSig = '';
      console.error('[VW] Advance round error:', err);
    }
  }

  window.placePerfectSlot = async (statKey) => {
    const room = local.roomData;
    const user = getCurrentUser();
    if (!room || !user || room.status !== 'AUCTION' || room.rules?.gameMode !== 'perfect_character') return;
    const perf = room.auction?.perfect;
    if (!perf || perf.phase === 'SHOWDOWN' || isRoundRolling(room, perf) || pLocal.placeInFlight) return;

    pLocal.placeInFlight = true;
    pLocal.stealMode = false;
    pLocal.stealTargetKey = null;
    triggerTapFeedback();

    const expectedRound = perf.round;
    const myIdxSnap = (room.teams || []).findIndex(t => t.captainUid === user.uid);
    const myTeamSnap = myIdxSnap >= 0 ? room.teams[myIdxSnap] : null;
    if (myTeamSnap && !myTeamSnap.slots?.[statKey] && !(myTeamSnap.placedRounds || []).includes(expectedRound)) {
      const cardSnap = room.pool?.[myTeamSnap.activeCardIndex];
      if (cardSnap) {
        pLocal.seeBestHint = null;
        const optimisticTeams = room.teams.map((t, idx) =>
          idx === myIdxSnap
            ? {
                ...t,
                revealActive: false,
                slots: { ...t.slots, [statKey]: { char: cardSnap, round: expectedRound, stolen: false } },
                placedRounds: [...(t.placedRounds || []), expectedRound],
              }
            : t
        );
        renderPerfectArena({ ...room, teams: optimisticTeams }, true);
      }
    }
    try {
      const res = await mutateRoom(local.roomId, (latest) => {
        const latestPerf = latest.auction?.perfect;
        if (!latestPerf || latestPerf.round !== expectedRound || latestPerf.phase === 'SHOWDOWN') return { reason: 'stale_round' };
        const myIdx = latest.teams.findIndex(t => t.captainUid === user.uid);
        if (myIdx === -1) return { reason: 'not_player' };
        const myTeam = latest.teams[myIdx];
        if ((myTeam.placedRounds || []).includes(expectedRound)) return { reason: 'already_placed' };
        if (myTeam.slots?.[statKey]) return { reason: 'slot_taken' };

        const card = latest.pool?.[myTeam.activeCardIndex];
        if (!card) return { reason: 'missing_card' };

        const updatedTeams = latest.teams.map((t, idx) =>
          idx === myIdx
            ? {
                ...t,
                revealActive: false,
                revealRound: null,
                revealCardIndex: null,
                slots: { ...t.slots, [statKey]: { char: card, round: expectedRound, stolen: false } },
                placedRounds: [...(t.placedRounds || []), expectedRound],
              }
            : t
        );
        return applyRoundProgression(latest, updatedTeams, expectedRound);
      });

      if (res.applied) {
        playTone(640, 0.09, 'triangle', 0.11);
        pLocal.seeBestHint = null;
        if (local.roomData) renderPerfectArena(local.roomData);
      } else {
        if (local.roomData) renderPerfectArena(local.roomData);
        if (res.reason === 'not_player') {
          showToast('Could not match your player slot — try rejoining the room.', 'error');
        } else if (res.reason === 'missing_card') {
          showToast('Rolled card missing — please wait a second and tap again.', 'error');
        }
      }
    } catch (err) {
      console.error('[VW] Place slot error:', err);
      const detail = err?.code || err?.message || '';
      showToast(detail ? `Failed to place (${detail}) — tap again.` : 'Failed to place character — please tap again.', 'error');
    } finally {
      pLocal.placeInFlight = false;
    }
  };

  window.usePerfectLifeline = async (type) => {
    const room = local.roomData;
    const user = getCurrentUser();
    if (!room || !user || room.status !== 'AUCTION') return;
    const perf = room.auction?.perfect;
    if (!perf || perf.phase === 'SHOWDOWN') return;

    const myIdx = room.teams.findIndex(t => t.captainUid === user.uid);
    if (myIdx === -1) return;
    const myTeam = room.teams[myIdx];
    const oppTeam = room.teams[myIdx === 0 ? 1 : 0];
    const round = perf.round;

    if ((myTeam.lifelines?.[type] || 0) <= 0) return;
    triggerTapFeedback();

    if (type === 'steal') {
      if (isRoundRolling(room, perf) || (myTeam.placedRounds || []).includes(round)) return;
      const oppHasAnySlot = PERFECT_STATS.some(st => Boolean(oppTeam?.slots?.[st.key]));
      const myHasOpenSlot = PERFECT_STATS.some(st => !myTeam?.slots?.[st.key]);
      if (!oppHasAnySlot) {
        showToast('Opponent has not placed any character yet to steal!', 'info');
        return;
      }
      if (!myHasOpenSlot) {
        showToast('No open stat slots remaining on your build!', 'info');
        return;
      }
      pLocal.stealMode = !pLocal.stealMode;
      pLocal.stealTargetKey = null;
      renderPerfectArena(room);
      return;
    }

    if (type === 'seeBest') {
      const card = room.pool?.[myTeam.activeCardIndex];
      if (!card) return;
      let bestKey = null;
      let bestVal = -1;
      for (const st of PERFECT_STATS) {
        if (myTeam.slots?.[st.key]) continue;
        const v = Number(card.stats?.[st.key]) || 0;
        if (v > bestVal) {
          bestVal = v;
          bestKey = st.key;
        }
      }
      if (!bestKey) return;
      pLocal.seeBestHint = { round, cardId: card.id, statKey: bestKey };
      playTone(760, 0.12, 'triangle', 0.12);
      const optTeams = room.teams.map((t, i) =>
        i === myIdx ? { ...t, lifelines: { ...t.lifelines, seeBest: 0 } } : t
      );
      renderPerfectArena({ ...room, teams: optTeams }, true);
      const res = await mutateRoom(local.roomId, (latest) => {
        const idx = latest.teams.findIndex(t => t.captainUid === user.uid);
        if (idx === -1 || (latest.teams[idx].lifelines?.seeBest || 0) <= 0) return { reason: 'unavailable' };
        const teams = latest.teams.map((t, i) =>
          i === idx ? { ...t, lifelines: { ...t.lifelines, seeBest: 0 } } : t
        );
        return { patch: { teams }, meta: { ok: true } };
      });
      if (!res?.applied) {
        pLocal.seeBestHint = null;
        if (local.roomData) renderPerfectArena(local.roomData);
      }
      return;
    }

    if (type === 'revealAll') {
      if (isRoundRolling(room, perf) || (myTeam.placedRounds || []).includes(round)) return;
      const expectedRound = round;
      const optTeams = room.teams.map((tm, i) =>
        i === myIdx
          ? {
              ...tm,
              revealActive: true,
              revealRound: expectedRound,
              revealCardIndex: tm.activeCardIndex,
              lifelines: { ...tm.lifelines, revealAll: 0 },
            }
          : tm
      );
      renderPerfectArena({ ...room, teams: optTeams }, true);
      playTone(700, 0.14, 'triangle', 0.12);
      const res = await mutateRoom(local.roomId, (latest) => {
        const lp = latest.auction?.perfect;
        if (!lp || lp.round !== expectedRound || lp.phase === 'SHOWDOWN') return { reason: 'stale' };
        const idx = latest.teams.findIndex(t => t.captainUid === user.uid);
        if (idx === -1) return { reason: 'not_player' };
        const t = latest.teams[idx];
        if ((t.lifelines?.revealAll || 0) <= 0 || (t.placedRounds || []).includes(expectedRound)) return { reason: 'unavailable' };
        const teams = latest.teams.map((tm, i) =>
          i === idx
            ? {
                ...tm,
                revealActive: true,
                revealRound: expectedRound,
                revealCardIndex: tm.activeCardIndex,
                lifelines: { ...tm.lifelines, revealAll: 0 },
              }
            : tm
        );
        return { patch: { teams }, meta: { ok: true } };
      });
      if (res.applied) {
        showToast('Revealed all stats for your current rolled character!', 'success');
      } else if (local.roomData) {
        renderPerfectArena(local.roomData);
      }
      return;
    }

    if (type === 'reroll') {
      const expectedRound = round;
      setBtnBusy('lifelineRerollBtn', true, 'Rerolling...');
      try {
        const res = await mutateRoom(local.roomId, (latest) => {
          if (latest.auction?.perfect?.round !== expectedRound) return { reason: 'stale' };
          const idx = latest.teams.findIndex(t => t.captainUid === user.uid);
          if (idx === -1) return { reason: 'not_player' };
          const t = latest.teams[idx];
          if ((t.lifelines?.reroll || 0) <= 0 || (t.placedRounds || []).includes(expectedRound)) return { reason: 'unavailable' };
          const rerollPoolIdx = (idx === 0 ? 10 : 15) + (expectedRound - 1);
          if (!latest.pool?.[rerollPoolIdx]) return { reason: 'missing_reroll' };
          const teams = latest.teams.map((tm, i) =>
            i === idx
              ? {
                  ...tm,
                  activeCardIndex: rerollPoolIdx,
                  revealActive: false,
                  revealRound: null,
                  revealCardIndex: null,
                  lifelines: { ...tm.lifelines, reroll: 0 },
                }
              : tm
          );
          return { patch: { teams }, meta: { ok: true } };
        });
        if (res.applied) {
          pLocal.seeBestHint = null;
          pLocal.stealMode = false;
          pLocal.stealTargetKey = null;
          showToast('Rerolled your character!', 'info');
        }
      } finally {
        setBtnBusy('lifelineRerollBtn', false);
        if (local.roomData) renderPerfectArena(local.roomData);
      }
    }
  };

  window.selectPerfectStealTarget = (oppStatKey) => {
    const room = local.roomData;
    const user = getCurrentUser();
    if (!room || !user || !pLocal.stealMode || room.status !== 'AUCTION') return;
    const perf = room.auction?.perfect;
    if (!perf || perf.phase === 'SHOWDOWN' || isRoundRolling(room, perf)) return;
    const myIdx = room.teams.findIndex(t => t.captainUid === user.uid);
    if (myIdx === -1) return;
    const oppTeam = room.teams[myIdx === 0 ? 1 : 0];
    if (!oppTeam?.slots?.[oppStatKey]) return;

    triggerTapFeedback();
    pLocal.stealTargetKey = oppStatKey;
    playTone(620, 0.08, 'triangle', 0.1);
    renderPerfectArena(room);
  };

  window.executePerfectSteal = async (oppStatKey, myStatKey) => {
    const targetMyKey = myStatKey || oppStatKey;
    const room = local.roomData;
    const user = getCurrentUser();
    if (!room || !user || !pLocal.stealMode || pLocal.placeInFlight) return;
    const expectedRound = room.auction?.perfect?.round;
    if (!expectedRound) return;

    pLocal.placeInFlight = true;
    pLocal.stealMode = false;
    pLocal.stealTargetKey = null;
    triggerTapFeedback();

    const myIdxSnap = (room.teams || []).findIndex(t => t.captainUid === user.uid);
    const oppIdxSnap = myIdxSnap === 0 ? 1 : 0;
    const myTeamSnap = myIdxSnap >= 0 ? room.teams[myIdxSnap] : null;
    const oppTeamSnap = oppIdxSnap >= 0 ? room.teams[oppIdxSnap] : null;
    if (myTeamSnap && oppTeamSnap && !myTeamSnap.slots?.[targetMyKey] && oppTeamSnap.slots?.[oppStatKey]) {
      const stolenCardSnap = oppTeamSnap.slots[oppStatKey].char;
      const myCurrentCardSnap = room.pool?.[myTeamSnap.activeCardIndex];
      if (stolenCardSnap && myCurrentCardSnap) {
        pLocal.seeBestHint = null;
        const optimisticTeams = room.teams.map((t, idx) => {
          if (idx === myIdxSnap) {
            return {
              ...t,
              revealActive: false,
              slots: { ...t.slots, [targetMyKey]: { char: stolenCardSnap, round: expectedRound, stolen: true } },
              placedRounds: [...(t.placedRounds || []), expectedRound],
              lifelines: { ...t.lifelines, steal: 0 },
            };
          }
          return {
            ...t,
            slots: { ...t.slots, [oppStatKey]: { char: myCurrentCardSnap, round: oppTeamSnap.slots[oppStatKey].round, stolen: false } },
          };
        });
        renderPerfectArena({ ...room, teams: optimisticTeams }, true);
      }
    }

    try {
      const res = await mutateRoom(local.roomId, (latest) => {
        const latestPerf = latest.auction?.perfect;
        if (!latestPerf || latestPerf.round !== expectedRound || latestPerf.phase === 'SHOWDOWN') return { reason: 'stale' };
        const myIdx = latest.teams.findIndex(t => t.captainUid === user.uid);
        if (myIdx === -1) return { reason: 'not_player' };
        const oppIdx = myIdx === 0 ? 1 : 0;
        const myTeam = latest.teams[myIdx];
        const oppTeam = latest.teams[oppIdx];

        if ((myTeam.lifelines?.steal || 0) <= 0 || (myTeam.placedRounds || []).includes(expectedRound)) return { reason: 'unavailable' };
        if (myTeam.slots?.[targetMyKey] || !oppTeam?.slots?.[oppStatKey]) return { reason: 'invalid_slot' };

        const stolenCard = oppTeam.slots[oppStatKey].char;
        const myCurrentCard = latest.pool?.[myTeam.activeCardIndex];
        if (!stolenCard || !myCurrentCard) return { reason: 'missing_card' };

        const updatedTeams = latest.teams.map((t, idx) => {
          if (idx === myIdx) {
            return {
              ...t,
              revealActive: false,
              revealRound: null,
              revealCardIndex: null,
              slots: { ...t.slots, [targetMyKey]: { char: stolenCard, round: expectedRound, stolen: true } },
              placedRounds: [...(t.placedRounds || []), expectedRound],
              lifelines: { ...t.lifelines, steal: 0 },
            };
          }
          return {
            ...t,
            slots: { ...t.slots, [oppStatKey]: { char: myCurrentCard, round: oppTeam.slots[oppStatKey].round, stolen: false } },
          };
        });

        return applyRoundProgression(latest, updatedTeams, expectedRound);
      });

      if (res.applied) {
        playTone(820, 0.18, 'triangle', 0.13);
        pLocal.seeBestHint = null;
        showToast(`Stole opponent's character into your ${targetMyKey.toUpperCase()} slot!`, 'success');
        if (local.roomData) renderPerfectArena(local.roomData);
      } else if (local.roomData) {
        renderPerfectArena(local.roomData);
      }
    } catch (err) {
      console.error('[VW] Execute steal error:', err);
      const detail = err?.code || err?.message || '';
      showToast(detail ? `Failed to complete steal (${detail}) — try again.` : 'Failed to complete steal — please try again.', 'error');
    } finally {
      pLocal.placeInFlight = false;
    }
  };

  function schedulePerfectBotMove(room) {
    const perf = room.auction?.perfect;
    if (!perf || perf.phase === 'SHOWDOWN') return;
    const botIdx = (room.teams || []).findIndex(t => t.isAI);
    if (botIdx === -1) return;
    const round = perf.round;
    const botTeam = room.teams[botIdx];
    if ((botTeam.placedRounds || []).includes(round)) return;

    const sig = `${room.matchId}_${round}_${botTeam.activeCardIndex}`;
    if (pLocal.botTimeout && pLocal.botScheduledSig === sig) return;

    clearTimeout(pLocal.botTimeout);
    pLocal.botScheduledSig = sig;

    const delay = Math.max(1800, 1400 + Math.floor(Math.random() * 1900));
    pLocal.botTimeout = setTimeout(async () => {
      pLocal.botTimeout = null;
      pLocal.botScheduledSig = '';
      try {
        await mutateRoom(local.roomId, (latest) => {
          const lp = latest.auction?.perfect;
          if (!lp || lp.round !== round || lp.phase === 'SHOWDOWN') return { reason: 'stale' };
          const bTeam = latest.teams?.[botIdx];
          if (!bTeam || !bTeam.isAI || (bTeam.placedRounds || []).includes(round)) return { reason: 'already_placed' };
          const card = latest.pool?.[bTeam.activeCardIndex];
          if (!card) return { reason: 'missing_card' };

          const openKeys = PERFECT_STATS.map(s => s.key).filter(k => !bTeam.slots?.[k]);
          if (!openKeys.length) return { reason: 'no_slots' };
          // Pick top open stat ~70% of time, else random open slot
          openKeys.sort((a, b) => (card.stats?.[b] || 0) - (card.stats?.[a] || 0));
          const chosenKey = Math.random() < 0.7 ? openKeys[0] : openKeys[Math.floor(Math.random() * openKeys.length)];

          const updatedTeams = latest.teams.map((t, idx) =>
            idx === botIdx
              ? {
                  ...t,
                  slots: { ...t.slots, [chosenKey]: { char: card, round, stolen: false } },
                  placedRounds: [...(t.placedRounds || []), round],
                }
              : t
          );
          return applyRoundProgression(latest, updatedTeams, round);
        });
      } catch (err) {
        console.error('[VW] Perfect bot move error:', err);
      }
    }, delay);
  }

  async function autoResolvePerfectRoundTimeout(room, resolveAll = false) {
    const perf = room.auction?.perfect;
    if (!perf || perf.phase === 'SHOWDOWN' || pLocal.resolvingTimeout) return;
    pLocal.resolvingTimeout = true;
    const round = perf.round;
    const uid = getCurrentUser()?.uid;
    try {
      await mutateRoom(local.roomId, (latest) => {
        const lp = latest.auction?.perfect;
        if (!lp || lp.round !== round || lp.phase === 'SHOWDOWN') return { reason: 'not_expired' };
        let changed = false;
        const updatedTeams = latest.teams.map(t => {
          if ((t.placedRounds || []).includes(round)) return t;
          const isMyTeam = Boolean(uid && t.captainUid === uid);
          if (!resolveAll && !isMyTeam && !t.isAI) return t;
          changed = true;
          const openKeys = PERFECT_STATS.map(s => s.key).filter(k => !t.slots?.[k]);
          const shuffledOpen = typeof cryptoShuffle === 'function' ? cryptoShuffle(openKeys) : openKeys;
          const openKey = shuffledOpen[0] || null;
          const card = latest.pool?.[t.activeCardIndex];
          if (!openKey || !card) return { ...t, placedRounds: [...(t.placedRounds || []), round] };
          return {
            ...t,
            revealActive: false,
            revealRound: null,
            revealCardIndex: null,
            slots: { ...t.slots, [openKey]: { char: card, round, stolen: false } },
            placedRounds: [...(t.placedRounds || []), round],
          };
        });
        if (!changed) {
          const allAlreadyPlaced = updatedTeams.length >= 2 && updatedTeams.every(t => (t.placedRounds || []).includes(round));
          if (!allAlreadyPlaced) return { reason: 'nothing_to_resolve' };
          return applyRoundProgression(latest, updatedTeams, round);
        }
        return applyRoundProgression(latest, updatedTeams, round);
      });
    } catch (err) {
      console.error('[VW] Auto-resolve timeout error:', err);
    } finally {
      pLocal.resolvingTimeout = false;
    }
  }

  function renderPerfectRadarChart(p1Slots, p2Slots) {
    const svg = document.getElementById('perfectRadarSvg');
    if (!svg) return;
    const cx = 140;
    const cy = 130;
    const maxR = 88;
    const n = PERFECT_STATS.length;

    const pt = (idx, ratio) => {
      const angle = (-Math.PI / 2) + (idx * (2 * Math.PI / n));
      return [
        (cx + Math.cos(angle) * maxR * ratio).toFixed(1),
        (cy + Math.sin(angle) * maxR * ratio).toFixed(1),
      ];
    };

    const rings = [0.25, 0.5, 0.75, 1].map(r => {
      const pts = PERFECT_STATS.map((_, i) => pt(i, r).join(',')).join(' ');
      return `<polygon points="${pts}" fill="none" stroke="rgba(255,255,255,0.12)" stroke-width="1" />`;
    }).join('');

    const axes = PERFECT_STATS.map((s, i) => {
      const [x2, y2] = pt(i, 1);
      const [lx, ly] = pt(i, 1.18);
      return `
        <line x1="${cx}" y1="${cy}" x2="${x2}" y2="${y2}" stroke="rgba(255,255,255,0.12)" stroke-width="1" />
        <text x="${lx}" y="${ly}" text-anchor="middle" dominant-baseline="middle" fill="#a1a1aa" font-size="10" font-family="JetBrains Mono, monospace" font-weight="700">${s.short}</text>
      `;
    }).join('');

    const polyPoints = (slots) => PERFECT_STATS.map((s, i) => {
      const val = Math.min(100, Math.max(0, Number(slots?.[s.key]?.char?.stats?.[s.key]) || 0));
      return pt(i, val / 100).join(',');
    }).join(' ');

    const p1Pts = polyPoints(p1Slots);
    const p2Pts = polyPoints(p2Slots);

    svg.innerHTML = `
      ${rings}
      ${axes}
      <polygon points="${p2Pts}" fill="rgba(251, 113, 133, 0.22)" stroke="#fb7185" stroke-width="2" />
      <polygon points="${p1Pts}" fill="rgba(34, 211, 238, 0.26)" stroke="#22d3ee" stroke-width="2" />
    `;
  }

  function renderPerfectVerdict(room) {
    if (pLocal.timerRAF) {
      cancelAnimationFrame(pLocal.timerRAF);
      pLocal.timerRAF = null;
    }
    clearTimeout(pLocal.botTimeout);
    pLocal.botTimeout = null;
    pLocal.botScheduledSig = '';
    preloadPerfectPoolPortraits(room);

    const p1 = room.teams?.[0] || {};
    const p2 = room.teams?.[1] || {};
    const clash = computePerfectClashScore(p1.slots, p2.slots);
    savePerfectMatchToHistory(room, clash);

    const p1StatusBadge = renderPresenceBadge(getPresenceStatus(room, p1.captainUid, p1));
    const p2StatusBadge = renderPresenceBadge(getPresenceStatus(room, p2.captainUid, p2));
    const p1NameEl = document.getElementById('perfectVerdictP1Name');
    const p2NameEl = document.getElementById('perfectVerdictP2Name');
    if (p1NameEl) p1NameEl.innerHTML = `${escapeHtml(p1.captainName || 'Player 1')}${p1StatusBadge ? ` ${p1StatusBadge}` : ''}`;
    if (p2NameEl) p2NameEl.innerHTML = `${escapeHtml(p2.captainName || 'Player 2')}${p2StatusBadge ? ` ${p2StatusBadge}` : ''}`;
    renderPerfectRadarChart(p1.slots, p2.slots);

    const host = isHost();
    const rematchBtn = document.getElementById('perfectRematchBtn');
    const opponentPresent = Boolean(p2.captainUid || (p2.isAI && !p2.leftMidDuel));
    if (rematchBtn) {
      rematchBtn.classList.toggle('hidden', !host);
      rematchBtn.textContent = opponentPresent ? 'Rematch' : 'Return to Lobby (Opponent Left)';
    }
    document.getElementById('perfectGuestRematchWait').classList.toggle('hidden', host);

    // Promote AUCTION SHOWDOWN -> VERDICT on Host cleanly
    if (host && room.status !== 'VERDICT') {
      patchRoom(local.roomId, { status: 'VERDICT' }).catch(() => {});
    }

    const matchKey = room.matchId || room.roomId;
    const rowsEl = document.getElementById('perfectShowdownRows');

    const drawStep = (revealedCount) => {
      let sum1 = 0;
      let sum2 = 0;
      let wins1 = 0;
      let wins2 = 0;
      rowsEl.innerHTML = PERFECT_STATS.map((st, idx) => {
        const revealed = idx < revealedCount;
        const s1 = p1.slots?.[st.key];
        const s2 = p2.slots?.[st.key];
        const c1 = s1?.char;
        const c2 = s2?.char;
        const v1 = Number(c1?.stats?.[st.key]) || 0;
        const v2 = Number(c2?.stats?.[st.key]) || 0;
        if (revealed) {
          sum1 += v1;
          sum2 += v2;
          if (v1 > v2) wins1 += 1;
          else if (v2 > v1) wins2 += 1;
        }
        const win1 = revealed && v1 > v2;
        const win2 = revealed && v2 > v1;
        const clashTag = !revealed
          ? ''
          : (win1
            ? '<span class="block font-mono text-[9px] font-extrabold text-cyan-300">P1 +1</span>'
            : (win2
              ? '<span class="block font-mono text-[9px] font-extrabold text-rose-300">P2 +1</span>'
              : '<span class="block font-mono text-[9px] font-bold text-zinc-500">TIE</span>'));
        return `
          <div class="p-3 rounded-xl vw-surface-inset border ${revealed ? 'border-white/[0.12]' : 'border-white/[0.04] opacity-50'} grid grid-cols-12 items-center gap-2">
            <div class="col-span-5 flex items-center gap-2 min-w-0">
              ${c1 ? renderCharacterAvatarHTML(c1, 'w-7 h-7', 'text-[9px]') : ''}
              <div class="min-w-0">
                <p class="text-xs font-bold ${win1 ? 'text-cyan-300' : 'text-zinc-200'} truncate">${escapeHtml(c1?.name || '—')}</p>
                <div class="flex items-center gap-1.5">
                  <span class="font-mono text-xs font-extrabold ${win1 ? 'text-cyan-300' : 'text-zinc-400'}">${revealed ? v1 : '??'}</span>
                  ${s1?.stolen ? STOLEN_TAG_HTML : ''}
                </div>
              </div>
            </div>
            <div class="col-span-2 text-center">
              <span class="font-mono text-[10px] font-bold uppercase text-zinc-400">${st.short}</span>
              ${clashTag}
            </div>
            <div class="col-span-5 flex items-center justify-end gap-2 min-w-0 text-right">
              <div class="min-w-0">
                <p class="text-xs font-bold ${win2 ? 'text-rose-300' : 'text-zinc-200'} truncate">${escapeHtml(c2?.name || '—')}</p>
                <div class="flex items-center justify-end gap-1.5">
                  ${s2?.stolen ? STOLEN_TAG_HTML : ''}
                  <span class="font-mono text-xs font-extrabold ${win2 ? 'text-rose-300' : 'text-zinc-400'}">${revealed ? v2 : '??'}</span>
                </div>
              </div>
              ${c2 ? renderCharacterAvatarHTML(c2, 'w-7 h-7', 'text-[9px]') : ''}
            </div>
          </div>
        `;
      }).join('');

      const p1ClashEl = document.getElementById('perfectVerdictP1Clash');
      const p2ClashEl = document.getElementById('perfectVerdictP2Clash');
      if (p1ClashEl) p1ClashEl.textContent = String(wins1);
      if (p2ClashEl) p2ClashEl.textContent = String(wins2);
      document.getElementById('perfectVerdictP1Avg').textContent = `Avg ${(sum1 / 5).toFixed(1)}`;
      document.getElementById('perfectVerdictP2Avg').textContent = `Avg ${(sum2 / 5).toFixed(1)}`;

      if (revealedCount >= 5) {
        const titleEl = document.getElementById('perfectWinnerTitle');
        const subEl = document.getElementById('perfectWinnerSubtitle');
        if (clash.winnerSide === 'draw') {
          titleEl.textContent = 'DRAW MATCH!';
          subEl.textContent = `Score: ${clash.p1Wins}-${clash.p2Wins} • Tied Avg ${clash.p1Avg.toFixed(1)}`;
        } else {
          const winner = clash.winnerSide === 'p1' ? p1 : p2;
          const winScore = clash.winnerSide === 'p1' ? clash.p1Wins : clash.p2Wins;
          const loseScore = clash.winnerSide === 'p1' ? clash.p2Wins : clash.p1Wins;
          titleEl.textContent = `${(winner.captainName || winner.name).toUpperCase()} WINS THE DUEL!`;
          if (clash.decidedBy === 'avg') {
            subEl.textContent = `Score: ${winScore}-${loseScore} • Won on Avg (${clash.p1Avg.toFixed(1)} vs ${clash.p2Avg.toFixed(1)})`;
          } else {
            subEl.textContent = `Score: ${winScore}-${loseScore} • Avg ${clash.p1Avg.toFixed(1)} vs ${clash.p2Avg.toFixed(1)}`;
          }
        }
      }
    };

    if (pLocal.showdownMatchId === matchKey) {
      drawStep(Math.max(1, pLocal.showdownStep || 1));
      return;
    }
    if (pLocal.showdownInterval) {
      clearInterval(pLocal.showdownInterval);
      pLocal.showdownInterval = null;
    }

    pLocal.showdownMatchId = matchKey;
    pLocal.showdownStep = 1;
    document.getElementById('perfectWinnerTitle').textContent = 'TALLYING SCORES...';
    document.getElementById('perfectWinnerSubtitle').textContent = 'Revealing attribute clash from Strength to Durability.';
    drawStep(1);
    playTone(540, 0.09, 'triangle', 0.1);

    pLocal.showdownInterval = setInterval(() => {
      pLocal.showdownStep += 1;
      drawStep(pLocal.showdownStep);
      playTone(540 + pLocal.showdownStep * 65, 0.1, 'triangle', 0.11);
      if (pLocal.showdownStep >= 5) {
        clearInterval(pLocal.showdownInterval);
        pLocal.showdownInterval = null;
      }
    }, 650);
  }

  return {
    renderPerfectLobby,
    renderPerfectArena,
    renderPerfectVerdict,
    renderPerfectMatchHistory,
    refreshPerfectPresence,
    resetPerfectClientState,
    autoResolvePerfectRoundTimeout,
  };
}
