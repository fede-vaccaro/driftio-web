// The web page (plans/release/builds/01-web-layer.md, 02-web-island.md, docs/WEB.md): the player picks the pack;
// what the game needs at the start goes into its file system and its images, decoded off this thread
// (pack-worker.js), into the game's memory; then the game starts on the pack's scene, in Play. One loading path:
// everything was baked beforehand (tools/web/pack.py), so nothing here parses a model.
//
// A streamed pack (the island, index format 2) installs only its start files; the game asks for the rest as the
// car moves (src/web/WebStream: Module.driftioFetch), and this page reads each entry from the ZIP in a worker and
// hands its bytes or decoded pixels back.
//
// The settings panel (web/settings.js, plans/release/builds/08-web-toggles.md, 13-web-display.md): the graphics
// preset, the render resolution, the time of day and the car, saved in localStorage; the preset and the sky apply
// while the game runs, the car, the resolution (and the preset's shader switches) on a restart of the game in the
// page, which keeps the pack's start files. The corner's buttons open the desktop's Graphics window (F2), the
// Panels overlay (and its dev tabs), and full screen (the browser's API, on a tap).
//
// The Panels overlay (plans/release/builds/10-web-clouds-panel.md, 14-web-dev-panels.md): the game's own panels
// (ImGui), opened by the Panels button and Tab; a tab each for the dev build's Lighting & fog, Effects and the
// floating windows (Physics, Props, Audio, Traffic, AI), and the clouds and handling whose edits are kept in
// localStorage through web/tuning-store.js, handed to the game before it starts and written back by it.
//
// window.__driftio is the page's state for the tests (tools/web/smoke_test.mjs, tools/web/island_test.mjs,
// tools/web/settings_test.mjs) and a curious console; on a streamed pack also stream(), teleport(x, z[, yawDeg]), held(),
// props() (tools/web/props_test.mjs), and textureAudit() on every pack; applied() (what the game runs with) once it runs.
import createDriftio from './driftio.js';
import { readZipDirectory, readEntry } from './zip.js';
import { packVersionError } from './release-check.js';
import { GRAPHICS, RESOLUTIONS, TIMES, CARS, DEFAULTS, STORAGE_KEY, loadSettings, savedText, packCars,
         settingsArgs, restartWords } from './settings.js';
import { tuningStore } from './tuning-store.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const debug = params.has('debug');
const storage = {  // localStorage, or nothing where the browser refuses it (a sandboxed frame, privacy settings)
  get() {
    try { return localStorage.getItem(STORAGE_KEY); } catch { return null; }
  },
  set(text) {
    try { localStorage.setItem(STORAGE_KEY, text); } catch { /* not kept: this visit only */ }
  },
};
// The Panels overlay's stored edits (web/tuning-store.js; plans/release/builds/10-web-clouds-panel.md).
const tuning = tuningStore(params, (() => { try { return localStorage; } catch { return null; } })());
const settings = loadSettings(params, storage.get());
const state = {
  settings: settings.values,  // what the panel shows (and the next start or restart uses)
  settingsFrom: settings.from,  // each one's source: page (a parameter), saved, default
  generation: 0,  // the game's start count: a restart drops what the last one asked for
  running: null,  // the graphics, sky and car the game was started (or last set) with
  phase: 'pick',  // pick, loading, running, failed
  errors: [],
  warnings: [],
  log: [],
  timings: {},
  pack: null,
  frames: 0,
  cpuMs: [],  // the game's CPU time per frame (StepFrame), the last 600
  frameMs: [],  // the browser's frame interval, the last 600
  textures: { checked: 0, mismatched: [] },
  fetches: { asked: 0, done: 0, failed: 0, bytes: 0, maxMs: 0 },
  status: null,  // the stream's last status (driftio_web_stream_status)
};
window.__driftio = state;

// The page's version (version.json, written when the module was configured); none (an older build folder): a
// development page, which checks no pack's version.
const pageVersion = fetch('version.json', { cache: 'no-store' })
  .then((r) => (r.ok ? r.json() : {}))
  .catch(() => ({}))
  .then((v) => {
    const version = typeof v.version === 'string' ? v.version : '';
    if (version) $('version').textContent = `driftio ${version}`;
    return { version, commit: v.commit || '' };
  });

function status(text) {
  $('status').textContent = text;
}

function fail(message) {
  state.phase = 'failed';
  state.errors.push(message);
  // The driver's own text (`Shader compile error [...]` / `Shader link error [...]`, with the line and, for a link
  // failure, the reason — e.g. ANGLE's "texture image units ... exceed 16") goes to stderr, which the page keeps in
  // state.log (printErr). Show it beside the thrown wrapper so a phone's report is self-serve.
  const driver = state.log.filter((line) => /shader (compile|link) error/i.test(line));
  if (driver.length) state.errors.push(...driver);
  $('overlay').classList.remove('gone');
  $('errors').hidden = false;
  $('errors').textContent = state.errors.join('\n');
  status('The game stopped.');
}

// A wasm out-of-memory abort named as one; anything else as itself.
function explain(message) {
  const text = String(message || '');
  if (/enlarge memory|out of memory|Cannot allocate|OOM|Aborted\(OOM\)/i.test(text))
    return `The game ran out of memory (${text}). Close other tabs, or open the page with ?budget_mb=800 for a ` +
           'shorter view.';
  return text;
}

window.addEventListener('error', (e) => fail(explain(`page error: ${e.message}`)));
window.addEventListener('unhandledrejection',
                        (e) => fail(explain(`page error: ${e.reason && (e.reason.message || e.reason)}`)));

// What the browser must have; each missing piece named.
// Every program now fits the 16 texture units WebGL 2 guarantees (plans/release/builds/12-texture-units: the lit
// family on 0-13, the sea on 0-15, the car on 0-12). A browser below 16 can't run the lit shader, so it is named
// here instead of a link error.
const LIT_SAMPLERS = 16;

function missingFeatures() {
  const missing = [];
  const gl = document.createElement('canvas').getContext('webgl2');
  if (!gl) missing.push('WebGL 2');
  else if (gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS) < LIT_SAMPLERS)
    missing.push(`${LIT_SAMPLERS} texture units in a shader (this one gives ` +
                 `${gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS)}; Chrome on Linux gives 32)`);
  if (typeof DecompressionStream === 'undefined') missing.push('DecompressionStream');
  if (typeof OffscreenCanvas === 'undefined') missing.push('OffscreenCanvas');
  if (typeof createImageBitmap === 'undefined') missing.push('createImageBitmap');
  if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Tag === 'undefined')
    missing.push('WebAssembly exceptions');
  return missing;
}

// --- The pack's entries, read by a few workers

class Readers {
  constructor(file, count) {
    this.file = file;
    this.queue = [];
    this.pending = new Map();
    this.nextId = 1;
    this.workers = [];
    for (let i = 0; i < count; ++i) {
      const worker = new Worker(new URL('./pack-worker.js', import.meta.url), { type: 'module' });
      worker.busy = 0;
      worker.onmessage = (event) => this.done(worker, event.data);
      worker.onerror = (e) => fail(`pack worker: ${e.message}`);
      this.workers.push(worker);
    }
  }
  // Resolves with the worker's result ({bytes} or {w, h, pixels, hash}); rejects with its error.
  read(entry, kind) {
    return new Promise((resolve, reject) => {
      this.queue.push({ entry, kind, resolve, reject });
      this.feed();
    });
  }
  get busy() {
    return this.queue.length + this.pending.size;
  }
  feed() {
    for (const worker of this.workers) {
      while (worker.busy < 2 && this.queue.length) {  // two in flight each: one reading while the other decodes
        const job = this.queue.shift();
        const id = this.nextId++;
        this.pending.set(id, job);
        ++worker.busy;
        worker.postMessage({ id, file: this.file, entry: job.entry, kind: job.kind });
      }
    }
  }
  done(worker, result) {
    --worker.busy;
    const job = this.pending.get(result.id);
    this.pending.delete(result.id);
    if (result.error) job.reject(new Error(result.error));
    else job.resolve(result);
    this.feed();
  }
  stop() {
    for (const worker of this.workers) worker.terminate();
  }
}

// --- Into the game

function mkdirs(FS, path) {
  const dir = path.substring(0, path.lastIndexOf('/'));
  if (dir) FS.mkdirTree(dir);
}

function copyIn(module, bytes) {
  // `>>> 0`: past 2 GB of heap a wasm32 pointer comes back to JS as a negative number (measured: the island's town
  // grows the heap to ~2.3 GB).
  const ptr = module._driftio_web_alloc(bytes.byteLength) >>> 0;
  if (!ptr) throw new Error(`out of memory: no room for ${(bytes.byteLength / 1e6).toFixed(1)} MB`);
  module.HEAPU8.set(bytes, ptr);
  return ptr;
}

// copyIn for the stream's asks while the game runs (plans/release/builds/09-web-physics-stutter.md): a big entry
// (a 151 MB town tile: ~24 ms in one go, a frame lost) copied in slices of SLICE_BYTES, a task each, so frames run
// between them. Resolves with the pointer, or null (freed) when the game restarted meanwhile. The heap is read again
// for every slice: an allocation between two may grow it, which replaces HEAPU8.
const SLICE_BYTES = 8 << 20;
const nextTask = () => new Promise((resolve) => {
  const channel = new MessageChannel();  // (setTimeout(0) is clamped to 4 ms once nested)
  channel.port1.onmessage = () => resolve();
  channel.port2.postMessage(0);
});
async function copyInSliced(module, bytes, generation) {
  const ptr = module._driftio_web_alloc(bytes.byteLength) >>> 0;
  if (!ptr) throw new Error(`out of memory: no room for ${(bytes.byteLength / 1e6).toFixed(1)} MB`);
  const slice = state.copyWhole ? bytes.byteLength : SLICE_BYTES;
  for (let at = 0; at < bytes.byteLength; at += slice) {
    if (at > 0) await nextTask();
    if (generation !== state.generation) {
      module._free(ptr);
      return null;
    }
    const end = Math.min(bytes.byteLength, at + slice);
    module.HEAPU8.set(bytes.subarray(at, end), ptr + at);
  }
  return ptr;
}

function checkImage(job, result) {
  ++state.textures.checked;
  if (result.hash !== job.hash || result.w !== job.w || result.h !== job.h) state.textures.mismatched.push(job.path);
}

// The game's asks while it runs (a streamed pack): the entry read and handed back by the request's id.
function serveFetches(module, readers, byPath) {
  module.driftioFetch = (id, path, image) => {
    const job = byPath.get(path);
    if (!job) {
      ++state.fetches.failed;
      module.ccall('driftio_web_fetch_failed', null, ['number', 'string'], [id, `the pack has no ${path}`]);
      return;
    }
    ++state.fetches.asked;
    const started = performance.now();
    const generation = state.generation;  // a restart since: the id is the last game's, dropped
    readers.read(job.zip, image ? 'image' : 'file').then(async (result) => {
      if (generation !== state.generation) return;
      const bytes = image ? result.pixels : result.bytes;
      if (image) checkImage(job, result);
      const ptr = await copyInSliced(module, bytes, generation);
      if (ptr === null) return;
      state.fetches.maxMs = Math.max(state.fetches.maxMs, performance.now() - started);
      ++state.fetches.done;
      state.fetches.bytes += bytes.byteLength;
      if (image) module._driftio_web_image_landed(id, result.w, result.h, ptr);
      else module._driftio_web_landed(id, ptr, bytes.byteLength);
    }).catch((e) => {
      if (generation !== state.generation) return;
      ++state.fetches.failed;
      const why = explain(e.message || String(e));
      if (/out of memory/.test(why)) fail(why);
      module.ccall('driftio_web_fetch_failed', null, ['number', 'string'], [id, why]);
    });
  };
}

async function start(file) {
  const t0 = performance.now();
  state.phase = 'loading';
  $('progress').hidden = false;
  status('Reading the pack…');

  const { entries } = await readZipDirectory(file);
  // The version check first, so the desktop's pack picked here is named as such (web/release-check.js).
  const page = await pageVersion;
  const manifestEntry = entries.get('assets/release.json');
  let manifest = null, manifestError = null;
  if (manifestEntry) {
    try {
      manifest = JSON.parse(new TextDecoder().decode(await readEntry(file, manifestEntry)));
    } catch (e) {
      manifestError = 'not JSON';
    }
  }
  state.release = { page: page.version, pack: manifest };
  const versionError = packVersionError(page.version, manifest, manifestError);
  if (versionError) throw new Error(versionError);
  const indexEntry = entries.get('web/index.json');
  if (!indexEntry) throw new Error(`${file.name} is not a driftio web pack (no web/index.json in it)`);
  const index = JSON.parse(new TextDecoder().decode(await readEntry(file, indexEntry)));
  if (index.format !== 1 && index.format !== 2)
    throw new Error(`the pack's format is ${index.format}; this page reads formats 1 and 2`);
  const streamed = index.format === 2 && !!index.stream;
  state.pack = { name: file.name, bytes: file.size, entries: index.entries.length, commit: index.commit,
                 made: index.made, scene: index.scene, streamed };
  const all = index.entries.map((e) => {
    const zip = entries.get(e.path);
    if (!zip) throw new Error(`the pack lists ${e.path} but doesn't hold it`);
    return { ...e, zip };
  });
  const jobs = streamed ? all.filter((e) => e.start) : all;
  const byPath = new Map(all.map((e) => [e.path, e]));
  state.timings.directoryMs = performance.now() - t0;

  status('Starting the game…');
  const canvas = $('canvas');
  const module = await createDriftio({
    canvas,
    print: (text) => {
      state.log.push(text);
      console.log(text);
      if (/^driftio: can't drive/.test(text)) fail(text);  // the game would wait for a car that never comes
    },
    printErr: (text) => { state.log.push(text); console.warn(text); },
    onAbort: (what) => fail(explain(`the game stopped: ${what}`)),
    onDriftioError: (message) => fail(explain(message)),
    onDriftioFrame: (frame, cpuMs, speedKmh) => onFrame(frame, cpuMs, speedKmh),
    driftioTuning: tuning,  // the game writes its Tuning edits through it (src/web/WebTuningOverlay)
    // The tests' environment (window.__driftio.env, set before the pack is picked: DRIFTIO_AUTOPILOT and the like),
    // in place before the game's start-up reads it.
    preRun: [(m) => Object.assign(m.ENV, state.env || {})],
  });
  state.timings.moduleMs = performance.now() - t0;

  const readers = new Readers(file, Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 1)));
  const total = jobs.reduce((n, j) => n + j.zip.size, 0);
  const share = streamed ? 0.2 : 1.0;  // a streamed pack's start files are the bar's first fifth
  let landed = 0, decodeMs = 0;
  status(`Loading ${jobs.length} files…`);
  await Promise.all(jobs.map(async (job) => {
    const result = await readers.read(job.zip, job.kind === 'image' ? 'image' : 'file');
    const path = '/' + job.path;
    if (job.kind === 'image') {
      decodeMs += result.decodeMs;
      checkImage(job, result);
      module.ccall('driftio_web_put_image', null, ['string', 'number', 'number', 'number'],
                   [path, result.w, result.h, copyIn(module, result.pixels)]);
    } else {
      mkdirs(module.FS, path);
      module.FS.writeFile(path, result.bytes);
    }
    landed += job.zip.size;
    $('bar').style.width = `${(100 * share * landed / Math.max(total, 1)).toFixed(1)}%`;
    status(`Loading the start files: ${(landed / 1e6).toFixed(0)} of ${(total / 1e6).toFixed(0)} MB`);
  }));
  state.timings.packMs = performance.now() - t0;
  state.timings.decodeMs = decodeMs;
  if (streamed) {
    serveFetches(module, readers, byPath);
    // The stream's settings from the page's parameters (docs/WEB.md, "Page parameters").
    for (const name of ['draw_ring', 'collision_ring', 'ready_ring', 'budget_mb', 'frame_ms', 'in_flight',
                        'step_mb']) {
      if (params.has(name))
        module.ccall('driftio_web_stream_setting', null, ['string', 'number'], [name, Number(params.get(name))]);
    }
    // ?step_mb=0: the old whole steps, the page's copies whole too (the stutter test's "before").
    if (params.has('step_mb') && Number(params.get('step_mb')) === 0) state.copyWhole = true;
    state.stream = () => {
      const text = module.ccall('driftio_web_stream_status', 'string', [], []);
      return text ? JSON.parse(text) : null;
    };
    state.teleport = (x, z, yawDeg) => (yawDeg === undefined ? module._driftio_web_teleport(x, z)
                                                              : module._driftio_web_teleport_facing(x, z, yawDeg));
    state.held = () => module._driftio_web_car_held() !== 0;
    state.props = () => {  // the pieces the car can hit and the car boxes near it (tools/web/props_test.mjs)
      const text = module.ccall('driftio_web_props_status', 'string', [], []);
      return text ? JSON.parse(text) : null;
    };
  } else {
    readers.stop();
  }
  state.textureAudit = () => ({
    checked: state.textures.checked,
    mismatched: state.textures.mismatched.slice(),
    white: state.stream ? (state.stream()?.images.misses ?? 0) : 0,
  });

  status(streamed ? 'Loading the island around the car…' : 'Starting…');
  // The cars this pack can drive; a saved or asked one it lacks gives way to the pack's own, else the default.
  state.packCars = packCars(index);
  if (!state.packCars.includes(state.settings.car)) {
    const fallback = [index.car, DEFAULTS.car, state.packCars[0]].find((c) => c && state.packCars.includes(c));
    state.settingsNote = `This pack has no ${carLabel(state.settings.car)}: driving the ${carLabel(fallback)}.`;
    state.settings.car = fallback;
  }
  showPanel();
  state.scene = index.scene;
  state.timings.mainStartMs = performance.now() - t0;
  for (const [name, text] of Object.entries(state.files || {})) {  // the tests' files (an autopilot route)
    mkdirs(module.FS, name);
    module.FS.writeFile(name, text);
  }
  state.module = module;
  state.args = gameArgs();
  state.running = { ...state.settings };
  // The saved Tuning edits, read by the game as it starts (and kept by it for a restart).
  module.ccall('driftio_web_tuning_preload', null, ['string', 'number'], [tuning.load() || '', tuning.enabled ? 1 : 0]);
  module.callMain(state.args);
}

// --- The Panels overlay (src/web/WebTuningOverlay: the game's own ImGui panels, a tab each)

function toggleTuning(fromKey) {
  const module = state.module;
  if (!module || state.phase !== 'running') return -1;
  return module.ccall('driftio_web_tuning_toggle', 'number', ['number'], [fromKey ? 1 : 0]);
}

// For the tests and a curious console: the overlay's state, edits as the panel makes them, the reset, slow frames.
state.tuning = {
  store: tuning,
  toggle: () => toggleTuning(false),
  status: () => {
    const text = state.module ? state.module.ccall('driftio_web_tuning_status', 'string', [], []) : '';
    return text ? JSON.parse(text) : null;
  },
  edit: (keys) => state.module.ccall('driftio_web_tuning_edit', 'number', ['string'], [JSON.stringify(keys)]) === 1,
  resetClouds: () => state.module.ccall('driftio_web_tuning_reset_clouds', null, [], []),
  fakeMs: (ms) => state.module.ccall('driftio_web_tuning_fake_ms', null, ['number'], [ms]),
  // The handling of the car being driven (plans/release/builds/11-web-handling-panel.md): fields as its tab sets
  // them ({'tires.grip_mult': 1.4}; 1 all taken, 0 not all, -1 no car), a field or ('') the car back to its default,
  // everything back, the tab shown, and the launch-and-brake run on a copy of the car.
  editHandling: (fields) => state.module.ccall('driftio_web_tuning_edit_handling', 'number', ['string'],
                                               [JSON.stringify(fields)]),
  resetHandling: (field = '') => state.module.ccall('driftio_web_tuning_reset_handling', null, ['string'], [field]),
  resetAll: () => state.module.ccall('driftio_web_tuning_reset_all', null, [], []),
  tab: (panel) => state.module.ccall('driftio_web_tuning_tab', null, ['string'], [panel]),
  launchBrake: () => {
    const text = state.module ? state.module.ccall('driftio_web_tuning_launch_brake', 'string', [], []) : '';
    return text ? JSON.parse(text) : null;
  },
};

$('tuning-button').addEventListener('click', () => {
  toggleTuning(false);
  $('canvas').focus();  // the keys drive again at once
});

// The Dev button: the overlay on its Dev windows tab (the dev build's floating windows), the tabs one to the right.
state.dev = {
  open: () => (state.module ? state.module.ccall('driftio_web_dev_open', 'number', [], []) : 0),
  panel: (name, on) => (state.module
    ? state.module.ccall('driftio_web_dev_panel', 'number', ['string', 'number'], [name, on ? 1 : 0]) : 0),
  status: () => {
    const text = state.module ? state.module.ccall('driftio_web_dev_status', 'string', [], []) : '';
    return text ? JSON.parse(text) : null;
  },
};
$('dev-button').addEventListener('click', () => {
  state.dev.open();
  $('canvas').focus();
});
// --- The desktop's Graphics window (F2) from the page (plans/release/builds/13-web-display.md)

// The game's own per-effect window (src/tools/GraphicsPanel.cpp), drawn by it: the preset, a row per effect, the
// keys that wait for a restart, the pass times. The page's Graphics level (a preset, kept in localStorage) is the
// other, simpler control; on the web nothing is written to a file, so a custom choice lasts the visit.
function toggleGraphics() {
  const module = state.module;
  if (!module || state.phase !== 'running') return 0;
  return module.ccall('driftio_web_graphics_toggle', 'number', [], []);
}
state.graphics = { toggle: toggleGraphics };
$('graphics-button').addEventListener('click', () => {
  toggleGraphics();
  $('canvas').focus();  // the keys drive again at once
});

// --- Full screen (the browser's Fullscreen API, which needs a tap)

// The canvas already fills the viewport; this takes the browser's own toolbars away. Landscape is asked for where
// the browser allows it (a phone held upright otherwise). Esc leaves it, as the browser's own control does.
const fullscreenElement = () => document.fullscreenElement || document.webkitFullscreenElement;
function fullscreenAvailable() {
  const el = document.documentElement;
  return !!(el.requestFullscreen || el.webkitRequestFullscreen);
}
function updateFullscreenButton() {
  const on = !!fullscreenElement();
  $('fullscreen-button').textContent = on ? 'Exit full screen' : 'Full screen';
  $('fullscreen-button').setAttribute('aria-pressed', on ? 'true' : 'false');
}
async function toggleFullscreen() {
  const el = document.documentElement;
  try {
    if (fullscreenElement()) {
      await (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    } else {
      await (el.requestFullscreen || el.webkitRequestFullscreen).call(el);
      // Best effort: the lock needs full screen and a mobile browser that allows it.
      try { screen.orientation.lock('landscape').catch(() => {}); } catch { /* not offered here */ }
    }
  } catch {
    state.settingsNote = 'The browser refused full screen here.';
    showPanel();
  }
  updateFullscreenButton();
}
$('fullscreen-button').addEventListener('click', toggleFullscreen);
for (const name of ['fullscreenchange', 'webkitfullscreenchange'])
  document.addEventListener(name, updateFullscreenButton);
if (!fullscreenAvailable()) $('fullscreen-button').hidden = true;
updateFullscreenButton();

// Tab opens and closes it; the browser's own Tab (the focus moving off the game) is stopped. Not while a field of the
// page's settings has the focus (there Tab moves between them as usual).
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Tab' || e.ctrlKey || e.altKey || e.metaKey || state.phase !== 'running') return;
  if (e.target instanceof Element && e.target.closest('#settings-float')) return;
  e.preventDefault();
  if (!e.repeat) toggleTuning(true);
}, true);

// The drawing buffer's size (--resolution): the canvas's own for "native", else the picked 1920x1080 and the like.
// The canvas's CSS fills the screen either way, so a fixed size is scaled to it.
function renderSize() {
  const canvas = $('canvas');
  const picked = state.settings.resolution;
  if (picked && picked !== 'native') {
    const [w, h] = picked.split('x').map(Number);
    if (w >= 64 && h >= 64) return { w, h };
  }
  return { w: Math.max(64, canvas.clientWidth), h: Math.max(64, canvas.clientHeight) };
}

// The game's command line: the pack's scene in Play at the picked render size, the settings, the desktop's flags the
// page passes on (?aa=, ?ssao=, ?time-of-day=).
function gameArgs() {
  const size = renderSize();
  const args = ['--scene', state.scene, '--play', '--resolution', `${size.w}x${size.h}`,
                ...settingsArgs(state.settings)];
  for (const flag of ['aa', 'ssao', 'time-of-day']) {
    if (params.has(flag)) args.push(`--${flag}`, params.get(flag));
  }
  // SSAO off unless asked (?ssao=on): it reads the ambient target it blends into, which WebGL refuses, so on the
  // web it would cost its passes and change nothing (docs/WEB.md, "What the web leaves out").
  if (!params.has('ssao')) args.push('--ssao', 'off');
  return args;
}

// --- The settings panel (web/settings.js)

const carLabel = (id) => (CARS.find((c) => c.id === id) || { label: id }).label;

function fillSelect(select, choices, value) {
  select.replaceChildren(...choices.map((c) => {
    const option = document.createElement('option');
    option.value = c.id;
    option.textContent = c.label;
    if (c.note) option.title = c.note;
    return option;
  }));
  if (!choices.some((c) => c.id === value)) {  // a sky asked by name that isn't a time of day (?sky=survey)
    const option = document.createElement('option');
    option.value = value;
    option.textContent = value;
    select.append(option);
  }
  select.value = value;
}

// The selects as the settings are, the cars the pack lacks disabled, the note and the restart button.
function showPanel() {
  fillSelect($('set-graphics'), GRAPHICS, state.settings.graphics);
  fillSelect($('set-resolution'), RESOLUTIONS, state.settings.resolution);
  fillSelect($('set-sky'), TIMES, state.settings.sky);
  fillSelect($('set-car'), CARS, state.settings.car);
  for (const option of $('set-car').options) {
    const missing = state.packCars && !state.packCars.includes(option.value);
    option.disabled = !!missing;
    if (missing) option.textContent = `${carLabel(option.value)} (not in this pack)`;
  }
  const busy = state.phase === 'loading';
  for (const select of $('settings').querySelectorAll('select')) select.disabled = busy;
  const restart = restartNeeded();
  $('restart').hidden = state.phase !== 'running' || !restart;
  const resChanged = state.running && state.settings.resolution !== state.running.resolution;
  const resLabel = (RESOLUTIONS.find((c) => c.id === state.settings.resolution) || { label: state.settings.resolution });
  $('restart').textContent = state.running && state.settings.car !== state.running.car
    ? `Restart with the ${carLabel(state.settings.car)}`
    : resChanged ? `Restart at ${resLabel.label}` : 'Restart now';
  $('settings-note').textContent = state.settingsNote || (restart ? `${restart} on a restart (a few seconds; the ` +
    'pack stays loaded).' : '');
}

// What waits for a restart, in words, or '' (the car; the preset's switches read when the game starts).
function restartNeeded() {
  if (state.phase !== 'running' || !state.running) return '';
  const parts = [];
  if (state.settings.resolution !== state.running.resolution) {
    const r = RESOLUTIONS.find((c) => c.id === state.settings.resolution);
    parts.push(`the ${r ? r.label : state.settings.resolution} resolution`);
  }
  if (state.settings.car !== state.running.car) parts.push(`the ${carLabel(state.settings.car)}`);
  if (state.waitingSwitches && state.waitingSwitches.length) parts.push(restartWords(state.waitingSwitches));
  return parts.length ? parts.join(' and ').replace(/^./, (c) => c.toUpperCase()) : '';
}

function onSetting(name, value) {
  state.settings[name] = value;
  state.settingsFrom[name] = 'saved';
  storage.set(savedText(storage.get(), name, value));
  state.settingsNote = '';
  const module = state.module;
  if (state.phase === 'running' && module) {
    if (name === 'graphics') {
      const reply = JSON.parse(module.ccall('driftio_web_set_graphics', 'string', ['string'], [value]));
      if (reply.ok) {
        state.running.graphics = value;
        state.waitingSwitches = reply.restart;
      } else state.settingsNote = `The game refused the preset ${value}.`;
    } else if (name === 'sky') {
      if (module.ccall('driftio_web_set_sky', 'number', ['string'], [value])) state.running.sky = value;
      else state.settingsNote = `The game has no sky called ${value}.`;
    }
  }
  showPanel();
}

// The game made again in the page with the settings (another car, the shader switches): the old one's models,
// textures and collision go, the pack's start files and images stay; the loading bar until the new one drives.
function restart() {
  const module = state.module;
  if (!module || state.phase !== 'running') return;
  ++state.generation;
  state.phase = 'loading';
  state.waitingSwitches = [];
  state.settingsNote = '';
  readyFrom = performance.now();
  readyKey = 'restartMs';
  state.frames = 0;
  state.cpuMs = [];
  state.frameMs = [];
  state.fetches = { asked: 0, done: 0, failed: 0, bytes: 0, maxMs: 0 };
  $('settings-float').hidden = true;
  $('settings-button').hidden = true;
  $('tuning-button').hidden = true;
  $('dev-button').hidden = true;
  $('graphics-button').hidden = true;
  $('stats').hidden = true;
  $('overlay').classList.remove('gone');
  $('bar').style.width = '20%';
  status(`Starting again with the ${carLabel(state.settings.car)}…`);
  showPanel();
  state.args = gameArgs();
  state.running = { ...state.settings };
  state.restarting = true;  // the old game's last frames don't count (its stream would read as ready)
  // After this frame's paint, so the overlay shows while the old game goes and the new one is made.
  requestAnimationFrame(() => setTimeout(() => {
    const ok = module.ccall('driftio_web_restart', 'number', ['string'], [state.args.join('\n')]);
    state.restarting = false;
    if (!ok) fail('The game could not start again; reload the page and pick the pack.');
  }, 0));
}

state.applied = () => {
  const text = state.module ? state.module.ccall('driftio_web_settings', 'string', [], []) : '';
  return text ? JSON.parse(text) : null;
};
state.restart = restart;

for (const select of $('settings').querySelectorAll('select'))
  select.addEventListener('change', (e) => onSetting(e.target.name, e.target.value));
$('restart').addEventListener('click', restart);
$('settings-button').addEventListener('click', () => {
  $('settings-float').hidden = !$('settings-float').hidden;
  if ($('settings-float').hidden) $('canvas').focus();
});
showPanel();

// The canvas as just drawn (called inside the game's frame, before the browser shows it, while the drawing buffer
// still holds the picture): its mean brightness and the share of pixels that aren't near-black, on a small copy.
function sampleCanvas() {
  const small = document.createElement('canvas');
  small.width = 96;
  small.height = 54;
  const ctx = small.getContext('2d', { willReadFrequently: true });
  ctx.drawImage($('canvas'), 0, 0, small.width, small.height);
  const px = ctx.getImageData(0, 0, small.width, small.height).data;
  let sum = 0, lit = 0, sq = 0;
  const n = px.length / 4;
  for (let i = 0; i < px.length; i += 4) {
    const y = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
    sum += y;
    sq += y * y;
    if (y > 12) ++lit;
  }
  const mean = sum / n;
  return { mean, stddev: Math.sqrt(Math.max(0, sq / n - mean * mean)), lit: lit / n, frame: state.frames };
}

function showGame() {
  state.phase = 'running';
  state.timings[readyKey === 'restartMs' ? 'restartFirstFrameMs' : 'firstFrameMs'] = performance.now() - readyFrom;
  $('overlay').classList.add('gone');
  $('stats').hidden = false;
  // The settings behind the corner's button from here (web/settings.js).
  if ($('settings').parentElement !== $('settings-float')) $('settings-float').append($('settings'));
  $('settings-button').hidden = false;
  $('tuning-button').hidden = false;
  $('dev-button').hidden = false;
  $('graphics-button').hidden = false;
  showPanel();
  $('canvas').focus();
}

// The loading bar while the start ring streams in; the streaming badge after.
function showStream(s) {
  if (!s) return;
  const held = state.held();
  if (state.phase === 'loading') {
    const m = s.models;
    const done = (m.installed + s.collision.in) / Math.max(1, m.wanted + s.collision.wanted);
    $('bar').style.width = `${(20 + 80 * Math.min(1, done)).toFixed(1)}%`;
    status(`Loading the island around the car: ${m.installed} of ${m.wanted} models, ${s.collision.in} of ` +
           `${s.collision.wanted} ground pieces, ${s.landedMB.toFixed(0)} MB read`);
    if (s.ready && !held) {
      state.timings[readyKey] = performance.now() - readyFrom;
      showGame();
    }
  }
  const busy = s.requests + s.models.working + s.landings;
  $('streaming').hidden = state.phase !== 'running' || (busy === 0 && !held);
  $('streaming').textContent = held ? 'loading the ground here…' : `streaming ${busy}`;
}

let lastFrameAt = 0;
function onFrame(frame, cpuMs, speedKmh) {
  if (state.restarting) return;
  const now = performance.now();
  state.speedKmh = speedKmh;
  if (state.wantSample) {
    state.wantSample = false;
    state.sample = sampleCanvas();
  }
  if (frame === 0 && !state.stream) showGame();
  else if (frame > 0) {
    state.frameMs.push(now - lastFrameAt);
    if (state.frameMs.length > 600) state.frameMs.shift();
  }
  lastFrameAt = now;
  state.frames = frame + 1;
  state.cpuMs.push(cpuMs);
  if (state.cpuMs.length > 600) state.cpuMs.shift();
  if (state.stream && (frame % 10 === 0 || state.phase === 'loading')) {
    state.status = state.stream();
    showStream(state.status);
  }
  if (frame % 30 === 0 && state.frameMs.length) {
    const avg = (a) => a.reduce((t, x) => t + x, 0) / a.length;
    const max = (a) => a.reduce((t, x) => Math.max(t, x), 0);
    let text = `${(1000 / avg(state.frameMs)).toFixed(0)} fps · game ${avg(state.cpuMs).toFixed(1)} ms`;
    const s = state.status;
    if (debug && s) {  // ?debug: the stream's numbers
      text += `\nframe max ${max(state.frameMs).toFixed(0)} ms · stream ${s.frameWorkMs.toFixed(1)} ms a frame` +
              ` (longest step ${s.maxStepMs.toFixed(0)} ms: ${s.maxStepWhat})` +
              `\ncell ${s.focusCell.join(',')} · ${s.cells.drawn} cells drawn · models ${s.models.installed}/` +
              `${s.models.wanted} (${s.models.meshMB.toFixed(0)} MB mesh, ${s.models.pixelsMB.toFixed(0)} MB pixels)` +
              `\ncollision ${s.collision.chunks} chunks, ${(s.collision.triangles / 1e6).toFixed(2)} M triangles` +
              ` · queue ${s.requests} asked, ${s.landings} landed, ${s.models.working} working` +
              `\nheap ${s.heap.usedMB.toFixed(0)} MB used of ${s.heap.sizeMB.toFixed(0)} · pixels held ` +
              `${s.images.held} (${s.images.heldMB.toFixed(0)} MB) · white ${s.images.misses}`;
    }
    $('stats').textContent = text;
  }
}

let readyFrom = 0;  // when the pack was picked, or the last restart asked for
let readyKey = 'readyMs';  // the timing the ready moment goes in: readyMs, restartMs
$('pack').addEventListener('change', (event) => {
  const file = event.target.files[0];
  if (!file) return;
  readyFrom = performance.now();
  const missing = missingFeatures();
  if (missing.length) return fail(`This browser lacks ${missing.join(', ')}: try a current Chrome, Edge or Firefox.`);
  start(file).catch((e) => fail(explain(e.message || String(e))));
});
