import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { AssetSha256 } from "../public/asset-sha256.js";
import { safeMediaUrl, streamAssetZip } from "../public/asset-downloads.js";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
function memoryWriter() {
  const chunks = [];
  let closed = false,
    aborted = false;
  return {
    chunks,
    get closed() {
      return closed;
    },
    get aborted() {
      return aborted;
    },
    async write(bytes) {
      chunks.push(Buffer.from(bytes));
    },
    async close() {
      closed = true;
    },
    async abort() {
      aborted = true;
    },
  };
}
function file(path, bytes, changes = {}) {
  return {
    path,
    filename: path.split("/").at(-1),
    assetId: "asset-" + path,
    source: { kind: "personal_library", libraryItemId: "logical-" + path },
    sizeBytes: bytes.length,
    sha256: digest(bytes),
    downloadUrl: "https://cos.example.test/" + encodeURIComponent(path),
    expiresAt: new Date(Date.now() + 300000).toISOString(),
    ...changes,
  };
}
const manifestFor = (files) => ({
  manifestVersion: 1,
  directories: [{ path: "素材/" }, { path: "素材/空目录/" }],
  files,
  totalBytes: files.reduce((n, f) => n + f.sizeBytes, 0),
});
function stream(bytes, size = 137) {
  let offset = 0;
  return new ReadableStream({
    pull(controller) {
      if (offset >= bytes.length) {
        controller.close();
        return;
      }
      controller.enqueue(bytes.subarray(offset, offset + size));
      offset += size;
    },
  });
}

test("incremental SHA-256 matches Node on padding boundaries, arbitrary chunks, and a large media buffer", () => {
  for (const size of [
    0,
    1,
    3,
    55,
    56,
    63,
    64,
    65,
    127,
    128,
    4097,
    1024 * 1024,
  ]) {
    const bytes = randomBytes(size);
    for (const step of [1, 17, 64, 8191]) {
      const hash = new AssetSha256();
      for (let i = 0; i < bytes.length; i += step)
        hash.update(bytes.subarray(i, i + step));
      assert.equal(hash.hex(), digest(bytes), `size=${size},chunk=${step}`);
      assert.equal(hash.hex(), digest(bytes));
      assert.throws(() => hash.update(new Uint8Array()));
    }
  }
});

test("ZIP64 archive extracts Unicode paths, empty folders and independent shared-original copies with exact digests", async () => {
  const bytes = randomBytes(100003),
    a = file("素材/中文.png", bytes),
    b = file("素材/中文 (2).png", bytes),
    writer = memoryWriter();
  const progress = [];
  await streamAssetZip({
    manifest: manifestFor([a, b]),
    writable: writer,
    resolve: () => assert.fail("unexpired tickets"),
    fetchFile: async () => new Response(stream(bytes)),
    onProgress: (value) => progress.push(value),
  });
  assert.equal(writer.closed, true);
  assert.equal(writer.aborted, false);
  assert.equal(progress.at(-1).transferred, bytes.length * 2);
  assert.equal(progress.at(-1).done, true);
  const directory = await mkdtemp(join(tmpdir(), "mio-zip-"));
  try {
    const target = join(directory, "output.zip");
    await writeFile(target, Buffer.concat(writer.chunks));
    const result = JSON.parse(
      execFileSync(
        "python3",
        [
          "-c",
          "import zipfile,hashlib,json,sys; z=zipfile.ZipFile(sys.argv[1]); print(json.dumps({x.filename: {'size':x.file_size,'sha256':hashlib.sha256(z.read(x)).hexdigest(),'directory':x.is_dir()} for x in z.infolist()}))",
          target,
        ],
        { encoding: "utf8" },
      ),
    );
    assert.equal(result["素材/空目录/"].directory, true);
    assert.equal(result[a.path].sha256, digest(bytes));
    assert.equal(result[b.path].sha256, digest(bytes));
    assert.equal(Object.keys(result).length, 4);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("expires and STS rejection renew by stable source and preserve initial path", async () => {
  const bytes = Buffer.from("original"),
    item = file("冻结文件名.png", bytes),
    writer = memoryWriter();
  let fetches = 0,
    renewals = 0;
  await streamAssetZip({
    manifest: manifestFor([item]),
    writable: writer,
    resolve: async (source) => {
      renewals++;
      assert.deepEqual(source, item.source);
      return {
        ...item,
        filename: "后来改名.png",
        downloadUrl: "https://cos.example.test/renewed",
      };
    },
    fetchFile: async (url) => {
      fetches++;
      return fetches === 1
        ? new Response("expired", { status: 403 })
        : new Response(bytes);
    },
  });
  assert.equal(fetches, 2);
  assert.equal(renewals, 1);
  assert.equal(writer.closed, true);
  const expired = file("old.mp3", bytes, { expiresAt: "2000-01-01T00:00:00Z" });
  await streamAssetZip({
    manifest: manifestFor([expired]),
    writable: memoryWriter(),
    resolve: async () => ({
      ...expired,
      expiresAt: new Date(Date.now() + 300000).toISOString(),
    }),
    fetchFile: async () => new Response(bytes),
  });
});

test("identity change, size/hash mismatch, CORS and cancellation abort without finalizing a partial archive", async () => {
  const bytes = Buffer.from("123456789"),
    item = file("中文.mp3", bytes);
  const scenarios = [
    {
      item: { ...item, expiresAt: "2000-01-01" },
      resolve: async () => ({ ...item, assetId: "changed" }),
      fetchFile: () => assert.fail("identity mismatch must not read"),
    },
    { fetchFile: async () => new Response(Buffer.from("123456788")) },
    { fetchFile: async () => new Response(Buffer.from("too short")) },
    {
      fetchFile: async () =>
        new Response(Buffer.from("too long ----------------")),
    },
    {
      fetchFile: async () => {
        throw new TypeError("CORS");
      },
    },
    {
      fetchFile: async () => new Response("denied", { status: 403 }),
      resolve: async () => item,
    },
    { signal: AbortSignal.abort() },
  ];
  for (const scenario of scenarios) {
    const writer = memoryWriter();
    await assert.rejects(
      streamAssetZip({
        manifest: manifestFor([scenario.item || item]),
        writable: writer,
        resolve: async () => item,
        fetchFile: async () => new Response(bytes),
        ...scenario,
      }),
    );
    assert.equal(writer.aborted, true);
    assert.equal(writer.closed, false);
  }
});

test("path traversal and duplicate names are rejected before writing any bytes", async () => {
  for (const path of [
    "../escape.png",
    "/root.png",
    "a//b.png",
    "a/./b.png",
    "a\\b.png",
    "C:/drive.png",
  ]) {
    const writer = memoryWriter();
    await assert.rejects(
      streamAssetZip({
        manifest: manifestFor([file(path, Buffer.alloc(0))]),
        writable: writer,
        resolve: () => {},
        fetchFile: () => {},
      }),
    );
    assert.equal(writer.chunks.length, 0);
  }
  for (const url of [
    "javascript:alert(1)",
    "file:///tmp/a",
    "https://name:password@cos.test/a",
    "http://cos.example/a",
  ])
    assert.throws(() => safeMediaUrl(url));
});
