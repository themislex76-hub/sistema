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
const ESTADO_FILE = path.join(__dirname, 'procesados_edomex_tribunal.json');
const MODO_ENTRAR = process.argv.includes('--entrar');
const MODO_SOLO_SESION = process.argv.includes('--solo-sesion');
// (1-dic) ver.bat: abre la ventana del robot con la sesión guardada SIN que el robot haga nada, para que una persona
// abra un expediente a mano; se anota en robot.log qué le pide la página al portal (sin claves) para comparar.
const MODO_VER = process.argv.includes('--ver');
const PROMO_VIEJAS_MS = 10 * 60 * 1000; // tiempo máx. por corrida para ponerse al día con lo viejo (todo el Árbol)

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
async function subirAlSistema(buffer, expedienteId, nombre, categoria = 'promocion') {
  for (let intento = 1; intento <= 3; intento++) {
    try {
      const res = await axios.post(api('documentos_subir_robot.php'), {
        expediente_id: expedienteId, nombre_archivo: nombre, contenido_base64: buffer.toString('base64'), categoria,
      }, { ...hdr, maxBodyLength: Infinity, maxContentLength: Infinity });
      const d = (res.data && res.data.data) || {};
      // Versión vieja del servidor: guardaba bien pero contestaba id 0 (201). Se cuenta como guardado.
      if (res.data && res.data.ok && d.id === 0) return { id: -1, yaExistia: false };
      if (!d.id) console.log(`      (el sistema no confirmó el guardado de ${nombre}: ${String(typeof res.data === 'string' ? res.data : JSON.stringify(res.data)).replace(/\s+/g, ' ').slice(0, 200)})`);
      return d.id ? { id: d.id, yaExistia: !!d.ya_existia } : null;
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
    // (1-dic, en vivo) Si la corrida anterior se cerró a mano (ventana negra cerrada), el candado se quedaba y
    // entrar.bat no hacía nada por 90 min. Ahora: si el programa que lo dejó ya no existe, el candado no cuenta.
    const pid = parseInt(fs.readFileSync(CANDADO_FILE, 'utf8'), 10);
    let vivo = true;
    if (pid) { try { process.kill(pid, 0); } catch (e) { vivo = e.code === 'EPERM'; } }
    if (vivo && Date.now() - t < 90 * 60 * 1000) return false;
  } catch (e) { /* no existe */ }
  fs.writeFileSync(CANDADO_FILE, String(process.pid));
  return true;
}
function soltarCandado() { try { fs.unlinkSync(CANDADO_FILE); } catch (e) { /* nada */ } }

// ---------------- sesión (una por cuenta) ----------------
// (1 dic 2026, pedido del Lic.) El robot trabaja con TODAS las cuentas guardadas en el sistema
// ("Correo Edomex" en Mi cuenta = mismo usuario/contraseña del Tribunal Electrónico). Cada cuenta
// tiene su propia sesión guardada en cuentas/<id>/ (el captcha se da por cuenta).
async function obtenerCuentas() {
  const cuentas = (await axios.get(api('edomex_correo_credenciales_listar.php'), hdr)).data.data.cuentas || [];
  // (1 dic 2026, visto en vivo) En "Mi cuenta" el usuario está guardado como correo ("4455282@..."), pero el
  // Tribunal Electrónico lo pide SOLO con la parte de antes de la "@" (si no: "credenciales incorrectas").
  return cuentas.map((c) => ({ id: String(c.usuario_id), nombre: c.nombre,
    usuario: String(c.edomex_correo_usuario || '').split('@')[0].trim(), password: c.edomex_correo_password }));
}
function dirCuenta(cuenta) {
  const d = path.join(__dirname, 'cuentas', cuenta.id);
  fs.mkdirSync(d, { recursive: true });
  return d;
}
function estadoSesion(estado, cuenta) {
  estado.cuentas = estado.cuentas || {};
  estado.cuentas[cuenta.id] = estado.cuentas[cuenta.id] || {};
  estado.cuentas[cuenta.id].nombre = cuenta.nombre;
  return estado.cuentas[cuenta.id];
}

async function abrirNavegador(visible, cuenta) {
  const dir = dirCuenta(cuenta);
  const opciones = { headless: !visible, acceptDownloads: true, viewport: { width: 1366, height: 900 } };
  let context;
  try { context = await chromium.launchPersistentContext(path.join(dir, 'perfil_navegador'), { ...opciones, channel: 'chrome' }); }
  catch (e) { context = await chromium.launchPersistentContext(path.join(dir, 'perfil_navegador'), opciones); }
  // Las cookies "de sesión" se pierden al cerrar el navegador: se vuelven a poner
  // desde sesion_guardada.json, junto con el sessionStorage del portal.
  const guardada = cargarJson(path.join(dir, 'sesion_guardada.json'), null);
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
// (1 dic 2026, visto en vivo) Con el Chrome instalado, la primera pestaña que abre el navegador a veces se
// cierra sola ("Target page, context or browser has been closed"). Se abre SIEMPRE una pestaña propia.
async function paginaPropia(context) {
  const page = await context.newPage();
  for (const p of context.pages()) if (p !== page) await p.close().catch(() => {});
  return page;
}
async function guardarSesion(context, page, cuenta) {
  const cookies = await context.cookies().catch(() => []);
  const almac = await page.evaluate(() => ({
    local: Object.fromEntries(Object.entries(localStorage)), session: Object.fromEntries(Object.entries(sessionStorage)),
  })).catch(() => ({ local: {}, session: {} }));
  guardarJson(path.join(dirCuenta(cuenta), 'sesion_guardada.json'), { cookies, local: almac.local, session: almac.session, guardada_en: new Date().toISOString() });
}
async function estaEnLogin(page) {
  if (/\/auth\/login/i.test(page.url())) return true;
  return (await page.locator('input[type="password"]').count().catch(() => 0)) > 0;
}

// (1 dic 2026) En vivo, la 2a ventana quedó con los campos vacíos: el portal (Angular) terminó de
// cargar DESPUÉS de que el robot escribió y los borró. Ahora: espera a que cargue, usa solo campos
// VISIBLES, revisa que sí se quedó escrito y, si no, vuelve a escribir.
async function camposLogin(page) {
  const usuario = page.locator('input:visible:not([type="password"]):not([type="hidden"]):not([type="checkbox"])').first();
  const password = page.locator('input[type="password"]:visible').first();
  return { usuario, password };
}
async function llenarCredenciales(page, cuenta) {
  await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});
  for (let intento = 1; intento <= 6; intento++) {
    try {
      const { usuario, password } = await camposLogin(page);
      await usuario.waitFor({ state: 'visible', timeout: 15000 });
      await page.waitForTimeout(1500);
      await usuario.fill(cuenta.usuario);
      await password.fill(cuenta.password);
      await page.waitForTimeout(1500);
      if ((await usuario.inputValue()) === cuenta.usuario && (await password.inputValue()) === cuenta.password) {
        console.log(`  Usuario y contraseña de ${cuenta.nombre} llenados. Falta: palomear "No soy un robot" y dar clic en INICIAR SESIÓN.`);
        return true;
      }
    } catch (e) { /* se reintenta */ }
    await page.waitForTimeout(1000 * intento);
  }
  console.log(`  (No se pudieron dejar escritos usuario y contraseña de ${cuenta.nombre}; se seguirá intentando mientras la ventana esté abierta.)`);
  return false;
}
// Mientras se espera a la persona: si los dos campos se vaciaron (el portal recargó), se vuelven a llenar.
// Si la persona ya escribió algo, no se toca.
async function rellenarSiSeVacio(page, cuenta) {
  try {
    if (!(await estaEnLogin(page))) return;
    const { usuario, password } = await camposLogin(page);
    if (!(await usuario.count()) || !(await password.count())) return;
    if ((await usuario.inputValue()) === '' && (await password.inputValue()) === '') {
      await usuario.fill(cuenta.usuario);
      await password.fill(cuenta.password);
      console.log(`  (los campos de ${cuenta.nombre} se habían vaciado; se volvieron a llenar)`);
    }
  } catch (e) { /* nada */ }
}

// ENTRAR: abre una ventana por cada cuenta cuya sesión NO esté viva (una tras otra), llena usuario y
// contraseña, la persona da el captcha e Iniciar sesión, y en ese momento se baja lo pendiente.
async function modoEntrar() {
  console.log(new Date().toISOString(), 'ENTRAR: se revisa qué cuentas necesitan entrar al portal.');
  const estado = cargarJson(ESTADO_FILE, {});
  const cuentas = await obtenerCuentas();
  if (!cuentas.length) { console.log('No hay cuentas de "Correo Edomex" guardadas en el sistema (Mi cuenta).'); return; }
  let entraron = 0;
  for (const cuenta of cuentas) {
   try {
    const viva = await revisarSesion(estado, cuenta, { sinAviso: true });
    if (!viva.vencida) {
      console.log(`  ${cuenta.nombre}: su sesión sigue viva, no hace falta entrar.`);
      await viva.context.close().catch(() => {});
      continue;
    }
    console.log(`  ${cuenta.nombre}: se abre la ventana del portal para entrar.`);
    const context = await abrirNavegador(true, cuenta);
    const page = await paginaPropia(context);
    await page.goto(`${BASE}/auth/login`, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
    // Usuario y contraseña salen del sistema; el "No soy un robot" e "Iniciar sesión" los da la
    // persona: eso NO lo hace el robot.
    await llenarCredenciales(page, cuenta);
    console.log('  Esperando a que entre (hasta 10 minutos)...');
    let entro = false;
    for (let i = 0; i < 600 && !entro; i++) {
      await page.waitForTimeout(1000);
      if (page.isClosed()) break;
      entro = /\/dashboard/i.test(page.url()) && !(await estaEnLogin(page));
      if (!entro && i % 3 === 0) await rellenarSiSeVacio(page, cuenta);
    }
    if (!entro) {
      console.log(`  ${cuenta.nombre}: no se detectó la entrada (se cerró la ventana o pasaron 10 minutos). Se sigue con la siguiente cuenta.`);
      await context.close().catch(() => {});
      continue;
    }
    await page.waitForTimeout(3000);
    await guardarSesion(context, page, cuenta);
    const ses = estadoSesion(estado, cuenta);
    Object.assign(ses, { inicio: new Date().toISOString(), ultimaVezViva: new Date().toISOString(), avisadoVencida: false });
    guardarJson(ESTADO_FILE, estado);
    entraron++;
    console.log(`  Sesión de ${cuenta.nombre} guardada. Ahora mismo se revisa y baja lo nuevo -- NO cierre la ventana del portal.`);
    try { await revisarPromociones(context, page, estado, cuenta); }
    catch (e) { console.log('  Error revisando el Árbol: ' + e.message); await captura(page, 'error'); }
    await guardarSesion(context, page, cuenta).catch(() => {});
    await context.close().catch(() => {});
   } catch (e) {
    console.log(`  ${cuenta.nombre}: error (${e.message.split('\n')[0]}) -- se sigue con la siguiente cuenta.`);
   }
  }
  console.log(`LISTO: ${entraron} cuenta(s) entraron y se revisaron. Ya puede cerrar la ventana.`);
  await reportarHeartbeat(true, `entrar.bat: ${entraron} cuenta(s) entraron.`);
}

// Revisa la sesión de UNA cuenta. Regresa {context, page, dur} si sigue viva, o {vencida, dur}.
async function revisarSesion(estado, cuenta, { sinAviso = false } = {}) {
  const ses = estadoSesion(estado, cuenta);
  if (!ses.inicio) return { vencida: true, nunca: true, dur: '0' };
  const context = await abrirNavegador(false, cuenta);
  const page = await paginaPropia(context);
  await page.goto(`${BASE}/dashboard/inicio`, { waitUntil: 'networkidle', timeout: 60000 }).catch(() => {});
  await page.waitForTimeout(3000);
  // "Mantener viva": además se abre Expediente Electrónico, que sí consulta al portal (como si
  // alguien usara la pestaña); solo abrir el Inicio podría no contar como actividad.
  if (!(await estaEnLogin(page))) {
    await page.goto(`${BASE}/dashboard/expediente-electronico`, { waitUntil: 'networkidle', timeout: 60000 }).catch(() => {});
    await page.waitForTimeout(2000);
  }
  // (1 dic 2026, visto en vivo) Falsa alarma: a las 07:11 marcó las 2 sesiones como vencidas y a las 07:12 estaban
  // vivas. El portal a veces pasa un instante por la pantalla de entrada. Antes de declarar "vencida" se espera y
  // se vuelve a revisar 2 veces.
  for (let k = 0; k < 2 && (await estaEnLogin(page)); k++) {
    await page.waitForTimeout(5000);
    await page.goto(`${BASE}/dashboard/inicio`, { waitUntil: 'networkidle', timeout: 60000 }).catch(() => {});
    await page.waitForTimeout(4000);
  }
  if (await estaEnLogin(page)) {
    const dur = ses.inicio && ses.ultimaVezViva ? horas(new Date(ses.ultimaVezViva) - new Date(ses.inicio)) : '?';
    if (!sinAviso) {
      console.log(`  ${cuenta.nombre}: SESIÓN VENCIDA. Duró al menos ${dur} h (entró ${ses.inicio}, última vez viva ${ses.ultimaVezViva}).`);
      if (!ses.avisadoVencida) {
        const ok = await avisarCelular(`Edomex: volver a entrar (${cuenta.nombre})`,
          `Venció la sesión del Tribunal Electrónico de ${cuenta.nombre} (duró al menos ${dur} h). Abra entrar.bat en la carpeta del robot: llena solo usuario y contraseña; usted da "No soy un robot" e Iniciar sesión.`);
        if (ok) {
          ses.avisadoVencida = true;
          ses.historial = [...(ses.historial || []), { inicio: ses.inicio, ultimaVezViva: ses.ultimaVezViva, horasAlMenos: dur }].slice(-30);
        }
      }
      guardarJson(ESTADO_FILE, estado);
      await captura(page, `sesion_vencida_${cuenta.id}`);
    }
    await context.close().catch(() => {});
    return { vencida: true, dur };
  }
  ses.ultimaVezViva = new Date().toISOString();
  if (ses.avisadoVencida) { ses.avisadoVencida = false; console.log(`  ${cuenta.nombre}: estaba marcada como vencida pero sigue viva (falsa alarma); se corrige.`); }
  guardarJson(ESTADO_FILE, estado);
  await guardarSesion(context, page, cuenta);
  const dur = horas(Date.now() - new Date(ses.inicio));
  console.log(`  ${cuenta.nombre}: sesión viva (lleva ${dur} h).`);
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

// (1 dic 2026, visto en vivo por el Lic.) Al abrir Expediente Electrónico el portal trae "CIVIL" puesto,
// busca solo y sale una ventana "Advertencia -- No se pudo localizar información..." con botón Aceptar.
// Hay que: Aceptar, quitar CIVIL con su ⊗, elegir LABORAL (Región: TODAS) y BUSCAR.
async function cerrarAdvertencias(page) {
  for (let i = 0; i < 3; i++) {
    const b = page.getByRole('button', { name: /^\s*aceptar\s*$/i }).first();
    if (!(await b.isVisible().catch(() => false))) return;
    await b.click({ timeout: 3000 }).catch(() => {});
    await page.waitForTimeout(700);
  }
}
// El campo (ng-select / mat-select / combobox) que va después de la etiqueta "Materia" o "Región".
function campoDe(page, etiqueta) {
  return page.locator(`xpath=(//*[normalize-space(text())="${etiqueta}*" or normalize-space(text())="${etiqueta}" or starts-with(normalize-space(text()),"${etiqueta}")]`
    + '/following::*[self::ng-select or self::mat-select or @role="combobox" or self::select][1])[1]');
}
async function textoDe(loc) { return ((await loc.innerText().catch(() => '')) || '').replace(/\s+/g, ' ').trim(); }
async function elegirOpcion(page, campo, valor) {
  await campo.click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(600);
  const input = campo.locator('input').first();
  if (await input.count().catch(() => 0)) await input.fill(valor).catch(() => {});
  await page.waitForTimeout(600);
  const candidatos = [
    page.locator('.ng-dropdown-panel .ng-option, mat-option, [role="option"]').filter({ hasText: new RegExp(`^\\s*${valor}\\s*$`, 'i') }).first(),
    page.getByText(new RegExp(`^\\s*${valor}\\s*$`, 'i')).last(),
  ];
  for (const c of candidatos) {
    if (await c.isVisible().catch(() => false)) { await c.click({ timeout: 5000 }).catch(() => {}); await page.waitForTimeout(600); return true; }
  }
  if (await input.count().catch(() => 0)) { await input.press('Enter').catch(() => {}); await page.waitForTimeout(600); }
  return false;
}
// (1 dic 2026, visto en vivo) Los campos son menús PrimeNG (p-multiselect / p-dropdown). En orden: el 1o es
// Materia (trae la ficha "CIVIL ⊗"), el 2o es Región (ya viene en TODAS). La versión anterior agarraba el de
// Región creyendo que era Materia ("campo Materia dice: TODAS").
async function menusPrime(page) {
  let l = page.locator('p-multiselect, p-dropdown');
  if (!(await l.count().catch(() => 0))) l = page.locator('.p-multiselect, .p-dropdown');
  return l;
}
async function panelOpcion(page, valor) {
  return page.locator('.p-multiselect-panel li, .p-dropdown-panel li, .p-overlay li, li[role="option"], [role="option"]')
    .filter({ hasText: new RegExp(`^\\s*${valor}\\s*$`, 'i') }).first();
}
async function opcionMarcada(op) {
  return op.evaluate((e) => e.getAttribute('aria-selected') === 'true' || e.classList.contains('p-highlight')
    || !!e.querySelector('.p-highlight, .pi-check, [data-p-highlight="true"]')).catch(() => false);
}
// Clic "a prueba de tapaderas": normal, luego forzado, luego el evento directo en el elemento.
async function clicSeguro(page, loc) {
  if (await loc.click({ timeout: 2500 }).then(() => true).catch(() => false)) return true;
  if (await loc.click({ timeout: 2500, force: true }).then(() => true).catch(() => false)) return true;
  return loc.evaluate((e) => { for (const t of ['mousedown', 'mouseup', 'click']) e.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window })); return true; }).catch(() => false);
}
async function fichasMateria(materia) {
  return (await materia.locator('.p-multiselect-token-label').allInnerTexts().catch(() => [])).map((t) => t.trim().toUpperCase());
}
// Espera hasta ~10 s a que el portal termine su búsqueda automática (con CIVIL) y cierra la Advertencia
// cada vez que salga; termina cuando pasan 2 s seguidos sin Advertencia.
async function esperarYCerrarAdvertencias(page) {
  let quieto = 0;
  for (let i = 0; i < 20 && quieto < 4; i++) {
    const b = page.getByRole('button', { name: /^\s*aceptar\s*$/i }).first();
    if (await b.isVisible().catch(() => false)) { await clicSeguro(page, b); quieto = 0; }
    else quieto++;
    await page.waitForTimeout(500);
  }
}
// (1 dic 2026, CAUSA ENCONTRADA con el diagnóstico de red) Aunque en pantalla queda "LABORAL", la página le sigue
// pidiendo al servidor la materia 1 (CIVIL): GET tribunalelectronicobk.../api/expedientes-autorizados?cveMateria[]=1
// → data: []. Arreglo: el robot corrige esa petición al vuelo y pide la clave de LABORAL. La clave se toma de la
// lista de materias que manda el portal al cargar; si no se ve, se prueban claves hasta que salen Tribunales
// laborales, y se guarda en procesados_edomex_tribunal.json (cveLaboral) para las siguientes veces.
const CTL_MATERIA = { forzar: null, catalogo: null, ultimaRespuesta: null };
const PAGINAS_CON_RUTA = new WeakSet();
function buscarClaveLaboral(obj) {
  const pila = [obj];
  while (pila.length) {
    const v = pila.pop();
    if (Array.isArray(v)) { pila.push(...v); continue; }
    if (v && typeof v === 'object') {
      const vals = Object.entries(v);
      if (vals.some(([, x]) => typeof x === 'string' && /^\s*LABORAL\s*$/i.test(x))) {
        const clave = vals.find(([k, x]) => /cve|^id|clave/i.test(k) && (typeof x === 'number' || /^\d+$/.test(String(x))));
        if (clave) return String(clave[1]);
      }
      pila.push(...Object.values(v));
    }
  }
  return null;
}
async function prepararRutaMateria(page) {
  if (PAGINAS_CON_RUTA.has(page)) return;
  PAGINAS_CON_RUTA.add(page);
  page.on('response', async (resp) => {
    try {
      const url = resp.url();
      if (!/\/api\//i.test(url)) return;
      const ct = resp.headers()['content-type'] || '';
      if (!/json/i.test(ct)) return;
      const datos = await resp.json().catch(() => null);
      if (!datos) return;
      if (/expedientes-autorizados/i.test(url)) {
        CTL_MATERIA.ultimaRespuesta = { url: url.slice(0, 200), n: Array.isArray(datos.data) ? datos.data.length : '?' };
        if (Array.isArray(datos.data) && datos.data.length) CTL_MATERIA.listaPortal = datos.data;
        // Diagnóstico (una vez): cómo viene UN expediente en la lista (para ver qué datos usa la página al abrirlo).
        if (!CTL_MATERIA.muestraLista && Array.isArray(datos.data) && datos.data.length) {
          const t = datos.data[0];
          const e = Array.isArray(t.expediente) ? t.expediente[0] : t;
          CTL_MATERIA.muestraLista = true;
          console.log(`  [diagnóstico lista] tribunal: ${JSON.stringify(Object.fromEntries(Object.entries(t).filter(([k]) => k !== 'expediente'))).slice(0, 300)} | expediente: ${JSON.stringify(e).slice(0, 600)}`);
        }
        return;
      }
      if (!CTL_MATERIA.catalogo) {
        const c = buscarClaveLaboral(datos);
        if (c) { CTL_MATERIA.catalogo = c; console.log(`  (clave de LABORAL según el catálogo del portal: ${c}, de ${url.replace(/\?.*$/, '').slice(-80)})`); }
      }
    } catch (e) { /* nada */ }
  });
  // (1 dic 2026, 1a corrida con clave 8) La lista ya sale, pero el Árbol de cada expediente salía "Sin registros":
  // probablemente la página también pide el Árbol con la materia 1 (CIVIL). Ahora se corrige CUALQUIER petición al
  // servidor del portal que lleve cveMateria=1 (en la dirección o en los datos JSON), no solo la de la lista.
  await page.route(/\/api\//i, (route) => {
    try {
      const f = CTL_MATERIA.forzar;
      const rq = route.request();
      if (!f) return route.continue();
      const u = new URL(rq.url());
      const esLista = /expedientes-autorizados/i.test(u.pathname);
      const cambios = {};
      const claves = [...u.searchParams.keys()].filter((k) => /^(cve)?materia/i.test(k));
      if (claves.length && (esLista || claves.some((k) => u.searchParams.getAll(k).includes('1')))) {
        const nueva = new URL(u.origin + u.pathname);
        for (const [k, v] of u.searchParams.entries()) {
          if (/^(cve)?materia/i.test(k)) { if (esLista || v === '1') nueva.searchParams.append(k, esLista ? f : f); else nueva.searchParams.append(k, v); }
          else nueva.searchParams.append(k, v);
        }
        if (esLista) { // en la lista: una sola materia, LABORAL
          const solo = new URL(u.origin + u.pathname);
          for (const [k, v] of u.searchParams.entries()) if (!/^(cve)?materia/i.test(k)) solo.searchParams.append(k, v);
          solo.searchParams.append('cveMateria[]', f);
          cambios.url = solo.toString();
        } else cambios.url = nueva.toString();
      }
      const cuerpo = rq.postData();
      if (cuerpo && /materia/i.test(cuerpo)) {
        try {
          const j = JSON.parse(cuerpo);
          let toco = false;
          const recorrer = (o) => {
            if (!o || typeof o !== 'object') return;
            for (const k of Object.keys(o)) {
              if (/^(cve)?materia$/i.test(k)) {
                if (String(o[k]) === '1') { o[k] = typeof o[k] === 'number' ? Number(f) : f; toco = true; }
                else if (Array.isArray(o[k]) && o[k].map(String).includes('1')) { o[k] = o[k].map((x) => (String(x) === '1' ? (typeof x === 'number' ? Number(f) : f) : x)); toco = true; }
              } else recorrer(o[k]);
            }
          };
          recorrer(j);
          if (toco) cambios.postData = JSON.stringify(j);
        } catch (e) { /* no es JSON */ }
      }
      const hdrs = rq.headers();
      const hMat = Object.keys(hdrs).filter((k) => /materia/i.test(k) && String(hdrs[k]) === '1');
      if (hMat.length) { cambios.headers = { ...hdrs }; for (const k of hMat) cambios.headers[k] = f; }
      if (!esLista && (cambios.url || cambios.postData || cambios.headers) && !CTL_MATERIA.avisado) {
        CTL_MATERIA.avisado = true;
        console.log(`  (también se corrige la materia en: ${u.pathname.slice(-60)})`);
      }
      return route.continue(cambios);
    } catch (e) { return route.continue(); }
  });
}

async function abrirListaLaboral(page) {
  await prepararRutaMateria(page);
  await page.goto(`${BASE}/dashboard/expediente-electronico`, { waitUntil: 'networkidle', timeout: 60000 }).catch(() => {});
  await esperarYCerrarAdvertencias(page);
  const pasos = [];
  let materia = page.locator('#cveMateria-multiselect.p-multiselect, .p-multiselect').first();
  if (!(await materia.count().catch(() => 0))) materia = campoDe(page, 'Materia');
  pasos.push(`al entrar: [${(await fichasMateria(materia)).join(',')}]`);
  // 1) Quitar las fichas que no sean LABORAL (CIVIL) con su ⊗.
  for (let vuelta = 0; vuelta < 4; vuelta++) {
    const fichas = materia.locator('.p-multiselect-token').filter({ hasNotText: /LABORAL/i });
    if (!(await fichas.count().catch(() => 0))) break;
    await clicSeguro(page, fichas.first().locator('.p-multiselect-token-icon'));
    await page.waitForTimeout(700);
    await esperarYCerrarAdvertencias(page);
  }
  pasos.push(`tras quitar: [${(await fichasMateria(materia)).join(',')}]`);
  // 2) Abrir el menú y marcar LABORAL. (2a corrida en vivo: CIVIL ya se quitó, pero el menú no se abrió.)
  //    Se prueba como lo haría una persona: clic real del mouse en el centro del campo; luego en la flechita;
  //    luego teclado. La opción LABORAL se busca en TODA la pantalla (el menú se pinta fuera del campo).
  // 4a corrida en vivo: el menú SÍ se abre (está el panel ".p-multiselect-panel" y su cajita de búsqueda), pero el
  // renglón no se encontraba con texto exacto. Ahora: escribir LABORAL en la cajita del menú y dar clic al renglón
  // que CONTENGA "LABORAL" (clic real de mouse).
  const panel = page.locator('.p-multiselect-panel').first();
  const renglonLaboral = () => panel.locator('li').filter({ hasText: /LABORAL/i }).first();
  if (!(await fichasMateria(materia)).includes('LABORAL')) {
    const intentos = [
      async () => { const c = await materia.boundingBox().catch(() => null); if (c) await page.mouse.click(c.x + c.width / 2, c.y + c.height / 2); },
      async () => { const t = await materia.locator('.p-multiselect-trigger').first().boundingBox().catch(() => null); if (t) await page.mouse.click(t.x + t.width / 2, t.y + t.height / 2); },
      async () => { await clicSeguro(page, materia.locator('.p-multiselect-label-container, .p-multiselect-label').first()); },
      async () => { await materia.locator('input').first().focus().catch(() => {}); await page.keyboard.press('Enter').catch(() => {}); },
    ];
    let abierto = await panel.isVisible().catch(() => false);
    for (let k = 0; k < intentos.length && !abierto; k++) {
      await esperarYCerrarAdvertencias(page);
      await intentos[k]();
      await page.waitForTimeout(1000);
      abierto = await panel.isVisible().catch(() => false);
      if (abierto) pasos.push(`menú abierto (intento ${k + 1})`);
    }
    if (!abierto) pasos.push('menú NO se abrió');
    // Cajita de búsqueda del menú.
    const filtro = panel.locator('input[type="text"], input.p-multiselect-filter, .p-multiselect-filter-container input').first();
    if (await filtro.isVisible().catch(() => false)) {
      await filtro.fill('LABORAL').catch(() => {});
      await page.waitForTimeout(1000);
      pasos.push('escribió LABORAL en la cajita');
    }
    const textos = (await panel.locator('li').allInnerTexts().catch(() => [])).map((t) => t.replace(/\s+/g, ' ').trim()).filter(Boolean);
    pasos.push(`renglones del menú: [${textos.slice(0, 12).join(', ')}]`);
    const op = renglonLaboral();
    if (await op.count().catch(() => 0)) {
      const caja = await op.boundingBox().catch(() => null);
      if (caja) await page.mouse.click(caja.x + Math.min(20, caja.width / 2), caja.y + caja.height / 2);
      else await clicSeguro(page, op);
      await page.waitForTimeout(1000);
      if (!(await fichasMateria(materia)).includes('LABORAL')) { await clicSeguro(page, op); await page.waitForTimeout(1000); }
      if (!(await fichasMateria(materia)).includes('LABORAL')) { await clicSeguro(page, op.locator('.p-checkbox-box, .p-checkbox, span').first()); await page.waitForTimeout(1000); }
    } else if (await filtro.isVisible().catch(() => false)) {
      await filtro.press('Enter').catch(() => {});
      await page.waitForTimeout(1000);
    }
    if (!(await fichasMateria(materia)).includes('LABORAL')) {
      const html = await panel.evaluate((e) => e.outerHTML.replace(/\s+/g, ' ').slice(0, 900)).catch(() => '');
      pasos.push(`HTML del menú: ${html || '(no hay)'}`);
    }
    await page.keyboard.press('Escape').catch(() => {});
    await page.waitForTimeout(600);
  }
  const fichasFinal = await fichasMateria(materia);
  pasos.push(`al final: [${fichasFinal.join(',')}]`);
  // 3) Región y BUSCAR. 6a corrida en vivo: con [LABORAL] y Región mostrando "TODAS", el portal contestó "No se pudo
  //    localizar información". Probable: al cambiar la Materia el portal recarga las Regiones por dentro y la que se
  //    ve ya no vale. Ahora: esperar a que cargue, volver a ESCOGER "TODAS" de la lista y BUSCAR; si sale la
  //    Advertencia, otra vuelta.
  const region = page.locator('.p-dropdown').first();
  const txtRegion = async () => (await textoDe(region)).replace(/[×✕⊗]/g, '').trim();
  const escogerTodas = async () => {
    await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(1500);
    if (!(await region.count().catch(() => 0))) return 'sin campo Región';
    const c = await region.locator('.p-dropdown-trigger').first().boundingBox().catch(() => null) || await region.boundingBox().catch(() => null);
    if (c) await page.mouse.click(c.x + c.width / 2, c.y + c.height / 2); else await clicSeguro(page, region);
    await page.waitForTimeout(1200);
    const ops = page.locator('.p-dropdown-panel li, .p-dropdown-items li').filter({ hasText: /\S/ });
    const textos = (await ops.allInnerTexts().catch(() => [])).map((t) => t.replace(/\s+/g, ' ').trim());
    const todas = page.locator('.p-dropdown-panel li, .p-dropdown-items li').filter({ hasText: /TODAS/i }).first();
    if (await todas.count().catch(() => 0)) {
      const t = await todas.boundingBox().catch(() => null);
      if (t) await page.mouse.click(t.x + t.width / 2, t.y + t.height / 2); else await clicSeguro(page, todas);
    } else {
      await page.keyboard.press('Escape').catch(() => {});
    }
    await page.waitForTimeout(1000);
    return `opciones región: [${textos.slice(0, 8).join(', ')}] → "${await txtRegion()}"`;
  };
  // (1 dic 2026) Diagnóstico: qué le pide la página a su servidor al dar BUSCAR (para comparar con la búsqueda a
  // mano y, si conviene, pedir la lista directo). Solo método, dirección, datos enviados y el inicio de la respuesta;
  // nunca las cookies ni el token.
  const red = [];
  const verPeticion = async (resp) => {
    try {
      const rq = resp.request();
      if (!['xhr', 'fetch'].includes(rq.resourceType())) return;
      const cuerpo = (await resp.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300);
      red.push(`${rq.method()} ${rq.url().replace(BASE, '').slice(0, 160)} datos=${(rq.postData() || '').slice(0, 300)} → ${resp.status()} ${cuerpo}`);
    } catch (e) { /* nada */ }
  };
  page.on('response', verPeticion);
  let respuesta = '';
  const estadoArchivo = cargarJson(ESTADO_FILE, {});
  // Con la clave ya conocida (8 en vivo, 1-dic) solo se usa esa, con 3 intentos: en vivo, cuando el permiso del
  // portal caducó a la media hora (lo renueva solo), el robot pasó a probar otras claves y se perdió la lista.
  const conocida = estadoArchivo.cveLaboral || CTL_MATERIA.catalogo;
  const candidatas = conocida ? [String(conocida), String(conocida), String(conocida)]
    : [...new Set(Array.from({ length: 19 }, (_, k) => String(k + 2)))];
  await escogerTodas();
  for (const cand of candidatas) {
    CTL_MATERIA.forzar = cand;
    CTL_MATERIA.ultimaRespuesta = null;
    await esperarYCerrarAdvertencias(page);
    const boton = page.getByRole('button', { name: /buscar/i }).first();
    const bb = await boton.boundingBox().catch(() => null);
    if (bb) await page.mouse.click(bb.x + bb.width / 2, bb.y + bb.height / 2); else await clicSeguro(page, boton);
    const salio = await page.getByText(/TRIBUNAL LABORAL/i).first().waitFor({ timeout: conocida ? 12000 : 3000 })
      .then(() => true).catch(() => false);
    if (salio) {
      pasos.push(`BUSCAR con clave de materia ${cand}: salió la lista`);
      if (estadoArchivo.cveLaboral !== cand) {
        const e2 = cargarJson(ESTADO_FILE, {}); e2.cveLaboral = cand; guardarJson(ESTADO_FILE, e2);
        console.log(`  (clave de LABORAL encontrada: ${cand}; se guarda para las siguientes corridas)`);
      }
      break;
    }
    const r = CTL_MATERIA.ultimaRespuesta;
    pasos.push(`clave ${cand}: ${r ? `${r.n} resultado(s)` : 'sin respuesta'}`);
    if (r && r.n && r.n !== '?' && r.n > 0) {
      // Hubo resultados pero no de Tribunales laborales: es otra materia. Se sigue probando.
    }
  }
  page.off('response', verPeticion);
  const hayLista = await page.getByText(/TRIBUNAL LABORAL/i).first().waitFor({ timeout: 20000 }).then(() => true).catch(() => false);
  if (!hayLista) {
    if (red.length) console.log(`  [diagnóstico red al BUSCAR] ${red.slice(-8).join(' || ')}`);
    console.log(`  AVISO: no apareció la lista de Tribunales laborales. Pasos: ${pasos.join(' | ')} -- revisa debug_edomex_lista.png.`);
    await captura(page, 'lista');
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

// (1 dic 2026, pedido del Lic.: "debe tomar todo lo que está en el Árbol") Abre todas las
// flechitas del Árbol para que se vean los acuerdos, actas, notificaciones y oficios que cuelgan
// de cada promoción o audiencia. No se conoce el HTML exacto del portal: se prueban varios tipos de
// flechita y se repite mientras aparezcan renglones nuevos.
const RX_RENGLON = /\d{2}\/\d{2}\/\d{4}\s*--\s*\[/;
async function contarRenglones(page) {
  // Solo los que se ven (los hijos de una flechita cerrada pueden estar en la página, ocultos).
  return page.evaluate(() => Array.from(document.querySelectorAll('body *'))
    .filter((el) => el.children.length === 0 && el.offsetParent !== null && /\d{2}\/\d{2}\/\d{4}\s*--\s*\[/.test(el.textContent || '')).length)
    .catch(() => 0);
}
async function abrirTodasLasFlechitas(page) {
  // (1-dic, en vivo) El Árbol es un p-tree de PrimeNG: la flechita es <button class="p-tree-toggler" aria-label="Expand">.
  // Solo se usan selectores de flechitas CERRADAS (un clic en una abierta la cerraría).
  const selectores = [
    'button.p-tree-toggler[aria-label="Expand"]', '.p-tree-toggler:has(.pi-chevron-right)',
    '[aria-expanded="false"]',
    'button[mattreenodetoggle]', '[mattreenodetoggle]',
    '.mat-tree-node button', 'mat-icon:text-is("chevron_right")', 'mat-icon:text-is("keyboard_arrow_right")',
    'i.fa-chevron-right', 'i.fa-angle-right', 'i.fa-caret-right',
  ];
  let antes = await contarRenglones(page);
  const inicial = antes;
  for (let pasada = 0; pasada < 8; pasada++) {
    for (const sel of selectores) {
      const flechas = page.locator(sel);
      const n = Math.min(await flechas.count().catch(() => 0), 200);
      for (let i = n - 1; i >= 0; i--) {
        await flechas.nth(i).click({ timeout: 2000 }).catch(() => {});
      }
      if (n) await page.waitForTimeout(800);
    }
    const ahora = await contarRenglones(page);
    if (ahora <= antes) break;
    antes = ahora;
  }
  return { inicial, final: antes };
}

// Lee TODOS los renglones del Árbol: "24/11/2026 -- [18535/2026-ACUERDO] ...".
// Las audiencias ("[09:30:00 - AUDIENCIA ] ...") no traen documento propio: se saltan (sus actas
// cuelgan debajo como renglones aparte).
function tipoDeRenglon(t) {
  const x = sinAcentos(t.replace(/&([a-z])acute;/gi, '$1').replace(/&ntilde;/gi, 'n'));
  if (/PROMOCI/.test(x)) return { tipo: 'PROMOCION', categoria: 'promocion', etiqueta: 'Promocion' };
  if (/ACUERDO/.test(x)) return { tipo: 'ACUERDO', categoria: 'acuerdo', etiqueta: 'Acuerdo' };
  if (/\bACTA/.test(x)) return { tipo: 'ACTA', categoria: 'actas', etiqueta: 'Acta' };
  if (/NOTIFICACI/.test(x)) return { tipo: 'NOTIFICACION', categoria: 'otro', etiqueta: 'Notificacion' };
  if (/OFICIO/.test(x)) return { tipo: 'OFICIO', categoria: 'otro', etiqueta: 'Oficio' };
  return { tipo: 'OTRO', categoria: 'otro', etiqueta: 'Documento' };
}
async function leerRenglonesDelArbol(page) {
  const textos = await page.getByText(RX_RENGLON).allInnerTexts().catch(() => []);
  const out = [];
  const vistos = new Set();
  for (const bruto of textos) {
    const t = bruto.replace(/\s+/g, ' ').trim();
    const m = /(\d{2})\/(\d{2})\/(\d{4})\s*--\s*\[\s*(\d+\/\d{4})\s*-\s*([^\]]*)\]\s*(.*)$/i.exec(t);
    if (!m) continue; // audiencias (hora en vez de número) y otros sin número
    const info = tipoDeRenglon(m[5]);
    const clave = `${info.tipo}|${m[4]}`;
    if (vistos.has(clave)) continue;
    vistos.add(clave);
    out.push({ ...info, clave, fecha: `${m[1]}-${m[2]}-${m[3]}`, numero: m[4], titulo: m[6].slice(0, 80), texto: bruto.trim() });
  }
  return out;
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

function nombreDocumento(ren, numeroExp, k, total, ext) {
  // Promoción: fecha del Árbol = fecha de PRESENTACIÓN (confirmado por el Lic. 1-dic); el sistema
  // la lee del nombre ("_presentada_") para términos y aviso de contraparte, como el Federal.
  // Acuerdo: la fecha del Árbol es la del dictado ("_dictado_"). Demás: "_fecha_".
  const tag = ren.tipo === 'PROMOCION' ? 'presentada' : ren.tipo === 'ACUERDO' ? 'dictado' : 'fecha';
  return `${ren.etiqueta}_EDOMEX_${sanitizar(ren.numero)}_${tag}_${ren.fecha}_doc_${k}_de_${total}_Exp_${sanitizar(numeroExp)}.${ext}`;
}

async function procesarExpediente(context, page, match, numero, tribunal, estado, existentes, reloj) {
  const key = `${match.id}`;
  const entry = estado.expedientes[key] || {};
  // Memoria: renglones ya bajados COMPLETOS ("TIPO|número"). La lista vieja de promociones se respeta.
  if (!Array.isArray(entry.completos)) entry.completos = (entry.promosCompletas || []).map((n) => `PROMOCION|${n}`);
  delete entry.promosCompletas;
  const flechas = await abrirTodasLasFlechitas(page);
  const lista = await leerRenglonesDelArbol(page);
  const porTipo = {};
  for (const r of lista) porTipo[r.tipo] = (porTipo[r.tipo] || 0) + 1;
  console.log(`    ${numero}: ${lista.length} renglón(es) en el Árbol (${Object.entries(porTipo).map(([k, v]) => `${v} ${k.toLowerCase()}`).join(', ') || 'ninguno'}); `
    + `flechitas: ${flechas.inicial} renglones visibles al entrar, ${flechas.final} después de abrirlas.`);
  if (!lista.length || (flechas.final === flechas.inicial && !estado.flechasDiagnosticadas)) {
    estado.flechasDiagnosticadas = true;
    const muestra = await page.evaluate(() => {
      const el = Array.from(document.querySelectorAll('body *')).find((e) => e.children.length === 0 && /\d{2}\/\d{2}\/\d{4}\s*--\s*\[/.test(e.textContent || ''));
      let p = el;
      for (let i = 0; i < 3 && p && p.parentElement; i++) p = p.parentElement;
      return p ? p.outerHTML.replace(/\s+/g, ' ').slice(0, 700) : (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 600);
    }).catch(() => '');
    console.log(`    (diagnóstico del Árbol: ${muestra})`);
    await captura(page, `arbol_${sanitizar(numero)}`);
    if (!lista.length) return 'vacio';
  }
  const r = { guardados: 0, yaEstaban: 0, fallaron: 0, porTiempo: 0 };
  for (const ren of lista) {
    if (entry.completos.includes(ren.clave)) continue;
    // Viejo = fecha del Árbol de hace más de 15 días: tiempo máximo por corrida (para ponerse al día
    // sin alargar la sesión); lo reciente no tiene tope.
    const [dd, mm, aa] = ren.fecha.split('-').map(Number);
    const esViejo = (Date.now() - new Date(aa, mm - 1, dd).getTime()) > 15 * 86400000;
    if (esViejo && reloj.viejasMs >= PROMO_VIEJAS_MS) { r.porTiempo++; continue; }
    const t0 = Date.now();
    const escucha = escucharArchivos(context);
    const obtenidos = [];
    let completos = 0;
    let total = 1;
    try {
      // (1-dic, en vivo) Con texto exacto no se encontraba el renglón (timeout): se busca el nodo del p-tree que
      // contenga "[<número>-" y se le da clic; si no, el texto que lo contenga.
      let nodo = page.locator('.p-treenode-content').filter({ hasText: `[${ren.numero}-` }).first();
      if (!(await nodo.count().catch(() => 0))) nodo = page.getByText(`[${ren.numero}-`).first();
      await nodo.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {});
      await nodo.click({ timeout: 15000 }).catch(async () => { await clicSeguro(page, nodo); });
      await page.waitForTimeout(2500);
      const docs = await opcionesDocumento(page);
      total = docs.total;
      for (let k = 1; k <= total; k++) {
        const yaEsta = ['pdf', 'jpg', 'png'].some((x) => existentes.has(`${match.id}|${nombreDocumento(ren, numero, k, total, x)}`));
        if (k > 1 && docs.sel) {
          await docs.sel.click({ timeout: 5000 }).catch(() => {});
          await page.waitForTimeout(500);
          await page.getByText(new RegExp(`^\\s*Documento\\s+${k}\\s*$`)).last().click({ timeout: 5000 }).catch(() => {});
          await page.waitForTimeout(1500);
        }
        if (yaEsta) { completos++; continue; }
        let archivo = await obtenerArchivoActual(context, page, escucha, obtenidos);
        // (1-dic, en vivo) A la media hora el permiso del portal caduca (401) y la página no siempre lo renueva antes
        // de pedir el PDF. Si hubo 401: recargar (la página renueva el permiso), volver a dar clic y reintentar una vez.
        if (!archivo && escucha.vistas.some((v) => /^401 /.test(v))) {
          await page.reload({ waitUntil: 'networkidle', timeout: 60000 }).catch(() => {});
          for (let i = 0; i < 30 && !(await contarRenglones(page)); i++) await page.waitForTimeout(1000);
          await abrirTodasLasFlechitas(page);
          const n2 = page.locator('.p-treenode-content').filter({ hasText: `[${ren.numero}-` }).first();
          await n2.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {});
          await n2.click({ timeout: 15000 }).catch(async () => { await clicSeguro(page, n2); });
          await page.waitForTimeout(2500);
          if (k > 1 && docs.sel) {
            await docs.sel.click({ timeout: 5000 }).catch(() => {});
            await page.waitForTimeout(500);
            await page.getByText(new RegExp(`^\\s*Documento\\s+${k}\\s*$`)).last().click({ timeout: 5000 }).catch(() => {});
            await page.waitForTimeout(1500);
          }
          archivo = await obtenerArchivoActual(context, page, escucha, obtenidos);
          if (archivo) console.log(`      (${ren.tipo.toLowerCase()} ${ren.numero}: el permiso del portal había caducado; se recargó y sí bajó)`);
        }
        if (!archivo) {
          r.fallaron++;
          console.log(`      ${ren.tipo.toLowerCase()} ${ren.numero} documento ${k} de ${total}: no se pudo bajar. [diagnóstico: respuestas tras el clic: ${escucha.vistas.slice(-8).join(' | ') || 'ninguna'}]`);
          await captura(page, `doc_${sanitizar(ren.numero)}_${k}`);
          continue;
        }
        obtenidos.push(archivo);
        const nombre = nombreDocumento(ren, numero, k, total, tipoArchivo(archivo));
        const res = await subirAlSistema(archivo, match.id, nombre, ren.categoria);
        if (res) {
          existentes.add(`${match.id}|${nombre}`);
          completos++;
          if (res.yaExistia) { r.yaEstaban++; console.log(`      Ya estaba en Documentos (mismo archivo): ${nombre}.`); }
          else { r.guardados++; console.log(`      Guardado en Documentos: ${nombre} (${(archivo.length / 1048576).toFixed(1)} MB)${esViejo ? ' (viejo, poniéndose al día)' : ''}.`); }
        } else {
          r.fallaron++;
        }
      }
    } catch (e) {
      r.fallaron++;
      console.log(`      ${ren.tipo.toLowerCase()} ${ren.numero}: ${e.message.split('\n')[0]} -- se reintenta en la siguiente corrida.`);
    } finally {
      escucha.parar();
      if (esViejo) reloj.viejasMs += Date.now() - t0;
    }
    if (completos === total) entry.completos.push(ren.clave);
    estado.expedientes[key] = entry;
    guardarJson(ESTADO_FILE, estado);
  }
  estado.expedientes[key] = entry;
  guardarJson(ESTADO_FILE, estado);
  console.log(`    ${numero}: ${r.guardados} archivo(s) guardado(s), ${r.yaEstaban} ya estaban (mismo archivo), ${r.fallaron} fallaron`
    + (r.porTiempo ? `, ${r.porTiempo} renglón(es) viejos para la siguiente corrida (tiempo máximo)` : '') + '.');
  return r;
}

// (1-dic, ver.bat con la cuenta de Lindsay) A mano el expediente se abre con
// /dashboard/expediente-electronico/<id>?arbol=laboral&fechaRadicacion=MM/DD/AAAA&...&materia=8&idCarpetaJudicial=<id>...
// y el Árbol sí carga (api/expedientes-autorizados/arbol-penal-adolescente-laboral). El robot, al dar clic, llegaba por
// "arbol=electronico" (camino civil) -> 403. Ahora la dirección se arma con los datos que el portal manda en la lista.
function urlExpedienteLaboral(t, e) {
  const f = /^(\d{4})-(\d{2})-(\d{2})/.exec(e.fechaRadicacion || '');
  const fecha = f ? `${f[2]}/${f[3]}/${f[1]}` : '';
  const juz = t.desJuzgado || '';
  const tipo = e.tipoCarpeta || 'EXPEDIENTE';
  const q = [
    ['arbol', 'laboral'], ['fechaRadicacion', fecha], ['tipoCarpeta', tipo], ['numero', e.numero], ['anio', e.anio],
    ['descCarpetaJudicial', ''], ['juzgado', juz], ['numero', e.numero], ['anio', e.anio], ['cveTipoNumero', e.cveTipoNumero],
    ['cveJuzgado', e.cveJuzgado || t.cveJuzgado], ['materia', e.cveMateria || CTL_MATERIA.forzar || '8'],
    ['idCarpetaJudicial', e.idCarpetaJudicial], ['tipoCarpeta', tipo], ['Juzgado', juz],
  ].map(([k, v]) => `${k}=${encodeURIComponent(v == null ? '' : String(v)).replace(/%2F/g, '/')}`).join('&');
  return `${BASE}/dashboard/expediente-electronico/${e.idCarpetaJudicial}?${q}`;
}

async function revisarPromociones(context, page, estado, cuenta) {
  const expedientes = (await axios.get(api('expedientes_monitorear.php'), hdr)).data.data.expedientes;
  const porNumero = new Map();
  // Todos los del sistema por número (sin filtrar por región), para explicar en el log por qué uno no cruzó.
  const todosPorNumero = new Map();
  for (const e of expedientes) {
    if (e.exp) { const k0 = normalizeExp(e.exp); if (!todosPorNumero.has(k0)) todosPorNumero.set(k0, []); todosPorNumero.get(k0).push(e); }
  }
  for (const e of expedientes) {
    if (e.es_federal || !e.exp) continue;
    if (!regionDe(`${e.tribunal || ''} ${e.junta || ''}`)) continue;
    const k = normalizeExp(e.exp);
    if (!porNumero.has(k)) porNumero.set(k, []);
    porNumero.get(k).push(e);
  }
  console.log(`  [${cuenta.nombre}] ${[...porNumero.values()].flat().length} expediente(s) de Edomex en el sistema.`);
  let existentes = new Set();
  try {
    const d = (await axios.get(api('robot_avisos_sin_pdf.php'), { ...hdr, params: { fuente: 'edomex_local' } })).data.data || {};
    existentes = new Set(d.promociones_existentes || []);
    console.log(`Promociones que ya están en Documentos (todas las fuentes): ${existentes.size}.`);
  } catch (e) { console.log('  (no se pudo pedir la lista de promociones existentes: ' + e.message + ')'); }

  estado.expedientes = estado.expedientes || {};
  const reloj = { viejasMs: 0 };
  CTL_MATERIA.listaPortal = null;
  if (!(await abrirListaLaboral(page))) return 'no se pudo abrir la lista laboral';
  const lista = Array.isArray(CTL_MATERIA.listaPortal) ? CTL_MATERIA.listaPortal : null;
  const tribunales = lista ? [...new Set(lista.map((t) => t.desJuzgado).filter(Boolean))] : await leerTribunales(page);
  console.log(`  Tribunales en el portal: ${tribunales.join(' | ') || '(ninguno)'}`);
  let revisados = 0;
  for (const tribunal of tribunales) {
    const delPortal = lista ? lista.filter((t) => t.desJuzgado === tribunal).flatMap((t) => (t.expediente || []).map((e) => ({ t, e }))) : null;
    let numeros;
    if (delPortal) numeros = [...new Set(delPortal.map(({ e }) => `${parseInt(e.numero, 10)}/${e.anio}`))];
    else { if (!(await abrirListaLaboral(page))) break; numeros = await expedientesDeTribunal(page, tribunal); }
    const nuestros = numeros.filter((n) => buscarEnSistema(porNumero, n, tribunal));
    // (1-dic, el Lic.: "algunos de esos sí están en sistema") Si el número existe en el sistema pero no cruzó,
    // se dice con qué Tribunal está capturado ahí, para ver si falta la región o el número viene distinto.
    const ajenos = numeros.filter((n) => !nuestros.includes(n)).map((n) => {
      const otros = todosPorNumero.get(normalizeExp(n)) || [];
      return otros.length ? `${n} (SÍ está en el sistema como "${otros.map((o) => `${o.exp} | ${o.tribunal || o.junta || 'sin tribunal'}${o.es_federal ? ' | federal' : ''}`).join(' / ')}")` : n;
    });
    console.log(`  ${tribunal}: ${numeros.length} expediente(s) en el portal, ${nuestros.length} en el sistema.`
      + (ajenos.length ? ` No están en el sistema: ${ajenos.slice(0, 25).join(', ')}${ajenos.length > 25 ? '…' : ''}.` : ''));
    for (const numero of nuestros) {
      const match = buscarEnSistema(porNumero, numero, tribunal);
      const datoPortal = delPortal ? delPortal.find(({ e }) => `${parseInt(e.numero, 10)}/${e.anio}` === numero) : null;
      if (!datoPortal) { if (!(await abrirListaLaboral(page))) break; await expedientesDeTribunal(page, tribunal); }
      // Diagnóstico: qué le pide la página a su servidor al abrir el expediente (sin cookies ni token).
      const redArbol = [];
      const verArbol = async (resp) => {
        try {
          const rq = resp.request();
          if (!['xhr', 'fetch'].includes(rq.resourceType()) || /expedientes-autorizados|google|analytics/i.test(rq.url())) return;
          const h = Object.entries(rq.headers()).filter(([k]) => !/^(authorization|cookie|user-agent|accept|accept-language|accept-encoding|referer|origin|sec-|content-length|connection|host)/i.test(k))
            .map(([k, v]) => `${k}:${String(v).slice(0, 40)}`).join(',');
          const cuerpo = (await resp.text().catch(() => '')).replace(/\s+/g, ' ').replace(/"(access_token|token)":"[^"]+"/g, '"$1":"…"').slice(0, 260);
          redArbol.push(`${rq.method()} ${rq.url().replace(/^https?:\/\/[^/]+/, '').slice(0, 150)} [${h}] datos=${(rq.postData() || '').slice(0, 200)} → ${resp.status()} ${cuerpo.slice(0, 160)}`);
        } catch (e) { /* nada */ }
      };
      page.on('response', verArbol);
      setTimeout(() => page.off('response', verArbol), 90000);
      const ok = datoPortal
        ? await page.goto(urlExpedienteLaboral(datoPortal.t, datoPortal.e), { waitUntil: 'networkidle', timeout: 60000 }).then(() => true).catch(() => true)
        : await page.getByText(new RegExp(`EXPEDIENTE:\\s*0*${numero.replace('/', '\\/')}`, 'i')).first()
          .click({ timeout: 10000 }).then(() => true).catch(() => false);
      // (1-dic, dirección copiada por el Lic.) La página abre el expediente con "...&materia=1&idCarpetaJudicial=..."
      // (1 = CIVIL) y el portal contesta "No cuentas con permisos" -> "Sin registros". Si la dirección trae
      // materia=1, se vuelve a abrir la MISMA dirección con la clave de LABORAL (8).
      if (ok) {
        await page.waitForURL(/idCarpetaJudicial=|expediente-electronico\/\d+/i, { timeout: 15000 }).catch(() => {});
        const url = page.url();
        const cve = CTL_MATERIA.forzar || cargarJson(ESTADO_FILE, {}).cveLaboral;
        if (cve && /[?&]materia=1(?![0-9])/i.test(url)) {
          const corregida = url.replace(/([?&]materia=)1(?![0-9])/i, `$1${cve}`);
          if (!CTL_MATERIA.avisoUrl) { CTL_MATERIA.avisoUrl = true; console.log(`    (la página abría el expediente como materia 1 = CIVIL; se abre con materia ${cve})`); }
          await page.goto(corregida, { waitUntil: 'networkidle', timeout: 60000 }).catch(() => {});
        }
      }
      // El expediente está abierto si se ve "Árbol" o cualquier renglón "fecha -- [N/AAAA-...]".
      const hayArbol = ok && await page.getByText(/\u00c1rbol|Arbol|\d{2}\/\d{2}\/\d{4}\s*--\s*\[/i).first()
        .waitFor({ timeout: 20000 }).then(() => true).catch(() => false);
      if (!hayArbol) {
        console.log(`    ${numero}: no se pudo abrir su Árbol -- se reintenta en la siguiente corrida.`);
        await captura(page, `abrir_${sanitizar(numero)}`);
        continue;
      }
      // En vivo (1-dic) el Árbol se leía cuando aún decía "Cargando . . ." y "Sin registros": esperar hasta 40 s a que
      // aparezca algún renglón o a que deje de cargar.
      for (let i = 0; i < 40; i++) {
        if (await contarRenglones(page)) break;
        const cargando = await page.getByText(/Cargando/i).first().isVisible().catch(() => false);
        if (!cargando && i >= 8) break;
        await page.waitForTimeout(1000);
      }
      await page.waitForTimeout(1500);
      const rr = await procesarExpediente(context, page, match, numero, tribunal, estado, existentes, reloj);
      if (rr === 'vacio' && redArbol.length && !CTL_MATERIA.redArbolMostrada) {
        CTL_MATERIA.redArbolMostrada = true;
        console.log(`    [diagnóstico red al abrir ${numero}] ${redArbol.slice(-14).join(' || ')}`);
        const ls = await page.evaluate(() => { const o = {}; for (const st of [localStorage, sessionStorage]) for (let i = 0; i < st.length; i++) { const k = st.key(i); if (!/token|auth|jwt/i.test(k)) o[k] = String(st.getItem(k)).slice(0, 120); } return o; }).catch(() => ({}));
        console.log(`    [diagnóstico memoria de la página] ${JSON.stringify(ls).slice(0, 900)}`);
      }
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

async function modoVer() {
  console.log(new Date().toISOString(), 'VER: se abre la ventana del robot para revisar a mano (el robot no hace nada).');
  const cuentas = await obtenerCuentas();
  const filtro = (process.env.EDOMEX_CUENTA || '').toLowerCase();
  for (const cuenta of cuentas) {
    if (filtro && !cuenta.nombre.toLowerCase().includes(filtro)) continue;
    console.log(`  ${cuenta.nombre}: ventana abierta. Ciérrela cuando termine para pasar a la siguiente cuenta.`);
    const context = await abrirNavegador(true, cuenta);
    const page = await paginaPropia(context);
    page.on('framenavigated', (f) => { if (f === page.mainFrame()) console.log(`    [dirección] ${f.url().slice(0, 400)}`); });
    page.on('response', async (resp) => {
      try {
        const rq = resp.request();
        if (!['xhr', 'fetch'].includes(rq.resourceType()) || /google|analytics|chat\//i.test(rq.url())) return;
        const cuerpo = (await resp.text().catch(() => '')).replace(/\s+/g, ' ').replace(/"(access_token|refresh_token|token)":"[^"]+"/g, '"$1":"…"').slice(0, 220);
        console.log(`    [red] ${rq.method()} ${rq.url().replace(/^https?:\/\/[^/]+/, '').slice(0, 220)} datos=${(rq.postData() || '').slice(0, 200)} → ${resp.status()} ${cuerpo}`);
      } catch (e) { /* nada */ }
    });
    await page.goto(`${BASE}/dashboard/expediente-electronico`, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
    for (let i = 0; i < 1800 && !page.isClosed(); i++) await new Promise((r) => setTimeout(r, 1000));
    await guardarSesion(context, page, cuenta).catch(() => {});
    await context.close().catch(() => {});
  }
  console.log('VER: listo.');
}

async function main2() {
  if (MODO_VER) return modoVer();
  if (MODO_ENTRAR) return modoEntrar();
  console.log(new Date().toISOString(), MODO_SOLO_SESION ? 'Mantener vivas las sesiones (Edomex)...' : 'Iniciando robot del Tribunal Electrónico Edomex...');
  const estado = cargarJson(ESTADO_FILE, {});
  const cuentas = await obtenerCuentas();
  if (!cuentas.length) {
    console.log('No hay cuentas de "Correo Edomex" guardadas en el sistema (Mi cuenta) -- nada que revisar.');
    if (!MODO_SOLO_SESION) await reportarHeartbeat(false, 'Sin cuentas guardadas');
    return;
  }
  const partes = [];
  let vencidas = 0;
  for (const cuenta of cuentas) {
    let s;
    try { s = await revisarSesion(estado, cuenta); }
    catch (e) { console.log(`  ${cuenta.nombre}: error al revisar la sesión (${e.message.split('\n')[0]}) -- se sigue con la siguiente cuenta.`); partes.push(`${cuenta.nombre}: error`); continue; }
    if (s.vencida) {
      vencidas++;
      partes.push(s.nunca ? `${cuenta.nombre}: falta entrar con entrar.bat` : `${cuenta.nombre}: sesión vencida`);
      if (s.nunca && !MODO_SOLO_SESION) console.log(`  ${cuenta.nombre}: todavía no se ha entrado nunca con entrar.bat.`);
      continue;
    }
    let resumen = `${cuenta.nombre}: viva ${s.dur} h`;
    if (!MODO_SOLO_SESION) {
      try { resumen += ', ' + await revisarPromociones(s.context, s.page, estado, cuenta); }
      catch (e) { console.log('Error revisando el Árbol: ' + e.message); resumen += ', error: ' + e.message; await captura(s.page, 'error'); }
      await guardarSesion(s.context, s.page, cuenta).catch(() => {});
    }
    await s.context.close().catch(() => {});
    partes.push(resumen);
  }
  const resumen = partes.join(' | ');
  console.log('Listo. ' + resumen);
  // El "mantener viva" (cada 20 min) solo reporta al panel si alguna sesión venció.
  if (!MODO_SOLO_SESION || vencidas) await reportarHeartbeat(vencidas === 0, resumen);
}

main().catch(async (err) => {
  console.error('Error en el robot del Tribunal Electrónico Edomex:', err.message);
  await reportarHeartbeat(false, 'Error: ' + err.message);
  process.exit(1);
});
