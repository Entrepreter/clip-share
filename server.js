// clip-share server — hosts one named, code-authenticated room and advertises it on the LAN.
// Devices discover it with `clip-share ls` and join with the room's code (the shared secret).
//
// Config via env (the CLI sets these for you):
//   ROOM_NAME   name of the room            (default: "<hostname>-room")
//   CODE        join code / password        (default: random 4 digits)
//   PORT        HTTPS port                   (default: 3000)

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import https from "node:https";
import http from "node:http";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

import express from "express";
import { WebSocketServer } from "ws";
import selfsigned from "selfsigned";
import QRCode from "qrcode";

import { publishRoom } from "./discovery.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const ROOM_NAME = (process.env.ROOM_NAME || `${os.hostname()}-room`).trim();
const CODE = String(process.env.CODE || Math.floor(1000 + Math.random() * 9000));

// --- LAN IP ------------------------------------------------------------------
function getLanIP() {
  const ifaces = os.networkInterfaces();
  const candidates = [];
  for (const name of Object.keys(ifaces)) {
    for (const net of ifaces[name] || []) {
      if (net.family === "IPv4" && !net.internal) candidates.push(net.address);
    }
  }
  const preferred = candidates.find(
    (ip) => ip.startsWith("192.168.") || ip.startsWith("10.") || /^172\.(1[6-9]|2\d|3[01])\./.test(ip)
  );
  return preferred || candidates[0] || "127.0.0.1";
}
const LAN_IP = getLanIP();

// --- Self-signed cert (auto, with LAN IP in SAN) -----------------------------
function loadOrCreateCert() {
  // Store in a user-writable dir so global npm installs work (can't write into node_modules).
  const certDir = process.env.CLIP_SHARE_CERT_DIR || path.join(os.homedir(), ".clip-share", "certs");
  const keyPath = path.join(certDir, "key.pem");
  const certPath = path.join(certDir, "cert.pem");
  const metaPath = path.join(certDir, "meta.json");

  let reuse = false;
  if (fs.existsSync(keyPath) && fs.existsSync(certPath) && fs.existsSync(metaPath)) {
    try { reuse = JSON.parse(fs.readFileSync(metaPath, "utf8")).ip === LAN_IP; } catch {}
  }
  if (reuse) return { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) };

  console.log("Generating self-signed certificate for", LAN_IP, "...");
  const pems = selfsigned.generate([{ name: "commonName", value: LAN_IP }], {
    days: 3650, keySize: 2048, algorithm: "sha256",
    extensions: [{
      name: "subjectAltName",
      altNames: [
        { type: 7, ip: LAN_IP },
        { type: 7, ip: "127.0.0.1" },
        { type: 2, value: "localhost" },
      ],
    }],
  });
  fs.mkdirSync(certDir, { recursive: true });
  fs.writeFileSync(keyPath, pems.private);
  fs.writeFileSync(certPath, pems.cert);
  fs.writeFileSync(metaPath, JSON.stringify({ ip: LAN_IP }));
  return { key: pems.private, cert: pems.cert };
}

// --- Single room (code-authenticated) ----------------------------------------
// members: Map<deviceId, { ws, name, authed }>
const room = { name: ROOM_NAME, code: CODE, members: new Map() };

const send = (ws, obj) => { if (ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj)); };

function memberList() {
  return [...room.members.entries()]
    .filter(([, m]) => m.authed)
    .map(([id, m]) => ({ id, name: m.name }));
}
function broadcastMembers() {
  const list = memberList();
  for (const m of room.members.values()) if (m.authed) send(m.ws, { type: "members", members: list });
}

// --- HTTP(S) app -------------------------------------------------------------
const app = express();
app.use(express.static(path.join(__dirname, "public")));
app.get("/health", (_req, res) => res.json({ ok: true, room: room.name, ip: LAN_IP, port: PORT }));
app.get("/room", (_req, res) => res.json({ name: room.name })); // name is public; code is not

const { key, cert } = loadOrCreateCert();
const server = https.createServer({ key, cert }, app);
const wss = new WebSocketServer({ server });

wss.on("connection", (ws) => {
  const deviceId = randomUUID();
  room.members.set(deviceId, { ws, name: "?", authed: false });
  send(ws, { type: "hello", deviceId, room: { name: room.name } });

  ws.on("message", (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return send(ws, { type: "error", message: "Bad message" }); }
    const me = room.members.get(deviceId);
    if (!me) return;

    if (msg.type === "auth") {
      if (String(msg.code) !== String(room.code)) {
        return send(ws, { type: "denied", reason: "Wrong code" });
      }
      me.authed = true;
      me.name = (msg.name || "Device").slice(0, 40);
      send(ws, { type: "joined", room: { name: room.name } });
      broadcastMembers();
      return;
    }

    if (!me.authed) return send(ws, { type: "denied", reason: "Not authenticated" });

    if (msg.type === "clip") {
      const text = String(msg.text ?? "");
      for (const [id, m] of room.members) {
        if (id !== deviceId && m.authed) send(m.ws, { type: "clip", text, from: me.name, at: Date.now() });
      }
      return;
    }

    send(ws, { type: "error", message: "Unknown message type" });
  });

  ws.on("close", () => { room.members.delete(deviceId); broadcastMembers(); });
});

// --- Boot --------------------------------------------------------------------
server.listen(PORT, "0.0.0.0", () => {
  const url = `https://${LAN_IP}:${PORT}`;
  QRCode.toString(url, { type: "terminal", small: true }).then((qr) => {
    console.log("\n  clip-share — room is live");
    console.log("  ------------------------------------------------");
    console.log(`  Room name:   ${room.name}`);
    console.log(`  Join code:   ${room.code}`);
    console.log(`  Web / URL:   ${url}   (this device: https://localhost:${PORT})`);
    console.log(`  Discover:    others can run  clip-share ls`);
    console.log("\n" + qr);
  }).catch(() => {});

  // Advertise on the LAN so `clip-share ls` finds it.
  try {
    const pub = publishRoom({ name: room.name, port: PORT });
    const cleanup = () => { try { pub.stop(); } catch {}; process.exit(0); };
    process.on("SIGINT", cleanup);
    process.on("SIGTERM", cleanup);
  } catch (e) {
    console.warn("(mDNS advertising unavailable:", e.message + ") — join by IP still works.");
  }
});

// Convenience: redirect plain HTTP to HTTPS.
try {
  http.createServer((req, res) => {
    res.writeHead(301, { Location: `https://${LAN_IP}:${PORT}${req.url}` });
    res.end();
  }).listen(PORT + 1, "0.0.0.0");
} catch {}
