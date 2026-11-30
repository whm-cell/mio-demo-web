import { AssetSha256 } from "./asset-sha256.js";

const encoder = new TextEncoder();
const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let i = 0; i < 8; i++)
    value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value >>> 0;
});
function crcUpdate(crc, bytes) {
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  return crc >>> 0;
}
const fail = (message) => {
  throw new Error(message);
};
export function safeMediaUrl(value) {
  const url = new URL(value);
  if (
    url.username ||
    url.password ||
    url.hash ||
    (url.protocol !== "https:" &&
      !(
        url.protocol === "http:" &&
        ["127.0.0.1", "localhost"].includes(url.hostname)
      ))
  )
    fail("媒体地址无效");
  return url.href;
}
function pathBytes(path, directory) {
  if (
    typeof path !== "string" ||
    directory !== path.endsWith("/") ||
    path.startsWith("/") ||
    /[\\\u0000-\u001f\u007f:]/u.test(path)
  )
    fail("下载清单路径无效");
  const segments = (directory ? path.slice(0, -1) : path).split("/");
  if (
    segments.some((segment) => !segment || segment === "." || segment === "..")
  )
    fail("下载清单路径无效");
  const bytes = encoder.encode(path);
  if (bytes.length > 65535) fail("下载路径过长");
  return bytes;
}
function header(length, signature) {
  const bytes = new Uint8Array(length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, signature, true);
  return { bytes, view };
}

// STORE + ZIP64 keeps the download uncompressed and supports archives over 4 GiB.
// Only the central directory (bounded by the backend's 5000-node manifest) is retained.
export async function streamAssetZip({
  manifest,
  writable,
  resolve,
  signal,
  onProgress = () => {},
  fetchFile = fetch,
}) {
  let offset = 0n,
    transferred = 0,
    complete = 0;
  const entries = [];
  const write = async (bytes) => {
    signal?.throwIfAborted();
    await writable.write(bytes);
    offset += BigInt(bytes.length);
  };
  try {
    if (
      manifest.manifestVersion !== 1 ||
      !Array.isArray(manifest.files) ||
      !Array.isArray(manifest.directories) ||
      manifest.files.length + manifest.directories.length > 5000
    )
      fail("下载清单无效");
    const paths = new Set();
    for (const item of [...manifest.directories, ...manifest.files]) {
      const directory = item.path?.endsWith("/");
      pathBytes(item.path, directory);
      const key = item.path.replace(/\/$/, "").normalize("NFC").toLowerCase();
      if (paths.has(key)) fail("下载清单路径重复");
      paths.add(key);
    }
    for (const item of [
      ...manifest.directories.map((item) => ({ ...item, directory: true })),
      ...manifest.files,
    ]) {
      signal?.throwIfAborted();
      const directory = item.directory === true,
        name = pathBytes(item.path, directory);
      const size = directory ? 0 : item.sizeBytes;
      if (
        !Number.isSafeInteger(size) ||
        size < 0 ||
        (!directory && !/^[0-9a-f]{64}$/.test(item.sha256))
      )
        fail("下载清单缺少已核验的大小或摘要");
      const start = offset;
      const local = header(30 + name.length + 20, 0x04034b50),
        lv = local.view;
      lv.setUint16(4, 45, true);
      lv.setUint16(6, 0x0808, true);
      lv.setUint16(12, 33, true);
      lv.setUint32(18, 0xffffffff, true);
      lv.setUint32(22, 0xffffffff, true);
      lv.setUint16(26, name.length, true);
      lv.setUint16(28, 20, true);
      local.bytes.set(name, 30);
      lv.setUint16(30 + name.length, 1, true);
      lv.setUint16(32 + name.length, 16, true);
      lv.setBigUint64(34 + name.length, BigInt(size), true);
      lv.setBigUint64(42 + name.length, BigInt(size), true);
      await write(local.bytes);
      let crc = 0xffffffff,
        read = 0;
      if (!directory) {
        let ticket = item;
        const renew = async () => {
          const next = await resolve(item.source, { signal });
          if (
            next.assetId !== item.assetId ||
            next.sizeBytes !== item.sizeBytes ||
            next.sha256 !== item.sha256
          )
            fail("文件在下载期间发生变化，请重新生成下载清单");
          return next;
        };
        if (
          !Number.isFinite(Date.parse(ticket.expiresAt)) ||
          Date.parse(ticket.expiresAt) <= Date.now() + 15000
        )
          ticket = await renew();
        let response = await fetchFile(safeMediaUrl(ticket.downloadUrl), {
          credentials: "omit",
          signal,
          cache: "no-store",
        });
        if (response.status === 401 || response.status === 403) {
          await response.body?.cancel();
          ticket = await renew();
          response = await fetchFile(safeMediaUrl(ticket.downloadUrl), {
            credentials: "omit",
            signal,
            cache: "no-store",
          });
        }
        if (!response.ok || !response.body) {
          await response.body?.cancel();
          fail(`文件读取失败（HTTP ${response.status}）`);
        }
        const reader = response.body.getReader(),
          sha = new AssetSha256();
        try {
          while (true) {
            signal?.throwIfAborted();
            const { done, value } = await reader.read();
            if (done) break;
            read += value.length;
            if (read > size) fail("文件大小与下载清单不一致");
            crc = crcUpdate(crc, value);
            sha.update(value);
            await write(value);
            transferred += value.length;
            onProgress({
              transferred,
              totalBytes: manifest.totalBytes,
              complete,
              fileCount: manifest.files.length,
              path: item.path,
            });
          }
          if (read !== size || sha.hex() !== item.sha256)
            fail("文件完整性校验失败，已中止 ZIP");
        } finally {
          await reader.cancel().catch(() => {});
          reader.releaseLock();
        }
        complete++;
      }
      crc = (crc ^ 0xffffffff) >>> 0;
      const descriptor = header(24, 0x08074b50);
      descriptor.view.setUint32(4, crc, true);
      descriptor.view.setBigUint64(8, BigInt(size), true);
      descriptor.view.setBigUint64(16, BigInt(size), true);
      await write(descriptor.bytes);
      entries.push({ name, size, crc, start, directory });
    }
    const centralStart = offset;
    for (const item of entries) {
      const { name, size, crc, start, directory } = item;
      const central = header(46 + name.length + 28, 0x02014b50),
        v = central.view;
      v.setUint16(4, 45, true);
      v.setUint16(6, 45, true);
      v.setUint16(8, 0x0808, true);
      v.setUint16(14, 33, true);
      v.setUint32(16, crc, true);
      v.setUint32(20, 0xffffffff, true);
      v.setUint32(24, 0xffffffff, true);
      v.setUint16(28, name.length, true);
      v.setUint16(30, 28, true);
      v.setUint32(38, directory ? 16 : 0, true);
      v.setUint32(42, 0xffffffff, true);
      central.bytes.set(name, 46);
      v.setUint16(46 + name.length, 1, true);
      v.setUint16(48 + name.length, 24, true);
      v.setBigUint64(50 + name.length, BigInt(size), true);
      v.setBigUint64(58 + name.length, BigInt(size), true);
      v.setBigUint64(66 + name.length, start, true);
      await write(central.bytes);
    }
    const centralSize = offset - centralStart,
      endOffset = offset;
    const end = header(56, 0x06064b50),
      ev = end.view;
    ev.setBigUint64(4, 44n, true);
    ev.setUint16(12, 45, true);
    ev.setUint16(14, 45, true);
    ev.setBigUint64(24, BigInt(entries.length), true);
    ev.setBigUint64(32, BigInt(entries.length), true);
    ev.setBigUint64(40, centralSize, true);
    ev.setBigUint64(48, centralStart, true);
    await write(end.bytes);
    const locator = header(20, 0x07064b50);
    locator.view.setBigUint64(8, endOffset, true);
    locator.view.setUint32(16, 1, true);
    await write(locator.bytes);
    const classic = header(22, 0x06054b50);
    classic.view.setUint16(8, 0xffff, true);
    classic.view.setUint16(10, 0xffff, true);
    classic.view.setUint32(12, 0xffffffff, true);
    classic.view.setUint32(16, 0xffffffff, true);
    await write(classic.bytes);
    signal?.throwIfAborted();
    await writable.close();
    onProgress({
      transferred,
      totalBytes: manifest.totalBytes,
      complete,
      fileCount: manifest.files.length,
      done: true,
    });
  } catch (error) {
    await writable.abort(error).catch(() => {});
    throw error;
  }
}
