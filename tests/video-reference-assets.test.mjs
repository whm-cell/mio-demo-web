import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createDomFixture } from "./fixtures/dom.mjs";
import { appendVideoAssetField } from "../public/video-assets.js";
import { getAssetPicker } from "../public/asset-picker.js";
import { createVideoJob } from "../public/api.js";
import { decodeVideoCreateRequest } from "../../mio/src/generations/video-contracts.ts";
import { validateVideoParameters } from "../../mio/src/providers/onelink/video-route.ts";

const spec = {
  ratios: [],
  resolutions: [],
  durations: [],
  maxPromptCodepoints: 5000,
  maxImages: 3,
  maxVideos: 1,
  maxAudios: 1,
  maxInputs: 4,
  maxSubjects: 2,
  maxSubjectImages: 2,
  generateAudio: false,
  watermark: false,
  offPeak: false,
  audioSettings: [],
  requiresResolution: false,
  referenceAudioRequiresVisual: true,
  referenceDurations: [],
};
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
function setup(mode = "full", overrides = {}) {
  const dom = createDomFixture(),
    doc = dom.document,
    notices = [],
    posts = [];
  const parameters = { ...spec, ...overrides };
  const files = ["image", "video", "audio"].map((type) => ({
    historyId: randomUUID(),
    assetId: randomUUID(),
    displayName:
      type + "." + { image: "png", video: "mp4", audio: "mp3" }[type],
    mediaType: type,
    original: {
      contentType: {
        image: "image/png",
        video: "video/mp4",
        audio: "audio/mpeg",
      }[type],
      sizeBytes: 12,
    },
  }));
  const group = {
    groupId: randomUUID(),
    name: "认证组",
    state: "ready",
    authStatus: "verified",
  };
  const material = {
    materialId: randomUUID(),
    groupId: group.groupId,
    name: "认证图片",
    assetType: "image",
    state: "active",
  };
  const root = doc.createElement("div");
  const record = appendVideoAssetField({
    container: root,
    document: doc,
    key: mode === "reference_subjects" ? "subjects" : "references",
    parameters,
    mode,
    onError: (text) => notices.push(text),
  });
  root.children[0].isConnected = true;
  const picker = getAssetPicker(doc);
  picker.setContext({ userId: "owner", sessionId: "session", mode: "dev" });
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const target = new URL(url, "https://fixture.invalid"),
      body = options.body ? JSON.parse(options.body) : null;
    let response;
    if (target.pathname === "/api/v1/materials/groups")
      response = { items: [group], nextCursor: null };
    else if (
      target.pathname === `/api/v1/materials/groups/${group.groupId}/materials`
    )
      response = { items: [material], nextCursor: null };
    else if (target.pathname === `/api/v1/materials/groups/${group.groupId}`)
      response = group;
    else if (
      target.pathname === `/api/v1/materials/items/${material.materialId}`
    )
      response = material;
    else if (target.pathname === "/api/v1/asset-history")
      response = {
        items: files.filter(
          (item) => item.mediaType === target.searchParams.get("mediaType"),
        ),
        nextCursor: null,
      };
    else if (target.pathname === "/api/v1/downloads/resolve") {
      const file = files.find(
        (item) => item.historyId === body.source.historyId,
      );
      response = {
        assetId: file.assetId,
        contentType: file.original.contentType,
        sizeBytes: 12,
        downloadUrl: "https://private.invalid/transient",
      };
    } else if (target.pathname === "/api/v1/compute/videos") {
      posts.push(body);
      response = { status: "accepted" };
    } else throw new Error("Unexpected fixture request");
    return new Response(JSON.stringify(response));
  };
  const buttons = (text) =>
    root
      .querySelectorAll("button")
      .filter((button) => button.textContent === text);
  async function choose(
    type,
    button = buttons(
      "选择" + { image: "图片", video: "视频", audio: "音频" }[type],
    )[0],
  ) {
    await button.click();
    await tick();
    assert.equal(picker.state.open, true);
    const check = doc
      .getElementById("assetPickerGrid")
      .querySelectorAll("input")[0];
    assert.equal(check.disabled, false);
    check.checked = true;
    await check.dispatch("change");
    await doc.getElementById("assetPickerAccept").click();
    await tick();
    assert.equal(picker.state.open, false);
  }
  const payload = () => ({
    requestId: randomUUID(),
    modelRef: "onelink:model:" + randomUUID(),
    expectedCapabilitiesVersion: "fixture-v1",
    parameters: {
      mode,
      prompt: "[@主角] [@配角] 晨光中奔跑",
      [mode === "reference_subjects" ? "subjects" : "references"]:
        record.read(),
    },
  });
  function validate(input = payload()) {
    const decoded = decodeVideoCreateRequest(input);
    assert.equal(
      validateVideoParameters(decoded.parameters, {
        driver: "volcengine-ark-videos",
        paramSpec: { supportedModes: [mode], parameters },
      }),
      true,
    );
    return input;
  }
  return {
    doc,
    root,
    record,
    files,
    group,
    material,
    picker,
    buttons,
    choose,
    notices,
    posts,
    payload,
    validate,
    close() {
      picker.close();
      globalThis.fetch = original;
    },
  };
}

test("mixed-media reference picker submits ordered roles and stable IDs accepted by production video contracts", async () => {
  const f = setup();
  try {
    for (const type of ["image", "video", "audio"]) await f.choose(type);
    assert.deepEqual(
      f.record.read().map((item) => item.role),
      ["reference_image", "reference_video", "reference_audio"],
    );
    const input = f.validate();
    await createVideoJob(input);
    assert.deepEqual(f.posts[0], input);
    assert.doesNotMatch(JSON.stringify(input), /https:|downloadUrl|transient/);
    const row = f.root
      .querySelectorAll("button")
      .find(
        (button) => button.attributes.get("aria-label") === "上移 video.mp4",
      );
    await row.click();
    assert.deepEqual(
      f.record.read().map((item) => item.mediaType),
      ["video", "image", "audio"],
    );
    assert.equal(f.buttons("选择视频")[0].disabled, true);
    const remove = f.root
      .querySelectorAll("button")
      .find(
        (button) => button.attributes.get("aria-label") === "移除 video.mp4",
      );
    await remove.click();
    assert.equal(f.buttons("选择视频")[0].disabled, false);
  } finally {
    f.close();
  }
});

test("video modes require a typed video and audio-only references require a visual source", async () => {
  for (const mode of ["full", "video_ref", "video_edit"]) {
    const f = setup(mode);
    try {
      await f.choose("audio");
      assert.throws(() => f.record.read(), /视频|音频/);
      await f.choose("video");
      f.validate();
      assert.equal(f.record.read()[1].mediaType, "video");
    } finally {
      f.close();
    }
  }
});

test("subject editor preserves named image groups and refuses empty, duplicate or over-budget subjects", async () => {
  const f = setup("reference_subjects");
  try {
    assert.throws(() => f.record.read(), /至少添加/);
    await f.buttons("添加主体")[0].click();
    let names = f.root.querySelectorAll("input");
    names[0].value = "主角";
    await f.choose("image", f.buttons("选择主体图片")[0]);
    await f.buttons("插入主体引用")[0].click();
    assert.equal(f.doc.getElementById("videoPrompt").value, "[@主角]");
    await f.buttons("添加主体")[0].click();
    names = f.root.querySelectorAll("input");
    names[1].value = "主角";
    assert.throws(() => f.record.read(), /名称/);
    names[1].value = "配角";
    assert.throws(() => f.record.read(), /选择图片/);
    await f.choose("image", f.buttons("选择主体图片")[1]);
    const input = f.validate();
    await createVideoJob(input);
    assert.deepEqual(
      f.posts[0].parameters.subjects.map((item) => item.name),
      ["主角", "配角"],
    );
    assert.equal(f.buttons("添加主体")[0].disabled, true);
    f.record.clear();
    assert.equal(f.root.querySelectorAll("input").length, 0);
    assert.throws(() => f.record.read(), /至少添加/);
  } finally {
    f.close();
  }
});

test("published limits block additions and clear cancels stale picker results", async () => {
  const f = setup("full", {
    maxImages: 1,
    maxVideos: 0,
    maxAudios: 0,
    maxInputs: 1,
  });
  try {
    assert.equal(f.buttons("选择视频").length, 0);
    await f.choose("image");
    assert.equal(f.buttons("选择图片")[0].disabled, true);
    f.record.clear();
    await f.buttons("选择图片")[0].click();
    await tick();
    f.record.clear();
    f.picker.close();
    await tick();
    assert.throws(() => f.record.read(), /选择参考素材/);
  } finally {
    f.close();
  }
});

test("certified image selection checks current state and submits only local material identity", async () => {
  const f = setup("full", { materialImages: true });
  try {
    await f.buttons("选择图片")[0].click();
    await tick();
    assert.equal(f.doc.getElementById("assetPickerMaterials").hidden, false);
    await f.doc.getElementById("assetPickerMaterials").click();
    await tick();
    await f.doc
      .getElementById("assetPickerGrid")
      .querySelector("button")
      .click();
    await tick();
    const check = f.doc
      .getElementById("assetPickerGrid")
      .querySelector("input");
    check.checked = true;
    await check.dispatch("change");
    f.material.state = "rejected";
    await f.doc.getElementById("assetPickerAccept").click();
    await tick();
    assert.equal(f.picker.state.open, true);
    assert.match(f.doc.getElementById("assetPickerStatus").textContent, /失效/);
    f.material.state = "active";
    await f.doc.getElementById("assetPickerAccept").click();
    await tick();
    const input = f.validate();
    assert.deepEqual(input.parameters.references, [
      {
        materialId: f.material.materialId,
        mediaType: "image",
        role: "reference_image",
      },
    ]);
    await createVideoJob(input);
    assert.deepEqual(f.posts[0], input);
    assert.doesNotMatch(JSON.stringify(input), /assetId|https:|upstream/);
  } finally {
    f.close();
  }
});

test("certified selection is hidden outside explicitly supported full mode", async () => {
  for (const [mode, overrides] of [
    ["full", {}],
    ["video_ref", { materialImages: true }],
  ]) {
    const f = setup(mode, overrides);
    try {
      await f.buttons("选择图片")[0].click();
      await tick();
      assert.equal(f.doc.getElementById("assetPickerMaterials").hidden, true);
    } finally {
      f.close();
    }
  }
});
