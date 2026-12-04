const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

const html = fs.readFileSync(path.join(__dirname, "..", "admin-financeiro.html"), "utf8");
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1].replace(/\n\s*loadBalance\(\);\s*$/, "");

function setup(token, response) {
  const elements = new Map();
  function element(id) {
    if (!elements.has(id)) {
      elements.set(id, {
        hidden: false,
        disabled: false,
        textContent: "",
        children: [],
        addEventListener() {},
        replaceChildren() { this.children = []; },
        appendChild(child) { this.children.push(child); },
      });
    }
    return elements.get(id);
  }
  const context = vm.createContext({
    document: {
      getElementById: element,
      createElement: () => ({ textContent: "" }),
    },
    localStorage: { getItem: () => token },
    fetch: async () => response(),
    console: { error() {} },
    Intl,
  });
  vm.runInContext(script, context);
  return { element, load: () => vm.runInContext("loadBalance()", context) };
}

test("requires a session without calling the backend", async () => {
  const page = setup(null, () => { throw new Error("unexpected request"); });
  await page.load();
  assert.match(page.element("status-text").textContent, /login/);
  assert.equal(page.element("balance").hidden, true);
  assert.equal(page.element("login-link").hidden, false);
});

test("shows current balance by currency and clears it on a later permission failure", async () => {
  let status = 200;
  const page = setup("test-token", () => ({
    status,
    ok: status === 200,
    json: async () => ({
      success: true,
      data: {
        available: [{ amount: 1250, currency: "eur" }, { amount: 500, currency: "jpy" }, { amount: 500, currency: "ugx" }],
        pending: [{ amount: 0, currency: "eur" }],
        livemode: false,
      },
      fetched_at: "2026-12-04T22:00:00Z",
    }),
  }));
  await page.load();
  assert.equal(page.element("balance").hidden, false);
  assert.match(page.element("available").children[0].textContent, /12,50/);
  assert.match(page.element("available").children[1].textContent, /500/);
  assert.match(page.element("available").children[2].textContent, /5,00/);
  assert.match(page.element("updated").textContent, /Modo de teste/);

  status = 403;
  await page.load();
  assert.equal(page.element("balance").hidden, true);
  assert.match(page.element("status-text").textContent, /permissão/);
});

test("reports invalid data and service failure instead of showing a balance", async () => {
  let invalid = true;
  const page = setup("test-token", () => invalid
    ? { status: 200, ok: true, json: async () => ({ success: true, data: {} }) }
    : { status: 502, ok: false });
  await page.load();
  assert.equal(page.element("balance").hidden, true);
  assert.match(page.element("status-text").textContent, /inválida/);
  invalid = false;
  await page.load();
  assert.equal(page.element("balance").hidden, true);
  assert.match(page.element("status-text").textContent, /não foi possível/i);
});
