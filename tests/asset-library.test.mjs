import assert from "node:assert/strict";
import test from "node:test";
import { createAssetLibrary } from "../public/asset-library.js";
import { assetApi, putPersonalFile } from "../public/asset-api.js";
import { createDomFixture } from "./fixtures/dom.mjs";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const folder = {
  kind: "folder",
  folderId: "folder",
  name: "我的文件夹",
  revision: "0",
};
const file = {
  kind: "file",
  libraryItemId: "file",
  assetId: "asset",
  name: "图片.png",
  contentType: "image/png",
  size: 12,
  revision: "0",
};

test("asset client sends exact backend contracts and directs personal bytes to COS without app relay", async () => {
  const original = globalThis.fetch,
    calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return new Response("{}");
  };
  try {
    await assetApi.history({
      mediaType: "image",
      q: "must-not-leak",
      limit: 30,
    });
    assert.equal(
      calls.at(-1).url,
      "/api/v1/asset-history?mediaType=image&limit=30",
    );
    await assetApi.search({ q: "中文 %_&?", folderId: "ignore" });
    assert.equal(
      new URL(calls.at(-1).url, "https://mio.test").searchParams.get("q"),
      "中文 %_&?",
    );
    await assetApi.location("stable-id", { limit: 30, folderId: "ignore" });
    assert.equal(
      calls.at(-1).url,
      "/api/v1/personal-library/items/stable-id/location?limit=30",
    );
    await assetApi.rename(file, "改名.png");
    assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
      baseRevision: "0",
      name: "改名.png",
    });
    await assetApi.importCanvas({
      requestId: "stable",
      sources: [{ kind: "personal_library", libraryItemId: "file" }],
    });
    assert.equal(calls.at(-1).url, "/api/v1/canvas-project-imports");
    await assetApi.canvasResults("canvas", "画布/节点");
    assert.equal(
      calls.at(-1).url,
      `/api/v1/canvases/canvas/nodes/${Buffer.from("画布/节点").toString("base64url")}/results`,
    );
    await assetApi.canvasResolve("canvas", ["asset"]);
    assert.equal(calls.at(-1).url, "/api/v1/canvases/canvas/assets/resolve");
    assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
      assetIds: ["asset"],
    });
    await assetApi.restore({ requestId: "same", batchIds: ["batch"] });
    assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
      requestId: "same",
      batchIds: ["batch"],
    });
    await putPersonalFile(
      {
        uploadUrl: "https://cos.example.test/private",
        uploadHeaders: { "x-cos-acl": "private" },
      },
      new File(["a"], "a.png", { type: "image/png" }),
    );
    assert.equal(calls.at(-1).url, "https://cos.example.test/private");
    assert.equal(calls.at(-1).init.credentials, "omit");
    assert.equal(calls.at(-1).init.headers["x-cos-acl"], "private");
  } finally {
    globalThis.fetch = original;
  }
});

test("history filters, directory pagination, search and logout discard stale data and selection", async () => {
  const dom = createDomFixture(),
    requests = [];
  let pending;
  const api = {
    history: async (input) => {
      requests.push(input);
      return {
        items: [
          {
            historyId: "history",
            assetId: "asset",
            displayName: "成功.png",
            mediaType: "image",
            completedAt: null,
            original: { sizeBytes: 12 },
          },
        ],
        nextCursor: null,
      };
    },
    nodes: async (input) => {
      requests.push(input);
      return {
        items: input.cursor ? [file] : [folder],
        breadcrumbs: [],
        nextCursor: input.cursor ? null : "next",
      };
    },
    search: async (input) => {
      requests.push(input);
      return { items: [file], nextCursor: null };
    },
    recycle: () =>
      new Promise((resolve) => {
        pending = resolve;
      }),
  };
  const controller = createAssetLibrary({ document: dom.document, api });
  controller.setContext({ userId: "owner", mode: "dev" });
  controller.activate(true, "history");
  await tick();
  assert.equal(controller.state.items.length, 1);
  assert.ok(
    dom.document
      .getElementById("assetGrid")
      .textContent.includes("完成时间未知"),
  );
  dom.document.getElementById("assetMediaType").value = "video";
  await dom.document.getElementById("assetMediaType").dispatch("change");
  await tick();
  assert.equal(requests.at(-1).mediaType, "video");
  controller.activate(true, "library");
  await tick();
  await controller.load(true);
  assert.equal(controller.state.items.length, 2);
  assert.equal(requests.at(-1).cursor, "next");
  dom.document.getElementById("assetSelectAll").checked = true;
  await dom.document.getElementById("assetSelectAll").dispatch("change");
  assert.equal(controller.state.selected.size, 2);
  dom.document.getElementById("assetSearch").value = "图片";
  await dom.document.getElementById("assetSearchForm").dispatch("submit");
  await tick();
  assert.equal(requests.at(-1).q, "图片");
  assert.equal(controller.state.selected.size, 0);
  controller.activate(true, "recycle");
  await tick();
  controller.setContext({ mode: "dev" });
  pending({ items: [{ batchId: "old", name: "旧账号" }], nextCursor: null });
  await tick();
  assert.equal(controller.state.items.length, 0);
  assert.ok(
    dom.document.getElementById("assetEmptyTitle").textContent.includes("登录"),
  );
  assert.equal(controller.state.selected.size, 0);
});

test("imported canvas previews its saved current result using canvas authorization", async () => {
  const dom = createDomFixture(),
    calls = [];
  const api = {
    history: async () => ({
      items: [
        {
          historyId: "h",
          assetId: "a",
          displayName: "图",
          mediaType: "image",
          original: {},
        },
      ],
      nextCursor: null,
    }),
    importCanvas: async () => ({
      canvasId: "canvas",
      inputToNode: [{ nodeId: "节点" }],
    }),
    canvas: async () => ({
      title: "画布",
      document: {
        records: [
          {
            id: "节点",
            type: "free-canvas-node",
            props: { nodeType: "image", label: "图" },
          },
        ],
      },
    }),
    canvasResults: async (...args) => {
      calls.push(["results", ...args.slice(0, 2)]);
      return { currentResult: { assetId: "a" } };
    },
    canvasResolve: async (...args) => {
      calls.push(["resolve", ...args.slice(0, 2)]);
      return {
        items: [
          {
            assetId: "a",
            available: true,
            downloadUrl: "https://example.test/image",
          },
        ],
      };
    },
  };
  const controller = createAssetLibrary({ document: dom.document, api });
  controller.setContext({ userId: "owner", mode: "dev" });
  controller.activate(true, "history");
  await tick();
  const select = dom.document.getElementById("assetSelectAll");
  select.checked = true;
  await select.dispatch("change");
  await dom.document.getElementById("assetCanvas").click();
  await dom.document.getElementById("assetDialogAccept").click();
  await tick();
  const link = dom.document
    .getElementById("assetStatus")
    .querySelector("button");
  assert.ok(link);
  await link.click();
  await tick();
  assert.deepEqual(calls, [
    ["results", "canvas", "节点"],
    ["resolve", "canvas", ["a"]],
  ]);
  assert.equal(
    dom.document.getElementById("assetDialogBody").querySelector("img").src,
    "https://example.test/image",
  );
});

test("saved canvas browser pages projects and canvases and reopens persisted media", async () => {
  const dom = createDomFixture(),
    calls = [];
  const api = {
    history: async () => ({ items: [], nextCursor: null }),
    canvasProjects: async (input) => {
      calls.push(input);
      return input.cursor
        ? { items: [{ projectId: "p", name: "我的项目" }], nextCursor: null }
        : {
            items: [{ projectId: "other", name: "旧项目" }],
            nextCursor: "next",
          };
    },
    projectCanvases: async (input) => {
      calls.push(input);
      return { items: [{ id: "c", title: "画布一" }], nextCursor: null };
    },
    canvas: async () => ({ title: "画布一", document: { records: [] } }),
  };
  const controller = createAssetLibrary({ document: dom.document, api });
  controller.setContext({ userId: "owner", mode: "dev" });
  controller.activate(true, "history");
  await tick();
  await dom.document.getElementById("assetBrowseCanvases").click();
  await tick();
  const body = dom.document.getElementById("assetDialogBody");
  await body
    .querySelectorAll("button")
    .find((b) => b.textContent === "加载更多")
    .click();
  await tick();
  await body
    .querySelectorAll("button")
    .find((b) => b.textContent === "我的项目")
    .click();
  await tick();
  assert.equal(calls.at(-1).projectId, "p");
  await body
    .querySelectorAll("button")
    .find((b) => b.textContent === "画布一")
    .click();
  await tick();
  assert.equal(
    dom.document.getElementById("assetDialogTitle").textContent,
    "画布一",
  );
  assert.ok(body.textContent.includes("已保存 0 个节点"));
});

test("account switch discards late saved canvas project responses", async () => {
  const dom = createDomFixture();
  let finish;
  const api = {
    history: async () => ({ items: [], nextCursor: null }),
    canvasProjects: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  };
  const controller = createAssetLibrary({ document: dom.document, api });
  controller.setContext({ userId: "owner", mode: "dev" });
  controller.activate(true, "history");
  await tick();
  await dom.document.getElementById("assetBrowseCanvases").click();
  controller.setContext({ userId: "other", mode: "dev" });
  finish({ items: [{ projectId: "p", name: "旧账号项目" }], nextCursor: null });
  await tick();
  assert.equal(dom.document.getElementById("assetDialog").open, false);
  assert.equal(
    dom.document
      .getElementById("assetDialogBody")
      .textContent.includes("旧账号项目"),
    false,
  );
});

test("closing the browser prevents a delayed canvas response reopening it", async () => {
  const dom = createDomFixture();
  let finish;
  const api = {
    history: async () => ({ items: [], nextCursor: null }),
    canvasProjects: async () => ({
      items: [{ projectId: "p", name: "项目" }],
      nextCursor: null,
    }),
    projectCanvases: async () => ({
      items: [{ id: "c", title: "画布" }],
      nextCursor: null,
    }),
    canvas: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  };
  const controller = createAssetLibrary({ document: dom.document, api });
  controller.setContext({ userId: "owner", mode: "dev" });
  controller.activate(true, "history");
  await tick();
  await dom.document.getElementById("assetBrowseCanvases").click();
  await tick();
  const body = dom.document.getElementById("assetDialogBody");
  await body
    .querySelectorAll("button")
    .find((b) => b.textContent === "项目")
    .click();
  await tick();
  await body
    .querySelectorAll("button")
    .find((b) => b.textContent === "画布")
    .click();
  await dom.document.getElementById("assetDialogCancel").click();
  finish({ title: "画布", document: { records: [] } });
  await tick();
  assert.equal(dom.document.getElementById("assetDialog").open, false);
});

test("canvas title preserves draft and reuses request after an uncertain save", async () => {
  const dom = createDomFixture(),
    attempts = [];
  let reads = 0;
  const api = {
    history: async () => ({ items: [], nextCursor: null }),
    canvasProjects: async () => ({
      items: [{ projectId: "p", name: "项目" }],
      nextCursor: null,
    }),
    projectCanvases: async () => ({
      items: [{ id: "c", title: "画布" }],
      nextCursor: null,
    }),
    canvas: async () =>
      ++reads === 1
        ? { title: "画布", revision: "0", document: { records: [] } }
        : { title: "其他位置修改", revision: "1", document: { records: [] } },
    saveCanvas: async (_id, input) => {
      attempts.push({ ...input });
      if (attempts.length === 1) throw new Error("网络中断");
      if (attempts.length === 2)
        throw Object.assign(new Error("冲突"), { code: "REVISION_CONFLICT" });
      return { title: input.title, revision: "2" };
    },
  };
  const controller = createAssetLibrary({ document: dom.document, api });
  controller.setContext({ userId: "owner", mode: "dev" });
  controller.activate(true, "history");
  await tick();
  await dom.document.getElementById("assetBrowseCanvases").click();
  await tick();
  const body = dom.document.getElementById("assetDialogBody");
  await body
    .querySelectorAll("button")
    .find((b) => b.textContent === "项目")
    .click();
  await tick();
  await body
    .querySelectorAll("button")
    .find((b) => b.textContent === "画布")
    .click();
  await tick();
  const input = body.querySelector("input");
  input.value = "我的草稿";
  const save = body
    .querySelectorAll("button")
    .find((b) => b.textContent === "保存名称");
  await save.click();
  await tick();
  await save.click();
  await tick();
  assert.deepEqual(attempts[0], attempts[1]);
  assert.equal(input.value, "我的草稿");
  assert.equal(save.disabled, true);
  await body
    .querySelectorAll("button")
    .find((b) => b.textContent === "读取最新版本")
    .click();
  await tick();
  assert.equal(input.value, "我的草稿");
  await save.click();
  await tick();
  assert.equal(attempts[2].baseRevision, "1");
  assert.notEqual(attempts[2].requestId, attempts[1].requestId);
  assert.equal(
    dom.document.getElementById("assetDialogTitle").textContent,
    "我的草稿",
  );
});

test("create canvas project retries uncertain submission using the same request", async () => {
  const dom = createDomFixture(),
    attempts = [];
  const api = {
    history: async () => ({ items: [], nextCursor: null }),
    canvasProjects: async () => ({ items: [], nextCursor: null }),
    createCanvasProject: async (input) => {
      attempts.push({ ...input });
      if (attempts.length === 1) throw new Error("连接中断");
      return { projectId: "p", firstCanvasId: "c" };
    },
  };
  const controller = createAssetLibrary({ document: dom.document, api });
  controller.setContext({ userId: "owner", mode: "dev" });
  controller.activate(true, "history");
  await tick();
  await dom.document.getElementById("assetBrowseCanvases").click();
  await tick();
  const body = dom.document.getElementById("assetDialogBody");
  await body
    .querySelectorAll("button")
    .find((b) => b.textContent === "新建项目")
    .click();
  body.querySelector("input").value = "我的新项目";
  await dom.document.getElementById("assetDialogAccept").click();
  await tick();
  assert.equal(attempts.length, 1);
  await dom.document.getElementById("assetRetry").click();
  await tick();
  assert.deepEqual(attempts[1], attempts[0]);
  assert.equal(attempts[0].name, "我的新项目");
  assert.ok(
    dom.document
      .getElementById("assetStatus")
      .textContent.includes("首张画布已创建"),
  );
});

test("node label edits preserve the document and stop on concurrent changes", async () => {
  const dom = createDomFixture(),
    attempts = [];
  const original = {
    schemaVersion: 1,
    records: [
      {
        id: "n",
        type: "free-canvas-node",
        x: 1,
        y: 2,
        props: { nodeType: "image", label: "原名" },
      },
      {
        id: "group",
        type: "canvasGroup",
        x: 3,
        y: 4,
        props: { label: "保留" },
      },
    ],
    businessBindings: [],
    viewport: { x: 0, y: 0, zoom: 1 },
  };
  const api = {
    history: async () => ({ items: [], nextCursor: null }),
    canvasProjects: async () => ({
      items: [{ projectId: "p", name: "项目" }],
      nextCursor: null,
    }),
    projectCanvases: async () => ({
      items: [{ id: "c", title: "画布" }],
      nextCursor: null,
    }),
    canvas: async () => ({ title: "画布", revision: "1", document: original }),
    canvasResults: async () => ({ currentResult: null }),
    saveCanvas: async (_id, input) => {
      attempts.push(structuredClone(input));
      if (attempts.length === 1) throw new Error("网络中断");
      throw Object.assign(new Error("冲突"), { code: "REVISION_CONFLICT" });
    },
  };
  const controller = createAssetLibrary({ document: dom.document, api });
  controller.setContext({ userId: "owner", mode: "dev" });
  controller.activate(true, "history");
  await tick();
  await dom.document.getElementById("assetBrowseCanvases").click();
  await tick();
  const body = dom.document.getElementById("assetDialogBody");
  await body
    .querySelectorAll("button")
    .find((b) => b.textContent === "项目")
    .click();
  await tick();
  await body
    .querySelectorAll("button")
    .find((b) => b.textContent === "画布")
    .click();
  await tick();
  await body
    .querySelectorAll("button")
    .find((b) => b.textContent === "编辑节点名称")
    .click();
  body.querySelector("input").value = "草稿";
  const save = body
    .querySelectorAll("button")
    .find((b) => b.textContent === "保存节点");
  await save.click();
  await tick();
  await save.click();
  await tick();
  assert.deepEqual(attempts[0], attempts[1]);
  assert.equal(attempts[0].document.records[0].props.label, "草稿");
  assert.deepEqual(attempts[0].document.records[1], original.records[1]);
  assert.equal(original.records[0].props.label, "原名");
  assert.equal(save.disabled, true);
  await body
    .querySelectorAll("button")
    .find((b) => b.textContent === "读取最新版本")
    .click();
  await tick();
  assert.equal(body.querySelector("input").value, "草稿");
  assert.equal(save.disabled, true);
  assert.ok(body.textContent.includes("重新打开画布"));
});

test("upload reports per-file rejection, completes each private ticket and refreshes persisted directory", async () => {
  const dom = createDomFixture(),
    calls = [],
    written = [];
  const api = {
    nodes: async () => ({ items: written, breadcrumbs: [], nextCursor: null }),
    uploads: async (input) => {
      calls.push(input);
      return {
        items: [
          { index: 0, uploadId: "upload", uploadUrl: "https://cos.test/a" },
          { index: 1, error: { code: "UPLOAD_TYPE_INVALID" } },
        ],
      };
    },
    complete: async (uploadId) => {
      calls.push(uploadId);
      written.push(file);
      return { state: "completed", item: file };
    },
  };
  const controller = createAssetLibrary({
    document: dom.document,
    api,
    downloadFile: async (ticket) => calls.push(ticket.uploadUrl),
  });
  controller.setContext({ userId: "owner", mode: "dev" });
  controller.activate(true, "library");
  await tick();
  await controller.upload([
    new File(["png"], "a.png", { type: "image/png" }),
    new File(["text"], "bad.txt", { type: "text/plain" }),
  ]);
  assert.equal(calls[0].files[0].size, 3);
  assert.equal(calls[1], "https://cos.test/a");
  assert.equal(calls[2], "upload");
  assert.equal(controller.state.items[0].libraryItemId, "file");
  assert.ok(
    dom.document
      .getElementById("assetUploads")
      .textContent.includes("UPLOAD_TYPE_INVALID"),
  );
});

test("restore retries an uncertain write using the same request ID and preserves fallback feedback", async () => {
  const dom = createDomFixture(),
    inputs = [];
  let count = 0;
  const batch = {
    batchId: "batch",
    kind: "file",
    libraryItemId: "file",
    name: "图片.png",
    memberCount: 1,
    remainingDays: 2,
  };
  const api = {
    recycle: async () => ({ items: [batch], nextCursor: null }),
    restore: async (input) => {
      inputs.push(input);
      if (count++ === 0) throw new TypeError("connection lost");
      return {
        items: [
          {
            kind: "file",
            actualName: "副本.png",
            renamed: true,
            fallbackToRoot: true,
          },
        ],
      };
    },
  };
  const controller = createAssetLibrary({ document: dom.document, api });
  controller.setContext({ userId: "owner", mode: "dev" });
  controller.activate(true, "recycle");
  await tick();
  const select = dom.document.getElementById("assetSelectAll");
  select.checked = true;
  await select.dispatch("change");
  await dom.document.getElementById("assetRestore").click();
  await tick();
  assert.equal(typeof controller.state.retry, "function");
  await dom.document.getElementById("assetRetry").click();
  await tick();
  assert.equal(inputs.length, 2);
  assert.equal(inputs[0].requestId, inputs[1].requestId);
  assert.ok(
    dom.document.getElementById("assetStatus").textContent.includes("至根目录"),
  );
});

test("folder and certification deep links survive initial authentication context loading", async () => {
  const dom = createDomFixture(),
    seen = [];
  const api = {
    nodes: async (input) => {
      seen.push(["folder", input.folderId]);
      return { items: [], breadcrumbs: [], nextCursor: null };
    },
    materials: async (groupId) => {
      seen.push(["group", groupId]);
      return { items: [], nextCursor: null };
    },
  };
  const controller = createAssetLibrary({ document: dom.document, api });
  controller.activate(true, "library", "deep-folder");
  controller.setContext({ mode: "dev" });
  controller.setContext({ mode: "dev", userId: "owner" });
  await tick();
  assert.equal(controller.state.folderId, "deep-folder");
  assert.ok(
    seen.some(([kind, id]) => kind === "folder" && id === "deep-folder"),
  );
  controller.activate(true, "seedance", "deep-group");
  await tick();
  controller.setContext({ mode: "dev", userId: "other-owner" });
  await tick();
  assert.equal(controller.state.groupId, "deep-group");
  assert.ok(seen.some(([kind, id]) => kind === "group" && id === "deep-group"));
});

test("cancelling a private upload stops current bytes and cancels all remaining initialized sessions", async () => {
  const dom = createDomFixture(),
    cancelled = [];
  let started;
  const ready = new Promise((resolve) => {
    started = resolve;
  });
  const api = {
    nodes: async () => ({ items: [], breadcrumbs: [], nextCursor: null }),
    uploads: async () => ({
      items: [
        { index: 0, uploadId: "one" },
        { index: 1, uploadId: "two" },
      ],
    }),
    cancelUpload: async (id) => {
      cancelled.push(id);
      return { state: "cancelled" };
    },
    complete: () => assert.fail("cancelled transfers must not complete"),
  };
  const controller = createAssetLibrary({
    document: dom.document,
    api,
    downloadFile: async (ticket, file, signal) =>
      new Promise((resolve, reject) => {
        started();
        signal.addEventListener(
          "abort",
          () => reject(new DOMException("cancelled", "AbortError")),
          { once: true },
        );
      }),
  });
  controller.setContext({ userId: "owner", mode: "dev" });
  controller.activate(true, "library");
  await tick();
  const upload = controller.upload([
    new File(["a"], "one.png"),
    new File(["b"], "two.png"),
  ]);
  await ready;
  await dom.document.getElementById("assetCancelTask").click();
  await upload;
  assert.deepEqual(cancelled, ["one", "two"]);
  assert.equal(controller.state.busy, false);
});

test("individual queued cancellation waits for the ticket, preserves other uploads and removes failed rows", async () => {
  const dom = createDomFixture(),
    cancelled = [],
    uploaded = [];
  let release;
  const api = {
    nodes: async () => ({ items: [], breadcrumbs: [], nextCursor: null }),
    uploads: () =>
      new Promise((resolve) => {
        release = resolve;
      }),
    cancelUpload: async (id) => {
      cancelled.push(id);
      return { state: "cancelled" };
    },
    complete: async (id) => ({ state: "completed", uploadId: id }),
  };
  const controller = createAssetLibrary({
    document: dom.document,
    api,
    downloadFile: async (ticket) => {
      uploaded.push(ticket.uploadId);
    },
  });
  controller.setContext({ userId: "owner", mode: "dev" });
  controller.activate(true, "library");
  await tick();
  const work = controller.upload([
    new File(["a"], "a.png"),
    new File(["b"], "b.png"),
    new File(["x"], "bad.txt"),
  ]);
  const queue = dom.document.getElementById("assetUploads");
  await queue.children[0].querySelector("button").click();
  release({
    items: [
      { index: 0, uploadId: "a" },
      { index: 1, uploadId: "b" },
      { index: 2, error: { code: "UPLOAD_TYPE_INVALID" } },
    ],
  });
  await work;
  assert.deepEqual(cancelled, ["a"]);
  assert.deepEqual(uploaded, ["b"]);
  assert.ok(queue.children[0].textContent.includes("已取消"));
  assert.ok(queue.children[1].textContent.includes("已保存"));
  assert.ok(queue.children[2].textContent.includes("UPLOAD_TYPE_INVALID"));
  await queue.children[2].querySelector("button").click();
  assert.equal(queue.children.length, 2);
});

test("upload initialization retries an uncertain response with the original request identity", async () => {
  const dom = createDomFixture(),
    requests = [];
  const api = {
    nodes: async () => ({ items: [], breadcrumbs: [], nextCursor: null }),
    uploads: async (input) => {
      requests.push(structuredClone(input));
      if (requests.length === 1) throw new TypeError("lost response");
      return { items: [{ index: 0, uploadId: "a" }] };
    },
    complete: async () => ({ state: "completed" }),
  };
  const controller = createAssetLibrary({
    document: dom.document,
    api,
    downloadFile: async () => {},
  });
  controller.setContext({ userId: "owner", mode: "dev" });
  controller.activate(true, "library");
  await tick();
  await controller.upload([new File(["a"], "a.png")]);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1], requests[0]);
  assert.ok(
    dom.document.getElementById("assetUploads").textContent.includes("已保存"),
  );
});

test("upload initialization reports an unknown outcome after bounded retries", async () => {
  const dom = createDomFixture(),
    requests = [];
  const api = {
    nodes: async () => ({ items: [], breadcrumbs: [], nextCursor: null }),
    uploads: async (input) => {
      requests.push(input.requestId);
      throw new TypeError("lost response");
    },
  };
  const controller = createAssetLibrary({ document: dom.document, api });
  controller.setContext({ userId: "owner", mode: "dev" });
  controller.activate(true, "library");
  await tick();
  await controller.upload([new File(["a"], "a.png")]);
  assert.equal(requests.length, 2);
  assert.equal(requests[0], requests[1]);
  const queue = dom.document.getElementById("assetUploads");
  assert.ok(queue.textContent.includes("初始化回执未知"));
  await queue.querySelector("button").click();
  assert.equal(queue.children.length, 0);
});

test("individual cancel during completion honors completed server state and continues the queue", async () => {
  const dom = createDomFixture(),
    cancelled = [],
    uploaded = [];
  let start;
  const ready = new Promise((resolve) => {
    start = resolve;
  });
  const api = {
    nodes: async () => ({ items: [], breadcrumbs: [], nextCursor: null }),
    uploads: async () => ({
      items: [
        { index: 0, uploadId: "a" },
        { index: 1, uploadId: "b" },
      ],
    }),
    complete: async (id, { signal }) => {
      if (id === "b") return { state: "completed" };
      start();
      return new Promise((_resolve, reject) =>
        signal.addEventListener(
          "abort",
          () => reject(new DOMException("stopped", "AbortError")),
          { once: true },
        ),
      );
    },
    cancelUpload: async (id) => {
      cancelled.push(id);
      return { state: "completed", item: file };
    },
  };
  const controller = createAssetLibrary({
    document: dom.document,
    api,
    downloadFile: async (ticket) => {
      uploaded.push(ticket.uploadId);
    },
  });
  controller.setContext({ userId: "owner", mode: "dev" });
  controller.activate(true, "library");
  await tick();
  const work = controller.upload([
    new File(["a"], "a.png"),
    new File(["b"], "b.png"),
  ]);
  await ready;
  const queue = dom.document.getElementById("assetUploads");
  await queue.children[0].querySelector("button").click();
  await work;
  assert.deepEqual(cancelled, ["a"]);
  assert.deepEqual(uploaded, ["a", "b"]);
  assert.ok(queue.children[0].textContent.includes("已完成并保留"));
  assert.ok(queue.children[1].textContent.includes("已保存"));
  assert.ok(
    dom.document.getElementById("assetStatus").textContent.includes("2/2"),
  );
});

test("manual retry of uncertain completion updates the original upload row", async () => {
  const dom = createDomFixture(),
    completions = [];
  const api = {
    nodes: async () => ({ items: [], breadcrumbs: [], nextCursor: null }),
    uploads: async () => ({ items: [{ index: 0, uploadId: "original" }] }),
    complete: async (id) => {
      completions.push(id);
      if (completions.length < 3) throw new TypeError("lost response");
      return { state: "completed" };
    },
  };
  const controller = createAssetLibrary({
    document: dom.document,
    api,
    downloadFile: async () => {},
  });
  controller.setContext({ userId: "owner", mode: "dev" });
  controller.activate(true, "library");
  await tick();
  await controller.upload([new File(["a"], "a.png")]);
  const row = dom.document.getElementById("assetUploads").children[0];
  await row
    .querySelectorAll("button")
    .find((b) => b.textContent === "重试完成确认")
    .click();
  assert.deepEqual(completions, ["original", "original", "original"]);
  assert.ok(row.textContent.includes("已保存"));
  assert.equal(
    row.querySelectorAll("button").some((b) => !b.hidden),
    false,
  );
});

test("individual cancellation aborts only its active transfer", async () => {
  const dom = createDomFixture(),
    transfers = [],
    cancelled = [];
  let start;
  const ready = new Promise((resolve) => {
    start = resolve;
  });
  const api = {
    nodes: async () => ({ items: [], breadcrumbs: [], nextCursor: null }),
    uploads: async () => ({
      items: [
        { index: 0, uploadId: "a" },
        { index: 1, uploadId: "b" },
      ],
    }),
    complete: async () => ({ state: "completed" }),
    cancelUpload: async (id) => {
      cancelled.push(id);
      return { state: "cancelled" };
    },
  };
  const controller = createAssetLibrary({
    document: dom.document,
    api,
    downloadFile: async (ticket, _file, signal) => {
      transfers.push(ticket.uploadId);
      if (ticket.uploadId === "a") {
        start();
        await new Promise((_resolve, reject) =>
          signal.addEventListener(
            "abort",
            () => reject(new DOMException("stopped", "AbortError")),
            { once: true },
          ),
        );
      }
    },
  });
  controller.setContext({ userId: "owner", mode: "dev" });
  controller.activate(true, "library");
  await tick();
  const work = controller.upload([
    new File(["a"], "a.png"),
    new File(["b"], "b.png"),
  ]);
  await ready;
  const queue = dom.document.getElementById("assetUploads");
  await queue.children[0].querySelector("button").click();
  await work;
  assert.deepEqual(cancelled, ["a"]);
  assert.deepEqual(transfers, ["a", "b"]);
  assert.ok(queue.children[0].textContent.includes("已取消"));
  assert.ok(queue.children[1].textContent.includes("已保存"));
});

test("an old account upload cannot hide the new account transfer controls", async () => {
  const dom = createDomFixture(),
    resolvers = [];
  const api = {
    nodes: async () => ({ items: [], breadcrumbs: [], nextCursor: null }),
    uploads: () =>
      new Promise((resolve) => {
        resolvers.push(resolve);
      }),
  };
  const controller = createAssetLibrary({ document: dom.document, api });
  controller.setContext({ userId: "first", mode: "dev" });
  controller.activate(true, "library");
  await tick();
  const oldWork = controller.upload([new File(["a"], "old.png")]);
  controller.setContext({ userId: "second", mode: "dev" });
  await tick();
  const newWork = controller.upload([new File(["b"], "new.png")]);
  assert.equal(dom.document.getElementById("assetCancelTask").hidden, false);
  resolvers[0]({ items: [{ index: 0, uploadId: "old" }] });
  await oldWork;
  assert.equal(dom.document.getElementById("assetCancelTask").hidden, false);
  resolvers[1]({
    items: [{ index: 0, error: { code: "UPLOAD_TYPE_INVALID" } }],
  });
  await newWork;
  assert.equal(dom.document.getElementById("assetCancelTask").hidden, true);
});

test("unknown certification sessions persist only local IDs and resume by querying the original session", async () => {
  const dom = createDomFixture(),
    calls = [],
    storage = new Map(),
    previousStorage = globalThis.sessionStorage;
  globalThis.sessionStorage = {
    getItem: (key) => storage.get(key),
    setItem: (key, value) => storage.set(key, value),
  };
  try {
    const api = {
      groups: async () => ({ items: [], nextCursor: null }),
      createAuth: async (input) => {
        calls.push(input);
        return { sessionId: "local-auth", state: "unknown" };
      },
      refreshAuth: async (id) => {
        calls.push(id);
        return { sessionId: id, state: "completed", groupId: "group" };
      },
    };
    const controller = createAssetLibrary({ document: dom.document, api });
    controller.setContext({ mode: "dev", userId: "owner" });
    controller.activate(true, "seedance");
    await tick();
    await dom.document.getElementById("assetRealAuth").click();
    await tick();
    assert.deepEqual(Object.keys(calls[0]).sort(), [
      "requestId",
      "returnTarget",
      "source",
    ]);
    assert.equal(calls[0].source, "materials");
    assert.equal(controller.state.operations[0].id, "local-auth");
    assert.ok(![...storage.values()][0].includes("launchUrl"));
    await dom.document.getElementById("assetDialogClose").click();
    const restored = createAssetLibrary({
      document: createDomFixture().document,
      api,
    });
    restored.setContext({ mode: "dev", userId: "owner" });
    assert.equal(restored.state.operations[0].id, "local-auth");
    const query = dom.document
      .getElementById("assetOperations")
      .querySelectorAll("button")[0];
    await query.click();
    await tick();
    assert.equal(calls[1], "local-auth");
    assert.equal(calls.length, 2);
    assert.equal(controller.state.operations[0].state, "completed");
  } finally {
    if (previousStorage === undefined) delete globalThis.sessionStorage;
    else globalThis.sessionStorage = previousStorage;
  }
});

test("renewing a preview replaces the old dialog without a late close clearing the new media", async () => {
  const dom = createDomFixture();
  let signatures = 0;
  const api = {
    history: async () => ({
      items: [
        {
          historyId: "history",
          displayName: "图片.png",
          mediaType: "image",
          original: { sizeBytes: 12 },
        },
      ],
      nextCursor: null,
    }),
    resolve: async () => ({
      downloadUrl: "https://cos.example.test/preview-" + ++signatures,
      sizeBytes: 12,
      contentType: "image/png",
    }),
  };
  const controller = createAssetLibrary({ document: dom.document, api });
  controller.setContext({ userId: "owner", mode: "dev" });
  controller.activate(true, "history");
  await tick();
  const card = dom.document.getElementById("assetGrid").children[0];
  await card.querySelectorAll("button")[0].click();
  await tick();
  const body = dom.document.getElementById("assetDialogBody");
  await body.querySelectorAll("button")[0].click();
  await tick();
  assert.equal(signatures, 2);
  assert.equal(dom.document.getElementById("assetDialog").open, true);
  assert.equal(
    body.querySelectorAll("img")[0].src,
    "https://cos.example.test/preview-2",
  );
});

test("deletion capability defaults closed and failed discovery never enables the action", async () => {
  const dom = createDomFixture();
  const api = {
    nodes: async () => ({ items: [file], nextCursor: null }),
    capabilities: async () => {
      throw new Error("old backend");
    },
    remove: () => assert.fail("unavailable deletion must not be dispatched"),
  };
  const controller = createAssetLibrary({ document: dom.document, api });
  controller.setContext({ userId: "owner", mode: "dev" });
  controller.activate(true, "library");
  await tick();
  dom.document.getElementById("assetSelectAll").checked = true;
  await dom.document.getElementById("assetSelectAll").dispatch("change");
  assert.equal(dom.document.getElementById("assetDelete").disabled, true);
  assert.match(dom.document.getElementById("assetPolicy").textContent, /无法确认删除功能状态/);
  await dom.document.getElementById("assetDelete").click();
  assert.equal(dom.document.getElementById("assetDialog").open, false);
  assert.ok(
    dom.document.getElementById("assetGrid").textContent.includes(file.name),
  );
});

test("disabled deletion capability is distinguished from discovery failure", async () => {
  const dom = createDomFixture();
  const controller = createAssetLibrary({
    document: dom.document,
    api: {
      nodes: async () => ({ items: [file], nextCursor: null }),
      capabilities: async () => ({ deletions: { personal: false }, recycle: { empty: false } }),
    },
  });
  controller.setContext({ userId: "owner", mode: "dev" });
  controller.activate(true, "library");
  await tick();
  assert.match(dom.document.getElementById("assetPolicy").textContent, /尚未开放删除/);
  assert.equal(dom.document.getElementById("assetDelete").disabled, true);
});

test("deletion confirmation, uncertain retry and recycle restoration preserve the original identities", async () => {
  const dom = createDomFixture(),
    inputs = [];
  let deleted = false,
    attempts = 0;
  const batch = {
    batchId: "batch",
    kind: "file",
    name: file.name,
    libraryItemId: file.libraryItemId,
    memberCount: 1,
    remainingDays: 30,
  };
  const api = {
    capabilities: async () => ({
      deletions: { history: true, personal: true },
    }),
    nodes: async () => ({ items: deleted ? [] : [file], nextCursor: null }),
    recycle: async () => ({ items: deleted ? [batch] : [], nextCursor: null }),
    remove: async (scope, input) => {
      inputs.push({ scope, input });
      deleted = true;
      if (attempts++ === 0) throw new TypeError("response lost");
      return { items: [batch] };
    },
    restore: async () => {
      deleted = false;
      return { items: [{ kind: "file", actualName: file.name }] };
    },
  };
  const controller = createAssetLibrary({ document: dom.document, api });
  controller.setContext({ mode: "dev", userId: "owner" });
  controller.activate(true, "library");
  await tick();
  const card = dom.document.getElementById("assetGrid").children[0];
  const remove = card
    .querySelectorAll("button")
    .find((button) => button.textContent === "移入回收站");
  assert.ok(
    remove,
    "single-item delete must render when capability is enabled",
  );
  await remove.click();
  assert.equal(dom.document.getElementById("assetDialog").open, true);
  assert.equal(inputs.length, 0);
  await dom.document.getElementById("assetDialogCancel").click();
  await tick();
  assert.equal(inputs.length, 0);
  const select = dom.document.getElementById("assetSelectAll");
  select.checked = true;
  await select.dispatch("change");
  assert.equal(dom.document.getElementById("assetDelete").disabled, false);
  await dom.document.getElementById("assetDelete").click();
  assert.ok(
    dom.document
      .getElementById("assetDialogBody")
      .textContent.includes("30 天"),
  );
  await dom.document.getElementById("assetDialogAccept").click();
  await tick();
  assert.equal(typeof controller.state.retry, "function");
  await dom.document.getElementById("assetRetry").click();
  await tick();
  assert.equal(inputs.length, 2);
  assert.deepEqual(inputs[0], inputs[1]);
  assert.equal(inputs[0].scope, "personal");
  assert.deepEqual(inputs[0].input.items, [
    { kind: "file", libraryItemId: file.libraryItemId, revision: "0" },
  ]);
  assert.equal(controller.state.items.length, 0);
  controller.activate(true, "recycle");
  await tick();
  select.checked = true;
  await select.dispatch("change");
  await dom.document.getElementById("assetRestore").click();
  await tick();
  controller.activate(true, "library");
  await tick();
  assert.equal(controller.state.items[0].libraryItemId, file.libraryItemId);
});

test("switching accounts closes a pending deletion confirmation and discards old capabilities", async () => {
  const dom = createDomFixture();
  let capabilityCalls = 0,
    pending;
  const api = {
    capabilities: () =>
      ++capabilityCalls === 1
        ? Promise.resolve({ deletions: { personal: true } })
        : new Promise((resolve) => {
            pending = resolve;
          }),
    nodes: async () => ({ items: [file], nextCursor: null }),
    remove: () =>
      assert.fail("old account confirmation cannot mutate new account"),
  };
  const controller = createAssetLibrary({ document: dom.document, api });
  controller.setContext({ mode: "dev", userId: "owner" });
  controller.activate(true, "library");
  await tick();
  const select = dom.document.getElementById("assetSelectAll");
  select.checked = true;
  await select.dispatch("change");
  await dom.document.getElementById("assetDelete").click();
  controller.setContext({ mode: "dev", userId: "another-owner" });
  await tick();
  assert.equal(dom.document.getElementById("assetDialog").open, false);
  assert.equal(controller.state.deletions, null);
  assert.equal(dom.document.getElementById("assetDelete").disabled, true);
  await dom.document.getElementById("assetDialogAccept").click();
  await tick();
  pending({ deletions: { personal: false } });
  await tick();
  assert.equal(controller.state.deletions.personal, false);
});

test("location deep link focuses the exact ID, paginates from the returned folder and reloads after a move", async () => {
  const dom = createDomFixture(),
    calls = [];
  let destination = "current-folder";
  const target = { ...file, libraryItemId: "exact-id", folderId: destination };
  const controller = createAssetLibrary({
    document: dom.document,
    api: {
      location: async (id, input) => {
        calls.push({ kind: "location", id, input });
        return {
          folder: { folderId: destination },
          breadcrumbs: [{ folderId: destination, name: "当前目录" }],
          items: [
            { ...target, folderId: destination },
            { ...file, libraryItemId: "same-name-other-id" },
          ],
          locatedItemId: id,
          nextCursor: "following",
        };
      },
      nodes: async (input) => {
        calls.push({ kind: "nodes", input });
        return {
          items: [{ ...file, libraryItemId: "later" }],
          breadcrumbs: [],
          nextCursor: null,
        };
      },
    },
  });
  controller.setContext({ userId: "owner", mode: "dev" });
  controller.activate(true, "library", null, "exact-id");
  await tick();
  let cards = dom.document.getElementById("assetGrid").children;
  assert.equal(cards[0].dataset.libraryItemId, "exact-id");
  assert.equal(cards[0].classList.contains("is-located"), true);
  assert.equal(cards[0].focused, true);
  assert.equal(cards[1].classList.contains("is-located"), false);
  // The route contains only the stable ID, not the folder learned from the response.
  controller.activate(true, "library", null, "exact-id");
  await tick();
  assert.equal(calls.length, 1);
  await controller.load(true);
  assert.deepEqual(calls.at(-1), {
    kind: "nodes",
    input: { folderId: "current-folder", limit: 30, cursor: "following" },
  });
  cards = dom.document.getElementById("assetGrid").children;
  assert.equal(cards.length, 3);
  assert.equal(cards[0].focused, undefined);
  destination = "moved-again";
  await controller.load();
  assert.equal(controller.state.folderId, "moved-again");
  assert.equal(controller.state.items[0].libraryItemId, "exact-id");
  controller.setContext({ mode: "dev" });
  assert.equal(controller.state.items.length, 0);
  assert.equal(controller.state.locatedItemId, null);
});

test("missing location reports an error and never guesses a same-name replacement", async () => {
  const dom = createDomFixture();
  let nodesRead = false;
  const controller = createAssetLibrary({
    document: dom.document,
    api: {
      location: async () => {
        throw Object.assign(new Error("文件不可访问"), {
          code: "ITEM_NOT_FOUND",
          status: 404,
        });
      },
      nodes: async () => {
        nodesRead = true;
        return { items: [file] };
      },
    },
  });
  controller.setContext({ userId: "owner", mode: "dev" });
  controller.activate(true, "library", null, "missing-id");
  await tick();
  assert.equal(nodesRead, false);
  assert.equal(controller.state.items.length, 0);
  assert.equal(controller.state.locatedItemId, null);
  assert.ok(dom.document.getElementById("assetStatus").textContent);
});

test("recycle purge defaults closed, requires confirmation and retries the same frozen IDs", async () => {
  const dom = createDomFixture(),
    inputs = [];
  let enabled = false,
    removed = false,
    attempts = 0;
  const batch = {
    batchId: "purge-batch",
    kind: "file",
    name: "待清理.png",
    memberCount: 1,
  };
  const api = {
    capabilities: async () => ({
      recycle: enabled ? { purge: true, empty: true } : null,
    }),
    recycle: async () => ({ items: removed ? [] : [batch], nextCursor: null }),
    purge: async (input) => {
      inputs.push(structuredClone(input));
      removed = true;
      if (attempts++ === 0) throw new TypeError("lost response");
      return { items: [batch], physicalDeletion: false };
    },
  };
  const c = createAssetLibrary({ document: dom.document, api });
  c.setContext({ mode: "dev", userId: "owner" });
  c.activate(true, "recycle");
  await tick();
  assert.equal(dom.document.getElementById("assetEmpty").disabled, true);
  enabled = true;
  await c.load();
  const single = dom.document
    .getElementById("assetGrid")
    .querySelectorAll("button")
    .find((b) => b.textContent === "彻底删除");
  await single.click();
  assert.equal(inputs.length, 0);
  await dom.document.getElementById("assetDialogCancel").click();
  await tick();
  assert.equal(inputs.length, 0);
  await single.click();
  assert.match(
    dom.document.getElementById("assetDialogBody").textContent,
    /不可恢复/,
  );
  await dom.document.getElementById("assetDialogAccept").click();
  await tick();
  await dom.document.getElementById("assetRetry").click();
  await tick();
  assert.equal(inputs.length, 2);
  assert.deepEqual(inputs[0], inputs[1]);
  assert.deepEqual(inputs[0].batchIds, [batch.batchId]);
  assert.equal(c.state.items.length, 0);
  c.activate(false);
});

test("empty recycle persists its accepted operation on a lost-response retry and resumes after reload", async () => {
  const storage = new Map(),
    before = globalThis.sessionStorage;
  globalThis.sessionStorage = {
    setItem: (k, v) => storage.set(k, v),
    getItem: (k) => storage.get(k) || null,
  };
  const dom = createDomFixture(),
    inputs = [];
  let accepted = false,
    attempts = 0;
  const op = {
    operationId: "persisted-empty",
    kind: "recycle-empty",
    state: "pending",
    totalCount: 51,
    processedCount: 0,
    failedCount: 0,
    physicalDeletion: false,
  };
  const api = {
    capabilities: async () => ({ recycle: { purge: true, empty: true } }),
    recycle: async () => ({
      items: accepted
        ? []
        : [{ batchId: "page-one", name: "当前页", kind: "file" }],
      nextCursor: accepted ? null : "page-two",
    }),
    emptyRecycle: async (input) => {
      inputs.push(structuredClone(input));
      accepted = true;
      if (attempts++ === 0) throw new TypeError("lost acceptance");
      return op;
    },
    recycleOperation: async (id) => {
      assert.equal(id, op.operationId);
      return { ...op, state: "succeeded", processedCount: 51 };
    },
  };
  const c = createAssetLibrary({ document: dom.document, api });
  let reopened;
  try {
    c.setContext({ mode: "dev", userId: "owner", sessionId: "one" });
    c.activate(true, "recycle");
    await tick();
    await dom.document.getElementById("assetEmpty").click();
    assert.match(
      dom.document.getElementById("assetDialogBody").textContent,
      /尚未加载/,
    );
    await dom.document.getElementById("assetDialogAccept").click();
    await tick();
    await dom.document.getElementById("assetRetry").click();
    await tick();
    assert.deepEqual(inputs[0], inputs[1]);
    assert.deepEqual(Object.keys(inputs[0]), ["requestId"]);
    assert.equal(c.state.operations[0].id, op.operationId);
    const serialized = [...storage.values()].join("");
    assert.ok(!serialized.includes("downloadUrl"));
    c.activate(false);
    const nextDom = createDomFixture();
    reopened = createAssetLibrary({ document: nextDom.document, api });
    reopened.setContext({ mode: "dev", userId: "owner", sessionId: "two" });
    reopened.activate(true, "recycle");
    await tick();
    assert.equal(reopened.state.operations[0].id, op.operationId);
    await nextDom.document
      .getElementById("assetOperations")
      .querySelectorAll("button")[0]
      .click();
    await tick();
    assert.equal(reopened.state.operations[0].state, "succeeded");
    assert.match(
      nextDom.document.getElementById("assetOperations").textContent,
      /51 \/ 51/,
    );
    reopened.setContext({ mode: "dev", userId: "other", sessionId: "three" });
    assert.equal(reopened.state.operations.length, 0);
  } finally {
    c.activate(false);
    reopened?.activate(false);
    globalThis.sessionStorage = before;
  }
});

test("a same-account session change cancels a pending irreversible confirmation", async () => {
  const dom = createDomFixture();
  let called = false;
  const api = {
    capabilities: async () => ({ recycle: { empty: true, purge: true } }),
    recycle: async () => ({
      items: [{ batchId: "one", kind: "file", name: "file" }],
      nextCursor: null,
    }),
    emptyRecycle: async () => {
      called = true;
    },
  };
  const c = createAssetLibrary({ document: dom.document, api });
  c.setContext({ mode: "dev", userId: "owner", sessionId: "one" });
  c.activate(true, "recycle");
  await tick();
  await dom.document.getElementById("assetEmpty").click();
  assert.equal(dom.document.getElementById("assetDialog").open, true);
  c.setContext({ mode: "dev", userId: "owner", sessionId: "two" });
  await tick();
  assert.equal(dom.document.getElementById("assetDialog").open, false);
  assert.equal(called, false);
  c.activate(false);
});
