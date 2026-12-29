// The host can start several copies of this server at once, but the game lives
// in one copy's memory. This picks one copy as the owner; the others pass their
// browsers' messages to it and its state back, over a local socket.
const fs = require("fs");
const os = require("os");
const net = require("net");
const path = require("path");
const crypto = require("crypto");

const id = crypto.createHash("sha1").update(__dirname).digest("hex").slice(0, 12);
const isWindows = process.platform === "win32";
const SOCKET = isWindows ? `\\\\.\\pipe\\game-hub-${id}` : path.join(os.homedir(), `.game-hub-${id}.sock`);
const LOCK = path.join(os.tmpdir(), `game-hub-${id}.lock`);

// One message per line: JSON.stringify never puts a raw newline in its output.
function readLines(socket, onLine) {
  let buffer = "";
  socket.setEncoding("utf8");
  socket.on("data", (chunk) => {
    const lines = (buffer + chunk).split("\n");
    buffer = lines.pop();
    lines.forEach((line) => line && onLine(line));
  });
}

// onElected() runs when this copy becomes the owner; onClient(client) runs in
// the owner for every browser, whichever copy it is connected to.
function createHub({ onElected, onClient }) {
  const clients = new Set();
  let isOwner = false;
  let claiming = false;

  function serve(client) {
    clients.add(client);
    onClient(client);
  }

  function serveFollower(socket) {
    socket.on("error", () => {});
    const client = {
      get readyState() {
        return socket.writable ? 1 : 3;
      },
      send: (text) => socket.write(text + "\n"),
      on: (event, fn) => readLines(socket, fn),
    };
    socket.on("close", () => clients.delete(client));
    serve(client);
  }

  function claim() {
    if (isOwner || claiming) return;
    // The lock stops two copies from both replacing a dead owner's socket.
    try {
      fs.mkdirSync(LOCK);
    } catch {
      try {
        if (Date.now() - fs.statSync(LOCK).mtimeMs > 5000) fs.rmdirSync(LOCK);
      } catch {}
      return;
    }
    claiming = true;
    const done = () => {
      claiming = false;
      try {
        fs.rmdirSync(LOCK);
      } catch {}
    };
    const probe = net.connect(SOCKET);
    probe.once("connect", () => {
      probe.destroy();
      done();
    });
    probe.once("error", () => {
      if (!isWindows) {
        try {
          fs.unlinkSync(SOCKET);
        } catch {}
      }
      const server = net.createServer(serveFollower);
      server.once("error", done);
      server.listen(SOCKET, () => {
        isOwner = true;
        onElected();
        done();
      });
    });
  }

  // Call with each new browser WebSocket.
  function attach(ws) {
    let queue = [];
    let deliver = null; // null while no owner is reachable
    let detach = () => {};
    let last = null;
    let rejoining = false;

    const hold = () => {
      deliver = null;
    };
    const flush = (fn) => {
      deliver = fn;
      queue.splice(0).forEach(fn);
    };
    // After moving to a new owner, don't redraw the page for an unchanged game.
    const push = (text) => {
      const unchanged = rejoining && text === last;
      rejoining = false;
      last = text;
      if (!unchanged && ws.readyState === 1) ws.send(text);
    };

    ws.on("message", (data) => (deliver ? deliver(data.toString()) : queue.push(data.toString())));
    ws.on("error", () => {});
    ws.on("close", () => detach());

    function route() {
      if (ws.readyState !== 1) return;
      if (isOwner) {
        const client = {
          get readyState() {
            return ws.readyState;
          },
          send: push,
          on: (event, fn) => flush(fn),
        };
        detach = () => clients.delete(client);
        serve(client);
        return;
      }
      const owner = net.connect(SOCKET);
      const unreachable = () => {
        claim();
        setTimeout(route, 100 + Math.random() * 200);
      };
      owner.once("error", unreachable);
      owner.once("connect", () => {
        owner.off("error", unreachable);
        owner.on("error", () => {});
        readLines(owner, push);
        flush((text) => owner.write(text.replace(/[\r\n]+/g, " ") + "\n"));
        // The host shuts copies down when it sees them as idle, the owner
        // included. Keep the browser connected and move it to the next owner.
        const lost = () => {
          hold();
          rejoining = true;
          route();
        };
        owner.once("close", lost);
        detach = () => {
          owner.off("close", lost);
          owner.destroy();
        };
      });
    }
    route();
  }

  claim();
  return { attach, clients };
}

module.exports = { createHub };
