"use strict";

const fs = require("fs");
const path = require("path");
const os = require("os");
const { execSync } = require("child_process");

const DEFAULT_DISPLAY = ":0";
const DEFAULT_XAUTHORITY = "/home/admin/.Xauthority";
const DEFAULT_OVERRIDE_FILE = "/home/admin/kiosk/display-map.json";

const SCREEN_DEFS = {
  "1": { id: "1", key: "hdmi1", port: 9222, defaultConnector: "HDMI-1" },
  "2": { id: "2", key: "hdmi2", port: 9223, defaultConnector: "HDMI-2" },
  "3": { id: "3", key: "hdmi3", port: 9224, defaultConnector: "HDMI-3" },
};

const DEFAULT_SCREEN_IDS = ["1", "2"];
const ALL_SCREEN_IDS = ["1", "2", "3"];

function firstLine(value) {
  return String(value || "").split("\n")[0];
}

function safeRead(filePath) {
  try {
    return fs.readFileSync(filePath, "utf8").trim();
  } catch {
    return "";
  }
}

function runXrandr(opts = {}) {
  const env = {
    ...process.env,
    DISPLAY: opts.display || process.env.DISPLAY || DEFAULT_DISPLAY,
    XAUTHORITY: opts.xauthority || process.env.XAUTHORITY || DEFAULT_XAUTHORITY,
  };

  try {
    return {
      text: execSync("xrandr --query", {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        env,
      }).toString(),
      error: null,
    };
  } catch (e) {
    const detail = firstLine(e.stderr || e.stdout || e.message);
    return { text: "", error: detail || "xrandr unavailable" };
  }
}

function parseXrandr(text) {
  const outputs = {};
  const current = String(text || "").match(/current\s+(\d+)\s+x\s+(\d+)/);
  const total = {
    W: current ? Number(current[1]) : NaN,
    H: current ? Number(current[2]) : NaN,
  };

  for (const line of String(text || "").split("\n")) {
    const m = line.match(/^([A-Za-z0-9-]+)\s+(connected|disconnected)\b(.*)$/);
    if (!m) continue;

    const name = m[1];
    const status = m[2];
    const tail = m[3] || "";
    const g = tail.match(/(\d{2,5})x(\d{2,5})\+(\d{1,5})\+(\d{1,5})/);
    outputs[name] = {
      name,
      status,
      present: true,
      ...(g ? { w: Number(g[1]), h: Number(g[2]), x: Number(g[3]), y: Number(g[4]) } : {}),
    };
  }

  if (!Number.isFinite(total.W) || !Number.isFinite(total.H)) {
    const connected = Object.values(outputs).filter(o =>
      o.status === "connected" &&
      [o.w, o.h, o.x, o.y].every(Number.isFinite)
    );
    if (connected.length) {
      const minX = Math.min(...connected.map(o => o.x));
      const maxX = Math.max(...connected.map(o => o.x + o.w));
      const minY = Math.min(...connected.map(o => o.y));
      const maxY = Math.max(...connected.map(o => o.y + o.h));
      total.W = maxX - minX;
      total.H = maxY - minY;
    } else {
      total.W = 1920;
      total.H = 1080;
    }
  }

  return { outputs, total };
}

function isHdmiName(name) {
  return /^HDMI(?:-[A-Z]+)?-\d+$/.test(String(name || ""));
}

function isInternalDisplayName(name) {
  return /^(eDP|LVDS|DSI)(?:-\d+)?$/i.test(String(name || ""));
}

function isExternalDisplayName(name) {
  return /^[A-Za-z0-9-]+$/.test(String(name || "")) && !isInternalDisplayName(name);
}

function connectorKindRank(name) {
  const s = String(name || "");
  if (/^HDMI/i.test(s)) return 0;
  if (/^DP/i.test(s)) return 1;
  if (/^VGA/i.test(s)) return 2;
  return 3;
}

function connectorSortValue(name) {
  const m = String(name || "").match(/(\d+)$/);
  return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER;
}

function sortConnectors(names) {
  return [...names].sort((a, b) => {
    const ak = connectorKindRank(a);
    const bk = connectorKindRank(b);
    if (ak !== bk) return ak - bk;
    const av = connectorSortValue(a);
    const bv = connectorSortValue(b);
    if (av !== bv) return av - bv;
    return String(a).localeCompare(String(b));
  });
}

function readOverride(overrideFile = DEFAULT_OVERRIDE_FILE) {
  try {
    const raw = fs.readFileSync(overrideFile, "utf8");
    return { override: JSON.parse(raw), error: null };
  } catch (e) {
    if (e && e.code === "ENOENT") return { override: null, error: null };
    return { override: null, error: e && e.message ? e.message : String(e) };
  }
}

function normalizeOverride(override) {
  if (!override || typeof override !== "object") return { map: null, error: null };

  const source = override.screens && typeof override.screens === "object"
    ? override.screens
    : override;
  const map = {};
  const seen = new Set();

  for (const id of ALL_SCREEN_IDS) {
    const connector = source[id] || source[`screen${id}`] || source[`hdmi${id}`];
    if (typeof connector === "undefined" || connector === null || connector === "") continue;
    if (typeof connector !== "string" || !/^[A-Za-z0-9-]+$/.test(connector)) {
      return { map: null, error: `invalid connector for screen ${id}` };
    }
    if (seen.has(connector)) {
      return { map: null, error: `duplicate connector ${connector}` };
    }
    seen.add(connector);
    map[id] = connector;
  }

  return Object.keys(map).length ? { map, error: null } : { map: null, error: null };
}

function detectDeviceKind(input = {}) {
  const model = String(input.modelText || "").trim();
  const vendor = String(input.sysVendor || "").trim();
  const product = String(input.productName || "").trim();
  const version = String(input.productVersion || "").trim();
  const arch = input.arch || os.arch();
  const modelText = [model, vendor, product, version].filter(Boolean).join(" ");

  if (/raspberry\s*pi/i.test(modelText)) return { kind: "raspberry-pi", model: modelText };
  if (String(arch || "").startsWith("arm")) return { kind: "raspberry-pi", model: modelText || arch };
  if (modelText) return { kind: "mini-pc", model: modelText };
  return { kind: "unknown", model: "unknown" };
}

function readDeviceIdentity() {
  const dmi = "/sys/devices/virtual/dmi/id";
  return {
    modelText: safeRead("/proc/device-tree/model"),
    sysVendor: safeRead(path.join(dmi, "sys_vendor")),
    productName: safeRead(path.join(dmi, "product_name")),
    productVersion: safeRead(path.join(dmi, "product_version")),
    arch: os.arch(),
  };
}

function hdmiStatusFor(name, outputs) {
  const out = outputs[name];
  if (!out) return { present: false, status: "unavailable" };
  return {
    present: true,
    status: out.status,
    ...(out.status === "connected" && Number.isFinite(out.w)
      ? { w: out.w, h: out.h, x: out.x, y: out.y }
      : {}),
  };
}

function buildScreen(id, connector, outputs) {
  const def = SCREEN_DEFS[id];
  const hdmi = hdmiStatusFor(connector, outputs);
  return {
    id,
    key: def.key,
    port: def.port,
    connector,
    present: hdmi.present,
    status: hdmi.status,
    connected: hdmi.status === "connected",
    ...(hdmi.status === "connected" && Number.isFinite(hdmi.w)
      ? { w: hdmi.w, h: hdmi.h, x: hdmi.x, y: hdmi.y }
      : {}),
  };
}

function buildDisplayTopology(input = {}) {
  const reasons = [];
  const parsed = parseXrandr(input.xrandrText || "");
  const outputs = parsed.outputs;
  const hdmiNames = sortConnectors(Object.keys(outputs).filter(isHdmiName));
  const externalNames = sortConnectors(Object.keys(outputs).filter(isExternalDisplayName));

  if (input.xrandrError) {
    reasons.push(`xrandr unavailable: ${input.xrandrError}`);
  } else if (!String(input.xrandrText || "").trim()) {
    reasons.push("xrandr returned no display data");
  }

  if (input.overrideError) {
    reasons.push(`display-map ignored: ${input.overrideError}`);
  }

  const override = normalizeOverride(input.override);
  if (override.error) reasons.push(`display-map ignored: ${override.error}`);

  const connectors = {
    "1": SCREEN_DEFS["1"].defaultConnector,
    "2": SCREEN_DEFS["2"].defaultConnector,
  };

  let screen3Reason = null;
  if (override.map) {
    Object.assign(connectors, override.map);
    if (override.map["3"]) screen3Reason = "configured";
  }

  if (!connectors["3"]) {
    const extraExternalNames = externalNames.filter(name =>
      name !== connectors["1"] &&
      name !== connectors["2"]
    );
    const connectedExtra = extraExternalNames.find(name =>
      outputs[name] && outputs[name].status === "connected"
    );

    if (connectedExtra) {
      connectors["3"] = connectedExtra;
      screen3Reason = "detected";
    } else if (outputs[SCREEN_DEFS["3"].defaultConnector]) {
      connectors["3"] = SCREEN_DEFS["3"].defaultConnector;
      screen3Reason = "detected";
    } else {
      const extraExternal = extraExternalNames[0];
      if (extraExternal) {
        connectors["3"] = extraExternal;
        screen3Reason = "detected";
      }
    }
  }

  const screenIds = connectors["3"] ? ALL_SCREEN_IDS : DEFAULT_SCREEN_IDS;
  const screens = {};
  for (const id of screenIds) {
    screens[id] = buildScreen(id, connectors[id], outputs);
  }

  const hdmiSet = new Set([
    SCREEN_DEFS["1"].defaultConnector,
    SCREEN_DEFS["2"].defaultConnector,
    ...hdmiNames,
    ...externalNames,
    ...Object.values(connectors),
  ].filter(Boolean));
  if (connectors["3"] || outputs[SCREEN_DEFS["3"].defaultConnector]) {
    hdmiSet.add(SCREEN_DEFS["3"].defaultConnector);
  }

  const hdmi = {};
  for (const name of sortConnectors([...hdmiSet])) {
    hdmi[name] = hdmiStatusFor(name, outputs);
  }

  let screen3UnavailableReason = null;
  if (!connectors["3"]) {
    screen3UnavailableReason = reasons.length ? "detection fallback" : "no third connector";
  } else if (!screens["3"].connected) {
    screen3UnavailableReason = screens["3"].present ? "disconnected" : "unavailable";
  }

  const identity = detectDeviceKind(input);

  return {
    deviceKind: identity.kind,
    deviceModel: identity.model,
    screenOrder: screenIds,
    screens,
    hdmi,
    total: parsed.total,
    supportsScreen3: !!connectors["3"],
    screen3Reason,
    screen3UnavailableReason,
    fallback: !connectors["3"] && reasons.length > 0,
    reasons,
  };
}

function getDisplayTopology(opts = {}) {
  const xr = typeof opts.xrandrText === "string"
    ? { text: opts.xrandrText, error: opts.xrandrError || null }
    : runXrandr(opts);
  const override = Object.prototype.hasOwnProperty.call(opts, "override")
    ? { override: opts.override, error: opts.overrideError || null }
    : readOverride(opts.overrideFile || DEFAULT_OVERRIDE_FILE);
  const identity = {
    ...readDeviceIdentity(),
    ...(opts.identity || {}),
  };

  return buildDisplayTopology({
    ...identity,
    xrandrText: xr.text,
    xrandrError: xr.error,
    override: override.override,
    overrideError: override.error,
  });
}

function stateKeyForScreen(id) {
  const def = SCREEN_DEFS[String(id)];
  return def ? def.key : null;
}

module.exports = {
  DEFAULT_OVERRIDE_FILE,
  SCREEN_DEFS,
  ALL_SCREEN_IDS,
  DEFAULT_SCREEN_IDS,
  buildDisplayTopology,
  getDisplayTopology,
  parseXrandr,
  stateKeyForScreen,
};
