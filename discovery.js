// LAN discovery for clip-share, using mDNS/Bonjour (zero-config, cross-platform).
// Hosts advertise a "_clipshare._tcp" service; `clip-share ls` browses for it.
import { Bonjour } from "bonjour-service";

const SERVICE_TYPE = "clipshare";

// Advertise a room on the local network. Returns a stop() to unpublish.
export function publishRoom({ name, port }) {
  const bonjour = new Bonjour();
  const service = bonjour.publish({
    name: `clipshare-${name}`,
    type: SERVICE_TYPE,
    protocol: "tcp",
    port,
    txt: { room: name },
  });
  return {
    service,
    stop() {
      try { bonjour.unpublishAll(() => bonjour.destroy()); }
      catch { try { bonjour.destroy(); } catch {} }
    },
  };
}

// Browse the network for rooms for `timeoutMs`, then resolve a de-duped list:
// [{ room, host, address, port }]
export function browseRooms(timeoutMs = 2500) {
  return new Promise((resolve) => {
    const bonjour = new Bonjour();
    const found = new Map();

    const onUp = (s) => {
      const room = (s.txt && s.txt.room) || s.name;
      const addrs = s.addresses || [];
      const ipv4 = addrs.find((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a)) || addrs[0] || s.referer?.address;
      found.set(room, { room, host: s.host, address: ipv4, port: s.port });
    };

    let browser;
    try {
      browser = bonjour.find({ type: SERVICE_TYPE }, onUp);
    } catch {
      bonjour.destroy();
      return resolve([]);
    }

    setTimeout(() => {
      try { browser.stop(); } catch {}
      try { bonjour.destroy(); } catch {}
      resolve([...found.values()]);
    }, timeoutMs);
  });
}
