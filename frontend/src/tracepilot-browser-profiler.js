// Browser-safe Continuous Profiling (W3C JS Self-Profiling + LongTask + Heap)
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

  // 2. Universal Main-Thread LongTask & Script Attribution fallback
  try {
    if (typeof PerformanceObserver === 'function') {
      const obs = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const duration = Math.max(1, Math.round(entry.duration));
          const attribution = entry.attribution?.[0]?.containerName || entry.attribution?.[0]?.name || 'script';
          buffer.push({
            stackTrace: ['browser', 'main-thread', entry.entryType || 'longtask', String(attribution)],
            value: duration * 1000,
          });
        }
      });
      obs.observe({ entryTypes: ['longtask', 'measure'] });
    }
  } catch {}

  const postSamples = (profileType, samples) => {
    if (!samples || samples.length === 0) return;
    fetch(PROFILE_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-project-id': PROJECT_ID,
        'x-service-name': SERVICE_NAME,
        'x-profile-type': profileType,
      },
      body: JSON.stringify({ profileType, serviceName: SERVICE_NAME, samples }),
      keepalive: true,
    }).catch(() => {});
  };

  const flush = async () => {
    const cpuSamples = buffer.splice(0, buffer.length);

    // Sample initial navigation + paint if buffer had no longtasks yet
    if (cpuSamples.length === 0) {
      const nav = performance.getEntriesByType('navigation')[0];
      if (nav) {
        cpuSamples.push({
          stackTrace: ['browser', 'page-lifecycle', window.location.pathname || '/'],
          value: Math.max(1000, Math.round((nav.domInteractive || 50) * 1000)),
        });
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
      postSamples('memory', [
        {
          stackTrace: ['browser', 'v8-heap', window.location.pathname || '/'],
          value: Math.round(mem.usedJSHeapSize),
        },
      ]);
    }
  };

  setTimeout(() => { void flush(); }, 5000);
  setInterval(() => { void flush(); }, 30000);
}
