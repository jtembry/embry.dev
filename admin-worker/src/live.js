// GET /live      the printer camera, same feed as embry.dev/printing/live (2026-12-07, JT: "make it stream to admin").
// GET /live.js   its player. Same client as src/components/LiveFeed.astro: go2rtc's MSE-over-WebSocket protocol, native HLS
//                where MSE is missing (iPhone). go2rtc on brainpi answers any origin (api.origin "*"), so no Pi change.
// The script is a separate file, not inline, so the page CSP can stay strict (script-src 'self').
const BASE = "https://live.embry.dev";
const SRC = "p2s";

export const LIVE_CSP = `default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; connect-src ${BASE} wss://live.embry.dev; media-src blob: ${BASE}; img-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

export function livePage() {
  return `<style>
.live-frame{position:relative;aspect-ratio:16/9;background:#000;margin-top:1.25rem;border:1px solid var(--line)}
.live-player video{width:100%;height:100%;object-fit:contain;display:block}.live-player{position:absolute;inset:0;transition:opacity .3s}
.live-offline{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;color:#ccc;text-align:center;padding:1rem}
.live-offline[hidden],.live-badge[hidden]{display:none}
.live-badge{position:absolute;top:.6rem;left:.6rem;margin:0;background:rgba(0,0,0,.6);color:#fff;font-size:.75rem;padding:.15rem .5rem;letter-spacing:.06em}
.live-dot{display:inline-block;width:.5rem;height:.5rem;border-radius:50%;background:var(--accent);margin-right:.3rem}
</style>
<div class="live" data-ws="${BASE.replace(/^http/, "ws")}/api/ws?src=${SRC}" data-hls="${BASE}/api/stream.m3u8?src=${SRC}" data-status="${BASE}/status.json">
  <div class="live-frame">
    <div class="live-player"></div>
    <div class="live-offline"><b>Connecting…</b><span class="dim">The camera shows when the printer is awake. This page retries every 30 seconds.</span></div>
    <p class="live-badge" hidden><span class="live-dot"></span>LIVE</p>
  </div>
  <p class="live-status dim">Printer status: checking…</p>
</div>
<p class="note">Same feed as the public page <a href="https://embry.dev/printing/live">embry.dev/printing/live</a>: go2rtc on brainpi through the Cloudflare tunnel at live.embry.dev.</p>
<script src="/live.js"></script>`;
}

export const LIVE_JS = `(() => {
  const root = document.querySelector('.live');
  if (!root) return;
  const wsUrl = root.dataset.ws, hlsUrl = root.dataset.hls, statusUrl = root.dataset.status;
  const player = root.querySelector('.live-player'), panel = root.querySelector('.live-offline');
  const badge = root.querySelector('.live-badge'), statusLine = root.querySelector('.live-status');
  const CODECS = 'avc1.640029,avc1.64002A,avc1.640033,hvc1.1.6.L153.B0,mp4a.40.2,mp4a.40.5,flac,opus';
  const canMSE = typeof MediaSource !== 'undefined' && MediaSource.isTypeSupported('video/mp4; codecs="avc1.640029"');
  let video = null, ws = null, ms = null, sb = null, queue = [], retry = 0, trim = 0;
  const setLive = (on) => { panel.hidden = on; badge.hidden = !on; player.style.opacity = on ? '1' : '0'; };
  const teardown = () => {
    clearTimeout(retry); clearInterval(trim);
    if (ws) { ws.onclose = null; ws.close(); ws = null; }
    if (video) { video.pause(); video.removeAttribute('src'); video.load(); video.remove(); video = null; }
    ms = null; sb = null; queue = [];
  };
  const fail = () => { setLive(false); teardown(); retry = setTimeout(connect, 30000); };
  const pump = () => { if (!sb || sb.updating || !queue.length) return; try { sb.appendBuffer(queue.shift()); } catch { fail(); } };
  function connect() {
    teardown();
    video = document.createElement('video');
    video.muted = true; video.autoplay = true; video.playsInline = true; video.controls = true; video.setAttribute('playsinline', '');
    video.addEventListener('playing', () => setLive(true));
    video.addEventListener('error', fail);
    video.addEventListener('stalled', () => { if (video && video.readyState < 3) setTimeout(() => { if (video && video.readyState < 3) fail(); }, 8000); });
    player.appendChild(video);
    if (!canMSE) { video.src = hlsUrl; video.play().catch(() => {}); return; }
    ms = new MediaSource();
    ms.addEventListener('sourceopen', () => {
      ws = new WebSocket(wsUrl); ws.binaryType = 'arraybuffer';
      ws.onopen = () => ws.send(JSON.stringify({ type: 'mse', value: CODECS }));
      ws.onclose = fail; ws.onerror = fail;
      ws.onmessage = (m) => {
        if (typeof m.data === 'string') {
          let msg; try { msg = JSON.parse(m.data); } catch { return fail(); }
          if (msg.type === 'mse') { try { sb = ms.addSourceBuffer(msg.value); sb.mode = 'segments'; sb.addEventListener('updateend', pump); } catch { fail(); } }
          else if (msg.type === 'error') fail();
        } else { queue.push(m.data); pump(); }
      };
    });
    video.src = URL.createObjectURL(ms);
    video.play().catch(() => {});
    trim = setInterval(() => {
      if (!video || !sb || !video.buffered.length) return;
      const end = video.buffered.end(video.buffered.length - 1);
      if (end - video.currentTime > 3) video.currentTime = end - 0.5;
      const start = video.buffered.start(0);
      if (!sb.updating && video.currentTime - start > 30) { try { sb.remove(start, video.currentTime - 15); } catch {} }
    }, 2000);
  }
  // Printing or idle, from the file brain-print-watch writes on the Pi (stale after 5 minutes = watcher down).
  const status = () => fetch(statusUrl, { cache: 'no-store' }).then((r) => r.json()).then((s) => {
    const age = Date.now() / 1000 - (s.updated || 0);
    statusLine.textContent = age > 300 ? 'Printer status: unknown (the Pi watcher has not reported for ' + Math.round(age / 60) + ' minutes)'
      : 'Printer status: ' + (s.printing ? 'printing' : 'idle') + ', reported ' + Math.max(0, Math.round(age)) + ' s ago';
  }).catch(() => { statusLine.textContent = 'Printer status: could not reach live.embry.dev'; });
  setLive(false);
  status(); setInterval(() => { if (!document.hidden) status(); }, 60000);
  document.addEventListener('visibilitychange', () => { if (document.hidden) { teardown(); setLive(false); } else { connect(); status(); } });
  if (!document.hidden) connect();
})();
`;
