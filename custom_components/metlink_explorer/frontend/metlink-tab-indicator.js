/* Optional alert indicator for a configured Home Assistant dashboard tab. */
(() => {
  "use strict";

  let connection;
  let unsubscribe;
  let connecting = false;
  let retryAfter = 0;
  let indicator = { path: "", color: [255, 167, 38], status: "unavailable" };
  let decorated;

  function restore() {
    if (!decorated) return;
    const { icon, color, priority, title } = decorated;
    if (color) icon.style.setProperty("color", color, priority);
    else icon.style.removeProperty("color");
    if (title === null) icon.removeAttribute("title");
    else icon.setAttribute("title", title);
    decorated = undefined;
  }

  function findIcon() {
    const [dashboard, view] = indicator.path.split("/").filter(Boolean);
    if (!dashboard || !view) return null;
    const app = document.querySelector("home-assistant");
    const main = app?.shadowRoot?.querySelector("home-assistant-main");
    const resolver = main?.shadowRoot?.querySelector("partial-panel-resolver");
    const panel = resolver?.querySelector("ha-panel-lovelace");
    const root = panel?.shadowRoot?.querySelector("hui-root");
    if (!root || (panel.panel?.url_path || root.panel?.url_path) !== dashboard || !root.shadowRoot) return null;

    const tabs = root.shadowRoot.querySelectorAll("ha-tab-group-tab[data-path]");
    for (const tab of tabs) {
      if (tab.getAttribute("data-path") === view) return tab.querySelector("ha-icon");
    }

    const views = root.lovelace?.config?.views || [];
    const index = views.findIndex((item, i) => String(item.path || i) === view);
    if (index < 0) return null;
    for (const group of root.shadowRoot.querySelectorAll("ha-tabs, paper-tabs")) {
      const tab = group.querySelectorAll("paper-tab")[index];
      if (tab) return tab.querySelector("ha-icon");
    }
    return null;
  }

  function render() {
    const icon = indicator.status === "clear" ? null : findIcon();
    if (decorated && decorated.icon !== icon) restore();
    if (!icon) return;
    if (!decorated) {
      decorated = {
        icon,
        color: icon.style.getPropertyValue("color"),
        priority: icon.style.getPropertyPriority("color"),
        title: icon.getAttribute("title"),
      };
    }
    const color = indicator.status === "alert"
      ? `rgb(${indicator.color.join(", ")})`
      : "var(--error-color, #db4437)";
    icon.style.setProperty("color", color, "important");
    const description = indicator.status === "alert" ? "Metlink service alerts" : "Metlink alerts unavailable";
    icon.setAttribute("title", [decorated.title, description].filter(Boolean).join(" - "));
  }

  function tick() {
    const current = document.querySelector("home-assistant")?.hass?.connection;
    if (current !== connection) {
      if (unsubscribe) unsubscribe();
      unsubscribe = undefined;
      connection = current;
      connecting = false;
      retryAfter = 0;
      indicator.status = "unavailable";
    }
    if (connection && !unsubscribe && !connecting && Date.now() >= retryAfter) {
      const requested = connection;
      connecting = true;
      requested.subscribeMessage((event) => {
        if (connection !== requested) return;
        indicator = event;
        render();
      }, { type: "metlink_explorer/subscribe_tab_indicator" }).then((stop) => {
        if (connection !== requested) {
          stop();
          return;
        }
        unsubscribe = stop;
        connecting = false;
      }).catch((err) => {
        if (connection !== requested) return;
        connecting = false;
        retryAfter = Date.now() + 10000;
        console.error("Metlink Explorer could not subscribe to the tab indicator", err);
      });
    }
    render();
  }

  window.addEventListener("connection-status", (event) => {
    if (event.detail !== "connected") {
      indicator.status = "unavailable";
      render();
    }
  });
  window.setInterval(tick, 2000);
  tick();
})();
