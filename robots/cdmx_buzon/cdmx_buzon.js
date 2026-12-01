// Robot de monitoreo del Buzón Electrónico Laboral del Poder Judicial de la
// Ciudad de México (buzonelectronicolaboral.poderjudicialcdmx.gob.mx:2083).
//
// Complementa (NO reemplaza) al robot viejo de boletín público
// (robots/cdmx/cdmx.js, que se queda intacto) -- este portal es mucho más
// confiable: cada cuenta (correo + contraseña, una por abogado -- cada
// abogado tiene o debe tener la suya, confirmado por el usuario 9 nov 2026)
// ve directo la lista de expedientes donde ese abogado está dado de alta
// como apoderado ("Consulta de expedientes" -> "LISTA DE BUZONES"), con un
// botón "Ver Acuerdos" por expediente que abre la lista completa de
// acuerdos y liga directa para descargar el PDF de cada uno -- sin
// necesidad de "adivinar" si un caso coincide por nombre de las partes,
// como sí hacía que hacer el robot de boletín viejo.
//
// IMPORTANTE -- primera versión, nunca se ha corrido en vivo desde esta
// sesión (sin acceso a internet externo aquí): se construyó viendo
// capturas de pantalla reales del portal (login, lista de buzones, modal
// de acuerdos, PDF de un acuerdo real abierto). Es muy probable que algún
// selector no funcione a la primera -- sobre todo la paginación de "LISTA
// DE BUZONES" (los botones «/‹/›/» son iconos, no texto, así que se
// localizan por posición, lo más frágil de este archivo) y la descarga del
// PDF al darle clic a "Ver acuerdo" (puede abrir pestaña nueva o disparar
// una descarga -- se escuchan los dos casos). Si truena, manda el mensaje
// de error COMPLETO de la terminal y el archivo debug_error_<cuenta>.png
// que se guarda en esta misma carpeta -- con eso se ajusta rápido, no se
// puede adivinar el selector exacto sin eso.
const { chromium } = require('playwright');
const axios = require('axios');
const fs = require('fs');
const path = require('path');
const config = require('./config');

const BASE = 'https://buzonelectronicolaboral.poderjudicialcdmx.gob.mx:2083';
const ESTADO_FILE = path.join(__dirname, 'procesados_cdmx_buzon.json');

function cargarProcesados() {
  try {
    return JSON.parse(fs.readFileSync(ESTADO_FILE, 'utf8'));
  } catch (e) {
    return {};
  }
}
function guardarProcesados(obj) {
  fs.writeFileSync(ESTADO_FILE, JSON.stringify(obj, null, 2));
}

// El Buzón muestra el expediente como "982/2025" tal cual, pero en el
// sistema puede estar capturado con un prefijo propio del despacho (ej.
// "CDMX/CI/163249/2026", "ECA/06571/2026") -- en vez de exigir que el
// formato completo coincida, se compara solo el ÚLTIMO tramo "NNN/AAAA"
// (sin ceros a la izquierda), que es el número real de expediente en
// ambos lados.
function normalizeExp(s) {
  const limpio = (s || '').replace(/\s+/g, '');
  const m = /(\d+)\/(\d{4})(?!.*\d+\/\d{4})/.exec(limpio); // último NNN/AAAA de la cadena
  if (!m) return limpio.toUpperCase();
  return String(parseInt(m[1], 10)) + '/' + m[2];
}

function sanitizarParaArchivo(s) {
  return (s || '').replace(/[\/\\]/g, '-');
}

// Match preciso pedido por el usuario (10 nov 2026): el número de
// expediente solo es único DENTRO de cada tribunal, no en todo CDMX -- dos
// tribunales distintos pueden traer el mismo "982/2025" por coincidencia.
// Por eso no basta con que el número coincida: también se exige que el
// NÚMERO ORDINAL del tribunal coincida (ej. "6" en "6 LABORAL DE ASUNTOS
// INDIVIDUALES DE LA CDMX" del Buzón debe ser el mismo "6"/"Sexto" que el
// Tribunal capturado en el sistema). El usuario se encarga de que todos
// los expedientes tengan Tribunal y número capturados -- si a alguno le
// falta, o el ordinal no coincide, el robot lo omite y lo dice en el log
// (en vez de adivinar o aplicar un match dudoso).
const ORDINALES_TEXTO = {
  PRIMERO: 1, PRIMER: 1, SEGUNDO: 2, TERCERO: 3, TERCER: 3, CUARTO: 4, QUINTO: 5,
  SEXTO: 6, SEPTIMO: 7, SÉPTIMO: 7, OCTAVO: 8, NOVENO: 9, DECIMO: 10, DÉCIMO: 10,
  DECIMOPRIMERO: 11, DECIMOPRIMER: 11, DECIMOSEGUNDO: 12, DECIMOTERCERO: 13, DECIMOTERCER: 13,
  DECIMOCUARTO: 14, DECIMOQUINTO: 15, DECIMOSEXTO: 16, DECIMOSEPTIMO: 17, DECIMOSÉPTIMO: 17,
  DECIMOCTAVO: 18, DECIMONOVENO: 19, VIGESIMO: 20, VIGÉSIMO: 20,
};
function sinAcentos(s) {
  return (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
}
function extraerOrdinal(texto) {
  if (!texto) return null;
  const limpio = sinAcentos(texto).trim();
  const matchNumero = /^(\d+)\b/.exec(limpio);
  if (matchNumero) return parseInt(matchNumero[1], 10);
  for (const palabra of limpio.split(/[^A-ZÑ]+/)) {
    if (ORDINALES_TEXTO[palabra]) return ORDINALES_TEXTO[palabra];
  }
  return null;
}

function pdfEsValido(buf) {
  return !!buf && buf.length > 4 && buf.slice(0, 4).toString('latin1') === '%PDF';
}

async function obtenerExpedientesMonitoreados() {
  const res = await axios.get(`${config.sistema.apiBase}/expedientes_monitorear.php`, {
    headers: { 'X-Robot-Key': config.sistema.robotKey },
  });
  return res.data.data.expedientes;
}

async function obtenerCuentasCdmxBuzon() {
  const res = await axios.get(`${config.sistema.apiBase}/cdmx_buzon_credenciales_listar.php`, {
    headers: { 'X-Robot-Key': config.sistema.robotKey },
  });
  return res.data.data.cuentas;
}

async function subirPdfAlSistema(buffer, expedienteIdSistema, nombreArchivo, categoria = 'acuerdo') {
  try {
    const res = await axios.post(`${config.sistema.apiBase}/documentos_subir_robot.php`, {
      expediente_id: expedienteIdSistema,
      nombre_archivo: nombreArchivo,
      contenido_base64: buffer.toString('base64'),
      categoria,
    }, { headers: { 'X-Robot-Key': config.sistema.robotKey } });
    return res.data.data.id;
  } catch (e) {
    console.log(`      (no se pudo subir el PDF al sistema: ${e.message})`);
    return null;
  }
}

async function reportarAviso(expedienteId, resumen, fecha, documentoId) {
  await axios.post(`${config.sistema.apiBase}/avisos_ingest.php`, {
    expediente_id: expedienteId,
    fuente: 'cdmx_local',
    resumen,
    fecha_publicacion: fecha,
    documento_id: documentoId || undefined,
  }, { headers: { 'X-Robot-Key': config.sistema.robotKey } });
}

// (28 nov 2026) Avisos que este robot reportó alguna vez SIN PDF, según la
// BASE (no según procesados_cdmx_buzon.json, que solo recuerda los fallos
// posteriores al 24-nov). Mapa: acuerdoId -> resumen exacto de la base.
// Solo se toman los del Buzón ("Acuerdo NNN/AAAA-N del expediente ..."); los
// del robot de Boletín CDMX usan la misma fuente pero otro formato. Si el
// sistema no contesta, se sigue con la memoria local de siempre.
let PENDIENTES_SERVIDOR = new Map();
// (1 dic 2026, pedido del Lic.) Promociones de las partes: cada acuerdo trae en
// "DOCUMENTOS" uno o varios "Documento Adjunto" (confirmado por el Lic.: TODOS
// son promociones de las partes, con sus anexos). Se guardan en Documentos como
// 'promocion'. La tabla no trae fecha de presentación: por decisión del Lic. se
// usa la FECHA DEL ACUERDO ("_acordada_DD-MM-AAAA" en el nombre). Las de acuerdos
// ya vistos antes (viejas) tienen un tiempo máximo por cuenta para no alargar la
// sesión (el portal permite una sola); lo que no alcance sigue en la próxima corrida.
let PROMOCIONES_EXISTENTES = new Set(); // "expedienteId|nombre_archivo" ya guardados en el sistema
const PROMO_VIEJAS_MS_POR_CUENTA = 5 * 60 * 1000;
function nombrePromocionCdmx(acuerdoId, fechaIso, numeroExpediente, k, total, ext = 'pdf') {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fechaIso || '');
  const fecha = m ? `_acordada_${m[3]}-${m[2]}-${m[1]}` : '';
  return `Promocion_CDMX_Acuerdo_${sanitizarParaArchivo(acuerdoId)}${fecha}_adjunto_${k}_de_${total}_Exp_${sanitizarParaArchivo(numeroExpediente)}.${ext}`;
}

// (1 dic 2026, 2a versión) Tipo real del archivo por sus primeros bytes: el
// adjunto puede ser PDF o imagen (escaneo). null = no es nada que sirva (ej. HTML).
function tipoArchivo(buf) {
  if (!buf || buf.length < 8) return null;
  if (buf.slice(0, 4).toString('latin1') === '%PDF') return 'pdf';
  if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return 'jpg';
  if (buf[0] === 0x89 && buf.slice(1, 4).toString('latin1') === 'PNG') return 'png';
  return null;
}

// (1 dic 2026, 2a versión) Baja UN "Documento Adjunto". En la 1a corrida en vivo
// el camino de "Ver acuerdo" no trajo nada para los adjuntos -- aquí se prueban
// todas las formas (descarga, pestaña nueva con el archivo, pestaña con un VISOR
// que trae el archivo adentro, o cualquier respuesta PDF/imagen que llegue tras
// el clic) y se anota en el log qué se recibió, para ajustar sin adivinar.
// (1 dic 2026, 3a versión) Busca un PDF/imagen en base64 dentro de un texto
// (respuesta JSON del portal o HTML de la pestaña: "data:application/pdf;base64,JVBERi0...").
function extraerArchivoBase64(texto) {
  if (!texto || texto.length < 1000) return null;
  const limpio = texto.replace(/\\\//g, '/');
  const rx = /(JVBERi0|\/9j\/|iVBORw0KGgo)[A-Za-z0-9+/=\\\r\n]{800,}/g;
  let m;
  while ((m = rx.exec(limpio)) !== null) {
    const b = Buffer.from(m[0].replace(/\\[rn]|[\r\n\\]/g, ''), 'base64');
    if (tipoArchivo(b)) return b;
  }
  return null;
}

async function descargarAdjunto(context, page, link, etiqueta, mostrarDiagnostico = true) {
  const candidatos = []; // respuestas PDF/imagen vistas tras el clic
  const vistas = [];     // (3a versión) TODAS las respuestas tras el clic, para el diagnóstico
  const verRespuesta = async (resp) => {
    try {
      const h = resp.headers();
      const ct = (h['content-type'] || '').toLowerCase();
      const tipoRecurso = resp.request().resourceType();
      if (['stylesheet', 'script', 'font'].includes(tipoRecurso)) return;
      const buf = await resp.body().catch(() => null);
      vistas.push(`${resp.status()} ${tipoRecurso} ${ct || '?'} ${buf ? buf.length : '?'}b ${h['content-disposition'] ? '[adjunto] ' : ''}${resp.url().slice(0, 120)}`);
      if (!buf) return;
      let archivo = tipoArchivo(buf) ? buf : null;
      // (3a versión) El archivo puede venir envuelto en JSON/texto (base64), como en el Federal.
      if (!archivo && buf.length > 1000 && !/image|pdf|octet/.test(ct)) archivo = extraerArchivoBase64(buf.toString('utf8'));
      if (archivo && (tipoArchivo(archivo) === 'pdf' || archivo.length > 30000)) candidatos.push({ buf: archivo, url: resp.url(), ct });
    } catch (e) { /* nada */ }
  };
  context.on('response', verRespuesta);
  // (3a versión) Confirmado en vivo: el link es "javascript:void(0)" y abre una pestaña
  // en blanco (about:blank). Lo más probable: el portal manda ahí el archivo y Chromium lo
  // trata como DESCARGA de esa pestaña nueva (no de la página principal) -- se escucha.
  const descargasPopup = [];
  const alAbrirPestana = (p) => p.on('download', (d) => descargasPopup.push(d));
  context.on('page', alAbrirPestana);
  const nuevaPaginaP = context.waitForEvent('page', { timeout: 20000 }).catch(() => null);
  const descargaP = page.waitForEvent('download', { timeout: 20000 }).catch(() => null);
  const href = await link.getAttribute('href').catch(() => null);
  await link.click({ timeout: 15000 }).catch(() => {});
  const [nuevaPagina, descarga] = await Promise.all([nuevaPaginaP, descargaP]);
  const diag = [`href=${href ? href.slice(0, 150) : '(sin href)'}`];
  let resultado = null;
  try {
    if (descarga) {
      const ruta = await descarga.path().catch(() => null);
      const buf = ruta ? fs.readFileSync(ruta) : null;
      diag.push(`descarga directa ${buf ? buf.length : 0} bytes, nombre=${descarga.suggestedFilename()}`);
      if (tipoArchivo(buf)) resultado = buf;
    }
    if (!resultado && nuevaPagina) {
      await nuevaPagina.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});
      // (3a versión) Esperar hasta 30 s a que la pestaña en blanco se llene (url real,
      // descarga, o algo adentro) -- antes se revisaba cuando todavía estaba vacía.
      for (let i = 0; i < 30; i++) {
        if (descargasPopup.length || candidatos.length) break;
        if (nuevaPagina.isClosed() || nuevaPagina.url() !== 'about:blank') break;
        const hayAlgo = await nuevaPagina.evaluate(() => !!document.querySelector('embed, iframe, object, img, a[href]')
          || (document.body && document.body.innerText.trim().length > 0)).catch(() => false);
        if (hayAlgo) break;
        await page.waitForTimeout(1000);
      }
      await nuevaPagina.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
      if (descargasPopup.length) {
        const d = descargasPopup[0];
        const ruta = await d.path().catch(() => null);
        const buf = ruta ? fs.readFileSync(ruta) : null;
        diag.push(`descarga desde la pestaña nueva ${buf ? buf.length : 0} bytes, nombre=${d.suggestedFilename()}`);
        if (tipoArchivo(buf)) resultado = buf;
      }
    }
    if (!resultado && nuevaPagina && !nuevaPagina.isClosed()) {
      const url = nuevaPagina.url();
      diag.push(`pestaña nueva url=${url.slice(0, 200)}`);
      if (url.startsWith('blob:') || url.startsWith('data:')) {
        const b64 = await nuevaPagina.evaluate(async (u) => {
          const r = await fetch(u); const ab = await r.arrayBuffer();
          let s = ''; const bytes = new Uint8Array(ab);
          for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
          return btoa(s);
        }, url).catch(() => null);
        const buf = b64 ? Buffer.from(b64, 'base64') : null;
        diag.push(`contenido blob/data ${buf ? buf.length : 0} bytes`);
        if (tipoArchivo(buf)) resultado = buf;
      } else if (/^https?:/.test(url)) {
        const r = await context.request.get(url, { timeout: 120000 }).catch((e) => { diag.push(`error al pedirla: ${String(e.message).split('\n')[0]}`); return null; });
        const buf = r ? await r.body().catch(() => null) : null;
        if (r) diag.push(`la url respondió status=${r.status()} ${buf ? buf.length : 0} bytes content-type=${r.headers()['content-type'] || '?'}`);
        if (tipoArchivo(buf)) resultado = buf;
        else if (buf) diag.push(`inicio: "${buf.slice(0, 200).toString('utf8').replace(/\s+/g, ' ')}"`);
      }
      if (!resultado) {
        const html = await nuevaPagina.content().catch(() => '');
        const enHtml = extraerArchivoBase64(html);
        if (enHtml) { resultado = enHtml; diag.push('archivo encontrado en base64 dentro de la pestaña'); }
        else diag.push(`html de la pestaña (${html.length} car.): "${html.replace(/\s+/g, ' ').slice(0, 300)}"`);
      }
      if (!resultado) {
        // Visor: se busca adentro el archivo real (embed/iframe/object/img o un link de descarga).
        const fuentes = await nuevaPagina.evaluate(() => {
          const out = [];
          document.querySelectorAll('embed[src], iframe[src], object[data], img[src], a[href]').forEach((el) => {
            const u = el.src || el.data || el.href || '';
            if (!u || u.startsWith('javascript:')) return;
            if (el.tagName === 'A' && !/pdf|descarg|download|archivo|file|documento/i.test(u + ' ' + el.textContent)) return;
            out.push(el.tagName + ' ' + u);
          });
          return out.slice(0, 15);
        }).catch(() => []);
        diag.push(`dentro de la pestaña: ${fuentes.length ? fuentes.join(' | ').slice(0, 600) : 'nada (sin embed/iframe/img/link)'}`);
        for (const f of fuentes) {
          const u = f.slice(f.indexOf(' ') + 1);
          let buf = null;
          if (/^(blob|data):/.test(u)) {
            const b64 = await nuevaPagina.evaluate(async (x) => {
              const r = await fetch(x); const ab = await r.arrayBuffer();
              let s = ''; const bytes = new Uint8Array(ab);
              for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
              return btoa(s);
            }, u).catch(() => null);
            buf = b64 ? Buffer.from(b64, 'base64') : null;
          } else if (/^https?:/.test(u)) {
            const r = await context.request.get(u, { timeout: 120000 }).catch(() => null);
            buf = r ? await r.body().catch(() => null) : null;
          }
          const t = tipoArchivo(buf);
          if (t && (t === 'pdf' || buf.length > 30000)) { resultado = buf; diag.push(`archivo encontrado en ${f.slice(0, 150)}`); break; }
        }
      }
      if (!resultado) {
        await nuevaPagina.screenshot({ path: path.join(__dirname, `debug_adjunto_${sanitizarParaArchivo(etiqueta)}.png`), fullPage: true }).catch(() => {});
      }
      await nuevaPagina.close().catch(() => {});
    }
    if (!resultado && !descarga && !nuevaPagina) {
      diag.push('el clic no abrió pestaña ni descarga');
      await page.waitForTimeout(3000);
    }
    if (!resultado && candidatos.length) {
      const c = candidatos.find((x) => tipoArchivo(x.buf) === 'pdf') || candidatos[0];
      resultado = c.buf;
      diag.push(`tomado de una respuesta de red: ${c.url.slice(0, 150)} (${c.ct})`);
    }
  } finally {
    context.off('response', verRespuesta);
    context.off('page', alAbrirPestana);
    if (nuevaPagina && !nuevaPagina.isClosed()) await nuevaPagina.close().catch(() => {});
  }
  if (!resultado && mostrarDiagnostico) {
    const onclick = await link.evaluate((el) => (el.getAttribute('onclick') || '') + ' ' + el.outerHTML).catch(() => '');
    diag.push(`link: ${onclick.replace(/\s+/g, ' ').slice(0, 300)}`);
    diag.push(`respuestas tras el clic (${vistas.length}): ${vistas.slice(0, 10).join(' | ') || 'ninguna'}`);
  }
  if (!resultado && mostrarDiagnostico) {
    console.log(`      [diagnóstico adjunto ${etiqueta}] ${diag.join(' ; ')}`);
    if (!descarga && !nuevaPagina) await page.screenshot({ path: path.join(__dirname, `debug_adjunto_${sanitizarParaArchivo(etiqueta)}.png`), fullPage: true }).catch(() => {});
  }
  return resultado;
}
async function cargarPendientesDelServidor() {
  try {
    const res = await axios.get(`${config.sistema.apiBase}/robot_avisos_sin_pdf.php`, {
      params: { fuente: 'cdmx_local' },
      headers: { 'X-Robot-Key': config.sistema.robotKey },
    });
    const datos = res.data.data || {};
    const mapa = new Map();
    for (const p of datos.pendientes || []) {
      const m = /^Acuerdo (\d+\/\d{4}-\d+) del expediente /.exec(p.resumen || '');
      if (m) mapa.set(m[1], p.resumen);
    }
    PENDIENTES_SERVIDOR = mapa;
    PROMOCIONES_EXISTENTES = new Set(datos.promociones_existentes || []);
    console.log(`Promociones que ya están en Documentos: ${PROMOCIONES_EXISTENTES.size}.`);
    console.log(`Avisos sin PDF según el sistema: ${mapa.size} por reintentar`
      + (datos.pegados_ya_existentes ? ` (+${datos.pegados_ya_existentes} que ya estaban en Documentos y se pegaron solos).` : '.'));
  } catch (e) {
    console.log('  (no se pudo pedir al sistema la lista de avisos sin PDF: ' + e.message + ' -- se sigue solo con la memoria local)');
  }
}

// Le avisa al sistema que este robot corrió (con éxito o con error) --
// pedido explícito del usuario (20 nov 2026) tras descubrir que otros 2
// robots llevaban sin correr en automático por un run_diario.bat faltante
// y nadie lo notó. Nunca debe tronar el robot si esto falla (ej. sin
// internet en ese momento) -- se atrapa y se sigue de largo.
async function reportarHeartbeat(ok, resumen) {
  try {
    await axios.post(`${config.sistema.apiBase}/robot_heartbeat.php`, {
      robot: 'cdmx_buzon',
      ok: ok ? 1 : 0,
      resumen: String(resumen || '').slice(0, 250),
    }, { headers: { 'X-Robot-Key': config.sistema.robotKey } });
  } catch (e) {
    console.log('  (no se pudo avisar el heartbeat al sistema: ' + e.message + ')');
  }
}

// Mismo problema ya documentado en los otros robots: un texto puede existir
// duplicado en el DOM, o aparecer un instante después de lo que isVisible()
// cree -- se espera de verdad a que exista al menos un candidato visible.
async function clickTextoVisible(page, texto, exact = false, timeoutMs = 15000) {
  const candidatos = page.getByText(texto, { exact });
  await candidatos.first().waitFor({ state: 'attached', timeout: timeoutMs }).catch(() => {});
  const n = await candidatos.count();
  for (let i = 0; i < n; i++) {
    const el = candidatos.nth(i);
    const visible = await el.waitFor({ state: 'visible', timeout: timeoutMs }).then(() => true).catch(() => false);
    if (visible) {
      await el.click({ timeout: timeoutMs }).catch(() => {});
      return true;
    }
  }
  return false;
}

// El link "Ver acuerdo" puede abrir una pestaña nueva con el PDF, o
// disparar una descarga directa -- se escuchan los dos antes de hacer
// clic, igual que ya se resolvió para el robot Federal con el portal del
// PJF.
async function descargarPdfDesdeLink(context, page, locatorLink) {
  const nuevaPaginaPromise = context.waitForEvent('page', { timeout: 20000 }).catch(() => null);
  const descargaPromise = page.waitForEvent('download', { timeout: 20000 }).catch(() => null);
  await locatorLink.click({ timeout: 15000 }).catch(() => {});
  const [nuevaPagina, descarga] = await Promise.all([nuevaPaginaPromise, descargaPromise]);

  if (descarga) {
    const rutaTemp = await descarga.path().catch(() => null);
    if (rutaTemp) return fs.readFileSync(rutaTemp);
  }
  if (nuevaPagina) {
    await nuevaPagina.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});
    try {
      const resp = await nuevaPagina.request.get(nuevaPagina.url());
      const buf = await resp.body();
      await nuevaPagina.close().catch(() => {});
      return buf;
    } catch (e) {
      await nuevaPagina.close().catch(() => {});
    }
  }
  return null;
}

// Envuelve descargarPdfDesdeLink() en varios intentos completos (24 nov
// 2026, pedido explícito del usuario: "que el robot haga más intentos
// para descargar los documentos y no trasladarle la responsabilidad al
// abogado" -- mismo criterio ya aplicado en federal.js el mismo día).
// Espera creciente entre cada intento, por si el portal necesita
// "respirar".
async function descargarPdfConReintentos(context, page, locatorLink, etiquetaDebug, maxIntentos = 5) {
  for (let intento = 1; intento <= maxIntentos; intento++) {
    const pdf = await descargarPdfDesdeLink(context, page, locatorLink);
    if (pdfEsValido(pdf)) return pdf;
    if (intento < maxIntentos) {
      console.log(`      (intento ${intento}/${maxIntentos} sin éxito para el PDF de ${etiquetaDebug} -- reintentando...)`);
      await page.waitForTimeout(2000 * intento);
    }
  }
  console.log(`      AVISO: se agotaron los ${maxIntentos} intentos para el PDF de ${etiquetaDebug} -- queda pendiente para reintentarse en una corrida futura.`);
  return null;
}

// (1 dic 2026) Baja todos los "Documento Adjunto" (promociones de las partes) de
// UNA fila de la lista de acuerdos. Regresa true si quedaron todos guardados
// (o si el acuerdo no tiene ninguno).
let PROMO_STATS = { guardadas: 0, fallaron: 0 };
async function bajarPromocionesDeAcuerdo(context, page, filaAcuerdo, acuerdoId, fechaIso, expedienteSistema, expTexto, esVieja) {
  const links = filaAcuerdo.locator('text=/Documento\\s+Adjunto/i');
  const total = await links.count().catch(() => 0);
  if (!total) return true;
  const numero = expedienteSistema.exp || expTexto;
  let completos = 0;
  for (let k = 1; k <= total; k++) {
    const yaEsta = ['pdf', 'jpg', 'png'].some((x) => PROMOCIONES_EXISTENTES.has(`${expedienteSistema.id}|${nombrePromocionCdmx(acuerdoId, fechaIso, numero, k, total, x)}`));
    if (yaEsta) { completos++; continue; }
    let pdf = null;
    for (let intento = 1; intento <= 5 && !pdf; intento++) {
      pdf = await descargarAdjunto(context, page, links.nth(k - 1), `${acuerdoId}_${k}`, intento === 1 || intento === 5);
      if (!pdf && intento < 5) await page.waitForTimeout(2000 * intento);
    }
    const ext = tipoArchivo(pdf);
    const nombre = nombrePromocionCdmx(acuerdoId, fechaIso, numero, k, total, ext || 'pdf');
    const clave = `${expedienteSistema.id}|${nombre}`;
    if (!ext) {
      PROMO_STATS.fallaron++;
      console.log(`      Promoción del acuerdo ${acuerdoId}, adjunto ${k} de ${total}: no se pudo bajar -- se reintenta en la siguiente corrida.`);
      continue;
    }
    let documentoId = null;
    for (let intento = 1; intento <= 3 && !documentoId; intento++) {
      documentoId = await subirPdfAlSistema(pdf, expedienteSistema.id, nombre, 'promocion');
      if (!documentoId && intento < 3) await page.waitForTimeout(5000 * intento);
    }
    if (documentoId) {
      PROMOCIONES_EXISTENTES.add(clave);
      PROMO_STATS.guardadas++;
      completos++;
      console.log(`      Promoción guardada en Documentos: ${nombre} (${(pdf.length / 1024 / 1024).toFixed(1)} MB)${esVieja ? ' (vieja, poniéndose al día)' : ''}.`);
    } else {
      PROMO_STATS.fallaron++;
      console.log(`      Promoción ${nombre}: se bajó pero no se pudo guardar en el sistema tras 3 intentos.`);
    }
  }
  return completos === total;
}

// "LISTA DE BUZONES": cada fila trae el expediente (tribunal + número),
// las partes, y el link "Ver Acuerdos". Se ubica cada link "Ver Acuerdos"
// y se sube por el DOM hasta la fila (<tr>) que lo contiene, para sacar el
// texto completo de esa fila y extraer el número de expediente.
async function leerFilasBuzones(page) {
  const links = page.locator('text=/Ver Acuerdos/i');
  const n = await links.count();
  const filas = [];
  for (let i = 0; i < n; i++) {
    const link = links.nth(i);
    const fila = link.locator('xpath=ancestor::tr[1]');
    const textoFila = await fila.innerText().catch(() => '');
    const matchExp = /(\d+\/\d{4})/.exec(textoFila);
    if (!matchExp) continue;
    // El nombre del Tribunal es el texto de la columna "EXPEDIENTE" ANTES
    // del número (ej. "7 LABORAL DE ASUNTOS INDIVIDUALES DE LA CDMX" antes
    // de "982/2025") -- se usa para llenar solo el Tribunal en el sistema
    // cuando el expediente no lo tenía capturado (ver actualizarTribunalSiFalta()).
    const tribunalTexto = textoFila.slice(0, matchExp.index).replace(/\s+/g, ' ').trim();
    filas.push({ expTexto: matchExp[1], tribunalTexto, textoCompleto: textoFila, linkVerAcuerdos: link });
  }
  return filas;
}

// Paginación con iconos («/‹/›/», sin texto). Confirmado real con F12 (10
// nov 2026): NO son <button> (por eso las versiones anteriores que subían
// por los ancestros buscando "button" siempre encontraban 0) -- son <a
// class="page-link"> con nombre de accesibilidad en INGLÉS aunque el resto
// de la pantalla esté en español: "Next" para ›, "Last" para ». Se usa
// el rol de accesibilidad directo, sin adivinar posición.
// `scope` es `page` por default (lista "LISTA DE BUZONES"), pero también
// acepta un Locator acotado (ver localizarModalAcuerdos()) para paginar
// DENTRO de un modal sin confundirse con la paginación de la lista que
// queda detrás -- Playwright permite encadenar getByText()/getByRole()
// sobre un Locator igual que sobre la page completa.
async function avanzarPagina(page, scope = page) {
  const textoPagina = await scope.getByText(/Página \d+ de \d+/i).first().innerText().catch(() => null);
  if (!textoPagina) {
    console.log('      [paginación] no se encontró el texto "Página X de Y" -- no se puede avanzar.');
    return false;
  }
  const m = /Página (\d+) de (\d+)/i.exec(textoPagina);
  if (!m) {
    console.log(`      [paginación] el texto encontrado no tiene el formato esperado: "${textoPagina}".`);
    return false;
  }
  const actual = parseInt(m[1], 10);
  const total = parseInt(m[2], 10);
  if (actual >= total) {
    console.log(`      [paginación] ya está en la última página (${actual} de ${total}).`);
    return false;
  }

  // Confirmado real (10 nov 2026): puede haber más de un elemento con este
  // mismo nombre de accesibilidad en el DOM (2 vistos en una corrida real),
  // y el primero visible no siempre es el que de verdad mueve la tabla (el
  // clic no tira error -- el elemento existe y es clicable -- pero el
  // texto "Página X de Y" no cambia). En vez de apostarle a uno solo, se
  // prueban todos los visibles en orden hasta que alguno sí tenga efecto.
  const candidatos = scope.getByRole('link', { name: 'Next', exact: true });
  const nCandidatos = await candidatos.count();
  console.log(`      [paginación] "${textoPagina}" -- ${nCandidatos} enlace(s) "Next" en el DOM${scope !== page ? ' (acotado al modal)' : ''}.`);
  if (!nCandidatos) {
    console.log('      [paginación] no se encontró ningún enlace con nombre de accesibilidad "Next".');
    return false;
  }

  for (let i = 0; i < nCandidatos; i++) {
    const cand = candidatos.nth(i);
    const visible = await cand.isVisible().catch(() => false);
    const caja = await cand.boundingBox().catch(() => null);
    console.log(`      [paginación] candidato ${i}: visible=${visible}${caja ? ` x=${Math.round(caja.x)} y=${Math.round(caja.y)}` : ''}`);
    if (!visible) continue;

    await cand.scrollIntoViewIfNeeded().catch(() => {});
    await cand.click({ timeout: 10000 }).catch((e) => console.log(`      [paginación] el clic al candidato ${i} falló: ${e.message}`));

    // El cambio de página aquí es del lado del cliente (no siempre dispara
    // una espera de red) -- en vez de una sola revisión a tiempo fijo, se
    // reintenta varias veces por si el re-render tarda.
    let textoPaginaDespues = textoPagina;
    for (let intento = 0; intento < 6; intento++) {
      await page.waitForTimeout(600);
      textoPaginaDespues = await scope.getByText(/Página \d+ de \d+/i).first().innerText().catch(() => textoPagina);
      if (textoPaginaDespues !== textoPagina) break;
    }
    if (textoPaginaDespues !== textoPagina) {
      console.log(`      [paginación] avanzó con el candidato ${i}: ahora dice "${textoPaginaDespues}".`);
      return true;
    }
    console.log(`      [paginación] el candidato ${i} no tuvo efecto.`);
  }

  console.log('      [paginación] ningún candidato "Next" avanzó de página de verdad.');
  return false;
}

// El modal "LISTA DE ACUERDOS" se abre ENCIMA de "LISTA DE BUZONES" -- si
// ese modal también pagina (mismo bug de fondo ya encontrado y corregido
// en el robot Federal: una tabla anidada que nunca se paginaba, truncando
// expedientes con muchos acuerdos a la primera página), buscar "Página X
// de Y" en TODA la página podría encontrar por error el paginador de la
// lista de ATRÁS en vez del propio modal. Se intenta acotar la búsqueda al
// contenedor real del modal (clase ".modal"/rol "dialog", típico de
// Bootstrap -- el mismo framework que ya se confirmó real en el robot
// Federal para sus propios modales); si no se encuentra ninguno así, se
// sube por los ancestros del título "LISTA DE ACUERDOS" hasta dar con uno
// que también contenga al menos un "Ver acuerdo" (el contenedor real, sin
// saber su clase exacta). Si ninguna de las 2 formas encuentra nada, se
// regresa null y el llamador cae de regreso a buscar en toda la página
// (mismo riesgo de antes, pero mejor que no intentar paginar nada).
async function localizarModalAcuerdos(page) {
  const titulo = page.getByText(/LISTA DE ACUERDOS/i).first();
  for (const selector of ['.modal', '[role="dialog"]']) {
    const candidato = page.locator(selector).filter({ has: titulo });
    const hay = await candidato.count().catch(() => 0);
    if (hay) return candidato.first();
  }
  for (let nivel = 1; nivel <= 8; nivel++) {
    const ancestro = titulo.locator(`xpath=ancestor::*[${nivel}]`);
    const tieneAcuerdos = await ancestro.locator('text=/Ver acuerdo/i').count().catch(() => 0);
    if (tieneAcuerdos > 0) return ancestro;
  }
  return null;
}

async function procesarCuenta(cuenta, porNumero, estado, browser) {
  console.log(`--- Cuenta: ${cuenta.nombre} (${cuenta.cdmx_buzon_usuario}) ---`);
  const context = await browser.newContext();
  const page = await context.newPage();
  page.on('pageerror', (err) => console.log(`    [error de JS en la página] ${err.message}`));
  // Confirmado real (10 nov 2026): "Romper sesión" dispara un confirm()
  // nativo del navegador ("¿Esta seguro de romper la sesión?") y, al
  // aceptarlo, un alert() de confirmación ("Se rompió la sesión
  // exitosamente...") -- Playwright CANCELA estos diálogos solos si nadie
  // los atiende (confirm() devuelve false), así que todos los clics
  // anteriores a "Romper sesión" nunca rompían la sesión de verdad, por
  // más que el link se haya encontrado y clicado sin error. Se aceptan
  // automáticamente en cuanto aparecen.
  page.on('dialog', async (dialog) => {
    console.log(`    [diálogo del navegador] "${dialog.message()}" -- aceptado.`);
    await dialog.accept().catch(() => {});
  });
  let reportados = 0;
  let promoPorTiempo = 0;
  PROMO_STATS = { guardadas: 0, fallaron: 0 };
  // (24 nov 2026) `estado[cuenta...]` guardaba solo un objeto plano
  // {acuerdoId: true} -- una vez reportado un acuerdo, nunca se volvía a
  // mirar, aunque el PDF no se hubiera podido descargar. Ahora guarda
  // {vistos, pendientesPdf} -- compatible con el formato viejo (un objeto
  // plano sin la clave "vistos" se interpreta como el propio `vistos`,
  // con `pendientesPdf` vacío). Un acuerdo en `pendientesPdf` se vuelve a
  // reintentar en corridas futuras (el expediente se vuelve a abrir y su
  // lista de acuerdos se vuelve a leer completa cada vez, así que no hace
  // falta guardar nada más que el id).
  const estadoPrevio = estado[cuenta.cdmx_buzon_usuario];
  const tieneFormatoNuevo = estadoPrevio && typeof estadoPrevio === 'object'
    && Object.prototype.hasOwnProperty.call(estadoPrevio, 'vistos');
  const vistos = tieneFormatoNuevo ? (estadoPrevio.vistos || {}) : (estadoPrevio || {});
  const pendientesPdf = new Set(tieneFormatoNuevo && Array.isArray(estadoPrevio.pendientesPdf) ? estadoPrevio.pendientesPdf : []);
  // (1 dic 2026) Acuerdos cuyas promociones ("Documento Adjunto") ya quedaron TODAS guardadas.
  const promosCompletas = (tieneFormatoNuevo && estadoPrevio.promosCompletas && typeof estadoPrevio.promosCompletas === 'object') ? estadoPrevio.promosCompletas : {};
  let promoViejasMs = 0;
  const persistirEstadoCuenta = () => {
    estado[cuenta.cdmx_buzon_usuario] = { vistos, pendientesPdf: Array.from(pendientesPdf), promosCompletas };
  };

  try {
    const campoUsuario = page.locator('input[type="email"], input[type="text"]').first();
    const campoPassword = page.locator('input[type="password"]').first();

    // Confirmado real con captura (10 nov 2026): si la cuenta ya tiene una
    // sesión activa (de una corrida anterior que no cerró sesión de
    // verdad -- cerrar el navegador no basta, el portal la sigue viendo
    // activa del lado del servidor), el portal muestra el aviso rojo "No
    // puede ingresar por que cuenta con una sesion activa..." Y el link
    // "Romper sesión" YA en la carga inicial de la página (antes de llenar
    // ni enviar nada -- el bloqueo depende de la sesión/cookie existente,
    // no de un intento de login nuevo). Por eso se revisa esto justo
    // después de entrar a la página, antes de llenar el formulario.
    // Romper la sesión tampoco tiene efecto inmediato siempre (confirmado
    // real: a veces sigue bloqueado después de un solo romper+recargar),
    // así que se reintenta varias veces.
    let entroMenu = false;
    for (let intento = 1; intento <= 5 && !entroMenu; intento++) {
      if (intento > 1) {
        console.log(`  [login] reintento ${intento}/5...`);
        await page.waitForTimeout(3000);
      }
      await page.goto(BASE, { waitUntil: 'networkidle', timeout: 30000 }).catch(() => {});

      // Confirmado real con captura (10 nov 2026): el aviso de "sesión
      // activa" NO aparece de inmediato -- la app revisa la sesión del
      // lado del cliente después de cargar y recién entonces redirige a
      // una URL con "?error=1001..." que dispara el aviso. "networkidle"
      // no alcanza a cubrir esa revisión -- se le da un margen fijo extra
      // antes de revisar si está bloqueado.
      await page.waitForTimeout(2500);

      // Diagnóstico temporal: se imprime qué encuentra la búsqueda de
      // texto antes de decidir, por si este margen tampoco alcanza.
      const textoBody = await page.locator('body').innerText().catch(() => '');
      const pareceBloqueado = /sesion activa|sesión activa/i.test(textoBody);
      const nRomper = await page.getByText('Romper sesión', { exact: false }).count().catch(() => -1);
      console.log(`    [diagnóstico] texto de la página menciona "sesión activa": ${pareceBloqueado} -- elementos que matchean "Romper sesión": ${nRomper}`);

      const rompioSesion = await clickTextoVisible(page, 'Romper sesión', false, 8000);
      if (rompioSesion) {
        console.log('  [login] había una sesión activa de una corrida anterior -- se rompió, recargando antes de reintentar.');
        await page.waitForTimeout(3000);
        await page.goto(BASE, { waitUntil: 'networkidle', timeout: 30000 }).catch(() => {});
        const sigueBloqueado = await clickTextoVisible(page, 'Romper sesión', false, 4000);
        if (sigueBloqueado) {
          console.log('  [login] sigue bloqueado después de romper sesión -- se reintenta de nuevo.');
          continue;
        }
      }

      await campoUsuario.waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
      await campoUsuario.fill(cuenta.cdmx_buzon_usuario).catch(() => {});
      await campoPassword.fill(cuenta.cdmx_buzon_password).catch(() => {});
      const entroPorBoton = await clickTextoVisible(page, 'ENTRAR', false, 10000);
      if (!entroPorBoton) await campoPassword.press('Enter').catch(() => {});
      await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});

      // Confirmado real (19 nov 2026): el aviso de "sesión activa" puede
      // tardar en aparecer MÁS de los 2500ms que ya se esperaban arriba --
      // en una corrida real, el diagnóstico de ANTES de llenar el formulario
      // dio "false" las 5 veces seguidas, y aun así la captura final (tras
      // agotar los 5 intentos) mostró el aviso bloqueado con los campos
      // vacíos -- se reveló DESPUÉS de enviar usuario/contraseña, no antes.
      // Se revisa otra vez aquí, justo después de enviar el login, antes de
      // darse por vencido buscando el menú (si está bloqueado, el menú
      // nunca va a aparecer por más que se espere).
      const bloqueadoTrasLogin = await clickTextoVisible(page, 'Romper sesión', false, 6000);
      if (bloqueadoTrasLogin) {
        console.log('  [login] el aviso de sesión activa apareció DESPUÉS de enviar el login -- se rompió, recargando antes de reintentar.');
        await page.waitForTimeout(3000);
        await page.goto(BASE, { waitUntil: 'networkidle', timeout: 30000 }).catch(() => {});
        continue;
      }

      // Confirmado real (10 nov 2026): saltar directo con page.goto() a la
      // URL de "Consulta de expedientes" a veces pierde la sesión recién
      // iniciada (el portal regresa "Error 102 Por favor inicie sesión",
      // típico de una app que guarda la sesión en memoria del navegador en
      // vez de solo en una cookie -- una navegación completa la reinicia).
      // Se navega dándole clic al menú, como lo haría una persona.
      entroMenu = await clickTextoVisible(page, 'Consulta de expedientes', false, 15000);
    }
    if (!entroMenu) {
      console.log('  AVISO: no se encontró el menú "Consulta de expedientes" después de varios intentos -- el login probablemente falló (revisa usuario/contraseña guardados en "Mi cuenta").');
      await page.screenshot({ path: path.join(__dirname, `debug_error_${sanitizarParaArchivo(cuenta.cdmx_buzon_usuario)}.png`), fullPage: true }).catch(() => {});
      return 0;
    }
    await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});

    // La tabla de "LISTA DE BUZONES" se ve armada por una librería (tipo
    // DataTables) que a veces sigue inicializándose un instante después de
    // que la página ya se ve lista -- leerla demasiado pronto puede dar
    // menos filas de las reales o pisarse con un error de JS de esa
    // librería (confirmado real: "Cannot set properties of undefined
    // (setting '_DT_CellIndex')"). Se espera a que el número de filas se
    // quede estable entre 2 lecturas antes de confiar en la lista.
    // Confirmado real (10 nov 2026): a veces esta tabla tarda en aparecer
    // más de lo que un solo intento de 15s alcanza a cubrir (sin relación
    // con el login, que para ese punto ya tuvo éxito) -- se le da más
    // margen antes de darse por vencido. OJO: no se usa page.reload() ni
    // page.goto() aquí para reintentar -- una navegación completa puede
    // perder la sesión recién iniciada (ver nota de clickTextoVisible más
    // abajo), así que solo se espera más tiempo sobre la misma página.
    const hayLista = await page.getByText(/LISTA DE BUZONES/i).first().waitFor({ state: 'visible', timeout: 30000 }).then(() => true).catch(() => false);
    if (!hayLista) {
      console.log('  AVISO: no apareció "LISTA DE BUZONES" -- el login pudo fallar, o el portal cambió.');
      await page.screenshot({ path: path.join(__dirname, `debug_error_${sanitizarParaArchivo(cuenta.cdmx_buzon_usuario)}.png`), fullPage: true }).catch(() => {});
      return 0;
    }
    await page.waitForTimeout(1500); // margen fijo antes de empezar a contar, para no agarrar el primer render a medias
    let conteoAnterior = -1;
    for (let intento = 0; intento < 8; intento++) {
      const conteoActual = await page.locator('text=/Ver Acuerdos/i').count();
      if (conteoActual > 0 && conteoActual === conteoAnterior) break;
      conteoAnterior = conteoActual;
      await page.waitForTimeout(900);
    }
    console.log(`    (${conteoAnterior} fila(s) detectada(s) después de esperar a que se estabilizara la tabla)`);

    let pagina = 1;
    let seguir = true;
    while (seguir) {
      console.log(`  Página ${pagina} de "LISTA DE BUZONES"...`);
      const filas = await leerFilasBuzones(page);
      console.log(`    ${filas.length} expediente(s) en esta página.`);

      for (const fila of filas) {
        const expNormalizado = normalizeExp(fila.expTexto);
        const candidatos = porNumero.get(expNormalizado);
        if (!candidatos || !candidatos.length) continue; // no es un expediente monitoreado en el sistema

        const ordinalBuzon = extraerOrdinal(fila.tribunalTexto);
        if (ordinalBuzon === null) {
          console.log(`    Expediente ${fila.expTexto}: coincide el número pero no se pudo leer el ordinal del Tribunal en el Buzón ("${fila.tribunalTexto}") -- se omite por seguridad.`);
          continue;
        }

        const expedienteSistema = candidatos.find(c => extraerOrdinal(c.tribunal || c.junta) === ordinalBuzon);
        if (!expedienteSistema) {
          const vistos = candidatos.map(c => `"${c.tribunal || c.junta || '(sin Tribunal capturado)'}"`).join(', ');
          console.log(`    Expediente ${fila.expTexto}: el número coincide con ${candidatos.length} expediente(s) del sistema, pero ninguno tiene el Tribunal "${fila.tribunalTexto}" (ordinal ${ordinalBuzon}) -- Tribunal(es) capturado(s): ${vistos}. Se omite; captura/corrige el Tribunal en el sistema para que cruce.`);
          continue;
        }

        console.log(`    Expediente ${fila.expTexto} (Exp. sistema ${expedienteSistema.exp}, id ${expedienteSistema.id}) -- Tribunal confirmado, revisando acuerdos...`);
        await fila.linkVerAcuerdos.click({ timeout: 15000 }).catch(() => {});
        const hayModal = await page.getByText(/LISTA DE ACUERDOS/i).first().waitFor({ state: 'visible', timeout: 15000 }).then(() => true).catch(() => false);
        if (!hayModal) {
          console.log('      (no se abrió la lista de acuerdos -- se omite este expediente en esta corrida)');
          continue;
        }

        // Acota la paginación de acuerdos al modal mismo (si se encuentra
        // su contenedor) -- evita confundirse con la paginación de "LISTA
        // DE BUZONES" que sigue en el DOM detrás del modal.
        const modalAcuerdos = await localizarModalAcuerdos(page);
        if (!modalAcuerdos) {
          console.log('      [paginación acuerdos] no se pudo acotar el contenedor del modal -- se busca "Página X de Y" en toda la página (mismo riesgo de siempre).');
        }
        const scopeAcuerdos = modalAcuerdos || page;

        let paginaAcuerdos = 1;
        let seguirAcuerdos = true;
        while (seguirAcuerdos) {
          // Confirmado real (10 nov 2026): el modal "LISTA DE ACUERDOS" puede
          // mostrarse con su título antes de que la tabla de acuerdos termine
          // de cargar sus filas (misma carrera que ya se vio en la lista
          // principal "LISTA DE BUZONES") -- contar los links "Ver acuerdo"
          // de inmediato dio 0 aunque el expediente sí tenía un acuerdo real
          // (confirmado con captura). Se espera a que el número de filas se
          // quede estable entre lecturas antes de confiar en el conteo.
          await page.waitForTimeout(1200);
          let nAcuerdos = await page.locator('text=/Ver acuerdo/i').count();
          for (let intento = 0; intento < 6; intento++) {
            await page.waitForTimeout(700);
            const nSiguiente = await page.locator('text=/Ver acuerdo/i').count();
            if (nSiguiente === nAcuerdos) break;
            nAcuerdos = nSiguiente;
          }
          console.log(`      Página ${paginaAcuerdos} de acuerdos: ${nAcuerdos} fila(s).`);
          const filasAcuerdo = page.locator('text=/Ver acuerdo/i');
          for (let i = 0; i < nAcuerdos; i++) {
            const linkVerAcuerdo = filasAcuerdo.nth(i);
            const filaAcuerdo = linkVerAcuerdo.locator('xpath=ancestor::tr[1]');
            const textoFilaAcuerdo = await filaAcuerdo.innerText().catch(() => '');
            const matchId = /(\d+\/\d{4}-\d+)/.exec(textoFilaAcuerdo);
            const matchFecha = /(\d{4}-\d{2}-\d{2})/.exec(textoFilaAcuerdo);
            if (!matchId) continue;
            const acuerdoId = matchId[1];
            const fechaPublicacion = matchFecha ? matchFecha[1] : null;

            // (1 dic 2026) Promociones de las partes de este acuerdo ("Documento Adjunto").
            if (!promosCompletas[acuerdoId]) {
              try {
                const esVieja = !!vistos[acuerdoId];
                if (esVieja && promoViejasMs >= PROMO_VIEJAS_MS_POR_CUENTA) {
                  promoPorTiempo++;
                } else {
                  const t0 = Date.now();
                  const completa = await bajarPromocionesDeAcuerdo(context, page, filaAcuerdo, acuerdoId, fechaPublicacion,
                    expedienteSistema, fila.expTexto, esVieja);
                  if (esVieja) promoViejasMs += Date.now() - t0;
                  if (completa) { promosCompletas[acuerdoId] = true; persistirEstadoCuenta(); guardarProcesados(estado); }
                }
              } catch (e) {
                console.log(`      (promociones del acuerdo ${acuerdoId}: ${e.message} -- se reintenta en la siguiente corrida)`);
              }
            }

            const esReintentoPendiente = pendientesPdf.has(acuerdoId) || PENDIENTES_SERVIDOR.has(acuerdoId);
            if (vistos[acuerdoId] && !esReintentoPendiente) continue; // ya resuelto del todo en una corrida anterior

            console.log(esReintentoPendiente
              ? `      Reintentando PDF pendiente: ${acuerdoId} (${fechaPublicacion || 'sin fecha'})`
              : `      Acuerdo nuevo: ${acuerdoId} (${fechaPublicacion || 'sin fecha'})`);
            const pdfBuffer = await descargarPdfConReintentos(context, page, linkVerAcuerdo, `acuerdo ${acuerdoId}`);
            let documentoId = null;
            if (pdfEsValido(pdfBuffer)) {
              documentoId = await subirPdfAlSistema(pdfBuffer, expedienteSistema.id, `Acuerdo_${sanitizarParaArchivo(acuerdoId)}.pdf`);
            } else {
              console.log('      (no se pudo descargar un PDF válido para este acuerdo -- se reporta el aviso sin documento adjunto)');
            }

            try {
              // Mismo resumen siempre (se deriva solo del acuerdoId/número
              // de expediente) -- en un reintento de una corrida futura,
              // avisos_ingest.php reconoce este mismo aviso ya existente y
              // le adjunta el documento en vez de tratarlo como duplicado
              // (ver arreglo del 24 nov 2026 ahí mismo).
              await reportarAviso(
                expedienteSistema.id,
                // (28 nov 2026) Si es un pendiente del sistema, el resumen
                // exacto de la base (por si el número capturado cambió).
                PENDIENTES_SERVIDOR.get(acuerdoId) || `Acuerdo ${acuerdoId} del expediente ${expedienteSistema.exp || fila.expTexto}.`,
                fechaPublicacion,
                documentoId
              );
              reportados++;
              if (esReintentoPendiente && documentoId) {
                console.log(`      PDF recuperado en esta corrida para el acuerdo ${acuerdoId} (ya se había reportado antes sin documento).`);
              }
            } catch (e) {
              console.log(`      (no se pudo reportar el aviso: ${e.message})`);
            }

            vistos[acuerdoId] = true;
            // (24 nov 2026) sin límite de tiempo para reintentar -- el
            // costo de revisar un pendiente en cada corrida es bajo y
            // nunca se cierra la puerta a que se recupere solo.
            if (documentoId) {
              pendientesPdf.delete(acuerdoId);
              PENDIENTES_SERVIDOR.delete(acuerdoId);
            } else {
              pendientesPdf.add(acuerdoId);
            }
            persistirEstadoCuenta();
            guardarProcesados(estado); // se guarda en cada acuerdo, no solo al final -- mismo criterio que edomex_correo.js
          }

          seguirAcuerdos = await avanzarPagina(page, scopeAcuerdos);
          if (seguirAcuerdos) paginaAcuerdos++;
        }

        // Cierra el modal antes de seguir con el siguiente expediente de
        // la lista (el ícono "×" visto en la captura real).
        await clickTextoVisible(page, '×', true, 5000).catch(() => {});
        await page.waitForTimeout(300);
      }

      seguir = await avanzarPagina(page);
      if (seguir) pagina++;
    }
  } catch (e) {
    console.log(`  Error con la cuenta de ${cuenta.nombre}: ${e.message}`);
    await page.screenshot({ path: path.join(__dirname, `debug_error_${sanitizarParaArchivo(cuenta.cdmx_buzon_usuario)}.png`), fullPage: true }).catch(() => {});
  } finally {
    // Pedido explícito del usuario (19 nov 2026): el portal solo permite UNA
    // sesión activa por cuenta -- si el robot no cierra sesión al terminar,
    // la abogada dueña de la cuenta no puede entrar desde otro dispositivo
    // hasta que esa sesión expire sola del lado del servidor (cerrar el
    // navegador de Playwright, como ya hacía `context.close()` de abajo, NO
    // cierra esa sesión -- mismo motivo de fondo que "Romper sesión" al
    // INICIO del login, ver más arriba). Se intenta cerrar sesión con
    // "Salir" (confirmado real por captura: visible en el menú de la cuenta,
    // junto a "Cambiar contraseña") antes de cerrar el navegador --
    // best-effort, nunca se trata como error si no se encuentra (el
    // navegador se cierra igual, la sesión solo tarda más en expirar sola).
    let salioSesion = await clickTextoVisible(page, 'Salir', false, 5000);
    if (!salioSesion) {
      // "Salir" puede estar escondido dentro de un menú que se abre al
      // dar clic en el correo/ícono de la cuenta -- se intenta abrir ese
      // menú primero.
      await clickTextoVisible(page, cuenta.cdmx_buzon_usuario, false, 5000);
      salioSesion = await clickTextoVisible(page, 'Salir', false, 5000);
    }
    if (salioSesion) {
      await page.waitForTimeout(1500); // margen para que el portal procese el cierre de sesión del lado del servidor
      console.log('  Sesión cerrada en el portal al terminar -- la cuenta queda libre para otros dispositivos.');
    } else {
      console.log('  AVISO: no se encontró "Salir" para cerrar la sesión -- revisa debug_sesion_abierta_<cuenta>.png. La cuenta puede seguir bloqueada para otros dispositivos hasta que la sesión expire sola.');
      await page.screenshot({ path: path.join(__dirname, `debug_sesion_abierta_${sanitizarParaArchivo(cuenta.cdmx_buzon_usuario)}.png`), fullPage: true }).catch(() => {});
    }
    await context.close();
  }
  console.log(`  Promociones: ${PROMO_STATS.guardadas} archivo(s) guardado(s), ${PROMO_STATS.fallaron} fallaron`
    + `${promoPorTiempo ? `, ${promoPorTiempo} acuerdo(s) viejos para la siguiente corrida (tiempo máximo)` : ''}.`);
  console.log(`  ${reportados} aviso(s) nuevo(s) para esta cuenta.`);
  return reportados;
}

async function main() {
  console.log(new Date().toISOString(), 'Iniciando revisión del Buzón Electrónico Laboral (CDMX)...');

  const expedientes = await obtenerExpedientesMonitoreados();
  // Mapea a un ARREGLO de candidatos por número (no un solo expediente) --
  // el número de expediente solo es único DENTRO de cada tribunal, así que
  // dos tribunales distintos pueden compartir "982/2025" por coincidencia;
  // el match final se desempata por el ordinal del Tribunal (ver
  // extraerOrdinal() y el ciclo principal más abajo).
  const porNumero = new Map();
  for (const e of expedientes) {
    if (e.es_federal) continue; // el Buzón solo cubre tribunales laborales LOCALES de CDMX
    if (!e.exp) continue;
    const key = normalizeExp(e.exp);
    if (!porNumero.has(key)) porNumero.set(key, []);
    porNumero.get(key).push(e);
  }
  console.log(`${porNumero.size} número(s) de expediente capturado(s) (no federal).`);

  const cuentas = await obtenerCuentasCdmxBuzon();
  console.log(`${cuentas.length} cuenta(s) del Buzón Electrónico Laboral guardada(s).`);
  if (!cuentas.length) {
    console.log('Nadie ha guardado su cuenta del Buzón Electrónico Laboral en "Mi cuenta" -- nada que revisar.');
    return 'sin cuentas guardadas -- nada que revisar';
  }

  const estado = cargarProcesados();
  await cargarPendientesDelServidor();
  const browser = await chromium.launch({ headless: true });
  let totalReportados = 0;
  for (const cuenta of cuentas) {
    try {
      totalReportados += await procesarCuenta(cuenta, porNumero, estado, browser);
    } catch (e) {
      console.log(`Error con la cuenta de ${cuenta.nombre}: ${e.message}`);
    }
  }
  await browser.close();

  console.log(`Listo. ${totalReportados} aviso(s) nuevo(s) reportado(s) en total.`);
  return `${totalReportados} aviso(s) nuevo(s)`;
}

main()
  .then(resumen => reportarHeartbeat(true, resumen))
  .catch(async err => {
    console.error('Error en el robot del Buzón Electrónico Laboral (CDMX):', err.message);
    await reportarHeartbeat(false, 'Error: ' + err.message);
    process.exit(1);
  });
