import assert from "node:assert/strict";
import test from "node:test";
import { createAssetLibrary } from "../public/asset-library.js";
import { assetApi } from "../public/asset-api.js";
import { createDomFixture } from "./fixtures/dom.mjs";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const group = {
  groupId: "group",
  name: "认证组",
  type: "aigc",
  state: "ready",
  revision: 7,
  materialCount: 2,
};
const material = {
  materialId: "material",
  groupId: "group",
  name: "认证图片",
  state: "active",
  revision: 3,
};
async function setup(item = group, overrides = {}, assetPicker) {
  const { document: doc } = createDomFixture();
  const calls = [];
  const api = {
    capabilities: async () => ({ deletions: null }),
    groups: async () => ({ items: [item], nextCursor: null }),
    materials: async () => ({ items: [item], nextCursor: null }),
    renameMaterialGroup: async (...args) => {
      calls.push(["rename", ...args]);
      return {};
    },
    deleteMaterialGroup: async (...args) => {
      calls.push(["group", ...args]);
      return {};
    },
    deleteMaterial: async (...args) => {
      calls.push(["material", ...args]);
      return {};
    },
    ...overrides,
  };
  const controller = createAssetLibrary({
    document: doc,
    api,
    ...(assetPicker ? { assetPicker } : {}),
  });
  controller.setContext({ userId: "owner", sessionId: "session", mode: "dev" });
  controller.activate(true, "seedance", item.materialId ? item.groupId : null);
  await tick();
  const button = (name) =>
    doc
      .getElementById("assetGrid")
      .querySelectorAll("button")
      .find((b) => b.textContent === name);
  const accept = () => doc.getElementById("assetDialogAccept").click();
  const upstream = async () => {
    const select = doc
      .getElementById("assetDialogBody")
      .querySelector("select");
    select.value = "upstream";
    await select.dispatch("change");
  };
  return { doc, controller, calls, button, accept, upstream };
}

test("group import selects images and registers the stable asset in the selected group", async () => {
  const registrations = [];
  const { doc } = await setup(
    material,
    {
      group: async () => group,
      registerMaterial: async (...args) => {
        registrations.push(args);
        return { operation: { id: "op", state: "succeeded" } };
      },
    },
    () => ({
      open: async () => [{ assetId: "asset", filename: "sample.png" }],
    }),
  );
  await doc.getElementById("assetImportGroup").click();
  await tick();
  assert.equal(registrations.length, 1);
  assert.equal(registrations[0][0], "group");
  assert.equal(registrations[0][1].assetId, "asset");
  assert.equal(registrations[0][1].name, "sample.png");
});

test("group import rejects an unknown group before opening the picker", async () => {
  let opened = false;
  const { doc } = await setup(
    material,
    { group: async () => ({ ...group, state: "unknown" }) },
    () => ({
      open: async () => {
        opened = true;
        return [];
      },
    }),
  );
  await doc.getElementById("assetImportGroup").click();
  await tick();
  assert.equal(opened, false);
  assert.match(doc.getElementById("assetStatus").textContent, /尚未就绪/);
});

test("material API uses local IDs, revision and exact scope contracts", async () => {
  const original = globalThis.fetch,
    calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return Response.json({});
  };
  try {
    await assetApi.renameMaterialGroup("a/b", { revision: 7, name: "新名称" });
    await assetApi.deleteMaterial("m", {
      requestId: "r",
      revision: 3,
      scope: "local",
    });
    await assetApi.deleteMaterialGroup("g", {
      requestId: "r",
      revision: 7,
      scope: "upstream",
      confirmCascade: true,
    });
    assert.deepEqual(
      calls.map(({ url, init }) => [url, init.method, JSON.parse(init.body)]),
      [
        [
          "/api/v1/materials/groups/a%2Fb",
          "PATCH",
          { revision: 7, name: "新名称" },
        ],
        [
          "/api/v1/materials/items/m/delete",
          "POST",
          { requestId: "r", revision: 3, scope: "local" },
        ],
        [
          "/api/v1/materials/groups/g/delete",
          "POST",
          {
            requestId: "r",
            revision: 7,
            scope: "upstream",
            confirmCascade: true,
          },
        ],
      ],
    );
  } finally {
    globalThis.fetch = original;
  }
});

test("group rename uses the observed revision, enforces names and does not blindly retry", async () => {
  const f = await setup();
  await f.button("修改组名").click();
  f.doc.getElementById("assetDialogBody").querySelector("input").value =
    "  新组名  ";
  await f.accept();
  await tick();
  assert.deepEqual(f.calls[0].slice(0, 3), [
    "rename",
    "group",
    { revision: 7, name: "新组名" },
  ]);
  assert.equal(f.button("修改组名").disabled, false);
  assert.equal(f.button("删除素材组").disabled, false);
  await f.button("修改组名").click();
  f.doc.getElementById("assetDialogBody").querySelector("input").value =
    "字".repeat(101);
  await f.accept();
  await tick();
  assert.equal(f.calls.length, 1);
  assert.match(f.doc.getElementById("assetStatus").textContent, /100/);
  f.controller.activate(false);
});

test("upstream group deletion requires an explicit cascade confirmation and preserves the exact retry", async () => {
  const inputs = [];
  let attempts = 0;
  const f = await setup(group, {
    deleteMaterialGroup: async (id, input) => {
      inputs.push({ id, input: structuredClone(input) });
      if (attempts++ === 0) throw new TypeError("lost response");
      return {
        operation: { operationId: "original-operation", state: "unknown" },
      };
    },
  });
  await f.button("删除素材组").click();
  assert.equal(
    f.doc.getElementById("assetDialogBody").querySelector("select").value,
    "local",
  );
  await f.upstream();
  assert.equal(f.doc.getElementById("assetDialogAccept").disabled, true);
  assert.match(
    f.doc.getElementById("assetDialogBody").textContent,
    /未同步.*本地移除.*新增/,
  );
  await f.accept();
  await tick();
  assert.equal(inputs.length, 0);
  await f.button("删除素材组").click();
  await f.upstream();
  const check = f.doc.getElementById("assetDialogBody").querySelector("input");
  check.checked = true;
  await check.dispatch("change");
  assert.equal(f.doc.getElementById("assetDialogAccept").disabled, false);
  await f.accept();
  await tick();
  await f.doc.getElementById("assetRetry").click();
  await tick();
  assert.equal(inputs.length, 2);
  assert.deepEqual(inputs[0], inputs[1]);
  assert.deepEqual(
    { ...inputs[0].input, requestId: "frozen" },
    {
      requestId: "frozen",
      revision: 7,
      scope: "upstream",
      confirmCascade: true,
    },
  );
  assert.equal(f.controller.state.operations[0].id, "original-operation");
  assert.match(f.doc.getElementById("assetStatus").textContent, /待核对/);
  f.controller.activate(false);
});

test("local removal does not send cascade consent and cancellation never deletes", async () => {
  for (const item of [material, group]) {
    const f = await setup(item),
      name = item.materialId ? "删除认证素材" : "删除素材组";
    await f.button(name).click();
    await f.doc.getElementById("assetDialogCancel").click();
    await tick();
    assert.equal(f.calls.length, 0);
    await f.button(name).click();
    await f.accept();
    await tick();
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0][2].scope, "local");
    assert.equal(Object.hasOwn(f.calls[0][2], "confirmCascade"), false);
    assert.equal(f.controller.state.retry, null);
    f.controller.activate(false);
  }
});

test("changing deletion scope resets cascade consent", async () => {
  const f = await setup();
  await f.button("删除素材组").click();
  await f.upstream();
  const body = f.doc.getElementById("assetDialogBody"),
    check = body.querySelector("input"),
    select = body.querySelector("select");
  check.checked = true;
  await check.dispatch("change");
  select.value = "local";
  await select.dispatch("change");
  await f.upstream();
  assert.equal(check.checked, false);
  assert.equal(f.doc.getElementById("assetDialogAccept").disabled, true);
  await f.doc.getElementById("assetDialogCancel").click();
  f.controller.activate(false);
});

test("account or same-account session change closes destructive confirmation", async () => {
  for (const context of [
    { userId: "other", sessionId: "new", mode: "dev" },
    { userId: "owner", sessionId: "new", mode: "dev" },
  ]) {
    const f = await setup();
    await f.button("删除素材组").click();
    await f.upstream();
    const check = f.doc
      .getElementById("assetDialogBody")
      .querySelector("input");
    check.checked = true;
    await check.dispatch("change");
    f.controller.setContext(context);
    await f.accept();
    await tick();
    assert.equal(f.calls.length, 0);
    assert.equal(f.doc.getElementById("assetDialog").open, false);
    f.controller.activate(false);
  }
});

test("unknown material deletion survives reload and only queries the saved operation", async () => {
  const original = globalThis.sessionStorage,
    storage = new Map();
  globalThis.sessionStorage = {
    setItem: (key, value) => storage.set(key, value),
    getItem: (key) => storage.get(key) || null,
  };
  try {
    const f = await setup(material, {
      deleteMaterial: async () => ({
        operation: {
          operationId: "saved-delete",
          state: "unknown",
          errorCode: "UPSTREAM_RESULT_UNKNOWN",
        },
      }),
    });
    await f.button("删除认证素材").click();
    await f.upstream();
    await f.accept();
    await tick();
    assert.equal(f.controller.state.operations[0].id, "saved-delete");
    f.controller.activate(false);
    const reads = [];
    const next = await setup(material, {
      deleteMaterial: async () =>
        assert.fail("must query the original deletion"),
      operation: async (id) => {
        reads.push(id);
        return { operationId: id, state: "succeeded" };
      },
    });
    const query = next.doc
      .getElementById("assetOperations")
      .querySelectorAll("button")
      .find((button) => button.textContent === "查询原操作");
    await query.click();
    await tick();
    assert.deepEqual(reads, ["saved-delete"]);
    assert.equal(next.controller.state.operations[0].state, "succeeded");
    next.controller.activate(false);
  } finally {
    globalThis.sessionStorage = original;
  }
});

test("a late delete receipt from an old account cannot persist into the current account", async () => {
  let finish;
  const f = await setup(material, {
    deleteMaterial: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  });
  await f.button("删除认证素材").click();
  await f.upstream();
  await f.accept();
  await tick();
  f.controller.setContext({ userId: "other", sessionId: "new", mode: "dev" });
  finish({ operation: { operationId: "old-delete", state: "unknown" } });
  await tick();
  assert.deepEqual(f.controller.state.operations, []);
  f.controller.activate(false);
});

test("rename and local removal retain server errors without offering unsafe replay", async () => {
  const error = Object.assign(new Error("connection lost"), { status: 503 });
  const f = await setup(group, {
    renameMaterialGroup: async () => {
      throw error;
    },
    deleteMaterialGroup: async () => {
      throw error;
    },
  });
  await f.button("修改组名").click();
  f.doc.getElementById("assetDialogBody").querySelector("input").value =
    "新名称";
  await f.accept();
  await tick();
  assert.equal(f.controller.state.retry, null);
  assert.equal(f.controller.state.items[0].name, group.name);
  await f.button("删除素材组").click();
  await f.accept();
  await tick();
  assert.equal(f.controller.state.retry, null);
  assert.equal(f.controller.state.items.length, 1);
  f.controller.activate(false);
});
