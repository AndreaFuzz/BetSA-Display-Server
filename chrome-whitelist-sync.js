"use strict";

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const CONFIG = {
  sourceUrls: [
    "http://10.1.220.219:7070/customer_display_whitelist.json",
    "https://dsp.betsainfo.co.za/dapi/customer_display_whitelist.json"
  ],
  policyDir: "/etc/opt/chrome/policies/managed",
  policyFile: "/etc/opt/chrome/policies/managed/99-betsa-url-whitelist.json",
  requestTimeoutMs: Number(process.env.BETSA_WHITELIST_TIMEOUT_MS || 15000)
};

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function writeFileAtomic(filePath, content, mode = 0o644) {
  const tmpPath = `${filePath}.tmp-${process.pid}`;
  fs.writeFileSync(tmpPath, content, { mode });
  fs.renameSync(tmpPath, filePath);
  fs.chmodSync(filePath, mode);
}

function fetchUrlSync(url) {
  const timeoutSec = Math.max(1, Math.floor(CONFIG.requestTimeoutMs / 1000));
  console.log(`[customer-device] whitelist request -> ${url}`);
  const started = Date.now();
  const body = execFileSync("curl", [
    "-sS",
    "-L",
    "--fail",
    "--max-time",
    String(timeoutSec),
    "--connect-timeout",
    "5",
    url
  ], { encoding: "utf8" });
  const elapsedMs = Date.now() - started;
  const preview = body.slice(0, 200).replace(/\s+/g, " ");
  console.log(`[customer-device] whitelist response <- ${url} (${elapsedMs}ms, ${body.length} bytes): ${preview}`);
  return body;
}

function isValidWhitelistEntry(value) {
  if (typeof value !== "string") {
    return false;
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return false;
  }

  if (trimmed === "*") {
    return true;
  }

  const allowedPattern = /^(https?:\/\/)(\*\.|[A-Za-z0-9.-]+)(:\d+)?(\/.*)?$/i;
  return allowedPattern.test(trimmed);
}

function normalizeWhitelist(list) {
  if (!Array.isArray(list)) {
    throw new Error("Remote whitelist JSON must be an array.");
  }

  const cleaned = [];
  const seen = new Set();

  for (const item of list) {
    if (!isValidWhitelistEntry(item)) {
      throw new Error(`Invalid whitelist entry: ${JSON.stringify(item)}`);
    }

    const value = item.trim();
    if (!seen.has(value)) {
      seen.add(value);
      cleaned.push(value);
    }
  }

  if (cleaned.length === 0) {
    throw new Error("Remote whitelist is empty.");
  }

  return cleaned;
}

function buildPolicy(allowlist) {
  return {
    URLBlocklist: ["*"],
    URLAllowlist: allowlist
  };
}

function writePolicyFile(policyObject) {
  ensureDir(CONFIG.policyDir);
  const json = JSON.stringify(policyObject, null, 2) + "\n";
  writeFileAtomic(CONFIG.policyFile, json, 0o644);
}

function syncChromeWhitelist(customerDevice) {
  if (!customerDevice) {
    writePolicyFile(buildPolicy(["*"]));
    return {
      sourceUrl: null,
      allowlistCount: 1,
      customerDevice,
      fallbackOpen: true
    };
  }

  const errors = [];
  for (const sourceUrl of CONFIG.sourceUrls) {
    try {
      const body = fetchUrlSync(sourceUrl);
      const allowlist = normalizeWhitelist(JSON.parse(body));
      writePolicyFile(buildPolicy(allowlist));
      return {
        sourceUrl,
        allowlistCount: allowlist.length,
        customerDevice,
        fallbackOpen: false
      };
    } catch (e) {
      const err = `${sourceUrl}: ${e.message}`;
      errors.push(err);
      console.error(`[customer-device] whitelist fetch failed: ${err}`);
    }
  }

  writePolicyFile(buildPolicy(["*"]));
  console.warn("[customer-device] whitelist fetch failed on all URLs, falling back to URLAllowlist=[\"*\"]");
  return {
    sourceUrl: null,
    allowlistCount: 1,
    customerDevice,
    fallbackOpen: true,
    errors
  };
}

module.exports = {
  syncChromeWhitelist
};
