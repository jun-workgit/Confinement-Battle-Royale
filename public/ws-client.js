function connectGameSocket(onState) {
  let ws;
  let closedByUs = false;
  let lastMessage = null;

  // The host starts a stopped server for an ordinary request but not for a
  // WebSocket, so make one before connecting.
  function connect() {
    const wake = fetch("/healthz?t=" + Date.now(), { cache: "no-store" }).catch(() => {});
    // Don't wait on it forever: connect anyway after a few seconds.
    Promise.race([wake, new Promise((done) => setTimeout(done, 5000))]).then(open);
  }

  function open() {
    if (closedByUs) return;
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(`${proto}//${location.host}/ws`);
    ws = socket;
    let reconnected = lastMessage !== null;
    // The server sends the game as soon as a connection opens. If it hasn't
    // arrived in time, the connection is stuck: drop it and try a new one,
    // without waiting for this one to finish closing.
    let dropped = false;
    const retry = () => {
      clearTimeout(giveUp);
      if (dropped) return;
      dropped = true;
      socket.close();
      if (!closedByUs) setTimeout(connect, 1000);
    };
    const giveUp = setTimeout(retry, 8000);
    socket.addEventListener("message", (ev) => {
      if (dropped) return;
      clearTimeout(giveUp);
      // Don't redraw the page after a reconnect if nothing changed meanwhile.
      const unchanged = reconnected && ev.data === lastMessage;
      reconnected = false;
      lastMessage = ev.data;
      if (unchanged) return;
      const msg = JSON.parse(ev.data);
      if (msg.type === "state") onState(msg.state);
    });
    socket.addEventListener("close", retry);
    socket.addEventListener("error", () => socket.close());
  }
  connect();

  return {
    send(obj) {
      if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
    },
    close() {
      closedByUs = true;
      if (ws) ws.close();
    },
  };
}

// --- Shared countdown-timer helpers (state.timer, admin-controlled) ---

function timerRemainingSec(timer) {
  if (!timer) return 0;
  if (timer.running && timer.endsAt) return Math.max(0, Math.ceil((timer.endsAt - Date.now()) / 1000));
  return Math.max(0, timer.remainingSec || 0);
}

function formatTimerClock(totalSec) {
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0");
}

// Live-updates every element carrying [data-timer-clock] from the timer in
// the latest state (via the getter), so re-renders can stay event-driven and
// the once-a-second text change never rebuilds the page. Also mirrors the
// state onto .running/.expired classes for styling.
function startTimerTicker(getTimer) {
  function tick() {
    const timer = getTimer();
    const els = document.querySelectorAll("[data-timer-clock]");
    if (!els.length) return;
    const left = timerRemainingSec(timer);
    const text = formatTimerClock(left);
    const expired = !!timer && timer.durationSec > 0 && left === 0;
    for (const el of els) {
      if (el.textContent !== text) el.textContent = text;
      el.classList.toggle("running", !!timer && timer.running && left > 0);
      el.classList.toggle("expired", expired);
    }
  }
  setInterval(tick, 250);
  return tick;
}
