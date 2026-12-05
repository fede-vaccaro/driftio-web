// The pack's reader off the page's thread (plans/release/builds/01-web-layer.md, docs/WEB.md): an entry's bytes
// from the picked File (a slice, inflated), and for an image its pixels, decoded by the browser into a WebGL
// texture on an OffscreenCanvas and read back: RGBA8, bottom row first, as the game's own decoder gives them.
// Never a 2D canvas: it premultiplies by alpha, and the ground masks and the normal maps keep data there.
import { readEntry } from './zip.js';

let gl = null, texture = null, framebuffer = null;

function context() {
  if (!gl) {
    gl = new OffscreenCanvas(1, 1).getContext('webgl2', { premultipliedAlpha: false, antialias: false });
    if (!gl) throw new Error('no WebGL 2 in a worker (OffscreenCanvas)');
    texture = gl.createTexture();
    framebuffer = gl.createFramebuffer();
  }
  return gl;
}

// FNV-1a, 32-bit, over the pixels: tools/web/bake.cpp hashes the desktop's decode the same way.
function fnv1a(bytes) {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; ++i) {
    h ^= bytes[i];
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

async function decode(bytes, path) {
  const type = /\.jpe?g$/i.test(path) ? 'image/jpeg' : 'image/png';
  const bitmap = await createImageBitmap(new Blob([bytes], { type }), {
    premultiplyAlpha: 'none',
    colorSpaceConversion: 'none',
    imageOrientation: 'flipY',  // bottom row first, as GL (and the game's decoder) wants
  });
  const g = context();
  const w = bitmap.width, h = bitmap.height;
  g.bindTexture(g.TEXTURE_2D, texture);
  g.texImage2D(g.TEXTURE_2D, 0, g.RGBA8, w, h, 0, g.RGBA, g.UNSIGNED_BYTE, bitmap);
  bitmap.close();
  g.bindFramebuffer(g.FRAMEBUFFER, framebuffer);
  g.framebufferTexture2D(g.FRAMEBUFFER, g.COLOR_ATTACHMENT0, g.TEXTURE_2D, texture, 0);
  const pixels = new Uint8Array(w * h * 4);
  g.readPixels(0, 0, w, h, g.RGBA, g.UNSIGNED_BYTE, pixels);
  g.bindFramebuffer(g.FRAMEBUFFER, null);
  g.texImage2D(g.TEXTURE_2D, 0, g.RGBA8, 1, 1, 0, g.RGBA, g.UNSIGNED_BYTE, null);  // let the big one go
  return { w, h, pixels };
}

self.onmessage = async (event) => {
  const { id, file, entry, kind } = event.data;
  try {
    const started = performance.now();
    const bytes = await readEntry(file, entry);
    const read = performance.now();
    if (kind === 'image') {
      const { w, h, pixels } = await decode(bytes, entry.path);
      self.postMessage({ id, w, h, pixels, hash: fnv1a(pixels), readMs: read - started,
                         decodeMs: performance.now() - read }, [pixels.buffer]);
    } else {
      self.postMessage({ id, bytes, readMs: read - started }, [bytes.buffer]);
    }
  } catch (e) {
    self.postMessage({ id, error: `${entry.path}: ${e.message || e}` });
  }
};
