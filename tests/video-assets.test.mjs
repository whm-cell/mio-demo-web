import assert from "node:assert/strict";
import test from "node:test";
import { createDomFixture } from "./fixtures/dom.mjs";
import { getAssetPicker } from "../public/asset-picker.js";

async function until(condition) {
  const deadline = Date.now() + 2000;
  while (!condition() && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(condition(), "expected UI operation completed");
}

test("video first and last frames use the shared picker and submit stable asset IDs exactly once", async () => {
  const original = {
    document: globalThis.document,
    window: globalThis.window,
    Option: globalThis.Option,
    fetch: globalThis.fetch,
  };
  const dom = createDomFixture(),
    doc = dom.document,
    calls = [];
  const first = "10000000-0000-4000-8000-000000000001",
    last = "10000000-0000-4000-8000-000000000002";
  const proto = Object.getPrototypeOf(doc.createElement("div"));
  proto.add = function (child) {
    this.append(child);
  };
  proto.removeAttribute = function (name) {
    this.attributes.delete(name);
  };
  Object.defineProperty(proto, "options", {
    get() {
      return this.children;
    },
  });
  doc.body = doc.createElement("body");
  const events = new EventTarget();
  doc.addEventListener = events.addEventListener.bind(events);
  doc.dispatchEvent = events.dispatchEvent.bind(events);
  globalThis.document = doc;
  globalThis.window = { location: { hash: "#video" }, addEventListener() {} };
  globalThis.Option = function (text, value) {
    const option = doc.createElement("option");
    option.textContent = text;
    option.value = value;
    return option;
  };
  globalThis.fetch = async (url, options = {}) => {
    const path = new URL(url, "http://fixture.test").pathname;
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ path, body, method: options.method });
    let response;
    if (path.endsWith("/models"))
      response = {
        items: [{ modelRef: "fixture-video", name: "隔离视频模型" }],
      };
    else if (path.includes("video-capabilities"))
      response = {
        available: true,
        capabilitiesVersion: "current-version",
        modes: [{ mode: "start_end", supported: true, parameters: {} }],
      };
    else if (path === "/api/v1/asset-history")
      response = {
        items: [
          {
            historyId: "history",
            assetId: first,
            mediaType: "image",
            displayName: "首帧.png",
            original: { contentType: "image/png", sizeBytes: 12 },
          },
        ],
        nextCursor: null,
      };
    else if (path.endsWith("/nodes"))
      response = {
        items: [
          {
            kind: "file",
            libraryItemId: "last-file",
            assetId: last,
            name: "尾帧.png",
            contentType: "image/png",
            size: 12,
          },
        ],
        nextCursor: null,
        breadcrumbs: [],
      };
    else if (path.endsWith("/resolve"))
      response = {
        assetId: body.source.kind === "generation_history" ? first : last,
        contentType: "image/png",
        sizeBytes: 12,
        downloadUrl: "https://private.invalid/temporary",
      };
    else if (path === "/api/v1/compute/videos" && options.method === "POST")
      response = { status: "accepted" };
    else throw new Error("Unexpected request " + path);
    return new Response(JSON.stringify(response), {
      headers: { "content-type": "application/json" },
    });
  };
  try {
    const picker = getAssetPicker(doc);
    picker.setContext({ mode: "dev", userId: "owner", sessionId: "session" });
    await import("../public/video.js?asset-input-test");
    const fields = doc.getElementById("videoModeFields");
    await until(() => fields._videoControls?.size === 2);
    for (const [index, key] of ["firstFrame", "lastFrame"].entries()) {
      const wrapper = fields.children[index];
      wrapper.isConnected = true;
      const choose = wrapper.querySelectorAll("button")[0].click();
      await until(() => picker.state.open && !picker.state.loading);
      if (index === 1) {
        await doc.getElementById("assetPickerLibrary").click();
        await until(() => !picker.state.loading);
      }
      const check = doc
        .getElementById("assetPickerGrid")
        .querySelectorAll("input")[0];
      check.checked = true;
      await check.dispatch("change");
      await doc.getElementById("assetPickerAccept").click();
      await choose;
      assert.equal(
        fields._videoControls.get(key).control.value,
        index ? last : first,
      );
      assert.equal(
        fields._videoControls.get(key).source.kind,
        index ? "personal_library" : "generation_history",
      );
    }
    doc.getElementById("videoPrompt").value = "从晨光到黄昏";
    doc.getElementById("videoSubmitConfirm").checked = true;
    await doc.getElementById("videoSubmitForm").dispatch("submit");
    const videoPosts = () =>
      calls.filter((call) => call.path === "/api/v1/compute/videos");
    await until(() => videoPosts().length === 1);
    assert.deepEqual(videoPosts()[0].body.parameters, {
      mode: "start_end",
      prompt: "从晨光到黄昏",
      firstFrame: { assetId: first },
      lastFrame: { assetId: last },
    });
    assert.equal(
      videoPosts()[0].body.expectedCapabilitiesVersion,
      "current-version",
    );
    assert.match(videoPosts()[0].body.requestId, /^[0-9a-f-]{36}$/);
    assert.doesNotMatch(
      JSON.stringify(videoPosts()[0].body),
      /temporary|https:|downloadUrl/,
    );
    await fields.children[1].querySelectorAll("button")[1].click();
    await doc.getElementById("videoSubmitForm").dispatch("submit");
    assert.equal(videoPosts().length, 1);
    assert.match(
      doc.getElementById("videoNotice").textContent,
      /需要从资产库选择图片/,
    );
    picker.setContext({
      mode: "dev",
      userId: "other",
      sessionId: "new-session",
    });
    for (const record of fields._videoControls.values()) {
      assert.equal(record.control.value, "");
      assert.equal(record.source, null);
    }
    assert.doesNotMatch(fields.textContent, /首帧\.png|尾帧\.png/);
    assert.equal(doc.getElementById("videoSubmitConfirm").checked, false);
    assert.equal(doc.getElementById("videoSubmitBtn").disabled, true);
  } finally {
    getAssetPicker(doc).close();
    for (const [name, value] of Object.entries(original)) {
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
    }
  }
});
