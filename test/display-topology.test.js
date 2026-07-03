"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { buildDisplayTopology } = require("../display-topology");

const TWO_HDMI = `
Screen 0: minimum 8 x 8, current 3840 x 1080, maximum 32767 x 32767
HDMI-1 connected primary 1920x1080+0+0 (normal left inverted right x axis y axis) 520mm x 290mm
HDMI-2 connected 1920x1080+1920+0 (normal left inverted right x axis y axis) 520mm x 290mm
`;

const THREE_HDMI = `
Screen 0: minimum 8 x 8, current 5760 x 1080, maximum 32767 x 32767
HDMI-1 connected primary 1920x1080+0+0 (normal left inverted right x axis y axis) 520mm x 290mm
HDMI-2 connected 1920x1080+1920+0 (normal left inverted right x axis y axis) 520mm x 290mm
HDMI-3 connected 1920x1080+3840+0 (normal left inverted right x axis y axis) 520mm x 290mm
`;

const DISCONNECTED_THIRD = `
Screen 0: minimum 8 x 8, current 3840 x 1080, maximum 32767 x 32767
HDMI-1 connected primary 1920x1080+0+0 (normal left inverted right x axis y axis) 520mm x 290mm
HDMI-2 connected 1920x1080+1920+0 (normal left inverted right x axis y axis) 520mm x 290mm
HDMI-3 disconnected (normal left inverted right x axis y axis)
`;

const THIRD_PORT_NAMED_DP = `
Screen 0: minimum 8 x 8, current 5760 x 1080, maximum 32767 x 32767
HDMI-1 connected primary 1920x1080+0+0 (normal left inverted right x axis y axis) 520mm x 290mm
HDMI-2 connected 1920x1080+1920+0 (normal left inverted right x axis y axis) 520mm x 290mm
DP-1 connected 1920x1080+3840+0 (normal left inverted right x axis y axis) 520mm x 290mm
`;

const CONNECTED_EXTRA_AFTER_DISCONNECTED_DP = `
Screen 0: minimum 8 x 8, current 5760 x 1080, maximum 32767 x 32767
HDMI-1 connected primary 1920x1080+0+0 (normal left inverted right x axis y axis) 520mm x 290mm
HDMI-2 connected 1920x1080+1920+0 (normal left inverted right x axis y axis) 520mm x 290mm
DP-1 disconnected (normal left inverted right x axis y axis)
DP-2 disconnected (normal left inverted right x axis y axis)
DP-3 connected 1920x1080+3840+0 (normal left inverted right x axis y axis) 540mm x 310mm
`;

const INTERNAL_PANEL_IGNORED = `
Screen 0: minimum 8 x 8, current 3840 x 1080, maximum 32767 x 32767
eDP-1 connected primary 1920x1080+0+0 (normal left inverted right x axis y axis) 300mm x 170mm
HDMI-1 connected 1920x1080+0+0 (normal left inverted right x axis y axis) 520mm x 290mm
HDMI-2 connected 1920x1080+1920+0 (normal left inverted right x axis y axis) 520mm x 290mm
`;

test("two-HDMI Raspberry Pi style output keeps the legacy two-screen map", () => {
  const topology = buildDisplayTopology({
    xrandrText: TWO_HDMI,
    modelText: "Raspberry Pi 4 Model B Rev 1.5",
    arch: "arm64",
  });

  assert.deepEqual(topology.screenOrder, ["1", "2"]);
  assert.equal(topology.deviceKind, "raspberry-pi");
  assert.equal(topology.screens["1"].connector, "HDMI-1");
  assert.equal(topology.screens["2"].connector, "HDMI-2");
  assert.equal(topology.screens["1"].port, 9222);
  assert.equal(topology.screens["2"].port, 9223);
  assert.equal(topology.supportsScreen3, false);
});

test("three-HDMI mini PC maps screen 3 to port 9224", () => {
  const topology = buildDisplayTopology({
    xrandrText: THREE_HDMI,
    sysVendor: "Generic",
    productName: "Mini PC",
    arch: "x64",
  });

  assert.deepEqual(topology.screenOrder, ["1", "2", "3"]);
  assert.equal(topology.deviceKind, "mini-pc");
  assert.equal(topology.screens["3"].connector, "HDMI-3");
  assert.equal(topology.screens["3"].port, 9224);
  assert.equal(topology.screens["3"].connected, true);
  assert.equal(topology.supportsScreen3, true);
});

test("missing xrandr falls back to the current two-screen defaults", () => {
  const topology = buildDisplayTopology({
    xrandrText: "",
    xrandrError: "xrandr: command not found",
    arch: "x64",
  });

  assert.deepEqual(topology.screenOrder, ["1", "2"]);
  assert.equal(topology.screens["1"].connector, "HDMI-1");
  assert.equal(topology.screens["2"].connector, "HDMI-2");
  assert.equal(topology.fallback, true);
  assert.match(topology.screen3UnavailableReason, /fallback/);
});

test("invalid override is ignored without throwing", () => {
  const topology = buildDisplayTopology({
    xrandrText: TWO_HDMI,
    override: { screens: { "1": "HDMI-1", "2": "HDMI-1" } },
    arch: "x64",
  });

  assert.deepEqual(topology.screenOrder, ["1", "2"]);
  assert.equal(topology.screens["1"].connector, "HDMI-1");
  assert.equal(topology.screens["2"].connector, "HDMI-2");
  assert.ok(topology.reasons.some(reason => /display-map ignored/.test(reason)));
});

test("disconnected HDMI-3 is reported but not considered connected", () => {
  const topology = buildDisplayTopology({
    xrandrText: DISCONNECTED_THIRD,
    arch: "x64",
  });

  assert.deepEqual(topology.screenOrder, ["1", "2", "3"]);
  assert.equal(topology.screens["3"].connector, "HDMI-3");
  assert.equal(topology.screens["3"].connected, false);
  assert.equal(topology.hdmi["HDMI-3"].status, "disconnected");
  assert.equal(topology.screen3UnavailableReason, "disconnected");
});

test("third external mini PC port may be named DP-1", () => {
  const topology = buildDisplayTopology({
    xrandrText: THIRD_PORT_NAMED_DP,
    arch: "x64",
  });

  assert.deepEqual(topology.screenOrder, ["1", "2", "3"]);
  assert.equal(topology.screens["3"].connector, "DP-1");
  assert.equal(topology.screens["3"].port, 9224);
  assert.equal(topology.screens["3"].connected, true);
});

test("connected third external output wins over disconnected lower-numbered connectors", () => {
  const topology = buildDisplayTopology({
    xrandrText: CONNECTED_EXTRA_AFTER_DISCONNECTED_DP,
    arch: "x64",
  });

  assert.deepEqual(topology.screenOrder, ["1", "2", "3"]);
  assert.equal(topology.screens["3"].connector, "DP-3");
  assert.equal(topology.screens["3"].connected, true);
});

test("internal display connector is not auto-mapped as screen 3", () => {
  const topology = buildDisplayTopology({
    xrandrText: INTERNAL_PANEL_IGNORED,
    arch: "x64",
  });

  assert.deepEqual(topology.screenOrder, ["1", "2"]);
  assert.equal(topology.supportsScreen3, false);
});
