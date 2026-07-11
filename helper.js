// clip-share helper — native background clipboard sync for one device.
// Connects to a room's server, authenticates with the room code, then syncs the
// OS clipboard both ways in the background. No browser tab required.
//
// Normally launched by the CLI, but usable directly:
//   SERVER=https://192.168.1.42:3000 CODE=4821 NAME="My Laptop" node helper.js

import WebSocket from "ws";
import clipboard from "clipboardy";

const SERVER = process.env.SERVER || "https://localhost:3000";
const CODE = String(process.env.CODE || "");
const NAME = process.env.NAME || `Helper (${process.platform})`;
const POLL = Number(process.env.POLL || 800);
const WS_URL = SERVER.replace(/^http/, "ws");

const ws = new WebSocket(WS_URL, { rejectUnauthorized: false }); // self-signed cert on the LAN

let active = false;
let lastSeen = null; // echo guard: don't rebroadcast text we just received/wrote

const send = (o) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(o));
const readClip = async () => { try { return await clipboard.read(); } catch { return null; } };
const writeClip = async (t) => { try { await clipboard.write(t); lastSeen = t; return true; } catch { return false; } };

async function pollLoop() {
  if (!active) return;
  const text = await readClip();
  if (text != null && text !== "" && text !== lastSeen) {
    lastSeen = text;
    send({ type: "clip", text });
    console.log(`↑ sent   (${text.length} chars)`);
  }
}

ws.on("open", () => console.log(`Connecting to ${SERVER} as "${NAME}"...`));

ws.on("message", async (raw) => {
  let msg;
  try { msg = JSON.parse(raw.toString()); } catch { return; }
  switch (msg.type) {
    case "hello":
      send({ type: "auth", code: CODE, name: NAME });
      break;
    case "joined":
      active = true;
      lastSeen = await readClip(); // prime so existing clipboard isn't broadcast
      console.log(`Joined room "${msg.room?.name || ""}". Clipboard sync active — watching...\n`);
      break;
    case "denied":
      console.error(`Denied: ${msg.reason || "authentication failed"}.`);
      process.exit(1);
      break;
    case "clip":
      if (msg.text !== lastSeen) {
        const ok = await writeClip(msg.text);
        console.log(`↓ received from ${msg.from || "?"} (${(msg.text || "").length} chars)` + (ok ? "" : " [write failed]"));
      }
      break;
    case "error":
      console.error("Server:", msg.message);
      break;
  }
});

ws.on("close", () => { console.log("Disconnected."); process.exit(0); });
ws.on("error", (e) => { console.error("Connection error:", e.message); process.exit(1); });

setInterval(() => pollLoop().catch(() => {}), POLL);
process.on("SIGINT", () => { console.log("\nStopping helper."); process.exit(0); });
