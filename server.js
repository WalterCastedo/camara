/* Servidor todo-en-uno de "Camara" (sin Apache ni PHP).
 * - Sirve la web (viewer / panel admin) y los archivos de video HLS.
 * - API: estado, congelar cuadro, PTZ.
 * - Arranca el feeder (ffmpeg) y, si se pide, el tunel de Cloudflare.
 * Uso:  node server.js    (en la PC de casa, en el WiFi de la camara)
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { URL } = require('url');

const ROOT = __dirname;
const CONFIG = path.join(ROOT, 'config.json');
const STATE = path.join(ROOT, 'state.json');

function readJson(f, fb) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return fb; } }
const cfg = readJson(CONFIG, {});
const PORT = cfg.port || 8080;
const SECRET = String(cfg.secret || '');
const HLS = (cfg.hlsDir || 'stream') + '/' + (cfg.hlsName || 'live.m3u8');

function resolveBin(val, fallback) {
  if (!val || val === fallback) {
    const bundled = path.join(ROOT, 'bin', fallback + (process.platform === 'win32' ? '.exe' : ''));
    return fs.existsSync(bundled) ? bundled : fallback;
  }
  if (!path.isAbsolute(val) && (val.includes('/') || val.includes('\\'))) return path.join(ROOT, val);
  return val;
}
const FFMPEG = resolveBin(cfg.ffmpeg, 'ffmpeg');
const CLOUDFLARED = resolveBin(cfg.cloudflared, 'cloudflared');
const NGROK = resolveBin(cfg.ngrokBin, 'ngrok');
// Tailscale no se empaqueta en bin/: se instala aparte (tailscale.com/download).
const TAILSCALE = (function () {
  if (cfg.tailscaleBin) return cfg.tailscaleBin;
  const p = 'C:\\Program Files\\Tailscale\\tailscale.exe';
  return fs.existsSync(p) ? p : 'tailscale';
})();

// ---------- helpers ----------
function stateRead() {
  const s = readJson(STATE, null);
  return s && typeof s === 'object' ? s : { mode: 'live', recording: false, updated: 0 };
}
function stateWrite(s) { s.updated = Math.floor(Date.now() / 1000); fs.writeFileSync(STATE, JSON.stringify(s, null, 2)); }

function hasSecret(reqUrl, req) {
  if (!SECRET) return false;
  const k = reqUrl.searchParams.get('k') || req.headers['x-cam-key'] || '';
  return k.length === SECRET.length && timingEqual(k, SECRET);
}
function timingEqual(a, b) { if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; }

function sendJson(res, obj, code) { const b = Buffer.from(JSON.stringify(obj)); res.writeHead(code || 200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(b); }

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.m3u8': 'application/vnd.apple.mpegurl', '.ts': 'video/mp2t', '.jpg': 'image/jpeg', '.png': 'image/png', '.ico': 'image/x-icon' };

function serveStatic(res, baseDir, rel) {
  // Evita salir de la carpeta permitida.
  const full = path.join(baseDir, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!full.startsWith(baseDir)) { res.writeHead(403); return res.end('no'); }
  fs.readFile(full, (err, data) => {
    if (err) { res.writeHead(404); return res.end('no encontrado'); }
    const ext = path.extname(full).toLowerCase();
    const h = { 'Content-Type': MIME[ext] || 'application/octet-stream' };
    if (['.m3u8','.ts','.js','.css','.html'].includes(ext)) h['Cache-Control'] = 'no-store';
    res.writeHead(200, h); res.end(data);
  });
}

function readBody(req, cb, limit) {
  const chunks = []; let n = 0; limit = limit || 8 * 1024 * 1024;
  req.on('data', c => { n += c.length; if (n <= limit) chunks.push(c); });
  req.on('end', () => cb(Buffer.concat(chunks)));
}

// ---------- rutas ----------
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://localhost');
  const p = u.pathname;

  // Pagina principal (viewer / admin segun ?k)
  if (p === '/' || p === '/index.html') {
    const admin = hasSecret(u, req);
    const camCfg = { admin, key: admin ? (u.searchParams.get('k') || '') : '', hls: HLS };
    fs.readFile(path.join(ROOT, 'index.html'), 'utf8', (err, html) => {
      if (err) { res.writeHead(500); return res.end('falta index.html'); }
      html = html.replace('__CAM_CONFIG__', JSON.stringify(camCfg));
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(html);
    });
    return;
  }

  if (p.startsWith('/assets/')) return serveStatic(res, path.join(ROOT, 'assets'), p.slice('/assets/'.length));
  if (p.startsWith('/stream/')) return serveStatic(res, path.join(ROOT, cfg.hlsDir || 'stream'), p.slice('/stream/'.length));

  // --- API ---
  if (p === '/api/state') {
    if (req.method === 'POST') {
      if (!hasSecret(u, req)) return sendJson(res, { error: 'no autorizado' }, 403);
      return readBody(req, (buf) => {
        const body = new URLSearchParams(buf.toString('utf8'));
        const s = stateRead();
        const mode = body.get('mode') || u.searchParams.get('mode');
        if (mode === 'live' || mode === 'fill' || mode === 'freeze') s.mode = mode;
        const rec = body.get('record') ?? u.searchParams.get('record');
        if (rec !== null && rec !== undefined) s.recording = (rec === '1' || rec === 'true');
        stateWrite(s);
        sendJson(res, { ok: true, mode: s.mode, recording: !!s.recording });
      });
    }
    const s = stateRead();
    return sendJson(res, { mode: s.mode || 'live', recording: !!s.recording });
  }

  if (p === '/api/freeze' && req.method === 'POST') {
    if (!hasSecret(u, req)) return sendJson(res, { error: 'no autorizado' }, 403);
    return readBody(req, (buf) => {
      const dest = path.join(ROOT, 'fill', 'freeze.jpg');
      const isJpeg = buf.length > 1000 && buf[0] === 0xff && buf[1] === 0xd8;
      const finish = () => { const s = stateRead(); s.mode = 'freeze'; stateWrite(s); sendJson(res, { ok: true, mode: 'freeze', recording: !!s.recording }); };
      if (isJpeg) { fs.writeFileSync(dest, buf); return finish(); }
      // Respaldo: capturar un cuadro del HLS con ffmpeg.
      const m3u8 = path.join(ROOT, HLS);
      if (!fs.existsSync(m3u8)) return sendJson(res, { ok: false, error: 'sin stream' }, 500);
      execFile(FFMPEG, ['-y', '-loglevel', 'error', '-i', m3u8, '-frames:v', '1', '-q:v', '3', dest], { timeout: 8000 }, (err) => {
        if (err || !fs.existsSync(dest)) return sendJson(res, { ok: false, error: 'no se pudo capturar' }, 500);
        finish();
      });
    });
  }

  if (p === '/api/ptz') {
    if (!hasSecret(u, req)) return sendJson(res, { error: 'no autorizado' }, 403);
    const allowed = ['Up', 'Down', 'Left', 'Right', 'LeftUp', 'RightUp', 'LeftDown', 'RightDown', 'ZoomTele', 'ZoomWide'];
    const code = u.searchParams.get('code') || '';
    const action = u.searchParams.get('action') === 'stop' ? 'stop' : 'start';
    if (!allowed.includes(code)) return sendJson(res, { error: 'code invalido' }, 400);
    const cam = cfg.camera || {};
    const speed = Math.max(1, Math.min(8, parseInt(u.searchParams.get('speed') || '4', 10)));
    if (cfg.testMode || !cam.ip) return sendJson(res, { ok: true, test: true, code, action });
    const host = cam.httpHost || (cam.ip + (cam.httpPort && cam.httpPort !== 80 ? ':' + cam.httpPort : ''));
    const url = `http://${host}/cgi-bin/ptz.cgi?action=${action}&channel=0&code=${code}&arg1=0&arg2=${speed}&arg3=0`;
    execFile('curl', ['-s', '--digest', '-u', `${cam.user}:${cam.pass}`, '--max-time', '5', url], { timeout: 7000 }, (err, stdout) => {
      if (err) return sendJson(res, { ok: false, error: String(err.message || err) });
      sendJson(res, { ok: true, resp: String(stdout || '').trim() });
    });
    return;
  }

  res.writeHead(404); res.end('no encontrado');
});

// ---------- procesos hijos: feeder + tunel ----------
let feeder = null, tunnel = null;
function startFeeder() {
  feeder = spawn(process.execPath, [path.join(ROOT, 'feeder', 'feeder.js')], { cwd: ROOT });
  feeder.stdout.on('data', d => process.stdout.write(d));
  feeder.stderr.on('data', d => process.stderr.write(d));
  feeder.on('exit', () => { feeder = null; setTimeout(startFeeder, 1500); });
}

function announceUrl(url) {
  url = url.replace(/\/+$/, '');
  fs.writeFileSync(path.join(ROOT, 'tunnel-url.txt'), url + '\n');
  console.log('\n================ TUNEL LISTO (conexion confirmada) ================');
  console.log('  Para los demas (solo miran): ' + url + '/');
  console.log('  Para ti (panel):             ' + url + '/?k=' + SECRET);
  console.log('===================================================================\n');
}

// Que proveedor de tunel usar segun config.json ("tunnel"):
//   "tailscale"   -> Tailscale Funnel (recomendado para video: URL fija, gratis,
//                    sin el tope chico de datos de ngrok)
//   "ngrok"       -> ngrok (URL fija por 443/TCP, pero solo 1 GB/mes gratis)
//   "cloudflare"  -> Cloudflare quick tunnel (o true, por compatibilidad)
//   false         -> sin tunel (solo local)
function tunnelProvider() {
  if (!cfg.tunnel || process.env.CAM_NO_TUNNEL) return null;
  if (cfg.tunnel === 'tailscale') return 'tailscale';
  if (cfg.tunnel === 'ngrok') return 'ngrok';
  if (cfg.tunnel === 'cloudflare' || cfg.tunnel === true) return 'cloudflare';
  return null;
}

function startTunnel() {
  const prov = tunnelProvider();
  if (prov === 'tailscale') return startTailscale();
  if (prov === 'ngrok') return startNgrok();
  if (prov === 'cloudflare') return startCloudflare();
}

function startTailscale() {
  console.log('[tunel] iniciando Tailscale Funnel...');
  tunnel = spawn(TAILSCALE, ['funnel', String(PORT)], { cwd: ROOT });
  let announced = false;
  const onData = d => {
    const t = d.toString();
    process.stdout.write('[tailscale] ' + t);
    const m = t.match(/https:\/\/[^\s/]+\.ts\.net/);
    if (!announced && m) { announced = true; announceUrl(m[0]); }
  };
  tunnel.stdout.on('data', onData);
  tunnel.stderr.on('data', onData);
  tunnel.on('exit', () => {
    tunnel = null;
    if (!announced) {
      console.log('\n[tailscale] No se pudo iniciar el Funnel. Revisa que:');
      console.log('  1) Tailscale este instalado y con sesion iniciada (abre la app o: tailscale up).');
      console.log('  2) Funnel este activado para este equipo en el panel (https://login.tailscale.com/admin/).');
      console.log('  Guia: https://tailscale.com/kb/1223/funnel\n');
    }
  });
}

function startNgrok() {
  const ng = cfg.ngrok || {};
  if (!ng.authtoken) {
    console.log('\n[ngrok] FALTA tu token. Edita config.json -> "ngrok": { "authtoken": "..." }');
    console.log('[ngrok] Sacalo gratis en https://dashboard.ngrok.com/get-started/your-authtoken\n');
  }
  const args = ['http', String(PORT), '--log', 'stdout', '--log-format', 'logfmt'];
  if (ng.domain) args.push('--domain', String(ng.domain).replace(/^https?:\/\//, '').replace(/\/+$/, ''));
  const env = Object.assign({}, process.env);
  if (ng.authtoken) env.NGROK_AUTHTOKEN = ng.authtoken;
  console.log('[tunel] iniciando ngrok...');
  tunnel = spawn(NGROK, args, { cwd: ROOT, env });
  let announced = false;
  const onData = d => {
    const t = d.toString();
    process.stdout.write('[ngrok] ' + t);
    const m = t.match(/url=(https:\/\/[^\s"]+\.ngrok[^\s"]*)/);
    if (!announced && m) { announced = true; announceUrl(m[1]); }
  };
  tunnel.stdout.on('data', onData);
  tunnel.stderr.on('data', onData);
  tunnel.on('exit', () => { tunnel = null; });
}

function startCloudflare() {
  console.log('[tunel] iniciando Cloudflare...');
  // --protocol http2: evita QUIC (UDP), que muchas redes domesticas bloquean y
  // deja el tunel "registrado a medias" (imprime URL pero el DNS nunca resuelve).
  const proto = cfg.tunnelProtocol || 'http2';
  tunnel = spawn(CLOUDFLARED, ['tunnel', '--no-autoupdate', '--protocol', proto, '--url', `http://localhost:${PORT}`], { cwd: ROOT });
  let pendingUrl = '';
  let announced = false;
  const onData = d => {
    const t = d.toString();
    const m = t.match(/https:\/\/[-a-z0-9]+\.trycloudflare\.com/);
    if (m) pendingUrl = m[0];
    // Solo anunciamos cuando cloudflared confirma el registro (antes el DNS no existe).
    if (!announced && pendingUrl && /Registered tunnel connection/i.test(t)) {
      announced = true;
      announceUrl(pendingUrl);
    }
  };
  tunnel.stdout.on('data', onData);
  tunnel.stderr.on('data', onData);
  tunnel.on('exit', () => { tunnel = null; });
}

server.listen(PORT, () => {
  console.log(`\n[camara] servidor en http://localhost:${PORT}`);
  console.log(`[camara] panel local: http://localhost:${PORT}/?k=${SECRET}`);
  startFeeder();
  startTunnel();
});

process.on('SIGINT', () => {
  if (feeder) try { feeder.kill('SIGKILL'); } catch (e) {}
  if (tunnel) try { tunnel.kill('SIGKILL'); } catch (e) {}
  process.exit(0);
});
