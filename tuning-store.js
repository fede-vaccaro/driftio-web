// The Tuning overlay's store (plans/release/builds/10-web-clouds-panel.md, docs/WEB.md): one JSON blob in the
// browser's localStorage, "driftio.tuning.v1": {"version": 1, "clouds": {...}, "handling": {...}}, a section per
// panel of the game's Tuning overlay (src/web/WebTuningOverlay). The game reads it once when it starts (the page
// hands it in: driftio_web_tuning_preload) and writes it back through save(), 0.75 s after the last edit; it checks
// every value itself, so a bad blob is ignored there, never trusted here. ?tuning=default: nothing is read or written
// this visit (a way out of a bad state, and the tests'). No DOM here, so node can run it.

export const TUNING_KEY = 'driftio.tuning.v1';
export const TUNING_VERSION = 1;

// `params`: the page's URLSearchParams; `storage`: localStorage or a stand-in ({getItem, setItem, removeItem}); null
// where the browser refuses it (then nothing lasts past the visit).
export function tuningStore(params, storage) {
  const enabled = params.get('tuning') !== 'default';
  const get = () => {
    try { return storage ? storage.getItem(TUNING_KEY) : null; } catch { return null; }
  };
  const set = (text) => {
    try { if (storage) storage.setItem(TUNING_KEY, text); } catch { /* not kept: this visit only */ }
  };
  return {
    enabled,
    // The stored text, or null (none, or ?tuning=default).
    load() {
      return enabled ? get() : null;
    },
    // The game's whole blob (it keeps the sections it doesn't edit as they came).
    save(text) {
      if (enabled && typeof text === 'string') set(text);
    },
    // One section gone ('clouds', 'handling'), or every one with none named; read by the game on its next start.
    reset(section) {
      if (!enabled) return;
      if (!section) {
        try { if (storage) storage.removeItem(TUNING_KEY); } catch { /* nothing to remove */ }
        return;
      }
      let blob = null;
      try { blob = JSON.parse(get() || 'null'); } catch { blob = null; }
      if (!blob || typeof blob !== 'object' || Array.isArray(blob)) return;
      delete blob[section];
      set(JSON.stringify(blob));
    },
  };
}
