# Cámara — web para ver y controlar tu cámara (Ajhua/Dahua)

Web para ver tu cámara desde **cualquier lugar**, con un panel oculto (solo para
ti) que permite **congelar el cuadro**, **grabar** y **mover la cámara (PTZ)**.

Todo corre en **una PC que esté en tu casa, en el WiFi de la cámara** ("Esmeralda"),
y sale a internet por un **túnel** (ngrok). No hace falta abrir puertos en el
router (por eso funciona aunque tu internet use CGNAT).

## Configurar ngrok (una sola vez, para la URL fija)

1. Crea una cuenta gratis en https://ngrok.com (con tu correo).
2. Copia tu token: https://dashboard.ngrok.com/get-started/your-authtoken
3. Reserva tu dominio gratis: en el panel, **Domains → New Domain**. Te da algo
   como `tu-nombre.ngrok-free.app`. Cópialo.
4. En la PC de casa, edita `config.json` y pon los dos datos:
   ```json
   "tunnel": "ngrok",
   "ngrok": {
     "authtoken": "PEGA_AQUI_TU_TOKEN",
     "domain": "tu-nombre.ngrok-free.app"
   }
   ```
5. Reinicia `INICIAR.bat`. A partir de ahí tu enlace es **siempre el mismo**:
   - Para los demás: `https://tu-nombre.ngrok-free.app/`
   - Para ti: `https://tu-nombre.ngrok-free.app/?k=hXzVIdmL1NfN`

> Si dejas `"domain": ""`, ngrok igual funciona pero te dará una URL distinta
> cada vez. Con el dominio reservado, la URL no cambia nunca.

## Qué hace falta en la PC de casa

Solo **Node.js** instalado una vez: https://nodejs.org (versión LTS, "Next" →
"Next" → instalar). **ffmpeg y el túnel ya vienen incluidos** en la carpeta `bin/`.

## Cómo usarla (en la PC de casa)

1. Instala **Node.js** (https://nodejs.org) y **Git** (https://git-scm.com), una vez.
2. Descarga el proyecto desde GitHub:
   ```
   git clone https://github.com/TU-USUARIO/camara.git
   cd camara
   ```
   (Para recibir mejoras después: `git pull` dentro de la carpeta.)
3. Doble clic en **`instalar.bat`** (solo la primera vez). Baja ffmpeg, ngrok y
   cloudflared, y crea tu `config.json`. (Puedes volver a ejecutarlo cuando
   quieras: no re-descarga lo que ya está.)
4. Conecta esa PC al **WiFi de la cámara**.
5. Doble clic en **`INICIAR.bat`**. Deja la ventana abierta.
En la ventana aparecerá el enlace del túnel, algo como:
   ```
   ======== TUNEL LISTO (conexion confirmada) ========
     Para los demas (solo miran): https://tu-nombre.ngrok-free.app/
     Para ti (panel):             https://tu-nombre.ngrok-free.app/?k=hXzVIdmL1NfN
   ====================================================
   ```
Comparte **solo** el primer enlace (sin `?k=...`). El segundo es tuyo: abre el
panel con los controles.

> Con un dominio ngrok reservado, el enlace **no cambia**. El archivo
> `tunnel-url.txt` guarda siempre el último por si acaso.

## Congelar cuadro

En el panel, "Congelar cuadro" toma el fotograma **exacto** que estás viendo y lo
deja fijo para todos los que miran, hasta que aprietes "Quitar congelado".

## Conectar la cámara real

De fábrica está en **modo de prueba** (muestra un patrón, no la cámara). Para
usar la cámara real, edita `config.json` en la PC de casa:

```json
"testMode": false,
"camera": {
  "ip": "192.168.0.XXX",          // la IP de la cámara en tu red
  "user": "admin",
  "pass": "TU_CLAVE",
  "rtspPath": "/cam/realmonitor?channel=1&subtype=0",
  "httpPort": 80
}
```

Para saber la IP de la cámara: en la app de escaneo (Fing) es uno de los
"Genérico"; o pruébalo abriendo `http://192.168.0.XXX` (la cámara muestra login).
Reinicia `INICIAR.bat` y ya verás la cámara real. El PTZ usa el CGI de Dahua.

## Estructura

```
camara/
  INICIAR.bat      Arranca todo (servidor + feeder + túnel). Doble clic.
  server.js        Servidor web + API (Node). Sirve la web y el video HLS.
  feeder/feeder.js Mantiene ffmpeg: cámara -> HLS. Cambia a cuadro congelado.
  config.json      Config (secreto, datos de la cámara). NO se sirve por web.
  state.json       Estado: modo (live/freeze) y grabación.
  assets/          app.css, app.js (reproductor + panel).
  bin/             ffmpeg.exe, ngrok.exe y cloudflared.exe (los baja instalar.bat).
  stream/          Video HLS (se regenera solo).
  fill/freeze.jpg  El último cuadro congelado.
  recordings/      Grabaciones (mp4).
```

## Notas

- Mientras la ventana de `INICIAR.bat` esté abierta y la PC encendida, funciona.
- La IP pública de tu casa tiene CGNAT: por eso **no** se abren puertos; el túnel
  (conexión de salida) es lo que lo hace posible.
- Pendiente/ideas: pantalla para ver y descargar grabaciones; audio de la cámara.
