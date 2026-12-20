import { initPerfectCharacterModule } from './perfect.js?v=20261221b';

// -------------------------------------------------------------------------
// 1. MULTIPLAYER STORAGE LAYER (Firebase Firestore + Local/Broadcast Fallback)
// -------------------------------------------------------------------------
let db = null;
let fbSdk = null;
let currentUser = null;
let useFirebase = false;
let roomUnsubscribe = null;
const broadcastChannel = (() => {
  try {
    return (typeof BroadcastChannel !== 'undefined') ? new BroadcastChannel('verse_wars_sync') : null;
  } catch (_) {
    return null;
  }
})();
const memoryStorage = { local: new Map(), session: new Map() };

function safeStorageGet(kind, key) {
  try {
    const store = kind === 'session' ? window.sessionStorage : window.localStorage;
    const val = store?.getItem(key);
    if (val !== null && val !== undefined) return val;
  } catch (_) {}
  return memoryStorage[kind].get(key) ?? null;
}

function safeStorageSet(kind, key, value) {
  memoryStorage[kind].set(key, String(value));
  try {
    const store = kind === 'session' ? window.sessionStorage : window.localStorage;
    store?.setItem(key, String(value));
  } catch (_) {}
}

function safeStorageRemove(kind, key) {
  memoryStorage[kind].delete(key);
  try {
    const store = kind === 'session' ? window.sessionStorage : window.localStorage;
    store?.removeItem(key);
  } catch (_) {}
}

function getLocalPlayerId() {
  let id = safeStorageGet('session', 'vw_uid');
  if (!id) {
    id = 'usr_' + Math.random().toString(36).substring(2, 10);
    safeStorageSet('session', 'vw_uid', id);
  }
  return id;
}

let backendInitPromise = null;

function ensureBackendReady() {
  return backendInitPromise || initBackend();
}

async function initBackend() {
  if (backendInitPromise) return backendInitPromise;
  backendInitPromise = (async () => {
    currentUser = { uid: getLocalPlayerId() };
    try {
      if (window.__FIREBASE_CONFIG__ && window.__FIREBASE_CONFIG__.apiKey) {
        const loadSdkPromise = Promise.all([
          import('https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js'),
          import('https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js'),
          import('https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js'),
        ]);
        const timeoutPromise = new Promise((_, reject) =>
          setTimeout(() => reject(new Error('Firebase SDK load timeout')), 10000)
        );
        const [appMod, authMod, fsMod] = await Promise.race([loadSdkPromise, timeoutPromise]);
        fbSdk = { ...appMod, ...authMod, ...fsMod };
        const app = fbSdk.initializeApp(window.__FIREBASE_CONFIG__);
        const auth = fbSdk.getAuth(app);
        if (typeof auth.authStateReady === 'function') {
          await auth.authStateReady();
        }
        const fbUser = auth.currentUser || (await fbSdk.signInAnonymously(auth)).user;
        currentUser = { uid: fbUser.uid };
        db = fbSdk.getFirestore(app);
        useFirebase = true;
      }
    } catch (err) {
      console.warn('Running in local/cross-tab sync mode:', err?.message || err);
      useFirebase = false;
    }
  })();
  return backendInitPromise;
}

async function readRoom(roomId) {
  if (useFirebase && db && fbSdk) {
    const snap = await fbSdk.getDoc(fbSdk.doc(db, 'rooms', roomId));
    return snap.exists() ? snap.data() : null;
  }
  const raw = safeStorageGet('local', 'vw_room_' + roomId);
  return raw ? JSON.parse(raw) : null;
}

async function writeRoom(roomId, data) {
  if (useFirebase && db && fbSdk) {
    await fbSdk.setDoc(fbSdk.doc(db, 'rooms', roomId), data);
    return;
  }
  safeStorageSet('local', 'vw_room_' + roomId, JSON.stringify(data));
  if (broadcastChannel) broadcastChannel.postMessage({ roomId, data });
  if (local.roomId === roomId) handleRoomSnapshot(data);
}

async function patchRoom(roomId, partial) {
  if (useFirebase && db && fbSdk) {
    await fbSdk.updateDoc(fbSdk.doc(db, 'rooms', roomId), partial);
    return;
  }
  const existing = await readRoom(roomId);
  if (!existing) return;
  const merged = { ...existing, ...partial };
  await writeRoom(roomId, merged);
}

async function mutateRoom(roomId, mutatorFn) {
  if (!roomId) return { applied: false, reason: 'no_room' };
  if (useFirebase && db && fbSdk) {
    const ref = fbSdk.doc(db, 'rooms', roomId);
    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      let outcome = { applied: false };
      try {
        await fbSdk.runTransaction(db, async (tx) => {
          const snap = await tx.get(ref);
          if (!snap.exists()) {
            outcome = { applied: false, reason: 'not_found' };
            return;
          }
          const current = snap.data();
          const result = mutatorFn(current);
          if (!result || !result.patch) {
            outcome = { applied: false, reason: result?.reason || 'rejected' };
            return;
          }
          tx.update(ref, result.patch);
          outcome = { applied: true, data: result.meta };
        });
        return outcome;
      } catch (err) {
        const code = String(err?.code || '');
        const retryable = code.includes('aborted') || code.includes('failed-precondition') || code.includes('unavailable');
        if (retryable && attempt < maxAttempts) {
          await new Promise(r => setTimeout(r, 120 + Math.floor(Math.random() * 140)));
          continue;
        }
        throw err;
      }
    }
  }
  const existing = await readRoom(roomId);
  if (!existing) return { applied: false, reason: 'not_found' };
  const result = mutatorFn(existing);
  if (!result || !result.patch) {
    return { applied: false, reason: result?.reason || 'rejected' };
  }
  const merged = { ...existing, ...result.patch };
  await writeRoom(roomId, merged);
  return { applied: true, data: result.meta };
}

function subscribeToRoom(roomId, initialRoom = null) {
  if (roomUnsubscribe) {
    roomUnsubscribe();
    roomUnsubscribe = null;
  }
  local.roomId = roomId;
  safeStorageSet('session', 'vw_active_room', roomId);
  saveRecentRoomBookmark(roomId);
  ensureRoomBackGuard(roomId);
  startRoomPresenceLoop();

  if (useFirebase && db && fbSdk) {
    if (initialRoom) handleRoomSnapshot(initialRoom);
    roomUnsubscribe = fbSdk.onSnapshot(fbSdk.doc(db, 'rooms', roomId), (snap) => {
      if (snap.exists()) handleRoomSnapshot(snap.data());
    });
  } else {
    const onStorage = (e) => {
      if (e.key === 'vw_room_' + roomId && e.newValue) {
        handleRoomSnapshot(JSON.parse(e.newValue));
      }
    };
    const onMsg = (e) => {
      if (e.data && e.data.roomId === roomId) {
        handleRoomSnapshot(e.data.data);
      }
    };
    window.addEventListener('storage', onStorage);
    if (broadcastChannel) broadcastChannel.addEventListener('message', onMsg);
    roomUnsubscribe = () => {
      window.removeEventListener('storage', onStorage);
      if (broadcastChannel) broadcastChannel.removeEventListener('message', onMsg);
    };
    if (initialRoom) {
      handleRoomSnapshot(initialRoom);
    } else {
      readRoom(roomId).then((data) => {
        if (data) handleRoomSnapshot(data);
      });
    }
  }
}

// -------------------------------------------------------------------------
// 2. COMPLETE 16 UNIVERSES DATASET (24 CHARACTERS EACH = 384 CHARACTERS)
// -------------------------------------------------------------------------
function makeChar(id, name, role, str, spd, iq, ver, dur) {
  const ovr = Math.round((str + spd + iq + ver + dur) / 5);
  return { id, name, role, stats: { str, spd, iq, ver, dur }, ovr };
}

const UNIVERSES = [
  {
    id: 'mcu',
    name: 'MCU',
    tagline: 'Earth’s Mightiest & Cosmic Titans',
    accent: '#ef4444',
    glow: 'rgba(239, 68, 68, 0.16)',
    characters: [
      makeChar('mcu_1', 'Iron Man', 'Tech Genius', 85, 88, 99, 95, 86),
      makeChar('mcu_2', 'Thor', 'God of Thunder', 97, 90, 78, 92, 96),
      makeChar('mcu_3', 'Scarlet Witch', 'Chaos Reality', 72, 82, 86, 100, 78),
      makeChar('mcu_4', 'Doctor Strange', 'Sorcerer Supreme', 70, 80, 96, 99, 76),
      makeChar('mcu_5', 'Hulk', 'Worldbreaker', 99, 82, 74, 72, 98),
      makeChar('mcu_6', 'Captain Marvel', 'Binary Cosmic', 96, 96, 80, 90, 95),
      makeChar('mcu_7', 'Thanos', 'Mad Titan', 98, 84, 94, 88, 97),
      makeChar('mcu_8', 'Spider-Man', 'Agile Prodigy', 84, 94, 91, 86, 82),
      makeChar('mcu_9', 'Captain America', 'Master Tactician', 82, 84, 92, 80, 85),
      makeChar('mcu_10', 'Vision', 'Mind Synthezoid', 90, 89, 95, 93, 92),
      makeChar('mcu_11', 'Black Panther', 'Wakandan King', 83, 88, 93, 85, 87),
      makeChar('mcu_12', 'Loki', 'God of Mischief', 78, 82, 94, 93, 84),
      makeChar('mcu_13', 'Ant-Man', 'Quantum Shifter', 84, 78, 83, 90, 79),
      makeChar('mcu_14', 'Black Widow', 'Elite Assassin', 72, 82, 90, 81, 74),
      makeChar('mcu_15', 'Hawkeye', 'Master Marksman', 71, 80, 88, 82, 73),
      makeChar('mcu_16', 'Winter Soldier', 'Cybernetic Soldier', 83, 83, 82, 79, 84),
      makeChar('mcu_17', 'Star-Lord', 'Outlaw Tactician', 76, 80, 85, 84, 77),
      makeChar('mcu_18', 'Gamora', 'Deadliest Woman', 82, 86, 84, 80, 81),
      makeChar('mcu_19', 'Rocket Raccoon', 'Weapons Expert', 68, 82, 95, 89, 70),
      makeChar('mcu_20', 'Groot', 'Flora Colossus', 89, 72, 70, 86, 91),
      makeChar('mcu_21', 'War Machine', 'Heavy Artillery', 84, 84, 83, 85, 86),
      makeChar('mcu_22', 'Shang-Chi', 'Ten Rings Master', 86, 91, 84, 89, 85),
      makeChar('mcu_23', 'Hela', 'Goddess of Death', 95, 88, 86, 92, 95),
      makeChar('mcu_24', 'Ultron', 'Rogue AI', 91, 87, 97, 92, 93),
    ],
  },
  {
    id: 'dcu',
    name: 'DCU',
    tagline: 'Justice League & Apokoliptian Gods',
    accent: '#3b82f6',
    glow: 'rgba(59, 130, 246, 0.16)',
    characters: [
      makeChar('dcu_1', 'Superman', 'Man of Steel', 100, 99, 88, 92, 99),
      makeChar('dcu_2', 'Batman', 'Dark Knight', 78, 83, 100, 94, 80),
      makeChar('dcu_3', 'Wonder Woman', 'Amazon Demigod', 95, 92, 87, 88, 94),
      makeChar('dcu_4', 'Flash', 'Speed Force', 80, 100, 90, 93, 82),
      makeChar('dcu_5', 'Aquaman', 'King of Atlantis', 91, 87, 81, 85, 90),
      makeChar('dcu_6', 'Cyborg', 'Apokolips Tech', 88, 85, 96, 95, 89),
      makeChar('dcu_7', 'Green Lantern', 'Emerald Will', 89, 91, 85, 96, 88),
      makeChar('dcu_8', 'Shazam', 'Living Lightning', 95, 94, 78, 88, 94),
      makeChar('dcu_9', 'Black Adam', 'Kahndaq Ruler', 96, 94, 84, 89, 95),
      makeChar('dcu_10', 'Darkseid', 'Lord of Apokolips', 99, 88, 95, 94, 99),
      makeChar('dcu_11', 'Martian Manhunter', 'Shape Telepath', 94, 92, 93, 98, 93),
      makeChar('dcu_12', 'Doctor Fate', 'Lord of Order', 82, 86, 95, 99, 88),
      makeChar('dcu_13', 'Zatanna', 'Backward Magic', 68, 78, 89, 97, 72),
      makeChar('dcu_14', 'Nightwing', 'Acrobatic Leader', 76, 86, 91, 82, 77),
      makeChar('dcu_15', 'Deathstroke', 'Enhanced Mercenary', 84, 86, 93, 84, 85),
      makeChar('dcu_16', 'Harley Quinn', 'Chaos Jester', 73, 82, 84, 79, 75),
      makeChar('dcu_17', 'Joker', 'Clown Prince', 66, 74, 96, 85, 70),
      makeChar('dcu_18', 'Lex Luthor', 'Apex Intellect', 75, 78, 99, 91, 80),
      makeChar('dcu_19', 'Supergirl', 'Kryptonian Fury', 98, 98, 85, 90, 97),
      makeChar('dcu_20', 'Green Arrow', 'Emerald Archer', 72, 81, 88, 82, 74),
      makeChar('dcu_21', 'Raven', 'Empath Demon', 76, 84, 88, 97, 82),
      makeChar('dcu_22', 'Starfire', 'Tamaranean Star', 89, 90, 80, 87, 88),
      makeChar('dcu_23', 'Blue Beetle', 'Reach Scarab', 87, 88, 86, 92, 88),
      makeChar('dcu_24', 'Doomsday', 'Adaptive Monster', 99, 89, 65, 82, 100),
    ],
  },
  {
    id: 'naruto',
    name: 'Naruto',
    tagline: 'Shinobi Legends & Kage',
    accent: '#f97316',
    glow: 'rgba(249, 115, 22, 0.16)',
    characters: [
      makeChar('nar_1', 'Naruto Uzumaki', 'Seventh Hokage', 96, 97, 84, 96, 98),
      makeChar('nar_2', 'Sasuke Uchiha', 'Shadow Kage', 92, 97, 94, 98, 91),
      makeChar('nar_3', 'Itachi Uchiha', 'Genjutsu Prodigy', 84, 93, 99, 97, 80),
      makeChar('nar_4', 'Kakashi Hatake', 'Copy Ninja', 83, 91, 96, 95, 82),
      makeChar('nar_5', 'Madara Uchiha', 'Ghost of Uchiha', 97, 95, 96, 99, 97),
      makeChar('nar_6', 'Hashirama Senju', 'God of Shinobi', 98, 93, 91, 98, 98),
      makeChar('nar_7', 'Minato Namikaze', 'Yellow Flash', 85, 100, 97, 93, 84),
      makeChar('nar_8', 'Might Guy', 'Eighth Gate', 99, 98, 76, 78, 86),
      makeChar('nar_9', 'Gaara', 'Fifth Kazekage', 84, 85, 89, 93, 92),
      makeChar('nar_10', 'Jiraiya', 'Toad Sage', 89, 87, 91, 94, 88),
      makeChar('nar_11', 'Orochimaru', 'Immortal Sannin', 84, 88, 97, 97, 95),
      makeChar('nar_12', 'Tsunade', 'Slug Princess', 96, 83, 90, 88, 93),
      makeChar('nar_13', 'Pain', 'Six Paths', 91, 90, 94, 98, 92),
      makeChar('nar_14', 'Obito Uchiha', 'Kamui Master', 90, 93, 92, 97, 93),
      makeChar('nar_15', 'Shikamaru Nara', 'Shadow Strategist', 70, 78, 100, 86, 74),
      makeChar('nar_16', 'Rock Lee', 'Taijutsu Specialist', 91, 94, 74, 72, 86),
      makeChar('nar_17', 'Neji Hyuga', 'Byakugan Genius', 82, 90, 90, 84, 81),
      makeChar('nar_18', 'Hinata Hyuga', 'Twin Lion Fists', 80, 85, 83, 83, 80),
      makeChar('nar_19', 'Sakura Haruno', 'Byakugo Medic', 95, 84, 89, 87, 91),
      makeChar('nar_20', 'Killer Bee', 'Eight-Tails Host', 93, 92, 82, 90, 93),
      makeChar('nar_21', 'Tobirama Senju', 'Second Hokage', 88, 96, 97, 95, 88),
      makeChar('nar_22', 'Hiruzen Sarutobi', 'Professor Shinobi', 85, 86, 95, 96, 84),
      makeChar('nar_23', 'Kisame Hoshigaki', 'Tailless Tailed Beast', 93, 86, 83, 89, 94),
      makeChar('nar_24', 'Deidara', 'Explosive Artist', 78, 86, 87, 90, 78),
    ],
  },
  {
    id: 'bleach',
    name: 'Bleach',
    tagline: 'Soul Reapers, Espada & Quincy',
    accent: '#06b6d4',
    glow: 'rgba(6, 182, 212, 0.16)',
    characters: [
      makeChar('bl_1', 'Ichigo Kurosaki', 'Substitute Shinigami', 97, 98, 82, 92, 96),
      makeChar('bl_2', 'Sosuke Aizen', 'Transcendent Strategist', 95, 95, 100, 99, 98),
      makeChar('bl_3', 'Genryusai Yamamoto', 'Head Captain', 98, 92, 93, 95, 95),
      makeChar('bl_4', 'Kenpachi Zaraki', 'Pure Combat Monster', 100, 91, 72, 74, 98),
      makeChar('bl_5', 'Byakuya Kuchiki', 'Senbonzakura Noble', 87, 94, 92, 93, 88),
      makeChar('bl_6', 'Toshiro Hitsugaya', 'Ice Prodigy', 85, 91, 91, 92, 85),
      makeChar('bl_7', 'Kisuke Urahara', 'Master Inventor', 85, 91, 100, 98, 86),
      makeChar('bl_8', 'Yoruichi Shihoin', 'Flash Goddess', 88, 100, 90, 89, 86),
      makeChar('bl_9', 'Shunsui Kyoraku', 'Shadow Commander', 88, 92, 94, 96, 89),
      makeChar('bl_10', 'Rukia Kuchiki', 'Absolute Zero', 81, 88, 87, 89, 82),
      makeChar('bl_11', 'Renji Abarai', 'Twin Kings Roar', 90, 89, 80, 85, 89),
      makeChar('bl_12', 'Ulquiorra Cifer', 'Fourth Espada', 93, 96, 90, 91, 94),
      makeChar('bl_13', 'Grimmjow Jaegerjaquez', 'Panther Espada', 92, 94, 78, 82, 91),
      makeChar('bl_14', 'Yhwach', 'Quincy Almighty', 97, 95, 97, 100, 98),
      makeChar('bl_15', 'Uryu Ishida', 'Antithesis Archer', 83, 91, 95, 94, 85),
      makeChar('bl_16', 'Mayuri Kurotsuchi', 'Mad Scientist', 76, 82, 99, 98, 84),
      makeChar('bl_17', 'Unohana Retsu', 'First Kenpachi', 94, 92, 91, 93, 93),
      makeChar('bl_18', 'Gin Ichimaru', 'God-Killing Spear', 85, 95, 94, 88, 84),
      makeChar('bl_19', 'Coyote Starrk', 'Primera Espada', 88, 95, 89, 91, 88),
      makeChar('bl_20', 'Ichibe Hyosube', 'Monk of Names', 95, 93, 95, 99, 96),
      makeChar('bl_21', 'Jugram Haschwalth', 'Balance Grandmaster', 91, 93, 94, 96, 93),
      makeChar('bl_22', 'Tosen Kaname', 'Justice Blade', 84, 88, 86, 88, 84),
      makeChar('bl_23', 'Shinji Hirako', 'Inverted World', 84, 89, 91, 93, 85),
      makeChar('bl_24', 'Neliel Tu Odelschwanck', 'Former Tres Espada', 90, 92, 84, 86, 90),
    ],
  },
  {
    id: 'sololeveling',
    name: 'Solo Leveling',
    tagline: 'Shadow Monarch & S-Rank Hunters',
    accent: '#8b5cf6',
    glow: 'rgba(139, 92, 246, 0.18)',
    characters: [
      makeChar('sl_1', 'Sung Jin-Woo', 'Shadow Monarch', 96, 97, 94, 100, 96),
      makeChar('sl_2', 'Cha Hae-In', 'S-Rank Sword Saint', 86, 93, 86, 84, 85),
      makeChar('sl_3', 'Igris', 'Blood-Red Commander', 92, 95, 88, 91, 93),
      makeChar('sl_4', 'Beru', 'Shadow Marshal & Ant King', 94, 96, 85, 93, 94),
      makeChar('sl_5', 'Baran', 'Monarch of White Flames', 95, 92, 87, 94, 93),
      makeChar('sl_6', 'Sung Il-Hwan', 'Ruler’s Vessel', 93, 94, 90, 92, 92),
      makeChar('sl_7', 'Liu Zhigang', '7-Star National Hunter', 94, 91, 86, 88, 93),
      makeChar('sl_8', 'Go Gun-Hee', 'Fragment of Brilliant Light', 92, 86, 95, 90, 91),
      makeChar('sl_9', 'Tusk', 'High Orc Shadow Mage', 84, 83, 89, 96, 87),
      makeChar('sl_10', 'Statue of God', 'Cartenon Temple Sentinel', 96, 80, 84, 92, 97),
      makeChar('sl_11', 'Goto Ryuji', 'Draw Sword Guildmaster', 87, 91, 85, 83, 86),
      makeChar('sl_12', 'Baek Yoon-Ho', 'White Tiger Beast', 89, 88, 84, 84, 90),
      makeChar('sl_13', 'Choi Jong-In', 'Ultimate Soldier Mage', 76, 82, 92, 94, 80),
      makeChar('sl_14', 'Woo Jin-Chul', 'Chief Inspector A-Rank', 84, 85, 90, 81, 86),
      makeChar('sl_15', 'Iron', 'Heavy Shadow Tank', 91, 78, 76, 82, 95),
      makeChar('sl_16', 'Tank', 'Shadow Alpha Ice Bear', 90, 82, 72, 80, 93),
      makeChar('sl_17', 'Kaisel', 'Shadow Wyvern Mount', 84, 95, 76, 84, 86),
      makeChar('sl_18', 'Baruka', 'Ice Elf Warlord', 86, 92, 84, 86, 85),
      makeChar('sl_19', 'Min Byung-Gu', 'S-Rank Shadow Healer', 74, 80, 91, 95, 84),
      makeChar('sl_20', 'Hwang Dongsoo', 'Scavenger S-Rank', 90, 85, 79, 82, 89),
      makeChar('sl_21', 'Kang Taeshik', 'Stealth Assassin', 78, 90, 86, 84, 77),
      makeChar('sl_22', 'Esil Radiru', 'Demon Noble Spearman', 80, 85, 84, 83, 81),
      makeChar('sl_23', 'Yoo Jin-Ho', 'Ahjin Vice-Guildmaster', 74, 75, 89, 80, 82),
      makeChar('sl_24', 'Lee Joohee', 'B-Rank Support Healer', 66, 74, 86, 88, 78),
    ],
  },
  {
    id: 'xmen',
    name: 'X-Men',
    tagline: 'Omega Mutants & Brotherhood',
    accent: '#a855f7',
    glow: 'rgba(168, 85, 247, 0.16)',
    characters: [
      makeChar('xm_1', 'Jean Grey', 'Phoenix Force', 88, 90, 90, 100, 92),
      makeChar('xm_2', 'Magneto', 'Master of Magnetism', 92, 88, 95, 98, 91),
      makeChar('xm_3', 'Professor X', 'Omega Telepath', 62, 70, 99, 96, 68),
      makeChar('xm_4', 'Wolverine', 'Adamantium Berserker', 89, 87, 84, 80, 98),
      makeChar('xm_5', 'Storm', 'Weather Goddess', 84, 90, 88, 97, 85),
      makeChar('xm_6', 'Cyclops', 'Optic Field Leader', 82, 83, 93, 86, 81),
      makeChar('xm_7', 'Rogue', 'Power Absorber', 93, 89, 82, 94, 91),
      makeChar('xm_8', 'Gambit', 'Kinetic Charger', 80, 88, 86, 87, 80),
      makeChar('xm_9', 'Nightcrawler', 'Bamf Teleporter', 78, 95, 84, 89, 79),
      makeChar('xm_10', 'Beast', 'Acrobatic Genius', 86, 85, 97, 84, 85),
      makeChar('xm_11', 'Iceman', 'Omega Cryokinetic', 86, 89, 83, 96, 94),
      makeChar('xm_12', 'Colossus', 'Organic Steel', 94, 78, 80, 76, 96),
      makeChar('xm_13', 'Deadpool', 'Merc with a Mouth', 84, 88, 83, 85, 99),
      makeChar('xm_14', 'Cable', 'Time-Travel Soldier', 88, 84, 91, 92, 89),
      makeChar('xm_15', 'Apocalypse', 'First Mutant', 97, 88, 96, 99, 98),
      makeChar('xm_16', 'Mystique', 'Master Infiltrator', 78, 85, 92, 91, 80),
      makeChar('xm_17', 'Emma Frost', 'Diamond Telepath', 84, 80, 94, 92, 91),
      makeChar('xm_18', 'Psylocke', 'Psychic Ninja', 81, 89, 87, 89, 81),
      makeChar('xm_19', 'Magik', 'Limbo Sorceress', 84, 87, 86, 95, 85),
      makeChar('xm_20', 'Quicksilver', 'Supersonic Mutant', 78, 99, 82, 84, 80),
      makeChar('xm_21', 'Juggernaut', 'Unstoppable Force', 98, 82, 72, 74, 98),
      makeChar('xm_22', 'Sabretooth', 'Feral Hunter', 88, 87, 79, 77, 92),
      makeChar('xm_23', 'Bishop', 'Energy Absorber', 88, 83, 86, 90, 90),
      makeChar('xm_24', 'Kitty Pryde', 'Shadowcat Phaser', 74, 84, 89, 91, 88),
    ],
  },
  {
    id: 'onepiece',
    name: 'One Piece',
    tagline: 'Yonko, Admirals & Grand Line Legends',
    accent: '#e11d48',
    glow: 'rgba(225, 29, 72, 0.16)',
    characters: [
      makeChar('op_1', 'Monkey D. Luffy', 'Sun God Nika', 98, 97, 78, 98, 98),
      makeChar('op_2', 'Roronoa Zoro', 'King of Hell', 95, 93, 76, 86, 95),
      makeChar('op_3', 'Sanji', 'Black Leg Ifrit', 91, 96, 88, 88, 92),
      makeChar('op_4', 'Shanks', 'Red-Haired Emperor', 97, 97, 93, 95, 95),
      makeChar('op_5', 'Kaido', 'King of the Beasts', 100, 92, 82, 92, 100),
      makeChar('op_6', 'Whitebeard', 'Strongest Man', 100, 88, 89, 94, 98),
      makeChar('op_7', 'Gol D. Roger', 'Pirate King', 99, 96, 91, 94, 97),
      makeChar('op_8', 'Trafalgar Law', 'Surgeon of Death', 86, 91, 95, 99, 87),
      makeChar('op_9', 'Eustass Kid', 'Magnetic Captain', 92, 86, 80, 90, 91),
      makeChar('op_10', 'Dracule Mihawk', 'World’s Greatest Swordsman', 96, 95, 90, 89, 94),
      makeChar('op_11', 'Portgas D. Ace', 'Fire Fist', 89, 91, 83, 90, 88),
      makeChar('op_12', 'Sabo', 'Flame Emperor', 91, 92, 90, 91, 90),
      makeChar('op_13', 'Akainu', 'Fleet Admiral Magma', 96, 89, 90, 92, 96),
      makeChar('op_14', 'Aokiji', 'Ice Admiral', 93, 90, 89, 93, 94),
      makeChar('op_15', 'Kizaru', 'Light Speed Admiral', 90, 100, 86, 93, 92),
      makeChar('op_16', 'Blackbeard', 'Dark-Quake Yonko', 96, 84, 93, 98, 95),
      makeChar('op_17', 'Big Mom', 'Soul Queen Yonko', 98, 86, 78, 95, 98),
      makeChar('op_18', 'Boa Hancock', 'Pirate Empress', 86, 89, 87, 92, 86),
      makeChar('op_19', 'Jinbe', 'Knight of the Sea', 91, 86, 89, 88, 92),
      makeChar('op_20', 'Nico Robin', 'Demon Child', 82, 83, 97, 92, 82),
      makeChar('op_21', 'Nami', 'Weather Cat Burglar', 70, 82, 94, 89, 73),
      makeChar('op_22', 'Donquixote Doflamingo', 'Heavenly Demon', 89, 90, 93, 94, 90),
      makeChar('op_23', 'Charlotte Katakuri', 'Future Sight Commander', 92, 94, 91, 93, 92),
      makeChar('op_24', 'Yamato', 'Oni Princess', 93, 92, 82, 90, 93),
    ],
  },
  {
    id: 'blackclover',
    name: 'Black Clover',
    tagline: 'Magic Knights, Captains & Devils',
    accent: '#10b981',
    glow: 'rgba(16, 185, 129, 0.16)',
    characters: [
      makeChar('bc_1', 'Asta', 'Anti-Magic Devil Union', 98, 97, 78, 92, 97),
      makeChar('bc_2', 'Yuno Grinberryall', 'Star & Wind Spirit', 92, 97, 91, 96, 92),
      makeChar('bc_3', 'Yami Sukehiro', 'Dark Magic Captain', 96, 94, 88, 93, 95),
      makeChar('bc_4', 'Julius Novachrono', 'Wizard King Time', 88, 98, 98, 100, 90),
      makeChar('bc_5', 'Noelle Silva', 'Valkyrie Sea Dragon', 90, 92, 86, 92, 90),
      makeChar('bc_6', 'Mereoleona Vermillion', 'Uncrowned Lioness', 97, 95, 84, 90, 96),
      makeChar('bc_7', 'Fuegoleon Vermillion', 'Salamander Captain', 92, 90, 91, 92, 92),
      makeChar('bc_8', 'Nozel Silva', 'Mercury Captain', 88, 91, 92, 93, 89),
      makeChar('bc_9', 'Luck Voltia', 'Lightning Berserker', 87, 96, 78, 86, 86),
      makeChar('bc_10', 'Magna Swing', 'Soul Chain Fighter', 85, 85, 84, 86, 87),
      makeChar('bc_11', 'Nacht Faust', 'Shadow Vice-Captain', 88, 93, 95, 96, 89),
      makeChar('bc_12', 'Patolli', 'Light Magic Elf', 89, 98, 87, 91, 88),
      makeChar('bc_13', 'Licht', 'Sword Magic Leader', 95, 97, 90, 95, 93),
      makeChar('bc_14', 'Lumiere Silvamillion', 'First Wizard King', 94, 99, 94, 96, 93),
      makeChar('bc_15', 'Zenon Zogratis', 'Bone & Spatial Devil', 93, 92, 91, 95, 94),
      makeChar('bc_16', 'Dante Zogratis', 'Gravity & Body Devil', 96, 91, 85, 95, 97),
      makeChar('bc_17', 'Vanica Zogratis', 'Blood & Curse Devil', 92, 92, 82, 94, 93),
      makeChar('bc_18', 'Lucius Zogratis', 'Soul Paladin Ruler', 96, 97, 99, 100, 97),
      makeChar('bc_19', 'Charlotte Roselei', 'Blue Rose Captain', 86, 89, 90, 90, 87),
      makeChar('bc_20', 'Jack the Ripper', 'Severing Mantis', 91, 93, 81, 88, 88),
      makeChar('bc_21', 'Rill Boismortier', 'Twilight Painter', 84, 88, 85, 96, 85),
      makeChar('bc_22', 'Dorothy Unsworth', 'Glamour Dream World', 82, 87, 89, 97, 86),
      makeChar('bc_23', 'Charmy Pappitson', 'Dwarf Food Wolf', 88, 85, 80, 91, 89),
      makeChar('bc_24', 'Finral Roulacase', 'Spatial Support', 70, 92, 88, 93, 76),
    ],
  },
  {
    id: 'jjk',
    name: 'Jujutsu Kaisen',
    tagline: 'Special Grade Sorcerers & Curses',
    accent: '#6366f1',
    glow: 'rgba(99, 102, 241, 0.16)',
    characters: [
      makeChar('jjk_1', 'Satoru Gojo', 'Limitless Six Eyes', 96, 99, 97, 100, 98),
      makeChar('jjk_2', 'Ryomen Sukuna', 'King of Curses', 99, 98, 98, 99, 99),
      makeChar('jjk_3', 'Yuji Itadori', 'Black Flash Vessel', 94, 93, 80, 85, 95),
      makeChar('jjk_4', 'Megumi Fushiguro', 'Ten Shadows', 84, 88, 93, 94, 84),
      makeChar('jjk_5', 'Nobara Kugisaki', 'Straw Doll Resonance', 78, 83, 86, 87, 79),
      makeChar('jjk_6', 'Yuta Okkotsu', 'Mimicry Prodigy', 93, 93, 92, 98, 94),
      makeChar('jjk_7', 'Toji Fushiguro', 'Sorcerer Killer', 96, 97, 92, 86, 94),
      makeChar('jjk_8', 'Maki Zenin', 'Heavenly Restriction', 95, 96, 89, 85, 94),
      makeChar('jjk_9', 'Kento Nanami', 'Ratio Overtime', 88, 86, 91, 84, 88),
      makeChar('jjk_10', 'Aoi Todo', 'Boogie Woogie', 91, 89, 93, 90, 90),
      makeChar('jjk_11', 'Suguru Geto', 'Cursed Spirit Manipulation', 88, 89, 93, 97, 89),
      makeChar('jjk_12', 'Kenjaku', 'Millennium Brain', 89, 90, 100, 99, 91),
      makeChar('jjk_13', 'Mahito', 'Idle Transfiguration', 87, 90, 90, 96, 93),
      makeChar('jjk_14', 'Jogo', 'Volcanic Disaster', 90, 93, 84, 92, 87),
      makeChar('jjk_15', 'Hanami', 'Forest Disaster', 91, 85, 84, 90, 94),
      makeChar('jjk_16', 'Choso', 'Blood Manipulation', 88, 89, 87, 91, 90),
      makeChar('jjk_17', 'Kinji Hakari', 'Idle Death Gamble', 91, 91, 86, 93, 97),
      makeChar('jjk_18', 'Hajime Kashimo', 'Mythical Beast Amber', 92, 96, 88, 91, 90),
      makeChar('jjk_19', 'Yuki Tsukumo', 'Star Rage Mass', 98, 91, 92, 93, 91),
      makeChar('jjk_20', 'Hiromi Higuruma', 'Deadly Sentencing', 84, 85, 96, 94, 85),
      makeChar('jjk_21', 'Mei Mei', 'Black Bird Strike', 84, 86, 92, 87, 84),
      makeChar('jjk_22', 'Naobito Zenin', 'Projection Speed', 84, 96, 88, 86, 84),
      makeChar('jjk_23', 'Toge Inumaki', 'Cursed Speech', 76, 84, 85, 89, 78),
      makeChar('jjk_24', 'Mahoraga', 'Eight-Handled Divergent', 98, 94, 76, 97, 99),
    ],
  },
  {
    id: 'demonslayer',
    name: 'Demon Slayer',
    tagline: 'Hashira, Slayers & Upper Moons',
    accent: '#f43f5e',
    glow: 'rgba(244, 63, 94, 0.16)',
    characters: [
      makeChar('ds_1', 'Tanjiro Kamado', 'Sun Breathing Heir', 91, 93, 89, 92, 93),
      makeChar('ds_2', 'Nezuko Kamado', 'Blood Demon Art', 92, 91, 74, 89, 95),
      makeChar('ds_3', 'Zenitsu Agatsuma', 'Thunderclap Flash', 84, 98, 76, 80, 82),
      makeChar('ds_4', 'Inosuke Hashibira', 'Beast Breathing', 90, 91, 74, 83, 91),
      makeChar('ds_5', 'Giyu Tomioka', 'Water Hashira', 91, 93, 90, 91, 90),
      makeChar('ds_6', 'Kyojuro Rengoku', 'Flame Hashira', 94, 93, 88, 88, 92),
      makeChar('ds_7', 'Shinobu Kocho', 'Insect Hashira', 72, 96, 97, 94, 76),
      makeChar('ds_8', 'Tengen Uzui', 'Sound Hashira', 92, 96, 89, 91, 91),
      makeChar('ds_9', 'Muichiro Tokito', 'Mist Hashira', 88, 95, 90, 91, 87),
      makeChar('ds_10', 'Mitsuri Kanroji', 'Love Hashira', 95, 92, 80, 89, 89),
      makeChar('ds_11', 'Obanai Iguro', 'Serpent Hashira', 87, 94, 91, 90, 87),
      makeChar('ds_12', 'Sanemi Shinazugawa', 'Wind Hashira', 94, 95, 87, 89, 94),
      makeChar('ds_13', 'Gyomei Himejima', 'Stone Hashira', 98, 92, 91, 92, 96),
      makeChar('ds_14', 'Kanao Tsuyuri', 'Flower Breathing', 84, 93, 88, 86, 83),
      makeChar('ds_15', 'Genya Shinazugawa', 'Demon Eater', 89, 85, 79, 88, 92),
      makeChar('ds_16', 'Yoriichi Tsugikuni', 'First Sun Swordsman', 99, 100, 95, 96, 96),
      makeChar('ds_17', 'Muzan Kibutsuji', 'Demon King', 98, 97, 96, 99, 100),
      makeChar('ds_18', 'Kokushibo', 'Upper Moon One', 97, 97, 94, 95, 98),
      makeChar('ds_19', 'Doma', 'Upper Moon Two', 93, 94, 92, 96, 96),
      makeChar('ds_20', 'Akaza', 'Upper Moon Three', 96, 95, 88, 89, 97),
      makeChar('ds_21', 'Gyutaro', 'Upper Moon Six', 90, 93, 85, 90, 92),
      makeChar('ds_22', 'Daki', 'Obi Slash Demon', 84, 89, 80, 89, 88),
      makeChar('ds_23', 'Rui', 'Lower Moon Five', 79, 84, 83, 88, 84),
      makeChar('ds_24', 'Enmu', 'Dream Lower One', 75, 80, 88, 93, 84),
    ],
  },
  {
    id: 'dragonball',
    name: 'Dragon Ball',
    tagline: 'Saiyans, Gods & Z-Fighters',
    accent: '#f59e0b',
    glow: 'rgba(245, 158, 11, 0.16)',
    characters: [
      makeChar('db_1', 'Son Goku', 'Ultra Instinct', 99, 99, 86, 97, 98),
      makeChar('db_2', 'Vegeta', 'Ultra Ego Prince', 98, 98, 92, 95, 97),
      makeChar('db_3', 'Son Gohan', 'Beast Awakening', 97, 95, 94, 92, 94),
      makeChar('db_4', 'Future Trunks', 'Sword of Hope', 92, 93, 90, 90, 90),
      makeChar('db_5', 'Piccolo', 'Orange Namekian', 93, 90, 96, 95, 94),
      makeChar('db_6', 'Broly', 'Legendary Super Saiyan', 100, 94, 68, 84, 99),
      makeChar('db_7', 'Beerus', 'God of Destruction', 99, 99, 90, 98, 98),
      makeChar('db_8', 'Whis', 'Attendant Angel', 96, 100, 99, 100, 98),
      makeChar('db_9', 'Jiren', 'Pride Trooper Titan', 99, 97, 88, 88, 98),
      makeChar('db_10', 'Frieza', 'Black Emperor', 97, 96, 95, 93, 97),
      makeChar('db_11', 'Cell', 'Bio-Android Perfect', 92, 91, 95, 96, 95),
      makeChar('db_12', 'Majin Buu', 'Chaos Regenerator', 93, 89, 76, 97, 99),
      makeChar('db_13', 'Goku Black', 'Divine Rose', 94, 95, 91, 94, 92),
      makeChar('db_14', 'Hit', 'Time-Skip Assassin', 91, 98, 95, 96, 90),
      makeChar('db_15', 'Android 17', 'Infinite Barrier', 91, 92, 91, 93, 96),
      makeChar('db_16', 'Android 18', 'Infinite Energy', 88, 90, 88, 87, 92),
      makeChar('db_17', 'Krillin', 'Destructo Disc', 78, 84, 91, 88, 79),
      makeChar('db_18', 'Master Roshi', 'Turtle Hermit', 76, 82, 96, 93, 80),
      makeChar('db_19', 'Tien Shinhan', 'Tri-Beam Master', 82, 85, 89, 88, 82),
      makeChar('db_20', 'Bardock', 'Saiyan Rebel', 86, 87, 84, 80, 86),
      makeChar('db_21', 'Zamasu', 'Immortal Kai', 87, 89, 92, 95, 99),
      makeChar('db_22', 'Toppo', 'Destroyer Candidate', 95, 91, 86, 91, 94),
      makeChar('db_23', 'Caulifla', 'Universe 6 Saiyan', 89, 91, 80, 84, 87),
      makeChar('db_24', 'Yamcha', 'Wolf Fang Fist', 75, 82, 80, 78, 76),
    ],
  },
  {
    id: 'onepunchman',
    name: 'One Punch Man',
    tagline: 'S-Class Heroes & Monster Association',
    accent: '#ef4444',
    glow: 'rgba(239, 68, 68, 0.16)',
    characters: [
      makeChar('opm_1', 'Saitama', 'One-Punch Limitless', 100, 100, 75, 85, 100),
      makeChar('opm_2', 'Genos', 'Demon Cyborg', 90, 93, 88, 93, 84),
      makeChar('opm_3', 'Tatsumaki', 'Tornado of Terror', 78, 92, 92, 99, 90),
      makeChar('opm_4', 'Garou', 'Monster Hero Hunter', 97, 98, 93, 94, 97),
      makeChar('opm_5', 'Bang', 'Silver Fang', 93, 94, 94, 88, 90),
      makeChar('opm_6', 'Atomic Samurai', 'Atomic Slash', 90, 96, 86, 84, 86),
      makeChar('opm_7', 'Flashy Flash', 'Light Speed Ninja', 87, 100, 89, 87, 86),
      makeChar('opm_8', 'Metal Bat', 'Fighting Spirit', 94, 87, 74, 78, 95),
      makeChar('opm_9', 'Watchdog Man', 'Q-City Guardian', 92, 94, 82, 82, 92),
      makeChar('opm_10', 'Child Emperor', 'Tactical Prodigy', 74, 80, 100, 96, 78),
      makeChar('opm_11', 'Superalloy Darkshine', 'Impenetrable Muscle', 96, 85, 78, 76, 98),
      makeChar('opm_12', 'Drive Knight', 'Tactical Transformation', 88, 90, 95, 96, 89),
      makeChar('opm_13', 'Metal Knight', 'Arsenal Genius', 86, 82, 98, 95, 88),
      makeChar('opm_14', 'Zombieman', 'Immortal Detective', 80, 82, 91, 86, 99),
      makeChar('opm_15', 'King', 'King Engine Bluff', 60, 62, 94, 88, 65),
      makeChar('opm_16', 'Fubuki', 'Hellish Blizzard', 72, 82, 89, 90, 77),
      makeChar('opm_17', 'Sweet Mask', 'A-Class Gatekeeper', 90, 91, 87, 86, 92),
      makeChar('opm_18', 'Speed-o’-Sound Sonic', 'Ninja Rival', 81, 97, 85, 84, 80),
      makeChar('opm_19', 'Mumen Rider', 'Justice Crash', 68, 74, 84, 72, 86),
      makeChar('opm_20', 'Lord Boros', 'Dominator of Universe', 98, 98, 86, 93, 98),
      makeChar('opm_21', 'Orochi', 'Monster King', 97, 92, 86, 95, 96),
      makeChar('opm_22', 'Carnage Kabuto', 'House of Evolution', 94, 91, 76, 80, 93),
      makeChar('opm_23', 'Deep Sea King', 'Seafolk Ruler', 90, 89, 78, 82, 90),
      makeChar('opm_24', 'Suiryu', 'Void Fist Champion', 91, 92, 84, 81, 88),
    ],
  },
  {
    id: 'tokyorevengers',
    name: 'Tokyo Revengers',
    tagline: 'Toman Captains, Black Dragons & Tenjiku',
    accent: '#f43f5e',
    glow: 'rgba(244, 63, 94, 0.16)',
    characters: [
      makeChar('tr_1', 'Manjiro Sano', 'Invincible Mikey', 94, 97, 82, 88, 92),
      makeChar('tr_2', 'Ken Ryuguji', 'Toman Vice-President', 93, 88, 86, 85, 95),
      makeChar('tr_3', 'Takemichi Hanagaki', 'Crybaby Hero', 72, 74, 86, 82, 99),
      makeChar('tr_4', 'Izana Kurokawa', 'Tenjiku King', 92, 95, 88, 86, 88),
      makeChar('tr_5', 'Taiju Shiba', 'Black Dragon Boss', 97, 84, 80, 82, 96),
      makeChar('tr_6', 'Keisuke Baji', '1st Division Captain', 89, 88, 82, 84, 91),
      makeChar('tr_7', 'Chifuyu Matsuno', 'Loyal Vice-Captain', 80, 84, 91, 84, 86),
      makeChar('tr_8', 'Takashi Mitsuya', '2nd Division Captain', 86, 86, 90, 87, 88),
      makeChar('tr_9', 'Shuji Hanma', 'Grim Reaper', 90, 87, 83, 84, 95),
      makeChar('tr_10', 'Tetta Kisaki', 'Mastermind Strategist', 66, 70, 99, 92, 72),
      makeChar('tr_11', 'Kakucho', 'Tenjiku Heavenly King', 92, 90, 84, 85, 91),
      makeChar('tr_12', 'Haruchiyo Sanzu', '5th Division Vice', 84, 87, 80, 86, 84),
      makeChar('tr_13', 'Kazutora Hanemiya', 'Valhalla Tiger', 86, 86, 76, 82, 85),
      makeChar('tr_14', 'Nahoya Kawata', 'Smiley Captain', 87, 86, 78, 80, 86),
      makeChar('tr_15', 'Souya Kawata', 'Angry Blue Ogre', 91, 90, 77, 82, 88),
      makeChar('tr_16', 'Hakkai Shiba', '2nd Division Vice', 84, 82, 78, 79, 85),
      makeChar('tr_17', 'Seishu Inui', 'Black Dragon Loyalist', 83, 84, 82, 81, 86),
      makeChar('tr_18', 'Hajime Kokonoi', 'Financial Genius', 78, 82, 95, 88, 80),
      makeChar('tr_19', 'Ran Haitani', 'Roppongi Baton', 85, 85, 84, 84, 82),
      makeChar('tr_20', 'Rindo Haitani', 'Joint Lock Grappler', 86, 84, 83, 84, 83),
      makeChar('tr_21', 'Yasuhiro Muto', '5th Division Captain', 91, 81, 82, 80, 90),
      makeChar('tr_22', 'Haruki Hayashida', 'Pah-chin Captain', 88, 78, 72, 76, 89),
      makeChar('tr_23', 'Ryohei Hayashi', 'Peh-yan Powerhouse', 85, 80, 76, 77, 86),
      makeChar('tr_24', 'Shinichiro Sano', 'First Black Dragon', 74, 76, 90, 88, 82),
    ],
  },
  {
    id: 'boruto',
    name: 'Boruto',
    tagline: 'New Era Shinobi, Karma & Otsutsuki',
    accent: '#ec4899',
    glow: 'rgba(236, 72, 153, 0.16)',
    characters: [
      makeChar('bor_1', 'Boruto Uzumaki', 'Karma Prodigy', 92, 95, 93, 97, 90),
      makeChar('bor_2', 'Kawaki', 'Kara Vessel', 94, 94, 86, 95, 94),
      makeChar('bor_3', 'Sarada Uchiha', 'Sharingan Captain', 85, 88, 92, 90, 84),
      makeChar('bor_4', 'Mitsuki', 'Snake Sage Mode', 86, 93, 90, 94, 87),
      makeChar('bor_5', 'Naruto Uzumaki', 'Seventh Hokage', 98, 97, 91, 96, 99),
      makeChar('bor_6', 'Sasuke Uchiha', 'Shadow Hokage', 95, 97, 96, 98, 92),
      makeChar('bor_7', 'Jigen', 'Otsutsuki Vessel', 98, 97, 94, 97, 95),
      makeChar('bor_8', 'Momoshiki Otsutsuki', 'Karma Parasite', 95, 96, 92, 98, 93),
      makeChar('bor_9', 'Code', 'White Karma', 93, 95, 86, 94, 91),
      makeChar('bor_10', 'Daemon', 'Reflection Cyborg', 95, 98, 82, 99, 96),
      makeChar('bor_11', 'Eida', 'Senrigan Clairvoyant', 68, 76, 96, 99, 78),
      makeChar('bor_12', 'Kashin Koji', 'Perfect Sage', 90, 91, 95, 94, 89),
      makeChar('bor_13', 'Delta', 'Kara Cybernetic', 89, 92, 82, 90, 88),
      makeChar('bor_14', 'Boro', 'Virus Regenerator', 91, 82, 80, 91, 95),
      makeChar('bor_15', 'Urashiki Otsutsuki', 'Rinnegan Hunter', 87, 92, 86, 94, 86),
      makeChar('bor_16', 'Kinshiki Otsutsuki', 'Chakra Weapon Master', 95, 88, 76, 85, 92),
      makeChar('bor_17', 'Shikadai Nara', 'Shadow Strategist', 74, 80, 96, 88, 78),
      makeChar('bor_18', 'Inojin Yamanaka', 'Super Beast Scroll', 72, 81, 86, 87, 76),
      makeChar('bor_19', 'Chocho Akimichi', 'Butterfly Mode', 86, 78, 78, 82, 84),
      makeChar('bor_20', 'Shinki', 'Iron Sand Prodigy', 86, 83, 88, 91, 88),
      makeChar('bor_21', 'Konohamaru Sarutobi', 'Team 7 Sensei', 84, 86, 87, 89, 84),
      makeChar('bor_22', 'Himawari Uzumaki', 'Byakugan Awakened', 80, 84, 84, 86, 82),
      makeChar('bor_23', 'Sumire Kakei', 'Nue Summoner', 76, 82, 90, 88, 79),
      makeChar('bor_24', 'Shikamaru Nara', 'Hokage Advisor', 75, 80, 99, 92, 79),
    ],
  },
  {
    id: 'bluelock',
    name: 'Blue Lock',
    tagline: 'Egoist Strikers & U-20 World Stage',
    accent: '#2563eb',
    glow: 'rgba(37, 99, 235, 0.16)',
    characters: [
      makeChar('blck_1', 'Yoichi Isagi', 'Metavision Striker', 80, 86, 99, 95, 86),
      makeChar('blck_2', 'Rin Itoshi', 'Puppeteer Striker', 90, 91, 96, 96, 88),
      makeChar('blck_3', 'Sae Itoshi', 'New Gen XI', 86, 92, 98, 97, 88),
      makeChar('blck_4', 'Michael Kaiser', 'Kaiser Impact', 93, 93, 94, 94, 89),
      makeChar('blck_5', 'Seishiro Nagi', 'Trapping Genius', 85, 86, 84, 97, 82),
      makeChar('blck_6', 'Meguru Bachira', 'Monster Dribbler', 80, 92, 88, 95, 84),
      makeChar('blck_7', 'Shoei Baro', 'King of Villains', 96, 88, 82, 88, 94),
      makeChar('blck_8', 'Ryusei Shido', 'Penalty Box Demon', 94, 93, 83, 94, 91),
      makeChar('blck_9', 'Hyoma Chigiri', 'Red Panther', 80, 99, 84, 86, 82),
      makeChar('blck_10', 'Rensuke Kunigami', 'Wild Card Left', 95, 87, 80, 84, 94),
      makeChar('blck_11', 'Reo Mikage', 'Chameleon Midfielder', 84, 86, 93, 97, 86),
      makeChar('blck_12', 'Oliver Aiku', 'U-20 Iron Captain', 93, 87, 94, 90, 95),
      makeChar('blck_13', 'Julian Loki', 'Godspeed Prodigy', 88, 100, 90, 93, 88),
      makeChar('blck_14', 'Tabito Karasu', 'Crow Assassin', 85, 86, 94, 91, 88),
      makeChar('blck_15', 'Eita Otoya', 'Shadow Ninja', 80, 94, 86, 85, 82),
      makeChar('blck_16', 'Kenyu Yukimiya', '1v1 Emperor', 85, 92, 84, 88, 84),
      makeChar('blck_17', 'Gin Gagamaru', 'Beast Goalkeeper', 89, 90, 84, 92, 92),
      makeChar('blck_18', 'Ikki Niko', 'Watchtower Defender', 76, 82, 95, 88, 82),
      makeChar('blck_19', 'Jyubei Aryu', 'Glam Aerial Ace', 88, 84, 80, 86, 88),
      makeChar('blck_20', 'Aoshi Tokimitsu', 'Infinite Stamina', 92, 87, 74, 80, 97),
      makeChar('blck_21', 'Zantetsu Tsurugi', 'Acceleration Left', 83, 95, 70, 79, 83),
      makeChar('blck_22', 'Yo Hiori', 'Precision Passer', 76, 84, 95, 92, 80),
      makeChar('blck_23', 'Ranze Kurona', 'Planet Hotline', 76, 93, 88, 87, 82),
      makeChar('blck_24', 'Shuto Sendo', 'U-20 Ace Striker', 83, 85, 82, 83, 84),
    ],
  },
  {
    id: 'mha',
    name: 'My Hero Academia',
    tagline: 'Pro Heroes, Class 1-A & League of Villains',
    accent: '#22c55e',
    glow: 'rgba(34, 197, 94, 0.16)',
    characters: [
      makeChar('mha_1', 'Izuku Midoriya', 'One For All', 96, 97, 94, 98, 93),
      makeChar('mha_2', 'Katsuki Bakugo', 'Dynamight Explosion', 92, 96, 91, 94, 90),
      makeChar('mha_3', 'Shoto Todoroki', 'Half-Cold Half-Hot', 89, 88, 89, 96, 89),
      makeChar('mha_4', 'All Might', 'Symbol of Peace', 100, 98, 86, 88, 97),
      makeChar('mha_5', 'Tomura Shigaraki', 'Decay Awakening', 96, 95, 88, 97, 98),
      makeChar('mha_6', 'All For One', 'Demon Lord', 96, 91, 97, 100, 95),
      makeChar('mha_7', 'Endeavor', 'Flame Hero #1', 94, 90, 89, 92, 93),
      makeChar('mha_8', 'Hawks', 'Fierce Wings', 80, 97, 93, 94, 82),
      makeChar('mha_9', 'Dabi', 'Blueflame Villain', 92, 86, 84, 88, 78),
      makeChar('mha_10', 'Mirio Togata', 'Lemillion Permeation', 88, 92, 91, 94, 91),
      makeChar('mha_11', 'Shota Aizawa', 'Eraser Head', 81, 88, 94, 95, 85),
      makeChar('mha_12', 'Rumi Usagiyama', 'Rabbit Hero Mirko', 93, 95, 82, 84, 94),
      makeChar('mha_13', 'Lady Nagant', 'Air Walk Sniper', 84, 88, 91, 92, 82),
      makeChar('mha_14', 'Overhaul', 'Shie Hassaikai Boss', 88, 85, 92, 95, 88),
      makeChar('mha_15', 'Himiko Toga', 'Transform Villain', 76, 88, 84, 91, 80),
      makeChar('mha_16', 'Twice', 'Sad Man’s Parade', 80, 82, 80, 96, 82),
      makeChar('mha_17', 'Stain', 'Hero Killer', 84, 91, 87, 86, 86),
      makeChar('mha_18', 'Tamaki Amajiki', 'Suneater Manifest', 87, 84, 86, 94, 86),
      makeChar('mha_19', 'Nejire Hado', 'Wave Motion', 86, 87, 82, 89, 85),
      makeChar('mha_20', 'Ochaco Uraraka', 'Uravity Zero-G', 76, 82, 85, 88, 81),
      makeChar('mha_21', 'Tenya Ida', 'Turbo Ingenium', 82, 95, 84, 80, 83),
      makeChar('mha_22', 'Eijiro Kirishima', 'Red Riot Unbreakable', 88, 78, 77, 78, 97),
      makeChar('mha_23', 'Fumikage Tokoyami', 'Dark Shadow', 89, 86, 85, 90, 86),
      makeChar('mha_24', 'Hitoshi Shinso', 'Brainwashing', 72, 78, 90, 91, 77),
    ],
  },
];

// -------------------------------------------------------------------------
// 3. ZERO-MISMATCH SOLO CHARACTER PORTRAIT ENGINE
// -------------------------------------------------------------------------
const PORTRAIT_CACHE_KEY = 'vw_portrait_cache_v3';
const portraitCache = (() => {
  try {
    const raw = localStorage.getItem(PORTRAIT_CACHE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch (_) {
    return {};
  }
})();
const universePreloaded = {};
const universePreloadPromises = {};
let superheroDatasetPromise = null;

function persistPortraitCache() {
  try {
    localStorage.setItem(PORTRAIT_CACHE_KEY, JSON.stringify(portraitCache));
  } catch (_) {}
}

function normKey(str) {
  return (str || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function getSuperheroDataset() {
  if (!superheroDatasetPromise) {
    superheroDatasetPromise = fetch('https://cdn.jsdelivr.net/gh/akabab/superhero-api@0.3.0/api/all.json')
      .then(r => (r.ok ? r.json() : []))
      .catch(() => []);
  }
  return superheroDatasetPromise;
}

// AniList Media IDs & page budgets per anime universe (batched into 1 GraphQL call per verse)
const ANILIST_MEDIA_IDS = {
  naruto: [{ id: 1735, pages: 3 }],
  bleach: [{ id: 269, pages: 4 }, { id: 116674, pages: 2 }],
  sololeveling: [{ id: 151807, pages: 2 }, { id: 176496, pages: 2 }],
  onepiece: [{ id: 21, pages: 4 }],
  blackclover: [{ id: 97940, pages: 3 }],
  jjk: [{ id: 113415, pages: 2 }, { id: 145064, pages: 2 }, { id: 172463, pages: 1 }],
  demonslayer: [{ id: 101922, pages: 2 }, { id: 112151, pages: 1 }, { id: 142329, pages: 1 }, { id: 145139, pages: 1 }],
  dragonball: [{ id: 813, pages: 2 }, { id: 21175, pages: 2 }, { id: 101302, pages: 2 }],
  onepunchman: [{ id: 21087, pages: 2 }, { id: 97668, pages: 2 }],
  tokyorevengers: [{ id: 120120, pages: 2 }, { id: 142853, pages: 1 }, { id: 163329, pages: 2 }],
  boruto: [{ id: 97938, pages: 6 }],
  bluelock: [{ id: 137822, pages: 2 }, { id: 163146, pages: 2 }],
  mha: [{ id: 21459, pages: 2 }, { id: 104276, pages: 2 }, { id: 139630, pages: 3 }],
};

// Explicit AniList alias lookup for full names / titles
const ANILIST_ALIASES = {
  'Pain': ['nagato', 'pain'],
  'Might Guy': ['guymight', 'mightguy', 'maitogai'],
  'Obito Uchiha': ['tobi', 'obitouchiha'],
  'Neji Hyuga': ['nejihyuuga', 'nejihyuga'],
  'Hinata Hyuga': ['hinatahyuuga', 'hinatahyuga'],
  'Sosuke Aizen': ['sousukeaizen', 'sosukeaizen'],
  'Genryusai Yamamoto': ['genryuusaiyamamoto', 'genryuusaishigekuniyamamoto', 'yamamoto'],
  'Toshiro Hitsugaya': ['toushirouhitsugaya', 'toshirohitsugaya'],
  'Yoruichi Shihoin': ['yoruichishihouin', 'yoruichishihoin'],
  'Shunsui Kyoraku': ['jirousakuranosukeshunsuikyouraku', 'shunsuikyouraku', 'shunsuikyoraku'],
  'Uryu Ishida': ['uryuuishida', 'uryuishida'],
  'Unohana Retsu': ['retsuunohana', 'unohanaretsu'],
  'Ichibe Hyosube': ['ichibehyousube', 'ichibehyosube'],
  'Tosen Kaname': ['kanametousen', 'tosenkaname'],
  'Neliel Tu Odelschwanck': ['nellieltuoderschvank', 'neltu', 'neliel'],
  'Monkey D. Luffy': ['luffymonkey', 'monkeydluffy', 'luffy'],
  'Roronoa Zoro': ['zorororonoa', 'roronoazoro', 'zolo'],
  'Kaido': ['kaidou', 'kaido'],
  'Portgas D. Ace': ['aceportgas', 'portgasdace', 'ace'],
  'Gol D. Roger': ['rogergold', 'goldroger', 'roger'],
  'Trafalgar Law': ['lawtrafalgar', 'trafalgarlaw'],
  'Eustass Kid': ['kideustass', 'eustasskid'],
  'Boa Hancock': ['hancockboa', 'boahancock'],
  'Nico Robin': ['robinnico', 'nicorobin'],
  'Donquixote Doflamingo': ['doflamingodonquixote', 'donquixotedoflamingo'],
  'Charlotte Katakuri': ['katakuricharlotte', 'charlottekatakuri'],
  'Akainu': ['sakazuki', 'akainu'],
  'Aokiji': ['kuzan', 'aokiji'],
  'Kizaru': ['borsalino', 'kizaru'],
  'Blackbeard': ['teachmarshall', 'marshalldteach', 'blackbeard'],
  'Big Mom': ['linlincharlotte', 'charlottelinlin', 'bigmom'],
  'Yuno Grinberryall': ['yuno', 'yunogrinberryall'],
  'Patolli': ['patolli', 'patri'],
  'Lumiere Silvamillion': ['lumieresilvamillionclover', 'lumiere'],
  'Yuji Itadori': ['yuujiitadori', 'yujiitadori'],
  'Suguru Geto': ['sugurugetou', 'sugurugeto'],
  'Mahoraga': ['yatsukanotsurugiikaishinshoumakora', 'eighthandledsworddivergentsiladivinegeneralmahoraga', 'mahoraga', 'makora'],
  'Tanjiro Kamado': ['tanjiroukamado', 'tanjiro'],
  'Giyu Tomioka': ['giyuutomioka', 'giyutomioka'],
  'Kyojuro Rengoku': ['kyoujurourengoku', 'kyojurorengoku'],
  'Shinobu Kocho': ['shinobukochou', 'shinobukocho'],
  'Muichiro Tokito': ['muichiroutokitou', 'muichirotokito'],
  'Gyomei Himejima': ['gyoumeihimejima', 'gyomeihimejima'],
  'Doma': ['douma', 'doma'],
  'Gyutaro': ['gyuutarou', 'gyutaro'],
  'Son Goku': ['gokuuson', 'gokuson', 'songoku'],
  'Son Gohan': ['gohanson', 'songohan'],
  'Future Trunks': ['futuretrunks', 'trunks'],
  'Frieza': ['freeza', 'frieza'],
  'Majin Buu': ['majinboo', 'majinbuu'],
  'Android 17': ['jinzouningen17gou', 'android17'],
  'Android 18': ['jinzouningen18gou', 'android18'],
  'Krillin': ['kuririn', 'krillin'],
  'Master Roshi': ['mutenroushi', 'masterroshi'],
  'Tien Shinhan': ['tenshinhan', 'tienshinhan', 'tien'],
  'Atomic Samurai': ['kamikaze', 'atomicsamurai'],
  'Flashy Flash': ['senkounoflash', 'flashyflash'],
  'Metal Bat': ['bad', 'metalbat'],
  'Watchdog Man': ['bankenman', 'watchdogman'],
  'Child Emperor': ['isamu', 'childemperor'],
  'Superalloy Darkshine': ['chougoukinkurobikari', 'superalloydarkshine'],
  'Drive Knight': ['kudoukishi', 'driveknight'],
  'Metal Knight': ['bofoi', 'metalknight'],
  'Sweet Mask': ['ikemenkamenamaimask', 'handsomelymaskedsweetmask', 'sweetmask'],
  'Speed-o’-Sound Sonic': ['onsokunosonic', 'speedosoundsonic'],
  'Mumen Rider': ['satoru', 'mumenrider'],
  'Lord Boros': ['borossama', 'lordboros'],
  'Carnage Kabuto': ['asurakabuto', 'carnagekabuto'],
  'Deep Sea King': ['shinkaiou', 'deepseaking'],
  // Tokyo Revengers
  'Manjiro Sano': ['manjirousano', 'mikey', 'manjirosano'],
  'Ken Ryuguji': ['kenryuuguji', 'draken', 'kenryuguji'],
  'Shuji Hanma': ['shuujihanma', 'shujihanma'],
  'Seishu Inui': ['seishuuinui', 'inupi', 'seishuinui'],
  'Rindo Haitani': ['rindouhaitani', 'rindohaitani'],
  'Yasuhiro Muto': ['yasuhiromutou', 'mucho', 'yasuhiromuto'],
  'Ryohei Hayashi': ['ryouheihayashi', 'peyan', 'ryoheihayashi'],
  'Shinichiro Sano': ['shinichirousano', 'shinichirosano'],
  // Boruto
  'Momoshiki Otsutsuki': ['momoshikiootsutsuki', 'momoshikiotsutsuki'],
  'Kashin Koji': ['kojikashin', 'kashinkoji'],
  'Urashiki Otsutsuki': ['urashikiootsutsuki', 'urashikiotsutsuki'],
  'Kinshiki Otsutsuki': ['kinshikiootsutsuki', 'kinshikiotsutsuki'],
  'Chocho Akimichi': ['chouchouakimichi', 'chochoakimichi'],
  // Blue Lock
  'Seishiro Nagi': ['seishirounagi', 'seishironagi'],
  'Shoei Baro': ['shoueibarou', 'shoeibaro'],
  'Ryusei Shido': ['ryuuseishidou', 'ryuseishido'],
  'Hyoma Chigiri': ['hyoumachigiri', 'hyomachigiri'],
  'Jyubei Aryu': ['juubeiaryuu', 'jyuubeiaryuu', 'jyubeiaryu'],
  'Yo Hiori': ['youhiori', 'yohiori'],
  'Shuto Sendo': ['shuutosendou', 'shutosendo'],
  // My Hero Academia
  'Katsuki Bakugo': ['katsukibakugou', 'katsukibakugo'],
  'Shoto Todoroki': ['shoutotodoroki', 'shototodoroki'],
  'All Might': ['toshinoriyagi', 'allmight'],
  'Endeavor': ['enjitodoroki', 'endeavor'],
  'Hawks': ['keigotakami', 'hawks'],
  'Shota Aizawa': ['shoutaaizawa', 'shotaaizawa'],
  'Lady Nagant': ['kainatsutsumi', 'ladynagant'],
  'Overhaul': ['kaichisaki', 'overhaul'],
  'Twice': ['jinbubaigawara', 'twice'],
  'Stain': ['chizomeakaguro', 'stain'],
  'Nejire Hado': ['nejirehadou', 'nejirehado'],
  'Tenya Ida': ['tenyaiida', 'tenyaida'],
  'Eijiro Kirishima': ['eijiroukirishima', 'eijirokirishima'],
  'Hitoshi Shinso': ['hitoshishinsou', 'hitoshishinso'],
  // Solo Leveling
  'Sung Jin-Woo': ['jinuseong', 'sungjinwoo'],
  'Cha Hae-In': ['haeincha', 'chahaein'],
  'Sung Il-Hwan': ['ilhwanseong', 'sungilhwan'],
  'Liu Zhigang': ['zhigangliu', 'liuzhigang'],
  'Go Gun-Hee': ['geonhuigo', 'gogunhee'],
  'Statue of God': ['sinsang', 'statueofgod'],
  'Baek Yoon-Ho': ['yunhobaek', 'baekyoonho'],
  'Choi Jong-In': ['jonginchoi', 'choijongin'],
  'Woo Jin-Chul': ['jincheolu', 'woojinchul'],
  'Min Byung-Gu': ['byeonggumin', 'minbyunggu'],
  'Hwang Dongsoo': ['dongsuhwang', 'dongsoohwang', 'hwangdongsoo'],
  'Kang Taeshik': ['taeshikkang', 'kangtaeshik'],
  'Yoo Jin-Ho': ['jinhoyu', 'yoojinho'],
  'Lee Joohee': ['juhuilee', 'leejoohee'],
};

async function fetchAniListUniversePortraits(universe) {
  const specs = ANILIST_MEDIA_IDS[universe.id];
  if (!specs) return;

  const fields = [];
  specs.forEach((spec, mi) => {
    for (let p = 1; p <= spec.pages; p++) {
      fields.push(
        `m${mi}_p${p}: Media(id: ${spec.id}, type: ANIME) { characters(page: ${p}, perPage: 25, sort: [ROLE, FAVOURITES_DESC]) { nodes { name { full alternative } image { large medium } } } }`
      );
    }
  });
  const batchedQuery = `query {\n${fields.join('\n')}\n}`;

  let data = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch('https://graphql.anilist.co', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ query: batchedQuery }),
      });
      if (res.status === 429) {
        const retrySec = parseInt(res.headers.get('Retry-After') || '2', 10);
        const waitMs = Math.min(8000, Math.max(1500, (Number.isFinite(retrySec) ? retrySec : 2) * 1000));
        const statusEl = document.getElementById('portraitCacheStatus');
        if (statusEl) statusEl.textContent = `Rate-limited — retrying ${universe.name} portraits...`;
        await new Promise(r => setTimeout(r, waitMs));
        continue;
      }
      if (!res.ok) break;
      const json = await res.json();
      data = json?.data || null;
      break;
    } catch (_) {
      await new Promise(r => setTimeout(r, 800));
    }
  }

  if (!data) return;

  const charMap = new Map(); // normalizedName -> imageUrl
  for (const block of Object.values(data)) {
    const nodes = block?.characters?.nodes || [];
    for (const node of nodes) {
      const img = node?.image?.large || node?.image?.medium;
      if (!img || img.includes('default.jpg')) continue;
      const full = normKey(node?.name?.full);
      if (full && !charMap.has(full)) charMap.set(full, img);
      for (const alt of node?.name?.alternative || []) {
        const ak = normKey(alt);
        if (ak && !charMap.has(ak)) charMap.set(ak, img);
      }
    }
  }

  for (const ch of universe.characters) {
    const candidates = [normKey(ch.name), ...(ANILIST_ALIASES[ch.name] || []).map(normKey)];
    let found = null;
    for (const key of candidates) {
      if (charMap.has(key)) {
        found = charMap.get(key);
        break;
      }
    }
    if (!found) {
      const target = normKey(ch.name);
      for (const [k, url] of charMap.entries()) {
        if (k.length >= 4 && target.length >= 4 && (k.includes(target) || target.includes(k))) {
          found = url;
          break;
        }
      }
    }
    if (found) portraitCache[ch.id] = found;
  }
}

// Explicit portrait overrides for comic/live-action characters that collide in superhero-api
const COMIC_PORTRAIT_OVERRIDES = {
  mcu_15: {
    wikiSlug: 'Clint_Barton_(Marvel_Cinematic_Universe)',
    fallbackUrl: 'https://cdn.jsdelivr.net/gh/akabab/superhero-api@0.3.0/api/images/md/313-hawkeye.jpg',
  },
};

async function fetchComicUniversePortraits(universe) {
  const allHeroes = await getSuperheroDataset();
  const targetPublisher = universe.id === 'dcu' ? 'dc' : 'marvel';

  for (const ch of universe.characters) {
    const override = COMIC_PORTRAIT_OVERRIDES[ch.id];
    if (override) {
      let resolved = null;
      if (override.wikiSlug) {
        try {
          const res = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(override.wikiSlug)}`);
          if (res.ok) {
            const data = await res.json();
            if (data.type !== 'disambiguation' && data?.thumbnail?.source) {
              resolved = data.thumbnail.source;
            }
          }
        } catch (_) {}
      }
      portraitCache[ch.id] = resolved || override.fallbackUrl || null;
      continue;
    }

    const target = normKey(ch.name);
    // First pass: exact name + publisher match (prevents Marvel Captain Marvel vs DC Shazam collision)
    let match = allHeroes.find(h => {
      const pub = (h?.biography?.publisher || '').toLowerCase();
      if (!pub.includes(targetPublisher)) return false;
      return normKey(h.name) === target || normKey(h?.biography?.fullName) === target;
    });

    // Second pass: relaxed name match within same publisher
    if (!match) {
      match = allHeroes.find(h => {
        const pub = (h?.biography?.publisher || '').toLowerCase();
        if (!pub.includes(targetPublisher)) return false;
        const hn = normKey(h.name);
        return hn.includes(target) || target.includes(hn);
      });
    }

    if (match?.images?.md || match?.images?.sm) {
      portraitCache[ch.id] = match.images.md || match.images.sm;
    } else {
      // Disambiguated Wikipedia summary fallback
      const wikiTitle = encodeURIComponent(ch.name.replace(/\s+/g, '_'));
      try {
        const res = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${wikiTitle}`);
        if (res.ok) {
          const data = await res.json();
          if (data.type !== 'disambiguation' && data?.thumbnail?.source) {
            portraitCache[ch.id] = data.thumbnail.source;
            continue;
          }
        }
      } catch (_) {}
      portraitCache[ch.id] = null;
    }
  }
}

async function preloadUniversePortraits(universeId) {
  const universe = UNIVERSES.find(u => u.id === universeId);
  if (!universe) return;

  const statusEl = document.getElementById('portraitCacheStatus');
  const countLoaded = () => universe.characters.filter(c => Boolean(portraitCache[c.id])).length;

  // Serve immediately from localStorage-backed cache if all characters are already cached
  if (universePreloaded[universeId] || countLoaded() === universe.characters.length) {
    universePreloaded[universeId] = true;
    if (statusEl) statusEl.textContent = `${countLoaded()}/${universe.characters.length} solo portraits ready`;
    return;
  }

  if (universePreloadPromises[universeId]) {
    await universePreloadPromises[universeId];
    return;
  }

  if (statusEl) statusEl.textContent = `Fetching ${universe.name} portraits...`;

  universePreloadPromises[universeId] = (async () => {
    if (ANILIST_MEDIA_IDS[universeId]) {
      await fetchAniListUniversePortraits(universe);
    } else {
      await fetchComicUniversePortraits(universe);
    }
  })();

  try {
    await universePreloadPromises[universeId];
  } finally {
    delete universePreloadPromises[universeId];
  }

  const loadedCount = countLoaded();
  if (loadedCount > 0) {
    universePreloaded[universeId] = true;
    persistPortraitCache();
  }
  if (statusEl) {
    statusEl.textContent = `${loadedCount}/${universe.characters.length} solo portraits ready`;
  }
  if (local.roomData && local.roomData.status === 'AUCTION') {
    if (local.roomData.rules?.gameMode === 'perfect_character') {
      if (local.roomData.auction?.perfect?.phase === 'SHOWDOWN') {
        perfectModule.renderPerfectVerdict(local.roomData);
      } else {
        perfectModule.renderPerfectArena(local.roomData);
      }
    } else {
      renderAuction(local.roomData);
    }
  }
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderCharacterAvatarHTML(char, sizeClass = 'w-7 h-7', textClass = 'text-[10px]') {
  const rawUrl = portraitCache[char.id];
  const url = typeof rawUrl === 'string' && /^https?:\/\//i.test(rawUrl) ? rawUrl : null;
  const initials = char.name.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
  if (url) {
    return `
      <div class="${sizeClass} rounded-full overflow-hidden bg-[#141820] border border-white/[0.14] shrink-0 relative">
        <img src="${escapeHtml(url)}" alt="${escapeHtml(char.name)}" referrerpolicy="no-referrer"
          loading="lazy" decoding="async"
          onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';"
          class="w-full h-full object-cover object-top" />
        <div style="display:none" class="w-full h-full items-center justify-center bg-[#181C26] font-bold ${textClass} text-cyan-300">
          ${escapeHtml(initials)}
        </div>
      </div>
    `;
  }
  return `
    <div class="${sizeClass} rounded-full bg-[#181C26] border border-white/[0.14] shrink-0 flex items-center justify-center font-bold ${textClass} text-cyan-300">
      ${escapeHtml(initials)}
    </div>
  `;
}

// -------------------------------------------------------------------------
// 4. PROCEDURAL WEB AUDIO SOUND EFFECTS (NO EXTERNAL AUDIO URLS)
// -------------------------------------------------------------------------
let audioCtx = null;
function playTone(freq, duration = 0.12, type = 'sine', volume = 0.12) {
  if (!local.soundEnabled) return;
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, audioCtx.currentTime);
    gain.gain.setValueAtTime(volume, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + duration);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + duration);
  } catch (_) {}
}

window.toggleSound = () => {
  local.soundEnabled = !local.soundEnabled;
  document.getElementById('soundOnIcon').classList.toggle('hidden', !local.soundEnabled);
  document.getElementById('soundOffIcon').classList.toggle('hidden', local.soundEnabled);
};

// -------------------------------------------------------------------------
// 5. LOCAL CLIENT STATE & UTILITY HELPERS
// -------------------------------------------------------------------------
function defaultDraftRules() {
  const defaultTeams = 3;
  return {
    universeId: 'mcu',
    teamCount: defaultTeams,
    squadSize: 4,
    poolSize: defaultTeams * 6,
    budgetHalf: 40, // ₹20.0
    bidStepHalf: 1, // ₹0.5
    timerSeconds: 10,
    blindCount: 0,
  };
}

const local = {
  playerName: '',
  roomId: null,
  roomData: null,
  draftRules: defaultDraftRules(),
  soundEnabled: true,
  timerRAF: null,
  aiTimeout: null,
  aiLobbyInterval: null,
  aiLobbySecondsLeft: 5,
  lastRevealedSerial: null,
  lastWholeSecond: 10,
  failoverGraceMs: 850 + Math.floor(Math.random() * 550),
  phaseSig: '',
  phaseAnchorAt: 0,
  effectiveTimerEndsAt: 0,
  effectiveTransitionEndsAt: 0,
  phaseTimeout: null,
  auctionWatchdog: null,
  aiScheduledSig: '',
  failoverCooldownUntil: 0,
  permissionErrorNotified: false,
  hostResolving: false,
  bidInFlight: false,
  passInFlight: false,
  createInFlight: false,
  joinInFlight: false,
  slotClaimInFlight: false,
  exitInFlight: false,
  activeScreen: 'welcomeScreen',
  returnScreen: 'welcomeScreen',
  creditsCategory: 'All',
  auctionTab: 'arena',
  auctionLogsFilter: 'all',
  activeMatchId: null,
  chatInFlight: false,
  unreadChatCount: 0,
  seenChatIds: new Set(),
  chatBaselineRoomId: null,
  lastRenderedChatSig: '',
  pendingJoinScrollRoomId: null,
  selectedGameMode: null,
  heartbeatInterval: null,
  presenceCheckInterval: null,
  heartbeatInFlight: false,
  lastHeartbeatSentAt: 0,
  presenceRoomId: null,
  playerSeenMap: new Map(),
};

function triggerTapFeedback() {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(10);
    }
  } catch (_) {}
}

function setBtnBusy(btnOrId, busy, busyLabel = 'Working...') {
  const btn = typeof btnOrId === 'string' ? document.getElementById(btnOrId) : btnOrId;
  if (!btn) return;
  if (busy) {
    if (!btn.dataset.vwOrigHtml) {
      btn.dataset.vwOrigHtml = btn.innerHTML;
    }
    btn.disabled = true;
    btn.classList.add('opacity-75', 'cursor-wait');
    btn.textContent = busyLabel;
  } else {
    if (btn.dataset.vwOrigHtml !== undefined) {
      btn.innerHTML = btn.dataset.vwOrigHtml;
      delete btn.dataset.vwOrigHtml;
    }
    btn.disabled = false;
    btn.classList.remove('opacity-75', 'cursor-wait');
  }
}

// Consistent Studio Stroke Icon Set (Lucide-style 24x24 grid)
const VW_ICON_PATHS = {
  history: '<circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/>',
  chevronDown: '<polyline points="6 9 12 15 18 9"/>',
  chevronUp: '<polyline points="18 15 12 9 6 15"/>',
  trophy: '<path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/>',
  award: '<circle cx="12" cy="8" r="6"/><path d="M15.477 12.89 17 22l-5-3-5 3 1.523-9.11"/>',
  star: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>',
  diamond: '<path d="M6 3h12l4 6-10 13L2 9Z"/><path d="M11 3 8 9l4 13 4-13-3-6"/><path d="M2 9h20"/>',
  cpu: '<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M15 2v2"/><path d="M15 20v2"/><path d="M2 15h2"/><path d="M2 9h2"/><path d="M20 15h2"/><path d="M20 9h2"/><path d="M9 2v2"/><path d="M9 20v2"/>',
  clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
  play: '<polygon points="6 3 20 12 6 21 6 3"/>',
  pause: '<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>',
  skip: '<polygon points="5 4 15 12 5 20 5 4"/><line x1="19" y1="5" x2="19" y2="19"/>',
  refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M3 21v-5h5"/>',
  bolt: '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>',
  check: '<polyline points="20 6 9 17 4 12"/>',
  arrowLeft: '<line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/>',
  plus: '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
  hash: '<line x1="4" y1="9" x2="20" y2="9"/><line x1="4" y1="15" x2="20" y2="15"/><line x1="10" y1="3" x2="8" y2="21"/><line x1="16" y1="3" x2="14" y2="21"/>',
};
function vwIcon(name, cls = 'w-4 h-4') {
  const d = VW_ICON_PATHS[name] || '';
  return `<svg class="${cls} shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
}

const TEAM_COLORS = [
  { border: 'border-cyan-400/45', text: 'text-cyan-300', bg: 'bg-cyan-400/10', badge: 'bg-cyan-400 text-zinc-950' },
  { border: 'border-rose-400/45', text: 'text-rose-300', bg: 'bg-rose-400/10', badge: 'bg-rose-500 text-white' },
  { border: 'border-amber-400/45', text: 'text-amber-300', bg: 'bg-amber-400/10', badge: 'bg-amber-400 text-zinc-950' },
  { border: 'border-emerald-400/45', text: 'text-emerald-300', bg: 'bg-emerald-400/10', badge: 'bg-emerald-400 text-zinc-950' },
  { border: 'border-violet-400/45', text: 'text-violet-300', bg: 'bg-violet-400/10', badge: 'bg-violet-500 text-white' },
  { border: 'border-orange-400/45', text: 'text-orange-300', bg: 'bg-orange-400/10', badge: 'bg-orange-500 text-white' },
];

function formatRupees(halfUnits) {
  return '₹' + (Number(halfUnits || 0) / 2).toFixed(1);
}

function nowTime() {
  return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function mergeRoomLogs(existingLogs, incomingEntries = []) {
  const combined = [...(incomingEntries || []), ...(existingLogs || [])];
  const activity = [];
  const chat = [];
  for (const entry of combined) {
    if (!entry) continue;
    if (entry.type === 'chat') {
      if (chat.length < 60) chat.push(entry);
    } else if (activity.length < 40) {
      activity.push(entry);
    }
  }
  return [...activity, ...chat];
}

function showToast(message, type = 'info') {
  const container = document.getElementById('toastContainer');
  if (!container) return;
  const colors = {
    info: 'border-cyan-400/40 bg-[#141820]/95 text-cyan-200',
    success: 'border-emerald-400/40 bg-[#141820]/95 text-emerald-200',
    error: 'border-rose-400/40 bg-[#141820]/95 text-rose-200',
  };
  const el = document.createElement('div');
  el.className = `pointer-events-auto px-4 py-3 rounded-xl border shadow-2xl text-xs font-semibold backdrop-blur-md animate-pop-in ${colors[type] || colors.info}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s';
    setTimeout(() => el.remove(), 260);
  }, 3200);
}

function showScreen(screenId) {
  local.activeScreen = screenId;
  [
    'welcomeScreen', 'lobbyScreen', 'auctionScreen', 'verdictScreen',
    'perfectLobbyScreen', 'perfectArenaScreen', 'perfectVerdictScreen',
    'creditsScreen',
  ].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.classList.toggle('hidden', id !== screenId);
  });
  const footer = document.getElementById('siteFooter');
  if (footer) {
    footer.classList.toggle('hidden', screenId !== 'welcomeScreen');
  }
  const bottomNavWrap = document.getElementById('auctionBottomNavWrap');
  if (bottomNavWrap) {
    bottomNavWrap.classList.toggle('hidden', screenId !== 'auctionScreen');
  }
}

function isHost() {
  return Boolean(local.roomData && currentUser && local.roomData.hostUid === currentUser.uid);
}

function isRoomController(room = local.roomData) {
  return Boolean(room && (isHost() || room.isAIHost));
}

// Cryptographic Fisher-Yates shuffle for true unbiased randomization every match
function cryptoShuffle(array) {
  const arr = [...array];
  for (let i = arr.length - 1; i > 0; i--) {
    const buf = new Uint32Array(1);
    window.crypto.getRandomValues(buf);
    const j = buf[0] % (i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function generateRoomId() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  const buf = new Uint32Array(6);
  window.crypto.getRandomValues(buf);
  for (let i = 0; i < 6; i++) out += chars[buf[i] % chars.length];
  return out;
}

window.copyRoomCode = () => {
  if (!local.roomId) return;
  const temp = document.createElement('textarea');
  temp.value = local.roomId;
  document.body.appendChild(temp);
  temp.select();
  try {
    document.execCommand('copy');
    showToast(`Copied Room ID: ${local.roomId}`, 'success');
  } catch (_) {
    showToast(`Room ID: ${local.roomId}`, 'info');
  }
  temp.remove();
};

// -------------------------------------------------------------------------
// 6. WELCOME SCREEN, 24H PROFILE & HISTORY, ROOM CREATION / JOIN HANDLERS
// -------------------------------------------------------------------------
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const ROOM_CODE_TTL_MS = 60 * 60 * 1000;
const RECENT_ROOM_TTL_MS = 30 * 60 * 1000;
const PRESENCE_HEARTBEAT_MS = 8000;
const PRESENCE_OFFLINE_THRESHOLD_MS = 18000;
const PLAYER_PROFILE_KEY = 'vw_player_profile_v1';
const MATCH_HISTORY_KEY = 'vw_match_history_v1';
const RECENT_ROOM_KEY = 'vw_recent_room_v1';

function saveRecentRoomBookmark(roomId) {
  if (!roomId || !currentUser?.uid) return;
  try {
    safeStorageSet('local', RECENT_ROOM_KEY, JSON.stringify({
      roomId,
      uid: currentUser.uid,
      savedAt: Date.now(),
    }));
  } catch (_) {}
}

function clearRecentRoomBookmark() {
  safeStorageRemove('local', RECENT_ROOM_KEY);
}

function loadRecentRoomBookmark() {
  try {
    const raw = safeStorageGet('local', RECENT_ROOM_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.roomId || !parsed.savedAt) return null;
    if ((Date.now() - Number(parsed.savedAt)) > RECENT_ROOM_TTL_MS) {
      clearRecentRoomBookmark();
      return null;
    }
    return parsed;
  } catch (_) {
    return null;
  }
}

function isRoomExpired(room, now = Date.now()) {
  if (!room || room.status !== 'CLOSED') return false;
  const closedAt = Number(room.closedAt || room.createdAt || 0);
  if (!Number.isFinite(closedAt) || closedAt <= 0) return false;
  return (now - closedAt) >= ROOM_CODE_TTL_MS;
}

function loadSavedPlayerProfile() {
  try {
    const raw = localStorage.getItem(PLAYER_PROFILE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.name && Number.isFinite(parsed.savedAt) && (Date.now() - parsed.savedAt) < SESSION_TTL_MS) {
        return parsed.name;
      }
      localStorage.removeItem(PLAYER_PROFILE_KEY);
    }
  } catch (_) {}
  return '';
}

function savePlayerProfile(name) {
  try {
    localStorage.setItem(PLAYER_PROFILE_KEY, JSON.stringify({ name, savedAt: Date.now() }));
    localStorage.setItem('vw_player_name', name);
  } catch (_) {}
}

function loadTimedHistory(storageKey) {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const now = Date.now();
    const fresh = parsed.filter(item => item && Number.isFinite(item.timestamp) && (now - item.timestamp) < SESSION_TTL_MS);
    if (fresh.length !== parsed.length) {
      localStorage.setItem(storageKey, JSON.stringify(fresh));
    }
    return fresh;
  } catch (_) {
    return [];
  }
}

function loadMatchHistory() {
  return loadTimedHistory(MATCH_HISTORY_KEY);
}

function saveMatchToHistory(room, scoredTeams, mvp, steal) {
  if (!room || !scoredTeams || !scoredTeams.length) return;
  const now = Date.now();
  const champ = scoredTeams[0];
  const matchId = room.matchId || `${room.roomId}_${room.rules?.universeId || 'mcu'}_${champ.name}_${champ.totalPower}_${scoredTeams.map(t => t.roster.length).join('-')}`;

  const myRankIdx = scoredTeams.findIndex(t =>
    (currentUser && t.captainUid === currentUser.uid) ||
    (local.playerName && t.captainName === local.playerName)
  );
  const myTeam = myRankIdx >= 0 ? scoredTeams[myRankIdx] : null;
  const universe = UNIVERSES.find(u => u.id === room.rules?.universeId);

  const entry = {
    matchId,
    roomId: room.roomId,
    universeId: room.rules?.universeId || 'mcu',
    universeName: universe ? universe.name : (room.rules?.universeId || 'Verse'),
    timestamp: now,
    playerName: local.playerName || myTeam?.captainName || '',
    myRank: myRankIdx >= 0 ? myRankIdx + 1 : null,
    myTeamName: myTeam ? myTeam.name : null,
    myPower: myTeam ? myTeam.totalPower : null,
    winnerTeamName: champ.name,
    winnerCaptainName: champ.captainName,
    winnerPower: champ.totalPower,
    mvpName: mvp ? `${mvp.char.name} (${mvp.char.ovr} OVR)` : null,
    stealName: steal ? `${steal.char.name} (${formatRupees(steal.priceHalf)})` : null,
    teams: scoredTeams.map((t, idx) => ({
      rank: idx + 1,
      name: t.name,
      captainName: t.captainName,
      totalPower: t.totalPower,
      spentHalf: t.spentHalf,
      budgetHalf: t.budgetHalf,
      roster: (t.roster || []).map(r => ({
        name: r.char.name,
        ovr: r.char.ovr,
        priceHalf: r.priceHalf,
        autoAssigned: Boolean(r.autoAssigned),
      })),
    })),
  };

  const existing = loadMatchHistory().filter(item => item.matchId !== matchId);
  const updated = [entry, ...existing].slice(0, 30);
  try {
    localStorage.setItem(MATCH_HISTORY_KEY, JSON.stringify(updated));
  } catch (_) {}
  renderMatchHistory();
}

function formatRelativeAge(ts) {
  const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60000));
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const hrs = Math.floor(diffMin / 60);
  const mins = diffMin % 60;
  return mins ? `${hrs}h ${mins}m ago` : `${hrs}h ago`;
}

function renderMatchHistory() {
  const list = loadMatchHistory();
  const badge = document.getElementById('historyCountBadge');
  const summary = document.getElementById('historyQuickSummary');
  const clearBtn = document.getElementById('clearHistoryBtn');
  const container = document.getElementById('matchHistoryList');
  if (!badge || !container) return;

  badge.textContent = String(list.length);
  if (clearBtn) clearBtn.classList.toggle('hidden', list.length === 0);

  if (summary) {
    if (!list.length) {
      summary.textContent = 'No games in last 24h';
    } else {
      const wins = list.filter(m => m.myRank === 1).length;
      summary.textContent = `${list.length} match${list.length === 1 ? '' : 'es'} • ${wins} win${wins === 1 ? '' : 's'} (24h)`;
    }
  }

  if (!list.length) {
    container.innerHTML = `
      <p class="text-xs text-zinc-500 text-center py-4">
        No matches played in the last 24 hours yet. Create or join a room to start drafting!
      </p>
    `;
    return;
  }

  container.innerHTML = list.map(match => {
    const won = match.myRank === 1;
    const safeMyRank = Number(match.myRank) || 0;
    const statusBadge = safeMyRank
      ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded font-mono text-[10px] font-bold uppercase ${won ? 'bg-amber-400/15 text-amber-300 border border-amber-400/35' : 'bg-white/[0.05] text-zinc-300 border border-white/[0.08]'}">${won ? vwIcon('trophy', 'w-3 h-3') + ' #1 Won' : `#${safeMyRank} • ${escapeHtml(match.myTeamName)}`}</span>`
      : `<span class="px-2 py-0.5 rounded font-mono text-[10px] font-bold uppercase bg-white/[0.05] text-zinc-300 border border-white/[0.08]">Winner: ${escapeHtml(match.winnerCaptainName || match.winnerTeamName)}</span>`;

    const teamsHtml = (match.teams || []).map(t => {
      const isMine = match.myTeamName && t.name === match.myTeamName;
      const rosterText = (t.roster || []).map(r => `${r.name}${r.autoAssigned ? ' (Auto)' : ''}`).join(', ') || 'No picks';
      const safeRoster = escapeHtml(rosterText);
      return `
        <div class="p-2.5 rounded-lg bg-[#11141B] border ${isMine ? 'border-cyan-400/35' : 'border-white/[0.06]'} space-y-1">
          <div class="flex items-center justify-between gap-2 text-[11px]">
            <span class="font-semibold text-zinc-100">#${Number(t.rank) || 0} ${escapeHtml(t.name)} (${escapeHtml(t.captainName)})${isMine ? ' <span class="text-cyan-400 font-mono text-[10px]">(YOU)</span>' : ''}</span>
            <span class="font-mono font-bold text-cyan-300">${Number(t.totalPower) || 0} PTS • ${formatRupees(t.spentHalf)}</span>
          </div>
          <p class="text-[11px] text-zinc-400 truncate" title="${safeRoster}">${safeRoster}</p>
        </div>
      `;
    }).join('');

    return `
      <div class="p-3.5 rounded-xl vw-surface space-y-2.5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2 flex-wrap">
            ${statusBadge}
            <span class="text-xs font-bold text-zinc-100">${escapeHtml(match.universeName)}</span>
            <span class="font-mono text-[10px] text-zinc-500">ROOM ${escapeHtml(match.roomId)}</span>
          </div>
          <span class="text-[11px] font-mono text-zinc-500">${escapeHtml(formatRelativeAge(match.timestamp))}</span>
        </div>
        <div class="space-y-1.5">${teamsHtml}</div>
      </div>
    `;
  }).join('');
}

window.toggleMatchHistory = () => {
  const panel = document.getElementById('matchHistoryPanel');
  const chevron = document.getElementById('historyChevron');
  if (!panel) return;
  renderMatchHistory();
  const willShow = panel.classList.contains('hidden');
  panel.classList.toggle('hidden', !willShow);
  if (chevron) chevron.textContent = willShow ? '▴' : '▾';
};

window.clearMatchHistory = () => {
  try {
    localStorage.removeItem(MATCH_HISTORY_KEY);
  } catch (_) {}
  renderMatchHistory();
  showToast('Cleared 24h match history.', 'info');
};

function setActivePlayerName(name) {
  local.playerName = name;
  document.getElementById('playerNameInput').value = name;
  document.getElementById('headerPlayerName').textContent = name;
  document.getElementById('headerPlayerBadge').classList.remove('hidden');
  document.getElementById('headerPlayerBadge').classList.add('flex');
  document.getElementById('welcomeActiveName').textContent = name;
  document.getElementById('captainNameStep').classList.add('hidden');
  document.getElementById('welcomePlayerBar')?.classList.remove('hidden');
  if (local.selectedGameMode === 'anime_auction') {
    window.selectGameMode('anime_auction');
  } else if (local.selectedGameMode === 'perfect_character') {
    window.selectGameMode('perfect_character');
  } else {
    window.backToModeSelector();
  }
  renderMatchHistory();
  perfectModule.renderPerfectMatchHistory?.();
}

window.selectGameMode = (mode) => {
  triggerTapFeedback();
  clearJoinErrors();
  local.selectedGameMode = mode;
  document.getElementById('modeSelectStep')?.classList.add('hidden');
  document.getElementById('backToModesBtn')?.classList.remove('hidden');
  if (mode === 'perfect_character') {
    document.getElementById('roomActionCards')?.classList.add('hidden');
    document.getElementById('perfectActionCards')?.classList.remove('hidden');
    perfectModule.renderPerfectMatchHistory?.();
  } else {
    document.getElementById('perfectActionCards')?.classList.add('hidden');
    document.getElementById('roomActionCards')?.classList.remove('hidden');
    renderMatchHistory();
  }
};

window.backToModeSelector = () => {
  clearJoinErrors();
  local.selectedGameMode = null;
  document.getElementById('roomActionCards')?.classList.add('hidden');
  document.getElementById('perfectActionCards')?.classList.add('hidden');
  document.getElementById('backToModesBtn')?.classList.add('hidden');
  document.getElementById('modeSelectStep')?.classList.remove('hidden');
};

window.confirmPlayerName = () => {
  const raw = (document.getElementById('playerNameInput').value || '').trim();
  if (!raw) {
    showToast('Please enter your Captain Name first!', 'error');
    return;
  }
  savePlayerProfile(raw);
  safeStorageSet('session', 'vw_player_name', raw);
  setActivePlayerName(raw);
  playTone(520, 0.1, 'triangle', 0.1);
};

window.editPlayerName = () => {
  clearJoinErrors();
  document.getElementById('welcomePlayerBar')?.classList.add('hidden');
  document.getElementById('modeSelectStep')?.classList.add('hidden');
  document.getElementById('roomActionCards')?.classList.add('hidden');
  document.getElementById('perfectActionCards')?.classList.add('hidden');
  document.getElementById('captainNameStep').classList.remove('hidden');
  const input = document.getElementById('playerNameInput');
  input.focus();
  input.select();
};

window.clearJoinErrors = () => {
  const auctionErr = document.getElementById('joinRoomErrorBanner');
  if (auctionErr) {
    auctionErr.textContent = '';
    auctionErr.classList.add('hidden');
  }
  const perfectErr = document.getElementById('joinPerfectErrorBanner');
  if (perfectErr) {
    perfectErr.textContent = '';
    perfectErr.classList.add('hidden');
  }
};

function showJoinError(msg) {
  const errBanner = document.getElementById('joinRoomErrorBanner');
  if (errBanner) {
    errBanner.textContent = msg;
    errBanner.classList.remove('hidden');
  }
  showToast(msg, 'error');
}

function clearAIHostLobbyCountdown() {
  if (local.aiLobbyInterval) {
    clearInterval(local.aiLobbyInterval);
    local.aiLobbyInterval = null;
  }
}

function startAIHostLobbyCountdown() {
  clearAIHostLobbyCountdown();
  local.aiLobbySecondsLeft = 5;
  const badge = document.getElementById('aiHostCountdownBadge');
  if (badge) badge.textContent = `Starting in ${local.aiLobbySecondsLeft}s`;

  local.aiLobbyInterval = setInterval(() => {
    if (!local.roomData || !local.roomData.isAIHost || local.roomData.status !== 'LOBBY') {
      clearAIHostLobbyCountdown();
      return;
    }
    local.aiLobbySecondsLeft -= 1;
    if (badge) badge.textContent = `Starting in ${Math.max(0, local.aiLobbySecondsLeft)}s`;
    if (local.aiLobbySecondsLeft <= 0) {
      clearAIHostLobbyCountdown();
      window.triggerAIHostStartNow();
    }
  }, 1000);
}

window.triggerAIHostStartNow = async function () {
  clearAIHostLobbyCountdown();
  if (!local.roomData || !local.roomData.isAIHost || local.roomData.status !== 'LOBBY') return;
  triggerTapFeedback();
  setBtnBusy('aiHostStartNowBtn', true, 'Starting...');
  try {
    await startAuctionInternal(local.roomData);
  } finally {
    setBtnBusy('aiHostStartNowBtn', false);
  }
};

window.handleCreateRoom = () => {
  if (!local.playerName) return confirmPlayerName();
  triggerTapFeedback();
  document.getElementById('roomClosedBanner')?.classList.add('hidden');
  safeStorageRemove('session', 'vw_active_room');
  local.roomId = null;
  local.roomData = null;
  local.draftRules = defaultDraftRules();
  document.getElementById('headerRoomBadge').classList.add('hidden');
  document.getElementById('leaveRoomBtn').classList.remove('hidden');
  showScreen('lobbyScreen');
  renderCreateRoomSetup();
};

window.confirmCreateRoom = async () => {
  if (!local.playerName) return confirmPlayerName();
  if (local.createInFlight) return;
  local.createInFlight = true;
  triggerTapFeedback();
  setBtnBusy('confirmCreateRoomBtn', true, 'Creating Room...');
  try {
    await ensureBackendReady();
    const rules = { ...local.draftRules };
    let roomId = generateRoomId();
    for (let attempt = 0; attempt < 5; attempt++) {
      const existing = await readRoom(roomId);
      if (!existing) break;
      roomId = generateRoomId();
    }
    const teams = [];
    for (let i = 0; i < rules.teamCount; i++) {
      if (i === 0) {
        teams.push({
          id: 0,
          name: 'Team 1',
          captainUid: currentUser.uid,
          captainName: local.playerName,
          isAI: false,
          budgetHalf: rules.budgetHalf,
          roster: [],
        });
      } else {
        teams.push({
          id: i,
          name: `Team ${i + 1}`,
          captainUid: null,
          captainName: null,
          isAI: false,
          budgetHalf: rules.budgetHalf,
          roster: [],
        });
      }
    }

    const newRoom = {
      roomId,
      hostUid: currentUser.uid,
      hostName: local.playerName,
      isAIHost: false,
      status: 'LOBBY',
      createdAt: Date.now(),
      rules,
      players: [{ uid: currentUser.uid, name: local.playerName, hbSeq: 1, lastSeenAt: Date.now(), isOnline: true, leftRoom: false }],
      teams,
      pool: [],
      auction: {
        activeSerial: null,
        phase: 'BIDDING',
        currentBidHalf: 0,
        highestBidderId: null,
        passedTeamIds: [],
        timerEndsAt: 0,
        transitionEndsAt: 0,
        isPaused: false,
        pausedRemainingMs: 0,
        lastResult: null,
      },
      logs: [{ text: `🏟️ Room ${roomId} created by ${local.playerName}`, type: 'info', time: nowTime() }],
    };

    await writeRoom(roomId, newRoom);
    subscribeToRoom(roomId, newRoom);
    showToast(`Created Room ${roomId}`, 'success');
  } catch (err) {
    console.error('Create room error:', err);
    showToast('Could not create room. Please try again.', 'error');
  } finally {
    local.createInFlight = false;
    setBtnBusy('confirmCreateRoomBtn', false);
  }
};

window.handleJoinRoom = async () => {
  if (!local.playerName) return confirmPlayerName();
  if (local.joinInFlight) return;
  const codeInput = document.getElementById('joinRoomCodeInput');
  const errBanner = document.getElementById('joinRoomErrorBanner');
  if (errBanner) errBanner.classList.add('hidden');

  const code = (codeInput?.value || '').trim().toUpperCase();
  if (!code || code.length < 4) {
    showJoinError('Please enter a valid Room ID.');
    return;
  }

  local.joinInFlight = true;
  triggerTapFeedback();
  setBtnBusy('joinRoomBtn', true, 'Joining...');
  try {
    await ensureBackendReady();
    // Standard Room Join with Late-Joiner Block & 1-Hour Post-Close Expiry
    const room = await readRoom(code);
    if (!room || isRoomExpired(room)) {
      showJoinError(`Room "${code}" not found. Check the Room ID and try again.`);
      return;
    }
    if (room.rules?.gameMode === 'perfect_character') {
      showJoinError('That Room ID is for Perfect Character 1v1 — switch to Perfect Character mode to join it.');
      return;
    }
    if (room.status === 'CLOSED') {
      showJoinError('This room was closed by the host.');
      return;
    }
    if (room.status === 'AUCTION') {
      showJoinError('Room already started — you cannot join an auction that is already in progress.');
      return;
    }
    if (room.status === 'VERDICT' || room.status !== 'LOBBY') {
      showJoinError('Room already started and has already finished.');
      return;
    }

    document.getElementById('roomClosedBanner')?.classList.add('hidden');
    const nowMs = Date.now();
    const existingPlayers = (room.players || []).filter(p => p && p.uid);
    const existingMine = existingPlayers.find(p => p.uid === currentUser.uid);
    const players = existingMine
      ? existingPlayers.map(p => p.uid === currentUser.uid
        ? { ...p, name: local.playerName, hbSeq: (Number(p.hbSeq) || 0) + 1, lastSeenAt: nowMs, isOnline: true, leftRoom: false }
        : p)
      : [...existingPlayers, { uid: currentUser.uid, name: local.playerName, hbSeq: 1, lastSeenAt: nowMs, isOnline: true, leftRoom: false }];
    const nextLogs = mergeRoomLogs(room.logs, [{ text: `🎟️ ${local.playerName} joined the lobby`, type: 'info', time: nowTime() }]);
    await patchRoom(code, {
      players,
      logs: nextLogs,
    });
    local.pendingJoinScrollRoomId = code;
    subscribeToRoom(code, { ...room, players, logs: nextLogs });
  } catch (err) {
    console.error('Join room error:', err);
    showJoinError('Failed to join room. Check connection and try again.');
  } finally {
    local.joinInFlight = false;
    setBtnBusy('joinRoomBtn', false);
  }
};

function isVerifiedRoomHost(room = local.roomData) {
  return Boolean(room && currentUser && room.hostUid && room.hostUid === currentUser.uid);
}

function ensureRoomBackGuard(roomId) {
  if (!roomId) return;
  try {
    if (window.history.state?.vwRoomGuard !== roomId) {
      window.history.pushState({ vwRoomGuard: roomId }, '', window.location.href);
    }
  } catch (_) {}
}

function clearRoomBackGuard() {
  try {
    if (window.history.state?.vwRoomGuard) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
  } catch (_) {}
}

function showRoomClosedNotice(room) {
  const msg = `Room ${room.roomId} was closed by the host${room.hostName ? ` (${room.hostName})` : ''}. All participants have been disconnected.`;
  const banner = document.getElementById('roomClosedBanner');
  const textEl = document.getElementById('roomClosedBannerText');
  if (banner && textEl) {
    textEl.textContent = msg;
    banner.classList.remove('hidden');
  }
  showToast('The host has closed the room.', 'error');
}

function cleanupRoomSession() {
  clearAIHostLobbyCountdown();
  stopAllAuctionTimers();
  stopRoomPresenceLoop();
  perfectModule.resetPerfectClientState();
  if (roomUnsubscribe) {
    roomUnsubscribe();
    roomUnsubscribe = null;
  }
  safeStorageRemove('session', 'vw_active_room');
  clearRecentRoomBookmark();
  local.roomId = null;
  local.roomData = null;
  local.lastRevealedSerial = null;
  local.failoverCooldownUntil = 0;
  local.permissionErrorNotified = false;
  local.exitInFlight = false;
  local.auctionTab = 'arena';
  local.auctionLogsFilter = 'all';
  local.activeMatchId = null;
  local.chatInFlight = false;
  local.unreadChatCount = 0;
  local.seenChatIds = new Set();
  local.chatBaselineRoomId = null;
  local.lastRenderedChatSig = '';
  local.pendingJoinScrollRoomId = null;
  local.presenceRoomId = null;
  local.playerSeenMap = new Map();
  local.lastHeartbeatSentAt = 0;
  closeRoomExitModal();
  closeSkipToEndModal();
  clearJoinErrors();
  clearRoomBackGuard();
  document.getElementById('headerRoomBadge').classList.add('hidden');
  document.getElementById('leaveRoomBtn').classList.add('hidden');
  renderMatchHistory();
  perfectModule.renderPerfectMatchHistory?.();
  showScreen('welcomeScreen');
}

window.leaveRoomToWelcome = cleanupRoomSession;

window.requestRoomExit = () => {
  // If user is only in local Room Setup before creating a room, exit directly
  if (!local.roomId || !local.roomData || local.roomData.status === 'CLOSED') {
    cleanupRoomSession();
    return;
  }

  const modal = document.getElementById('roomExitConfirmModal');
  if (!modal || !modal.classList.contains('hidden')) {
    return; // Deduplicate: already showing exit confirmation dialog
  }

  const host = isVerifiedRoomHost(local.roomData);
  const badgeEl = document.getElementById('roomExitRoleBadge');
  const titleEl = document.getElementById('roomExitModalTitle');
  const msgEl = document.getElementById('roomExitModalMessage');
  const confirmBtn = document.getElementById('roomExitConfirmBtn');

  if (host) {
    badgeEl.textContent = 'Room Host';
    badgeEl.className = 'inline-block px-2.5 py-0.5 rounded font-mono text-[10px] font-bold uppercase tracking-[0.14em] bg-rose-500/15 text-rose-300 border border-rose-500/35';
    titleEl.textContent = 'Are you sure you want to close the room?';
    msgEl.textContent = 'Closing this room will end the session for all participants. Everyone currently connected to this room will be disconnected.';
    confirmBtn.textContent = 'Close Room';
    confirmBtn.className = 'vw-btn vw-btn-danger-solid px-5 py-2.5 rounded-lg disabled:opacity-50 text-xs font-bold';
  } else {
    badgeEl.textContent = 'Joined Player';
    badgeEl.className = 'inline-block px-2.5 py-0.5 rounded font-mono text-[10px] font-bold uppercase tracking-[0.14em] bg-amber-500/15 text-amber-300 border border-amber-500/35';
    titleEl.textContent = 'Are you sure you want to leave the room?';
    msgEl.textContent = 'You will be disconnected from this room. Other participants can continue playing.';
    confirmBtn.textContent = 'Leave Room';
    confirmBtn.className = 'vw-btn vw-btn-amber-solid px-5 py-2.5 rounded-lg disabled:opacity-50 text-xs font-bold';
  }

  confirmBtn.disabled = false;
  modal.classList.remove('hidden');
};

window.closeRoomExitModal = () => {
  const modal = document.getElementById('roomExitConfirmModal');
  if (modal) modal.classList.add('hidden');
  if (local.roomId && local.roomData && local.roomData.status !== 'CLOSED' && !local.exitInFlight) {
    ensureRoomBackGuard(local.roomId);
  }
};

async function closeRoomAsHost(roomId) {
  const res = await mutateRoom(roomId, (room) => {
    // Authoritative host identity verification against room ownership
    if (!currentUser || room.hostUid !== currentUser.uid) {
      return { reason: 'unauthorized_not_host' };
    }
    if (room.status === 'CLOSED') {
      return { reason: 'already_closed' };
    }
    const closedAt = Date.now();
    return {
      patch: {
        status: 'CLOSED',
        closedAt,
        closedExpiresAt: closedAt + ROOM_CODE_TTL_MS,
        closedByUid: currentUser.uid,
        closedReason: 'host_closed',
        logs: mergeRoomLogs(room.logs, [
          { text: `🛑 Host (${local.playerName || room.hostName}) closed the room.`, type: 'info', time: nowTime() },
        ]),
      },
      meta: { closed: true },
    };
  });
  return res;
}

async function leaveRoomAsPlayer(roomId) {
  const res = await mutateRoom(roomId, (room) => {
    if (!currentUser || room.hostUid === currentUser.uid) {
      return { reason: 'host_cannot_player_leave' };
    }
    if (room.status === 'CLOSED') {
      return { reason: 'already_closed' };
    }

    const isPerfectMode = room.rules?.gameMode === 'perfect_character';
    const isInLobby = room.status === 'LOBBY';
    const leaverName = local.playerName || 'Player';
    const leftAt = Date.now();
    const rawPlayers = room.players || [];
    const hasEntry = rawPlayers.some(p => p && p.uid === currentUser.uid);
    const updatedPlayers = isInLobby
      ? rawPlayers.filter(p => p.uid !== currentUser.uid)
      : [
          ...rawPlayers.map(p => (p && p.uid === currentUser.uid)
            ? { ...p, leftRoom: true, isOnline: false, leftAt }
            : p),
          ...(hasEntry ? [] : [{ uid: currentUser.uid, name: leaverName, leftRoom: true, isOnline: false, leftAt }]),
        ];

    const updatedTeams = (room.teams || []).map(t => {
      if (t.captainUid !== currentUser.uid) return t;
      if (isInLobby) {
        return { ...t, captainUid: null, captainName: null, isAI: false, leftRoom: false, leftMidDuel: false, leftAtVerdict: false };
      }
      if (room.status === 'AUCTION') {
        // Hand team over to AI so match continues uninterrupted for remaining players
        return {
          ...t,
          captainUid: null,
          isAI: true,
          leftRoom: true,
          leftByUid: currentUser.uid,
          ...(isPerfectMode ? { leftMidDuel: true } : {}),
          captainName: t.captainName || leaverName || t.name,
        };
      }
      return {
        ...t,
        captainUid: null,
        leftRoom: true,
        leftByUid: currentUser.uid,
        ...(isPerfectMode ? { leftAtVerdict: true } : {}),
      };
    });

    return {
      patch: {
        players: updatedPlayers,
        teams: updatedTeams,
        logs: mergeRoomLogs(room.logs, [
          { text: `👋 ${leaverName} left the room.`, type: 'info', time: nowTime() },
        ]),
      },
      meta: { left: true },
    };
  });
  return res;
}

window.confirmRoomExit = async () => {
  if (local.exitInFlight) return;
  const roomId = local.roomId;
  const roomSnapshot = local.roomData;
  if (!roomId || !roomSnapshot) {
    cleanupRoomSession();
    return;
  }

  const confirmBtn = document.getElementById('roomExitConfirmBtn');
  local.exitInFlight = true;
  if (confirmBtn) confirmBtn.disabled = true;

  try {
    const host = isVerifiedRoomHost(roomSnapshot);
    if (host) {
      const res = await closeRoomAsHost(roomId);
      if (!res.applied && res.reason === 'unauthorized_not_host') {
        showToast('Only the Room Host can close this room.', 'error');
        closeRoomExitModal();
        local.exitInFlight = false;
        return;
      }
      cleanupRoomSession();
      showToast('Room closed for all participants.', 'info');
    } else {
      await leaveRoomAsPlayer(roomId);
      cleanupRoomSession();
      showToast('You left the room.', 'info');
    }
  } catch (_) {
    cleanupRoomSession();
    showToast('Disconnected from room.', 'info');
  } finally {
    local.exitInFlight = false;
    if (confirmBtn) confirmBtn.disabled = false;
  }
};

window.addEventListener('popstate', () => {
  if (!local.roomId || !local.roomData || local.roomData.status === 'CLOSED') {
    if (local.activeScreen === 'creditsScreen') {
      closeCreditsPage();
    } else if (local.activeScreen === 'lobbyScreen' && !local.roomId) {
      cleanupRoomSession();
    }
    return;
  }

  // Re-arm guard immediately so browser/Android Back never bypasses confirmation
  ensureRoomBackGuard(local.roomId);

  if (local.activeScreen === 'creditsScreen') {
    closeCreditsPage();
    return;
  }

  requestRoomExit();
});

window.addEventListener('beforeunload', (e) => {
  if (local.roomId && local.roomData && local.roomData.status !== 'CLOSED' && !local.exitInFlight) {
    e.preventDefault();
    e.returnValue = '';
  }
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    const exitModal = document.getElementById('roomExitConfirmModal');
    if (exitModal && !exitModal.classList.contains('hidden')) {
      closeRoomExitModal();
    }
  }
});

function observeRoomPresence(room) {
  if (!room || !room.roomId) return;
  if (local.presenceRoomId !== room.roomId) {
    local.presenceRoomId = room.roomId;
    local.playerSeenMap = new Map();
  }
  const now = Date.now();
  const activeUids = new Set();
  for (const p of (room.players || [])) {
    if (!p || !p.uid) continue;
    activeUids.add(p.uid);
    if (p.leftRoom) {
      local.playerSeenMap.delete(p.uid);
      continue;
    }
    const seq = Number(p.hbSeq) || 0;
    const remoteTs = Number(p.lastSeenAt) || 0;
    const prev = local.playerSeenMap.get(p.uid);
    if (!prev) {
      local.playerSeenMap.set(p.uid, {
        hbSeq: seq,
        lastSeenAt: remoteTs,
        observedAt: p.isOnline === false ? 0 : now,
      });
    } else if (seq !== prev.hbSeq || remoteTs !== prev.lastSeenAt || (p.isOnline !== false && prev.observedAt === 0)) {
      local.playerSeenMap.set(p.uid, {
        hbSeq: seq,
        lastSeenAt: remoteTs,
        observedAt: p.isOnline === false ? 0 : now,
      });
    }
  }
  for (const uid of local.playerSeenMap.keys()) {
    if (!activeUids.has(uid)) local.playerSeenMap.delete(uid);
  }
}

function getParticipantPresenceStatus(room, uid, team = null) {
  if (team?.leftRoom || team?.leftMidDuel || team?.leftAtVerdict) return 'left';
  const player = uid ? (room?.players || []).find(p => p && p.uid === uid) : null;
  if (player?.leftRoom) return 'left';
  if (!uid && team?.isAI) return 'ai';
  if (!uid) return 'open';
  if (currentUser?.uid && uid === currentUser.uid) {
    return (typeof navigator !== 'undefined' && navigator.onLine === false) ? 'offline' : 'online';
  }
  if (!player) return 'left';
  if (player.isOnline === false) return 'offline';
  const obs = local.playerSeenMap.get(uid);
  if (obs) {
    if (obs.observedAt === 0) return 'offline';
    if ((Date.now() - obs.observedAt) >= PRESENCE_OFFLINE_THRESHOLD_MS) return 'offline';
  }
  return 'online';
}

function renderPresenceBadgeHTML(status) {
  if (status === 'offline') {
    return '<span class="px-1.5 py-0.5 rounded font-mono text-[9px] font-extrabold uppercase tracking-wider bg-amber-500/20 text-amber-300 border border-amber-400/45 shrink-0">OFFLINE</span>';
  }
  if (status === 'left') {
    return '<span class="px-1.5 py-0.5 rounded font-mono text-[9px] font-extrabold uppercase tracking-wider bg-rose-500/20 text-rose-300 border border-rose-500/45 shrink-0">LEFT ROOM</span>';
  }
  return '';
}

async function sendPresenceHeartbeat(force = false) {
  if (!local.roomId || !local.roomData || local.roomData.status === 'CLOSED' || local.exitInFlight || local.heartbeatInFlight) {
    return;
  }
  if (!currentUser?.uid) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  const now = Date.now();
  const curPlayers = local.roomData.players || [];
  const existingMine = curPlayers.find(p => p && p.uid === currentUser.uid);
  if (existingMine?.leftRoom) return;
  if (!force && existingMine && existingMine.isOnline !== false && local.lastHeartbeatSentAt && (now - local.lastHeartbeatSentAt) < (PRESENCE_HEARTBEAT_MS - 500)) {
    return;
  }

  local.heartbeatInFlight = true;
  try {
    const res = await mutateRoom(local.roomId, (latest) => {
      if (!latest || latest.status === 'CLOSED') return { reason: 'closed' };
      const list = (latest.players || []).filter(p => p && p.uid);
      const mine = list.find(p => p.uid === currentUser.uid);
      if (mine?.leftRoom) return { reason: 'already_left' };
      const name = local.playerName || mine?.name || 'Player';
      const ts = Date.now();
      const updatedPlayers = mine
        ? list.map(p => p.uid === currentUser.uid
          ? { ...p, name, hbSeq: (Number(p.hbSeq) || 0) + 1, lastSeenAt: ts, isOnline: true, leftRoom: false }
          : p)
        : [...list, { uid: currentUser.uid, name, hbSeq: 1, lastSeenAt: ts, isOnline: true, leftRoom: false }];
      return {
        patch: { players: updatedPlayers },
        meta: { ok: true },
      };
    });
    if (res?.applied) {
      local.lastHeartbeatSentAt = Date.now();
    }
  } catch (_) {
    // Silent retry on next heartbeat tick
  } finally {
    local.heartbeatInFlight = false;
  }
}

function refreshActivePresenceUI() {
  const room = local.roomData;
  if (!room || room.status === 'CLOSED') return;
  const isPerfectMode = room.rules?.gameMode === 'perfect_character';
  if (isPerfectMode) {
    if (room.status === 'LOBBY') {
      perfectModule.renderPerfectLobby(room);
    } else if (room.status === 'AUCTION' && room.auction?.perfect?.phase !== 'SHOWDOWN') {
      perfectModule.refreshPerfectPresence?.(room);
    } else {
      perfectModule.renderPerfectVerdict(room);
    }
    return;
  }
  if (room.status === 'LOBBY') {
    renderLobby(room);
  } else if (room.status === 'AUCTION' && room.auction?.phase !== 'VERDICT_READY') {
    renderAuctionPresenceAlerts(room);
    renderAuctionTeamsPanel(room);
  } else if (room.status === 'VERDICT' || room.auction?.phase === 'VERDICT_READY') {
    renderVerdict(room);
  }
}

function startRoomPresenceLoop() {
  stopRoomPresenceLoop();
  local.heartbeatInterval = setInterval(() => {
    if (!local.roomId || !local.roomData || local.roomData.status === 'CLOSED') {
      stopRoomPresenceLoop();
      return;
    }
    if (document.visibilityState !== 'hidden') {
      sendPresenceHeartbeat(false);
    }
  }, PRESENCE_HEARTBEAT_MS);
  local.presenceCheckInterval = setInterval(() => {
    if (!local.roomId || !local.roomData || local.roomData.status === 'CLOSED') {
      stopRoomPresenceLoop();
      return;
    }
    refreshActivePresenceUI();
  }, 3000);
  setTimeout(() => {
    sendPresenceHeartbeat(true);
  }, 250);
}

function stopRoomPresenceLoop() {
  if (local.heartbeatInterval) {
    clearInterval(local.heartbeatInterval);
    local.heartbeatInterval = null;
  }
  if (local.presenceCheckInterval) {
    clearInterval(local.presenceCheckInterval);
    local.presenceCheckInterval = null;
  }
}

// -------------------------------------------------------------------------
// 7. MASTER ROOM SNAPSHOT ROUTER
// -------------------------------------------------------------------------
function handleRoomSnapshot(room) {
  if (!room) return;

  if (room.status === 'CLOSED') {
    if (!local.exitInFlight) {
      showRoomClosedNotice(room);
    }
    cleanupRoomSession();
    return;
  }

  local.roomData = room;
  observeRoomPresence(room);

  // Update Header Room Pill
  document.getElementById('headerRoomCode').textContent = room.roomId;
  document.getElementById('headerRoomBadge').classList.remove('hidden');
  document.getElementById('headerRoomBadge').classList.add('flex');
  document.getElementById('leaveRoomBtn').classList.remove('hidden');

  const isPerfectMode = room.rules?.gameMode === 'perfect_character';
  const viewingCredits = local.activeScreen === 'creditsScreen';

  if (isPerfectMode) {
    stopAllAuctionTimers();
    clearAIHostLobbyCountdown();
    document.getElementById('ambientBackdrop').style.background =
      'radial-gradient(ellipse 65% 45% at 50% 0%, rgba(245, 158, 11, 0.10), transparent 65%), radial-gradient(ellipse 50% 40% at 85% 95%, rgba(139, 92, 246, 0.08), transparent 60%), #090A0D';

    if (room.status === 'LOBBY') {
      if (viewingCredits) {
        local.returnScreen = 'perfectLobbyScreen';
      } else {
        showScreen('perfectLobbyScreen');
      }
      perfectModule.renderPerfectLobby(room);
    } else if (room.status === 'AUCTION' && room.auction?.perfect?.phase !== 'SHOWDOWN') {
      if (viewingCredits) {
        local.returnScreen = 'perfectArenaScreen';
      } else {
        showScreen('perfectArenaScreen');
      }
      perfectModule.renderPerfectArena(room);
    } else {
      if (viewingCredits) {
        local.returnScreen = 'perfectVerdictScreen';
      } else {
        showScreen('perfectVerdictScreen');
      }
      perfectModule.renderPerfectVerdict(room);
    }
    return;
  }

  // Update Ambient Universe Glow
  const univ = UNIVERSES.find(u => u.id === room.rules.universeId) || UNIVERSES[0];
  document.getElementById('ambientBackdrop').style.background =
    `radial-gradient(ellipse 65% 45% at 50% 0%, ${univ.glow}, transparent 65%), radial-gradient(ellipse 50% 40% at 85% 95%, rgba(139, 92, 246, 0.06), transparent 60%), #090A0D`;

  // Preload selected universe portraits in background
  preloadUniversePortraits(univ.id);

  const auctionDoneByGuest = room.status === 'AUCTION' && room.auction?.phase === 'VERDICT_READY';
  if (room.status === 'LOBBY') {
    stopAllAuctionTimers();
    if (viewingCredits) {
      local.returnScreen = 'lobbyScreen';
    } else {
      showScreen('lobbyScreen');
    }
    renderLobby(room);
  } else if (room.status === 'AUCTION' && !auctionDoneByGuest) {
    clearAIHostLobbyCountdown();
    if (viewingCredits) {
      local.returnScreen = 'auctionScreen';
    } else {
      showScreen('auctionScreen');
    }
    renderAuction(room);
  } else if (room.status === 'VERDICT' || auctionDoneByGuest) {
    clearAIHostLobbyCountdown();
    stopAllAuctionTimers();
    if (viewingCredits) {
      local.returnScreen = 'verdictScreen';
    } else {
      showScreen('verdictScreen');
    }
    renderVerdict(room);
  }
}

// -------------------------------------------------------------------------
// 8. LOBBY RENDERING & HOST RULE UPDATES
// -------------------------------------------------------------------------
function getVerseMaxPool(universeId) {
  const univ = UNIVERSES.find(u => u.id === universeId) || UNIVERSES[0];
  return univ.characters.length;
}

function normalizePoolRules(rawRules, prevRules = null) {
  const verseMax = getVerseMaxPool(rawRules.universeId);
  const teamCount = Math.min(6, Math.max(2, Number(rawRules.teamCount) || 3));
  const maxSquadSize = Math.min(6, Math.max(3, Math.floor(verseMax / teamCount)));
  const rawSquad = Number(rawRules.squadSize) || 4;
  const squadSize = Math.min(maxSquadSize, Math.max(3, rawSquad));
  const requiredSlots = teamCount * squadSize;
  const maxBlind = Math.min(3, Math.max(0, verseMax - requiredSlots));
  const isAllBlind = String(rawRules.blindCount ?? '').toLowerCase() === 'all';
  const rawBlind = isAllBlind ? 'all' : (Number(rawRules.blindCount) || 0);
  const blindCount = isAllBlind ? 'all' : Math.min(maxBlind, Math.max(0, rawBlind));
  const minPool = isAllBlind
    ? Math.min(verseMax, requiredSlots)
    : Math.min(verseMax, requiredSlots + blindCount);

  let poolSize = Number(rawRules.poolSize);
  if (!Number.isFinite(poolSize) || (prevRules && teamCount !== prevRules.teamCount)) {
    poolSize = Math.min(verseMax, Math.max(minPool, teamCount * 6));
  } else {
    poolSize = Math.min(verseMax, Math.max(minPool, poolSize));
  }

  return {
    normalized: {
      ...rawRules,
      teamCount,
      squadSize,
      poolSize,
      blindCount,
    },
    constraints: {
      verseMax,
      maxSquadSize,
      requiredSlots,
      maxBlind,
      minPool,
      squadClamped: rawSquad > maxSquadSize,
      blindClamped: !isAllBlind && rawBlind > maxBlind,
    },
  };
}

function renderUniverseAndRules(rules, editable) {
  const univ = UNIVERSES.find(u => u.id === rules.universeId) || UNIVERSES[0];
  document.getElementById('ambientBackdrop').style.background =
    `radial-gradient(ellipse 65% 45% at 50% 0%, ${univ.glow}, transparent 65%), radial-gradient(ellipse 50% 40% at 85% 95%, rgba(139, 92, 246, 0.06), transparent 60%), #090A0D`;

  const grid = document.getElementById('universeGrid');
  grid.innerHTML = UNIVERSES.map(u => {
    const selected = u.id === rules.universeId;
    return `
      <button type="button" ${editable ? `onclick="hostSelectUniverse('${u.id}')"` : 'disabled'}
        class="group relative p-3 pl-3.5 rounded-lg text-left border transition overflow-hidden ${
          selected
            ? 'bg-[#171D28] border-cyan-400/75 shadow-[0_0_0_1px_rgba(34,211,238,0.22)]'
            : 'bg-[#0D1016] border-white/[0.08] hover:border-white/[0.18] hover:bg-[#131720]'
        } ${!editable ? 'cursor-default' : 'cursor-pointer'}">
        <span class="absolute left-0 inset-y-0 w-[3px] transition-opacity ${selected ? 'opacity-100' : 'opacity-55 group-hover:opacity-90'}" style="background:${u.accent}"></span>
        <div class="flex items-center justify-between gap-1.5">
          <span class="font-display text-xl leading-none text-zinc-50 tracking-wide">${u.name}</span>
          <span class="font-mono text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded ${
            selected
              ? 'bg-cyan-400/15 text-cyan-300 border border-cyan-400/35'
              : 'bg-white/[0.04] text-zinc-500 border border-white/[0.06]'
          }">${u.characters.length}</span>
        </div>
        <p class="text-[11px] text-zinc-400 truncate mt-1">${u.tagline}</p>
      </button>
    `;
  }).join('');

  const { normalized, constraints } = normalizePoolRules(rules);
  const { verseMax, maxSquadSize, requiredSlots, maxBlind, minPool } = constraints;

  const teamSel = document.getElementById('ruleTeamCount');
  const squadSel = document.getElementById('ruleSquadSize');
  const poolInp = document.getElementById('rulePoolSize');
  const budgetSel = document.getElementById('ruleBudget');
  const stepSel = document.getElementById('ruleBidStep');
  const timerSel = document.getElementById('ruleTimer');
  const blindSel = document.getElementById('ruleBlindCount');

  Array.from(squadSel.options).forEach(opt => {
    const val = parseInt(opt.value, 10);
    const invalid = val > maxSquadSize;
    opt.disabled = invalid;
    opt.textContent = invalid
      ? `${val} Characters (>${verseMax} total)`
      : `${val} Characters`;
  });

  Array.from(blindSel.options).forEach(opt => {
    if (opt.value === 'all') {
      opt.disabled = false;
      opt.textContent = `All Players (${normalized.poolSize})`;
      return;
    }
    const val = parseInt(opt.value, 10);
    const invalid = val > maxBlind;
    opt.disabled = invalid;
    if (val === 0) {
      opt.textContent = 'Off (0)';
    } else {
      const base = `${val} Player${val > 1 ? 's' : ''}`;
      opt.textContent = invalid ? `${base} (Needs ${requiredSlots + val}/${verseMax})` : base;
    }
  });

  teamSel.value = String(normalized.teamCount);
  squadSel.value = String(normalized.squadSize);
  poolInp.min = String(minPool);
  poolInp.max = String(verseMax);
  poolInp.value = String(normalized.poolSize);
  budgetSel.value = String(normalized.budgetHalf);
  stepSel.value = String(normalized.bidStepHalf);
  timerSel.value = String(normalized.timerSeconds);
  blindSel.value = String(normalized.blindCount);

  document.getElementById('poolDefaultHint').textContent = `(Min ${minPool} • Max ${verseMax})`;
  const summaryEl = document.getElementById('poolMathSummary');
  if (summaryEl) {
    const isAllBlind = normalized.blindCount === 'all';
    const capNote = maxSquadSize < 6 || (!isAllBlind && maxBlind < 3)
      ? ` • Capped for ${verseMax}-char verse`
      : '';
    const blindSummary = isAllBlind
      ? `• <strong class="text-violet-300">All (${normalized.poolSize})</strong> blind lots`
      : (normalized.blindCount ? `+ <strong class="text-violet-300">${normalized.blindCount}</strong> blind reserve` : '');
    summaryEl.innerHTML = `
      <span>
        <strong class="text-white">${normalized.teamCount}×${normalized.squadSize} = ${requiredSlots}</strong> squad slots
        ${blindSummary}
        = <strong class="text-cyan-300">${minPool}</strong> min pool${capNote}
      </span>
      <span class="font-mono text-cyan-300">${normalized.poolSize} / ${verseMax} Verse Chars</span>
    `;
  }

  [teamSel, squadSel, poolInp, budgetSel, stepSel, timerSel, blindSel].forEach(el => {
    el.disabled = !editable;
  });
  document.getElementById('rulesLockBadge').textContent = editable ? 'Editable by You (Host)' : 'Locked by Host';
}

function renderCreateRoomSetup() {
  const rules = local.draftRules;
  preloadUniversePortraits(rules.universeId);

  const badge = document.getElementById('lobbyStatusBadge');
  badge.textContent = 'Room Setup';
  badge.className = 'px-2.5 py-0.5 rounded font-mono text-[10px] font-bold uppercase tracking-[0.14em] bg-cyan-400/15 text-cyan-300 border border-cyan-400/35';
  document.getElementById('lobbyHostTag').textContent = `Host: ${local.playerName}`;
  document.getElementById('lobbyScreenTitle').textContent = 'CREATE AUCTION ROOM';

  document.getElementById('lobbyRoomCodeBox').classList.add('hidden');
  document.getElementById('guestLobbyUniverseCard')?.classList.add('hidden');
  document.getElementById('lobbyCaptainsCol').classList.add('hidden');
  document.getElementById('createRoomConfirmContainer').classList.remove('hidden');

  const configCol = document.getElementById('lobbyConfigCol');
  configCol.className = 'lg:col-span-12 max-w-4xl mx-auto w-full space-y-5';
  const captainsHeading = document.getElementById('lobbyCaptainsHeading');
  if (captainsHeading) captainsHeading.textContent = '3. TEAM CAPTAINS';

  renderUniverseAndRules(rules, true);
}

function renderLobby(room) {
  const host = isHost();
  const aiHosted = Boolean(room.isAIHost);
  const rules = room.rules;

  const badge = document.getElementById('lobbyStatusBadge');
  badge.textContent = 'Lobby Open';
  badge.className = 'px-2.5 py-0.5 rounded font-mono text-[10px] font-bold uppercase tracking-[0.14em] bg-emerald-400/15 text-emerald-300 border border-emerald-400/35';
  document.getElementById('lobbyHostTag').textContent = `Hosted by ${room.hostName}`;
  document.getElementById('lobbyScreenTitle').textContent = 'PRE-AUCTION WAR ROOM';

  document.getElementById('lobbyRoomCodeBox').classList.remove('hidden');
  document.getElementById('lobbyRoomCodeDisplay').textContent = room.roomId;
  document.getElementById('createRoomConfirmContainer').classList.add('hidden');

  const univ = UNIVERSES.find(u => u.id === rules.universeId) || UNIVERSES[0];
  const guestCard = document.getElementById('guestLobbyUniverseCard');
  const configCol = document.getElementById('lobbyConfigCol');
  const captainsCol = document.getElementById('lobbyCaptainsCol');
  const captainsHeading = document.getElementById('lobbyCaptainsHeading');

  if (host) {
    if (guestCard) guestCard.classList.add('hidden');
    configCol.className = 'lg:col-span-7 space-y-5';
    captainsCol.className = 'lg:col-span-5 space-y-5 scroll-mt-24';
    if (captainsHeading) captainsHeading.textContent = '3. TEAM CAPTAINS';
  } else {
    if (guestCard) {
      guestCard.classList.remove('hidden');
      const accentEl = document.getElementById('guestUniverseAccentBar');
      if (accentEl) accentEl.style.background = univ.accent;
      const nameEl = document.getElementById('guestUniverseName');
      if (nameEl) nameEl.textContent = univ.name;
      const tagEl = document.getElementById('guestUniverseTagline');
      if (tagEl) tagEl.textContent = univ.tagline;
      const charsEl = document.getElementById('guestUniverseCharsBadge');
      if (charsEl) charsEl.textContent = `${univ.characters.length} Fighters`;
    }
    configCol.className = 'hidden';
    captainsCol.className = 'lg:col-span-12 max-w-3xl mx-auto w-full space-y-5 scroll-mt-24';
    if (captainsHeading) captainsHeading.textContent = 'TEAM CAPTAINS';
  }

  const activePlayersCount = (room.players || []).filter(p => !p?.leftRoom).length;
  document.getElementById('lobbyPlayersCount').textContent = `${activePlayersCount} Player${activePlayersCount === 1 ? '' : 's'} in Lobby`;

  renderUniverseAndRules(rules, host);

  const filledCount = room.teams.filter(t => Boolean(t.captainUid) || Boolean(t.isAI)).length;
  const openSlotsCount = room.teams.length - filledCount;

  const waitingBanner = document.getElementById('lobbyWaitingPlayersBanner');
  waitingBanner.classList.toggle('hidden', openSlotsCount === 0);
  document.getElementById('lobbySlotsCountBadge').textContent = `${filledCount} / ${room.teams.length} Filled`;

  // Render Team Captain Slots
  const teamsList = document.getElementById('lobbyTeamsList');
  teamsList.innerHTML = room.teams.map((t, idx) => {
    const color = TEAM_COLORS[idx % TEAM_COLORS.length];
    const isMine = t.captainUid === currentUser.uid;
    const claimedByHuman = Boolean(t.captainUid);
    const isAI = !claimedByHuman && Boolean(t.isAI);
    const presenceBadge = (claimedByHuman && typeof renderPresenceBadgeHTML === 'function' && typeof getParticipantPresenceStatus === 'function')
      ? renderPresenceBadgeHTML(getParticipantPresenceStatus(room, t.captainUid, t))
      : '';

    let captainLabelHtml = '';
    if (claimedByHuman) {
      captainLabelHtml = `Captain: <span class="text-zinc-100">${escapeHtml(t.captainName)}</span> ${presenceBadge}`;
    } else if (isAI) {
      captainLabelHtml = `Captain: <span class="text-violet-300">${escapeHtml(t.captainName || `AI Bot ${idx + 1}`)}</span> <span class="ml-1 px-1.5 py-0.5 rounded font-mono text-[9px] font-bold uppercase bg-violet-500/15 text-violet-300 border border-violet-400/35">AI Bot</span>`;
    } else {
      captainLabelHtml = `<span class="text-amber-300/90 italic">Waiting for player to join...</span>`;
    }

    let actionBtn = '';
    if (!aiHosted) {
      const safeTeamId = Number(t.id) || 0;
      if (isMine) {
        actionBtn = `<button onclick="claimTeamSlot(${safeTeamId}, false)" class="vw-btn vw-btn-secondary px-3 py-1.5 rounded-lg text-[11px] font-bold">Leave Slot</button>`;
      } else if (!claimedByHuman && !isAI) {
        actionBtn = `<button onclick="claimTeamSlot(${safeTeamId}, true)" class="vw-btn px-3 py-1.5 rounded-lg bg-cyan-400/15 hover:bg-cyan-400/25 border border-cyan-400/40 text-[11px] font-bold text-cyan-200">Claim Captain</button>`;
      } else if (isAI && host) {
        actionBtn = `<button onclick="removeAISlot(${safeTeamId})" class="vw-btn vw-btn-secondary px-2.5 py-1.5 rounded-lg text-[11px] font-bold">Remove AI</button>`;
      }
    }
    return `
      <div class="p-3.5 rounded-lg vw-surface-inset border ${isMine ? color.border : 'border-white/[0.07]'} flex items-center justify-between gap-2">
        <div>
          <div class="flex items-center gap-2">
            <span class="px-2 py-0.5 rounded font-mono text-[10px] font-extrabold ${color.badge}">${escapeHtml(t.name)}</span>
            ${isMine ? '<span class="font-mono text-[10px] font-bold uppercase tracking-wider text-emerald-400">(You)</span>' : ''}
          </div>
          <p class="text-xs font-semibold text-zinc-300 mt-1.5">
            ${captainLabelHtml}
          </p>
        </div>
        ${actionBtn}
      </div>
    `;
  }).join('');

  document.getElementById('hostStartContainer').classList.toggle('hidden', !host);
  document.getElementById('fillRemainingAIBtn').classList.toggle('hidden', !host || openSlotsCount === 0);
  document.getElementById('guestWaitingBanner').classList.toggle('hidden', host || aiHosted);
  document.getElementById('aiHostStatusBanner').classList.toggle('hidden', !aiHosted);

  if (local.pendingJoinScrollRoomId && local.pendingJoinScrollRoomId === room.roomId && local.activeScreen === 'lobbyScreen') {
    local.pendingJoinScrollRoomId = null;
    requestAnimationFrame(() => {
      const targetEl = document.getElementById('guestLobbyUniverseCard');
      const fallbackEl = document.getElementById('lobbyCaptainsCol');
      const scrollTarget = (targetEl && !targetEl.classList.contains('hidden')) ? targetEl : fallbackEl;
      if (scrollTarget && !scrollTarget.classList.contains('hidden')) {
        scrollTarget.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
  }
}

window.hostSelectUniverse = async (universeId) => {
  triggerTapFeedback();
  if (!local.roomId || !local.roomData) {
    local.draftRules = { ...local.draftRules, universeId };
    renderCreateRoomSetup();
    return;
  }
  if (!isHost()) return;
  const updatedRules = { ...local.roomData.rules, universeId };
  // Instant optimistic selection highlight before Firestore echo
  renderUniverseAndRules(updatedRules, true);
  await patchRoom(local.roomId, { rules: updatedRules });
};

window.hostUpdateRules = async () => {
  const prev = local.roomId && local.roomData ? local.roomData.rules : local.draftRules;
  const rawTeamCount = parseInt(document.getElementById('ruleTeamCount').value, 10) || 3;
  const rawSquadSize = parseInt(document.getElementById('ruleSquadSize').value, 10) || 4;
  const rawPoolSize = parseInt(document.getElementById('rulePoolSize').value, 10);
  const budgetHalf = parseInt(document.getElementById('ruleBudget').value, 10) || 40;
  const bidStepHalf = parseInt(document.getElementById('ruleBidStep').value, 10) || 1;
  const timerSeconds = parseInt(document.getElementById('ruleTimer').value, 10) || 10;
  const blindRawVal = document.getElementById('ruleBlindCount').value;
  const rawBlind = blindRawVal === 'all' ? 'all' : (parseInt(blindRawVal, 10) || 0);

  const { normalized: nextRules, constraints } = normalizePoolRules(
    {
      ...prev,
      teamCount: rawTeamCount,
      squadSize: rawSquadSize,
      poolSize: rawPoolSize,
      budgetHalf,
      bidStepHalf,
      timerSeconds,
      blindCount: rawBlind,
    },
    prev
  );

  if (constraints.squadClamped) {
    showToast(
      `Squad Size adjusted to ${nextRules.squadSize} (max ${constraints.verseMax} chars per verse for ${nextRules.teamCount} teams).`,
      'info'
    );
  } else if (constraints.blindClamped) {
    showToast(
      `Blind Lots adjusted to ${nextRules.blindCount} (${nextRules.teamCount}×${nextRules.squadSize} leaves ${constraints.maxBlind} spare slot${constraints.maxBlind === 1 ? '' : 's'} out of ${constraints.verseMax}).`,
      'info'
    );
  }

  if (!local.roomId || !local.roomData) {
    local.draftRules = nextRules;
    renderCreateRoomSetup();
    return;
  }

  if (!isHost()) return;

  // Rebuild teams array preserving existing human captains and AI slots up to teamCount
  const oldTeams = local.roomData.teams || [];
  const teams = [];
  for (let i = 0; i < nextRules.teamCount; i++) {
    const existing = oldTeams[i];
    const hasHuman = Boolean(existing && existing.captainUid);
    const isExistingAI = Boolean(existing && !hasHuman && existing.isAI);
    teams.push({
      id: i,
      name: `Team ${i + 1}`,
      captainUid: hasHuman ? existing.captainUid : null,
      captainName: hasHuman ? existing.captainName : (isExistingAI ? (existing.captainName || `AI Bot ${i + 1}`) : null),
      isAI: isExistingAI,
      budgetHalf: nextRules.budgetHalf,
      roster: [],
    });
  }

  await patchRoom(local.roomId, {
    rules: nextRules,
    teams,
  });
};

window.claimTeamSlot = async (teamId, claim) => {
  if (!local.roomData || local.roomData.isAIHost || local.slotClaimInFlight) return;
  local.slotClaimInFlight = true;
  triggerTapFeedback();
  const prevRoom = local.roomData;
  const teams = prevRoom.teams.map(t => {
    if (claim && t.captainUid === currentUser.uid) {
      return { ...t, captainUid: null, captainName: null, isAI: false };
    }
    if (t.id === teamId) {
      if (claim && !t.captainUid && !t.isAI) {
        return { ...t, captainUid: currentUser.uid, captainName: local.playerName, isAI: false };
      }
      if (!claim && t.captainUid === currentUser.uid) {
        return { ...t, captainUid: null, captainName: null, isAI: false };
      }
    }
    return t;
  });
  // Instant optimistic slot update
  renderLobby({ ...prevRoom, teams });
  try {
    await patchRoom(local.roomId, { teams });
  } catch (err) {
    renderLobby(prevRoom);
    showToast('Could not update team slot. Please retry.', 'error');
  } finally {
    local.slotClaimInFlight = false;
  }
};

window.fillRemainingSlotsWithAI = async () => {
  if (!isHost() || !local.roomData) return;
  triggerTapFeedback();
  let filled = 0;
  const teams = local.roomData.teams.map((t, idx) => {
    if (!t.captainUid && !t.isAI) {
      filled += 1;
      return {
        ...t,
        captainUid: null,
        captainName: `AI Bot ${idx + 1}`,
        isAI: true,
      };
    }
    return t;
  });
  if (!filled) return;
  setBtnBusy('fillRemainingAIBtn', true, 'Adding AI Bots...');
  try {
    await patchRoom(local.roomId, {
      teams,
      logs: mergeRoomLogs(local.roomData.logs, [
        { text: `🤖 ${local.playerName} filled ${filled} remaining slot${filled > 1 ? 's' : ''} with AI Bots.`, type: 'info', time: nowTime() },
      ]),
    });
    showToast(`Filled ${filled} remaining slot${filled > 1 ? 's' : ''} with AI Bots!`, 'success');
  } finally {
    setBtnBusy('fillRemainingAIBtn', false);
  }
};

window.removeAISlot = async (teamId) => {
  if (!isHost() || !local.roomData) return;
  triggerTapFeedback();
  const prevRoom = local.roomData;
  const teams = prevRoom.teams.map(t => {
    if (t.id === teamId && !t.captainUid && t.isAI) {
      return { ...t, captainUid: null, captainName: null, isAI: false };
    }
    return t;
  });
  renderLobby({ ...prevRoom, teams });
  await patchRoom(local.roomId, { teams });
};

// -------------------------------------------------------------------------
// 9. START AUCTION & SEQUENTIAL AUTO-QUEUE ENGINE
// -------------------------------------------------------------------------
function renderMysteryAvatarHTML(sizeClass = 'w-7 h-7', textClass = 'text-xl') {
  return `
    <div class="${sizeClass} bg-gradient-to-br from-[#1B162C] via-[#12131A] to-[#0B0D12] border border-violet-400/35 shrink-0 flex items-center justify-center font-display ${textClass} text-violet-300">
      ?
    </div>
  `;
}

async function startAuctionInternal(room) {
  const rules = normalizePoolRules(room.rules).normalized;
  const universe = UNIVERSES.find(u => u.id === rules.universeId) || UNIVERSES[0];
  const shuffled = cryptoShuffle(universe.characters).slice(0, rules.poolSize);
  const isAllBlind = rules.blindCount === 'all';
  const blindCount = isAllBlind
    ? shuffled.length
    : Math.min(3, Math.max(0, Number(rules.blindCount) || 0), shuffled.length);
  const blindIndices = new Set(cryptoShuffle(shuffled.map((_, i) => i)).slice(0, blindCount));
  const pool = shuffled.map((char, idx) => ({
    serial: idx + 1,
    char,
    isBlind: blindIndices.has(idx),
    status: idx === 0 ? 'ACTIVE' : 'HIDDEN',
    soldToTeamId: null,
    soldPriceHalf: 0,
  }));

  const teams = room.teams.map(t => ({
    ...t,
    isAI: !t.captainUid,
    captainName: t.captainName || `AI Bot ${t.id + 1}`,
    budgetHalf: rules.budgetHalf,
    roster: [],
  }));

  const firstLot = pool[0];
  const firstLotLog = firstLot.isBlind
    ? '🕶️ Lot #1: MYSTERY BLIND LOT (Hidden until sold!)'
    : `🎲 Lot #1 revealed: ${firstLot.char.name} (${firstLot.char.ovr} OVR)`;
  const timerEndsAt = Date.now() + rules.timerSeconds * 1000;

  await patchRoom(local.roomId, {
    status: 'AUCTION',
    matchId: generateRoomId() + '_' + Date.now(),
    rules,
    teams,
    pool,
    auction: {
      activeSerial: 1,
      phase: 'BIDDING',
      currentBidHalf: 0,
      highestBidderId: null,
      passedTeamIds: [],
      timerEndsAt,
      transitionEndsAt: 0,
      isPaused: false,
      pausedRemainingMs: 0,
      lastResult: null,
    },
    logs: mergeRoomLogs(room.logs, [
      { text: firstLotLog, type: 'info', time: nowTime() },
      { text: `🚀 Auction started in ${universe.name} (${rules.poolSize} characters${isAllBlind ? ', all blind' : (blindCount ? `, ${blindCount} blind` : '')} in auto-queue)!`, type: 'info', time: nowTime() },
    ]),
  });
}

window.hostStartAuction = async () => {
  if (!isHost() || !local.roomData) return;
  const openSlots = (local.roomData.teams || []).filter(t => !t.captainUid && !t.isAI);
  if (openSlots.length > 0) {
    showToast('Wait for players to join or click "Fill Remaining Slots with AI Bots" first!', 'error');
    return;
  }
  triggerTapFeedback();
  setBtnBusy('hostStartAuctionBtn', true, 'Starting Auction...');
  try {
    await startAuctionInternal(local.roomData);
  } finally {
    setBtnBusy('hostStartAuctionBtn', false);
  }
};

// -------------------------------------------------------------------------
// 10. LIVE AUCTION ARENA RENDERING & BIDDING LOGIC
// -------------------------------------------------------------------------
function renderAuction(room) {
  if (!room || room.rules?.gameMode === 'perfect_character') return;
  const rules = room.rules;
  const auction = room.auction;
  const universe = UNIVERSES.find(u => u.id === rules.universeId) || UNIVERSES[0];
  const host = isHost();
  const matchKey = room.matchId || `${room.roomId}_${room.createdAt || 0}`;
  if (local.activeMatchId !== matchKey) {
    local.activeMatchId = matchKey;
    local.auctionTab = 'arena';
    local.auctionLogsFilter = 'all';
    local.lastRenderedChatSig = '';
  }

  document.getElementById('arenaUniverseBadge').textContent = `${universe.name} VERSE`;
  document.getElementById('arenaLotProgressText').textContent = `Lot ${auction.activeSerial || 1} / ${room.pool.length}`;
  document.getElementById('squadTargetBadge').textContent = `Target: ${rules.squadSize} / Team`;

  // Pause & Host Controls
  document.getElementById('pausedGlobalBanner').classList.toggle('hidden', !auction.isPaused);
  document.getElementById('hostArenaControls').classList.toggle('hidden', !host);
  if (host) {
    const pauseBtn = document.getElementById('hostPauseResumeBtn');
    pauseBtn.innerHTML = auction.isPaused
      ? `${vwIcon('play', 'w-3.5 h-3.5')}<span>Resume Auction</span>`
      : `${vwIcon('pause', 'w-3.5 h-3.5')}<span>Pause Auction</span>`;
  }

  // Pool Queue Progress Strip
  const strip = document.getElementById('poolQueueStrip');
  strip.innerHTML = room.pool.map(item => {
    let cls = 'bg-[#0B0D12] border-white/[0.07] text-zinc-500';
    let label = `#${item.serial}`;
    if (item.status === 'ACTIVE') {
      cls = 'bg-cyan-400/15 border-cyan-400/70 text-cyan-200 font-bold';
      label = `#${item.serial} LIVE`;
    } else if (item.status === 'SOLD') {
      cls = 'bg-emerald-400/10 border-emerald-400/30 text-emerald-300';
      label = `#${item.serial} ✓`;
    } else if (item.status === 'UNSOLD') {
      cls = 'bg-[#14171F] border-white/[0.06] text-zinc-600 line-through';
    }
    return `<span class="shrink-0 px-2.5 py-1 rounded-md border font-mono text-[11px] ${cls}">${label}</span>`;
  }).join('');

  // Phase: Between-Lot Result Banner vs Active Bidding Card
  const resultBanner = document.getElementById('lotResultBanner');
  const activeCard = document.getElementById('activeLotCard');

  if (auction.phase === 'RESULT' && auction.lastResult) {
    resultBanner.classList.remove('hidden');
    activeCard.classList.add('hidden');
    const res = auction.lastResult;
    const hiddenUnsoldBlind = Boolean(res.isBlind && !res.sold);
    const badge = document.getElementById('lotResultBadge');
    badge.textContent = res.sold
      ? (res.isBlind ? 'BLIND REVEAL • SOLD!' : 'SOLD!')
      : (res.isBlind ? 'BLIND LOT UNSOLD' : 'UNSOLD (SKIPPED)');
    badge.className = res.sold
      ? 'inline-block px-3 py-1 rounded font-mono text-[11px] font-bold uppercase tracking-[0.16em] bg-emerald-400/15 text-emerald-300 border border-emerald-400/35'
      : 'inline-block px-3 py-1 rounded font-mono text-[11px] font-bold uppercase tracking-[0.16em] bg-white/[0.06] text-zinc-300 border border-white/[0.1]';
    document.getElementById('lotResultAvatar').innerHTML = hiddenUnsoldBlind
      ? renderMysteryAvatarHTML('w-16 h-16 !rounded-xl', 'text-2xl')
      : renderCharacterAvatarHTML(res.char, 'w-16 h-16 !rounded-xl', 'text-base');
    document.getElementById('lotResultCharName').textContent = hiddenUnsoldBlind ? 'MYSTERY CHARACTER' : res.char.name;
    document.getElementById('lotResultDetail').textContent = res.sold
      ? `Drafted by ${res.teamName} for ${formatRupees(res.priceHalf)}`
      : (res.isBlind
        ? 'Blind lot received no bids — identity stays hidden & excluded from auto-fill'
        : 'No bids placed — moving to next character in queue');
  } else {
    resultBanner.classList.add('hidden');
    activeCard.classList.remove('hidden');

    const activeItem = room.pool.find(p => p.serial === auction.activeSerial) || room.pool[0];
    if (activeItem) {
      const ch = activeItem.char;
      const hasBid = auction.currentBidHalf > 0 && auction.highestBidderId !== null;
      // Keep blind lot identity & abilities hidden throughout bidding until sold
      const isHiddenBlind = Boolean(activeItem.isBlind);

      if (local.lastRevealedSerial !== activeItem.serial) {
        local.lastRevealedSerial = activeItem.serial;
        playTone(620, 0.14, 'triangle', 0.12);
      }

      document.getElementById('activeLotSerialBadge').textContent = `LOT #${activeItem.serial}`;
      const roleBadge = document.getElementById('activeCharRoleBadge');
      roleBadge.textContent = isHiddenBlind ? 'BLIND LOT • HIDDEN UNTIL SOLD' : ch.role;
      roleBadge.className = isHiddenBlind
        ? 'px-2 py-0.5 rounded font-mono text-[10px] font-bold uppercase tracking-wider bg-violet-500/20 text-violet-200 border border-violet-400/40'
        : 'px-2 py-0.5 rounded text-[11px] font-semibold uppercase tracking-wider bg-white/[0.06] text-zinc-300 border border-white/[0.08]';

      document.getElementById('activeCharName').textContent = isHiddenBlind ? 'MYSTERY CHARACTER' : ch.name;
      document.getElementById('activeCharOvr').textContent = isHiddenBlind ? '??? OVR' : `${ch.ovr} OVR`;

      // Render solo character portrait beside name (hidden while blind lot is in bidding)
      const portraitFrame = document.getElementById('activeCharPortraitFrame');
      portraitFrame.style.borderColor = isHiddenBlind ? '#8b5cf6' : universe.accent;
      portraitFrame.innerHTML = isHiddenBlind
        ? renderMysteryAvatarHTML('w-full h-full !rounded-none !border-0', 'text-3xl')
        : renderCharacterAvatarHTML(ch, 'w-full h-full !rounded-none !border-0', 'text-xl');

      // Render 5 Stats (hidden while blind lot is in bidding)
      const statLabels = [
        { key: 'str', label: 'STR' },
        { key: 'spd', label: 'SPD' },
        { key: 'iq', label: 'IQ' },
        { key: 'ver', label: 'VER' },
        { key: 'dur', label: 'DUR' },
      ];
      document.getElementById('activeCharStatsGrid').innerHTML = statLabels.map(s => {
        const val = isHiddenBlind ? 0 : ch.stats[s.key];
        return `
          <div class="p-2.5 rounded-lg vw-surface-inset border ${isHiddenBlind ? 'border-violet-400/30' : 'border-white/[0.07]'} space-y-1.5">
            <p class="font-mono text-[10px] font-bold tracking-wider text-zinc-400">${s.label}</p>
            <p class="font-mono text-base sm:text-lg font-extrabold leading-none ${isHiddenBlind ? 'text-violet-300' : 'text-zinc-50'}">${isHiddenBlind ? '??' : val}</p>
            <div class="w-full h-1 rounded-full bg-white/[0.06] overflow-hidden">
              <div class="h-full ${isHiddenBlind ? 'bg-violet-400/40' : 'bg-cyan-400/80'}" style="width:${isHiddenBlind ? 100 : Math.min(100, val)}%"></div>
            </div>
          </div>
        `;
      }).join('');

      // Highest Bid & Leader
      const leaderTeam = hasBid ? room.teams.find(t => t.id === auction.highestBidderId) : null;
      const leaderPresence = leaderTeam ? getParticipantPresenceStatus(room, leaderTeam.captainUid, leaderTeam) : 'online';
      const leaderStatusSuffix = leaderPresence === 'offline' ? ' • OFFLINE' : (leaderPresence === 'left' ? ' • LEFT ROOM' : '');
      document.getElementById('currentBidAmount').textContent = hasBid ? formatRupees(auction.currentBidHalf) : 'OPENING';
      document.getElementById('currentLeaderText').textContent = leaderTeam
        ? `${leaderTeam.name} (${leaderTeam.captainName}${leaderStatusSuffix})`
        : (isHiddenBlind
          ? `Starts at ${formatRupees(rules.bidStepHalf)} • Revealed when sold!`
          : `Starts at ${formatRupees(rules.bidStepHalf)}`);

      // Human Captain Bidding Controls
      const myTeam = room.teams.find(t => t.captainUid === currentUser.uid);
      const step1Target = hasBid ? auction.currentBidHalf + rules.bidStepHalf : rules.bidStepHalf;
      const step2Target = step1Target + rules.bidStepHalf;

      const btn1 = document.getElementById('bidStep1Btn');
      const btn2 = document.getElementById('bidStep2Btn');
      const passBtn = document.getElementById('passLotBtn');

      btn1.textContent = `Bid ${formatRupees(step1Target)}`;
      btn2.textContent = `Bid ${formatRupees(step2Target)}`;
      passBtn.textContent = 'Pass';

      if (!myTeam) {
        document.getElementById('myTeamStatusLine').textContent = 'Spectating (No team claimed)';
        document.getElementById('myMaxBidHint').textContent = '';
        btn1.disabled = true;
        btn2.disabled = true;
        passBtn.disabled = true;
      } else {
        const slotsLeft = rules.squadSize - myTeam.roster.length;
        const isFull = slotsLeft <= 0;
        const alreadyLeading = auction.highestBidderId === myTeam.id;
        const hasPassed = (auction.passedTeamIds || []).includes(myTeam.id);

        document.getElementById('myTeamStatusLine').textContent =
          `${myTeam.name} • Budget: ${formatRupees(myTeam.budgetHalf)} • Squad: ${myTeam.roster.length}/${rules.squadSize}`;
        document.getElementById('myMaxBidHint').textContent = isFull
          ? 'Squad Full'
          : `Max Bid: ${formatRupees(myTeam.budgetHalf)}`;

        const baseDisabled = auction.isPaused || isFull || alreadyLeading || hasPassed;
        btn1.disabled = baseDisabled || myTeam.budgetHalf < step1Target;
        btn2.disabled = baseDisabled || myTeam.budgetHalf < step2Target;
        passBtn.disabled = auction.isPaused || isFull || alreadyLeading || hasPassed;
      }
    }
  }

  // Render Presence Alerts & Live Squads/Budgets Sidebar / Squads Tab
  renderAuctionPresenceAlerts(room);
  renderAuctionTeamsPanel(room);

  // Render Activity Feed (exclude chat entries so bidding feed stays clean)
  const feed = document.getElementById('auctionActivityFeed');
  const activityLogs = (room.logs || []).filter(l => l && l.type !== 'chat').slice(0, 15);
  feed.innerHTML = activityLogs.map(l => `
    <div class="flex items-center justify-between gap-2 text-zinc-300 py-1 border-b border-white/[0.05]">
      <span>${escapeHtml(l.text)}</span>
      <span class="font-mono text-[10px] text-zinc-500 shrink-0">${escapeHtml(l.time || '')}</span>
    </div>
  `).join('');

  // Sync Chat Unread Counter, Logs Panel, Chat Panel, and Bottom Nav Layout
  syncAuctionChatNotifications(room);
  updateAuctionTabLayout(room);
  renderAuctionLogsPanel(room);
  renderAuctionChatPanel(room);

  // Sync phase timing anchors & start countdown/failover loops
  syncPhaseTimingAnchors(room);
  startTimerLoop();
  ensureAuctionWatchdog();
  if (!auction.isPaused && auction.phase === 'BIDDING') {
    scheduleHostAIBid(room);
  } else {
    clearScheduledAIBid();
  }
}

function renderAuctionPresenceAlerts(room) {
  const bar = document.getElementById('arenaPresenceAlerts');
  if (!bar || !room) return;
  const alerts = [];
  const seenKeys = new Set();

  for (const t of (room.teams || [])) {
    if (t.isAI && !t.leftRoom) continue;
    const status = getParticipantPresenceStatus(room, t.captainUid, t);
    if (status !== 'offline' && status !== 'left') continue;
    const key = t.captainUid || t.leftByUid || `team_${t.id}`;
    seenKeys.add(key);
    alerts.push({
      name: t.captainName || t.name,
      role: t.captainUid && t.captainUid === room.hostUid ? 'Host' : t.name,
      status,
    });
  }

  for (const p of (room.players || [])) {
    if (!p || !p.uid || seenKeys.has(p.uid)) continue;
    const status = getParticipantPresenceStatus(room, p.uid);
    if (status !== 'offline' && status !== 'left') continue;
    seenKeys.add(p.uid);
    alerts.push({
      name: p.name || 'Player',
      role: p.uid === room.hostUid ? 'Host' : 'Player',
      status,
    });
  }

  if (!alerts.length) {
    bar.classList.add('hidden');
    bar.innerHTML = '';
    return;
  }

  bar.classList.remove('hidden');
  bar.innerHTML = `
    <span class="font-mono text-[10px] font-bold uppercase tracking-wider text-amber-300 shrink-0">Live Status:</span>
    ${alerts.map(a => `
      <span class="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg bg-[#11151E] border border-white/[0.1]">
        <span class="font-semibold text-zinc-100">${escapeHtml(a.name)}</span>
        <span class="text-[10px] text-zinc-400">(${escapeHtml(a.role)})</span>
        ${renderPresenceBadgeHTML(a.status)}
      </span>
    `).join('')}
    <span class="text-[11px] text-zinc-400 ml-auto">Auction continues automatically</span>
  `;
}

function renderAuctionTeamsPanel(room) {
  if (!room || !room.rules || !room.auction) return;
  const rules = room.rules;
  const auction = room.auction;
  const totalDrafted = room.teams.reduce((sum, t) => sum + (t.roster ? t.roster.length : 0), 0);
  const totalTarget = room.teams.length * rules.squadSize;
  const draftedLabel = `${totalDrafted}/${totalTarget}`;
  const draftedSummaryEl = document.getElementById('squadsDraftedSummary');
  if (draftedSummaryEl) draftedSummaryEl.textContent = `${draftedLabel} Drafted`;

  const teamsContainer = document.getElementById('arenaTeamsContainer');
  if (!teamsContainer) return;
  teamsContainer.innerHTML = room.teams.map((t, idx) => {
    const color = TEAM_COLORS[idx % TEAM_COLORS.length];
    const isMine = t.captainUid === currentUser.uid;
    const isLeader = auction.highestBidderId === t.id && auction.phase === 'BIDDING';
    const hasPassed = auction.phase === 'BIDDING' && (auction.passedTeamIds || []).includes(t.id);
    const presenceStatus = getParticipantPresenceStatus(room, t.captainUid, t);
    const presenceBadge = renderPresenceBadgeHTML(presenceStatus);
    const aiBadge = t.isAI
      ? `<span class="px-1.5 py-0.5 rounded font-mono text-[9px] font-bold uppercase bg-violet-500/15 text-violet-300 border border-violet-400/35 shrink-0">${t.leftRoom ? 'Auto AI' : 'AI Bot'}</span>`
      : '';
    const rosterHTML = t.roster.map(entry => `
      <div class="flex items-center justify-between gap-2 py-1.5 px-2.5 rounded-lg vw-surface-inset">
        <div class="flex items-center gap-2 min-w-0">
          ${renderCharacterAvatarHTML(entry.char, 'w-7 h-7', 'text-[10px]')}
          <span class="text-xs font-semibold text-zinc-200 truncate">${escapeHtml(entry.char.name)}</span>
        </div>
        <span class="font-mono text-[11px] font-bold text-emerald-400 shrink-0">${formatRupees(entry.priceHalf)}</span>
      </div>
    `).join('');

    const emptySlots = Math.max(0, rules.squadSize - t.roster.length);
    const emptyHTML = Array.from({ length: emptySlots }).map(() => `
      <div class="py-1.5 px-2.5 rounded-lg border border-dashed border-white/[0.08] font-mono text-[10px] uppercase tracking-wider text-zinc-600 text-center">
        Empty Slot
      </div>
    `).join('');

    return `
      <div class="vw-surface rounded-xl p-4 border ${isLeader ? 'border-emerald-400/75 shadow-[0_0_0_1px_rgba(16,185,129,0.22)]' : (isMine ? color.border : 'border-white/[0.08]')} space-y-2.5">
        <div class="flex items-center justify-between gap-2">
          <div class="min-w-0">
            <div class="flex items-center gap-1.5 flex-wrap">
              <span class="px-2 py-0.5 rounded font-mono text-[10px] font-extrabold ${color.badge}">${escapeHtml(t.name)}</span>
              <span class="text-xs font-bold text-zinc-100 truncate">${escapeHtml(t.captainName)}</span>
              ${isMine ? '<span class="font-mono text-[9px] font-bold uppercase text-cyan-400">(YOU)</span>' : ''}
              ${aiBadge}
              ${presenceBadge}
              ${isLeader ? '<span class="px-1.5 py-0.5 rounded font-mono text-[9px] font-bold uppercase bg-emerald-400/15 text-emerald-300 border border-emerald-400/35">Leading</span>' : ''}
              ${hasPassed ? '<span class="px-1.5 py-0.5 rounded font-mono text-[9px] font-bold uppercase bg-white/[0.05] text-zinc-400 border border-white/[0.08]">Passed</span>' : ''}
            </div>
          </div>
          <div class="text-right shrink-0">
            <p class="font-mono text-base font-extrabold text-emerald-400 leading-none">${formatRupees(t.budgetHalf)}</p>
            <p class="text-[10px] font-mono text-zinc-400 mt-1">${t.roster.length}/${rules.squadSize} Drafted</p>
          </div>
        </div>
        <div class="space-y-1.5">
          ${rosterHTML}
          ${emptyHTML}
        </div>
      </div>
    `;
  }).join('');
}

function getChatEntryKey(entry) {
  return entry.id || `${entry.ts || ''}|${entry.uid || ''}|${entry.time || ''}|${entry.text || ''}`;
}

function syncAuctionChatNotifications(room) {
  const chatLogs = (room.logs || []).filter(l => l && l.type === 'chat');
  if (local.chatBaselineRoomId !== room.roomId) {
    local.chatBaselineRoomId = room.roomId;
    local.seenChatIds = new Set(chatLogs.map(getChatEntryKey));
    local.unreadChatCount = 0;
    return;
  }

  const isViewingChat = local.activeScreen === 'auctionScreen' && local.auctionTab === 'chat';
  for (const entry of chatLogs) {
    const key = getChatEntryKey(entry);
    if (!local.seenChatIds.has(key)) {
      local.seenChatIds.add(key);
      if (!isViewingChat && entry.uid !== currentUser?.uid) {
        local.unreadChatCount += 1;
      }
    }
  }
  if (isViewingChat) {
    local.unreadChatCount = 0;
  }
}

function updateAuctionTabLayout(room) {
  const tab = local.auctionTab || 'arena';
  const stripWrap = document.getElementById('auctionPoolStripWrap');
  const mainGrid = document.getElementById('auctionMainGrid');
  const arenaCol = document.getElementById('auctionArenaCol');
  const squadsCol = document.getElementById('auctionSquadsCol');
  const teamsContainer = document.getElementById('arenaTeamsContainer');
  const logsPanel = document.getElementById('auctionLogsPanel');
  const chatPanel = document.getElementById('auctionChatPanel');

  if (stripWrap) stripWrap.classList.toggle('hidden', tab !== 'arena');
  if (mainGrid) mainGrid.classList.toggle('hidden', tab !== 'arena' && tab !== 'squads');
  if (logsPanel) logsPanel.classList.toggle('hidden', tab !== 'logs');
  if (chatPanel) chatPanel.classList.toggle('hidden', tab !== 'chat');

  if (arenaCol) {
    arenaCol.className = tab === 'arena' ? 'lg:col-span-12 space-y-4' : 'hidden';
  }

  if (squadsCol && teamsContainer) {
    if (tab === 'squads') {
      squadsCol.className = 'lg:col-span-12 space-y-3';
      teamsContainer.className = 'grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3';
    } else {
      squadsCol.className = 'hidden';
    }
  }

  // Highlight active button in 4-option bottom bar
  document.querySelectorAll('.vw-auction-tab-btn').forEach(btn => {
    const isActive = btn.dataset.auctionTab === tab;
    btn.className = `vw-auction-tab-btn relative flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-2 py-2.5 px-2 rounded-xl border text-xs font-bold transition-colors duration-75 ${
      isActive
        ? 'bg-cyan-400/15 text-cyan-200 border-cyan-400/45 shadow-[0_0_16px_rgba(34,211,238,0.12)]'
        : 'bg-transparent text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.04] border-transparent'
    }`;
  });

  const chatDot = document.getElementById('auctionTabChatDot');
  if (chatDot) {
    chatDot.classList.toggle('hidden', (local.unreadChatCount || 0) <= 0 || tab === 'chat');
  }
}

window.setAuctionTab = (tab) => {
  if (!['squads', 'arena', 'logs', 'chat'].includes(tab)) return;
  triggerTapFeedback();
  local.auctionTab = tab;
  if (tab === 'chat') {
    local.unreadChatCount = 0;
    const chatLogs = (local.roomData?.logs || []).filter(l => l && l.type === 'chat');
    chatLogs.forEach(c => local.seenChatIds.add(getChatEntryKey(c)));
  }
  updateAuctionTabLayout(local.roomData);
  window.scrollTo({ top: 0, behavior: 'auto' });
  if (local.roomData) {
    if (tab === 'logs') renderAuctionLogsPanel(local.roomData);
    if (tab === 'chat') {
      renderAuctionChatPanel(local.roomData, true);
      const input = document.getElementById('auctionChatInput');
      if (input) input.focus();
    }
  }
};

window.setAuctionLogsFilter = (filter) => {
  if (!['all', 'sold', 'unsold'].includes(filter)) return;
  triggerTapFeedback();
  local.auctionLogsFilter = filter;
  if (local.roomData) {
    renderAuctionLogsPanel(local.roomData);
  }
};

function renderAuctionLogsPanel(room) {
  if (!room) return;
  const pool = room.pool || [];
  const soldItems = pool.filter(p => p.status === 'SOLD');
  const unsoldItems = pool.filter(p => p.status === 'UNSOLD');
  const resolvedCount = soldItems.length + unsoldItems.length;
  const pendingCount = Math.max(0, pool.length - resolvedCount);

  const summaryEl = document.getElementById('auctionLogsSummary');
  if (summaryEl) {
    summaryEl.textContent = `${soldItems.length} Sold • ${unsoldItems.length} Unsold • ${pendingCount} Pending`;
  }

  const filter = local.auctionLogsFilter || 'all';
  document.querySelectorAll('.vw-log-filter-btn').forEach(btn => {
    const active = btn.dataset.logFilter === filter;
    btn.className = `vw-log-filter-btn px-2.5 py-1 rounded-md font-mono text-[11px] font-bold transition-colors ${
      active
        ? 'bg-cyan-400/20 text-cyan-200 border border-cyan-400/40'
        : 'text-zinc-400 hover:text-zinc-200 border border-transparent'
    }`;
  });

  const filtered = pool
    .filter(item => {
      if (filter === 'sold') return item.status === 'SOLD';
      if (filter === 'unsold') return item.status === 'UNSOLD';
      return item.status === 'SOLD' || item.status === 'UNSOLD';
    })
    .sort((a, b) => (b.serial || 0) - (a.serial || 0));

  const listEl = document.getElementById('auctionLogsList');
  if (!listEl) return;

  if (!filtered.length) {
    const emptyMsg = resolvedCount === 0
      ? 'No members sold or unsold yet. Resolved lots will appear here live.'
      : `No ${filter} members recorded yet.`;
    listEl.innerHTML = `
      <div class="py-10 px-4 text-center rounded-xl vw-surface-inset border border-dashed border-white/[0.08] text-xs text-zinc-400">
        ${escapeHtml(emptyMsg)}
      </div>
    `;
    return;
  }

  listEl.innerHTML = filtered.map(item => {
    const isSold = item.status === 'SOLD';
    const hiddenBlindUnsold = Boolean(item.isBlind && !isSold);
    const buyerTeam = isSold ? (room.teams || []).find(t => t.id === item.soldToTeamId) : null;
    const buyerColor = buyerTeam ? TEAM_COLORS[buyerTeam.id % TEAM_COLORS.length] : null;
    const avatarHtml = hiddenBlindUnsold
      ? renderMysteryAvatarHTML('w-11 h-11 rounded-lg', 'text-lg')
      : renderCharacterAvatarHTML(item.char, 'w-11 h-11', 'text-xs');
    const charName = hiddenBlindUnsold ? 'MYSTERY CHARACTER' : (item.char?.name || 'Unknown');
    const subline = hiddenBlindUnsold
      ? 'Blind Lot • Identity hidden'
      : `${item.char?.role || 'Fighter'} • ${Number(item.char?.ovr) || 0} OVR`;

    return `
      <div class="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 p-3 rounded-xl vw-surface-inset border ${isSold ? 'border-emerald-400/20' : 'border-white/[0.07]'}">
        <div class="flex items-center gap-3 min-w-0">
          ${avatarHtml}
          <div class="min-w-0">
            <div class="flex items-center gap-1.5 flex-wrap">
              <span class="px-1.5 py-0.5 rounded font-mono text-[10px] font-bold bg-white/[0.06] text-zinc-300 border border-white/[0.08]">LOT #${item.serial}</span>
              ${item.isBlind ? '<span class="px-1.5 py-0.5 rounded font-mono text-[9px] font-bold uppercase bg-violet-500/15 text-violet-300 border border-violet-400/35">Blind</span>' : ''}
              <span class="px-1.5 py-0.5 rounded font-mono text-[9px] font-bold uppercase ${isSold ? 'bg-emerald-400/15 text-emerald-300 border border-emerald-400/35' : 'bg-rose-500/15 text-rose-300 border border-rose-500/30'}">
                ${isSold ? 'SOLD' : 'UNSOLD'}
              </span>
            </div>
            <p class="text-sm font-bold text-zinc-100 truncate mt-1">${escapeHtml(charName)}</p>
            <p class="text-[11px] text-zinc-400 truncate">${escapeHtml(subline)}</p>
          </div>
        </div>

        <div class="text-left sm:text-right shrink-0 ml-auto">
          ${isSold && buyerTeam ? `
            <div class="flex sm:justify-end items-center gap-1.5 flex-wrap">
              <span class="px-2 py-0.5 rounded font-mono text-[10px] font-extrabold ${buyerColor?.badge || 'bg-cyan-400 text-zinc-950'}">${escapeHtml(buyerTeam.name)}</span>
              <span class="text-xs font-semibold text-zinc-200">${escapeHtml(buyerTeam.captainName)}</span>
            </div>
            <p class="font-mono text-sm font-extrabold text-emerald-400 mt-1">${formatRupees(item.soldPriceHalf)}</p>
          ` : `
            <p class="font-mono text-xs font-bold text-zinc-400">${isSold ? 'Sold' : 'Unsold'}</p>
            <p class="text-[11px] text-zinc-500 mt-0.5">${isSold ? formatRupees(item.soldPriceHalf) : 'No bids placed'}</p>
          `}
        </div>
      </div>
    `;
  }).join('');
}

function renderAuctionChatPanel(room, forceScroll = false) {
  if (!room) return;
  const onlinePill = document.getElementById('auctionChatOnlinePill');
  if (onlinePill) {
    const playerCount = (room.players || []).filter(p => !p?.leftRoom).length;
    onlinePill.textContent = `${playerCount} Player${playerCount === 1 ? '' : 's'}`;
  }

  const chatList = document.getElementById('auctionChatMessages');
  if (!chatList) return;

  const chatEntries = (room.logs || [])
    .filter(l => l && l.type === 'chat')
    .slice()
    .sort((a, b) => (a.ts || 0) - (b.ts || 0));

  const sig = `${room.roomId}|${chatEntries.map(getChatEntryKey).join(',')}`;
  if (sig === local.lastRenderedChatSig && !forceScroll) {
    return;
  }

  if (sig !== local.lastRenderedChatSig) {
    local.lastRenderedChatSig = sig;
    if (!chatEntries.length) {
      chatList.innerHTML = `
        <div class="h-full flex flex-col items-center justify-center text-center px-4 text-xs text-zinc-500 space-y-1">
          <p class="font-semibold text-zinc-300">Room chat is ready</p>
          <p>Send a message or tap a quick reaction below to talk with other players.</p>
        </div>
      `;
    } else {
      chatList.innerHTML = chatEntries.map(msg => {
        const isMine = Boolean(currentUser && msg.uid && msg.uid === currentUser.uid);
        const hasTeam = typeof msg.teamIdx === 'number' && msg.teamName;
        const color = hasTeam ? TEAM_COLORS[msg.teamIdx % TEAM_COLORS.length] : null;
        return `
          <div class="flex ${isMine ? 'justify-end' : 'justify-start'}">
            <div class="max-w-[85%] sm:max-w-[75%] rounded-xl px-3.5 py-2.5 border ${isMine ? 'bg-cyan-400/[0.12] border-cyan-400/35 text-zinc-100' : 'bg-[#141820] border-white/[0.08] text-zinc-100'} space-y-1">
              <div class="flex items-center gap-1.5 flex-wrap text-[10px]">
                ${hasTeam ? `<span class="px-1.5 py-0.5 rounded font-mono font-extrabold ${color.badge}">${escapeHtml(msg.teamName)}</span>` : '<span class="px-1.5 py-0.5 rounded font-mono font-bold bg-white/[0.07] text-zinc-300">Spectator</span>'}
                <span class="font-bold ${isMine ? 'text-cyan-300' : 'text-zinc-200'}">${escapeHtml(msg.senderName || 'Player')}</span>
                ${isMine ? '<span class="font-mono uppercase text-[9px] text-cyan-400">(YOU)</span>' : ''}
                <span class="font-mono text-zinc-500 ml-auto">${escapeHtml(msg.time || '')}</span>
              </div>
              <p class="text-xs sm:text-sm text-zinc-100 break-words leading-snug">${escapeHtml(msg.text || '')}</p>
            </div>
          </div>
        `;
      }).join('');
    }
  }

  if (local.auctionTab === 'chat' || forceScroll) {
    chatList.scrollTop = chatList.scrollHeight;
  }
}

async function sendAuctionChatMessage(rawText) {
  if (local.chatInFlight || !local.roomId || !local.roomData || !currentUser) return false;
  const cleanText = String(rawText || '').trim().slice(0, 180);
  if (!cleanText) return false;

  local.chatInFlight = true;
  triggerTapFeedback();
  setBtnBusy('auctionChatSendBtn', true, 'Sending...');
  try {
    const res = await mutateRoom(local.roomId, (room) => {
      if (room.status === 'CLOSED') return { reason: 'room_closed' };
      const myTeam = (room.teams || []).find(t => t.captainUid === currentUser.uid);
      const chatEntry = {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        type: 'chat',
        uid: currentUser.uid,
        senderName: local.playerName || myTeam?.captainName || 'Player',
        teamName: myTeam ? myTeam.name : null,
        teamIdx: myTeam ? myTeam.id : null,
        text: cleanText,
        time: nowTime(),
        ts: Date.now(),
      };
      local.seenChatIds.add(getChatEntryKey(chatEntry));
      return {
        patch: {
          logs: mergeRoomLogs(room.logs, [chatEntry]),
        },
        meta: { sent: true },
      };
    });

    if (res.applied) {
      playTone(580, 0.06, 'sine', 0.06);
      return true;
    }
    return false;
  } catch (err) {
    console.error('[VW] Chat send error:', err);
    showToast('Could not send message. Try again.', 'error');
    return false;
  } finally {
    local.chatInFlight = false;
    setBtnBusy('auctionChatSendBtn', false);
  }
}

window.handleSendChat = async (event) => {
  if (event) event.preventDefault();
  const input = document.getElementById('auctionChatInput');
  if (!input) return;
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  const sent = await sendAuctionChatMessage(text);
  if (!sent && !input.value) {
    input.value = text;
  }
  input.focus();
};

window.sendQuickChat = async (text) => {
  await sendAuctionChatMessage(text);
};

// -------------------------------------------------------------------------
// 11. COUNTDOWN TIMER LOOP & RESOLUTION ENGINE
// -------------------------------------------------------------------------
function clearScheduledAIBid() {
  clearTimeout(local.aiTimeout);
  local.aiTimeout = null;
  local.aiScheduledSig = '';
}

function stopTimerLoop() {
  if (local.timerRAF) {
    cancelAnimationFrame(local.timerRAF);
    local.timerRAF = null;
  }
}

function stopAllAuctionTimers() {
  stopTimerLoop();
  clearScheduledAIBid();
  clearTimeout(local.phaseTimeout);
  local.phaseTimeout = null;
  if (local.auctionWatchdog) {
    clearInterval(local.auctionWatchdog);
    local.auctionWatchdog = null;
  }
  local.phaseSig = '';
  local.phaseAnchorAt = 0;
  local.effectiveTimerEndsAt = 0;
  local.effectiveTransitionEndsAt = 0;
}

function canRunFailoverAction(room, targetTimestampMs) {
  const now = Date.now();
  if (now < (local.failoverCooldownUntil || 0)) return false;
  if (now < (targetTimestampMs || 0)) return false;
  if (isRoomController(room)) return true;
  return (now - targetTimestampMs) >= local.failoverGraceMs;
}

function handleFailoverError(err, context) {
  console.error(`[VW] ${context} error:`, err);
  if (err && err.code === 'permission-denied') {
    local.failoverCooldownUntil = Date.now() + 5000;
    if (!local.permissionErrorNotified) {
      local.permissionErrorNotified = true;
      showToast('Firestore rules blocked guest failover — allow authenticated updates on rooms/{roomId}.', 'error');
    }
  }
  return false;
}

function triggerResultAdvanceRetry() {
  const room = local.roomData;
  if (!room || room.status !== 'AUCTION' || room.auction.phase !== 'RESULT' || room.auction.isPaused) return;
  hostAdvanceToNextLot().catch((err) => handleFailoverError(err, 'Result advance retry')).finally(() => {
    const latest = local.roomData;
    if (latest && latest.status === 'AUCTION' && latest.auction.phase === 'RESULT' && !latest.auction.isPaused) {
      clearTimeout(local.phaseTimeout);
      const retryMs = Date.now() < (local.failoverCooldownUntil || 0) ? 5000 : 500;
      local.phaseTimeout = setTimeout(() => triggerResultAdvanceRetry(), retryMs);
    }
  });
}

function syncPhaseTimingAnchors(room) {
  const auction = room.auction;
  const sig = `${auction.activeSerial}|${auction.phase}|${auction.currentBidHalf}|${auction.highestBidderId}|${auction.timerEndsAt}|${auction.transitionEndsAt}|${Boolean(auction.isPaused)}`;
  if (sig === local.phaseSig) return;

  local.phaseSig = sig;
  local.phaseAnchorAt = Date.now();
  clearTimeout(local.phaseTimeout);
  local.phaseTimeout = null;

  if (auction.isPaused) return;

  if (auction.phase === 'RESULT') {
    const rawDelta = (auction.transitionEndsAt || 0) - local.phaseAnchorAt;
    local.effectiveTransitionEndsAt = (auction.transitionEndsAt && rawDelta >= -60000 && rawDelta <= 3500)
      ? auction.transitionEndsAt
      : local.phaseAnchorAt + 2500;

    const waitMs = Math.max(0, local.effectiveTransitionEndsAt - Date.now()) +
      (isRoomController(room) ? 40 : local.failoverGraceMs);
    local.phaseTimeout = setTimeout(() => triggerResultAdvanceRetry(), waitMs);
  } else if (auction.phase === 'BIDDING') {
    const maxLotMs = (room.rules?.timerSeconds || 10) * 1000;
    const rawDelta = (auction.timerEndsAt || 0) - local.phaseAnchorAt;
    local.effectiveTimerEndsAt = (auction.timerEndsAt && rawDelta >= -60000 && rawDelta <= maxLotMs + 2000)
      ? auction.timerEndsAt
      : local.phaseAnchorAt + maxLotMs;
  }
}

function ensureAuctionWatchdog() {
  if (local.auctionWatchdog) return;
  local.auctionWatchdog = setInterval(() => {
    const room = local.roomData;
    if (!room || room.status !== 'AUCTION') {
      stopAllAuctionTimers();
      return;
    }
    const auction = room.auction;
    if (auction.isPaused || local.hostResolving) return;

    if (auction.phase === 'RESULT') {
      const targetEnd = local.effectiveTransitionEndsAt || auction.transitionEndsAt;
      if (canRunFailoverAction(room, targetEnd)) {
        hostAdvanceToNextLot().catch((err) => handleFailoverError(err, 'Watchdog advance'));
      }
    } else if (auction.phase === 'BIDDING') {
      const targetEnd = local.effectiveTimerEndsAt || auction.timerEndsAt;
      if (canRunFailoverAction(room, targetEnd)) {
        window.hostResolveAuction().catch((err) => handleFailoverError(err, 'Watchdog resolve'));
      } else if (!local.aiTimeout && (room.teams || []).some(t => t.isAI)) {
        scheduleHostAIBid(room);
      }
    }
  }, 1000);
}

function startTimerLoop() {
  stopTimerLoop();
  const timerText = document.getElementById('auctionTimerText');
  const timerBar = document.getElementById('auctionTimerBar');
  let lastNextLabel = '';
  let lastTimerLabel = '';
  let lastDangerState = null;
  let lastBarWidth = '';
  const tick = () => {
    local.timerRAF = null;
    const room = local.roomData;
    if (!room || room.status !== 'AUCTION') return;
    const auction = room.auction;

    if (auction.phase === 'RESULT') {
      const targetTransitionEnd = local.effectiveTransitionEndsAt || auction.transitionEndsAt;
      const remaining = auction.isPaused
        ? auction.pausedRemainingMs
        : Math.max(0, targetTransitionEnd - Date.now());
      const nextLabel = `Next lot starting in ${(remaining / 1000).toFixed(1)}s...`;
      if (nextLabel !== lastNextLabel) {
        lastNextLabel = nextLabel;
        const nextEl = document.getElementById('lotNextCountdownText');
        if (nextEl) nextEl.textContent = nextLabel;
      }

      if (!auction.isPaused && remaining <= 0 && canRunFailoverAction(room, targetTransitionEnd) && !local.hostResolving) {
        hostAdvanceToNextLot().catch((err) => handleFailoverError(err, 'Timer loop advance')).finally(() => {
          setTimeout(() => {
            if (local.roomData?.status === 'AUCTION' && !local.timerRAF) startTimerLoop();
          }, 300);
        });
        return;
      }
      local.timerRAF = requestAnimationFrame(tick);
      return;
    }

    const totalMs = room.rules.timerSeconds * 1000;
    const targetTimerEnd = local.effectiveTimerEndsAt || auction.timerEndsAt;
    const remaining = auction.isPaused
      ? auction.pausedRemainingMs
      : Math.max(0, targetTimerEnd - Date.now());

    const timerLabel = `${(remaining / 1000).toFixed(1)}s`;
    const isDanger = remaining <= 3000;
    if (timerText && timerLabel !== lastTimerLabel) {
      lastTimerLabel = timerLabel;
      timerText.textContent = timerLabel;
    }
    if (isDanger !== lastDangerState) {
      lastDangerState = isDanger;
      if (timerText) {
        timerText.classList.toggle('text-rose-400', isDanger);
        timerText.classList.toggle('text-cyan-300', !isDanger);
      }
      if (timerBar) {
        timerBar.classList.toggle('bg-rose-500', isDanger);
        timerBar.classList.toggle('bg-cyan-400', !isDanger);
      }
    }
    if (timerBar) {
      const widthPct = `${Math.min(100, (remaining / totalMs) * 100).toFixed(1)}%`;
      if (widthPct !== lastBarWidth) {
        lastBarWidth = widthPct;
        timerBar.style.width = widthPct;
      }
    }

    const wholeSec = Math.ceil(remaining / 1000);
    if (!auction.isPaused && wholeSec <= 3 && wholeSec > 0 && wholeSec !== local.lastWholeSecond) {
      local.lastWholeSecond = wholeSec;
      playTone(880, 0.08, 'sine', 0.1);
    }

    if (!auction.isPaused && remaining <= 0 && canRunFailoverAction(room, targetTimerEnd) && !local.hostResolving) {
      window.hostResolveAuction().catch((err) => handleFailoverError(err, 'Timer loop resolve')).finally(() => {
        setTimeout(() => {
          if (local.roomData?.status === 'AUCTION' && !local.timerRAF) startTimerLoop();
        }, 300);
      });
      return;
    }

    local.timerRAF = requestAnimationFrame(tick);
  };
  local.timerRAF = requestAnimationFrame(tick);
}

function resumeLiveAuctionLoopIfNeeded() {
  const room = local.roomData;
  if (!room || room.status !== 'AUCTION' || room.auction?.isPaused) return;
  syncPhaseTimingAnchors(room);
  startTimerLoop();
  ensureAuctionWatchdog();
  if (room.auction.phase === 'BIDDING') {
    scheduleHostAIBid(room);
  }
}

window.addEventListener('online', resumeLiveAuctionLoopIfNeeded);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) resumeLiveAuctionLoopIfNeeded();
});

function isLotBiddingOpen(room, expectedSerial) {
  if (!room || room.status !== 'AUCTION') return false;
  if (room.auction.phase !== 'BIDDING' || room.auction.isPaused) return false;
  if (room.auction.activeSerial !== expectedSerial) return false;
  const item = (room.pool || []).find(p => p.serial === expectedSerial);
  return Boolean(item && item.status === 'ACTIVE');
}

function findDraftedTeamForLot(room, item) {
  return (room.teams || []).find(t =>
    (t.roster || []).some(r => r.serial === item.serial || r.char?.id === item.char?.id)
  );
}

function getMinRequiredBidHalf(room) {
  const auction = room?.auction || {};
  const stepHalf = room?.rules?.bidStepHalf || 1;
  const hasBid = (auction.currentBidHalf || 0) > 0 && auction.highestBidderId !== null;
  return hasBid ? auction.currentBidHalf + stepHalf : stepHalf;
}

function applyAutoPasses(room) {
  if (!room || room.status !== 'AUCTION' || !room.auction || room.auction.phase !== 'BIDDING') {
    return { room, autoPassLogs: [] };
  }
  const squadSize = room.rules?.squadSize || 4;
  const minRequiredHalf = getMinRequiredBidHalf(room);
  const hasBid = (room.auction.currentBidHalf || 0) > 0 && room.auction.highestBidderId !== null;
  const passed = new Set(room.auction.passedTeamIds || []);
  const autoPassedTeams = [];

  for (const t of (room.teams || [])) {
    if (hasBid && t.id === room.auction.highestBidderId) continue;
    if (passed.has(t.id)) continue;
    const isFull = (t.roster?.length || 0) >= squadSize;
    const cannotAfford = (t.budgetHalf || 0) < minRequiredHalf;
    if (isFull || cannotAfford) {
      passed.add(t.id);
      autoPassedTeams.push({
        team: t,
        reason: isFull ? 'squad full' : 'insufficient budget',
      });
    }
  }

  if (!autoPassedTeams.length) {
    return { room, autoPassLogs: [] };
  }

  const autoPassLogs = [{
    text: `⏭️ Auto-passed (${autoPassedTeams.map(x => `${x.team.name}: ${x.reason}`).join(', ')})`,
    type: 'info',
    time: nowTime(),
  }];

  return {
    room: {
      ...room,
      auction: {
        ...room.auction,
        passedTeamIds: Array.from(passed),
      },
    },
    autoPassLogs,
  };
}

function shouldAutoResolveFromPasses(room) {
  if (!room || room.status !== 'AUCTION' || room.auction.phase !== 'BIDDING' || room.auction.isPaused) {
    return false;
  }
  const passedSet = new Set(room.auction.passedTeamIds || []);
  const minRequiredHalf = getMinRequiredBidHalf(room);
  const hasBid = room.auction.currentBidHalf > 0 && room.auction.highestBidderId !== null;
  const remainingContenders = (room.teams || []).filter(t => {
    if (t.roster.length >= room.rules.squadSize) return false;
    if ((t.budgetHalf || 0) < minRequiredHalf) return false;
    if (hasBid && t.id === room.auction.highestBidderId) return false;
    return !passedSet.has(t.id);
  });
  return remainingContenders.length === 0;
}

function buildLotResolutionResult(room, expectedSerial, prependLogs = []) {
  const activeIdx = room.pool.findIndex(p => p.serial === expectedSerial);
  if (activeIdx === -1) return { reason: 'missing_lot' };
  const item = room.pool[activeIdx];

  // Defense-in-depth: never add a character/serial that already appears in any team's roster
  const existingOwner = findDraftedTeamForLot(room, item);
  if (existingOwner) {
    const fixedPool = room.pool.map((p, i) =>
      i === activeIdx
        ? { ...p, status: 'SOLD', soldToTeamId: existingOwner.id, soldPriceHalf: p.soldPriceHalf || 0 }
        : p
    );
    return {
      patch: {
        pool: fixedPool,
        auction: {
          ...room.auction,
          phase: 'RESULT',
          transitionEndsAt: Date.now() + 2500,
          lastResult: {
            sold: true,
            isBlind: Boolean(item.isBlind),
            char: item.char,
            teamName: `${existingOwner.name} (${existingOwner.captainName})`,
            priceHalf: item.soldPriceHalf || 0,
          },
        },
      },
      meta: { sold: true, resolved: true },
    };
  }

  const hasBid = room.auction.currentBidHalf > 0 && room.auction.highestBidderId !== null;
  const winnerTeam = hasBid ? room.teams.find(t => t.id === room.auction.highestBidderId) : null;
  const canDraft = Boolean(winnerTeam && winnerTeam.roster.length < room.rules.squadSize);
  const sold = hasBid && canDraft;
  const winnerTeamId = sold ? winnerTeam.id : null;
  const priceHalf = sold ? room.auction.currentBidHalf : 0;

  const updatedPool = room.pool.map((p, i) =>
    i === activeIdx
      ? { ...p, status: sold ? 'SOLD' : 'UNSOLD', soldToTeamId: winnerTeamId, soldPriceHalf: priceHalf }
      : p
  );

  let winnerTeamName = '';
  const updatedTeams = room.teams.map(t => {
    if (sold && t.id === winnerTeamId) {
      winnerTeamName = `${t.name} (${t.captainName})`;
      return {
        ...t,
        budgetHalf: Math.max(0, t.budgetHalf - priceHalf),
        roster: [...t.roster, { char: item.char, priceHalf, serial: item.serial }],
      };
    }
    return t;
  });

  const logMsg = sold
    ? (item.isBlind
      ? `👁️ SOLD! Blind Lot #${item.serial} revealed — ${item.char.name} (${item.char.ovr} OVR) drafted by ${winnerTeamName} for ${formatRupees(priceHalf)}`
      : `🔨 SOLD! ${item.char.name} drafted by ${winnerTeamName} for ${formatRupees(priceHalf)}`)
    : (item.isBlind
      ? `🕶️ UNSOLD BLIND LOT #${item.serial}: Mystery Character received no bids (excluded from auto-fill).`
      : `💨 UNSOLD: ${item.char.name} received no bids.`);

  return {
    patch: {
      teams: updatedTeams,
      pool: updatedPool,
      auction: {
        ...room.auction,
        phase: 'RESULT',
        transitionEndsAt: Date.now() + 2500,
        lastResult: {
          sold,
          isBlind: Boolean(item.isBlind),
          char: item.char,
          teamName: winnerTeamName,
          priceHalf,
        },
      },
      logs: mergeRoomLogs(room.logs, [{ text: logMsg, type: 'info', time: nowTime() }, ...prependLogs]),
    },
    meta: { sold, resolved: true, timerSeconds: room.rules.timerSeconds },
  };
}

window.placeHumanBid = async (steps = 1) => {
  if (local.bidInFlight || local.passInFlight) return;
  const snapshot = local.roomData;
  if (!snapshot || snapshot.status !== 'AUCTION' || snapshot.auction.phase !== 'BIDDING' || snapshot.auction.isPaused) return;
  const myTeamSnap = snapshot.teams.find(t => t.captainUid === currentUser.uid);
  if (!myTeamSnap) return;
  if (myTeamSnap.roster.length >= snapshot.rules.squadSize) return;
  if (snapshot.auction.highestBidderId === myTeamSnap.id) return;

  const expectedSerial = snapshot.auction.activeSerial;
  const expectedBidHalf = snapshot.auction.currentBidHalf || 0;
  const stepHalf = snapshot.rules.bidStepHalf;
  const desiredBidHalf = expectedBidHalf + stepHalf * steps;
  if (myTeamSnap.budgetHalf < desiredBidHalf) {
    showToast('Insufficient budget for that bid!', 'error');
    return;
  }

  local.bidInFlight = true;
  triggerTapFeedback();
  const b1 = document.getElementById('bidStep1Btn');
  const b2 = document.getElementById('bidStep2Btn');
  const pBtn = document.getElementById('passLotBtn');
  const activeBtn = steps === 2 ? b2 : b1;
  if (b1) b1.disabled = true;
  if (b2) b2.disabled = true;
  if (pBtn) pBtn.disabled = true;
  if (activeBtn) activeBtn.textContent = 'Bidding...';
  const bidAmtEl = document.getElementById('currentBidAmount');
  const leaderTextEl = document.getElementById('currentLeaderText');
  if (bidAmtEl) bidAmtEl.textContent = formatRupees(desiredBidHalf);
  if (leaderTextEl) leaderTextEl.textContent = `${myTeamSnap.name} (${myTeamSnap.captainName})`;

  try {
    const res = await mutateRoom(local.roomId, (room) => {
      if (!isLotBiddingOpen(room, expectedSerial)) return { reason: 'lot_closed' };
      const myTeam = room.teams.find(t => t.captainUid === currentUser.uid);
      if (!myTeam || myTeam.roster.length >= room.rules.squadSize) return { reason: 'squad_full' };
      if (room.auction.highestBidderId === myTeam.id) return { reason: 'already_leading' };
      if ((room.auction.passedTeamIds || []).includes(myTeam.id)) return { reason: 'already_passed' };
      if ((room.auction.currentBidHalf || 0) !== expectedBidHalf) return { reason: 'stale_bid' };
      if (myTeam.budgetHalf < desiredBidHalf) return { reason: 'insufficient_budget' };

      const timerEndsAt = Date.now() + room.rules.timerSeconds * 1000;
      const bidLog = { text: `💰 ${myTeam.name} (${myTeam.captainName}) bid ${formatRupees(desiredBidHalf)}`, type: 'bid', time: nowTime() };
      const updatedRoom = {
        ...room,
        auction: {
          ...room.auction,
          currentBidHalf: desiredBidHalf,
          highestBidderId: myTeam.id,
          timerEndsAt,
        },
      };

      const autoPassRes = applyAutoPasses(updatedRoom);
      const bidEvents = [...autoPassRes.autoPassLogs, bidLog];

      if (shouldAutoResolveFromPasses(autoPassRes.room)) {
        return buildLotResolutionResult(autoPassRes.room, expectedSerial, bidEvents);
      }

      return {
        patch: {
          auction: autoPassRes.room.auction,
          logs: mergeRoomLogs(room.logs, bidEvents),
        },
        meta: { timerSeconds: room.rules.timerSeconds, resolved: false },
      };
    });

    if (res.applied) {
      if (res.data.resolved) {
        clearScheduledAIBid();
        playTone(res.data.sold ? 880 : 320, 0.22, 'triangle', 0.14);
      } else {
        playTone(740, 0.1, 'triangle', 0.14);
      }
      local.lastWholeSecond = res.data.timerSeconds;
    } else if (res.reason === 'stale_bid') {
      showToast('Another bid landed first — bid updated!', 'info');
    }
  } finally {
    local.bidInFlight = false;
    if (local.roomData && local.roomData.status === 'AUCTION') {
      renderAuction(local.roomData);
    }
  }
};

window.passCurrentLot = async () => {
  if (local.passInFlight || local.bidInFlight) return;
  const snapshot = local.roomData;
  if (!snapshot || snapshot.status !== 'AUCTION' || snapshot.auction.phase !== 'BIDDING' || snapshot.auction.isPaused) return;
  const expectedSerial = snapshot.auction.activeSerial;

  local.passInFlight = true;
  triggerTapFeedback();
  const b1 = document.getElementById('bidStep1Btn');
  const b2 = document.getElementById('bidStep2Btn');
  const pBtn = document.getElementById('passLotBtn');
  if (b1) b1.disabled = true;
  if (b2) b2.disabled = true;
  if (pBtn) {
    pBtn.disabled = true;
    pBtn.textContent = 'Passing...';
  }

  try {
    const res = await mutateRoom(local.roomId, (room) => {
      if (!isLotBiddingOpen(room, expectedSerial)) return { reason: 'lot_closed' };
      const myTeam = room.teams.find(t => t.captainUid === currentUser.uid);
      if (!myTeam || room.auction.highestBidderId === myTeam.id) return { reason: 'cannot_pass' };
      const passed = new Set(room.auction.passedTeamIds || []);
      if (passed.has(myTeam.id)) return { reason: 'already_passed' };
      passed.add(myTeam.id);

      const passLog = { text: `⏭️ ${myTeam.name} passed on this lot`, type: 'info', time: nowTime() };
      const updatedRoom = {
        ...room,
        auction: {
          ...room.auction,
          passedTeamIds: Array.from(passed),
        },
      };

      const autoPassRes = applyAutoPasses(updatedRoom);
      const passEvents = [...autoPassRes.autoPassLogs, passLog];

      if (shouldAutoResolveFromPasses(autoPassRes.room)) {
        return buildLotResolutionResult(autoPassRes.room, expectedSerial, passEvents);
      }

      return {
        patch: {
          auction: autoPassRes.room.auction,
          logs: mergeRoomLogs(room.logs, passEvents),
        },
        meta: { resolved: false },
      };
    });

    if (res.applied && res.data?.resolved) {
      clearScheduledAIBid();
      playTone(res.data.sold ? 880 : 320, 0.22, 'triangle', 0.14);
    }
  } finally {
    local.passInFlight = false;
    if (local.roomData && local.roomData.status === 'AUCTION') {
      renderAuction(local.roomData);
    }
  }
};

function scheduleHostAIBid(room) {
  if (!room || room.status !== 'AUCTION' || room.auction.phase !== 'BIDDING' || room.auction.isPaused) {
    clearScheduledAIBid();
    return;
  }
  if (!(room.teams || []).some(t => t.isAI)) {
    clearScheduledAIBid();
    return;
  }

  const expectedSerial = room.auction.activeSerial;
  const expectedBidHalf = room.auction.currentBidHalf || 0;
  const passedKey = (room.auction.passedTeamIds || []).join(',');
  const aiSig = `${expectedSerial}|${expectedBidHalf}|${passedKey}`;
  if (local.aiTimeout && local.aiScheduledSig === aiSig) {
    return;
  }

  clearScheduledAIBid();
  local.aiScheduledSig = aiSig;

  const isController = isRoomController(room);
  const timerMs = (room.rules?.timerSeconds || 10) * 1000;
  const fallbackBase = Math.min(3200, Math.max(2200, Math.round(timerMs * 0.45)));
  const delay = isController
    ? 1300 + Math.floor(Math.random() * 1400)
    : fallbackBase + Math.floor(Math.random() * 1000);

  local.aiTimeout = setTimeout(async () => {
    local.aiTimeout = null;
    local.aiScheduledSig = '';
    try {
      const res = await mutateRoom(local.roomId, (latest) => {
        if (!isLotBiddingOpen(latest, expectedSerial)) return { reason: 'lot_closed' };
        const effectiveEnd = Math.max(latest.auction.timerEndsAt || 0, local.effectiveTimerEndsAt || 0);
        if (Date.now() >= effectiveEnd) return { reason: 'timer_expired' };
        if ((latest.auction.currentBidHalf || 0) !== expectedBidHalf) return { reason: 'stale_bid' };
        const activeItem = latest.pool.find(p => p.serial === expectedSerial);
        if (!activeItem) return { reason: 'missing_lot' };

        const stepHalf = latest.rules.bidStepHalf;
        const nextBidHalf = expectedBidHalf > 0 ? expectedBidHalf + stepHalf : stepHalf;

        // Do not peek at blind lot stats while bidding; gamble on opening blind bids ~50% of the time
        const isBlindLot = Boolean(activeItem.isBlind);
        const skipBlindOpening = isBlindLot && expectedBidHalf === 0 && Math.random() < 0.5;
        const charOvr = isBlindLot ? 80 : activeItem.char.ovr;
        const maxWillingHalf = Math.max(
          stepHalf,
          Math.round(((charOvr - 68) / 32) * latest.rules.budgetHalf * 0.52)
        );

        const eligibleBots = skipBlindOpening ? [] : latest.teams.filter(t => {
          if (!t.isAI) return false;
          if (t.roster.length >= latest.rules.squadSize) return false;
          if (latest.auction.highestBidderId === t.id) return false;
          if ((latest.auction.passedTeamIds || []).includes(t.id)) return false;
          if (t.budgetHalf < nextBidHalf) return false;
          return nextBidHalf <= Math.min(t.budgetHalf, maxWillingHalf);
        });

        if (!eligibleBots.length) {
          const passed = new Set(latest.auction.passedTeamIds || []);
          const newlyPassingBots = latest.teams.filter(t =>
            t.isAI &&
            t.roster.length < latest.rules.squadSize &&
            latest.auction.highestBidderId !== t.id &&
            !passed.has(t.id)
          );
          if (!newlyPassingBots.length) return { reason: 'no_eligible_bots' };

          newlyPassingBots.forEach(b => passed.add(b.id));
          const passNames = newlyPassingBots.map(b => b.name).join(', ');
          const aiPassLog = { text: `⏭️ ${passNames} passed on this lot`, type: 'info', time: nowTime() };
          const updatedRoom = {
            ...latest,
            auction: {
              ...latest.auction,
              passedTeamIds: Array.from(passed),
            },
          };

          const autoPassRes = applyAutoPasses(updatedRoom);
          const passEvents = [...autoPassRes.autoPassLogs, aiPassLog];

          if (shouldAutoResolveFromPasses(autoPassRes.room)) {
            return buildLotResolutionResult(autoPassRes.room, expectedSerial, passEvents);
          }

          return {
            patch: {
              auction: autoPassRes.room.auction,
              logs: mergeRoomLogs(latest.logs, passEvents),
            },
            meta: { resolved: false, aiPassed: true, timerSeconds: latest.rules.timerSeconds },
          };
        }

        const bot = eligibleBots[Math.floor(Math.random() * eligibleBots.length)];
        const timerEndsAt = Date.now() + latest.rules.timerSeconds * 1000;
        const botBidLog = { text: `🤖 ${bot.name} (${bot.captainName}) bid ${formatRupees(nextBidHalf)}`, type: 'bid', time: nowTime() };
        const updatedRoom = {
          ...latest,
          auction: {
            ...latest.auction,
            currentBidHalf: nextBidHalf,
            highestBidderId: bot.id,
            timerEndsAt,
          },
        };

        const autoPassRes = applyAutoPasses(updatedRoom);
        const bidEvents = [...autoPassRes.autoPassLogs, botBidLog];

        if (shouldAutoResolveFromPasses(autoPassRes.room)) {
          return buildLotResolutionResult(autoPassRes.room, expectedSerial, bidEvents);
        }

        return {
          patch: {
            auction: autoPassRes.room.auction,
            logs: mergeRoomLogs(latest.logs, bidEvents),
          },
          meta: { timerSeconds: latest.rules.timerSeconds, resolved: false },
        };
      });

      if (res.applied) {
        if (res.data?.resolved) {
          playTone(res.data.sold ? 880 : 320, 0.22, 'triangle', 0.14);
        } else if (!res.data?.aiPassed) {
          playTone(660, 0.09, 'sine', 0.1);
          local.lastWholeSecond = res.data.timerSeconds;
        }
      }
    } catch (err) {
      if (!local.roomId || local.exitInFlight || local.roomData?.status === 'CLOSED') return;
      console.error('[VW] AI bid scheduler error:', err);
    }
  }, delay);
}

window.hostResolveAuction = async () => {
  if (!local.roomData || local.hostResolving) return false;
  const snap = local.roomData;
  if (snap.auction.activeSerial === null || snap.auction.phase !== 'BIDDING' || snap.auction.isPaused) return false;
  const targetTimerEnd = local.effectiveTimerEndsAt || snap.auction.timerEndsAt;
  if (!canRunFailoverAction(snap, targetTimerEnd) && !shouldAutoResolveFromPasses(snap)) return false;

  local.hostResolving = true;
  clearScheduledAIBid();

  try {
    const expectedSerial = snap.auction.activeSerial;
    const res = await mutateRoom(local.roomId, (room) => {
      if (!isLotBiddingOpen(room, expectedSerial)) return { reason: 'lot_closed' };
      const now = Date.now();
      const maxLotMs = (room.rules?.timerSeconds || 10) * 1000;
      const elapsedLocal = local.phaseAnchorAt ? (now - local.phaseAnchorAt) : 0;
      const skewSafeReady = (room.auction.timerEndsAt - now) > (maxLotMs + 2000) &&
        elapsedLocal >= (maxLotMs + (isRoomController(room) ? 0 : local.failoverGraceMs));
      if (now < room.auction.timerEndsAt && !skewSafeReady && !shouldAutoResolveFromPasses(room)) {
        return { reason: 'timer_extended' };
      }
      return buildLotResolutionResult(room, expectedSerial);
    });

    if (res.applied) {
      playTone(res.data.sold ? 880 : 320, 0.22, 'triangle', 0.14);
    }
    return res.applied;
  } finally {
    local.hostResolving = false;
  }
};

function assignRandomUnsoldToIncompleteTeams(room) {
  const squadSize = room.rules.squadSize;
  const incomplete = room.teams.filter(t => t.roster.length < squadSize);
  if (!incomplete.length) return null;

  const draftedSerials = new Set();
  const draftedCharIds = new Set();
  for (const t of room.teams) {
    for (const r of (t.roster || [])) {
      if (r.serial !== undefined) draftedSerials.add(r.serial);
      if (r.char?.id) draftedCharIds.add(r.char.id);
    }
  }

  // Exclude unsold blind lots from automatic random squad completion
  const unsoldPoolItems = room.pool.filter(
    p => p.status === 'UNSOLD' && !p.isBlind && !draftedSerials.has(p.serial) && !draftedCharIds.has(p.char?.id)
  );
  if (!unsoldPoolItems.length) return null;

  const shuffledUnsold = cryptoShuffle(unsoldPoolItems);
  const teamOrder = cryptoShuffle(incomplete.map(t => t.id));
  const workingCounts = new Map(room.teams.map(t => [t.id, t.roster.length]));
  const assignedByTeamId = new Map();
  const poolAssignments = new Map();

  let cursor = 0;
  let progress = true;
  while (progress && cursor < shuffledUnsold.length) {
    progress = false;
    for (const teamId of teamOrder) {
      if (cursor >= shuffledUnsold.length) break;
      const count = workingCounts.get(teamId) || 0;
      if (count < squadSize) {
        const lot = shuffledUnsold[cursor++];
        workingCounts.set(teamId, count + 1);
        if (!assignedByTeamId.has(teamId)) assignedByTeamId.set(teamId, []);
        assignedByTeamId.get(teamId).push(lot);
        poolAssignments.set(lot.serial, teamId);
        progress = true;
      }
    }
  }

  if (!poolAssignments.size) return null;

  const updatedTeams = room.teams.map(t => {
    const extras = assignedByTeamId.get(t.id);
    if (!extras || !extras.length) return t;
    return {
      ...t,
      roster: [
        ...t.roster,
        ...extras.map(lot => ({
          char: lot.char,
          priceHalf: 0,
          serial: lot.serial,
          autoAssigned: true,
        })),
      ],
    };
  });

  const updatedPool = room.pool.map(p => {
    const assignedTeamId = poolAssignments.get(p.serial);
    if (assignedTeamId === undefined) return p;
    return {
      ...p,
      status: 'SOLD',
      soldToTeamId: assignedTeamId,
      soldPriceHalf: 0,
      autoAssigned: true,
    };
  });

  const autoLogs = [];
  for (const t of updatedTeams) {
    const extras = assignedByTeamId.get(t.id);
    if (!extras || !extras.length) continue;
    const names = extras.map(lot => `${lot.char.name} (${lot.char.ovr} OVR)`).join(', ');
    autoLogs.push({
      text: `🎲 Random unsold fill for ${t.name} (${t.captainName}): ${names}`,
      type: 'info',
      time: nowTime(),
    });
  }

  return { updatedTeams, updatedPool, autoLogs };
}

async function hostAdvanceToNextLot() {
  if (!local.roomData || local.hostResolving) return false;
  const snap = local.roomData;
  if (snap.status !== 'AUCTION' || snap.auction.phase !== 'RESULT' || snap.auction.isPaused) return false;
  const targetTransitionEnd = local.effectiveTransitionEndsAt || snap.auction.transitionEndsAt;
  if (!canRunFailoverAction(snap, targetTransitionEnd)) return false;

  local.hostResolving = true;
  try {
    const expectedSerial = snap.auction.activeSerial;
    const res = await mutateRoom(local.roomId, (room) => {
      if (room.status !== 'AUCTION' || room.auction.phase !== 'RESULT' || room.auction.isPaused) {
        return { reason: 'not_result' };
      }
      if (room.auction.activeSerial !== expectedSerial) {
        return { reason: 'serial_mismatch' };
      }
      const now = Date.now();
      const elapsedLocal = local.phaseAnchorAt ? (now - local.phaseAnchorAt) : 0;
      const skewSafeReady = (room.auction.transitionEndsAt - now) > 3500 &&
        elapsedLocal >= (2500 + (isRoomController(room) ? 0 : local.failoverGraceMs));
      if (now < room.auction.transitionEndsAt && !skewSafeReady) {
        return { reason: 'transition_not_done' };
      }

      const allSquadsFull = room.teams.every(t => t.roster.length >= room.rules.squadSize);
      const nextHiddenIdx = room.pool.findIndex(p => p.status === 'HIDDEN');

      if (allSquadsFull || nextHiddenIdx === -1) {
        const fillResult = (!allSquadsFull && nextHiddenIdx === -1)
          ? assignRandomUnsoldToIncompleteTeams(room)
          : null;
        const logs = mergeRoomLogs(room.logs, [
          { text: '🏁 Auction complete! Calculating Multiverse Battle Verdict...', type: 'info', time: nowTime() },
          ...(fillResult ? fillResult.autoLogs : []),
        ]);

        if (isRoomController(room)) {
          return {
            patch: {
              status: 'VERDICT',
              ...(fillResult ? { teams: fillResult.updatedTeams, pool: fillResult.updatedPool } : {}),
              logs,
            },
            meta: { timerSeconds: room.rules.timerSeconds },
          };
        }

        // Guest failover path: firestore.rules requires status to remain 'AUCTION' for non-host updates
        return {
          patch: {
            ...(fillResult ? { teams: fillResult.updatedTeams, pool: fillResult.updatedPool } : {}),
            auction: {
              ...room.auction,
              phase: 'VERDICT_READY',
              isPaused: false,
              transitionEndsAt: 0,
            },
            logs,
          },
          meta: { timerSeconds: room.rules.timerSeconds },
        };
      }

      const nextItem = room.pool[nextHiddenIdx];
      const updatedPool = room.pool.map((p, idx) =>
        idx === nextHiddenIdx ? { ...p, status: 'ACTIVE' } : p
      );
      const timerEndsAt = Date.now() + room.rules.timerSeconds * 1000;
      const nextAuction = {
        activeSerial: nextItem.serial,
        phase: 'BIDDING',
        currentBidHalf: 0,
        highestBidderId: null,
        passedTeamIds: [],
        timerEndsAt,
        transitionEndsAt: 0,
        isPaused: false,
        pausedRemainingMs: 0,
        lastResult: null,
      };
      const openLotLog = {
        text: nextItem.isBlind
          ? `🕶️ Lot #${nextItem.serial}: MYSTERY BLIND LOT (Hidden until sold!)`
          : `🎲 Lot #${nextItem.serial} revealed: ${nextItem.char.name} (${nextItem.char.ovr} OVR)`,
        type: 'info',
        time: nowTime(),
      };
      const nextRoom = { ...room, pool: updatedPool, auction: nextAuction };
      const autoPassRes = applyAutoPasses(nextRoom);
      const openEvents = [...autoPassRes.autoPassLogs, openLotLog];

      if (shouldAutoResolveFromPasses(autoPassRes.room)) {
        const resolvedRes = buildLotResolutionResult(autoPassRes.room, nextItem.serial, openEvents);
        if (resolvedRes.patch) {
          return {
            patch: resolvedRes.patch,
            meta: { timerSeconds: room.rules.timerSeconds },
          };
        }
      }

      return {
        patch: {
          pool: updatedPool,
          auction: autoPassRes.room.auction,
          logs: mergeRoomLogs(room.logs, openEvents),
        },
        meta: { timerSeconds: room.rules.timerSeconds },
      };
    });

    if (res.applied) {
      local.lastWholeSecond = res.data.timerSeconds;
    } else {
      console.warn('[VW] hostAdvanceToNextLot skipped:', res.reason);
    }
    return res.applied;
  } finally {
    local.hostResolving = false;
  }
}

// -------------------------------------------------------------------------
// 12. HOST PAUSE / RESUME & SKIP TO END CONTROLS
// -------------------------------------------------------------------------
window.hostTogglePause = async () => {
  if (!isHost() || !local.roomData || local.roomData.status !== 'AUCTION') return;
  triggerTapFeedback();
  setBtnBusy('hostPauseResumeBtn', true, 'Updating...');
  try {
    const auction = local.roomData.auction;
    if (!auction.isPaused) {
      const targetEnd = auction.phase === 'RESULT' ? auction.transitionEndsAt : auction.timerEndsAt;
      const rem = Math.max(500, targetEnd - Date.now());
      await patchRoom(local.roomId, {
        auction: { ...auction, isPaused: true, pausedRemainingMs: rem },
        logs: mergeRoomLogs(local.roomData.logs, [{ text: '⏸ Host paused the auction.', type: 'info', time: nowTime() }]),
      });
    } else {
      const rem = auction.pausedRemainingMs || local.roomData.rules.timerSeconds * 1000;
      const updatedAuction = {
        ...auction,
        isPaused: false,
        pausedRemainingMs: 0,
        timerEndsAt: auction.phase === 'BIDDING' ? Date.now() + rem : auction.timerEndsAt,
        transitionEndsAt: auction.phase === 'RESULT' ? Date.now() + rem : auction.transitionEndsAt,
      };
      await patchRoom(local.roomId, {
        auction: updatedAuction,
        logs: mergeRoomLogs(local.roomData.logs, [{ text: '▶ Host resumed the auction.', type: 'info', time: nowTime() }]),
      });
    }
  } finally {
    setBtnBusy('hostPauseResumeBtn', false);
    if (local.roomData && local.roomData.status === 'AUCTION') {
      renderAuction(local.roomData);
    }
  }
};

window.openSkipToEndModal = () => {
  if (!isHost() || !local.roomData) return;
  const room = local.roomData;
  const summary = document.getElementById('skipModalSquadSummary');
  summary.innerHTML = room.teams.map(t => `
    <div class="flex items-center justify-between py-0.5">
      <span class="font-semibold text-zinc-200">${escapeHtml(t.name)} (${escapeHtml(t.captainName)})</span>
      <span class="font-mono font-bold ${t.roster.length >= room.rules.squadSize ? 'text-emerald-400' : 'text-amber-300'}">
        ${t.roster.length} / ${room.rules.squadSize} Drafted
      </span>
    </div>
  `).join('');
  document.getElementById('skipToEndModal').classList.remove('hidden');
};

window.closeSkipToEndModal = () => {
  document.getElementById('skipToEndModal').classList.add('hidden');
};

window.confirmSkipToEnd = async () => {
  closeSkipToEndModal();
  if (!isHost() || !local.roomData) return;
  await patchRoom(local.roomId, {
    status: 'VERDICT',
    logs: mergeRoomLogs(local.roomData.logs, [{ text: '⏭ Host ended the auction early and proceeded to Battle Verdict.', type: 'info', time: nowTime() }]),
  });
};

// -------------------------------------------------------------------------
// 13. POST-DRAFT BATTLE VERDICT & ANALYTICS
// -------------------------------------------------------------------------
function renderVerdict(room) {
  if (isHost() && room.status !== 'VERDICT') {
    patchRoom(local.roomId, { status: 'VERDICT' }).catch(() => {});
  }
  const scoredTeams = room.teams.map((t, idx) => {
    const totals = { str: 0, spd: 0, iq: 0, ver: 0, dur: 0 };
    let ovrSum = 0;
    let spentHalf = 0;
    for (const item of t.roster) {
      ovrSum += item.char.ovr;
      spentHalf += item.priceHalf;
      totals.str += item.char.stats.str;
      totals.spd += item.char.stats.spd;
      totals.iq += item.char.stats.iq;
      totals.ver += item.char.stats.ver;
      totals.dur += item.char.stats.dur;
    }
    // Synergy bonus if squad has at least 2 members with high IQ + Versatility
    const synergyBonus = t.roster.length >= 2 ? Math.round((totals.iq + totals.ver) / (t.roster.length * 14)) : 0;
    const totalPower = ovrSum + synergyBonus;
    return { ...t, origIdx: idx, totals, ovrSum, synergyBonus, totalPower, spentHalf };
  }).sort((a, b) => b.totalPower - a.totalPower);

  const champ = scoredTeams[0];
  const champOwnerName = champ.captainName || champ.name;
  document.getElementById('verdictWinnerTitle').textContent = `${champOwnerName.toUpperCase()} WINS THE WAR!`;
  document.getElementById('verdictWinnerSubtitle').textContent =
    `${champ.name} • Composite Battle Power: ${champ.totalPower} PTS (${champ.ovrSum} Base OVR + ${champ.synergyBonus} Synergy)`;

  // Find Tournament MVP (highest OVR drafted) & Best Value Steal (highest OVR per rupee)
  const allDrafted = scoredTeams.flatMap(t =>
    t.roster.map(r => ({ ...r, teamName: t.name, captainName: t.captainName }))
  );
  const mvp = [...allDrafted].sort((a, b) => b.char.ovr - a.char.ovr)[0];
  const paidDrafted = allDrafted.filter(r => !r.autoAssigned && r.priceHalf > 0);
  const stealPool = paidDrafted.length ? paidDrafted : allDrafted;
  const steal = [...stealPool].sort((a, b) => (b.char.ovr / Math.max(1, b.priceHalf)) - (a.char.ovr / Math.max(1, a.priceHalf)))[0];

  const mvpCard = document.getElementById('verdictMvpCard');
  if (mvp) {
    mvpCard.innerHTML = `
      ${renderCharacterAvatarHTML(mvp.char, 'w-14 h-14 !rounded-xl', 'text-base')}
      <div>
        <span class="inline-flex items-center gap-1 font-mono text-[10px] font-bold uppercase tracking-[0.14em] text-cyan-400">${vwIcon('star', 'w-3 h-3')} Tournament MVP</span>
        <h4 class="font-display text-2xl text-zinc-50 leading-tight mt-0.5">${escapeHtml(mvp.char.name)} (${Number(mvp.char.ovr) || 0} OVR)</h4>
        <p class="text-xs text-zinc-400 mt-0.5">Drafted by <strong class="text-zinc-200">${escapeHtml(mvp.teamName)}</strong> for <span class="font-mono text-zinc-200">${formatRupees(mvp.priceHalf)}</span></p>
      </div>
    `;
  } else {
    mvpCard.innerHTML = `<p class="text-xs text-zinc-400">No characters were drafted in this match.</p>`;
  }

  const stealCard = document.getElementById('verdictStealCard');
  if (steal) {
    stealCard.innerHTML = `
      ${renderCharacterAvatarHTML(steal.char, 'w-14 h-14 !rounded-xl', 'text-base')}
      <div>
        <span class="inline-flex items-center gap-1 font-mono text-[10px] font-bold uppercase tracking-[0.14em] text-emerald-400">${vwIcon('diamond', 'w-3 h-3')} Best Value Steal</span>
        <h4 class="font-display text-2xl text-zinc-50 leading-tight mt-0.5">${escapeHtml(steal.char.name)} (${Number(steal.char.ovr) || 0} OVR)</h4>
        <p class="text-xs text-zinc-400 mt-0.5">Snagged by <strong class="text-zinc-200">${escapeHtml(steal.teamName)}</strong> for just <span class="font-mono text-emerald-300">${formatRupees(steal.priceHalf)}</span></p>
      </div>
    `;
  } else {
    stealCard.innerHTML = `<p class="text-xs text-zinc-400">No value steal recorded.</p>`;
  }

  // Render Ranked Team Cards
  document.getElementById('verdictTeamsGrid').innerHTML = scoredTeams.map((t, rankIdx) => {
    const color = TEAM_COLORS[t.origIdx % TEAM_COLORS.length];
    const medal = rankIdx === 0
      ? `<span class="inline-flex items-center gap-1 text-amber-300">${vwIcon('trophy', 'w-3.5 h-3.5')} #1 CHAMPION</span>`
      : (rankIdx === 1
        ? `<span class="inline-flex items-center gap-1 text-zinc-300">${vwIcon('award', 'w-3.5 h-3.5')} #2 RUNNER-UP</span>`
        : `<span class="inline-flex items-center gap-1 text-zinc-400">#${rankIdx + 1}</span>`);
    const rosterRows = t.roster.length
      ? t.roster.map(r => `
          <div class="flex items-center justify-between gap-2 py-1.5 px-2.5 rounded-lg vw-surface-inset">
            <div class="flex items-center gap-2 min-w-0">
              ${renderCharacterAvatarHTML(r.char, 'w-7 h-7', 'text-[10px]')}
              <span class="text-xs font-semibold text-zinc-100 truncate">${escapeHtml(r.char.name)}</span>
              ${r.autoAssigned ? '<span class="px-1.5 py-0.5 rounded font-mono text-[9px] font-bold uppercase bg-violet-500/15 text-violet-300 border border-violet-400/30 shrink-0">Auto</span>' : ''}
            </div>
            <div class="flex items-center gap-2 shrink-0 font-mono text-[11px]">
              <span class="text-amber-300">${Number(r.char.ovr) || 0}</span>
              <span class="text-emerald-400">${formatRupees(r.priceHalf)}</span>
            </div>
          </div>
        `).join('')
      : `<p class="text-xs text-zinc-500 italic py-2">No characters drafted.</p>`;

    const presenceBadge = renderPresenceBadgeHTML(getParticipantPresenceStatus(room, t.captainUid, t));
    const aiBadge = t.isAI
      ? `<span class="px-1.5 py-0.5 rounded font-mono text-[9px] font-bold uppercase bg-violet-500/15 text-violet-300 border border-violet-400/35 shrink-0">${t.leftRoom ? 'Auto AI' : 'AI Bot'}</span>`
      : '';
    return `
      <div class="vw-surface rounded-xl p-5 border ${rankIdx === 0 ? 'border-amber-400/55 shadow-[0_0_0_1px_rgba(245,158,11,0.18)]' : 'border-white/[0.08]'} space-y-3">
        <div class="flex items-center justify-between border-b border-white/[0.06] pb-2.5">
          <span class="font-mono text-[11px] font-bold tracking-wider">${medal}</span>
          <span class="font-mono text-sm font-extrabold text-cyan-300">${Number(t.totalPower) || 0} PTS</span>
        </div>
        <div>
          <span class="px-2 py-0.5 rounded font-mono text-[10px] font-extrabold ${color.badge}">${escapeHtml(t.name)}</span>
          <div class="flex items-center gap-1.5 flex-wrap mt-1.5">
            <h4 class="text-base font-bold text-zinc-50">${escapeHtml(t.captainName)}</h4>
            ${aiBadge}
            ${presenceBadge}
          </div>
          <p class="font-mono text-[11px] text-zinc-400 mt-0.5">Spent ${formatRupees(t.spentHalf)} • Left ${formatRupees(t.budgetHalf)}</p>
        </div>
        <div class="space-y-1.5 pt-1">${rosterRows}</div>
      </div>
    `;
  }).join('');

  // Head-to-Head Category Table
  const categories = [
    { key: 'str', label: 'Raw Physical Strength' },
    { key: 'spd', label: 'Combat & Movement Speed' },
    { key: 'iq', label: 'Tactical Battle IQ' },
    { key: 'ver', label: 'Hax & Ability Versatility' },
    { key: 'dur', label: 'Endurance & Durability' },
  ];
  document.getElementById('verdictCategoryTableBody').innerHTML = categories.map(cat => {
    const bestTeam = [...scoredTeams].sort((a, b) => b.totals[cat.key] - a.totals[cat.key])[0];
    return `
      <tr>
        <td class="py-3 px-3 font-medium text-zinc-200">${cat.label}</td>
        <td class="py-3 px-3 font-semibold text-cyan-300">${escapeHtml(bestTeam.name)} <span class="text-zinc-400 font-normal">(${escapeHtml(bestTeam.captainName)})</span></td>
        <td class="py-3 px-3 font-mono font-bold text-amber-300 text-right">${Number(bestTeam.totals[cat.key]) || 0}</td>
      </tr>
    `;
  }).join('');

  const host = isHost();
  const aiHosted = Boolean(room.isAIHost);
  document.getElementById('hostBackLobbyBtn').classList.toggle('hidden', !host);
  document.getElementById('aiHostPlayAgainBtn').classList.toggle('hidden', !aiHosted);
  document.getElementById('guestVerdictWait').classList.toggle('hidden', host || aiHosted);

  saveMatchToHistory(room, scoredTeams, mvp, steal);
}

window.hostBackToLobby = async () => {
  if (!isHost() || !local.roomData) return;
  triggerTapFeedback();
  setBtnBusy('hostBackLobbyBtn', true, 'Returning...');
  try {
    const room = local.roomData;
    const resetPlayers = (room.players || []).filter(p => p && !p.leftRoom);
    const resetTeams = room.teams.map(t => {
      if (t.leftRoom || (!t.captainUid && t.leftMidDuel)) {
        return {
          ...t,
          captainUid: null,
          captainName: null,
          isAI: false,
          leftRoom: false,
          leftByUid: null,
          leftMidDuel: false,
          leftAtVerdict: false,
          budgetHalf: room.rules.budgetHalf,
          roster: [],
        };
      }
      return {
        ...t,
        leftRoom: false,
        leftByUid: null,
        leftMidDuel: false,
        leftAtVerdict: false,
        budgetHalf: room.rules.budgetHalf,
        roster: [],
      };
    });
    await patchRoom(local.roomId, {
      status: 'LOBBY',
      players: resetPlayers,
      teams: resetTeams,
      pool: [],
      auction: {
        activeSerial: null,
        phase: 'BIDDING',
        currentBidHalf: 0,
        highestBidderId: null,
        passedTeamIds: [],
        timerEndsAt: 0,
        transitionEndsAt: 0,
        isPaused: false,
        pausedRemainingMs: 0,
        lastResult: null,
      },
      logs: mergeRoomLogs(room.logs, [{ text: '🔄 Host returned room to Lobby for a new match.', type: 'info', time: nowTime() }]),
    });
  } finally {
    setBtnBusy('hostBackLobbyBtn', false);
  }
};

// -------------------------------------------------------------------------
// 14. CENTRALIZED CREDITS & FOOTER NAVIGATION MODULE
// -------------------------------------------------------------------------
const FRANCHISE_CREDITS = [
  {
    universeId: 'mcu',
    title: 'Marvel Cinematic Universe (MCU)',
    category: 'Marvel & DC',
    creators: 'Stan Lee, Jack Kirby, Steve Ditko & Marvel Comics Creators',
    studioPublisher: 'Marvel Studios / Marvel Comics',
    rightsHolder: 'The Walt Disney Company (Marvel Entertainment)',
    note: 'Film & comic universe characters and lore belong to Marvel Studios and Disney.',
  },
  {
    universeId: 'dcu',
    title: 'DC Universe (DCU)',
    category: 'Marvel & DC',
    creators: 'Jerry Siegel, Joe Shuster, Bob Kane, Bill Finger, William Moulton Marston & DC Creators',
    studioPublisher: 'DC Studios / DC Comics',
    rightsHolder: 'Warner Bros. Discovery (DC Entertainment)',
    note: 'Characters, titles, and DC media properties belong to DC Comics and Warner Bros. Discovery.',
  },
  {
    universeId: 'xmen',
    title: 'X-Men',
    category: 'Marvel & DC',
    creators: 'Stan Lee, Jack Kirby & X-Men Comic Creators',
    studioPublisher: 'Marvel Comics / Marvel Studios',
    rightsHolder: 'The Walt Disney Company (Marvel Entertainment)',
    note: 'Mutant characters, comics, and screen adaptations belong to Marvel and Disney.',
  },
  {
    universeId: 'sololeveling',
    title: 'Solo Leveling',
    category: 'Anime & Manga',
    creators: 'Chugong (Story) & DUBU (Redice Studio, Art)',
    studioPublisher: 'A-1 Pictures / D&C Media / Kakao Entertainment',
    rightsHolder: 'Chugong / DUBU (Redice Studio) / D&C Media / Solo Leveling Animation Partners',
    note: 'Web novel and webtoon serialized by KakaoPage & D&C Media; anime adaptation produced by A-1 Pictures.',
  },
  {
    universeId: 'naruto',
    title: 'Naruto',
    category: 'Anime & Manga',
    creators: 'Masashi Kishimoto',
    studioPublisher: 'Studio Pierrot / Shueisha (Weekly Shōnen Jump)',
    rightsHolder: 'Masashi Kishimoto / Shueisha / TV Tokyo / Pierrot',
    note: 'Manga serialized by Shueisha; anime series produced by Studio Pierrot.',
  },
  {
    universeId: 'bleach',
    title: 'Bleach',
    category: 'Anime & Manga',
    creators: 'Tite Kubo',
    studioPublisher: 'Studio Pierrot / Shueisha (Weekly Shōnen Jump)',
    rightsHolder: 'Tite Kubo / Shueisha / TV Tokyo / Dentsu / Pierrot',
    note: 'Manga serialized by Shueisha; anime adaptation produced by Studio Pierrot.',
  },
  {
    universeId: 'onepiece',
    title: 'One Piece',
    category: 'Anime & Manga',
    creators: 'Eiichiro Oda',
    studioPublisher: 'Toei Animation / Shueisha (Weekly Shōnen Jump)',
    rightsHolder: 'Eiichiro Oda / Shueisha / Toei Animation',
    note: 'Manga serialized by Shueisha; anime adaptation produced by Toei Animation.',
  },
  {
    universeId: 'blackclover',
    title: 'Black Clover',
    category: 'Anime & Manga',
    creators: 'Yūki Tabata',
    studioPublisher: 'Studio Pierrot / Shueisha (Weekly Shōnen Jump)',
    rightsHolder: 'Yūki Tabata / Shueisha / TV Tokyo / Black Clover Project',
    note: 'Manga serialized by Shueisha; anime adaptation produced by Studio Pierrot.',
  },
  {
    universeId: 'jjk',
    title: 'Jujutsu Kaisen',
    category: 'Anime & Manga',
    creators: 'Gege Akutami',
    studioPublisher: 'MAPPA / Shueisha (Weekly Shōnen Jump)',
    rightsHolder: 'Gege Akutami / Shueisha / Jujutsu Kaisen Project',
    note: 'Manga serialized by Shueisha; anime adaptation produced by MAPPA.',
  },
  {
    universeId: 'demonslayer',
    title: 'Demon Slayer (Kimetsu no Yaiba)',
    category: 'Anime & Manga',
    creators: 'Koyoharu Gotouge',
    studioPublisher: 'ufotable / Shueisha (Weekly Shōnen Jump)',
    rightsHolder: 'Koyoharu Gotouge / Shueisha / Aniplex / ufotable',
    note: 'Manga serialized by Shueisha; anime adaptation produced by ufotable.',
  },
  {
    universeId: 'dragonball',
    title: 'Dragon Ball',
    category: 'Anime & Manga',
    creators: 'Akira Toriyama',
    studioPublisher: 'Toei Animation / Bird Studio / Shueisha',
    rightsHolder: 'Bird Studio / Shueisha / Toei Animation',
    note: 'Created by Akira Toriyama (Bird Studio) & Shueisha; anime produced by Toei Animation.',
  },
  {
    universeId: 'onepunchman',
    title: 'One Punch Man',
    category: 'Anime & Manga',
    creators: 'ONE & Yusuke Murata',
    studioPublisher: 'Madhouse (S1), J.C.Staff (S2) / Shueisha (Tonari no Young Jump)',
    rightsHolder: 'ONE & Yusuke Murata / Shueisha / Hero Association HQ',
    note: 'Created by ONE and illustrated by Yusuke Murata; anime produced by Madhouse and J.C.Staff.',
  },
  {
    universeId: 'tokyorevengers',
    title: 'Tokyo Revengers',
    category: 'Anime & Manga',
    creators: 'Ken Wakui',
    studioPublisher: 'Liden Films / Kodansha (Weekly Shōnen Magazine)',
    rightsHolder: 'Ken Wakui / Kodansha / Tokyo Revengers Production Committee',
    note: 'Manga serialized by Kodansha; anime adaptation produced by Liden Films.',
  },
  {
    universeId: 'boruto',
    title: 'Boruto: Naruto Next Generations',
    category: 'Anime & Manga',
    creators: 'Ukyō Kodachi, Mikio Ikemoto & Masashi Kishimoto',
    studioPublisher: 'Studio Pierrot / Shueisha (V Jump)',
    rightsHolder: 'Masashi Kishimoto / Mikio Ikemoto / Shueisha / TV Tokyo / Pierrot',
    note: 'Sequel manga published by Shueisha; anime series produced by Studio Pierrot.',
  },
  {
    universeId: 'bluelock',
    title: 'Blue Lock',
    category: 'Anime & Manga',
    creators: 'Muneyuki Kaneshiro & Yusuke Nomura',
    studioPublisher: 'Eight Bit (8bit) / Kodansha (Weekly Shōnen Magazine)',
    rightsHolder: 'Muneyuki Kaneshiro, Yusuke Nomura / Kodansha / BLUE LOCK Project',
    note: 'Written by Muneyuki Kaneshiro and illustrated by Yusuke Nomura; anime produced by Eight Bit.',
  },
  {
    universeId: 'mha',
    title: 'My Hero Academia (Boku no Hero Academia)',
    category: 'Anime & Manga',
    creators: 'Kōhei Horikoshi',
    studioPublisher: 'Bones / Shueisha (Weekly Shōnen Jump)',
    rightsHolder: 'Kōhei Horikoshi / Shueisha / My Hero Academia Project',
    note: 'Manga serialized by Shueisha; anime adaptation produced by Studio Bones.',
  },
];

const CREDIT_CATEGORIES = ['All', 'Anime & Manga', 'Marvel & DC'];

function renderFranchiseCreditCard(credit) {
  const univ = UNIVERSES.find(u => u.id === credit.universeId);
  const rosterCount = univ ? univ.characters.length : 24;
  const tagline = univ ? univ.tagline : '';

  return `
    <article class="vw-surface rounded-xl p-5 hover:border-white/[0.16] transition flex flex-col justify-between gap-4">
      <div class="space-y-3">
        <div class="min-w-0">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="px-2 py-0.5 rounded font-mono text-[10px] font-bold uppercase tracking-wider bg-white/[0.06] text-cyan-300 border border-white/[0.1]">
              ${credit.category}
            </span>
            <span class="px-2 py-0.5 rounded font-mono text-[10px] font-bold bg-[#0B0D12] text-zinc-400 border border-white/[0.06]">
              ${rosterCount} Characters
            </span>
          </div>
          <h4 class="font-display text-2xl text-zinc-50 mt-2.5 leading-tight">${credit.title}</h4>
          ${tagline ? `<p class="text-[11px] text-zinc-400 mt-0.5">${tagline}</p>` : ''}
        </div>

        <dl class="space-y-2 text-xs border-t border-white/[0.06] pt-3">
          <div>
            <dt class="font-mono text-[9px] font-bold uppercase tracking-[0.14em] text-zinc-500">Creators</dt>
            <dd class="text-zinc-200 font-medium mt-0.5">${credit.creators}</dd>
          </div>
          <div>
            <dt class="font-mono text-[9px] font-bold uppercase tracking-[0.14em] text-zinc-500">Studio / Publisher</dt>
            <dd class="text-zinc-300 mt-0.5">${credit.studioPublisher}</dd>
          </div>
          <div>
            <dt class="font-mono text-[9px] font-bold uppercase tracking-[0.14em] text-zinc-500">Rights Holder</dt>
            <dd class="text-cyan-300/90 mt-0.5">${credit.rightsHolder}</dd>
          </div>
        </dl>
      </div>

      <p class="text-[11px] text-zinc-400 leading-relaxed pt-2.5 border-t border-white/[0.06]">
        ${credit.note}
      </p>
    </article>
  `;
}

function renderCreditsPage() {
  const filtersEl = document.getElementById('creditsCategoryFilters');
  const gridEl = document.getElementById('creditsFranchiseGrid');
  const countEl = document.getElementById('creditsCountDisplay');
  if (!filtersEl || !gridEl) return;

  const activeCat = CREDIT_CATEGORIES.includes(local.creditsCategory) ? local.creditsCategory : 'All';

  filtersEl.innerHTML = CREDIT_CATEGORIES.map(cat => {
    const count = cat === 'All'
      ? FRANCHISE_CREDITS.length
      : FRANCHISE_CREDITS.filter(c => c.category === cat).length;
    const active = cat === activeCat;
    return `
      <button type="button" onclick="setCreditsCategory('${cat}')"
        class="vw-btn px-3.5 py-2 rounded-lg text-xs font-bold border ${
          active
            ? 'bg-cyan-400/15 text-cyan-200 border-cyan-400/60'
            : 'bg-[#12151C] text-zinc-400 border-white/[0.08] hover:border-white/[0.16] hover:text-zinc-100'
        }">
        <span>${cat}</span>
        <span class="font-mono text-[10px] opacity-80">(${count})</span>
      </button>
    `;
  }).join('');

  const filtered = activeCat === 'All'
    ? FRANCHISE_CREDITS
    : FRANCHISE_CREDITS.filter(c => c.category === activeCat);

  if (countEl) countEl.textContent = String(filtered.length);
  gridEl.innerHTML = filtered.map(renderFranchiseCreditCard).join('');
}

window.setCreditsCategory = (category) => {
  local.creditsCategory = CREDIT_CATEGORIES.includes(category) ? category : 'All';
  renderCreditsPage();
};

window.openCreditsPage = () => {
  if (local.activeScreen !== 'creditsScreen') {
    local.returnScreen = local.activeScreen || 'welcomeScreen';
  }
  renderCreditsPage();
  showScreen('creditsScreen');
  try {
    if (window.location.hash !== '#credits') {
      history.replaceState(null, '', '#credits');
    }
  } catch (_) {}
  window.scrollTo({ top: 0, behavior: 'smooth' });
};

window.closeCreditsPage = () => {
  let target = local.returnScreen || 'welcomeScreen';
  if (local.roomData) {
    if (local.roomData.status === 'LOBBY') target = 'lobbyScreen';
    else if (local.roomData.status === 'AUCTION') target = 'auctionScreen';
    else if (local.roomData.status === 'VERDICT') target = 'verdictScreen';
  }
  showScreen(target);
  try {
    if (window.location.hash === '#credits') {
      history.replaceState(null, '', window.location.pathname + window.location.search);
    }
  } catch (_) {}
  window.scrollTo({ top: 0, behavior: 'smooth' });
};

const FOOTER_INFO_CONTENT = {
  about: {
    title: 'ABOUT VERSE WARS',
    body: `
      <p><strong>VERSE WARS</strong> is a real-time multiplayer squad auction arena built by independent developer <strong>RAGHU RAM</strong>.</p>
      <p>Pick any of 16 iconic universes, compete against friends or AI captains under a shared budget, and draft the ultimate squad before the countdown hits zero.</p>
    `,
  },
  howToPlay: {
    title: 'HOW TO PLAY',
    body: `
      <div class="p-3.5 rounded-xl vw-surface-inset border border-amber-400/30 space-y-2">
        <p class="font-mono text-[10px] font-extrabold uppercase tracking-[0.14em] text-amber-300">Mode 1 · Perfect Character (1v1)</p>
        <p><strong>1. Create or Join a Room:</strong> Set your Captain Name, select <em>Perfect Character</em>, create or join a 1v1 room (or add <em>Shadow Bot</em>), pick Blitz (12s) or Default (20s) timer and All Anime or a single anime verse.</p>
        <p><strong>2. 5 Rounds of Blind Stat Drafting:</strong> Both duelists roll a hero at the same time with stats hidden (use Common, Legendary &amp; Mythical aura cues). Lock your hero into one of your 5 one-time slots: <em>Strength, Speed, Abilities, IQ,</em> or <em>Durability</em>.</p>
        <p><strong>3. 2 Dynamic Lifelines Per Match:</strong> Each player gets 2 random lifelines out of 4 per match—<strong>Reveal All</strong> (1-time reveal of your present rolled card, hidden again on next roll), <strong>See Best</strong> (highlights best open slot), <strong>Reroll</strong> (new hero), and <strong>Steal</strong> (take any opponent character into any open slot on your build, marked <em>STOLEN</em>).</p>
        <p><strong>4. Showdown &amp; Verdict:</strong> Stats reveal one by one with a 5-point Radar chart. Highest stat clash score (e.g. <em>3-2</em>) wins; ties break on Average Score. Duels save locally for 24 hours.</p>
      </div>
      <div class="p-3.5 rounded-xl vw-surface-inset border border-cyan-400/30 space-y-2">
        <p class="font-mono text-[10px] font-extrabold uppercase tracking-[0.14em] text-cyan-300">Mode 2 · Anime Auction Arena</p>
        <p><strong>1. Create or Join a Room:</strong> Choose any of the 16 universes, team count, squad size, pool size, budget, timer, and Blind Bidding lots (0–3 or All), or fill empty seats with AI Bots.</p>
        <p><strong>2. Live Bidding &amp; Pass:</strong> Bid sequentially or pass; teams without enough budget or with full squads auto-pass. Switch between <em>Squads</em>, <em>Arena</em>, <em>Logs</em>, and <em>Chat</em> on the bottom bar.</p>
        <p><strong>3. Battle Verdict:</strong> Squads are ranked by composite power (OVR + tactical synergy) with MVP &amp; Best Value Steal awards and 24-hour local history.</p>
      </div>
    `,
  },
  faq: {
    title: 'FREQUENTLY ASKED QUESTIONS',
    body: `
      <p><strong>What are Blind Bidding Lots?</strong> Mystery characters whose name, portrait, and stats stay hidden throughout bidding until sold to a team. Unsold blind lots are never auto-assigned.</p>
      <p><strong>How long is my Captain Name &amp; Match History saved?</strong> Both are stored locally in your browser for 24 hours and automatically pruned afterward.</p>
      <p><strong>Is VERSE WARS official?</strong> No—it is an unofficial, independent fan-created project. See the <button type="button" onclick="closeFooterInfo(); openCreditsPage();" class="text-cyan-300 underline font-semibold">Credits &amp; Disclaimer</button> page for full franchise acknowledgements.</p>
    `,
  },
  contact: {
    title: 'DEVELOPER CONTACT',
    body: `
      <p><strong>Creator &amp; Developer:</strong> RAGHU RAM</p>
      <p><strong>Role:</strong> Independent Game Developer — Creator of VERSE WARS (2026)</p>
      <p class="text-slate-400">For credits, attribution inquiries, or feedback regarding VERSE WARS, please reach out through the project repository where VERSE WARS is hosted.</p>
    `,
  },
};

window.openFooterInfo = (section) => {
  const entry = FOOTER_INFO_CONTENT[section] || FOOTER_INFO_CONTENT.about;
  document.getElementById('footerInfoTitle').textContent = entry.title;
  document.getElementById('footerInfoBody').innerHTML = entry.body;
  document.getElementById('footerInfoModal').classList.remove('hidden');
};

window.closeFooterInfo = () => {
  document.getElementById('footerInfoModal').classList.add('hidden');
};

const perfectModule = initPerfectCharacterModule({
  UNIVERSES,
  local,
  getCurrentUser: () => currentUser,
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
  getParticipantPresenceStatus,
  renderPresenceBadgeHTML,
  sendPresenceHeartbeat,
});

// -------------------------------------------------------------------------
// 15. NETWORK PING & SIGNAL STRENGTH MONITOR
// -------------------------------------------------------------------------
function classifyPingSignal(ms, online = true) {
  if (!online || ms === null || ms === undefined || !Number.isFinite(ms)) {
    return { bars: 0, label: 'OFFLINE', quality: 'Offline', textClass: 'text-rose-400', barClass: 'bg-rose-400' };
  }
  const rounded = Math.max(1, Math.round(ms));
  if (rounded < 120) {
    return { bars: 4, label: `${rounded}ms`, quality: 'Excellent', textClass: 'text-emerald-300', barClass: 'bg-emerald-400' };
  }
  if (rounded < 250) {
    return { bars: 3, label: `${rounded}ms`, quality: 'Good', textClass: 'text-cyan-300', barClass: 'bg-cyan-400' };
  }
  if (rounded < 500) {
    return { bars: 2, label: `${rounded}ms`, quality: 'Fair', textClass: 'text-amber-300', barClass: 'bg-amber-400' };
  }
  return { bars: 1, label: `${rounded}ms`, quality: 'Weak', textClass: 'text-rose-300', barClass: 'bg-rose-400' };
}

function updatePingDisplay(ms, online = true) {
  const badge = document.getElementById('headerPingBadge');
  const textEl = document.getElementById('headerPingText');
  const info = classifyPingSignal(ms, online);
  if (badge) {
    badge.title = `Signal: ${info.quality} (${info.label})`;
  }
  if (textEl) {
    textEl.textContent = info.label;
    textEl.className = `vw-num ${info.textClass}`;
  }
  const barClasses = ['bg-emerald-400', 'bg-cyan-400', 'bg-amber-400', 'bg-rose-400', 'bg-zinc-600/60', 'bg-zinc-600'];
  for (let i = 1; i <= 4; i++) {
    const bar = document.getElementById(`pingBar${i}`);
    if (!bar) continue;
    bar.classList.remove(...barClasses);
    bar.classList.add(i <= info.bars ? info.barClass : 'bg-zinc-600/60');
  }
}

let pingProbeInFlight = false;
let smoothedPingMs = null;
window.measureNetworkPing = async () => {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    smoothedPingMs = null;
    updatePingDisplay(null, false);
    return null;
  }
  if (pingProbeInFlight || typeof fetch !== 'function') return null;
  pingProbeInFlight = true;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 4000) : null;
  try {
    const t0 = performance.now();
    const res = await fetch(`./styles.css?_ping=${Date.now()}`, {
      method: 'HEAD',
      cache: 'no-store',
      ...(controller ? { signal: controller.signal } : {}),
    });
    const rtt = performance.now() - t0;
    if (!res.ok) {
      smoothedPingMs = null;
      updatePingDisplay(null, false);
      return null;
    }
    smoothedPingMs = smoothedPingMs === null ? rtt : (smoothedPingMs * 0.65 + rtt * 0.35);
    updatePingDisplay(smoothedPingMs, true);
    return Math.round(smoothedPingMs);
  } catch (_) {
    smoothedPingMs = null;
    updatePingDisplay(null, false);
    return null;
  } finally {
    if (timer) clearTimeout(timer);
    pingProbeInFlight = false;
  }
};

let pingIntervalId = null;
function startPingMonitor() {
  if (pingIntervalId) return;
  // Delay initial probe briefly so page startup asset downloads do not inflate first ping reading
  setTimeout(() => {
    if (document.visibilityState !== 'hidden') {
      window.measureNetworkPing();
    }
  }, 600);
  pingIntervalId = setInterval(() => {
    if (document.visibilityState !== 'hidden') {
      window.measureNetworkPing();
    }
  }, 10000);
  window.addEventListener('online', () => {
    window.measureNetworkPing();
    sendPresenceHeartbeat(true);
    refreshActivePresenceUI();
  });
  window.addEventListener('offline', () => {
    smoothedPingMs = null;
    updatePingDisplay(null, false);
    refreshActivePresenceUI();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      window.measureNetworkPing();
      sendPresenceHeartbeat(true);
    }
  });
}

// -------------------------------------------------------------------------
// 16. INITIALIZE ON WINDOW LOAD
// -------------------------------------------------------------------------
async function tryRestoreRoomSession(roomId, requireMemberMatch = false) {
  let room = null;
  let readFailed = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      room = await readRoom(roomId);
      readFailed = false;
      break;
    } catch (_) {
      readFailed = true;
      if (attempt === 0) await new Promise(r => setTimeout(r, 600));
    }
  }
  if (!room) {
    if (readFailed && useFirebase && !requireMemberMatch) {
      // Network blip right after refresh: keep session active and let Firestore listener recover
      subscribeToRoom(roomId);
      showToast(`Reconnecting to Room ${roomId}...`, 'info');
      return true;
    }
    return false;
  }
  if (room.status === 'CLOSED') {
    safeStorageRemove('session', 'vw_active_room');
    clearRecentRoomBookmark();
    if (!isRoomExpired(room)) showRoomClosedNotice(room);
    return false;
  }
  const uid = currentUser?.uid;
  const isMember = Boolean(
    uid && (
      room.hostUid === uid ||
      (room.teams || []).some(t => t.captainUid === uid) ||
      (room.players || []).some(p => p && p.uid === uid && !p.leftRoom)
    )
  );
  if (requireMemberMatch && !isMember) {
    clearRecentRoomBookmark();
    return false;
  }
  if (!local.playerName && uid) {
    const roomPlayer = (room.players || []).find(p => p.uid === uid);
    const roomCaptain = (room.teams || []).find(t => t.captainUid === uid);
    const restoredName = roomPlayer?.name || roomCaptain?.captainName || '';
    if (restoredName) {
      savePlayerProfile(restoredName);
      safeStorageSet('session', 'vw_player_name', restoredName);
      setActivePlayerName(restoredName);
    }
  }
  subscribeToRoom(roomId, room);
  showToast(`Resumed Room ${roomId}`, 'info');
  return true;
}

async function initVerseWarsApp() {
  startPingMonitor();
  const savedRoomId = safeStorageGet('session', 'vw_active_room');
  const recentBookmark = !savedRoomId ? loadRecentRoomBookmark() : null;
  const restoreRoomId = savedRoomId || recentBookmark?.roomId || null;
  const sessionName = safeStorageGet('session', 'vw_player_name');
  const profileName = loadSavedPlayerProfile();
  const activeName = sessionName || profileName;

  if (activeName) {
    if (!sessionName) safeStorageSet('session', 'vw_player_name', activeName);
    setActivePlayerName(activeName);
  } else {
    const legacyName = safeStorageGet('local', 'vw_player_name');
    if (legacyName) document.getElementById('playerNameInput').value = legacyName;
  }

  if (restoreRoomId) {
    document.getElementById('welcomeScreen').classList.add('hidden');
    document.getElementById('siteFooter')?.classList.add('hidden');
  }

  await initBackend();

  let restored = false;
  if (savedRoomId) {
    restored = await tryRestoreRoomSession(savedRoomId, false);
    if (!restored) {
      safeStorageRemove('session', 'vw_active_room');
      showScreen('welcomeScreen');
    }
  } else if (recentBookmark?.roomId) {
    restored = await tryRestoreRoomSession(recentBookmark.roomId, true);
    if (!restored) {
      showScreen('welcomeScreen');
    }
  }

  if (!restored && window.location.hash === '#credits') {
    openCreditsPage();
  }
}

if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', initVerseWarsApp);
} else {
  initVerseWarsApp();
}
