import assert from "node:assert/strict";
import test from "node:test";
import { createAssetPicker } from "../public/asset-picker.js";
import { createDomFixture } from "./fixtures/dom.mjs";
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const image = (id = "history", assetId = "asset") => ({
  historyId: id,
  assetId,
  displayName: id + ".png",
  mediaType: "image",
  original: { contentType: "image/png", sizeBytes: 12 },
});
const ticket = (assetId = "asset") => ({
  assetId,
  contentType: "image/png",
  sizeBytes: 12,
  downloadUrl: "https://isolated.invalid/raw",
});
const setup = (api) => {
  const dom = createDomFixture();
  const picker = createAssetPicker({ document: dom.document, api });
  picker.setContext({ userId: "owner", mode: "dev", sessionId: "session" });
  return {
    dom,
    picker,
    el: (name) => dom.document.getElementById("assetPicker" + name),
  };
};

test("shared picker navigates personal folders and preserves independent logical copies while confirming stable sources", async () => {
  const requests = [],
    resolved = [];
  const file = {
    kind: "file",
    libraryItemId: "copy",
    folderId: "folder",
    assetId: "asset",
    name: "副本.png",
    contentType: "image/png",
    size: 12,
  };
  const f = setup({
    history: async (input) => {
      requests.push(input);
      return { items: [image()], nextCursor: null };
    },
    nodes: async (input) => {
      requests.push(input);
      return {
        items: input.folderId
          ? [file]
          : [{ kind: "folder", folderId: "folder", name: "目录" }],
        breadcrumbs: input.folderId
          ? [{ folderId: "folder", name: "目录" }]
          : [],
        nextCursor: null,
      };
    },
    resolve: async (source) => {
      resolved.push(source);
      return ticket();
    },
  });
  const result = f.picker.open({ mediaTypes: ["image"], max: 2 });
  await tick();
  assert.equal(requests[0].mediaType, "image");
  let check = f.el("Grid").querySelectorAll("input")[0];
  check.checked = true;
  await check.dispatch("change");
  await f.el("Library").click();
  await tick();
  await f.el("Grid").querySelectorAll("button")[0].click();
  await tick();
  assert.equal(requests.at(-1).folderId, "folder");
  check = f.el("Grid").querySelectorAll("input")[0];
  check.checked = true;
  await check.dispatch("change");
  await f.el("Accept").click();
  const selected = await result;
  assert.equal(selected.length, 2);
  assert.equal(selected[0].assetId, selected[1].assetId);
  assert.deepEqual(
    selected.map((item) => item.source),
    [
      { kind: "generation_history", historyId: "history" },
      { kind: "personal_library", libraryItemId: "copy" },
    ],
  );
  assert.deepEqual(
    resolved,
    selected.map((item) => item.source),
  );
  assert.equal(f.el("Dialog").open, false);
});

test("picker paginates and searches personal library, disables wrong types and enforces selection count", async () => {
  const requests = [];
  const f = setup({
    history: async (input) => {
      requests.push(input);
      return {
        items: input.cursor
          ? [image("second", "second")]
          : [image(), { ...image("audio"), mediaType: "audio" }],
        nextCursor: input.cursor ? null : "next",
      };
    },
    nodes: async () => ({ items: [], nextCursor: null }),
    search: async (input) => {
      requests.push(input);
      return { items: [], nextCursor: null };
    },
    resolve: async () => ticket(),
  });
  const promise = f.picker.open({ max: 1 });
  await tick();
  let checks = f.el("Grid").querySelectorAll("input");
  assert.equal(checks[1].disabled, true);
  checks[0].checked = true;
  await checks[0].dispatch("change");
  await f.el("More").click();
  await tick();
  assert.equal(requests.at(-1).cursor, "next");
  checks = f.el("Grid").querySelectorAll("input");
  checks[2].checked = true;
  await checks[2].dispatch("change");
  assert.equal(checks[2].checked, false);
  assert.equal(f.picker.state.selected.size, 1);
  await f.el("Library").click();
  await tick();
  f.el("SearchInput").value = "中文";
  await f.el("Search").dispatch("submit");
  await tick();
  assert.equal(requests.at(-1).q, "中文");
  await f.el("Cancel").click();
  assert.equal(await promise, null);
});

test("deleted source, asset substitution and size changes refuse the complete selection", async () => {
  for (const problem of ["deleted", "asset", "size"]) {
    const f = setup({
      history: async () => ({ items: [image()], nextCursor: null }),
      resolve: async () => {
        if (problem === "deleted")
          throw Object.assign(new Error("gone"), {
            code: "DOWNLOAD_SOURCE_UNAVAILABLE",
          });
        return {
          ...ticket(),
          ...(problem === "asset"
            ? { assetId: "replacement" }
            : { sizeBytes: 100 }),
        };
      },
    });
    const promise = f.picker.open({ maxBytes: 20 });
    await tick();
    const check = f.el("Grid").querySelectorAll("input")[0];
    check.checked = true;
    await check.dispatch("change");
    await f.el("Accept").click();
    await tick();
    assert.equal(f.el("Dialog").open, true);
    assert.ok(f.el("Status").textContent);
    assert.equal(f.picker.state.confirming, false);
    await f.el("Cancel").click();
    assert.equal(await promise, null);
  }
});

test("account/session change or cancel aborts stale reads and confirmation", async () => {
  const f = setup({
    history: () =>
      new Promise((resolve) => {
        pending = resolve;
      }),
    resolve: async () => ticket(),
  });
  let pending;
  const promise = f.picker.open();
  await tick();
  f.picker.setContext({
    userId: "other",
    mode: "dev",
    sessionId: "other-session",
  });
  assert.equal(await promise, null);
  pending({ items: [image()], nextCursor: null });
  await tick();
  assert.equal(f.el("Grid").children.length, 0);
  assert.equal(f.picker.state.items.length, 0);
  let finish;
  const g = setup({
    history: async () => ({ items: [image()], nextCursor: null }),
    resolve: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  });
  const confirmation = g.picker.open();
  await tick();
  const check = g.el("Grid").querySelectorAll("input")[0];
  check.checked = true;
  await check.dispatch("change");
  await g.el("Accept").click();
  await tick();
  g.picker.setContext({
    userId: "owner",
    mode: "dev",
    sessionId: "new-session",
  });
  assert.equal(await confirmation, null);
  finish(ticket());
  await tick();
  assert.equal(g.el("Dialog").open, false);
});

test("caller size and MIME restrictions never admit unsupported media and anonymous callers cannot open", async () => {
  const f = setup({
    history: async () => ({
      items: [
        image(),
        {
          ...image("large"),
          original: { contentType: "image/png", sizeBytes: 99 },
        },
        {
          ...image("gif"),
          original: { contentType: "image/gif", sizeBytes: 12 },
        },
      ],
      nextCursor: null,
    }),
  });
  const promise = f.picker.open({ maxBytes: 20, contentTypes: ["image/png"] });
  await tick();
  assert.deepEqual(
    f
      .el("Grid")
      .querySelectorAll("input")
      .map((input) => input.disabled),
    [false, true, true],
  );
  f.picker.close();
  assert.equal(await promise, null);
  f.picker.setContext({ mode: "dev" });
  await assert.rejects(f.picker.open(), /登录/);
});

test("off-page unavailable selections can be removed without losing other chosen sources", async () => {
  const f = setup({
    history: async () => ({ items: [image()], nextCursor: null }),
    nodes: async () => ({ items: [], breadcrumbs: [], nextCursor: null }),
  });
  const result = f.picker.open();
  await tick();
  const check = f.el("Grid").querySelectorAll("input")[0];
  check.checked = true;
  await check.dispatch("change");
  await f.el("Library").click();
  await tick();
  assert.equal(f.el("Grid").querySelectorAll("input").length, 0);
  assert.equal(f.el("Selected").querySelectorAll("button").length, 1);
  await f.el("Selected").querySelectorAll("button")[0].click();
  assert.equal(f.picker.state.selected.size, 0);
  assert.equal(f.el("Accept").disabled, true);
  await f.el("Cancel").click();
  assert.equal(await result, null);
  assert.equal(f.el("Selected").children.length, 0);
});
