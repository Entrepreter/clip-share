#!/usr/bin/env node
// clip-share CLI — shared clipboard for devices on the same WiFi.
//
//   clip-share host <room-name>    Start the room's server AND sync this device. Prints a code.
//   clip-share serve <room-name>   Start only the room's server (no local clipboard sync).
//   clip-share ls                  List rooms available on this network.
//   clip-share join <room-name>    Find a room on the network and join it (asks for the code).
//   clip-share help                Show help.
//
// Flags:
//   --code <code>    Room code for join (otherwise you'll be prompted)
//   --name <name>    This device's name in the room   (default: hostname)
//   --port <n>       Port for host/serve              (default: 3000)
//   --poll <ms>      Clipboard poll interval          (default: 800)
//   --server <url>   Override discovery and join a server URL directly

import { spawn } from "node:child_process";
import path from "node:path";
import os from "node:os";
import https from "node:https";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

import { browseRooms } from "./discovery.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const NODE = process.execPath;

function parse(argv) {
  const positional = [], flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2), next = argv[i + 1];
      if (next && !next.startsWith("--")) { flags[key] = next; i++; } else flags[key] = true;
    } else positional.push(a);
  }
  return { positional, flags };
}

const HELP = `clip-share — shared clipboard for devices on the same WiFi

Usage:
  clip-share host <room-name>    Start the room's server AND sync this device (prints the code)
  clip-share serve <room-name>   Start only the room's server (no local clipboard sync)
  clip-share ls                  List rooms available on this network
  clip-share join <room-name>    Find a room on the network and join it (asks for the code)
  clip-share help                Show this help

Flags:
  --code <code>    Room code for join (otherwise you'll be prompted)
  --name <name>    This device's name in the room   (default: hostname)
  --port <n>       Port for host/serve              (default: 3000)
  --poll <ms>      Clipboard poll interval          (default: 800)
  --server <url>   Join a server URL directly, skipping discovery

Examples:
  clip-share host office
  clip-share ls
  clip-share join office --name "Work Laptop"
`;

const genCode = () => String(Math.floor(1000 + Math.random() * 9000));
const run = (script, args, env) => spawn(NODE, [path.join(__dirname, script), ...args], { stdio: "inherit", env });

function waitForServer(port, timeoutMs = 8000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      const req = https.get({ host: "localhost", port, path: "/health", rejectUnauthorized: false, timeout: 1000 },
        (res) => { res.resume(); resolve(true); });
      req.on("error", () => (Date.now() - started > timeoutMs ? reject(new Error("timeout")) : setTimeout(tick, 300)));
      req.on("timeout", () => req.destroy());
    };
    tick();
  });
}

function prompt(q) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(q, (a) => { rl.close(); resolve(a.trim()); });
  });
}

async function cmdLs() {
  process.stdout.write("Scanning the network for rooms...\n");
  const rooms = await browseRooms(2500);
  if (rooms.length === 0) {
    console.log("No rooms found. (Make sure a host is running `clip-share host <name>` on this WiFi.)");
    return;
  }
  const w = Math.max(4, ...rooms.map((r) => r.room.length));
  console.log("\n" + "ROOM".padEnd(w) + "   HOST                 ADDRESS");
  for (const r of rooms) {
    console.log(r.room.padEnd(w) + "   " + String(r.host || "?").padEnd(20) + " " + `${r.address}:${r.port}`);
  }
  console.log(`\nJoin one with:  clip-share join <room-name>`);
}

async function resolveRoom(name) {
  const rooms = await browseRooms(2500);
  return rooms.find((r) => r.room.toLowerCase() === name.toLowerCase());
}

async function cmdJoin(name, flags) {
  if (!name) { console.error("Error: which room? e.g. clip-share join office"); process.exit(1); }

  let serverUrl = flags.server;
  if (!serverUrl) {
    process.stdout.write(`Looking for room "${name}" on the network...\n`);
    const hit = await resolveRoom(name);
    if (!hit) {
      console.error(`Room "${name}" not found. Run  clip-share ls  to see what's available.`);
      process.exit(1);
    }
    serverUrl = `https://${hit.address}:${hit.port}`;
    console.log(`Found it at ${serverUrl}`);
  }

  let code = flags.code;
  if (!code) {
    if (!process.stdin.isTTY) { console.error("Error: no --code given and not interactive."); process.exit(1); }
    code = await prompt("Enter the room code: ");
  }

  const env = { ...process.env, SERVER: serverUrl, CODE: String(code), NAME: flags.name || os.hostname() };
  if (flags.poll) env.POLL = String(flags.poll);
  const child = run("helper.js", [], env);
  child.on("exit", (c) => process.exit(c ?? 0));
}

function serverEnv(name, code, flags) {
  const env = { ...process.env, ROOM_NAME: name, CODE: code };
  if (flags.port) env.PORT = String(flags.port);
  return env;
}

async function cmdServe(name, flags) {
  if (!name) { console.error("Error: name the room, e.g. clip-share serve office"); process.exit(1); }
  const code = flags.code ? String(flags.code) : genCode();
  const child = run("server.js", [], serverEnv(name, code, flags));
  child.on("exit", (c) => process.exit(c ?? 0));
}

async function cmdHost(name, flags) {
  if (!name) { console.error("Error: name the room, e.g. clip-share host office"); process.exit(1); }
  const port = flags.port || process.env.PORT || 3000;
  const code = flags.code ? String(flags.code) : genCode();

  console.log(`Starting room "${name}"...`);
  const server = run("server.js", [], serverEnv(name, code, flags));

  let helper = null;
  const shutdown = () => { try { helper?.kill(); } catch {} try { server.kill(); } catch {} process.exit(0); };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  server.on("exit", () => { try { helper?.kill(); } catch {} process.exit(0); });

  try { await waitForServer(port); }
  catch { console.error("Server failed to start."); return shutdown(); }

  // Sync this host device too, authenticating locally with the known code.
  const env = { ...process.env, SERVER: `https://localhost:${port}`, CODE: code, NAME: flags.name || os.hostname() };
  if (flags.poll) env.POLL = String(flags.poll);
  helper = run("helper.js", [], env);
  helper.on("exit", () => shutdown());
}

async function main() {
  const { positional, flags } = parse(process.argv.slice(2));
  const cmd = positional[0] || "help";
  if (cmd === "help" || flags.help) return process.stdout.write(HELP);
  if (cmd === "ls") return cmdLs();
  if (cmd === "join") return cmdJoin(positional[1], flags);
  if (cmd === "serve") return cmdServe(positional[1], flags);
  if (cmd === "host") return cmdHost(positional[1], flags);
  console.error(`Unknown command: ${cmd}\n`);
  process.stdout.write(HELP);
  process.exit(1);
}

main();
