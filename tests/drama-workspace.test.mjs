import assert from "node:assert/strict";
import test from "node:test";
import { createDramaWorkspace } from "../public/drama.js";
import { MAX_ASSET_UPLOAD_BYTES } from "../public/drama-api.js";


const flush = async (count = 12) => {
  for (let index = 0; index < count; index += 1)
    await new Promise((resolve) => setTimeout(resolve, 0));
};

function createDocument() {
  class Node {
    constructor(tag, document) {
      this.tagName = tag.toUpperCase();
      this.ownerDocument = document;
      this.children = [];
      this.parentNode = null;
      this.dataset = {};
      this.attributes = new Map();
      this.listeners = new Map();
      this._classes = new Set();
      this._text = "";
      this._value = "";
      this.disabled = false;
      this.checked = false;
      this.open = false;
      this.hidden = false;
      this.classNameValue = "";
      this.classList = {
        add: (...names) => names.forEach((name) => this._classes.add(name)),
        remove: (...names) => names.forEach((name) => this._classes.delete(name)),
        contains: (name) => this._classes.has(name),
        toggle: (name, force) => {
          const on = force ?? !this._classes.has(name);
          if (on) this._classes.add(name);
          else this._classes.delete(name);
          return on;
        },
      };
    }
    get className() {
      return [...this._classes].join(" ");
    }
    set className(value) {
      this._classes = new Set(String(value).split(/\s+/).filter(Boolean));
    }
    get textContent() {
      return this._text + this.children.map((child) => child.textContent).join("");
    }
    set textContent(value) {
      this._text = String(value);
      this.replaceChildren();
    }
    get value() {
      return this._value;
    }
    set value(value) {
      this._value = String(value);
    }
    get isConnected() {
      return true;
    }
    get firstChild() {
      return this.children[0] || null;
    }
    append(...nodes) {
      for (const node of nodes) {
        if (!node || typeof node !== "object" || typeof node.remove !== "function")
          throw new Error(`invalid child for ${this.tagName}: ${String(node)}`);
        node.remove();
        this.children.push(node);
        node.parentNode = this;
      }
    }
    replaceChildren(...nodes) {
      for (const child of this.children) child.parentNode = null;
      this.children = [];
      if (nodes.length) this.append(...nodes);
    }
    remove() {
      if (!this.parentNode) return;
      const index = this.parentNode.children.indexOf(this);
      if (index >= 0) this.parentNode.children.splice(index, 1);
      this.parentNode = null;
    }
    setAttribute(name, value) {
      this.attributes.set(name, String(value));
    }
    getAttribute(name) {
      return this.attributes.get(name) ?? null;
    }
    removeAttribute(name) {
      this.attributes.delete(name);
    }
    addEventListener(type, callback) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(callback);
    }
    async dispatch(type, value = {}) {
      for (const callback of this.listeners.get(type) || [])
        await callback({ preventDefault() {}, target: this, ...value });
    }
    click() {
      this.ownerDocument.clicks.push({ tag: this.tagName, text: this.textContent });
      return this.dispatch("click");
    }
    focus() {}
    showModal() {
      this.open = true;
    }
    close() {
      this.open = false;
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
    querySelectorAll(selector) {
      const parts = selector.split(",").map((part) => part.trim());
      const matches = (node) =>
        parts.some((part) =>
          part.startsWith(".") ? node.classList.contains(part.slice(1)) : node.tagName === part.toUpperCase(),
        );
      const out = [];
      const visit = (node) => {
        for (const child of node.children) {
          if (matches(child)) out.push(child);
          visit(child);
        }
      };
      visit(this);
      return out;
    }
  }
  const document = {
    clicks: [],
    createElement: (tag) => new Node(tag, document),
    querySelector: () => null,
  };
  document.body = new Node("body", document);
  document.head = new Node("head", document);
  return document;
}

const walk = (node, out = []) => {
  out.push(node);
  for (const child of node.children) walk(child, out);
  return out;
};
const buttons = (root) =>
  walk(root).filter((node) => node.tagName === "BUTTON");
const buttonByText = (root, text) =>
  buttons(root).find((node) => node.textContent.trim() === text);
const buttonsByText = (root, text) =>
  buttons(root).filter((node) => node.textContent.trim() === text);
const fieldValue = (root, index = 0) =>
  walk(root).filter((node) => ["INPUT", "TEXTAREA", "SELECT"].includes(node.tagName))[index];

const PROJECT = "11111111-1111-4111-8111-111111111111";
const EPISODE = "22222222-2222-4222-8222-222222222222";
const SUBJECT = "33333333-3333-4333-8333-333333333333";
const SHOT = "44444444-4444-4444-8444-444444444444";
const ASSET = "55555555-5555-4555-8555-555555555555";
const ASSET2 = "66666666-6666-4666-8666-666666666666";
const CANDIDATE = "77777777-7777-4777-8777-777777777777";
const SUBJECT_CANDIDATE = "88888888-8888-4888-8888-888888888888";

function fixture() {
  const project = {
    projectId: PROJECT,
    name: "雨夜漫剧",
    description: "",
    aspectRatio: "16:9",
    creationMode: "dialogue",
    revision: "2",
    archivedAt: null,
  };
  const episode = {
    episodeId: EPISODE,
    projectId: PROJECT,
    number: 1,
    title: "雨夜来客",
    status: "storyboarded",
    revision: "3",
  };
  const subject = {
    subjectId: SUBJECT,
    projectId: PROJECT,
    type: "character",
    name: "阿青",
    description: "撑着黑伞的少女",
    primaryCandidateId: SUBJECT_CANDIDATE,
    revision: "4",
  };
  const shot = {
    shotId: SHOT,
    ordinal: 0,
    content: { heading: "街口", description: "雨落在霓虹灯上" },
    primaryImageCandidateId: CANDIDATE,
    primaryVideoCandidateId: null,
    revision: "5",
    candidates: [
      {
        candidateId: CANDIDATE,
        mediaType: "image",
        assetId: ASSET,
        source: { kind: "generation_history", historyId: "history-1" },
        final: true,
        createdAt: "2026-11-30T00:00:00.000Z",
      },
      {
        candidateId: "99999999-9999-4999-8999-999999999999",
        mediaType: "image",
        assetId: ASSET2,
        source: { kind: "personal_library", libraryItemId: "library-1" },
        final: false,
        createdAt: "2026-11-30T00:00:00.000Z",
      },
    ],
    subjects: [],
  };
  const overview = {
    project,
    progress: {},
    assets: {
      subjects: [
        {
          subjectId: SUBJECT,
          type: "character",
          name: "阿青",
          description: "撑着黑伞的少女",
          primary: { candidateId: SUBJECT_CANDIDATE, assetId: ASSET2 },
          candidates: [
            {
              candidateId: SUBJECT_CANDIDATE,
              assetId: ASSET2,
              source: { kind: "personal_library", libraryItemId: "library-1" },
              createdAt: "2026-11-30T00:00:00.000Z",
            },
          ],
        },
      ],
      storyboards: [],
      audio: [],
      films: [],
    },
    readOnly: true,
  };
  return {
    project,
    episode,
    subject,
    shot,
    overview,
    storyboard: {
      episode: { episodeId: EPISODE, number: 1 },
      set: { storyboardSetId: "set-1", revision: "1" },
      items: [shot],
      nextCursor: null,
    },
  };
}

function createApi(data, overrides = {}) {
  const calls = [];
  const record = (method, args) => calls.push({ method, args });
  const api = {
    projects: async (input, options) => {
      record("projects", [input, options]);
      const out = { items: [...data.projects], nextCursor: null };
      return out;
    },
    overview: async (projectId, options) => {
      record("overview", [projectId, options]);
      return data.overview;
    },
    episodes: async (projectId, input, options) => {
      record("episodes", [projectId, input, options]);
      return { items: [data.episode], nextCursor: null };
    },
    subjects: async (projectId, input, options) => {
      record("subjects", [projectId, input, options]);
      return { items: [data.subject], nextCursor: null };
    },
    storyboard: async (episodeId, input, options) => {
      record("storyboard", [episodeId, input, options]);
      return data.storyboard;
    },
    upload: async (input, options) => {
      record("upload", [input, options]);
      return {
        assetId: "99999999-9999-4999-8999-999999999999",
        uploadUrl:
          "https://bucket-1250000000.cos.ap-shanghai.myqcloud.com/object/upload-key?sign=1",
        uploadHeaders: { "x-cos-acl": "private" },
        expiresIn: 300,
      };
    },
    completeUpload: async (assetId, options) => {
      record("completeUpload", [assetId, options]);
      return { assetId, status: "ready" };
    },
    resolveProjectAssets: async (projectId, assetIds, options) => {
      record("resolveProjectAssets", [projectId, assetIds, options]);
      return {
        items: assetIds.map((assetId) => ({
          assetId,
          available: true,
          filename: `${assetId.slice(0, 4)}.png`,
          contentType: "image/png",
          size: 2048,
          downloadUrl: `https://cdn.example.test/${assetId}?signature=short-lived`,
        })),
      };
    },
    createProject: async (input) => {
      record("createProject", [input]);
      const project = { ...data.project, projectId: PROJECT, name: input.name, revision: "1" };
      data.projects = [project];
      return project;
    },
    archiveProject: async (projectId, input) => {
      record("archiveProject", [projectId, input]);
      return { archived: true, project: data.project };
    },
    createEpisode: async (projectId, input) => {
      record("createEpisode", [projectId, input]);
      return { ...data.episode, ...input };
    },
    createSubject: async (projectId, input) => {
      record("createSubject", [projectId, input]);
      return { ...data.subject, ...input };
    },
    createShot: async (episodeId, input) => {
      record("createShot", [episodeId, input]);
      return { ...data.shot, ...input };
    },
    patchShot: async (shotId, input) => {
      record("patchShot", [shotId, input]);
      if (overrides.patchShot) return overrides.patchShot(input);
      return { ...data.shot, ...input, revision: "6" };
    },
    deleteShot: async (shotId, input) => {
      record("deleteShot", [shotId, input]);
      return { deleted: true, shotId };
    },
    addSubjectCandidate: async (subjectId, input) => {
      record("addSubjectCandidate", [subjectId, input]);
      return { candidateId: CANDIDATE, ...input, final: false };
    },
    deleteSubjectCandidate: async (subjectId, candidateId, input) => {
      record("deleteSubjectCandidate", [subjectId, candidateId, input]);
      return { deleted: true, candidateId, clearedFinal: false };
    },
    setSubjectPrimary: async (subjectId, input) => {
      record("setSubjectPrimary", [subjectId, input]);
      return { ...data.subject, primaryCandidateId: input.candidateId, revision: "5" };
    },
    cancelSubjectPrimary: async (subjectId, input) => {
      record("cancelSubjectPrimary", [subjectId, input]);
      return { ...data.subject, primaryCandidateId: null, revision: "5" };
    },
    addShotCandidate: async (shotId, input) => {
      record("addShotCandidate", [shotId, input]);
      return { candidateId: CANDIDATE, ...input, final: false };
    },
    deleteShotCandidate: async (shotId, candidateId, input) => {
      record("deleteShotCandidate", [shotId, candidateId, input]);
      return { deleted: true, candidateId, clearedFinal: false };
    },
    setShotFinal: async (shotId, input) => {
      record("setShotFinal", [shotId, input]);
      return { ...data.shot, primaryImageCandidateId: input.candidateId, revision: "6" };
    },
    cancelShotFinal: async (shotId, input) => {
      record("cancelShotFinal", [shotId, input]);
      return { ...data.shot, primaryImageCandidateId: null, revision: "6" };
    },
  };
  for (const [name, implementation] of Object.entries(overrides))
    if (name !== "patchShot") api[name] = implementation.bind(null, calls);
  api.calls = calls;
  return api;
}

function createPicker(selection = null) {
  const calls = [];
  return {
    calls,
    setContext(context) {
      calls.push({ method: "setContext", context });
    },
    async open(input) {
      calls.push({ method: "open", input });
      const value = typeof selection === "function" ? selection(input) : selection;
      if (!value) return null;
      return Array.isArray(value) ? value : [value];
    },
  };
}

function createAssets() {
  const calls = [];
  return {
    calls,
    async resolve(source) {
      calls.push({ method: "resolve", source });
      return {
        assetId: source.assetId,
        filename: "drama.png",
        contentType: "image/png",
        downloadUrl: "https://cdn.example.test/drama.png?signature=short-lived",
      };
    },
    async save(input) {
      calls.push({ method: "save", input });
      return { items: [{ libraryItemId: "saved" }] };
    },
  };
}

let requestSequence = 0;
const newRequestId = () => {
  requestSequence += 1;
  return `00000000-0000-4000-8000-${String(requestSequence).padStart(12, "0")}`;
};

function setup(options = {}) {
  requestSequence = 0;
  const data = fixture();
  data.projects = [data.project];
  const document = createDocument();
  const root = document.createElement("section");
  root.className = "drama-workspace";
  document.body.append(root);
  const api = options.api || createApi(data, options.overrides);
  const picker = options.picker || createPicker(options.selection);
  const assets = options.assets || createAssets();
  const uploadBytes =
    options.uploadBytes ||
    (async () => {
      throw new Error("unexpected upload transport");
    });
  const workspace = createDramaWorkspace({
    root,
    document,
    api,
    picker,
    assets,
    newRequestId,
    uploadBytes,
    chooseFile: options.chooseFile || null,
  });
  return { data, document, root, api, picker, assets, workspace };
}

async function activate(setupValue) {
  setupValue.workspace.setContext({ userId: "user-1", sessionId: "session-1", mode: "dev" });
  setupValue.workspace.activate();
  await flush();
  return setupValue;
}

test("activates the workspace with the injected context and renders projects, subjects and shots", async () => {
  const f = await activate(setup());
  assert.equal(f.api.calls[0].method, "projects");
  assert.equal(f.api.calls[1].method, "overview");
  assert.match(f.root.textContent, /雨夜漫剧/);
  assert.match(f.root.textContent, /阿青/);
  assert.match(f.root.textContent, /街口/);
  const sources = walk(f.root)
    .filter((node) => node.tagName === "IMG")
    .map((node) => node.src);
  assert.ok(sources.includes(`https://cdn.example.test/${ASSET}?signature=short-lived`));
  assert.ok(sources.includes(`https://cdn.example.test/${ASSET2}?signature=short-lived`));
  assert.equal(f.picker.calls[0].method, "setContext");
  assert.equal(f.picker.calls[0].context.sessionId, "session-1");
  const resolveCall = f.api.calls.find((entry) => entry.method === "resolveProjectAssets");
  assert.deepEqual(resolveCall.args[1].sort(), [ASSET, ASSET2].sort());
});

test("an empty project can create its first episode and first shot through visible controls", async () => {
  const episodes = [];
  const shots = [];
  const f = setup({
    overrides: {
      episodes: async () => ({ items: [...episodes], nextCursor: null }),
      storyboard: async () => ({ ...f.data.storyboard, items: [...shots] }),
      createEpisode: async (calls, projectId, input) => {
        calls.push({ method: "createEpisode", args: [projectId, input] });
        const episode = { ...f.data.episode, ...input, number: 1 };
        episodes.push(episode);
        return episode;
      },
      createShot: async (calls, episodeId, input) => {
        calls.push({ method: "createShot", args: [episodeId, input] });
        const shot = { ...f.data.shot, ...input, candidates: [] };
        shots.push(shot);
        return shot;
      },
    },
  });
  await activate(f);
  assert.match(f.root.textContent, /还没有分集/);
  assert.equal(buttonByText(f.root, "新建镜头"), undefined);
  const createEpisode = buttonByText(f.root, "+ 新建分集");
  assert.ok(createEpisode, "first episode action remains visible in an empty project");
  assert.equal(createEpisode.disabled, false);
  await createEpisode.click();
  let dialog = walk(f.document.body).find((node) => node.tagName === "DIALOG");
  fieldValue(dialog).value = "第一集";
  await buttonByText(dialog, "创建分集").click();
  await flush();
  assert.equal(f.api.calls.filter((entry) => entry.method === "createEpisode").length, 1);
  assert.match(f.root.textContent, /第一集/);
  assert.match(f.root.textContent, /本集还没有镜头/);
  const createShot = buttonByText(f.root, "新建镜头");
  assert.ok(createShot, "first shot action remains visible in an empty storyboard");
  assert.equal(createShot.disabled, false);
  await createShot.click();
  dialog = walk(f.document.body).find((node) => node.tagName === "DIALOG");
  fieldValue(dialog).value = "开场镜头";
  await buttonByText(dialog, "创建镜头").click();
  await flush();
  assert.equal(f.api.calls.filter((entry) => entry.method === "createShot").length, 1);
  assert.match(f.root.textContent, /开场镜头/);
});

test("adds subject candidates with the picker source object and refuses materials and legacy strings", async () => {
  const selection = {
    assetId: ASSET,
    source: { kind: "generation_history", historyId: "history-2" },
    contentType: "image/png",
  };
  const f = await activate(setup({ selection }));
  await buttonByText(f.root, "添加候选图").click();
  await flush();
  const call = f.api.calls.find((entry) => entry.method === "addSubjectCandidate");
  assert.ok(call);
  assert.deepEqual(call.args[1], {
    requestId: "00000000-0000-4000-8000-000000000001",
    source: { kind: "generation_history", historyId: "history-2" },
  });
  assert.equal(call.args[1].assetId, undefined);
  assert.equal(call.args[1].requestId, "00000000-0000-4000-8000-000000000001");

  const materialPicker = createPicker({
    assetId: ASSET,
    source: { kind: "material", materialId: "material-1" },
  });
  const second = await activate(setup({ picker: materialPicker }));
  await buttonByText(second.root, "添加候选图").click();
  await flush();
  assert.equal(
    second.api.calls.filter((entry) => entry.method === "addSubjectCandidate").length,
    0,
  );
  assert.match(second.root.textContent, /只接受生成历史或我的资产/);
});

test("unknown create results keep the original request identity and only retry when asked", async () => {
  const f = setup();
  let attempts = 0;
  f.api.createProject = async (input) => {
    attempts += 1;
    f.api.calls.push({ method: "createProject", args: [input] });
    if (attempts === 1) throw Object.assign(new Error("网络中断"), { name: "TypeError" });
    const project = { ...f.data.project, name: input.name, projectId: PROJECT, revision: "1" };
    f.data.projects = [project];
    return project;
  };
  await activate(f);
  await buttonByText(f.root, "新建项目").click();
  await flush();
  const dialog = walk(f.document.body).find((node) => node.tagName === "DIALOG");
  fieldValue(dialog).value = "新漫剧";
  await buttonByText(dialog, "创建项目").click();
  await flush();
  assert.equal(attempts, 1);
  assert.equal(f.workspace.state.pending.size, 1);
  assert.match(f.root.textContent, /结果未知/);
  const firstRequest = f.workspace.state.requestIds.get("project-create:新漫剧");
  assert.ok(firstRequest);
  await buttonByText(dialog, "创建项目").click();
  await flush();
  assert.equal(attempts, 2);
  const creates = f.api.calls.filter((entry) => entry.method === "createProject");
  assert.equal(creates.length, 2);
  assert.equal(creates[0].args[0].requestId, creates[1].args[0].requestId);
  assert.equal(creates[1].args[0].requestId, firstRequest);
  assert.deepEqual(creates[1].args[0], { requestId: firstRequest, name: "新漫剧" });
  assert.equal(f.workspace.state.pending.size, 0);
  assert.match(f.root.textContent, /新漫剧/);
});

test("context changes clear state, close confirmations and ignore late responses", async () => {
  let release;
  let projectCalls = 0;
  const late = new Promise((resolve) => {
    release = resolve;
  });
  const f = setup({
    overrides: {
      projects: async (calls, input, options) => {
        calls.push({ method: "projects", args: [input, options] });
        projectCalls += 1;
        if (projectCalls === 1) await late;
        return { items: projectCalls === 1 ? [f.data.project] : [], nextCursor: null };
      },
    },
  });
  f.workspace.setContext({ userId: "user-1", sessionId: "session-1", mode: "dev" });
  f.workspace.activate();
  await flush(2);
  f.workspace.setContext({ userId: "user-1", sessionId: "session-2", mode: "dev" });
  release();
  await flush();
  assert.equal(f.workspace.state.projects.length, 0);
  assert.equal(f.workspace.state.loading, false);

  const g = await activate(setup());
  await buttonByText(g.root, "归档项目").click();
  await flush();
  assert.ok(walk(g.document.body).some((node) => node.tagName === "DIALOG"));
  g.workspace.setContext({ userId: "user-2", sessionId: "session-9", mode: "dev" });
  await flush();
  assert.equal(walk(g.document.body).some((node) => node.tagName === "DIALOG"), false);
  assert.equal(
    g.api.calls.filter((entry) => entry.method === "archiveProject").length,
    0,
  );
  assert.equal(g.workspace.state.context.sessionId, "session-9");
  assert.equal(g.workspace.state.pending.size, 0);
});

test("revision conflicts keep the dialog draft and offer a refresh of latest content", async () => {
  const patchInputs = [];
  let attempts = 0;
  const f = setup({
    overrides: {
      patchShot: async (input) => {
        patchInputs.push(input);
        attempts += 1;
        if (attempts === 1) {
          const error = new Error("修订冲突");
          error.status = 409;
          error.code = "REVISION_CONFLICT";
          throw error;
        }
        return { ...f.data.shot, ...input, revision: "10" };
      },
    },
  });
  await activate(f);
  await buttonByText(f.root, "编辑").click();
  await flush();
  const dialog = walk(f.document.body).find((node) => node.tagName === "DIALOG");
  const heading = fieldValue(dialog);
  heading.value = "我改到一半的镜头";
  await buttonByText(dialog, "保存镜头").click();
  await flush();
  assert.ok(walk(f.document.body).includes(dialog));
  assert.equal(fieldValue(dialog).value, "我改到一半的镜头");
  assert.match(f.workspace.state.conflict, /草稿仍保留/);
  assert.match(f.root.textContent, /草稿仍保留/);
  const before = f.api.calls.filter((entry) => entry.method === "overview").length;
  f.data.shot.revision = "9";
  await buttonByText(f.root, "刷新最新内容").click();
  await flush();
  assert.ok(f.api.calls.filter((entry) => entry.method === "overview").length > before);
  assert.ok(walk(f.document.body).includes(dialog));
  assert.equal(fieldValue(dialog).value, "我改到一半的镜头");
  await buttonByText(dialog, "保存镜头").click();
  await flush();
  assert.equal(patchInputs.length, 2);
  assert.equal(patchInputs[1].baseRevision, "9");
  assert.equal(patchInputs[1].content.heading, "我改到一半的镜头");
  assert.equal(walk(f.document.body).includes(dialog), false);
});

test("preview, download and save use short-lived project assets and the drama_result source", async () => {
  const f = await activate(setup());
  await buttonsByText(f.root, "预览")[0].click();
  await flush();
  const dialog = walk(f.document.body).find((node) => node.tagName === "DIALOG");
  assert.ok(dialog);
  await buttonByText(dialog, "保存到我的资产").click();
  await flush();
  const save = f.assets.calls.find((entry) => entry.method === "save");
  assert.ok(save);
  assert.deepEqual(save.input.sources, [
    { kind: "drama_result", projectId: PROJECT, assetId: ASSET2 },
  ]);
  await buttonByText(dialog, "下载原件").click();
  await flush();
  const resolve = f.assets.calls.find((entry) => entry.method === "resolve");
  assert.ok(resolve);
  assert.deepEqual(resolve.source, {
    kind: "drama_result",
    projectId: PROJECT,
    assetId: ASSET2,
  });
  assert.ok(f.document.clicks.some((click) => click.tag === "A"));
});

test("create forms use the current episode and keep only the manual fields", async () => {
  const f = await activate(setup());
  await buttonByText(f.root, "新建镜头").click();
  await flush();
  const dialog = walk(f.document.body).find((node) => node.tagName === "DIALOG");
  const inputs = walk(dialog).filter((node) => ["INPUT", "TEXTAREA"].includes(node.tagName));
  inputs[0].value = "雨停之前";
  await buttonByText(dialog, "创建镜头").click();
  await flush();
  const call = f.api.calls.find((entry) => entry.method === "createShot");
  assert.ok(call);
  assert.equal(call.args[0], EPISODE);
  assert.deepEqual(call.args[1].content, { heading: "雨停之前" });
  assert.ok(call.args[1].requestId);
});

test("shot candidates carry mediaType and removals keep revision-only final writes", async () => {
  const selection = {
    assetId: ASSET,
    source: { kind: "personal_library", libraryItemId: "library-2" },
    contentType: "image/png",
  };
  const f = await activate(setup({ selection }));
  const shotCard = walk(f.root).find(
    (node) => node.tagName === "ARTICLE" && node.classList.contains("drama-shot"),
  );
  assert.ok(shotCard);
  await buttonByText(shotCard, "+ 添加图片").click();
  await flush();
  const add = f.api.calls.find((entry) => entry.method === "addShotCandidate");
  assert.ok(add);
  assert.deepEqual(add.args[1], {
    requestId: "00000000-0000-4000-8000-000000000001",
    source: { kind: "personal_library", libraryItemId: "library-2" },
    mediaType: "image",
  });
  assert.equal(add.args[1].assetId, undefined);

  const subjectCard = walk(f.root).find(
    (node) => node.tagName === "ARTICLE" && node.classList.contains("drama-subject"),
  );
  await buttonByText(subjectCard, "移除").click();
  await flush();
  const confirm = walk(f.document.body).find((node) => node.tagName === "DIALOG");
  await buttonByText(confirm, "移除候选").click();
  await flush();
  const remove = f.api.calls.find((entry) => entry.method === "deleteSubjectCandidate");
  assert.ok(remove);
  assert.equal(remove.args[1], SUBJECT_CANDIDATE);
  assert.ok(remove.args[2].requestId);

  const refreshedShot = walk(f.root).find(
    (node) => node.tagName === "ARTICLE" && node.classList.contains("drama-shot"),
  );
  await buttonByText(refreshedShot, "清除定稿").click();
  await flush();
  const clear = f.api.calls.find((entry) => entry.method === "cancelShotFinal");
  assert.ok(clear);
  assert.deepEqual(clear.args[1], { baseRevision: "5", mediaType: "image" });
  assert.equal(clear.args[1].requestId, undefined);
});


test("episode and subject forms stay inside the selected project and episode", async () => {
  const f = await activate(setup());
  await buttonByText(f.root, "+ 新建分集").click();
  await flush();
  let dialog = walk(f.document.body).find((node) => node.tagName === "DIALOG");
  const episodeInputs = walk(dialog).filter((node) => ["INPUT", "TEXTAREA"].includes(node.tagName));
  episodeInputs[0].value = "第二集";
  await buttonByText(dialog, "创建分集").click();
  await flush();
  const episodeCall = f.api.calls.find((entry) => entry.method === "createEpisode");
  assert.ok(episodeCall);
  assert.equal(episodeCall.args[0], PROJECT);
  assert.deepEqual(
    { ...episodeCall.args[1], requestId: "<stable>" },
    { requestId: "<stable>", title: "第二集" },
  );

  await buttonByText(f.root, "新建主体").click();
  await flush();
  dialog = walk(f.document.body).find((node) => node.tagName === "DIALOG");
  const subjectInputs = walk(dialog).filter((node) => ["INPUT", "TEXTAREA", "SELECT"].includes(node.tagName));
  subjectInputs[1].value = "老周";
  await buttonByText(dialog, "创建主体").click();
  await flush();
  const subjectCall = f.api.calls.find((entry) => entry.method === "createSubject");
  assert.ok(subjectCall);
  assert.equal(subjectCall.args[0], PROJECT);
  assert.deepEqual(
    { ...subjectCall.args[1], requestId: "<stable>" },
    {
      requestId: "<stable>",
      type: "character",
      name: "老周",
      episodeIds: [EPISODE],
    },
  );
});


test("an unknown save keeps its request id and retries from the visible pending action", async () => {
  const f = await activate(setup());
  let attempts = 0;
  f.assets.save = async (input) => {
    attempts += 1;
    f.assets.calls.push({ method: "save", input });
    if (attempts === 1) {
      const error = new Error("网关超时");
      error.status = 503;
      throw error;
    }
    return { items: [{ libraryItemId: "saved" }] };
  };
  await buttonsByText(f.root, "预览")[0].click();
  await flush();
  await buttonByText(walk(f.document.body).find((node) => node.tagName === "DIALOG"), "保存到我的资产").click();
  await flush();
  assert.equal(attempts, 1);
  assert.equal(f.workspace.state.pending.size, 1);
  assert.equal(walk(f.document.body).some((node) => node.tagName === "DIALOG"), false);
  await buttonByText(f.root, "重试原请求").click();
  await flush();
  assert.equal(attempts, 2);
  const saves = f.assets.calls.filter((entry) => entry.method === "save");
  assert.equal(saves[0].input.requestId, saves[1].input.requestId);
  assert.equal(f.workspace.state.pending.size, 0);
  assert.match(f.root.textContent, /已保存/);
});


const UPLOAD_ASSET = "99999999-9999-4999-8999-999999999999";
const uploadTarget =
  "https://bucket-1250000000.cos.ap-shanghai.myqcloud.com/object/upload-key?sign=1";

test("local subject upload runs init, signed bytes, completion and direct_upload candidate in order", async () => {
  const order = [];
  const file = { name: "portrait.png", type: "image/png", size: 25 * 1024 * 1024 };
  let chooseArgs = null;
  let bytesInput = null;
  const f = setup({
    chooseFile: async (input) => {
      chooseArgs = input;
      return file;
    },
    uploadBytes: async (input) => {
      order.push("bytes");
      bytesInput = input;
    },
  });
  await activate(f);
  const baseUpload = f.api.upload;
  const baseComplete = f.api.completeUpload;
  const baseCandidate = f.api.addSubjectCandidate;
  f.api.upload = async (...args) => {
    order.push("init");
    return { ...(await baseUpload(...args)), uploadUrl: uploadTarget };
  };
  f.api.completeUpload = async (...args) => {
    order.push("complete");
    return baseComplete(...args);
  };
  f.api.addSubjectCandidate = async (...args) => {
    order.push("candidate");
    return baseCandidate(...args);
  };
  const subjectCard = walk(f.root).find(
    (node) => node.tagName === "ARTICLE" && node.classList.contains("drama-subject"),
  );
  await buttonByText(subjectCard, "上传图片").click();
  await flush(20);
  assert.deepEqual(order, ["init", "bytes", "complete", "candidate"]);
  assert.equal(chooseArgs.accept, "image/*");
  const init = f.api.calls.find((entry) => entry.method === "upload");
  assert.deepEqual(init.args[0], {
    filename: "portrait.png",
    contentType: "image/png",
    size: 25 * 1024 * 1024,
  });
  assert.equal(bytesInput.uploadUrl, uploadTarget);
  assert.deepEqual(bytesInput.uploadHeaders, { "x-cos-acl": "private" });
  assert.equal(bytesInput.file, file);
  assert.ok(bytesInput.signal instanceof AbortSignal);
  const candidate = f.api.calls.find((entry) => entry.method === "addSubjectCandidate");
  assert.deepEqual(candidate.args[1], {
    requestId: "00000000-0000-4000-8000-000000000001",
    source: { kind: "direct_upload", assetId: UPLOAD_ASSET },
  });
  assert.equal(candidate.args[1].assetId, undefined);
  assert.equal(f.workspace.state.upload, null);
});

test("local shot video upload carries mediaType, allows the generic 1 GiB envelope and never auto-saves", async () => {
  const file = { name: "clip.mp4", type: "video/mp4", size: 30 * 1024 * 1024 };
  let chooseArgs = null;
  const f = setup({
    chooseFile: async (input) => {
      chooseArgs = input;
      return file;
    },
    uploadBytes: async () => {},
  });
  await activate(f);
  const baseUpload = f.api.upload;
  f.api.upload = async (...args) => {
    const result = await baseUpload(...args);
    return { ...result, uploadUrl: uploadTarget };
  };
  const shotCard = walk(f.root).find(
    (node) => node.tagName === "ARTICLE" && node.classList.contains("drama-shot"),
  );
  await buttonByText(shotCard, "上传视频").click();
  await flush(20);
  assert.equal(chooseArgs.accept, "video/*");
  const init = f.api.calls.find((entry) => entry.method === "upload");
  assert.equal(init.args[0].contentType, "video/mp4");
  assert.equal(init.args[0].size, 30 * 1024 * 1024);
  const candidate = f.api.calls.find((entry) => entry.method === "addShotCandidate");
  assert.deepEqual(candidate.args[1], {
    requestId: "00000000-0000-4000-8000-000000000001",
    source: { kind: "direct_upload", assetId: UPLOAD_ASSET },
    mediaType: "video",
  });
  assert.equal(f.assets.calls.some((entry) => entry.method === "save"), false);
});

test("canceling during byte transfer aborts the PUT and skips completion and candidate registration", async () => {
  let aborted = false;
  let bytesInput = null;
  const file = { name: "cancel.png", type: "image/png", size: 2048 };
  const f = setup({
    chooseFile: async () => file,
    uploadBytes: async (input) => {
      bytesInput = input;
      return new Promise((resolve, reject) => {
        input.signal.addEventListener("abort", () => {
          aborted = true;
          reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
        });
      });
    },
  });
  await activate(f);
  const baseUpload = f.api.upload;
  f.api.upload = async (...args) => {
    const result = await baseUpload(...args);
    return { ...result, uploadUrl: uploadTarget };
  };
  const subjectCard = walk(f.root).find(
    (node) => node.tagName === "ARTICLE" && node.classList.contains("drama-subject"),
  );
  await buttonByText(subjectCard, "上传图片").click();
  await flush(6);
  assert.equal(f.workspace.state.upload.stage, "bytes");
  const dialog = walk(f.document.body).find((node) => node.tagName === "DIALOG");
  await buttonByText(dialog, "关闭").click();
  await flush();
  assert.equal(aborted, true);
  assert.equal(bytesInput.signal.aborted, true);
  assert.equal(f.workspace.state.upload, null);
  assert.equal(walk(f.document.body).some((node) => node.tagName === "DIALOG"), false);
  assert.equal(f.api.calls.some((entry) => entry.method === "completeUpload"), false);
  assert.equal(f.api.calls.some((entry) => entry.method === "addSubjectCandidate"), false);
  assert.match(f.root.textContent, /已取消上传/);
});

test("a context switch aborts in-flight bytes and prevents later candidate registration", async () => {
  let aborted = false;
  const file = { name: "switch.png", type: "image/png", size: 2048 };
  const f = setup({
    chooseFile: async () => file,
    uploadBytes: async (input) =>
      new Promise((resolve, reject) => {
        input.signal.addEventListener("abort", () => {
          aborted = true;
          reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
        });
      }),
  });
  await activate(f);
  const baseUpload = f.api.upload;
  f.api.upload = async (...args) => {
    const result = await baseUpload(...args);
    return { ...result, uploadUrl: uploadTarget };
  };
  const subjectCard = walk(f.root).find(
    (node) => node.tagName === "ARTICLE" && node.classList.contains("drama-subject"),
  );
  await buttonByText(subjectCard, "上传图片").click();
  await flush(6);
  f.workspace.setContext({ userId: "user-2", sessionId: "session-2", mode: "dev" });
  await flush();
  assert.equal(aborted, true);
  assert.equal(f.workspace.state.upload, null);
  assert.equal(walk(f.document.body).some((node) => node.tagName === "DIALOG"), false);
  assert.equal(f.api.calls.some((entry) => entry.method === "completeUpload"), false);
  assert.equal(f.api.calls.some((entry) => entry.method === "addSubjectCandidate"), false);
});

test("an unknown candidate receipt keeps its request id and only retries when the user asks", async () => {
  let attempts = 0;
  const requestIds = [];
  const file = { name: "retry.png", type: "image/png", size: 2048 };
  const f = setup({
    chooseFile: async () => file,
    uploadBytes: async () => {},
  });
  await activate(f);
  const baseUpload = f.api.upload;
  f.api.upload = async (...args) => {
    const result = await baseUpload(...args);
    return { ...result, uploadUrl: uploadTarget };
  };
  f.api.addSubjectCandidate = async (subjectId, input) => {
    attempts += 1;
    requestIds.push(input.requestId);
    f.api.calls.push({ method: "addSubjectCandidate", args: [subjectId, input] });
    if (attempts === 1)
      throw Object.assign(new Error("网关超时"), { status: 503 });
    return { candidateId: CANDIDATE, ...input, final: false };
  };
  const subjectCard = walk(f.root).find(
    (node) => node.tagName === "ARTICLE" && node.classList.contains("drama-subject"),
  );
  await buttonByText(subjectCard, "上传图片").click();
  await flush(20);
  assert.equal(attempts, 1);
  assert.equal(f.workspace.state.upload.stage, "candidate-unknown");
  const dialog = walk(f.document.body).find((node) => node.tagName === "DIALOG");
  assert.match(dialog.textContent, /候选登记结果未知/);
  const retry = buttonByText(dialog, "重试登记");
  assert.ok(retry);
  assert.equal(retry.hidden, false);
  await retry.click();
  await flush(20);
  assert.equal(attempts, 2);
  assert.equal(requestIds[0], requestIds[1]);
  assert.equal(f.api.calls.filter((entry) => entry.method === "upload").length, 1);
  assert.equal(
    f.api.calls.filter((entry) => entry.method === "completeUpload").length,
    1,
  );
  assert.equal(f.workspace.state.upload, null);
  assert.equal(walk(f.document.body).some((node) => node.tagName === "DIALOG"), false);
});

test("unknown upload init is not retried and file type, size and transfer errors stay user facing", async () => {
  const badType = setup({
    chooseFile: async () => ({ name: "doc.pdf", type: "application/pdf", size: 10 }),
  });
  await activate(badType);
  const badTypeCard = walk(badType.root).find(
    (node) => node.tagName === "ARTICLE" && node.classList.contains("drama-subject"),
  );
  await buttonByText(badTypeCard, "上传图片").click();
  await flush();
  assert.equal(badType.api.calls.some((entry) => entry.method === "upload"), false);
  assert.match(badType.root.textContent, /请选择图片文件/);

  const tooLarge = setup({
    chooseFile: async () => ({
      name: "huge.png",
      type: "image/png",
      size: MAX_ASSET_UPLOAD_BYTES + 1,
    }),
  });
  await activate(tooLarge);
  const largeCard = walk(tooLarge.root).find(
    (node) => node.tagName === "ARTICLE" && node.classList.contains("drama-subject"),
  );
  await buttonByText(largeCard, "上传图片").click();
  await flush();
  assert.equal(tooLarge.api.calls.some((entry) => entry.method === "upload"), false);
  assert.match(tooLarge.root.textContent, /1 GiB/);

  const unknown = setup({
    chooseFile: async () => ({ name: "unknown.png", type: "image/png", size: 10 }),
    uploadBytes: async () => {
      throw new Error("should not upload");
    },
  });
  await activate(unknown);
  unknown.api.upload = async (input) => {
    unknown.api.calls.push({ method: "upload", args: [input] });
    throw Object.assign(new Error("network"), { name: "TypeError" });
  };
  const unknownCard = walk(unknown.root).find(
    (node) => node.tagName === "ARTICLE" && node.classList.contains("drama-subject"),
  );
  await buttonByText(unknownCard, "上传图片").click();
  await flush();
  assert.equal(unknown.workspace.state.upload.stage, "init-unknown");
  assert.equal(unknown.workspace.state.upload.retryButton.hidden, true);
  assert.equal(unknown.api.calls.filter((entry) => entry.method === "upload").length, 1);
  assert.equal(unknown.api.calls.some((entry) => entry.method === "completeUpload"), false);
  assert.equal(unknown.api.calls.some((entry) => entry.method === "addSubjectCandidate"), false);
  const unknownDialog = walk(unknown.document.body).find((node) => node.tagName === "DIALOG");
  assert.match(unknownDialog.textContent, /初始化结果未知/);

  const transfer = setup({
    chooseFile: async () => ({ name: "denied.png", type: "image/png", size: 10 }),
    uploadBytes: async () => {
      throw Object.assign(new Error("forbidden"), { status: 403 });
    },
  });
  await activate(transfer);
  const baseUpload = transfer.api.upload;
  transfer.api.upload = async (...args) => {
    const result = await baseUpload(...args);
    return { ...result, uploadUrl: uploadTarget };
  };
  const transferCard = walk(transfer.root).find(
    (node) => node.tagName === "ARTICLE" && node.classList.contains("drama-subject"),
  );
  await buttonByText(transferCard, "上传图片").click();
  await flush();
  assert.equal(transfer.workspace.state.upload.stage, "error");
  assert.equal(transfer.api.calls.some((entry) => entry.method === "completeUpload"), false);
  assert.equal(transfer.api.calls.some((entry) => entry.method === "addSubjectCandidate"), false);
  const transferDialog = walk(transfer.document.body).find((node) => node.tagName === "DIALOG");
  assert.match(transferDialog.textContent, /上传授权已过期/);
});


test("an unknown completion keeps the uploaded asset and retries confirmation before one candidate registration", async () => {
  let attempts = 0;
  let byteUploads = 0;
  const file = { name: "confirm.png", type: "image/png", size: 4096 };
  const f = setup({
    chooseFile: async () => file,
    uploadBytes: async () => {
      byteUploads += 1;
    },
  });
  await activate(f);
  const baseUpload = f.api.upload;
  f.api.upload = async (...args) => {
    const result = await baseUpload(...args);
    return { ...result, uploadUrl: uploadTarget };
  };
  f.api.completeUpload = async (assetId) => {
    attempts += 1;
    f.api.calls.push({ method: "completeUpload", args: [assetId] });
    if (attempts === 1)
      throw Object.assign(new Error("确认超时"), { status: 503 });
    return { assetId, status: "ready" };
  };
  const subjectCard = walk(f.root).find(
    (node) => node.tagName === "ARTICLE" && node.classList.contains("drama-subject"),
  );
  await buttonByText(subjectCard, "上传图片").click();
  await flush(20);
  assert.equal(attempts, 1);
  assert.equal(f.workspace.state.upload.stage, "confirm-unknown");
  assert.equal(
    f.api.calls.some((entry) => entry.method === "addSubjectCandidate"),
    false,
  );
  const dialog = walk(f.document.body).find((node) => node.tagName === "DIALOG");
  assert.match(dialog.textContent, /文件确认结果未知/);
  const retry = buttonByText(dialog, "重试确认");
  assert.equal(retry.hidden, false);
  await retry.click();
  await flush(20);
  assert.equal(attempts, 2);
  assert.equal(byteUploads, 1);
  assert.equal(f.api.calls.filter((entry) => entry.method === "upload").length, 1);
  const completes = f.api.calls.filter((entry) => entry.method === "completeUpload");
  assert.equal(completes.length, 2);
  assert.equal(completes[0].args[0], completes[1].args[0]);
  const candidates = f.api.calls.filter(
    (entry) => entry.method === "addSubjectCandidate",
  );
  assert.equal(candidates.length, 1);
  assert.deepEqual(candidates[0].args[1].source, {
    kind: "direct_upload",
    assetId: UPLOAD_ASSET,
  });
  assert.equal(f.workspace.state.upload, null);
});

test("a late old-account candidate receipt cannot update the new account after a session switch", async () => {
  let releaseCandidate;
  let projectCalls = 0;
  const file = { name: "late.png", type: "image/png", size: 4096 };
  const f = setup({
    chooseFile: async () => file,
    uploadBytes: async () => {},
    overrides: {
      projects: async (calls, input, options) => {
        calls.push({ method: "projects", args: [input, options] });
        projectCalls += 1;
        return {
          items: projectCalls === 1 ? [f.data.project] : [],
          nextCursor: null,
        };
      },
    },
  });
  await activate(f);
  const baseUpload = f.api.upload;
  f.api.upload = async (...args) => {
    const result = await baseUpload(...args);
    return { ...result, uploadUrl: uploadTarget };
  };
  f.api.addSubjectCandidate = async (subjectId, input) => {
    f.api.calls.push({ method: "addSubjectCandidate", args: [subjectId, input] });
    return new Promise((resolve) => {
      releaseCandidate = () =>
        resolve({ candidateId: CANDIDATE, ...input, final: false });
    });
  };
  const subjectCard = walk(f.root).find(
    (node) => node.tagName === "ARTICLE" && node.classList.contains("drama-subject"),
  );
  await buttonByText(subjectCard, "上传图片").click();
  await flush(20);
  assert.equal(f.workspace.state.upload.stage, "candidate");
  f.workspace.setContext({ userId: "user-2", sessionId: "session-2", mode: "dev" });
  await flush(4);
  releaseCandidate();
  await flush(20);
  assert.equal(f.workspace.state.upload, null);
  assert.equal(f.workspace.state.context.sessionId, "session-2");
  assert.equal(f.workspace.state.projects.length, 0);
  assert.doesNotMatch(f.root.textContent, /已上传并添加/);
});

test("canceling while confirmation is pending aborts it, skips candidate registration and explains the possible late result", async () => {
  let aborted = false;
  const file = { name: "confirm-cancel.png", type: "image/png", size: 4096 };
  const f = setup({
    chooseFile: async () => file,
    uploadBytes: async () => {},
  });
  await activate(f);
  const baseUpload = f.api.upload;
  f.api.upload = async (...args) => {
    const result = await baseUpload(...args);
    return { ...result, uploadUrl: uploadTarget };
  };
  f.api.completeUpload = async (assetId, options) =>
    new Promise((resolve, reject) => {
      options.signal.addEventListener("abort", () => {
        aborted = true;
        reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
      });
    });
  const subjectCard = walk(f.root).find(
    (node) => node.tagName === "ARTICLE" && node.classList.contains("drama-subject"),
  );
  await buttonByText(subjectCard, "上传图片").click();
  await flush(10);
  assert.equal(f.workspace.state.upload.stage, "confirm");
  const dialog = walk(f.document.body).find((node) => node.tagName === "DIALOG");
  await buttonByText(dialog, "取消上传").click();
  await flush();
  assert.equal(aborted, true);
  assert.equal(f.api.calls.some((entry) => entry.method === "addSubjectCandidate"), false);
  assert.match(f.root.textContent, /若原操作已经提交/);
});
