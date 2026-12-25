#!/usr/bin/env electron
/**
 * Real-service probe of the meeting engine: two pages in the pinned Electron, each
 * running this plugin's own engine — signaling, SFU and state machine, as the sources
 * are — against a real meeting service.
 *
 * The main script of the shell's Electron, run from the root of the repository:
 *
 *   services/forge-desktop/node_modules/.bin/electron packages/forge-plugin-meeting/scripts/probe-meeting-service.mjs <service address>
 *
 * One page starts a meeting and shares a picture, the other joins by the invite link and
 * watches it; then the other way round. What is real is everything the engine does: the
 * service's Socket.IO signaling and its mediasoup workers, ICE and DTLS, the encoding and
 * the decoding, and the events the service sends the other participant. Two things stand
 * in: the employee is named by the probe rather than proved by the Host, and the picture is
 * a canvas that changes colour rather than a screen (the shell's own capture is probed by
 * `scripts/probe/run-desktop-shell-display-capture-probe.mjs`).
 *
 * The service must announce an address these pages can reach: a service announcing its
 * loopback address to pages that have none would never connect its media.
 *
 * The exit code is 0 when every fact holds, 1 when one does not, and 2 when the probe did
 * not get as far as asking. The two pages are shown off the screens for a few seconds;
 * nothing is written outside a temporary directory.
 *
 * Nothing here awaits the app's readiness at the top level: an ES module that is still
 * being evaluated holds the `ready` event back, so the two would wait for each other
 * for good.
 */
import { app, BrowserWindow } from 'electron';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const packageRoot = join(here, '..');
const serverUrl = process.argv[2];
const limitMs = 150_000;

/** Leave at once, with the reason on stderr: a probe that cannot even load must not sit on a dialog. */
const stop = (message, code = 2) => {
  process.stderr.write(`${message}\n`);
  app.exit(code);
};

if (serverUrl === undefined || !/^https?:\/\/\S+$/u.test(serverUrl)) {
  stop('usage: electron packages/forge-plugin-meeting/scripts/probe-meeting-service.mjs <service address, http or https>');
}

const results = [];
const check = (ok, name, detail = '') => {
  results.push({ ok, name, detail });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};

/** The page each participant runs: the engine, a canvas for a picture, a video to play the other's, and the peer connections for their statistics. */
const page = () => `<!doctype html><meta charset="utf-8"><title>meeting probe</title>
<video id="v" muted autoplay playsinline style="width:320px"></video>
<script>
  window.__pcs = []; const OrigPC = window.RTCPeerConnection;
  window.RTCPeerConnection = function (...args) { const pc = new OrigPC(...args); window.__pcs.push(pc); return pc; };
  window.RTCPeerConnection.prototype = OrigPC.prototype;
</script>
<script src="/engine.js"></script>
<script>
  const { createMeetingEngine, connectSocket, createMediasoupDevice } = MeetingProbe;
  window.__probe = {
    make(name) {
      const canvas = document.createElement('canvas'); canvas.width = 1280; canvas.height = 720;
      const ctx = canvas.getContext('2d');
      setInterval(() => { ctx.fillStyle = 'hsl(' + (Date.now() % 360) + ',70%,50%)'; ctx.fillRect(0, 0, 1280, 720); }, 100);
      window.__engine = createMeetingEngine({
        fetchSession: async () => ({ displayName: name, serverUrl: ${JSON.stringify(serverUrl)} }),
        connect: connectSocket,
        createDevice: createMediasoupDevice,
        displayMedia: async () => canvas.captureStream(10),
        captureAvailable: () => true,
        writeClipboard: async () => {},
      });
      return window.__engine;
    },
    snap() {
      const s = window.__engine.getSnapshot();
      return { phase: s.phase, lobby: s.lobby, busy: s.busy, roomId: s.roomId, title: s.meetingTitle, participants: s.participants, me: s.me,
        sharer: s.sharer, localSharing: s.localSharing, connection: s.connection, media: s.media, notice: s.notice };
    },
    hasPicture() { return window.__engine.remoteStream() !== null; },
    async until(test, ms) {
      const end = Date.now() + ms;
      while (Date.now() < end) { if (test(window.__engine.getSnapshot())) return true; await new Promise((done) => setTimeout(done, 100)); }
      return test(window.__engine.getSnapshot());
    },
    async play(ms) {
      const stream = window.__engine.remoteStream();
      if (!stream) return null;
      const video = document.getElementById('v');
      video.srcObject = stream;
      // The wait for playback is bounded: nothing of the verdict depends on a page that will not start.
      await Promise.race([video.play().catch(() => {}), new Promise((done) => setTimeout(done, 1500))]);
      const end = Date.now() + ms;
      while (Date.now() < end && video.videoWidth === 0) await new Promise((done) => setTimeout(done, 100));
      await new Promise((done) => setTimeout(done, 1500));
      const track = stream.getVideoTracks()[0];
      return { width: video.videoWidth, height: video.videoHeight, frames: video.getVideoPlaybackQuality().totalVideoFrames,
        trackState: track && track.readyState, muted: track && track.muted };
    },
    async media() {
      const out = { encoded: 0, sent: 0, decoded: 0, received: 0, pairs: [] };
      for (const pc of window.__pcs) {
        if (pc.connectionState === 'closed') continue;
        (await pc.getStats()).forEach((item) => {
          if (item.type === 'candidate-pair' && item.nominated) out.pairs.push(item.state);
          if (item.type === 'outbound-rtp' && item.kind === 'video') { out.encoded += item.framesEncoded; out.sent += item.bytesSent; }
          // The receiving transport also carries the service's RTP probation stream, which decodes no frame: the picture is what decodes.
          if (item.type === 'inbound-rtp' && item.kind === 'video' && item.framesDecoded > 0) { out.decoded += item.framesDecoded; out.received += item.bytesReceived; }
        });
      }
      return out;
    },
  };
</script>`;

async function main() {
  const started = Date.now();
  const report = (reason) => {
    const failed = results.filter((one) => !one.ok).length;
    console.log(`${reason}${results.length - failed}/${results.length} facts hold, ${Date.now() - started} ms, electron ${process.versions.electron}, chrome ${process.versions.chrome}, service ${serverUrl}`);
    return failed === 0 ? 0 : 1;
  };
  // The probe never sits: whatever is pending, it ends with a verdict.
  const guard = setTimeout(() => { check(false, 'the probe ended within its time'); app.exit(report('timed out: ')); }, limitMs);

  // The engine is bundled from the sources as they are, with the package's own esbuild.
  const work = mkdtempSync(join(tmpdir(), 'forge-meeting-probe-'));
  try {
    const { build } = createRequire(import.meta.url)('esbuild');
    writeFileSync(join(work, 'entry.ts'), [
      `export { createMeetingEngine } from ${JSON.stringify(join(packageRoot, 'src', 'client', 'room.ts'))};`,
      `export { connectSocket, createMediasoupDevice } from ${JSON.stringify(join(packageRoot, 'src', 'client', 'adapters.ts'))};`,
      '',
    ].join('\n'));
    await build({
      entryPoints: [join(work, 'entry.ts')], outfile: join(work, 'engine.js'),
      bundle: true, format: 'iife', platform: 'browser', target: 'es2022', globalName: 'MeetingProbe',
      define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'silent',
    });
    const html = page();
    const script = readFileSync(join(work, 'engine.js'));
    const site = createServer((request, response) => {
      if (request.url === '/engine.js') { response.writeHead(200, { 'content-type': 'text/javascript' }); response.end(script); return; }
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); response.end(html);
    });
    await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${site.address().port}/`;

    // The pages are shown off the screens: a hidden page defers what a visible one does at once.
    const open = async (name) => {
      const window = new BrowserWindow({
        width: 640, height: 480, x: -4000, y: -4000, show: true, focusable: false, skipTaskbar: true, title: name,
        webPreferences: { backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required', sandbox: true, contextIsolation: true, nodeIntegration: false },
      });
      await window.loadURL(origin);
      const ready = await window.webContents.executeJavaScript('typeof MeetingProbe.createMeetingEngine', false);
      if (ready !== 'function') throw new Error(`page ${name} did not load the engine`);
      return window;
    };
    // A snippet is the body of an async function; its last expression is its value.
    const run = (window, body) => window.webContents.executeJavaScript(`(async () => { ${body} })()`, true);

    const A = await open('A');
    const B = await open('B');
    try {
      // A starts a meeting.
      const a = await run(A, `__probe.make('甲'); await __engine.start('探针会议'); return __probe.snap()`);
      check(a.phase === 'in-meeting' && a.media === true && /^[A-Z0-9]{3}-[A-Z0-9]{3}-[A-Z0-9]{3}$/u.test(a.roomId ?? ''), 'A starts a meeting and its media is ready', JSON.stringify(a));
      check(a.participants?.length === 1 && a.participants[0].id === a.me && a.participants[0].name === '甲', 'A is the first participant, under its socket id and its name', JSON.stringify(a.participants));
      check(a.title === '探针会议', 'the topic A gave is the title of the meeting', String(a.title));
      const roomId = a.roomId;

      // B joins by the invite link.
      const link = await run(A, `return __engine.inviteLink()`);
      check(link === `${serverUrl}/?roomId=${roomId}`, 'the invite link is the service page with the code', String(link));
      const b = await run(B, `__probe.make('乙'); await __engine.join(${JSON.stringify(link)}); return __probe.snap()`);
      check(b.phase === 'in-meeting' && b.media === true && b.roomId === roomId, 'B joins by the invite link and its media is ready', JSON.stringify(b));
      const seen = await run(A, `return __probe.until((s) => s.participants.length === 2, 5000)`);
      check(seen === true && b.title === a.title, 'A lists both participants, and B reads the title the room was created with', JSON.stringify({ seen, title: b.title }));

      // A shares; B's page receives the picture and decodes it.
      const shared = await run(A, `await __engine.share(); return __probe.snap()`);
      check(shared.localSharing === true, 'A shares', JSON.stringify(shared));
      const arrived = await run(B, `return __probe.until(() => __probe.hasPicture() && __engine.getSnapshot().sharer !== null, 8000)`);
      const picture = await run(B, `return __probe.play(10000)`);
      check(arrived === true && picture?.width > 0 && picture.frames > 0 && picture.muted === false, 'B receives the picture A shares, and it decodes', JSON.stringify({ arrived, picture }));
      const sharer = await run(B, `return __engine.getSnapshot().sharer?.name`);
      check(sharer === '甲', 'B is told that A is the one sharing', String(sharer));
      const forward = { ofA: await run(A, `return __probe.media()`), ofB: await run(B, `return __probe.media()`) };
      check(forward.ofA.encoded > 0 && forward.ofB.decoded > 0 && forward.ofB.pairs.includes('succeeded'), 'the picture crosses the service: frames leave A, frames are decoded at B, ICE has succeeded', JSON.stringify(forward));

      // While A shares, B cannot.
      const busy = await run(B, `await __engine.share(); return __engine.getSnapshot()`);
      check(busy.localSharing === false && busy.notice?.code === 'MEETING_SHARE_BUSY' && busy.notice.params?.name === '甲', 'B cannot share while A shares, and is told who is', JSON.stringify(busy.notice));

      // A stops; B's picture goes.
      const stopped = await run(A, `await __engine.stopShare(); return __engine.getSnapshot()`);
      check(stopped.localSharing === false, 'A stops sharing');
      const gone = await run(B, `return __probe.until(() => !__probe.hasPicture() && __engine.getSnapshot().sharer === null, 8000)`);
      check(gone === true, 'B\'s picture of A is gone once A stops');

      // B shares; A's page receives it.
      await run(B, `await __engine.share(); return __engine.getSnapshot()`);
      const arrived2 = await run(A, `return __probe.until(() => __probe.hasPicture() && __engine.getSnapshot().sharer !== null, 8000)`);
      const picture2 = await run(A, `return __probe.play(10000)`);
      check(arrived2 === true && picture2?.width > 0 && picture2.frames > 0, 'A receives the picture B shares, and it decodes', JSON.stringify({ arrived2, picture2 }));
      const back = { ofA: await run(A, `return __probe.media()`) };
      check(back.ofA.decoded > 0, 'the picture crosses the service the other way: frames are decoded at A', JSON.stringify(back));

      // The system's own stop ends the track of the capture. A plain stop() raises no `ended`
      // by the standard, so the event the system raises is raised here.
      const ended = await run(B, `{ const track = __engine.localStream().getVideoTracks()[0]; track.stop(); track.dispatchEvent(new Event('ended')); } return __probe.until((s) => s.localSharing === false, 5000)`);
      const notice = await run(B, `return __engine.getSnapshot().notice?.code`);
      check(ended === true && notice === 'MEETING_SHARE_ENDED', 'a capture the system ends ends the share, and the share is said to be over', String(notice));
      const gone2 = await run(A, `return __probe.until(() => !__probe.hasPicture(), 8000)`);
      check(gone2 === true, 'A\'s picture of B is gone once her share ends');

      // B leaves; A is told.
      const left = await run(B, `await __engine.leave(); return __probe.snap()`);
      check(left.phase === 'lobby' && left.roomId === null && left.participants?.length === 0, 'B is back in the lobby with nothing kept', JSON.stringify(left));
      const alone = await run(A, `return __probe.until((s) => s.participants.length === 1, 8000)`);
      check(alone === true, 'A lists one participant once B leaves');

      // B joins again and its page disappears without leaving: the service drops it, and A is told.
      await run(B, `await __engine.join(${JSON.stringify(roomId)}); return __probe.snap()`);
      const again = await run(A, `return __probe.until((s) => s.participants.length === 2, 8000)`);
      B.webContents.reload();
      const dropped = again === true && await run(A, `return __probe.until((s) => s.participants.length === 1, 10000)`);
      check(dropped === true, 'a page that disappears without leaving is dropped by the service, and A is told');

      // A leaves; a code that is not one is said before anything is asked.
      const aLeft = await run(A, `await __engine.leave(); return __probe.snap()`);
      check(aLeft.phase === 'lobby' && aLeft.participants?.length === 0 && aLeft.media === false, 'A is back in the lobby with nothing kept', JSON.stringify(aLeft));
      await run(A, `await __engine.join('not-a-code'); return __probe.snap()`);
      const refused = await run(A, `return __engine.getSnapshot()`);
      check(refused.phase === 'lobby' && refused.notice?.code === 'MEETING_BAD_INPUT', 'a code that is not one is said before anything is asked', JSON.stringify(refused.notice));
    } finally {
      site.close();
      A.destroy(); B.destroy();
    }
  } catch (error) {
    check(false, 'the probe itself ran to its end', String(error?.stack ?? error).slice(0, 600));
  } finally {
    rmSync(work, { recursive: true, force: true });
    clearTimeout(guard);
    app.exit(report(''));
  }
}

app.whenReady().then(main).catch((error) => { stop(String(error?.stack ?? error)); });
