// Robot del Tribunal Electrónico del Poder Judicial del Estado de México
// (tribunalelectronico.pjedomex.gob.mx) -- (1 dic 2026, pedido del Lic.)
//
// QUÉ HACE: baja las PROMOCIONES de las partes del "Árbol" de cada expediente
// laboral monitoreado y las guarda en Documentos como 'promocion' (igual que
// los robots Federal y Buzón CDMX). Los ACUERDOS los sigue bajando el robot de
// correo (robots/edomex_correo) -- este no los toca, para no duplicar.
//
// SESIÓN GUARDADA: el portal pide "No soy un robot" (reCAPTCHA) al entrar. Eso
// NO se brinca (decisión explicada al Lic. 1-dic: pone en riesgo la cuenta). En
// su lugar el Lic. entra UNA vez a mano con `entrar.bat` (ventana visible del
// robot) y el robot reutiliza esa sesión en cada corrida. Cuando el portal la
// vence, el robot manda UN aviso al celular (api/robot_aviso.php) para volver a
// correr entrar.bat, y anota cuántas horas duró la sesión (dato que el Lic.
// quiere conocer).
//
// PRIMERA VERSIÓN: construida con capturas del portal, sin haberlo podido
// abrir desde aquí. Es casi seguro que algún paso necesite ajuste; cada paso
// deja en el log qué encontró y una captura debug_edomex_*.png.
//
// Uso:
//   node edomex_tribunal.js --entrar     (entrar.bat: abre la ventana para entrar)
//   node edomex_tribunal.js              (run_diario.bat: revisa sesión + promociones)
//   node edomex_tribunal.js --solo-sesion  (solo revisa si la sesión sigue viva)
const { chromium } = require('playwright');
const axios = require('axios');
const fs = require('fs');
const path = require('path');
const config = require('./config');

const BASE = process.env.EDOMEX_BASE || 'https://tribunalelectronico.pjedomex.gob.mx'; // (la variable solo para pruebas)
const PERFIL_DIR = path.join(__dirname, 'perfil_navegador');
const SESION_FILE = path.join(__dirname, 'sesion_guardada.json'); // cookies + almacenamiento (nunca la contraseña)
const ESTADO_FILE = path.join(__dirname, 'procesados_edomex_tribunal.json');
const MODO_ENTRAR = process.argv.includes('--entrar');
const MODO_SOLO_SESION = process.argv.includes('--solo-sesion');
const PROMO_VIEJAS_MS = 5 * 60 * 1000; // tiempo máx. por corrida para ponerse al día con las viejas

// ---------------- utilidades ----------------
function cargarJson(file, porDefecto) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return porDefecto; }
}
function guardarJson(file, obj) { fs.writeFileSync(file, JSON.stringify(obj, null, 2)); }
function sinAcentos(s) { return (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase(); }
function normalizeExp(s) {
  const limpio = (s || '').replace(/\s+/g, '').toUpperCase();
  const m = /^0*(\d+)\/(\d{4})$/.exec(limpio);
  return m ? m[1] + '/' + m[2] : limpio;
}
function sanitizar(s) { return (s || '').replace(/[\/\\:*?"<>|\s]+/g, '-'); }
function horas(ms) { return (ms / 3600000).toFixed(1); }
function tipoArchivo(buf) {
  if (!buf || buf.length < 8) return null;
  if (buf.slice(0, 4).toString('latin1') === '%PDF') return 'pdf';
  if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return 'jpg';
  if (buf[0] === 0x89 && buf.slice(1, 4).toString('latin1') === 'PNG') return 'png';
  return null;
}
// PDF/imagen en base64 dentro de un texto (JSON del portal o HTML).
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
async function captura(page, nombre) {
  await page.screenshot({ path: path.join(__dirname, `debug_edomex_${nombre}.png`), fullPage: true }).catch(() => {});
}

// ---------------- sistema ----------------
const api = (p) => `${config.sistema.apiBase}/${p}`;
const hdr = { headers: { 'X-Robot-Key': config.sistema.robotKey } };
async function reportarHeartbeat(ok, resumen) {
  try { await axios.post(api('robot_heartbeat.php'), { robot: 'edomex_tribunal', ok: ok ? 1 : 0, resumen: String(resumen || '').slice(0, 250) }, hdr); }
  catch (e) { console.log('  (no se pudo avisar el heartbeat: ' + e.message + ')'); }
}
async function avisarCelular(titulo, mensaje) {
  try { await axios.post(api('robot_aviso.php'), { robot: 'edomex_tribunal', titulo, mensaje }, hdr); return true; }
  catch (e) { console.log('  (no se pudo mandar el aviso al celular: ' + e.message + ')'); return false; }
}
async function subirAlSistema(buffer, expedienteId, nombre) {
  for (let intento = 1; intento <= 3; intento++) {
    try {
      const res = await axios.post(api('documentos_subir_robot.php'), {
        expediente_id: expedienteId, nombre_archivo: nombre, contenido_base64: buffer.toString('base64'), categoria: 'promocion',
      }, { ...hdr, maxBodyLength: Infinity, maxContentLength: Infinity });
      return res.data.data.id;
    } catch (e) {
      console.log(`      (intento ${intento}/3 de guardar en el sistema falló: ${e.message})`);
      await new Promise((r) => setTimeout(r, 5000 * intento));
    }
  }
  return null;
}

// ---------------- candado ----------------
// (1 dic 2026) El "mantener viva" corre cada 20 min y puede chocar con la corrida grande o con
// entrar.bat (el mismo perfil de navegador no se puede abrir dos veces). Archivo candado: si otra
// corrida está trabajando (menos de 90 min), esta se salta sin hacer nada.
const CANDADO_FILE = path.join(__dirname, 'corriendo.lock');
function tomarCandado() {
  try {
    const t = fs.statSync(CANDADO_FILE).mtimeMs;
    if (Date.now() - t < 90 * 60 * 1000) return false;
  } catch (e) { /* no existe */ }
  fs.writeFileSync(CANDADO_FILE, String(process.pid));
  return true;
}
function soltarCandado() { try { fs.unlinkSync(CANDADO_FILE); } catch (e) { /* nada */ } }

// ---------------- sesión ----------------
async function abrirNavegador(visible) {
  const opciones = { headless: !visible, acceptDownloads: true, viewport: { width: 1366, height: 900 } };
  let context;
  try { context = await chromium.launchPersistentContext(PERFIL_DIR, { ...opciones, channel: 'chrome' }); }
  catch (e) { context = await chromium.launchPersistentContext(PERFIL_DIR, opciones); }
  // Las cookies "de sesión" se pierden al cerrar el navegador: se vuelven a poner
  // desde sesion_guardada.json, junto con el sessionStorage del portal.
  const guardada = cargarJson(SESION_FILE, null);
  if (guardada) {
    if (Array.isArray(guardada.cookies) && guardada.cookies.length) await context.addCookies(guardada.cookies).catch(() => {});
    await context.addInitScript((g) => {
      try {
        if (location.origin !== g.origen) return;
        for (const [k, v] of Object.entries(g.local || {})) if (localStorage.getItem(k) === null) localStorage.setItem(k, v);
        for (const [k, v] of Object.entries(g.session || {})) if (sessionStorage.getItem(k) === null) sessionStorage.setItem(k, v);
      } catch (e) { /* nada */ }
    }, { origen: BASE, local: guardada.local || {}, session: guardada.session || {} });
  }
  return context;
}
async function guardarSesion(context, page) {
  const cookies = await context.cookies().catch(() => []);
  const almac = await page.evaluate(() => ({
    local: Object.fromEntries(Object.entries(localStorage)), session: Object.fromEntries(Object.entries(sessionStorage)),
  })).catch(() => ({ local: {}, session: {} }));
  guardarJson(SESION_FILE, { cookies, local: almac.local, session: almac.session, guardada_en: new Date().toISOString() });
}
async function estaEnLogin(page) {
  if (/\/auth\/login/i.test(page.url())) return true;
  return (await page.locator('input[type="password"]').count().catch(() => 0)) > 0;
}

async function modoEntrar() {
  console.log(new Date().toISOString(), 'ENTRAR: se abre la ventana del portal. Entre con usuario, contraseña y "No soy un robot".');
  const context = await abrirNavegador(true);
  const page = context.pages()[0] || await context.newPage();
  await page.goto(`${BASE}/auth/login`, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
  console.log('Esperando a que entre (hasta 10 minutos)...');
  let entro = false;
  for (let i = 0; i < 600 && !entro; i++) {
    await page.waitForTimeout(1000);
    if (page.isClosed()) break;
    entro = /\/dashboard/i.test(page.url()) && !(await estaEnLogin(page));
  }
  if (!entro) {
    console.log('No se detectó la entrada al portal (se cerró la ventana o pasaron 10 minutos). Vuelva a abrir entrar.bat.');
    await context.close().catch(() => {});
    return;
  }
  await page.waitForTimeout(3000);
  await guardarSesion(context, page);
  const estado = cargarJson(ESTADO_FILE, {});
  estado.sesion = { inicio: new Date().toISOString(), ultimaVezViva: new Date().toISOString(), avisadoVencida: false,
    historial: (estado.sesion && estado.sesion.historial) || [] };
  guardarJson(ESTADO_FILE, estado);
  console.log('Sesión guardada. (2) Ahora mismo se revisan y bajan las promociones nuevas -- NO cierre la ventana del portal.');
  let resumen = 'Sesión iniciada a mano (entrar.bat).';
  try { resumen += ' ' + await revisarPromociones(context, page, estado); }
  catch (e) { console.log('Error revisando promociones: ' + e.message); resumen += ' Error en promociones: ' + e.message; await captura(page, 'error'); }
  await guardarSesion(context, page).catch(() => {});
  console.log('LISTO: sesión guardada y promociones revisadas. Ya puede cerrar la ventana.');
  await reportarHeartbeat(true, resumen);
  await context.close().catch(() => {});
}

// Revisa la sesión. Regresa {context, page} si sigue viva, o null si venció.
async function revisarSesion(estado) {
  const context = await abrirNavegador(false);
  const page = context.pages()[0] || await context.newPage();
  await page.goto(`${BASE}/dashboard/inicio`, { waitUntil: 'networkidle', timeout: 60000 }).catch(() => {});
  await page.waitForTimeout(3000);
  // (1) "Mantener viva": además se abre Expediente Electrónico, que sí consulta al portal (como si
  // alguien usara la pestaña); solo abrir el Inicio podría no contar como actividad.
  if (!(await estaEnLogin(page))) {
    await page.goto(`${BASE}/dashboard/expediente-electronico`, { waitUntil: 'networkidle', timeout: 60000 }).catch(() => {});
    await page.waitForTimeout(2000);
  }
  const ses = estado.sesion || {};
  if (await estaEnLogin(page)) {
    const dur = ses.inicio && ses.ultimaVezViva ? horas(new Date(ses.ultimaVezViva) - new Date(ses.inicio)) : '?';
    console.log(`SESIÓN VENCIDA: el portal pide entrar otra vez. La sesión anterior duró al menos ${dur} h `
      + `(entró ${ses.inicio || '?'}, última vez viva ${ses.ultimaVezViva || '?'}).`);
    if (!ses.avisadoVencida) {
      const ok = await avisarCelular('Edomex: volver a entrar al Tribunal Electrónico',
        `La sesión del robot de Edomex venció (duró al menos ${dur} h). Abra entrar.bat en la carpeta del robot y entre al portal una vez.`);
      if (ok) {
        ses.avisadoVencida = true;
        ses.historial = [...(ses.historial || []), { inicio: ses.inicio, ultimaVezViva: ses.ultimaVezViva, horasAlMenos: dur }].slice(-30);
      }
      estado.sesion = ses;
      guardarJson(ESTADO_FILE, estado);
    }
    await captura(page, 'sesion_vencida');
    await context.close().catch(() => {});
    return { vencida: true, dur };
  }
  ses.ultimaVezViva = new Date().toISOString();
  estado.sesion = ses;
  guardarJson(ESTADO_FILE, estado);
  await guardarSesion(context, page);
  const dur = ses.inicio ? horas(Date.now() - new Date(ses.inicio)) : '?';
  console.log(`Sesión viva (lleva ${dur} h desde que se entró con entrar.bat).`);
  return { context, page, dur };
}

// ---------------- promociones ----------------
// Mismo criterio que edomex_correo: región por nombre del Tribunal.
function regionDe(texto) {
  const t = sinAcentos(texto);
  if (/ECATEPEC/.test(t)) return 'ECATEPEC';
  if (/TLALNEPANTLA|NAUCALPAN|CUAUTITLAN/.test(t)) return 'TLALNEPANTLA';
  if (/TOLUCA/.test(t)) return 'TOLUCA';
  if (/TEXCOCO/.test(t)) return 'TEXCOCO';
  return null;
}
const ORDINALES = { PRIMER: 1, PRIMERO: 1, SEGUNDO: 2, TERCER: 3, TERCERO: 3, CUARTO: 4, QUINTO: 5, SEXTO: 6 };
function ordinalDe(texto) {
  const t = sinAcentos(texto);
  for (const [k, v] of Object.entries(ORDINALES)) if (new RegExp(`\\b${k}\\b`).test(t)) return v;
  const m = /\b(\d+)\s*(?:O|ER|°|º)?\s*TRIBUNAL/.exec(t);
  return m ? parseInt(m[1], 10) : null;
}
function buscarEnSistema(porNumero, numero, tribunalPortal) {
  const cands = porNumero.get(normalizeExp(numero)) || [];
  const region = regionDe(tribunalPortal);
  const ord = ordinalDe(tribunalPortal);
  const enRegion = cands.filter((c) => regionDe(`${c.tribunal || ''} ${c.junta || ''}`) === region);
  if (enRegion.length <= 1) return enRegion[0] || null;
  return enRegion.find((c) => ordinalDe(c.tribunal || c.junta) === ord) || null;
}

async function abrirListaLaboral(page) {
  await page.goto(`${BASE}/dashboard/expediente-electronico`, { waitUntil: 'networkidle', timeout: 60000 }).catch(() => {});
  await page.waitForTimeout(2000);
  // Materia: viene en "CIVIL"; se cambia a LABORAL (ng-select o mat-select).
  const selector = page.locator('ng-select, mat-select, [role="combobox"]').first();
  if (await selector.count().catch(() => 0)) await selector.click({ timeout: 8000 }).catch(() => {});
  else await page.getByText('CIVIL', { exact: false }).first().click({ timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(800);
  const opcion = page.getByText(/^\s*LABORAL\s*$/).last();
  const okOpcion = await opcion.click({ timeout: 8000 }).then(() => true).catch(() => false);
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: /buscar/i }).first().click({ timeout: 8000 }).catch(() => {});
  const hayLista = await page.getByText(/TRIBUNAL LABORAL/i).first().waitFor({ timeout: 20000 }).then(() => true).catch(() => false);
  if (!hayLista) {
    console.log(`  AVISO: no apareció la lista de Tribunales laborales (opción LABORAL ${okOpcion ? 'sí' : 'NO'} se pudo elegir) -- revisa debug_edomex_lista.png.`);
    await captura(page, 'lista');
    const combos = await page.evaluate(() => Array.from(document.querySelectorAll('ng-select, mat-select, select, [role="combobox"]'))
      .map((e) => `${e.tagName}.${e.className}`.slice(0, 80)).join(' | ')).catch(() => '');
    console.log(`  (selectores en la página: ${combos || 'ninguno'})`);
  }
  return hayLista;
}

// Lee los nombres de Tribunal de la lista.
async function leerTribunales(page) {
  const textos = await page.getByText(/TRIBUNAL LABORAL DE LA REGION/i).allInnerTexts().catch(() => []);
  return [...new Set(textos.map((t) => t.trim()).filter(Boolean))];
}

// Expande un Tribunal y regresa los números de expediente que muestra.
async function expedientesDeTribunal(page, tribunal) {
  await page.getByText(tribunal, { exact: true }).first().click({ timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(2500);
  // Solo los que se ven (los de otros Tribunales pueden estar en la página, ocultos).
  const textos = await page.evaluate(() => Array.from(document.querySelectorAll('body *'))
    .filter((el) => el.children.length === 0 && el.offsetParent !== null && /EXPEDIENTE:\s*\d+\/\d{4}/i.test(el.textContent || ''))
    .map((el) => el.textContent)).catch(() => []);
  return [...new Set(textos.map((t) => (/(\d+\/\d{4})/.exec(t) || [])[1]).filter(Boolean))];
}

// Junta la lista de PROMOCIONES del Árbol: "04/11/2026 -- [17137/2026-PROMOCIÓN] RINDE INFORME".
async function leerPromocionesDelArbol(page) {
  const nodos = page.getByText(/\d{2}\/\d{2}\/\d{4}\s*--\s*\[\s*\d+\/\d{4}\s*-\s*PROMOCI/i);
  const n = await nodos.count().catch(() => 0);
  const out = [];
  for (let i = 0; i < n; i++) {
    const t = (await nodos.nth(i).innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
    const m = /(\d{2})\/(\d{2})\/(\d{4})\s*--\s*\[\s*(\d+\/\d{4})\s*-\s*PROMOCI[^\]]*\]\s*(.*)$/i.exec(t);
    if (m) out.push({ indice: i, fecha: `${m[1]}-${m[2]}-${m[3]}`, numero: m[4], titulo: m[5].slice(0, 80), texto: t });
  }
  return { nodos, lista: out };
}

// Captura el archivo que el visor carga al elegir un nodo/documento: respuesta
// PDF/imagen, o PDF en base64 dentro de una respuesta JSON (como el Federal).
function escucharArchivos(context) {
  const hallados = [];
  const vistas = [];
  const fn = async (resp) => {
    try {
      const tipoRecurso = resp.request().resourceType();
      if (['stylesheet', 'script', 'font', 'image'].includes(tipoRecurso) && !/pdf/i.test(resp.headers()['content-type'] || '')) return;
      const ct = (resp.headers()['content-type'] || '').toLowerCase();
      const buf = await resp.body().catch(() => null);
      vistas.push(`${resp.status()} ${tipoRecurso} ${ct || '?'} ${buf ? buf.length : '?'}b ${resp.url().slice(0, 110)}`);
      if (!buf) return;
      let archivo = tipoArchivo(buf) ? buf : null;
      if (!archivo && buf.length > 1000 && !/image|pdf|octet/.test(ct)) archivo = extraerArchivoBase64(buf.toString('utf8'));
      if (archivo && (tipoArchivo(archivo) === 'pdf' || archivo.length > 30000)) hallados.push(archivo);
    } catch (e) { /* nada */ }
  };
  context.on('response', fn);
  return { hallados, vistas, parar: () => context.off('response', fn) };
}

// Espera a que llegue un archivo distinto de los ya vistos; si no, prueba el botón de descarga.
async function obtenerArchivoActual(context, page, escucha, yaVistos) {
  for (let i = 0; i < 20; i++) {
    const nuevo = escucha.hallados.find((b) => !yaVistos.some((v) => v.equals(b)));
    if (nuevo) return nuevo;
    await page.waitForTimeout(1000);
  }
  // Respaldo: botón de descarga del visor (nubecita).
  const boton = page.locator('[title*="escarg" i], [aria-label*="escarg" i], [mattooltip*="escarg" i], button:has-text("cloud_download"), button:has-text("download")').first();
  if (await boton.count().catch(() => 0)) {
    const d = page.waitForEvent('download', { timeout: 30000 }).catch(() => null);
    await boton.click({ timeout: 5000 }).catch(() => {});
    const descarga = await d;
    if (descarga) {
      const ruta = await descarga.path().catch(() => null);
      const buf = ruta ? fs.readFileSync(ruta) : null;
      if (tipoArchivo(buf)) return buf;
    }
    const nuevo = escucha.hallados.find((b) => !yaVistos.some((v) => v.equals(b)));
    if (nuevo) return nuevo;
  }
  return null;
}

// Lista de "Documento 1, 2..." del visor.
async function opcionesDocumento(page) {
  const sel = page.getByText(/^\s*Documento\s+\d+\s*$/).first();
  if (!(await sel.count().catch(() => 0))) return { sel: null, total: 1 };
  await sel.click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(700);
  const total = await page.getByText(/^\s*Documento\s+\d+\s*$/).count().catch(() => 1);
  await page.keyboard.press('Escape').catch(() => {});
  return { sel, total: Math.max(1, total - 1) }; // el propio selector cuenta como uno
}

function nombrePromocion(promo, numeroExp, k, total, ext) {
  // Fecha del Árbol = fecha de PRESENTACIÓN de la promoción (confirmado por el Lic. 1-dic). El
  // sistema la lee del nombre ("_presentada_") para términos y aviso de contraparte, como el Federal.
  return `Promocion_EDOMEX_${sanitizar(promo.numero)}_presentada_${promo.fecha}_doc_${k}_de_${total}_Exp_${sanitizar(numeroExp)}.${ext}`;
}

async function procesarExpediente(context, page, match, numero, tribunal, estado, existentes, reloj) {
  const key = `${match.id}`;
  const entry = estado.expedientes[key] || { promosCompletas: [] };
  const { nodos, lista } = await leerPromocionesDelArbol(page);
  console.log(`    ${numero}: ${lista.length} promoción(es) en el Árbol.`);
  if (!lista.length) {
    if (!estado.arbolDiagnosticado) {
      estado.arbolDiagnosticado = true;
      const muestra = await page.evaluate(() => (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 600)).catch(() => '');
      console.log(`    (diagnóstico: texto de la página: "${muestra}")`);
      await captura(page, `arbol_${sanitizar(numero)}`);
    }
    return;
  }
  const r = { guardados: 0, fallaron: 0, porTiempo: 0 };
  for (const promo of lista) {
    if (entry.promosCompletas.includes(promo.numero)) continue;
    // Vieja = presentada hace más de 15 días según la fecha del Árbol: esas tienen tiempo
    // máximo por corrida (para ponerse al día sin alargar la sesión); las recientes no.
    const [dd, mm, aa] = promo.fecha.split('-').map(Number);
    const esVieja = (Date.now() - new Date(aa, mm - 1, dd).getTime()) > 15 * 86400000;
    if (esVieja && reloj.viejasMs >= PROMO_VIEJAS_MS) { r.porTiempo++; continue; }
    const t0 = Date.now();
    const escucha = escucharArchivos(context);
    const obtenidos = [];
    let completos = 0;
    let total = 1;
    try {
      await nodos.nth(promo.indice).click({ timeout: 10000 });
      await page.waitForTimeout(2500);
      const docs = await opcionesDocumento(page);
      total = docs.total;
      for (let k = 1; k <= total; k++) {
        const yaEsta = ['pdf', 'jpg', 'png'].some((x) => existentes.has(`${match.id}|${nombrePromocion(promo, numero, k, total, x)}`));
        if (k > 1 && docs.sel) {
          await docs.sel.click({ timeout: 5000 }).catch(() => {});
          await page.waitForTimeout(500);
          await page.getByText(new RegExp(`^\\s*Documento\\s+${k}\\s*$`)).last().click({ timeout: 5000 }).catch(() => {});
          await page.waitForTimeout(1500);
        }
        if (yaEsta) { completos++; continue; }
        const archivo = await obtenerArchivoActual(context, page, escucha, obtenidos);
        if (!archivo) {
          r.fallaron++;
          console.log(`      ${promo.numero} documento ${k} de ${total}: no se pudo bajar. [diagnóstico: respuestas tras el clic: ${escucha.vistas.slice(-8).join(' | ') || 'ninguna'}]`);
          await captura(page, `promo_${sanitizar(promo.numero)}_${k}`);
          continue;
        }
        obtenidos.push(archivo);
        const nombre = nombrePromocion(promo, numero, k, total, tipoArchivo(archivo));
        const id = await subirAlSistema(archivo, match.id, nombre);
        if (id) {
          existentes.add(`${match.id}|${nombre}`);
          completos++;
          r.guardados++;
          console.log(`      Promoción guardada en Documentos: ${nombre} (${(archivo.length / 1048576).toFixed(1)} MB)${esVieja ? ' (vieja, poniéndose al día)' : ''}.`);
        } else {
          r.fallaron++;
        }
      }
    } catch (e) {
      r.fallaron++;
      console.log(`      ${promo.numero}: ${e.message.split('\n')[0]} -- se reintenta en la siguiente corrida.`);
    } finally {
      escucha.parar();
      if (esVieja) reloj.viejasMs += Date.now() - t0;
    }
    if (completos === total) entry.promosCompletas.push(promo.numero);
  }
  estado.expedientes[key] = entry;
  guardarJson(ESTADO_FILE, estado);
  console.log(`    ${numero} promociones: ${r.guardados} archivo(s) guardado(s), ${r.fallaron} fallaron`
    + (r.porTiempo ? `, ${r.porTiempo} viejas para la siguiente corrida (tiempo máximo)` : '') + '.');
  return r;
}

async function revisarPromociones(context, page, estado) {
  const expedientes = (await axios.get(api('expedientes_monitorear.php'), hdr)).data.data.expedientes;
  const porNumero = new Map();
  for (const e of expedientes) {
    if (e.es_federal || !e.exp) continue;
    if (!regionDe(`${e.tribunal || ''} ${e.junta || ''}`)) continue;
    const k = normalizeExp(e.exp);
    if (!porNumero.has(k)) porNumero.set(k, []);
    porNumero.get(k).push(e);
  }
  console.log(`${[...porNumero.values()].flat().length} expediente(s) de Edomex en el sistema.`);
  let existentes = new Set();
  try {
    const d = (await axios.get(api('robot_avisos_sin_pdf.php'), { ...hdr, params: { fuente: 'edomex_local' } })).data.data || {};
    existentes = new Set(d.promociones_existentes || []);
    console.log(`Promociones que ya están en Documentos (todas las fuentes): ${existentes.size}.`);
  } catch (e) { console.log('  (no se pudo pedir la lista de promociones existentes: ' + e.message + ')'); }

  estado.expedientes = estado.expedientes || {};
  const reloj = { viejasMs: 0 };
  if (!(await abrirListaLaboral(page))) return 'no se pudo abrir la lista laboral';
  const tribunales = await leerTribunales(page);
  console.log(`  Tribunales en el portal: ${tribunales.join(' | ') || '(ninguno)'}`);
  let revisados = 0;
  for (const tribunal of tribunales) {
    if (!(await abrirListaLaboral(page))) break;
    const numeros = await expedientesDeTribunal(page, tribunal);
    const nuestros = numeros.filter((n) => buscarEnSistema(porNumero, n, tribunal));
    console.log(`  ${tribunal}: ${numeros.length} expediente(s) en el portal, ${nuestros.length} en el sistema.`);
    for (const numero of nuestros) {
      const match = buscarEnSistema(porNumero, numero, tribunal);
      if (!(await abrirListaLaboral(page))) break;
      await expedientesDeTribunal(page, tribunal);
      const ok = await page.getByText(new RegExp(`EXPEDIENTE:\\s*0*${numero.replace('/', '\\/')}`, 'i')).first()
        .click({ timeout: 10000 }).then(() => true).catch(() => false);
      // El expediente está abierto si se ve "Árbol" o cualquier renglón "fecha -- [N/AAAA-...]".
      const hayArbol = ok && await page.getByText(/\u00c1rbol|Arbol|\d{2}\/\d{2}\/\d{4}\s*--\s*\[/i).first()
        .waitFor({ timeout: 20000 }).then(() => true).catch(() => false);
      if (!hayArbol) {
        console.log(`    ${numero}: no se pudo abrir su Árbol -- se reintenta en la siguiente corrida.`);
        await captura(page, `abrir_${sanitizar(numero)}`);
        continue;
      }
      await page.waitForTimeout(2000);
      await procesarExpediente(context, page, match, numero, tribunal, estado, existentes, reloj);
      revisados++;
    }
  }
  return `${revisados} expediente(s) revisados`;
}

async function main() {
  if (!tomarCandado()) {
    if (!MODO_SOLO_SESION) console.log(new Date().toISOString(), 'Otra corrida del robot de Edomex está trabajando -- esta se salta.');
    if (MODO_ENTRAR) console.log('Espere un par de minutos y vuelva a abrir entrar.bat.');
    return;
  }
  try { await main2(); } finally { soltarCandado(); }
}

async function main2() {
  if (MODO_ENTRAR) return modoEntrar();
  console.log(new Date().toISOString(), MODO_SOLO_SESION ? 'Mantener viva la sesión (Edomex)...' : 'Iniciando robot del Tribunal Electrónico Edomex...');
  const estado = cargarJson(ESTADO_FILE, {});
  if (!estado.sesion || !estado.sesion.inicio) {
    console.log('Todavía no se ha entrado nunca con entrar.bat -- abra entrar.bat y entre al portal una vez.');
    await reportarHeartbeat(false, 'Falta entrar una vez con entrar.bat');
    return;
  }
  const s = await revisarSesion(estado);
  if (s.vencida) { await reportarHeartbeat(false, `Sesión vencida (duró al menos ${s.dur} h). Abrir entrar.bat.`); return; }
  let resumen = `Sesión viva (${s.dur} h).`;
  if (!MODO_SOLO_SESION) {
    try { resumen += ' ' + await revisarPromociones(s.context, s.page, estado); }
    catch (e) { console.log('Error revisando promociones: ' + e.message); resumen += ' Error en promociones: ' + e.message; await captura(s.page, 'error'); }
    await guardarSesion(s.context, s.page).catch(() => {});
  }
  await s.context.close().catch(() => {});
  console.log('Listo. ' + resumen);
  // El "mantener viva" (cada 20 min) no reporta al panel cuando todo está bien, para no tapar el
  // resumen de la corrida grande; solo reporta si la sesión venció (arriba).
  if (!MODO_SOLO_SESION) await reportarHeartbeat(true, resumen);
}

main().catch(async (err) => {
  console.error('Error en el robot del Tribunal Electrónico Edomex:', err.message);
  await reportarHeartbeat(false, 'Error: ' + err.message);
  process.exit(1);
});
