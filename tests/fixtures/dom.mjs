// Small DOM fixture for controller lifecycle and media-node identity checks.
export function createDomFixture() {
  const ids = new Map();
  class Node {
    constructor(tag = 'div', id = '') {
      this.tagName = tag.toUpperCase(); this.id = id; this.children = []; this.parentNode = null;
      this.dataset = {}; this.attributes = new Map(); this.listeners = new Map(); this._classes = new Set();
      this._text = ''; this._value = ''; this.disabled = false; this.checked = false; this.open = false;
      this.scrollTop = 0; this.scrollHeight = 100; this.clientHeight = 500; this.files = [];
      this.classList = {
        add: (...names) => names.forEach(name => this._classes.add(name)),
        remove: (...names) => names.forEach(name => this._classes.delete(name)),
        contains: name => this._classes.has(name),
        toggle: (name, force) => { const enabled = force ?? !this._classes.has(name); if (enabled) this._classes.add(name); else this._classes.delete(name); return enabled; },
      };
    }
    get className() { return [...this._classes].join(' '); }
    set className(value) { this._classes = new Set(value.split(/\s+/).filter(Boolean)); }
    get firstChild() { return this.children[0] || null; }
    get textContent() { return this._text + this.children.map(node => node.textContent).join(''); }
    set textContent(value) { this._text = String(value); this.replaceChildren(); }
    get value() { return this._value || (this.tagName === 'SELECT' ? this.children[0]?.value || '' : ''); }
    set value(value) { this._value = String(value); }
    append(...nodes) { for (const node of nodes) { node.remove(); this.children.push(node); node.parentNode = this; } }
    insertBefore(node, before) { node.remove(); const index = this.children.indexOf(before); this.children.splice(index < 0 ? this.children.length : index, 0, node); node.parentNode = this; }
    replaceChildren(...nodes) { for (const child of this.children) child.parentNode = null; this.children = []; this.append(...nodes); }
    remove() { if (this.parentNode) { const index = this.parentNode.children.indexOf(this); this.parentNode.children.splice(index, 1); this.parentNode = null; } }
    setAttribute(name, value) { this.attributes.set(name, String(value)); }
    addEventListener(type, callback) { if (!this.listeners.has(type)) this.listeners.set(type, []); this.listeners.get(type).push(callback); }
    async dispatch(type, value = {}) { for (const callback of this.listeners.get(type) || []) await callback({ preventDefault() {}, target: this, ...value }); }
    click() { return this.dispatch('click'); }
    focus() { this.focused = true; }
    reset() { this._value = ''; this.checked = false; }
    showModal() { this.open = true; }
    close() { if (!this.open) return; this.open = false; void this.dispatch('close'); }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    querySelectorAll(selector) {
      const selectors = selector.split(',').map(part => part.trim());
      const matches = node => selectors.some(part => part.startsWith('.') ? node.classList.contains(part.slice(1)) : node.tagName === part.toUpperCase());
      const out = [];
      const visit = node => { for (const child of node.children) { if (matches(child)) out.push(child); visit(child); } };
      visit(this); return out;
    }
  }
  const selects = new Set(['audioChatModel', 'audioChatTtsModel', 'audioChatCloneModel', 'audioChatFormat', 'audioModelSelect', 'audioSource']);
  const document = { createElement: tag => new Node(tag), getElementById: id => { if (!ids.has(id)) ids.set(id, new Node(selects.has(id) ? 'select' : 'div', id)); return ids.get(id); } };
  class EventSource {
    static instances = [];
    static CLOSED = 2;
    constructor(url) { this.url = url; this.readyState = 1; this.listeners = new Map(); EventSource.instances.push(this); }
    addEventListener(type, callback) { if (!this.listeners.has(type)) this.listeners.set(type, []); this.listeners.get(type).push(callback); }
    emit(type, payload) { for (const callback of this.listeners.get(type) || []) callback({ data: JSON.stringify(payload) }); }
    close() { this.readyState = 2; }
  }
  return { document, EventSource, ids };
}
