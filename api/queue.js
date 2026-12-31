import { get, put } from '@vercel/blob';

const BLOB_PATH = 'queue/duo-lobby.json';
const ALLOWED_AGENTS = new Set(['Jett', 'Omen', 'Phoenix', 'Sage', 'Reyna', 'Gekko']);
const ALLOWED_PINGS = new Set([
  '👋 Wave!',
  '💗 Miss u!',
  '🔥 Let’s go!',
  '👀 Hop on!',
  '☕ 5 mins!',
  '🎉 Ready!',
]);
const TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const PING_TTL_MS = 60 * 60 * 1000; // 1 hour

// Local dev fallback only when BLOB_READ_WRITE_TOKEN is not configured
let memoryFallback = { players: [], pings: [], updatedAt: Date.now() };

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, max-age=0',
    },
  });
}

function sanitizeText(value, maxLen) {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function prunePlayers(players) {
  const now = Date.now();
  if (!Array.isArray(players)) return [];
  return players
    .filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string' && now - (p.lastSeenAt || p.joinedAt || 0) < TTL_MS)
    .slice(0, 50);
}

function prunePings(pings) {
  const now = Date.now();
  if (!Array.isArray(pings)) return [];
  return pings
    .filter((g) => g && typeof g.id === 'string' && typeof g.text === 'string' && now - (g.at || 0) < PING_TTL_MS)
    .slice(-6);
}

async function readQueueState() {
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    memoryFallback.players = prunePlayers(memoryFallback.players);
    memoryFallback.pings = prunePings(memoryFallback.pings);
    return memoryFallback;
  }

  try {
    const result = await get(BLOB_PATH, { access: 'private', useCache: false });
    if (!result || result.statusCode !== 200 || !result.stream) {
      return { players: [], pings: [], updatedAt: Date.now() };
    }
    const text = await new Response(result.stream).text();
    const parsed = JSON.parse(text);
    return {
      players: prunePlayers(parsed.players),
      pings: prunePings(parsed.pings),
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
    };
  } catch (err) {
    if (err && (err.name === 'BlobNotFoundError' || err.status === 404)) {
      return { players: [], pings: [], updatedAt: Date.now() };
    }
    console.error('[api/queue] Failed to read queue state from Blob:', err);
    throw err;
  }
}

async function writeQueueState(state) {
  const payload = {
    players: prunePlayers(state.players),
    pings: prunePings(state.pings),
    updatedAt: Date.now(),
  };

  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    memoryFallback = payload;
    return payload;
  }

  try {
    await put(BLOB_PATH, JSON.stringify(payload), {
      access: 'private',
      contentType: 'application/json',
      addRandomSuffix: false,
      allowOverwrite: true,
    });
    return payload;
  } catch (err) {
    console.error('[api/queue] Failed to write queue state to Blob:', err);
    throw err;
  }
}

function buildPublicPayload(state) {
  const players = state.players;
  const readyCount = players.filter((p) => p.ready).length;
  return {
    ok: true,
    storage: process.env.BLOB_READ_WRITE_TOKEN ? 'vercel-blob' : 'memory-dev',
    players,
    pings: state.pings || [],
    count: players.length,
    readyCount,
    matchReady: players.length >= 2 && readyCount >= 2,
    updatedAt: state.updatedAt,
  };
}

export async function GET() {
  try {
    const state = await readQueueState();
    return jsonResponse(buildPublicPayload(state));
  } catch (err) {
    console.error('[api/queue] GET error:', err);
    return jsonResponse({ ok: false, error: 'Failed to load queue' }, 500);
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return jsonResponse({ ok: false, error: 'Invalid JSON body' }, 400);
    }

    const action = typeof body.action === 'string' ? body.action : 'join';
    const playerId = sanitizeText(body.playerId, 64);
    if (!playerId) {
      return jsonResponse({ ok: false, error: 'Missing playerId' }, 400);
    }

    const state = await readQueueState();
    const now = Date.now();
    const existingIdx = state.players.findIndex((p) => p.id === playerId);

    if (action === 'ping') {
      const name = sanitizeText(body.name, 24) || (existingIdx !== -1 ? state.players[existingIdx].name : '');
      const text = sanitizeText(body.text, 24);
      if (!name || !ALLOWED_PINGS.has(text)) {
        return jsonResponse({ ok: false, error: 'Invalid ping' }, 400);
      }
      state.pings = [...(state.pings || []), {
        id: 'g_' + now.toString(36) + Math.random().toString(36).slice(2, 6),
        playerId,
        name,
        text,
        at: now,
      }].slice(-6);
      if (existingIdx !== -1) {
        state.players[existingIdx].lastSeenAt = now;
      }
      const saved = await writeQueueState(state);
      return jsonResponse(buildPublicPayload(saved));
    }

    if (action === 'leave') {
      if (existingIdx !== -1) {
        state.players.splice(existingIdx, 1);
      }
      const saved = await writeQueueState(state);
      return jsonResponse(buildPublicPayload(saved));
    }

    if (action === 'ready') {
      if (existingIdx === -1) {
        return jsonResponse({ ok: false, error: 'Join the queue first' }, 404);
      }
      const current = state.players[existingIdx];
      current.ready = typeof body.ready === 'boolean' ? body.ready : !current.ready;
      current.lastSeenAt = now;
      const saved = await writeQueueState(state);
      return jsonResponse(buildPublicPayload(saved));
    }

    if (action === 'agent') {
      if (existingIdx === -1) {
        return jsonResponse({ ok: false, error: 'Join the queue first' }, 404);
      }
      const agent = ALLOWED_AGENTS.has(body.agent) ? body.agent : state.players[existingIdx].agent;
      state.players[existingIdx].agent = agent;
      state.players[existingIdx].lastSeenAt = now;
      const saved = await writeQueueState(state);
      return jsonResponse(buildPublicPayload(saved));
    }

    // Default action: join (or update existing entry)
    const name = sanitizeText(body.name, 24);
    if (!name) {
      return jsonResponse({ ok: false, error: 'Please enter your name first' }, 400);
    }
    const agent = ALLOWED_AGENTS.has(body.agent) ? body.agent : 'Jett';
    const note = sanitizeText(body.note, 60);
    const ready = typeof body.ready === 'boolean' ? body.ready : false;

    if (existingIdx !== -1) {
      state.players[existingIdx] = {
        ...state.players[existingIdx],
        name,
        agent,
        note,
        ready,
        lastSeenAt: now,
      };
    } else {
      state.players.push({
        id: playerId,
        name,
        agent,
        note,
        ready,
        joinedAt: now,
        lastSeenAt: now,
      });
    }

    const saved = await writeQueueState(state);
    return jsonResponse(buildPublicPayload(saved));
  } catch (err) {
    console.error('[api/queue] POST error:', err);
    return jsonResponse({ ok: false, error: 'Failed to update queue' }, 500);
  }
}

export async function DELETE(request) {
  try {
    const url = new URL(request.url);
    const playerId = sanitizeText(url.searchParams.get('playerId') || '', 64);
    if (!playerId) {
      return jsonResponse({ ok: false, error: 'Missing playerId' }, 400);
    }

    const state = await readQueueState();
    state.players = state.players.filter((p) => p.id !== playerId);
    const saved = await writeQueueState(state);
    return jsonResponse(buildPublicPayload(saved));
  } catch (err) {
    console.error('[api/queue] DELETE error:', err);
    return jsonResponse({ ok: false, error: 'Failed to leave queue' }, 500);
  }
}
