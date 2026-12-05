// The settings panel's choices (plans/release/builds/08-web-toggles.md, docs/WEB.md): the graphics preset
// (data/graphics.json's levels), the time of day (data/sky_presets/) and the car (data/vehicles/<name>.handling.json),
// kept in the browser's localStorage; a page parameter (?graphics=, ?sky=, ?car=) wins over the saved choice for
// that visit and isn't saved. No DOM here, so node can run it (tools/web/settings_check_test.mjs).

// The levels, as the desktop's Graphics window (F2) has them; what each changes in a line. Max is master's
// default (2026-12-03, "leave max as the default").
export const GRAPHICS = [
  { id: 'max', label: 'Max', note: 'as the desktop ships it' },
  { id: 'high', label: 'High', note: 'the same picture, lighter shaders and far shadows (shaders: on restart)' },
  { id: 'medium', label: 'Medium', note: 'softer shadows and clouds, the 3D picture at 85 %' },
  { id: 'low', label: 'Low', note: 'blocky shadows to 200 m, fewer lamps, the 3D picture at 70 %' },
];

// The sky presets that are a time of day ('' is lighting.json's own sky, the game's default).
export const TIMES = [
  { id: '', label: 'Day (the game\'s own sky)' },
  { id: 'morning', label: 'Morning' },
  { id: 'midday', label: 'Midday' },
  { id: 'golden_hour', label: 'Golden hour' },
  { id: 'sunset', label: 'Sunset' },
  { id: 'dusk', label: 'Dusk' },
  { id: 'blue_hour', label: 'Blue hour' },
  { id: 'night', label: 'Night' },
];

// The drivable cars (data/vehicles/*.handling.json); a pack offers those it holds (web/index.json's "cars").
export const CARS = [
  { id: 'hero_mx5nd', label: 'MX-5 ND' },
  { id: 'hero_roadster', label: 'MX-5 NA' },
  { id: 'hero_rx7', label: 'RX-7 FD' },
  { id: 'hero_punto', label: 'Grande Punto' },
  { id: 'hero_panda', label: 'Panda' },
  { id: 'hero_mustang', label: 'Mustang' },
];

export const DEFAULTS = { graphics: 'max', sky: '', car: 'hero_mx5nd' };
export const STORAGE_KEY = 'driftio.settings';
const CHOICES = { graphics: GRAPHICS, sky: TIMES, car: CARS };

function valid(name, value) {
  return typeof value === 'string' && CHOICES[name].some((c) => c.id === value);
}

// The settings for this visit: { values, from }, `from` naming each one's source ('page' for a parameter, 'saved',
// 'default'). `params`: a URLSearchParams; `stored`: localStorage's text (null when none). A parameter for a sky
// outside TIMES is kept (the desktop's other presets: survey, the front_* views); any other bad value falls back.
export function loadSettings(params, stored) {
  let saved = {};
  try {
    saved = stored ? JSON.parse(stored) : {};
  } catch {
    saved = {};
  }
  const values = {}, from = {};
  for (const name of Object.keys(DEFAULTS)) {
    const asked = params.get(name);
    if (asked !== null && (valid(name, asked) || (name === 'sky' && /^[\w-]+$/.test(asked)))) {
      values[name] = asked;
      from[name] = 'page';
    } else if (saved && valid(name, saved[name])) {
      values[name] = saved[name];
      from[name] = 'saved';
    } else {
      values[name] = DEFAULTS[name];
      from[name] = 'default';
    }
  }
  return { values, from };
}

// What localStorage keeps after the player picked `value` for `name`: the saved settings with that one changed.
export function savedText(stored, name, value) {
  let saved = {};
  try {
    saved = stored ? JSON.parse(stored) : {};
  } catch {
    saved = {};
  }
  if (!saved || typeof saved !== 'object') saved = {};
  saved[name] = value;
  return JSON.stringify(saved);
}

// The cars a pack can drive: its index's list ("cars", 08 on), else the CARS whose baked model it holds.
export function packCars(index) {
  if (Array.isArray(index.cars)) return CARS.filter((c) => index.cars.includes(c.id)).map((c) => c.id);
  const paths = new Set(index.entries.map((e) => e.path));
  return CARS.filter((c) => paths.has(`assets/vehicles/${c.id}.dmf`)).map((c) => c.id);
}

// The game's command line for the settings: --graphics, --sky (none for the game's own) and --car.
export function settingsArgs(values) {
  const args = ['--graphics', values.graphics, '--car', values.car];
  if (values.sky) args.push('--sky', values.sky);
  return args;
}

// The restart's words for what waits on it (driftio_web_set_graphics's "restart": RestartKeys' names).
const RESTART_WORDS = { shader_variants: 'the shader path', sun_shadow_taps: 'the soft-shadow edge',
                        anisotropy: 'texture filtering' };
export function restartWords(keys) {
  return keys.map((k) => RESTART_WORDS[k] || k).join(', ');
}
