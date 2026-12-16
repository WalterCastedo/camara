/* Feeder de video para "Camara".
 * Mantiene ffmpeg transmitiendo a HLS (carpeta stream/) para que el navegador
 * lo reproduzca. Lee state.json cada segundo: si el modo cambia entre
 * "live" (camara) y "fill" (video de relleno), reinicia ffmpeg con la
 * fuente correcta, de modo que el cambio afecta a TODOS los que miran.
 *
 * Uso:  node feeder/feeder.js        (desde C:\laragon\www\camara)
 */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const CONFIG = path.join(ROOT, 'config.json');
const STATE = path.join(ROOT, 'state.json');

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { return fallback; }
}

const cfg = readJson(CONFIG, {});

function resolveBin(val, fallback) {
  if (!val || val === fallback) {
    const bundled = path.join(ROOT, 'bin', fallback + (process.platform === 'win32' ? '.exe' : ''));
    return fs.existsSync(bundled) ? bundled : fallback;
  }
  if (!path.isAbsolute(val) && (val.includes('/') || val.includes('\\'))) return path.join(ROOT, val);
  return val;
}
const ffmpeg = resolveBin(cfg.ffmpeg, 'ffmpeg');
const hlsDir = path.join(ROOT, cfg.hlsDir || 'stream');
const hlsName = cfg.hlsName || 'live.m3u8';
const fillPath = path.join(ROOT, cfg.fill || 'fill/relleno.mp4');
const recordDir = path.join(ROOT, cfg.recordDir || 'recordings');

if (!fs.existsSync(hlsDir)) fs.mkdirSync(hlsDir, { recursive: true });
if (!fs.existsSync(recordDir)) fs.mkdirSync(recordDir, { recursive: true });

// Franja con reloj en vivo: tapa la fecha/hora que la camara "quema" en la
// imagen y muestra la hora real del PC, que sigue corriendo aunque este
// congelado. Asi el espectador nunca nota el congelado.
// Resolucion y bitrate de salida. Escalar a 720p + limitar bitrate baja MUCHO
// el ancho de banda (clave para que no se cuelgue por la subida de internet) y
// la carga de CPU. cfg.scale: altura de salida (0 = nativa). cfg.videoBitrate:
// tope de bitrate, ej "1200k" (vacio = sin tope).
const OUTH = (cfg.scale !== undefined) ? cfg.scale : 720;
const BITRATE = (cfg.videoBitrate !== undefined) ? cfg.videoBitrate : '1200k';

function doubleRate(s) {
  const m = /^(\d+)(k|M)?$/i.exec(String(s || ''));
  return m ? (parseInt(m[1], 10) * 2) + (m[2] || '') : s;
}

function buildOverlayVf() {
  const ov = cfg.overlay || {};
  if (ov.enabled === false) return null;
  // Caja opaca pegada arriba a la derecha, justo encima del timestamp que la
  // camara "quema" en la imagen. Dentro va la hora real del PC corriendo, con el
  // mismo formato (AAAA-MM-DD HH:MM:SS). Al congelar, la hora sigue avanzando, asi
  // el espectador no nota el corte. Los valores estan pensados para 2304x1296 y
  // se reescalan solos a la resolucion de salida (OUTH) para seguir calzando.
  const r = OUTH ? OUTH / (ov.baseHeight || 1296) : 1;
  const W = Math.round((ov.width || 640) * r);   // ancho de la caja (pega al borde derecho)
  const H = Math.round((ov.height || 96) * r);   // alto de la caja
  const fs = Math.round((ov.fontSize || 48) * r);
  const mr = Math.round((ov.marginRight != null ? ov.marginRight : 150) * r); // texto al borde derecho
  const mt = Math.round((ov.marginTop != null ? ov.marginTop : 34) * r);      // caja al borde superior
  const box = ov.boxColor || 'black';                        // opaca para tapar del todo
  const col = ov.textColor || 'white';
  const font = ov.fontFile || 'C\\:/Windows/Fonts/arial.ttf';
  const fmt = ov.format || '%Y-%m-%d %T';                    // %T = HH:MM:SS
  const textY = mt + Math.round((H - fs) / 2);
  const timeExpr = `%{localtime\\:${fmt}}`;
  // La caja arranca en iw-W y llega hasta el borde (iw): asi nunca asoma el
  // timestamp de la camara por la derecha. El texto se alinea a la derecha.
  return `drawbox=x=iw-${W}:y=${mt}:w=${W}:h=${H}:color=${box}:t=fill,` +
         `drawtext=fontfile='${font}':text='${timeExpr}':fontcolor=${col}:fontsize=${fs}:x=W-tw-${mr}:y=${textY}`;
}
// El escalado va ANTES del reloj, para que el reloj se dibuje sobre el cuadro ya
// reducido (sus px calzan con la resolucion de salida). in_range=out_range evita
// que swscale remapee los niveles (eso oscurecia un poco la imagen al escalar).
const SRANGE = cfg.scaleRange || 'full';
const SCALE_F = OUTH ? `scale=-2:${OUTH}:in_range=${SRANGE}:out_range=${SRANGE}` : null;
const VF = [SCALE_F, buildOverlayVf()].filter(Boolean).join(',');

// Fuente de video segun el modo.
function inputArgs(mode) {
  const cam = cfg.camera || {};
  const rtsp = cam.rtsp || (cam.ip && cam.user
    ? `rtsp://${cam.user}:${cam.pass}@${cam.ip}:554${cam.rtspPath || '/cam/realmonitor?channel=1&subtype=0'}`
    : '');

  if (mode === 'freeze') {
    // Cuadro congelado: la imagen capturada, en bucle.
    const img = path.join(ROOT, 'fill', 'freeze.jpg');
    if (fs.existsSync(img)) {
      // -re: lee la imagen a tiempo real (15 fps). Sin esto, ffmpeg codifica el
      // cuadro fijo a toda velocidad y genera decenas de segmentos/segundo, lo
      // que hace que el reproductor reconecte sin parar.
      return ['-loop', '1', '-framerate', '15', '-re', '-i', img];
    }
    return ['-re', '-f', 'lavfi', '-i', 'color=c=black:size=1280x720:rate=15'];
  }

  if (mode === 'fill') {
    if (fs.existsSync(fillPath)) {
      return ['-stream_loop', '-1', '-re', '-i', fillPath];
    }
    // Sin clip de relleno: barras estaticas como marcador de posicion.
    return ['-re', '-f', 'lavfi', '-i', 'smptebars=size=1280x720:rate=15'];
  }

  // modo "live"
  if (!cfg.testMode && rtsp) {
    return ['-rtsp_transport', 'tcp', '-i', rtsp];
  }
  // Modo de prueba: "camara falsa" con movimiento para distinguirla del relleno.
  return ['-re', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=15'];
}

function outputArgs() {
  const args = ['-an'];
  if (VF) args.push('-vf', VF);
  args.push(
    '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency',
    '-profile:v', 'baseline', '-pix_fmt', 'yuv420p'
  );
  if (BITRATE) args.push('-b:v', BITRATE, '-maxrate', BITRATE, '-bufsize', doubleRate(BITRATE));
  args.push(
    '-g', '15', '-sc_threshold', '0',
    '-f', 'hls', '-hls_time', '1', '-hls_list_size', '6',
    '-hls_flags', 'delete_segments+append_list+omit_endlist',
    '-hls_segment_type', 'mpegts',
    '-hls_segment_filename', path.join(hlsDir, 'seg_%d.ts'),
    path.join(hlsDir, hlsName)
  );
  return args;
}

let proc = null;
let currentMode = null;
let stopping = false;

function startFfmpeg(mode) {
  const args = ['-hide_banner', '-loglevel', 'warning', '-y', ...inputArgs(mode), ...outputArgs()];
  console.log(`[feeder] arrancando ffmpeg modo="${mode}"`);
  proc = spawn(ffmpeg, args, { cwd: ROOT });
  currentMode = mode;
  proc.stderr.on('data', d => process.stderr.write('[ffmpeg] ' + d));
  proc.on('exit', (code, sig) => {
    console.log(`[feeder] ffmpeg termino (code=${code} sig=${sig})`);
    proc = null;
    if (!stopping) setTimeout(() => startFfmpeg(currentModeWanted()), 1200);
  });
}

function normMode(m) {
  return (m === 'fill' || m === 'freeze') ? m : 'live';
}

function currentModeWanted() {
  return normMode(readJson(STATE, { mode: 'live' }).mode);
}

function restart(mode) {
  if (proc) { stopping = true; proc.kill('SIGKILL'); }
  setTimeout(() => { stopping = false; startFfmpeg(mode); }, 120);
}

// Limpia segmentos viejos al arrancar.
try {
  for (const f of fs.readdirSync(hlsDir)) {
    if (f.endsWith('.ts') || f.endsWith('.m3u8')) fs.unlinkSync(path.join(hlsDir, f));
  }
} catch (e) {}

startFfmpeg(currentModeWanted());

// ----- Grabacion (segundo ffmpeg que lee el HLS publicado) -----
let recProc = null;

function startRecording() {
  if (recProc) return;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const out = path.join(recordDir, `rec_${stamp}.mp4`);
  const m3u8 = path.join(hlsDir, hlsName);
  console.log(`[feeder] grabando -> ${out}`);
  recProc = spawn(ffmpeg, [
    '-hide_banner', '-loglevel', 'warning', '-y',
    '-live_start_index', '-1', '-i', m3u8,
    '-c', 'copy', '-movflags', '+faststart', out,
  ], { cwd: ROOT });
  recProc.on('exit', () => { recProc = null; });
}

function stopRecording() {
  if (!recProc) return;
  console.log('[feeder] deteniendo grabacion');
  try { recProc.kill('SIGINT'); } catch (e) {}
  setTimeout(() => { if (recProc) { try { recProc.kill('SIGKILL'); } catch (e) {} } }, 2000);
}

// Vigila cambios de modo y de grabacion.
setInterval(() => {
  const st = readJson(STATE, { mode: 'live', recording: false });
  const wanted = normMode(st.mode);
  if (wanted !== currentMode && !stopping) {
    console.log(`[feeder] cambio de modo: ${currentMode} -> ${wanted}`);
    restart(wanted);
  }
  if (st.recording && !recProc) startRecording();
  if (!st.recording && recProc) stopRecording();
}, 350);

process.on('SIGINT', () => {
  stopping = true;
  if (recProc) { try { recProc.kill('SIGKILL'); } catch (e) {} }
  if (proc) proc.kill('SIGKILL');
  process.exit(0);
});
