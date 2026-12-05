// The pack's ZIP directory, read from the picked File without reading the file whole (plans/release/builds/
// 01-web-layer.md): the end record, then the central directory (ZIP64 too); an entry's bytes come later as a
// File.slice of its data (pack-worker.js inflates them). Stored (0) and deflated (8) entries only.

const EOCD = 0x06054b50, EOCD64 = 0x06064b50, LOCATOR64 = 0x07064b50, CENTRAL = 0x02014b50, LOCAL = 0x04034b50;

async function bytesOf(file, start, end) {
  return new DataView(await file.slice(start, end).arrayBuffer());
}

function u64(view, at) {
  return Number(view.getBigUint64(at, true));
}

// { entries: Map(path -> {path, method, offset (local header), compressed, size}), comment }
export async function readZipDirectory(file) {
  const tailSize = Math.min(file.size, 65557);  // the end record (22) + the longest comment
  const tail = await bytesOf(file, file.size - tailSize, file.size);
  let eocd = -1;
  for (let i = tail.byteLength - 22; i >= 0; --i) {
    if (tail.getUint32(i, true) === EOCD) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error(`${file.name} is not a ZIP file`);
  let count = tail.getUint16(eocd + 10, true);
  let dirSize = tail.getUint32(eocd + 12, true);
  let dirOffset = tail.getUint32(eocd + 16, true);
  if (dirOffset === 0xffffffff || count === 0xffff) {
    const loc = eocd - 20;
    if (loc < 0 || tail.getUint32(loc, true) !== LOCATOR64) throw new Error('ZIP64 locator missing');
    const at = u64(tail, loc + 8);
    const rec = await bytesOf(file, at, at + 56);
    if (rec.getUint32(0, true) !== EOCD64) throw new Error('ZIP64 end record missing');
    count = u64(rec, 32);
    dirSize = u64(rec, 40);
    dirOffset = u64(rec, 48);
  }
  const dir = await bytesOf(file, dirOffset, dirOffset + dirSize);
  const decoder = new TextDecoder();
  const entries = new Map();
  let at = 0;
  for (let i = 0; i < count; ++i) {
    if (dir.getUint32(at, true) !== CENTRAL) throw new Error('ZIP central directory is damaged');
    const method = dir.getUint16(at + 10, true);
    let compressed = dir.getUint32(at + 20, true);
    let size = dir.getUint32(at + 24, true);
    const nameLength = dir.getUint16(at + 28, true);
    const extraLength = dir.getUint16(at + 30, true);
    const commentLength = dir.getUint16(at + 32, true);
    let offset = dir.getUint32(at + 42, true);
    const path = decoder.decode(new Uint8Array(dir.buffer, dir.byteOffset + at + 46, nameLength));
    // ZIP64 sizes and offset, in that order, for the fields that overflowed.
    let x = at + 46 + nameLength;
    const extraEnd = x + extraLength;
    while (x + 4 <= extraEnd) {
      const id = dir.getUint16(x, true), len = dir.getUint16(x + 2, true);
      if (id === 0x0001) {
        let y = x + 4;
        if (size === 0xffffffff) { size = u64(dir, y); y += 8; }
        if (compressed === 0xffffffff) { compressed = u64(dir, y); y += 8; }
        if (offset === 0xffffffff) { offset = u64(dir, y); y += 8; }
      }
      x += 4 + len;
    }
    if (!path.endsWith('/')) entries.set(path, { path, method, offset, compressed, size });
    at = extraEnd + commentLength;
  }
  return { entries };
}

// Where an entry's data starts: after its local header, whose name and extra lengths can differ from the
// central directory's.
export async function dataStart(file, entry) {
  const head = await bytesOf(file, entry.offset, entry.offset + 30);
  if (head.getUint32(0, true) !== LOCAL) throw new Error(`ZIP entry ${entry.path} is damaged`);
  return entry.offset + 30 + head.getUint16(26, true) + head.getUint16(28, true);
}

// An entry's bytes, inflated (DecompressionStream: no inflater shipped).
export async function readEntry(file, entry) {
  const start = await dataStart(file, entry);
  const blob = file.slice(start, start + entry.compressed);
  if (entry.method === 0) return new Uint8Array(await blob.arrayBuffer());
  if (entry.method !== 8) throw new Error(`ZIP entry ${entry.path}: compression ${entry.method} not supported`);
  const stream = blob.stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const out = new Uint8Array(await new Response(stream).arrayBuffer());
  if (out.byteLength !== entry.size) throw new Error(`ZIP entry ${entry.path}: ${out.byteLength} bytes, not ${entry.size}`);
  return out;
}
