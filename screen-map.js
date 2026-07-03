"use strict";

const { getDisplayTopology, ALL_SCREEN_IDS, stateKeyForScreen } = require("./display-topology");

function initScreenControllers(opts) {
  const {
    DevToolsController,
    loadState,
    log = console,
    getTopology = getDisplayTopology,
  } = opts;

  const controllers = {};
  const desired = { "1": null, "2": null, "3": null };

  function refreshDesiredFromState() {
    try {
      const state = typeof loadState === "function" ? loadState() : {};
      for (const id of ALL_SCREEN_IDS) {
        const key = stateKeyForScreen(id);
        if (key && state && typeof state[key] !== "undefined") {
          desired[id] = state[key] || null;
        }
      }
    } catch (e) {
      log.warn(`[screen-map] loadState failed: ${e.message || e}`);
    }
  }

  function currentTopology() {
    try {
      return getTopology();
    } catch (e) {
      log.warn(`[screen-map] topology failed: ${e.message || e}`);
      return { screens: {} };
    }
  }

  function ensureController(id, topology = currentTopology()) {
    const screen = topology.screens && topology.screens[id];
    if (!screen) return null;
    if (controllers[id] && controllers[id].port === screen.port) return controllers[id];

    const c = new DevToolsController(id, screen.port);
    c.port = screen.port;
    controllers[id] = c;
    if (desired[id]) c.navigate(desired[id]);
    log.info(`[screen-map] controller ${id} -> ${screen.connector} port ${screen.port}`);
    return c;
  }

  refreshDesiredFromState();

  // Build the legacy controllers up front. Screen 3 is added only when present
  // in topology, but redirectBrowser("3", ...) can remember the desired URL.
  const initial = currentTopology();
  ensureController("1", initial);
  ensureController("2", initial);
  ensureController("3", initial);

  function redirectBrowser(id, url) {
    id = String(id);
    if (!ALL_SCREEN_IDS.includes(id)) return;
    desired[id] = url || null;

    const topology = currentTopology();
    const c = ensureController(id, topology);
    if (!c) {
      log.info(`[screen-map] desired[${id}] = ${url || "null"} (screen not mapped)`);
      return;
    }
    if (url) c.navigate(url);
    log.info(`[screen-map] desired[${id}] = ${url || "null"}`);
  }

  function getCurrentPorts() {
    const topology = currentTopology();
    const ports = {};
    for (const id of Object.keys(topology.screens || {})) {
      ports[id] = topology.screens[id].port;
      ensureController(id, topology);
    }
    return ports;
  }

  return { redirectBrowser, getCurrentPorts };
}

module.exports = { initScreenControllers };
