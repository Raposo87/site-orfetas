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
        value: "",
        textContent: "",
        children: [],
        style: {},
        addEventListener() {},
        setAttribute() {},
        append(...children) { this.children.push(...children); },
        replaceChildren() { this.children = []; },
        appendChild(child) { this.children.push(child); },
      });
    }
    return elements.get(id);
  }
  const context = vm.createContext({
    document: {
      getElementById: element,
      createElement: () => ({
        textContent: "",
        children: [],
        style: {},
        setAttribute() {},
        append(...children) { this.children.push(...children); },
        appendChild(child) { this.children.push(child); },
      }),
    },
    localStorage: { getItem: () => token },
    fetch: async (...args) => response(...args),
    console: { error() {} },
    Intl,
    URL,
  });
  vm.runInContext(script, context);
  return {
    element,
    load: () => vm.runInContext("loadBalance()", context),
    loadTransactions: () => vm.runInContext('loadList("transactions")', context),
    loadCharges: () => vm.runInContext('loadList("charges")', context),
    loadRefunds: () => vm.runInContext('loadList("refunds")', context),
    loadDisputes: () => vm.runInContext('loadList("disputes")', context),
    loadComparison: () => vm.runInContext("loadComparison()", context),
    applyPeriod: () => vm.runInContext("applyPeriod({ preventDefault() {} })", context),
  };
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

test("paginates balance movements and hides them if access is revoked", async () => {
  let pageNumber = 0;
  const urls = [];
  const page = setup("test-token", (url) => {
    urls.push(String(url));
    if (pageNumber === 2) return { status: 403, ok: false };
    const first = pageNumber++ === 0;
    return {
      status: 200,
      ok: true,
      json: async () => ({
        success: true,
        data: [{
          id: first ? "txn_first" : "txn_second",
          created: 1710000000,
          type: first ? "charge" : "refund",
          status: "available",
          amount: first ? 1250 : -1250,
          fee: 50,
          net: first ? 1200 : -1300,
          currency: "eur",
          source: null,
        }],
        has_more: first,
        fetched_at: "2026-12-04T22:00:00Z",
      }),
    };
  });

  await page.loadTransactions();
  assert.equal(page.element("transactions-body").children.length, 1);
  assert.equal(page.element("transactions-table").hidden, false);
  assert.equal(page.element("load-transactions").hidden, false);
  assert.match(page.element("transactions-body").children[0].children[3].textContent, /12,50/);
  await page.loadTransactions();
  assert.match(urls[1], /starting_after=txn_first/);
  assert.equal(page.element("transactions-body").children.length, 2);
  assert.equal(page.element("load-transactions").hidden, true);
  await page.loadTransactions();
  assert.equal(page.element("balance").hidden, true);
  assert.match(page.element("status-text").textContent, /permissão/);
});

test("shows requested, captured and refunded values and paginates charges", async () => {
  const urls = [];
  const page = setup("test-token", (url) => {
    urls.push(String(url));
    const first = urls.length === 1;
    return {
      status: 200,
      ok: true,
      json: async () => ({
        success: true,
        data: [{
          id: first ? "ch_first" : "ch_second", created: 1710000000,
          status: first ? "succeeded" : "failed", amount: 1250,
          amount_captured: first ? 1000 : 0, amount_refunded: first ? 200 : 0,
          currency: "eur", captured: first, disputed: first,
        }],
        has_more: first,
        fetched_at: "2026-12-04T22:00:00Z",
      }),
    };
  });

  await page.loadCharges();
  const row = page.element("charges-body").children[0].children;
  assert.equal(row[1].textContent, "Concluído");
  assert.match(row[2].textContent, /12,50/);
  assert.match(row[3].textContent, /10,00/);
  assert.match(row[4].textContent, /2,00/);
  assert.equal(row[5].textContent, "Sim");
  await page.loadCharges();
  assert.match(urls[1], /starting_after=ch_first/);
  assert.equal(page.element("charges-body").children[1].children[1].textContent, "Falhou");
  assert.equal(page.element("load-charges").hidden, true);
});

test("shows individual refund states, optional fields and pagination", async () => {
  const urls = [];
  const page = setup("test-token", (url) => {
    urls.push(String(url));
    const first = urls.length === 1;
    return {
      status: 200,
      ok: true,
      json: async () => ({
        success: true,
        data: [{
          id: first ? "re_first" : "re_second", created: 1710000000,
          status: first ? "pending" : null, amount: 200, currency: "eur",
          reason: first ? "requested_by_customer" : null,
          charge: first ? "ch_first" : null,
        }],
        has_more: first,
        fetched_at: "2026-12-04T22:00:00Z",
      }),
    };
  });
  await page.loadRefunds();
  const row = page.element("refunds-body").children[0].children;
  assert.equal(row[1].textContent, "Pendente");
  assert.match(row[2].textContent, /2,00/);
  assert.equal(row[3].textContent, "Pedido pelo cliente");
  assert.equal(row[4].textContent, "ch_first");
  await page.loadRefunds();
  assert.match(urls[1], /starting_after=re_first/);
  const secondRow = page.element("refunds-body").children[1].children;
  assert.equal(secondRow[1].textContent, "Não informado");
  assert.equal(secondRow[3].textContent, "Não informado");
  assert.equal(secondRow[4].textContent, "Não informado");
  assert.equal(page.element("load-refunds").hidden, true);
});

test("does not display refund data if access is denied", async () => {
  const page = setup("test-token", () => ({ status: 403, ok: false }));
  await page.loadRefunds();
  assert.equal(page.element("balance").hidden, true);
  assert.equal(page.element("refunds-body").children.length, 0);
  assert.match(page.element("status-text").textContent, /permissão/);
});

test("applies inclusive local dates to all lists and preserves them across pages", async (t) => {
  const originalTimezone = process.env.TZ;
  process.env.TZ = "Europe/Lisbon";
  t.after(() => {
    if (originalTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = originalTimezone;
  });
  const urls = [];
  const page = setup("test-token", (url) => {
    urls.push(new URL(String(url)));
    const isTransaction = urls.at(-1).pathname.endsWith("/transactions");
    const first = isTransaction && !urls.at(-1).searchParams.has("starting_after");
    return {
      status: 200,
      ok: true,
      json: async () => ({
        success: true,
        data: isTransaction ? [{
          id: first ? "txn_first" : "txn_second", created: 1710000000,
          type: "charge", status: "available", amount: 100, fee: 0,
          net: 100, currency: "eur", source: null,
        }] : [],
        has_more: first,
        fetched_at: "2026-12-04T22:00:00Z",
      }),
    };
  });
  page.element("period-start").value = "2026-03-29";
  page.element("period-end").value = "2026-03-29";
  page.applyPeriod();
  await page.loadTransactions();
  await page.loadTransactions();
  await page.loadCharges();
  await page.loadRefunds();
  await page.loadDisputes();
  const start = Date.parse("2026-03-29T00:00:00Z") / 1000;
  const end = Date.parse("2026-03-29T23:00:00Z") / 1000;
  for (const url of urls) {
    assert.equal(url.searchParams.get("created_gte"), String(start));
    assert.equal(url.searchParams.get("created_lt"), String(end));
  }
  assert.equal(end - start, 23 * 60 * 60);
  assert.equal(urls[1].searchParams.get("starting_after"), "txn_first");

  page.element("period-start").value = "2026-03-30";
  page.applyPeriod();
  assert.match(page.element("period-error").textContent, /posterior/);
  assert.equal(page.element("transactions-body").children.length, 2);

  page.element("period-end").value = "";
  page.applyPeriod();
  assert.equal(page.element("transactions-body").children.length, 0);
  await page.loadCharges();
  assert.equal(urls.at(-1).searchParams.has("created_lt"), false);
});

test("shows dispute states and optional deadline and paginates", async () => {
  const urls = [];
  const page = setup("test-token", (url) => {
    urls.push(String(url));
    const first = urls.length === 1;
    return {
      status: 200,
      ok: true,
      json: async () => ({
        success: true,
        data: [{
          id: first ? "du_first" : "du_second", created: 1710000000,
          status: first ? "warning_needs_response" : "lost",
          amount: 1250, currency: "eur", reason: "fraudulent", charge: "ch_first",
          due_by: first ? 1711000000 : null,
        }, ...(!first ? [{
          id: "du_third", created: 1710000000, status: "lost",
          amount: 1250, currency: "eur", reason: "fraudulent", charge: "ch_first", due_by: 0,
        }] : [])],
        has_more: first,
        fetched_at: "2026-12-04T22:00:00Z",
      }),
    };
  });
  await page.loadDisputes();
  const first = page.element("disputes-body").children[0].children;
  assert.equal(first[1].textContent, "Aviso: resposta necessária");
  assert.match(first[2].textContent, /12,50/);
  assert.equal(first[3].textContent, "fraudulent");
  assert.notEqual(first[4].textContent, "Não informado");
  assert.equal(first[5].textContent, "ch_first");
  await page.loadDisputes();
  assert.match(urls[1], /starting_after=du_first/);
  const second = page.element("disputes-body").children[1].children;
  assert.equal(second[1].textContent, "Perdida");
  assert.equal(second[4].textContent, "Não informado");
  assert.equal(page.element("disputes-body").children[2].children[4].textContent, "Resposta não permitida");
  assert.equal(page.element("load-disputes").hidden, true);
});

test("hides dispute data when access is revoked", async () => {
  const page = setup("test-token", () => ({ status: 403, ok: false }));
  await page.loadDisputes();
  assert.equal(page.element("balance").hidden, true);
  assert.equal(page.element("disputes-body").children.length, 0);
  assert.match(page.element("status-text").textContent, /permissão/);
});

test("shows comparative counts and currencies and hides old totals on failure", async () => {
  let success = true;
  const page = setup("test-token", () => ({
    status: success ? 200 : 503,
    ok: success,
    json: async () => ({
      success: true,
      fetched_at: "2026-12-04T22:00:00Z",
      data: {
        current: {
          from: 1710000000, to: 1712592000,
          captured: { count: 2, amounts: { eur: 1250, jpy: 500 } },
          refunds: { count: 1, amounts: { eur: 200 } },
          disputes: { count: 3 },
        },
        previous: {
          from: 1707408000, to: 1710000000,
          captured: { count: 0, amounts: {} },
          refunds: { count: 0, amounts: {} },
          disputes: { count: 0 },
        },
      },
    }),
  }));
  await page.loadComparison();
  assert.equal(page.element("comparison-results").hidden, false);
  const current = page.element("comparison-current").children;
  assert.match(current[1].textContent, /2.*12,50.*500/);
  assert.match(current[2].textContent, /1.*2,00/);
  assert.match(current[3].textContent, /3/);
  assert.match(page.element("comparison-previous").children[1].textContent, /0.*sem valores/);
  success = false;
  await page.loadComparison();
  assert.equal(page.element("comparison-results").hidden, true);
  assert.match(page.element("comparison-status").textContent, /não foi possível/i);
});

test("denies comparison when the session lacks financial access", async () => {
  const page = setup("test-token", () => ({ status: 403, ok: false }));
  await page.loadComparison();
  assert.equal(page.element("balance").hidden, true);
  assert.equal(page.element("comparison-results").hidden, true);
  assert.match(page.element("status-text").textContent, /permissão/);
});
