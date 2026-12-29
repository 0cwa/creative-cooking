import type { MLCEngineInterface } from '@mlc-ai/web-llm';

const IDLE_EVICT_MS = 10 * 60 * 1000;

let worker: Worker | null = null;
let probeDevice: { destroy?: () => void } | null = null;
let enginePromise: Promise<MLCEngineInterface> | null = null;
let loadedModel: string | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let generating = false;
let lifecycleListenersBound = false;

function clearIdleTimer(): void {
  if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function scheduleIdleEviction(): void {
  clearIdleTimer();
  if (generating || !enginePromise) return;
  idleTimer = setTimeout(() => {
    if (!generating) resetWebLlmEngine();
  }, IDLE_EVICT_MS);
}

function bindLifecycleListeners(): void {
  if (lifecycleListenersBound || typeof window === 'undefined') return;
  lifecycleListenersBound = true;
  window.addEventListener('pagehide', () => {
    resetWebLlmEngine();
  });
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden' && !generating && enginePromise) {
        // Release GPU memory promptly when the tab goes hidden and idle.
        resetWebLlmEngine();
      }
    });
  }
}

export function setWebLlmGenerating(busy: boolean): void {
  generating = busy;
  if (busy) clearIdleTimer();
  else scheduleIdleEviction();
}

export function resetWebLlmEngine(): void {
  clearIdleTimer();
  probeDevice?.destroy?.();
  probeDevice = null;
  worker?.terminate();
  worker = null;
  enginePromise = null;
  loadedModel = null;
}

export async function ensureWebLlmEngine(
  model: string,
  onStatus?: (status: string) => void,
  signal?: AbortSignal
): Promise<MLCEngineInterface> {
  bindLifecycleListeners();
  if (enginePromise && loadedModel === model) {
    scheduleIdleEviction();
    return enginePromise;
  }

  resetWebLlmEngine();
  loadedModel = model;

  const onAbort = () => {
    resetWebLlmEngine();
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  enginePromise = (async () => {
    const webllm = await import('@mlc-ai/web-llm');
    const nextWorker = new Worker(new URL('./webllm.worker', window.location.href));
    worker = nextWorker;

    let rejectOnWorkerCrash: ((error: Error) => void) | null = null;
    const workerCrash = new Promise<never>((_resolve, reject) => {
      rejectOnWorkerCrash = reject;
    });

    const handleWorkerFailure = (reason: string) => {
      if (worker === nextWorker) resetWebLlmEngine();
      rejectOnWorkerCrash?.(new Error(reason));
    };

    nextWorker.onerror = (event) => {
      const detail = event instanceof ErrorEvent && event.message ? event.message : 'Worker error';
      handleWorkerFailure(`WebLLM worker crashed: ${detail}`);
    };
    nextWorker.onmessageerror = () => {
      handleWorkerFailure('WebLLM worker message serialization error');
    };

    // Monitor WebGPU device loss on a lightweight probe if supported so the engine
    // evicts cleanly instead of handing out a poisoned worker on the next turn.
    const nav = navigator as Navigator & {
      gpu?: {
        requestAdapter(): Promise<{ requestDevice(): Promise<{ lost: Promise<{ reason?: string }>; destroy?: () => void }> } | null>;
      };
    };
    if (nav.gpu?.requestAdapter) {
      void nav.gpu.requestAdapter()
        .then((adapter) => adapter?.requestDevice())
        .then((device) => {
          if (!device) return;
          if (worker !== nextWorker) {
            device.destroy?.();
            return;
          }
          probeDevice = device;
          if (!device.lost) return;
          void device.lost.then((info) => {
            if (worker === nextWorker && probeDevice === device && info?.reason !== 'destroyed') {
              resetWebLlmEngine();
            }
          });
        })
        .catch(() => {});
    }

    const engine = await Promise.race([
      webllm.CreateWebWorkerMLCEngine(nextWorker, model, {
        initProgressCallback: (report) => {
          const percent = Math.round(report.progress * 100);
          onStatus?.(report.text || `Loading local model… ${percent}%`);
        },
        logLevel: 'WARN'
      }),
      workerCrash
    ]);
    rejectOnWorkerCrash = null;
    return engine;
  })();

  try {
    const engine = await enginePromise;
    if (signal?.aborted) {
      resetWebLlmEngine();
      throw new DOMException('The request was cancelled.', 'AbortError');
    }
    scheduleIdleEviction();
    return engine;
  } catch (error) {
    resetWebLlmEngine();
    throw error;
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}
