const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const script = fs.readFileSync(
  path.join(__dirname, "..", "custom_components", "metlink_explorer", "frontend", "metlink-tab-indicator.js"),
  "utf8"
);

function fixture(legacy = false) {
  let color = "purple";
  let priority = "";
  let title = "Transport";
  const icon = {
    style: {
      getPropertyValue: () => color,
      getPropertyPriority: () => priority,
      setProperty: (_key, value, important) => { color = value; priority = important; },
      removeProperty: () => { color = ""; priority = ""; },
    },
    getAttribute: () => title,
    setAttribute: (_key, value) => { title = value; },
    removeAttribute: () => { title = null; },
  };
  const tab = {
    getAttribute: () => "bus",
    querySelector: () => icon,
  };
  const root = {
    panel: legacy ? undefined : { url_path: "dashboard" },
    lovelace: { config: { views: [{ path: "bus" }] } },
    shadowRoot: {
      querySelectorAll: (selector) => selector.startsWith("ha-tab-group")
        ? (legacy ? [] : [tab])
        : (legacy ? [{ querySelectorAll: () => [tab] }] : []),
    },
  };
  let receive;
  const connection = {
    subscribeMessage: (callback, command) => {
      assert.equal(command.type, "metlink_explorer/subscribe_tab_indicator");
      receive = callback;
      return Promise.resolve(() => {});
    },
  };
  const panel = {
    panel: { url_path: "dashboard" },
    shadowRoot: { querySelector: () => root },
  };
  const resolver = { querySelector: () => panel };
  const main = { shadowRoot: { querySelector: () => resolver } };
  const app = { hass: { connection }, shadowRoot: { querySelector: () => main } };
  const listeners = {};
  let tick;
  const window = {
    addEventListener: (name, callback) => { listeners[name] = callback; },
    setInterval: (callback) => { tick = callback; },
  };
  vm.runInNewContext(script, {
    window, document: { querySelector: () => app }, console, Date,
  });
  return {
    send: (event) => receive(event),
    tick: () => tick(),
    disconnect: () => listeners["connection-status"]({ detail: "disconnected" }),
    root,
    get color() { return color; },
    get priority() { return priority; },
    get title() { return title; },
  };
}

for (const legacy of [false, true]) {
  test(`tab indicator follows alert state and exact path (${legacy ? "legacy" : "current"} tabs)`, async () => {
    const f = fixture(legacy);
    await Promise.resolve();
    f.send({ path: "/dashboard/bus", color: [255, 167, 38], status: "alert" });
    assert.equal(f.color, "rgb(255, 167, 38)");
    assert.equal(f.priority, "important");
    assert.match(f.title, /Metlink service alerts/);

    f.send({ path: "/dashboard/bus", color: [1, 2, 3], status: "unavailable" });
    assert.equal(f.color, "var(--error-color, #db4437)");
    assert.match(f.title, /unavailable/);
    f.send({ path: "/dashboard/bus", color: [1, 2, 3], status: "clear" });
    assert.equal(f.color, "purple");
    assert.equal(f.title, "Transport");

    f.send({ path: "/another/bus", color: [1, 2, 3], status: "alert" });
    assert.equal(f.color, "purple");
    f.send({ path: "/dashboard/bus", color: [1, 2, 3], status: "alert" });
    assert.equal(f.color, "rgb(1, 2, 3)");
    f.disconnect();
    assert.equal(f.color, "var(--error-color, #db4437)");
    f.send({ path: "", color: [1, 2, 3], status: "clear" });
    assert.equal(f.color, "purple");
  });
}
