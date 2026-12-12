// Browser-safe Continuous Profiling (W3C JS Self-Profiling + LongAnimationFrame + LongTask + Heap)
const PROFILE_ENDPOINT = 'https://deployraai.onrender.com/api/observability/profiles/v1/profiles';
const PROJECT_ID = '6aaaeb61b44c3e52e9fba443';
const SERVICE_NAME = 'FeedBack-frontend';

let started = false;

export function startBrowserProfiling() {
  if (typeof window === 'undefined' || started) return;
  started = true;

  const buffer = [];
  let profilerInstance = null;

  // 1. Optional W3C JS Self-Profiling API (Chromium with Document-Policy: js-profiling)
  try {
    const ProfilerCtor = window.Profiler;
    if (typeof ProfilerCtor === 'function') {
      profilerInstance = new ProfilerCtor({ sampleInterval: 10, maxBufferSize: 1000 });
    }
  } catch {
    profilerInstance = null;
  }

  // 2. Universal Main-Thread LongTask, LoAF & Measure Observers
  try {
    if (typeof PerformanceObserver === 'function') {
      const supported = PerformanceObserver.supportedEntryTypes || [];
      if (supported.includes('long-animation-frame')) {
        const loafObs = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            const scripts = Array.isArray(entry.scripts) && entry.scripts.length > 0 ? entry.scripts : [null];
            for (const s of scripts) {
              const fn = s?.sourceFunctionName || s?.invoker || 'frame-work';
              const src = s?.sourceURL ? String(s.sourceURL).split('/').pop() : 'script';
              const dur = Math.max(1, Math.round((s?.duration || entry.duration || 10) * 1000));
              buffer.push({
                stackTrace: ['browser', 'render-loop', window.location.pathname || '/', String(src), String(fn)],
                value: dur,
              });
            }
          }
        });
        loafObs.observe({ type: 'long-animation-frame', buffered: true });
      }
      const obsTypes = ['longtask', 'measure'].filter((t) => supported.includes(t));
      if (obsTypes.length > 0) {
        const obs = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            const duration = Math.max(1, Math.round(entry.duration));
            const attribution = entry.attribution?.[0]?.containerName || entry.attribution?.[0]?.name || entry.name || 'script';
            buffer.push({
              stackTrace: ['browser', 'main-thread', entry.entryType || 'longtask', String(attribution)],
              value: duration * 1000,
            });
          }
        });
        obs.observe({ entryTypes: obsTypes });
      }
    }
  } catch {}

  const postSamples = (profileType, samples) => {
    if (!samples || samples.length === 0) return;
    const payload = JSON.stringify({ profileType, serviceName: SERVICE_NAME, samples });
    fetch(PROFILE_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-project-id': PROJECT_ID,
        'x-service-name': SERVICE_NAME,
        'x-profile-type': profileType,
      },
      body: payload,
      keepalive: payload.length < 60000,
    }).catch(() => {});
  };

  const flush = async () => {
    const cpuSamples = buffer.splice(0, buffer.length);

    // Sample navigation/paint/resource timings when no blocking tasks were buffered
    if (cpuSamples.length === 0) {
      const route = window.location.pathname || '/';
      const nav = performance.getEntriesByType('navigation')[0];
      if (nav) {
        cpuSamples.push({
          stackTrace: ['browser', 'page-lifecycle', route, 'dom-interactive'],
          value: Math.max(1000, Math.round((nav.domInteractive || 50) * 1000)),
        });
      }
      const resources = performance.getEntriesByType('resource').slice(-10);
      for (const r of resources) {
        const name = String(r.name || '').split('?')[0].split('/').pop() || r.initiatorType || 'asset';
        if (name && !String(r.name || '').includes('/profiles/v1/profiles')) {
          cpuSamples.push({
            stackTrace: ['browser', 'network-parse', route, r.initiatorType || 'fetch', name],
            value: Math.max(1000, Math.round((r.duration || 5) * 1000)),
          });
        }
      }
    }

    if (profilerInstance && typeof profilerInstance.stop === 'function') {
      try {
        const trace = await profilerInstance.stop();
        if (trace?.samples && Array.isArray(trace.frames) && Array.isArray(trace.stacks)) {
          for (const sample of trace.samples.slice(0, 500)) {
            const chain = [];
            let stackId = sample.stackId;
            while (stackId !== undefined && trace.stacks[stackId]) {
              const st = trace.stacks[stackId];
              const frame = trace.frames[st.frameId];
              if (frame?.name) chain.unshift(frame.name);
              stackId = st.parentId;
            }
            if (chain.length > 0) {
              cpuSamples.push({ stackTrace: ['browser', ...chain], value: 10000 });
            }
          }
        }
        const ProfilerCtor = window.Profiler;
        profilerInstance = typeof ProfilerCtor === 'function'
          ? new ProfilerCtor({ sampleInterval: 10, maxBufferSize: 1000 })
          : null;
      } catch {}
    }

    postSamples('cpu', cpuSamples);

    const mem = performance.memory;
    if (mem?.usedJSHeapSize) {
      const route = window.location.pathname || '/';
      postSamples('memory', [
        {
          stackTrace: ['browser', 'v8-heap', route, 'usedJSHeapSize'],
          value: Math.round(mem.usedJSHeapSize),
        },
        ...(mem.totalJSHeapSize
          ? [{
              stackTrace: ['browser', 'v8-heap', route, 'heapOverhead'],
              value: Math.max(1, Math.round(mem.totalJSHeapSize - mem.usedJSHeapSize)),
            }]
          : []),
      ]);
    }
  };

  setTimeout(() => { void flush(); }, 5000);
  setInterval(() => { void flush(); }, 30000);
}
