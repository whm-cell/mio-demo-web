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

test("ZIP resumes a broken stream at the verified byte offset without buffering the file", async () => {
  const bytes = randomBytes(100003),
    item = file("媒体.png", bytes),
    writer = memoryWriter(),
    calls = [],
    progress = [];
  let sent = false;
  await streamAssetZip({
    manifest: manifestFor([item]),
    writable: writer,
    resolve: () => assert.fail("ticket remains valid"),
    fetchFile: async (_url, options) => {
      calls.push(options.headers?.Range || null);
      if (calls.length === 1)
        return new Response(
          new ReadableStream({
            pull(controller) {
              if (!sent) {
                sent = true;
                controller.enqueue(bytes.subarray(0, 8192));
              } else controller.error(new TypeError("connection lost"));
            },
          }),
        );
      return new Response(stream(bytes.subarray(8192)), {
        status: 206,
        headers: {
          "Content-Range": `bytes 8192-${bytes.length - 1}/${bytes.length}`,
        },
      });
    },
    onProgress: (value) => progress.push(value),
  });
  assert.deepEqual(calls, [null, "bytes=8192-"]);
  assert.equal(progress.at(-1).transferred, bytes.length);
  const directory = await mkdtemp(join(tmpdir(), "mio-zip-resume-"));
  try {
    const target = join(directory, "output.zip");
    await writeFile(target, Buffer.concat(writer.chunks));
    const hash = execFileSync(
      "python3",
      [
        "-c",
        "import zipfile,hashlib,sys;print(hashlib.sha256(zipfile.ZipFile(sys.argv[1]).read('媒体.png')).hexdigest())",
        target,
      ],
      { encoding: "utf8" },
    ).trim();
    assert.equal(hash, digest(bytes));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("ZIP retries temporary fetch errors with a fixed limit and rejects invalid range responses", async () => {
  const bytes = Buffer.from("abcdefghij"),
    item = file("a.png", bytes);
  let attempts = 0;
  const success = memoryWriter();
  await streamAssetZip({
    manifest: manifestFor([item]),
    writable: success,
    resolve: () => {},
    fetchFile: async () => {
      attempts++;
      if (attempts === 1) throw new TypeError("network");
      if (attempts === 2) return new Response("unavailable", { status: 503 });
      return new Response(bytes);
    },
  });
  assert.equal(attempts, 3);
  assert.equal(success.closed, true);
  for (const response of [
    () => new Response(bytes),
    () =>
      new Response(bytes.subarray(4), {
        status: 206,
        headers: { "Content-Range": "bytes 3-9/10" },
      }),
    () => new Response(bytes.subarray(4), { status: 206 }),
    () =>
      new Response(Buffer.from("XXXXXX"), {
        status: 206,
        headers: { "Content-Range": "bytes 4-9/10" },
      }),
  ]) {
    let count = 0;
    const writer = memoryWriter();
    await assert.rejects(
      streamAssetZip({
        manifest: manifestFor([item]),
        writable: writer,
        resolve: () => {},
        fetchFile: async () =>
          ++count === 1 ? new Response(bytes.subarray(0, 4)) : response(),
      }),
    );
    assert.equal(writer.aborted, true);
    assert.equal(writer.closed, false);
  }
  attempts = 0;
  const failed = memoryWriter();
  await assert.rejects(
    streamAssetZip({
      manifest: manifestFor([item]),
      writable: failed,
      resolve: () => {},
      fetchFile: async () => {
        attempts++;
        throw new TypeError("network");
      },
    }),
  );
  assert.equal(attempts, 3);
  assert.equal(failed.aborted, true);
});

test("ZIP renews an expired ticket during range resume without changing the logical file", async () => {
  const bytes = Buffer.from("abcdefghij"),
    item = file("a.png", bytes),
    ranges = [];
  let renewals = 0;
  const writer = memoryWriter();
  await streamAssetZip({
    manifest: manifestFor([item]),
    writable: writer,
    resolve: async (source) => {
      renewals++;
      assert.deepEqual(source, item.source);
      return { ...item, downloadUrl: "https://cos.example.test/new" };
    },
    fetchFile: async (_url, options) => {
      ranges.push(options.headers?.Range || null);
      if (ranges.length === 1) return new Response(bytes.subarray(0, 4));
      if (ranges.length === 2) return new Response("expired", { status: 403 });
      return new Response(bytes.subarray(4), {
        status: 206,
        headers: { "Content-Range": "bytes 4-9/10" },
      });
    },
  });
  assert.deepEqual(ranges, [null, "bytes=4-", "bytes=4-"]);
  assert.equal(renewals, 1);
  assert.equal(writer.closed, true);
});

test("ZIP does not retry when the user cancels or the local writer fails", async () => {
  const bytes = Buffer.from("abcdefghij"),
    item = file("a.png", bytes);
  let fetches = 0;
  const controller = new AbortController(),
    cancelled = memoryWriter();
  await assert.rejects(
    streamAssetZip({
      manifest: manifestFor([item]),
      writable: cancelled,
      signal: controller.signal,
      resolve: () => {},
      fetchFile: async () => {
        fetches++;
        return new Response(stream(bytes, 3));
      },
      onProgress: () => controller.abort(),
    }),
  );
  assert.equal(fetches, 1);
  assert.equal(cancelled.aborted, true);
  fetches = 0;
  let aborted = false;
  await assert.rejects(
    streamAssetZip({
      manifest: manifestFor([item]),
      resolve: () => {},
      writable: {
        write: async (part) => {
          if (part.length === bytes.length) throw new Error("disk full");
        },
        close: () => assert.fail("must not close"),
        abort: async () => {
          aborted = true;
        },
      },
      fetchFile: async () => {
        fetches++;
        return new Response(bytes);
      },
    }),
  );
  assert.equal(fetches, 1);
  assert.equal(aborted, true);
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
