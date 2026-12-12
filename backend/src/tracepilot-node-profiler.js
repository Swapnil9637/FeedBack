const inspector = require('node:inspector');
const v8 = require('node:v8');
const _require = require;

const PROFILE_ENDPOINT = process.env.TRACEPILOT_PROFILE_URL || 'https://deployraai.onrender.com/api/observability/profiles/v1/profiles';
const PROJECT_ID = process.env.TRACEPILOT_PROJECT_ID || '6aaaeb61b44c3e52e9fba443';
const SERVICE_NAME = process.env.TRACEPILOT_SERVICE_NAME || 'FeedBack-backend';

let pprof = null;
try {
  const mod = _require('@datadog/pprof');
  if (mod?.time?.profile && mod?.heap?.profile && mod?.encode) {
    pprof = mod;
  }
} catch {}

let profilerStarted = false;

async function postBinaryProfile(buf, profileType) {
  if (!buf || !buf.length) return;
  try {
    const res = await fetch(PROFILE_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'x-project-id': PROJECT_ID,
        'x-service-name': SERVICE_NAME,
        'x-profile-type': profileType,
      },
      body: buf,
    });
    if (!res.ok) console.warn('[TracePilot Profiler] Upload HTTP ' + res.status);
  } catch (err) {
    console.warn('[TracePilot Profiler] Upload skipped:', err?.message || err);
  }
}

async function postJsonSamples(samples, profileType) {
  if (!samples || !samples.length) return;
  try {
    const res = await fetch(PROFILE_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-project-id': PROJECT_ID,
        'x-service-name': SERVICE_NAME,
        'x-profile-type': profileType,
      },
      body: JSON.stringify({ profileType, serviceName: SERVICE_NAME, samples }),
    });
    if (!res.ok) console.warn('[TracePilot Profiler] JSON upload HTTP ' + res.status);
  } catch (err) {
    console.warn('[TracePilot Profiler] JSON upload skipped:', err?.message || err);
  }
}

function buildV8CpuSamples(profile) {
  const nodes = profile?.nodes || [];
  const nodeMap = new Map();
  const parentMap = new Map();
  for (const n of nodes) {
    nodeMap.set(n.id, n);
    if (Array.isArray(n.children)) {
      for (const cid of n.children) parentMap.set(cid, n.id);
    }
  }
  const agg = new Map();
  for (const n of nodes) {
    const hits = Number(n.hitCount || 0);
    if (hits <= 0) continue;
    const stack = [];
    let cur = n;
    const seen = new Set();
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      const cf = cur.callFrame || {};
      const fn = cf.functionName || '(anonymous)';
      if (fn !== '(root)' && fn !== '(idle)') {
        const file = cf.url ? String(cf.url).split('/').pop() : 'native';
        stack.unshift(fn + ' (' + file + ':' + ((cf.lineNumber ?? 0) + 1) + ')');
      }
      const pid = parentMap.get(cur.id);
      cur = pid !== undefined ? nodeMap.get(pid) : undefined;
    }
    if (stack.length > 0) {
      const key = stack.join(';');
      agg.set(key, (agg.get(key) || 0) + hits * 1000000);
    }
  }
  const list = Array.from(agg.entries()).map(([k, value]) => ({
    stackTrace: ['nodejs', ...k.split(';')],
    value,
  }));
  if (list.length === 0) {
    list.push({ stackTrace: ['nodejs', 'event-loop', 'idle'], value: 1000000 });
  }
  return list;
}

function captureCpuViaInspector(durationMs = 5000) {
  return new Promise((resolve, reject) => {
    const session = new inspector.Session();
    session.connect();
    session.post('Profiler.enable', (err) => {
      if (err) { try { session.disconnect(); } catch {} return reject(err); }
      session.post('Profiler.setSamplingInterval', { interval: 1000 }, () => {
        session.post('Profiler.start', (err2) => {
          if (err2) { try { session.disconnect(); } catch {} return reject(err2); }
          const t = setTimeout(() => {
            session.post('Profiler.stop', (err3, res) => {
              try { session.disconnect(); } catch {}
              if (err3) return reject(err3);
              resolve(buildV8CpuSamples(res?.profile));
            });
          }, durationMs);
          t.unref?.();
        });
      });
    });
  });
}

function startNodeProfiling() {
  if (profilerStarted) return;
  if (false) return;
  profilerStarted = true;

  if (pprof) {
    try {
      pprof.heap.start(128 * 1024, 64);
    } catch (err) {
      console.warn('[TracePilot Profiler] Native heap init failed, using V8 inspector fallback:', err?.message || err);
      pprof = null;
    }
  }

  let running = false;
  const captureAndFlush = async () => {
    if (running) return;
    running = true;
    try {
      if (pprof) {
        const cpuProf = await pprof.time.profile({ durationMillis: 5000 });
        const cpuBuf = await pprof.encode(cpuProf);
        await postBinaryProfile(cpuBuf, 'cpu');

        const heapProf = pprof.heap.profile();
        const heapBuf = await pprof.encode(heapProf);
        await postBinaryProfile(heapBuf, 'memory');
      } else {
        const cpuSamples = await captureCpuViaInspector(5000);
        await postJsonSamples(cpuSamples, 'cpu');

        const heapSamples = v8.getHeapSpaceStatistics()
          .map((s) => ({
            stackTrace: ['nodejs', 'v8-heap', s.space_name],
            value: Math.max(0, Math.round(s.space_used_size)),
          }))
          .filter((s) => s.value > 0);
        await postJsonSamples(heapSamples, 'memory');
      }
    } catch (err) {
      console.warn('[TracePilot Profiler] Sample error:', err?.message || err);
    } finally {
      running = false;
    }
  };

  setTimeout(() => { void captureAndFlush(); }, 3000).unref?.();
  setInterval(() => { void captureAndFlush(); }, 30000).unref?.();
}

module.exports = { startNodeProfiling };
